import {getCookie} from 'typescript-cookie';
import {
  accountIdFromToken,accountStorageKey,openDatabase,queueForAccount,type SyncItem
} from '../data/local-first';
import {draftKey,initialForm,isArticle,legacyKey,type Local} from './note-drafts';
import {privateCopy,type Snapshot} from './note-store';
import {noteWriteFields,type NoteForm} from './notes-form';
import {checkBytes,openVolume,sealVolume,sha,type Entry} from './media-volume';
import {IMAGE_ID_SOURCE,noteImageIds} from '../../../server/src/utils/image';
import {fileId,fileMarkup,noteFiles,replaceFileRefs,validFileBytes,type NoteFileRef} from '../../../server/src/utils/note-file';

type LocalFile={file:File;name:string;synced?:boolean;digest?:string};
type LocalDocument={file:File;id:string;name:string;digest:string;synced?:boolean};
type Copy={form:NoteForm;tagsInput:string};
type LocalData={drafts:Copy[];history:Copy[];queue:Pick<SyncItem,'ownerId'|'entity'|'action'|'payload'|'createdAt'>[]};
type Manifest=LocalData&{owner:number;created:number;images:Entry[];documents?:NoteFileRef[]};
type Original<T>={row:T;bytes:Uint8Array<ArrayBuffer>};
export type Rescue={manifest:Manifest;files:Original<Entry>[];documents:Original<NoteFileRef>[];receipt:string};
const limit=96*1024*1024,headerLimit=16*1024*1024;
const imagePrefix='notes-image:';
const filePrefix='notes-file:';
const guard=(owner:number)=>{
  if(!owner||accountIdFromToken(getCookie('token'))!==owner)throw Error('账号已切换，操作已停止。');
};

async function snapshot(owner:number){
  guard(owner);
  const db=await openDatabase();
  try{
    // Capture notes, local originals and the concurrently draining queue together.
    const tx=db.transaction(['cache','sync_queue'],'readonly');
    const read=<T>(prefix:string):IDBRequest<{key:string;value:T}[]>=>{
      const start=accountStorageKey(prefix,owner);
      return tx.objectStore('cache').getAll(IDBKeyRange.bound(start,start+'\uffff'));
    };
    const notes=read<Local|null>(legacyKey('')),history=read<Snapshot>('note-history:'),local=read<LocalFile>(imagePrefix);
    const documents=read<LocalFile&{digest:string}>(filePrefix);
    const queue=tx.objectStore('sync_queue').getAll();
    await new Promise<void>((resolve,reject)=>{
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(Error('未能读取本机数据，请重试。'));
    });
    return {notes:notes.result,snapshots:history.result,local:local.result,documents:documents.result,queue:queueForAccount(queue.result,owner)};
  }finally{db.close();}
}

function references(data:Pick<LocalData,'drafts'|'history'>){
  return [...data.drafts,...data.history].flatMap(({form})=>noteFiles(form.content));
}

export function absentOriginals(data:Pick<LocalData,'drafts'|'history'>,documents:{id:string}[]){
  const included=new Set(documents.map(row=>row.id));
  return [...new Map(references(data).filter(ref=>!included.has(ref.id)).map(ref=>[ref.id,ref.name])).values()];
}

export async function rescueSource(owner:number){
  const {notes,snapshots,local,documents,queue}=await snapshot(owner);
  guard(owner);
  const copy=({form,tagsInput}:Local):Copy=>({form:noteWriteFields(form),tagsInput:tagsInput??form.tags.join('，')});
  const drafts=notes.flatMap(({value})=>value?.form?[copy(value)]:[]);
  const history=snapshots.flatMap(({value})=>value?.draft?.form?[copy(value.draft)]:[]);
  const files=local.filter(({value})=>value&&!value.synced).map(({key,value})=>({
    id:key.slice(accountStorageKey(imagePrefix,owner).length),file:value.file,name:value.name
  }));
  const linked=new Set(references({drafts,history}).map(ref=>ref.id));
  const originals=documents.flatMap(({key,value})=>{
    const id=key.slice(accountStorageKey(filePrefix,owner).length);
    return value&&(!value.synced||linked.has(id))?[{id,name:value.name,file:value.file,digest:value.digest,synced:value.synced}]:[];
  });
  return {files,documents:originals,data:{drafts,history,queue:queue.map(({ownerId,entity,action,payload,createdAt})=>({ownerId,entity,action,payload,createdAt}))}};
}

