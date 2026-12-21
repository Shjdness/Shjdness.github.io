const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const Module=require('node:module');
const load=Module._load;
Module._load=function(id,...args){return load.call(this,id==='yargs/yargs'?'yargs':id,...args);};
const puppeteer=Module.createRequire(path.resolve('package.json'))('puppeteer');
const dist=path.resolve(process.env.LIFE_DIST||'client/dist');
const contentTypes={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.jpg':'image/jpeg','.svg':'image/svg+xml','.png':'image/png'};
const host=http.createServer(async (req,res)=>{
  const route=new URL(req.url,'http://localhost').pathname,file=path.join(dist,path.extname(route)?route:'index.html');
  try{const data=await fs.readFile(file);res.writeHead(200,{'content-type':contentTypes[path.extname(file)]??'application/octet-stream'}).end(data);}catch{res.writeHead(404).end();}
});
const profile={id:42,role:'owner',username:'合成账号',avatar:'/avatar.jpg',canWrite:true};
const dayAt=(shift)=>new Date(Date.now()+8*3600000+shift*86400000).toISOString().slice(0,10);
const today=dayAt(0),tomorrow=dayAt(1),after=dayAt(2);
const tasks=[{id:4,content:'合成待办',type:'task',completed:0,deadlineAt:today+'T23:59:59+08:00'},{id:6,content:'合成逾期任务',type:'task',completed:0,deadlineAt:dayAt(-1)+'T18:00:00+08:00'},{id:7,content:'合成明日截止',type:'task',completed:0,deadlineAt:tomorrow+'T20:00:00+08:00'}];

let basics=[],pendingNetwork=false,stage='initial';
let holdRetry=false,blockedRetry;
let events=[],writes=0;const uploads=[];
const output=path.resolve(process.env.LIFE_OUTPUT||'../../outputs/life-agenda-2026-12-14');
(async()=>{
  await fs.mkdir(output,{recursive:true});
  await new Promise(resolve=>host.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+host.address().port;
  const browser=await puppeteer.launch({executablePath:process.env.EDGE_BIN||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,protocolTimeout:18000,timeout:12000,dumpio:!!process.env.DEBUG_EDGE});
  console.log('launched');const page=await browser.newPage();
  const calls=[],errors=[];
  const go=route=>page.goto(base+route,{waitUntil:'domcontentloaded'});
  const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:14000});
  const verify=async(selector,value)=>page.waitForFunction((css,wanted)=>[...document.querySelectorAll(css)].some(node=>node.getClientRects().length&&node.textContent.includes(wanted)),{timeout:14000},selector,value);
  const exact=async(selector,caption)=>(await page.waitForFunction((css,value)=>[...document.querySelectorAll(css)].find(node=>node.getClientRects().length&&!node.disabled&&node.textContent.trim()===value),{timeout:14000},selector,caption)).asElement();
  const shot=async filename=>{
    await page.evaluate(()=>Promise.all([...document.querySelectorAll('.stellar-brand img,.stellar-art')].map(image=>image.decode())));
    return page.screenshot({path:path.join(output,filename)});
  };
  try{
    page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',dialog=>dialog.accept());
    await page.emulateTimezone('Asia/Shanghai');
    await page.exposeFunction('mockMediaUpload',id=>uploads.push(id));
    await page.evaluateOnNewDocument(p=>{
      if(location.hostname!=='127.0.0.1')return;
      const request=window.fetch;
      window.fetch=async (url,options)=>{
        if(typeof url==='string'&&url.endsWith('/media/')&&options?.body instanceof FormData){
          const id=options.body.get('id');
          if(!id||!options.body.get('file')?.size)throw Error('Missing image');
          await window.mockMediaUpload(id);
          return Response.json({id});
        }
        return request(url,options);
      };
      document.cookie='token=fixture.'+btoa(JSON.stringify({id:p.id}))+'.fixture; Path=/';
      localStorage.setItem('shjdshy-life-profile',JSON.stringify(p));
    },profile);
    await page.setRequestInterception(true);
    page.on('request',async req=>{
      const url=new URL(req.url()),method=req.method();
      if(url.origin===base||['data:','blob:'].includes(url.protocol))return req.continue();
      if(url.href==='https://shjdness.github.io/avatar.jpg')return req.respond({contentType:'image/jpeg',body:await fs.readFile(path.join(dist,'avatar.jpg'))});
      if(url.hostname!=='rin-server.1322589722.workers.dev')return req.abort();
      const headers={'access-control-allow-origin':base,'access-control-allow-headers':'Authorization, Content-Type','access-control-allow-methods':'GET, POST, DELETE, OPTIONS'};
      const reply=(body,status=200)=>req.respond({status,headers,body:JSON.stringify(body),contentType:'application/json'});
      if(method==='OPTIONS')return req.respond({status:204,headers});
      const route=url.pathname.replace(/\/$/,'');
      const input=req.postData()?JSON.parse(req.postData()):{};
      calls.push({method,route});
      if(route==='/user/profile')return reply(profile);
      if(route==='/life/todos')return reply(tasks);
      if(route==='/life/todos/4'&&method==='POST'){Object.assign(tasks[0],input,{completed:Number(input.completed)});return reply('OK');}
      if(route==='/life/basics'&&method==='GET')return reply(basics.filter(item=>item.date>=url.searchParams.get('from')&&item.date<=url.searchParams.get('to')));
      if(route==='/life/basics'&&method==='POST'){basics.push({...input,id:91,completed:0,revision:0});return reply({insertedId:91});}
      if(route==='/life/basics/91'&&method==='DELETE'){basics=[];return reply('OK');}
      if(route==='/life/events'){
        if(pendingNetwork){
          if(holdRetry&&method==='POST') { blockedRetry=req; return; }
          return req.abort('internetdisconnected');
        }
        if(method==='POST'){
          writes++;events=events.filter(e=>e.id!==input.id);
          if(!input.remove)events.push(input);
          return reply({revision:input.revision});
        }
        return reply({ownerId:42,events,basics,after:null});
      }
      return reply({});
    });

    const click=async text=>{console.log(stage,text);await (await exact('button,a',text)).click()};
    const fillTimes=async()=>{
      for(const [label,value] of [['开始时间','09:00'],['结束时间','10:00']]){
        const field='[aria-label="'+label+'"]';
        assert.equal(await page.$eval(field,el=>el.value),'');
        await page.$eval(field,(el,time)=>{
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,time);
          el.dispatchEvent(new Event('input',{bubbles:true}));
        },value);
      }
    };
    const fit=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('dialog[open],.schedule-grid,.today-stack')].every(el=>el.scrollWidth<=el.clientWidth+1)));
    await page.setViewport({width:1440,height:950});
    stage='month';await go('/life/calendar');await verify('.agenda-rows','合成待办');
    await click('＋ 新建');await wait('dialog[open]');await page.type('[aria-label=事项名称]','会议安排');
    await fillTimes();
    await (await page.$('.event-photos input')).uploadFile(path.join(dist,'avatar.jpg'));
    await wait('.event-photos li img');await page.click('[aria-label="预览附件 1"]');
    await wait('.event-photos dialog img');await click('关闭原图');
    await page.evaluate(()=>{
      const items=new DataTransfer();
      items.items.add(new File([new Uint8Array([0])],'extra.png',{type:'image/png'}));
      document.querySelector('[aria-label="备注"]').dispatchEvent(new ClipboardEvent('paste',{clipboardData:items,bubbles:true}));
    });
    await wait('[aria-label="移除附件 2"]');await click('保存');
    await verify('dialog [role=alert]','图片格式不正确');assert.equal(uploads.length,0);
    await page.click('[aria-label="移除附件 2"]');
    await fit();await shot('event-photo.png');
    await page.click('dialog input[type=checkbox]');await click('保存');
    await verify('.agenda-rows','会议安排');
    await page.waitForFunction(()=>!document.querySelector('.life-sync-status')&&!document.querySelector('.schedule-preview [role=status]')&&document.querySelector('.agenda-rows button'));
    stage='offline edit';pendingNetwork=true;
    await page.click('.agenda-rows button');await wait('dialog[open]');
    await wait('.event-photos li img');
    assert.equal(uploads.length,1);assert.deepEqual(events[0].imageIds,uploads);
    await page.type('[aria-label=地点]','会议室');await click('保存');
    await verify('.agenda-rows','会议室');holdRetry=true;await page.reload();
    await verify('.agenda-rows','会议室');
    for(let i=0;i<50&&!blockedRetry;i++)await new Promise(r=>setTimeout(r,100));
    assert.ok(blockedRetry,'offline edit should still be in the queue');
    pendingNetwork=false;
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await blockedRetry.abort('internetdisconnected');
    for(let i=0;i<50&&!events[0]?.location;i++)await new Promise(r=>setTimeout(r,100));
    assert.equal(events[0]?.location,'会议室');
    assert.deepEqual(events[0].imageIds,uploads);assert.equal(uploads.length,1);
    stage='delete';await page.click('.agenda-rows button');await click('删除日程');
    for(let i=0;i<50&&events.length;i++)await new Promise(r=>setTimeout(r,100));
    assert.equal(events.length,0);
    await page.reload();await verify('.agenda-rows','合成待办');
    assert.equal(await page.$('.agenda-rows button'),null);
    stage='repeat';await click('＋ 新建');await wait('dialog[open]');
    await page.type('[aria-label=事项名称]','重复验证');
    await fillTimes();
    await page.select('[aria-label="重复"]','weekly');await page.select('[aria-label="提醒"]','15');
    await wait('.event-notify');await fit();await click('保存');
    await verify('.agenda-rows','重复验证');
    await page.waitForFunction(()=>!document.querySelector('.life-sync-status'));
    await page.click('.agenda-rows button');await wait('dialog[open]');
    assert.equal(await page.$eval('[aria-label="重复"]',el=>el.value),'weekly');
    assert.equal(await page.$eval('[aria-label="提醒"]',el=>el.value),'15');
    await click('删除整组日程');
    for(let i=0;i<50&&events.length;i++)await new Promise(r=>setTimeout(r,100));
    assert.equal(events.length,0);
    stage='dense';
    events=Array.from({length:20},(_,i)=>({id:crypto.randomUUID(),revision:crypto.randomUUID(),content:'学习计划 '+i,category:'学习',startAt:Date.parse(today+'T00:00:00+08:00')+3600000*i,endAt:Date.parse(today+'T00:00:00+08:00')+3600000*(i+1),allDay:0,todoId:null,notes:'',location:''}));
    await page.reload();await verify('.agenda-rows','学习计划');
    assert.equal((await page.$$('.agenda-rows button,.agenda-rows a')).length,4);
    await fit();await shot('calendar.png');
    await click('日程');await verify('.schedule-list','学习计划 19');
    await page.type('input[type=search]','学习计划 19');
    await page.waitForFunction(()=>document.querySelectorAll('.agenda-rows button').length===1);
    await page.click('.agenda-rows button');await wait('dialog[open]');await click('加入开始当天的三件事');
    await page.waitForFunction(()=>!document.querySelector('dialog[open]'));await go('/life/todos');await verify('.daily-planner','学习计划 19');await verify('.agenda-rows','学习计划');
    await fit();await shot('todos.png');
    for(const width of [360,320]){
      stage='mobile '+width;await page.setViewport({width,height:800,isMobile:true,hasTouch:true});await verify(".today-stack","今日三件事");await new Promise(resolve=>setTimeout(resolve,400));await fit();await shot('todos-'+width+'.png');
      await go('/life/calendar');await verify('.agenda-rows','学习计划');await fit();await shot('calendar-'+width+'.png');
      await click('＋ 新建');await wait('dialog[open]');await (await page.$('.event-photos input')).uploadFile(path.join(dist,'avatar.jpg'));
      await wait('.event-photos li img');await fit();await shot('editor-'+width+'.png');
      await click('取消');await click('日程');await verify('.schedule-list','学习计划 19');await fit();await shot('agenda-'+width+'.png');
      await go('/life/todos');await verify('.daily-planner','学习计划 19');
    }
    await page.evaluate(()=>document.documentElement.setAttribute('data-color-mode','dark'));await new Promise(r=>setTimeout(r,400));await shot('todos-dark.png');await go('/life/pomodoro');await verify('.today-stack','今日三件事');
    assert.equal(writes,5);assert.deepEqual(errors,[]);console.log('passed',writes);
  }catch(error){console.log(await page.evaluate(()=>{const rows=[];let el=document.querySelector('.today-stack,.schedule-grid');while(el){rows.push([el.tagName,el.className,el.clientWidth,el.scrollWidth,getComputedStyle(el).padding]);el=el.parentElement}return rows}));await shot('failure.png');console.error(stage,page.url(),calls.slice(-10),errors,error);process.exitCode=1;}
  finally{await browser.close();host.close();}
})().catch(error=>{console.error(error);host.close();process.exitCode=1;});
