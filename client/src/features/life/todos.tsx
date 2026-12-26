import { useEffect, useRef, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { getCookie } from 'typescript-cookie';
import { accountIdFromToken, enqueueMutation, getCached, getSyncQueue, setCached } from '../../data/local-first';
import {EventEditor,TodaySchedule,useTodaySchedule,useClock,type Editor} from './schedule';
import {timeOf} from './agenda';
import { LifeLayout } from './layout';
import {DailyBasicsPlanner} from './daily-planner';
import { CLOUD_REFRESH_EVENT, isoDayParam, readLifeTodos, shanghaiDay, type LifeTodo, type TodoType } from './model';
import { TODO_COLUMNS, todoAgenda, todoColumn, todosInColumn, todoTime } from './todo-workspace';

type Patch = { content?: string; type?: TodoType; completed?: boolean; deadlineAt?: string | null; completedAt?: string | null; sortOrder?: number };
const CACHE_KEY = 'life:todos';

export function useTodos() {
  const [items, setItems] = useState<LifeTodo[]>([]);
  const [loading, setLoading] = useState(true);
  const [readFailed,setReadFailed]=useState(false);
  const [error, setError] = useState('');
  const current = useRef<LifeTodo[]>([]);
  const revision = useRef(0);
  const jobs = useRef<Array<() => Promise<void>>>([]);
  const saving = useRef(false);
  const mounted = useRef(true);
  const ownerId = useRef(accountIdFromToken(getCookie('token')));

  const drain = async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      while (jobs.current.length) {
        await jobs.current[0]();
        jobs.current.shift();
      }
      if (mounted.current) setError('');
    } catch {
      if (mounted.current) setError('本机保存未完成，请保持页面打开并重试保存。');
    } finally { saving.current = false; }
  };
  const commit = (next: LifeTodo[], action: string, payload: unknown) => {
    revision.current++;
    current.current = next;
    setItems(next);
    // Persist both the snapshot and the mutation before relying on the network.
    jobs.current.push(async () => {
      if (!ownerId.current || accountIdFromToken(getCookie('token')) !== ownerId.current) throw new Error('Account changed');
      await enqueueMutation('todo', action, payload, ownerId.current, { key: CACHE_KEY, value: next });
    });
    void drain();
  };
  useEffect(() => {
    mounted.current = true;
    let active = true;
    let request = 0;
    const load = async () => {
      const thisRequest = ++request;
      const startedRevision = revision.current;
      const token = getCookie('token');
      const owner = ownerId.current;
      if (!owner || accountIdFromToken(token) !== owner) return;
      const canApply = () => active && getCookie('token') === token && request === thisRequest && revision.current === startedRevision && !jobs.current.length;
      try {
        const loadingCloud = readLifeTodos().catch(() => null);
        const cached = await getCached<LifeTodo[]>(CACHE_KEY, owner).catch(()=>null);
        if (cached && canApply()) { current.current = cached.value; setItems(cached.value); setLoading(false); }
        const cloud = await loadingCloud;
        if(canApply())setReadFailed(!Array.isArray(cloud));
        if (Array.isArray(cloud) && canApply() && !(await getSyncQueue(owner)).some(item => item.entity === 'todo') && canApply()) {
          current.current = cloud; setItems(cloud); await setCached(CACHE_KEY, cloud, owner);
        }
      } catch { /* Cached records and queued changes remain available offline. */ }
      finally { if (active) setLoading(false); }
    };
    void load();
    const refresh = () => { void load(); };
    window.addEventListener(CLOUD_REFRESH_EVENT, refresh);
    return () => { active = false; mounted.current = false; window.removeEventListener(CLOUD_REFRESH_EVENT, refresh); };
  }, []);

  const add = (content: string, type: TodoType, deadlineAt:string|null=null) => {
    const text = content.trim(); if (!text) return;
    const now = new Date().toISOString();
    const localId = Math.min(-Date.now(), ...current.current.filter(item => item.id < 0).map(item => item.id - 1));
    const clientKey = crypto.randomUUID();
    const completedAt = type === 'success' ? now : null;
    const sortOrder = Math.min(1000000, Math.max(0, ...current.current.filter(item => item.type === 'daily').map(item => item.sortOrder || 0)) + 1);
    const value: LifeTodo = { id: localId, content: text, type, clientKey, createdAt: now, updatedAt: now, completed: type === 'success' ? 1 : 0, deadlineAt, completedAt, sortOrder };
    commit([...current.current, value], 'create', { localId, clientKey, content: text, type, deadlineAt, completedAt, sortOrder });
  };
  const update = (item: LifeTodo, patch: Patch) => {
    const next = current.current.map(value => value.id === item.id ? { ...value, ...patch, completed: patch.completed === undefined ? value.completed : Number(patch.completed), updatedAt: new Date().toISOString() } : value);
    commit(next, 'update', { id: item.id, ...patch });
  };
  const move = (item: LifeTodo, type: TodoType) => {
    const patch: Patch = { type, completed: type === 'success', completedAt: type === 'success' ? new Date().toISOString() : null, deadlineAt: null };
    if (type === 'daily') patch.sortOrder = Math.min(1000000, Math.max(0, ...current.current.filter(value => value.type === 'daily').map(value => value.sortOrder || 0)) + 1);
    update(item, patch);
  };
  const remove = (item: LifeTodo) => {
    if (!window.confirm(`删除「${item.content.slice(0, 80)}」？关联日程将保留。`)) return;
    commit(current.current.filter(value => value.id !== item.id), 'delete', { id: item.id });
  };
  const reorder = (item: LifeTodo, direction: -1 | 1) => {
    const ordered = todosInColumn(current.current, 'daily');
    const index = ordered.findIndex(value => value.id === item.id);
    const other = ordered[index + direction]; if (!other) return;
    // Normalize legacy equal positions, then exchange the adjacent pair.
    [ordered[index], ordered[index + direction]] = [ordered[index + direction], ordered[index]];
    ordered.forEach((value, position) => {
      if ((value.sortOrder || 0) !== position + 1) update(value, { sortOrder: position + 1 });
    });
  };
  return { items, loading, readFailed, error, retry: () => void drain(), add, update, move, remove, reorder };
}
export type TodoStore = ReturnType<typeof useTodos>;

