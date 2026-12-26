import Elysia, { t } from 'elysia';
import type { Env } from '../db/db';
import { setup } from '../setup';
import { getDB, getEnv } from '../utils/di';
import { buildNotesWorkbook } from '../utils/notes-workbook';
import { reserveBackgroundWrites,WriteBudgetError,isD1QuotaError } from '../utils/write-budget';
import { createPostWithTags, findPostCreate, NEXT_FEED_ID_SQL, postRequestHash } from '../utils/post-create';
import { normalizeTagNames, prepareTagIds } from './tag';
import { backupNotesScope, isArticleKind, noteColumns, tagsSql, shanghaiDay, type PrivateNote } from './notes';
import {archiveOriginals,backupFiles,OriginalError,recoverOriginals} from './note-file-backup';

const maxRows = 3000;
const maxPlain = 8 * 1024 * 1024;
const maxObject = 2 * maxPlain;
const idPattern = '^[0-9]{4}-[0-9]{2}-[0-9]{2}\\.[a-f0-9]{64}$';
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const encoder = new TextEncoder();
const hex = (bytes:ArrayBuffer) => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,'0')).join('');
const base = (uid:number) => `notes-backup/v1/${uid}/files/`;
const settingsKey = (uid:number) => `notes-backup-auto:v1:${uid}`;
const healthKey = (uid:number) => `notes-backup-health:v1:${uid}`;
const digestKey = (uid:number) => `notes-backup-last-auto:v1:${uid}`;
const nameOf = (date:string, id:string) => {
    const stamp = new Date(Date.parse(date)+8*3600_000).toISOString();
    return `格式塔核心-私密笔记-${stamp.slice(0,10)}_${stamp.slice(11,19).replace(/:/g,'')}-${id.slice(11,27)}.xlsx`;
};

function configured(env:Env) {
    const key = env.NOTES_BACKUP_KEY ?? '';
    return env.NOTES_BACKUPS && /^[a-fA-F0-9]{64}$/.test(key)
        && ![env.JWT_SECRET,env.LIFE_CHECKIN_KEY,env.REPORT_MAIL_VAULT_KEY,env.S3_SECRET_ACCESS_KEY,env.REPORT_QQ_SMTP_AUTH_CODE,env.DEEPSEEK_API_KEY]
            .some(secret=>secret?.toLowerCase()===key.toLowerCase());
}

async function backupKey(env:Env, label:string, purpose:'encrypt'|'digest') {
    const material = new Uint8Array(env.NOTES_BACKUP_KEY!.match(/../g)!.map(part=>parseInt(part,16)));
    const root = await crypto.subtle.importKey('raw', material, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:encoder.encode('summer-radio-notes-v1'),info:encoder.encode(label)},
        root, purpose==='encrypt'?{name:'AES-GCM',length:256}:{name:'HMAC',hash:'SHA-256',length:256},
        false, purpose==='encrypt'?['encrypt','decrypt']:['sign']);
}

async function attachmentVault(env:Env,uid:number){
    // Rotating the backup secret must neither reuse nor overwrite older ciphertext.
    const namespace=hex(await crypto.subtle.sign('HMAC',await backupKey(env,'attachments-namespace:'+uid,'digest'),encoder.encode('vault-v1')));
    return {key:await backupKey(env,'attachments:'+uid,'encrypt'),prefix:'notes-backup/v1/'+uid+'/attachments/'+namespace+'/'};
}

async function snapshot(env:Env, uid:number) {
    // One SQLite statement. The guard and selected rows see the same snapshot.
    const result = await env.DB.prepare(`WITH guard AS (
        SELECT count(*) AS n,COALESCE(sum(COALESCE(length(CAST(title AS BLOB)),0)+length(CAST(content AS BLOB))
            +length(CAST(summary AS BLOB))+COALESCE(length(CAST(alias AS BLOB)),0)+length(CAST(${tagsSql} AS BLOB))+160),0) AS bytes
        FROM feeds n WHERE ${backupNotesScope}
    ) SELECT guard.n AS total,guard.bytes,${noteColumns} FROM guard
        LEFT JOIN feeds n ON ${backupNotesScope} AND guard.n<=? AND guard.bytes<=?
        ORDER BY n.id`).bind(uid,uid,maxRows,maxPlain).all<PrivateNote & {total:number;bytes:number}>();
    const size = result.results[0];
    if (!size || size.total>maxRows || size.bytes>maxPlain) return null;
    const rows = result.results.filter(row=>row.id!==null).map(({total,bytes,...note})=>note);
    const json = encoder.encode(JSON.stringify(rows));
    if (json.length>maxPlain) return null;
    const hash = hex(await crypto.subtle.sign('HMAC',await backupKey(env,'snapshot:'+uid,'digest'),json));
    return { rows,json,hash };
}

