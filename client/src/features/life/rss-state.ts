import {getSyncQueue} from '../../data/local-first';
import {dedupeRssItems} from './rss-identity';
import type {RssData} from './model';
export async function mergePendingRss(value: RssData, ownerId: number) {
  const updates=new Map<number,Partial<Pick<RssData['items'][number],'read'|'starred'>>>();
  for(const queued of await getSyncQueue(ownerId)){
    if(queued.entity!=='rss'||queued.action!=='update')continue;
    const {id,patch}=queued.payload as {id:number;patch:{read?:boolean;starred?:boolean}};
    const merged=updates.get(id)??{};
    if(patch.read!==undefined)merged.read=patch.read?1:0;
    if(patch.starred!==undefined)merged.starred=patch.starred?1:0;
    updates.set(id,merged);
  }
  if(!updates.size)return value;
  return {...value,items:value.items.map(item=>updates.has(item.id)?{...item,...updates.get(item.id)}:item)};

}

export function readableRssError(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  try { const value = JSON.parse(error.message) as { summary?: string; message?: string }; return value.summary || value.message || fallback; } catch { return error.message || fallback; }
}

export const formatBytes = (value: number) => value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB` : value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MB` : `${Math.max(0, value / 1024).toFixed(0)} KB`;
export const dedupeRss = (value: RssData): RssData => ({ ...value, items: dedupeRssItems(value.items) });
