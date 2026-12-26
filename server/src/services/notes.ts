import Elysia, { t } from 'elysia';
import { sql } from 'drizzle-orm';
import type { D1Database } from '@cloudflare/workers-types';
import { feeds } from '../db/schema';
import { setup } from '../setup';
import { getDB, getEnv } from '../utils/di';
import { PublicCache } from '../utils/cache';
import { createPostWithTags, deletePostWithReceipts, findPostCreate, NEXT_FEED_ID_SQL, postRequestHash, PostCreateConflictError } from '../utils/post-create';
import { normalizeTagNames, prepareTagIds } from './tag';
import {maxNoteImages,noteImageIds} from '../utils/image';
import {fileLabel,hasFileReference,replaceFileRefs} from '../utils/note-file';
import {filesOwned} from './note-files';

export type NoteKind = 'diary' | 'memo';
export type WorkspaceKind = NoteKind | 'article' | 'essay';
export const isArticleKind = (kind: WorkspaceKind) => kind === 'article' || kind === 'essay';
export type PrivateNote = {
    id: number; kind: WorkspaceKind; title: string | null; content: string; summary: string; alias: string | null;
    draft: number; top: number; created_at: number; updated_at: number; tags: string;
};

export const tagsSql = `COALESCE((SELECT json_group_array(name) FROM (
    SELECT DISTINCT h.name FROM feed_hashtags f JOIN hashtags h ON h.id=f.hashtag_id
    WHERE f.feed_id=n.id ORDER BY h.name
)), '[]')`;
export const notesScope = "n.uid=? AND n.kind IN ('diary','memo')";
const articleScope = "n.uid=? AND n.kind IN ('article','essay')";
export const backupNotesScope = "n.uid=? AND (n.kind IN ('diary','memo') OR (n.kind IN ('article','essay') AND n.draft=1))";
const workspaceScope = "n.uid=? AND n.kind IN ('diary','memo','article','essay')";
export const noteColumns = `n.id,n.kind,n.title,n.content,n.summary,n.alias,n.draft,n.top,n.created_at,n.updated_at,${tagsSql} AS tags`;
const positiveId = /^[1-9][0-9]{0,14}$/;
const date = t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const month = t.String({ pattern: '^(?!0000)[0-9]{4}-(?:0[1-9]|1[0-2])$' });
const kind = t.Union([t.Literal('diary'), t.Literal('memo')]);
const articleKind = t.Union([t.Literal('article'), t.Literal('essay')]);
const payload = {
    title: t.String({ maxLength: 500 }), content: t.String({ maxLength: 1_000_000 }),
    kind: t.Union([kind, articleKind]), day: t.Optional(date), draft: t.Boolean(), pinned: t.Boolean(),
    summary: t.Optional(t.String({maxLength:5000})),
    tags: t.Array(t.String({ maxLength: 64 }), { maxItems: 20 }),
    fileVersion: t.Optional(t.Literal(1)),
};
const validationFields = new Set([...Object.keys(payload),'revision','clientKey','month']);

const matchingTag = (condition: string) => `EXISTS(SELECT 1 FROM feed_hashtags f
    JOIN hashtags h ON h.id=f.hashtag_id WHERE f.feed_id=n.id AND ${condition})`;
const legacyDetailFields = {id:t.Optional(t.Integer({minimum:1})),updatedAt:t.Optional(t.Integer())};

async function allowNoteFiles(db:D1Database,owner:number,body:{kind:WorkspaceKind;fileVersion?:number;title:string;summary?:string;tags:string[];content:string},previous='') {
    if([body.title,body.summary??'',...body.tags].some(hasFileReference))return false;
    if(body.fileVersion!==1&&hasFileReference(previous))return false;
    if(!hasFileReference(body.content))return true;
    return body.fileVersion===1&&!isArticleKind(body.kind)&&filesOwned(db,owner,body.content);
}

async function mediaOwned(db:D1Database,owner:number,ids:string[]) {
    if(!ids.length)return true;
    if(ids.length>maxNoteImages)return false;
    const row=await db.prepare('SELECT count(*) AS count FROM note_media WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))')
        .bind(owner,JSON.stringify(ids)).first<{count:number}>();
    return row?.count===ids.length;
}

export function shanghaiDay(value: number) {
    return new Date(value + 8 * 3600_000).toISOString().slice(0, 10);
}