function mergedPayload(json:Uint8Array, workbook:Uint8Array) {
    const plain = new Uint8Array(4+json.length+workbook.length);
    new DataView(plain.buffer).setUint32(0,json.length);
    plain.set(json,4);
    plain.set(workbook,4+json.length);
    return plain;
}

async function setting(env:Env, uid:number) {
    return (await env.DB.prepare("SELECT value FROM info WHERE key=?").bind(settingsKey(uid)).first<string>('value')) === '1';
}

type BackupInfo = {id:string; filename:string; capturedAt:string; diary:number; memo:number; articleDrafts:number; drafts:number; bytes:number; files:number};
function metadata(id:string, size:number, values?:Record<string,string>): BackupInfo | undefined {
    const capturedAt=values?.capturedAt;
    const numbers=['diary','memo','drafts','bytes'].map(name=>Number(values?.[name]));
    const articleDrafts=Number(values?.articleDrafts ?? 0);
    const files=Number(values?.files??0);
    const total=numbers[0]+numbers[1]+articleDrafts;
    if (!capturedAt || !Number.isFinite(Date.parse(capturedAt)) || !numbers.every(n=>Number.isSafeInteger(n)&&n>=0)
        || !Number.isSafeInteger(articleDrafts) || articleDrafts<0 || total>maxRows || numbers[3]>size || numbers[2]>total || articleDrafts>numbers[2]) return;
    if(!Number.isSafeInteger(files)||files<0)return;
    return { id,filename:nameOf(capturedAt,id),capturedAt,diary:numbers[0],memo:numbers[1],articleDrafts,drafts:numbers[2],bytes:numbers[3],files };
}

type BackupFailure='capacity'|'budget'|'unavailable'|'attachment';
async function reportOutcome(env:Env,uid:number,failure:BackupFailure|null) {
    const at=Date.now();
    const patch=JSON.stringify({at,failure,...(!failure?{successAt:at}:{})});
    // Never turn an acknowledged backup into a failure if status reporting is unavailable.
    try {
        await env.DB.prepare(`INSERT INTO info(key,value) VALUES(?,?)
            ON CONFLICT(key) DO UPDATE SET value=json_patch(info.value,excluded.value)
            WHERE json_extract(info.value,'$.at')<=json_extract(excluded.value,'$.at')`)
            .bind(healthKey(uid),patch).run();
    } catch { /* The file list remains authoritative. */ }
}

async function saveBackup(env:Env, uid:number, now:Date, automatic:boolean) {
    try{
        const result=await writeBackup(env,uid,now,automatic);
        if(result.state==='ready'||result.state==='too-large')await reportOutcome(env,uid,result.state==='ready'?null:'capacity');
        return result;
    }catch(error){
        if(error instanceof OriginalError){
            await reportOutcome(env,uid,'attachment');
            return {state:'attachment-error' as const,fileName:error.fileName};
        }
        await reportOutcome(env,uid,error instanceof WriteBudgetError||isD1QuotaError(error)?'budget':'unavailable');
        throw error;
    }
}

