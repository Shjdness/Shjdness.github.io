import {replaceFileRefs} from '../../../server/src/utils/note-file';
import {readAccountCacheRange} from '../data/local-first';
import {draftKey,initialForm,isArticle,legacyKey,legacyWriting,validDraftId,type Local} from './note-drafts';
import type {NoteForm} from './notes-form';
import {planCollection,readWindow} from './note-plans';
import {collectionPrefix} from './note-collections';

export type DraftRow={
    updatedAt?:number;excerpt?:string;slot:string;label:string;href:string;kind:NoteForm['kind'];day:string;
    group?:string;period?:string;published:boolean;tags:string[];
};

// Resolve old draft slots using their original keys. Their kind and tags may have been edited since creation.
export function draftRow(slot:string,form:NoteForm,query:string):DraftRow|undefined {
    const suffix=slot.slice(slot.lastIndexOf('~')+1);
    if(slot.includes('~')&&validDraftId(suffix)){
        const base=draftRow(slot.slice(0,-37),form,query);
        return base?{...base,slot,href:base.href+'&draft='+suffix}:undefined;
    }
    const title=form.title.trim(),content=replaceFileRefs(form.content,file=>'附件 · '+file.name).trim();
    if(!title&&!content&&!form.summary?.trim())return;
    if(query&&![title,content,form.day,form.summary??'',...form.tags].some(value=>value.toLowerCase().includes(query.toLowerCase())))return;
    const groupKey=/^group:(.*):(\d*)$/.exec(slot);
    const group=groupKey?.[1]??form.tags.find(tag=>tag.startsWith(collectionPrefix))?.slice(collectionPrefix.length);
    const period=slot.startsWith('plan:')||group===planCollection?readWindow(form.summary)?.period:undefined;
    let href:string;
    if(/^[1-9]\d{0,14}$/.test(slot)){
        href=period?'/life/plans?period='+period+'&id='+slot:'/blog/notes?id='+slot;
    }else if(/^plan:(month|quarter)(:ic)?$/.test(slot)){
        href='/life/plans?period='+slot.split(':')[1]+'&id=new'+(slot.endsWith(':ic')?'&template=ic':'');
    }else if(groupKey){
        href='/blog/notes/memo?'+new URLSearchParams({collection:groupKey[1],...(groupKey[2]?{related:groupKey[2]}:{}),id:'new'});
    }else if(['memo','diary','article'].includes(slot)){
        href='/blog/notes/'+(slot==='article'?'articles':slot)+'?id=new';
    }else return;
    return {slot,excerpt:content.slice(0,140),label:title||content.split('\n',1)[0].slice(0,56)||'未命名稿件',href,
        kind:form.kind,day:form.day,group,period,published:isArticle(form.kind)&&!form.draft,tags:form.tags};
}

export async function readDraftIndex(owner:number,query:string) {
    const prefix=draftKey(owner,'');
    const cached=await readAccountCacheRange<Local|null>(owner,legacyKey(''));
    const rows:DraftRow[]=[];
    const slots=new Set<string>();
    for(const {key,value,updatedAt} of cached.sort((a,b)=>b.updatedAt-a.updatedAt)){
        if(!value?.form)continue;
        const slot=key.slice(prefix.length);
        slots.add(slot);
        const tags=value.tagsInput?.split(/[，,\n]/).map(tag=>tag.trim()).filter(Boolean)??value.form.tags;
        const row=draftRow(slot,{...value.form,tags},query);
        if(row)row.updatedAt=updatedAt;
        if(row)rows.push(row.href.includes('id=new')&&!row.href.includes('&draft=')?{...row,href:row.href+'&resume=legacy'}:row);
    }
    for(const kind of ['memo','diary','article'] as const){
        if(slots.has(kind))continue;
        const previous=await legacyWriting(owner,undefined,kind,initialForm(kind,isArticle(kind)));
        const row=previous&&draftRow(kind,previous.form,query);
        if(row)rows.push({...row,href:row.href+'&resume=legacy'});
    }
    return rows;
}
