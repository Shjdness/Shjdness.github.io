import { getCookie } from 'typescript-cookie';

export type SyncEntity = 'event' | 'habit' | 'note' | 'basic' | 'todo' | 'pomodoro' | 'rss';
export type SyncItem = { id?: number; ownerId?: number; entity: SyncEntity; action: string; payload: unknown; createdAt: number; retryCount: number; status: 'pending' | 'syncing' | 'failed' | 'conflict'; lastError?: string; remote?: unknown };
export class SyncConflictError extends Error {constructor(public remote:unknown) {super('云端已有不同版本；本地内容已保留，请展开冲突处理');}}
export class SyncPauseError extends Error {constructor(message:string,public retryAt:number) {super(message);}}
export const currentWritePause = () => Number(localStorage.getItem(`account:${currentAccountId()}:write-pause`)||0);
export function pauseWrites(until:number, ownerId = currentAccountId()) {
  if (!Number.isSafeInteger(ownerId) || !ownerId || ownerId <= 0) return;
  localStorage.setItem(`account:${ownerId}:write-pause`,String(until));
}
type CacheValue<T> = { key: string; value: T; updatedAt: number };

const DB_NAME = 'shjdshy-life';
const DB_VERSION = 2;
const CHANGE_EVENT = 'shjdshy-local-change';

export function accountIdFromToken(token?: string) {
  if (!token) return null;
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return Number.isSafeInteger(decoded.id) && decoded.id > 0 ? decoded.id as number : null;
  } catch { return null; }
}

const currentAccountId = () => accountIdFromToken(getCookie('token'));
export const accountStorageKey = (key: string, ownerId: number) => `account:${ownerId}:${key}`;
const scopedCacheKey = (key: string, ownerId = currentAccountId()) => {
  if (!key.startsWith('life:')) return key;
  return ownerId ? accountStorageKey(key, ownerId) : null;
};

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('cache')) db.createObjectStore('cache', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('sync_queue')) db.createObjectStore('sync_queue', { keyPath: 'id', autoIncrement: true });
      request.transaction?.objectStore('cache').delete('static:life-guide');
      if (db.objectStoreNames.contains('saved_advice')) db.deleteObjectStore('saved_advice');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeRequest<T>(storeName: string, mode: IDBTransactionMode, operation: (store: IDBObjectStore, transaction: IDBTransaction) => IDBRequest<T>, extraStores: string[] = []) {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction([storeName, ...extraStores], mode);
    const request = operation(transaction.objectStore(storeName), transaction);
    let result:T;
    request.onsuccess = () => {result=request.result;};
    request.onerror = () => reject(request.error);
    transaction.onabort = () => {db.close();reject(transaction.error || new Error('本机保存未提交，请保留页面并重试'));};
    transaction.onerror = () => reject(transaction.error);
    transaction.oncomplete = () => {db.close();resolve(result);};
  });
}

export const withTimeout = <T>(promise: Promise<T>, ms = 3000) => Promise.race<T>([
  promise,
  new Promise<T>((_, reject) => window.setTimeout(() => reject(new Error('请求超时，已使用本地数据')), ms)),
]);

export async function pendingMedia(owner:number){
  const found=new Set<string>();
  const scan=(value:unknown)=>{
    for(const id of JSON.stringify(value??null).match(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi)??[])found.add(id.toLowerCase());
  };
  scan(await getSyncQueue(owner));
  const prefix=accountStorageKey('blog-note-draft:',owner);
  await storeRequest('cache','readonly',store=>{
    const cursor=store.openCursor();
    cursor.addEventListener('success',()=>{
      const entry=cursor.result;
      if(!entry)return;
      const k=String(entry.key);
      if(k.startsWith(prefix)||k.startsWith('blog-note-draft:'))scan(entry.value.value);
      entry.continue();
    });
    return store.count();
  });
  for(let i=0;i<localStorage.length;i++){
    const k=localStorage.key(i);
    if(k&&/draft|writing/i.test(k))scan(localStorage.getItem(k));
  }
  return found;
}

export async function getCached<T>(key: string, ownerId = currentAccountId()) {
  const scopedKey = scopedCacheKey(key, ownerId);
  if (!scopedKey) return null;
  const record = await storeRequest<CacheValue<T> | undefined>('cache', 'readonly', store => store.get(scopedKey));
  return record || null;
}

