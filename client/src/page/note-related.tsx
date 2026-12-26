import {Link} from 'wouter';
import type {NoteSummary} from './note-types';
import type {Detail} from './note-drafts';
import {isArticle} from './note-drafts';

export function RelatedNotes({source,rows}:{source:Detail;rows:NoteSummary[]}){
    if(isArticle(source.kind))return null;
    const ids=new Set([...source.content.matchAll(/\]\(\/blog\/notes\?id=(\d+)\)/g)].map(match=>Number(match[1])));
    const related=rows.filter(row=>row.id!==source.id&&!isArticle(row.kind)).map(row=>{
        const explicit=ids.has(row.id)||row.tags.includes('后日谈关联-'+source.id);
        return {row,score:explicit?100:row.tags.filter(tag=>source.tags.includes(tag)&&!tag.startsWith('组：')).length};
    }).filter(item=>item.score).sort((a,b)=>b.score-a.score||b.row.updatedAt-a.row.updatedAt).slice(0,3);
    if(!related.length)return null;
    return <nav className="notes-recent" aria-label="相关记录"><h2>相关记录</h2>
        {related.map(({row})=><Link key={row.id} href={'/blog/notes?id='+row.id}>{row.title||'未命名笔记'}</Link>)}
    </nav>;
}
