import 'reflect-metadata';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/d1';
import { decodeJwt, jwtVerify, SignJWT } from 'jose';
import { afterEach, expect, it, vi } from 'vitest';
import * as schema from '../db/schema';
import { runRequestContext } from '../utils/di';
import { UserService } from './user';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const githubId = 121328491;
const subjectFor = (ownerId: number) => createHash('sha256').update(`github-user:v1:${ownerId}:${githubId}`).digest('hex');
const sevenDays = 7 * 24 * 60 * 60;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  const folder = new URL('../../sql/', import.meta.url);
  for (const file of readdirSync(folder).filter(name => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, folder), 'utf8'));
    if (file === '0002.sql') sqlite.exec('ALTER TABLE feeds ADD COLUMN top INTEGER DEFAULT 0');
  }
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const rows = () => sqlite.prepare(sql).all(...args);
    return {
      bind(...values: unknown[]) { args = values; return this; },
      async all() { return { success: true, results: rows(), meta: {} }; },
      async raw() { return rows().map((row: Record<string, unknown>) => Object.values(row)); },
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async run() {
        const result = sqlite.prepare(sql).run(...args);
        return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
      },
    };
  };
  const batch=async(statements:ReturnType<typeof prepare>[])=>{
    sqlite.exec('BEGIN');
    try {
      const result=[];
      for(const statement of statements)result.push(await statement.all());
      sqlite.exec('COMMIT');
      return result;
    }catch(error){sqlite.exec('ROLLBACK');throw error;}
  };
  const raw = { prepare,batch } as any;
  const db = drizzle(raw, { schema });
  const env = {
    DB: raw,
    JWT_SECRET: 'synthetic-user-subject-signing-secret-32-characters',
    RIN_GITHUB_CLIENT_ID: 'synthetic-oauth-client',
    RIN_GITHUB_CLIENT_SECRET: 'synthetic-oauth-secret',
    FRONTEND_URL: 'https://site.invalid',
    OWNER_GITHUB_ID: String(githubId),
  } as any;
  const service = runRequestContext(env, db, () => UserService());
  const call = (path: string, headers?: Record<string, string>,method='GET') => runRequestContext(env, db, () =>
    service.handle(new Request(`https://worker.invalid${path}`, { headers,method })));
  const oauth = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (request.url === 'https://github.com/login/oauth/access_token' && request.method === 'POST') {
      const body = new URLSearchParams(await request.text());
      expect(body.get('grant_type')).toBe('authorization_code');
      expect(body.get('code')).toBe('synthetic-code');
      return Response.json({ access_token: 'synthetic-github-access-token', token_type: 'bearer', scope: 'read:user' });
    }
    if (request.url === 'https://api.github.com/user' && request.method === 'GET') {
      expect(request.headers.get('authorization')).toBe('Bearer synthetic-github-access-token');
      return Response.json({ id: githubId, name: 'Updated synthetic display name', login: 'synthetic-login', avatar_url: 'https://assets.invalid/avatar.png' });
    }
    throw new Error('Unexpected external request in isolated OAuth fixture');
  });
  vi.stubGlobal('fetch', oauth);

  const login = async () => {
    const initial = await call('/user/github');
    expect(initial.status).toBe(302);
    const authorization = new URL(initial.headers.get('location')!);
    expect(authorization.origin).toBe('https://github.com');
    expect(authorization.searchParams.get('scope')).toBe('read:user');
    const state = authorization.searchParams.get('state')!;
    const cookie = initial.headers.get('set-cookie')!.split(';')[0];
    const callback = await call(`/user/github/callback?state=${encodeURIComponent(state)}&code=synthetic-code`, { cookie });
    expect(callback.status, await callback.clone().text()).toBe(302);
    const redirect = new URL(callback.headers.get('location')!);
    expect(redirect.origin).toBe('https://site.invalid');
    expect(redirect.pathname).toBe('/callback');
    expect(callback.headers.get('cache-control')).toContain('no-store');
    const token = new URLSearchParams(redirect.hash.slice(1)).get('token')!;
    expect(token).toBeTruthy();
    return token;
  };
  return { sqlite, env, call, login, oauth };
}

