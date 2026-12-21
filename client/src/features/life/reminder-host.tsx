import {useEffect,useState} from 'react';
import {getCookie} from 'typescript-cookie';
import {accountIdFromToken} from '../../data/local-first';
import type {ScheduleEvent} from '../../../../server/src/utils/life-events';
import {CLOUD_REFRESH_EVENT} from './model';
import {dayOf} from './agenda';
import {dueNow,reminderEvents,reminderKey} from './event-reminders';

const preferenceChange='life-reminder-preference';
function enabled(owner:number){
    return 'Notification' in window&&Notification.permission==='granted'&&localStorage.getItem(reminderKey(owner))==='1';
}
export function ReminderControl({owner}:{owner:number}){
    const [on,set]=useState(()=>enabled(owner)),[error,report]=useState('');
    const toggle=async()=>{
        try{
            report('');
            if(!on&&(!('Notification' in window)||await Notification.requestPermission()!=='granted')){
                report('未获得通知权限。可将已保存的日程导入系统日历。');return;
            }
            if(accountIdFromToken(getCookie('token'))!==owner)return;
            localStorage.setItem(reminderKey(owner),on?'0':'1');set(!on);
            window.dispatchEvent(new Event(preferenceChange));
        }catch{report('此浏览器无法开启提醒，请使用系统日历。')}
    };
    return <><button type="button" onClick={()=>void toggle()}>{on?'关闭本机网站通知':'开启本机网站通知'}</button>
        <small>{error||'网站运行时提醒。关闭网站后可用系统日历，导入后需手动更新。'}</small></>;
}

export default function ReminderHost({owner}:{owner:number}){
    useEffect(()=>{
        let active=true,loading=false,refresh=0,rows:ScheduleEvent[]=[],version=0;
        const token=getCookie('token');
        const current=()=>active&&enabled(owner)&&getCookie('token')===token&&accountIdFromToken(token)===owner;
        const tick=async()=>{
            if(!current()||loading)return;
            loading=true;
            try{
                if(Date.now()>=refresh){
                    const at=version;
                    const latest=await reminderEvents(owner,Date.now(),current);
                    if(at!==version||!current())return;
                    rows=latest;refresh=Date.now()+180000;
                }
                const notify=async()=>{
                    if(!current())return;
                    const key=reminderKey(owner)+':sent',now=Date.now();
                    const recent=new Map<string,number>(JSON.parse(localStorage.getItem(key)??'[]'));
                    for(const [k,time] of recent)if(now-time>day)recent.delete(k);
                    for(const [id,e] of dueNow(rows,now)){
                        if(recent.has(id)||!current())continue;
                        const options={body:'打开日历查看安排',tag:'life-'+id,data:{date:dayOf(e.startAt)}};
                        const sw=await navigator.serviceWorker?.getRegistration();
                        if(!current())return;
                        if(sw?.active&&sw.showNotification)await sw.showNotification('格式塔核心 · 日程提醒',options);
                        else new Notification('格式塔核心 · 日程提醒',options);
                        recent.set(id,now);localStorage.setItem(key,JSON.stringify([...recent]));
                    }
                };
                if(navigator.locks)await navigator.locks.request('life-reminder-'+owner,notify);
                else await notify();
            }finally{loading=false}
        };
        const start=()=>void tick().catch(()=>undefined);
        const reload=()=>{refresh=0;version++;start()};
        const events=['online','focus','storage',preferenceChange,CLOUD_REFRESH_EVENT];
        const day=86400000;
        const storage=(e:StorageEvent)=>{if(e.key===reminderKey(owner))reload()};
        for(const name of events)if(name!=='storage')window.addEventListener(name,reload);
        window.addEventListener('storage',storage);
        const interval=setInterval(start,30000);start();
        return ()=>{active=false;clearInterval(interval);window.removeEventListener('storage',storage);
            for(const name of events)window.removeEventListener(name,reload)};
    },[owner]);
    return null;
}
