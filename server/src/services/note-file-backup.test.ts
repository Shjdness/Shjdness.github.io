import 'reflect-metadata';
import {readFileSync} from 'node:fs';
import {SignJWT} from 'jose';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {expect,it} from 'vitest';
import worker from '../_worker';
import type {Env} from '../db/db';
import {fileDigest,fileMarkup} from '../utils/note-file';
import {fileKey} from './note-files';

it('backs up each linked original once and restores it before committing recovered notes',async()=>{
    const mf=new Miniflare(convertV4MiniflareOptions({
        modules:true,script:'export default {fetch(){return new Response(null,{status:404})}}',
        compatibilityDate:'2024-09-23',d1Databases:{DB:'file-backup'},r2Buckets:{NOTES_BACKUPS:'private'},
        outboundService:async()=>{throw Error('No external requests');},telemetry:{enabled:false},
    }));
    try{
        const db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('NOTES_BACKUPS');
        const migrate=(name:string)=>db.batch(readFileSync(new URL('../../sql/'+name+'.sql',import.meta.url),'utf8')
            .replace(/^--.*$/gm,'').split(';').filter(s=>s.trim()).map(s=>db.prepare(s)));
        await migrate('0000');
        await db.exec([
            'CREATE TABLE info(key TEXT NOT NULL UNIQUE,value TEXT NOT NULL);',
            'CREATE TABLE rss_write_budget(day TEXT PRIMARY KEY,reserved INTEGER NOT NULL);',
            'ALTER TABLE feeds ADD COLUMN top INTEGER NOT NULL DEFAULT 0;',
            "ALTER TABLE feeds ADD COLUMN kind TEXT NOT NULL DEFAULT 'article';",
            'ALTER TABLE users ADD COLUMN access_expires_at INTEGER;',
            "INSERT INTO info(key,value) VALUES('private:server.config:v1','{}');",
            "INSERT INTO users(id,username,openid,permission) VALUES(1,'a','41',1),(2,'b','42',2);",
        ].join('\n'));
        await migrate('0047-login-sessions');
        await migrate('0048-note-files');
        const env={DB:db,NOTES_BACKUPS:bucket,NOTES_BACKUP_KEY:'b2'.repeat(32),OWNER_GITHUB_ID:'41',S3_ACCESS_HOST:'https://assets.invalid',
            JWT_SECRET:'test-only-backup-key-32-characters',RIN_GITHUB_CLIENT_ID:'fixture',RIN_GITHUB_CLIENT_SECRET:'fixture',
            FRONTEND_URL:'https://example.invalid'} as unknown as Env;
        const token=await new SignJWT({id:1}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h')
            .sign(new TextEncoder().encode(env.JWT_SECRET));
        const request=async(path:string,body?:unknown)=>{
            const response=await worker.fetch(new Request('https://api.invalid/notes-backups/'+path,{
                headers:{Origin:env.FRONTEND_URL,Authorization:'Bearer '+token,'Content-Type':'application/json'},
                method:body?'POST':'GET',body:JSON.stringify(body),
            }),env);
            expect(response.status,await response.clone().text()).toBe(200);
            return response.json() as Promise<any>;
        };
        const bytes=new TextEncoder().encode('private original\r\n汉字');
        const doc={id:crypto.randomUUID(),name:'参考[1].txt',bytes:bytes.length,digest:await fileDigest(bytes)};
        const content=['before',fileMarkup(doc),'between',fileMarkup(doc),'after'].join('\n');
        const live=fileKey(1,doc),prefix='notes-backup/v1/1/attachments/';
        await db.prepare("INSERT INTO feeds(id,uid,kind,title,content,draft,listed) VALUES(1,1,'memo','test',?,0,0)").bind(content).run();
        await db.prepare('INSERT INTO note_files(id,owner_id,name,bytes,digest,created_at) VALUES(?,1,?,?,?,123)')
            .bind(doc.id,doc.name,doc.bytes,doc.digest).run();
        expect(await request('',{})).toEqual({state:'attachment-error',fileName:doc.name});
        expect((await bucket.list({prefix:'notes-backup/v1/1/files/'})).objects).toHaveLength(0);
        await bucket.put(live,bytes);
        const saved=await request('',{});
        expect(saved.backup.files).toBe(1);
        const first=(await bucket.list({prefix})).objects[0];
        expect(await request('',{})).toEqual(saved);
        const list=(await bucket.list({prefix})).objects;
        expect(list).toHaveLength(1);
        expect(list[0].etag).toBe(first.etag);
        const object=(await bucket.get(list[0].key))!;
        const encrypted=new Uint8Array(await object.arrayBuffer());
        expect(new TextDecoder().decode(encrypted)).not.toContain('private original');
        const path=saved.backup.id+'/restore';
        await bucket.delete(live);
        await db.exec('DELETE FROM note_files;');
        expect((await request(path)).notes[0]).toMatchObject({state:'same',files:1});
        expect(await request(path,{ids:[1]})).toMatchObject({files:1,restored:[]});
        expect(await db.prepare('SELECT * FROM note_files').first()).toMatchObject({...doc,owner_id:1,created_at:123});
        expect(new Uint8Array(await (await bucket.get(live))!.arrayBuffer())).toEqual(bytes);
        await db.exec('DELETE FROM feeds;');
        await bucket.put(live,new Uint8Array(doc.bytes));
        encrypted[20]^=1;
        await bucket.put(object.key,encrypted,{customMetadata:object.customMetadata});
        expect(await request(path,{ids:[1]})).toEqual({state:'attachment-error',fileName:doc.name});
        expect(await db.prepare('SELECT * FROM feeds').first()).toBeNull();
        encrypted[20]^=1;
        await bucket.put(object.key,encrypted,{customMetadata:object.customMetadata});
        await db.exec('UPDATE note_files SET owner_id=2;');
        expect(await request(path,{ids:[1]})).toEqual({state:'attachment-error',fileName:doc.name});
        await db.exec('UPDATE note_files SET owner_id=1;');
        expect(await request(path,{ids:[1]})).toMatchObject({files:1,restored:[1]});
        expect(await db.prepare('SELECT content FROM feeds').first('content')).toBe(content);
        expect(new Uint8Array(await (await bucket.get(live))!.arrayBuffer())).toEqual(bytes);
    }finally{await mf.dispose();}
},30000);
