import { useContext, useEffect, useRef, useState } from 'react';
import { getCookie } from 'typescript-cookie';
import { Link, useLocation, useSearch } from 'wouter';
import { Helmet } from 'react-helmet';
import { Markdown } from '../components/markdown';
import { getCached, setCached } from '../data/local-first';
import { ProfileContext } from '../state/profile';
import { writingAccountId } from '../utils/writing-access';
import { Cache } from '../utils/cache';
import { BackupControls } from './notes-backup';
import { notesRequest, NotesRequestError } from './notes-api';
import '../styles/notes.css';

type Kind = 'diary' | 'memo';
export type NotesView = 'all' | Kind | 'draft';
type NoteSummary = { id:number; kind:Kind; title:string; excerpt:string; day:string; updatedAt:number; pinned:boolean; tags:string[] };
type NoteForm = { kind:Kind; title:string; content:string; day:string; draft:boolean; pinned:boolean; tags:string[] };
type Detail = NoteForm & { id:number; revision:string };
type Local = { form:NoteForm; tagsInput:string; revision?:string; attempt?:{ key:string; form:NoteForm } };
type Result = { notes:NoteSummary[]; next:string|null };
const views: Record<NotesView, string> = { all:'全部笔记', diary:'日记', memo:'备忘录', draft:'草稿' };
const base = '/blog/notes';

export function NotesPage({ view = 'all' }:{ view?: NotesView }) {
    const profile = useContext(ProfileContext);
    const token = getCookie('token');
    const owner = writingAccountId(profile, token);
    if (!token || owner === null) return <p role="status">登录有写作权限的账号后查看笔记。</p>;
    return <Workspace key={owner} owner={owner} token={token} view={view} canBackup={profile?.role==='owner'} />;
}

