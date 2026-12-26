import {isArticle,draftKey,legacyKey,deletedKey,importedKey,initialForm,sameForm,legacyWriting,type Local,type LegacyWriting,type Detail} from './note-drafts';
import {readDraftIndex,type DraftRow} from './note-index';
import {diaryTitle,retitleDiary} from '../../../server/src/utils/diary-title';
import { useContext, useDeferredValue, useEffect, useRef, useState } from 'react';
import { getCookie } from 'typescript-cookie';
import { Link, useLocation, useSearch } from 'wouter';
import { Helmet } from 'react-helmet';
import {lazy,Suspense} from 'react';
const Preview=lazy(()=>import('./note-preview'));
function NoteMarkdown(props:{content:string;owner:number;token:string}){
    return <Suspense fallback={<p role="status">正在排版…</p>}><Preview {...props}/></Suspense>;
}
import { ArticleImage } from '../components/article-image';
import { maxNoteImages,noteImageIds,normalizeImageUrl,setArticleCover } from '../../../server/src/utils/image';
import { accountStorageKey, getCached, setCached, setCachedIfEmpty } from '../data/local-first';
import { ProfileContext } from '../state/profile';
import { writingAccountId } from '../utils/writing-access';
import { Cache } from '../utils/cache';
import { BackupControls } from './notes-backup';
import { backupLink } from '../components/site-navigation';
import { notesError, notesReadError, notesRequest, NotesRequestError, readNotesList } from './notes-api';
import { noteWriteFields,prepareNoteCreate,type Kind,type NoteCreateAttempt,type NoteForm } from './notes-form';
import { client } from '../main';
import { headersWithAuth } from '../utils/auth';
import { collectionName,collectionPrefix,collections,followupTag,WorkspaceCollections } from './note-collections';
import { currentWindow,icPlanBody,milestones,nextAction,planBody,planCollection,planTags,readWindow,type Period } from './note-plans';
import { readLifeTodos,type LifeTodo } from '../features/life/model';
import { PictureEditor,type ImageInEditor,type PictureEditorHandle } from './note-image-editor';
import { ImageLibrary } from './note-image-library';
import { asMarkdownImage,rememberNoteImage,uploadNoteImages } from './note-media';
import '../styles/notes.css';

