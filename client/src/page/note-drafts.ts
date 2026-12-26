import {accountStorageKey,getCached} from '../data/local-first';
import {Cache} from '../utils/cache';
import {noteWriteFields,type Kind,type NoteCreateAttempt,type NoteForm} from './notes-form';
export const isArticle = (kind:Kind) => kind === 'article' || kind === 'essay';
export type Detail = NoteForm & { id:number; updatedAt:number; revision:string };
export type Local = { form:NoteForm; tagsInput:string; revision?:string; attempt?:NoteCreateAttempt; localVersion?:string };
export const validDraftId=(id:string|null):id is string=>!!id&&/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id);
export type LegacyWriting = { source:string; form:NoteForm };
export const legacyKey = (id:string) => `blog-note-draft:v1:${id}`;
export const draftKey = (owner:number, id:string) => accountStorageKey(legacyKey(id),owner);
export const deletedKey = (owner:number, id:number) => accountStorageKey('blog-note-deleted:'+id,owner);
export const importedKey = (owner:number, id:string) => accountStorageKey(`blog-old-writing-imported:${id}`,owner);
export function initialForm(kind: Kind, draft:boolean): NoteForm {
    return {kind,title:'',content:'',day:new Date(Date.now()+8*3600_000).toISOString().slice(0,10),draft,pinned:false,tags:[]};
}

export function sameForm(cloud:Detail,form:NoteForm) {
    return cloud.kind===form.kind&&cloud.title===(form.title.trim()||(isArticle(form.kind)?'未命名草稿':'未命名笔记'))
        &&cloud.content===form.content&&cloud.summary===(form.summary??'')&&cloud.day===form.day&&cloud.draft===form.draft&&cloud.pinned===form.pinned
        &&JSON.stringify([...cloud.tags].sort())===JSON.stringify([...new Set(form.tags)].sort());
}

export async function legacyWriting(owner:number,id:number|undefined,kind:Kind,base:NoteForm):Promise<LegacyWriting|undefined> {
    try {
        const original=noteWriteFields(base);
        const slots = id===undefined&&isArticle(kind) ? ['new-public', undefined] as const : [id];
        for (const slot of slots) {
            const cache=Cache.forAccount(owner,slot);
            const previous=cache.get('kind');
            if (id===undefined && (isArticle(kind) ? previous && previous!=='article'&&previous!=='essay' : previous!==kind)) continue;
            const content=cache.get('content');
            const title=cache.get('title')??base.title;
            const summary=cache.get('summary')??base.summary;
            const tags=cache.get('tags')?.split('#').map(value=>value.trim()).filter(Boolean) ?? base.tags;
            if (content===null && title===base.title && summary===base.summary && tags===base.tags) continue;
            const actual=isArticle(kind)&&(previous==='essay'||previous==='article') ? previous : kind;
            const form={...original,kind:actual,title,summary,content:content??base.content,tags};
            if (JSON.stringify(form)===JSON.stringify(original)) continue;
            const source=String(slot??'new');
            if (!(await getCached<boolean>(importedKey(owner,source),owner).catch(()=>null))?.value) return {source,form};
        }
    } catch { return; }
}
