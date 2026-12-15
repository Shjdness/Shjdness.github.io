import {it,expect} from 'vitest';
import {createRequire} from 'node:module';
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite');
import {readFileSync} from 'node:fs';
import {diaryTitle,retitleDiary} from './diary-title';

it('recalculates automatic titles only, without changing handwritten ones',()=>{
    expect(diaryTitle('2026-12-08')).toBe('op.26 vol.12 pp.08 Tue.');
    expect(diaryTitle('2026-02-29')).toBe('');
    const form={day:'2024-02-29',kind:'diary',title:'op.24 vol.02 pp.29 Thu.'};
    expect(retitleDiary(form,{day:'2026-12-15'}).title).toBe('op.26 vol.12 pp.15 Tue.');
    expect(retitleDiary(form,{kind:'memo'}).title).toBe('');
    expect(retitleDiary({...form,title:'自定'},{day:'2026-12-15'}).title).toBe('自定');
});
it('normalizes owner diaries once using UTC+8 and allows conditional rollback',()=>{
    const db=new DatabaseSync(':memory:');
    try{
        const migration=readFileSync(new URL('../../sql/0045-diary-titles.sql',import.meta.url),'utf8');
        db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,permission INTEGER,openid TEXT);
        INSERT INTO users VALUES(1,1,'121328491'),(2,2,'42');
        CREATE TABLE info(key TEXT UNIQUE,value TEXT);
        CREATE TABLE feeds(id INTEGER PRIMARY KEY,uid INTEGER,kind TEXT,title TEXT,created_at INTEGER,content TEXT DEFAULT 'unchanged');
        INSERT INTO feeds(id,uid,kind,title,created_at) VALUES
        (1,1,'diary','old',unixepoch('2025-12-31 16:00:00')),
        (2,1,'diary',NULL,unixepoch('2024-02-28 16:01:00')),
        (3,1,'memo','memo',0),(4,2,'diary','other',0),(5,1,'article','article',0),
        (6,1,'diary','other note',unixepoch('2025-12-31 16:01:00'));`);
        const titles=()=>db.prepare('SELECT title FROM feeds ORDER BY id').all().map((r:{title:string|null})=>r.title);
        db.exec(migration);
        expect(titles()).toEqual(['op.26 vol.01 pp.01 Thu.','op.24 vol.02 pp.29 Thu.','memo','other','article','op.26 vol.01 pp.01 Thu.']);
        db.exec("UPDATE feeds SET title='later' WHERE id=6;");
        db.exec(migration);
        expect(db.prepare("SELECT count(*) AS n FROM feeds WHERE content='unchanged'").get()?.n).toBe(6);
        db.exec(readFileSync(new URL('../../../scripts/rollback-diary-45.sql',import.meta.url),'utf8'));
        expect(titles()).toEqual(['old',null,'memo','other','article','later']);
    }finally{db.close()}
});