async function writeBackup(env:Env, uid:number, now:Date, automatic:boolean) {
    const copy=await snapshot(env,uid);
    if (!copy) return {state:'too-large' as const};
    const files=backupFiles(copy.rows);
    if(files.length)await archiveOriginals(env,uid,files,await attachmentVault(env,uid));
    if (automatic && (await env.DB.prepare('SELECT value FROM info WHERE key=?').bind(digestKey(uid)).first<string>('value'))===copy.hash)
        return {state:'unchanged' as const};
    const id = `${shanghaiDay(now.getTime())}.${copy.hash}`;
    const key = base(uid)+id;
    const bucket = env.NOTES_BACKUPS!;
    let object = await bucket.head(key);
    if (!object) {
        await reserveBackgroundWrites(env.DB,'notes-backup',1,15);
        const capturedAt = now.toISOString();
        const book = buildNotesWorkbook(copy.rows,capturedAt);
        const plain = mergedPayload(copy.json,book);
        if (plain.length+28>maxObject) return {state:'too-large' as const};
        const nonce = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:encoder.encode(key)},
            await backupKey(env,'file:'+uid,'encrypt'), plain);
        const packet = new Uint8Array(12+ciphertext.byteLength);
        packet.set(nonce);packet.set(new Uint8Array(ciphertext),12);
        if (automatic && !await setting(env,uid)) return {state:'paused' as const};
        const diary = copy.rows.filter(note=>note.kind==='diary').length;
        const articleDrafts = copy.rows.filter(note=>isArticleKind(note.kind)).length;
        object = await bucket.put(key,packet,{
            onlyIf:{etagDoesNotMatch:'*'},
            customMetadata:{ capturedAt,diary:String(diary),memo:String(copy.rows.length-diary-articleDrafts),articleDrafts:String(articleDrafts),
                drafts:String(copy.rows.filter(note=>note.draft).length),bytes:String(book.length),files:String(files.length) },
        }) ?? await bucket.head(key);
    }
    const info = object && metadata(id,object.size,object.customMetadata);
    if (!info) throw new Error('Backup acknowledgement unavailable');
    if (automatic) await env.DB.prepare('INSERT INTO info(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .bind(digestKey(uid),copy.hash).run();
    return {state:'ready' as const, backup:info};
}

async function openBackup(env:Env, uid:number, id:string) {
    const key=base(uid)+id;
    const object=await env.NOTES_BACKUPS!.get(key);
    if (!object) return;
    const info=metadata(id,object.size,object.customMetadata);
    if (!info || object.size>maxObject) throw new Error('Invalid backup metadata');
    const bytes=new Uint8Array(await object.arrayBuffer());
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,12),additionalData:encoder.encode(key)},
        await backupKey(env,'file:'+uid,'encrypt'),bytes.subarray(12));
    const length=new DataView(plain).getUint32(0);
    if (length>maxPlain || plain.byteLength<4+length || plain.byteLength-4-length!==info.bytes) throw new Error('Invalid backup envelope');
    const body=plain.slice(4,4+length);
    const hash=hex(await crypto.subtle.sign('HMAC',await backupKey(env,'snapshot:'+uid,'digest'),body));
    if (id.slice(11)!==hash) throw new Error('Backup manifest checksum mismatch');
    const rows=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body)) as PrivateNote[];
    if (!Array.isArray(rows) || rows.length!==info.diary+info.memo+info.articleDrafts
        || rows.filter(note=>isArticleKind(note.kind) && note.draft===1).length!==info.articleDrafts
        || rows.some(note=>!['diary','memo','article','essay'].includes(note.kind) || (isArticleKind(note.kind) && note.draft!==1))) {
        throw new Error('Invalid backup manifest');
    }
    return {info,rows,workbook:plain.slice(4+length)};
}

function equalNote(left:PrivateNote,right:PrivateNote) {
    return left.kind===right.kind && left.title===right.title && left.content===right.content && left.summary===right.summary && left.alias===right.alias
        && left.draft===right.draft && left.top===right.top && left.created_at===right.created_at && left.tags===right.tags;
}

async function compare(env:Env, uid:number, rows:PrivateNote[]) {
    const expected = rows.map(note=>[note.id,note.content.length]);
    const columns = noteColumns.replace('n.content','CASE WHEN length(n.content)<=expected.max_chars THEN n.content END AS content');
    const {results} = await env.DB.prepare(`WITH expected AS (
        SELECT json_extract(value,'$[0]') AS id,json_extract(value,'$[1]') AS max_chars FROM json_each(?)
    ) SELECT ${columns} FROM expected JOIN feeds n ON expected.id=n.id WHERE ${backupNotesScope}`)
        .bind(JSON.stringify(expected),uid).all<PrivateNote>();
    const owned=new Map(results.map(note=>[note.id,note]));
    const {results: present}=await env.DB.prepare(`WITH wanted AS (SELECT value AS id FROM json_each(?))
        SELECT id FROM wanted WHERE EXISTS(SELECT 1 FROM feeds f WHERE f.id=wanted.id)
            OR EXISTS(SELECT 1 FROM info WHERE key='feed-deleted:v1:'||wanted.id)`)
        .bind(JSON.stringify(rows.map(note=>note.id))).all<{id:number}>();
    const presentIds=new Set(present.map(row=>row.id));
    return rows.map(note=>{
        const existing=owned.get(note.id);
        return {id:note.id,title:note.title??'未命名笔记',kind:note.kind,files:backupFiles([note]).length,state:existing&&equalNote(existing,note)?'same' as const
            :presentIds.has(note.id)?'conflict' as const:'missing' as const};
    });
}

