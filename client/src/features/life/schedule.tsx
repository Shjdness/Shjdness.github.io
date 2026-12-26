import {ReminderControl} from './reminder-host';
import {exportEvent} from './event-reminders';
import type {Occurrence} from './agenda';
import {EventPhotos,type Photo} from './event-photos';
import {rememberNoteImage,validateImageFile} from '../../page/note-media';
import {useEffect,useRef,useState} from 'react';
import {Link} from 'wouter';
import {getCookie} from 'typescript-cookie';
import {accountIdFromToken,enqueueMutation,getCached,getSyncQueue,setCached} from '../../data/local-first';
import {categories,maxEventImages,dayMs,validEvent,type EventChange,type ScheduleEvent} from '../../../../server/src/utils/life-events';
import {CLOUD_REFRESH_EVENT,lifeApi,type DailyBasic,type LifeTodo} from './model';
import {assertCurrentAccount,mergePendingBasicDays} from './sync';
import {agendaFor,datesOf,dayOf,midnight,overlay,preview,timeOf,type Row} from './agenda';
import type {TodoStore} from './todos';
import './schedule.css';

type Snapshot={events:ScheduleEvent[];basics:DailyBasic[]};
type Page=Snapshot&{ownerId:number;after:string|null};
export const agendaUrl=(date:string)=>'/life/calendar?view=agenda&date='+date;
const refresh=()=>window.dispatchEvent(new Event(CLOUD_REFRESH_EVENT));
export function useClock(){
 const [now,setNow]=useState(Date.now);
 useEffect(()=>{const tick=()=>setNow(Date.now());const id=setInterval(tick,30000);window.addEventListener('focus',tick);
 return()=>{clearInterval(id);window.removeEventListener('focus',tick)}},[]);
 return now;
}
export function useSchedule(month:string){
 const [state,set]=useState<Snapshot&{month:string;status:string}>();
 useEffect(()=>{
   let active=true,version=0;
   const token=getCookie('token'),owner=accountIdFromToken(token),key='life:events:'+month;
   const load=async()=>{
     if(!owner)return;
     const n=++version;
     const current=()=>active&&n===version&&token===getCookie('token');
     const apply=async(s:Snapshot,status:string)=>{
       const queue=await getSyncQueue(owner);
       const events=overlay(s.events,queue.filter(i=>i.entity==='event'&&i.status!=='conflict').map(i=>i.payload as EventChange));
       const basics=(await mergePendingBasicDays(datesOf(month),s.basics,s.basics,owner,queue)).flat();
       if(current())set({month,events,basics,status});
     };
     let cached:Snapshot|undefined;
     try{
       cached=(await getCached<Snapshot>(key,owner))?.value;
       if(n===1||(await getSyncQueue(owner)).some(i=>i.entity==='event'))await apply(cached??{events:[],basics:[]},cached?'本机缓存':'读取中…');
       let after:string|null=null;
       const next:Snapshot={events:[],basics:[]};
       for(let page=0;page<25;page++){
         if(!current())return;
         const data:Page=await lifeApi<Page>('/life/events?month='+month+(after?'&after='+encodeURIComponent(after):''));
         if(data.ownerId!==owner||!Array.isArray(data.events)||!Array.isArray(data.basics))throw Error();
         next.events.push(...data.events);next.basics.push(...data.basics);
         after=data.after;
         if(!after)break;
       }
       if(!current())return;
       await apply(next,after?'本月记录超过 2500 项，部分未显示':'');
       if(current()&&!after)await setCached(key,next,owner);
     }catch{
       if(current())await apply(cached??{events:[],basics:[]},cached?'离线 · 显示本机记录':'暂未读取云端日程').catch(()=>{if(current())set({month,events:[],basics:[],status:'读取失败'})});
     }
   };
   void load();window.addEventListener(CLOUD_REFRESH_EVENT,load);
   return()=>{active=false;window.removeEventListener(CLOUD_REFRESH_EVENT,load)};
 },[month]);
 return state?.month===month?state:{events:[],basics:[],status:'读取中…'};
}
export function ReadStatus({status}:{status:string}){
 return status?<span role="status" className="life-data-notice">{status} {!['本机缓存','读取中…'].includes(status)&&<button onClick={refresh}>重试</button>}</span>:null;
}
function countdown(e:ScheduleEvent,now:number){
 if(e.allDay||now>=e.endAt)return '';
 if(now>=e.startAt)return '进行中';
 const m=Math.ceil((e.startAt-now)/60000);
 return m>1440?'':(m>=60?Math.floor(m/60)+'小时':'')+(m%60?m%60+'分钟':'')+'后开始';
}
export function Rows({rows,now,open}:{rows:Row[];now:number;open:(e:ScheduleEvent)=>void}){
 return <div className="agenda-rows">{rows.map(row=>{
   const event=row.event;
   const tag=event&&!row.done?countdown(event,now):'';
   const body=<><i data-kind={row.category}/><time>{row.time}</time><span>{row.done?'✓ ':row.priority?'★ ':''}{row.title}
    {!!event?.imageIds?.length&&<small>图片 × {event.imageIds.length}</small>}
    {event?.repeatRule&&event.repeatRule!=='none'&&<small>重复日程</small>}
    {event?.location&&<small>{event.location}</small>}
    {event&&row.todo&&row.todo.content!==row.title&&<small>关联 · {row.todo.content}</small>}</span>{tag&&<em>{tag}</em>}</>;
   return event?<button key={row.key} data-done={row.done} onClick={()=>open(event)}>{body}</button>:<Link key={row.key} data-done={row.done} href={row.href!}>{body}</Link>;
 })}</div>
}
export type Editor={date:string;event?:ScheduleEvent;todo?:LifeTodo};
export function EventEditor({editor,store,close,go}:{editor:Editor;store:TodoStore;close:()=>void;go:(date:string)=>void}){
 const {date,todo}=editor;
 const occurrence=editor.event as Occurrence|undefined;
 const e=occurrence?.series??occurrence;
 const [rule,setRule]=useState(e?.repeatRule??'none');
 const [until,setUntil]=useState(e?.repeatUntil?dayOf(e.repeatUntil):'');
 const [alarm,setAlarm]=useState(String(e?.reminder??''));
 const repeating=!!e?.repeatRule&&e.repeatRule!=='none';
 const dialog=useRef<HTMLDialogElement>(null);
 const [owner]=useState(()=>accountIdFromToken(getCookie('token')));
 const [title,setTitle]=useState(e?.content??todo?.content.slice(0,240)??'');
 const [category,categorySet]=useState(e?.category??'个人');
 const [all,setAll]=useState(!!e?.allDay);
 const [start,setStart]=useState(e?dayOf(e.startAt):date);
 const [end,setEnd]=useState(e?dayOf(e.endAt-(e.allDay?1:0)):date);
 const [from,setFrom]=useState(e&&!e.allDay?timeOf(e.startAt):'');
 const [to,setTo]=useState(e&&!e.allDay?timeOf(e.endAt):'');
 const [link,setLink]=useState(e?.todoId??todo?.id??0);
 const [notes,setNotes]=useState(e?.notes??''),[place,setPlace]=useState(e?.location??'');
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [mode,setMode]=useState<'event'|'task'>('event');
 const [photos,setPhotos]=useState<Photo[]>(()=>e?.imageIds?.map(id=>({id}))??[]);
 const addPhotos=(files:File[])=>{
   if(busy||!files.length)return;
   try{
     if(photos.length+files.length>maxEventImages)throw Error('最多添加 6 张图片。');
     files.forEach(validateImageFile);
     setPhotos([...photos,...files.map(file=>({file,id:crypto.randomUUID()}))]);
     setError('');
   }catch(reason){setError(reason instanceof Error?reason.message:'无法添加图片')}
 };
 const [due,setDue]=useState(date);
 useEffect(()=>{const d=dialog.current!;d.showModal();return()=>d.close()},[]);
 const prioritize=async()=>{
   if(!owner||!e||busy)return;
   setBusy(true);
   try{
    assertCurrentAccount(owner);
    const date=dayOf(occurrence?.startAt??e.startAt);
    const payload={localId:-Date.now(),clientKey:'event:'+e.id+':'+date,date,content:e.content,todoId:e.todoId,sortOrder:3};
    const queue=await getSyncQueue(owner);
    if(queue.some(i=>i.entity==='event'&&(i.payload as EventChange).id===e.id))throw Error('请先同步这条日程。');
    const existing=await lifeApi<DailyBasic[]>('/life/basics?from='+date+'&to='+date);
    assertCurrentAccount(owner);
    if(!existing.some(b=>b.clientKey===payload.clientKey||b.content===e.content||(e.todoId&&b.todoId===e.todoId))){
      if(existing.length>=3)throw Error('当天已排满三件事。');
      await enqueueMutation('basic','create',payload,owner);
    }
    close();refresh();go(date);
   }catch(reason){setBusy(false);setError(reason instanceof Error?reason.message:'暂时无法安排')}
 };
 const save=async(remove:boolean)=>{
  if(busy||!owner)return;
  if(remove&&!window.confirm(repeating?'删除整组重复日程？关联待办将保留。':'删除此日程？关联待办将保留。'))return;
  setBusy(true);
  try{
    assertCurrentAccount(owner);
    if(mode==='task'){
      if(!title.trim())throw Error('请填写待办');
      store.add(title,'task',due?new Date(midnight(due)+dayMs-1000).toISOString():null);
      close();if(due)go(due);return;
    }
    const change:EventChange={
     ...(remove&&e?e:{id:e?.id??crypto.randomUUID(),content:title.trim(),category,allDay:Number(all),location:place.trim(),notes:notes.trim(),todoId:link||null,
       startAt:all?midnight(start):Date.parse(start+'T'+from+':00+08:00'),
       endAt:all?midnight(end)+dayMs:Date.parse(end+'T'+to+':00+08:00')}),
     repeatRule:rule,repeatUntil:rule!=='none'&&until?midnight(until)+dayMs-1:null,
     reminder:alarm===''?null:Number(alarm),
     imageIds:remove?[]:photos.map(p=>p.id),
     base:e?.revision??null,revision:crypto.randomUUID(),remove
    };
    if(rule!=='none'&&(change.endAt-change.startAt>dayMs||change.repeatUntil!=null&&change.repeatUntil<change.startAt))throw Error('重复日程每次最多 24 小时，重复截止日不能早于首次开始日期。');
    if(!validEvent(change))throw Error('请填写标题，并确认结束晚于开始，跨度不超过 366 天。');
    if(!remove)for(const photo of photos){
      if(!photo.file)continue;
      const token=getCookie('token');
      if(!token)throw Error('请登录后保存');
      await rememberNoteImage(owner,token,photo.file,photo.id);
    }
    assertCurrentAccount(owner);
    await enqueueMutation('event',remove?'delete':e?'update':'create',change,owner);
    assertCurrentAccount(owner);close();refresh();if(!remove)go(start);
  }catch(reason){setBusy(false);setError(reason instanceof Error?reason.message:'无法保存，请重试')}
 };
 const changed=e&&(rule!==(e.repeatRule??'none')||until!==(e.repeatUntil?dayOf(e.repeatUntil):'')||alarm!==String(e.reminder??'')||notes!==e.notes||place!==e.location||category!==e.category||all!==!!e.allDay||
   JSON.stringify(photos.map(p=>p.id))!==JSON.stringify(e.imageIds??[])||e.content!==title||e.todoId!==(link||null)||
   dayOf(e.startAt)!==start||dayOf(e.endAt-(e.allDay?1:0))!==end||(!all&&(from!==timeOf(e.startAt)||to!==timeOf(e.endAt))));
 const dates={type:'date',min:'2000-01-01',max:'2100-12-31',required:true};
 return <dialog ref={dialog} className="event-dialog" aria-label={e?'编辑日程':'新建'} onCancel={ev=>{ev.preventDefault();if(!busy)close()}}>
 <form onPaste={ev=>{
   if(mode!=='event')return;
   const files=Array.from(ev.clipboardData.files);
   if(files.length){ev.preventDefault();addPhotos(files)}
 }} onSubmit={ev=>{ev.preventDefault();void save(false)}}>
 <header><button type="button" disabled={busy} onClick={close}>取消</button><strong>{e?'编辑日程':'新建'+(mode==='event'?'日程':'待办')}</strong><button className="schedule-primary" disabled={busy||!title.trim()}>保存</button></header>
 {!e&&!todo&&<div className="schedule-tabs">{(['event','task'] as const).map(m=><button key={m} type="button" aria-pressed={mode===m} disabled={busy} onClick={()=>{if(m!==mode&&photos.length)return setError("请先保存日程或移除附件，再切换到待办。");setError("");setMode(m)}}>{m==='event'?'日程':'待办'}</button>)}</div>}
 <label className="event-field">事项名称<input aria-label="事项名称" autoFocus required maxLength={240} value={title} onChange={a=>setTitle(a.target.value)}/></label>
 {mode==='task'?<label>截止日期<input {...dates} required={false} value={due} onChange={a=>setDue(a.target.value)}/></label>:<>
 <div className="schedule-tabs">{categories.map(c=><button key={c} type="button" aria-pressed={c===category} onClick={()=>categorySet(c)}><i data-kind={c}/>{c}</button>)}</div>
 <label>全天<input type="checkbox" checked={all} onChange={a=>setAll(a.target.checked)}/></label>
 <div className="event-time">开始<input {...dates} aria-label="开始日期" value={start} onChange={a=>{if(start===end||a.target.value>end)setEnd(a.target.value);setStart(a.target.value)}}/>{!all&&<input aria-label="开始时间" type="time" required value={from} onChange={a=>setFrom(a.target.value)}/>}</div>
 <div className="event-time">结束<input {...dates} aria-label="结束日期" value={end} onChange={a=>setEnd(a.target.value)}/>{!all&&<input aria-label="结束时间" type="time" required value={to} onChange={a=>setTo(a.target.value)}/>}</div>
 {repeating&&<small>正在编辑整组日程。开始和结束为首次发生时间。</small>}
 <div className="event-options"><label>重复<select aria-label="重复" value={rule} onChange={a=>setRule(a.target.value)}>
 {Object.entries({none:'不重复',daily:'每天',weekly:'每周',monthly:'每月',yearly:'每年'}).map(([v,name])=><option key={v} value={v}>{name}</option>)}
 </select></label>
 <label>提醒<select aria-label="提醒" value={alarm} onChange={a=>setAlarm(a.target.value)}>
 <option value="">不提醒</option><option value="0">{all?'当天 09:00':'开始时'}</option>
 {[5,15,30,60,1440].map(value=><option value={value} key={value}>提前 {value===1440?'1 天':value===60?'1 小时':value+' 分钟'}</option>)}
 </select></label></div>
 {rule!=='none'&&<><label>重复截止<input {...dates} required={false} aria-label="重复截止" min={start} value={until} onChange={a=>setUntil(a.target.value)}/></label>
 <small>可留空。遇到没有该日期的月份会跳过。</small></>}
 {alarm!==''&&owner&&<div className="event-notify">{all&&<small>全天提醒按北京时间 09:00 计算。</small>}<ReminderControl owner={owner}/></div>}
 {e&&<button type="button" disabled={busy||changed} onClick={()=>exportEvent(e)}>导出到系统日历 (.ics)</button>}
 <label>关联待办<select value={link} onChange={a=>{const id=Number(a.target.value);setLink(id);if(!title)setTitle(store.items.find(t=>t.id===id)?.content.slice(0,240)??'')}}>
 <option value={0}>不关联</option>{!!link&&!store.items.some(t=>t.id===link)&&<option value={link}>原关联待办</option>}
 {store.items.filter(t=>t.id>0&&((t.type==='task'&&!t.completed)||t.id===link)).map(t=><option key={t.id} value={t.id}>{t.content}</option>)}</select></label>
 <label className="event-field">地点<input aria-label="地点" maxLength={160} value={place} onChange={a=>setPlace(a.target.value)}/></label>
 <label className="event-field">备注<textarea aria-label="备注" maxLength={2000} value={notes} onChange={a=>setNotes(a.target.value)}/></label>
 {owner&&<EventPhotos owner={owner} photos={photos} busy={busy} add={addPhotos} remove={id=>{setPhotos(photos.filter(p=>p.id!==id));setError('')}}/>}
 {e&&<button type="button" disabled={busy||changed} onClick={()=>void prioritize()}>加入开始当天的三件事</button>}
 {e&&<button type="button" className="life-task-overdue" disabled={busy} onClick={()=>void save(true)}>{repeating?'删除整组日程':'删除日程'}</button>}
 </>}
 {error&&<p role="alert">{error}</p>}
 </form></dialog>
}
export function useTodaySchedule(store:TodoStore,date:string){
 const data=useSchedule(date.slice(0,7));
 const rows=agendaFor(date,data.events,data.basics,store.items).filter(r=>r.event||r.time.includes("截止"));
 return {date,rows,data};
}
export function TodaySchedule({agenda,now,open}:{agenda:ReturnType<typeof useTodaySchedule>;now:number;open:(editor:Editor)=>void}){
 const {date,rows,data}=agenda;
 return <section id="today-schedule" className="schedule-preview"><header><h2>今日日程</h2><Link href={agendaUrl(date)}>查看全部{rows.length>4?' ('+rows.length+')':''} ›</Link></header>
 <ReadStatus status={data.status}/><Rows rows={preview(rows,now)} now={now} open={event=>open({event,date})}/>
 <button className="schedule-add" onClick={()=>open({date})}>＋ 添加日程</button></section>
}
