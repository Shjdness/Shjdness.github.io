import 'reflect-metadata';
import {readFileSync} from 'node:fs';
import {SignJWT} from 'jose';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {expect,it} from 'vitest';
import {zipSync} from 'fflate';
import worker from '../_worker';
import type {Env} from '../db/db';
import {fileDigest,fileMarkup,maxFileBytes,maxNoteFiles,type NoteFileRef} from '../utils/note-file';
import {fileKey} from './note-files';

it('keeps original files private across notes, legacy writes, article publication and downloads',async()=>{
    const mf=new Miniflare(convertV4MiniflareOptions({
        modules:true,script:'export default {fetch(){return new Response(null,{status:404})}}',
        compatibilityDate:'2024-09-23',d1Databases:{DB:'files'},r2Buckets:{NOTES_BACKUPS:'private'},
        outboundService:async()=>{throw Error('No external requests');},telemetry:{enabled:false},
    }));
    try{
        const db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('NOTES_BACKUPS');
        const migrate=(name:string)=>db.batch(readFileSync(new URL('../../sql/'+name+'.sql',import.meta.url),'utf8')
            .replace(/^--.*$/gm,'').split(';').filter(s=>s.trim()).map(s=>db.prepare(s)));
        await migrate('0000');
        await db.exec([
            'CREATE TABLE info(key TEXT NOT NULL UNIQUE,value TEXT NOT NULL);',
            'ALTER TABLE feeds ADD COLUMN top INTEGER NOT NULL DEFAULT 0;',
            "ALTER TABLE feeds ADD COLUMN kind TEXT NOT NULL DEFAULT 'article';",
            'ALTER TABLE users ADD COLUMN access_expires_at INTEGER;',
            "INSERT INTO info(key,value) VALUES('private:server.config:v1','{}');",
            "INSERT INTO users(id,username,openid,permission) VALUES(1,'a','41',1),(2,'b','42',2),(3,'c','43',0);",
            "INSERT INTO feeds(id,uid,kind,title,content,draft,listed) VALUES(1,2,'article','draft','draft',1,0);",
        ].join('\n'));
        await migrate('0047-login-sessions');
        await migrate('0048-note-files');
        const env={DB:db,NOTES_BACKUPS:bucket,OWNER_GITHUB_ID:'41',S3_ACCESS_HOST:'https://assets.invalid',S3_REGION:'auto',
            JWT_SECRET:'test-only-document-key-32-characters',RIN_GITHUB_CLIENT_ID:'fixture',RIN_GITHUB_CLIENT_SECRET:'fixture',
            FRONTEND_URL:'https://example.invalid'} as unknown as Env;
        const [owner,writer,member]=await Promise.all([1,2,3].map(id=>new SignJWT({id}).setProtectedHeader({alg:'HS256'})
            .setExpirationTime('1h').sign(new TextEncoder().encode(env.JWT_SECRET))));
        const request=(path:string,token?:string,payload?:unknown,method?:string)=>{
            const headers=new Headers({Origin:env.FRONTEND_URL});
            if(token)headers.set('Authorization','Bearer '+token);
            if(payload&&!(payload instanceof FormData))headers.set('Content-Type','application/json');
            return worker.fetch(new Request('https://api.invalid'+path,{headers,method:method??(payload?'POST':'GET'),
                body:payload instanceof FormData?payload:JSON.stringify(payload)}),env);
        };
        async function json<T=any>(path:string,token=writer,payload?:unknown){
            const response=await request(path,token,payload);
            expect(response.status,await response.clone().text()).toBe(200);
            return await response.json() as T;
        }
        const upload=(id:string,name:string,bytes:Uint8Array,token=writer)=>{
            const form=new FormData();
            form.set('name',name);form.set('id',id);form.set('file',new File([new Uint8Array(bytes)],name));
            return request('/note-files/',token,form);
        };
        const encode=(s:string)=>new TextEncoder().encode(s);
        const originals:[string,Uint8Array][]=[
            ['实验_1 & 仪器.html',encode('<script>document.title="private"</script>')],
            ['读数.txt',encode('A=22\n')],['仪器.pdf',encode('%PDF-1.7\n%%EOF')],['笔记.md',encode('# 记录')],
            ['旧版.doc',Uint8Array.of(208,207,17,224,161,177,26,225)],
            ['草稿.docx',zipSync({'word/document.xml':encode('<document/>')})],
        ];
        const files:NoteFileRef[]=[];
        for(const [name,bytes] of originals){
            const id=crypto.randomUUID(),response=await upload(id,name,bytes);
            expect(response.status,await response.clone().text()).toBe(200);
            const file=await response.json() as NoteFileRef;
            expect(file).toMatchObject({id,name,bytes:bytes.byteLength,digest:await fileDigest(new Uint8Array(bytes))});
            files.push(file);
            const data=await request('/note-files/'+id,writer);
            expect(data.status).toBe(200);
            expect(data.headers.get('Access-Control-Allow-Origin')).toBe(env.FRONTEND_URL);
            expect(data.headers.get('Content-Type')).toBe('application/octet-stream');
            expect(data.headers.get('X-Content-Type-Options')).toBe('nosniff');
            expect(data.headers.get('Content-Disposition')).toBe("attachment; filename*=UTF-8''"+encodeURIComponent(name));
            expect(data.headers.get('Content-Security-Policy')).toContain('sandbox');
            expect(data.headers.get('Cache-Control')).toContain('no-store');
            expect(new Uint8Array(await data.arrayBuffer())).toEqual(bytes);
        }
        const file=files[0],path='/note-files/'+file.id;
        expect((await request(path)).status).toBe(403);
        expect((await request(path,owner)).status).toBe(404);
        expect((await request(path,member)).status).toBe(403);
        expect((await request('/note-files/library')).status).toBe(403);
        expect((await json('/note-files/library',owner)).items).toEqual([]);
        expect((await request('/note-files/',undefined,new FormData())).status).toBe(401);
        expect((await upload(file.id,file.name,originals[0][1],owner)).status).toBe(409);
        expect((await upload(file.id,'changed.html',originals[0][1])).status).toBe(409);
        expect((await upload(file.id,file.name,encode('different'))).status).toBe(409);
        expect((await upload(crypto.randomUUID(),'fake.pdf',encode('no'))).status).toBe(400);
        expect((await upload(crypto.randomUUID(),'unsupported.exe',encode('no'))).status).toBe(400);
        expect((await upload(crypto.randomUUID(),'../bad.txt',encode('no'))).status).toBe(400);
        expect((await upload(crypto.randomUUID(),'large.txt',new Uint8Array(maxFileBytes+1))).status).toBe(413);
        await bucket.put(fileKey(2,file),new Uint8Array(file.bytes));
        expect((await request(path,writer)).status).toBe(503);
        expect(await (await upload(file.id,file.name,originals[0][1])).json()).toEqual(file);
        expect(new Uint8Array(await (await request(path,writer)).arrayBuffer())).toEqual(originals[0][1]);

        const link=fileMarkup(file);
        const memo={kind:'memo',title:'',draft:false,pinned:false,tags:[],content:files.map(fileMarkup).join('\n')+'\n'+link};
        const create={...memo,clientKey:'private-files-fixture-id',fileVersion:1};
        expect((await request('/notes/',owner,create)).status).toBe(400);
        expect((await request('/notes/',writer,{...create,fileVersion:undefined})).status).toBe(400);
        expect((await request('/notes/',writer,{...create,content:link+'\n'+fileMarkup({...file,name:'changed.html'})})).status).toBe(400);
        expect((await request('/notes/',writer,{...create,content:path})).status).toBe(400);
        expect((await request('/notes/',writer,{...create,content:Array(maxNoteFiles+1).fill(link).join('\n')})).status).toBe(400);
        expect((await request('/notes/',writer,{...create,kind:'article',draft:true})).status).toBe(400);
        const {insertedId}=await json('/notes/',writer,create);
        expect((await json('/notes/',writer,create)).insertedId).toBe(insertedId);
        const detail=await json('/notes/'+insertedId),revision=detail.revision;
        expect(detail.content).toBe(memo.content);
        expect((await json('/notes/search',writer,{q:'仪器'})).notes).toHaveLength(1);
        const search=await json('/notes/search',writer,{q:file.name});
        expect(search.notes[0].excerpt).toContain('附件 · '+file.name);
        expect(search.notes[0].excerpt).not.toContain('/note-files/');
        const library=await json('/note-files/library');
        expect(library.items).toHaveLength(originals.length);
        for(const item of library.items)expect(item.notes).toMatchObject([{id:insertedId,kind:'memo'}]);
        expect((await request('/feed/'+insertedId,owner)).status).toBe(403);
        expect((await request('/feed/'+insertedId,writer,{kind:'article'})).status).toBe(409);
        expect((await request('/feed/'+insertedId,writer,undefined,'DELETE')).status).toBe(409);
        const article={title:'copy',kind:'article',summary:'',draft:false,tags:[],content:link};
        expect((await request('/feed/',writer,article)).status).toBe(400);
        expect((await request('/feed/1',writer,article)).status).toBe(400);
        const draft=await json('/notes/1');
        const publication={title:'copy',kind:'article',summary:'',tags:[],content:link,revision:draft.revision};
        expect((await request('/notes/1/publish',writer,publication)).status).toBe(400);
        expect((await request('/notes/1/publish',writer,{...publication,content:'public',summary:path})).status).toBe(400);
        const remove={...memo,revision,content:'saved without files'};
        expect((await request('/notes/'+insertedId,writer,remove)).status).toBe(400);
        expect((await request('/notes/'+insertedId,writer,{revision},'DELETE')).status).toBe(400);
        expect(await json('/notes/'+insertedId,writer,{...remove,fileVersion:1})).toEqual({saved:true});
        for(const item of (await json('/note-files/library')).items)expect(item.notes).toEqual([]);
        const diary=await json('/notes/',writer,{...create,kind:'diary',draft:true,content:link,clientKey:crypto.randomUUID()});
        const diaryPath='/notes/'+diary.insertedId;
        expect((await json('/feed/drafts',owner)).some((d:{id:number})=>d.id===diary.insertedId)).toBe(false);
        const diaryRevision=(await json(diaryPath)).revision;
        expect((await request(diaryPath,writer,{revision:diaryRevision,fileVersion:1},'DELETE')).status).toBe(200);
        expect((await request(path,writer)).status).toBe(200);
        // Multiple originals may share a name and timestamp. The cursor must still visit each ID once.
        for(let i=0;i<19;i++){
            expect((await upload(crypto.randomUUID(),'读数.txt',encode('reading '+i))).status).toBe(200);
        }
        const first=await json('/note-files/library');
        expect(first.items).toHaveLength(24);
        const last=await json('/note-files/library?before='+encodeURIComponent(first.next));
        expect(last.next).toBeNull();
        expect(new Set([...first.items,...last.items].map(row=>row.id)).size).toBe(25);
        expect((await request('/note-files/library?before=bad',writer)).status).toBe(400);
    }finally{await mf.dispose();}
},45_000);
