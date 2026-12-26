import {getCookie} from 'typescript-cookie';
import {accountIdFromToken,accountStorageKey,getCached,readAccountCacheRange,setCached,setCachedIfEmpty} from '../data/local-first';
import {fileDigest,fileId,maxFileBytes,maxNoteFiles,noteFiles,validFileBytes,validFileName,validFileReferences,type NoteFileRef} from '../../../server/src/utils/note-file';
import {notesFetch,NotesRequestError} from './notes-api';

type LocalFile={file:File;name:string;digest:string;synced?:boolean};
const prefix='notes-file:';
const localKey=(owner:number,id:string)=>accountStorageKey(prefix+id,owner);
const binary='application/octet-stream';
export class NoteFileError extends Error {}
export const formatFileBytes=(n:number)=>n<1024?n+' B':n<1048576?Math.round(n/1024)+' KiB':(n/1048576).toFixed(1)+' MiB';

export function checkFileSession(owner:number,token:string,signal?:AbortSignal){
    signal?.throwIfAborted();
    if(!owner||getCookie('token')!==token||accountIdFromToken(token)!==owner)throw new NoteFileError('登录状态已变化，请重新打开笔记。');
}

export function validFileRef(ref:NoteFileRef){
    return typeof ref?.id==='string'&&fileId.test(ref.id)&&typeof ref.name==='string'&&validFileName(ref.name)
        &&Number.isSafeInteger(ref.bytes)&&ref.bytes>0&&ref.bytes<=maxFileBytes&&typeof ref.digest==='string'&&/^[a-f0-9]{64}$/.test(ref.digest);
}

async function verify(ref:NoteFileRef,file:Blob){
    if(file.size!==ref.bytes)throw new NoteFileError('附件大小不符，请核对原件。');
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(!validFileBytes(ref.name,bytes)||await fileDigest(bytes)!==ref.digest)throw new NoteFileError('附件校验未通过，请核对原件。');
}

export async function rememberNoteFile(owner:number,token:string,file:File):Promise<NoteFileRef>{
    checkFileSession(owner,token);
    const name=file.name;
    if(!validFileName(name))throw new NoteFileError('请检查文件名，支持 Word、PDF、Markdown、HTML 和 TXT。');
    if(!file.size||file.size>maxFileBytes)throw new NoteFileError('请选择 5 MiB 以内的非空文件。');
    const bytes=new Uint8Array(await file.arrayBuffer().catch(()=>{throw new NoteFileError('无法读取原件，请重新选择文件。');}));
    if(!validFileBytes(name,bytes))throw new NoteFileError('文件内容与格式不符，请检查原件。');
    const id=crypto.randomUUID(),digest=await fileDigest(bytes);
    checkFileSession(owner,token);
    // Copy the bytes, not a disk-backed handle that can go stale when the source is moved.
    const copy=new File([bytes],name,{type:binary,lastModified:file.lastModified});
    if(!await setCachedIfEmpty<LocalFile>(localKey(owner,id),{name,file:copy,digest},owner).catch(()=>false))
        throw new NoteFileError('原件未存入本机，请检查可用空间后重新选择。');
    checkFileSession(owner,token);
    return {id,name,bytes:bytes.length,digest};
}

export async function pendingNoteFiles(owner:number,ids:string[]){
    const unique=[...new Set(ids)].slice(0,maxNoteFiles);
    const rows=await Promise.all(unique.map(id=>getCached<LocalFile>(localKey(owner,id),owner)));
    return unique.filter((_,i)=>rows[i]?.value?.file&&!rows[i]?.value?.synced);
}

export async function localNoteFiles(owner:number,token:string){
    checkFileSession(owner,token);
    const records=await readAccountCacheRange<LocalFile>(owner,prefix);
    checkFileSession(owner,token);
    const start=localKey(owner,'');
    return records.flatMap(({key,value,updatedAt})=>{
        const ref={id:key.slice(start.length),name:value?.name,bytes:value?.file?.size,digest:value?.digest};
        return validFileRef(ref)?[{...ref,createdAt:Math.floor(updatedAt/1000),synced:!!value.synced}]:[];
    });
}

