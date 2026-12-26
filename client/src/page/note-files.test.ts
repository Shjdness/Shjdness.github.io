import {beforeEach,expect,it,vi} from 'vitest';
import {fileDigest,fileMarkup,maxFileBytes,type NoteFileRef} from '../../../server/src/utils/note-file';
import {loadNoteFile,localNoteFiles,NoteFileError,pendingNoteFiles,rememberNoteFile,uploadNoteFiles} from './note-files';

const owner=9,token='test.'+btoa(JSON.stringify({id:owner}))+'.token';
const state=vi.hoisted(()=>({
    cookie:'',full:false,cache:new Map<string,unknown>(),fetch:vi.fn(),
}));
vi.mock('typescript-cookie',()=>({getCookie:()=>state.cookie}));
vi.mock('./notes-api',()=>({notesFetch:state.fetch,NotesRequestError:class extends Error{}}));
vi.mock('../data/local-first',async importOriginal=>({
    ...await importOriginal<typeof import('../data/local-first')>(),
    setCachedIfEmpty:async(key:string,value:unknown)=>{
        if(state.full)throw Error('QuotaExceededError');
        if(state.cache.has(key))return false;
        state.cache.set(key,value);return true;
    },
    setCached:async(key:string,value:unknown)=>state.cache.set(key,value),
    getCached:async(key:string)=>state.cache.has(key)?{value:state.cache.get(key)}:null,
    readAccountCacheRange:async(id:number,prefix:string)=>[...state.cache].filter(([key])=>key.startsWith('account:'+id+':'+prefix))
        .map(([key,value])=>({key,value,updatedAt:Date.now()})),
}));

beforeEach(()=>{state.cookie=token;state.cache.clear();state.fetch.mockReset();state.full=false;});
const signal=new AbortController().signal;
const source='<script>window.test=true</script>';
const original=()=>new File([source],'测试[1].HTML',{type:'text/html'});
async function remote():Promise<NoteFileRef>{
    const bytes=new TextEncoder().encode(source);
    return {id:crypto.randomUUID(),name:original().name,bytes:bytes.length,digest:await fileDigest(bytes)};
}

it('stages an independent, private copy with the original name, bytes and a non-executable type',async()=>{
    const input=original();
    const first=await rememberNoteFile(owner,token,input),second=await rememberNoteFile(owner,token,input);
    expect(first.id).not.toBe(second.id);
    expect(first.name).toBe(input.name);
    expect([...state.cache.keys()]).toEqual([first,second].map(ref=>'account:9:notes-file:'+ref.id));
    const result=await loadNoteFile(owner,token,first,signal);
    expect(result).not.toBe(input);
    expect(result.type).toBe('application/octet-stream');
    expect(await result.text()).toBe(source);
    expect((await localNoteFiles(owner,token)).map(ref=>ref.synced)).toEqual([false,false]);
    expect(state.fetch).not.toHaveBeenCalled();
});

it('refuses mismatched formats, over-limit files, full storage and malformed references',async()=>{
    await expect(rememberNoteFile(owner,token,new File(['data'],'draft.pdf'))).rejects.toThrow('格式');
    await expect(rememberNoteFile(owner,token,new File([new Uint8Array(maxFileBytes+1)],'a.txt'))).rejects.toThrow('5 MiB');
    state.full=true;
    await expect(rememberNoteFile(owner,token,original())).rejects.toThrow('空间');
    await expect(uploadNoteFiles(owner,token,'[a](/note-files/invalid)')).rejects.toThrow('引用');
    await expect(loadNoteFile(owner,token,{...await remote(),id:'../path'},signal)).rejects.toThrow('附件信息');
    expect(state.cache.size).toBe(0);
    expect(state.fetch).not.toHaveBeenCalled();
});

it('retries only unconfirmed uploads, even with repeated references and same-name files',async()=>{
    const first=await rememberNoteFile(owner,token,original()),second=await rememberNoteFile(owner,token,original());
    const content=[first,first,second].map(fileMarkup).join('\n');
    state.fetch.mockResolvedValueOnce(Response.json(first)).mockResolvedValueOnce(Response.json({...second,digest:first.id}));
    await expect(uploadNoteFiles(owner,token,content)).rejects.toThrow('云端校验');
    expect(await pendingNoteFiles(owner,[first.id,second.id])).toEqual([second.id]);
    state.fetch.mockResolvedValueOnce(Response.json(second));
    await uploadNoteFiles(owner,token,content);
    expect(await pendingNoteFiles(owner,[first.id,second.id])).toEqual([]);
    expect(state.fetch.mock.calls.map(([auth,path,{body}])=>[auth,path,body.get('id')]))
        .toEqual([first,second,second].map(ref=>[token,'/note-files/',ref.id]));
    expect(await state.fetch.mock.calls[0][2].body.get('file').text()).toBe(source);
});

it('checks original bytes before opening or storing, and caches only on request',async()=>{
    const ref=await remote();
    state.fetch.mockResolvedValueOnce(new Response(source.replace('true','fake')));
    await expect(loadNoteFile(owner,token,ref,signal,true)).rejects.toThrow('校验');
    state.fetch.mockResolvedValueOnce(new Response(source));
    expect(await (await loadNoteFile(owner,token,ref,signal)).text()).toBe(source);
    expect(state.cache.size).toBe(0);
    state.fetch.mockResolvedValueOnce(new Response(source));
    await loadNoteFile(owner,token,ref,signal,true);
    expect(await pendingNoteFiles(owner,[ref.id])).toEqual([]);
    expect((await loadNoteFile(owner,token,ref,signal)).name).toBe(ref.name);
    expect(state.fetch).toHaveBeenCalledTimes(3);
    expect(state.fetch.mock.calls[0][1]).toBe('/note-files/'+ref.id);
});

it('drops files when a session changes or a dialog closes during a read',async()=>{
    const ref=await remote();
    await expect(loadNoteFile(owner+1,token,ref,signal)).rejects.toThrow(NoteFileError);
    expect(state.fetch).not.toHaveBeenCalled();
    const abort=new AbortController();
    state.fetch.mockImplementationOnce(()=>{abort.abort();return new Response(source);});
    await expect(loadNoteFile(owner,token,ref,abort.signal,true)).rejects.toThrow();
    state.fetch.mockImplementationOnce(()=>{state.cookie='';return new Response(source);});
    await expect(loadNoteFile(owner,token,ref,signal,true)).rejects.toThrow('登录状态');
    expect(state.cache.size).toBe(0);
});
