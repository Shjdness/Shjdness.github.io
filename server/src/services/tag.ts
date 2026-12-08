import { and, asc, eq, sql } from "drizzle-orm";
import Elysia, { t } from "elysia";
import type { DB } from "../_worker";
import { feedHashtags, hashtags, writingTagOptions } from "../db/schema";
import { getDB, getEnv } from "../utils/di";
import { PublicCache } from "../utils/cache";
import { setup } from "../setup";

const scopeType=t.Union([t.Literal("blog"),t.Literal("diary"),t.Literal("memo")]);
const scopedFeed="n.uid=? AND (n.kind=? OR (?='blog' AND n.kind IN ('article','essay')))";
const usingTag=`SELECT DISTINCT n.id FROM feeds n JOIN feed_hashtags b ON b.feed_id=n.id
  JOIN hashtags h ON h.id=b.hashtag_id WHERE ${scopedFeed} AND h.name=?`;

export function TagService() {
  const db: DB = getDB();
  const raw=getEnv().DB;
  return new Elysia({ aot: false }).use(setup()).group("/tag", (group) =>
    group
      .get("/options", async ({ uid, writer, admin, query, set }) => {
        if (!uid || (!writer && !admin)) { set.status = 403; return "Permission denied"; }
        return db.select({ name: writingTagOptions.name }).from(writingTagOptions)
          .where(and(eq(writingTagOptions.ownerId, uid), eq(writingTagOptions.scope, query.scope)))
          .orderBy(asc(writingTagOptions.name));
      }, { query: t.Object({ scope: scopeType }) })
      .post("/options", async ({ uid, writer, admin, body, set }) => {
        if (!uid || (!writer && !admin)) { set.status = 403; return "Permission denied"; }
        const name = normalizeTagName(body.name);
        if (!name) { set.status = 400; return "Invalid tag name"; }
        await db.insert(writingTagOptions).values({ ownerId: uid, scope: body.scope, name }).onConflictDoNothing();
        return { name };
      }, { body: t.Object({ scope: scopeType, name: t.String({maxLength:64}) }) })
      .get("/options/usage",async({uid,writer,admin,query,set})=>{
        if(!uid||(!writer&&!admin)){set.status=403;return;}
        const name=normalizeTagName(query.name);
        if(!name){set.status=400;return;}
        const count=await raw.prepare(`SELECT COUNT(*) AS count FROM (${usingTag})`).bind(uid,query.scope,query.scope,name).first<number>('count');
        return {count:count??0};
      },{query:t.Object({scope:scopeType,name:t.String({maxLength:64})})})
      .post("/options/change",async({uid,writer,admin,body,set})=>{
        if(!uid||(!writer&&!admin)){set.status=403;return;}
        const from=normalizeTagName(body.from),to=body.to===undefined?undefined:normalizeTagName(body.to);
        if(!from||to===null||from===to){set.status=400;return;}
        const key='tag-edit:'+crypto.randomUUID();
        const gate='EXISTS(SELECT 1 FROM info WHERE key=?)';
        const bindings=[uid,body.scope,body.scope,from];
        const jobs=[raw.prepare(`INSERT INTO info(key,value) SELECT ?,'1' WHERE (SELECT COUNT(*) FROM (${usingTag}))=?
          AND EXISTS(SELECT 1 FROM writing_tag_options WHERE owner_id=? AND scope=? AND name=?) RETURNING key`)
          .bind(key,...bindings,body.count,uid,body.scope,from)];
        if(to) jobs.push(
          raw.prepare(`INSERT INTO hashtags(name) SELECT ? WHERE ${gate} AND NOT EXISTS(SELECT 1 FROM hashtags WHERE name=?)`).bind(to,key,to),
          raw.prepare(`INSERT OR IGNORE INTO writing_tag_options(owner_id,scope,name) SELECT ?,?,? WHERE ${gate}`).bind(uid,body.scope,to,key),
          raw.prepare(`INSERT INTO feed_hashtags(feed_id,hashtag_id)
            SELECT affected.id,dest.id FROM (${usingTag}) affected CROSS JOIN
            (SELECT MIN(id) AS id FROM hashtags WHERE name=?) dest
            WHERE ${gate} AND NOT EXISTS (SELECT 1 FROM feed_hashtags b JOIN hashtags h ON h.id=b.hashtag_id
              WHERE b.feed_id=affected.id AND h.name=?)`).bind(...bindings,to,key,to),
        );
        jobs.push(
          raw.prepare(`DELETE FROM feed_hashtags WHERE hashtag_id IN(SELECT id FROM hashtags WHERE name=?)
            AND feed_id IN(SELECT n.id FROM feeds n WHERE ${scopedFeed}) AND ${gate}`).bind(from,uid,body.scope,body.scope,key),
          raw.prepare(`DELETE FROM writing_tag_options WHERE owner_id=? AND scope=? AND name=? AND ${gate}`).bind(uid,body.scope,from,key),
          raw.prepare('DELETE FROM info WHERE key=?').bind(key),
        );
        const [ack]=await raw.batch(jobs);
        if(!ack.results.length){set.status=409;return;}
        if(body.scope==='blog')await PublicCache().deletePrefix('feeds_');
        return {changed:true};
      },{body:t.Object({scope:scopeType,from:t.String({maxLength:64}),to:t.Optional(t.String({maxLength:64})),count:t.Integer({minimum:0})})})
      .get(
        "/",
        async ({ admin, writer, uid, query }) => {
          const kind = query.kind || "article";
          if ((kind === 'diary' || kind === 'memo') && (!uid || (!writer && !admin))) return [];
          const tag_list = await db.query.hashtags.findMany({
            with: {
              feeds: {
                with: {
                  feed: {
                    columns: {
                      uid: true,
                      draft: true,
                      listed: true,
                      kind: true,
                    },
                  },
                },
              },
            },
          });
          return tag_list.map((tag) => {
            return {
              ...tag,
              feeds: tag.feeds.filter(({ feed }) => {
                if (kind === "article" ? !["article", "essay"].includes(feed.kind) : feed.kind !== kind) return false;
                if (uid && (admin || writer)) return feed.uid === uid;
                return feed.draft === 0 && feed.listed === 1;
              }).length,
            };
          }).filter(tag => tag.feeds > 0);
        },
        {
          query: t.Object({
            kind: t.Optional(
              t.Union([t.Literal("article"), t.Literal("essay"), t.Literal("diary"), t.Literal("memo")]),
            ),
          }),
        },
      )
      .delete("/:name", ({ set }) => { set.status = 409; return "Edit the related posts to remove this tag"; }),
  );
}