async function checkDocument(row:NoteFileRef,bytes:Uint8Array<ArrayBuffer>){
  if(typeof row.id!=='string'||!fileId.test(row.id)||row.bytes!==bytes.length||!validFileBytes(row.name,bytes)||row.digest!==await sha(bytes))
    throw Error('附件校验未通过，已停止。');
}

export async function encodeRescue(owner:number,data:LocalData,files:{id:string;file:File;name:string}[],password:string,documents:LocalDocument[]=[]){
  const entries:NoteFileRef[]=[];
  const manifest:Manifest={...data,owner,created:Date.now(),images:[],documents:entries};
  let total=files.reduce((n,item)=>n+item.file.size,0);
  if(total>limit)throw Error('本机原件超过 96 MB，未生成文件。本机记录已保留。');
  for(const {file,id,name} of files){
    const bytes=new Uint8Array(await file.arrayBuffer());
    const row={id,name,mime:file.type,bytes:file.size,digest:await sha(bytes),createdAt:file.lastModified,used:false,archived:false};
    await checkBytes(row,bytes);
    manifest.images.push(row);
  }
  // A large offline cache must never crowd out unsynced work. Any omitted originals
  // remain explicit cloud references in the inventory shown before download.
  const encoder=new TextEncoder();
  let headerBytes=encoder.encode(JSON.stringify(manifest)).length;
  const originals=[...files];
  for(const document of [...documents].sort((a,b)=>Number(!!a.synced)-Number(!!b.synced))){
    const {file,id,name,digest}=document;
    const row={id,name,bytes:file.size,digest};
    const estimate=headerBytes+encoder.encode(JSON.stringify(row)).length+(entries.length?1:0);
    if(estimate>headerLimit||estimate+total+file.size+4>limit){
      if(document.synced)continue;
      throw Error('待传内容超过救援容量，请先同步部分附件。本机记录已保留。');
    }
    await checkDocument(row,new Uint8Array(await file.arrayBuffer()));
    entries.push(row);originals.push(document);
    headerBytes=estimate;total+=file.size;
  }
  const header=encoder.encode(JSON.stringify(manifest));
  if(header.length>headerLimit||header.length+total+4>limit)throw Error('救援文件超过容量，请先同步部分内容。本机记录已保留。');
  const buffer=new Uint8Array(4+header.length+total);
  new DataView(buffer.buffer).setUint32(0,header.length);
  buffer.set(header,4);
  let offset=4+header.length;
  for(const {file} of originals){
    buffer.set(new Uint8Array(await file.arrayBuffer()),offset);
    offset+=file.size;
  }
  return sealVolume(buffer,password,'GTRSC1');
}

function validCopy(copy:Copy){
  const form=copy?.form;
  return form&&['diary','memo','article','essay'].includes(form.kind)
    &&typeof form.title==='string'&&typeof form.content==='string'&&typeof form.day==='string'
    &&typeof form.pinned==='boolean'&&typeof form.draft==='boolean'&&typeof copy.tagsInput==='string'
    &&(form.summary===undefined||typeof form.summary==='string')
    &&Array.isArray(form.tags)&&form.tags.every(tag=>typeof tag==='string');
}

export async function decodeRescue(file:Blob,owner:number,password:string):Promise<Rescue>{
  const raw=await openVolume(file,password,'GTRSC1',limit);
  const size=new DataView(raw).getUint32(0);
  if(size>headerLimit||size>raw.byteLength-4)throw Error('救援文件目录不完整。');
  const manifest=JSON.parse(new TextDecoder().decode(new Uint8Array(raw,4,size))) as Manifest;
  if(!Number.isSafeInteger(owner)||owner<=0||manifest?.owner!==owner)throw Error('救援文件与当前账号不符。');
  const {drafts,history,queue,images,documents=[]}=manifest;
  if(!Number.isSafeInteger(manifest.created)||!Array.isArray(drafts)||!Array.isArray(history)||!Array.isArray(queue)||!Array.isArray(images)
      ||!drafts.every(validCopy)||!history.every(validCopy)||new Set(images.map(image=>image.id)).size!==images.length
      ||!Array.isArray(documents)||new Set(documents.map(row=>row.id)).size!==documents.length
      ||!queue.every(item=>item?.ownerId===owner&&typeof item.entity==='string'&&typeof item.action==='string'))
    throw Error('救援文件条目无效。');
  let offset=4+size;
  const files:Original<Entry>[]=[];
  for(const row of images){
    if(!Number.isSafeInteger(row.bytes)||row.bytes<1||offset+row.bytes>raw.byteLength)throw Error('原图不完整。');
    const bytes=new Uint8Array(raw,offset,row.bytes);
    await checkBytes(row,bytes);
    files.push({row,bytes});offset+=row.bytes;
  }
  const originals:Original<NoteFileRef>[]=[];
  for(const row of documents){
    if(!Number.isSafeInteger(row.bytes)||row.bytes<0||offset+row.bytes>raw.byteLength)throw Error('附件不完整。');
    const bytes=new Uint8Array(raw,offset,row.bytes);
    await checkDocument(row,bytes);
    originals.push({row,bytes});offset+=row.bytes;
  }
  const index=new Map(documents.map(row=>[row.id,row]));
  for(const ref of references(manifest)){
    const row=index.get(ref.id);
    if(row&&(row.name!==ref.name||row.bytes!==ref.bytes||row.digest!==ref.digest))throw Error('本机稿与附件信息不符，请核对 '+row.name);
  }
  if(offset!==raw.byteLength)throw Error('文件长度不匹配。');
  return {files,documents:originals,manifest,receipt:await sha(new Uint8Array(raw))};
}

