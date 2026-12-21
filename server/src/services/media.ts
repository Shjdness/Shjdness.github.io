import Elysia,{t} from 'elysia';
import {setup} from '../setup';
import {getEnv} from '../utils/di';
import {allowBurst} from '../utils/rate-limit';
import {imageFormat} from '../utils/image-format';
import {IMAGE_ID,IMAGE_ID_SOURCE} from '../utils/image';

type ImageRow={id:string;owner_id:number;name:string;mime:string;bytes:number;digest:string;thumbnail:number;created_at:number;archived_at?:number|null};
const maxUpload=5*1024*1024;
const maxThumbnail=192*1024;
const imageKey=(row:ImageRow)=>`note-media/v1/${row.owner_id}/${row.id}/${row.digest}`;
const metadata=(row:ImageRow)=>({id:row.id,name:row.name,mime:row.mime,bytes:row.bytes,createdAt:row.created_at});
const cursorType=t.Optional(t.String({pattern:`^[0-9]{1,12}:${IMAGE_ID_SOURCE}$`}));
const idType=t.String({pattern:IMAGE_ID.source});

// Treat even a plain-text mention in a private draft as a reason to keep the image.
export const referenced = `EXISTS (SELECT 1 FROM note_media_refs r WHERE r.media_id=m.id)
    OR EXISTS (SELECT 1 FROM feeds f WHERE f.uid=m.owner_id AND instr(f.content,m.id)>0)
    OR EXISTS (SELECT 1 FROM life_events e WHERE e.owner_id=m.owner_id AND e.deleted=0 AND instr(e.image_ids,m.id)>0)`;

