import {expect,it} from 'vitest';
import {fileMarkup,hasFileReference,maxFileBytes,maxNoteFiles,noteFiles,replaceFileRefs,validFileBytes,validFileName,validFileReferences} from './note-file';

const file={id:'236ea538-cfa7-4be0-9354-576bf98cb485',name:'读数_[甲] & ~2026~.MD',digest:'f'.repeat(64),bytes:28};
const link=fileMarkup(file);
it('keeps every repeated attachment occurrence at a distinct offset and strips it completely for public copies',()=>{
    const content='文字\n\n'+link+'\n\n'+link+'\n结束';
    expect(validFileReferences(content)).toBe(true);
    const refs=noteFiles(content);
    expect(refs).toHaveLength(2);
    expect(refs[0].from).toBe(4);
    expect(refs[1].from).toBe(6+link.length);
    for(const ref of refs){
        expect(ref).toMatchObject(file);
        expect(content.slice(ref.from,ref.to)).toBe(fileMarkup(ref));
    }
    expect(replaceFileRefs(content,()=>'')).toBe('文字\n\n\n\n\n结束');
    expect(validFileReferences(link.repeat(maxNoteFiles+1))).toBe(false);
});
it('does not silently accept a broken link as an attachment',()=>{
    for(const broken of ['!'+link,link.slice(0,-1),link.replace('28:',(maxFileBytes+1)+':'),'/note-files/invalid','https://example.org%2fnote-files%2f123']){
        expect(hasFileReference(broken)).toBe(true);
        expect(validFileReferences(broken)).toBe(false);
    }
    expect(validFileReferences('纯文字，无附件')).toBe(true);
});
it('validates supported filenames, rejects path fragments, controls, type mismatches and oversized originals',()=>{
    const bytes=(s:string)=>new TextEncoder().encode(s);
    for(const name of ['CON.doc','bad.exe','bad.docm','../draft.txt','123\u202e.txt','\nfile.html','dir\\x.pdf','a'.repeat(181)+'.txt']){
        expect(validFileName(name)).toBe(false);
    }
    expect(validFileBytes('a.txt',new Uint8Array(maxFileBytes+1))).toBe(false);
    expect(validFileBytes('a.docx',bytes('PK\x03\x04readme.txt'))).toBe(false);
    expect(validFileBytes('a.docx',bytes('PK\x03\x04word/document.xml'))).toBe(true);
    expect(validFileBytes('a.doc',Uint8Array.of(208,207,17,224,161,177,26,225))).toBe(true);
    expect(validFileBytes('a.pdf',bytes('not a pdf'))).toBe(false);
    expect(validFileBytes('a.pdf',bytes('%PDF-1.7'))).toBe(true);
    for(const ext of ['txt','html','htm','md'])expect(validFileBytes('中文.'+ext,bytes('中文\n原文'))).toBe(true);
});
