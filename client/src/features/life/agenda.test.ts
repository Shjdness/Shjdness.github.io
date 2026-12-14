import {it,expect} from 'vitest';
import {agendaFor,datesOf,midnight,overlay,preview} from './agenda';
import {validEvent} from '../../../../server/src/utils/life-events';
const day='2026-12-31',time=midnight(day);
const event={id:crypto.randomUUID(),revision:crypto.randomUUID(),content:'会议',category:'项目',startAt:time+23*3600000,endAt:time+25*3600000,location:'',notes:'',allDay:0,todoId:1};
const todo={id:1,content:'计划',completed:0,type:'task' as const,deadlineAt:new Date(time+86400000-1000)};
it('splits a year boundary without adding the exclusive end day',()=>{
 expect(agendaFor(day,[event],[],[])[0].time).toBe('23:00–次日');
 expect(agendaFor('2027-01-01',[event],[],[])[0].time).toBe('前日–01:00');
 expect(agendaFor('2027-01-01',[{...event,endAt:midnight('2027-01-01')}],[],[])).toEqual([]);
 expect(datesOf('2028-02')).toHaveLength(29);
});
it('merges priorities with time slots but keeps the due date',()=>{
 const plan={id:3,date:day,todoId:1,completed:0,sortOrder:0,content:'计划'};
 const rows=agendaFor(day,[event],[plan],[{...todo,completed:1}]);
 expect(rows).toHaveLength(2);
 expect(rows.every(r=>r.done)).toBe(true);
 expect(agendaFor(day,[],[plan],[todo])).toHaveLength(1);
});
it('replays pending event changes by stable key and caps dense days',()=>{
 const change={...event,base:null,remove:false};
 expect(overlay([event],[change,{...change,remove:true}])).toEqual([]);
 const slots=Array.from({length:20},()=>({...event,id:crypto.randomUUID()}));
 expect(preview(agendaFor(day,slots,[],[]),time)).toHaveLength(4);
});
it('requires valid Beijing all-day boundaries',()=>{
 expect(validEvent({...event,allDay:1})).toBe(false);
 expect(validEvent({...event,allDay:1,startAt:time,endAt:time+86400000})).toBe(true);
});
