import { expect, it, vi } from 'vitest';
import { siteNavigation, backupLink } from './site-navigation';
import type { Profile } from '../state/profile';
import routes from '../site-routes.json';

vi.mock('../main',()=>({endpoint:'https://fixture.invalid'}));
const owner:Profile = {id:7,avatar:'',name:'owner',role:'owner',permission:true,canWrite:true};
const token = 'x.'+btoa(JSON.stringify({id:7}))+'.x';
const sections = (path:string, search='') => siteNavigation(path,search,owner,token).find(item=>item.selected)!.sections;

it('serves every navigation target directly on Pages, including query-only tabs',()=>{
    const paths = new Set(Object.values(routes));
    for (const space of siteNavigation('/','',owner,token)) {
        for (const link of [space,...space.sections]) {
            expect(paths.has(new URL(link.href,'https://fixture.invalid').pathname)).toBe(true);
        }
    }
});

it('keeps the public cover and header free of private shortcuts even on a stale session',()=>{
    const member:Profile = {...owner,role:'member',canWrite:false,permission:false};
    for(const profile of [undefined,member,{...owner,id:8}]) {
        const nav=siteNavigation('/life/rss/','',profile,token);
        expect(nav.map(space=>space.title)).toEqual(['Blog']);
        expect(nav[0].sections.map(item=>item.title)).toEqual(['最新','归档','影集']);
        expect(nav.some(space=>space.selected)).toBe(false);
    }
});

it('gives trusted writers direct access to notes but never shows owner backup controls',()=>{
    const nav=siteNavigation('/blog/notes/diary/','panel=backup',{...owner,role:'trusted',permission:false},token);
    expect(nav.map(space=>space.title)).toEqual(['Blog','Life','笔记']);
    const notes=nav.find(item=>item.selected)!;
    expect(notes.sections.map(item=>item.title)).toEqual(['全部','日记','备忘录','文稿']);
    expect(notes.sections.find(item=>item.selected)?.title).toBe('日记');
});

it('restores the same editor and collection after a backup visit',()=>{
    const path='/blog/notes/memo';
    const query=new URLSearchParams({collection:'阅读',id:'17',month:'2026-12'});
    const href=sections(path+'/',query.toString()).find(item=>item.title==='云备份')!.href;
    const next=new URL(href,'https://fixture.invalid');
    expect(sections(next.pathname,next.search).filter(item=>item.selected).map(item=>item.title)).toEqual(['云备份']);
    expect(backupLink(next.pathname,next.searchParams,false)).toBe(path+'?'+query);
    expect(siteNavigation(path,query.toString(),owner,token)[0].sections[0].href).toBe('/blog/articles');
});

it('retains archive filters, resets pagination and keeps the correct Life tab on archive pages',()=>{
    const tabs=sections('/blog/articles/','tag=a&tag=b&q=one&year=2026&page=3&view=archive');
    expect(tabs.find(item=>item.selected)?.title).toBe('归档');
    expect(tabs[0].href).toBe('/blog/articles?q=one&year=2026&tag=a');
    expect(tabs[1].href).toBe('/blog/articles?q=one&year=2026&view=archive&tag=a&tag=b');
    for (const path of ['/life/reports/','/life/check-in','/life/data']) {
        expect(sections(path).find(item=>item.selected)?.title).toBe('数据');
    }
});
