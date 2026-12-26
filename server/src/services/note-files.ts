import type {D1Database} from '@cloudflare/workers-types';
import Elysia,{t} from 'elysia';
import {setup} from '../setup';
import {getEnv} from '../utils/di';
import {allowBurst} from '../utils/rate-limit';
import {fileDigest,fileId,maxFileBytes,noteFiles,validFileBytes,validFileName,validFileReferences,type NoteFileRef} from '../utils/note-file';

type FileRow = NoteFileRef & {owner_id:number;created_at:number};
type Link = {id:number;title:string;kind:'diary'|'memo'};
const idType=t.String({pattern:fileId.source});
const metadata=({id,name,bytes,digest,created_at}:FileRow)=>({id,name,bytes,digest,createdAt:created_at});
export const fileKey=(owner:number,file:Pick<NoteFileRef,'id'|'digest'>)=>`note-files/v1/${owner}/${file.id}/${file.digest}`;
const matches=(row:FileRow|undefined,ref:NoteFileRef)=>row?.name===ref.name&&row.bytes===ref.bytes&&row.digest===ref.digest;

// Links are part of the note revision. Repeated occurrences must all match the same immutable file.
export async function filesOwned(db:D1Database,owner:number,content:string) {
    if(!validFileReferences(content))return false;
    const refs=noteFiles(content);
    if(!refs.length)return true;
    const {results}=await db.prepare('SELECT * FROM note_files WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))')
        .bind(owner,JSON.stringify(refs.map(ref=>ref.id))).all<FileRow>();
    const rows=new Map(results.map(row=>[row.id,row]));
    return refs.every(ref=>matches(rows.get(ref.id),ref));
}

export function NoteFilesService(){
    const {DB:db,NOTES_BACKUPS:bucket}=getEnv();
    const lookup=(id:string)=>db.prepare('SELECT * FROM note_files WHERE id=?').bind(id).first<FileRow>();
    return new Elysia({aot:false}).use(setup()).group('/note-files',group=>group
        .get('/library',async({uid,writer,set,query})=>{
            set.headers['Cache-Control']='private, no-store';
            if(!uid||!writer){set.status=403;return;}
            if(!bucket){set.status=503;return;}
            const [time,id]=query.before?.split(':')??[];
            if(query.before&&(!/^\d{1,12}$/.test(time)||!fileId.test(id)||query.before!==time+':'+id)){set.status=400;return;}
            // Use the partial index of private notes. A removed link disappears immediately, including after restore.
            const {results}=await db.prepare(`SELECT f.*, (SELECT json_group_array(json_object('id',id,'title',title,'kind',kind))
                FROM (SELECT n.id,coalesce(n.title,'') AS title,n.kind FROM feeds n WHERE n.uid=f.owner_id
                    AND n.kind IN ('memo','diary') AND instr(n.content,'/note-files/')>0
                    AND instr(n.content,'/note-files/'||f.id)>0 ORDER BY n.updated_at DESC,n.id DESC LIMIT 50)) AS refs
                FROM note_files f WHERE f.owner_id=? ${id?'AND (f.created_at,f.id)<(?,?)':''}
                ORDER BY f.created_at DESC,f.id DESC LIMIT 25`).bind(...(id?[uid,Number(time),id]:[uid])).all<FileRow&{refs:string}>();
            const tail=results[23];
            return {ownerId:uid,items:results.slice(0,24).map(row=>({...metadata(row),notes:JSON.parse(row.refs) as Link[]})),
                next:results.length>24?`${tail.created_at}:${tail.id}`:null};
        },{query:t.Object({before:t.Optional(t.String({maxLength:49}))})})
        .post('/',async({uid,writer,body,set})=>{
            set.headers['Cache-Control']='private, no-store';
            if(!uid||!writer){set.status=403;return;}
            if(!bucket){set.status=503;return;}
            if(!allowBurst('note-file-upload:'+uid,64)){set.status=429;return;}
            const {id,name,file}=body;
            if(file.size>maxFileBytes){set.status=413;return;}
            if(!validFileName(name)){set.status=400;return;}
            const data=new Uint8Array(await file.arrayBuffer());
            if(!validFileBytes(name,data)){set.status=400;return;}
            const ref={id,name,bytes:data.length,digest:await fileDigest(data)};
            const previous=await lookup(id);
            if(previous&&(previous.owner_id!==uid||!matches(previous,ref))){set.status=409;return;}
            // The key includes the authenticated owner and digest. A retry repairs a missing object, and
            // a racing upload under the same UUID cannot replace the bytes referenced by the winning row.
            const saved=await bucket.put(fileKey(uid,ref),data,{sha256:ref.digest,httpMetadata:{contentType:'application/octet-stream'}});
            if(!saved||saved.size!==ref.bytes){set.status=503;return;}
            if(previous)return metadata(previous);
            await db.prepare('INSERT INTO note_files(id,owner_id,name,bytes,digest) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
                .bind(id,uid,name,ref.bytes,ref.digest).run();
            const row=await lookup(id);
            if(row?.owner_id!==uid||!matches(row,ref)){set.status=409;return;}
            return metadata(row);
        },{body:t.Object({id:idType,name:t.String({maxLength:180}),file:t.File()})})
        .get('/:id',async({uid,writer,params,set})=>{
            set.headers['Cache-Control']='private, no-store';
            if(!uid||!writer){set.status=403;return;}
            if(!bucket){set.status=503;return;}
            const row=await lookup(params.id);
            if(!row||row.owner_id!==uid){set.status=404;return;}
            const object=await bucket.get(fileKey(uid,row));
            if(!object){set.status=404;return;}
            if(object.size!==row.bytes||object.size>maxFileBytes){set.status=503;return;}
            const data=new Uint8Array(await object.arrayBuffer());
            if(await fileDigest(data)!==row.digest){set.status=503;return;}
            const filename=encodeURIComponent(row.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
            return new Response(data,{headers:{
                'Content-Disposition':"attachment; filename*=UTF-8''"+filename,
                'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff',
                'X-File-Digest':row.digest,'Content-Security-Policy':"default-src 'none'; sandbox",
                'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer',
            }});
        },{params:t.Object({id:idType})}));
}
