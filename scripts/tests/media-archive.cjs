const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const puppeteer=require('puppeteer');
const base=process.env.WORKSPACE_QA_URL;
const os=require('node:os');
if(new URL(base).hostname!=='127.0.0.1')throw Error('Only local fixtures allowed');
(async()=>{
 const image=await fs.readFile(path.resolve(process.env.LIFE_DIST||'client/dist','avatar.jpg'));
 const item={id:crypto.randomUUID(),digest:require('node:crypto').createHash('sha256').update(image).digest('hex'),bytes:image.length,mime:'image/jpeg',name:'示例图片.jpg',createdAt:1,used:false,archived:false};
 let files=1,code='',backup,uploaded=0;
 const output=process.env.LIFE_OUTPUT||await fs.mkdtemp(path.join(os.tmpdir(),'archive-check-'));await fs.mkdir(output,{recursive:true});
 for(const width of [1366,320]){
 const browser=await puppeteer.launch({executablePath:process.env.EDGE_BIN,headless:true});
 try{
 const page=await browser.newPage();
 const errors=[];
 page.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
 page.on('dialog',d=>d.accept());
 await page.setViewport({width,height:820});
 await page.setCookie({name:'token',value:'x.eyJpZCI6MX0.x',url:base});
 await page.setRequestInterception(true);
 await page.setBypassServiceWorker(true);
 page.on('request',async req=>{
    const u=new URL(req.url());
    if(u.origin===base||['data:','blob:'].includes(u.protocol))return req.continue();
    if(!u.hostname.endsWith('workers.dev'))return req.abort();
    const headers={'access-control-allow-origin':base,'access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,OPTIONS'};
    const json=b=>req.respond({status:200,headers,body:JSON.stringify(b),contentType:'application/json'});
    if(req.method()==='OPTIONS')return req.respond({status:204,headers});
    switch(u.pathname){
      case '/user/profile':return json({id:1,role:'owner',username:'QA',permission:true,canWrite:true});
      case '/notes-backups/settings':return json({available:true,paused:false,automatic:true});
      case '/notes-backups/':return json({backups:[],next:null});
      case '/media/inventory':return json({items:files?[item]:[],ownerId:1,account:'fixture',next:null});
      case '/media/archive':item.archived=JSON.parse(req.postData()).archive;return json({ownerId:1,updated:[item.id]});
      case '/media/':uploaded++;files=1;return json({id:item.id});
      case '/media/'+item.id:return req.respond({status:200,headers,contentType:item.mime,body:image});
      default:return json({notes:[],next:null,items:[],data:[]});
    }
 });
 const click=async label=>{
    const button=await page.waitForFunction(name=>[...document.querySelectorAll('button,summary')].find(b=>b.textContent.includes(name)&&b.offsetWidth&&!b.disabled),{timeout:8000},label);
    await button.asElement().click();
 };
 const wait=async text=>page.waitForFunction(t=>document.querySelector('.media-vault output')?.textContent.includes(t),{timeout:9500},text);
 await page.goto(base+'/blog/notes/',{waitUntil:'domcontentloaded'});
 await page.waitForSelector('.stellar-sections a[href*="panel=backup"]',{visible:true});
 await page.click('.stellar-sections a[href*="panel=backup"]');await click('原图备份与整理');await click('清单快查');await click('跨设备核验');await wait('全部通过');
 const stamp=await page.$eval('.media-vault output',el=>el.textContent.slice(-16));
 if(code)assert.equal(code,stamp);code=stamp;
 await page.screenshot({path:path.join(output,'media-'+width+'.png')});
 assert.equal(await page.$eval('.media-vault',el=>el.scrollWidth<=el.clientWidth+1),true);
 for(const input of await page.$$('.media-vault input[type=password]'))await input.type('synthetic-password');
 if(width>360){
   await click('加密第');await page.waitForSelector('.media-vault a[download]',{timeout:9000});
   const arr=await page.$eval('.media-vault a[download]',async a=>[...new Uint8Array(await (await fetch(a.href)).arrayBuffer())]);
   backup=path.join(output,'synthetic.gtimg');await fs.writeFile(backup,Buffer.from(arr));
   await page.click('.media-list input');await click('归档所选');await wait('已归档 1');await click('已归档');await page.click('.media-list input');await click('移回图片库');await wait('已移回 1');
 }else{
   files=0;
   const input=await page.$('.media-vault input[type=file]');await input.uploadFile(backup);await wait('已补回并复核 1');
   await input.uploadFile(backup);await wait('云端内容一致');assert.equal(uploaded,1);
 }
 assert.deepEqual(errors,[]);console.log('passed',width);
 }finally{await browser.close()}
 }
})().catch(e=>{console.error(e);process.exitCode=1});
