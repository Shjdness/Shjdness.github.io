import {useEffect,useSyncExternalStore} from 'react';
import {getCookie,removeCookie,setCookie} from 'typescript-cookie';
import {accountIdFromToken} from '../data/local-first';
import type {Profile} from '../state/profile';
import {endpoint} from '../main';

const cacheKey='shjdshy-life-profile';
const channelName='site:session';
const token=()=>getCookie('token');
const watchers=new Set<()=>void>();
let known:string|undefined;
let channel:BroadcastChannel|undefined;
let pending:{credential:string;promise:Promise<boolean>}|undefined;
let verifiedAt=0;
let state:{profile?:Profile;message?:string;generation:number}={generation:0};

function publish(profile?:Profile,message?:string,reset=false){
  const previous=state.profile;
  const different=previous?.id!==profile?.id||previous?.role!==profile?.role||previous?.canWrite!==profile?.canWrite;
  state={profile,message,generation:state.generation+Number(reset||different)};
  watchers.forEach(notify=>notify());
}

function initialProfile(credential?:string) {
  const id=accountIdFromToken(credential);
  if(!id)return;
  try{
    const data=JSON.parse(localStorage.getItem(cacheKey)||'null') as Profile|null;
    if(data?.id===id&&(!data.session||data.session.expiresAt*1000>Date.now()))return data;
  }catch{ /* A blocked cache must not prevent online verification. */ }
}

function change(credential?:string,message?:string){
  known=credential;
  pending=undefined;
  verifiedAt=0;
  publish(undefined,message,true);
}

function signal(){
  // Never send a token or profile through the cross-tab signal.
  try{localStorage.removeItem(cacheKey);localStorage.setItem(channelName,crypto.randomUUID());}catch{}
  channel?.postMessage('changed');
}

export function installSession(value:string){
  if(!accountIdFromToken(value))return;
  setCookie('token',value,{expires:7,path:'/',sameSite:'lax',secure:window.location.protocol==='https:'});
  change(token());
  signal();
}

function clear(credential:string,message?:string){
  if(token()!==credential)return;
  removeCookie('token',{path:'/'});
  change(undefined,message);
  signal();
}

export async function signOut(){
  const credential=token();
  if(!credential||known!==credential||!window.dispatchEvent(new Event('site:before-logout',{cancelable:true})))return;
  clear(credential);
  try{
    const response=await fetch(endpoint+'/user/sessions/logout',{method:'POST',headers:{Authorization:'Bearer '+credential},
      keepalive:true,cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(response.status===401||response.ok&&(await response.json()).revoked===true)return;
  }catch{ /* The local session is already closed. */ }
  if(!token())publish(undefined,'本机已退出，未确认服务器撤销。可重新登录后退出其他设备。');
}

export async function signOutOthers(){
  const credential=token();
  if(!credential||credential!==known||!state.profile?.session?.canRevokeOthers)return false;
  try{
    const response=await fetch(endpoint+'/user/sessions/logout-others',{method:'POST',headers:{Authorization:'Bearer '+credential},
      cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(response.status===401)clear(credential,'请重新登录，本机待传内容仍保留。');
    return credential===token()&&response.ok&&(await response.json()).revoked===true;
  }catch{return false;}
}

async function verify(credential:string){
  const generation=state.generation;
  const current=()=>generation===state.generation&&known===credential&&token()===credential;
  try{
    const response=await fetch(endpoint+'/user/profile',{headers:{Authorization:'Bearer '+credential},
      cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!current())return false;
    if([401,403,404].includes(response.status)){
      clear(credential,'请重新登录，本机待传内容仍保留。');
      return false;
    }
    if(!response.ok)return false;
    const data=await response.json();
    if(!current()||!data?.id||data.id!==accountIdFromToken(credential))return false;
    const role=data.role==='owner'||data.role==='trusted'?data.role:'member';
    const profile:Profile={id:data.id,name:data.username,avatar:data.avatar||'',permission:role==='owner',
      canWrite:role!=='member'&&data.canWrite===true,role,session:data.session};
    const prior=state.profile;
    const downgraded=(prior?.role==='owner'&&role!=='owner')||(prior?.canWrite&&!profile.canWrite);
    verifiedAt=Date.now();
    publish(profile,downgraded?'登录权限已改变，本机待传内容仍保留。':undefined);
    try{localStorage.setItem(cacheKey,JSON.stringify(profile));}catch{}
    return profile.canWrite;
  }catch{return false;}
}

export function refreshSession(force=false):Promise<boolean>{
  const credential=token();
  if(credential!==known)change(credential);
  if(!credential||!navigator.onLine)return Promise.resolve(false);
  if(pending?.credential===credential)return pending.promise;
  if(!force&&verifiedAt&&Date.now()-verifiedAt<3000)return Promise.resolve(!!state.profile?.canWrite);
  const promise=verify(credential).finally(()=>{if(pending?.promise===promise)pending=undefined;});
  pending={credential,promise};
  return promise;
}

function subscribe(notify:()=>void){
  watchers.add(notify);
  return ()=>{watchers.delete(notify);};
}

export function useSession(){
  const snapshot=useSyncExternalStore(subscribe,()=>state,()=>state);
  useEffect(()=>{
    const credential=token();
    if(credential&&known!==credential){
      known=credential;
      publish(initialProfile(credential));
    }
    const check=()=>{void refreshSession();};
    const resume=()=>{if(!document.hidden)check();};
    const changeTab=()=>{
      if(known!==token())change(token());
      if(known)check();
    };
    const storage=(event:StorageEvent)=>{
      if(event.key===channelName||event.key===null)changeTab();
      if(event.key===cacheKey&&event.newValue&&known===token()){
        const cached=initialProfile(known);
        if(cached&&state.profile&&(cached.role!==state.profile.role||cached.canWrite!==state.profile.canWrite)){
          change(known);void refreshSession(true);
        }
      }
    };
    // Cover cached private DOM before the browser freezes a history entry.
    const hide=(e:PageTransitionEvent)=>{if(e.persisted&&known)document.documentElement.style.visibility='hidden';};
    const restore=(e:PageTransitionEvent)=>{
      if(!e.persisted)return;
      if(known!==token())change(token());
      void refreshSession(true);
      requestAnimationFrame(()=>{document.documentElement.style.visibility='';});
    };
    if(typeof BroadcastChannel!=='undefined'){
      channel=new BroadcastChannel(channelName);
      channel.onmessage=changeTab;
    }
    window.addEventListener('storage',storage);
    window.addEventListener('online',check);
    window.addEventListener('focus',check);
    window.addEventListener('pagehide',hide);
    window.addEventListener('pageshow',restore);
    document.addEventListener('visibilitychange',resume);
    const timer=window.setInterval(()=>{if(known&&!document.hidden)check();},60_000);
    check();
    return ()=>{
      channel?.close();channel=undefined;
      window.removeEventListener('storage',storage);
      window.removeEventListener('online',check);
      window.removeEventListener('focus',check);
      window.removeEventListener('pagehide',hide);
      window.removeEventListener('pageshow',restore);
      document.removeEventListener('visibilitychange',resume);
      window.clearInterval(timer);
    };
  },[]);
  return snapshot;
}
