import { Link } from 'wouter';
import { HashTag } from './hashtag';
import { ArticleImage } from './article-image';

export function FeedCard({id,title,avatar,draft,summary,hashtags,createdAt,onTag}:{
    id:string;title:string|null;avatar?:string;draft?:number|null;summary:string;
    hashtags:{id:number;name:string}[];createdAt:Date|string;onTag?:(name:string)=>void;
}) {
    const date=new Date(createdAt);
    return <article className="article-row">
        <Link href={draft===1?`/blog/notes/articles?status=unpublished&id=${id}`:`/blog/feed/${id}`} className="article-row-link">
            <div>
                <h3>{title||'未命名文章'}</h3>
                <time dateTime={date.toISOString()}>{date.toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})}</time>
                {summary&&<p>{summary}</p>}
            </div>
            {avatar&&<ArticleImage src={avatar} thumbnail compact />}
        </Link>
        {!!hashtags.length&&<div className="article-row-tags">{hashtags.map(({id,name})=>onTag
            ? <button type="button" key={id} onClick={()=>onTag(name)}><HashTag name={name} /></button>
            : <HashTag key={id} name={name} />)}</div>}
    </article>;
}