function dayStart(day: string) {
    const time = Date.parse(day + 'T00:00:00+08:00');
    return Number.isFinite(time) && shanghaiDay(time) === day ? time / 1000 : undefined;
}

async function readNote(db: D1Database, uid: number, id: number) {
    return db.prepare(`SELECT ${noteColumns},n.listed FROM feeds n WHERE ${workspaceScope} AND n.id=?`)
        .bind(uid, id).first<PrivateNote & {listed:number}>();
}

async function noteRevision(note: PrivateNote & {listed:number}) {
    const { id, kind, title, content, summary, draft, top, created_at, updated_at, tags } = note;
    return postRequestHash({id, kind, title, content, summary, draft, top, created_at, updated_at, tags,
        ...(isArticleKind(kind) ? {listed:note.listed,alias:note.alias} : {})});
}

/** Check the complete previous record before changing either the note or its tags. */
async function updateNote(
    db: D1Database, uid: number, old: PrivateNote & {listed:number},
    next: { kind: WorkspaceKind; title: string; content: string; summary: string; draft: number; top: number; created: number },
    tagIds: number[],
    listed = 0,
    mediaIds?:string[],
) {
    const key = `note-update:v1:${crypto.randomUUID()}`;
    const gate = 'EXISTS (SELECT 1 FROM info WHERE key=?)';
    const result = await db.batch<{ id: number }>([
        db.prepare(`INSERT INTO info(key,value) SELECT ?,'1' FROM feeds n WHERE ${workspaceScope} AND n.id=?
            AND n.kind IS ? AND n.title IS ? AND n.content IS ? AND n.summary IS ? AND n.draft IS ?
            AND n.top IS ? AND n.created_at IS ? AND n.updated_at IS ? AND n.listed IS ? AND n.alias IS ? AND ${tagsSql} IS ?`)
            .bind(key, uid, old.id, old.kind, old.title, old.content, old.summary, old.draft,
                old.top, old.created_at, old.updated_at, old.listed, old.alias, old.tags),
        db.prepare(`UPDATE feeds SET title=?,content=?,summary=?,kind=?,draft=?,listed=?,top=?,created_at=?,updated_at=unixepoch()
            WHERE id=? AND uid=? AND ${gate} RETURNING id`)
            .bind(next.title, next.content, next.summary, next.kind, next.draft, listed, next.top, next.created, old.id, uid, key),
        db.prepare(`DELETE FROM feed_hashtags WHERE feed_id=? AND ${gate}`).bind(old.id, key),
        db.prepare(`INSERT INTO feed_hashtags(feed_id,hashtag_id) SELECT ?,value FROM json_each(?) WHERE ${gate}`)
            .bind(old.id, JSON.stringify(tagIds), key),
        ...(mediaIds?[db.prepare(`DELETE FROM note_media_refs WHERE feed_id=? AND ${gate}`).bind(old.id,key),
            db.prepare(`INSERT INTO note_media_refs(media_id,feed_id) SELECT id,? FROM note_media
                WHERE owner_id=? AND id IN (SELECT value FROM json_each(?)) AND ${gate}`).bind(old.id,uid,JSON.stringify(mediaIds),key)]:[]),
        db.prepare('DELETE FROM info WHERE key=?').bind(key),
    ]);
    return result[1].results.length === 1;
}

const shapeNote = async (row: PrivateNote & {listed:number}) => ({
    id: row.id, kind: row.kind, title: row.title ?? '', content: row.content, summary: row.summary,
    draft: Boolean(row.draft), pinned: Boolean(row.top), tags: JSON.parse(row.tags) as string[],
    day: shanghaiDay(row.created_at * 1000), updatedAt: row.updated_at, revision: await noteRevision(row),
});

async function invalidatePublicNote(id:number, alias:string|null) {
    const cache = PublicCache();
    await cache.deletePrefix('feeds_');
    await cache.delete('feed_'+id, false);
    if (alias) await cache.delete('feed_'+alias, false);
}

