import {getSyncQueue,type SyncItem} from '../../data/local-first';
import {dedupeRssItems} from './rss-identity';
import type {RssData,RssItem} from './model';

export type ReadTarget={id:number;externalId:string;revision:number};
export type RssPatch={read?:boolean;starred?:boolean};
export function cachedReadScope(items:RssItem[]):ReadTarget[]{
  return items.flatMap(({id,externalId,read,updatedAt})=>{
    const revision=updatedAt?Math.floor(new Date(updatedAt).getTime()/1000):NaN;
    return !read&&externalId&&Number.isSafeInteger(revision)?[{id,externalId,revision}]:[];
  });
}

export function applyRssActions(value:RssData, queue:Pick<SyncItem,'entity'|'action'|'payload'>[]):RssData {
  const updates=new Map<number,RssPatch>();
  const byId=new Map(value.items.map(item=>[item.id,item]));
  for(const action of queue){
    if(action.entity!=='rss'||('status' in action&&action.status==='conflict'))continue;
    if(action.action==='read-scope'){
      for(const entry of (action.payload as {entries:ReadTarget[]}).entries){
        const item=byId.get(entry.id);
        if(item?.externalId===entry.externalId&&item.updatedAt&&Math.floor(new Date(item.updatedAt).getTime()/1000)===entry.revision)
          updates.set(entry.id,{...updates.get(entry.id),read:true});
      }
    }
    if(action.action==='update'){
      const {id,patch,externalId}=action.payload as {id:number;patch:RssPatch;externalId?:string};
      if(!externalId||externalId===byId.get(id)?.externalId)updates.set(id,{...updates.get(id),...patch});
    }
  }
  if(!updates.size)return value;
  const counts={...value.counts};
  const items=value.items.map(item=>{
    const update=updates.get(item.id);
    if(!update)return item;
    const read=update.read===undefined?item.read:Number(update.read);
    const starred=update.starred===undefined?item.starred:Number(update.starred);
    counts.unread+=item.read-read;
    counts.starred+=starred-item.starred;
    return {...item,read,starred};
  });
  counts.unread=Math.max(0,counts.unread);
  counts.starred=Math.max(0,counts.starred);
  return {...value,items,counts};
}
export async function mergePendingRss(value:RssData,ownerId:number){
  return applyRssActions(value,await getSyncQueue(ownerId));
}

export function readableRssError(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  try { const value = JSON.parse(error.message) as { summary?: string; message?: string }; return value.summary || value.message || fallback; } catch { return error.message || fallback; }
}

export const formatBytes = (value: number) => value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB` : value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MB` : `${Math.max(0, value / 1024).toFixed(0)} KB`;
export const dedupeRss = (value: RssData): RssData => ({ ...value, items: dedupeRssItems(value.items) });
