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
    const id='89123456-4321-4000-b000-123456789012';
    const image='/media/'+id;
    const file=await fs.readFile(path.join(dist,'orbital-hammer.png'));
    let reads=0,writes=0,offline=false;
    const remoteSearches=[];
    const note={id:11,kind:'memo',title:'典型电路结构归纳',day:'2026-12-21',pinned:true,draft:false,tags:['电路'],revision:'v1',
      content:'开头\n\n![电路图]('+image+')\n\n图后文字',excerpt:'开头'};
    const other={...note,id:12,title:'试验记录',content:'第二篇正文',pinned:false};
    page.on('request',async req=>{
      const url=new URL(req.url()),method=req.method();
      if(url.origin===base||['data:','blob:'].includes(url.protocol))return req.continue();
      if(url.hostname!=='rin-server.1322589722.workers.dev')return req.abort();
      const headers={'access-control-allow-origin':base,'access-control-allow-headers':'Authorization, Content-Type','access-control-allow-methods':'GET, POST, DELETE, OPTIONS'};
      const reply=(body,status=200)=>req.respond({status,headers,body:JSON.stringify(body),contentType:'application/json'});
      if(method==='OPTIONS')return req.respond({status:204,headers});
      const route=url.pathname.replace(/\/$/,'');
      if(offline&&route.startsWith('/notes'))return req.abort('internetdisconnected');
      if(route==='/notes'&&url.searchParams.has('q'))remoteSearches.push(url.searchParams.get('q'));
      if(route===image){
        reads++;
        return req.respond({status:200,headers,body:file,contentType:'image/png'});
      }
      if(route==='/notes/11'&&method==='POST'){
        writes++;const payload=JSON.parse(req.postData());
        if(payload.revision!==note.revision)return reply({},409);
        Object.assign(note,payload,{revision:'v'+(1+writes)});return reply({saved:true});
      }
      const data={'/user/profile':profile,'/notes':{notes:[note,other],next:null},'/notes/11':note,'/notes/12':other,'/tag/options':[]};
      return reply(data[route]??{});
    });
    const wait=selector=>page.waitForSelector(selector,{visible:true});
    const button=async label=>{
      await page.waitForFunction(l=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()===l&&b.offsetWidth&&!b.disabled),{},label);
      await page.evaluate(l=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===l&&b.offsetWidth&&!b.disabled).click(),label);
    };
    const shot=async name=>{if(output)await page.screenshot({path:path.join(output,'note-'+name+'.png')});};
    const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    await page.setViewport({width:1440,height:940});
    await page.goto(base+'/blog/notes/memo?id=11',{waitUntil:'domcontentloaded'});
    await button('继续编辑');
    const img='.note-picture-widget img';
    await wait(img);
    await page.focus('.cm-content');
    await page.keyboard.press('Home');
    await page.keyboard.type('A');
    await wait(img);
    await delay(180);
    const before=reads;
    await page.evaluate(()=>{
      window.firstImage=document.querySelector('.note-picture-widget img');
      window.statusChanges=[];
      const here=document.querySelector('.notes-reader [role=status]');
      window.observer=new MutationObserver(()=>window.statusChanges.push(here?.textContent));
      if(here)window.observer.observe(here,{childList:true,subtree:true,characterData:true});
    });
    await page.keyboard.type('abcdefghij',{delay:55});
    const cdp=await page.createCDPSession();
    for(const text of ['s','sh','shi','shi y','shi ya','shi yan']){
      await cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
      await delay(55);
    }
    await cdp.send('Input.insertText',{text:'试验'});
    // Separate the next input from the IME's 500 ms CodeMirror undo group even without screenshots.
    await delay(700);
    await shot('typing');
    const report=await page.evaluate(()=>({
      same:window.firstImage===document.querySelector('.note-picture-widget img'),changes:window.statusChanges.length,
      status:document.querySelector('.notes-reader [role=status]')?.textContent,
      text:document.querySelector('.cm-content').textContent,
    }));
    console.log('typing',report,'extra image reads',reads-before);
    assert.equal(report.same,true);
    assert.equal(reads,before);
    assert.equal(report.changes,0);
    assert.match(report.text,/Aabcdefghij试验开头/);
    assert.equal(writes,0);
    const shortcut=async key=>{
      await page.keyboard.down('Control');
      await page.keyboard.press(key);
      await page.keyboard.up('Control');
    };
    const expectBody=async text=>page.waitForFunction(t=>document.querySelector('.cm-content')?.textContent.includes(t),{},text);
    const status=async text=>page.waitForFunction(t=>document.querySelector('.notes-draft-status')?.textContent.includes(t),{},text);
    const fit=async width=>{
      await page.setViewport({width,height:880}); await delay(120);
      assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('html,.notes-reader,.notes-list,.notes-document,.notes-edit-toolbar')]
        .filter(x=>x.clientWidth&&x.scrollWidth>x.clientWidth+2).map(x=>x.className)),[]);
    };
    await button('并排预览');
    await wait('.notes-document-preview img');
    await page.evaluate(()=>{window.preview=document.querySelector('.notes-document-preview img');});
    const splitReads=reads;
    await page.focus('.cm-content');
    await page.keyboard.type('xyz',{delay:55});
    await page.waitForFunction(()=>document.querySelector('.notes-document-preview')?.innerText.includes('试验xyz开头'));
    await delay(250);
    assert(await page.evaluate(()=>window.preview===document.querySelector('.notes-document-preview img')));
    assert.equal(reads,splitReads);
    await shot('split');
    await button('预览');
    await button('编辑');
    await page.focus('.cm-content');
    await shortcut('z');
    await expectBody('Aabcdefghij试验开头');
    assert(await page.evaluate(()=>window.firstImage===document.querySelector('.note-picture-widget img')));
    console.log('split and undo checked');

    await page.click(img);
    await wait('dialog[open].note-image-dialog input');
    const description='dialog[open].note-image-dialog input';
    await page.focus(description);
    await shortcut('a');
    await page.keyboard.type('Revised');
    assert.equal(await page.$eval(description,input=>input.value),'Revised');
    await button('更新说明');
    await wait('.note-picture-widget img[alt="Revised"]');
    await button('Markdown 源码');
    await expectBody('![Revised]('+image+')');
    await expectBody('试验开头');
    await button('Markdown 源码');
    await wait(img);
    console.log('live image offsets checked');

    await page.focus('.cm-content');
    await shortcut('End');
    await page.keyboard.press('Enter');
    await button('清单');await delay(100);
    await page.keyboard.type('probe');
    const check='.cm-content input[type=checkbox]';
    await wait(check);
    await page.click(check);
    await wait(check+':checked');
    await button('Markdown 源码');
    await expectBody('- [x] probe');
    await button('Markdown 源码');
    await status('待同步');
    console.log('checklist checked');

    await page.click('.notes-row a[href$="id=12"]');
    await wait('.notes-detail-head');
    await page.click('.notes-local-filter');
    await wait('.notes-local-row');
    await page.type('.notes-list input[type=search]','probe');
    await button('搜索');
    await delay(240);
    assert.deepEqual(remoteSearches,[]);
    await page.click('.notes-local-row');
    await expectBody('probe');
    await wait(check+':checked');
    await button('显示全部');
    await fit(390);
    await shot('mobile');
    await fit(320);
    await fit(768);
    await fit(1440);
    offline=true;
    await page.reload({waitUntil:'domcontentloaded'});
    await expectBody('probe');
    await status('本机修改已保留');
    assert.equal(writes,0);
    offline=false;
    await button('重新读取云端');
    await wait('.notes-edit-toolbar button[type=submit]:not(:disabled)');
    await page.focus('.cm-content');
    await shortcut('s');
    await status('已同步');
    assert.equal(writes,1);
    assert(note.content.includes('![Revised]('+image+')'));
    assert(note.content.includes('- [x] probe'));
    await expectBody('probe');
    console.log('switch, offline draft and explicit sync checked');
    await page.focus('.cm-content');
    await page.keyboard.press('Home');await page.keyboard.type('local');
    await status('待同步');
    note.revision='remote';note.content='另一设备的修改';
    await shortcut('s');
    await status('云端有其他版本');
    assert.equal(note.content,'另一设备的修改');
    await expectBody('local');
    await page.reload({waitUntil:'domcontentloaded'});
    await expectBody('local');
    await wait('.notes-edit details');
    await page.evaluate(()=>{const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(row,...args){
        if(row.key?.includes('blog-note-draft:')){IDBObjectStore.prototype.put=put;this.transaction.abort();throw Error('temporary write failure');}
        return put.call(this,row,...args);
      };
    });
    await page.focus('.cm-content');
    await page.keyboard.press('x');
    await status('本机未能保存');
    await page.click('.notes-draft-status button');
    await status('待同步');
    await page.click('.note-picture-widget img');
    await button('移除图片');
    await page.waitForFunction(()=>!document.querySelector('.note-picture-widget'));
    await expectBody('试验开头');await expectBody('图后文字');
    console.log('conflict, storage retry and image removal checked');
    await page.goto(base+'/blog/notes/memo?id=new',{waitUntil:'domcontentloaded'});
    await wait('.cm-content');
    assert.equal(await page.$eval('.cm-content',e=>e.textContent),'');
    await page.type('.notes-title input','Repeated media');
    await page.focus('.cm-content');
    await page.keyboard.sendCharacter('top\n\n![same]('+image+')\n\nmiddle\n\n![same]('+image+')');
    await page.waitForFunction(()=>document.querySelectorAll('.note-picture-widget img').length===2);
    await shortcut('Home');
    await page.keyboard.type('front');
    await page.waitForFunction(()=>document.querySelector('.notes-local-row strong')?.textContent==='Repeated media');
    await page.evaluate(()=>document.querySelectorAll('.note-picture-widget')[1].click());
    await wait('dialog[open].note-image-dialog input');
    await button('移除图片');
    await button('Markdown 源码');
    await expectBody('![same]');
    const lines=await page.$$eval('.cm-line',els=>els.map(e=>e.textContent).filter(Boolean));
    assert.deepEqual(lines,['fronttop','![same]('+image+')','middle']);
    console.log('fresh draft title and duplicate image positions checked');
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>host.close());
