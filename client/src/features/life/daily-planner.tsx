import {useEffect,useRef,useState} from 'react';
import {getCookie} from 'typescript-cookie';
import {accountIdFromToken,enqueueMutation,getCached,getSyncQueue,setCached} from '../../data/local-first';
import {isoDayParam,CLOUD_REFRESH_EVENT,lifeApi,shanghaiDay,type DailyBasic} from './model';
import {assertCurrentAccount,createForAccount,mergePendingBasics,normalizeBasics,rememberLocalId,resolveBasicId} from './sync';
import {patchCalendarCache} from './habits';
import type {TodoStore} from './todos';
import {notesRequest} from '../../page/notes-api';
import {nextAction,planCollection} from '../../page/note-plans';
import {collectionPrefix} from '../../page/note-collections';

type PlannerProps={onSchedule:(day:string,todo:TodoStore['items'][number])=>void;initialDate?:string;fromPlan?:string;todoStore:TodoStore;initialTodo?:number;onPlanned:(value:{date:string;ids:number[]})=>void};
export function DailyBasicsPlanner(props:PlannerProps){
 const owner=accountIdFromToken(getCookie('token'));
 return owner?<PlannerOwner key={`${owner}:${props.initialDate??''}:${props.initialTodo??''}`} owner={owner} {...props}/>:null;
}
function PlannerOwner({owner,onSchedule,initialDate,fromPlan,todoStore,initialTodo,onPlanned}:PlannerProps&{owner:number}){
 const [selected,setSelected]=useState(initialDate),[today,setToday]=useState(shanghaiDay),[drafts,setDrafts]=useState<Record<string,string>>({});
 const [planStatus,setPlanStatus]=useState('');
 useEffect(()=>{const timer=window.setInterval(()=>setToday(shanghaiDay()),60000);return()=>window.clearInterval(timer);},[]);
 const days=[0,1,2].map(n=>new Date(Date.parse(today+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)),date=selected??today;
 useEffect(()=>{
  const token=getCookie('token');
  if(!token||!fromPlan)return;
  const controller=new AbortController(),target=initialDate??shanghaiDay();
  void notesRequest<{content:string;tags:string[]}>(token,'/'+fromPlan,{signal:controller.signal}).then(note=>{
   if(controller.signal.aborted||getCookie('token')!==token)return;
   const action=note.tags.includes(collectionPrefix+planCollection)?nextAction(note.content):undefined;
   if(action)setDrafts(previous=>target in previous?previous:{...previous,[target]:action});
   else setPlanStatus('请先在周期计划填写下一步。');
  }).catch(()=>{if(!controller.signal.aborted)setPlanStatus('暂时无法读取计划，可继续手动安排。');});
  return ()=>controller.abort();
 },[fromPlan,initialDate]);
 // Per-date composer buffers survive tab changes; existing local/queued records
 // remain in their original account/date cache, never moved by merely browsing.
 return <section className="today-basics daily-planner" id="daily-plan"><header><h2>{date===today?'今日三件事':'每日三件事'}</h2></header>
  <nav aria-label="安排日期">{days.map((day,i)=><button key={day} aria-pressed={day===date} onClick={()=>setSelected(i===0?undefined:day)}>{['今天','明天','后天'][i]}</button>)}<input type="date" aria-label="指定安排日期" min="2000-01-01" max="2100-12-31" value={date} onChange={e=>{if(e.target.validity.valid)setSelected(isoDayParam(e.target.value))}}/></nav>
  <p className="daily-plan-date">{new Date(date+'T12:00:00Z').toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'long',day:'numeric',weekday:'long'})}</p>
  {planStatus&&<p role="status">{planStatus}</p>}
  <PlanDay onSchedule={onSchedule} key={date} owner={owner} date={date} days={days} draft={drafts[date]??''} setDraft={value=>setDrafts(current=>({...current,[date]:value}))}
    todoStore={todoStore} initialTodo={initialTodo} onPlanned={onPlanned}/>
 </section>;
}
function PlanDay({owner,onSchedule,date,days,draft,setDraft,todoStore,initialTodo,onPlanned}:{onSchedule:PlannerProps['onSchedule'];owner:number;date:string;days:string[];draft:string;setDraft:(s:string)=>void;todoStore:TodoStore;initialTodo?:number;onPlanned:PlannerProps['onPlanned']}){
 const [items,setItems]=useState<DailyBasic[]>([]),[selectedTodo,setSelectedTodo]=useState<number|null>(initialTodo??null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const byId=new Map(todoStore.items.map(todo=>[todo.id,todo]));
 const todos=todoStore.items.filter(todo=>todo.type==='task'&&!todo.completed&&todo.id>0&&!items.some(item=>item.todoId===todo.id));
 const selected=selectedTodo===null?undefined:todos.find(todo=>todo.id===selectedTodo);
 const content=(selected?.content.slice(0,240)??draft).trim();
 useEffect(()=>{onPlanned({date,ids:items.flatMap(item=>item.todoId?[item.todoId]:[])});},[date,items,onPlanned]);
 const current=useRef(items),working=useRef(false),epoch=useRef(0),alive=useRef(true);
 const apply=(next:DailyBasic[])=>{current.current=normalizeBasics(next);if(alive.current)setItems(current.current);};
 const persist=async(next:DailyBasic[])=>{
  assertCurrentAccount(owner);const normalized=normalizeBasics(next);await setCached(`life:basics:${date}`,normalized);assertCurrentAccount(owner);
  await patchCalendarCache(date,value=>({...value,basics:[...value.basics.filter(i=>i.date!==date),...normalized]}),owner);assertCurrentAccount(owner);apply(normalized);
 };
 const load=async()=>{
  const version=epoch.current;
  try{
   const cached=await getCached<DailyBasic[]>(`life:basics:${date}`);assertCurrentAccount(owner);
   if(!alive.current||version!==epoch.current||working.current)return;if(cached)apply(cached.value);
   const cloud=await lifeApi<DailyBasic[]>(`/life/basics?from=${date}&to=${date}`);assertCurrentAccount(owner);
   const merged=await mergePendingBasics(date,cloud,cached?.value??[]);assertCurrentAccount(owner);
   if(alive.current&&version===epoch.current&&!working.current)await persist(merged);
  }catch{if(alive.current&&version===epoch.current)setNotice('暂未取得云端记录；已有本机内容保留。');}
 };
 useEffect(()=>{
  const token=getCookie('token');
  let active=true;
  const handler=()=>{
   if(!active||getCookie('token')!==token)return;
   void load();
  };
  alive.current=true;handler();window.addEventListener(CLOUD_REFRESH_EVENT,handler);
  return()=>{active=false;alive.current=false;epoch.current++;window.removeEventListener(CLOUD_REFRESH_EVENT,handler);};
 },[]);
 const perform=async(action:()=>Promise<void>)=>{
  if(working.current)return;working.current=true;epoch.current++;setBusy(true);setNotice('');
  try{assertCurrentAccount(owner);await action();}
  catch(error){if(alive.current)setNotice(error instanceof Error?error.message:'保存未确认，请保留当前内容');}
  finally{working.current=false;if(alive.current){setBusy(false);window.dispatchEvent(new Event(CLOUD_REFRESH_EVENT));}}
 };
 const create=()=>perform(async()=>{
  if(!content||current.current.length>=3)return;
  if(current.current.some(i=>i.content.trim().toLowerCase()===content.toLowerCase()||(selected&&i.todoId===selected.id)))throw Error('这个日期已有相同事项');
  const localId=-Date.now(),clientKey=crypto.randomUUID(),todoId=selected?.id??null;
  const next=[...current.current,{id:localId,date,content,completed:0,sortOrder:current.current.length,clientKey,todoId,revision:0}];
  const payload={localId,date,content,sortOrder:current.current.length,clientKey,todoId};
  const synced=await createForAccount({ownerId:owner,entity:'basic',payload,persist:()=>persist(next),
   send:()=>lifeApi<{insertedId:number}>('/life/basics',{method:'POST',body:JSON.stringify(payload)}),
   apply:async data=>{if(!data.insertedId)throw Error('保存未确认');await rememberLocalId('life:basic-id-map',localId,data.insertedId,owner);await persist(next.map(i=>i.id===localId?{...i,id:data.insertedId}:i));}});
  assertCurrentAccount(owner);setDraft('');if(alive.current){setSelectedTodo(null);setNotice(synced?'已保存':'已保存在本机，等待同步；跨设备冲突可在同步状态中核对。');}
 });
 const update=(item:DailyBasic,patch:{content?:string;completed?:boolean;sortOrder?:number})=>perform(async()=>{
  const next=current.current.map(i=>i.id===item.id?{...i,...patch,completed:patch.completed===undefined?i.completed:patch.completed?1:0}:i);
  await persist(next);const payload={id:item.id,...patch};
  try{const id=await resolveBasicId(item.id);const saved=await lifeApi<{revision?:number}>(`/life/basics/${id}`,{method:'POST',body:JSON.stringify(patch)});assertCurrentAccount(owner);if(saved?.revision!==undefined)await persist(current.current.map(i=>i.id===item.id?{...i,revision:saved.revision}:i));}
  catch{await enqueueMutation('basic','update',payload,owner);if(alive.current)setNotice('修改已保存在本机，等待同步。');}
 });
 const remove=(item:DailyBasic)=>{
  if(!window.confirm(`取消 ${date} 的这项安排？`))return;
  void perform(async()=>{await persist(current.current.filter(i=>i.id!==item.id));try{const id=await resolveBasicId(item.id);await lifeApi(`/life/basics/${id}`,{method:'DELETE'});assertCurrentAccount(owner);}catch{await enqueueMutation('basic','delete',{id:item.id},owner);}});
 };
 const move=(item:DailyBasic,target:string)=>perform(async()=>{
  const queued=await getSyncQueue();assertCurrentAccount(owner);
  if(item.id<1||queued.some(q=>q.entity==='basic'))throw Error('请先同步每日事项，再移动日期；原事项仍保留。');
  // Moving never optimistically deletes the source and is not blindly queued:
  // after a timeout the server may have moved it; refresh to reconcile first.
  try{await lifeApi(`/life/basics/${item.id}`,{method:'POST',body:JSON.stringify({date:target,baseRevision:item.revision??0})});}
  catch{throw Error('移动未确认或目标日期已满。原事项未在本机删除，请联网刷新核对；不会自动重试。');}
  assertCurrentAccount(owner);await persist(current.current.filter(i=>i.id!==item.id));
  const cached=await getCached<DailyBasic[]>(`life:basics:${target}`);assertCurrentAccount(owner);
  if(cached)await setCached(`life:basics:${target}`,normalizeBasics([...cached.value.filter(i=>i.id!==item.id),{...item,date:target,revision:(item.revision??0)+1}]));
  await patchCalendarCache(target,value=>({...value,basics:[...value.basics.filter(i=>i.id!==item.id),{...item,date:target}]}),owner);
  if(alive.current)setNotice('已移动，其他日期的安排未改变。');
 });
 const reorder=(item:DailyBasic,direction:-1|1)=>perform(async()=>{
  const queued=await getSyncQueue();assertCurrentAccount(owner);
  if(item.id<1||queued.some(q=>q.entity==='basic'))throw Error('请先同步每日事项，再调整顺序；原顺序仍保留。');
  await lifeApi(`/life/basics/${item.id}/reorder`,{method:'POST',body:JSON.stringify({direction})});assertCurrentAccount(owner);
  const cloud=await lifeApi<DailyBasic[]>(`/life/basics?from=${date}&to=${date}`);assertCurrentAccount(owner);await persist(cloud);
 });
 return <div className="daily-plan-day" aria-busy={busy}>
  <p className="daily-plan-progress">已安排 {items.length}/3 · 已完成 {items.filter(item=>(item.todoId?byId.get(item.todoId)?.completed:undefined)??item.completed).length}</p>
  {notice&&<p role="status">{notice} <button disabled={busy} onClick={()=>void load()}>刷新</button></p>}
  {items.map((item,index)=>{
    const todo=item.todoId?byId.get(item.todoId):undefined;
    const done=Boolean(todo?.completed??item.completed),title=todo?.content??item.content;
    return <article key={item.id}><div className="daily-plan-main"><button disabled={busy||Boolean(item.todoId&&(!todo||todo.type==='daily'||todo.type==='success'))} aria-label={(done?'取消完成：':'标记完成：')+title} aria-pressed={done} onClick={()=>{
      if(todo)todoStore.update(todo,{completed:!done,completedAt:done?null:new Date().toISOString()});
      else void update(item,{completed:!done});
    }}>{done?'✓':'○'}</button><span>{title}</span><button disabled={busy} aria-label="取消这天的安排" onClick={()=>remove(item)}>×</button></div>
    <details><summary>安排选项</summary><div className="daily-plan-actions"><button disabled={busy||Boolean(item.todoId&&!todo)} onClick={()=>{
      const edited=window.prompt('修改事项内容',title)?.trim();if(!edited||edited===title)return;
      if(todo)todoStore.update(todo,{content:edited.slice(0,500)});else void update(item,{content:edited.slice(0,240)});
    }}>编辑</button>{todo&&todo.id>0&&todo.type==='task'&&<button disabled={busy} onClick={()=>onSchedule(date,todo)}>安排时间</button>}<button disabled={busy||index===0} onClick={()=>void reorder(item,-1)}>前移</button><button disabled={busy||index===items.length-1} onClick={()=>void reorder(item,1)}>后移</button><select aria-label="移动到日期" value="" disabled={busy||item.id<1} onChange={e=>{if(e.target.value)void move(item,e.target.value);}}><option value="">移动到…</option>{days.filter(d=>d!==date).map(d=><option key={d} value={d}>{d}</option>)}</select><input type="date" aria-label="移到指定日期" min="2000-01-01" max="2100-12-31" disabled={busy||item.id<1} onChange={e=>{const target=e.target.value;if(target&&target!==date&&e.target.validity.valid&&window.confirm("移动到 "+target+"？"))void move(item,target)}}/></div></details>
  </article>;})}
  <select aria-label="从待办选择" disabled={busy||items.length>=3} value={selected?.id??''} onChange={e=>setSelectedTodo(Number(e.target.value)||null)}><option value="">从待办选择</option>{todos.map(t=><option key={t.id} value={t.id}>{t.content}</option>)}</select>
  <form onSubmit={e=>{e.preventDefault();void create();}}><input aria-label="新增每日事项" value={selected?.content.slice(0,240)??draft} maxLength={240} disabled={busy||items.length>=3} placeholder={items.length>=3?'这个日期已排满':'为这个日期安排一件事'} onChange={e=>{setDraft(e.target.value);setSelectedTodo(null);}}/><button disabled={busy||!content||items.length>=3}>安排</button></form>
 </div>;
}