export function MediaService(){
    const env=getEnv();
    const db=env.DB;
    const bucket=env.NOTES_BACKUPS;
    const getRow=(id:string)=>db.prepare('SELECT * FROM note_media WHERE id=?').bind(id).first<ImageRow>();
    return new Elysia({aot:false}).use(setup()).group('/media',group=>group
        .get('/inventory',async({uid,writer,set,query})=>{
            set.headers['Cache-Control']='private, no-store';
            if(!uid||!writer){set.status=403;return;}
            if(!bucket){set.status=503;return;}
            const user=await db.prepare('SELECT openid FROM users WHERE id=?').bind(uid).first<{openid:string}>();
            if(!user?.openid){set.status=403;return;}
            const account=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
                new TextEncoder().encode('media-v1:'+user.openid))),b=>b.toString(16).padStart(2,'0')).join('');
            const {results}=await db.prepare(`SELECT m.*, (${referenced}) AS used FROM note_media m
                WHERE m.owner_id=? AND m.id>? ORDER BY m.id LIMIT 51`).bind(uid,query.after??'').all<ImageRow&{used:number}>();
            return {ownerId:uid,account,items:results.slice(0,50).map(row=>({...metadata(row),digest:row.digest,
                archived:row.archived_at!=null,used:!!row.used})),next:results.length>50?results[49].id:null};
        },{query:t.Object({after:t.Optional(idType)})})
        .post('/archive',async({uid,writer,set,body})=>{
            set.headers['Cache-Control']='private, no-store';
            if(!uid||!writer){set.status=403;return;}
            if(!allowBurst('media-archive:'+uid,20)){set.status=429;return;}
            // Check references again at write time. Keep original bytes and IDs for offline devices.
            const guard=body.archive?' AND archived_at IS NULL AND NOT ('+referenced+')':' AND archived_at IS NOT NULL';
            const {results}=await db.prepare('UPDATE note_media AS m SET archived_at=? WHERE m.owner_id=? AND m.id IN (SELECT value FROM json_each(?))'+guard+' RETURNING id')
                .bind(body.archive?Math.floor(Date.now()/1000):null,uid,JSON.stringify(body.ids)).all<{id:string}>();
            return {ownerId:uid,updated:results.map(r=>r.id)};
        },{body:t.Object({archive:t.Boolean(),ids:t.Array(idType,{minItems:1,maxItems:50})})})
        .get('/library',async({uid,writer,set,query})=>{
            if(!uid||!writer){set.status=403;return;}
            if(!bucket){set.status=503;return;}
            const [stamp,id]=query.before?.split(':')??[];
            const args:unknown[]=id?[uid,Number(stamp),id]:[uid];
            const rows=await db.prepare(`SELECT m.*, COALESCE((SELECT json_group_array(title) FROM (
                SELECT f.title FROM note_media_refs r JOIN feeds f ON f.id=r.feed_id
                WHERE r.media_id=m.id AND f.uid=m.owner_id AND f.draft=0 AND f.listed=1
                AND f.kind IN ('article','essay') ORDER BY f.id DESC LIMIT 5)),'[]') AS refs
                FROM note_media m WHERE m.owner_id=? AND (m.archived_at IS NULL OR ${referenced}) ${id?'AND (m.created_at,m.id)<(?,?)':''}
                ORDER BY m.created_at DESC,m.id DESC LIMIT 25`).bind(...args).all<ImageRow&{refs:string}>();
            const tail=rows.results[23];
            return {ownerId:uid,items:rows.results.slice(0,24).map(row=>({...metadata(row),articles:JSON.parse(row.refs) as string[]})),
                next:rows.results.length>24?`${tail.created_at}:${tail.id}`:null};
        },{query:t.Object({before:cursorType})})
        .post('/',async({uid,writer,body,set})=>{
            if(!uid||!writer){set.status=403;return;}
            if(!bucket){set.status=503;return;}
            if(!allowBurst(`note-media-upload:${uid}`,30)){set.status=429;return;}
            if(body.file.size<1||body.file.size>maxUpload||body.thumbnail&&body.thumbnail.size>maxThumbnail){set.status=413;return;}
            const bytes=new Uint8Array(await body.file.arrayBuffer());
            const format=imageFormat(bytes);
            const thumbnail=body.thumbnail?new Uint8Array(await body.thumbnail.arrayBuffer()):undefined;
            const thumbFormat=thumbnail?imageFormat(thumbnail):undefined;
            if(!format||thumbnail&&(!thumbFormat||!['webp','jpg','png'].includes(thumbFormat.extension))){set.status=400;return;}
            const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),value=>value.toString(16).padStart(2,'0')).join('');
            const existing=await getRow(body.id);
            if(existing){
                if(existing.owner_id!==uid||existing.digest!==digest){set.status=409;return;}
                // Replay can repair a missing object, but a different digest never overwrites a live file.
                const key=imageKey(existing);
                if(!await bucket.head(key))await bucket.put(key,bytes,{httpMetadata:{contentType:existing.mime},onlyIf:{etagDoesNotMatch:'*'}});
                return metadata(existing);
            }
            const row:ImageRow={id:body.id,owner_id:uid,name:body.name.replace(/[\u0000-\u001f\u007f]/g,' ').trim()||'图片',mime:format.contentType,
                digest,bytes:bytes.length,thumbnail:thumbnail?1:0,created_at:Math.floor(Date.now()/1000)};
            const key=imageKey(row);
            await bucket.put(key,bytes,{httpMetadata:{contentType:row.mime},onlyIf:{etagDoesNotMatch:'*'}});
            if(thumbnail&&thumbFormat)await bucket.put(key+'/thumb',thumbnail,{httpMetadata:{contentType:thumbFormat.contentType},onlyIf:{etagDoesNotMatch:'*'}});
            await db.prepare(`INSERT INTO note_media(id,owner_id,name,mime,bytes,digest,thumbnail,created_at)
                VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).bind(row.id,uid,row.name,row.mime,row.bytes,row.digest,row.thumbnail,row.created_at).run();
            const saved=await getRow(row.id);
            if(saved?.owner_id!==uid||saved.digest!==digest){set.status=409;return;}
            return metadata(saved);
        },{body:t.Object({id:idType,name:t.String({maxLength:120}),file:t.File(),thumbnail:t.Optional(t.File())})})
        .get('/:id',async({uid,writer,params,query,set})=>{
            if(!bucket){set.status=404;return;}
            const row=await db.prepare(`SELECT m.* FROM note_media m WHERE m.id=? AND (
                m.owner_id=? OR EXISTS(SELECT 1 FROM note_media_refs r JOIN feeds f ON f.id=r.feed_id
                  WHERE r.media_id=m.id AND f.uid=m.owner_id AND f.draft=0 AND f.listed=1 AND f.kind IN ('article','essay')))
                LIMIT 1`).bind(params.id,writer?uid??0:0).first<ImageRow>();
            if(!row){set.status=404;return;}
            const key=imageKey(row);
            const thumb=query.size==='thumb'&&row.thumbnail===1;
            const object=await (thumb?bucket.get(key+'/thumb').then(value=>value??bucket.get(key)):bucket.get(key));
            if(!object){set.status=404;return;}
            return new Response(object.body as unknown as ReadableStream<Uint8Array>,{headers:{
                'Content-Type':object.httpMetadata?.contentType??row.mime,'X-Content-Type-Options':'nosniff',
                'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'; sandbox",'Referrer-Policy':'no-referrer',
            }});
        },{params:t.Object({id:idType}),query:t.Object({size:t.Optional(t.Literal('thumb'))})}));
}