function AddTodo({store,category,onAdd}:{store:TodoStore;category:TodoType;onAdd:()=>void}) {
  const [value,setValue]=useState('');
  const label={task:'新增待办',learn:'新增构想',daily:'新增每日执行',success:'记录已完成事项'}[category];
  return <form className="todo-compose todo-compact-compose" onSubmit={event=>{
    event.preventDefault();if(value.trim()){store.add(value,category);setValue('');onAdd();}
  }}><label>{label}<input aria-label={label} value={value} maxLength={500} onChange={event=>setValue(event.target.value)} /></label>
    <button disabled={!value.trim()}>添加</button></form>;
}

function TodoEntry({item,store,open}:{item:LifeTodo;store:TodoStore;open:(e:Editor)=>void}) {
  const [draft,setDraft]=useState(item.content);
  const column=todoColumn(item);
  const stamp=todoTime(item.deadlineAt),due=stamp?new Date(stamp):null;
  useEffect(()=>setDraft(item.content),[item.content]);
  const updateTitle=()=>{const content=draft.trim();if(!content)setDraft(item.content);else if(content!==item.content)store.update(item,{content});};
  return <article className="life-task-row">
    <div className="life-task-line">
      {item.type==='task'&&<button type="button" aria-label={item.completed?'撤销完成：'+item.content:'完成：'+item.content} aria-pressed={Boolean(item.completed)}
        onClick={()=>store.update(item,{completed:!item.completed,completedAt:item.completed?null:new Date().toISOString()})}>{item.completed?'✓':'○'}</button>}
      <span>{item.content}</span>
      {due&&column==='task'&&<time dateTime={due.toISOString()} className={due.getTime()<Date.now()?'life-task-overdue':undefined}>
        {due.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}
      </time>}
    </div>
    <details className="life-task-actions"><summary aria-label={'操作：'+item.content}>操作</summary>
      <label>内容 <textarea value={draft} maxLength={500} rows={2} onChange={event=>setDraft(event.target.value)} onBlur={updateTitle}/></label>
      {column==='task'&&<><label>截止日期 <input type="date" value={due?.toISOString()?new Date(due.getTime()+8*3600000).toISOString().slice(0,10):''}
        onChange={event=>{const day=isoDayParam(event.target.value);if(day||!event.target.value)store.update(item,{deadlineAt:day?new Date(day+'T23:59:59+08:00').toISOString():null});}} /></label>
        {item.id>0&&<Link href={'/life/todos?schedule='+item.id}>安排三件事</Link>}
        {item.id>0&&<button onClick={()=>open({date:shanghaiDay(),todo:item})}>安排日程</button>}</>}
      {column==='learn'&&<button type="button" onClick={()=>store.move(item,'task')}>转为待办</button>}
      {column==='success'&&item.type!=='success'&&item.type!=='task'&&<button type="button" onClick={()=>store.update(item,{completed:false,completedAt:null})}>撤销完成</button>}
      {column==='daily'&&<><button type="button" onClick={()=>store.reorder(item,-1)}>上移</button><button type="button" onClick={()=>store.reorder(item,1)}>下移</button></>}
      <label>转移到 <select value="" onChange={event=>store.move(item,event.target.value as TodoType)}><option value="" disabled>选择分类</option>{TODO_COLUMNS.filter(value=>value.type!==column).map(value=><option key={value.type} value={value.type}>{value.title}</option>)}</select></label>
      <button type="button" className="life-task-overdue" onClick={()=>store.remove(item)}>删除</button>
    </details>
  </article>;
}

