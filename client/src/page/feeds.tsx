import { lazy, Suspense, useEffect, useState } from 'react';
import { Helmet } from 'react-helmet';
import { Link, Redirect, useLocation, useSearch } from 'wouter';
import { StellarIntro } from '../components/stellar';
import { FeedCard } from '../components/feed_card';
import { client } from '../main';
import { siteName } from '../utils/constants';
import { articleFilters,articleLink,type ArticleView } from './blog-library';
import '../styles/workspaces.css';

const Archive=lazy(()=>import('./timeline').then(module=>({default:module.TimelinePage})));
const Gallery=lazy(()=>import('./gallery').then(module=>({default:module.GalleryPage})));
const views={latest:'最新',archive:'归档',gallery:'影集'} as const;
const byNumber=(value:string|null,fallback:number,max:number)=>{
    const number=Number(value);
    return value&&Number.isInteger(number)&&number>=1?Math.min(number,max):fallback;
};

export function FeedsPage() {
    const search=useSearch();
    const query=new URLSearchParams(search);
    if (query.get('type')==='draft') return <Redirect to="/blog/notes/articles?status=unpublished" />;
    return <ArticleLibrary search={search} />;
}

function ArticleLibrary({search}:{search:string}) {
    const [,navigate]=useLocation();
    const query=new URLSearchParams(search);
    const view:ArticleView=query.get('view')==='archive'?'archive':query.get('view')==='gallery'?'gallery':'latest';
    const {q,year,tags}=articleFilters(query);
    const visibleTags=view==='archive'?tags:tags.slice(0,1);
    const [typed,setTyped]=useState(q);
    useEffect(()=>{setTyped(q);},[q]);
    return <main className="article-workspace workspace-surface">
        <Helmet>
            <title>{`文章 - ${process.env.NAME}`}</title>
            <meta property="og:site_name" content={siteName} />
            <meta property="og:title" content="文章" />
            <meta property="og:image" content={process.env.AVATAR} />
            <meta property="og:url" content={document.URL} />
        </Helmet>
        <StellarIntro title="文章" subtitle="随笔与记录" />
        <header className="workspace-toolbar">
            <form className="workspace-search" onSubmit={event=>{event.preventDefault();navigate(articleLink(query,{q:typed.trim(),page:undefined}));}}>
                <input aria-label="搜索文章" maxLength={100} value={typed} onChange={event=>setTyped(event.target.value)} />
                <button type="submit">搜索</button>
            </form>
        </header>
        <nav className="workspace-tabs" aria-label="文章视图">{(Object.keys(views) as ArticleView[]).map(key=>
            <Link key={key} href={articleLink(query,{view:key==='latest'?undefined:key,page:undefined,
                tag:key==='archive'?tags:tags.slice(0,1)})} aria-current={key===view?'page':undefined}>{views[key]}</Link>)}</nav>
        {(q||year||visibleTags.length>0)&&<div className="workspace-filters" aria-label="当前筛选">
            {q&&<span>关键词「{q}」</span>}{year&&<span>{year} 年</span>}{visibleTags.map(tag=><span key={tag}>#{tag}</span>)}
            <Link href={articleLink(query,{q:undefined,tag:undefined,year:undefined,page:undefined})}>清除筛选</Link>
        </div>}
        <Suspense fallback={<p role="status">正在打开…</p>}>
            {view==='archive'?<Archive key={search} search={search} />:view==='gallery'?<Gallery key={search} search={search} />:
                <ArticleList key={search} search={search} />}
        </Suspense>
    </main>;
}

type Entry=Omit<Parameters<typeof FeedCard>[0],'id'|'onTag'> & {id:number;top?:number|null};
type Result={size:number;data:Entry[];hasNext:boolean};
function ArticleList({search}:{search:string}) {
    const [,navigate]=useLocation();
    const query=new URLSearchParams(search);
    const {q,year,tags}=articleFilters(query);
    const page=byNumber(query.get('page'),1,10000),limit=byNumber(query.get('limit'),Number(process.env.PAGE_SIZE)||10,50);
    const [result,setResult]=useState<Result>();
    const [failed,setFailed]=useState(false);
    const [attempt,retry]=useState(0);
    const tag=tags[0];
    useEffect(()=>{
        const controller=new AbortController();
        setFailed(false);
        void client.feed.get({query:{page,limit,type:'normal',contentType:'normal',q:q||undefined,year:year||undefined,tag},
            fetch:{signal:controller.signal}})
            .then(({data,error})=>{
                if(controller.signal.aborted)return;
                if(error||!data||typeof data==='string'){setFailed(true);return;}
                setResult(data as Result);
            }).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
        return ()=>controller.abort();
    },[page,limit,q,year,tag,attempt]);
    const pinned=result?.data.filter(article=>article.top===1)??[];
    const ordinary=result?.data.filter(article=>article.top!==1)??[];
    const render=(entries:Entry[])=>entries.map(({id,...entry})=>
        <FeedCard key={id} id={String(id)} {...entry} onTag={name=>navigate(articleLink(query,{tag:name,page:undefined}))}/>);
    return <section className="article-library-content" data-pinned={pinned.length>0&&ordinary.length>0} aria-label="文章列表">
        {failed?<p role="alert">文章暂时无法读取。 <button type="button" onClick={()=>retry(value=>value+1)}>重试</button></p>
            :!result?<p role="status">正在读取文章…</p>:result.size===0?<p>没有符合条件的文章。</p>:
                <><p className="workspace-muted">{result.size} 篇文章</p>
                    {!!pinned.length&&<section className="article-group"><h2>置顶</h2>{render(pinned)}</section>}
                    {!!ordinary.length&&<section className="article-group"><h2>{q||tag||year?'文章列表':'最近文章'}</h2>{render(ordinary)}</section>}
                    {!result.data.length&&<p>这一页暂无文章。</p>}
                </>}
        <nav className="workspace-pagination" aria-label="文章分页">
            {page>1&&<Link href={articleLink(query,{page:String(page-1)})}>上一页</Link>}
            {result?.hasNext&&page<10000&&<Link href={articleLink(query,{page:String(page+1)})}>下一页</Link>}
        </nav>
    </section>;
}
