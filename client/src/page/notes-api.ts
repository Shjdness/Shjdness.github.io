import { endpoint } from '../main';

export class NotesRequestError extends Error {
    constructor(public status:number) { super('Notes request failed'); }
}

export async function notesFetch(token:string, path:string, options?:RequestInit) {
    const controller=new AbortController();
    const external=options?.signal;
    const abort=()=>controller.abort(external?.reason);
    if(external?.aborted) abort();
    else external?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(()=>controller.abort(new DOMException('Notes request timed out','TimeoutError')),25_000);
    try {
        const response=await fetch(endpoint+path,{
            cache:'no-store', ...options, signal:controller.signal,
            headers:{ Authorization:'Bearer '+token, ...(options?.body?{'Content-Type':'application/json'}:{}) },
        });
        if(!response.ok) throw new NotesRequestError(response.status);
        return response;
    } finally { clearTimeout(timer);external?.removeEventListener('abort',abort); }
}

export async function notesRequest<T>(token:string, path:string, options?:RequestInit):Promise<T> {
    return await (await notesFetch(token,'/notes'+path,options)).json() as T;
}

export function notesError(error:unknown) {
    const status=error instanceof NotesRequestError?error.status:0;
    if(status===401||status===403) return '云端会话或写作权限不可用，请重新登录后重试。';
    if(status===404) return '这条记录在云端已不存在。';
    if(status===409) return '云端记录已有变更，请重新载入并核对版本。';
    if(status===400||status===413||status===422) return '云端未接受这次内容，请检查填写项和长度。';
    if(status===429||status===503) return '云端暂时限制请求，请稍后重试。';
    if(status>=500) return '云端处理暂未确认，请稍后重试。';
    return '网络未确认本次云端操作，请检查连接后重试。';
}
