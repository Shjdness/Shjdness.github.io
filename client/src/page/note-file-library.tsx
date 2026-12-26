import {useEffect,useRef,useState} from 'react';
import {Link} from 'wouter';
import {fileExtension,type NoteFileRef} from '../../../server/src/utils/note-file';
import {notesFetch} from './notes-api';
import {checkFileSession,downloadNoteFile,formatFileBytes,localNoteFiles,NoteFileError,validFileRef} from './note-files';

type Source={id:number;title:string;kind:'memo'|'diary'};
type Item=NoteFileRef&{createdAt:number;notes?:Source[];synced?:boolean};
type Page={ownerId:number;items:Item[];next:string|null};
type Props={owner:number;token:string;onInsert?:(file:NoteFileRef)=>void;onClose:()=>void};
const day=(seconds:number)=>new Date((seconds+8*3600)*1000).toISOString().slice(0,10);
const types=[['doc,docx','Word'],['pdf','PDF'],['md','Markdown'],['html,htm','HTML'],['txt','TXT']];

export default function FileLibrary({owner,token,onInsert,onClose}:Props){
    const dialog=useRef<HTMLDialogElement>(null),download=useRef<AbortController>();
    const [local,setLocal]=useState<Item[]>([]),[cloud,setCloud]=useState<Item[]>([]);
    const [before,setBefore]=useState(''),[next,setNext]=useState<string|null>(null),[retry,setRetry]=useState(0);
    const [query,setQuery]=useState(''),[type,setType]=useState(''),[month,setMonth]=useState('');
    const [loading,setLoading]=useState(true),[failed,setFailed]=useState(false),[localFailed,setLocalFailed]=useState(false);
    const [error,setError]=useState(''),[busy,setBusy]=useState('');
    const filter=query.trim().toLowerCase();
    const searching=Boolean(filter||type||month);

    useEffect(()=>{
        if(dialog.current&&!dialog.current.open)dialog.current.showModal();
        return ()=>download.current?.abort();
    },[owner,token]);
    useEffect(()=>{
        let active=true;
        setLocalFailed(false);
        void localNoteFiles(owner,token).then(rows=>{if(active)setLocal(rows);})
            .catch(()=>{if(active)setLocalFailed(true);});
        return ()=>{active=false;};
    },[owner,token,retry]);
    useEffect(()=>{
        const controller=new AbortController(),signal=controller.signal;
        setFailed(false);setLoading(true);
        void (async()=>{
            checkFileSession(owner,token,signal);
            const path='/note-files/library'+(before?'?before='+encodeURIComponent(before):'');
            const page:Page=await (await notesFetch(token,path,{signal})).json();
            checkFileSession(owner,token,signal);
            if(page?.ownerId!==owner||!Array.isArray(page.items)||page.items.some(item=>!validFileRef(item)
                ||!Number.isSafeInteger(item.createdAt)||item.createdAt<0||item.createdAt>1e12||!Array.isArray(item.notes)
                ||item.notes.some(note=>!(note?.id>0&&Number.isSafeInteger(note.id))||typeof note.title!=='string'
                    ||!['memo','diary'].includes(note.kind)))
                ||page.next!==null&&(typeof page.next!=='string'||!page.next||page.next===before))throw Error('Invalid file list');
            setCloud(old=>before?[...old,...page.items]:page.items);
            setNext(page.next);
        })().catch(()=>{if(!signal.aborted)setFailed(true);}).finally(()=>{if(!signal.aborted)setLoading(false);});
        return ()=>controller.abort();
    },[before,owner,token,retry]);
    // Search fetches metadata pages only. Names and filters never go into a URL.
    useEffect(()=>{
        if(searching&&next&&!loading&&!failed)setBefore(next);
    },[searching,next,loading,failed]);

    const byId=new Map(local.map(file=>[file.id,file]));
    for(const file of cloud)byId.set(file.id,file);
    const rows=[...byId.values()].filter(file=>(!filter||file.name.toLowerCase().includes(filter))
        &&(!type||type.split(',').includes(fileExtension(file.name)))&&(!month||day(file.createdAt).startsWith(month)))
        .sort((a,b)=>b.createdAt-a.createdAt||b.id.localeCompare(a.id));
    const getFile=async(file:Item)=>{
        const controller=new AbortController();
        download.current=controller;setBusy(file.id);setError('');
        try{await downloadNoteFile(owner,token,file,controller.signal);}
        catch(e){if(!controller.signal.aborted)setError(e instanceof NoteFileError?e.message:'暂时无法取回「'+file.name+'」，请检查网络后重试。');}
        finally{if(!controller.signal.aborted)setBusy('');}
    };

    return <dialog className="notes-publish-dialog" ref={dialog} aria-label="全部文件" onClose={onClose}>
        <div className="notes-markdown-tools"><h2>全部文件</h2>
            <button type="button" onClick={()=>dialog.current?.close()}>关闭</button></div>
        <div className="notes-list-filters">
            <label>文件名<input type="search" value={query} onChange={e=>setQuery(e.target.value)} maxLength={180}/></label>
            <label>类型<select value={type} onChange={e=>setType(e.target.value)}>
                <option value="">全部</option>{types.map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </select></label>
            <label>月份<input type="month" value={month} onChange={e=>setMonth(e.target.value)}/></label>
            {searching&&<button type="button" onClick={()=>{setType('');setQuery('');setMonth('');}}>重置</button>}
        </div>
        {(localFailed||failed)&&<p role="alert">{localFailed&&'本机文件暂不可读。'}{failed&&'云端文件列表未读完。'}
            <button type="button" onClick={()=>setRetry(value=>value+1)}>重试</button></p>}
        {error&&<p role="alert">{error}</p>}
        {!rows.length&&!loading&&!failed&&!localFailed&&!next&&<p>{searching?'没有符合条件的文件。':'笔记中的文档会收录在这里。'}</p>}
        <ul style={{overflowWrap:'anywhere'}}>{rows.map(file=><li className="notes-row" key={file.id}>
            <b>{file.name}</b>
            <div className="notes-markdown-tools">
                <small>{day(file.createdAt)} · {formatFileBytes(file.bytes)}{file.synced===false?' · 仅本机':''}</small>
                {onInsert&&<button type="button" onClick={()=>onInsert(file)}>插入正文</button>}
                <button type="button" disabled={!!busy} onClick={()=>void getFile(file)}>{busy===file.id?'正在取回…':'下载原件'}</button>
            </div>
            {file.notes&&(file.notes.length?<details><summary>引用笔记 · {file.notes.length}{file.notes.length===50?'+':''}</summary>
                {file.notes.map(note=><Link key={note.id} href={'/blog/notes/'+note.kind+'?id='+note.id} onClick={onClose}>{note.title||'未命名笔记'}</Link>)}
            </details>:<small>暂无云端笔记引用</small>)}
        </li>)}</ul>
        {loading&&<p role="status">正在读取文件目录…</p>}
        {next&&!loading&&!failed&&!searching&&<button type="button" onClick={()=>setBefore(next)}>加载更多</button>}
    </dialog>;
}
