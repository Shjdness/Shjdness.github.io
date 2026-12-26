import {IMAGE_ID} from '../../../server/src/utils/image';
import {sha,type Catalog,type Entry} from './media-volume';
import {notesFetch} from './notes-api';

export async function inventory(token:string,owner:number,current:()=>void):Promise<Catalog>{
    const rows:Entry[]=[];
    let after='',account='';
    for(;;){
        current();
        const page=await (await notesFetch(token,'/media/inventory'+(after?'?after='+after:''))).json() as Catalog&{next:string|null};
        if(page.ownerId!==owner||!page.account||account&&page.account!==account||!Array.isArray(page.items))throw Error('清单读取不完整，请重试。');
        for(const entry of page.items){
            if(!IMAGE_ID.test(entry.id)||entry.id<=after||!/^[a-f0-9]{64}$/.test(entry.digest)||!Number.isSafeInteger(entry.bytes)||entry.bytes<1||entry.bytes>5242880)
                throw Error('图片清单有重复或条目不完整。');
            rows.push(entry);after=entry.id;
        }
        account=page.account;
        if(!page.next)break;
        if(!page.items.length||page.next!==after)throw Error('清单分页中断。');
    }
    current();
    return {ownerId:owner,account,items:rows};
}

export const catalogHash=({account,items}:Catalog)=>sha(new TextEncoder().encode(account+items.map(row=>row.id+':'+row.digest).join('|')));

export type Progress={key:string;count:number;time:number};
export function verifiedPrefix(previous:Progress|undefined,key:string,total:number,now=Date.now()){
    return previous?.key===key&&Number.isSafeInteger(previous.count)&&previous.count>0&&previous.count<total
        &&previous.time<=now&&previous.time>now-86400000?previous.count:0;
}
