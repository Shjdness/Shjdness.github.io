import {expect,it,vi} from 'vitest';
import {decodeRescue,encodeRescue,rescueRecords} from './note-rescue';
import {initialForm,type Local} from './note-drafts';
import {catalogHash,verifiedPrefix} from './media-check';
import {sha,pack} from './media-volume';
import {rehearse,volumePlan} from '../features/life/backup-drill';
import {BACKUP_TABLES,REPORT_BACKUP_TABLES,validateBackup} from '../features/life/backup-format';
vi.mock('./notes-api',()=>({notesFetch:vi.fn()}));

const bytes=new Uint8Array([137,80,78,71,13,10,26,10,1,2,3,4]);
const password='synthetic-rescue-password';
const ownerId=14;
async function item(){
  return {id:crypto.randomUUID(),name:'image.png',mime:'image/png',bytes:bytes.length,digest:await sha(bytes),createdAt:20,used:false,archived:false};
}

it('restores drafts and history privately with fresh ids and leaves queued operations inert',async()=>{
  const {id,name}=await item(),file=new File([bytes],name,{type:'image/png'});
  const form={...initialForm('article',false),title:'private',content:'![photo](/media/'+id+')'};
  const data={drafts:[{form,tagsInput:''}],history:[{form,tagsInput:''}],
    queue:[{ownerId,entity:'event' as const,action:'delete',createdAt:1,payload:{remove:true}}]};
  const archive=await encodeRescue(ownerId,data,[{id,name,file}],password);
  await expect(decodeRescue(archive,1,password)).rejects.toThrow('账号');
  await expect(decodeRescue(archive,ownerId,password+'x')).rejects.toThrow('口令');
  const bad=new Uint8Array(await archive.arrayBuffer());bad[bad.length-1]^=1;
  await expect(decodeRescue(new Blob([bad]),ownerId,password)).rejects.toThrow('损坏');
  const decoded=await decodeRescue(archive,ownerId,password);
  const records=rescueRecords(decoded);
  expect(records).toHaveLength(4);
  expect(new Set(records.map(row=>row.key)).size).toBe(4);
  expect(records.every(row=>row.key.startsWith('account:'+ownerId+':'))).toBe(true);
  const newId=records[0].key.split(':').pop();
  expect(newId).not.toEqual(id);
  for(const {value} of records.slice(1,3)){
    expect((value as Local).form).toMatchObject({kind:'article',draft:true,content:'![photo](/media/'+newId+')'});
    expect(value).not.toHaveProperty('attempt');
  }
  expect((records[3].value as Local).form.kind).toBe('memo');
  expect((records[3].value as Local).form.content).toContain('delete');
  decoded.manifest.drafts=[];decoded.manifest.history=[];
  const orphan=rescueRecords(decoded);
  expect((orphan[2].value as Local).form.content).toContain('![原图]');
});

it('resumes only an unchanged account and digest list within a day',async()=>{
  const row=await item(),list={ownerId,account:'user',items:[row]};
  const hash=await catalogHash(list),progress={key:hash,count:2,time:123};
  expect(verifiedPrefix(progress,hash,3,1000)).toBe(2);
  expect(verifiedPrefix(progress,hash,3,86401000)).toBe(0);
  expect(verifiedPrefix(progress,hash,2,1000)).toBe(0);
  expect(verifiedPrefix(progress,await catalogHash({...list,account:'other'}),3,1000)).toBe(0);
  expect(verifiedPrefix(progress,await catalogHash({...list,items:[{...row,digest:'changed'}]}),3,1000)).toBe(0);
});

it('rehearses image volumes before published feeds and events without touching the source',async()=>{
  const a=await item(),b=await item();
  const catalog={account:'user',ownerId,items:[a,b]};
  const data:Record<string,unknown[]>=Object.fromEntries([...BACKUP_TABLES,...REPORT_BACKUP_TABLES,'lifeEvents','lifeReportAnalyses'].map(name=>[name,[]]));
  data.feeds=[{uid:ownerId,id:1,kind:'article',draft:0,content:'![photo](/media/'+a.id+')'}];
  data.lifeEvents=[{id:crypto.randomUUID(),revision:crypto.randomUUID(),content:'event',category:'个人',notes:'',location:'',
    startAt:1800000000000,endAt:1800000001000,allDay:0,todoId:null,imageIds:[b.id],ownerId,deleted:0}];
  const counts=Object.fromEntries(Object.entries(data).map(([name,items])=>[name,items.length]));
  const backup=await validateBackup({data,counts,format:'shjdshy-personal-data',ownerId,version:6,exportedAt:new Date().toISOString(),
    sha256:await sha(new TextEncoder().encode(JSON.stringify(data)))},ownerId);
  const source=structuredClone(backup);
  const first=await pack(catalog,[a],password,async()=>bytes),second=await pack(catalog,[b],password,async()=>bytes);
  const attempt=(files:Blob[])=>rehearse(backup,catalog,files,password,()=>{});
  expect(await attempt([first])).toMatchObject({published:1,events:1,verified:1,referenced:2,missing:1,parts:[1]});
  await expect(attempt([first,first])).rejects.toThrow('重复');
  await expect(rehearse(backup,catalog,[first],password+'x',()=>{})).rejects.toThrow('口令');
  await expect(rehearse(backup,{...catalog,items:[{...a,digest:'changed'}]},[first],password,()=>{})).rejects.toThrow('冲突');
  await expect(rehearse(backup,catalog,[first],password,()=>{throw Error('stopped');})).rejects.toThrow('stopped');
  expect(await attempt([second,first])).toMatchObject({rows:2,events:1,verified:2,missing:0,parts:[]});
  expect(volumePlan(new Set([b.id,'absent']),{...catalog,items:[...Array(64).fill(a),b]})).toEqual({parts:[2],unknown:1});
  expect(backup).toEqual(source);
  data.feeds.push(data.feeds[0]);
  await expect(attempt([])).rejects.toThrow('重复');
});
