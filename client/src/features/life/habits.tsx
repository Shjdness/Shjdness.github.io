import {useSearch} from 'wouter';
import { useEffect, useMemo, useRef, useState } from 'react';
import { accountIdFromToken, enqueueMutation, getCached, setCached, getSyncQueue } from '../../data/local-first';
import { getCookie } from 'typescript-cookie';
import { addDays, CLOUD_REFRESH_EVENT, isoDay, isoDayParam, lifeApi, mondayOf, shanghaiDay,type CalendarData, type DailyNote, type Habit, type Log } from './model';
import { assertCurrentAccount, mergePendingHabitData } from './sync';
import { LifeLayout } from './layout';

type HabitWeekData = { habits: Habit[]; logs: Log[]; notes: DailyNote[] };

export function HabitView() {
  const noteDate = isoDayParam(new URLSearchParams(useSearch()).get('note'));
  return <HabitWeekNavigation key={noteDate ?? 'current'} noteDate={noteDate} />;
}

function HabitWeekNavigation({ noteDate }: { noteDate?: string }) {
  const [weekStart, setWeekStart] = useState(() => mondayOf(new Date((noteDate??shanghaiDay())+'T12:00:00')));
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const ownerId = accountIdFromToken(getCookie('token'));
  return ownerId ? <HabitWeek key={`${ownerId}:${isoDay(weekStart)}`} {...{ownerId,weekStart,setWeekStart,noteDate,drafts,setDrafts}} /> : null;
}

