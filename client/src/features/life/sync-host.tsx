import {useContext, useEffect, useSyncExternalStore} from 'react';
import {getCookie} from 'typescript-cookie';
import {ProfileContext} from '../../state/profile';
import {refreshSession} from '../../utils/session';
import {
  accountIdFromToken,currentWritePause,flushSyncQueue,getLegacySyncQueueCount,getSyncQueue,
  legacyRssAction,reviewRssAction,onLocalChange,retireUnknownRss,SyncRequestError,type SyncItem
} from '../../data/local-first';
import {CLOUD_REFRESH_EVENT,invalidateLifeTodos} from './model';
import {sendQueuedMutation} from './sync';

type State = {owner:number; text:string; action?:'retry'|'legacy'};
let state:State={owner:0,text:''};
const updated='life-queue-state';
const request='life-queue-retry';
function subscribe(listener:()=>void){
  window.addEventListener(updated,listener);
  return ()=>window.removeEventListener(updated,listener);
}
const snapshot=()=>state;
export function LifeSyncStatus({showSynced=false}:{showSynced?:boolean}){
  const profile=useContext(ProfileContext);
  const current=useSyncExternalStore(subscribe,snapshot,snapshot);
  if(!profile||current.owner!==profile.id||(!current.text&&!showSynced))return null;
  const retry=async()=>{
    if(current.action==='legacy'){
      if(!window.confirm('旧版全部已读缺少范围，或原 RSS 条目已不可用。将这些操作留作本机存档，保留所有未读，之后可在 RSS 重新选择。继续吗？'))return;
      try{await retireUnknownRss(current.owner);}
      catch{window.alert('本机存档失败，旧操作仍已保留。');return;}
    }
    window.dispatchEvent(new Event(request));
  };
  return <button className={`life-sync-status ${current.action?'failed':'pending'}`}
    disabled={!!current.text&&!current.action} title={current.text||'重新读取云端'} onClick={()=>void retry()}>
    <span>{current.text||'Life 无待上传操作 · 刷新'}</span>
  </button>;
}

const actionable=(row:SyncItem)=>!legacyRssAction(row)&&row.status!=='conflict';
export default function LifeSyncHost({owner}:{owner:number}){
  useEffect(()=>{
    const token=getCookie('token');
    let live=true,active=false,again=false,refresh=false,timer=0,retries=0,blocked=false,waitUntil=0,lastFocus=0;
    const current=()=>live&&token===getCookie('token')&&owner===accountIdFromToken(token);
    const report=(text:string,action?:State['action'])=>{
      if(!current())return;
      state={owner,text,action};window.dispatchEvent(new Event(updated));
    };
    const schedule=(at:number)=>{
      waitUntil=at;window.clearTimeout(timer);
      timer=window.setTimeout(()=>void check(),Math.max(50,Math.min(2_147_000_000,at-Date.now())));
    };
    const failure=()=>{
      report('上传暂未确认 · 点击重试','retry');
      schedule(Date.now()+Math.min(300_000,2000*2**Math.min(8,retries++)));
    };
    const check=async()=>{
      if(!current())return;
      if(active){again=true;return;}
      active=true;
      try{
        let queue=await getSyncQueue(owner);
        if(!current())return;
        const pending=queue.filter(actionable).length;
        if(!navigator.onLine){report(pending?pending+' 项仅存本机':'当前离线');return;}
        if(blocked){report('请重新登录 · 本机操作已保留','retry');return;}
        if(pending){
          const requiredPause=queue.reduce((at,row)=>Math.max(at,row.retryAt||0),currentWritePause());
          const until=Math.max(waitUntil,requiredPause);
          if(until>Date.now()){
            if(requiredPause>Date.now())report('写入暂停 · 已存本机');
            schedule(until);return;
          }
          report(pending+' 项正在上传');
          if(!await refreshSession()||!current()){if(current())failure();return;}
          const result=await flushSyncQueue(async row=>{
            if(!current())throw new SyncRequestError('会话已变化',401);
            return sendQueuedMutation(row);
          });
          if(!current())return;
          if(result.leased){report('其他标签正在上传');schedule(Date.now()+5000);return;}
          if(result.synced)refresh=true;
          if(result.authRequired){
            blocked=true;report('请重新登录 · 本机操作已保留','retry');
            await refreshSession(true);return;
          }
          if(result.failed){
            if(result.retryAt){report('写入暂停 · 已存本机');schedule(result.retryAt);}
            else failure();
            return;
          }
          queue=await getSyncQueue(owner);
          if(queue.some(actionable)){again=true;return;}
        }
        if(!current())return;
        retries=0;waitUntil=0;window.clearTimeout(timer);
        if(queue.some(reviewRssAction))report('RSS 旧操作待核对 · 查看','legacy');
        else if(queue.length)report(queue.length+' 项冲突 · 请在 Life 核对');
        else if(await getLegacySyncQueueCount())report('旧离线记录的账号待核对');
        else report('');
      }catch{if(current())failure();}
      finally{
        active=false;
        if(current()&&refresh&&navigator.onLine&&!blocked){
          refresh=false;invalidateLifeTodos();window.dispatchEvent(new Event(CLOUD_REFRESH_EVENT));
        }
        if(current()&&again){again=false;void check();}
      }
    };
    const foreground=()=>{
      if(document.hidden||Date.now()-lastFocus<1500)return;
      lastFocus=Date.now();refresh=true;void check();
    };
    const online=()=>{refresh=true;void check();};
    const retry=()=>{blocked=false;if(state.action==='retry')waitUntil=0;online();};
    const changed=()=>void check();
    const storage=(e:StorageEvent)=>{
      if(e.key!=='life-queue-notice')return;
      try{if(JSON.parse(e.newValue||'[]')[0]===owner)online();}catch{/* Ignore old notices. */}
    };
    const unsubscribe=onLocalChange(changed);
    window.addEventListener(request,retry);
    window.addEventListener('storage',storage);
    window.addEventListener('focus',foreground);
    document.addEventListener('visibilitychange',foreground);
    window.addEventListener('online',online);
    window.addEventListener('offline',changed);
    void check();
    return ()=>{
      live=false;window.clearTimeout(timer);unsubscribe();
      window.removeEventListener(request,retry);
      window.removeEventListener('storage',storage);
      window.removeEventListener('focus',foreground);
      document.removeEventListener('visibilitychange',foreground);
      window.removeEventListener('online',online);
      window.removeEventListener('offline',changed);
    };
  },[owner]);
  return null;
}
