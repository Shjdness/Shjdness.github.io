import {it,expect,vi,afterEach} from 'vitest';
import {seoObjectUrl,SEOService} from './seo';
import {runRequestContext} from '../utils/di';
import {createRequire} from 'node:module';
import {drizzle} from 'drizzle-orm/d1';
import * as schema from '../db/schema';
afterEach(()=>vi.unstubAllGlobals());
it('keeps SEO keys in the cache prefix and rejects traversal, credential queries and private paths',()=>{
  const host='https://assets.invalid';
  expect(seoObjectUrl(host,'cache/','blog/feed/1','?page=2').href).toBe(host+'/cache/blog/feed/1%26page%3D2');
  expect(seoObjectUrl(host,'cache/','','').href).toBe(host+'/cache/index.html');
  for(const path of ['../images/x','%2e%2e/images/x','%252e%252e/images/x','x\\..\\private','life/todos','blog/diary','callback','server.config.json']) {
    expect(()=>seoObjectUrl(host,'cache/',path,'')).toThrow();
  }
  expect(()=>seoObjectUrl(host,'cache/','blog','?token=fixture')).toThrow();
  expect(()=>seoObjectUrl('https://user:pass@assets.invalid','cache/','blog','')).toThrow();
});
it('serves bounded HTML in a sandbox and rejects redirects and non-HTML without following them',async()=>{
  const service=runRequestContext({S3_ACCESS_HOST:'https://assets.invalid',S3_CACHE_FOLDER:'cache/'} as any,{query:{feeds:{findFirst:async()=>({id:1})}}} as any,()=>SEOService());
  const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  for(const upstream of [new Response('{}',{headers:{'Content-Type':'application/json'}}),new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}}),new Response('x'.repeat(2*1024*1024+1),{headers:{'Content-Type':'text/html'}})]) {
    fetch.mockResolvedValueOnce(upstream);
    expect((await service.handle(new Request('http://localhost/seo/blog/feed/1'))).status).toBe(502);
  }
  fetch.mockResolvedValueOnce(new Response('<p>snapshot</p>',{headers:{'Content-Type':'text/html; charset=utf-8'}}));
  const response=await service.handle(new Request('http://localhost/seo/blog/feed/1'));
  expect(response.status).toBe(200);expect(await response.text()).toBe('<p>snapshot</p>');
  expect(response.headers.get('content-security-policy')).toContain('sandbox;');
  expect(response.headers.get('content-security-policy')).not.toContain('allow-scripts');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(fetch.mock.calls.every(([,init])=>init.redirect==='manual' && init.signal instanceof AbortSignal)).toBe(true);
  fetch.mockClear();
  expect((await service.handle(new Request('http://localhost/seo/life/todos'))).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});
it('rechecks visibility and stops revoked, missing, collection and noncanonical snapshots before upstream access',async()=>{
  let visible=true;
  const lookup=vi.fn(async()=>visible?{id:1}:undefined);
  const service=runRequestContext({S3_ACCESS_HOST:'https://assets.invalid',S3_CACHE_FOLDER:'cache/'} as any,{query:{feeds:{findFirst:lookup}}} as any,()=>SEOService());
  const fetch=vi.fn(async()=>new Response('<p>public</p>',{headers:{'Content-Type':'text/html'}}));vi.stubGlobal('fetch',fetch);
  expect((await service.handle(new Request('http://localhost/seo/blog/feed/1'))).status).toBe(200);
  fetch.mockClear();visible=false;
  const revoked=await service.handle(new Request('http://localhost/seo/blog/feed/1'));
  expect(revoked.status).toBe(404);expect(revoked.headers.get('cache-control')).toBe('private, no-store');
  for(const path of ['blog','blog/feed/01','blog/feed/1/','blog/feed/1?page=2','blog/feed/9007199254740992']) {
    expect((await service.handle(new Request('http://localhost/seo/'+path))).status).toBe(404);
  }
  expect(fetch).not.toHaveBeenCalled();
  lookup.mockRejectedValueOnce(new Error('database unavailable'));
  expect((await service.handle(new Request('http://localhost/seo/blog/feed/1'))).status).toBe(502);
  expect(fetch).not.toHaveBeenCalled();
});
it('uses the real visibility predicate after public records become private, unpublished or deleted',async()=>{
  const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite');
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec("CREATE TABLE feeds(id INTEGER PRIMARY KEY,kind TEXT,draft INTEGER,listed INTEGER); INSERT INTO feeds VALUES(1,'article',0,1)");
    const db=drizzle({prepare(sql:string){
      let args:unknown[]=[];
      return {bind(...values:unknown[]){args=values;return this;},async raw(){
        return sqlite.prepare(sql).all(...args).map((row:Record<string,unknown>)=>Object.values(row));
      }};
    }} as any,{schema});
    const service=runRequestContext({S3_ACCESS_HOST:'https://assets.invalid',S3_CACHE_FOLDER:'cache/'} as any,db,()=>SEOService());
    const fetch=vi.fn(async()=>new Response('<p>public</p>',{headers:{'Content-Type':'text/html'}}));vi.stubGlobal('fetch',fetch);
    const read=()=>service.handle(new Request('http://localhost/seo/blog/feed/1'));
    expect((await read()).status).toBe(200);
    for(const update of ["UPDATE feeds SET kind='diary'","UPDATE feeds SET kind='memo'","UPDATE feeds SET kind='article',draft=1","UPDATE feeds SET draft=0,listed=0",'DELETE FROM feeds']) {
      sqlite.exec(update);fetch.mockClear();
      expect((await read()).status).toBe(404);expect(fetch).not.toHaveBeenCalled();
    }
  } finally {sqlite.close();}
});
