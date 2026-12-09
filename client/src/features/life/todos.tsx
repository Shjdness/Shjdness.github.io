import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { getCookie } from 'typescript-cookie';
import { accountIdFromToken, enqueueMutation, getCached, getSyncQueue, setCached } from '../../data/local-first';
import { usePomodoro } from '../../state/pomodoro';
import { LifeLayout } from './layout';
import {DailyBasicsPlanner} from './daily-planner';
import { CLOUD_REFRESH_EVENT, isoDayParam, readLifeTodos, shanghaiDay, type LifeTodo, type TodoType } from './model';
import { ACTION_WINDOW_MS, TODO_COLUMNS, todoColumn, todosInColumn, todoTime } from './todo-workspace';

type Patch = { content?: string; type?: TodoType; completed?: boolean; deadlineAt?: string | null; completedAt?: string | null; sortOrder?: number };
const CACHE_KEY = 'life:todos';

export function useTodos() {
  const [items, setItems] = useState<LifeTodo[]>([]);
  const [loading, setLoading] = useState(true);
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
        const cached = await getCached<LifeTodo[]>(CACHE_KEY, owner);
        if (cached && canApply()) { current.current = cached.value; setItems(cached.value); setLoading(false); }
        const cloud = await loadingCloud;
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

  const add = (content: string, type: TodoType) => {
    const text = content.trim(); if (!text) return;
    const now = new Date().toISOString();
    const localId = Math.min(-Date.now(), ...current.current.filter(item => item.id < 0).map(item => item.id - 1));
    const clientKey = crypto.randomUUID();
    const deadlineAt = type === 'task' ? new Date(Date.now() + ACTION_WINDOW_MS).toISOString() : null;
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
    const patch: Patch = { type, completed: type === 'success', completedAt: type === 'success' ? new Date().toISOString() : null, deadlineAt: type === 'task' ? new Date(Date.now() + ACTION_WINDOW_MS).toISOString() : null };
    if (type === 'daily') patch.sortOrder = Math.min(1000000, Math.max(0, ...current.current.filter(value => value.type === 'daily').map(value => value.sortOrder || 0)) + 1);
    update(item, patch);
  };
  const remove = (item: LifeTodo) => {
    if (!window.confirm(`删除「${item.content.slice(0, 80)}」？`)) return;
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
  return { items, loading, error, retry: () => void drain(), add, update, move, remove, reorder };
}
export type TodoStore = ReturnType<typeof useTodos>;

function AddTodo({store,onAdd}:{store:TodoStore;onAdd:()=>void}) {
  const [value,setValue]=useState('');
  return <form className="todo-compose todo-compact-compose" onSubmit={event=>{
    event.preventDefault();if(value.trim()){store.add(value,'task');setValue('');onAdd();}
  }}><input aria-label="新增待办" value={value} maxLength={500} placeholder="新增待办" onChange={event=>setValue(event.target.value)} />
    <button disabled={!value.trim()}>添加</button></form>;
}

function TodoEntry({item,store}:{item:LifeTodo;store:TodoStore}) {
  const [draft,setDraft]=useState(item.content);
  const [,navigate]=useLocation();
  const {timer,setTimer,start}=usePomodoro();
  const column=todoColumn(item);
  const due=item.deadlineAt?new Date(item.deadlineAt):null;
  useEffect(()=>setDraft(item.content),[item.content]);
  const focus=()=>{
    setTimer(current=>({...current,taskName:item.content.slice(0,160),todoId:item.id,todoClientKey:item.clientKey||undefined}));
    start();navigate('/life/pomodoro');
  };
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
      {column==='task'&&<><label>截止日期 <input type="date" defaultValue={due?.toISOString()?new Date(due.getTime()+8*3600000).toISOString().slice(0,10):undefined}
        onChange={event=>{const day=isoDayParam(event.target.value);if(day)store.update(item,{deadlineAt:new Date(day+'T23:59:59+08:00').toISOString()});}} /></label>
        {item.id>0&&<Link href={'/life/todos?schedule='+item.id}>安排三件事</Link>}
        <button type="button" onClick={focus} disabled={Boolean(timer.startedAt)||timer.mode==='break'}>开始专注</button></>}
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
  const [,navigate]=useLocation();
  const params=new URLSearchParams(useSearch());
  const date=isoDayParam(params.get('date'));
  const id=(name:string)=>/^[1-9]\d{0,14}$/.test(params.get(name)??'')?params.get(name)!:undefined;
  const fromPlan=id('plan'),task=Number(id('todo')),schedule=Number(id('schedule'))||undefined;
  const [query,setQuery]=useState('');
  const [category,setCategory]=useState<TodoType>('task');
  const [all,setAll]=useState(false);
  const [planned,setPlanned]=useState<number[]>([]);
  const cutoff=new Date(shanghaiDay()+'T23:59:59.999+08:00').getTime();
  const tasks=todosInColumn(store.items,'task');
  const due=tasks.filter(item=>{const time=todoTime(item.deadlineAt);return time>0&&time<=cutoff&&!planned.includes(item.id);});
  const filtered=task?store.items.filter(item=>item.id===task):todosInColumn(store.items,category,query);
  const showFiltered=Boolean(task||query||category!=='task'||all);
  const visible=showFiltered?filtered:due;
  const heading=task?'任务详情':showFiltered?(TODO_COLUMNS.find(item=>item.type===category)?.title??'全部待办'):'到期与逾期待办';
  return <LifeLayout section="todos" title="待办">
    <div className="life-task-board">
      <DailyBasicsPlanner key={fromPlan??''} initialDate={date} fromPlan={fromPlan} todoStore={store} initialTodo={schedule} onPlanned={setPlanned} />
      <section className="life-task-list" aria-label={heading}>
        <h2>{heading}</h2><AddTodo store={store} onAdd={()=>{setAll(true);setCategory('task');setQuery('');if(task)navigate('/life/todos');}}/>
        {store.error&&<p role="alert">{store.error} <button type="button" onClick={store.retry}>重试保存</button></p>}
        {!task&&<div className="life-task-filters">
          <button type="button" aria-pressed={!all&&category==='task'&&!query} onClick={()=>{setAll(false);setCategory('task');setQuery('');}}>今天</button>
          <button type="button" aria-pressed={all&&category==='task'} onClick={()=>{setAll(true);setCategory('task');}}>全部待办</button>
          <button type="button" aria-pressed={category==='success'} onClick={()=>setCategory('success')}>已完成</button>
          <select aria-label="旧清单分类" value={category==='learn'||category==='daily'?category:''} onChange={event=>{if(event.target.value)setCategory(event.target.value as TodoType);}}><option value="">其他分类</option><option value="learn">构想</option><option value="daily">每日执行</option></select>
          <input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="搜索当前清单" aria-label="搜索当前清单" />
        </div>}
        {visible.map(item=><TodoEntry key={item.id} item={item} store={store}/>)}
        {!visible.length&&<p>{store.loading?'正在读取…':showFiltered?'暂无匹配待办。':'今天暂无到期事项。'}</p>}
        {task>0&&<Link href="/life/todos">返回待办</Link>}
      </section>
    </div>
  </LifeLayout>;
}