const listSchema=t.Object({
    view: t.Optional(t.Union([kind,t.Literal('all'),t.Literal('draft'),t.Literal('articles'),t.Literal('article-drafts'),t.Literal('published')])),
    articleStatus:t.Optional(t.Union([t.Literal('unpublished'),t.Literal('published')])),includeDrafts:t.Optional(t.Literal('1')),
    day: t.Optional(date),month:t.Optional(month),tag: t.Optional(t.String({maxLength:64})), group: t.Optional(t.String({maxLength:64})), q: t.Optional(t.String({maxLength:120})),
    after: t.Optional(t.String({pattern:'^-?\\d{1,15}:-?\\d{1,15}:[1-9]\\d{0,14}$'})),
});
async function listNotes(raw:D1Database,uid:number,query:typeof listSchema.static,set:{status?:number|string}){
    const view = query.view ?? 'all';
    const articleView = view === 'articles' || view === 'article-drafts' || view === 'published';
    const where = [articleView ? articleScope : notesScope];
    if (view === 'draft' || view === 'article-drafts' || (view === 'articles' && query.articleStatus === 'unpublished')) where.push('n.draft=1');
    else if (view === 'published' || (view === 'articles' && query.articleStatus === 'published') ||
        (!articleView && query.includeDrafts !== '1')) where.push('n.draft=0');
    const args: unknown[] = [uid];
    const order = view === 'diary' ? 'created_at' : 'updated_at';
    if (view === 'diary' || view === 'memo') { where.push('n.kind=?'); args.push(view); }
    if (query.month) {
        const start = dayStart(query.month+'-01');
        if (start === undefined || query.day) {set.status=400;return {error:'month'};}
        const next = new Date(query.month+'-01T00:00:00Z');
        next.setUTCMonth(next.getUTCMonth()+1);
        const end = next.getTime()/1000-8*3600;
        where.push('n.created_at>=? AND n.created_at<?');args.push(start,end);
    } else if (query.day) {
        const start = dayStart(query.day);
        if (start === undefined) { set.status = 400; return; }
        where.push('n.created_at>=? AND n.created_at<?'); args.push(start, start + 86400);
    }
    if (query.tag?.trim()) {
        where.push(matchingTag('h.name=?')); args.push(query.tag.trim());
    }
    if (query.group?.trim()) {
        where.push(matchingTag('h.name=?')); args.push(query.group.trim());
    }
    if (query.q?.trim()) {
        const term = query.q.trim();
        const label = fileLabel(term);
        where.push(`(instr(lower(n.title),lower(?))>0 OR instr(lower(n.content),lower(?))>0
            ${label===term?'':'OR instr(lower(n.content),lower(?))>0'}
            OR instr(date(n.created_at, 'unixepoch', '+8 hours'),?)>0 OR ${matchingTag('instr(lower(h.name),lower(?))>0')})`);
        args.push(term,term,...(label===term?[]:[label]),term,term);
    }
    if (query.after) {
        const [pinned, time, id] = query.after.split(':').map(Number);
        if (![pinned,time,id].every(Number.isSafeInteger)) { set.status = 400; return; }
        where.push(`(n.top,n.${order},n.id)<(?,?,?)`); args.push(pinned,time,id);
    }
    // Take enough text to replace complete references before truncating an attachment-rich excerpt.
    const { results } = await raw.prepare(`SELECT n.id,n.kind,n.title,n.top,n.draft,n.created_at,n.updated_at,
        substr(n.content,1,CASE WHEN instr(substr(n.content,1,512),'/note-files/')>0 THEN 3072 ELSE 140 END) AS excerpt,
        ${tagsSql} AS tags FROM feeds n WHERE ${where.join(' AND ')}
        ORDER BY n.top DESC,n.${order} DESC,n.id DESC LIMIT 31`).bind(...args)
        .all<Omit<PrivateNote, 'content' | 'summary' | 'alias'> & { excerpt: string }>();
    const last = results[29];
    return { notes: results.slice(0,30).map(row => ({
        id: row.id, kind: row.kind, title: row.title ?? '', pinned: Boolean(row.top),
        excerpt: Array.from(replaceFileRefs(row.excerpt,file=>'附件 · '+file.name)).slice(0,140).join(''),
        draft: Boolean(row.draft), tags: JSON.parse(row.tags) as string[],
        day: shanghaiDay(row.created_at * 1000), updatedAt: row.updated_at,
    })), next: results.length > 30 ? `${last.top}:${last[order]}:${last.id}` : null };
}

