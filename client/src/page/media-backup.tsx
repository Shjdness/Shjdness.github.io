import {useEffect,useRef,useState} from 'react';
import {getCookie} from 'typescript-cookie';
import {accountIdFromToken,accountStorageKey,pendingMedia} from '../data/local-first';
import {notesFetch,NotesRequestError,notesError} from './notes-api';
import {checkBytes,pack,unpack,volumes,type Catalog,type Entry} from './media-volume';
import {catalogHash,inventory,verifiedPrefix,type Progress} from './media-check';

const size=(bytes:number)=>(bytes/1048576).toFixed(2)+' MB';
export default function MediaBackup({token}:{token:string}){
    const [data,setData]=useState<Catalog>(),[busy,setBusy]=useState(false),[status,tell]=useState('');
    const [password,secret]=useState(''),[confirm,repeat]=useState(''),[archive,showArchive]=useState(false);
    const [selected,select]=useState<string[]>([]),[pending,protect]=useState(new Set<string>());
    const [ready,setReady]=useState<{url:string;name:string}>();
    const active=useRef(true),running=useRef(false),owner=accountIdFromToken(token);
    const paused=useRef(false);
    useEffect(()=>{active.current=true;return()=>{active.current=false}},[]);
    useEffect(()=>()=>{if(ready)URL.revokeObjectURL(ready.url)},[ready]);
    const guard=()=>{if(!active.current||!owner||getCookie('token')!==token)throw Error('当前会话已变更。')};
    const run=async(job:()=>Promise<void>)=>{
        if(running.current)return;
        running.current=true;paused.current=false;setBusy(true);tell('正在处理…');setReady(undefined);
        try{guard();await job()}catch(error){
            tell(error instanceof NotesRequestError?notesError(error):error instanceof Error?error.message:'操作失败，请重试。');
        }finally{running.current=false;setBusy(false)}
    };
    const scan=async()=>{
        const result=await inventory(token,owner!,guard);
        const local=await pendingMedia(owner!);
        guard();protect(local);select([]);setData(result);
        return result;
    };
    const read=async(row:Entry)=>{
        guard();
        const response=await notesFetch(token,'/media/'+row.id,{},60000);
        const bytes=new Uint8Array(await response.arrayBuffer());
        guard();return bytes;
    };
    const verify=async(full:boolean)=>{
        const catalog=await scan();
        if(!catalog.items.length){tell('图片库为空。');return;}
        const key=await catalogHash(catalog);
        const stamp=catalog.items.length+' 张 · '+key.slice(0,16).toUpperCase();
        if(!full){tell('云端清单 '+stamp+'。尚未核验原图文件。');return;}
        const storage=accountStorageKey('media-check:v1',catalog.ownerId);
        let previous:Progress|undefined;
        try{previous=JSON.parse(localStorage.getItem(storage)||'null');}catch{}
        const prefix=verifiedPrefix(previous,key,catalog.items.length);
        const start=prefix&&window.confirm('同一份清单上次已核验 '+prefix+' 张。继续剩余部分？取消将从头核验。')?prefix:0;
        for(let i=start;i<catalog.items.length;i++){
            guard();
            if(paused.current){tell('已暂停。再次核验时可从本机保存的进度继续。');return;}
            tell('核验云端原图 '+(i+1)+' / '+catalog.items.length);
            await checkBytes(catalog.items[i],await read(catalog.items[i]));
            guard();
            try{localStorage.setItem(storage,JSON.stringify({key,count:i+1,time:Date.now()}));}catch{}
        }
        if(await catalogHash(await scan())!==key)throw Error('核验期间清单已变化，请重新核验。');
        guard();
        try{localStorage.removeItem(storage);}catch{}
        tell((start?'包含上次已核验的 '+start+' 张。':'')+'云端原图全部通过校验。请在另一台设备上核对 '+stamp);
    };
    const groups=volumes(data?.items??[]);
    const exportPart=async(part:number)=>{
        if(!data||password!==confirm||password.length<12)throw Error('请输入至少 12 位口令，并再次确认。');
        let done=0;
        const file=await pack(data,groups[part],password,async row=>{
            tell('读取原图 '+(++done)+' / '+groups[part].length);return read(row);
        });
        await unpack(file,password,data.account);guard();
        setReady({url:URL.createObjectURL(file),name:'格式塔核心-原图-'+new Date().toISOString().slice(0,10)+'-'+(part+1)+'of'+groups.length+'.gtimg'});
        tell('已加密并验证本卷，可下载保存。');
    };
    const restore=async(file:File)=>{
        const catalog=await scan();
        const files=await unpack(file,password,catalog.account,catalog.ownerId);
        const known=new Map(catalog.items.map(row=>[row.id,row.digest]));
        if(files.some(({row})=>known.has(row.id)&&known.get(row.id)!==row.digest))throw Error('同编号原图内容不同，已停止。');
        const missing=[];
        for(const item of files){
            if(!known.has(item.row.id)){missing.push(item);continue;}
            try{await checkBytes(item.row,await read(item.row))}
            catch(e){if(e instanceof NotesRequestError&&e.status===404)missing.push(item);else throw e}
        }
        guard();
        if(!missing.length){tell('已核对 '+files.length+' 张原图，云端内容一致。');return;}
        if(!window.confirm('本卷已验证 '+files.length+' 张，补回缺失的 '+missing.length+' 张？不会覆盖已有图片或发布文章。')){tell('已取消恢复。');return;}
        let done=0;
        for(const {row,bytes} of missing){
            // Keep long restores below the per-account upload budget. Re-running skips verified files.
            if(done>0)await new Promise(resolve=>setTimeout(resolve,2200));
            guard();tell('恢复 '+(done+1)+' / '+missing.length+'，中断后可重新选择本卷。');
            const body=new FormData();
            body.set('file',new Blob([bytes],{type:row.mime}),row.name);
            body.set('id',row.id);body.set('name',row.name);
            await notesFetch(token,'/media/',{method:'POST',body},60000);
            await checkBytes(row,await read(row));done++;
        }
        await scan();tell('已补回并复核 '+done+' 张原图。');
    };
    const choices=(data?.items??[]).filter(i=>archive?i.archived:!i.archived&&!i.used&&!pending.has(i.id));
    const change=async()=>{
        if(!window.confirm(archive?'将选中的图片移回图片库？':'将所选图片移入归档？原图仍保留，可随时移回。')){tell('已取消。');return;}
        const local=await pendingMedia(owner!);
        const ids=selected.filter(id=>archive||!local.has(id));
        guard();
        if(!ids.length)throw Error('本机有待同步引用，已跳过。');
        const result=await (await notesFetch(token,'/media/archive',{method:'POST',body:JSON.stringify({archive:!archive,ids})})).json();
        if(result?.ownerId!==owner||!Array.isArray(result.updated))throw Error('请刷新查看结果。');
        await scan();tell('已'+(archive?'移回 ':'归档 ')+result.updated.length+' 张，跳过 '+(selected.length-result.updated.length)+' 张。');
    };
    return <details className="media-vault">
        <summary>原图备份与整理</summary>
        <p>备份已同步的图库原图。外链图片、本机稿和文字记录需另存。</p>
        <div className="media-actions">
            <button disabled={busy} onClick={()=>void run(async()=>{await scan();tell('清单已更新。')})}>检查引用</button>
            <button disabled={busy} onClick={()=>void run(()=>verify(false))}>清单快查</button>
            <button disabled={busy} onClick={()=>void run(()=>verify(true))}>跨设备核验原图</button>
            {busy&&status.startsWith('核验云端原图')&&<button onClick={()=>{paused.current=true}}>暂停</button>}
        </div>
        <output aria-live="polite">{status}</output>
        {data&&<p>共 {data.items.length} 张 · {size(data.items.reduce((a,i)=>a+i.bytes,0))} · 云端使用中 {data.items.filter(i=>i.used).length} 张</p>}
        <label>备份口令（至少 12 位，请另行保管）<input type="password" autoComplete="new-password" disabled={busy} value={password} onChange={e=>secret(e.target.value)}/></label>
        {!!groups.length&&<>
            <label>确认导出口令<input type="password" autoComplete="new-password" disabled={busy} value={confirm} onChange={e=>repeat(e.target.value)}/></label>
            <p>每卷单独下载保存。口令无法找回。</p>
            <div className="media-actions">{groups.map((part,i)=><button key={i} disabled={busy} onClick={()=>void run(()=>exportPart(i))}>加密第 {i+1} 卷 · {part.length} 张</button>)}</div>
            {ready&&<a className="underline" href={ready.url} download={ready.name}>下载 {ready.name}</a>}
        </>}
        <label>校验与恢复原图<input type="file" disabled={busy} accept=".gtimg" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void run(()=>restore(file))}}/></label>
        {data&&<>
            <div className="media-actions">{['未使用','已归档'].map((label,i)=><button key={label} disabled={busy} aria-pressed={!!i===archive} onClick={()=>{showArchive(!!i);select([])}}>{label}</button>)}</div>
            <p>{archive?'归档保留原图，不释放存储空间。':'已排除云端引用和本机草稿、同步队列。其他设备的离线内容仍可使用原图。'}</p>
            <div className="media-list">{choices.map(row=><label key={row.id}>
                <input type="checkbox" checked={selected.includes(row.id)} disabled={busy||selected.length>=50&&!selected.includes(row.id)}
                  onChange={e=>select(e.target.checked?[...selected,row.id]:selected.filter(id=>id!==row.id))}/>
                <span>{row.name}</span><small>{size(row.bytes)}</small>
            </label>)}</div>
            {choices.length?<button disabled={!selected.length||busy} onClick={()=>void run(change)}>{archive?'移回图片库':'归档所选'}（{selected.length}）</button>:<p>这里没有图片。</p>}
        </>}
    </details>
}
