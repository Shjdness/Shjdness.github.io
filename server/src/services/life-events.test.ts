import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/d1';
import { SignJWT } from 'jose';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, it } from 'vitest';
import * as schema from '../db/schema';
import type { Env } from '../db/db';
import { runRequestContext } from '../utils/di';
import {LifeService} from './life';
it('scopes and pages schedules, preserves links and rejects stale writes',async()=>{
    const mf = new Miniflare(convertV4MiniflareOptions({
        modules:true, script:'export default {fetch(){return new Response(null,{status:404})}}',
        compatibilityDate:'2024-09-23', d1Databases:{ DB:'events-db' },
        outboundService:async()=>{throw new Error('External requests disabled');},telemetry:{enabled:false},
    }));
    try {
        const raw=await mf.getD1Database('DB');

        await raw.exec([
         'CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, permission INTEGER, openid TEXT, avatar TEXT, access_expires_at INTEGER, created_at INTEGER DEFAULT(unixepoch()), updated_at INTEGER DEFAULT(unixepoch()));',
         "INSERT INTO users(id,username,permission,openid) VALUES(1,'fixture',1,'41'),(2,'other',2,'42');",
         'CREATE TABLE life_todos (id INTEGER PRIMARY KEY,owner_id INTEGER,type TEXT);',
         "INSERT INTO life_todos VALUES(1,1,'task'),(2,2,'task');",
         'CREATE TABLE daily_basics(id INTEGER PRIMARY KEY,owner_id INTEGER,date TEXT,content TEXT,completed INTEGER,sort_order INTEGER,client_key TEXT,completed_at INTEGER,todo_id INTEGER,revision INTEGER,created_at INTEGER,updated_at INTEGER);'
        ].join('\n'));
        await raw.batch(readFileSync(new URL('../../sql/0047-login-sessions.sql',import.meta.url),'utf8').replace(/^--.*$/gm,'').split(';').filter(sql=>sql.trim()).map(sql=>raw.prepare(sql)));
        const migration=readFileSync(new URL('../../sql/0043-life-events.sql',import.meta.url),'utf8');
        await raw.batch(migration.trim().split(/;\s*(?=CREATE)/).map(statement=>raw.prepare(statement)));
        await raw.exec("CREATE TABLE note_media(id TEXT PRIMARY KEY,owner_id INTEGER);");
        await raw.exec(readFileSync(new URL('../../sql/0044-event-images.sql',import.meta.url),'utf8').split(';')[0]);
        await raw.exec(readFileSync(new URL('../../sql/0046-calendar-media.sql',import.meta.url),'utf8').split(';').slice(0,3).join(';')+';');
        const env = { DB:raw,   OWNER_GITHUB_ID:'41',S3_ACCESS_HOST:'https://example.invalid',
            JWT_SECRET:'test-only-schedule-signing-secret-32-chars',RIN_GITHUB_CLIENT_ID:'fixture',RIN_GITHUB_CLIENT_SECRET:'fixture' } as unknown as Env;
        const db=drizzle(env.DB,{schema});
        const service=runRequestContext(env,db,()=>LifeService());
        const token=(id:number)=>new SignJWT({id}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h')
            .sign(new TextEncoder().encode(env.JWT_SECRET));
        const [a,b]=await Promise.all([token(1),token(2)]);
        const request=(path:string, auth?:string, body?:unknown, method?:string)=>{
            const headers:Record<string,string>={};
            if(auth)headers.Authorization='Bearer '+auth;
            if(body!==undefined)headers['Content-Type']='application/json';

            return runRequestContext(env,db,()=>service.handle(new Request('http://localhost'+path,{
                headers,method:method??(body===undefined?'GET':'POST'),body:body===undefined?undefined:JSON.stringify(body),
            })));
        };
        const json=async <T=any>(path:string, auth=a, body?:unknown, method?:string)=>{
            const result=await request(path,auth,body,method);
            expect(result.status, await result.clone().text()).toBe(200);
            return await result.json() as T;
        };

        const url='/life/events',month=url+'?month=2026-12',key=()=>crypto.randomUUID();
        expect((await request(month)).status).toBe(403);
        const startAt=Date.parse('2026-12-31T23:30:00+08:00');
        const row={id:key(),revision:key(),base:null,content:'meeting',category:'学习',startAt,endAt:startAt+3600000,allDay:0,location:'',notes:'',todoId:1,remove:false};
        expect((await request(url,a,{...row,todoId:2})).status).toBe(409);
        expect((await request(url,a,{...row,endAt:startAt})).status).toBe(400);
        const own=key(),foreign=key();
        await raw.prepare("INSERT INTO note_media VALUES(?,1),(?,2)").bind(own,foreign).run();
        expect((await request(url,a,{...row,imageIds:[foreign]})).status).toBe(409);
        expect((await request(url,a,{...row,imageIds:[own,own]})).status).toBe(400);
        expect((await request(url,a,{...row,imageIds:Array.from({length:7},key)})).status).toBeGreaterThanOrEqual(400);
        await json(url,a,{...row,imageIds:[own]});await json(url,a,{...row,imageIds:[own]});
        expect((await json(month)).events).toHaveLength(1);
        expect((await json(month,b)).events).toHaveLength(0);
        expect((await json(url+'?month=2027-01')).events).toHaveLength(1);
        const patch={...row,base:row.revision,revision:key(),content:'changed'};
        expect((await request(url,a,{...patch,imageIds:[foreign]})).status).toBe(409);
        await json(url,a,patch);
        expect((await json(month)).events[0].imageIds).toEqual([own]);
        expect((await request(url,a,{...patch,revision:key()})).status).toBe(409);
        await raw.exec('DELETE FROM life_todos WHERE id=1');
        expect((await json(month)).events[0]).toMatchObject({content:'changed',todoId:null});
        const del={...patch,base:patch.revision,revision:key(),remove:true};
        await json(url,a,del);await json(url,a,del);
        expect((await request(url,a,row)).status).toBe(409);
        expect((await json(month)).events).toHaveLength(0);
        expect(await raw.prepare("SELECT image_ids FROM life_events WHERE deleted=1").first('image_ids')).toBe('[]');
        const series={...row,todoId:null,id:key(),revision:key(),repeatRule:'weekly',reminder:15,repeatUntil:Date.parse('2027-04-01T00:00:00+08:00')-1};
        await json(url,a,series);
        expect((await json(url+'?month=2027-03')).events[0]).toMatchObject({repeatRule:'weekly',reminder:15});
        expect((await json(url+'?month=2027-05')).events).toHaveLength(0);
        expect((await request(url,a,{...series,id:key(),repeatRule:'bad'})).status).toBe(400);
        await json(url,a,{...series,base:series.revision,revision:key(),remove:true});
        await raw.batch(Array.from({length:101},()=>raw.prepare("INSERT INTO life_events(owner_id,id,revision,content,category,start_at,end_at,all_day,location,notes,todo_id,deleted,image_ids) VALUES(1,?,?,'x','学习',?,?,0,'','',NULL,0,'[]')").bind(key(),key(),startAt,row.endAt)));
        const first=await json(month);
        expect(first.events).toHaveLength(100);
        expect((await json(month+'&after='+first.after)).events).toHaveLength(1);
    }finally{await mf.dispose();}
},30000);