export function normalizeTagName(value: string): string | null {
  const name = value.trim().replace(/^#/, '').trim();
  return name && name.length <= 64 && !/[#\u0000-\u001f\u007f]/.test(name) ? name : null;
}

export function normalizeTagNames(tags: string[]): string[] | null {
  const names = tags.map(normalizeTagName);
  if (names.includes(null) || names.length > 20) return null;
  return [...new Set(names as string[])];
}

/** Vocabulary can be prepared independently; post contents and their bindings
 * must be committed together by the caller's D1 batch transaction. */
export async function prepareTagBinding(db: DB, feedId: number, ownerId: number, kind: string, tags: string[]) {
  const tagIds=await prepareTagIds(db, ownerId, kind, tags);
  return [
    db.delete(feedHashtags).where(eq(feedHashtags.feedId, feedId)),
    ...tagIds.map(hashtagId => db.insert(feedHashtags).values({ feedId, hashtagId })),
  ] as const;
}

export async function prepareTagIds(db: DB, ownerId: number, kind: string, tags: string[]) {
  const scope = kind === 'diary' || kind === 'memo' ? kind : 'blog';
  const names = normalizeTagNames(tags);
  if (!names) throw new Error('Invalid tags');
  for (const name of names) {
    await db.insert(writingTagOptions).values({ ownerId, scope, name }).onConflictDoNothing();
  }
  const tagIds: number[] = [];
  for (const name of names) tagIds.push(await getTagIdOrCreate(db, name));
  return tagIds;
}

async function getTagByName(db: DB, name: string) {
  return await db.query.hashtags.findFirst({ where: eq(hashtags.name, name) });
}

async function getTagIdOrCreate(db: DB, name: string) {
  const tag = await getTagByName(db, name);
  if (tag) {
    return tag.id;
  }
  // The legacy table has no unique name constraint. A single conditional INSERT
  // prevents two requests that both observed absence from creating two rows.
  // Keep existing duplicates intact; only the creation race is addressed here.
  const inserted=await db.get<{id:number}>(sql`INSERT INTO hashtags(name)
    SELECT ${name} WHERE NOT EXISTS(SELECT 1 FROM hashtags WHERE name=${name}) RETURNING id`);
  if(inserted)return inserted.id;
  const raced=await getTagByName(db,name);
  if(raced)return raced.id;
  throw new Error('Tag creation was not acknowledged');
}
