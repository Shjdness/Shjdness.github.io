import { endpoint } from '../main';

export class NotesRequestError extends Error {
    constructor(public status:number,public field?:string) { super('Notes request failed'); }
}

class NotesTransportError extends Error {
    constructor(public timedOut:boolean) { super(timedOut?'Notes request timed out':'Notes transport failed'); }
}

class NotesResponseError extends Error {}

const validationMessages = new Map([
    ['title','标题超过 500 字，请缩短后重试。'],
    ['content','正文为空或超过 100 万字，请检查后重试。'],
    ['summary','摘要格式有误或超过 5000 字，请检查后重试。'],
    ['day','记录日期无效，请在设置中核对日期。'],
    ['month','筛选月份无效，请重新选择。'],
    ['files','附件尚未同步或引用不完整，请核对附件后重试。'],
    ['media','部分图片尚未同步，或当前账号无法使用这张图片。'],
    ['tags','标签格式有误。最多 20 个，每个不超过 64 字，避免使用井号或换行。'],
    ['draft','草稿状态无效，请重新打开记录后重试。'],
    ['kind','记录类型无效，请重新选择类型。'],
    ['revision','云端版本资料无效，请重新打开记录后重试。'],
    ['clientKey','同步编号无法识别，请重新打开稿件后重试。'],
    ['format','云端未接受提交格式，请刷新编辑器后重试。'],
]);

export async function notesFetch(token:string, path:string, options?:RequestInit, timeout=25_000) {
    const controller=new AbortController();
    const external=options?.signal;
    const abort=()=>controller.abort(external?.reason);
    if(external?.aborted) abort();
    else external?.addEventListener('abort',abort,{once:true});
    let timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;controller.abort(new DOMException('Notes request timed out','TimeoutError'));},timeout);
    try {
        const response=await fetch(endpoint+path,{
            cache:'no-store', ...options, signal:controller.signal,
            headers:{ Authorization:'Bearer '+token, ...(options?.body&&typeof options.body==='string'?{'Content-Type':'application/json'}:{}) },
        }).catch(error=>{if(external?.aborted)throw error;throw new NotesTransportError(timedOut);});
        if(!response.ok) {
            let field:string|undefined;
            if(path.startsWith('/notes/')&&[400,422].includes(response.status)) {
                const detail=await response.json().catch(()=>null) as {error?:unknown}|null;
                if(typeof detail?.error==='string'&&validationMessages.has(detail.error))field=detail.error;
            }
            throw new NotesRequestError(response.status,field);
        }
        return response;
    } finally { clearTimeout(timer);external?.removeEventListener('abort',abort); }
}

export async function notesRequest<T>(token:string, path:string, options?:RequestInit, timeout?:number):Promise<T> {
    const response=await notesFetch(token,'/notes'+path,options,timeout);
    return await response.json().catch(()=>{throw new NotesResponseError();}) as T;
}

export async function readNotesList<T extends {notes:unknown[];next:string|null}>(token:string,path:string,signal?:AbortSignal):Promise<T> {
    const load=async()=>{
        const params=new URLSearchParams(path.slice(path.indexOf('?')+1));
        const privateSearch=params.has('q')||params.has('tag')||params.has('group');
        const data=privateSearch
            ?await notesRequest<T>(token,'/search',{method:'POST',body:JSON.stringify(Object.fromEntries(params)),signal},12_000)
            :await notesRequest<T>(token,path,{signal},12_000);
        if(!Array.isArray(data?.notes)||(data.next!==null&&typeof data.next!=='string'))throw new NotesResponseError();
        return data;
    };
    try { return await load(); }
    catch(error) {
        if(signal?.aborted||!(error instanceof NotesTransportError||
            error instanceof NotesRequestError&&[502,504].includes(error.status)))throw error;
        return load();
    }
}

export function notesReadError(error:unknown) {
    if(error instanceof NotesTransportError)return error.timedOut?'云端列表读取超时。':'暂时无法连接云端列表。';
    if(error instanceof NotesResponseError)return '云端返回的列表格式暂时无法读取。';
    if(error instanceof NotesRequestError&&error.status>=500)return '云端列表暂时无法读取，请稍后重试。';
    return notesError(error);
}

export function notesError(error:unknown) {
    if(error instanceof NotesResponseError)return '暂未验证云端返回结果，请刷新后核对。';
    if(error instanceof NotesTransportError&&error.timedOut)return '云端操作等待超时，请先核对是否已同步。';
    const status=error instanceof NotesRequestError?error.status:0;
    if(status===401||status===403) return '云端会话或写作权限不可用，请重新登录后重试。';
    if(status===404) return '这条记录在云端已不存在。';
    if(status===409) return '云端记录已有变更，请重新载入并核对版本。';
    if(status===413) return '本次提交的体积超过云端上限，请缩短正文后重试。';
    if(status===400||status===422) return (error instanceof NotesRequestError&&validationMessages.get(error.field??''))||'云端未接受这次内容，请检查填写项和长度。';
    if(status===429||status===503) return '云端暂时限制请求，请稍后重试。';
    if(status>=500) return '云端处理暂未确认，请稍后重试。';
    return '网络未确认本次云端操作，请检查连接后重试。';
}
