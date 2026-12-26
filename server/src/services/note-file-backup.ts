import type {Env} from '../db/db';
import {fileDigest,noteFiles,validFileBytes,type NoteFileRef} from '../utils/note-file';
import {fileKey} from './note-files';

type Metadata=NoteFileRef&{owner_id:number;created_at:number};
type Source={content:string};
type Vault={key:CryptoKey;prefix:string};
const encoder=new TextEncoder();
const archiveKey=(prefix:string,ref:NoteFileRef)=>prefix+ref.id+'/'+ref.digest;
const same=(a:NoteFileRef,b:NoteFileRef)=>a.digest===b.digest&&a.name===b.name&&a.bytes===b.bytes;
const aad=(path:string,file:NoteFileRef,created:number)=>encoder.encode(JSON.stringify([path,file.name,file.bytes,created]));

export class OriginalError extends Error{
    constructor(readonly fileName:string){super('Note attachment backup unavailable');}
}

// Canonical links are already covered by the encrypted note manifest and its MAC.
// Keep originals out of the workbook and its size budget, once per immutable ID.
export function backupFiles(notes:Source[]){
    const unique=new Map<string,NoteFileRef>();
    for(const note of notes)for(const file of noteFiles(note.content)){
        const existing=unique.get(file.id);
        if(existing&&!same(existing,file))throw new OriginalError(file.name);
        unique.set(file.id,file);
    }
    return [...unique.values()];
}

async function index(env:Env,files:NoteFileRef[]){
    const rows=new Map<string,Metadata>();
    for(let i=0;i<files.length;i+=500){
        const {results}=await env.DB.prepare('SELECT * FROM note_files WHERE id IN (SELECT value FROM json_each(?))')
            .bind(JSON.stringify(files.slice(i,i+500).map(file=>file.id))).all<Metadata>();
        for(const row of results)rows.set(row.id,row);
    }
    return rows;
}

export async function archiveOriginals(env:Env,uid:number,files:NoteFileRef[],{key,prefix}:Vault){
    const bucket=env.NOTES_BACKUPS!,rows=await index(env,files);
    const pending=new Map<string,Metadata>();
    for(const ref of files){
        const row=rows.get(ref.id);
        if(!row||row.owner_id!==uid||!same(row,ref))throw new OriginalError(ref.name);
        pending.set(archiveKey(prefix,ref),row);
    }
    // List in pages instead of fetching every archived binary on each daily run.
    let cursor:string|undefined;
    do{
        const options={prefix,cursor,include:['customMetadata']};
        const page=await bucket.list(options);
        for(const obj of page.objects){
            const row=pending.get(obj.key);
            if(row&&obj.size===row.bytes+28&&obj.customMetadata?.created===String(row.created_at)
                &&obj.customMetadata.digest&&obj.customMetadata.digest===obj.checksums.toJSON().sha256)
                pending.delete(obj.key);
        }
        cursor=page.truncated?page.cursor:undefined;
    }while(cursor&&pending.size);
    for(const [path,row] of pending){
        const source=await bucket.get(fileKey(uid,row));
        if(!source||source.size!==row.bytes)throw new OriginalError(row.name);
        const bytes=new Uint8Array(await source.arrayBuffer());
        if(!validFileBytes(row.name,bytes)||await fileDigest(bytes)!==row.digest)throw new OriginalError(row.name);
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(path,row,row.created_at)},key,bytes);
        const packet=new Uint8Array(12+ciphertext.byteLength);
        packet.set(iv);packet.set(new Uint8Array(ciphertext),12);
        const digest=await fileDigest(packet);
        const object=await bucket.put(path,packet,{customMetadata:{created:String(row.created_at),digest},sha256:digest});
        if(!object||object.size!==packet.length)throw new OriginalError(row.name);
    }
}

export async function recoverOriginals(env:Env,uid:number,files:NoteFileRef[],{key,prefix}:Vault){
    const bucket=env.NOTES_BACKUPS!,rows=await index(env,files);
    for(const file of files){
        const row=rows.get(file.id);
        if(row&&(row.owner_id!==uid||!same(row,file)))throw new OriginalError(file.name);
        const path=archiveKey(prefix,file);
        const obj=await bucket.get(path);
        const created=Number(obj?.customMetadata?.created);
        if(!obj||obj.size!==file.bytes+28||!Number.isSafeInteger(created)||created<0)throw new OriginalError(file.name);
        const data=new Uint8Array(await obj.arrayBuffer());
        const decrypted=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),additionalData:aad(path,file,created)},
            key,data.subarray(12)).catch(()=>{throw new OriginalError(file.name);});
        const bytes=new Uint8Array(decrypted);
        if(!validFileBytes(file.name,bytes)||await fileDigest(bytes)!==file.digest)throw new OriginalError(file.name);
        // The live key is scoped by owner, ID and digest. Restoring it also repairs corrupted bytes.
        const live=await bucket.put(fileKey(uid,file),bytes,{sha256:file.digest,httpMetadata:{contentType:'application/octet-stream'}});
        if(!live||live.size!==file.bytes)throw new OriginalError(file.name);
        if(!row){
            await env.DB.prepare('INSERT INTO note_files(id,owner_id,name,bytes,digest,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
                .bind(file.id,uid,file.name,file.bytes,file.digest,created).run();
            const saved=(await index(env,[file])).get(file.id);
            if(!saved||saved.owner_id!==uid||!same(saved,file))throw new OriginalError(file.name);
        }
    }
}
