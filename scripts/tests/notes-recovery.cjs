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
    const errors=[],receipts=new Map(),writes=[];
    let release,accepted;
    const delayed=new Promise(resolve=>{release=resolve});
    const posted=new Promise(resolve=>{accepted=resolve});
    const note={id:12,title:'初稿',kind:'memo',content:'初始正文',day:'2026-12-22',revision:'r1',tags:[],summary:'',pinned:false,draft:false};
    const setup=async()=>{
      const p=await browser.newPage();
      p.on('pageerror',e=>errors.push(e.message));
      p.setDefaultTimeout(15000);
      await p.setBypassServiceWorker(true);
      await p.setCookie({name:'token',value:'test.'+btoa(JSON.stringify({id:profile.id}))+'.test',url:base});
      await p.setRequestInterception(true);
      p.on('request',async req=>{
        const url=new URL(req.url());
        if(url.origin===base||['data:','blob:'].includes(url.protocol))return req.continue();
        if(url.hostname!=='rin-server.1322589722.workers.dev')return req.abort();
        const headers={'access-control-allow-origin':base,'access-control-allow-headers':'Authorization, Content-Type','access-control-allow-methods':'GET, POST, DELETE, OPTIONS'};
        if(req.method()==='OPTIONS')return req.respond({status:204,headers});
        const route=url.pathname.replace(/\/$/,'');
        const reply=(data,status=200)=>req.respond({status,headers,body:JSON.stringify(data),contentType:'application/json'});
        if(route==='/notes'&&req.method()==='POST'){
          const payload=JSON.parse(req.postData());
          if(!receipts.has(payload.clientKey))receipts.set(payload.clientKey,payload);
          writes.push(payload.clientKey);
          if(writes.length===1){accepted();await delayed;}
          return reply({insertedId:99});
        }
        if(route==='/notes/99')return reply({...note,...[...receipts.values()][0],id:99});
        if(route==='/notes/12')return reply(note);
        if(route==='/notes/search'){
          if(url.search||req.method()!=='POST')errors.push('Private search in URL');
          return reply({notes:[],next:null});
        }
        if(url.searchParams.has('q'))errors.push('Private search in URL');
        const data={'/user/profile':profile,'/notes':{notes:[note],next:null},'/tag/options':[]};
        return reply(data[route]??{});
      });
      return p;
    };
    const open=async(p,url)=>{
      await p.bringToFront();
      await p.goto(url,{waitUntil:'domcontentloaded'});
      await p.waitForSelector('.cm-content');
    };
    const status=(p,text)=>p.waitForFunction(t=>document.querySelector('.notes-draft-status')?.textContent.includes(t),{},text);
    const body=(p,text)=>p.waitForFunction(t=>document.querySelector('.cm-content')?.textContent.includes(t),{},text);
    const type=async(p,value)=>{
      await p.bringToFront();await p.focus('.cm-content');await p.keyboard.sendCharacter(value);await body(p,value);await status(p,'待同步');
    };
    const start=base+'/blog/notes/memo?id=new';
    const a=await setup(),b=await setup();
    await open(a,start);await type(a,'第七版');
    await open(b,start);await type(b,'第二份独立稿');
    const first=a.url(),second=b.url();
    assert(new URL(first).searchParams.has('draft'));assert.notEqual(first,second);
    await open(b,second);await body(b,'第二份独立稿');
    await open(a,first);await body(a,'第七版');
    await a.bringToFront();await a.click('.notes-edit-toolbar button[type=submit]');await posted;
    await open(b,first);await body(b,'第七版');await type(b,'第八版');
    // Chromium may suspend animation-frame polling in a background tab.
    await a.bringToFront();
    release();
    await a.waitForFunction(()=>location.search.includes('id=99'),{polling:100});
    await open(b,first);await body(b,'第八版');
    await b.click('.notes-edit-toolbar button[type=submit]');
    await b.waitForFunction(()=>location.search.includes('id=99'));await body(b,'第八版');
    assert.equal(writes.length,2);assert.equal(receipts.size,1);
    console.log('independent drafts, delayed acknowledgement and idempotent handoff passed');
    await open(a,second);await open(b,second);await body(a,'第二份独立稿');await body(b,'第二份独立稿');
    await type(a,'甲页');
    await b.bringToFront();await b.focus('.cm-content');await b.keyboard.sendCharacter('乙页');
    await status(b,'另一页');await b.click('.notes-draft-status button');
    await b.waitForFunction(url=>location.href!==url,{},second);await body(b,'乙页');
    await open(a,second);await body(a,'甲页');
    await a.bringToFront();await a.evaluate(()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(row,...rest){
        if(row.key?.includes('blog-note-draft:')){IDBObjectStore.prototype.put=put;this.transaction.abort();throw Error('full')}
        return put.call(this,row,...rest);
      };
    });
    await a.focus('.cm-content');await a.keyboard.sendCharacter('未落盘');await status(a,'本机未能保存');
    await a.click('.stellar-spaces a[href="/blog/articles"]');assert.equal(a.url(),second);
    assert.equal(await a.evaluate(()=>dispatchEvent(new Event('site:before-logout',{cancelable:true}))),false);
    await body(a,'未落盘');await a.click('.notes-draft-status button');await status(a,'待同步');
    await a.evaluate(()=>[...document.querySelectorAll('.notes-edit-toolbar button')].find(b=>b.textContent==='设置').click());
    await a.evaluate(()=>[...document.querySelectorAll('.notes-editor-settings button')].find(b=>b.textContent==='移除本机稿').click());
    await a.waitForSelector('dialog[open] .notes-publish');await a.click('dialog[open] .notes-publish');
    await a.waitForFunction(()=>!location.search.includes('id='));
    await a.click('.notes-toolbar [data-leave-draft]');
    await a.waitForSelector('.notes-history[open] details');
    await a.evaluate(()=>[...document.querySelectorAll('.notes-history details')].find(d=>d.textContent.includes('移除前')).querySelector('summary').click());
    await a.click('.notes-history details[open] button');await body(a,'未落盘');assert.notEqual(a.url(),second);
    await a.evaluate(async()=>{
      const db=await new Promise(resolve=>{const r=indexedDB.open('shjdshy-life');r.onsuccess=()=>resolve(r.result)});
      const tx=db.transaction('cache','readwrite');
      tx.objectStore('cache').put({key:'account:42:blog-note-draft:v1:memo',updatedAt:Date.now(),value:{tagsInput:'',form:{kind:'memo',title:'旧版',content:'保留旧稿',tags:[],day:'2026-12-21',pinned:false,draft:false}}});
      await new Promise(resolve=>tx.oncomplete=resolve);db.close();
    });
    await a.goto(base+'/blog/notes/memo');await a.waitForSelector('a[href*="resume=legacy"]');
    await a.click('a[href*="resume=legacy"]');await body(a,'保留旧稿');
    await a.type('.notes-list input[type=search]','保留旧稿');await a.keyboard.press('Enter');
    await a.waitForFunction(()=>document.querySelectorAll('.notes-local-row').length===1);
    assert.deepEqual(errors,[]);
    console.log('branch, storage failure, logout guard, history, private search and old slots passed');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>host.close());
