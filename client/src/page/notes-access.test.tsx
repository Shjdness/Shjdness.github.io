import React from 'react';
import { Router } from 'wouter';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { ProfileContext, type Profile } from '../state/profile';
import { writingAccountId } from '../utils/writing-access';
import { NotesPage } from './notes';

const cookies = vi.hoisted(() => ({token:undefined as string|undefined}));
vi.mock('typescript-cookie',()=>({getCookie:()=>cookies.token}));
vi.mock('../main',()=>({client:{},endpoint:'https://fixture.invalid'}));
vi.mock('../components/markdown',()=>({Markdown:()=>null}));

const tokenFor=(id:number)=>`x.${btoa(JSON.stringify({id}))}.x`;
const owner:Profile={id:1,name:'owner',avatar:'',role:'owner',canWrite:true,permission:true};
const trusted:Profile={...owner,id:2,role:'trusted',permission:false};
const member:Profile={...owner,id:3,role:'member',permission:false,canWrite:false};
const render=(profile?:Profile)=>renderToStaticMarkup(React.createElement(ProfileContext.Provider,{value:profile},
    React.createElement(Router,{ssrPath:'/blog/notes/articles?panel=backup',
        children:React.createElement(NotesPage,{view:'articles'})})));

afterEach(()=>{cookies.token=undefined;vi.unstubAllGlobals();});

it('renders the shared workspace for the matching writer and cloud backup only for the owner',()=>{
    vi.stubGlobal('location',new URL('https://fixture.invalid/blog/notes/articles?panel=backup'));
    expect(writingAccountId({...owner,canWrite:undefined} as unknown as Profile,tokenFor(1))).toBe(1);
    for(const profile of [owner,trusted]) {
        cookies.token=tokenFor(profile.id);
        const html=render(profile);
        expect(html).toContain('写文章');
        expect(html).toContain('value="unpublished"');
        expect(html).toContain('value="published"');
        expect(html.includes('云备份')).toBe(profile.role==='owner');
    }
});

it('does not initialize private draft access for guests, members or mismatched sessions',()=>{
    const read=vi.fn(()=>{throw new Error('unexpected private draft access');});
    vi.stubGlobal('localStorage',{getItem:read});
    const samples:[Profile|undefined,string|undefined][]=[[undefined,undefined],[undefined,tokenFor(1)],[owner,undefined],
        [member,tokenFor(3)],[owner,tokenFor(2)],[trusted,tokenFor(1)],[owner,'broken'],[owner,'x.not-json.x']];
    for(const [profile,token] of samples) {
        cookies.token=token;
        const html=render(profile);
        expect(html).toContain('登录有写作权限的账号后查看笔记');
        expect(html).not.toContain('文章草稿');
    }
    expect(read).not.toHaveBeenCalled();
});
