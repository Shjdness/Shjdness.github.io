import {initialForm} from './note-drafts';
import {addLocalCopy} from './note-store';

export async function createMemoFromSource(source:{title:string;url:string},ownerId:number){
    const url=new URL(source.url);
    if(url.protocol!=='https:'||url.username||url.password)throw Error('来源地址不可用');
    return addLocalCopy(ownerId,{...initialForm('memo',false),title:source.title.slice(0,500),
        content:'来源　<'+url.href+'>',tags:['RSS']});
}
