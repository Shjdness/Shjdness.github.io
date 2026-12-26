// Two tabs, synthetic credentials, no external requests or production data.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const puppeteer=require('puppeteer');
const dir=path.resolve(process.env.LIFE_DIST||'client/dist');
const base='http://127.0.0.1:19371';
const credential=id=>'fixture.'+Buffer.from(JSON.stringify({id})).toString('base64url')+'.fixture';
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.jpg':'image/jpeg','.png':'image/png','.woff2':'font/woff2'};
const writes=[],errors=[];
(async()=>{
  const browser=await puppeteer.launch({executablePath:process.env.EDGE_BIN||process.env.PUPPETEER_EXECUTABLE_PATH,headless:true});
  try{
    async function open(width){
      const page=await browser.newPage();
      page.setDefaultTimeout(12000);
      await page.setViewport({width,height:850});
      await page.setBypassServiceWorker(true);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('dialog',d=>d.accept());
      await page.setRequestInterception(true);
      page.on('request',request=>{
        const {origin,pathname,protocol}=new URL(request.url());
        if(['data:','blob:'].includes(protocol))return request.continue();
        if(origin===base){
          if(pathname==='/sw.js')return request.abort();
          const page=!path.extname(pathname),local=path.resolve(dir,page?'index.html':'.'+pathname);
          if(!local.startsWith(dir+path.sep)||!fs.existsSync(local))return request.abort();
          return request.respond({status:200,contentType:page?'text/html; charset=utf-8':types[path.extname(local)]||'application/json',body:fs.readFileSync(local)});
        }
        const headers={'access-control-allow-origin':base,'access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,OPTIONS'};
        if(request.method()==='OPTIONS')return request.respond({status:204,headers});
        if(request.method()==='POST')writes.push(pathname);
        const id=request.headers().authorization==='Bearer '+credential(42)?42:43;
        const profile={id,role:'owner',canWrite:true,username:'fixture',avatar:'',
          session:{version:1,legacy:false,expiresAt:Math.floor(Date.now()/1000)+600,canRevokeOthers:true}};
        const fixtures={'/user/profile':profile,'/user/sessions/logout':{revoked:true},'/user/sessions/logout-others':{revoked:true},
          '/notes-backups/settings':{available:true,automatic:false,paused:false},'/notes-backups/':{backups:[],next:null},
          '/tag/options':[],'/notes/':{notes:[],next:null},'/life/todos':[]};
        return request.respond({status:200,contentType:'application/json',headers,body:JSON.stringify(fixtures[pathname]||{})});
      });
      return page;
    }
    const a=await open(320),b=await open(1200);
    await a.bringToFront();
    await a.setCookie({name:'token',value:credential(42),url:base});
    const notes=base+'/blog/notes/',backup=notes+'?panel=backup';
    await a.goto(notes);
    await a.waitForSelector('.notes-workspace');
    await a.evaluate(async()=>{
      await new Promise((resolve,reject)=>{
        const req=indexedDB.open('shjdshy-life',2);
        req.onsuccess=()=>{
          const db=req.result,tx=db.transaction('cache','readwrite');
          const draft={form:{kind:'article',title:'ALPHA-PRIVATE',content:'stored',day:'2026-03-13',draft:false,tags:[],pinned:false},tagsInput:''};
          tx.objectStore('cache').put({key:'account:42:blog-note-draft:v1:article',value:draft,updatedAt:Date.now()});
          tx.oncomplete=()=>{db.close();resolve();};
          tx.onabort=reject;
        };
      });
    });
    await a.goto(backup);
    await a.waitForFunction(()=>document.querySelector('.backup-guide')?.textContent.includes('本机稿 1'));
    await a.click('.backup-guide summary');
    const password='synthetic-test-password';
    await a.setOfflineMode(true);
    for(const input of await a.$$('.backup-guide input[type=password]'))await input.type(password);
    await a.click('.backup-guide button');
    await a.waitForSelector('.backup-guide a[download]');
    const file=await a.$eval('.backup-guide a[download]',async a=>[...new Uint8Array(await (await fetch(a.href)).arrayBuffer())]);
    assert(!Buffer.from(file).includes('ALPHA-PRIVATE'));
    const preview=async()=>{
      await a.type('.backup-guide input[type=password]',password);
      await a.$eval('.backup-guide input[type=file]',(input,bytes)=>{
        const dt=new DataTransfer();
        dt.items.add(new File([new Uint8Array(bytes)],'synthetic.gtrescue'));
        input.files=dt.files;
        input.dispatchEvent(new Event('change',{bubbles:true}));
      },file);
      await a.waitForFunction(()=>document.querySelector('.backup-guide')?.textContent.includes('尚未写入'));
      await a.evaluate(()=>[...document.querySelectorAll('.backup-guide button')].find(b=>b.textContent.includes('恢复为本机副本')).click());
    };
    await preview();
    await a.waitForFunction(()=>document.querySelector('.backup-guide')?.textContent.includes('已生成 1 份私人副本'));
    await preview();
    await a.waitForFunction(()=>document.querySelector('.backup-guide')?.textContent.includes('已经恢复过'));
    assert(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.deepEqual(writes,[]);
    await a.setOfflineMode(false);
    await b.bringToFront();
    await b.goto(notes);
    await b.waitForFunction(()=>document.body.innerText.includes('ALPHA-PRIVATE'));
    await a.bringToFront();
    await a.click('.stellar-menu summary');
    const action=text=>a.evaluate(text=>[...document.querySelectorAll('.stellar-menu button')].find(b=>b.textContent.includes(text)).click(),text);
    await action('退出其他设备');
    await a.waitForFunction(()=>document.body.innerText.includes('其他登录已撤销'));
    await action('退出登录');
    // Check cross-tab logout while b is still hidden. Hidden tabs can stop animation frames.
    for(const page of [a,b])await page.waitForFunction(()=>!document.querySelector('.notes-workspace')&&!document.body.textContent.includes('ALPHA-PRIVATE'),{polling:'mutation'});
    await a.goto(base+'/callback#token='+credential(43));
    await b.waitForSelector('.notes-workspace');
    await b.bringToFront();
    await b.goto(backup);
    await b.waitForFunction(()=>document.querySelector('.backup-guide')?.textContent.includes('本机稿 0'));
    await b.goBack();
    await b.waitForSelector('.notes-workspace');
    assert(!await b.evaluate(()=>document.body.textContent.includes('ALPHA-PRIVATE')));
    assert.deepEqual(writes,['/user/sessions/logout-others','/user/sessions/logout']);
    assert.deepEqual(errors,[]);
    console.log('passed private rescue, duplicate rejection, two-tab logout and account switch');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
