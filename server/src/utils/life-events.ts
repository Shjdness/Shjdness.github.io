export const maxEventImages=6;
export const categories = ['个人','学习','项目','重要'] as const;
export type ScheduleEvent = {
 id:string; revision:string; content:string; category:string; startAt:number; endAt:number;
 allDay:number; location:string; notes:string; imageIds?:string[]; todoId:number|null;
};
export type EventChange = ScheduleEvent & {base:string|null; remove:boolean};
export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const dayMs=86400000, zone=28800000;
export function validEvent(e:ScheduleEvent){
 return !!e && typeof e.id==='string' && uuid.test(e.id) && typeof e.revision==='string' && uuid.test(e.revision)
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
