import { useEffect,useMemo,useState } from 'react';
import { Link,useLocation } from 'wouter';
import { articleFilters,articleLink,readPublicArticles } from './blog-library';

type Entry={id:number;title:string|null;createdAt:string};
type Page={items:Entry[];next:string|null};
type Options={years:string[];tags:string[]};
type Activity={days:{day:string;count:number}[]};
const dayLabel=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'});
const monthLabel=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'long'});

export function TimelinePage({search}:{search:string}) {
    const [,navigate]=useLocation();
    const query=new URLSearchParams(search);
    const {q,year,tags}=articleFilters(query);
    const tagsKey=JSON.stringify(tags);
    const [options,setOptions]=useState<Options>();
    const [optionFailure,setOptionFailure]=useState(false);
    const [page,setPage]=useState<Page>();
    const [cursor,setCursor]=useState<string>();
    const [failure,setFailure]=useState(false);
    const [activityOpen,setActivityOpen]=useState(false);
    const [activity,setActivity]=useState<Activity>();
    const [activityFailure,setActivityFailure]=useState(false);
    const [retry,setRetry]=useState(0);
    const activityYear=year||options?.years[0];
    useEffect(()=>{
        if(options)return;
        const controller=new AbortController();
        setOptionFailure(false);
        void readPublicArticles<Options>('timeline/options',controller.signal).then(result=>{if(!controller.signal.aborted)setOptions(result);})
            .catch(()=>{if(!controller.signal.aborted)setOptionFailure(true);});
        return ()=>controller.abort();
    },[options,retry]);
    useEffect(()=>{
        const controller=new AbortController();
        const filter=new URLSearchParams({...year&&{year},...q&&{q},...tagsKey!=='[]'&&{tags:tagsKey},...cursor&&{before:cursor}});
        setFailure(false);
        void readPublicArticles<Page>('timeline/page?'+filter,controller.signal).then(data=>{
            if(!controller.signal.aborted)setPage(previous=>cursor&&previous
                ? {...data,items:[...new Map([...previous.items,...data.items].map(row=>[row.id,row])).values()]}:data);
        }).catch(()=>{if(!controller.signal.aborted)setFailure(true);});
        return ()=>controller.abort();
    },[cursor,q,retry,tagsKey,year]);
    useEffect(()=>{
        if(!activityOpen||!activityYear||activity)return;
        const controller=new AbortController();
        setActivityFailure(false);
        void readPublicArticles<Activity>('timeline/activity?year='+activityYear,controller.signal)
            .then(data=>{if(!controller.signal.aborted)setActivity(data);})
            .catch(()=>{if(!controller.signal.aborted)setActivityFailure(true);});
        return ()=>controller.abort();
    },[activity,activityOpen,activityYear,retry]);
    const groups=useMemo(()=>{
        const buckets=new Map<string,Entry[]>();
        for(const article of page?.items??[]) {
            const month=monthLabel.format(new Date(article.createdAt));
            const existing=buckets.get(month)??[];
            existing.push(article);buckets.set(month,existing);
        }
        return [...buckets];
    },[page]);
    const heatmap=useMemo(()=>{
        if(!activity||!activityYear)return [];
        const counts=new Map(activity.days.map(item=>[item.day,item.count]));
        const first=new Date(`${activityYear}-01-01T00:00:00Z`);
        const cells:({day:string;count:number}|null)[]=Array(first.getUTCDay()).fill(null);
        for(let ms=first.getTime();;ms+=86400000) {
            const day=new Date(ms).toISOString().slice(0,10);
            if(!day.startsWith(activityYear))break;
            cells.push({day,count:counts.get(day)??0});
        }
        while(cells.length%7)cells.push(null);
        return cells;
    },[activity,activityYear]);
    return <section className="article-archive" aria-label="按日期归档">
        <div className="workspace-filters">
            <label>年份 <select value={year} onChange={event=>navigate(articleLink(query,{year:event.target.value,page:undefined}))}>
                <option value="">全部年份</option>{[...new Set([...(options?.years??[]),...(year?[year]:[])])].map(value=><option key={value}>{value}</option>)}
            </select></label>
            <label>添加标签 <select value="" onChange={event=>{if(event.target.value)navigate(articleLink(query,{tag:[...tags,event.target.value],page:undefined}));}}>
                <option value="">选择标签</option>{tags.length<30&&options?.tags.filter(tag=>!tags.includes(tag)).map(tag=><option key={tag}>{tag}</option>)}
            </select></label>
            {tags.map(tag=><button key={tag} type="button" onClick={()=>navigate(articleLink(query,{tag:tags.filter(value=>value!==tag)}))}>移除 #{tag}</button>)}
        </div>
        {optionFailure&&<p role="alert">筛选选项暂时无法读取。 <button type="button" onClick={()=>setRetry(value=>value+1)}>重试</button></p>}
        {page?.items.length===0&&<p>没有符合条件的文章。</p>}
        {!page&&!failure&&<p role="status">正在读取归档…</p>}
        {groups.map(([month,items])=><section className="archive-month" key={month}>
            <h2>{month}</h2><ul>{items.map(item=><li key={item.id}>
                <time dateTime={item.createdAt}>{dayLabel.format(new Date(item.createdAt))}</time>
                <Link href={`/blog/feed/${item.id}`}>{item.title||'未命名文章'}</Link>
            </li>)}</ul>
        </section>)}
        {failure?<p role="alert">归档读取失败。 <button type="button" onClick={()=>setRetry(value=>value+1)}>重试</button></p>
            :page?.next&&<button disabled={cursor===page.next} type="button" onClick={()=>setCursor(page.next??undefined)}>
                {cursor===page.next?'正在读取…':'加载更多'}
            </button>}
        {activityYear&&<details className="workspace-details" onToggle={event=>setActivityOpen(event.currentTarget.open)}>
            <summary>{activityYear} 年发布热力图</summary>
            {activityFailure?<p role="alert">热力图读取失败。 <button type="button" onClick={()=>setRetry(value=>value+1)}>重试</button></p>:
                !activity?<p role="status">正在读取…</p>:
                <div className="heatmap-panel"><div className="heatmap-grid" role="img" aria-label={`${activityYear} 年发布热力图`}>
                    {heatmap.map((cell,index)=>cell?<span key={cell.day} className={`heatmap-day level-${Math.min(4,cell.count)}`}
                        title={`${cell.day} · ${cell.count} 篇`}/>:<span key={index} className="heatmap-day is-empty"/>)}
                </div></div>}
        </details>}
    </section>;
}
