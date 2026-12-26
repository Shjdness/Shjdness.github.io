import {lazy,Suspense} from 'react';
import { useEffect, useRef, useState } from 'react';
import { getCookie } from 'typescript-cookie';
import { notesFetch, notesError } from './notes-api';
import RescuePanel from './rescue-panel';

const MediaBackup=lazy(()=>import('./media-backup'));
type Backup = {id:string;filename:string;capturedAt:string;diary:number;memo:number;drafts:number;articleDrafts?:number;bytes:number;files?:number};
const failures={capacity:'超过单份备份容量',budget:'当日写入额度不足',unavailable:'暂未确认存储结果，请核对文件记录',attachment:'附件原件无法核验，请重试云备份以查看详情'};
type Settings = {available:boolean;paused:boolean;automatic:boolean;successAt?:number;failure?:keyof typeof failures};
type Preview = {id:number;title:string;kind:'diary'|'memo'|'article'|'essay';state:'same'|'conflict'|'missing';files?:number};
type Records = {backups:Backup[];next:string|null};
const base='/notes-backups';
const timeFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'});
const stateNames={same:'相同',missing:'可补回',conflict:'有冲突'};

export function BackupControls({token,onRestored}:{token:string;onRestored:()=>void}) {
    const [month,setMonth]=useState(()=>new Date(Date.now()+8*3600_000).toISOString().slice(0,7));
    const [settings,setSettings]=useState<Settings>();
    const [records,setRecords]=useState<Records>();
    const [preview,setPreview]=useState<{backup:Backup;notes:Preview[]}>();
    const [selection,setSelection]=useState<number[]>([]);
    const [copyConflicts,setCopyConflicts]=useState(false);
    const [message,setMessage]=useState('');
    const [busy,setBusy]=useState(false);
    const panel=useRef<HTMLHeadingElement>(null);
    const generation=useRef(0);
    const read=async <T,>(path:string,options?:RequestInit)=>await (await notesFetch(token,base+path,options)).json() as T;
    const list=(cursor?:string) => read<Records>('/?'+new URLSearchParams({month,...(cursor?{cursor}:{})}));
    useEffect(()=>{
        const request=++generation.current;
        setRecords(undefined);setPreview(undefined);setSelection([]);setCopyConflicts(false);setMessage('');
        void (async()=>{
            try {
                const actual=await read<Settings>('/settings');
                if(request!==generation.current)return;
                setSettings(actual);
                if(actual.available){
                    const rows=await list();
                    if(request===generation.current)setRecords(rows);
                }
            } catch(error) {if(request===generation.current)setMessage('无法读取备份状态。'+notesError(error));}
        })();
        return ()=>{generation.current++;};
    },[month,token]);
    useEffect(()=>{panel.current?.focus({preventScroll:true});},[]);
    const run=async (action:()=>Promise<void>)=>{
        if (busy || getCookie('token')!==token) return;
        setBusy(true);setMessage('');
        try {await action();}
        catch(error){
            setMessage(notesError(error)+'请刷新备份记录核对。');
        } finally {setBusy(false);}
    };
    const create=()=>run(async()=>{
        const result=await read<{state:string;backup?:Backup;fileName?:string}>('/',{method:'POST'});
        if(result.state==='attachment-error'){setMessage('附件无法核验，云备份未完成。请检查「'+result.fileName+'」。');return;}
        if(result.state==='too-large'){setMessage('笔记超过单份备份容量，未生成文件。');return;}
        if(!result.backup)throw new Error('Backup is unavailable');
        setSettings(previous=>previous&&{...previous,successAt:Date.parse(result.backup!.capturedAt),failure:undefined});
        setMessage(`已备份 ${result.backup.diary+result.backup.memo+(result.backup.articleDrafts??0)} 份笔记和稿件。`+(result.backup.files?'含附件原件 '+result.backup.files+' 份。':''));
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
        const result=await read<{restored:number[];copies:{id:number}[];notes:Preview[];files?:number;fileName?:string}>(`/${preview.backup.id}/restore`,{
            method:'POST', body:JSON.stringify({ids:selection,copyConflicts}),
        });
        if(result.fileName){setMessage('附件「'+result.fileName+'」缺失或校验失败，未写入笔记。');return;}
        setPreview({...preview,notes:preview.notes.map(note=>result.notes.find(item=>item.id===note.id)??note)});
        setSelection([]);setMessage(`已补回 ${result.restored.length} 条笔记，恢复副本 ${result.copies.length} 条。`+(result.files?'已核验并恢复附件 '+result.files+' 份。':''));onRestored();
    });
    const latest=records?.backups.reduce((stamp,row)=>row.capturedAt>stamp?row.capturedAt:stamp,'');
    return <div role="region" aria-label="云备份记录" className="notes-backup-panel">
            <h2 ref={panel} tabIndex={-1}>备份记录</h2>
            <RescuePanel token={token} onRestored={onRestored}/>
            <Suspense fallback={<p>载入图片管理…</p>}><MediaBackup token={token}/></Suspense>
            {settings ? settings.available ? <>
                {settings.successAt?<p>上次成功备份于 {timeFormat.format(settings.successAt)}。</p>:latest&&<p>{records?.next?'已载入记录':'所选月份'}最近成功备份于 {timeFormat.format(new Date(latest))}。</p>}
                {settings.failure&&<p role="status">上次备份未完成，{failures[settings.failure]}。</p>}
                {settings.paused&&<p role="status">云备份写入已暂停，仍可查看和下载现有备份。</p>}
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
                    {!!backup.files&&<p>另有 {backup.files} 份加密附件，随笔记恢复。Excel 仅含附件引用。</p>}
                    <button disabled={busy} onClick={()=>void download(backup)}>下载 Excel</button>{' '}
                    <button disabled={busy} onClick={()=>void showPreview(backup)}>预览恢复</button>
                </li>)}</ul>
                {records?.next && <button disabled={busy} onClick={()=>void run(async()=>{
                    const more=await list(records.next!);setRecords({backups:[...records.backups,...more.backups],next:more.next});
                })}>加载更多</button>}
                {preview && <section aria-label="恢复预览">
                    <h3>恢复预览</h3>
                    <p>勾选要补回的缺失笔记，每次最多 20 条。已有笔记会保留。</p>
                    {!!preview.backup.files&&<p>勾选正文相同的笔记，仅恢复附件原件。</p>}
                    <label><input type="checkbox" checked={copyConflicts} onChange={e=>{
                        setCopyConflicts(e.target.checked);setSelection([]);
                    }} />允许将选中的冲突笔记恢复为副本</label>
                    <ul>{preview.notes.map(note=><li key={note.id}><label>
                        <input type="checkbox" disabled={busy||(note.state==='same'&&!note.files)||(note.state==='conflict'&&!copyConflicts)||(!selection.includes(note.id)&&selection.length>=20)}
                            checked={selection.includes(note.id)} onChange={e=>setSelection(e.target.checked?[...selection,note.id]:selection.filter(id=>id!==note.id))} />
                        {note.title} · {stateNames[note.state]}{note.files?' · 附件 '+note.files+' 份':''}
                    </label></li>)}</ul>
                    <button disabled={!selection.length||busy||settings.paused} onClick={()=>void restore()}>恢复选中的笔记</button>
                </section>}
            </> : <p>云备份存储尚未启用。仍可从 Life 使用加密备份下载。</p>
            : !message && <p role="status">正在读取备份状态…</p>}
            {message && <p role="status">{message}</p>}
        </div>;
}
