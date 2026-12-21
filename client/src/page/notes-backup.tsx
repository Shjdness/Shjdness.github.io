import {lazy,Suspense} from 'react';
import { useEffect, useRef, useState } from 'react';
import { getCookie } from 'typescript-cookie';
import { notesFetch, NotesRequestError } from './notes-api';

const MediaBackup=lazy(()=>import('./media-backup'));
type Backup = {id:string;filename:string;capturedAt:string;diary:number;memo:number;drafts:number;articleDrafts?:number;bytes:number};
type Settings = {available:boolean;paused:boolean;automatic:boolean};
type Preview = {id:number;title:string;kind:'diary'|'memo'|'article'|'essay';state:'same'|'conflict'|'missing'};
type Records = {backups:Backup[];next:string|null};
const base='/notes-backups';
const timeFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'});
const stateNames={same:'相同',missing:'可补回',conflict:'有冲突'};

export function BackupControls({token,onRestored}:{token:string;onRestored:()=>void}) {
    const [open,setOpen]=useState(false);
    const [month,setMonth]=useState(()=>new Date(Date.now()+8*3600_000).toISOString().slice(0,7));
    const [settings,setSettings]=useState<Settings>();
    const [records,setRecords]=useState<Records>();
    const [preview,setPreview]=useState<{backup:Backup;notes:Preview[]}>();
    const [selection,setSelection]=useState<number[]>([]);
    const [copyConflicts,setCopyConflicts]=useState(false);
    const [message,setMessage]=useState('');
    const [busy,setBusy]=useState(false);
    const panel=useRef<HTMLDivElement>(null);
    const generation=useRef(0);
    const read=async <T,>(path:string,options?:RequestInit)=>await (await notesFetch(token,base+path,options)).json() as T;
    const list=(cursor?:string) => read<Records>('/?'+new URLSearchParams({month,...(cursor?{cursor}:{})}));
    useEffect(()=>{
        if(!open)return;
        const request=++generation.current;
        setRecords(undefined);setPreview(undefined);setSelection([]);setCopyConflicts(false);
        void (async()=>{
            try {
                const actual=await read<Settings>('/settings');
                if(request!==generation.current)return;
                setSettings(actual);
                if(actual.available){
                    const rows=await list();
                    if(request===generation.current)setRecords(rows);
                }
            } catch {if(request===generation.current)setMessage('无法读取备份状态，请重新打开记录后重试。');}
        })();
        return ()=>{generation.current++;};
    },[open,month,token]);
    useEffect(()=>{if(open)panel.current?.focus();},[open]);
    const run=async (action:()=>Promise<void>)=>{
        if (busy || getCookie('token')!==token) return;
        setBusy(true);setMessage('');
        try {await action();}
        catch(error){
            setMessage(error instanceof NotesRequestError && error.status===503
                ? '云端备份暂不可用，请稍后再试。'
                : '暂未确认操作结果。请刷新备份记录核对。');
        } finally {setBusy(false);}
    };
    const create=()=>run(async()=>{
        const result=await read<{state:string;backup?:Backup}>('/',{method:'POST'});
        if(result.state==='too-large'){setMessage('笔记超过单份备份容量，未生成文件。');return;}
        if(!result.backup)throw new Error('Backup is unavailable');
        setMessage(`已备份 ${result.backup.diary+result.backup.memo+(result.backup.articleDrafts??0)} 份笔记和稿件。`);
        const current=result.backup.id.slice(0,7);
        if(month===current)setRecords(await list());else setMonth(current);
    });
    const download=(backup:Backup)=>run(async()=>{
        const response=await notesFetch(token,`${base}/${backup.id}/download`);
        const blob=await response.blob();
        if(getCookie('token')!==token)return;
        const url=URL.createObjectURL(blob);
        const link=document.createElement('a');
        link.href=url;link.download=backup.filename;link.click();
        window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
    });
    const showPreview=(backup:Backup)=>run(async()=>{
        setSelection([]);setCopyConflicts(false);
        setPreview({backup,...await read<{notes:Preview[]}>(`/${backup.id}/restore`)});
    });
    const restore=()=>run(async()=>{
        if(!preview||!selection.length)return;
        const result=await read<{restored:number[];copies:{id:number}[];notes:Preview[]}>(`/${preview.backup.id}/restore`,{
            method:'POST', body:JSON.stringify({ids:selection,copyConflicts}),
        });
        setPreview({...preview,notes:preview.notes.map(note=>result.notes.find(item=>item.id===note.id)??note)});
        setSelection([]);setMessage(`已补回 ${result.restored.length} 条笔记，恢复副本 ${result.copies.length} 条。`);onRestored();
    });
    return <>
        <button aria-expanded={open} onClick={()=>{setOpen(value=>!value);setMessage('');}}>云备份</button>
        {open && <div ref={panel} tabIndex={-1} role="region" aria-label="云备份记录" className="notes-backup-panel">
            <h2>备份记录</h2>
            <Suspense fallback={<p>载入图片管理…</p>}><MediaBackup token={token}/></Suspense>
            {settings ? settings.available ? <>
                <p>备份包含已同步的笔记和未发布的文章草稿。本机稿请先同步。</p>
                <button disabled={busy||settings.paused} onClick={()=>void create()}>立即云备份</button>
                <label><input type="checkbox" checked={settings.automatic} disabled={busy||settings.paused}
                    onChange={e=>{const automatic=e.target.checked;void run(async()=>{
                        await read('/settings',{method:'POST',body:JSON.stringify({automatic})});
                        setSettings({...settings,automatic});
                    });}} />每日自动备份（北京时间 03:30，有变化才生成）</label>
                <label>备份月份<input type="month" disabled={busy} value={month} onChange={e=>{if(e.target.value)setMonth(e.target.value);}} /></label>
                {records?.backups.length===0 && <p>本月暂无备份。</p>}
                <ul>{records?.backups.map(backup=><li key={backup.id}>
                    <strong>{timeFormat.format(new Date(backup.capturedAt))}</strong>
                    <p>{backup.filename} · {Math.ceil(backup.bytes/1024)} KB · 日记 {backup.diary} · 备忘录 {backup.memo} · 文章草稿 {backup.articleDrafts??0}</p>
                    <button disabled={busy} onClick={()=>void download(backup)}>下载 Excel</button>{' '}
                    <button disabled={busy} onClick={()=>void showPreview(backup)}>预览恢复</button>
                </li>)}</ul>
                {records?.next && <button disabled={busy} onClick={()=>void run(async()=>{
                    const more=await list(records.next!);setRecords({backups:[...records.backups,...more.backups],next:more.next});
                })}>加载更多</button>}
                {preview && <section aria-label="恢复预览">
                    <h3>恢复预览</h3>
                    <p>勾选要补回的缺失笔记，每次最多 20 条。已有笔记会保留。</p>
                    <label><input type="checkbox" checked={copyConflicts} onChange={e=>{
                        setCopyConflicts(e.target.checked);setSelection([]);
                    }} />允许将选中的冲突笔记恢复为副本</label>
                    <ul>{preview.notes.map(note=><li key={note.id}><label>
                        <input type="checkbox" disabled={busy||note.state==='same'||(note.state==='conflict'&&!copyConflicts)||(!selection.includes(note.id)&&selection.length>=20)}
                            checked={selection.includes(note.id)} onChange={e=>setSelection(e.target.checked?[...selection,note.id]:selection.filter(id=>id!==note.id))} />
                        {note.title} · {stateNames[note.state]}
                    </label></li>)}</ul>
                    <button disabled={!selection.length||busy||settings.paused} onClick={()=>void restore()}>恢复选中的笔记</button>
                </section>}
            </> : <p>云备份存储尚未启用。仍可从 Life 使用加密备份下载。</p>
            : !message && <p role="status">正在读取备份状态…</p>}
            {message && <p role="status">{message}</p>}
        </div>}
    </>;
}
