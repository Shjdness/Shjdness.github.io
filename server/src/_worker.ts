import type {ScheduledController,ExecutionContext} from '@cloudflare/workers-types';
import {reportMailCallback,REPORT_MAIL_WEBHOOK_PATH,REPORT_MAIL_BREVO_WEBHOOK_PATH} from './utils/report-mail-callback';
import { drizzle, DrizzleD1Database } from "drizzle-orm/d1";
import { Elysia } from "elysia";
import "reflect-metadata";
import type { Env } from "./db/db";
import * as schema from "./db/schema";
import { app } from "./server";
import { ServerConfig } from "./utils/cache";
import {quotaResponse} from './utils/write-budget';
import {frontendOrigin} from './utils/frontend-origin';
import { runRequestContext } from "./utils/di";
import {limitRequestBody} from './utils/request-body';
import {runScheduledNoteBackup} from './services/notes-backup';
export type DB = DrizzleD1Database<typeof import("./db/schema")>;

function protectResponseCache(request: Request, url: URL, response: Response): Response {
  // Match whole path segments so public routes with similar names keep their policy.
  const path = url.pathname.replace(/\/+$/, '');
  const privateRoute = /^\/(?:life|habit|pomodoro|rss|user|storage|notes|notes-backups|media|note-files)(?:\/|$)/.test(path)
    || /^\/(?:config\/(?:server|cache)|tag\/options|feed\/(?:diary|memo|drafts))(?:\/|$)/.test(path)
    || (path === '/feed' && url.searchParams.getAll('type').includes('draft'))
    || (path === '/tag' && url.searchParams.getAll('kind').some(kind => kind === 'diary' || kind === 'memo'))
    || (path.startsWith('/feed/') && [401, 403, 404].includes(response.status));
  if (!privateRoute && !request.headers.has('authorization')) return response;

  const cache = response.headers.get('Cache-Control')?.split(',').map(value => value.trim().toLowerCase());
  if (cache?.includes('private') && cache.includes('no-store')) return response;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private, no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async scheduled(_event:ScheduledController,env:Env,_context:ExecutionContext):Promise<void>{
    await runScheduledNoteBackup(env,_event.scheduledTime);
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if([REPORT_MAIL_WEBHOOK_PATH,REPORT_MAIL_BREVO_WEBHOOK_PATH].includes(url.pathname))return reportMailCallback(request,env);
    // Old clients may still have the editors open. Close their write routes
    // before request parsing and leave historical reads and signed receipts available.
    if (!['GET','HEAD','OPTIONS'].includes(request.method)) {
      let path=url.pathname;
      try { path=decodeURIComponent(path); } catch { /* Invalid escapes cannot match API routes. */ }
      if (/^\/life\/(?:reports|checkins)(?:\/|$)/i.test(path)) {
        const headers=new Headers({'Cache-Control':'private, no-store','Vary':'Origin, Authorization','X-Content-Type-Options':'nosniff'});
        const origin=frontendOrigin(env.FRONTEND_URL);
        if(request.headers.get('Origin')===origin)headers.set('Access-Control-Allow-Origin',origin);
        return Response.json({code:'LIFE_ARCHIVE_READ_ONLY'},{status:410,headers});
      }
    }
    const db = drizzle(env.DB, { schema: schema });
    const response = await runRequestContext(env,db,async()=>{
    try { await ServerConfig().all(); }
    catch(error) {
      const response=quotaResponse(error) || new Response('Private configuration initialization failed; retry later', {status:503,headers:{'Cache-Control':'no-store','Retry-After':'60'}});
      // Initialization precedes Elysia: preserve the same strict CORS boundary
      // so the frontend can recognize quota pauses instead of retrying blindly.
      if(request.headers.get('Origin')===frontendOrigin(env.FRONTEND_URL)) {
        response.headers.set('Access-Control-Allow-Origin',frontendOrigin(env.FRONTEND_URL));
        response.headers.set('Vary','Origin');
      }
      response.headers.set('X-Content-Type-Options','nosniff');
      return response;
    }
    return await new Elysia({ aot: false }).use(app()).handle(limitRequestBody(request,6*1024*1024));
    });
    return protectResponseCache(request, url, response);
  },
};
