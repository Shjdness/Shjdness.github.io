import { endpoint } from '../main';

export class NotesRequestError extends Error {
    constructor(public status:number) { super('Notes request failed'); }
}

export async function notesFetch(token:string, path:string, options?:RequestInit) {
    const response=await fetch(endpoint+path,{
        cache:'no-store', ...options, signal:options?.signal ?? AbortSignal.timeout(25_000),
        headers:{ Authorization:'Bearer '+token, ...(options?.body?{'Content-Type':'application/json'}:{}) },
    });
    if(!response.ok) throw new NotesRequestError(response.status);
    return response;
}

export async function notesRequest<T>(token:string, path:string, options?:RequestInit):Promise<T> {
    return await (await notesFetch(token,'/notes'+path,options)).json() as T;
}
