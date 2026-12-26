import {imageFormat} from '../../../server/src/utils/image-format';
import {getCookie} from 'typescript-cookie';
import {accountIdFromToken,accountStorageKey,getCached,setCached} from '../data/local-first';
import {endpoint} from '../main';
import {managedImageId,maxNoteImages,normalizeImageUrl,noteImageIds} from '../../../server/src/utils/image';
import {notesFetch} from './notes-api';

const currentOrigin='https://pub-6b7dbaf76cfd4a81a8445a368adad8ad.r2.dev';
export const imageAccept='image/png,image/jpeg,image/gif,image/webp,image/avif';
type LocalImage={file:File;name:string;synced?:boolean;thumbnail?:Blob};
export type LibraryImage={id:string;name:string;mime:string;bytes:number;articles:string[]};
const localKey=(owner:number,id:string)=>accountStorageKey('notes-image:'+id,owner);
export const mediaPath=(id:string)=>'/media/'+id;
export function publicImageSource(src?:string,thumbnail=false) {
    const normalized=normalizeImageUrl(src,currentOrigin);
    return normalized&&managedImageId(normalized)?endpoint+normalized+(thumbnail?'?size=thumb':''):normalized;
}

function accountStillCurrent(owner:number,token:string){
    return getCookie('token')===token&&accountIdFromToken(token)===owner;
}

async function makeThumbnail(file:File) {
    if(typeof createImageBitmap==='undefined')return;
    let bitmap:ImageBitmap|undefined;
    try {
        bitmap=await createImageBitmap(file);
        const scale=Math.min(1,480/Math.max(bitmap.width,bitmap.height));
        if(scale===1)return;
        const canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
        const context=canvas.getContext('2d');if(!context)return;
        context.drawImage(bitmap,0,0,canvas.width,canvas.height);
        const resized=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/webp',.8));
        if(resized&&resized.size<=192*1024&&resized.size<file.size)return resized;
    }catch{/* Original bytes are always preserved. */}
    finally{bitmap?.close();}
}

export function validateImageFile(file:File){
    if(!file.size||file.size>5*1024*1024)throw Error('请选择 5 MB 以内的非空图片。');
    if(!imageAccept.split(',').includes(file.type))throw Error('请选择 PNG、JPEG、GIF、WebP 或 AVIF 图片。');
}

export async function rememberNoteImage(owner:number,token:string,file:File,id:string=crypto.randomUUID()) {
    if(!accountStillCurrent(owner,token))throw Error('账号已切换。');
    validateImageFile(file);
    if(!imageFormat(new Uint8Array(await file.slice(0,12).arrayBuffer())))throw Error("图片格式不正确，请移除后重新选择。");
    if(!accountStillCurrent(owner,token))throw Error('账号已切换。');
    const name=file.name.slice(0,120)||'图片';
    await setCached<LocalImage>(localKey(owner,id),{file,name},owner);
    return {src:mediaPath(id),alt:name};
}

export async function pendingNoteImages(owner:number,ids:string[]){
    const rows=await Promise.all(ids.slice(0,maxNoteImages).map(id=>getCached<LocalImage>(localKey(owner,id),owner)));
    return ids.filter((_,i)=>rows[i]?.value?.file&&!rows[i]?.value?.synced);
}

export async function uploadNoteImages(owner:number,token:string,content:string) {
    await uploadImageIds(owner,token,noteImageIds(content));
}

export async function uploadImageIds(owner:number,token:string,ids:string[]) {
    if(ids.length>maxNoteImages)throw Error('Too many library images');
    for(const id of ids) {
        if(!accountStillCurrent(owner,token))throw Error('账号已切换。');
        const local=(await getCached<LocalImage>(localKey(owner,id),owner))?.value;
        if(!local?.file||local.synced)continue;
        const thumbnail=local.thumbnail??await makeThumbnail(local.file);
        if(!accountStillCurrent(owner,token))throw Error('账号已切换。');
        const body=new FormData();body.set('id',id);body.set('name',local.name);body.set('file',local.file);
        if(thumbnail)body.set('thumbnail',thumbnail,'thumbnail.webp');
        const result=await (await notesFetch(token,'/media/',{method:'POST',body})).json();
        if(result?.id!==id||!accountStillCurrent(owner,token))throw Error('图片上传暂未确认。');
        await setCached(localKey(owner,id),{...local,thumbnail,synced:true},owner);
    }
}

export async function loadNoteImage(src:string,owner:number|undefined,token:string|undefined,thumbnail:boolean,signal:AbortSignal) {
    const id=managedImageId(src);
    if(!id||!owner||!token)return {url:publicImageSource(src,thumbnail),temporary:false};
    const local=await getCached<LocalImage>(localKey(owner,id),owner).catch(()=>null);
    if(signal.aborted||!accountStillCurrent(owner,token))return {temporary:false};
    if(local?.value.file)return {url:URL.createObjectURL((thumbnail&&local.value.thumbnail)||local.value.file),temporary:true};
    const response=await notesFetch(token,mediaPath(id)+(thumbnail?'?size=thumb':''),{signal},12_000);
    const blob=await response.blob();
    if(signal.aborted||!accountStillCurrent(owner,token))return {temporary:false};
    if(!imageAccept.split(',').includes(blob.type))throw Error('Image format unavailable');
    return {url:URL.createObjectURL(blob),temporary:true};
}

export function asMarkdownImage(src:string,alt:string) {
    const address=src.replace(/[<>]/g,character=>encodeURIComponent(character));
    return `![${alt.replace(/[\[\]\\\r\n]/g,' ').slice(0,120)}](${/[\s()]/.test(address)?'<'+address+'>':address})`;
}