export function readAccountCacheRange<T>(ownerId:number,prefix:string) {
  const start=accountStorageKey(prefix,ownerId);
  return storeRequest<CacheValue<T>[]>('cache','readonly',store=>
    store.getAll(IDBKeyRange.bound(start,start+'\uffff')));
}

export async function setCached<T>(key: string, value: T, ownerId = currentAccountId()) {
  const scopedKey = scopedCacheKey(key, ownerId);
  if (!scopedKey) throw new Error('Authenticated account required for private cache');
  await storeRequest('cache', 'readwrite', store => store.put({ key: scopedKey, value, updatedAt: Date.now() }));
}

// Commit acknowledged edits before dropping the queue entry, even if the
// follow-up GET is unavailable. Only touch this account's month snapshots.
export async function patchEventMonths(owner:number, change:import('../../../server/src/utils/life-events').EventChange) {
  const prefix=accountStorageKey('life:events:',owner);
  await storeRequest('cache','readwrite',store=>{
    const cursor=store.openCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'));
    cursor.addEventListener('success',()=>{
      const entry=cursor.result;
      if(!entry)return;
      const record=entry.value;
      const month=String(entry.key).slice(prefix.length);
      const first=Date.parse(month+'-01'),end=new Date(first);
      end.setUTCMonth(end.getUTCMonth()+1);
      const events=record.value.events.filter((e:{id:string})=>e.id!==change.id);
      const include=!change.remove&&change.startAt<end.getTime()-28800000&&(change.endAt>first-28800000||!!change.repeatRule&&change.repeatRule!=='none'&&(change.repeatUntil??Infinity)>=first-28800000-86400000);
      if(include||events.length!==record.value.events.length){
        if(include)events.push(change);
        entry.update({...record,value:{...record.value,events}});
      }
      entry.continue();
    });
    // continue() switches a cursor request back to pending during success.
    // Let storeRequest observe a separate, one-shot request on this transaction.
    return store.count(IDBKeyRange.only(prefix));
  });
}

export async function setCachedIfEmpty<T>(key: string, value: T, ownerId:number) {
  const scopedKey = scopedCacheKey(key,ownerId);
  if (!scopedKey) throw new Error('Authenticated account required for private cache');
  const previous=await storeRequest<CacheValue<T>|undefined>('cache','readwrite',store=>{
    const read=store.get(scopedKey);
    read.addEventListener('success',()=>{
      if (read.result?.value==null) store.put({key:scopedKey,value,updatedAt:Date.now()});
    });
    return read;
  });
  return previous?.value==null;
}

export async function clearLegacyRssCaches() {
  const ownerId = currentAccountId();
  const scopedPrefix = ownerId ? accountStorageKey('life:rss:', ownerId) : '';
  const keys = await storeRequest<IDBValidKey[]>('cache', 'readonly', store => store.getAllKeys());
  for (const key of keys) {
    if (typeof key === 'string' && ((key.startsWith('life:rss:') && !key.startsWith('life:rss:youtube:v4:')) || (scopedPrefix && key.startsWith(scopedPrefix) && !key.startsWith(`${scopedPrefix}youtube:v4:`)))) {
      await storeRequest('cache', 'readwrite', store => store.delete(key));
    }
  }
}

export async function enqueueMutation<T = never>(
  entity: SyncEntity, action: string, payload: unknown, ownerId = currentAccountId(),
  snapshot?: { key: string; value: unknown; related?: { key: string; update: (value: T) => T } },
) {
  if (!Number.isSafeInteger(ownerId) || !ownerId || ownerId <= 0) throw new Error('Authenticated account required for offline write');
  await storeRequest('sync_queue', 'readwrite', (store, transaction) => {
    const now = Date.now();
    if (snapshot) {
      const cache = transaction.objectStore('cache');
      cache.put({
        key: accountStorageKey(snapshot.key, ownerId), value: snapshot.value, updatedAt: now,
      });
      if (snapshot.related) {
        const { key, update } = snapshot.related;
        const request = cache.get(accountStorageKey(key, ownerId));
        request.onsuccess = () => {
          const record: CacheValue<T> | undefined = request.result;
          if (record) cache.put({ ...record, value: update(record.value), updatedAt: now });
        };
      }
    }
    return store.add({ ownerId, entity, action, payload, createdAt: now, retryCount: 0, status: 'pending' } satisfies SyncItem);
  }, snapshot ? ['cache'] : []);
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}

