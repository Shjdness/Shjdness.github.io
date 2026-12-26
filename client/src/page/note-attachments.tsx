import {lazy,Suspense,useEffect,useMemo,useRef,useState,type RefObject} from 'react';
import {fileAccept,fileExtension,fileMarkup,maxNoteFiles,noteFiles,type NoteFileMatch,type NoteFileRef} from '../../../server/src/utils/note-file';
import {maxNoteImages,noteImageIds} from '../../../server/src/utils/image';
import {downloadNoteFile,formatFileBytes,loadNoteFile,NoteFileError,pendingNoteFiles,rememberNoteFile} from './note-files';
import {asMarkdownImage,rememberNoteImage} from './note-media';
import type {PictureEditorHandle} from './note-image-editor';

const Library=lazy(()=>import('./note-file-library'));
type Session={owner:number;token:string};
type Position={body:string;start:number;end:number};
type Options=Session&{body:string;editing:boolean;privateNote:boolean;busy:boolean;editor:RefObject<PictureEditorHandle>;
    active:()=>boolean;setBusy:(value:boolean)=>void;setStatus:(message:string)=>void};

function FileOptions({owner,token,file,onClose,edit}:{file:NoteFileMatch;onClose:()=>void;
    edit?:(action:'remove'|'replace'|'up'|'down')=>void}&Session) {
    const dialog=useRef<HTMLDialogElement>(null),controller=useRef<AbortController>();
    const ext=fileExtension(file.name),readable=['txt','md','html','htm'].includes(ext);
    const [text,setText]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
    const [encoding,setEncoding]=useState('utf-8');
    const [source,setSource]=useState<ArrayBuffer>();
    const run=async(action:'preview'|'download'|'cache')=>{
        controller.current?.abort();
        const request=controller.current=new AbortController();
        setBusy(true);setStatus('正在核对原件…');
        try{
            if(action==='download')await downloadNoteFile(owner,token,file,request.signal);
            else{
                const original=await loadNoteFile(owner,token,file,request.signal,action==='cache');
                if(action==='preview'){
                    const raw=await original.slice(0,65536).arrayBuffer();
                    if(request.signal.aborted)return;
                    const bom=new Uint8Array(raw);
                    if(bom[0]===255&&bom[1]===254)setEncoding('utf-16le');
                    if(bom[0]===254&&bom[1]===255)setEncoding('utf-16be');
                    setSource(raw);
                }
            }
            if(!request.signal.aborted)setStatus(action==='cache'?'原件已保留在当前浏览器。':'');
        }catch(e){
            if(!request.signal.aborted)setStatus(e instanceof NoteFileError?e.message:'暂时无法取回原件，请检查网络或登录状态后重试。');
        }finally{if(!request.signal.aborted)setBusy(false);}
    };
    useEffect(()=>{
        if(!dialog.current?.open)dialog.current?.showModal();
        if(readable)void run('preview');
        return ()=>controller.current?.abort();
    },[]);
    useEffect(()=>{if(source)setText(new TextDecoder(encoding).decode(source));},[source,encoding]);
    return <dialog ref={dialog} className="notes-publish-dialog note-file-dialog" aria-label="附件选项" onClose={onClose}>
        <h2>{file.name}</h2><small>{formatFileBytes(file.bytes)} · 私人原件</small>
        {source&&<>
            <label>{ext.startsWith('htm')?'仅查看源码':'原文'}{file.bytes>source.byteLength?' · 前 64 KiB':''}　
                <select aria-label="文本编码" value={encoding} onChange={e=>setEncoding(e.target.value)}>
                    {['utf-8','gb18030','big5','utf-16le','utf-16be'].map(name=><option key={name} value={name}>{name.toUpperCase()}</option>)}
                </select>
            </label>
            <pre>{text}</pre>
        </>}
        {status&&<p role="status">{status}</p>}
        <div className="notes-markdown-tools">
            {readable&&!busy&&!source&&<button type="button" onClick={()=>void run('preview')}>重试预览</button>}
            <button type="button" disabled={busy} onClick={()=>void run('download')}>下载原件</button>
            <button type="button" disabled={busy} onClick={()=>void run('cache')}>保留离线副本</button>
            {edit&&<>
                <button type="button" onClick={()=>edit('up')}>上移</button>
                <button type="button" onClick={()=>edit('down')}>下移</button>
                <button type="button" onClick={()=>edit('replace')}>替换此处</button>
                <button type="button" onClick={()=>edit('remove')}>移除这一处</button>
            </>}
            <button type="button" onClick={()=>dialog.current?.close()}>关闭</button>
        </div>
    </dialog>;
}

