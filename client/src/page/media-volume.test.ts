import {expect,it} from 'vitest';
import {pack,unpack,sha,volumes} from './media-volume';
const bytes=new Uint8Array([137,80,78,71,13,10,26,10,1,2,3,4]);
const password='isolated-test-password';
it('round trips original bytes and rejects wrong accounts, tampering and wrong passwords',async()=>{
 const row={id:crypto.randomUUID(),bytes:bytes.length,digest:await sha(bytes),name:'例子.png',mime:'image/png',createdAt:1,used:false,archived:false};
 const catalog={account:'owner',ownerId:1,items:[row]};
 const file=await pack(catalog,[row],password,async()=>bytes);
 const [recovered]=await unpack(file,password,'owner');
 expect(recovered).toEqual({row,bytes});
 await expect(unpack(file,password,'other')).rejects.toThrow('其他账号');
 await expect(unpack(file,password+'!','owner')).rejects.toThrow('口令');
 const corrupt=new Uint8Array(await file.arrayBuffer());corrupt[corrupt.length-1]^=1;
 await expect(unpack(new Blob([corrupt]),password,'owner')).rejects.toThrow('损坏');
 await expect(pack(catalog,[row],password,async()=>bytes.slice(1))).rejects.toThrow('校验');
 expect(volumes(Array(65).fill(row)).map(p=>p.length)).toEqual([64,1]);
 expect(volumes(Array(4).fill({...row,bytes:5242880})).map(p=>p.length)).toEqual([3,1]);
});
