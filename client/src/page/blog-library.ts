import routes from '../site-routes.json';
export const articlePath=routes.articles;
export type ArticleView='latest'|'archive'|'gallery';

export function articleView(query:URLSearchParams):ArticleView {
    const view=query.get('view');
    return view==='archive'||view==='gallery'?view:'latest';
}

export function articleLink(query:URLSearchParams, patch:Record<string,string|string[]|undefined>) {
    const next=new URLSearchParams(query);
    for(const [key,value] of Object.entries(patch)) {
        next.delete(key);
        for(const item of typeof value==='string'?[value]:value??[]) if(item)next.append(key,item);
    }
    return articlePath+(next.size?'?'+next:'');
}

export function articleFilters(query:URLSearchParams) {
    const year=query.get('year')?.trim()??'';
    return {q:query.get('q')?.trim().slice(0,100)??'',year:/^\d{4}$/.test(year)?year:'',
        tags:[...new Set(query.getAll('tag').map(tag=>tag.trim()).filter(tag=>tag&&tag.length<=100))].slice(0,30)};
}

export function articleSince(search:string,view:ArticleView,legacyTag?:string) {
    const query=new URLSearchParams(search);
    return articleLink(query,{view:view==='latest'?undefined:view,tag:legacyTag?[legacyTag]:query.getAll('tag')});
}
import { endpoint } from '../main';


export async function readPublicArticles<T>(path:string,signal:AbortSignal):Promise<T> {
    const controller=new AbortController();
    const abort=()=>controller.abort(signal.reason);
    if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
    const timeout=window.setTimeout(()=>controller.abort(),15000);
    try {
        const result=await fetch(endpoint+'/feed/'+path,{signal:controller.signal});
        if(!result.ok)throw new Error('Article view unavailable');
        return await result.json() as T;
    } finally {window.clearTimeout(timeout);signal.removeEventListener('abort',abort);}
}
