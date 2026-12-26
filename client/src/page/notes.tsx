import {isArticle,deletedKey} from './note-drafts';
import {readDraftIndex,type DraftRow} from './note-index';
import { useContext, useEffect, useRef, useState } from 'react';
import { getCookie } from 'typescript-cookie';
import { Link, useLocation, useSearch } from 'wouter';
import { Helmet } from 'react-helmet';
import {lazy,Suspense} from 'react';
import { accountStorageKey, getCached, setCached} from '../data/local-first';
import { ProfileContext } from '../state/profile';
import { writingAccountId } from '../utils/writing-access';
import { backupLink } from '../components/site-navigation';
import { notesReadError, readNotesList } from './notes-api';
import {type Kind,type NoteForm } from './notes-form';
import { collectionName,collectionPrefix,followupTag,WorkspaceCollections } from './note-collections';
import {planCollection,planTags,readWindow,type Period } from './note-plans';
import '../styles/notes.css';
import {noteKindLabels,type NoteSummary,type Result} from './note-types';
import {validDraftId} from './note-drafts';
import {OfflineReady} from '../components/offline-ready';
import {NoteHistory} from './note-recovery';
const FileLibrary=lazy(()=>import('./note-file-library'));
const BackupControls=lazy(()=>import('./notes-backup').then(m=>({default:m.BackupControls})));
const NoteEditor=lazy(()=>import('./note-editor'));

export type NotesView = 'all' | 'diary' | 'memo' | 'articles';
const base = '/blog/notes';
const targetView = (form:NoteForm):NotesView => isArticle(form.kind) ? 'articles' : form.kind as 'diary'|'memo';
const validMonth=/^(?!0000)[0-9]{4}-(?:0[1-9]|1[0-2])$/;

export function NotesPage({ view = 'all', isPlans=false }:{ view?: NotesView;isPlans?:boolean }) {
    const profile = useContext(ProfileContext);
    const token = getCookie('token');
    const owner = writingAccountId(profile, token);
    if (!token || owner === null) return <p role="status">登录有写作权限的账号后查看笔记。</p>;
    return <Workspace key={owner} owner={owner} token={token} view={view} canBackup={profile?.role==='owner'} isPlans={isPlans} />;
}

