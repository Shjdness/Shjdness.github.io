import {useState,useRef,useEffect} from 'react';
import {getCookie} from 'typescript-cookie';
import {accountIdFromToken,clearLegacyRssCaches,enqueueMutation,getCached,setCached,getSyncQueue} from '../../data/local-first';
import {CLOUD_REFRESH_EVENT,lifeApi,type RssData,type RssItem} from './model';
import {dedupeRss,mergePendingRss,applyRssActions,cachedReadScope,type ReadTarget,type RssPatch} from './rss-state';
import {dedupeRssItems} from './rss-identity';

type ScopePage={ownerId:number;through:number;next:number|null;entries:ReadTarget[]};
async function confirmedScope(ownerId:number,token:string){
  const entries:ReadTarget[]=[];
  let params='',previous=0,boundary:number|undefined;
  while(true){
    if(getCookie('token')!==token)throw Error('会话已变更');
    const page:ScopePage=await lifeApi('/rss/read-scope'+params);
    if(page.ownerId!==ownerId||!Number.isSafeInteger(page.through)||!Array.isArray(page.entries)
        ||(boundary!==undefined&&boundary!==page.through))throw Error('范围不完整');
    boundary=page.through;
    entries.push(...page.entries);
    if(page.next===null)return entries;
    if(!Number.isSafeInteger(page.next)||page.next<=previous||page.next>boundary)throw Error('范围不完整');
    previous=page.next;
    params='?through='+boundary+'&after='+previous;
  }
}

