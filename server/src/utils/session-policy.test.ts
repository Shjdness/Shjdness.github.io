import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { activateSessionPolicy, readSessionPolicy, SESSION_POLICY_KEY } from './session-policy';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const week = 7 * 24 * 60 * 60 * 1000;
const activationTime = 1_800_000_000_000;
const policyAt = (activatedAt: number) => ({ version: 1, activatedAt, legacyExpiresAt: activatedAt + week });

function fixture() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('CREATE TABLE info(key TEXT PRIMARY KEY NOT NULL,value TEXT NOT NULL)');
    let failure: 'read' | 'write-before' | 'write-after' | undefined;
    let changedRows = 0;
    const events: Array<'read' | 'write'> = [];
    const db = {
        prepare(sql: string) {
            let values: unknown[] = [];
            const isRead = /^\s*SELECT\b/i.test(sql);
            const execute = (method: 'first' | 'all' | 'run') => {
                events.push(isRead ? 'read' : 'write');
                if (isRead && failure === 'read') throw new Error('fixture read unavailable');
                if (!isRead && failure === 'write-before') throw new Error('fixture write failed before commit');
                const statement = sqlite.prepare(sql);
                let result: unknown;
                if (method === 'first') result = statement.get(...values) ?? null;
                else if (method === 'all') result = statement.all(...values);
                else result = statement.run(...values);
                const changes = isRead ? 0 : Number(sqlite.prepare('SELECT changes() AS n').get()?.n ?? 0);
                changedRows += changes;
                if (!isRead && failure === 'write-after') throw new Error('fixture response lost after commit');
                return { result, changes };
            };
            return {
                bind(...args: unknown[]) { values = args; return this; },
                async first<T>(): Promise<T | null> { return execute('first').result as T | null; },
                async all<T>() {
                    const { result, changes } = execute('all');
                    return { success: true, results: result as T[], meta: { changes } };
                },
                async run() {
                    const { changes } = execute('run');
                    return { success: true, results: [], meta: { changes } };
                },
            };
        },
    };
    return {
        sqlite, db, events,
        changes: () => changedRows,
        fail: (value?: typeof failure) => { failure = value; },
        setRaw: (value: string) => sqlite.prepare('INSERT OR REPLACE INTO info(key,value) VALUES(?,?)').run(SESSION_POLICY_KEY, value),
        raw: () => sqlite.prepare('SELECT value FROM info WHERE key=?').get(SESSION_POLICY_KEY)?.value,
    };
}

it('persists one fixed policy across five competing activations and never extends it on later initialization', async () => {
    const f = fixture();
    try {
        expect(SESSION_POLICY_KEY).toBe('auth:session-version-policy:v1');
        f.sqlite.prepare('INSERT INTO info(key,value) VALUES(?,?)').run('unrelated-setting', 'preserve');
        const results = await Promise.all(Array.from({ length: 5 }, (_, index) => activateSessionPolicy(f.db, activationTime + index * 1000)));
        expect(results.every(result => result.state === 'active')).toBe(true);
        const stored = JSON.parse(f.raw() as string);
        expect(results).toEqual(Array.from({ length: 5 }, () => ({ state: 'active', policy: stored })));
        expect(stored).toEqual(policyAt(stored.activatedAt));
        expect(stored.activatedAt).toBeGreaterThanOrEqual(activationTime);
        expect(stored.activatedAt).toBeLessThanOrEqual(activationTime + 4000);
        expect(f.changes()).toBe(1);
        expect(await activateSessionPolicy(f.db, activationTime + 30 * week)).toEqual({ state: 'active', policy: stored });
        expect(f.changes()).toBe(1);
        expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM info WHERE key=?').get(SESSION_POLICY_KEY)?.n).toBe(1);
        expect(f.sqlite.prepare('SELECT value FROM info WHERE key=?').get('unrelated-setting')?.value).toBe('preserve');
    } finally { f.sqlite.close(); }
});

it('reads absent and active policies without any writes or sliding the persisted deadline', async () => {
    const f = fixture();
    try {
        expect(await readSessionPolicy(f.db)).toEqual({ state: 'inactive' });
        f.setRaw(JSON.stringify(policyAt(activationTime)));
        for (let index = 0; index < 3; index++) {
            expect(await readSessionPolicy(f.db)).toEqual({ state: 'active', policy: policyAt(activationTime) });
        }
        expect(f.events).toEqual(['read', 'read', 'read', 'read']);
        expect(f.changes()).toBe(0);
        expect(f.raw()).toBe(JSON.stringify(policyAt(activationTime)));
    } finally { f.sqlite.close(); }
});

