import {noteImageIds,maxNoteImages} from '../../../../server/src/utils/image';
import {unpack,volumes,type Catalog} from '../../page/media-volume';
import type {Backup} from './backup-format';

type Row=Record<string,unknown>;

export function references(backup:Backup){
  const ids=new Set<string>();
  let published=0;
  for(const value of backup.data.feeds){
    const row=value as Row;
    if(row?.uid!==backup.ownerId||typeof row.content!=='string')throw Error('正文所属账号或格式异常。');
    if((row.kind==='article'||row.kind==='essay')&&row.draft===0)published++;
    const found=noteImageIds(row.content);
    if(found.length>maxNoteImages)throw Error('正文图片引用超过上限。');
    for(const id of found)ids.add(id);
  }
  for(const event of backup.data.lifeEvents??[]){
    for(const id of (event as {imageIds?:string[]}).imageIds??[])ids.add(id);
  }
  return {ids,published};
}

export function volumePlan(ids:Set<string>,catalog:Catalog){
  const missing=new Set(ids),parts:number[]=[];
  volumes(catalog.items).forEach((part,n)=>{
    let needed=false;
    for(const row of part)if(missing.delete(row.id))needed=true;
    if(needed)parts.push(n+1);
  });
  return {parts,unknown:missing.size};
}

const keys:Record<string,string[]>={
  feedHashtags:['feedId','hashtagId'],lifeReportPreferences:['ownerId'],lifeReportAnalyses:['requestKey'],
  lifeCheckins:['recordDate'],lifeCheckinRevisions:['recordDate','revision'],lifeReportCheckinArchives:['reportId'],
  lifeReportCheckinAnalysisArchives:['reportId'],lifeReportBriefArchives:['reportId'],
};

function insertData(backup:Backup){
  const tables=new Map<string,Map<string,Row>>();
  let count=0;
  for(const [name,items] of Object.entries(backup.data)){
    const table=new Map<string,Row>();
    tables.set(name,table);
    for(const value of items){
      if(!value||typeof value!=='object'||Array.isArray(value))throw Error('数据记录格式不完整。');
      const row=value as Row;
      const owner=name==='feeds'?row.uid:name==='comments'||name==='appearancePreferences'?row.userId:
        name==='feedHashtags'||name==='hashtags'?backup.ownerId:row.ownerId;
      if(owner!==backup.ownerId)throw Error('数据记录与当前账号不符。');
      const key=name==='lifeCheckinDraftCopies'?[table.size]:(keys[name]??['id']).map(field=>row[field]);
      if(key.some(id=>!(Number.isSafeInteger(id)||typeof id==='string'&&id)))throw Error('数据记录缺少编号。');
      const id=JSON.stringify(key);
      if(table.has(id))throw Error('检测到重复记录，已中止演练。');
      table.set(id,row);
    }
    count+=table.size;
  }
  const links=[['feedHashtags','feedId','feeds'],['feedHashtags','hashtagId','hashtags'],['habitLogs','habitId','habits'],
    ['dailyBasics','todoId','lifeTodos'],['pomodoroSessions','todoId','lifeTodos'],['lifeEvents','todoId','lifeTodos'],
    ['rssItems','subscriptionId','rssSubscriptions']];
  for(const [source,field,target] of links){
    for(const row of tables.get(source)?.values()??[]){
      if(row[field]!=null&&!tables.get(target)?.has(JSON.stringify([row[field]])))throw Error('数据存在缺失的关联记录。');
    }
  }
  return count;
}

// The caller has already authenticated and validated the decrypted data envelope.
// Each run starts from empty memory. Keep only verified image metadata between volumes.
export async function rehearse(backup:Backup,catalog:Catalog,files:Blob[],password:string,guard:()=>void){
  guard();
  if(catalog.ownerId!==backup.ownerId)throw Error('图片清单所属账号不符。');
  const current=new Map(catalog.items.map(row=>[row.id,row.digest]));
  const originals=new Map<string,string>();
  for(const file of files){
    guard();
    const entries=await unpack(file,password,catalog.account,backup.ownerId);
    guard();
    for(const {row} of entries){
      if(current.has(row.id)&&current.get(row.id)!==row.digest||originals.has(row.id)&&originals.get(row.id)!==row.digest)
        throw Error('同一编号的原图内容冲突。');
      if(originals.has(row.id))throw Error('分卷中有重复原图，请重新选择文件。');
      originals.set(row.id,row.digest);
    }
  }
  const rows=insertData(backup);
  const {ids,published}=references(backup);
  const missing=new Set([...ids].filter(id=>!originals.has(id)));
  return {rows,published,events:backup.data.lifeEvents?.length??0,verified:originals.size,
    referenced:ids.size,missing:missing.size,...volumePlan(missing,catalog)};
}