export type NotesView = 'all' | 'diary' | 'memo' | 'articles';
type NoteSummary = { id:number; kind:Kind; title:string; excerpt:string; day:string; updatedAt:number; pinned:boolean; tags:string[];draft?:boolean };
type Result = { notes:NoteSummary[]; next:string|null };
export const noteKindLabels: Record<Kind,string> = {diary:'日记',memo:'备忘录',article:'文章',essay:'随笔'};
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
    const [terms, setTerms] = useState('');
    const [search, setSearch] = useState('');
    const month=validMonth.test(query.get('month')??'')?query.get('month')!:'';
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
    const cacheKey=accountStorageKey('blog-note-list:'+requestPath,owner);
    useEffect(() => {
        const controller = new AbortController();
        const current = ++generation.current;
        listController.current=controller;
        if(listRequest.current!==requestPath){listRequest.current=requestPath;setResult(undefined);setCachedList(false);}
        setError('');setPageError(false);setMore(false);setLoading(true);
        const live=()=>!controller.signal.aborted&&current===generation.current&&getCookie('token')===token;
        let remoteLoaded=false;
        const localList=async()=>{
            const read=(key:string)=>getCached<Result>(key,owner).catch(()=>null);
            const snapshot=await read(cacheKey)??(legacyPath&&!search?await read(accountStorageKey('blog-note-list:'+legacyPath,owner)):null)
                ??(!month&&!search&&!effectiveTag&&!group&&legacyView?await read(accountStorageKey('blog-note-list:'+legacyView,owner)):null);
            if(!snapshot||!Array.isArray(snapshot.value?.notes)||!live())return;
            const visible=await Promise.all(snapshot.value.notes.map(async note=>(await getCached<boolean>(deletedKey(owner,note.id),owner).catch(()=>null))?.value?null:note));
            if(!live()||remoteLoaded)return;
            setResult(currentResult=>currentResult??{notes:visible.filter((note):note is NoteSummary=>note!==null),next:null});
            setCachedList(true);
        };
        const local=localList();
        void readNotesList<Result>(token,requestPath,controller.signal).then(data=>{
            if(!live())return;
            remoteLoaded=true;setResult(data);setCachedList(false);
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
    const currentGroupNew=()=>navigate(workspaceLink('new'));
    const changeFilter=(key:'month'|'status',value:string)=>{
        const nextParams=new URLSearchParams(query);nextParams.delete('id');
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
    },[active,owner,token,refresh,draftRevision,draftSearch,onlyDrafts,view,group,related,period,icTemplate]);
    const matchingDrafts=drafts.filter(row=>{
        if(isPlans)return Boolean(row.period)&&(!period||row.period===period);
        if(row.period||month&&!row.day.startsWith(month)||tag&&!row.tags.includes(tag))return false;
        if(group&&row.group!==group||related&&!row.tags.includes(followupTag(related)))return false;
        if(view==='articles')return isArticle(row.kind)&&(!articleStatus||row.published===(articleStatus==='published'));
        return view==='all'||row.kind===view;
    });
    const visibleIds=new Set(result?.notes.map(note=>String(note.id)));
    const localRows=matchingDrafts.filter(row=>onlyDrafts||!visibleIds.has(row.slot));
    const editedIds=new Set(matchingDrafts.map(row=>row.slot));
    return <main className={`notes-workspace${active ? ' notes-open' : ''}${active&&focused?' notes-focused':''}`}>
        <Helmet><title>{`${isPlans?'周期计划':showBackup?'云备份':'笔记'} - ${process.env.NAME}`}</title><meta name="robots" content="noindex,nofollow" /></Helmet>
        {showBackup && <>
            <header className="notes-toolbar"><h1>云备份</h1><Link href={backupLink(path,query,false)}>返回笔记</Link></header>
            <BackupControls token={token} onRestored={() => setRefresh(value=>value+1)} />
        </>}
        {/* Keep the editor and undo history mounted while viewing backups. */}
        <div hidden={showBackup}>
        <header className="notes-toolbar"><h1>{isPlans?'周期计划':'笔记'}</h1><div>
            {active && <button className="notes-return" onClick={returnToList}>返回列表</button>}
            {active&&<button aria-pressed={focused} onClick={()=>setFocused(value=>!value)} className="notes-focus">{focused?'退出专注':'专注模式'}</button>}
            <details className="notes-new" onClick={e=>{
                if((e.target as Element).closest('button,a'))e.currentTarget.open=false;
            }}><summary>{isPlans?'新建计划':'新建'}</summary><div>{isPlans?<>
                <Link href="/life/plans?period=month&id=new">月度计划</Link>
                <Link href="/life/plans?period=quarter&id=new">季度计划</Link>
                <Link href="/life/plans?period=month&id=new&template=ic">IC 实践模板</Link>
            </>:<>
                <button type="button" onClick={()=>openNew('diary')}>日记</button>
                <button type="button" onClick={()=>openNew('memo')}>备忘录</button>
                <button type="button" onClick={()=>openNew('article')}>写文章</button>
            </>}</div></details>
        </div></header>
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
                {!isPlans&&<div className="notes-list-filters"><label>年月 <input type="month" aria-label="筛选年月" value={month} onChange={event=>changeFilter('month',event.target.value)} /></label>
                    {month&&<button type="button" onClick={()=>changeFilter('month','')}>清除年月</button>}
                    {articleView&&<label>状态 <select aria-label="文章状态" value={articleStatus} onChange={event=>changeFilter('status',event.target.value)}>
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
                    aria-current={item.slot===(active==='new'?groupedNew??newKind:active)?'page':undefined}>
                    <strong>{item.label}</strong><small>{item.day} · 本机草稿</small>
                </Link>)}
                {onlyDrafts&&listReady&&!localRows.length&&!draftError&&<p>没有符合条件的本机草稿。</p>}
                {notice && <p role="status">{notice}</p>}
                {!onlyDrafts&&<>
                {error&&<p role="alert">{error} {result?.notes.length?'正在显示上次读取的列表。':'当前无法确认云端是否有记录。'} <button type="button" onClick={()=>setRefresh(value=>value+1)}>重试</button></p>}
                {group&&!isPlans&&<button type="button" onClick={currentGroupNew}>新建{group}</button>}
                {loading&&(!result?.notes.length||cachedList)&&<p role="status">正在读取云端{isPlans?'计划':'列表'}…</p>}
                {(listReady||draftError)&&!localRows.length&&!loading&&!cachedList&&!error&&result?.notes.length===0&&<p>{search||tag||month?'没有符合条件的记录。':isPlans?'暂无周期计划。':'暂无记录。'}</p>}
                {result?.notes.map(note => <article className="notes-row" key={note.id}>
                    <Link href={workspaceLink(String(note.id))} aria-current={String(note.id)===active?'page':undefined}>
                        <strong>{note.pinned?'⌖ ':''}{note.title || '未命名笔记'}</strong>
                        <small>{note.day} · {editedIds.has(String(note.id))?'待同步':isArticle(note.kind)?note.draft?'未发布':'已发布':noteKindLabels[note.kind]}</small>
                        <span>{note.excerpt}</span>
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
                {active ? <NoteEditor key={`${active}:${active==='new'?groupedNew??newKind:''}`} owner={owner} token={token} id={active} canRecoverLegacy={canBackup&&!groupedNew}
                    group={group} related={related} slot={groupedNew} period={period} icTemplate={icTemplate}
                    defaultKind={newKind} defaultDraft={isArticle(newKind)}
                    onDraft={()=>setDraftRevision(v=>v+1)}
                    onCopy={()=>openNew('article')}
                    onSaved={(id,form)=>{
                        setRefresh(value=>value+1);
                        if(id&&form) {
                            const savedPeriod=isPlans&&readWindow(form.summary)?.period;
                            navigate(savedPeriod?`/life/plans?period=${savedPeriod}&id=${id}`:group||targetView(form)===view?workspaceLink(String(id)):`${base}/${targetView(form)}?id=${id}`);
                        }
                    }}
                    onDiscarded={uncertain=>{
                        setNotice(uncertain?'已移除本机暂存稿。之前的云端提交结果未确认。':'已移除本机暂存稿。');
                        if(uncertain)setRefresh(value=>value+1);
                        returnToList();
                    }}
                    onDeleted={id=>{setResult(current=>current&&({...current,notes:current.notes.filter(note=>note.id!==id)}));setNotice('云端记录已删除。');setRefresh(value=>value+1);returnToList();}}
                    onPublished={id=>{setRefresh(value=>value+1);navigate(`${base}/articles?status=published&id=${id}`);}} />
                    : <p className="notes-empty-reader">{isPlans?'选择或新建计划。':articleView?'选择或撰写文章。':'选择或新建笔记。'}</p>}
            </section>
        </div>
        </div>
    </main>;
}

function NoteEditor({ owner, token, id, defaultKind, defaultDraft, canRecoverLegacy, onDraft, onSaved, onPublished, onCopy, onDeleted,onDiscarded,group,related,slot,period,icTemplate }:
    {owner:number;token:string;id:string;defaultKind:Kind;defaultDraft:boolean;canRecoverLegacy:boolean;
        onDraft:()=>void;onSaved:(id?:number,form?:NoteForm)=>void;onPublished:(id:number)=>void;onCopy:()=>void;onDeleted:(id:number)=>void;onDiscarded:(uncertain:boolean)=>void;
        group?:string;related?:string;slot?:string;period?:Period;icTemplate:boolean}) {
    const record = id==='new'?slot??defaultKind:id;
    const storage = draftKey(owner,record);
    const [local,setLocal] = useState<Local>();
    const [cloud,setCloud] = useState<Detail>();
    const [editing,setEditing] = useState(id==='new');
    const [status,displayStatus] = useState('');
    const noticeVersion=useRef(0);
    const setStatus=(text:string)=>{noticeVersion.current++;displayStatus(text);};
    const pendingDraft=useRef<Local>();
    const listRefresh=useRef<number>();
    const [storageFailed,setStorageFailed]=useState(false);
    const [cloudUnread,setCloudUnread]=useState(false);
    const [busy,setBusy] = useState(false);
    const [legacy,setLegacy] = useState<LegacyWriting>();
    const [unassigned,setUnassigned] = useState(false);
    const [mode,setMode] = useState<'edit'|'preview'|'split'>('edit');
    const previewBody=useDeferredValue(mode==='split'?local?.form.content??'':'');
    const [confirmPublish,setConfirmPublish] = useState(false);
    const [confirmDelete,setConfirmDelete] = useState<'cloud'|'local'>();
    const [settingsOpen,setSettingsOpen] = useState(false);
    const [sourceMode,setSourceMode]=useState(false);
    const [picker,setPicker]=useState<{body:string;start:number;end:number}>();
    const [selectedImage,setSelectedImage]=useState<{image:ImageInEditor;body:string}>();
    const [description,setDescription]=useState('');
    const [tagOptions,setTagOptions] = useState<string[]>([]);
    const [todoOptions,setTodoOptions]=useState<LifeTodo[]>();
    const [evidenceOptions,setEvidenceOptions]=useState<NoteSummary[]>();
    const [months,setMonths]=useState<{id:number;title:string;content:string;summary?:string}[]>([]);
    const profile=useContext(ProfileContext);
    const editor = useRef<PictureEditorHandle>(null);
    const publishDialog = useRef<HTMLDialogElement>(null);
    const deleteDialog = useRef<HTMLDialogElement>(null);
    const imageDialog=useRef<HTMLDialogElement>(null);
    const loaded = useRef(true);
    const localRef = useRef<Local>();
    const write = (value:Local|undefined) => {
        localRef.current = value;setLocal(value);
        return setCached(storage,value ?? null,owner);
    };
    const fetchNote = () => notesRequest<Detail>(token,'/'+id);
    const isActive = () => loaded.current && getCookie('token')===token;
    const tagScope = !local||isArticle(local.form.kind) ? 'blog' : local.form.kind;
    const planWindow=readWindow(local?.form.summary??cloud?.summary);
    const isPlan=group===planCollection||Boolean(cloud?.tags.includes(collectionPrefix+planCollection));
    const canLinkLife=profile?.role==='owner'||profile?.role==='trusted';
    useEffect(()=>{
        if(!settingsOpen)return;
        let active=true;
        setTagOptions([]);
        void client.tag.options.get({query:{scope:tagScope},headers:headersWithAuth()}).then(({data})=>{
            if(active&&Array.isArray(data))setTagOptions(data.map(tag=>tag.name));
        }).catch(()=>undefined);
        return ()=>{active=false;};
    },[settingsOpen,tagScope,token]);
    useEffect(()=>{
        setMonths([]);
        if(!cloud||!isPlan||readWindow(cloud.summary)?.period!=='quarter')return;
        const references=[...new Set([...cloud.content.matchAll(/\]\(\/life\/plans\?period=month&id=([1-9][0-9]{0,14})\)/g)].map(match=>match[1]))].slice(0,3);
        const controller=new AbortController();
        void Promise.all(references.map(reference=>notesRequest<Detail>(token,'/'+reference,{signal:controller.signal}).catch(()=>undefined))).then(rows=>{
            if(!controller.signal.aborted&&getCookie('token')===token)setMonths(rows.filter((row):row is Detail=>
                Boolean(row?.tags.includes(collectionPrefix+planCollection)&&readWindow(row.summary)?.period==='month')));
        });
        return ()=>controller.abort();
    },[cloud,isPlan,token]);
    useEffect(() => {
        let active = true;
        loaded.current = true;
        void (async()=>{
            const cached = await getCached<Local|null>(storage,owner).catch(()=>null);
            if (!active) return;
            if (cached?.value) { localRef.current=cached.value;setLocal(cached.value);setEditing(true);setStatus('有本机未同步内容。'); }
            else if (id==='new') {
                const form=initialForm(defaultKind,defaultDraft);
                if(group)form.tags.push(collectionPrefix+group);
                if(group===planCollection) {
                    const window=currentWindow(period??'month',form.day);
                    form.summary=JSON.stringify(window);form.tags.push(planTags[window.period]);
                }
                if(related) form.tags.push(followupTag(related));
                const value={form,tagsInput:form.tags.join('，')};
                localRef.current=value;setLocal(value);
            }
            if (canRecoverLegacy) {
                const old=await getCached<Local|null>(legacyKey(record),owner).catch(()=>null);
                if (active) setUnassigned(Boolean(old?.value?.form.content.trim()));
            }
            if (id!=='new') {
                try {
                    const note=await fetchNote();
                    if(active){
                        setCloud(note);
                        const old=await legacyWriting(owner,Number(id),note.kind,note);
                        if(active)setLegacy(old);
                    }
                }
                catch (error) {
                    if(active){setCloudUnread(true);setStatus(notesError(error)+(cached?.value?' 本机修改已保留。':''));}
                }
            } else if(!slot) {
                    const old=await legacyWriting(owner,undefined,defaultKind,initialForm(defaultKind,true));
                if(active)setLegacy(old);
            }
        })();
        return ()=>{active=false;loaded.current=false;window.clearTimeout(listRefresh.current);};
    },[id,owner,storage,token,record,canRecoverLegacy,defaultKind,defaultDraft,group,related,slot,period,icTemplate]);
    useEffect(()=>{
        const protect=(event:BeforeUnloadEvent)=>{
            if(!pendingDraft.current&&!storageFailed)return;
            event.preventDefault();
            event.returnValue='';
        };
        window.addEventListener('beforeunload',protect);
        return ()=>window.removeEventListener('beforeunload',protect);
    },[storageFailed]);
    const retryRead=async()=>{
        if(!isActive()||busy||id==='new')return;
        setBusy(true);
        try{
            const note=await fetchNote();
            if(!isActive())return;
            setCloud(note);
            setCloudUnread(false);
            setStatus(localRef.current?(note.revision===localRef.current.revision?'本机已保留，待同步。':'云端有其他版本，请先对照。'):'');
        }catch(error){if(isActive())setStatus(notesError(error));}
        finally{if(isActive())setBusy(false);}
    };
    const change = (value:Local) => {
        // Persist immediately. A completed local write must not replace a newer sync or conflict message.
        const version=noticeVersion.current;
        pendingDraft.current=value;
        void write(value).then(()=>{
            if(pendingDraft.current!==value)return;
            pendingDraft.current=undefined;
            if(!isActive()||localRef.current!==value)return;
            setStorageFailed(false);
            if(version===noticeVersion.current)displayStatus('本机已保留，待同步。');
            // Only refresh the sidebar after a pause. The draft itself has already been committed.
            window.clearTimeout(listRefresh.current);
            listRefresh.current=window.setTimeout(onDraft,500);
        }).catch(()=>{
            if(pendingDraft.current!==value)return;
            pendingDraft.current=undefined;
            if(isActive()&&localRef.current===value)setStorageFailed(true);
        });
    };
    const editCloud = (note=cloud) => {
        if(!note)return;
        const form=noteWriteFields(note);
        setStorageFailed(false);
        localRef.current={form,revision:note.revision,tagsInput:form.tags.join('，')};
        setLocal(localRef.current);setEditing(true);
    };
    const formForSave = ():NoteForm|undefined => {
        if (!local) return;
        const form = noteWriteFields({...local.form,tags:local.tagsInput.split(/[，,\n]/).map(tag=>tag.trim()).filter(Boolean)});
        if(!isArticle(form.kind))form.draft=false;
        if(form.kind==='diary'&&!form.title.trim())form.title=diaryTitle(form.day);
        if (!form.content.trim()) {setStatus('请输入正文。');return;}
        if(noteImageIds(form.content).length>maxNoteImages){setStatus(`每篇最多 ${maxNoteImages} 张图片库图片。`);return;}
        if (form.tags.includes(collectionPrefix+planCollection)) {
            const window=readWindow(form.summary);
            if (!form.title.trim()||!window||window.start>window.end) {setStatus('请填写计划名称和有效的起止日期。');return;}
            form.day=window.start;
            form.tags=[...form.tags.filter(tag=>tag!==planTags.month&&tag!==planTags.quarter),planTags[window.period]];
        }
        if(isPlan&&!form.tags.includes(collectionPrefix+planCollection)) {setStatus('请保留周期计划分组。');return;}
        if (form.tags.length>20 || form.tags.some(tag=>tag.length>64)) {setStatus('最多 20 个标签，每个不超过 64 字。');return;}
        return form;
    };
    const save = async (keepEditing=false) => {
        if (busy || !local) return;
        if (getCookie('token')!==token) {setStatus('会话已变化，请重新打开。');return;}
        const form = formForSave();
        if (!form || (cloud && isArticle(cloud.kind) && !cloud.draft)) return;
        const finishUpdate=async(saved:Detail,message:string)=>{
            await setCached(storage,null,owner);
            if(!isActive())return;
            setStorageFailed(false);
            window.clearTimeout(listRefresh.current);
            setCloud(saved);
            if(keepEditing)editCloud(saved);
            else {localRef.current=undefined;setLocal(undefined);setEditing(false);}
            setStatus(message);
            if(isPlan)onSaved(saved.id,saved);else onSaved();
        };
        setBusy(true);setStatus('正在同步…');
        let attempt:NoteCreateAttempt|undefined;
        try {
            if (id==='new') {
                attempt=prepareNoteCreate(form,local.attempt);
                await write({...local,attempt});
                if(!isActive())return;
                await uploadNoteImages(owner,token,attempt.form.content);
                if(!isActive())return;
                const result = await notesRequest<{insertedId:number}>(token,'/',{method:'POST',body:JSON.stringify({...attempt.form,clientKey:attempt.key})});
                if (getCookie('token')!==token || !loaded.current) return;
                if (JSON.stringify(attempt.form)!==JSON.stringify(form)) {
                    const saved = await notesRequest<Detail>(token,'/'+result.insertedId);
                    await setCached(draftKey(owner,String(result.insertedId)),{form,tagsInput:local.tagsInput,revision:saved.revision},owner);
                }
                await write(undefined);onSaved(result.insertedId,form);
            } else {
                if (!local.revision) throw new Error('Missing revision');
                if (cloud && cloud.revision!==local.revision) {
                    throw new NotesRequestError(409);
                }
                await uploadNoteImages(owner,token,form.content);
                if(!isActive())return;
                await notesRequest<{saved:true}>(token,'/'+id,{method:'POST',body:JSON.stringify({...form,revision:local.revision})});
                const saved = await fetchNote();
                if (getCookie('token')!==token || !loaded.current) return;
                await finishUpdate(saved,'已同步');
            }
        } catch (error) {
            if (!isActive()) return;
            if(attempt && error instanceof NotesRequestError && [400,413,422].includes(error.status)) {
                await write({...local,attempt:{...attempt,rejected:true}}).catch(()=>undefined);
                if(!isActive())return;
            }
            if (error instanceof NotesRequestError && error.status===409 && id!=='new') {
                const latest = await fetchNote().catch(()=>undefined);
                if (isActive()) {
                    if(latest && sameForm(latest,form)) {
                        await finishUpdate(latest,'已核对云端，同步成功。');return;
                    }
                    if(latest)setCloud(latest);
                    setStatus('云端有其他版本，本机修改已保留。请先对照云端。');
                }
            } else setStatus(notesError(error)+' 本机内容已保留。');
        } finally { if(loaded.current)setBusy(false); }
    };
    const publish = async () => {
        if (!isActive() || busy || !local || !cloud || !isArticle(cloud.kind)) return;
        const form = formForSave();
        if (!form || !form.title.trim() || !local.revision) {setStatus('请填写标题和正文，并确认云端稿件已载入。');return;}
        if (local.revision!==cloud.revision) {setStatus('请先核对云端版本。');return;}
        setBusy(true);setStatus('正在发布…');
        try {
            await uploadNoteImages(owner,token,form.content);
            if(!isActive())return;
            const result=await notesRequest<{id:number}>(token,`/${id}/publish`,{method:'POST',body:JSON.stringify({
                title:form.title,content:form.content,summary:form.summary??'',kind:form.kind,tags:form.tags,revision:local.revision,
                images:noteImageIds(form.content),
            })});
            if (!isActive()) return;
            const published=await fetchNote();
            if (!isActive()) return;
            await write(undefined);
            setCloud(published);setEditing(false);setStatus('已确认发布。');onPublished(result.id);
        } catch(error) {
            if (!isActive()) return;
            if (error instanceof NotesRequestError && error.status===409) {
                const latest=await fetchNote().catch(()=>undefined);
                if (!isActive()) return;
                if (latest) setCloud(latest);
                setStatus('云端版本已变化，本机稿已保留。请核对后重新确认发布。');
            } else if (error instanceof NotesRequestError && error.status===400) {
                setStatus('发布校验未通过。请核对标题、正文及私密图片或链接。');
            } else setStatus('发布结果暂未确认。本机稿已保留，可重新核对后重试。');
        } finally {if(isActive())setBusy(false);}
    };
    const copyAsArticle = async () => {
        const source=localRef.current?.form ?? cloud;
        if (!source || !isActive() || isArticle(source.kind) || !source.content.trim()) return;
        const key=draftKey(owner,'article');
        try {
            if (await legacyWriting(owner,undefined,'article',initialForm('article',true))) {
                setStatus('已有本机文章稿。请先同步这份稿，再复制笔记。');return;
            }
            // Inline media is left in the original note. The copied body is reviewed before publication.
            const content=source.content.replace(/!\[[^\]\n]*\]\([^\n]*?\)/g,'');
            const created=await setCachedIfEmpty<Local>(key,{form:{...initialForm('article',true),title:source.title,content},tagsInput:''},owner);
            if(isActive()) {
                if(created)onCopy();
                else setStatus('已有本机文章稿。请先同步这份稿，再复制笔记。');
            }
        } catch {if(isActive())setStatus('无法保存文章副本，原笔记已保留。');}
    };
    const insertMarkdown = (before:string, after='',lineStart=false) => {
        const current=localRef.current;
        const field=editor.current;
        if (!current || !field) return;
        const {start,end}=field.selection();
        const text=current.form.content;
        if(lineStart&&start>0&&text[start-1]!=='\n')before='\n'+before;
        const content=text.slice(0,start)+before+text.slice(start,end)+after+text.slice(end);
        if(content.length>1_000_000){setStatus('正文已达到长度上限。');return;}
        change({...current,form:{...current.form,content}});
        requestAnimationFrame(()=>{field.focus();field.select(start+before.length,end+before.length);});
    };
    const imagePosition=()=>{
        const body=localRef.current?.form.content;
        const range=editor.current?.selection();
        if(body!==undefined&&range)return {body,...range};
    };
    const replaceImage=(position:NonNullable<typeof picker>,markup:string)=>{
        const current=localRef.current;
        if(!isActive()||!current)return;
        if(current.form.content!==position.body){setStatus('正文已变化，请重新选择插入位置。');return;}
        const content=position.body.slice(0,position.start)+markup+position.body.slice(position.end);
        if(content.length>1_000_000){setStatus('正文已达到长度上限。');return;}
        if(noteImageIds(content).length>maxNoteImages){setStatus(`每篇最多 ${maxNoteImages} 张图片库图片。`);return;}
        change({...current,form:{...current.form,content}});
        requestAnimationFrame(()=>{const field=editor.current;if(!field)return;field.focus();field.select(position.start+markup.length,position.start+markup.length);});
    };
    const selectImage=(src:string,alt:string,position=picker??imagePosition())=>{
        setPicker(undefined);
        if(!position||!normalizeImageUrl(src))return;
        const previous=position.body.slice(position.start,position.end);
        const markup=asMarkdownImage(src,alt);
        replaceImage(position,previous.startsWith('![')?markup:`\n\n${markup}\n\n`);
    };
    const selectImageFile = async (file:File) => {
        const position=picker??imagePosition();
        if(!isActive()||busy||!position)return;
        setPicker(undefined);setBusy(true);setStatus('正在保存本机图片…');
        try {
            const image=await rememberNoteImage(owner,token,file);
            if(isActive())selectImage(image.src,image.alt,position);
        } catch(error) {if(isActive())setStatus(error instanceof Error&&error.message.startsWith('请选择')?error.message:'本机图片未能保存，正文已保留。');}
        finally {if(isActive())setBusy(false);}
    };
    const recoverUnassigned = async () => {
        try {
            const previous = (await getCached<Local|null>(legacyKey(record),owner))?.value;
            if (!isActive() || !previous || isArticle(previous.form.kind) || localRef.current?.form.content.trim()) return;
            change({...previous,revision:previous.revision ?? cloud?.revision});
            setEditing(true);setUnassigned(false);
        } catch { if(isActive())setStatus('暂时无法读取旧暂存稿。'); }
    };
    const recoverOlderWriting = () => {
        if (!canRecoverLegacy || !local || local.form.content.trim() || !window.confirm('该旧稿没有账号标记。确认它属于你，并复制到当前账号？')) return;
        const cache=Cache.with(id==='new'?undefined:Number(id));
        try {
            const content=cache.get('content');
            const kind=cache.get('kind');
            if (!content?.trim() || (kind && (isArticle(local.form.kind) ? kind!=='article'&&kind!=='essay' : kind!==local.form.kind))) {
                setStatus('当前类型没有可恢复的旧写作稿。');return;
            }
            change({...local,form:{...local.form,title:cache.get('title')??'',content,summary:cache.get('summary')??''},
                tagsInput:(cache.get('tags')??'').split('#').map(part=>part.trim()).filter(Boolean).join('，')});
        } catch {setStatus('暂时无法读取旧写作稿。');}
    };
    const removeNote = async () => {
        if (!cloud || !isActive() || busy) return;
        setBusy(true);
        const finish=async()=>{
            await Promise.allSettled([write(undefined),setCached(deletedKey(owner,cloud.id),true,owner)]);
            if(isActive())onDeleted(cloud.id);
        };
        try {
            await notesRequest<{deleted:true}>(token,'/'+cloud.id,{method:'DELETE',body:JSON.stringify({revision:cloud.revision})});
            if (!isActive()) return;
            await finish();
        } catch(error) {
            if(!isActive())return;
            const latest=await fetchNote().catch(failure=>failure);
            if(!isActive())return;
            if(latest instanceof NotesRequestError && latest.status===404) await finish();
            else {if(latest && !(latest instanceof Error))setCloud(latest as Detail);setStatus(notesError(error));}
        }
        finally {if(isActive())setBusy(false);}
    };
    const discardLocal = async () => {
        if (!isActive()||busy||!localRef.current)return;
        setBusy(true);
        try {
            await setCached(storage,null,owner);
            if (isActive())onDiscarded(Boolean(local?.attempt&&!local.attempt.rejected));
        } catch {if(isActive())setStatus('暂未移除本机暂存稿，请重试。');}
        finally {if(isActive())setBusy(false);}
    };
    useEffect(()=>{
        if (confirmPublish && !publishDialog.current?.open) publishDialog.current?.showModal();
    },[confirmPublish]);
    useEffect(()=>{
        if (confirmDelete && !deleteDialog.current?.open) deleteDialog.current?.showModal();
    },[confirmDelete]);
    useEffect(()=>{if(selectedImage&&!imageDialog.current?.open)imageDialog.current?.showModal();},[selectedImage]);
    const activeTags=editing&&local?local.tagsInput.split(/[，,\n]/).map(tag=>tag.trim()):cloud?.tags;
    const sourceId=activeTags?.find(tag=>/^后日谈关联-[1-9]\d{0,14}$/.test(tag))?.slice(followupTag('').length);
    const sourcePath=sourceId&&'/blog/notes?id='+sourceId;
    const body=editing?local?.form.content:cloud?.content;
    return <>
        {(status||editing)&&<div className="notes-draft-status" role="status">{storageFailed
            ? <><span role="alert">本机未能保存，请保留页面。</span><button type="button" disabled={busy} onClick={()=>{if(localRef.current)change(localRef.current);}}>重试</button></>
            :status}
            {cloudUnread&&!storageFailed&&<button type="button" disabled={busy} onClick={()=>void retryRead()}>重新读取云端</button>}
        </div>}
        {sourcePath&&!body?.includes(']('+sourcePath+')')&&<Link className="life-link" href={sourcePath}>查看原记录</Link>}
        {legacy && !busy && !local?.attempt && (!local?.form.content.trim() || !editing) && <button type="button" onClick={()=>{
            setEditing(true);setBusy(true);
            void write({form:legacy.form,revision:cloud?.revision,tagsInput:legacy.form.tags.join('，')})
                .then(()=>setCached(importedKey(owner,legacy.source),true,owner))
                .then(()=>{if(isActive()){setLegacy(undefined);setStatus('旧稿已复制到本机工作区。');}})
                .catch(()=>{if(isActive())setStatus('暂未确认本机保存，旧稿仍可恢复。');})
                .finally(()=>{if(isActive())setBusy(false);});
        }}>复制旧写作页的本机稿</button>}
        {unassigned && canRecoverLegacy && !busy && !local?.form.content.trim() && <details className="notes-recover">
            <summary>恢复旧浏览器暂存稿</summary>
            <p>旧暂存稿没有账号标记。只有确认这份稿是你留下的，再复制到当前账号。</p>
            <button type="button" onClick={()=>void recoverUnassigned()}>确认复制旧暂存稿</button>
        </details>}
        {editing && local ? <form className="notes-edit" onSubmit={e=>{e.preventDefault();void save();}}
            onKeyDown={event=>{
                if(!(event.ctrlKey||event.metaKey)||event.altKey||event.shiftKey||event.key.toLowerCase()!=='s')return;
                event.preventDefault();
                if(event.repeat||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||busy)return;
                if(cloudUnread){setStatus('请先重新读取云端，核对版本后再同步。');return;}
                if(cloud&&isArticle(cloud.kind)&&!cloud.draft){
                    setStatus('编辑中的文章仅暂存在本机。发布更新需单独确认。');
                }else if(id==='new'||cloud)void save(true);
            }}>
            <fieldset disabled={busy}>
                <div className="notes-edit-toolbar">
                    <div role="group" aria-label="编辑视图">
                        <button type="button" aria-pressed={mode==='edit'} onClick={()=>setMode('edit')}>编辑</button>
                        <button type="button" aria-pressed={mode==='preview'} onClick={()=>setMode('preview')}>预览</button>
                        <button className="notes-split-toggle" type="button" aria-pressed={mode==='split'} onClick={()=>setMode('split')}>并排预览</button>
                    </div>
                    <div>
                        {!(cloud&&isArticle(cloud.kind)&&!cloud.draft) && <button type="submit" title="保存并同步（Ctrl / ⌘ + S）" aria-keyshortcuts="Control+s Meta+s" disabled={id!=='new'&&!cloud}>{isArticle(local.form.kind)?'保存文章':'保存并同步'}</button>}
                        <button type="button" aria-expanded={settingsOpen} aria-controls="note-editor-settings" onClick={()=>setSettingsOpen(value=>!value)}>设置</button>
                        {cloud&&isArticle(cloud.kind)&&<button className="notes-publish" type="button" onClick={()=>setConfirmPublish(true)}>{cloud.draft?'发布文章':'发布更新'}</button>}
                    </div>
                </div>
                {settingsOpen&&<section className="notes-editor-settings" id="note-editor-settings" aria-label="编辑设置">
                    <div className="notes-editor-meta">
                        {!isPlan&&<label>类型<select value={local.form.kind} onChange={e=>change({...local,form:local.form.title.trim()?retitleDiary(local.form,{kind:e.target.value as Kind}):{...local.form,kind:e.target.value as Kind}})}>
                            {isArticle(local.form.kind)?<><option value="article">文章</option><option value="essay">随笔</option></>:<><option value="diary">日记</option><option value="memo">备忘录</option></>}
                        </select></label>}
                        {!isPlan&&(!cloud||cloud.draft||!isArticle(cloud.kind))&&<label>日期<input type="date" value={local.form.day} onChange={e=>change({...local,form:local.form.title.trim()?retitleDiary(local.form,{day:e.target.value}):{...local.form,day:e.target.value}})} /></label>}
                        {(!cloud||cloud.draft||!isArticle(cloud.kind))&&<label><input type="checkbox" checked={local.form.pinned} onChange={e=>change({...local,form:{...local.form,pinned:e.target.checked}})} />置顶</label>}
                    </div>
                    <label>标签（用逗号分隔）<input value={local.tagsInput} maxLength={1320} onChange={e=>change({...local,tagsInput:e.target.value})} /></label>
                    {!!tagOptions.length&&<div className="notes-markdown-tools" aria-label="已有标签">{tagOptions.slice(0,30).map(tag=>{
                        const selected=local.tagsInput.split(/[，,\n]/).map(value=>value.trim()).filter(Boolean);
                        const has=selected.includes(tag);
                        return <button key={tag} type="button" aria-pressed={has} onClick={()=>change({...local,tagsInput:(has?selected.filter(name=>name!==tag):[...selected,tag]).join('，')})}>{tag}</button>;
                    })}</div>}
                    {isArticle(local.form.kind)&&<label>摘要<textarea rows={3} value={local.form.summary??''} maxLength={5000} onChange={e=>change({...local,form:{...local.form,summary:e.target.value}})} /></label>}
                    <button type="button" onClick={()=>setConfirmDelete('local')}>移除本机稿</button>
                    {cloud&&<button type="button" onClick={()=>setConfirmDelete('cloud')}>删除云端记录</button>}
                    {!isPlan&&!isArticle(local.form.kind)&&<button type="button" onClick={()=>void copyAsArticle()}>复制为文章</button>}
                    {canRecoverLegacy&&!local.form.content.trim()&&<button type="button" onClick={recoverOlderWriting}>恢复更早的浏览器写作稿</button>}
                </section>}
                <label className="notes-title">标题<input value={local.form.title} maxLength={500} onChange={e=>change({...local,form:{...local.form,title:e.target.value}})} /></label>
                {isPlan&&planWindow&&<div className="notes-editor-meta">
                    <label>周期<select value={planWindow.period} onChange={event=>{
                        const next=currentWindow(event.target.value as Period,planWindow.start);
                        change({...local,form:{...local.form,summary:JSON.stringify(next)}});
                    }}><option value="month">月度</option><option value="quarter">季度</option></select></label>
                    <label>开始日期<input type="date" value={planWindow.start} onChange={event=>{
                        if(event.target.value)change({...local,form:{...local.form,summary:JSON.stringify({...planWindow,start:event.target.value})}});
                    }} /></label>
                    <label>截止日期<input type="date" min={planWindow.start} value={planWindow.end} onChange={event=>{
                        if(event.target.value)change({...local,form:{...local.form,summary:JSON.stringify({...planWindow,end:event.target.value})}});
                    }} /></label>
                </div>}
                {mode!=='preview'&&<div className="notes-markdown-tools" role="group" aria-label="Markdown 工具">
                    {isPlan&&!local.form.content&&<button type="button" onClick={()=>insertMarkdown(icTemplate?icPlanBody:planBody)}>{icTemplate?'插入 IC 实践模板':'插入计划提纲'}</button>}
                    {!isPlan&&!local.form.content&&group&&Object.hasOwn(collections,group)&&<button type="button"
                        onClick={()=>insertMarkdown(collections[group as keyof typeof collections])}>插入分组提纲</button>}
                    <button type="button" onClick={()=>insertMarkdown('## ','',true)}>小标题</button>
                    <button type="button" onClick={()=>insertMarkdown('- ','',true)}>列表</button>
                    <button type="button" onClick={()=>insertMarkdown('- [ ] ','',true)}>清单</button>
                    <button type="button" onClick={()=>insertMarkdown('[','](https://)')}>链接</button>
                    {isPlan&&canLinkLife&&<button type="button" onClick={()=>{
                        void readLifeTodos().then(result=>{if(isActive())setTodoOptions(result.filter(item=>item.type==='task').slice(0,100));})
                            .catch(()=>{if(isActive())setStatus('暂时无法读取待办。');});
                    }}>关联待办</button>}
                    {isPlan&&<button type="button" onClick={()=>{
                        const filters=new URLSearchParams({view:'all'});
                        if(planWindow?.period==='quarter') {
                            filters.set('group',collectionPrefix+planCollection);filters.set('tag',planTags.month);
                        }
                        void notesRequest<Result>(token,'/?'+filters).then(result=>{
                            if(isActive())setEvidenceOptions(result.notes.filter(row=>String(row.id)!==id));
                        }).catch(error=>{if(isActive())setStatus(notesError(error));});
                    }}>{planWindow?.period==='quarter'?'关联月度计划':'关联证据笔记'}</button>}
                    <button type="button" onClick={()=>setPicker(imagePosition())}>插入图片</button>
                    <button type="button" aria-pressed={sourceMode} onClick={()=>setSourceMode(value=>!value)}>Markdown 源码</button>
                </div>}
                <div className={`notes-document${mode==='split'?' notes-document-split':''}`}>
                    <div hidden={mode==='preview'}>正文<PictureEditor ref={editor} owner={owner} token={token} source={sourceMode} disabled={busy}
                        value={local.form.content} onChange={content=>{const current=localRef.current;if(current)change({...current,form:{...current.form,content}});}}
                        onFile={file=>void selectImageFile(file)} onUrl={url=>selectImage(url,'图片')}
                        onImage={image=>{const current=localRef.current;if(!busy&&current){setDescription(image.alt);setSelectedImage({image,body:current.form.content});}}}/></div>
                    {mode!=='edit'&&<section className="notes-document-preview" aria-label="正文预览"><NoteMarkdown content={mode==='split'?previewBody:local.form.content} owner={owner} token={token} /></section>}
                </div>
                {todoOptions&&<label>已有待办<select value="" onChange={event=>{
                    const todo=todoOptions.find(item=>String(item.id)===event.target.value);
                    if(todo){insertMarkdown(`\n[待办 #${todo.id}](/life/todos?todo=${todo.id})\n`);setTodoOptions(undefined);}
                }}><option value="">选择要关联的待办</option>{todoOptions.map(item=><option value={item.id} key={item.id}>{item.content}</option>)}</select></label>}
                {evidenceOptions&&<label>{planWindow?.period==='quarter'?'月度计划':'证据笔记'}<select value="" onChange={event=>{
                    const note=evidenceOptions.find(item=>String(item.id)===event.target.value);
                    if(!note)return;
                    const url=planWindow?.period==='quarter'?`/life/plans?period=month&id=${note.id}`:`/blog/notes?id=${note.id}`;
                    insertMarkdown(`\n[记录 #${note.id}](${url})\n`);setEvidenceOptions(undefined);
                }}><option value="">选择记录</option>{evidenceOptions.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>}

                {cloud && local.revision!==cloud.revision && <details><summary>对照云端版本</summary>
                    <h3>{cloud.title}</h3><pre>{cloud.content}</pre>
                    <button type="button" onClick={()=>change({...local,revision:cloud.revision})}>确认以本机内容作为下一次保存版本</button>
                </details>}
            </fieldset>
        </form> : cloud ? <><header className="notes-detail-head">
            <div><h2>{cloud.title}</h2><small>{isPlan&&planWindow?`${planTags[planWindow.period]} · ${planWindow.start} 至 ${planWindow.end}`:`${cloud.day} · ${noteKindLabels[cloud.kind]}`}{isArticle(cloud.kind)?cloud.draft?' · 未发布':' · 已发布':''}</small></div>
            <div><button onClick={()=>editCloud()}>继续编辑</button><button disabled={busy} type="button" onClick={()=>setConfirmDelete('cloud')}>删除</button>
            {isPlan&&nextAction(cloud.content)&&<Link href={`/life/todos?plan=${cloud.id}`}>安排下一步</Link>}
            {!isPlan&&!isArticle(cloud.kind)&&<button type="button" onClick={()=>void copyAsArticle()}>复制为文章</button>}
            {isArticle(cloud.kind)&&!cloud.draft&&<Link href={`/blog/feed/${cloud.id}`}>查看公开文章</Link>}</div>
        </header>
        {isPlan&&<p>{milestones(cloud.content).done} / {milestones(cloud.content).total} 项里程碑完成</p>}
        {months.length>0&&<ul>{months.map(month=><li key={month.id}>
            <Link href={`/life/plans?period=month&id=${month.id}`}>{month.title}</Link>
            {' · '}{milestones(month.content).done} / {milestones(month.content).total} 项完成
        </li>)}</ul>}
        <NoteMarkdown content={cloud.content} owner={owner} token={token} />
        </> : !status && <p role="status">正在打开笔记…</p>}
        {picker&&<ImageLibrary owner={owner} token={token} onClose={()=>setPicker(undefined)} onSelect={selectImage} onFile={file=>void selectImageFile(file)} />}
        {selectedImage&&<dialog ref={imageDialog} className="notes-publish-dialog note-image-dialog" aria-label="图片选项" onClose={()=>setSelectedImage(undefined)}>
            <h2>图片选项</h2>
            <ArticleImage src={selectedImage.image.src} alt={selectedImage.image.alt} owner={owner} token={token}
                onOpen={url=>window.open(url,'_blank','noopener,noreferrer')}/>
            <label>图片说明<input value={description} maxLength={120} onChange={e=>setDescription(e.target.value)} /></label>
            <div className="notes-markdown-tools">
                <button type="button" onClick={()=>{replaceImage({body:selectedImage.body,start:selectedImage.image.from,end:selectedImage.image.to},asMarkdownImage(selectedImage.image.src,description));setSelectedImage(undefined);}}>更新说明</button>
                <button type="button" onClick={()=>{setPicker({body:selectedImage.body,start:selectedImage.image.from,end:selectedImage.image.to});setSelectedImage(undefined);}}>替换图片</button>
                {local&&isArticle(local.form.kind)&&<button type="button" onClick={()=>{
                    const current=localRef.current;
                    if(current?.form.content===selectedImage.body){
                        const content=setArticleCover(current.form.content,selectedImage.image.src);
                        if(content.length<=1_000_000)change({...current,form:{...current.form,content}});
                    }
                    setSelectedImage(undefined);
                }}>设为封面</button>}
                <button type="button" onClick={()=>{replaceImage({body:selectedImage.body,start:selectedImage.image.from,end:selectedImage.image.to},'');setSelectedImage(undefined);}}>移除图片</button>
                <button type="button" onClick={()=>imageDialog.current?.close()}>关闭</button>
            </div>
        </dialog>}
        {confirmPublish&&local&&<dialog ref={publishDialog} className="notes-publish-dialog" aria-label="确认公开发布" onClose={()=>setConfirmPublish(false)}>
            <h2>{cloud?.draft?'公开发布文章':'公开发布更新'}</h2>
            <p>确认后，以下正文、链接及配图会公开。图片库配图共 {noteImageIds(local.form.content).length} 张。</p>
            <h3>{local.form.title||'（缺少标题）'}</h3>
            {local.form.summary&&<p>{local.form.summary}</p>}
            {!!local.tagsInput.trim()&&<p>公开标签 · {local.tagsInput}</p>}
            <div className="notes-publish-preview"><NoteMarkdown content={local.form.content} owner={owner} token={token} /></div>
            <div className="notes-publish-actions">
                <button autoFocus type="button" onClick={()=>publishDialog.current?.close()}>返回修改</button>
                <button className="notes-publish" type="button" onClick={()=>{publishDialog.current?.close();void publish();}}>确认公开发布</button>
            </div>
        </dialog>}
        {confirmDelete&&<dialog ref={deleteDialog} className="notes-publish-dialog" aria-label="确认删除" onClose={()=>setConfirmDelete(undefined)}>
            <h2>{confirmDelete==='local'?'移除本机暂存稿？':`删除「${cloud?.title||'未命名记录'}」？`}</h2>
            {confirmDelete==='local'?<p>这会移除当前浏览器的暂存内容。{local?.attempt?'如果之前的同步状态未确认，可到云端列表查看是否已收到。':''}</p>
                :<p>{cloud&&isArticle(cloud.kind)&&!cloud.draft?'删除后，公开链接将无法访问。':'删除后，此记录会从云端列表移除。'}
                    {editing?' 此记录的本机修改也会移除。':''}</p>}
            <div className="notes-publish-actions">
                <button autoFocus type="button" onClick={()=>deleteDialog.current?.close()}>取消</button>
                <button className="notes-publish" type="button" onClick={()=>{
                    deleteDialog.current?.close();
                    if(confirmDelete==='local')void discardLocal();else void removeNote();
                }}>{confirmDelete==='local'?'确认移除':'确认删除'}</button>
            </div>
        </dialog>}
    </>;
}
