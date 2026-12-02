/** Isolated policy persistence; no production startup or recovery path calls activation. */
export const SESSION_POLICY_KEY = 'auth:session-version-policy:v1';
export const LEGACY_SESSION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type SessionPolicy = Readonly<{ version: 1; activatedAt: number; legacyExpiresAt: number }>;
export type SessionPolicyRead =
    | { state: 'active'; policy: SessionPolicy }
    | { state: 'inactive' | 'invalid' | 'unavailable' };
export type SessionPolicyActivation = SessionPolicyRead | { state: 'unknown' };
type PolicyStore = {
    prepare(sql: string): { bind(...values: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<unknown> } };
};

function validActivation(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value)
        && value >= 0 && value <= Number.MAX_SAFE_INTEGER - LEGACY_SESSION_WINDOW_MS;
}

function parsePolicy(value: unknown): SessionPolicy | undefined {
    if (typeof value !== 'string' || value.length > 256) return;
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { return; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const fields = ['version', 'activatedAt', 'legacyExpiresAt'];
    if (Object.keys(parsed).length !== fields.length || !fields.every(key => Object.prototype.hasOwnProperty.call(parsed, key))) return;
    const policy = parsed as Record<string, unknown>;
    if (policy.version !== 1 || !validActivation(policy.activatedAt)
        || policy.legacyExpiresAt !== policy.activatedAt + LEGACY_SESSION_WINDOW_MS) return;
    return { version: 1, activatedAt: policy.activatedAt, legacyExpiresAt: policy.legacyExpiresAt as number };
}

/** Reads never create or repair a record; missing is not proof of no prior activation. */
export async function readSessionPolicy(db: PolicyStore): Promise<SessionPolicyRead> {
    let row: { value: unknown } | null;
    try { row = await db.prepare('SELECT value FROM info WHERE key=?').bind(SESSION_POLICY_KEY).first<{ value: unknown }>(); }
    catch { return { state: 'unavailable' }; }
    if (!row) return { state: 'inactive' };
    const policy = parsePolicy(row.value);
    return policy ? { state: 'active', policy } : { state: 'invalid' };
}

/** Explicit first activation only; an existing record always wins, including invalid records. */
export async function activateSessionPolicy(db: PolicyStore, activatedAt: number): Promise<SessionPolicyActivation> {
    if (!validActivation(activatedAt)) return { state: 'invalid' };
    const policy: SessionPolicy = { version: 1, activatedAt, legacyExpiresAt: activatedAt + LEGACY_SESSION_WINDOW_MS };
    try {
        const result = await db.prepare('INSERT INTO info(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING')
            .bind(SESSION_POLICY_KEY, JSON.stringify(policy)).run();
        if (result && typeof result === 'object' && 'success' in result && result.success === false) return { state: 'unknown' };
    } catch { return { state: 'unknown' }; }
    return readSessionPolicy(db);
}
