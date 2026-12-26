import {IMAGE_ID,IMAGE_ID_SOURCE} from './image';

export type NoteFileRef={id:string;name:string;bytes:number;digest:string};
export type NoteFileMatch=NoteFileRef&{from:number;to:number};
export const maxFileBytes=5*1024*1024;
export const maxNoteFiles=32;
export const fileId=IMAGE_ID;
export const fileAccept='.doc,.docx,.pdf,.md,.txt,.html,.htm';
export const fileExtension=(name:string)=>name.slice(name.lastIndexOf('.')+1).toLowerCase();
const extensions=new Set(fileAccept.split(',').map(ext=>ext.slice(1)));

export function validFileName(name:string) {
    return typeof name==='string'&&name.length<=180&&name.lastIndexOf('.')>0&&name.trim()===name
        &&extensions.has(fileExtension(name))&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069/\\:*?"<>|]/.test(name)
        &&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name);
}

// Screen accidental type mismatches without opening embedded objects or inflating archives.
// Every format is still untrusted and served only as a download.
export function validFileBytes(name:string,bytes:Uint8Array) {
    if(!validFileName(name)||!bytes.length||bytes.length>maxFileBytes)return false;
    const starts=(...prefix:number[])=>prefix.every((n,i)=>bytes[i]===n);
    switch(fileExtension(name)){
        case 'pdf':return starts(37,80,68,70,45);
        case 'doc':return starts(208,207,17,224,161,177,26,225)||starts(123,92,114,116,102);
        case 'docx':{
            if(!starts(80,75,3,4))return false;
            const part=new TextEncoder().encode('word/document.xml');
            for(let i=bytes.indexOf(part[0]);i>=0;i=bytes.indexOf(part[0],i+1)){
                if(part.every((ch,j)=>bytes[i+j]===ch))return true;
            }
            return false;
        }
        default:return starts(255,254)||starts(254,255)||(!bytes.includes(0)&&!starts(77,90,144));
    }
}

export async function fileDigest(bytes:Uint8Array<ArrayBuffer>) {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}

// The name is searchable in Markdown. Only a private, immutable ID is used for retrieval.
export const fileLabel=(name:string)=>name.replace(/[\[\]~_`$&]/g,'\\$&');
export function fileMarkup(file:NoteFileRef) {
    const label=fileLabel(file.name);
    return '['+label+'](/note-files/'+file.id+' "'+file.bytes+':'+file.digest+'")';
}
const pattern=new RegExp(String.raw`\[((?:\\.|[^\[\]\\\r\n]){1,180})\]\(/note-files/(`+IMAGE_ID_SOURCE+String.raw`) "([1-9][0-9]{0,6}):([a-f0-9]{64})"\)`,'g');
export function hasFileReference(content:string) {
    return /(?:\/|%2f)note-files(?:\/|%2f|[?#\s)]|$)/i.test(content);
}
export function noteFiles(content:string):NoteFileMatch[] {
    if(!content.includes('/note-files/'))return [];
    const files:NoteFileMatch[]=[];
    for(const m of content.matchAll(pattern)){
        const from=m.index!,file={id:m[2],name:m[1].replace(/\\(.)/g,'$1'),bytes:Number(m[3]),digest:m[4],from,to:from+m[0].length};
        if(file.bytes<=maxFileBytes&&validFileName(file.name)&&fileMarkup(file)===m[0]&&content[from-1]!=='!')files.push(file);
    }
    return files;
}
export function validFileReferences(content:string) {
    if(!hasFileReference(content))return true;
    const files=noteFiles(content);
    if(files.length>maxNoteFiles)return false;
    let end=0;
    for(const file of files){
        if(hasFileReference(content.slice(end,file.from)))return false;
        end=file.to;
    }
    return !hasFileReference(content.slice(end));
}
export function replaceFileRefs(content:string,display:(file:NoteFileMatch)=>string) {
    let result='',end=0;
    for(const file of noteFiles(content)){
        result+=content.slice(end,file.from)+display(file);
        end=file.to;
    }
    return result+content.slice(end);
}
