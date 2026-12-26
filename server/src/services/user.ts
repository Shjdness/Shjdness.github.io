import { eq } from "drizzle-orm";
import Elysia, { t } from "elysia";
import type { DB } from "../_worker";
import { users } from "../db/schema";
import { setup } from "../setup";
import { getDB, getEnv } from "../utils/di";
import { roleForUser } from "../utils/roles";
import { frontendOrigin } from "../utils/frontend-origin";
import {GitHub,generateState} from 'arctic';
import {GuestLimitError,reserveGuestAttempt} from '../utils/guest-guard';
import {allowBurst} from '../utils/rate-limit';
import {githubSubject} from '../utils/github-subject';
import {endOtherSessions,endSession,issueSession} from '../utils/authentication';

const GUEST_OPENID = "guest:beiruoxi";
const GUEST_NAME = "悲若兮";
const GUEST_AVATAR = "/guest-avatar.jpg";

async function digest(value: string) {
    const bytes = new TextEncoder().encode(value);
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function secureEqual(left: string, right: string) {
    const [leftHash, rightHash] = await Promise.all([digest(left), digest(right)]);
    let difference = 0;
    for (let index = 0; index < leftHash.length; index++) {
        difference |= leftHash.charCodeAt(index) ^ rightHash.charCodeAt(index);
    }
    return difference === 0;
}

export function UserService() {
    const db: DB = getDB();
    const env = getEnv();
    const ownerGithubId = env.OWNER_GITHUB_ID;
    const redirectOrigin = frontendOrigin(env.FRONTEND_URL);
    const github=new GitHub(env.GITHUB_CLIENT_ID || env.RIN_GITHUB_CLIENT_ID,env.GITHUB_CLIENT_SECRET || env.RIN_GITHUB_CLIENT_SECRET,null);
    return new Elysia({ aot: false })
        .use(setup())
        .group('/user', (group) =>
            group
                .get("/github", ({cookie,redirect}) => {
                    const state=generateState();
                    cookie.state.set({value:state,secure:true,httpOnly:true,sameSite:'lax',path:'/',maxAge:1800});
                    return redirect(github.createAuthorizationURL(state,['read:user']).href);
                })
                .get("/github/callback", async ({ jwt, cookie, query, set, redirect }) => {
                    if(typeof cookie.state.value!=='string' || cookie.state.value!==query.state) {
                        set.status=400;return 'Invalid OAuth state';
                    }
                    cookie.state.remove();
                    const gh_token = await github.validateAuthorizationCode(query.code);
                    // request https://api.github.com/user for user info
                    const response = await fetch("https://api.github.com/user", {
                        headers: {
                            Authorization: `Bearer ${gh_token.accessToken()}`,
                            Accept: "application/json",
                            "User-Agent": "elysia"
                        },
                    });
                    if (!response.ok) throw new Error("GitHub profile lookup failed");
                    const user: any = await response.json();
                    if (!Number.isSafeInteger(user.id) || user.id <= 0) throw new Error("Invalid GitHub profile ID");
                    const profile: {
                        openid: string;
                        username: string;
                        avatar: string;
                        permission: number | null;
                    } = {
                        openid: String(user.id),
                        username: user.name || user.login,
                        avatar: user.avatar_url,
                        permission: 0
                    };
                    // GitHub's numeric ID is stable, unlike a display name. Updating
                    // this record on sign-in also repairs an owner whose legacy row
                    // was previously created with reader permissions.
                    const isOwner = Boolean(ownerGithubId) && profile.openid === ownerGithubId;
                    let accountId: number;
                    // Earlier deployments passed GitHub's numeric ID into a TEXT
                    // column. D1 stored those values as e.g. "121328491.0".
                    // Prefer that original account when both spellings exist so
                    // its feeds and Life records remain attached to the login.
                    const legacyOpenid = `${profile.openid}.0`;
                    const [legacyUser, canonicalUser] = await Promise.all([
                        db.query.users.findFirst({ where: eq(users.openid, legacyOpenid) }),
                        db.query.users.findFirst({ where: eq(users.openid, profile.openid) }),
                    ]);
                    const existingUser = legacyUser || canonicalUser;
                    if (existingUser) {
                        profile.permission = isOwner ? 1 : existingUser.permission;
                        // Do not create a second canonical openid while an
                        // already split account is being repaired.
                        const keepLegacyOpenid = legacyUser && canonicalUser && legacyUser.id !== canonicalUser.id;
                        await db.update(users).set({ ...profile, openid: keepLegacyOpenid ? legacyOpenid : profile.openid }).where(eq(users.id, existingUser.id));
                        accountId = existingUser.id;
                    } else {
                        if (isOwner) profile.permission = 1;
                        const result = await db.insert(users).values(profile).returning({ insertedId: users.id });
                        if (!result?.length) throw new Error('Failed to register');
                        accountId = result[0].insertedId;
                    }
                    const sub = await githubSubject(accountId, profile.openid);
                    if (!sub) throw new Error('Invalid GitHub account identity');
                    const issuedToken = await issueSession(env.DB,jwt.sign,accountId,sub);
                    const redirect_url = `${redirectOrigin}/callback#token=${encodeURIComponent(issuedToken)}`;
                    set.headers = {
                        'Cache-Control': 'no-store',
                        'Referrer-Policy': 'no-referrer',
                    }
                    return redirect(redirect_url)
                }, {
                    query: t.Object({
                        state: t.String(),
                        code: t.String(),
                        // GitHub includes its authorization-server issuer in
                        // GitHub may include its authorization-server issuer in
                        // the callback; accept the standards-based parameter.
                        iss: t.Optional(t.String()),
                    })
                })
                .post('/guest', async ({ jwt, set, headers, body: { code } }) => {
                    const configuredCode = env.GUEST_ACCESS_CODE;
                    if (!configuredCode) {
                        set.status = 503;
                        return 'Guest access is not configured';
                    }

                    const ip = headers['cf-connecting-ip'] || 'unknown';
                    try {
                        if(!allowBurst('guest-login:'+ip,5,15*60*1000))throw new GuestLimitError(Date.now()+15*60*1000);
                        await reserveGuestAttempt(env.DB,ip);
                    } catch(error) {
                        if(!(error instanceof GuestLimitError))throw error;
                        set.status=429;
                        set.headers['Retry-After']=String(Math.max(1,Math.ceil((error.retryAt-Date.now())/1000)));
                        set.headers['Cache-Control']='no-store';
                        return error.message;
                    }

                    if (!await secureEqual(code, configuredCode)) {
                        set.status = 401;
                        return 'Invalid access code';
                    }

                    let guest = await db.query.users.findFirst({ where: eq(users.openid, GUEST_OPENID) });
                    if (!guest) {
                        // The legacy table has no unique openid constraint.
                        // An atomic insert-if-absent avoids split guest identities.
                        await env.DB.prepare('INSERT INTO users(openid,username,avatar,permission) SELECT ?,?,?,2 WHERE NOT EXISTS(SELECT 1 FROM users WHERE openid=?)').bind(GUEST_OPENID,GUEST_NAME,GUEST_AVATAR,GUEST_OPENID).run();
                        guest = await db.query.users.findFirst({ where: eq(users.openid, GUEST_OPENID) });
                    } else if (guest.permission !== 2 || guest.username !== GUEST_NAME || guest.avatar !== GUEST_AVATAR || guest.accessExpiresAt !== null) {
                        await db.update(users).set({
                            username: GUEST_NAME,
                            avatar: GUEST_AVATAR,
                            permission: 2,
                            accessExpiresAt: null,
                            updatedAt: new Date(),
                        }).where(eq(users.id, guest.id));
                    }

                    if (!guest) {
                        set.status = 500;
                        return 'Failed to prepare guest account';
                    }

                    return {
                        token: await issueSession(env.DB,jwt.sign,guest.id),
                        expiresIn: 60 * 60 * 24 * 7,
                    };
                }, {
                    body: t.Object({
                        code: t.String({ minLength: 1, maxLength: 128 }),
                    })
                })
                .get('/sessions/capabilities',async ()=>{
                    const row=await env.DB.prepare("SELECT count(*) AS total FROM sqlite_master WHERE type='table' AND name IN ('login_sessions','legacy_session_revocations')").first<{total:number}>();
                    return {revocation:row?.total===2?1:0};
                })
                .post('/sessions/logout',async ({set,uid,loginSession})=>{
                    if (!uid || !loginSession) {set.status=401;return 'Unauthorized';}
                    await endSession(env.DB,uid,loginSession);
                    return {revoked:true};
                })
                .post('/sessions/logout-others',async ({set,uid,loginSession})=>{
                    if (!uid || !loginSession) {set.status=401;return 'Unauthorized';}
                    if (!loginSession.canRevokeOthers) {set.status=403;return 'Personal session required';}
                    if (!await endOtherSessions(env.DB,uid,loginSession)) {set.status=401;return 'Unauthorized';}
                    return {revoked:true};
                })
                .get('/profile', async ({ set, uid, loginSession }) => {
                    if (!uid) {
                        set.status = 403
                        return 'Permission denied'
                    }
                    const uid_num = uid
                    const user = await db.query.users.findFirst({ where: eq(users.id, uid_num) })
                    if (!user) {
                        set.status = 404
                        return 'User not found'
                    }
                    return {
                        id: user.id,
                        username: user.username,
                        avatar: user.avatar,
                        permission: user.permission === 1,
                        canWrite: roleForUser(user) === 'owner' || roleForUser(user) === 'trusted',
                        role: roleForUser(user),
                        session: loginSession && {version:1,legacy:loginSession.legacy,
                            expiresAt:loginSession.expiresAt,canRevokeOthers:loginSession.canRevokeOthers},
                        createdAt: user.createdAt,
                        updatedAt: user.updatedAt,
                    }
                })
        )
}
