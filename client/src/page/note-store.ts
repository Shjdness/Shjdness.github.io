import { getCookie } from 'typescript-cookie';
import { accountIdFromToken, accountStorageKey, openDatabase, readAccountCacheRange, setCachedIfEmpty } from '../data/local-first';
import { draftKey, isArticle, type Local } from './note-drafts';
import { noteWriteFields, type NoteForm } from './notes-form';

const assertOwner=(owner:number)=>{
    if(accountIdFromToken(getCookie('token'))!==owner)throw Error('账号已切换');
};
export function privateCopy(form:NoteForm):Local {
    const copy=noteWriteFields({...form,draft:isArticle(form.kind)});
    return {form:copy,tagsInput:copy.tags.join('，'),localVersion:crypto.randomUUID()};
}
export async function addLocalCopy(owner:number,form:NoteForm) {
    assertOwner(owner);
    const id=crypto.randomUUID(),kind=isArticle(form.kind)?'article':form.kind;
    const ok=await setCachedIfEmpty(draftKey(owner,kind+'~'+id),privateCopy(form),owner);
    assertOwner(owner);
    if(!ok)throw Error('未能分配独立稿件');
    return '/blog/notes/'+(kind==='article'?'articles':kind)+'?id=new&draft='+id;
}

export function matchesDraft(current:Local|null|undefined,expected:Local|null|undefined) {
    if(!current||!expected)return !current&&!expected;
    if(current.localVersion!==expected.localVersion)return false;
    // Legacy writers can copy an unrecognised version field forward.
    return JSON.stringify(current)===JSON.stringify(expected);
}

export type Snapshot={reason:'保存前'|'删除前'|'冲突副本'|'移除前'|'发布前';draft:Local;slot:string};
const historyPrefix='note-history:';
export async function readHistory(owner:number){
    assertOwner(owner);
    const rows=await readAccountCacheRange<Snapshot>(owner,historyPrefix);
    assertOwner(owner);
    const sorted=rows.filter(row=>row.value?.draft?.form).sort((a,b)=>b.updatedAt-a.updatedAt);
    const cutoff=Date.now()-30*86400000;
    const keep=sorted.filter(row=>row.updatedAt>=cutoff).slice(0,100);
    // A live conflict branch can change between listing and collection.
    if(keep.length!==sorted.length){
        const db=await openDatabase();
        try {
            await new Promise<void>((resolve,reject)=>{
                const tx=db.transaction('cache','readwrite'),store=tx.objectStore('cache');
                for(const row of sorted.slice(keep.length)){
                    const request=store.get(row.key);
                    request.onsuccess=()=>{
                        if(request.result?.updatedAt===row.updatedAt&&matchesDraft(request.result.value.draft,row.value.draft))store.delete(row.key);
                    };
                }
                tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
            });
        }finally{db.close()}
    }
    assertOwner(owner);
    return keep;
}

// Each editor serializes its own writes. The read/compare/write is also atomic across tabs.
export class DraftStore {
    private confirmed:Local|null;
    private tail=Promise.resolve();
    private branch?:string;
    constructor(private owner:number,private slot:string,initial?:Local|null){
        this.confirmed=initial??null;
    }
    private enqueue<T>(work:()=>Promise<T>) {
        const result=this.tail.then(work);
        this.tail=result.then(()=>{},()=>{});
        return result;
    }
    whenIdle(){return this.tail;}
    write(value:Local){
        return this.enqueue(async()=>{
            const next={...value,localVersion:crypto.randomUUID()};
            const matched=await this.commit(next);
            if(matched)this.confirmed=next;
            return matched;
        });
    }
    clear(){
        return this.enqueue(async()=>{
            const matched=await this.commit(null);
            if(matched)this.confirmed=null;
            return matched;
        });
    }
    private async commit(value:Local|null){
        const db=await openDatabase();
        try {
            assertOwner(this.owner);
            return await new Promise<boolean>((resolve,reject)=>{
                const tx=db.transaction('cache','readwrite'),store=tx.objectStore('cache');
                const key=draftKey(this.owner,this.slot),request=store.get(key);
                let matched=false;
                request.onsuccess=()=>{
                    try {
                        assertOwner(this.owner);
                        matched=!this.branch&&matchesDraft(request.result?.value,this.confirmed);
                        const updatedAt=Date.now();
                        if(matched)store.put({key,value,updatedAt});
                        else if(value){
                            this.branch??=accountStorageKey(historyPrefix+crypto.randomUUID(),this.owner);
                            store.put({key:this.branch,value:{slot:this.slot,reason:'冲突副本',draft:value} satisfies Snapshot,updatedAt});
                        }
                    }catch(error){
                        try{tx.abort();}catch{reject(error);}
                    }
                };
                tx.oncomplete=()=>resolve(matched);
                tx.onabort=()=>reject(tx.error??Error('未能写入本机'));
            });
        }finally{db.close()}
    }
    async snapshot(draft:Local,reason:Snapshot['reason']){
        await this.tail;
        assertOwner(this.owner);
        if(this.branch)throw Error('存在本机分支');
        const value:Snapshot={slot:this.slot,draft,reason};
        if(!await setCachedIfEmpty(accountStorageKey(historyPrefix+crypto.randomUUID(),this.owner),value,this.owner))
            throw Error('未能保留历史记录');
        void readHistory(this.owner).catch(()=>undefined);
    }
}
