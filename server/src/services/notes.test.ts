import 'reflect-metadata';
import {ConfigService} from './config';
import { readFileSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/d1';
import { unzipSync, strFromU8 } from 'fflate';
import { SignJWT } from 'jose';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, it } from 'vitest';
import * as schema from '../db/schema';
import type { Env } from '../db/db';
import { runRequestContext } from '../utils/di';
import { noteBodySegments } from '../utils/notes-workbook';
import { NotesService } from './notes';
import { NotesBackupService, runScheduledNoteBackup } from './notes-backup';
import worker from '../_worker';
import { TagService } from './tag';
import { MediaService } from './media';

const longBody = '🙂 & <tag>\r\n'.repeat(1500);
it('preserves long Markdown segments within Excel cell limits', () => {
    const parts=noteBodySegments(longBody);
    expect(parts.join('')).toBe(longBody);
    expect(parts.length).toBeGreaterThan(1);
    for(const part of parts) {
        expect(part.length).toBeLessThanOrEqual(12000);
        expect(part.split('\n').length).toBeLessThanOrEqual(201);
    }
});

it('keeps notes scoped and restores a real encrypted workerd R2 snapshot without overwriting records', async () => {
    const mf = new Miniflare(convertV4MiniflareOptions({
        modules:true, script:'export default {fetch(){return new Response(null,{status:404})}}',
        compatibilityDate:'2024-09-23', d1Databases:{ DB:'notes-db' }, r2Buckets:{NOTES_BACKUPS:'notes-bucket'},
        outboundService:async()=>{throw new Error('External requests disabled');},telemetry:{enabled:false},
    }));
    try {
        const raw=await mf.getD1Database('DB');
        const bucket=await mf.getR2Bucket('NOTES_BACKUPS');
        await raw.exec([
            'CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, permission INTEGER, openid TEXT, avatar TEXT, access_expires_at INTEGER, created_at INTEGER DEFAULT(unixepoch()), updated_at INTEGER DEFAULT(unixepoch()));',
            'CREATE TABLE feeds (id INTEGER PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users(id), alias TEXT, title TEXT, content TEXT NOT NULL, summary TEXT NOT NULL DEFAULT "", kind TEXT, draft INTEGER NOT NULL DEFAULT 1, listed INTEGER NOT NULL DEFAULT 1, top INTEGER NOT NULL DEFAULT 0, created_at INTEGER DEFAULT(unixepoch()), updated_at INTEGER DEFAULT(unixepoch()));',
            'CREATE TABLE info (key TEXT UNIQUE NOT NULL, value TEXT NOT NULL);',
            'CREATE TABLE hashtags (id INTEGER PRIMARY KEY, name TEXT, created_at INTEGER DEFAULT(unixepoch()), updated_at INTEGER DEFAULT(unixepoch()));',
            'CREATE TABLE feed_hashtags (id INTEGER PRIMARY KEY, feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE, hashtag_id INTEGER NOT NULL REFERENCES hashtags(id), created_at INTEGER DEFAULT(unixepoch()), updated_at INTEGER DEFAULT(unixepoch()));',
            'CREATE TABLE writing_tag_options (id INTEGER PRIMARY KEY,owner_id INTEGER,scope TEXT,name TEXT,created_at INTEGER DEFAULT(unixepoch()), UNIQUE(owner_id,scope,name));',
            'CREATE TABLE rss_write_budget (day TEXT PRIMARY KEY, reserved INTEGER NOT NULL);',
            "INSERT INTO users(id,username,permission,openid) VALUES(1,'fixture',1,'41'),(2,'other',2,'42');",
            "INSERT INTO feeds(id,uid,title,content,kind,draft) VALUES(10,1,'public','public fixture','article',0),(11,2,'other note','other secret','memo',0);",
            "INSERT INTO feeds(id,uid,alias,title,content,kind,draft,listed,created_at) VALUES(20,1,'old-alias','old diary','Legacy diary','diary',0,0,unixepoch('2025-01-01')),(21,1,NULL,NULL,'Private draft','memo',1,0,unixepoch('2025-01-01'));",
        ].join('\n'));
        await raw.batch(readFileSync(new URL('../../sql/0047-login-sessions.sql',import.meta.url),'utf8').replace(/^--.*$/gm,'').split(';').filter(sql=>sql.trim()).map(sql=>raw.prepare(sql)));
        await raw.exec('CREATE TABLE life_events(owner_id INTEGER,deleted INTEGER,image_ids TEXT);');
        const migration=readFileSync(new URL('../../sql/0042-note-media.sql',import.meta.url),'utf8').replace(/^--[^\n]*\n/gm,'');
        await raw.batch(migration.trim().split(/;\s*(?=CREATE|INSERT)/).map(statement=>raw.prepare(statement)));
        await raw.exec('ALTER TABLE note_media ADD COLUMN archived_at INTEGER;');
        const env = { DB:raw, NOTES_BACKUPS:bucket, NOTES_BACKUP_KEY:'a1'.repeat(32), OWNER_GITHUB_ID:'41',S3_ACCESS_HOST:'https://example.invalid',
            JWT_SECRET:'test-only-notes-signing-secret-32-chars',RIN_GITHUB_CLIENT_ID:'fixture',RIN_GITHUB_CLIENT_SECRET:'fixture' } as unknown as Env;
        const db=drizzle(env.DB,{schema});
        const api=runRequestContext(env,db,()=>({ config:ConfigService(),notes:NotesService(),backups:NotesBackupService(),tags:TagService(),media:MediaService() }));
        const token=(id:number)=>new SignJWT({id}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h')
            .sign(new TextEncoder().encode(env.JWT_SECRET));
        const [a,b]=await Promise.all([token(1),token(2)]);
        const request=(path:string, auth?:string, body?:unknown, method?:string)=>{
            const headers:Record<string,string>={};
            if(auth)headers.Authorization='Bearer '+auth;
            if(body!==undefined)headers['Content-Type']='application/json';
            const service=path==='/site-avatar'?api.config:path.startsWith('/notes-backups')?api.backups:path.startsWith('/tag/')?api.tags:api.notes;
            return runRequestContext(env,db,()=>service.handle(new Request('http://localhost'+path,{
                headers,method:method??(body===undefined?'GET':'POST'),body:body===undefined?undefined:JSON.stringify(body),
            })));
        };
        const json=async <T=any>(path:string, auth=a, body?:unknown, method?:string)=>{
            const result=await request(path,auth,body,method);
            expect(result.status, await result.clone().text()).toBe(200);
            return await result.json() as T;
        };
        const avatar='data:image/jpeg;base64,'+btoa('\xff\xd8\xff'+'x'.repeat(20)+'\xff\xd9');
        expect((await request('/site-avatar',undefined,{image:avatar})).status).toBe(403);
        expect((await request('/site-avatar',b,{image:avatar})).status).toBe(403);
        expect((await request('/site-avatar',a,{image:'data:text/plain;base64,SGk='})).status).toBe(400);
        await json('/site-avatar',a,{image:avatar});
        expect(await (await request('/site-avatar')).json()).toEqual({image:avatar});
        await json('/site-avatar',a,{image:null});
        expect(await json('/site-avatar')).toEqual({image:null});
        expect((await request('/notes/')).status).toBe(403);
        expect((await request('/notes/20',b)).status).toBe(404);
        expect((await json('/notes/10',a)).kind).toBe('article');
        expect((await request('/notes/10',b)).status).toBe(404);
        expect((await json('/notes/?view=diary')).notes.map((row:any)=>row.id)).toEqual([20]);
        expect((await json('/notes/?view=draft')).notes.map((row:any)=>row.id)).toEqual([21]);
        expect((await request('/notes/search',undefined,{q:'2025-01-01'})).status).toBe(403);
        expect((await json('/notes/search',a,{view:'diary',q:'2025-01-01'})).notes.map((row:any)=>row.id)).toEqual([20]);
        expect((await json('/notes/search',b,{view:'diary',q:'2025-01-01'})).notes.some((row:any)=>row.id===20)).toBe(false);
        const { id:shadowId, ...openEditorPayload }=await json('/notes/20');
        const oldEditorSave={...openEditorPayload,updatedAt:1,id:11,content:'Legacy diary after editing'};
        expect(await json('/notes/'+shadowId,a,oldEditorSave)).toEqual({saved:true});
        const diary=await json('/notes/'+shadowId);
        expect(diary).toMatchObject({id:20,content:'Legacy diary after editing',day:'2025-01-01'});
        expect(diary.updatedAt).not.toBe(1);
        expect((await json('/notes/11',b)).content).toBe('other secret');
        const denied=await request('/notes/'+shadowId,a,{...diary,listed:1});
        expect(denied.status).toBe(422);
        expect(await denied.json()).toEqual({error:'format'});
        const badDay=await request('/notes/'+shadowId,a,{...diary,day:'2026-02-30'});
        expect(badDay.status).toBe(400);
        expect(await badDay.json()).toEqual({error:'day'});
        const longTitle=await request('/notes/'+shadowId,a,{...diary,title:'x'.repeat(501)});
        expect(longTitle.status).toBe(422);
        expect(await longTitle.json()).toEqual({error:'title'});
        const newNote={title:'=1+1',kind:'memo',content:longBody,draft:false,pinned:true,tags:['合成标签'],
            day:'2026-12-08',clientKey:'notes-fixture-idempotent-id'};
        const created=await json('/notes/',a,newNote);
        expect(await json('/notes/',a,newNote)).toEqual(created);
        const id=created.insertedId;
        const opened=await json('/notes/'+id);
        const {clientKey,...update}=newNote;
        const writes=await Promise.all(['first','second'].map(word=>request('/notes/'+id,a,{
            ...update,content:longBody+word,tags:[word],revision:opened.revision,
        })));
        expect(writes.map(response=>response.status).sort()).toEqual([200,409]);
        const latest=await json('/notes/'+id);
        expect(latest.tags).toEqual([latest.content.slice(longBody.length)]);
        expect((await json('/notes/?view=memo&q=🙂')).notes[0]).toMatchObject({id,title:'=1+1',pinned:true});
        expect((await json('/notes/?view=diary&day=2025-01-01')).notes.map((row:any)=>row.id)).toEqual([20]);

        expect((await request('/notes-backups/settings',b)).status).toBe(403);
        expect(await json('/notes-backups/settings')).toMatchObject({available:true,automatic:false});
        const saved=await json('/notes-backups/',a,undefined,'POST');
        expect((await json('/notes-backups/settings')).successAt).toBeGreaterThan(0);
        expect(await json('/notes-backups/',a,undefined,'POST')).toEqual(saved);
        const backup=saved.backup;
        expect(backup).toMatchObject({diary:1,memo:2,drafts:1});
        expect(backup.filename).toMatch(/私密笔记-\d{4}-\d{2}-\d{2}_\d{6}-[0-9a-f]{16}\.xlsx$/);
        const records=await json('/notes-backups/?month='+backup.id.slice(0,7));
        expect(records.backups).toEqual([backup]);
        const object=await bucket.get('notes-backup/v1/1/files/'+backup.id);
        expect(object).not.toBeNull();
        expect(new TextDecoder().decode(await object!.arrayBuffer())).not.toContain('Legacy diary');
        const workbook=await request(`/notes-backups/${backup.id}/download`,a);
        expect(workbook.status).toBe(200);
        const sheets=unzipSync(new Uint8Array(await workbook.arrayBuffer()));
        const notesXml=strFromU8(sheets['xl/worksheets/sheet1.xml']);
        expect(notesXml).toContain('t="inlineStr"><is><t xml:space="preserve">=1+1');
        expect(notesXml).not.toContain('<f>');
        expect(strFromU8(sheets['xl/worksheets/sheet3.xml'])).toContain('&lt;tag&gt;');

        await raw.prepare('DELETE FROM feeds WHERE id=20').run();
        await raw.prepare("UPDATE feeds SET title='current version' WHERE id=?").bind(id).run();
        const path=`/notes-backups/${backup.id}/restore`;
        expect((await json(path)).notes.map((note:any)=>[note.id,note.state]))
            .toEqual([[20,'missing'],[21,'same'],[id,'conflict']]);
        expect((await json(path,a,{ids:[20,id]})).restored).toEqual([20]);
        expect((await json(path,a,{ids:[20,id]})).restored).toEqual([]);
        expect(await raw.prepare('SELECT alias,title,listed FROM feeds WHERE id=20').first())
            .toMatchObject({alias:'old-alias',title:'old diary',listed:0});
        expect(await raw.prepare('SELECT title FROM feeds WHERE id=?').bind(id).first('title')).toBe('current version');
        const copied=await json(path,a,{ids:[id],copyConflicts:true});
        expect(copied.copies).toHaveLength(1);
        expect((await json(path,a,{ids:[id],copyConflicts:true})).copies).toEqual(copied.copies);
        expect(await raw.prepare('SELECT title FROM feeds WHERE id=?').bind(copied.copies[0].id).first('title')).toBe('=1+1');
        await json('/notes-backups/settings',a,{automatic:true});
        const tick=Date.parse('2026-12-08T19:30:00Z');
        await Promise.all([worker.scheduled({scheduledTime:tick} as Parameters<typeof worker.scheduled>[0],env,{} as Parameters<typeof worker.scheduled>[2]),runScheduledNoteBackup(env,tick)]);
        expect((await bucket.list({prefix:'notes-backup/v1/1/runs/'})).objects).toHaveLength(1);
        const before=(await bucket.list({prefix:'notes-backup/v1/1/files/'})).objects.length;
        await runScheduledNoteBackup(env,tick+86400_000);
        expect((await bucket.list({prefix:'notes-backup/v1/1/files/'})).objects).toHaveLength(before);

        const article = {kind:'article',title:'合成文章草稿',content:'尚未公开的合成正文',summary:'合成摘要',tags:['写作'],draft:true,pinned:false};
        const articleAttempt={...article,clientKey:'notes-workspace-fixture-article'};
        expect((await request('/notes/',a,{...articleAttempt,draft:false})).status).toBe(400);
        const draft=await json('/notes/',a,articleAttempt);
        expect(await json('/notes/',a,articleAttempt)).toEqual(draft);
        expect((await json('/notes/?view=article-drafts')).notes.map((note:any)=>note.id)).toEqual([draft.insertedId]);
        expect((await json('/notes/?view=draft')).notes.map((note:any)=>note.id)).toEqual([21]);
        expect((await json('/notes/?view=articles&articleStatus=unpublished')).notes.map((note:any)=>note.id)).toEqual([draft.insertedId]);
        expect((await json('/notes/?view=all&includeDrafts=1')).notes.some((note:any)=>note.id===21)).toBe(true);
        expect((await json('/notes/?view=all&includeDrafts=1',b)).notes.some((note:any)=>note.id===21)).toBe(false);
        const remote = await json('/notes/'+draft.insertedId);
        const publishBody = {kind:article.kind,title:article.title,content:article.content,tags:article.tags,summary:article.summary,revision:remote.revision};
        const publishPath = '/notes/'+draft.insertedId+'/publish';
        expect((await request(publishPath,b,publishBody)).status).toBe(404);
        expect((await request(publishPath,a,{...publishBody,content:'[私密笔记](/blog/notes?id=20)'})).status).toBe(400);
        expect((await request('/notes/20/publish',a,publishBody)).status).toBe(404);
        expect((await request('/notes/'+draft.insertedId,a,{...article,draft:false,revision:remote.revision})).status).toBe(409);
        expect((await request('/notes/'+draft.insertedId,a,{...article,kind:'memo',draft:false,revision:remote.revision})).status).toBe(409);
        const archive=(await json('/notes-backups/',a,undefined,'POST')).backup;
        expect(archive.articleDrafts).toBe(1);
        const archiveSheet=unzipSync(new Uint8Array(await (await request('/notes-backups/'+archive.id+'/download',a)).arrayBuffer()));
        expect(strFromU8(archiveSheet['xl/worksheets/sheet6.xml'])).toContain(article.content);
        expect(strFromU8(archiveSheet['xl/worksheets/sheet6.xml'])).not.toContain('public fixture');
        expect(await json(publishPath,a,publishBody)).toEqual({id:draft.insertedId});
        expect(await json(publishPath,a,publishBody)).toEqual({id:draft.insertedId});
        expect((await request(publishPath,a,{...publishBody,content:'不同正文'})).status).toBe(409);
        const published = await json('/notes/'+draft.insertedId);
        expect((await request('/notes/'+draft.insertedId,a,{...article,revision:published.revision})).status).toBe(409);
        expect((await request('/notes/'+draft.insertedId,b,{revision:published.revision},'DELETE')).status).toBe(404);
        expect((await request('/notes/'+draft.insertedId,a,{revision:remote.revision},'DELETE')).status).toBe(409);
        const restoredArticle=await json('/notes-backups/'+archive.id+'/restore',a,{ids:[draft.insertedId],copyConflicts:true});
        expect(restoredArticle.copies).toHaveLength(1);
        expect(await raw.prepare('SELECT draft,listed,content FROM feeds WHERE id=?').bind(restoredArticle.copies[0].id).first())
            .toEqual({draft:1,listed:0,content:article.content});
        expect(await raw.prepare('SELECT draft,listed FROM feeds WHERE id=?').bind(draft.insertedId).first()).toEqual({draft:0,listed:1});
        expect((await json('/notes/?view=articles&articleStatus=published')).notes.some((note:any)=>note.id===draft.insertedId)).toBe(true);
        expect((await json('/notes/?view=articles')).notes.some((note:any)=>note.id===restoredArticle.copies[0].id)).toBe(true);

        const grouping='组：阅读';
        const exampleGroup={...newNote,title:'书目',content:'段落与感想',tags:[grouping,'主题'],clientKey:'notes-fixture-collection-1'};
        const book=await json('/notes/',a,exampleGroup);
        const other=await json('/notes/',b,{...exampleGroup,clientKey:'notes-fixture-collection-2'});
        const planBody={...newNote,title:'周期计划',content:'## 下一步\n跑基线测试',summary:'{"period":"month","start":"2026-12-08","end":"2026-12-31"}',
            tags:['组：周期计划','月度计划'],clientKey:'notes-fixture-plan-december'};
        const plan=await json('/notes/',a,planBody);
        const planArchive=(await json('/notes-backups/',a,undefined,'POST')).backup;
        const filters=(group:string,tag?:string)=>'/notes/?'+new URLSearchParams({view:'memo',group,...(tag?{tag}:{})});
        expect((await json(filters(grouping,'主题'))).notes.map((row:any)=>row.id)).toEqual([book.insertedId]);
        expect((await json(filters('组：周期计划','月度计划'))).notes.map((row:any)=>row.id)).toEqual([plan.insertedId]);
        expect((await json(filters('组：周期计划'),b)).notes).toEqual([]);
        const nextMonth=await json('/notes/',a,{...planBody,title:'下月计划',day:'2027-01-01',clientKey:'notes-fixture-plan-january'});
        await raw.prepare("UPDATE feeds SET created_at=unixepoch('2026-12-31 15:59:59') WHERE id=?").bind(plan.insertedId).run();
        const monthly=filters('组：周期计划','月度计划')+'&includeDrafts=1';
        expect((await json(monthly+'&month=2026-12&q=跑基线')).notes.map((row:any)=>row.id)).toEqual([plan.insertedId]);
        expect((await json(monthly+'&month=2027-01')).notes.map((row:any)=>row.id)).toEqual([nextMonth.insertedId]);
        expect((await json(monthly+'&month=2026-12',b)).notes).toEqual([]);
        expect((await request(monthly+'&month=2026-13',a)).status).toBe(422);

        const count=await json('/tag/options/usage?'+new URLSearchParams({scope:'memo',name:grouping}));
        expect(count).toEqual({count:1});
        expect((await request('/tag/options/change',a,{scope:'memo',from:grouping,to:'组：书目',count:0})).status).toBe(409);
        expect(await json('/tag/options/change',a,{scope:'memo',from:grouping,to:'组：书目',count:1})).toEqual({changed:true});
        expect((await json(filters('组：书目'))).notes.map((row:any)=>row.id)).toEqual([book.insertedId]);
        expect((await json(filters(grouping),b)).notes.map((row:any)=>row.id)).toEqual([other.insertedId]);
        expect(await json('/tag/options/change',a,{scope:'memo',from:'组：书目',count:1})).toEqual({changed:true});
        expect((await json('/notes/'+book.insertedId)).content).toBe(exampleGroup.content);
        expect((await json(filters('组：书目'))).notes).toEqual([]);

        expect(await json('/notes/'+draft.insertedId,a,{revision:published.revision},'DELETE')).toEqual({deleted:true});
        expect((await request('/notes/'+draft.insertedId,a)).status).toBe(404);
        expect((await request('/notes/',a,articleAttempt)).status).toBe(409);
        const planRevision=(await json('/notes/'+plan.insertedId)).revision;
        expect(await json('/notes/'+plan.insertedId,a,{revision:planRevision},'DELETE')).toEqual({deleted:true});
        const replacement=await json('/notes/',a,{...planBody,clientKey:'notes-fixture-plan-next'});
        expect(replacement.insertedId).toBeGreaterThan(plan.insertedId);
        const preview=await json('/notes-backups/'+planArchive.id+'/restore');
        expect(preview.notes.find((record:{id:number})=>record.id===plan.insertedId)?.state).toBe('conflict');
        const recovered=await json('/notes-backups/'+planArchive.id+'/restore',a,{ids:[plan.insertedId],copyConflicts:true});
        const savedPlan=await json('/notes/'+recovered.copies[0].id);
        expect(savedPlan.summary).toBe(planBody.summary);
        expect(savedPlan.tags).toEqual(expect.arrayContaining(planBody.tags));

        const original=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=','base64'));
        const mediaId=crypto.randomUUID(),otherId=crypto.randomUUID();
        const mediaRequest=(path:string,auth?:string,body?:FormData)=>runRequestContext(env,db,()=>api.media.handle(new Request('http://localhost'+path,{
            headers:auth?{Authorization:'Bearer '+auth}:undefined,method:body?'POST':'GET',body,
        })));
        const upload=(id:string,auth?:string)=>{
            const form=new FormData();form.set('file',new File([original],'fixture.png',{type:'image/png'}));
            form.set('id',id);form.set('name','fixture.png');
            return mediaRequest('/media/',auth,form);
        };
        expect((await upload(mediaId)).status).toBe(403);
        const uploaded=await upload(mediaId,a);
        expect(uploaded.status,await uploaded.clone().text()).toBe(200);
        expect(await (await upload(mediaId,a)).json()).toEqual(await uploaded.json());
        expect((await upload(mediaId,b)).status).not.toBe(200);
        expect((await upload(otherId,a)).status).toBe(200);
        const inventory=async()=>await (await mediaRequest('/media/inventory',a)).json() as {items:{id:string;archived:boolean;used:boolean}[]};
        const archiveImages=async(on:boolean)=>runRequestContext(env,db,()=>api.media.handle(new Request('http://localhost/media/archive',{
            headers:{Authorization:'Bearer '+a,'Content-Type':'application/json'},method:'POST',body:JSON.stringify({archive:on,ids:[mediaId]})
        }))).then(r=>r.json()) as Promise<{updated:string[]}>;
        expect((await mediaRequest('/media/inventory')).status).toBe(403);
        expect((await inventory()).items.find(i=>i.id===mediaId)).toMatchObject({used:false,archived:false});
        expect((await archiveImages(true)).updated).toEqual([mediaId]);
        expect((await inventory()).items.find(i=>i.id===mediaId)?.archived).toBe(true);
        expect((await archiveImages(false)).updated).toEqual([mediaId]);
        await raw.prepare("INSERT INTO life_events VALUES(1,0,?)").bind(JSON.stringify([mediaId])).run();
        expect((await archiveImages(true)).updated).toEqual([]);
        await raw.exec('UPDATE life_events SET deleted=1');
        const image='/media/'+mediaId;
        expect((await mediaRequest(image)).status).toBe(404);
        expect((await mediaRequest(image,b)).status).toBe(404);
        const owned=await mediaRequest(image+'?size=thumb',a);
        expect(owned.headers.get('cache-control')).toBe('private, no-store');
        expect(new Uint8Array(await owned.arrayBuffer())).toEqual(original);

        const imageContent=`正文\n\n![合成图片](${image})`;
        const withImage=await json('/notes/',a,{...article,content:imageContent,clientKey:'notes-fixture-with-private-image'});
        const imageDraft=await json('/notes/'+withImage.insertedId);
        const imagePublish={...publishBody,content:imageContent,revision:imageDraft.revision};
        const imagePublishPath='/notes/'+withImage.insertedId+'/publish';
        expect((await mediaRequest(image)).status).toBe(404);
        expect((await request(imagePublishPath,a,imagePublish)).status).toBe(400);
        expect((await request(imagePublishPath,a,{...imagePublish,images:[otherId]})).status).toBe(400);
        expect(await json(imagePublishPath,a,{...imagePublish,images:[mediaId]})).toEqual({id:withImage.insertedId});
        expect((await mediaRequest(image)).status).toBe(200);
        expect((await mediaRequest('/media/'+otherId)).status).toBe(404);
        expect((await archiveImages(true)).updated).toEqual([]);
        const library=await (await mediaRequest('/media/library',a)).json() as {items:{id:string;articles:string[]}[]};
        expect(library.items.find(item=>item.id===mediaId)?.articles).toEqual([article.title]);
        const imagePublished=await json('/notes/'+withImage.insertedId);
        await json(imagePublishPath,a,{...imagePublish,content:'配图已移除',revision:imagePublished.revision,images:[]});
        expect((await mediaRequest(image)).status).toBe(404);
        expect((await mediaRequest(image,a)).status).toBe(200);
    } finally { await mf.dispose(); }
},30_000);
