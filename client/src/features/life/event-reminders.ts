import type {ScheduleEvent} from '../../../../server/src/utils/life-events';
import {dayMs} from '../../../../server/src/utils/life-events';
import {dayOf,eventsOn,midnight,overlay} from './agenda';
import {getSyncQueue} from '../../data/local-first';
import type {EventChange} from '../../../../server/src/utils/life-events';
import {lifeApi} from './model';

export const reminderKey=(owner:number)=>'account:'+owner+':schedule-notify';
export function dueNow(events:ScheduleEvent[],now:number){
    const due=new Map<string,ScheduleEvent>();
    for(const e of events){
        if(e.reminder==null)continue;
        const target=now+e.reminder*60000-(e.allDay?9*3600000:0);
        for(const start of new Set([midnight(dayOf(target)),midnight(dayOf(target-300000))])){
            for(const row of eventsOn(e,start)){
                const lag=target-row.startAt;
                if(lag>=0&&lag<300000)due.set(row.id+':'+row.startAt,row);
            }
        }
    }
    return due;
}

export async function reminderEvents(owner:number,now:number,current:()=>boolean){
    const queue=await getSyncQueue(owner);
    const changes=queue.filter(i=>i.entity==='event'&&i.status!=='conflict').map(i=>i.payload as EventChange);
    const events:ScheduleEvent[]=[];
    const months=new Set([now-dayMs,now,now+dayMs].map(ms=>dayOf(ms).slice(0,7)));
    for(const month of months){
        let after:string|null=null;
        for(let i=0;i<25;i++){
            if(!current())return [];
            const page:{ownerId:number;events:ScheduleEvent[];after:string|null}=await lifeApi('/life/events?month='+month+(after?'&after='+encodeURIComponent(after):''));
            if(page.ownerId!==owner||!Array.isArray(page.events))throw Error('日程读取失败');
            events.push(...page.events);after=page.after;
            if(!after)break;
        }
    }
    return overlay(events,changes);
}

const stamp=(ms:number)=>new Date(ms).toISOString().replace(/[-:]/g,'').slice(0,15)+'Z';
const escapeText=(value:string)=>value.replace(/\\/g,'\\\\').replace(/\r\n?|\n/g,'\\n').replace(/[;,]/g,m=>'\\'+m);
function fold(line:string){
    let n=0,result='';
    for(const char of line){
        const bytes=new TextEncoder().encode(char).length;
        if(n+bytes>75){result+='\r\n ';n=1}
        result+=char;n+=bytes;
    }
    return result;
}
export function calendarFile(e:ScheduleEvent){
    const field=(ms:number)=>e.allDay?';VALUE=DATE:'+dayOf(ms).replaceAll('-',''):':'+stamp(ms);
    const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Gestalt//Life//ZH','BEGIN:VEVENT',
        'UID:'+e.id+'@shjdness.github.io','DTSTAMP:'+stamp(Date.now()),'SUMMARY:'+escapeText(e.content),
        'DTSTART'+field(e.startAt),'DTEND'+field(e.endAt)];
    if(e.location)lines.push('LOCATION:'+escapeText(e.location));
    if(e.repeatRule&&e.repeatRule!=='none'){
        // Local wall time keeps the 1st of each month on the 1st even before 08:00.
        if(!e.allDay){
            lines.splice(3,0,'BEGIN:VTIMEZONE','TZID:Asia/Shanghai','BEGIN:STANDARD','DTSTART:19910101T000000','TZOFFSETFROM:+0800','TZOFFSETTO:+0800','END:STANDARD','END:VTIMEZONE');
            for(const [name,time] of [['DTSTART',e.startAt],['DTEND',e.endAt]] as const){
                lines[lines.indexOf(name+field(time))]=name+';TZID=Asia/Shanghai:'+stamp(time+28800000).slice(0,-1);
            }
        }
        lines.push('RRULE:FREQ='+e.repeatRule.toUpperCase()+(e.repeatUntil?';UNTIL='+(e.allDay?dayOf(e.repeatUntil).replaceAll('-',''):stamp(e.repeatUntil)):''));
    }
    if(e.reminder!=null){
        const minutes=(e.allDay?540:0)-e.reminder;
        lines.push('BEGIN:VALARM','ACTION:DISPLAY','DESCRIPTION:日程提醒','TRIGGER:'+(minutes<0?'-':'')+'PT'+Math.abs(minutes)+'M','END:VALARM');
    }
    return [...lines,'END:VEVENT','END:VCALENDAR',''].map(fold).join('\r\n');
}
export function exportEvent(e:ScheduleEvent){
    const url=URL.createObjectURL(new Blob([calendarFile(e)],{type:'text/calendar;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download='日程-'+dayOf(e.startAt)+'.ics';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
}
