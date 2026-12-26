import {decodeJwt,jwtVerify} from 'jose';
import {and,eq,sql} from 'drizzle-orm';
import type {DB} from '../_worker';
import type {Env} from '../db/db';
import {users} from '../db/schema';
import {canAccessLife,roleForUser,type Role} from './roles';
import {githubSubject} from './github-subject';
type Session={id:string;legacy:boolean;expiresAt:number;canRevokeOthers:boolean};
type Identity={uid?:number;username?:string;role?:Role;admin?:boolean;writer?:boolean;lifeAccess?:boolean;loginSession?:Session};
const requests=new WeakMap<Request,Promise<Identity>>();
const nowSeconds=()=>Math.floor(Date.now()/1000);
const lifetime=7*24*60*60;

async function legacyFingerprint(token:string) {
  // Use the signed input so alternate encodings of a signature cannot change its identity.
  const data=new TextEncoder().encode(token.slice(0,token.lastIndexOf('.')));
  const result=await crypto.subtle.digest('SHA-256',data);
  return Array.from(new Uint8Array(result),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export async function issueSession(db:Env['DB'],sign:(claims:{id:number;sub?:string;jti:string})=>Promise<string>,id:number,sub?:string) {
  const jti=crypto.randomUUID();
  const token=await sign({id,sub,jti});
  const expiresAt=decodeJwt(token).exp;
  if(!expiresAt)throw Error('Session expiry missing');
  const now=nowSeconds();
  await db.batch([
    db.prepare('DELETE FROM login_sessions WHERE expires_at<=?').bind(now),
    db.prepare('DELETE FROM legacy_session_revocations WHERE expires_at<=?').bind(now),
    db.prepare('INSERT INTO login_sessions(owner_id,session_id,expires_at) VALUES(?,?,?)').bind(id,jti,expiresAt),
  ]);
  return token;
}

export async function endSession(db:Env['DB'],owner:number,session:Session) {
  if(session.legacy){
    await db.prepare('INSERT OR IGNORE INTO legacy_session_revocations(owner_id,fingerprint,expires_at) VALUES(?,?,?)')
      .bind(owner,session.id,session.expiresAt).run();
  }else{
    await db.prepare('DELETE FROM login_sessions WHERE owner_id=? AND session_id=?').bind(owner,session.id).run();
  }
}

export async function endOtherSessions(db:Env['DB'],owner:number,session:Session) {
  if(!session.canRevokeOthers)return false;
  // Recheck the caller inside the write transaction, so two devices cannot revoke each other.
  const now=nowSeconds();
  const [guard]=await db.batch([
    db.prepare(`INSERT INTO legacy_session_revocations(owner_id,fingerprint,expires_at)
      SELECT owner_id,'*',? FROM login_sessions WHERE owner_id=? AND session_id=? AND expires_at>?
      ON CONFLICT(owner_id,fingerprint) DO UPDATE SET expires_at=max(expires_at,excluded.expires_at)
      RETURNING owner_id`).bind(now+lifetime,owner,session.id,now),
    db.prepare(`DELETE FROM login_sessions WHERE owner_id=? AND session_id<>?
      AND EXISTS (SELECT 1 FROM login_sessions WHERE owner_id=? AND session_id=? AND expires_at>?)`)
      .bind(owner,session.id,owner,session.id,now),
  ]);
  return guard.results.length===1;
}
/** One verification per request; never share a user's identity across requests. */
export function authenticate(request:Request,db:DB,env:Env):Promise<Identity> {
  const cached=requests.get(request);if(cached)return cached;
  const result=(async():Promise<Identity>=>{
    const value=request.headers.get('authorization');
    if(!value?.startsWith('Bearer ')||value.length>8192)return {};
    const token=value.slice(7);
    let payload;
    try {({payload}=await jwtVerify(token,new TextEncoder().encode(env.JWT_SECRET),{algorithms:['HS256'],requiredClaims:['exp']}));}
    catch {return {};}
    const {id,sub:subject,jti,exp}=payload;
    if(typeof id!=='number'||!Number.isSafeInteger(id)||id<=0||!exp)return {};
    if(jti!==undefined&&(typeof jti!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(jti)))return {};
    const sessionId=jti??await legacyFingerprint(token);
    const valid=jti===undefined
      ? sql`NOT EXISTS (SELECT 1 FROM legacy_session_revocations WHERE owner_id=${id}
          AND fingerprint IN ('*',${sessionId}) AND expires_at>${nowSeconds()})`
      : sql`EXISTS (SELECT 1 FROM login_sessions WHERE owner_id=${id} AND session_id=${sessionId} AND expires_at=${exp})`;
    const user=await db.query.users.findFirst({where:and(eq(users.id,id),valid)});if(!user)return {};
    if(subject!==undefined&&(typeof subject!=='string'||!subject||subject!==await githubSubject(user.id,user.openid)))return {};
    const role=roleForUser(user);
    const loginSession={id:sessionId,legacy:jti===undefined,expiresAt:exp,canRevokeOthers:!!jti&&!!subject};
    return {uid:user.id,username:user.username,role,admin:role==='owner',writer:role==='owner'||role==='trusted',lifeAccess:canAccessLife(role),loginSession};
  })();
  requests.set(request,result);return result;
}
