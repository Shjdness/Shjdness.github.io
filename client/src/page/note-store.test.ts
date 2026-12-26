import {expect,it} from 'vitest';
import {initialForm} from './note-drafts';
import {matchesDraft,privateCopy} from './note-store';
import {selectedTopics} from './public-topics';

it('requires both the observed version and legacy payload when clearing a draft',()=>{
    const old={form:initialForm('memo',false),tagsInput:''};
    expect(matchesDraft(old,{...old})).toBe(true);
    expect(matchesDraft({...old,tagsInput:'新标签'},old)).toBe(false);
    expect(matchesDraft({...old,localVersion:'new'},old)).toBe(false);
    expect(matchesDraft(null,old)).toBe(false);
    expect(matchesDraft(null,undefined)).toBe(true);
});
it('restores a public article as a new private draft without copying cloud or receipt IDs',()=>{
    const stored={...initialForm('article',false),id:9,revision:'old',clientKey:'old'};
    const copy=privateCopy(stored);
    expect(copy.form.draft).toBe(true);
    expect(copy.form).not.toHaveProperty('id');
    expect(copy.form).not.toHaveProperty('revision');
    expect(copy.form).not.toHaveProperty('clientKey');
});
it('only lists explicitly selected topics from public pinned articles',()=>{
    const article={top:1,hashtags:[{name:'普通标签'},{name:'专题：设计'}]};
    expect(selectedTopics([article,article,{...article,draft:1,hashtags:[{name:'专题：草稿'}]},
        {...article,top:0,hashtags:[{name:'专题：非置顶'}]}])).toEqual(['专题：设计']);
});