function Workspace({ owner, token, view, canBackup }: {owner:number;token:string;view:NotesView;canBackup:boolean}) {
    const [,navigate] = useLocation();
    const query = new URLSearchParams(useSearch());
    const selected = query.get('id');
    const active = selected === 'new' || (selected && /^[1-9][0-9]{0,14}$/.test(selected)) ? selected : null;
    const [terms, setTerms] = useState('');
    const [search, setSearch] = useState('');
    const [day, setDay] = useState('');
    const [tag, setTag] = useState('');
    const [result, setResult] = useState<Result>();
    const [error, setError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [more, setMore] = useState(false);
    const generation = useRef(0);
    const list = useRef<HTMLElement>(null);
    const scroll = useRef(0);
    const path = view === 'all' ? base : `${base}/${view}`;
    const params = new URLSearchParams({ view, ...(search ? {q:search} : {}), ...(view==='diary' && day ? {day} : {}), ...(tag ? {tag} : {}) });
    const requestPath = '/?' + params.toString();
    useEffect(() => {
        const controller = new AbortController();
        const current = ++generation.current;
        setResult(undefined); setError(''); setMore(false);
        notesRequest<Result>(token, requestPath, {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15_000)])})
            .then(data => { if (!controller.signal.aborted && current === generation.current) setResult(data); })
            .catch(() => { if (!controller.signal.aborted && current === generation.current) setError('暂时无法读取云端笔记。'); });
        return () => controller.abort();
    },[token, requestPath, refresh]);
    const next = async () => {
        if (!result?.next || more) return;
        const current = generation.current;
        setMore(true); setError('');
        try {
            const page = await notesRequest<Result>(token, requestPath + '&after=' + encodeURIComponent(result.next));
            if (current === generation.current) setResult({notes:[...result.notes,...page.notes.filter(note => !result.notes.some(old => old.id === note.id))],next:page.next});
        } catch { if (current === generation.current) setError('下一页读取失败，可重试。'); }
        finally { if (current === generation.current) setMore(false); }
    };
    const open = (id:string|number) => navigate(`${path}?id=${id}`);
    const returnToList = () => navigate(path);
    useEffect(()=>{if(!active&&list.current)list.current.scrollTop=scroll.current;},[active]);
    return <main className={`notes-workspace${active ? ' notes-open' : ''}`}>
        <Helmet><title>笔记 - {process.env.NAME}</title><meta name="robots" content="noindex,nofollow" /></Helmet>
        <header className="notes-toolbar"><h1>笔记</h1><div>
            {active && <button className="notes-return" onClick={returnToList}>返回列表</button>}
            <button onClick={() => open('new')}>新建{view==='diary' ? '日记' : '笔记'}</button>
            {canBackup && <BackupControls token={token} onRestored={() => setRefresh(value=>value+1)} />}
        </div></header>
        <div className="notes-columns">
            <nav className="notes-nav" aria-label="笔记分类">
                {(Object.keys(views) as NotesView[]).map(item => <Link key={item} href={item==='all'?base:`${base}/${item}`} aria-current={view===item?'page':undefined}>{views[item]}</Link>)}
                {view==='diary' && <label>日期<input type="date" value={day} onChange={e=>setDay(e.target.value)} /></label>}
            </nav>
            <section className="notes-list" ref={list} onScroll={event=>{
                if (event.currentTarget.getClientRects().length) scroll.current=event.currentTarget.scrollTop;
            }} aria-label="笔记列表">
                <form onSubmit={e=>{e.preventDefault();setSearch(terms.trim());}}>
                    <input aria-label="搜索笔记" placeholder="搜索标题、正文、标签" maxLength={120} value={terms} onChange={e=>{setTerms(e.target.value);if(!e.target.value)setSearch('');}} />
                    <button type="submit">搜索</button>
                </form>
                {tag && <button onClick={()=>setTag('')}>清除标签「{tag}」</button>}
                {error && <p role="alert">{error} <button onClick={()=>result?.next ? void next() : setRefresh(value=>value+1)}>重试</button></p>}
                {!result && !error && <p role="status">正在载入笔记…</p>}
                {result?.notes.length===0 && <p>{search||tag||day?'没有符合条件的笔记。':'暂无笔记。'}</p>}
                {result?.notes.map(note => <article className="notes-row" key={note.id}>
                    <Link href={`${path}?id=${note.id}`} aria-current={String(note.id)===active?'page':undefined}>
                        <strong>{note.pinned?'⌖ ':''}{note.title || '未命名笔记'}</strong>
                        <small>{note.day} · {views[note.kind]}</small>
                        <span>{note.excerpt}</span>
                    </Link>
                    {note.tags.length>0 && <div>{note.tags.map(name=><button key={name} onClick={()=>setTag(name)}>#{name}</button>)}</div>}
                </article>)}
                {result?.next && <button disabled={more} onClick={()=>void next()}>{more?'正在载入…':'加载更多'}</button>}
            </section>
            <section className="notes-reader" aria-label="笔记正文">
                {active ? <NoteEditor key={active} owner={owner} token={token} id={active}
                    defaultKind={view==='diary'?'diary':'memo'} defaultDraft={view==='draft'}
                    onSaved={id=>{setRefresh(value=>value+1);if(id)open(id);}} />
                    : <p className="notes-empty-reader">选择一条笔记，或新建笔记。</p>}
            </section>
        </div>
    </main>;
}

function initialForm(kind: Kind, draft:boolean): NoteForm {
    return {kind,title:'',content:'',day:new Date(Date.now()+8*3600_000).toISOString().slice(0,10),draft,pinned:false,tags:[]};
}

function NoteEditor({ owner, token, id, defaultKind, defaultDraft, onSaved }:
    {owner:number;token:string;id:string;defaultKind:Kind;defaultDraft:boolean;onSaved:(id?:number)=>void}) {
    const storage = `blog-note-draft:v1:${id==='new'?defaultKind:id}`;
    const [local,setLocal] = useState<Local>();
    const [cloud,setCloud] = useState<Detail>();
    const [editing,setEditing] = useState(id==='new');
    const [status,setStatus] = useState('');
    const [busy,setBusy] = useState(false);
    const [legacy,setLegacy] = useState<NoteForm>();
    const [preview,setPreview] = useState(false);
    const loaded = useRef(true);
    const localRef = useRef<Local>();
    const write = (value:Local|undefined) => {
        localRef.current = value;setLocal(value);
        return setCached(storage,value ?? null,owner);
    };
    const fetchNote = () => notesRequest<Detail>(token,'/'+id);
    useEffect(() => {
        let active = true;
        loaded.current = true;
        void (async()=>{
            const cached = await getCached<Local|null>(storage,owner).catch(()=>null);
            if (!active) return;
            if (cached?.value) { localRef.current=cached.value;setLocal(cached.value);setEditing(true);setStatus('有本机未同步内容。'); }
            else if (id==='new') {
                const value={form:initialForm(defaultKind,defaultDraft),tagsInput:''};
                localRef.current=value;setLocal(value);
            }
            if (id!=='new') {
                try {
                    const note=await fetchNote();
                    if(active){
                        setCloud(note);
                        setLegacy(legacyWriting(owner,Number(id),note.kind,note));
                    }
                }
                catch { if(active)setStatus(cached?.value?'云端暂不可用。本机修改已保留。':'无法读取笔记，请重新打开。'); }
            } else if(active) setLegacy(legacyWriting(owner,undefined,defaultKind,initialForm(defaultKind,true)));
        })();
        return ()=>{active=false;loaded.current=false;};
    },[id,owner,storage,token]);
    const change = (value:Local) => {
        setStatus('正在保存本机修改…');
        void write(value).then(()=>{if(loaded.current && localRef.current===value)setStatus('本机已保留，待同步。');})
            .catch(()=>{if(loaded.current && localRef.current===value)setStatus('本机存储失败，请复制正文后重试。');});
    };
    const editCloud = () => {
        if(!cloud)return;
        const { id:unused, revision, ...form } = cloud;
        localRef.current={form,revision,tagsInput:form.tags.join('，')};
        setLocal(localRef.current);setEditing(true);
    };
    const save = async () => {
        if (busy || !local) return;
        if (getCookie('token')!==token) {setStatus('会话已变化，请重新打开。');return;}
        const form:NoteForm = {...local.form,tags:local.tagsInput.split(/[，,\n]/).map(tag=>tag.trim()).filter(Boolean)};
        if (!form.content.trim()) {setStatus('请输入正文。');return;}
        if (form.tags.length>20 || form.tags.some(tag=>tag.length>64)) {setStatus('最多 20 个标签，每个不超过 64 字。');return;}
        setBusy(true);setStatus('正在同步…');
        try {
            if (id==='new') {
                const attempt = local.attempt ?? {key:'notes-'+crypto.randomUUID(),form};
                await write({...local,attempt});
                const result = await notesRequest<{insertedId:number}>(token,'/',{method:'POST',body:JSON.stringify({...attempt.form,clientKey:attempt.key})});
                if (getCookie('token')!==token || !loaded.current) return;
                if (JSON.stringify(attempt.form)!==JSON.stringify(form)) {
                    const saved = await notesRequest<Detail>(token,'/'+result.insertedId);
                    await setCached(`blog-note-draft:v1:${result.insertedId}`,{form,tagsInput:local.tagsInput,revision:saved.revision},owner);
                }
                await write(undefined);onSaved(result.insertedId);
            } else {
                if (!local.revision) throw new Error('Missing revision');
                if (cloud && cloud.revision!==local.revision) {
                    throw new NotesRequestError(409);
                }
                await notesRequest<{saved:true}>(token,'/'+id,{method:'POST',body:JSON.stringify({...form,revision:local.revision})});
                const saved = await fetchNote();
                if (getCookie('token')!==token || !loaded.current) return;
                setCloud(saved);await write(undefined);setEditing(false);setStatus('已同步');onSaved();
            }
        } catch (error) {
            if (!loaded.current) return;
            if (error instanceof NotesRequestError && error.status===409 && id!=='new') {
                const latest = await fetchNote().catch(()=>undefined);
                if (loaded.current) {
                    if(latest)setCloud(latest);
                    setStatus('云端有其他版本，本机修改已保留。请先对照云端。');
                }
            } else setStatus('暂未确认同步结果。本机内容已保留，可以重试。');
        } finally { if(loaded.current)setBusy(false); }
    };
    return <>
        {status && <p role="status">{status}</p>}
        {legacy && !busy && !local?.attempt && (!local?.form.content.trim() || !editing) && <button type="button" onClick={()=>{
            change({form:legacy,revision:cloud?.revision,tagsInput:legacy.tags.join('，')});
            setLegacy(undefined);setEditing(true);
        }}>复制旧写作页的本机稿</button>}
        {editing && local ? <form className="notes-edit" onSubmit={e=>{e.preventDefault();void save();}}>
            <fieldset disabled={busy}>
                <label>标题<input value={local.form.title} maxLength={500} onChange={e=>change({...local,form:{...local.form,title:e.target.value}})} /></label>
                <div className="notes-editor-meta">
                    <label>类型<select value={local.form.kind} onChange={e=>change({...local,form:{...local.form,kind:e.target.value as Kind}})}><option value="diary">日记</option><option value="memo">备忘录</option></select></label>
                    <label>日期<input type="date" value={local.form.day} onChange={e=>change({...local,form:{...local.form,day:e.target.value}})} /></label>
                    <label><input type="checkbox" checked={local.form.pinned} onChange={e=>change({...local,form:{...local.form,pinned:e.target.checked}})} />置顶</label>
                    <label><input type="checkbox" checked={local.form.draft} onChange={e=>change({...local,form:{...local.form,draft:e.target.checked}})} />草稿</label>
                </div>
                <label>标签（用逗号分隔）<input value={local.tagsInput} maxLength={1320} onChange={e=>change({...local,tagsInput:e.target.value})} /></label>
                <button type="button" aria-pressed={preview} onClick={()=>setPreview(value=>!value)}>{preview?'继续编辑':'预览正文'}</button>
                {preview ? <NoteMarkdown content={local.form.content} /> : <label>正文<textarea rows={16} value={local.form.content} maxLength={1_000_000}
                    onChange={e=>change({...local,form:{...local.form,content:e.target.value}})} /></label>}
                {cloud && local.revision!==cloud.revision && <details><summary>对照云端版本</summary>
                    <h3>{cloud.title}</h3><pre>{cloud.content}</pre>
                    <button type="button" onClick={()=>change({...local,revision:cloud.revision})}>确认以本机内容作为下一次保存版本</button>
                </details>}
                <button type="submit" disabled={busy}>{busy?'保存中…':'保存并同步'}</button>
            </fieldset>
        </form> : cloud ? <><header className="notes-detail-head">
            <div><h2>{cloud.title}</h2><small>{cloud.day} · {views[cloud.kind]}{cloud.draft?' · 草稿':''}</small></div>
            <button onClick={editCloud}>编辑</button>
        </header><NoteMarkdown content={cloud.content} /></> : !status && <p role="status">正在打开笔记…</p>}
    </>;
}

function NoteMarkdown({content}:{content:string}) {
    const host=useRef<HTMLDivElement>(null);
    useEffect(()=>{
        const nodes=host.current?.querySelectorAll<HTMLElement>('pre.mermaid_default,pre.mermaid_dark');
        if (!nodes?.length) return;
        let cancelled=false;
        void import('mermaid').then(async({default:mermaid})=>{
            if(cancelled)return;
            mermaid.initialize({startOnLoad:false,securityLevel:'strict'});
            await mermaid.run({nodes,suppressErrors:true});
        }).catch(()=>undefined);
        return ()=>{cancelled=true;};
    },[content]);
    return <div ref={host}><Markdown content={content} /></div>;
}

function legacyWriting(owner:number,id:number|undefined,kind:Kind,base:NoteForm) {
    try {
        const cache=Cache.forAccount(owner,id);
        const content=cache.get('content');
        if (!content?.trim() || content===base.content || (id===undefined&&cache.get('kind')!==kind)) return;
        const tags=(cache.get('tags')??'').split(/\s+#/).map(value=>value.replace(/^#/,'').trim()).filter(Boolean);
        return {...base,kind,title:cache.get('title')??base.title,content,tags:tags.length?tags:base.tags};
    } catch { return; }
}
