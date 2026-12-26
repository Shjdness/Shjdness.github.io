import {IMAGE_ID} from '../../../server/src/utils/image';
import {imageFormat} from '../../../server/src/utils/image-format';

export type Entry={id:string;name:string;mime:string;bytes:number;digest:string;createdAt:number;used:boolean;archived:boolean};
export type Catalog={account:string;ownerId:number;items:Entry[]};
const encoder=new TextEncoder(), magic='GTIMG1';
const payloadLimit=16*1024*1024,headerLimit=256*1024;
export const sha=async(data:Uint8Array<ArrayBuffer>)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
export async function checkBytes(row:Entry,raw:Uint8Array<ArrayBuffer>){
    if(!IMAGE_ID.test(row.id)||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>5242880||row.bytes!==raw.length||
        typeof row.name!=='string'||row.name.length>120||typeof row.mime!=='string'||imageFormat(raw)?.contentType!==row.mime||row.digest!==await sha(raw))
        throw Error('图片校验未通过，已停止。');
}
export function volumes(items:Entry[]){
    const result:Entry[][]=[];
    let bytes=0;
    for(const row of items){
        if(!result.length||bytes+row.bytes>payloadLimit||result[result.length-1].length>=64){result.push([]);bytes=0;}
        result[result.length-1].push(row);bytes+=row.bytes;
    }
    return result;
}
async function key(password:string,salt:Uint8Array<ArrayBuffer>){
    if(password.length<12)throw Error('请使用至少 12 位的备份口令，并另行保管。');
    const secret=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveKey']);
    return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},secret,
        {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export async function pack(catalog:Catalog,items:Entry[],password:string,read:(entry:Entry)=>Promise<Uint8Array<ArrayBuffer>>){
    const header=encoder.encode(JSON.stringify({...catalog,items,created:new Date().toISOString()}));
    if(!items.length||volumes(items).length!==1||header.length>headerLimit)throw Error('分卷大小异常。');
    const inner=new Uint8Array(4+header.length+items.reduce((total,i)=>total+i.bytes,0));
    new DataView(inner.buffer).setUint32(0,header.length);
    inner.set(header,4);
    let cursor=4+header.length;
    for(const row of items){
        const raw=await read(row);
        await checkBytes(row,raw);
        inner.set(raw,cursor);cursor+=raw.length;
    }
    return sealVolume(inner,password,magic);
}
type VolumeFormat='GTIMG1'|'GTRSC1';
export async function sealVolume(inner:Uint8Array<ArrayBuffer>,password:string,format:VolumeFormat){
    const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(format)},await key(password,salt),inner);
    return new Blob([format,salt,iv,encrypted],{type:'application/octet-stream'});
}
export async function openVolume(file:Blob,password:string,format:VolumeFormat,maxBytes:number){
    if(file.size<54||file.size>maxBytes+50)throw Error('分卷大小异常。');
    const raw=new Uint8Array(await file.arrayBuffer());
    if(new TextDecoder().decode(raw.slice(0,6))!==format)throw Error(format===magic?'请选择 .gtimg 图片备份。':'请选择 .gtrescue 本机救援文件。');
    return crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(22,34),additionalData:raw.slice(0,6)},
        await key(password,raw.slice(6,22)),raw.subarray(34)).catch(()=>{throw Error('口令不正确或文件已损坏。')});
}
export async function unpack(file:Blob,password:string,account:string,owner?:number){
    const decrypted=await openVolume(file,password,magic,payloadLimit+headerLimit+4);
    const size=new DataView(decrypted).getUint32(0);
    if(size>headerLimit)throw Error('目录过大。');
    const manifest=JSON.parse(new TextDecoder().decode(new Uint8Array(decrypted,4,size))) as Catalog;
    if(!account||account!==manifest.account||owner!==undefined&&owner!==manifest.ownerId)throw Error('这份备份属于其他账号。');
    const items=manifest.items;
    if(!Array.isArray(items)||!items.length||items.length>64||new Set(items.map(i=>i.id)).size!==items.length)throw Error('备份目录无效。');
    let cursor=4+size;
    const files=[];
    for(const row of items){
        const bytes=new Uint8Array(decrypted,cursor,row.bytes);
        await checkBytes(row,bytes);cursor+=row.bytes;
        files.push({row,bytes});
    }
    if(cursor!==decrypted.byteLength)throw Error('备份长度不匹配。');
    return files;
}
