import { useEffect,useMemo,useState } from 'react';
import { Link,useLocation } from 'wouter';
import Lightbox from 'yet-another-react-lightbox';
import Counter from 'yet-another-react-lightbox/plugins/counter';
import Download from 'yet-another-react-lightbox/plugins/download';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import 'yet-another-react-lightbox/styles.css';
import { articleFilters,articleLink,readPublicArticles } from './blog-library';
import {ArticleImage} from '../components/article-image';
import {publicImageSource} from './note-media';

type Image={src:string;title:string;createdAt:string;feedId?:number;order:number;tags:string[]};
type Page={items:Image[];next:string|null};
type Options={years:string[];tags:string[]};
const featured:Image[]=[
    {src:'/background-garden.png',title:'首页 · 花园',createdAt:'2026-09-18T00:00:00+08:00',order:0,tags:['首页','背景']},
    {src:'/background-inner.jpg',title:'内页 · 海与晨昏',createdAt:'2026-09-17T00:00:00+08:00',order:1,tags:['内页','背景']},
];
const dateLabel=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const yearLabel=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric'});

export function GalleryPage({search}:{search:string}) {
    const [,navigate]=useLocation();
    const query=new URLSearchParams(search);
    const {q,year,tags}=articleFilters(query);
    const [activeImage,setActiveImage]=useState(-1);
    const [page,setPage]=useState<Page>();
    const [before,setBefore]=useState<string>();
    const [failed,setFailed]=useState(false);
    const [retry,setRetry]=useState(0);
    const [filtersOpen,setFiltersOpen]=useState(false);
    const [options,setOptions]=useState<Options>();
    const tag=tags[0];
    useEffect(()=>{
        const controller=new AbortController();
        const params=new URLSearchParams();
        if(q)params.set('q',q);
        if(year)params.set('year',year);
        if(tag)params.set('tag',tag);
        if(before)params.set('before',before);
        setFailed(false);
        void readPublicArticles<Page>('gallery/page?'+params,controller.signal).then(data=>{
            if(controller.signal.aborted)return;
            setPage(previous=>before&&previous?{...data,items:[...previous.items,...data.items]}:data);
        }).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
        return ()=>controller.abort();
    },[before,q,retry,tag,year]);
    useEffect(()=>{
        if(!filtersOpen||options)return;
        const controller=new AbortController();
        void readPublicArticles<Options>('timeline/options',controller.signal)
            .then(data=>{if(!controller.signal.aborted)setOptions(data);}).catch(()=>undefined);
        return ()=>controller.abort();
    },[filtersOpen,options]);
    const images=useMemo(()=>{
        const chosen=featured.filter(image=>(!year||image.createdAt.startsWith(year))&&
            (!tag||image.tags.includes(tag))&&(!q||(image.title+' '+image.tags.join(' ')).toLowerCase().includes(q.toLowerCase())));
        const unique=new Map<string,Image>();
        for(const image of [...chosen,...(page?.items??[])])if(!unique.has(image.src))unique.set(image.src,image);
        return [...unique.values()];
    },[page,q,tag,year]);
    const years=[...new Set([...(options?.years??[]),...images.map(image=>yearLabel.format(new Date(image.createdAt)).slice(0,4)),...(year?[year]:[])])].sort().reverse();
    const filterTags=[...new Set([...(options?.tags??[]),...images.flatMap(image=>image.tags),...(tag?[tag]:[])])].sort((a,b)=>a.localeCompare(b,'zh-CN'));
    return <section className="article-gallery" aria-label="影集">
        <details className="workspace-details" onToggle={event=>setFiltersOpen(event.currentTarget.open)}>
            <summary>筛选影集</summary>
            <div className="workspace-filters">
                <label>年份 <select value={year} onChange={event=>navigate(articleLink(query,{year:event.target.value,page:undefined}))}>
                    <option value="">全部年份</option>{years.map(value=><option key={value}>{value}</option>)}
                </select></label>
                <label>标签 <select value={tag??''} onChange={event=>navigate(articleLink(query,{tag:event.target.value,page:undefined}))}>
                    <option value="">全部标签</option>{filterTags.map(value=><option key={value}>{value}</option>)}
                </select></label>
            </div>
        </details>
        {!!images.length&&<div className="workspace-filters">
            <span>{images.length} 张已载入</span>
            <button type="button" onClick={()=>setActiveImage(Math.floor(Math.random()*images.length))}>随机查看</button>
        </div>}
        <section className="gallery-grid" aria-busy={!failed&&(!page||before===page.next)} aria-label="图片集合">
            {images.map((image,index)=><figure className="gallery-tile" key={image.src}>
                <button className="gallery-card" type="button" onClick={()=>setActiveImage(index)} aria-label={`查看大图：${image.title}`}>
                    <ArticleImage src={image.src} alt={image.title} thumbnail />
                    <span className="gallery-card__veil"/>
                    <span className="gallery-card__meta"><span className="gallery-card__date">{dateLabel.format(new Date(image.createdAt))}</span>
                        <span className="gallery-card__title">{image.title}</span></span>
                </button>
                {image.feedId&&<figcaption><Link href={`/blog/feed/${image.feedId}`}>来源文章</Link></figcaption>}
            </figure>)}
        </section>
        {failed?<p role="alert">文章图片暂时无法读取。 <button type="button" onClick={()=>setRetry(value=>value+1)}>重试</button></p>
            :!page?<p role="status">正在读取文章图片…</p>
            :!images.length&&!page.next?<p>没有符合筛选条件的图片。</p>:null}
        {page?.next&&!failed&&<button disabled={before===page.next} type="button" onClick={()=>setBefore(page.next??undefined)}>
            {before===page.next?'正在读取…':'继续查找图片'}
        </button>}
        <Lightbox open={activeImage>=0} close={()=>setActiveImage(-1)} index={activeImage}
            slides={images.map(({src,title,createdAt,tags})=>({src:publicImageSource(src)??src,title,description:dateLabel.format(new Date(createdAt))+(tags.length?' · '+tags.join(' / '):'')}))}
            plugins={[Counter,Zoom,Download]} carousel={{finite:true}} controller={{closeOnBackdropClick:true}}
            animation={{fade:280,swipe:360}} zoom={{maxZoomPixelRatio:4,scrollToZoom:true}}/>
    </section>;
}
