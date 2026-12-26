import { getCookie } from 'typescript-cookie';
import { patchEventMonths, accountIdFromToken, SyncConflictError, getCached, getSyncQueue, setCached, enqueueMutation, type SyncEntity, type SyncItem } from '../../data/local-first';
import type { DailyBasic, DailyNote, Habit, Log, TodoType } from './model';
import { lifeApi } from './model';

export async function sendQueuedMutation(item: { ownerId?:number; entity: string; action: string; payload: unknown }) {
  const account=accountIdFromToken(getCookie('token'));
  if(item.ownerId!==undefined && item.ownerId!==account)throw Error('账号已切换，离线记录已保留');
  const sendApi:typeof lifeApi=async(...args)=>{
    if(accountIdFromToken(getCookie('token'))!==account)throw Error('账号已切换，离线记录已保留');
    const result=await lifeApi(...args);
    if(accountIdFromToken(getCookie('token'))!==account)throw Error('账号已切换，离线记录已保留');
    return result as any;
  };
  if(item.entity==='event'){
    const change=item.payload as import('../../../../server/src/utils/life-events').EventChange;
    if(!change.remove&&change.imageIds?.length){
      const token=getCookie('token');
      if(!account||!token)throw Error('请重新登录后同步附件');
      const {uploadImageIds}=await import('../../page/note-media');
      await uploadImageIds(account,token,change.imageIds);
    }
    const result=await sendApi<{revision:string}>('/life/events',{method:'POST',body:JSON.stringify(change)});
    if(!account||result?.revision!==change.revision)return false;
    await patchEventMonths(account,change);
    return true;
  }
  if (item.entity === 'habit' && item.action === 'create') {
    const payload = item.payload as { localId: number; name: string; description?: string; color?: string; clientKey: string };
    const data = await sendApi<{ insertedId: number }>('/habit', { method: 'POST', body: JSON.stringify({ name: payload.name, description: payload.description, color: payload.color, clientKey: payload.clientKey }) });
    if (!data?.insertedId) return false;
    await rememberLocalId('life:habit-id-map', payload.localId, data.insertedId, account);
    return true;
  }
  if (item.entity === 'habit' && (item.action === 'update' || item.action === 'archive')) {
    const payload = item.payload as { id: number; patch: { name?: string; description?: string; color?: string; active?: boolean } };
    const id = await resolveHabitId(payload.id);
    await sendApi(`/habit/${id}`, { method: 'POST', body: JSON.stringify(payload.patch) });
    return true;
  }
  if (item.entity === 'habit' && item.action === 'delete') {
    const payload = item.payload as { id: number };
    const id = await resolveHabitId(payload.id);
    await sendApi(`/habit/${id}`, { method: 'DELETE' });
    return true;
  }
  if (item.entity === 'habit' && item.action === 'toggle') {
    const payload = item.payload as { id: number; date: string; completed: boolean };
    const id = await resolveHabitId(payload.id);
    await sendApi(`/habit/${id}/toggle`, { method: 'POST', body: JSON.stringify({ date: payload.date, completed: payload.completed }) });
    return true;
  }
  if (item.entity === 'note' && item.action === 'save') {
    const payload = item.payload as { date: string; content: string; updatedAt: string };
    const result=await sendApi<{saved:boolean;note:unknown}>(`/life/notes/${payload.date}`, { method: 'POST', body: JSON.stringify({ content: payload.content, updatedAt: payload.updatedAt }) });
    if(result?.saved!==true)throw new SyncConflictError(result?.note);
    return true;
  }
  if (item.entity === 'note' && item.action === 'delete') {
    const payload = item.payload as { date: string };
    await sendApi(`/life/notes/${payload.date}`, { method: 'DELETE' });
    return true;
  }
  if (item.entity === 'basic') {
    const payload = item.payload as { localId?: number; id?: number; date?: string; content?: string; completed?: boolean; sortOrder?: number; clientKey?: string;todoId?:number|null };
    if (item.action === 'create') {
      const result = await sendApi<{ insertedId: number }>('/life/basics', { method: 'POST', body: JSON.stringify({ date: payload.date, content: payload.content, sortOrder: payload.sortOrder, clientKey: payload.clientKey,todoId:payload.todoId }) });
      if (!result.insertedId || payload.localId === undefined) return false;
      await rememberLocalId('life:basic-id-map', payload.localId, result.insertedId, account);
      return true;
    }
    const id = await resolveBasicId(payload.id || 0);
    if (item.action === 'delete') await sendApi(`/life/basics/${id}`, { method: 'DELETE' });
    else await sendApi(`/life/basics/${id}`, { method: 'POST', body: JSON.stringify({ content: payload.content, completed: payload.completed, sortOrder: payload.sortOrder }) });
    return true;
  }
  if (item.entity === 'todo') {
    const payload = item.payload as { localId?: number; id?: number; content?: string; type?: TodoType; completed?: boolean; clientKey?: string; deadlineAt?: string | null; completedAt?: string | null; sortOrder?: number };
    if (item.action === 'create') {
      const { localId: _localId, id: _id, ...body } = payload;
      const result = await sendApi<{ insertedId: number }>('/life/todos', { method: 'POST', body: JSON.stringify(body) });
      if (!result.insertedId || payload.localId === undefined) return false;
      await rememberLocalId('life:todo-id-map', payload.localId, result.insertedId, account);
      return true;
    }
    const id = await resolveTodoId(payload.id || 0);
    if (item.action === 'delete') await sendApi(`/life/todos/${id}`, { method: 'DELETE' });
    else {
      const { localId: _localId, id: _id, clientKey: _key, ...body } = payload;
      await sendApi(`/life/todos/${id}`, { method: 'POST', body: JSON.stringify(body) });
    }
    return true;
  }
  if (item.entity === 'pomodoro' && item.action === 'create') {
    const payload = item.payload as { startedAt: string; focusMinutes?: number; todoClientKey?: string };
    if ((payload.focusMinutes || 0) < 5) return true;
    if (payload.todoClientKey && (await getSyncQueue()).some(queued => queued.entity === 'todo' && queued.action === 'create' && (queued.payload as { clientKey?: string }).clientKey === payload.todoClientKey)) {
      throw new Error('关联待办尚未同步，番茄钟记录等待重试');
    }
    await sendApi('/pomodoro/sessions', { method: 'POST', body: JSON.stringify(item.payload) });
    return true;
  }
  if (item.entity === 'rss' && item.action === 'update') {
    const {id,externalId,patch} = item.payload as {id:number;externalId?:string;patch:{read?:boolean;starred?:boolean}};
    if(!Number.isSafeInteger(id)||id<=0)throw Error('请核对 RSS 条目标识');
    const result=await sendApi(`/rss/items/${id}`, {method:'POST',body:JSON.stringify({...patch,externalId})});
    return result==='OK';
  }
  if (item.entity === 'rss' && item.action === 'read-scope') {
    const {entries}=item.payload as {entries:unknown[]};
    if(!Array.isArray(entries)||!entries.length)throw Error('请重新选择未读范围');
    for(let i=0;i<entries.length;i+=400){
      const batch=entries.slice(i,i+400);
      const result=await sendApi<{acknowledged:number}>('/rss/items/read-scope',{method:'POST',body:JSON.stringify({ownerId:account,entries:batch})});
      if(result?.acknowledged!==batch.length)return false;
    }
    return true;
  }
  if(item.entity==='rss'&&item.action==='mark-all-read')throw Error('旧版操作未指定范围，请在 RSS 中重新选择');
  throw new Error(`Unsupported queued mutation: ${item.entity}/${item.action}`);
}

