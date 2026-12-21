const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const puppeteer=require('puppeteer');
const dist=path.resolve(process.env.LIFE_DIST||'client/dist');
const contentTypes={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.jpg':'image/jpeg','.svg':'image/svg+xml','.png':'image/png','.json':'application/json'};
const host=http.createServer(async (req,res)=>{
  const route=new URL(req.url,'http://localhost').pathname,file=path.join(dist,path.extname(route)?route:'index.html');
  try{const data=await fs.readFile(file);res.writeHead(200,{'content-type':contentTypes[path.extname(file)]??'application/octet-stream'}).end(data);}catch{res.writeHead(404).end();}
});
const profile={id:42,role:'owner',username:'合成账号',avatar:'/avatar.jpg',canWrite:true};
const output=process.env.LIFE_OUTPUT;
(async()=>{
  if(output)await fs.mkdir(output,{recursive:true});
  await new Promise(resolve=>host.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+host.address().port;
  const browser=await puppeteer.launch({executablePath:process.env.EDGE_BIN,headless:true});
  try {
    const page=await browser.newPage(), errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(8000);
    await page.setBypassServiceWorker(true);
    await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
    await page.evaluateOnNewDocument(p=>{
      if(location.hostname!=='127.0.0.1')return;
      document.cookie='token=fixture.'+btoa(JSON.stringify({id:p.id}))+'.fixture; Path=/';
      localStorage.setItem('shjdshy-life-profile',JSON.stringify(p));
    },profile);
    await page.setRequestInterception(true);
    const habits=['记单词','跑步','练琴'].map((name,i)=>({name,id:i+1,active:1}));
    const date='2026-12-25';
    const notes=[{date:'2026-12-24',content:'已保存的记录'}];
    const feed=['麦克风测试','冬日笔记','翻过旧手稿','电路设计记录'].map((title,i)=>({id:i+1,top:i?0:1,title,hashtags:[],createdAt:date,summary:i?'整理这一周的工作和阅读。':''}));
    const logs=habits.flatMap(habit=>Array.from({length:5},(_,i)=>({date:'2026-12-'+(21+i),habitId:habit.id,completed:+(i===4?habit.id!==2:(habit.id+i)%3!==0)})));
    page.on('request',async req=>{
      const url=new URL(req.url()),method=req.method();
      if(url.origin===base||['data:','blob:'].includes(url.protocol))return req.continue();
      if(url.hostname!=='rin-server.1322589722.workers.dev')return req.abort();
      const headers={'access-control-allow-origin':base,'access-control-allow-headers':'Authorization, Content-Type','access-control-allow-methods':'GET, POST, DELETE, OPTIONS'};
      const reply=body=>req.respond({status:200,headers,body:JSON.stringify(body),contentType:'application/json'});
      if(method==='OPTIONS')return req.respond({status:204,headers});
      const route=url.pathname.replace(/\/$/,'');
      const data={'/user/profile':profile,'/life/todos':[],'/life/notes':notes,'/habit/range':{habits,logs},
        '/feed/2':{...feed[1],content:'## 冬至\n\n天黑得早。\n\n## 笔记\n\n这一周的工作与阅读。',uid:profile.id,user:profile,updatedAt:date},
        '/feed/timeline/options':{years:['2026'],tags:[]},'/feed/timeline/page':{items:feed,next:null},
        '/feed/gallery/page':{items:[],next:null},'/feed/comment/2':[],
        '/feed':{data:feed,size:feed.length,hasNext:false},'/notes':{notes:[],next:null},'/tag/options':[],
        '/life/basics':[], '/life/calendar':{habits,logs,notes,basics:[],sessions:[]},'/life/agenda':{ownerId:42,events:[],basics:[],after:null}};
      return reply(data[route]??{});
    });
    const screens=[
      ['habits','/life/habits/?note='+date,'.habit-star'],
      ['home','/','.stellar-home'],
      ['articles','/blog/articles','.article-row'],
      ['archive','/blog/articles?view=archive','.archive-month'],
      ['gallery','/blog/articles?view=gallery','.gallery-card'],
      ['reader','/blog/feed/2','#comment'],
      ['articleDraft','/blog/notes/articles?id=new','.cm-content'],
      ['followup','/blog/notes/memo?id=new&related=27&collection='+encodeURIComponent('后日谈'),'.cm-content'],
      ['notes','/blog/notes/diary?id=new','.cm-content'],
      ['plans','/life/plans?period=month&id=new','.cm-content'],
      ['memo','/blog/notes/memo?id=new&collection='+encodeURIComponent('阅读'),'.cm-content'],
      ['ic','/life/plans?period=month&id=new&template=ic','.cm-content'],
      ['data','/life/data','.life-title-row'],
    ];
    const wait=selector=>page.waitForSelector(selector,{visible:true});
    const fit=async()=>page.evaluate(()=>({width:innerWidth,doc:document.documentElement.scrollWidth,
      wrapping:[...document.querySelectorAll('.stellar-header nav a')].some(a=>a.offsetHeight>44),
      tinyImages:[...document.querySelectorAll('.gallery-card')].some(el=>el.clientWidth<240),
      fields:[...document.querySelectorAll('[placeholder]')].map(x=>x.placeholder).filter(Boolean),
      overflow:[...document.querySelectorAll('.stellar-header,.stellar-page,.stellar-habits,.habit-week,.stellar-intro,.notes-workspace,.notes-columns,.notes-toolbar')].filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.className)
    }));
    for(const [name,route,selector] of screens) {
      await page.setViewport({width:1440,height:864});
      await page.goto(base+route,{waitUntil:'domcontentloaded'});
      try {await wait(selector);} catch(e){console.log(name,errors,await page.evaluate(()=>document.body.innerText.slice(-300)));throw e;}
      await page.evaluate(()=>document.fonts.ready);
      if(name==='habits'){
        assert.equal(await page.$eval('html',e=>e.dataset.colorMode),'dark');
        assert.equal(await page.$eval('.stellar-header nav a[aria-current]',e=>e.textContent),'习惯');
        assert.equal(await page.$eval('#day-note',n=>n.value),'');
        assert.equal(await page.$eval('.stellar-meter',m=>m.getAttribute('aria-valuenow')),'2');
        await page.type('#day-note','周五');
        await page.click('[aria-label="2026-12-24"]');
        assert.equal(await page.$eval('#day-note',n=>n.value),'已保存的记录');
        await page.click('[aria-label="2026-12-25"]');
        assert.equal(await page.$eval('#day-note',n=>n.value),'周五');
        await page.focus('#day-note');
        await page.keyboard.press('Backspace');await page.keyboard.press('Backspace');
        await page.evaluate(()=>document.activeElement.blur());
      }
      if(name==='reader')assert.equal(await page.$eval('#comment',el=>el.value),'');
      if(name==='followup')await wait('a[href="/blog/notes?id=27"]');
      if(selector==='.cm-content'){
        assert.equal(await page.$eval('.cm-content',el=>el.textContent),'');
        assert.equal(await page.$eval('input[maxlength="500"]',el=>el.value),'');
      }
      for(const width of [1440,980,768,390,320]){
        await page.setViewport({width,height:width===390?844:864});
        await new Promise(resolve=>setTimeout(resolve,150));
        const stats=await fit();
        if(name==='gallery')await page.evaluate(()=>Promise.all([...document.querySelectorAll('.gallery-card img')].map(img=>img.decode())));
        await page.evaluate(()=>Promise.all([...document.querySelectorAll('.stellar-brand img,.stellar-art')].map(img=>img.decode())));
        if(output&&[1440,390,320].includes(width))await page.screenshot({path:path.join(output,name+width+'.png')});
        if(stats.wrapping||stats.tinyImages||stats.width<stats.doc||stats.overflow.length||stats.fields.length)errors.push({name,stats});
      }
      if(name==='habits'){
        await page.click('.stellar-menu summary');
        await wait('.stellar-menu a[href="/life/calendar"]');
        await page.keyboard.press('Escape');
        assert.equal(await page.$eval('.stellar-menu',e=>e.open),false);
      }
      if(name==='reader'){
        await page.click('[aria-label="打开文章目录"]');
        await wait('.ReactModalPortal [role=dialog]');
        await page.keyboard.press('Escape');
      }
      console.log(name,'checked');
    }
    await page.deleteCookie({name:'token',url:base});
    const guest=await browser.newPage();
    guest.on('pageerror',error=>errors.push(error.message));
    await guest.setBypassServiceWorker(true);
    await guest.setRequestInterception(true);
    guest.on('request',req=>new URL(req.url()).origin===base?req.continue():req.abort());
    await guest.setViewport({width:320,height:740});
    await guest.goto(base+'/life/todos/');
    await guest.waitForSelector('.life-denied');
    assert.equal(await guest.$eval('.stellar-header nav a[aria-current]',e=>e.textContent),'待办');
    await guest.click('.stellar-header nav a[href="/life/habits"]');
    await guest.waitForSelector('.stellar-header nav a[href="/life/habits"][aria-current]');
    await guest.waitForSelector('.life-denied');
    assert.equal(await guest.$('.habit-week'),null);
    await guest.click('.stellar-menu summary');
    assert.equal(await guest.$('.stellar-menu a[href="/blog/notes"]'),null);
    await guest.click('.stellar-menu>div>button:last-child');
    await guest.waitForSelector('input[type="password"]',{visible:true});
    assert.deepEqual(await guest.$eval('input[type="password"]',el=>[el.value,el.placeholder]),['','']);
    if(output)await guest.screenshot({path:path.join(output,'guest320.png')});
    console.log('guest checked');
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>host.close());
