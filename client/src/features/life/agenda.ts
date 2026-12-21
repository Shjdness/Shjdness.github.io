import {dayMs,zone,type ScheduleEvent,type EventChange} from '../../../../server/src/utils/life-events';
import type {DailyBasic,LifeTodo} from './model';

export const dayOf=(ms:number)=>new Date(ms+zone).toISOString().slice(0,10);
export const timeOf=(ms:number)=>new Date(ms+zone).toISOString().slice(11,16);
export const midnight=(date:string)=>Date.parse(date)-zone;
export const dayLabel=(date:string)=>new Date(date+'T00:00:00Z').toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'short',timeZone:'UTC'});
export function datesOf(month:string) {
 const start=Date.parse(month+'-01'),end=new Date(start);
 end.setUTCMonth(end.getUTCMonth()+1);
 return Array.from({length:(end.getTime()-start)/dayMs},(_,i)=>dayOf(start+i*dayMs));
}
// Each row keeps its original series for editing. Only the displayed occurrence moves.
export type Occurrence=ScheduleEvent&{series?:ScheduleEvent};
export function eventsOn(e:ScheduleEvent,start:number):Occurrence[]{
 const end=start+dayMs;
 if(!e.repeatRule||e.repeatRule==='none')return e.startAt<end&&e.endAt>start?[e]:[];
 const anchor=new Date(e.startAt+zone),duration=e.endAt-e.startAt;
 const results:Occurrence[]=[];
 for(const midnight of [start-dayMs,start]){
   const at=midnight+(e.startAt+zone)%dayMs;
   if(at<e.startAt||at+duration<=start||at>(e.repeatUntil??Infinity))continue;
   const date=new Date(at+zone);
   if(e.repeatRule==='weekly'&&date.getUTCDay()!==anchor.getUTCDay())continue;
   if((e.repeatRule==='monthly'||e.repeatRule==='yearly')&&date.getUTCDate()!==anchor.getUTCDate())continue;
   if(e.repeatRule==='yearly'&&date.getUTCMonth()!==anchor.getUTCMonth())continue;
   results.push({...e,series:e,startAt:at,endAt:at+duration});
 }
 return results;
}
export function overlay(events:ScheduleEvent[],changes:EventChange[]){
 const result=new Map(events.map(e=>[e.id,e]));
 for(const e of changes)if(e.remove)result.delete(e.id);else result.set(e.id,e);
 return [...result.values()];
}
export type Row={key:string;title:string;time:string;category:string;done:boolean;event?:ScheduleEvent;href?:string;rank:number;priority?:boolean;todo?:LifeTodo};
export function agendaFor(date:string,events:ScheduleEvent[],basics:DailyBasic[],todos:LifeTodo[]){
 const start=midnight(date),end=start+dayMs;
 const plan=basics.filter(b=>b.date===date);
 const tasks=new Map(todos.map(t=>[t.id,t]));
 const slots=events.flatMap(e=>eventsOn(e,start));
 const linked=new Set(slots.map(e=>e.todoId));
 const rows:Row[]=slots.map(e=>{
   const todo=e.todoId?tasks.get(e.todoId):undefined;
   const basic=plan.find(b=>b.clientKey==='event:'+e.id+':'+date||(todo&&b.todoId===todo.id));
   const priority=!!basic;
   return {key:e.series?e.id+':'+e.startAt:e.id,title:e.content,category:e.category,done:!!(todo?.completed??basic?.completed),event:e,todo,priority,
    time:e.allDay?'全天':(e.startAt<start?'前日':timeOf(e.startAt))+'–'+(e.endAt===end?'24:00':e.endAt>end?'次日':timeOf(e.endAt)),
    rank:e.allDay?0:e.startAt};
 });
 for(const b of plan){
   if((b.todoId&&linked.has(b.todoId))||slots.some(e=>b.clientKey==='event:'+e.id+':'+date))continue;
   const todo=b.todoId?tasks.get(b.todoId):undefined;
   rows.push({key:'plan'+b.id,title:todo?.content??b.content,category:'重要',done:Boolean(todo?.completed??b.completed),priority:true,
    time:'三件事',rank:1,href:'/life/todos?date='+date,todo});
 }
 for(const t of todos){
   if(t.type!=='task'||!t.deadlineAt)continue;
   const ms=new Date(t.deadlineAt).getTime();
   if(!(ms>=start&&ms<end))continue;
   const time=(ms>=end-1000?'全天':timeOf(ms))+' 截止';
   const existing=rows.find(r=>r.priority&&!r.event&&r.todo?.id===t.id);
   if(existing){existing.time=time;continue;}
   rows.push({key:'due'+t.id,title:t.content,time,done:!!t.completed,category:'重要',rank:ms>=end-1000?0:ms,
    href:t.id>0?'/life/todos?todo='+t.id:'/life/todos',todo:t});
 }
 return rows.sort((a,b)=>a.rank-b.rank||a.key.localeCompare(b.key));
}
export function preview(rows:Row[],now:number){
 const passed=(r:Row)=>Number(r.done||!!(r.event&&r.event.endAt<=now));
 return rows.slice().sort((a,b)=>passed(a)-passed(b)).slice(0,4);
}
