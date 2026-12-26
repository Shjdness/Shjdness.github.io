import {useEffect,useState} from 'react';
import {getSyncQueue,onLocalChange,resolveSyncConflict,SyncConflictError,type SyncItem} from '../../data/local-first';
import {CLOUD_REFRESH_EVENT,lifeApi} from './model';
import {sendQueuedMutation} from './sync';

function describeEvent(value:any){
  if(!value?.revision)return value?.message||'暂无记录';
  const stamp=(n:number)=>new Date(n).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'});
  return [value.content,value.category,stamp(value.startAt)+' – '+stamp(value.endAt),value.location,value.notes].filter(Boolean).join('\n');
}
export function SyncConflicts() {
  const [items,setItems]=useState<SyncItem[]>([]),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const refresh=()=>{void getSyncQueue().then(queue=>setItems(queue.filter(item=>item.status==='conflict'&&item.entity!=='rss')));};
  useEffect(()=>{refresh();return onLocalChange(refresh);},[]);
  if(!items.length)return null;
  const resolve=async(item:SyncItem,local:boolean)=>{
    if(busy)return;setBusy(true);setMessage('');
    try {
      await resolveSyncConflict(item,local,async payload=>{
        if(item.entity==='event'){
          const remote=item.remote as {revision?:string};
          if(!remote?.revision)throw Error('原记录不可用，请先复制内容，再采用云端版本');
          if(!await sendQueuedMutation({...item,payload:{...payload,base:remote.revision,revision:crypto.randomUUID()}}))throw Error('未确认保存');
          return;
        }
        if(item.entity==='basic'){await sendQueuedMutation(item);return;}
        const current=item.remote as any;
        // Resolve only against the version the user has actually reviewed.
        const result=await lifeApi<any>(`/life/notes/${payload.date}`,{method:'POST',body:JSON.stringify({content:payload.content,updatedAt:new Date().toISOString(),baseUpdatedAt:current?.updatedAt,baseRevision:current?.revision})});
        if(result.saved!==true)throw new SyncConflictError(result.note);
      });
      refresh();setMessage('已处理，原始本地版本已留存在本机恢复存档');
      window.dispatchEvent(new CustomEvent(CLOUD_REFRESH_EVENT));
    } catch(error) {setMessage(error instanceof Error?error.message:'处理失败，原始记录已保留');}
    finally{setBusy(false);}
  };
  return <details className="life-backup-row"><summary>{items.length} 条修改需要合并（原始内容已保留）</summary>{items.map(item=><section key={item.id}>{item.entity==="event"&&<p>日程冲突 · {(item.payload as any).remove?"本地请求删除":"本地修改"}</p>}<p>{(item.payload as any).date}：本地内容</p><pre style={{whiteSpace:'pre-wrap'}}>{item.entity==='event'?describeEvent(item.payload):(item.payload as any).content}</pre><p>{item.entity==='basic'?'每日事项保存冲突（不会自动重试）':'检测到的云端版本'}</p><pre style={{whiteSpace:'pre-wrap'}}>{item.entity==='event'?describeEvent(item.remote):(item.remote as any)?.content || (item.remote as any)?.message || '空内容'}</pre><button disabled={busy||(item.entity==="event"&&!(item.remote as any)?.revision)} onClick={()=>void resolve(item,true)}>{item.entity==='basic'?'核对日期容量后重试':item.entity==='event'&&(item.payload as any).remove?'确认删除云端日程':'保留本地内容并更新云端'}</button><button disabled={busy} onClick={()=>void resolve(item,false)}>保留本机存档，采用云端版本</button></section>)}{message&&<p role="status">{message}</p>}</details>;
}