export async function runScheduledNoteBackup(env:Env, scheduledTime:number) {
    const at=new Date(scheduledTime);
    // 03:30 in Shanghai, at an existing Worker cron tick.
    if (at.getUTCHours()!==19 || at.getUTCMinutes()!==30 || !configured(env) || env.NOTES_BACKUPS_PAUSED==='true') return;
    const github=env.OWNER_GITHUB_ID;
    if (!/^[1-9][0-9]{0,15}$/.test(github)) return;
    const user=await env.DB.prepare('SELECT id FROM users WHERE permission=1 AND openid IN (?,?) ORDER BY (openid=?) DESC,id LIMIT 1')
        .bind(github,github+'.0',github+'.0').first<{id:number}>();
    if (!user || !await setting(env,user.id)) return;
    const claim=await env.NOTES_BACKUPS!.put(`notes-backup/v1/${user.id}/runs/${shanghaiDay(scheduledTime)}`,'claimed',{onlyIf:{etagDoesNotMatch:'*'}});
    if (!claim) return;
    const result=await saveBackup(env,user.id,new Date(),true);
    if (result.state==='too-large') throw new Error('Notes backup capacity exceeded');
    if (result.state==='attachment-error') throw new Error('Note attachment backup unavailable');
}

export function NotesBackupService() {
    const env=getEnv();
    const db=getDB();
    return new Elysia({aot:false}).use(setup()).group('/notes-backups', group=>group
        .get('/settings',async ({uid,admin,set})=>{
            if(!uid||!admin){set.status=403;return;}
            const flags=await env.DB.prepare(`SELECT (SELECT value FROM info WHERE key=?) AS automatic,
                (SELECT value FROM info WHERE key=?) AS health`).bind(settingsKey(uid),healthKey(uid)).first<{automatic:string|null;health:string|null}>();
            const status=flags?.health?JSON.parse(flags.health):{};
            return {available:Boolean(configured(env)),paused:env.NOTES_BACKUPS_PAUSED==='true',automatic:flags?.automatic==='1',
                successAt:Number.isSafeInteger(status.successAt)?status.successAt:undefined,
                failure:['capacity','budget','unavailable','attachment'].includes(status.failure)?status.failure as BackupFailure:undefined};
        })
        .post('/settings',async ({uid,admin,set,body})=>{
            if(!uid||!admin){set.status=403;return;}
            if(body.automatic&&(!configured(env)||env.NOTES_BACKUPS_PAUSED==='true')){set.status=503;return;}
            await env.DB.prepare('INSERT INTO info(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
                .bind(settingsKey(uid),body.automatic?'1':'0').run();
            return {automatic:body.automatic};
        },{body:t.Object({automatic:t.Boolean()})})
        .post('/',async ({uid,admin,set})=>{
            if(!uid||!admin){set.status=403;return;}
            if(!configured(env)||env.NOTES_BACKUPS_PAUSED==='true'){set.status=503;return;}
            return saveBackup(env,uid,new Date(),false);
        })
        .get('/',async ({uid,admin,set,query})=>{
            if(!uid||!admin){set.status=403;return;}
            if(!configured(env)){set.status=503;return;}
            const options={prefix:base(uid)+query.month,limit:100,include:['customMetadata'],cursor:query.cursor};
            const entries=await env.NOTES_BACKUPS!.list(options);
            const backups=entries.objects.flatMap(object=>{
                const id=object.key.slice(base(uid).length);
                if(!new RegExp(idPattern).test(id))return [];
                const info=metadata(id,object.size,object.customMetadata);
                return info?[info]:[];
            }).sort((a,b)=>b.capturedAt.localeCompare(a.capturedAt));
            return {backups,next:entries.truncated?entries.cursor:null};
        },{query:t.Object({month:t.String({pattern:'^[0-9]{4}-(0[1-9]|1[0-2])$'}),cursor:t.Optional(t.String({maxLength:4096}))})})
        .get('/:id/download',async ({uid,admin,set,params})=>{
            if(!uid||!admin){set.status=403;return;}
            if(!configured(env)){set.status=503;return;}
            const backup=await openBackup(env,uid,params.id);
            if(!backup){set.status=404;return;}
            return new Response(backup.workbook,{headers:{'Content-Type':mime,
                'Cache-Control':'private, no-store','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(backup.info.filename)}`}});
        },{params:t.Object({id:t.String({pattern:idPattern})})})
        .get('/:id/restore',async ({uid,admin,set,params})=>{
            if(!uid||!admin){set.status=403;return;}
            if(!configured(env)){set.status=503;return;}
            const backup=await openBackup(env,uid,params.id);
            if(!backup){set.status=404;return;}
            return {notes:await compare(env,uid,backup.rows)};
        },{params:t.Object({id:t.String({pattern:idPattern})})})
        .post('/:id/restore',async ({uid,admin,set,params,body})=>{
            if(!uid||!admin){set.status=403;return;}
            if(!configured(env)||env.NOTES_BACKUPS_PAUSED==='true'){set.status=503;return;}
            const backup=await openBackup(env,uid,params.id);
            if(!backup){set.status=404;return;}
            const selected=backup.rows.filter(note=>body.ids.includes(note.id));
            const statuses=await compare(env,uid,selected);
            const files=backupFiles(selected.filter((_,i)=>statuses[i].state!=='conflict'||body.copyConflicts));
            // Repair originals before creating any note, including when only the original was lost.
            if(files.length)try{
                await recoverOriginals(env,uid,files,await attachmentVault(env,uid));
            }catch(error){
                if(error instanceof OriginalError)return {state:'attachment-error' as const,fileName:error.fileName};
                throw error;
            }
            const restored:number[]=[];
            const copies:Array<{sourceId:number;id:number}>=[];
            for(const note of selected){
                const status=statuses.find(item=>item.id===note.id)?.state;
                if(status!=='missing'&&!(body.copyConflicts&&status==='conflict')) continue;
                const copy=status==='conflict';
                const operation=copy?{
                    ownerId:uid,clientKey:`notes-restore-copy:${params.id}:${note.id}`,
                    requestHash:await postRequestHash({backup:params.id,id:note.id}),
                }:undefined;
                if(operation){
                    const previous=await findPostCreate(env.DB,operation);
                    if(previous){copies.push({sourceId:note.id,id:previous.insertedId});continue;}
                }
                const tags=normalizeTagNames(JSON.parse(note.tags));
                if(!tags) throw new Error('Historical note tags need manual recovery');
                const tagIds=await prepareTagIds(db,uid,note.kind,tags);
                const insert={
                    sql:`INSERT INTO feeds(id,uid,kind,title,content,summary,alias,draft,top,listed,created_at,updated_at)
                        VALUES(COALESCE(?,${NEXT_FEED_ID_SQL}),CASE WHEN EXISTS(SELECT 1 FROM info WHERE key=?) THEN NULL ELSE ? END,
                        ?,?,?,?,?,?,?,0,?,?) RETURNING id`,
                    params:[copy?null:note.id,copy?'':'feed-deleted:v1:'+note.id,uid,note.kind,note.title,note.content,note.summary,
                        copy?null:note.alias,isArticleKind(note.kind)?1:note.draft,note.top,note.created_at,note.updated_at],
                };
                try {
                    const saved=await createPostWithTags(env.DB,insert,tagIds,operation);
                    if(copy)copies.push({sourceId:note.id,id:saved.insertedId});else restored.push(note.id);
                }
                catch(error){
                    // A concurrent restoration or newly occupied ID must never be overwritten.
                    if (copy || !(await compare(env,uid,[note])).some(row=>row.state!=='missing')) throw error;
                }
            }
            return {restored,copies,notes:await compare(env,uid,selected),files:files.length};
        },{params:t.Object({id:t.String({pattern:idPattern})}),body:t.Object({
            ids:t.Array(t.Integer({minimum:1,maximum:Number.MAX_SAFE_INTEGER}),{minItems:1,maxItems:20}),
            copyConflicts:t.Optional(t.Boolean()),
        })})
    );
}