export function TodoView() {
  const store=useTodos();
  const params=new URLSearchParams(useSearch());
  const date=isoDayParam(params.get('date'));
  const id=(name:string)=>/^[1-9]\d{0,14}$/.test(params.get(name)??'')?params.get(name)!:undefined;
  const fromPlan=id('plan'),task=Number(id('todo')),schedule=Number(id('schedule'))||undefined;
  const [query,setQuery]=useState('');
  const [view,setView]=useState<'today'|'upcoming'|'free'|TodoType>('task');
  const [editor,open]=useState<Editor>();
  const [savedDate,showSaved]=useState("");
  const [limit,setLimit]=useState(6);
  const [planned,setPlanned]=useState<{date:string;ids:number[]}>();
  const now=useClock();
  const today=shanghaiDay();
  const daily=useTodaySchedule(store,today);
  const next=daily.rows.find(row=>row.event&&!row.done&&!row.event.allDay&&row.event.startAt>=now)?.event;
  const agenda=todoAgenda(store.items,today,now,new Set(view==='today'&&planned?.date===today?planned.ids:[]));
  const category='task';
  const filter=(items:LifeTodo[])=>items.filter(item=>item.content.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const groups=task?[[null,store.items.filter(item=>item.id===task)] as const]:view==='today'?
    [['已逾期',filter(agenda.overdue)],['今日到期',filter(agenda.dueToday)]] as const:
    view==='task'?[
      ['已逾期',filter(agenda.overdue)],['今日到期',filter(agenda.dueToday)],
      ['待处理',todosInColumn(store.items,'task',query).filter(i=>!i.deadlineAt||todoTime(i.deadlineAt)>=Date.parse(today+'T00:00:00+08:00')+86400000)],
      ['构想与日常',filter(store.items.filter(i=>!i.completed&&(i.type==='learn'||i.type==='daily')))]
    ] as const:
    [[null,view==='upcoming'?filter(agenda.upcoming):view==='free'?filter(store.items.filter(i=>!i.deadlineAt&&todoColumn(i)!=='success')):todosInColumn(store.items,view,query)] as const];
  const empty=!groups.some(([,items])=>items.length);
  const choose=(value:typeof view)=>{setView(value);setQuery('');setLimit(6);};
  return <LifeLayout section="todos" title="待办">
    {!task&&(next||agenda.overdue.length>0)&&<nav className="today-jump" aria-label="今日提醒">
      {next&&<button type="button" onClick={()=>document.getElementById('today-schedule')?.scrollIntoView({block:'center'})}>
        下一项 <time>{timeOf(next.startAt)}</time> · {next.content}
      </button>}
      {!!agenda.overdue.length&&<button type="button" className="life-task-overdue" onClick={()=>{
        choose('task');
        requestAnimationFrame(()=>document.getElementById('today-tasks')?.scrollIntoView({block:'start'}));
      }}>已逾期 {agenda.overdue.length} 项</button>}
    </nav>}
    <div className="life-task-board">
      <div className="today-stack"><DailyBasicsPlanner key={fromPlan??''} onSchedule={(date,todo)=>open({date,todo})} initialDate={date} fromPlan={fromPlan} todoStore={store} initialTodo={schedule} onPlanned={setPlanned} />{savedDate&&<Link className="life-link" href={"/life/calendar?date="+savedDate}>查看 {savedDate} 安排 ›</Link>}<TodaySchedule agenda={daily} now={now} open={open}/></div>
      <section id="today-tasks" className="life-task-list" aria-label={task?'任务详情':'任务清单'}>
        <h2>{task?'任务详情':'任务清单'}</h2>
        {!task&&<AddTodo key={category} category={category} store={store} onAdd={()=>choose(category)}/>}
        {store.error&&<p role="alert">{store.error} <button type="button" onClick={store.retry}>重试保存</button></p>}
        {store.readFailed&&<p className="life-data-notice" role="status">云端待办未读取成功，当前显示本机可用记录。 <button type="button" onClick={()=>window.dispatchEvent(new Event(CLOUD_REFRESH_EVENT))}>重新读取</button></p>}
        {!task&&<div className="life-task-filters">
          {([['task','全部待办'],['today','今天'],['upcoming','未来 7 天'],['free','未设截止'],['success','已完成']] as const).map(([value,label])=><button key={value} type="button" aria-pressed={view===value} onClick={()=>choose(value)}>{label}</button>)}
          <select aria-label="其他清单" value={view==='learn'||view==='daily'?view:''} onChange={event=>choose((event.target.value||'task') as typeof view)}><option value="">更多</option><option value="learn">构想</option><option value="daily">每日执行</option></select>
          <label>搜索<input type="search" value={query} onChange={event=>{setQuery(event.target.value);setLimit(6)}} aria-label="搜索当前清单" /></label>
        </div>}
        {groups.map(([label,items])=>items.length>0&&<div className="life-task-group" key={label??'list'}>{label&&<h3 className={label==='已逾期'?'life-task-overdue':undefined}>{label} <small>{items.length}</small></h3>}{items.slice(0,limit).map(item=><TodoEntry key={item.id} item={item} store={store} open={open}/>)}{items.length>limit&&<button className="schedule-add" onClick={()=>setLimit(limit+10)}>查看更多（剩余 {items.length-limit}）</button>}</div>)}
        {empty&&<p className="life-empty-line">{store.loading?'正在读取…':store.readFailed?'当前没有可显示的本机待办。':task?'未找到这条待办。':query?'暂无匹配待办。':view==='today'?'今天没有未安排的到期事项。':view==='upcoming'?'未来 7 天没有到期事项。':'这个清单还没有记录。'}</p>}
        {task>0&&<Link className="life-link" href="/life/todos">返回待办</Link>}
      </section>
    </div>
    {editor&&<EventEditor editor={editor} store={store} close={()=>open(undefined)} go={showSaved}/>}
  </LifeLayout>;
}