// Never re-enqueue an operation or restore an old upload/create key. Every record is a separate local copy.
export function rescueRecords({files,documents,manifest}:Rescue){
  const owner=manifest.owner;
  const mapped=new Map(files.map(({row})=>[row.id,crypto.randomUUID()]));
  const unused=new Set(mapped.keys());
  const media=new RegExp('(/media/)('+IMAGE_ID_SOURCE+')','g');
  const remap=(s:string)=>s.replace(media,(match,prefix,id)=>mapped.has(id)?prefix+mapped.get(id):match);
  const records:{key:string;value:Local|LocalFile}[]=files.map(({row,bytes})=>({
    key:accountStorageKey(imagePrefix+mapped.get(row.id),owner),
    value:{name:row.name,file:new File([bytes],row.name,{type:row.mime})}
  }));
  const fileIds=new Map(documents.map(({row})=>[row.id,crypto.randomUUID()]));
  const orphanIds=new Set(fileIds.keys());
  for(const {row,bytes} of documents)records.push({
    key:accountStorageKey(filePrefix+fileIds.get(row.id),owner),
    value:{name:row.name,digest:row.digest,file:new File([bytes],row.name,{type:'application/octet-stream'})}
  });
  const add=({form,tagsInput}:Copy)=>{
    for(const id of noteImageIds(form.content))unused.delete(id);
    const kind=isArticle(form.kind)?'article':form.kind;
    const content=replaceFileRefs(form.content,ref=>{
      const id=fileIds.get(ref.id);
      orphanIds.delete(ref.id);
      return fileMarkup({...ref,id:id??ref.id});
    });
    const copy=privateCopy({...form,content:remap(content)});
    copy.tagsInput=tagsInput;
    records.push({key:draftKey(owner,kind+'~'+crypto.randomUUID()),value:copy});
  };
  const memo=(title:string,content:string)=>add({form:{...initialForm('memo',false),title,content},tagsInput:''});
  manifest.drafts.forEach(add);
  manifest.history.forEach(add);
  for(const item of manifest.queue){
    const text=JSON.stringify(item,null,2).replace(/^/gm,'    ');
    memo('离线操作记录 · '+item.entity+' · '+item.action,text);
  }
  for(const {row} of files)if(unused.has(row.id))memo('待传原图 · '+row.name,'![原图](/media/'+row.id+')');
  for(const {row} of documents)if(orphanIds.has(row.id))memo('待传附件 · '+row.name,fileMarkup(row));
  return records;
}

export async function restoreRescue(rescue:Rescue){
  const owner=rescue.manifest.owner;
  guard(owner);
  const records=rescueRecords(rescue);
  const db=await openDatabase();
  try{
    guard(owner);
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('cache','readwrite'),store=tx.objectStore('cache');
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(Error(tx.error?.name==='ConstraintError'?'这份文件已经恢复过。':'恢复未完成，已取消本次写入。'));
      try{
        const updatedAt=Date.now();
        store.add({key:accountStorageKey('rescue-receipt:'+rescue.receipt,owner),value:true,updatedAt});
        for(const record of records)store.add({...record,updatedAt});
        store.count().onsuccess=()=>{if(accountIdFromToken(getCookie('token'))!==owner)tx.abort();};
      }catch{tx.abort();}
    });
    guard(owner);
    return records.length-rescue.files.length-rescue.documents.length;
  }finally{db.close();}
}