it('revokes only the current login, or all other sessions including legacy tokens of the same account',async()=>{
  const f=fixture();
  try{
    const [a,b]=[await f.login(),await f.login()];
    expect(a).not.toBe(b);
    const sign=(id:number,jti?:string)=>new SignJWT({id,jti}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h')
      .sign(new TextEncoder().encode(f.env.JWT_SECRET));
    const old=await sign(1),other=await sign(2);
    f.sqlite.exec("INSERT INTO users(id,username,openid,permission) VALUES(2,'other','guest:test',2)");
    const auth=(token:string)=>({Authorization:'Bearer '+token});
    const get=(token:string)=>f.call('/user/profile',auth(token));
    const end=(token:string,others=false)=>f.call('/user/sessions/logout'+(others?'-others':''),auth(token),'POST');
    const profile=await (await get(a)).json();
    expect(profile).toMatchObject({session:{version:1,legacy:false,canRevokeOthers:true}});
    expect(JSON.stringify(profile)).not.toContain(decodeJwt(a).jti);
    expect(await (await get(old)).json()).toMatchObject({session:{legacy:true,canRevokeOthers:false}});
    expect((await get(await sign(1,crypto.randomUUID()))).status).toBe(403);
    expect((await end(old,true)).status).toBe(403);
    expect((await end('invalid')).status).toBe(401);
    expect((await end(b)).status).toBe(200);
    expect((await get(b)).status).toBe(403);
    expect((await get(a)).status).toBe(200);
    const c=await f.login();
    expect((await end(a,true)).status).toBe(200);
    expect((await end(c,true)).status).toBe(401);
    expect((await get(c)).status).toBe(403);
    expect((await get(old)).status).toBe(403);
    expect((await get(a)).status).toBe(200);
    expect((await get(await f.login())).status).toBe(200);
    expect((await get(other)).status).toBe(200);
    expect((await end(other)).status).toBe(200);
    expect((await get(other)).status).toBe(403);
  }finally{f.sqlite.close();}
});

for (const scenario of [
  { name: 'a new account', rows: [], owner: 1 },
  { name: 'the existing canonical account', rows: [[7, String(githubId)]], owner: 7 },
  { name: 'the original legacy decimal account', rows: [[8, `${githubId}.0`]], owner: 8 },
  { name: 'the original account when both spellings exist', rows: [[7, `${githubId}.0`], [99, String(githubId)]], owner: 7 },
] as const) {
  it(`binds ${scenario.name} to a verified stable subject while preserving the D1 user ID`, async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
    const f = fixture();
    try {
      for (const [id, openid] of scenario.rows) {
        f.sqlite.prepare('INSERT INTO users(id,username,openid,permission) VALUES(?,?,?,0)').run(id, `original synthetic ${id}`, openid);
      }
      if (scenario.rows.length) {
        f.sqlite.prepare('INSERT INTO feeds(id,uid,title,content,kind,draft,listed) VALUES(501,?,?,?,\'diary\',0,0)')
          .run(scenario.owner, 'Private synthetic diary', 'Synthetic retained body');
        f.sqlite.prepare('INSERT INTO life_todos(id,owner_id,content) VALUES(502,?,?)').run(scenario.owner, 'Synthetic retained task');
      }
      const token = await f.login();
      const subject = subjectFor(scenario.owner);
      const key = new TextEncoder().encode(f.env.JWT_SECRET);
      const verified = await jwtVerify(token, key, { algorithms: ['HS256'], requiredClaims: ['exp', 'sub'] });
      expect(decodeJwt(token)).toMatchObject({ id: scenario.owner, sub: subject });
      expect(verified.payload).toMatchObject({ id: scenario.owner, sub: subject, exp: Math.floor(Date.now() / 1000) + sevenDays });
      expect(verified.protectedHeader.alg).toBe('HS256');
      expect(f.oauth).toHaveBeenCalledTimes(2);
      expect(f.sqlite.prepare('SELECT count(*) AS n FROM users').get().n).toBe(Math.max(1, scenario.rows.length));
      expect(f.sqlite.prepare('SELECT username,permission FROM users WHERE id=?').get(scenario.owner))
        .toMatchObject({ username: 'Updated synthetic display name', permission: 1 });
      const readProfile = () => f.call('/user/profile', { Authorization: `Bearer ${token}` });
      const profile = await readProfile();
      expect(profile.status).toBe(200);
      expect(await profile.json()).toMatchObject({ id: scenario.owner, username: 'Updated synthetic display name', role: 'owner', canWrite: true });
      if (scenario.rows.length) {
        expect(f.sqlite.prepare('SELECT uid,content FROM feeds WHERE id=501').get()).toMatchObject({ uid: scenario.owner, content: 'Synthetic retained body' });
        expect(f.sqlite.prepare('SELECT owner_id,content FROM life_todos WHERE id=502').get()).toMatchObject({ owner_id: scenario.owner, content: 'Synthetic retained task' });
      }

      for (const openid of [`${githubId}.0`, String(githubId)]) {
        f.sqlite.prepare('UPDATE users SET username=?,openid=? WHERE id=?').run('Changed display name after login', openid, scenario.owner);
        const sameIdentity = await readProfile();
        expect(sameIdentity.status).toBe(200);
        expect(await sameIdentity.json()).toMatchObject({ id: scenario.owner, username: 'Changed display name after login' });
      }
      f.sqlite.prepare('UPDATE users SET openid=? WHERE id=?').run(String(githubId + 1), scenario.owner);
      expect((await readProfile()).status).toBe(403);
      expect(f.oauth).toHaveBeenCalledTimes(2);
    } finally { f.sqlite.close(); }
  });
}