export function useRssLibrary(setMessage:(message:string)=>void){
  const [data, setData] = useState<RssData | null>(null);
  const [filter, setFilter] = useState<'all' | 'unread' | 'starred'>('all');
  const [sourceId, setSourceId] = useState<number | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<RssItem | null>(null);
  const [offset, setOffset] = useState(0);
  const [queryDraft, setQueryDraft] = useState('');
  const [query, setQuery] = useState('');
  const [year, setYear] = useState('');
  const [loading, setLoading] = useState(false);
  const loadVersion = useRef(0);
  const loadingMore = useRef(false);
  const keyFor = (view:string)=>`life:rss:youtube:v4:${view}:${selectedGroup || 'all'}:${sourceId || 'all'}:${year}:${query}`;
  const cacheKey=keyFor(filter);
  const visible=useRef(data);
  visible.current=data;
  const activeKey = useRef(cacheKey);
  activeKey.current = cacheKey;
  useEffect(() => { const timeout = window.setTimeout(() => setQuery(queryDraft.trim()), 300); return () => window.clearTimeout(timeout); }, [queryDraft]);
  useEffect(() => { void clearLegacyRssCaches().catch(() => undefined); }, []);

  const load = async (append = false,background=false) => {
    if (append && loadingMore.current) return;
    const token = getCookie('token'), ownerId = accountIdFromToken(token);
    if (!ownerId) return;
    const version = ++loadVersion.current;
    const current = () => getCookie('token') === token && activeKey.current === cacheKey && loadVersion.current === version;
    loadingMore.current = append; setLoading(true);
    const nextOffset = append ? offset : 0;
    const matches=(item:RssItem)=>filter==='all'||(filter==='unread'?!item.read:!!item.starred);
    try {
      if (!append && !background && !query && !year) {
        const cached = await getCached<RssData>(cacheKey,ownerId);
        const all = filter!=='all' ? await getCached<RssData>(keyFor('all'),ownerId) : null;
        const copy=all&&(!cached||all.updatedAt>cached.updatedAt)?all:cached;
        if(copy&&current()){
          const display=await mergePendingRss(dedupeRss(copy.value),ownerId);
          if(current())setData(copy===all?{...display,items:display.items.filter(matches),page:undefined}:display);
        }
      }
      if (!current()) return;
      if (!navigator.onLine) {setReadError('离线 · 仅显示本机列表');return;}
      const params = new URLSearchParams({ filter, limit: '200', offset: String(nextOffset) });
      if (sourceId) params.set('sourceId', String(sourceId));
      if (selectedGroup) params.set('category', selectedGroup);
      if (year) params.set('year', year);
      if (query) params.set('q', query);
      const response = await lifeApi<RssData>(`/rss?${params}`);
      if (!current()) return;
      const remote = dedupeRss(response);
      let next=remote;
      const prior=visible.current;
      let nextOffsetAfterLoad=nextOffset+response.items.length;
      if(append&&prior)next={...remote,items:dedupeRssItems([...prior.items,...remote.items])};
      // Successful reads and stars should not discard the pages already opened.
      if(background&&remote.page?.hasMore&&prior&&prior.items.length>200){
        const items=dedupeRssItems([...remote.items,...prior.items.filter(matches)]);
        nextOffsetAfterLoad=items.length;
        next={...remote,items,page:{...remote.page,hasMore:items.length<remote.page.total}};
      }
      const display=await mergePendingRss(next,ownerId);
      if(!current())return;
      setData(display);setReadError('');setOffset(nextOffsetAfterLoad);
      setSelectedItem(selected=>selected&&(
        display.items.find(item=>item.id===selected.id&&item.externalId===selected.externalId)||selected
      ));
      // Cache only the first page of ordinary views, not every search/history page.
      if (!append&&!year&&!query)await setCached(cacheKey,remote,ownerId).catch(()=>{
        if(current())setMessage('当前列表未能离线保存。');
      });
    } catch { if (current()) setReadError('未取得最新列表 · 重试'); }
    finally { if (current()) { setLoading(false); loadingMore.current=false; } }
  };
  useEffect(() => {
    setOffset(0);setSelectedItem(null);setData(null);void load();
    const refresh=()=>void load(false,true);
    window.addEventListener(CLOUD_REFRESH_EVENT,refresh);
    return ()=>{loadVersion.current++;window.removeEventListener(CLOUD_REFRESH_EVENT,refresh);};
  },[cacheKey]);

  const [readError,setReadError]=useState('');
  const [marking,setMarking]=useState(false);
  const queue=async(action:'update'|'read-scope',payload:unknown,token:string,ownerId:number)=>{
    if(token!==getCookie('token'))return;
    await enqueueMutation('rss',action,payload,ownerId);
    if(token!==getCookie('token'))return;
    const apply=(value:RssData)=>applyRssActions(value,[{entity:'rss',action,payload}]);
    setData(current=>current&&apply(current));
    setSelectedItem(item=>item&&apply({items:[item],subscriptions:[],counts:{all:1,unread:1,starred:0}}).items[0]);
  };
  const updateItem=async(item:RssItem,patch:RssPatch)=>{
    const token=getCookie('token'),ownerId=accountIdFromToken(token);
    if(!token||!ownerId)return;
    try{await queue('update',{id:item.id,externalId:item.externalId,patch},token,ownerId);}
    catch{setMessage('本机保存失败，请重新操作。');}
  };
  const openItem=async(item:RssItem)=>{setSelectedItem(item);if(!item.read)await updateItem(item,{read:true});};
  const markAllRead=async()=>{
    const token=getCookie('token'),ownerId=accountIdFromToken(token);
    if(!token||!ownerId||!data||marking)return;
    setMarking(true);setMessage('');
    try{
      const pending=(await getSyncQueue(ownerId)).some(row=>row.entity==='rss'&&row.action!=='mark-all-read');
      const limited=!navigator.onLine||!!readError||pending||!!(selectedGroup||sourceId||query||year);
      const entries=limited?cachedReadScope(data.items):await confirmedScope(ownerId,token);
      if(token!==getCookie('token'))return;
      if(!entries.length){setMessage('当前没有可核对的未读条目，请联网刷新。');return;}
      const label=limited?(navigator.onLine?'当前列表的':'已缓存的'):'全部订阅的';
      if(!window.confirm('将'+label+entries.length+' 条未读标记为已读？之后到达的条目仍为未读。'))return;
      await queue('read-scope',{entries},token,ownerId);
    }catch{setMessage('未能确认或保存本次范围，请刷新后重试。');}
    finally{setMarking(false);}
  };
  return {data,filter,setFilter,sourceId,setSourceId,selectedGroup,setSelectedGroup,selectedItem,setSelectedItem,
    queryDraft,setQueryDraft,year,setYear,loading,load,readError,marking,openItem,updateItem,markAllRead};
}