export async function getSyncQueue(ownerId = currentAccountId()) {
  if (!ownerId) return [];
  const queue = await storeRequest<SyncItem[]>('sync_queue', 'readonly', store => store.getAll());
  return queueForAccount(queue, ownerId);
}

export const queueForAccount = (queue: SyncItem[], ownerId: number) => queue.filter(item => item.ownerId === ownerId);

export async function getLegacySyncQueueCount() {
  const queue = await storeRequest<SyncItem[]>('sync_queue', 'readonly', store => store.getAll());
  return queue.filter(item => item.ownerId === undefined).length;
}

export type SyncResult = { total: number; synced: number; failed: number; offline: boolean };

type SyncQueueStorage = {
  markSyncing: (item: SyncItem) => Promise<void>;
  remove: (id: number) => Promise<void>;
  markFailed: (item: SyncItem, error: string) => Promise<void>;
};

export async function processSyncQueue(
  queue: SyncItem[],
  online: boolean,
  send: (item: SyncItem) => Promise<boolean>,
  storage: SyncQueueStorage,
): Promise<SyncResult> {
  if (!online) return { total: queue.length, synced: 0, failed: queue.length, offline: true };
  let synced = 0;
  let failed = 0;
  for (const item of queue) {
    if (!item.id) continue;
    if(item.status==='conflict') {failed++;continue;}
    try {
      await storage.markSyncing(item);
      if (await send(item)) {
        await storage.remove(item.id);
        synced += 1;
      } else {
        await storage.markFailed(item, '服务器未确认写入');
        failed += 1;
      }
    } catch (error) {
      await storage.markFailed(error instanceof SyncConflictError ? {...item,status:'conflict',remote:error.remote}:item, error instanceof Error ? error.message.slice(0, 240) : '同步失败');
      failed += 1;
      if(error instanceof SyncPauseError)break;
    }
  }
  return { total: queue.length, synced, failed, offline: false };
}

export async function flushSyncQueue(send: (item: SyncItem) => Promise<boolean>): Promise<SyncResult> {
  const ownerId=currentAccountId();
  const run=async()=>flushOwnedQueue(send,ownerId);
  return navigator.locks && ownerId ? navigator.locks.request(`life-sync:${ownerId}`,run) : run();
}

async function flushOwnedQueue(send:(item:SyncItem)=>Promise<boolean>,ownerId:number|null):Promise<SyncResult> {
  if(currentAccountId()!==ownerId)throw Error('账号已切换，原账号离线记录已保留');
  const queue = await getSyncQueue();
  if (!queue.length) return { total: 0, synced: 0, failed: 0, offline: !navigator.onLine };
  const result = await processSyncQueue(queue, navigator.onLine, send, {
    markSyncing: async item => { await storeRequest('sync_queue', 'readwrite', store => store.put({ ...item, status: 'syncing', lastError: undefined })); },
    remove: async id => { await storeRequest('sync_queue', 'readwrite', store => store.delete(id)); },
    markFailed: async (item, lastError) => { await storeRequest('sync_queue', 'readwrite', store => store.put({ ...item, retryCount: item.retryCount + 1, status: item.status==='conflict'?'conflict':'failed', lastError })); },
  });
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  return result;
}

export async function resolveSyncConflict(item:SyncItem,useLocal:boolean,send:(payload:any)=>Promise<void>) {
  if(item.ownerId!==currentAccountId()||item.status!=='conflict'||!item.id)throw Error('请使用原账号处理冲突');
  // Archive first, including discarded versions; never clear the pending store.
  await setCached(`life:conflict-archive:${item.id}`,item);
  if(item.ownerId!==currentAccountId())throw Error('账号已切换，原始记录已保留');
  if(useLocal) {
    try {await send(item.payload);}
    catch(error) {
      if(error instanceof SyncConflictError) {
        await storeRequest('sync_queue','readwrite',store=>store.put({...item,remote:error.remote}));
        window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
      }
      throw error;
    }
  }
  if(item.ownerId!==currentAccountId())throw Error('账号已切换，原始记录已保留');
  await storeRequest('sync_queue','readwrite',store=>store.delete(item.id!));
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}

export const onLocalChange = (listener: () => void) => {
  window.addEventListener(CHANGE_EVENT, listener);
  return () => window.removeEventListener(CHANGE_EVENT, listener);
};
