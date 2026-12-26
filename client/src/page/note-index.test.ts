import {expect,it,vi} from 'vitest';
import {draftRow,readDraftIndex} from './note-index';
import {draftKey,initialForm} from './note-drafts';
import {readAccountCacheRange} from '../data/local-first';

vi.mock('../main',()=>({client:{},endpoint:'https://fixture.invalid'}));
vi.mock('../data/local-first',()=>({
    accountStorageKey:(key:string,owner:number)=>'account:'+owner+':'+key,readAccountCacheRange:vi.fn(),
}));
const memo={...initialForm('memo',false),title:'回路',content:'Rsense',tags:['电路']};
it('finds matching draft titles, bodies and tags without rendering empty slots',()=>{
    for(const term of ['回路','RSENSE','电路'])expect(draftRow('memo',memo,term)?.label).toBe(memo.title);
    expect(draftRow('memo',memo,'未找到')).toBeUndefined();
    expect(draftRow('memo',initialForm('memo',false),'')).toBeUndefined();
    expect(draftRow('other',memo,'')).toBeUndefined();
});
it('resumes custom collections, linked memos and plans in their original storage slots',()=>{
    const href=draftRow('group:A:B:42',memo,'')!.href;
    const url=new URL(href,'https://fixture.invalid');
    expect(url.searchParams.get('collection')).toBe('A:B');
    expect(url.searchParams.get('related')).toBe('42');
    expect(draftRow('plan:month:ic',memo,'')?.href).toBe('/life/plans?period=month&id=new&template=ic');
    expect(draftRow('11',memo,'')?.href).toBe('/blog/notes?id=11');
});
it('keeps new drafts, groups and plans independently addressable by a validated ID',()=>{
    const id='adeaf012-3030-4000-a000-123456789012';
    for(const slot of ['memo','article','diary','group:A:B:42','plan:month:ic']){
        const row=draftRow(slot+'~'+id,memo,memo.day);
        expect(row?.href).toBe(draftRow(slot,memo,'')!.href+'&draft='+id);
        expect(row?.slot).toBe(slot+'~'+id);
    }
    expect(draftRow('memo~bad&token=X',memo,'')).toBeUndefined();
});
it('uses the requested account prefix, ignores cleared slots and searches edited tags',async()=>{
    vi.mocked(readAccountCacheRange).mockResolvedValue([
        {key:draftKey(42,'memo'),value:{form:memo,tagsInput:'电路，试验'},updatedAt:1},
        {key:draftKey(42,'12'),value:null,updatedAt:2},
    ]);
    const drafts=await readDraftIndex(42,'试验');
    expect(readAccountCacheRange).toHaveBeenCalledWith(42,'blog-note-draft:v1:');
    expect(drafts.map(row=>row.slot)).toEqual(['memo']);
    expect(drafts[0].href).toContain('&resume=legacy');
});
