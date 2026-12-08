import Elysia, { t } from 'elysia';
import type { D1Database } from '@cloudflare/workers-types';
import { feeds } from '../db/schema';
import { setup } from '../setup';
import { getDB, getEnv } from '../utils/di';
import { createPostWithTags, findPostCreate, postRequestHash, PostCreateConflictError } from '../utils/post-create';
import { normalizeTagNames, prepareTagIds } from './tag';

export type NoteKind = 'diary' | 'memo';
export type PrivateNote = {
    id: number; kind: NoteKind; title: string | null; content: string; summary: string; alias: string | null;
    draft: number; top: number; created_at: number; updated_at: number; tags: string;
};

export const tagsSql = `COALESCE((SELECT json_group_array(name) FROM (
    SELECT DISTINCT h.name FROM feed_hashtags f JOIN hashtags h ON h.id=f.hashtag_id
    WHERE f.feed_id=n.id ORDER BY h.name
)), '[]')`;
export const notesScope = "n.uid=? AND n.kind IN ('diary','memo')";
export const noteColumns = `n.id,n.kind,n.title,n.content,n.summary,n.alias,n.draft,n.top,n.created_at,n.updated_at,${tagsSql} AS tags`;
const positiveId = /^[1-9][0-9]{0,14}$/;
const date = t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const kind = t.Union([t.Literal('diary'), t.Literal('memo')]);
const payload = {
    title: t.String({ maxLength: 500 }), content: t.String({ maxLength: 1_000_000 }),
    kind, day: t.Optional(date), draft: t.Boolean(), pinned: t.Boolean(),
    tags: t.Array(t.String({ maxLength: 64 }), { maxItems: 20 }),
};

export function shanghaiDay(value: number) {
    return new Date(value + 8 * 3600_000).toISOString().slice(0, 10);
}

function dayStart(day: string) {
    const time = Date.parse(day + 'T00:00:00+08:00');
    return Number.isFinite(time) && shanghaiDay(time) === day ? time / 1000 : undefined;
}

async function readNote(db: D1Database, uid: number, id: number) {
    return db.prepare(`SELECT ${noteColumns} FROM feeds n WHERE ${notesScope} AND n.id=?`)
        .bind(uid, id).first<PrivateNote>();
}

async function noteRevision(note: PrivateNote) {
    const { id, kind, title, content, summary, draft, top, created_at, updated_at, tags } = note;
    return postRequestHash({id, kind, title, content, summary, draft, top, created_at, updated_at, tags});
}

/** Check the complete previous record before changing either the note or its tags. */
async function updateNote(
    db: D1Database, uid: number, old: PrivateNote,
    next: { kind: NoteKind; title: string; content: string; draft: number; top: number; created: number },
    tagIds: number[],
) {
    const key = `note-update:v1:${crypto.randomUUID()}`;
    const gate = 'EXISTS (SELECT 1 FROM info WHERE key=?)';
    const result = await db.batch<{ id: number }>([
        db.prepare(`INSERT INTO info(key,value) SELECT ?,'1' FROM feeds n WHERE ${notesScope} AND n.id=?
            AND n.kind IS ? AND n.title IS ? AND n.content IS ? AND n.summary IS ? AND n.draft IS ?
            AND n.top IS ? AND n.created_at IS ? AND n.updated_at IS ? AND ${tagsSql} IS ?`)
            .bind(key, uid, old.id, old.kind, old.title, old.content, old.summary, old.draft,
                old.top, old.created_at, old.updated_at, old.tags),
        db.prepare(`UPDATE feeds SET title=?,content=?,kind=?,draft=?,listed=0,top=?,created_at=?,updated_at=unixepoch()
            WHERE id=? AND uid=? AND ${gate} RETURNING id`)
            .bind(next.title, next.content, next.kind, next.draft, next.top, next.created, old.id, uid, key),
        db.prepare(`DELETE FROM feed_hashtags WHERE feed_id=? AND ${gate}`).bind(old.id, key),
        db.prepare(`INSERT INTO feed_hashtags(feed_id,hashtag_id) SELECT ?,value FROM json_each(?) WHERE ${gate}`)
            .bind(old.id, JSON.stringify(tagIds), key),
        db.prepare('DELETE FROM info WHERE key=?').bind(key),
    ]);
    return result[1].results.length === 1;
}

const shapeNote = async (row: PrivateNote) => ({
    id: row.id, kind: row.kind, title: row.title ?? '', content: row.content,
    draft: Boolean(row.draft), pinned: Boolean(row.top), tags: JSON.parse(row.tags) as string[],
    day: shanghaiDay(row.created_at * 1000), updatedAt: row.updated_at, revision: await noteRevision(row),
});