function Workspace({ owner, token, view, canBackup,isPlans }: {owner:number;token:string;view:NotesView;canBackup:boolean;isPlans:boolean}) {
    const [,navigate] = useLocation();
    const query = new URLSearchParams(useSearch());
    const group=isPlans?planCollection:collectionName(query.get('collection'));
    const related=(!isPlans&&/^[1-9]\d{0,14}$/.test(query.get('related')??''))?query.get('related')!:undefined;
    const period:Period|undefined=isPlans&&(query.get('period')==='month'||query.get('period')==='quarter')?query.get('period') as Period:undefined;
    const icTemplate=isPlans&&query.get('template')==='ic'&&query.get('id')==='new';
    const selected = query.get('id');
    const active = selected === 'new' || (selected && /^[1-9][0-9]{0,14}$/.test(selected)) ? selected : null;
    const draftId=query.get('draft');
    const needsId=active==='new'&&!validDraftId(draftId)&&query.get('resume')!=='legacy';
    useEffect(()=>{
        if(!needsId)return;
        const next=new URLSearchParams(location.search);
        next.set('draft',crypto.randomUUID());
        navigate(location.pathname+'?'+next,{replace:true});
    },[needsId,navigate]);
    const [terms, setTerms] = useState('');
    const [search, setSearch] = useState('');
    const month=validMonth.test(query.get('month')??'')?query.get('month')!:'';
    const [showFiles,setShowFiles]=useState(false);
    const articleView=view==='articles';
    const articleStatus=articleView&&(query.get('status')==='published'||query.get('status')==='unpublished')?query.get('status')!:'';
    const [tag, setTag] = useState('');
    const [result, setResult] = useState<Result>();
    const [error, setError] = useState('');
    const [cachedList,setCachedList]=useState(false);
    const [loading,setLoading]=useState(true);
    const [pageError,setPageError]=useState(false);
    const [refresh, setRefresh] = useState(0);
    const [more, setMore] = useState(false);
    const [notice,setNotice] = useState('');
    const [focused,setFocused] = useState(false);
    const [drafts,setDrafts]=useState<DraftRow[]>([]);
    const [draftError,setDraftError]=useState(false);
    const [onlyDrafts,setOnlyDrafts]=useState(false);
    const [draftRevision,setDraftRevision]=useState(0);
    const [listReady,setListReady]=useState(false);
    const [localSearch,setLocalSearch]=useState('');
    const draftSearch=onlyDrafts?localSearch:search;
    const generation = useRef(0);
    const listRequest=useRef('');
    const listController=useRef<AbortController>();
    const list = useRef<HTMLElement>(null);
    const scroll = useRef(0);
    const path = isPlans?'/life/plans':view === 'all' ? base : `${base}/${view}`;
    const showBackup = canBackup && !isPlans && query.get('panel') === 'backup';
    const workspaceQuery = {...(!isPlans&&group?{collection:group}:{}),...(related?{related}:{}),...(period?{period}:{}),
        ...(month?{month}:{}),...(articleStatus?{status:articleStatus}:{})};
    const workspaceLink=(id?:string)=>path+((id||Object.keys(workspaceQuery).length)?'?'+new URLSearchParams({...workspaceQuery,...(id?{id}:{})}):'');
    const effectiveTag=related?followupTag(related):period?planTags[period]:tag;
    const filters={...(search?{q:search}:{}),...(month?{month}:{}),...(effectiveTag?{tag:effectiveTag}:{}),...(group?{group:collectionPrefix+group}:{})};
    const params = new URLSearchParams({view,...filters,...(articleView?articleStatus?{articleStatus}:{}:{includeDrafts:'1'})});
    const requestPath = '/?' + params.toString();
    const legacyView=articleView?(articleStatus==='published'?'published':articleStatus==='unpublished'?'article-drafts':null):view;
    const legacyPath=legacyView&&!month?'/?'+new URLSearchParams({view:legacyView,...filters}):null;
    const cacheParams=new URLSearchParams(params);
    cacheParams.delete('q');
    const cacheKey=accountStorageKey('blog-note-list:/?'+cacheParams,owner);
    const [lastRead,setLastRead]=useState<number>();
    useEffect(()=>{
        let last=0;
        const recheck=()=>{
            if(document.hidden||!navigator.onLine||Date.now()-last<1500)return;
            last=Date.now();setRefresh(v=>v+1);
        };
        const changed=(event:StorageEvent)=>{
            if(event.key===accountStorageKey('draft-changed',owner))setDraftRevision(v=>v+1);
        };
        window.addEventListener('storage',changed);
        window.addEventListener('online',recheck);
        window.addEventListener('focus',recheck);
        document.addEventListener('visibilitychange',recheck);
        return ()=>{
            window.removeEventListener('storage',changed);window.removeEventListener('online',recheck);
            window.removeEventListener('focus',recheck);document.removeEventListener('visibilitychange',recheck);
        };
    },[owner]);
    useEffect(() => {
        const controller = new AbortController();
        const current = ++generation.current;
        listController.current=controller;
        if(listRequest.current!==requestPath){listRequest.current=requestPath;setResult(undefined);setCachedList(false);setLastRead(undefined);}
        setError('');setPageError(false);setMore(false);setLoading(true);
        const live=()=>!controller.signal.aborted&&current===generation.current&&getCookie('token')===token;
        let remoteLoaded=false;
        const localList=async()=>{
            const read=(key:string)=>getCached<Result>(key,owner).catch(()=>null);
            const snapshot=await read(cacheKey)??(legacyPath&&!search?await read(accountStorageKey('blog-note-list:'+legacyPath,owner)):null)
                ??(!month&&!search&&!effectiveTag&&!group&&legacyView?await read(accountStorageKey('blog-note-list:'+legacyView,owner)):null);
            if(!snapshot||!Array.isArray(snapshot.value?.notes)||!live())return;
            const visible=await Promise.all(snapshot.value.notes.filter(note=>!search||[note.title,note.excerpt,note.day,...note.tags].some(value=>value?.toLowerCase().includes(search.toLowerCase()))).map(async note=>(await getCached<boolean>(deletedKey(owner,note.id),owner).catch(()=>null))?.value?null:note));
            if(!live()||remoteLoaded)return;
            setResult(currentResult=>currentResult??{notes:visible.filter((note):note is NoteSummary=>note!==null),next:null});
            setLastRead(snapshot.updatedAt);setCachedList(true);
        };
        const local=localList();
        void readNotesList<Result>(token,requestPath,controller.signal).then(data=>{
            if(!live())return;
            remoteLoaded=true;setLastRead(Date.now());setResult(data);setCachedList(false);
            if(!search)void setCached(cacheKey,data,owner).catch(()=>undefined);
        }).catch(async failure=>{
            await local;
            if(live())setError(notesReadError(failure));
        }).finally(()=>{if(live())setLoading(false);});
        return () => controller.abort();
    },[owner,token,requestPath,cacheKey,legacyPath,legacyView,refresh,search,month,effectiveTag,group]);
    const next = async () => {
        if (!result?.next || more || loading || cachedList) return;
        const current = generation.current;
        const signal=listController.current?.signal;
        setMore(true); setPageError(false);
        try {
            const page = await readNotesList<Result>(token, requestPath + '&after=' + encodeURIComponent(result.next),signal);
            if (!signal?.aborted&&current===generation.current&&getCookie('token')===token) setResult({notes:[...result.notes,...page.notes.filter(note => !result.notes.some(old => old.id === note.id))],next:page.next});
        } catch { if (!signal?.aborted&&current===generation.current) setPageError(true); }
        finally { if (current === generation.current) setMore(false); }
    };
    const returnToList = () => {setFocused(false);navigate(workspaceLink());};
    const newKind:Kind = articleView?'article':!group&&(query.get('kind')==='diary'||view==='diary')?'diary':'memo';
    const openNew = (kind:Kind) => navigate(`${base}/${isArticle(kind)?'articles':kind}?id=new`);
    const groupedNew=group||related ? (isPlans?'plan:'+String(period??'month')+(icTemplate?':ic':''):'group:'+String(group)+':'+String(related??'')) : undefined;
    const newSlot=(groupedNew??newKind)+(validDraftId(draftId)?'~'+draftId:'');
    const currentGroupNew=()=>navigate(workspaceLink('new'));
    const changeFilter=(key:'month'|'status',value:string)=>{
        if(!window.dispatchEvent(new Event('site:before-leave-note',{cancelable:true})))return;
        const nextParams=new URLSearchParams(query);nextParams.delete('id');nextParams.delete('draft');nextParams.delete('resume');
        if(value)nextParams.set(key,value);else nextParams.delete(key);
        navigate(path+(nextParams.size?'?'+nextParams:''));
    };
    useEffect(()=>{if(!active&&list.current)list.current.scrollTop=scroll.current;},[active]);
    useEffect(()=>{
        let live=true;
        readDraftIndex(owner,draftSearch).then(rows=>{
            if(!live||getCookie('token')!==token)return;
            setDrafts(rows);setListReady(true);
            setDraftError(false);
        }).catch(()=>{if(live)setDraftError(true);});
        return ()=>{live=false;};
    },[active,draftId,owner,token,refresh,draftRevision,draftSearch,onlyDrafts,view,group,related,period,icTemplate]);
    const matchingDrafts=drafts.filter(row=>{
        if(isPlans)return Boolean(row.period)&&(!period||row.period===period);
        if(row.period||month&&!row.day.startsWith(month)||tag&&!row.tags.includes(tag))return false;
        if(group&&row.group!==group||related&&!row.tags.includes(followupTag(related)))return false;
        if(view==='articles')return isArticle(row.kind)&&(!articleStatus||row.published===(articleStatus==='published'));
        return view==='all'||row.kind===view;
    });
    const visibleIds=new Set(result?.notes.map(note=>String(note.id)));
    const localRows=matchingDrafts.filter(row=>onlyDrafts||!visibleIds.has(row.slot));
    const localById=new Map(matchingDrafts.map(row=>[row.slot,row]));
    const editedIds=new Set(localById.keys());
    const notifyDraft=()=>{
        setDraftRevision(v=>v+1);
        try{localStorage.setItem(accountStorageKey('draft-changed',owner),crypto.randomUUID());}catch{}
    };
    const recent=[
        ...matchingDrafts.map(row=>({href:row.href,label:row.label,at:row.updatedAt??0})),
        ...(result?.notes??[]).filter(row=>!editedIds.has(String(row.id))).map(row=>({
            href:workspaceLink(String(row.id)),label:row.title,at:row.updatedAt*1000
        })),
    ].sort((a,b)=>b.at-a.at).slice(0,4);
    return <main className={`notes-workspace${active ? ' notes-open' : ''}${active&&focused?' notes-focused':''}`}>
        <Helmet><title>{`${isPlans?'周期计划':showBackup?'云备份':'笔记'} - ${process.env.NAME}`}</title><meta name="robots" content="noindex,nofollow" /></Helmet>
        {showBackup && <>
            <header className="notes-toolbar"><h1>云备份</h1><Link href={backupLink(path,query,false)}>返回笔记</Link></header>
            <Suspense fallback={<p>正在读取备份工具…</p>}><BackupControls token={token} onRestored={() => setRefresh(value=>value+1)} /></Suspense>
        </>}
        {/* Keep the editor and undo history mounted while viewing backups. */}
        <div hidden={showBackup}>
        <header className="notes-toolbar"><h1>{isPlans?'周期计划':'笔记'}</h1><div>
            {active && <button className="notes-return" onClick={returnToList}>返回列表</button>}
            {active&&<button aria-pressed={focused} onClick={()=>setFocused(value=>!value)} className="notes-focus">{focused?'退出专注':'专注模式'}</button>}
            {!isPlans&&!articleView&&!active&&<button type="button" onClick={()=>setShowFiles(true)}>全部文件</button>}
            <NoteHistory owner={owner} openCopy={navigate} />
            {!isPlans&&(view==='diary'||view==='memo')?<button type="button" data-leave-draft onClick={()=>group?currentGroupNew():openNew(view)}>新建{noteKindLabels[view]}</button>:<details className="notes-new" onClick={e=>{
                if((e.target as Element).closest('button,a'))e.currentTarget.open=false;
            }}><summary>{isPlans?'新建计划':'新建'}</summary><div>{isPlans?<>
                <Link href="/life/plans?period=month&id=new">月度计划</Link>
                <Link href="/life/plans?period=quarter&id=new">季度计划</Link>
                <Link href="/life/plans?period=month&id=new&template=ic">IC 实践模板</Link>
            </>:<>
                <button type="button" onClick={()=>openNew('diary')}>日记</button>
                <button type="button" onClick={()=>openNew('memo')}>备忘录</button>
                <button type="button" onClick={()=>openNew('article')}>写文章</button>
            </>}</div></details>}
        </div></header>
        {showFiles&&<Suspense fallback={<p role="status">正在打开文件库…</p>}>
            <FileLibrary owner={owner} token={token} onClose={()=>setShowFiles(false)}/>
        </Suspense>}
        <OfflineReady />
        <div className="notes-columns">
            <section className="notes-list" ref={list} onScroll={event=>{
                if (event.currentTarget.getClientRects().length) scroll.current=event.currentTarget.scrollTop;
            }} aria-label="笔记列表">
                {view!=='all'&&<nav className="notes-nav" aria-label={isPlans?'计划周期':'分组与标签'}>
                    {isPlans?<><Link href="/life/plans" aria-current={!period?'page':undefined}>全部计划</Link>
                        <Link href="/life/plans?period=month" aria-current={period==='month'?'page':undefined}>月度</Link>
                        <Link href="/life/plans?period=quarter" aria-current={period==='quarter'?'page':undefined}>季度</Link></>:
                        <WorkspaceCollections key={view} token={token} route={path} scope={articleView?'blog':view} selected={group} onChange={()=>setRefresh(value=>value+1)} />}
                </nav>}
                <form onSubmit={e=>{
                    e.preventDefault();
                    if(onlyDrafts){setLocalSearch(terms.trim());setDraftRevision(v=>v+1);}
                    else setSearch(terms.trim());
                }}>
                    <input type="search" aria-label={onlyDrafts?'搜索本机草稿':'搜索笔记'} maxLength={120} value={terms} onChange={e=>{
                        setTerms(e.target.value);
                        if(!e.target.value){if(onlyDrafts)setLocalSearch('');else setSearch('');}
                    }} />
                    <button type="submit">搜索</button>
                </form>
                {!isPlans&&<div className="notes-list-filters"><label>年月 <input data-leave-draft type="month" aria-label="筛选年月" value={month} onChange={event=>changeFilter('month',event.target.value)} /></label>
                    {month&&<button type="button" data-leave-draft onClick={()=>changeFilter('month','')}>清除年月</button>}
                    {articleView&&<label>状态 <select data-leave-draft aria-label="文章状态" value={articleStatus} onChange={event=>changeFilter('status',event.target.value)}>
                        <option value="">全部文章</option><option value="unpublished">未发布</option><option value="published">已发布</option>
                    </select></label>}
                </div>}
                {tag && <button onClick={()=>setTag('')}>清除标签「{tag}」</button>}
                {(matchingDrafts.length>0||onlyDrafts)&&<button type="button" className="notes-local-filter"
                    aria-pressed={onlyDrafts} onClick={()=>{
                        if(!onlyDrafts)setLocalSearch(search);
                        setTerms(search);setOnlyDrafts(value=>!value);
                    }}>
                    {onlyDrafts?'显示全部':'本机草稿 · '+matchingDrafts.length}
                </button>}
                {draftError&&<p role="alert">本机草稿列表暂不可用。<button type="button" onClick={()=>setDraftRevision(v=>v+1)}>重试</button></p>}
                {localRows.map(item=><Link className="notes-local-row" key={item.slot}
                    href={/^\d+$/.test(item.slot)?workspaceLink(item.slot):item.href}
                    aria-current={item.slot===(active==='new'?newSlot:active)?'page':undefined}>
                    <strong>{item.label}</strong><small>{item.day} · 本机草稿</small>
                </Link>)}
                {onlyDrafts&&listReady&&!localRows.length&&!draftError&&<p>没有符合条件的本机草稿。</p>}
                {notice && <p role="status">{notice}</p>}
                {!onlyDrafts&&<>
                {error&&<p role="alert">{error} {search&&'仅查本机稿和已缓存的标题、摘要、日期及标签。'}{lastRead&&'上次读取 '+new Date(lastRead).toLocaleString()+'。'} {result?.notes.length?'正在显示上次读取的列表。':'当前无法确认云端是否有记录。'} <button type="button" onClick={()=>setRefresh(value=>value+1)}>重试</button></p>}
                {group&&!isPlans&&view!=='memo'&&view!=='diary'&&<button type="button" data-leave-draft onClick={currentGroupNew}>新建{group}</button>}
                {loading&&(!result?.notes.length||cachedList)&&<p role="status">正在读取云端{isPlans?'计划':'列表'}…</p>}
                {(listReady||draftError)&&!localRows.length&&!loading&&!cachedList&&!error&&result?.notes.length===0&&<p>{search||tag||month?'没有符合条件的记录。':isPlans?'暂无周期计划。':'暂无记录。'}</p>}
                {result?.notes.map(note => <article className="notes-row" key={note.id}>
                    <Link href={workspaceLink(String(note.id))} aria-current={String(note.id)===active?'page':undefined}>
                        <strong>{note.pinned?'⌖ ':''}{localById.get(String(note.id))?.label || note.title || '未命名笔记'}</strong>
                        <small>{localById.get(String(note.id))?.day??note.day} · {editedIds.has(String(note.id))?'本机修改待同步':isArticle(note.kind)?note.draft?'未发布':'已发布':noteKindLabels[note.kind]}</small>
                        <span>{localById.get(String(note.id))?.excerpt??note.excerpt}</span>
                    </Link>
                    {!isPlans&&!related&&note.tags.some(name=>!name.startsWith(collectionPrefix)&&!name.startsWith('后日谈关联-')) &&
                        <div>{note.tags.filter(name=>!name.startsWith(collectionPrefix)&&!name.startsWith('后日谈关联-'))
                            .map(name=><button key={name} onClick={()=>setTag(name)}>#{name}</button>)}</div>}
                </article>)}
                {pageError&&<p role="alert">下一页暂未读取。</p>}
                {result?.next&&!cachedList&&!error&&<button disabled={more||loading} onClick={()=>void next()}>{more?'正在载入…':pageError?'重试下一页':'加载更多'}</button>}
                </>}
            </section>
            <section className="notes-reader" aria-label="笔记正文">
                {active ? <Suspense fallback={<p role="status">正在打开笔记…</p>}>{!needsId&&<NoteEditor key={`${active}:${active==='new'?newSlot:''}`} owner={owner} token={token} id={active} canRecoverLegacy={canBackup&&!groupedNew}
                    group={group} related={related} slot={newSlot} period={period} icTemplate={icTemplate}
                    defaultKind={newKind} defaultDraft={isArticle(newKind)}
                    relatedNotes={result?.notes??[]}
                    onDraft={notifyDraft}
                    onCopy={navigate}
                    onSaved={(id,form)=>{
                        notifyDraft();
                        setRefresh(value=>value+1);
                        if(id&&form) {
                            const savedPeriod=isPlans&&readWindow(form.summary)?.period;
                            navigate(savedPeriod?`/life/plans?period=${savedPeriod}&id=${id}`:group||targetView(form)===view?workspaceLink(String(id)):`${base}/${targetView(form)}?id=${id}`);
                        }
                    }}
                    onDiscarded={uncertain=>{
                        notifyDraft();
                        setNotice(uncertain?'已移除本机暂存稿。之前的云端提交结果未确认。':'已移除本机暂存稿。');
                        if(uncertain)setRefresh(value=>value+1);
                        returnToList();
                    }}
                    onDeleted={id=>{notifyDraft();setResult(current=>current&&({...current,notes:current.notes.filter(note=>note.id!==id)}));setNotice('云端记录已删除。');setRefresh(value=>value+1);returnToList();}}
                    onPublished={id=>{notifyDraft();setRefresh(value=>value+1);navigate(`${base}/articles?status=published&id=${id}`);}} />}</Suspense>
                    : recent.length?<nav aria-label="最近编辑" className="notes-recent"><h2>最近编辑</h2>{recent.map(item=><Link key={item.href} href={item.href}>{item.label||'未命名笔记'}</Link>)}</nav>:<p className="notes-empty-reader">{isPlans?'选择或新建计划。':articleView?'选择或撰写文章。':'选择或新建笔记。'}</p>}
            </section>
        </div>
        </div>
    </main>;
}