function HabitWeek({ ownerId,weekStart,setWeekStart,noteDate,drafts,setDrafts }: {
  ownerId:number; weekStart:Date; setWeekStart:(date:Date)=>void; noteDate?:string;
  drafts:Record<string,string>; setDrafts:React.Dispatch<React.SetStateAction<Record<string,string>>>;
}) {
  const [data, setData] = useState<HabitWeekData | null>(null);
  const { habits, logs, notes } = data ?? { habits: [], logs: [], notes: [] };
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestedNote = noteDate && noteDate >= isoDay(weekStart) && noteDate <= isoDay(addDays(weekStart, 6)) ? noteDate : undefined;
  const [selectedDate, setSelectedDate] = useState(requestedNote ?? (shanghaiDay()>=isoDay(weekStart)&&shanghaiDay()<=isoDay(addDays(weekStart,6))?shanghaiDay():isoDay(weekStart)));
  const [editing, setEditing] = useState<Habit | null>(null);
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)), [weekStart]);
  const from = isoDay(days[0]), to = isoDay(days[6]);
  const cacheKey = `life:habits:${from}:${to}`;
  const revision = useRef(0);
  const hydrated = useRef(false);
  const saving = useRef(false);
  const deferredRefresh = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const load = async () => {
      if (saving.current) { deferredRefresh.current = true; return; }
      const version = ++revision.current;
      const token = getCookie('token');
      const current = () => mounted.current && version === revision.current && getCookie('token') === token &&
        accountIdFromToken(token) === ownerId;
      const inWeek = (item: { date: string }) => item.date >= from && item.date <= to;
      const apply = (next: HabitWeekData) => {
        if (!current()) return;
        hydrated.current = true;
        setData({ ...next, logs: next.logs.filter(inWeek), notes: next.notes.filter(inWeek) });
        setError('');
      };
      try {
        const [cached, before] = await Promise.all([
          getCached<HabitWeekData>(cacheKey, ownerId).catch(() => null),
          getSyncQueue(ownerId).catch(() => []),
        ]);
        if (!current()) return;
        if (!hydrated.current && cached) {
          const snapshot = { ...cached.value, notes: cached.value.notes || [] };
          apply(await mergePendingHabitData(snapshot, snapshot, ownerId, before).catch(() => snapshot));
        }
        if (!current()) return;
        const query = new URLSearchParams({ from, to });
        const [week, noteResult] = await Promise.all([
          lifeApi<Pick<HabitWeekData, 'habits' | 'logs'>>(`/habit/range?${query}`),
          lifeApi<DailyNote[]>(`/life/notes?${query}`).catch(() => null),
        ]);
        if (!current()) return;
        if (!Array.isArray(week?.habits) || !Array.isArray(week?.logs)) throw new Error('无效的习惯列表');
        const after = await getSyncQueue(ownerId).catch(() => []);
        // A sync can acknowledge a write while this read is still in flight.
        const pending = [...new Map([...before, ...after].map(item => [item.id, item])).values()];
        const next = await mergePendingHabitData({
          ...week, notes: Array.isArray(noteResult) ? noteResult : cached?.value.notes ?? [],
        }, cached?.value ?? null, ownerId, pending);
        if (!current()) return;
        const snapshot = { ...next, logs: next.logs.filter(inWeek), notes: next.notes.filter(inWeek) };
        apply(snapshot);
        await setCached(cacheKey, snapshot, ownerId);
      } catch {
        if (current() && !hydrated.current) setError('习惯暂时无法读取，请连接网络后重试。');
      }
    };
    const handler = () => { void load(); };
    void load();
    const protectPendingSave = (event: BeforeUnloadEvent) => {
      if (saving.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener(CLOUD_REFRESH_EVENT, handler);
    window.addEventListener('beforeunload', protectPendingSave);
    return () => {
      mounted.current = false;
      revision.current++;
      window.removeEventListener(CLOUD_REFRESH_EVENT, handler);
      window.removeEventListener('beforeunload', protectPendingSave);
    };
  }, [cacheKey, from, to, ownerId]);

  const selectedNote = notes.find(note => note.date === selectedDate)?.content ?? '';
  const noteDraft=drafts[selectedDate]??selectedNote;
  const setNoteDraft=(value:string)=>setDrafts(previous=>({...previous,[selectedDate]:value}));
  const clearDraft=()=>setDrafts(previous=>{const next={...previous};delete next[selectedDate];return next;});

  const save = async (
    entity: 'habit' | 'note', action: string, payload: unknown, next: HabitWeekData,
    calendar?: { date: string; update: (value: CalendarData) => CalendarData },
  ) => {
    if (!data || saving.current || accountIdFromToken(getCookie('token')) !== ownerId) return false;
    const token = getCookie('token');
    const current = () => mounted.current && getCookie('token') === token;
    saving.current = true;
    revision.current++;
    setBusy(true);
    setError('');
    try {
      await enqueueMutation(entity, action, payload, ownerId, {
        key: cacheKey, value: next,
        related: calendar && { key: `life:calendar:${calendar.date.slice(0, 7)}`, update: calendar.update },
      });
      if (!current()) return false;
      setData(next);
      return true;
    } catch {
      if (current()) setError('本机保存失败，请保留页面并重试。');
      return false;
    } finally {
      saving.current = false;
      if (current()) {
        setBusy(false);
        if (deferredRefresh.current) {
          deferredRefresh.current = false;
          window.dispatchEvent(new CustomEvent(CLOUD_REFRESH_EVENT));
        }
      }
    }
  };

  const create = async () => {
    if (!name.trim()) return;
    const localId = -Date.now(), clientKey = crypto.randomUUID();
    const local: Habit = { id: localId, name: name.trim(), description: '', color: '#e11d62', active: 1, clientKey };
    if (await save('habit', 'create', { localId, name: local.name, clientKey }, { habits: [local, ...habits], logs, notes })) setName('');
  };
  const updateHabit = async (habit: Habit, patch: { name: string; description: string; active?: boolean }) => {
    const next = habits.map(item => item.id === habit.id
      ? { ...item, name: patch.name, description: patch.description, active: patch.active===undefined?item.active:Number(patch.active) }
      : item);
    if (await save('habit', patch.active === false ? 'archive' : 'update', { id: habit.id, patch }, { habits: next, logs, notes })) setEditing(null);
  };
  const removeHabit = async (habit: Habit) => {
    if (!window.confirm(`永久删除「${habit.name}」及其过往打卡记录？`)) return;
    const next = { habits: habits.filter(item => item.id !== habit.id), logs: logs.filter(log => log.habitId !== habit.id), notes };
    if (await save('habit', 'delete', { id: habit.id }, next)) setEditing(null);
  };
  const toggle = async (habitId: number, date: string) => {
    const match = (log: Log) => log.habitId === habitId && log.date === date;
    const completed = !logs.some(log => match(log) && log.completed);
    const nextLog = { habitId, date, completed: Number(completed) };
    const next = { habits, logs: [...logs.filter(log => !match(log)), nextLog], notes };
    if (await save('habit', 'toggle', { id: habitId, date, completed }, next, {
      date, update: value => ({ ...value, logs: [...value.logs.filter(log => !match(log)), nextLog] }),
    })) setSelectedDate(date);
  };
  const saveNote = async () => {
    const note: DailyNote = { date: selectedDate, content: noteDraft.trim(), updatedAt: new Date().toISOString() };
    const replaceNote = (existing: DailyNote[]) => [...existing.filter(item => item.date !== selectedDate), note];
    if(await save('note', 'save', note, { habits, logs, notes: replaceNote(notes) }, {
      date: selectedDate, update: value => ({ ...value, notes: replaceNote(value.notes || []) }),
    }))clearDraft();
  };
  const removeNote = async () => {
    if ((!selectedNote&&!noteDraft) || !window.confirm(`清除 ${selectedDate} 的当天记录？`)) return;
    if(!selectedNote){clearDraft();return;}
    const withoutNote = (existing: DailyNote[]) => existing.filter(item => item.date !== selectedDate);
    if (await save('note', 'delete', { date: selectedDate }, { habits, logs, notes: withoutNote(notes) }, {
      date: selectedDate, update: value => ({ ...value, notes: withoutNote(value.notes || []) }),
    }))clearDraft();
  };
  const activeHabits=habits.filter(habit=>habit.active);
  const archived=habits.filter(habit=>!habit.active);
  const completed=new Set(logs.filter(log=>log.completed).map(log=>`${log.habitId}:${log.date}`));
  const checked=(habitId:number,date:string)=>completed.has(`${habitId}:${date}`);
  const today=shanghaiDay(),todayInWeek=today>=from&&today<=to;
  const progress=activeHabits.filter(habit=>checked(habit.id,selectedDate)).length;
  return <LifeLayout section="habits" title="习惯" day={selectedDate}>
    {error&&<p role="alert">{error}</p>}
    <div className="stellar-habits">
      <section>
        <div className="stellar-heading">
          <h2>习惯打卡</h2>
          <nav aria-label="切换周">
            <button disabled={busy} onClick={()=>setWeekStart(addDays(weekStart,-7))}>上周</button>
            <button disabled={busy} aria-current={todayInWeek?'date':undefined} onClick={()=>{
              if(todayInWeek)setSelectedDate(today);
              else setWeekStart(mondayOf(new Date(today+'T12:00:00')));
            }}>本周</button>
            <button disabled={busy} onClick={()=>setWeekStart(addDays(weekStart,7))}>下周</button>
          </nav>
        </div>
        <div className="habit-week" aria-label="本周习惯打卡">
          <div className="habit-week-head"><span>{new Date(selectedDate+'T12:00:00Z').toLocaleString('zh-CN',{month:'long',timeZone:'Asia/Shanghai'})}</span>{days.map(day=>{
            const date=isoDay(day);
            return <button type="button" key={date} className={selectedDate===date?'selected':''} aria-label={date} aria-pressed={selectedDate===date} aria-current={date===today?'date':undefined} disabled={busy} onClick={()=>setSelectedDate(date)}>
              <b>{['日','一','二','三','四','五','六'][day.getDay()]}</b><small>{day.getDate()}</small>
            </button>;
          })}</div>
          {activeHabits.map(habit=><div className="habit-week-row" key={habit.id}>
            <button type="button" className="habit-name" onClick={()=>setEditing(habit)} aria-label={'查看与编辑 '+habit.name}>{habit.name}</button>
            {days.map(day=>{
              const date=isoDay(day),done=checked(habit.id,date);
              return <button key={date} type="button" className={`habit-star ${done?'done':''} ${date===selectedDate?'habit-selected':''} ${date>today?'future':''}`} aria-pressed={done} aria-label={`${habit.name} ${date} ${done?'已完成':'未完成'}`}
                disabled={busy} onClick={()=>void toggle(habit.id,date)}><i aria-hidden="true"/></button>;
            })}
          </div>)}
          {!activeHabits.length&&<p className="habit-empty">{data?'暂无启用的习惯。':'正在读取习惯…'}</p>}
        </div>
        <details className="habit-create" open={!!data&&!activeHabits.length||undefined}>
          <summary>添加习惯</summary>
          <form onSubmit={event=>{event.preventDefault();void create();}}>
            <label>名称<input value={name} maxLength={80} aria-label="新增习惯" onChange={event=>setName(event.target.value)}/></label>
            <button disabled={busy||!data||!name.trim()}>添加</button>
          </form>
        </details>
        {!!archived.length&&<details className="workspace-details"><summary>已停用习惯（{archived.length}）</summary>
          <ul className="life-archive-list">{archived.map(habit=><li key={habit.id}><button type="button" onClick={()=>setEditing(habit)}>{habit.name}</button>
            <span> · 本周 {days.filter(day=>checked(habit.id,isoDay(day))).length} 次</span></li>)}</ul>
        </details>}
      </section>
      <aside>
        {data&&activeHabits.length>0&&<section className="habit-total">
          <div className="stellar-heading"><h2>{selectedDate===today?'今日完成':'当日完成'}</h2><span>{progress} / {activeHabits.length}</span></div>
          <div className="stellar-meter" role="progressbar" aria-label="所选日期打卡进度" aria-valuemin={0} aria-valuemax={activeHabits.length} aria-valuenow={progress}>
            <i style={{width:progress/activeHabits.length*100+'%'}} />
          </div>
        </section>}
        <section className="stellar-memo">
          <div className="stellar-heading">
            <h2><label htmlFor="day-note">当日便笺</label></h2>
            <time dateTime={selectedDate}>{selectedDate.slice(5).replace('-','.')}</time>
          </div>
          <textarea id="day-note" rows={3} value={noteDraft} disabled={busy||!data} maxLength={2000}
            onChange={event=>setNoteDraft(event.target.value)}/>
          {(noteDraft||selectedNote)&&<div>
            <button disabled={busy||!data} onClick={()=>void removeNote()}>清除</button>
            {noteDraft!==selectedNote&&<span role="status">未保存</span>}
            <button disabled={busy||!data||!noteDraft.trim()||noteDraft.trim()===selectedNote} onClick={()=>void saveNote()}>保存便笺</button>
          </div>}
        </section>
      </aside>
    </div>
    {editing&&<HabitEditor habit={editing} completedDates={days.map(isoDay).filter(date=>checked(editing.id,date))}
      onClose={()=>setEditing(null)} onDelete={()=>void removeHabit(editing)} onSave={patch=>void updateHabit(editing,patch)}/>}
  </LifeLayout>;
}