export function NotesService() {
    const db = getDB();
    const raw = getEnv().DB;
    return new Elysia({ aot: false }).use(setup())
    .onError(({code,error,set})=>{
        if(code==='VALIDATION') {
            const field=error.all[0]?.path.split('/')[1];
            set.status=422;
            return {error:field&&validationFields.has(field)?field:'format'};
        }
        if(code==='PARSE') {set.status=400;return {error:'format'};}
    })
    .group('/notes', group => group
        .get('/', async ({uid,writer,query,set}) => {
            if(!uid||!writer){set.status=403;return;}
            return listNotes(raw,uid,query,set);
        }, {query:listSchema})
        .post('/search', async ({uid,writer,body,set}) => {
            if(!uid||!writer){set.status=403;return;}
            return listNotes(raw,uid,body,set);
        }, {body:listSchema})
        .get('/:id', async ({ uid, writer, params, set }) => {
            if (!uid || !writer) { set.status = 403; return; }
            const note = positiveId.test(params.id) && await readNote(raw, uid, Number(params.id));
            if (!note) { set.status = 404; return; }
            return shapeNote(note);
        })
        .post('/', async ({ uid, writer, body, set }) => {
            if (!uid || !writer) { set.status = 403; return; }
            const tags = normalizeTagNames(body.tags);
            const created = body.day ? dayStart(body.day) : undefined;
            if (!tags || (body.day && created === undefined) || !body.content.trim()) {
                set.status = 400; return {error:!tags?'tags':!body.content.trim()?'content':'day'};
            }
            const article = isArticleKind(body.kind);
            if (article && !body.draft) { set.status = 400; return {error:'draft'}; }
            if(!await allowNoteFiles(raw,uid,body)){set.status=400;return {error:'files'};}
            if(!await mediaOwned(raw,uid,noteImageIds(body.content))){set.status=400;return {error:'media'};}
            const title = body.title.trim() || (article ? '未命名草稿' : '未命名笔记');
            const operation = { ownerId: uid, clientKey: body.clientKey,
                requestHash: await postRequestHash({ ...body, tags, title, scope:'private-notes-v1' }) };
            try {
                const previous = await findPostCreate(raw, operation);
                if (previous) return previous;
                const ids = await prepareTagIds(db, uid, body.kind, tags);
                const insert = db.insert(feeds).values({ id:sql.raw(NEXT_FEED_ID_SQL), uid, kind: body.kind, title, content: body.content, summary: body.summary ?? '',
                    listed: 0, draft: Number(body.draft), top: Number(body.pinned),
                    createdAt: created === undefined ? undefined : new Date(created * 1000),
                }).returning({ id: feeds.id }).toSQL();
                return await createPostWithTags(raw, insert, ids, operation);
            } catch (error) {
                if (error instanceof PostCreateConflictError) { set.status = 409; return; }
                throw error;
            }
        }, { body: t.Object({ ...payload, clientKey: t.String({ pattern: '^[a-z0-9-]{16,64}$' }) }) })
        .post('/:id', async ({ uid, writer, params, body, set }) => {
            if (!uid || !writer) { set.status = 403; return; }
            const tags = normalizeTagNames(body.tags);
            const created = body.day ? dayStart(body.day) : undefined;
            if (!tags || (body.day && created === undefined) || !body.content.trim()) {
                set.status = 400; return {error:!tags?'tags':!body.content.trim()?'content':'day'};
            }
            const old = positiveId.test(params.id) && await readNote(raw, uid, Number(params.id));
            if (!old) { set.status = 404; return; }
            if (body.revision !== await noteRevision(old)) { set.status = 409; return; }
            if (isArticleKind(old.kind) !== isArticleKind(body.kind) || (isArticleKind(old.kind) && (!old.draft || !body.draft))) {
                set.status = 409; return;
            }
            if(!await allowNoteFiles(raw,uid,body,old.content)){set.status=400;return {error:'files'};}
            if(!await mediaOwned(raw,uid,noteImageIds(body.content))){set.status=400;return {error:'media'};}
            const ids = await prepareTagIds(db, uid, body.kind, tags);
            const saved = await updateNote(raw, uid, old, { kind: body.kind, title: body.title.trim() || (isArticleKind(body.kind)?'未命名草稿':'未命名笔记'),
                content: body.content, summary: body.summary ?? old.summary, draft: Number(body.draft), top: Number(body.pinned),
                created: body.day === shanghaiDay(old.created_at * 1000) ? old.created_at : created ?? old.created_at,
            }, ids);
            if (!saved) { set.status = 409; return; }
            return { saved: true };
        // Previously the existing-note editor spread read-only metadata back into this request.
        // The URL and revision still control the update. Ignore the known legacy fields.
        }, { body: t.Object({ ...payload, ...legacyDetailFields, revision: t.String({pattern:'^[0-9a-f]{64}$'}) }) })
        .delete('/:id', async ({uid,writer,params,body,set}) => {
            if (!uid || !writer) { set.status = 403; return; }
            const old = positiveId.test(params.id) && await readNote(raw, uid, Number(params.id));
            if (!old) { set.status = 404; return; }
            if (body.revision !== await noteRevision(old)) { set.status = 409; return; }
            if(body.fileVersion!==1&&hasFileReference(old.content)){set.status=400;return {error:'files'};}
            const deleted = await deletePostWithReceipts(raw,uid,old.id,false,{
                sql:`EXISTS (SELECT 1 FROM feeds n WHERE n.id=? AND n.uid=?
                    AND n.kind IS ? AND n.title IS ? AND n.content IS ? AND n.summary IS ? AND n.draft IS ?
                    AND n.top IS ? AND n.created_at IS ? AND n.updated_at IS ? AND n.listed IS ? AND n.alias IS ? AND ${tagsSql} IS ?)`,
                params:[old.id,uid,old.kind,old.title,old.content,old.summary,old.draft,old.top,old.created_at,old.updated_at,old.listed,old.alias,old.tags],
            });
            if (!deleted) {set.status=409;return;}
            if (isArticleKind(old.kind) && !old.draft) await invalidatePublicNote(old.id,old.alias);
            return {deleted:true};
        }, {body:t.Object({revision:t.String({pattern:'^[0-9a-f]{64}$'}),fileVersion:payload.fileVersion})})
        .post('/:id/publish', async ({ uid, writer, params, body, set }) => {
            if (!uid || !writer) { set.status = 403; return; }
            const old = positiveId.test(params.id) && await readNote(raw, uid, Number(params.id));
            if (!old || !isArticleKind(old.kind)) { set.status = 404; return; }
            const tags = normalizeTagNames(body.tags);
            const title = body.title.trim();
            if (!title || !body.content.trim() || !tags || hasPrivateArticleReference(body.content) || hasPrivateArticleReference(body.summary)
                || [title,...tags].some(hasFileReference)) {
                set.status = 400; return;
            }
            const images=noteImageIds(body.content);
            if(!await mediaOwned(raw,uid,images)){set.status=400;return {error:'media'};}
            if(images.length&&(!body.images||images.length!==new Set(body.images).size||images.some(id=>!body.images!.includes(id)))){
                set.status=400;return {error:'media'};
            }
            const alreadyPublished = !old.draft && old.kind === body.kind && old.title === title && old.content === body.content
                && old.summary === body.summary && JSON.stringify((JSON.parse(old.tags) as string[]).sort()) === JSON.stringify([...tags].sort());
            if (!alreadyPublished) {
                if (body.revision !== await noteRevision(old)) { set.status = 409; return; }
                const ids = await prepareTagIds(db, uid, body.kind, tags);
                const saved = await updateNote(raw, uid, old, {kind:body.kind,title,content:body.content,summary:body.summary,
                    draft:0,top:old.top,created:old.created_at}, ids, old.draft ? 1 : old.listed,
                    images.length||noteImageIds(old.content).length?images:undefined);
                if (!saved) { set.status = 409; return; }
            }
            await invalidatePublicNote(old.id,old.alias);
            return { id: old.id };
        }, { body: t.Object({kind:articleKind,title:payload.title,content:payload.content,
            summary:t.String({maxLength:5000}),tags:payload.tags,revision:t.String({pattern:'^[a-f0-9]{64}$'}),
            images:t.Optional(t.Array(t.String({maxLength:36}),{maxItems:maxNoteImages}))}) })
    );
}

export function hasPrivateArticleReference(content: string) {
    return hasFileReference(content)
        || /(?:^|[\s("'<])(?:https?:\/\/[^\s/]+)?\/(?:private-media|notes-backups|blog\/notes|notes|life)(?:[/?#\s)>]|$)/im.test(content)
        || /(?:[('<]|:\s+)(?:blob:|attachment:|data:image\/)/i.test(content);
}
