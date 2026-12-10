import {useEffect,useState} from 'react';
import {loadNoteImage,publicImageSource} from '../page/note-media';
import {managedImageId} from '../../../server/src/utils/image';

export function ArticleImage({src,alt='',owner,token,thumbnail=false,compact=false,onOpen}:{src?:string;alt?:string;owner?:number;
    token?:string;thumbnail?:boolean;compact?:boolean;onOpen?:(url:string)=>void}) {
    const [loaded,setLoaded]=useState<{source:string;token:string;url?:string}>();
    const [failed,setFailed]=useState<string>();
    const privateImage=Boolean(src&&owner&&token&&managedImageId(src));
    useEffect(()=>{
        if(!src||!owner||!token||!managedImageId(src))return;
        const controller=new AbortController();let temporary:string|undefined;
        void loadNoteImage(src,owner,token,thumbnail,controller.signal).then(result=>{
            if(controller.signal.aborted){if(result.temporary&&result.url)URL.revokeObjectURL(result.url);return;}
            if(result.temporary)temporary=result.url;
            setLoaded({source:src,token,url:result.url});
        }).catch(()=>{if(!controller.signal.aborted)setLoaded({source:src,token});});
        return ()=>{controller.abort();if(temporary)URL.revokeObjectURL(temporary);};
    },[src,owner,token,thumbnail]);
    const url=privateImage?loaded&&loaded.source===src&&loaded.token===token?loaded.url:undefined:publicImageSource(src,thumbnail);
    if(!url||failed===url)return compact?null:<span className="article-image-unavailable" role="status">{alt||'图片'} · {privateImage&&loaded?.source!==src?'正在读取':'暂不可用'}</span>;
    const image=<img src={url} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={()=>setFailed(url)} />;
    return onOpen?<button className="article-image-open" type="button" aria-label={alt?'查看原图：'+alt:'查看原图'} onClick={()=>onOpen(url)}>{image}</button>:image;
}