export async function resolveHabitId(id: number) {
  if (id >= 0) return id;
  const mapping = (await getCached<Record<string, number>>('life:habit-id-map'))?.value || {};
  if (!mapping[String(id)]) throw new Error('Habit is waiting to be created');
  return mapping[String(id)];
}

export async function resolveBasicId(id: number) {
  if (id >= 0) return id;
  const mapping = (await getCached<Record<string, number>>('life:basic-id-map'))?.value || {};
  if (!mapping[String(id)]) throw new Error('Today item is waiting to be created');
  return mapping[String(id)];
}

export async function resolveTodoId(id: number) {
  if (id >= 0) return id;
  const mapping = (await getCached<Record<string, number>>('life:todo-id-map'))?.value || {};
  if (!mapping[String(id)]) throw new Error('Todo is waiting to be created');
  return mapping[String(id)];
}

export function assertCurrentAccount(expectedOwnerId?: number | null) {
  if (expectedOwnerId !== undefined && accountIdFromToken(getCookie('token')) !== expectedOwnerId) throw Error('账号已切换，离线记录已保留');
}

export async function createForAccount<T>({ ownerId, entity, payload, persist, send, apply }: {
  ownerId: number; entity: SyncEntity; payload: unknown;
  persist: () => Promise<unknown>; send: () => Promise<T>; apply: (value: T) => Promise<unknown>;
}) {
  try {
    assertCurrentAccount(ownerId);
    await persist();
    assertCurrentAccount(ownerId);
    const result = await send();
    assertCurrentAccount(ownerId);
    await apply(result);
    assertCurrentAccount(ownerId);
    return true;
  } catch {
    await enqueueMutation(entity, 'create', payload, ownerId);
    return false;
  }
}

