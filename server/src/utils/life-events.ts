export const maxEventImages=6;
export const categories = ['个人','学习','项目','重要'] as const;
export const rules=['none','daily','weekly','monthly','yearly'] as const;
export type ScheduleEvent = {
 id:string; revision:string; content:string; category:string; startAt:number; endAt:number;
 allDay:number; location:string; notes:string; imageIds?:string[]; repeatRule?:string; repeatUntil?:number|null; reminder?:number|null; todoId:number|null;
};
export type EventChange = ScheduleEvent & {base:string|null; remove:boolean};
export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const dayMs=86400000, zone=28800000;
export function validEvent(e:ScheduleEvent){
 if(!e)return false;
 const repeat=e.repeatRule??'none';
 if(!rules.some(r=>r===repeat)||e.reminder!=null&&![0,5,15,30,60,1440].includes(e.reminder))return false;
 if(repeat==='none'?e.repeatUntil!=null:e.endAt-e.startAt>dayMs||
    e.repeatUntil!=null&&(!Number.isSafeInteger(e.repeatUntil)||e.repeatUntil<e.startAt||
    e.repeatUntil>=Date.parse('2101-01-01')-zone||(e.repeatUntil+zone+1)%dayMs!==0))return false;
 return typeof e.id==='string' && uuid.test(e.id) && typeof e.revision==='string' && uuid.test(e.revision)
  && typeof e.content==='string' && !!e.content.trim() && e.content.length<=240
  && typeof e.location==='string' && e.location.length<=160 && typeof e.notes==='string' && e.notes.length<=2000
  && (e.imageIds===undefined || (Array.isArray(e.imageIds)&&e.imageIds.length<=maxEventImages
      && e.imageIds.every(id=>typeof id==='string'&&uuid.test(id))&&new Set(e.imageIds).size===e.imageIds.length))
  && categories.some(c=>c===e.category) && (e.todoId===null || (Number.isSafeInteger(e.todoId)&&e.todoId>0))
  && Number.isSafeInteger(e.startAt) && Number.isSafeInteger(e.endAt)
  && e.startAt>=Date.parse('2000-01-01')-zone && e.endAt<=Date.parse('2101-01-01')-zone
  && e.endAt>e.startAt && e.endAt-e.startAt<=366*dayMs
  && (e.allDay===0 || (e.allDay===1 && (e.startAt+zone)%dayMs===0 && (e.endAt+zone)%dayMs===0));
}