export async function uploadNoteFiles(owner:number,token:string,content:string){
    if(!validFileReferences(content))throw new NoteFileError('附件引用不完整或数量超限，请检查正文。');
    const refs=new Map(noteFiles(content).map(ref=>[ref.id,ref]));
    for(const ref of refs.values()){
        checkFileSession(owner,token);
        const key=localKey(owner,ref.id);
        const local=(await getCached<LocalFile>(key,owner))?.value;
        if(!local||local.synced)continue; // The server checks all references, including existing cloud files.
        if(local.name!==ref.name||local.digest!==ref.digest)throw new NoteFileError('附件信息不符，请重新插入「'+ref.name+'」。');
        await verify(ref,local.file);
        checkFileSession(owner,token);
        const body=new FormData();
        body.set('id',ref.id);body.set('name',ref.name);body.set('file',local.file,ref.name);
        try{
            const saved=await (await notesFetch(token,'/note-files/',{method:'POST',body},45_000)).json();
            if(saved?.id!==ref.id||saved.name!==ref.name||saved.digest!==ref.digest||saved.bytes!==ref.bytes)
                throw new NoteFileError('「'+ref.name+'」的云端校验未通过，请重试。');
        }catch(error){
            if(error instanceof NoteFileError)throw error;
            if(error instanceof NotesRequestError&&[401,403].includes(error.status))throw error;
            throw new NoteFileError('「'+ref.name+'」上传未确认，请重试同步。');
        }
        checkFileSession(owner,token);
        await setCached(key,{...local,synced:true},owner);
        checkFileSession(owner,token);
    }
}

export async function loadNoteFile(owner:number,token:string,ref:NoteFileRef,signal:AbortSignal,cache=false):Promise<File>{
    checkFileSession(owner,token,signal);
    if(!validFileRef(ref))throw new NoteFileError('附件信息不完整，请核对原笔记。');
    const key=localKey(owner,ref.id);
    const local=(await getCached<LocalFile>(key,owner).catch(()=>null))?.value;
    checkFileSession(owner,token,signal);
    if(local){
        if(local.digest!==ref.digest||local.name!==ref.name)throw new NoteFileError('本机附件与笔记不符，请核对原件。');
        await verify(ref,local.file);
        checkFileSession(owner,token,signal);
        return local.file;
    }
    const response=await notesFetch(token,'/note-files/'+ref.id,{signal},45_000);
    checkFileSession(owner,token,signal);
    const size=response.headers.get('content-length');
    if(size!==null&&Number(size)!==ref.bytes)throw new NoteFileError('云端附件大小不符，请核对原件。');
    const file=new File([await response.blob()],ref.name,{type:binary});
    await verify(ref,file);
    checkFileSession(owner,token,signal);
    if(cache){
        const stored=await setCachedIfEmpty<LocalFile>(key,{name:ref.name,file,digest:ref.digest,synced:true},owner).catch(()=>false);
        checkFileSession(owner,token,signal);
        if(!stored)throw new NoteFileError('未能写入离线副本，请检查本机空间后重试。');
    }
    return file;
}

export async function downloadNoteFile(owner:number,token:string,ref:NoteFileRef,signal:AbortSignal){
    const file=await loadNoteFile(owner,token,ref,signal);
    checkFileSession(owner,token,signal);
    // Even a restored HTML file must never open as active content under the site origin.
    const url=URL.createObjectURL(file.slice(0,file.size,binary));
    const link=document.createElement('a');
    link.href=url;link.download=ref.name;
    try{link.click();}finally{window.setTimeout(()=>URL.revokeObjectURL(url),30_000);}
}
