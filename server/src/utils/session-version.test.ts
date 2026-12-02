import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { acceptsSessionVersion, revokeAccountSessions } from './session-version';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const before = { now: 999, expiresAt: 1000 };

it('requires a matching valid version and never falls back for malformed version claims', () => {
    for (const version of [0, 1, Number.MAX_SAFE_INTEGER]) {
        expect(acceptsSessionVersion({ sv: version }, version, { now: 2000, expiresAt: 1000 })).toBe(true);
        expect(acceptsSessionVersion({ sv: version }, version === 0 ? 1 : 0, before)).toBe(false);
    }
    for (const sv of [undefined, null, '', '0', false, [], {}, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        expect(acceptsSessionVersion({ sv }, 0, before)).toBe(false);
    }
    for (const stored of [undefined, null, '', '0', false, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        expect(acceptsSessionVersion({ sv: 0 }, stored, before)).toBe(false);
        expect(acceptsSessionVersion({}, stored, before)).toBe(false);
    }
    for (const claims of [undefined, null, false, 'token', []]) expect(acceptsSessionVersion(claims, 0, before)).toBe(false);
});

it('accepts missing versions only at version zero before an explicit fixed deadline', () => {
    expect(acceptsSessionVersion({}, 0, before)).toBe(true);
    expect(acceptsSessionVersion({}, 1, before)).toBe(false);
    for (const now of [1000, 1001, NaN, Infinity, -1, 0.5]) {
        expect(acceptsSessionVersion({}, 0, { now, expiresAt: 1000 })).toBe(false);
    }
    for (const expiresAt of [0, -1, NaN, Infinity, 999.5]) {
        expect(acceptsSessionVersion({}, 0, { now: 999, expiresAt })).toBe(false);
    }
});

function fixture() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,openid TEXT NOT NULL,session_version INTEGER NOT NULL DEFAULT 0);
        INSERT INTO users(id,openid,session_version) VALUES(1,'42.0',0),(2,'43',7);`);
    let calls = 0;
    let failure: 'before' | 'after' | undefined;
    const db = {
        prepare(sql: string) {
            let values: unknown[] = [];
            return {
                bind(...args: unknown[]) { values = args; return this; },
                async first<T>(): Promise<T | null> {
                    calls++;
                    if (failure === 'before') throw new Error('fixture database unavailable');
                    const row = sqlite.prepare(sql).get(...values) ?? null;
                    if (failure === 'after') throw new Error('fixture response lost after commit');
                    return row as T | null;
                },
            };
        },
    };
    const version = (uid = 1) => sqlite.prepare('SELECT session_version AS version FROM users WHERE id=?').get(uid)?.version;
    return { sqlite, db, version, calls: () => calls, fail: (value?: typeof failure) => { failure = value; } };
}

it('uses one atomic identity-bound update, with one winner across concurrent and duplicate requests', async () => {
    const f = fixture();
    try {
        const expected = { uid: 1, openid: '42.0', version: 0 };
        const results = await Promise.all(Array.from({ length: 5 }, () => revokeAccountSessions(f.db, expected)));
        expect(results.filter(result => result.state === 'revoked')).toEqual([{ state: 'revoked', version: 1 }]);
        expect(results.filter(result => result.state === 'conflict')).toHaveLength(4);
        expect(f.version()).toBe(1);
        expect(f.version(2)).toBe(7);
        expect(await revokeAccountSessions(f.db, expected)).toEqual({ state: 'conflict' });
        expect(f.calls()).toBe(6);
        expect(acceptsSessionVersion({}, f.version(), before)).toBe(false);
        expect(acceptsSessionVersion({ sv: 0 }, f.version(), before)).toBe(false);
        expect(acceptsSessionVersion({ sv: 1 }, f.version(), before)).toBe(true);
    } finally { f.sqlite.close(); }
});

it('does not revoke a reused or renamed identity, a different version, or a missing account', async () => {
    const f = fixture();
    try {
        f.sqlite.exec("UPDATE users SET openid='999' WHERE id=1");
        for (const expected of [
            { uid: 1, openid: '42.0', version: 0 },
            { uid: 1, openid: '999', version: 1 },
            { uid: 3, openid: '42.0', version: 0 },
        ]) expect(await revokeAccountSessions(f.db, expected)).toEqual({ state: 'conflict' });
        expect(f.version()).toBe(0);
        expect(f.version(2)).toBe(7);
    } finally { f.sqlite.close(); }
});

it('keeps post-commit response loss unknown without retrying or reverting the high-water version', async () => {
    const f = fixture();
    try {
        const expected = { uid: 1, openid: '42.0', version: 0 };
        f.fail('after');
        expect(await revokeAccountSessions(f.db, expected)).toEqual({ state: 'unknown' });
        expect(f.calls()).toBe(1);
        expect(f.version()).toBe(1);
        expect(acceptsSessionVersion({ sv: 0 }, f.version(), before)).toBe(false);
        f.fail();
        expect(await revokeAccountSessions(f.db, expected)).toEqual({ state: 'conflict' });
        expect(f.version()).toBe(1);
    } finally { f.sqlite.close(); }
});

it('does not assume a failed request committed and does not retry before-commit failures', async () => {
    const f = fixture();
    try {
        f.fail('before');
        expect(await revokeAccountSessions(f.db, { uid: 1, openid: '42.0', version: 0 })).toEqual({ state: 'unknown' });
        expect(f.calls()).toBe(1);
        expect(f.version()).toBe(0);
    } finally { f.sqlite.close(); }
});

it('rejects invalid inputs before storage and increments to the final safe version without overflowing', async () => {
    const f = fixture();
    try {
        for (const expected of [
            { uid: 0, openid: '42.0', version: 0 }, { uid: 1.5, openid: '42.0', version: 0 },
            { uid: 1, openid: '', version: 0 }, { uid: 1, openid: '42.0', version: -1 },
            { uid: 1, openid: '42.0', version: 0.5 }, { uid: 1, openid: '42.0', version: Number.MAX_SAFE_INTEGER },
        ]) await expect(revokeAccountSessions(f.db, expected)).rejects.toThrow('Invalid account session version');
        expect(f.calls()).toBe(0);
        f.sqlite.prepare('UPDATE users SET session_version=? WHERE id=1').run(Number.MAX_SAFE_INTEGER - 1);
        expect(await revokeAccountSessions(f.db, { uid: 1, openid: '42.0', version: Number.MAX_SAFE_INTEGER - 1 }))
            .toEqual({ state: 'revoked', version: Number.MAX_SAFE_INTEGER });
        expect(f.version()).toBe(Number.MAX_SAFE_INTEGER);
        await expect(revokeAccountSessions(f.db, { uid: 1, openid: '42.0', version: Number.MAX_SAFE_INTEGER }))
            .rejects.toThrow('Invalid account session version');
        expect(f.calls()).toBe(1);
    } finally { f.sqlite.close(); }
});
