/** Isolated core; production authentication, issuance and schema are not connected yet. */
export function validSessionVersion(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The caller must supply verified JWT claims and a persisted, fixed legacy deadline. */
export function acceptsSessionVersion(
    claims: unknown,
    storedVersion: unknown,
    legacy: { now: number; expiresAt: number },
): boolean {
    if (!claims || typeof claims !== 'object' || Array.isArray(claims) || !validSessionVersion(storedVersion)) return false;
    if (Object.prototype.hasOwnProperty.call(claims, 'sv')) {
        const version = (claims as Record<string, unknown>).sv;
        return validSessionVersion(version) && version === storedVersion;
    }
    return storedVersion === 0
        && Number.isSafeInteger(legacy.now) && legacy.now >= 0
        && Number.isSafeInteger(legacy.expiresAt) && legacy.expiresAt > 0
        && legacy.now < legacy.expiresAt;
}

type SessionVersionStore = {
    prepare(sql: string): { bind(...values: unknown[]): { first<T>(): Promise<T | null> } };
};
type ExpectedAccount = { uid: number; openid: string; version: number };
export type SessionRevocationResult =
    | { state: 'revoked'; version: number }
    | { state: 'conflict' }
    | { state: 'unknown' };

/** Invalidates all older versions for this account; never retries an uncertain write. */
export async function revokeAccountSessions(db: SessionVersionStore, expected: ExpectedAccount): Promise<SessionRevocationResult> {
    if (!Number.isSafeInteger(expected.uid) || expected.uid < 1
        || typeof expected.openid !== 'string' || !expected.openid.length
        || !validSessionVersion(expected.version) || expected.version === Number.MAX_SAFE_INTEGER) {
        throw new Error('Invalid account session version');
    }
    try {
        const row = await db.prepare(`UPDATE users SET session_version=session_version+1
            WHERE id=? AND openid=? AND session_version=? RETURNING session_version AS version`)
            .bind(expected.uid, expected.openid, expected.version).first<{ version: number }>();
        if (!row) return { state: 'conflict' };
        if (!validSessionVersion(row.version) || row.version !== expected.version + 1) return { state: 'unknown' };
        return { state: 'revoked', version: row.version };
    } catch {
        return { state: 'unknown' };
    }
}
