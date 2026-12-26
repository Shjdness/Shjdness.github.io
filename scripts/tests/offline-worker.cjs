// Serve actual built modules and SW to one isolated browser. The API and profile are synthetic.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const puppeteer=require('puppeteer');
const dir=path.resolve(process.env.LIFE_DIST||'client/dist');
const read=name=>fs.readFileSync(path.join(dir,name));
const template=read('sw.js').toString();
const release=JSON.parse(template.match(/^const BUILD = (.+);$/m)[1]);
const editor=Object.keys(release.assets).find(name=>name.includes('/note-image-editor-'));
assert(editor,'Missing CodeMirror offline chunk');
const types={'.js':'text/javascript','.css':'text/css','.jpg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml','.webmanifest':'application/manifest+json','.woff2':'font/woff2'};
let current='one',offline=false,missing=0;
const html=()=>read('index.html').toString().replace('<body>', '<body data-version="'+current+'">');
function worker(){
  const build={version:current,assets:{...release.assets}};
  build.assets['/index.html']='sha256-'+createHash('sha256').update(html()).digest('base64');
  return template.replace(/^const BUILD = .+;$/m,'const BUILD = '+JSON.stringify(build)+';');
}
const host=http.createServer((req,res)=>{
  if(offline)return res.destroy();
  const name=new URL(req.url,'http://localhost').pathname;
  if(current==='broken'&&name===editor){missing++;return res.writeHead(404).end();}
  const local=path.resolve(dir,'.'+name);
  if(!local.startsWith(dir+path.sep)&&local!==dir)return res.writeHead(400).end();
  const isPage=name==='/index.html'||!path.extname(name);
  if(!isPage&&!fs.existsSync(local))return res.writeHead(404).end();
  const type=isPage?'text/html; charset=utf-8':types[path.extname(name)]||'application/json';
  res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});
  res.end(name==='/sw.js'?worker():isPage?html():read(name));
});

(async()=>{
  await new Promise(done=>host.listen(0,'127.0.0.1',done));
  const base='http://127.0.0.1:'+host.address().port;
  const browser=await puppeteer.launch({executablePath:process.env.EDGE_BIN||process.env.PUPPETEER_EXECUTABLE_PATH,headless:true});
  const errors=[];
  async function open(url,first=false){
    const page=await browser.newPage();
    page.setDefaultTimeout(17000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.evaluateOnNewDocument((first)=>{
      if(location.hostname!=='127.0.0.1')return;
      const owner={id:42,role:'owner',canWrite:true,username:'QA',permission:true,avatar:''};
      if(first){
        document.cookie='token=fixture.'+btoa(JSON.stringify({id:42}))+'.fixture; Path=/';
        localStorage.setItem('shjdshy-life-profile',JSON.stringify(owner));
      }
      const browserFetch=window.fetch;
      window.fetch=(req,options)=>{
        const url=new URL(req.url||req,location.origin);
        if(url.origin===location.origin)return browserFetch(req,options);
        if(!navigator.onLine)return Promise.reject(TypeError('offline'));
        const fixtures={'/user/profile':owner,'/notes':{notes:[],next:null},'/tag/options':[]};
        return Promise.resolve(Response.json(fixtures[url.pathname.replace(/\/$/,'')]||{}));
      };
    },first);
    await page.setOfflineMode(offline);
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.cm-content',{visible:true});
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    return page;
  }
  async function update(page,version){
    current=version;
    return page.evaluate(async()=>{
      const registration=await navigator.serviceWorker.ready;
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Service worker update timed out')),15000);
        registration.addEventListener('updatefound',()=>{
          const candidate=registration.installing;
          candidate.addEventListener('statechange',()=>{
            if(['activated','redundant'].includes(candidate.state)){
              clearTimeout(timer);resolve(candidate.state);
            }
          });
        },{once:true});
        registration.update().catch(reject);
      });
    });
  }
  const version=page=>page.$eval('body',body=>body.dataset.version);
  const text=page=>page.$eval('.cm-content',el=>el.textContent);
  const type=async(page,content)=>{
    await page.focus('.cm-content');await page.keyboard.press('End');await page.keyboard.type(content);
    await page.waitForFunction(()=>document.querySelector('.notes-draft-status')?.textContent.includes('本机已保留'));
  };
  try{
    let page=await open(base+'/blog/notes/memo/?id=new',true);
    const url=page.url();
    await type(page,'alpha');
    assert.equal(await version(page),'one');
    const cached=await page.evaluate(async()=>Promise.all((await (await caches.open('shjdness-release-one')).keys()).map(r=>new URL(r.url).pathname)));
    assert.deepEqual(cached.sort(),Object.keys(release.assets).sort());
    console.log('Installed writing assets, no private cache entries');
    await page.close();
    offline=true;
    page=await open(url);
    assert.equal(await text(page),'alpha');
    await type(page,'beta');
    assert.equal(await text(page),'alphabeta');
    console.log('Offline reopen and write passed');
    offline=false;
    await page.setOfflineMode(false);
    assert.equal(await update(page,'broken'),'redundant');
    assert(missing>0,'Missing chunk fixture not reached');
    await page.reload();
    await page.waitForSelector('.cm-content');
    assert.equal(await version(page),'one');
    assert.equal(await text(page),'alphabeta');
    console.log('Incomplete release rejected, prior shell and draft retained');
    await type(page,'gamma');
    assert.equal(await update(page,'two'),'activated');
    assert.equal(await version(page),'one','Upgrade must not force reload');
    assert.equal(await text(page),'alphabetagamma');
    await page.close();
    offline=true;
    page=await open(url);
    assert.equal(await version(page),'two');
    assert.equal(await text(page),'alphabetagamma');
    await page.goto(base+'/life/data/',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.life-backup-row');
    assert.deepEqual(errors,[]);
    await page.setOfflineMode(false);
    await page.evaluate(async()=>{await (await navigator.serviceWorker.ready).unregister();});
    await page.close();
    console.log('Complete upgrade and offline draft recovery passed');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>host.close());