// Move only the selected occurrence. Preserve all surrounding text, including empty lines.
export function moveFile(body:string,file:NoteFileMatch,up:boolean){
    const before=body.slice(0,file.from),after=body.slice(file.to),markup=body.slice(file.from,file.to);
    if(up){
        const line=before.replace(/\n+$/,'');
        if(!line.trim())return;
        const from=line.lastIndexOf('\n')+1;
        return {from,to:file.to,insert:markup+(before.slice(line.length)||'\n')+line.slice(from)};
    }
    const next=after.replace(/^\n+/,'');
    if(!next.trim())return;
    const line=next.split('\n',1)[0],to=body.length-next.length+line.length;
    return {from:file.from,to,insert:line+(after.slice(0,after.length-next.length)||'\n')+markup};
}

export function useAttachments({owner,token,body,editing,privateNote,busy,editor,active,setBusy,setStatus}:Options) {
    const files=useMemo(()=>noteFiles(body),[body]);
    const ids=files.map(f=>f.id).join(',');
    const [pending,setPending]=useState(0);
    const [option,setOption]=useState<{file:NoteFileMatch;source?:string}>();
    const [list,setList]=useState(false),[library,setLibrary]=useState<Position>();
    const [undoBody,setUndoBody]=useState<string>();
    const upload=useRef<HTMLInputElement>(null),target=useRef<Position>();
    const index=useRef<HTMLDialogElement>(null);
    useEffect(()=>{
        if(!ids||!editing){setPending(0);return;}
        let live=true;
        void pendingNoteFiles(owner,ids.split(',')).then(items=>{if(live)setPending(items.length);})
            .catch(()=>{if(live)setStatus('无法核对本机附件，请保留原件。');});
        return ()=>{live=false;};
    },[owner,ids,editing,busy]);
    useEffect(()=>{if(list&&!index.current?.open)index.current?.showModal();},[list]);
    useEffect(()=>{if(undoBody!==body)setUndoBody(undefined);},[body]);
    const position=()=>{
        const start=editor.current?.selection().start??body.length;
        return {body,start,end:start};
    };
    const apply=(where:Position,insert:string,undoable=false)=>{
        if(!active())return;
        const {body,start,end}=where;
        const next=body.slice(0,start)+insert+body.slice(end);
        if(next.length>1_000_000){setStatus('正文已达到长度上限。');return;}
        if(noteFiles(next).length>maxNoteFiles){setStatus('每篇最多 '+maxNoteFiles+' 处附件。');return;}
        if(noteImageIds(next).length>maxNoteImages){setStatus('每篇最多 '+maxNoteImages+' 张图片库图片。');return;}
        if(!editor.current?.replace(body,start,end,insert)){setStatus('正文已变化，请重新选择插入位置。');return;}
        if(undoable)setUndoBody(next);
        return true;
    };
    const insert=(where:Position,entries:string[])=>{
        const {body,start,end}=where;
        if(end>start)return apply(where,entries.join('\n\n'),true);
        // Split at the caret without replacing a text selection.
        const lead=start===0||body.slice(0,start).endsWith('\n\n')?'':body[start-1]==='\n'?'\n':'\n\n';
        return apply(where,lead+entries.join('\n')+'\n\n');
    };
    const add=async(selected:File[],where=position())=>{
        if(busy||!active()||!editing||!selected.length)return;
        setBusy(true);setStatus('正在保存本机原件…');
        const inserted:string[]=[],errors:string[]=[];
        let count=files.length-(where.end>where.start?1:0),images=noteImageIds(where.body).length;
        try{
            for(const file of selected){
                if(!active())return;
                try{
                    if(file.type.startsWith('image/')&&where.start===where.end){
                        if(images>=maxNoteImages)throw new NoteFileError('图片数量已达上限。');
                        const image=await rememberNoteImage(owner,token,file);
                        inserted.push(asMarkdownImage(image.src,image.alt));images++;
                    }else{
                        if(!privateNote)throw new NoteFileError('私人附件只能插入备忘录或日记。');
                        if(count>=maxNoteFiles)throw new NoteFileError('每篇最多 '+maxNoteFiles+' 处附件。');
                        inserted.push(fileMarkup(await rememberNoteFile(owner,token,file)));count++;
                    }
                }catch(error){errors.push(file.name+' · '+(error instanceof NoteFileError?error.message:'未能保存，请检查文件格式和本机空间。'));}
            }
            if(!active())return;
            if(!errors.length)setStatus('正在保留本机稿…');
            if(inserted.length&&!insert(where,inserted))return;
            if(errors.length)setStatus('未插入 '+errors.join('　'));
        }finally{if(active())setBusy(false);}
    };
    const choose=(where:Position)=>{
        target.current=where;
        if(upload.current){upload.current.multiple=where.start===where.end;upload.current.click();}
    };
    const edit=(action:'remove'|'replace'|'up'|'down')=>{
        if(!option||option.source!==body||busy)return;
        setOption(undefined);
        const file=option.file,where={body,start:file.from,end:file.to};
        if(action==='replace')choose(where);
        else if(action==='remove')apply(where,'',true);
        else{
            const change=moveFile(body,file,action==='up');
            if(change)apply({body,start:change.from,end:change.to},change.insert,true);
            else setStatus(action==='up'?'已在开头。':'已在末尾。');
        }
    };
    const locate=(file:NoteFileMatch)=>{
        setList(false);
        if(editing){editor.current?.focus();editor.current?.select(file.from,file.to);}
        else{
            const same=files.filter(f=>f.id===file.id);
            const node=document.querySelectorAll<HTMLButtonElement>('.notes-reader [data-note-file="'+file.id+'"]')[same.indexOf(file)];
            node?.focus({preventScroll:true});node?.scrollIntoView({block:'center'});
        }
    };
    const directory=files.length>0&&<button type="button" onClick={()=>setList(true)}>本篇附件 {files.length}</button>;
    return {
        add,pending,directory,
        open:(file:NoteFileMatch)=>setOption({file,source:body}),
        read:(file:NoteFileMatch)=>setOption({file}),
        tools:privateNote&&<>
            <button type="button" title="Word、PDF、MD、HTML、TXT，每份不超过 5 MiB" onClick={()=>choose(position())}>附文件</button>
            {directory}
            <button type="button" onClick={()=>setLibrary(position())}>全部文件</button>
            {undoBody!==undefined&&undoBody===body&&<button type="button" onClick={()=>editor.current?.undo()}>撤销</button>}
        </>,
        dialogs:<>
            <input hidden type="file" multiple accept={fileAccept} ref={upload} data-note-upload aria-label="选择私人附件" onChange={e=>{
                const selected=Array.from(e.target.files??[]);e.target.value='';
                void add(selected,target.current);target.current=undefined;
            }}/>
            {list&&<dialog className="notes-publish-dialog note-file-dialog" aria-label="本篇附件" ref={index} onClose={()=>setList(false)}>
                <h2>本篇附件</h2>
                {files.map((file,i)=><button type="button" key={file.from} className="note-file-widget" onClick={()=>locate(file)}>
                    <span>{i+1}　{file.name}</span><small>{formatFileBytes(file.bytes)}</small>
                </button>)}
                <button type="button" onClick={()=>index.current?.close()}>关闭</button>
            </dialog>}
            {option&&<FileOptions owner={owner} token={token} file={option.file} edit={editing&&option.source===body?edit:undefined} onClose={()=>setOption(undefined)}/>}
            {library&&<Suspense fallback={<p role="status">正在打开文件库…</p>}>
                <Library owner={owner} token={token} onClose={()=>setLibrary(undefined)}
                    onInsert={(file:NoteFileRef)=>{setLibrary(undefined);insert(library,[fileMarkup(file)]);}}/>
            </Suspense>}
        </>
    };
}
