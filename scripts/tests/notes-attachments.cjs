const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const puppeteer=require('puppeteer');
const dist=path.resolve(process.env.LIFE_DIST||'client/dist');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.jpg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml'};
const profile={id:42,role:'owner',username:'合成账号',avatar:'/avatar.jpg',canWrite:true};
const image='/media/89123456-4321-4000-b000-123456789012';
const source='<img src="https://fixture.invalid/pixel"><script>window.ranAttachment=true</script>';
const samples=[
  ['记录.txt','第一份记录'],['报告.docx','PK\u0003\u0004word/document.xml'],['测量手册.PDF','%PDF-1.4\n%%EOF'],
  ['原文.html',source],['实测_步骤[甲] & 复查.md','# 复测\n\n下一步'],['旧版.doc','{\\rtf1 test}'],['记录.txt','同名但不同的原件'],
];
const errors=[],uploads=[],files=new Map(),reads=[];
let saved,online=false,libraryReads=0;
const route='/blog/notes/memo?id=';
const respond=(res,data,status=200)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(data));

// Parse real multipart uploads. No user files, browser profile or production services are used.
async function serve(req,res){
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/fixture-files'&&req.method==='POST'){
    assert.match(req.headers.authorization,/^Bearer fixture\./);
    const request=new Request(url,{method:'POST',headers:req.headers,body:req,duplex:'half'});
    const data=await request.formData(),id=data.get('id'),name=data.get('name'),file=data.get('file');
    const bytes=Buffer.from(await file.arrayBuffer());
    const ref={id,name,bytes:bytes.length,digest:createHash('sha256').update(bytes).digest('hex'),createdAt:1797897600};
    uploads.push(id);
    if(uploads.length===2)return respond(res,{},503);
    files.set(id,{ref,bytes});return respond(res,ref);
  }
  const file=path.join(dist,path.extname(url.pathname)?url.pathname:'index.html');
  if(!file.startsWith(dist+path.sep))return res.writeHead(403).end();
  try{
    const body=await fs.readFile(file);
    return res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'}).end(body);
  }catch{return res.writeHead(404).end();}
}
// Separate localhost ports give the second device an empty origin-scoped IndexedDB.
const sites=[0,1].map(()=>http.createServer((req,res)=>serve(req,res).catch(e=>{errors.push(e.message);res.writeHead(500).end();})));
(async()=>{
  const origins=await Promise.all(sites.map(host=>new Promise(resolve=>host.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+host.address().port)))));
  const browser=await puppeteer.launch({executablePath:process.env.EDGE_BIN,headless:true});
  try{
    const page=await browser.newPage(),picture=await fs.readFile(path.join(dist,'orbital-hammer.png'));
    page.setDefaultTimeout(12000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.setBypassServiceWorker(true);
    await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
    await page.evaluateOnNewDocument(p=>{
      if(location.hostname!=='127.0.0.1')return;
      document.cookie='token=fixture.'+btoa(JSON.stringify({id:p.id}))+'.fixture; Path=/';
      localStorage.setItem('shjdshy-life-profile',JSON.stringify(p));
      // CDP postData omits file parts. Route just this upload to the local multipart reader.
      const originalFetch=window.fetch;
      window.fetch=(input,init)=>originalFetch(init?.method==='POST'&&new URL(String(input),location.href).pathname==='/note-files/'?'/fixture-files':input,init);
    },profile);
    await page.setRequestInterception(true);
    page.on('request',req=>{
      const u=new URL(req.url()),method=req.method();
      if(origins.includes(u.origin)||['data:','blob:'].includes(u.protocol))return req.continue();
      if(u.hostname==='fixture.invalid')errors.push('Loaded active HTML');
      if(u.hostname!=='rin-server.1322589722.workers.dev')return req.abort();
      const headers={'access-control-allow-origin':req.headers().origin||origins[0],'access-control-allow-headers':'Authorization, Content-Type','access-control-allow-methods':'GET, POST, OPTIONS'};
      const reply=(data,status=200)=>req.respond({status,headers,body:JSON.stringify(data),contentType:'application/json'});
      if(method==='OPTIONS')return req.respond({status:204,headers});
      const p=u.pathname.replace(/\/$/,'');
      if(p===image)return req.respond({status:200,headers,body:picture,contentType:'image/png'});
      if(p.startsWith('/note-files/')){
        if(!req.headers().authorization?.startsWith('Bearer fixture.'))errors.push('Unauthenticated file read');
        if(p==='/note-files/library'){
          libraryReads++;
          const items=[...files.values()].map(({ref})=>({...ref,notes:[{id:77,title:'测试笔记',kind:'memo'}]}));
          return reply({ownerId:profile.id,items,next:null});
        }
        const id=p.split('/').pop();reads.push(id);
        const file=files.get(id);
        return file?req.respond({status:200,headers,body:file.bytes,contentType:'application/octet-stream'}):reply({},404);
      }
      if(p==='/notes'&&method==='POST'){
        if(!online||files.size!==samples.length)errors.push('Notes committed before upload confirmation');
        saved={...JSON.parse(req.postData()),id:77,revision:'r1'};
        return reply({insertedId:77});
      }
      if(!online&&p.startsWith('/notes'))return req.abort('internetdisconnected');
      const data={'/user/profile':profile,'/notes':{notes:saved?[saved]:[],next:null},'/notes/77':saved,'/tag/options':[]};
      return reply(data[p]??{});
    });
    const wait=selector=>page.waitForSelector(selector,{visible:true});
    const button=async label=>{
      const b=await page.waitForFunction(l=>[...(document.querySelector('dialog[open]')||document).querySelectorAll('button')]
        .find(el=>el.textContent.trim()===l&&el.offsetWidth&&!el.disabled),{},label);
      await b.evaluate(el=>el.click());
    };
    const count=n=>page.waitForFunction(k=>document.querySelectorAll('.cm-content .note-file-widget').length===k,{},n);
    const fit=async width=>{
      await page.setViewport({width,height:940});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('html,.notes-reader,.notes-document,.notes-edit-toolbar,dialog[open]')]
        .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.className)),[],width+'px overflow');
    };
    const read=async(id,expected)=>{
      await page.click('[data-note-file="'+id+'"]');
      await page.waitForFunction(text=>document.querySelector('dialog[open][aria-label="附件选项"] pre')?.textContent.includes(text),{},expected);
      assert(await page.evaluate(()=>!window.ranAttachment&&!document.querySelector('dialog[open] pre img,dialog[open] iframe')));
      await button('关闭');
      await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
    };
    await fit(1440);
    await page.goto(origins[0]+route+'new',{waitUntil:'domcontentloaded'});
    await wait('.cm-content');
    await page.focus('.cm-content');
    await page.keyboard.sendCharacter('beforeafter\n\n![图]('+image+')\n\nend');
    await wait('.note-picture-widget img');
    await page.keyboard.down('Control');await page.keyboard.press('Home');await page.keyboard.up('Control');
    for(let i=0;i<6;i++)await page.keyboard.press('ArrowRight');
    await page.$eval('input[data-note-upload]',(input,rows)=>{
      if(!input.multiple)throw Error('Multiple file selection is disabled');
      const transfer=new DataTransfer();
      for(const [name,body] of rows)transfer.items.add(new File([body],name));
      input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
    },samples);
    await count(samples.length);
    const ids=await page.$$eval('.cm-content .note-file-widget',els=>els.map(el=>el.dataset.noteFile));
    assert.equal(new Set(ids).size,samples.length);
    const text=await page.$eval('.cm-content',el=>el.textContent);
    assert(text.indexOf('before')<text.indexOf('记录.txt')&&text.lastIndexOf('记录.txt')<text.indexOf('after'));
    await read(ids[0],samples[0][1]);
    await page.click('[data-note-file="'+ids[1]+'"]');await button('上移');
    await page.waitForFunction(id=>document.querySelector('.cm-content .note-file-widget')?.dataset.noteFile===id,{},ids[1]);
    await button('撤销');
    await page.waitForFunction(id=>document.querySelector('.cm-content .note-file-widget')?.dataset.noteFile===id,{},ids[0]);
    await read(ids[4],samples[4][1]);
    await read(ids[3],source);
    await button('本篇附件 '+samples.length);
    await wait('dialog[open][aria-label="本篇附件"] .note-file-widget');
    assert.equal(await page.$$eval('dialog[open] .note-file-widget',rows=>rows.length),samples.length);
    await page.click('dialog[open] .note-file-widget');
    await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
    await page.click('[data-note-file="'+ids.at(-1)+'"]');
    await button('移除这一处');await count(samples.length-1);
    assert(await page.$('[data-note-file="'+ids[0]+'"]'));
    await button('撤销');await count(samples.length);
    await button('Markdown 源码');
    await page.waitForFunction(id=>document.querySelector('.cm-content').textContent.includes('/note-files/'+id),{},ids[0]);
    await button('Markdown 源码');await count(samples.length);
    await page.reload({waitUntil:'domcontentloaded'});
    await count(samples.length);
    await read(ids.at(-1),samples.at(-1)[1]);
    for(const width of [320,390,768,1440]){
      await fit(width);
      if(process.env.LIFE_OUTPUT&&(width===390||width===1440)){
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.screenshot({path:path.join(process.env.LIFE_OUTPUT,'attachment-'+width+'.png')});
      }
    }
    assert.deepEqual([uploads.length,reads.length,libraryReads,saved],[0,0,0,undefined]);
    console.log('Attachment insertion, duplicate names, undo, source, offline reload and mobile fit passed');

    online=true;
    await button('保存并同步');
    await page.waitForFunction(()=>document.querySelector('.notes-draft-status')?.textContent.includes('上传未确认'));
    assert.equal(saved,undefined);assert.deepEqual(uploads,ids.slice(0,2));
    await button('保存并同步');
    await page.waitForFunction(()=>location.search.includes('id=77'));
    assert.equal(saved.fileVersion,1);assert.equal(saved.kind,'memo');
    assert.deepEqual(uploads,[ids[0],ids[1],...ids.slice(1)]);
    assert(saved.content.includes('![图]('+image+')'));
    for(const [i,id] of ids.entries()){
      const {ref,bytes}=files.get(id);
      assert.equal(ref.name,samples[i][0]);assert.equal(bytes.toString(),samples[i][1]);
      assert(saved.content.includes('/note-files/'+id+' "'+ref.bytes+':'+ref.digest+'"'));
    }
    await page.goto(origins[1]+route+'77',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(n=>document.querySelectorAll('.note-file-widget').length===n,{},ids.length);
    assert.deepEqual(await page.$$eval('.note-file-widget',els=>els.map(el=>el.dataset.noteFile)),ids);
    assert.deepEqual(reads,[]);
    await read(ids[3],source);assert.deepEqual(reads,[ids[3]]);
    await button('继续编辑');
    await count(ids.length);
    await button('全部文件');
    await wait('dialog[open] .notes-row details');
    await fit(320);
    await page.type('dialog[open] input[type=search]','.txt');
    await page.waitForFunction(()=>document.querySelectorAll('dialog[open] .notes-row').length===2);
    await page.click('dialog[open] summary');
    await wait('dialog[open] a[href="/blog/notes/memo?id=77"]');
    assert.deepEqual(reads,[ids[3]]);
    await button('插入正文');await count(ids.length+1);
    await page.click('[data-note-file="'+ids[0]+'"]');await button('移除这一处');
    await count(ids.length);await button('撤销');await count(ids.length+1);
    await button('设置');
    let warned=false;
    page.once('dialog',async d=>{warned=d.message().includes('私人附件');await d.accept();});
    await button('复制为文章');
    await page.waitForFunction(()=>location.pathname.includes('articles')&&document.querySelector('.cm-content')?.textContent.includes('before'));
    assert(warned);
    const article=await page.$eval('.cm-content',el=>el.textContent);
    assert(!article.includes('/note-files/')&&!samples.some(([name])=>article.includes(name)));
    assert.deepEqual(errors,[]);
    console.log('Multipart integrity, confirmed-only sync, retry, isolated browser storage, private reads and file library passed');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>sites.forEach(host=>host.close()));