it('fails closed on damaged, unexpected, oversized, or inexact records and never replaces them during activation', async () => {
    const f = fixture();
    try {
        const valid = policyAt(activationTime);
        const badValues = [
            '', '{', 'null', '[]', 'true', '1', '"policy"',
            JSON.stringify({ ...valid, version: 2 }),
            JSON.stringify({ activatedAt: activationTime, legacyExpiresAt: activationTime + week }),
            JSON.stringify({ ...valid, extra: true }),
            JSON.stringify({ ...valid, activatedAt: String(activationTime) }),
            JSON.stringify({ ...valid, activatedAt: -1, legacyExpiresAt: week - 1 }),
            JSON.stringify({ ...valid, activatedAt: 0.5, legacyExpiresAt: week + 0.5 }),
            JSON.stringify({ ...valid, activatedAt: Number.MAX_SAFE_INTEGER + 1 }),
            JSON.stringify({ ...valid, legacyExpiresAt: activationTime + week - 1 }),
            JSON.stringify({ ...valid, legacyExpiresAt: activationTime + week + 1 }),
            JSON.stringify({ ...valid, legacyExpiresAt: Number.MAX_SAFE_INTEGER + 1 }),
            ' '.repeat(10_000) + JSON.stringify(valid),
        ];
        for (const raw of badValues) {
            f.setRaw(raw);
            expect(await readSessionPolicy(f.db), raw.slice(0, 120)).toEqual({ state: 'invalid' });
            expect(await activateSessionPolicy(f.db, activationTime + week), raw.slice(0, 120)).toEqual({ state: 'invalid' });
            expect(f.raw()).toBe(raw);
        }
        expect(f.changes()).toBe(0);
    } finally { f.sqlite.close(); }
});

it('rejects invalid activation timestamps without writing and admits exact safe-integer boundaries', async () => {
    const f = fixture();
    try {
        for (const activatedAt of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - week + 1, '1', null, undefined]) {
            expect(await activateSessionPolicy(f.db, activatedAt as number)).toEqual({ state: 'invalid' });
        }
        expect(f.events.filter(event => event === 'write')).toHaveLength(0);
        expect(f.raw()).toBeUndefined();
        expect(await activateSessionPolicy(f.db, 0)).toEqual({ state: 'active', policy: policyAt(0) });
    } finally { f.sqlite.close(); }
    const boundary = fixture();
    try {
        expect(await activateSessionPolicy(boundary.db, Number.MAX_SAFE_INTEGER - week))
            .toEqual({ state: 'active', policy: policyAt(Number.MAX_SAFE_INTEGER - week) });
        expect(JSON.parse(boundary.raw() as string).legacyExpiresAt).toBe(Number.MAX_SAFE_INTEGER);
    } finally { boundary.sqlite.close(); }
});

it('returns unavailable for reads that fail, with no mutation or implicit initialization', async () => {
    const f = fixture();
    try {
        f.fail('read');
        expect(await readSessionPolicy(f.db)).toEqual({ state: 'unavailable' });
        expect(f.events).toEqual(['read']);
        expect(f.raw()).toBeUndefined();
        expect(f.changes()).toBe(0);
    } finally { f.sqlite.close(); }
});

it('leaves a pre-commit write failure unknown and performs no readback or automatic retry', async () => {
    const f = fixture();
    try {
        f.fail('write-before');
        expect(await activateSessionPolicy(f.db, activationTime)).toEqual({ state: 'unknown' });
        expect(f.events.filter(event => event === 'write')).toHaveLength(1);
        expect(f.events.at(-1)).toBe('write');
        expect(f.changes()).toBe(0);
        expect(f.raw()).toBeUndefined();
        f.fail();
        expect(await readSessionPolicy(f.db)).toEqual({ state: 'inactive' });
    } finally { f.sqlite.close(); }
});

it('preserves the committed fixed deadline after response loss without retrying or overwriting it', async () => {
    const f = fixture();
    try {
        f.fail('write-after');
        expect(await activateSessionPolicy(f.db, activationTime)).toEqual({ state: 'unknown' });
        expect(f.events.filter(event => event === 'write')).toHaveLength(1);
        expect(f.events.at(-1)).toBe('write');
        expect(f.changes()).toBe(1);
        expect(JSON.parse(f.raw() as string)).toEqual(policyAt(activationTime));
        f.fail();
        expect(await readSessionPolicy(f.db)).toEqual({ state: 'active', policy: policyAt(activationTime) });
        expect(await activateSessionPolicy(f.db, activationTime + week)).toEqual({ state: 'active', policy: policyAt(activationTime) });
        expect(f.changes()).toBe(1);
    } finally { f.sqlite.close(); }
});

it('treats an explicit unsuccessful write result as unknown without reading back or retrying', async () => {
    const f = fixture();
    const db = {
        prepare(sql: string) {
            const statement = f.db.prepare(sql);
            return {
                bind(...values: unknown[]) {
                    const bound = statement.bind(...values);
                    return {
                        first: <T>() => bound.first<T>(),
                        async run() {
                            await bound.run();
                            return { success: false };
                        },
                    };
                },
            };
        },
    };
    try {
        expect(await activateSessionPolicy(db, activationTime)).toEqual({ state: 'unknown' });
        expect(f.events).toEqual(['write']);
        expect(f.changes()).toBe(1);
        expect(await readSessionPolicy(f.db)).toEqual({ state: 'active', policy: policyAt(activationTime) });
        expect(f.changes()).toBe(1);
    } finally { f.sqlite.close(); }
});