export async function rememberLocalId(cacheKey: string, localId: number, cloudId: number, expectedOwnerId?: number | null) {
  const assertAccount = () => assertCurrentAccount(expectedOwnerId);
  assertAccount();
  const mapping = (await getCached<Record<string, number>>(cacheKey))?.value || {};
  assertAccount();
  mapping[String(localId)] = cloudId;
  await setCached(cacheKey, mapping);
  assertAccount();
}

export function normalizeBasics(values: DailyBasic[]) {
  const unique = new Map<string, DailyBasic>();
  for (const value of values) {
    const key = `${value.date}:${value.content.trim().replace(/\s+/g, ' ').toLowerCase()}`;
    const current = unique.get(key);
    if (!current || (current.id < 0 && value.id >= 0)) unique.set(key, value);
  }
  return [...unique.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

export async function mergePendingBasics(date: string, cloud: DailyBasic[], cached: DailyBasic[] = []) {
  const ownerId = accountIdFromToken(getCookie('token'));
  const queue = await getSyncQueue(ownerId);
  const [day] = await mergePendingBasicDays([date], cloud, cached, ownerId, queue);
  return day;
}

export async function mergePendingBasicDays(dates: string[], cloud: DailyBasic[], cached: DailyBasic[], ownerId: number | null, pending: SyncItem[]) {
  const queue = pending.filter(item => item.entity === 'basic');
  const mapping = queue.length ? (await getCached<Record<string, number>>('life:basic-id-map', ownerId))?.value || {} : {};
  return dates.map(date => replayBasicDay(date, cloud, cached, queue, mapping));
}

function replayBasicDay(date: string, cloud: DailyBasic[], cached: DailyBasic[], queue: SyncItem[], mapping: Record<string, number>) {
  const dayCloud = normalizeBasics(cloud.filter(value => value.date === date));
  if (!queue.length) return dayCloud;
  const dayCached = normalizeBasics(cached.filter(value => value.date === date));
  let result = [...dayCloud];
  for (const item of queue) {
    const payload = item.payload as { localId?: number; id?: number; date?: string; content?: string; completed?: boolean; sortOrder?: number; clientKey?: string };
    if (item.action === 'create' && payload.date === date && payload.localId !== undefined) {
      const mappedId = mapping[String(payload.localId)];
      const alreadyCloud = result.some(value => value.clientKey === payload.clientKey || value.id === mappedId);
      if (!alreadyCloud) {
        const local = dayCached.find(value => value.id === payload.localId || value.clientKey === payload.clientKey);
        result.push(local || { id: payload.localId, date, content: payload.content || '', completed: 0, sortOrder: payload.sortOrder || 0, clientKey: payload.clientKey,todoId:(item.payload as DailyBasic).todoId });
      }
      continue;
    }
    if (payload.id === undefined) continue;
    const mappedId = payload.id < 0 ? mapping[String(payload.id)] : payload.id;
    const targetId = mappedId || payload.id;
    if (item.action === 'delete') result = result.filter(value => value.id !== targetId && value.id !== payload.id);
    if (item.action === 'update') {
      const local = dayCached.find(value => value.id === payload.id || value.id === targetId);
      if (!result.some(value => value.id === targetId) && local?.date === date) result.push(local);
      result = result.map(value => value.id === targetId || value.id === payload.id ? { ...value, ...(payload.content === undefined ? {} : { content: payload.content }), ...(payload.completed === undefined ? {} : { completed: payload.completed ? 1 : 0 }), ...(payload.sortOrder === undefined ? {} : { sortOrder: payload.sortOrder }) } : value);
    }
  }
  return normalizeBasics(result.filter(value => value.date === date));
}

export async function mergePendingHabitData(
  cloud: { habits: Habit[]; logs: Log[]; notes: DailyNote[] },
  cached: { habits: Habit[]; logs: Log[]; notes: DailyNote[] } | null,
  ownerId?: number,
  pending?: SyncItem[],
) {
  const queue = pending ?? await getSyncQueue(ownerId);
  if (!queue.length) return cloud;
  const mapping = (await getCached<Record<string, number>>('life:habit-id-map', ownerId))?.value || {};
  let habits = [...cloud.habits]; let logs = [...cloud.logs]; let notes = [...cloud.notes];
  for (const queued of queue) {
    if (queued.entity === 'habit' && queued.action === 'create') {
      const payload = queued.payload as { localId: number; name: string; description?: string; color?: string; clientKey: string };
      const cloudId = mapping[String(payload.localId)];
      if (!habits.some(value => value.id === cloudId || value.clientKey === payload.clientKey)) {
        habits.unshift(cached?.habits.find(value => value.id === payload.localId || value.clientKey === payload.clientKey) || { id: payload.localId, name: payload.name, description: payload.description || '', color: payload.color || '#e11d62', active: 1, clientKey: payload.clientKey });
      }
    }
    if (queued.entity === 'habit' && (queued.action === 'update' || queued.action === 'archive')) {
      const payload = queued.payload as { id: number; patch: { name?: string; description?: string; color?: string; active?: boolean } };
      const id = payload.id < 0 ? mapping[String(payload.id)] || payload.id : payload.id;
      if (!habits.some(value => value.id === id)) { const local = cached?.habits.find(value => value.id === payload.id); if (local) habits.push(local); }
      habits = habits.map(value => value.id === id || value.id === payload.id ? { ...value, ...payload.patch, active: payload.patch.active === undefined ? value.active : payload.patch.active ? 1 : 0 } : value);
    }
    if (queued.entity === 'habit' && queued.action === 'delete') {
      const payload = queued.payload as { id: number };
      const id = payload.id < 0 ? mapping[String(payload.id)] || payload.id : payload.id;
      habits = habits.filter(value => value.id !== id && value.id !== payload.id);
      logs = logs.filter(value => value.habitId !== id && value.habitId !== payload.id);
    }
    if (queued.entity === 'habit' && queued.action === 'toggle') {
      const payload = queued.payload as { id: number; date: string; completed: boolean };
      const id = payload.id < 0 ? mapping[String(payload.id)] || payload.id : payload.id;
      logs = [...logs.filter(value => !(value.habitId === id && value.date === payload.date)), { habitId: id, date: payload.date, completed: payload.completed ? 1 : 0 }];
    }
    if (queued.entity === 'note' && queued.action === 'save') {
      const note = queued.payload as DailyNote;
      notes = [...notes.filter(value => value.date !== note.date), note];
    }
    if (queued.entity === 'note' && queued.action === 'delete') {
      const payload = queued.payload as { date: string };
      notes = notes.filter(value => value.date !== payload.date);
    }
  }
  return { habits, logs, notes };
}