function HabitEditor({habit,completedDates,onClose,onSave,onDelete}:{habit:Habit;completedDates:string[];onClose:()=>void;
  onSave:(patch:{name:string;description:string;active?:boolean})=>void;onDelete:()=>void}) {
  const [name,setName]=useState(habit.name),[description,setDescription]=useState(habit.description);
  return <div className="habit-modal" role="dialog" aria-modal="true" aria-label={habit.name}><section>
    <h2>{habit.name}</h2><p>本周打卡 {completedDates.length?completedDates.join('、'):'暂无'}</p>
    <label>名称<input maxLength={80} value={name} onChange={event=>setName(event.target.value)}/></label>
    <label>说明<input maxLength={240} value={description} onChange={event=>setDescription(event.target.value)}/></label>
    <div className="habit-editor-actions"><button type="button" className="habit-delete" onClick={onDelete}>删除</button>
      <button type="button" className="habit-archive" onClick={()=>{if(!habit.active||window.confirm('停用习惯并保留历史打卡？'))onSave({name:habit.name,description:habit.description,active:!habit.active});}}>{habit.active?'停用':'重新启用'}</button>
      <span/><button type="button" onClick={onClose}>关闭</button><button type="button" disabled={!name.trim()} onClick={()=>onSave({name:name.trim(),description:description.trim()})}>保存</button>
    </div>
  </section></div>;
}

export async function patchCalendarCache(date:string,update:(value:CalendarData)=>CalendarData,expectedOwnerId?:number) {
  assertCurrentAccount(expectedOwnerId);
  const key=`life:calendar:${date.slice(0,7)}`;
  const cached=await getCached<CalendarData>(key,expectedOwnerId);
  assertCurrentAccount(expectedOwnerId);
  if(cached)await setCached(key,update(cached.value),expectedOwnerId);
  assertCurrentAccount(expectedOwnerId);
}
