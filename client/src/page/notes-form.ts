export type Kind = 'diary' | 'memo' | 'article' | 'essay';
export type NoteForm = {
    kind:Kind;title:string;content:string;day:string;draft:boolean;pinned:boolean;tags:string[];summary?:string;
};
export type NoteCreateAttempt = {key:string;form:NoteForm;rejected?:true};

const fields=new Set<string>(['kind','title','content','day','draft','pinned','tags','summary'] satisfies (keyof NoteForm)[]);

/** A detail response or an older saved draft can carry read-only fields.
 * Keep the original property order for already attempted creation receipts. */
export function noteWriteFields(form:NoteForm):NoteForm {
    return Object.fromEntries(Object.entries(form).filter(([key])=>fields.has(key))) as NoteForm;
}

export function prepareNoteCreate(form:NoteForm,previous?:NoteCreateAttempt):NoteCreateAttempt {
    return {
        key:previous?.key??'notes-'+crypto.randomUUID(),
        form:noteWriteFields(previous&&!previous.rejected?previous.form:form),
    };
}
