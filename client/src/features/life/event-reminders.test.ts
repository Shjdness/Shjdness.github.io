import {expect,it,vi} from 'vitest';
import {eventsOn,midnight,timeOf} from './agenda';
import {calendarFile,dueNow} from './event-reminders';
import {validEvent,dayMs,type ScheduleEvent} from '../../../../server/src/utils/life-events';
vi.mock('./model',()=>({lifeApi:vi.fn()}));
const startAt=midnight('2024-01-31')+3600000;
const event:ScheduleEvent={id:crypto.randomUUID(),revision:crypto.randomUUID(),content:'会议',category:'项目',startAt,
    endAt:startAt+3600000,allDay:0,notes:'私密备注',location:'',todoId:null,repeatRule:'monthly',reminder:15};
it('skips absent month days and leap years without rolling into another day',()=>{
    expect(eventsOn(event,midnight('2024-02-29'))).toHaveLength(0);
    expect(eventsOn(event,midnight('2024-03-01'))).toHaveLength(0);
    const [march]=eventsOn(event,midnight('2024-03-31'));
    expect(timeOf(march.startAt)).toBe('01:00');
    expect(march.series).toBe(event);
    const leap={...event,repeatRule:'yearly',startAt:midnight('2024-02-29'),endAt:midnight('2024-03-01'),allDay:1};
    expect(eventsOn(leap,midnight('2025-03-01'))).toHaveLength(0);
    expect(eventsOn(leap,midnight('2028-02-29'))).toHaveLength(1);
});
it('handles midnight spill, inclusive stop and stale reminders',()=>{
    const daily={...event,repeatRule:'daily',startAt:startAt-5400000,endAt:startAt,repeatUntil:midnight('2024-02-01')-1};
    expect(validEvent(daily)).toBe(true);
    expect(eventsOn(daily,midnight('2024-01-31'))).toHaveLength(2);
    expect(eventsOn(daily,midnight('2024-02-01'))).toHaveLength(1);
    expect(validEvent({...daily,endAt:daily.startAt+dayMs+1})).toBe(false);
    expect(dueNow([event,event],startAt-900000).size).toBe(1);
    expect(dueNow([event],startAt-600000).size).toBe(0);
    expect(dueNow([{...event,reminder:null}],startAt).size).toBe(0);
    const day=midnight('2024-02-02');
    expect(dueNow([{...daily,startAt:day,endAt:day+dayMs,repeatUntil:null,reminder:1440,allDay:1}],day-15*3600000).size).toBe(1);
});
it('exports an Asia/Shanghai series with a system alarm and escaped summary',()=>{
    const body=calendarFile({...event,content:'会议\r\nATTENDEE:a,b;'+ '测试'.repeat(50)});
    expect(body).toContain('DTSTART;TZID=Asia/Shanghai:20240131T010000');
    expect(body).toContain('RRULE:FREQ=MONTHLY');
    expect(body).toContain('TRIGGER:-PT15M');
    expect(body).not.toContain('私密备注');
    expect(body).not.toContain('\r\nATTENDEE');
    expect(body.split('\r\n').every(line=>new TextEncoder().encode(line).length<=75)).toBe(true);
});
