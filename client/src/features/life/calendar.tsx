import { useEffect, useState } from 'react';
import { Link,useLocation,useSearch } from 'wouter';
import { accountIdFromToken, getCached, getSyncQueue, setCached } from '../../data/local-first';
import { getCookie } from 'typescript-cookie';
import { CLOUD_REFRESH_EVENT, isoDayParam, lifeApi, shanghaiDay, type CalendarData, type DailyBasic, type DailyNote, type Habit, type Log, type PomodoroSession } from './model';
import { mergePendingBasicDays, mergePendingHabitData } from './sync';
import { LifeLayout } from './layout';
import { useTodos } from './todos';

export function CalendarView() {
  const [,navigate]=useLocation();
  const {items:todos}=useTodos();
  const query=new URLSearchParams(useSearch());
  const requestMonth=query.get('month')??'';
  const requestedDate=isoDayParam(query.get('date'));
  const today=shanghaiDay();
  const month=/^\d{4}-(0[1-9]|1[0-2])$/.test(requestMonth)?requestMonth:(requestedDate??today).slice(0,7);
  const selected=requestedDate?.startsWith(month)?requestedDate:today.startsWith(month)?today:month+'-01';
  const selectDay=(value:string)=>navigate('/life/calendar?'+new URLSearchParams({month:value.slice(0,7),date:value}));
  const [habits, setHabits] = useState<Habit[]>([]); const [logs, setLogs] = useState<Log[]>([]); const [sessions, setSessions] = useState<PomodoroSession[]>([]); const [notes, setNotes] = useState<DailyNote[]>([]); const [basics, setBasics] = useState<DailyBasic[]>([]); const [focused, setFocused] = useState<number | null>(null);
  useEffect(() => {
    const key = `life:calendar:${month}`;
    const [yearNumber, monthNumber] = month.split('-').map(Number);
    const start = new Date(`${month}-01T00:00:00+08:00`);
    const end = new Date(Date.UTC(yearNumber, monthNumber, 1)-8*3600000);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
    const query = new URLSearchParams({ month, start: start.toISOString(), end: end.toISOString() });
    const dates = Array.from({ length: new Date(yearNumber, monthNumber, 0).getDate() },
      (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`);
    let version = 0, active = true;
    const load = async () => {
      const token = getCookie('token'), ownerId = accountIdFromToken(token);
      const request = ++version;
      const current = () => active && version === request && getCookie('token') === token;
      if (!ownerId) return;
      const apply = (value: CalendarData) => {
        if (!current()) return;
        setHabits(value.habits);
        setLogs(value.logs.filter(log => log.date.startsWith(month)));
        setSessions(value.sessions);
        setNotes((value.notes || []).filter(note => note.date.startsWith(month)));
        setBasics(value.basics || []);
      };
      try {
        const cached = await getCached<CalendarData>(key, ownerId);
        if (!current()) return;
        if (cached) {
          const local = await mergePendingHabitData({ ...cached.value, notes: cached.value.notes || [] }, cached.value, ownerId);
          apply({ ...cached.value, ...local });
        }
        if (!current()) return;
        const data = await lifeApi<CalendarData>(`/life/calendar?${query}`);
        if (!current() || !Array.isArray(data?.habits) || !Array.isArray(data?.logs)) return;
        // Read after the network response so edits made during the request
        // are included. The cached first paint can be rendered independently.
        const queue = await getSyncQueue(ownerId);
        if (!current()) return;
        const [merged, days] = await Promise.all([
          mergePendingHabitData({ ...data, notes: data.notes || [] }, cached?.value ?? null, ownerId, queue),
          mergePendingBasicDays(dates, data.basics || [], cached?.value.basics || [], ownerId, queue),
        ]);
        if (!current()) return;
        const sessions = [...data.sessions];
        for (const queued of queue.filter(item => item.entity === 'pomodoro' && item.action === 'create')) {
          const payload = queued.payload as { startedAt: string; endedAt: string; focusMinutes: number; roundIndex: number; completed: boolean; taskName?: string; completedEarly?: boolean };
          if (shanghaiDayOf(payload.startedAt).startsWith(month) && !sessions.some(value => new Date(value.startedAt).toISOString() === new Date(payload.startedAt).toISOString())) {
            sessions.push({ ...payload, id: -(queued.id || Date.now()), startedAt: new Date(payload.startedAt), endedAt: new Date(payload.endedAt), completed: Number(payload.completed), completedEarly: Number(Boolean(payload.completedEarly)) });
          }
        }
        if (!current()) return;
        const next = { ...merged, logs: merged.logs.filter(log => log.date.startsWith(month)), notes: merged.notes.filter(note => note.date.startsWith(month)), sessions, basics: days.flat() };
        apply(next);
        await setCached(key, next, ownerId);
      } catch { /* Keep the cached calendar when the cloud is unavailable. */ }
    };
    void load();
    window.addEventListener(CLOUD_REFRESH_EVENT, load);
    return () => { active = false; window.removeEventListener(CLOUD_REFRESH_EVENT, load); };
  }, [month]);
  const first=new Date(month+'-01T00:00:00Z');
  const offset=(first.getUTCDay()+6)%7;
  const end=new Date(first);end.setUTCMonth(end.getUTCMonth()+1);
  const dayCount=(end.getTime()-first.getTime())/86400000;
  const days=Array.from({length:dayCount},(_,index)=>month+'-'+String(index+1).padStart(2,'0'));
  const names=new Map(habits.map(habit=>[habit.id,habit.name]));
  const taskById=new Map(todos.map(todo=>[todo.id,todo]));
  const chosenNote=notes.find(note=>note.date===selected);
  const dateOf=(value?:Date|string|null)=>value?shanghaiDayOf(value):'';
  const chosenSessions=sessions.filter(session=>session.completed&&dateOf(session.startedAt)===selected);
  const chosenLogs=logs.filter(log=>log.date===selected&&log.completed&&(!focused||focused===log.habitId));
  const completed=todos.filter(todo=>todo.type==='task'&&todo.completed&&dateOf(todo.completedAt)===selected);
  const selectedPlans=basics.filter(item=>item.date===selected);
  const plannedIds=new Set(selectedPlans.flatMap(item=>item.todoId?[item.todoId]:[]));
  const showTime=(value:Date|string)=>new Date(value).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
  return <LifeLayout section="calendar" title="日历">
    <div className="calendar-tools">
      <label>月份 <input type="month" value={month} onChange={event=>{if(event.target.value)selectDay(event.target.value+'-01');}}/></label>
      <select aria-label="筛选习惯" value={focused??''} onChange={event=>setFocused(Number(event.target.value)||null)}>
        <option value="">全部习惯</option>{habits.map(habit=><option key={habit.id} value={habit.id}>{habit.name}{habit.active?'':'（已停用）'}</option>)}
      </select>
      <Link href="/life/plans">周期计划</Link>
    </div>
    <div className="calendar-weekdays">{['一','二','三','四','五','六','日'].map(day=><span key={day}>{day}</span>)}</div>
    <div className="calendar-grid">
      {Array.from({length:offset},(_,index)=><span key={index}/>)}
      {days.map(date=>{
        const count=logs.filter(log=>log.date===date&&log.completed&&(!focused||focused===log.habitId)).length;
        const hasTasks=basics.some(item=>item.date===date)||todos.some(todo=>todo.type==='task'&&todo.completed&&dateOf(todo.completedAt)===date);
        const focus=sessions.some(session=>session.completed&&dateOf(session.startedAt)===date);
        return <button key={date} type="button" onClick={()=>selectDay(date)} aria-pressed={selected===date}
          className={`calendar-day ${count?'done':''} ${selected===date?'selected':''}`}>
          <b>{Number(date.slice(-2))}</b><span>{count?count+' 项习惯':''}{hasTasks?' · 待办':''}</span><em>{focus?'专注':''}</em>
        </button>;
      })}
    </div>
    <section className="calendar-detail">
      <h2>{new Date(selected+'T12:00:00+08:00').toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'long'})}</h2>
      {chosenNote?.content&&<p className="calendar-note">{chosenNote.content}</p>}
      <nav className="workspace-filters"><Link href={'/life/todos?date='+selected}>安排这一天</Link><Link href={'/life/habits?note='+selected}>查看打卡与便签</Link></nav>
      <div>
        <article><strong>安排与完成</strong>
          {selectedPlans.map(item=>{const todo=item.todoId?taskById.get(item.todoId):undefined;return <p key={item.id}>
            {Boolean(todo?.completed??item.completed)?'✓':'○'} {todo?.content??item.content}
          </p>;})}
          {completed.filter(todo=>!plannedIds.has(todo.id)).map(todo=><p key={todo.id}>✓ {todo.content}</p>)}
          {!selectedPlans.length&&!completed.length&&<p>暂无待办记录</p>}
        </article>
        <article><strong>习惯</strong>{chosenLogs.length?chosenLogs.map(log=><p key={log.habitId}>✓ {names.get(log.habitId)??'历史习惯'}</p>):<p>暂无打卡记录</p>}</article>
        <article><strong>专注</strong><p>{chosenSessions.length} 轮 · {chosenSessions.reduce((sum,item)=>sum+item.focusMinutes,0)} 分钟</p>
          {chosenSessions.map(item=><p key={item.id}>{item.taskName||'专注'} · {showTime(item.startedAt)}–{showTime(item.endedAt)} · {item.focusMinutes} 分钟</p>)}
        </article>
      </div>
    </section>
    <CalendarSummary key={selected} date={selected}/>
  </LifeLayout>;
}

function shanghaiDayOf(value:Date|string) {
  const stamp=new Date(value).getTime();
  return Number.isFinite(stamp)?new Date(stamp+8*3600000).toISOString().slice(0,10):'';
}

function CalendarSummary({date}:{date:string}) {
  const [span,setSpan]=useState<'day'|'week'>();
  const [summary,setSummary]=useState<{from:string;toExclusive:string;tasks:number;habits:number;minutes:number}>();
  const [error,setError]=useState(false);
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    if(!span)return;
    setSummary(undefined);setError(false);
    const token=getCookie('token'),owner=accountIdFromToken(token),controller=new AbortController();
    void lifeApi<NonNullable<typeof summary>&{ownerId:number}>('/life/calendar/summary?'+new URLSearchParams({date,span}),{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted&&getCookie('token')===token&&data.ownerId===owner)setSummary(data);})
      .catch(()=>{if(!controller.signal.aborted&&getCookie('token')===token)setError(true);});
    return ()=>controller.abort();
  },[date,span,attempt]);
  return <details className="workspace-details"><summary>按日或周查看统计</summary>
    <div className="workspace-filters"><button type="button" aria-pressed={span==='day'} onClick={()=>setSpan('day')}>这一天</button>
      <button type="button" aria-pressed={span==='week'} onClick={()=>setSpan('week')}>所在周</button></div>
    {error?<p role="alert">暂时无法读取已同步统计。<button type="button" onClick={()=>retry(value=>value+1)}>重试</button></p>
      :summary?<p>已同步 · {summary.from}{span==='week'?' 起七天':''} · 待办完成 {summary.tasks} 项 · 习惯 {summary.habits} 次 · 专注 {summary.minutes} 分钟</p>
      :span&&<p role="status">正在汇总已同步记录…</p>}
  </details>;
}
