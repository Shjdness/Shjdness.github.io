import { expect,it } from 'vitest';
import { noteWriteFields,prepareNoteCreate,type NoteForm } from './notes-form';

const diary:NoteForm = {kind:'diary',title:'Fixture diary',content:'## Synthetic Markdown\n\n- A sample line',
    day:'2026-12-09',draft:false,pinned:false,tags:['fixture']};

it('removes read-only fields when preparing an existing or cached note for saving',()=>{
    const snapshot={...diary,id:42,updatedAt:123456789,revision:'a'.repeat(64),listed:1};
    expect(noteWriteFields(snapshot)).toEqual(diary);
    expect(JSON.stringify(noteWriteFields(snapshot))).toBe(JSON.stringify(diary));
});

it('retries an uncertain creation exactly but reuses its key after a rejected payload is corrected',()=>{
    const edited={...diary,content:'Corrected text'};
    const existing={key:'notes-fixture-create-retry',form:diary};
    expect(prepareNoteCreate(edited,existing)).toEqual(existing);
    expect(prepareNoteCreate(edited,{...existing,rejected:true})).toEqual({...existing,form:edited});
});
