import {useRef,useState} from 'react';
import {useLocation} from 'wouter';
import {getCookie} from 'typescript-cookie';
import {accountIdFromToken} from '../../data/local-first';
import type {RssItem} from './model';
import type {RssPatch} from './rss-state';

export const itemDate = (item: RssItem) => item.publishedPrecision === 'unknown' ? '日期未知' : `${item.publishedPrecision === 'estimated' ? '约 ' : ''}${new Date(item.publishedAt).toLocaleDateString()}`;
export const itemImage = (item: RssItem) => item.thumbnailUrl || '';
const embedFor = (item: RssItem) => {
    const embed = item.embedUrl;
    if (!embed) return '';
    let url:URL;
    try { url=new URL(embed); } catch { return ''; }
    if (!url.pathname.startsWith('/embed/') || !['https://www.youtube.com', 'https://www.youtube-nocookie.com'].includes(url.origin)) return '';
    url.searchParams.set('playsinline', '1'); url.searchParams.set('rel', '0'); url.searchParams.set('origin', window.location.origin); url.searchParams.set('cc_load_policy', '0'); url.searchParams.set('iv_load_policy', '3'); url.searchParams.set('vq', 'hd1440'); return url.toString();
  };

type Props={
  item:RssItem;
  source:string;
  onClose:()=>void;
  onUpdate:(item:RssItem,patch:RssPatch)=>Promise<void>;
  onMessage:(text:string)=>void;
};
export function RssReader({item,source,onClose,onUpdate,onMessage}:Props){
  const swipeStart=useRef<number|null>(null);
  const [,navigate]=useLocation();
  const [busy,setBusy]=useState(false);
  const embed=embedFor(item);
  const saveSource=async()=>{
    const token=getCookie('token'),owner=accountIdFromToken(token);
    if(!owner||busy)return;
    setBusy(true);
    try{
      const {createMemoFromSource}=await import('../../page/note-source');
      if(token!==getCookie('token'))return;
      const href=await createMemoFromSource({title:item.title,url:item.url},owner);
      if(token===getCookie('token'))navigate(href);
    }catch{onMessage('本机备忘录未能保存，请稍后重试。');}
    finally{setBusy(false);}
  };
  return <article className="rss-reader" onTouchStart={e=>{swipeStart.current=e.changedTouches[0]?.clientX??null}}
    onTouchEnd={e=>{if(swipeStart.current!==null&&swipeStart.current-(e.changedTouches[0]?.clientX??0)>72)onClose();swipeStart.current=null;}}>
    <header>
      <button onClick={onClose}><i className="ri-arrow-left-line"/> 返回</button>
      <div>
        <button className={item.starred?'starred':''} aria-pressed={!!item.starred} onClick={()=>void onUpdate(item,{starred:!item.starred})}>
          <i className={item.starred?'ri-star-fill':'ri-star-line'}/> 收藏
        </button>
        <a href={item.url} target="_blank" rel="noreferrer">YouTube <i className="ri-external-link-line"/></a>
      </div>
    </header>
    {embed?<iframe className="rss-reader-video" src={embed} title={item.title} allow="accelerometer; autoplay; encrypted-media; picture-in-picture" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />:
      itemImage(item)?<div className="rss-reader-video-fallback"><img src={itemImage(item)} alt=""/><span>请通过 YouTube 链接播放。</span></div>:null}
    <div className="rss-reader-body">
      <span>{source} · {itemDate(item)}</span>
      <h2>{item.title}</h2>
      <div style={{display:'flex',gap:'1rem',flexWrap:'wrap',marginBlock:'.7rem'}}>
        <button onClick={()=>void onUpdate(item,{read:!item.read})}>{item.read?'标为未读':'标为已读'}</button>
        {!!item.starred&&<button disabled={busy} onClick={()=>void saveSource()}>转为私人备忘录</button>}
      </div>
      {item.summary&&<p>{item.summary}</p>}
    </div>
  </article>;
}
