import {useRef,useState} from 'react';
import {Link,useLocation,useSearch} from 'wouter';
import {categories,dayMs} from '../../../../server/src/utils/life-events';
import {agendaFor,datesOf,dayLabel,dayOf,preview} from './agenda';
import {isoDayParam,shanghaiDay,type LifeTodo} from './model';
import {LifeLayout} from './layout';
import {useTodos} from './todos';
import {agendaUrl,EventEditor,ReadStatus,Rows,useClock,useSchedule,type Editor} from './schedule';

function shift(month:string,step:number){
 const d=new Date(month+'-01');d.setUTCMonth(d.getUTCMonth()+step);
 return d.toISOString().slice(0,7);
}
function ListMonth({month,from,query,category,todos,now,open}:{month:string;from:string;query:string;category:string;todos:LifeTodo[];now:number;open:(e:Editor)=>void}){
 const data=useSchedule(month);
 const groups=datesOf(month).filter(d=>d>=from).map(date=>({date,rows:agendaFor(date,data.events,data.basics,todos)
   .filter(r=>(!category||r.category===category)&&[r.title,r.event?.location,r.event?.notes,r.todo?.content].some(s=>s?.toLowerCase().includes(query.trim().toLowerCase())))})).filter(g=>g.rows.length);
 return <section className="schedule-list">
 <ReadStatus status={data.status}/>
 {!data.status&&!groups.length&&<p className="life-empty-line">{month} · 所选范围暂无匹配日程</p>}
 {groups.map(({date,rows})=><section key={date}>
 <header><Link href={'/life/calendar?date='+date}>{date.slice(0,4)} 年 {dayLabel(date)} {date===shanghaiDay()?'· 今天':''}</Link>
 <button aria-label={'添加日程 '+date} onClick={()=>open({date})}>＋</button></header>
 <Rows rows={rows} now={now} open={event=>open({date,event})}/></section>)}
 </section>;
}
function Agenda({selected,todos,now,open}:{selected:string;todos:LifeTodo[];now:number;open:(e:Editor)=>void}){
 const [,navigate]=useLocation();
 const [query,search]=useState(''),[category,filter]=useState(''),[count,setCount]=useState(2);
 const month=selected.slice(0,7);
 return <>
 <div className="schedule-tools"><select aria-label="日程分类" value={category} onChange={e=>filter(e.target.value)}><option value="">全部分类</option>{categories.map(c=><option key={c}>{c}</option>)}</select>
 <label>搜索<input type="search" aria-label="搜索已加载日程" value={query} onChange={e=>search(e.target.value)}/></label>
 <label>从 <input aria-label="起始日期" type="date" min="2000-01-01" max="2100-12-31" value={selected} onChange={e=>{if(e.target.validity.valid&&isoDayParam(e.target.value))openDate(e.target.value)}}/></label></div>
 {Array.from({length:count},(_,i)=>shift(month,i)).filter(m=>m<='2100-12').map(m=><ListMonth key={m} month={m} from={selected} query={query} category={category} todos={todos} now={now} open={open}/>)}
 {shift(month,count)<='2100-12'&&<button className="schedule-add" onClick={()=>setCount(c=>c+1)}>加载 {shift(month,count)} 日程 ↓</button>}
 </>;
 function openDate(value:string){navigate(agendaUrl(value))}
}
function Month({selected,todos,now,open,select,change}:{selected:string;todos:LifeTodo[];now:number;open:(e:Editor)=>void;select:(v:string)=>void;change:(n:number)=>void}){
 const month=selected.slice(0,7),data=useSchedule(month);
 const days=datesOf(month),offset=(new Date(days[0]).getUTCDay()+6)%7;
 const start=useRef([0,0]);
 const rows=agendaFor(selected,data.events,data.basics,todos);
 const today=shanghaiDay();
 return <>
 <div className="schedule-grid" onTouchStart={e=>{start.current=[e.touches[0].clientX,e.touches[0].clientY]}} onTouchEnd={e=>{
  const dx=e.changedTouches[0].clientX-start.current[0],dy=e.changedTouches[0].clientY-start.current[1];
  if(Math.abs(dx)>65&&Math.abs(dx)>Math.abs(dy)*2)change(dx<0?1:-1);
 }}>
 {Array.from('一二三四五六日').map(d=><strong key={d}>{d}</strong>)}
 {Array.from({length:Math.ceil((offset+days.length)/7)*7},(_,i)=>{
   const date=dayOf(Date.parse(days[0])+(i-offset)*dayMs);
   if(!date.startsWith(month))return <span key={date}>{Number(date.slice(-2))}</span>;
   const list=agendaFor(date,data.events,data.basics,todos);
   return <button key={date} aria-label={date+' · '+list.length+' 项'} aria-pressed={date===selected} aria-current={date===today?'date':undefined} onClick={()=>select(date)}>
    <b>{Number(date.slice(-2))}</b>
    {list.slice(0,2).map(r=><span key={r.key} data-kind={r.category} data-done={r.done} title={r.title}>{r.priority?'★ ':''}{r.title}</span>)}
    {list.length>2&&<small>+{list.length-2}</small>}
   </button>
 })}
 </div>
 <section className="schedule-preview"><header><strong>{dayLabel(selected)}{selected===today?' · 今天':''}</strong>
 <Link href={agendaUrl(selected)}>查看全部{rows.length>4?' ('+rows.length+')':''} ›</Link></header>
 <ReadStatus status={data.status}/>
 <Rows rows={preview(rows,now)} now={now} open={event=>open({date:selected,event})}/>
 <footer>{!rows.length&&!data.status&&<span>暂无日程</span>}<button onClick={()=>open({date:selected})}>＋ 添加日程</button>
 <Link href={'/life/todos?date='+selected}>安排三件事</Link></footer></section>
 </>;
}
export function CalendarView(){
 const store=useTodos(),query=new URLSearchParams(useSearch()),[,navigate]=useLocation();
 const [editor,open]=useState<Editor>(),now=useClock();
 const today=shanghaiDay(),agenda=query.get('view')==='agenda';
 const requested=isoDayParam(query.get('date'))??isoDayParam(query.get('month')+'-01');
 const selected=requested&&requested>='2000-01-01'&&requested<='2100-12-31'?requested:today;
 const month=selected.slice(0,7);
 const select=(date:string)=>navigate(agenda?agendaUrl(date):'/life/calendar?date='+date);
 const change=(n:number)=>{const m=shift(month,n);if(m>='2000-01'&&m<='2100-12')select(m+'-01')};
 return <LifeLayout section="calendar" title="日历">
 <div className="schedule-tools">
 <button aria-label="上个月" onClick={()=>change(-1)}>‹</button>
 <label className="schedule-month">{month.slice(0,4)}年{Number(month.slice(5))}月 ▾<input type="month" min="2000-01" max="2100-12" aria-label="月份" value={month} onChange={e=>{if(e.target.validity.valid&&isoDayParam(e.target.value+'-01'))select(e.target.value+'-01')}}/></label>
 <button aria-label="下个月" onClick={()=>change(1)}>›</button>
 <button onClick={()=>select(today)}>今天</button>
 <div className="schedule-tabs"><Link aria-current={!agenda?'page':undefined} href={'/life/calendar?date='+selected}>月历</Link><Link aria-current={agenda?'page':undefined} href={agendaUrl(selected)}>日程</Link></div>
 <Link href="/life/plans">周期计划</Link><button className="schedule-primary" onClick={()=>open({date:selected})}>＋ 新建</button>
 </div>
 {store.error&&<p role="alert">{store.error}<button onClick={store.retry}>重试</button></p>}
 {store.readFailed&&<ReadStatus status="待办未同步"/>}
 {agenda?<Agenda key={selected} selected={selected} todos={store.items} now={now} open={open}/>:<Month selected={selected} todos={store.items} now={now} open={open} select={select} change={change}/>}
 {editor&&<EventEditor editor={editor} store={store} close={()=>open(undefined)} go={select}/>}
 </LifeLayout>
}
