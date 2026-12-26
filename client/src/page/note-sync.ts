import {noteImageIds} from '../../../server/src/utils/image';
import {setCachedIfEmpty} from '../data/local-first';
import {notesRequest} from './notes-api';
import {draftKey,type Detail,type Local} from './note-drafts';
import type {NoteCreateAttempt,NoteForm} from './notes-form';
import {addLocalCopy} from './note-store';
import {hasFileReference} from '../../../server/src/utils/note-file';
import {uploadNoteFiles} from './note-files';
import {uploadNoteImages} from './note-media';

export type NoteSession={owner:number;token:string;isActive:()=>boolean};
function check(active:()=>boolean,confirmed:boolean){
    if(!active()||!confirmed)throw Error('未取得有效的云端确认');
}

export async function createNote({owner,token,isActive}:NoteSession,attempt:NoteCreateAttempt,form:NoteForm,local:Local){
    const files=hasFileReference(attempt.form.content);
    if(files)await uploadNoteFiles(owner,token,attempt.form.content);
    check(isActive,true);
    await uploadNoteImages(owner,token,attempt.form.content);
    check(isActive,true);
    const result=await notesRequest<{insertedId:number}>(token,'/',{method:'POST',body:JSON.stringify({...attempt.form,clientKey:attempt.key,...(files?{fileVersion:1}:{})})});
    check(isActive,Number.isSafeInteger(result?.insertedId)&&result.insertedId>0);
    const id=result.insertedId;
    if(JSON.stringify(attempt.form)===JSON.stringify(form))return {id};
    // An older creation receipt may arrive after new local input. Never rebase silently onto a different cloud edit.
    const saved=await notesRequest<Detail>(token,'/'+id);
    check(isActive,saved?.id===id&&!!saved.revision);
    if(saved.content!==attempt.form.content||!await setCachedIfEmpty(draftKey(owner,String(id)),
        {form,tagsInput:local.tagsInput,revision:saved.revision},owner)){
        return {id,copy:await addLocalCopy(owner,form)};
    }
    return {id};
}

export async function updateNote({owner,token,isActive}:NoteSession,id:string,form:NoteForm,revision:string,oldContent=''){
    const files=hasFileReference(form.content);
    if(files)await uploadNoteFiles(owner,token,form.content);
    check(isActive,true);
    await uploadNoteImages(owner,token,form.content);
    check(isActive,true);
    const receipt=await notesRequest<{saved:boolean}>(token,'/'+id,{method:'POST',body:JSON.stringify({...form,revision,...(files||hasFileReference(oldContent)?{fileVersion:1}:{})})});
    check(isActive,receipt?.saved===true);
}

export async function publishNote({owner,token,isActive}:NoteSession,id:string,form:NoteForm,revision:string){
    await uploadNoteImages(owner,token,form.content);
    check(isActive,true);
    const receipt=await notesRequest<{id:number}>(token,'/'+id+'/publish',{method:'POST',body:JSON.stringify({
        title:form.title,content:form.content,summary:form.summary??'',kind:form.kind,tags:form.tags,revision,
        images:noteImageIds(form.content),
    })});
    check(isActive,receipt?.id===Number(id));
    return receipt;
}
