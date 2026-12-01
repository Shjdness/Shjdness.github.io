import 'reflect-metadata';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/d1';
import { SignJWT } from 'jose';
import { expect, it } from 'vitest';
import * as schema from '../db/schema';
import { runRequestContext } from '../utils/di';
import { LifeService } from './life';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

function fixture() {
    const sqlite = new DatabaseSync(':memory:');
    const folder = new URL('../../sql/', import.meta.url);
    for (const file of readdirSync(folder).filter(name => name.endsWith('.sql')).sort()) {
        sqlite.exec(readFileSync(new URL(file, folder), 'utf8'));
        if (file === '0002.sql') sqlite.exec('ALTER TABLE feeds ADD COLUMN top INTEGER DEFAULT 0');
    }
    sqlite.exec(`INSERT INTO users(id,username,openid,permission) VALUES
        (1,'fixture-owner','fixture-owner',1),(2,'fixture-trusted','fixture-trusted',2),
        (3,'fixture-empty','fixture-empty',2),(4,'fixture-member','fixture-member',0);
        INSERT INTO rss_subscriptions(id,owner_id,feed_url) VALUES
        (1,1,'https://owner.invalid/feed'),(2,2,'https://trusted.invalid/feed');`);
    const insert = sqlite.prepare('INSERT INTO rss_items(id,subscription_id,owner_id,external_id,title,url,summary,published_at,read) VALUES(?,?,?,?,?,?,?,?,?)');
    const epoch = Date.parse('2026-10-30T00:00:00Z') / 1000;
    for (let id = 1; id <= 160; id++) {
        insert.run(id, 1, 1, String(id), `fixture ${id}`, `https://owner.invalid/${id}`, 'unused large summary '.repeat(400), epoch + id, id % 2);
    }
    for (let id = 1001; id <= 1010; id++) {
        insert.run(id, 2, 2, String(id), `other ${id}`, `https://trusted.invalid/${id}`, 'other account summary', epoch + id, 0);
    }
    const reads: Array<{ sql: string; values: unknown[]; rows: Record<string, unknown>[] }> = [];
    const prepare = (sql: string) => {
        let values: unknown[] = [];
        const execute = () => {
            const rows = sqlite.prepare(sql).all(...values);
            reads.push({ sql, values: [...values], rows });
            return rows;
        };
        return {
            bind(...args: unknown[]) { values = args; return this; },
            async all() { return { success: true, results: execute(), meta: {} }; },
            async raw() { return execute().map((row: Record<string, unknown>) => Object.values(row)); },
            async first() { return execute()[0] ?? null; },
        };
    };
    const env = {
        DB: { prepare }, JWT_SECRET: 'fixture-overview-signing-secret-at-least-32-characters',
        RIN_GITHUB_CLIENT_ID: 'fixture', RIN_GITHUB_CLIENT_SECRET: 'fixture',
    } as any;
    const db = drizzle(env.DB, { schema });
    const service = runRequestContext(env, db, () => LifeService());
    const query = new URLSearchParams({
        day: '2026-10-30', dayStart: '2026-10-29T16:00:00Z', dayEnd: '2026-10-30T16:00:00Z',
        weekStart: '2026-10-26', weekEnd: '2026-11-01',
    });
    const get = async (id?: number) => {
        const headers: Record<string, string> = {};
        if (id) headers.Authorization = 'Bearer ' + await new SignJWT({ id }).setProtectedHeader({ alg: 'HS256' })
            .setExpirationTime('1h').sign(new TextEncoder().encode(env.JWT_SECRET));
        return runRequestContext(env, db, () => service.handle(new Request(`http://localhost/life/overview?${query}`, { headers })));
    };
    return { sqlite, reads, get, epoch };
}

it('reads only four RSS summaries through the existing index while preserving the full unread count', async () => {
    const f = fixture();
    try {
        const response = await f.get(1);
        expect(response.status, await response.clone().text()).toBe(200);
        const body = await response.json() as any;
        expect(body.recentRss.map((item: any) => item.id)).toEqual([160, 159, 158, 157]);
        expect(body.summary.unread).toBe(80);
        expect(body.recentRss[0]).toEqual({ id: 160, title: 'fixture 160', url: 'https://owner.invalid/160', publishedAt: new Date((f.epoch + 160) * 1000).toISOString(), read: 0 });
        const rssReads = f.reads.filter(read => /from "rss_items"/i.test(read.sql));
        expect(rssReads).toHaveLength(2);
        const recent = rssReads.find(read => /order by/i.test(read.sql))!;
        expect(recent.rows).toHaveLength(4);
        expect(Object.keys(recent.rows[0])).toEqual(['id', 'title', 'url', 'published_at', 'read']);
        const plan = f.sqlite.prepare('EXPLAIN QUERY PLAN ' + recent.sql).all(...recent.values).map((row: any) => row.detail).join('\n');
        expect(plan).toContain('rss_items_owner_published');
        expect(plan).not.toContain('TEMP B-TREE');
    } finally { f.sqlite.close(); }
});

it('keeps summaries and counts account-scoped, including empty and short lists', async () => {
    const f = fixture();
    try {
        const other = await (await f.get(2)).json() as any;
        expect(other.recentRss.map((item: any) => item.id)).toEqual([1010, 1009, 1008, 1007]);
        expect(other.summary.unread).toBe(10);
        const empty = await (await f.get(3)).json() as any;
        expect(empty.recentRss).toEqual([]);
        expect(empty.summary.unread).toBe(0);
        f.sqlite.exec('DELETE FROM rss_items WHERE owner_id=1 AND id<159');
        const short = await (await f.get(1)).json() as any;
        expect(short.recentRss.map((item: any) => item.id)).toEqual([160, 159]);
        expect(short.summary.unread).toBe(1);
    } finally { f.sqlite.close(); }
});

it('rejects anonymous and unprivileged reads before querying RSS data', async () => {
    const f = fixture();
    try {
        for (const id of [undefined, 4]) expect((await f.get(id)).status).toBe(403);
        expect(f.reads.filter(read => /rss_items/i.test(read.sql))).toEqual([]);
    } finally { f.sqlite.close(); }
});
