import {useEffect,useRef,useState} from 'react';
import {getCookie} from 'typescript-cookie';
import {ArticleImage} from '../../components/article-image';
import {imageAccept,mediaPath} from '../../page/note-media';
import {maxEventImages} from '../../../../server/src/utils/life-events';

export type Photo={id:string;file?:File};

function PhotoView({photo,owner,full}:{photo:Photo;owner:number;full:boolean}){
 const [url,setUrl]=useState('');
 useEffect(()=>{
   if(!photo.file)return;
   const src=URL.createObjectURL(photo.file);
   setUrl(src);
   return ()=>URL.revokeObjectURL(src);
 },[photo.file]);
 if(photo.file)return url?<img src={url} alt="新附件"/>:null;
 const token=getCookie('token');
 return token?<ArticleImage src={mediaPath(photo.id)} owner={owner} token={token} thumbnail={!full} alt="日程附件"/>:<span>请登录</span>;
}

export function EventPhotos({photos,owner,add,remove,busy}:{photos:Photo[];owner:number;add:(files:File[])=>void;remove:(id:string)=>void;busy:boolean}){
 const picker=useRef<HTMLInputElement>(null),viewer=useRef<HTMLDialogElement>(null);
 const [selected,select]=useState<Photo>();
 return <section className="event-photos" aria-label="图片附件">
  <div><button type="button" disabled={busy||photos.length>=maxEventImages} onClick={()=>picker.current?.click()}>＋ 添加图片</button>
   <input hidden type="file" multiple accept={imageAccept} ref={picker} onChange={e=>{add(Array.from(e.target.files??[]));e.target.value=''}}/>
   <small>{photos.length}/{maxEventImages} · 每张 ≤ 5 MB</small>
  </div>
  {!!photos.length&&<><ul>{photos.map((photo,i)=><li key={photo.id}>
   <button type="button" aria-label={'预览附件 '+(i+1)} onClick={()=>{select(photo);viewer.current?.showModal()}}><PhotoView photo={photo} owner={owner} full={false}/></button>
   <button type="button" disabled={busy} aria-label={'移除附件 '+(i+1)} onClick={()=>remove(photo.id)}>×</button>
  </li>)}</ul><small>保存后同步到图片库，移除附件会保留库中原图。</small></>}
  <dialog ref={viewer} aria-label="附件原图" onClose={()=>select(undefined)} onCancel={e=>e.stopPropagation()}>
   <button type="button" onClick={()=>viewer.current?.close()}>关闭原图</button>
   {selected&&<PhotoView key={selected.id} photo={selected} owner={owner} full/>}
  </dialog>
 </section>
}
