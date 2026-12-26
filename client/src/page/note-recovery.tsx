import {useEffect,useRef,useState} from 'react';
import type {Local} from './note-drafts';
import {addLocalCopy,readHistory} from './note-store';

export function useDraftGuard(blocked:()=>boolean,warn:()=>void,wait:()=>Promise<void>|undefined) {
    const latest=useRef({blocked,warn,wait});
    latest.current={blocked,warn,wait};
    useEffect(()=>{
        const address=location.href;
        const guard=(event:Event)=>{
            if(!latest.current.blocked())return;
            event.preventDefault();
            event.stopImmediatePropagation();
            latest.current.warn();
        };
        const unload=(event:BeforeUnloadEvent)=>{
            if(latest.current.blocked()){event.preventDefault();event.returnValue='';}
        };
        let intent=0;
        const click=(event:MouseEvent)=>{
            const current=++intent;
            if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
            if(!(event.target instanceof Element))return;
            const link=event.target.closest('a[href]');
            const target=link&&!link.matches('[download],[target="_blank"]')?link:
                event.target.closest('.notes-new button,.notes-return,[data-leave-draft]');
            if(!(target instanceof HTMLElement)||!latest.current.blocked())return;
            // Changing the backup panel keeps this exact editor and its undo stack mounted.
            if(link instanceof HTMLAnchorElement){
                const next=new URL(link.href),here=new URL(location.href);
                if(next.searchParams.has('panel')||here.searchParams.has('panel')){
                    next.searchParams.delete('panel');here.searchParams.delete('panel');
                    if(next.href===here.href)return;
                }
            }
            event.preventDefault();event.stopImmediatePropagation();
            const pending=latest.current.wait();
            if(!pending){latest.current.warn();return;}
            // Never lose a navigation click to the last few milliseconds of a normal commit.
            void pending.then(()=>setTimeout(()=>{
                if(current!==intent||!target.isConnected)return;
                if(latest.current.blocked())latest.current.warn();
                else target.click();
            },0));
        };
        const back=(event:Event)=>{
            if(!latest.current.blocked()||location.href===address)return;
            guard(event);
            history.pushState(null,'',address);
        };
        window.addEventListener('beforeunload',unload);
        window.addEventListener('site:before-logout',guard);
        window.addEventListener('site:before-leave-note',guard);
        window.addEventListener('popstate',back,true);
        document.addEventListener('click',click,true);
        return ()=>{
            intent++;
            window.removeEventListener('beforeunload',unload);
            window.removeEventListener('site:before-logout',guard);
            window.removeEventListener('site:before-leave-note',guard);
            window.removeEventListener('popstate',back,true);
            document.removeEventListener('click',click,true);
        };
    },[]);
}

export function RescueActions({draft,allowLeave}:{draft:Local;allowLeave:()=>void}) {
    const [failed,setFailed]=useState(false);
    const [exported,setExported]=useState(false);
    const download=()=>{
        const link=document.createElement('a');
        link.href=URL.createObjectURL(new Blob([draft.form.title+'\n\n'+draft.form.content],{type:'text/markdown;charset=utf-8'}));
        link.download='笔记正文.md';link.click();setExported(true);
        setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    };
    return <>
        <button type="button" onClick={()=>{void navigator.clipboard?.writeText(draft.form.content).then(()=>setExported(true)).catch(()=>setFailed(true));if(!navigator.clipboard)setFailed(true);}}>复制正文</button>
        <button type="button" onClick={download}>导出明文（不含原图）</button>
        {exported&&<button type="button" onClick={()=>{if(confirm('确定已在别处保存？离开后，本机未写入的修改会丢失。'))allowLeave();}}>已另存，允许离开</button>}
        {failed&&<span>浏览器未允许复制，请使用导出。</span>}
    </>;
}

export function NoteHistory({owner,openCopy}:{owner:number;openCopy:(url:string)=>void}){
    const dialog=useRef<HTMLDialogElement>(null);
    const [rows,setRows]=useState<Awaited<ReturnType<typeof readHistory>>>([]);
    const [message,setMessage]=useState('');
    const [busy,setBusy]=useState(false);
    const show=async()=>{
        dialog.current?.showModal();setRows([]);setMessage('正在读取…');
        try{
            const list=await readHistory(owner);
            setRows(list);setMessage(list.length?'':'此浏览器暂无历史记录。');
        }catch{setMessage('本机历史暂时无法读取。')}
    };
    const restore=async(draft:Local)=>{
        setBusy(true);
        try{
            const href=await addLocalCopy(owner,{...draft.form,tags:draft.tagsInput.split(/[，,\n]/).map(tag=>tag.trim()).filter(Boolean)});
            if(dialog.current?.open){dialog.current.close();openCopy(href);}
        }catch{setMessage('未能另存，原记录仍在。')}
        finally{setBusy(false)}
    };
    return <>
        <button type="button" data-leave-draft onClick={()=>void show()}>历史</button>
        <dialog className="notes-publish-dialog notes-history" ref={dialog} aria-label="本机历史" onClose={()=>setRows([])}>
            <h2>本机历史</h2>
            <p>最近 30 天，最多保留 100 份。恢复仅新建私人草稿，原图需另行备份。</p>
            {message&&<p role="status">{message}</p>}
            {rows.map(({key,value:{reason,draft},updatedAt})=><details key={key}>
                <summary>{new Date(updatedAt).toLocaleString()} · {reason} · {draft.form.title||draft.form.content.slice(0,32)||'未命名'}</summary>
                <pre>{draft.form.content}</pre>
                <button type="button" disabled={busy} onClick={()=>void restore(draft)}>恢复为私人副本</button>
            </details>)}
            <button type="button" onClick={()=>dialog.current?.close()}>关闭</button>
        </dialog>
    </>;
}

export function CompareDrafts({local,other,apply,copy,label}:{local:Local;other:Local;apply?:(content:string)=>void;copy:()=>void;label:string}){
    const [selected,setSelected]=useState<number[]>([]);
    const [open,setOpen]=useState(false);
    const current=local.form.content.split(/\n\n/),remote=other.form.content.split(/\n\n/);
    const count=Math.max(current.length,remote.length);
    return <details onToggle={e=>setOpen(e.currentTarget.open)}>
        <summary>{label}</summary>
        {open&&<>
            <h3>{other.form.title}</h3><p>{other.form.day} · {other.tagsInput}</p>
            <pre>{other.form.content}</pre>
            <button type="button" onClick={copy}>本机稿另存为私人副本</button>
            {apply&&<>
                {count<=300&&Array.from({length:count},(_,i)=>current[i]!==remote[i]&&<label className="note-merge" key={i}>
                    <input type="checkbox" checked={selected.includes(i)} onChange={()=>setSelected(s=>s.includes(i)?s.filter(n=>n!==i):[...s,i])}/>
                    第 {i+1} 段采用云端内容 · {remote[i]??'移除此段'}
                </label>)}
                <button type="button" onClick={()=>apply(Array.from({length:count},(_,i)=>selected.includes(i)?remote[i]:current[i]).filter(s=>s!==undefined).join('\n\n'))}>
                    {selected.length?'采用所选段落，保留本机标题和标签':'确认以本机内容作为下一次保存版本'}
                </button>
            </>}
        </>}
    </details>;
}
