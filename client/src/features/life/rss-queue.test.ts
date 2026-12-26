import {beforeEach,describe,expect,it,vi} from 'vitest';
import {applyRssActions,cachedReadScope} from './rss-state';
import {processSyncQueue,SyncRequestError,type SyncItem} from '../../data/local-first';
import {sendQueuedMutation} from './sync';
import {lifeApi,type RssData,type RssItem} from './model';

const identity=vi.hoisted(()=>({owner:1}));
vi.mock('typescript-cookie',()=>({getCookie:()=>`x.${btoa(JSON.stringify({id:identity.owner}))}.x`}));
vi.mock('./model',()=>({lifeApi:vi.fn()}));
const api=vi.mocked(lifeApi);
const items=Array.from({length:7},(_,i)=>({
  id:i+1,externalId:'video'+i,updatedAt:'2026-01-01T00:00:00Z',read:0,starred:0
} as RssItem));
const library:RssData={subscriptions:[],items,counts:{all:7,unread:7,starred:0}};
const entries=cachedReadScope(items.slice(0,5));
const batch:SyncItem={id:1,entity:'rss',ownerId:1,action:'read-scope',payload:{entries},createdAt:1,retryCount:0,status:'pending'};
const restore:SyncItem={...batch,id:2,action:'update',payload:{id:2,externalId:'video1',patch:{read:false}}};
const storage=()=>({markSyncing:vi.fn(),remove:vi.fn(),markFailed:vi.fn()});

describe('RSS read scope and account queue',()=>{
  beforeEach(()=>{identity.owner=1;api.mockReset();});
  it('applies only the confirmed five, then preserves a later unread and a separate star',()=>{
    const first=applyRssActions(library,[batch]);
    expect(first.counts.unread).toBe(2);
    const after=applyRssActions(first,[batch,restore,{...restore,payload:{id:2,patch:{starred:true}}}]);
    expect(after.items.filter(item=>!item.read).map(item=>item.id)).toEqual([2,6,7]);
    expect(after.counts).toEqual({all:7,unread:3,starred:1});
    expect(library.counts.unread).toBe(7);
  });
  it('skips missing identifiers, changed revisions and reused IDs',()=>{
    expect(cachedReadScope([{...items[0],externalId:''},{...items[1],updatedAt:undefined},{...items[2],read:1}])).toEqual([]);
    const changed=[{...items[0],updatedAt:'2026-01-01T00:00:01Z'},{...items[1],externalId:'reused'},...items.slice(2)];
    expect(applyRssActions({...library,items:changed},[batch]).counts.unread).toBe(4);
  });
  it('keeps an old unbounded command untouched, delivering later changes in order',async()=>{
    const saved=storage();
    const old={...batch,id:3,action:'mark-all-read',payload:{}};
    api.mockResolvedValueOnce({acknowledged:5}).mockResolvedValueOnce('OK');
    await processSyncQueue([old,batch,restore],true,sendQueuedMutation,saved);
    expect(api.mock.calls.map(([path])=>path)).toEqual(['/rss/items/read-scope','/rss/items/2']);
    expect(saved.remove.mock.calls).toEqual([[1],[2]]);
    expect(saved.markSyncing).not.toHaveBeenCalledWith(old);
    await expect(sendQueuedMutation(old)).rejects.toThrow('重新选择');
  });
  it('does not overtake an unconfirmed write, even on a partial second batch',async()=>{
    const saved=storage();
    const large=Array.from({length:401},(_,i)=>({...entries[0],id:i+1}));
    api.mockResolvedValueOnce({acknowledged:400}).mockResolvedValueOnce({acknowledged:0});
    const result=await processSyncQueue([{...batch,payload:{entries:large}},restore],true,sendQueuedMutation,saved);
    expect(result.failed).toBe(1);
    expect(api.mock.calls.map(([,init])=>JSON.parse(String(init?.body)).entries.length)).toEqual([400,1]);
    expect(saved.remove).not.toHaveBeenCalled();
    expect(saved.markFailed).toHaveBeenCalledTimes(1);
  });
  it('halts the queue when authentication or server retry instructions intervene',async()=>{
    for(const status of [401,403,429]){
      api.mockReset().mockRejectedValueOnce(new SyncRequestError('retry',status,1234));
      const result=await processSyncQueue([batch,{...restore,entity:'todo'}],true,sendQueuedMutation,storage());
      expect(result).toMatchObject(status===429?{retryAt:1234}:{authRequired:true});
      expect(api).toHaveBeenCalledTimes(1);
    }
  });
  it('does not continue a batch in a different account',async()=>{
    api.mockImplementationOnce(async()=>{identity.owner=2;return {acknowledged:400};});
    await expect(sendQueuedMutation({...batch,payload:{entries:Array(401).fill(entries[0])}})).rejects.toThrow('账号已切换');
    expect(api).toHaveBeenCalledTimes(1);
  });
  it('observes server retry timing across tabs after the lock is released',async()=>{
    const saved=storage(),retryAt=Date.now()+60_000;
    api.mockRejectedValueOnce(new SyncRequestError('limited',429,retryAt));
    await processSyncQueue([batch],true,sendQueuedMutation,saved);
    const paused={...saved.markFailed.mock.calls[0][0],status:'failed'};
    expect(paused.retryAt).toBe(retryAt);
    const result=await processSyncQueue([paused,restore],true,sendQueuedMutation,saved);
    expect(result.retryAt).toBe(retryAt);
    expect(api).toHaveBeenCalledTimes(1);
  });
});
