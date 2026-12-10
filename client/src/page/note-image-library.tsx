import {useEffect,useRef,useState} from 'react';
import {ArticleImage} from '../components/article-image';
import {IMAGE_ID,normalizeImageUrl} from '../../../server/src/utils/image';
import {imageAccept,mediaPath,type LibraryImage} from './note-media';
import {notesFetch} from './notes-api';

export function ImageLibrary({owner,token,onFile,onSelect,onClose}:{owner:number;token:string;onFile:(file:File)=>void;
    onSelect:(src:string,alt:string)=>void;onClose:()=>void}) {
    const dialog=useRef<HTMLDialogElement>(null),file=useRef<HTMLInputElement>(null);
    const [items,setItems]=useState<LibraryImage[]>([]),[next,setNext]=useState<string|null>(null),[before,setBefore]=useState<string>(),[retry,setRetry]=useState(0);
    const [url,setUrl]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(true);
    useEffect(()=>{if(dialog.current&&!dialog.current.open)dialog.current.showModal();},[]);
    useEffect(()=>{
        const controller=new AbortController();setLoading(true);setError('');
        void notesFetch(token,'/media/library'+(before?'?before='+encodeURIComponent(before):''),{signal:controller.signal}).then(response=>response.json())
            .then(data=>{
                if(data?.ownerId!==owner||!Array.isArray(data.items))throw Error('Image library unavailable');
                if(controller.signal.aborted)return;
                setItems(previous=>[...(before?previous:[]),...data.items.filter((item:LibraryImage)=>IMAGE_ID.test(item.id))]);setNext(data.next);
            }).catch(()=>{if(!controller.signal.aborted)setError('暂时无法读取图片库。');})
            .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
        return ()=>controller.abort();
    },[owner,token,before,retry]);
    return <dialog ref={dialog} className="notes-publish-dialog note-image-dialog" aria-label="插入图片" onClose={onClose}>
        <h2>插入图片</h2>
        <div className="notes-markdown-tools"><button type="button" onClick={()=>file.current?.click()}>选择本机图片</button>
            <input ref={file} type="file" hidden accept={imageAccept} onChange={event=>{const image=event.currentTarget.files?.[0];if(image)onFile(image);}} />
            <button type="button" onClick={()=>dialog.current?.close()}>关闭</button></div>
        <form onSubmit={event=>{event.preventDefault();const source=url.trim();if(source.startsWith('https://')&&normalizeImageUrl(source))onSelect(source,'图片');else setError('请输入有效的 HTTPS 图片地址。');}}>
            <label>已有图片网址<input type="url" value={url} onChange={event=>setUrl(event.target.value)} maxLength={2048}/></label><button disabled={!url.trim()}>插入网址图片</button>
        </form>
        <h3>图片库</h3>
        {error&&<p role="alert">{error} <button type="button" onClick={()=>setRetry(value=>value+1)}>重试</button></p>}
        {!loading&&!error&&!items.length&&<p>已同步的图片会显示在这里。</p>}
        <div className="note-image-grid">{items.map(item=><button type="button" key={item.id} onClick={()=>onSelect(mediaPath(item.id),item.name)}>
            <ArticleImage src={mediaPath(item.id)} owner={owner} token={token} thumbnail compact/><strong>{item.name}</strong>
            {!!item.articles?.length&&<small>{item.articles.join(' · ')}</small>}
        </button>)}</div>
        {loading&&<p role="status">正在读取图片库…</p>}
        {!loading&&!error&&next&&<button type="button" onClick={()=>setBefore(next)}>加载更多</button>}
    </dialog>;
}