export function NotesService() {
    const db = getDB();
    const raw = getEnv().DB;
    return new Elysia({ aot: false }).use(setup()).group('/notes', group => group
        .get('/', async ({ uid, writer, query, set }) => {
            if (!uid || !writer) { set.status = 403; return; }
            const view = query.view ?? 'all';
            const where = [notesScope, view === 'draft' ? 'n.draft=1' : 'n.draft=0'];
            const args: unknown[] = [uid];
            const order = view === 'diary' ? 'created_at' : 'updated_at';
            if (view === 'diary' || view === 'memo') { where.push('n.kind=?'); args.push(view); }
            if (query.day) {
                const start = dayStart(query.day);
                if (start === undefined) { set.status = 400; return; }
                where.push('n.created_at>=? AND n.created_at<?'); args.push(start, start + 86400);
            }
            if (query.tag?.trim()) {
                where.push(`EXISTS(SELECT 1 FROM json_each(${tagsSql}) WHERE value=?)`); args.push(query.tag.trim());
            }
            if (query.q?.trim()) {
                const term = query.q.trim();
                where.push(`(instr(lower(n.title),lower(?))>0 OR instr(lower(n.content),lower(?))>0
                    OR EXISTS(SELECT 1 FROM json_each(${tagsSql}) WHERE instr(lower(value),lower(?))>0))`);
                args.push(term, term, term);
            }
            if (query.after) {
                const [pinned, time, id] = query.after.split(':').map(Number);
                if (![pinned,time,id].every(Number.isSafeInteger)) { set.status = 400; return; }
                where.push(`(n.top,n.${order},n.id)<(?,?,?)`); args.push(pinned,time,id);
            }
            const { results } = await raw.prepare(`SELECT n.id,n.kind,n.title,n.top,n.draft,n.created_at,n.updated_at,
                substr(n.content,1,140) AS excerpt,${tagsSql} AS tags FROM feeds n WHERE ${where.join(' AND ')}
                ORDER BY n.top DESC,n.${order} DESC,n.id DESC LIMIT 31`).bind(...args)
                .all<Omit<PrivateNote, 'content' | 'summary' | 'alias'> & { excerpt: string }>();
            const last = results[29];
            return { notes: results.slice(0,30).map(row => ({
                id: row.id, kind: row.kind, title: row.title ?? '', excerpt: row.excerpt, pinned: Boolean(row.top),
                draft: Boolean(row.draft), tags: JSON.parse(row.tags) as string[],
                day: shanghaiDay(row.created_at * 1000), updatedAt: row.updated_at,
            })), next: results.length > 30 ? `${last.top}:${last[order]}:${last.id}` : null };
        }, { query: t.Object({
            view: t.Optional(t.Union([kind,t.Literal('all'),t.Literal('draft')])),
            day: t.Optional(date), tag: t.Optional(t.String({maxLength:64})), q: t.Optional(t.String({maxLength:120})),
            after: t.Optional(t.String({pattern:'^-?\\d{1,15}:-?\\d{1,15}:[1-9]\\d{0,14}$'})),
        }) })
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
            if (!tags || (body.day && created === undefined) || !body.content.trim()) { set.status = 400; return; }
            const title = body.title.trim() || '未命名笔记';
            const operation = { ownerId: uid, clientKey: body.clientKey,
                requestHash: await postRequestHash({ ...body, tags, title, scope:'private-notes-v1' }) };
            try {
                const previous = await findPostCreate(raw, operation);
                if (previous) return previous;
                const ids = await prepareTagIds(db, uid, body.kind, tags);
                const insert = db.insert(feeds).values({ uid, kind: body.kind, title, content: body.content,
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
            if (!tags || (body.day && created === undefined) || !body.content.trim()) { set.status = 400; return; }
            const old = positiveId.test(params.id) && await readNote(raw, uid, Number(params.id));
            if (!old) { set.status = 404; return; }
            if (body.revision !== await noteRevision(old)) { set.status = 409; return; }
            const ids = await prepareTagIds(db, uid, body.kind, tags);
            const saved = await updateNote(raw, uid, old, { kind: body.kind, title: body.title.trim() || '未命名笔记',
                content: body.content, draft: Number(body.draft), top: Number(body.pinned),
                created: body.day === shanghaiDay(old.created_at * 1000) ? old.created_at : created ?? old.created_at,
            }, ids);
            if (!saved) { set.status = 409; return; }
            return { saved: true };
        }, { body: t.Object({ ...payload, revision: t.String({pattern:'^[0-9a-f]{64}$'}) }) })
    );
}
