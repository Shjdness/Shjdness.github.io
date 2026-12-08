import { useContext, useEffect, useRef, useState } from 'react';
import { getCookie } from 'typescript-cookie';
import { Link, useLocation, useSearch } from 'wouter';
import { Helmet } from 'react-helmet';
import { Markdown } from '../components/markdown';
import { accountStorageKey, getCached, setCached, setCachedIfEmpty } from '../data/local-first';
import { ProfileContext } from '../state/profile';
import { writingAccountId } from '../utils/writing-access';
import { Cache } from '../utils/cache';
import { BackupControls } from './notes-backup';
import { notesRequest, NotesRequestError } from './notes-api';
import { client } from '../main';
import { headersWithAuth } from '../utils/auth';
import '../styles/notes.css';

export type Kind = 'diary' | 'memo' | 'article' | 'essay';
export type NotesView = 'all' | 'diary' | 'memo' | 'draft' | 'article-drafts' | 'published';
const isArticle = (kind:Kind) => kind === 'article' || kind === 'essay';
type NoteSummary = { id:number; kind:Kind; title:string; excerpt:string; day:string; updatedAt:number; pinned:boolean; tags:string[] };
type NoteForm = { kind:Kind; title:string; content:string; day:string; draft:boolean; pinned:boolean; tags:string[]; summary?:string };
type Detail = NoteForm & { id:number; revision:string };
type Local = { form:NoteForm; tagsInput:string; revision?:string; attempt?:{ key:string; form:NoteForm } };
type LegacyWriting = { source:string; form:NoteForm };
type Result = { notes:NoteSummary[]; next:string|null };
const views: Record<NotesView, string> = { all:'全部笔记', diary:'日记', memo:'备忘录', draft:'笔记草稿', 'article-drafts':'文章草稿', published:'已发布文章' };
export const noteKindLabels: Record<Kind,string> = {diary:'日记',memo:'备忘录',article:'文章',essay:'随笔'};
const base = '/blog/notes';
const legacyKey = (id:string) => `blog-note-draft:v1:${id}`;
const draftKey = (owner:number, id:string) => accountStorageKey(legacyKey(id),owner);
const importedKey = (owner:number, id:string) => accountStorageKey(`blog-old-writing-imported:${id}`,owner);
const targetView = (form:NoteForm):NotesView => isArticle(form.kind) ? 'article-drafts' : form.draft ? 'draft' : form.kind as 'diary'|'memo';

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
    const [focused,setFocused] = useState(false);
    const [localNew,setLocalNew] = useState<Record<string,string>>({});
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
            .then(data => {
                if (controller.signal.aborted || current !== generation.current) return;
                setResult(data);
                if (!search && !day && !tag) void setCached(accountStorageKey('blog-note-list:'+view,owner),data,owner).catch(()=>undefined);
            })
            .catch(async () => {
                const cached = !search&&!day&&!tag ? await getCached<Result>(accountStorageKey('blog-note-list:'+view,owner),owner).catch(()=>null) : null;
                if (controller.signal.aborted || current !== generation.current) return;
                if (cached) setResult({...cached.value,next:null});
                setError(cached?'云端暂不可用，正在显示本机列表。':'暂时无法读取云端笔记。');
            });
        return () => controller.abort();
    },[owner,token, requestPath, refresh,view,search,day,tag]);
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
    const returnToList = () => {setFocused(false);navigate(path);};
    const newKind:Kind = query.get('kind')==='diary'||view==='diary' ? 'diary'
        : query.get('kind')==='article'||view==='article-drafts'||view==='published' ? 'article' : 'memo';
    const openNew = (kind:Kind) => navigate(`${base}/${kind==='article'?'article-drafts':kind}?id=new`);
    useEffect(()=>{if(!active&&list.current)list.current.scrollTop=scroll.current;},[active]);
    useEffect(()=>{
        let live=true;
        void Promise.all((['diary','memo','article'] as const).map(async kind=>{
            const draft=(await getCached<Local|null>(draftKey(owner,kind),owner).catch(()=>null))?.value;
            const old=(await legacyWriting(owner,undefined,kind,initialForm(kind,isArticle(kind))))?.form;
            return [kind,draft?.form.title||old?.title||((draft?.form.content||old?.content)?'未命名稿件':'')] as const;
        })).then(entries=>{if(live)setLocalNew(Object.fromEntries(entries));});
        return ()=>{live=false;};
    },[active,owner,refresh]);
    return <main className={`notes-workspace${active ? ' notes-open' : ''}${active&&focused?' notes-focused':''}`}>
        <Helmet><title>{`笔记 - ${process.env.NAME || '夏令时电波'}`}</title><meta name="robots" content="noindex,nofollow" /></Helmet>
        <header className="notes-toolbar"><h1>笔记</h1><div>
            {active && <button className="notes-return" onClick={returnToList}>返回列表</button>}
            {active&&<button aria-pressed={focused} onClick={()=>setFocused(value=>!value)} className="notes-focus">{focused?'退出专注':'专注模式'}</button>}
            <details className="notes-new"><summary>新建</summary><div>
                <button type="button" onClick={()=>openNew('diary')}>日记</button>
                <button type="button" onClick={()=>openNew('memo')}>备忘录</button>
                <button type="button" onClick={()=>openNew('article')}>文章草稿</button>
            </div></details>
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
                {!search&&!day&&!tag&&Object.entries(localNew).filter(([kind,title])=>title && (view==='all'||view===kind||
                    (view==='article-drafts'&&kind==='article')||(view==='draft'&&kind!=='article'))).map(([kind,title])=>
                    <button className="notes-local-row" key={kind} type="button" onClick={()=>openNew(kind as Kind)}>继续本机稿 · {title}</button>)}
                {error && <p role="alert">{error} <button onClick={()=>result?.next ? void next() : setRefresh(value=>value+1)}>重试</button></p>}
                {!result && !error && <p role="status">正在载入笔记…</p>}
                {result?.notes.length===0 && <p>{search||tag||day?'没有符合条件的笔记。':'暂无笔记。'}</p>}
                {result?.notes.map(note => <article className="notes-row" key={note.id}>
                    <Link href={`${path}?id=${note.id}`} aria-current={String(note.id)===active?'page':undefined}>
                        <strong>{note.pinned?'⌖ ':''}{note.title || '未命名笔记'}</strong>
                        <small>{note.day} · {noteKindLabels[note.kind]}</small>
                        <span>{note.excerpt}</span>
                    </Link>
                    {note.tags.length>0 && <div>{note.tags.map(name=><button key={name} onClick={()=>setTag(name)}>#{name}</button>)}</div>}
                </article>)}
                {result?.next && <button disabled={more} onClick={()=>void next()}>{more?'正在载入…':'加载更多'}</button>}
            </section>
            <section className="notes-reader" aria-label="笔记正文">
                {active ? <NoteEditor key={`${active}:${active==='new'?newKind:''}`} owner={owner} token={token} id={active} canRecoverLegacy={canBackup}
                    defaultKind={newKind} defaultDraft={view==='draft'||isArticle(newKind)}
                    onCopy={()=>openNew('article')}
                    onSaved={(id,form)=>{setRefresh(value=>value+1);if(id&&form)navigate(`${base}/${targetView(form)}?id=${id}`);}}
                    onPublished={id=>{setRefresh(value=>value+1);navigate(`${base}/published?id=${id}`);}} />
                    : <p className="notes-empty-reader">选择一条笔记，或新建笔记。</p>}
            </section>
        </div>
    </main>;
}

function initialForm(kind: Kind, draft:boolean): NoteForm {
    return {kind,title:'',content:'',day:new Date(Date.now()+8*3600_000).toISOString().slice(0,10),draft,pinned:false,tags:[]};
}

function NoteEditor({ owner, token, id, defaultKind, defaultDraft, canRecoverLegacy, onSaved, onPublished, onCopy }:
    {owner:number;token:string;id:string;defaultKind:Kind;defaultDraft:boolean;canRecoverLegacy:boolean;
        onSaved:(id?:number,form?:NoteForm)=>void;onPublished:(id:number)=>void;onCopy:()=>void}) {
    const record = id==='new'?defaultKind:id;
    const storage = draftKey(owner,record);
    const [local,setLocal] = useState<Local>();
    const [cloud,setCloud] = useState<Detail>();
    const [editing,setEditing] = useState(id==='new');
    const [status,setStatus] = useState('');
    const [busy,setBusy] = useState(false);
    const [legacy,setLegacy] = useState<LegacyWriting>();
    const [unassigned,setUnassigned] = useState(false);
    const [mode,setMode] = useState<'edit'|'preview'|'split'>('edit');
    const [confirmPublish,setConfirmPublish] = useState(false);
    const [settingsOpen,setSettingsOpen] = useState(false);
    const [tagOptions,setTagOptions] = useState<string[]>([]);
    const editor = useRef<HTMLTextAreaElement>(null);
    const publishDialog = useRef<HTMLDialogElement>(null);
    const imageInput = useRef<HTMLInputElement>(null);
    const loaded = useRef(true);
    const localRef = useRef<Local>();
    const write = (value:Local|undefined) => {
        localRef.current = value;setLocal(value);
        return setCached(storage,value ?? null,owner);
    };
    const fetchNote = () => notesRequest<Detail>(token,'/'+id);
    const isActive = () => loaded.current && getCookie('token')===token;
    const tagScope = !local||isArticle(local.form.kind) ? 'blog' : local.form.kind;
    useEffect(()=>{
        if(!settingsOpen)return;
        let active=true;
        setTagOptions([]);
        void client.tag.options.get({query:{scope:tagScope},headers:headersWithAuth()}).then(({data})=>{
            if(active&&Array.isArray(data))setTagOptions(data.map(tag=>tag.name));
        }).catch(()=>undefined);
        return ()=>{active=false;};
    },[settingsOpen,tagScope,token]);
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
                catch { if(active)setStatus(cached?.value?'云端暂不可用。本机修改已保留。':'无法读取笔记，请重新打开。'); }
            } else {
                const old=await legacyWriting(owner,undefined,defaultKind,initialForm(defaultKind,true));
                if(active)setLegacy(old);
            }
        })();
        return ()=>{active=false;loaded.current=false;};
    },[id,owner,storage,token,record,canRecoverLegacy,defaultKind,defaultDraft]);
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
    const formForSave = ():NoteForm|undefined => {
        if (!local) return;
        const form:NoteForm = {...local.form,tags:local.tagsInput.split(/[，,\n]/).map(tag=>tag.trim()).filter(Boolean)};
        if (!form.content.trim()) {setStatus('请输入正文。');return;}
        if (form.tags.length>20 || form.tags.some(tag=>tag.length>64)) {setStatus('最多 20 个标签，每个不超过 64 字。');return;}
        return form;
    };
    const save = async () => {
        if (busy || !local) return;
        if (getCookie('token')!==token) {setStatus('会话已变化，请重新打开。');return;}
        const form = formForSave();
        if (!form || (cloud && isArticle(cloud.kind) && !cloud.draft)) return;
        setBusy(true);setStatus('正在同步…');
        try {
            if (id==='new') {
                const attempt = local.attempt ?? {key:'notes-'+crypto.randomUUID(),form};
                await write({...local,attempt});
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
    const publish = async () => {
        if (!isActive() || busy || !local || !cloud || !isArticle(cloud.kind)) return;
        const form = formForSave();
        if (!form || !form.title.trim() || !local.revision) {setStatus('请填写标题和正文，并确认云端稿件已载入。');return;}
        if (local.revision!==cloud.revision) {setStatus('请先核对云端版本。');return;}
        setBusy(true);setStatus('正在发布…');
        try {
            const result=await notesRequest<{id:number}>(token,`/${id}/publish`,{method:'POST',body:JSON.stringify({
                title:form.title,content:form.content,summary:form.summary??'',kind:form.kind,tags:form.tags,revision:local.revision,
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
    const insertMarkdown = (before:string, after='') => {
        const current=localRef.current;
        const field=editor.current;
        if (!current || !field) return;
        const {selectionStart:start,selectionEnd:end}=field;
        const text=current.form.content;
        change({...current,form:{...current.form,content:(text.slice(0,start)+before+text.slice(start,end)+after+text.slice(end)).slice(0,1_000_000)}});
        requestAnimationFrame(()=>{field.focus();field.setSelectionRange(start+before.length,end+before.length);});
    };
    const uploadPublicImage = async (file:File) => {
        if (!isActive() || busy || !local || !isArticle(local.form.kind)) return;
        if (file.size>5*1024*1024) {setStatus('请选择 5 MB 以内的图片。');return;}
        if (!window.confirm('此图片上传后可通过链接公开访问。确定作为文章公开配图？')) return;
        setBusy(true);setStatus('正在上传公开配图…');
        try {
            const result=await client.storage.post({file,key:file.name},{headers:headersWithAuth()});
            if (!isActive()) return;
            if (result.error || typeof result.data!=='string' || !/^https:\/\//i.test(result.data)) throw new Error('Upload failed');
            insertMarkdown(`![配图](${result.data})\n`);
        } catch {if(isActive())setStatus('图片上传失败，正文已保留。');}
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
    const removeDraft = async () => {
        if (!cloud?.draft || !isActive() || busy || !window.confirm('删除这份云端草稿？当前未同步的本机修改会保留。')) return;
        setBusy(true);
        try {
            const {error}=await client.feed({id:cloud.id}).delete(null,{query:{draftOnly:'1'},headers:headersWithAuth()});
            if (!isActive()) return;
            if (error) {setStatus('草稿状态已变化或暂不可删，请刷新核对。');return;}
            setCloud(undefined);setStatus('云端草稿已删除。本机未同步内容仍保留。');onSaved();
        } catch {if(isActive())setStatus('暂未确认删除结果，请刷新列表核对。');}
        finally {if(isActive())setBusy(false);}
    };
    useEffect(()=>{
        if (confirmPublish && !publishDialog.current?.open) publishDialog.current?.showModal();
    },[confirmPublish]);
    return <>
        {status && <p role="status">{status}</p>}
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
        {editing && local ? <form className="notes-edit" onSubmit={e=>{e.preventDefault();void save();}}>
            <fieldset disabled={busy}>
                <div className="notes-edit-toolbar">
                    <div role="group" aria-label="编辑视图">
                        <button type="button" aria-pressed={mode==='edit'} onClick={()=>setMode('edit')}>编辑</button>
                        <button type="button" aria-pressed={mode==='preview'} onClick={()=>setMode('preview')}>预览</button>
                        <button className="notes-split-toggle" type="button" aria-pressed={mode==='split'} onClick={()=>setMode('split')}>并排预览</button>
                    </div>
                    <div>
                        {!(cloud&&isArticle(cloud.kind)&&!cloud.draft) && <button type="submit" disabled={id!=='new'&&!cloud}>{isArticle(local.form.kind)?'同步草稿':'保存并同步'}</button>}
                        {cloud&&isArticle(cloud.kind)&&<button className="notes-publish" type="button" onClick={()=>setConfirmPublish(true)}>{cloud.draft?'发布文章':'发布更新'}</button>}
                    </div>
                </div>
                <label>标题<input value={local.form.title} maxLength={500} onChange={e=>change({...local,form:{...local.form,title:e.target.value}})} /></label>
                {mode!=='preview'&&<div className="notes-markdown-tools" role="group" aria-label="Markdown 工具">
                    <button type="button" onClick={()=>insertMarkdown('## ')}>小标题</button>
                    <button type="button" onClick={()=>insertMarkdown('- ')}>列表</button>
                    <button type="button" onClick={()=>insertMarkdown('[','](https://)')}>链接</button>
                    {isArticle(local.form.kind)&&<><button type="button" onClick={()=>imageInput.current?.click()}>公开配图</button>
                        <input ref={imageInput} type="file" hidden accept="image/*" onChange={event=>{
                            const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void uploadPublicImage(file);
                        }} /></>}
                </div>}
                <div className={`notes-document${mode==='split'?' notes-document-split':''}`}>
                    {mode!=='preview'&&<label>正文<textarea ref={editor} rows={16} value={local.form.content} maxLength={1_000_000}
                        onChange={e=>change({...local,form:{...local.form,content:e.target.value}})} /></label>}
                    {mode!=='edit'&&<section className="notes-document-preview" aria-label="正文预览"><NoteMarkdown content={local.form.content} /></section>}
                </div>
                <details className="notes-editor-settings" onToggle={event=>setSettingsOpen(event.currentTarget.open)}><summary>设置</summary>
                    <div className="notes-editor-meta">
                        <label>类型<select value={local.form.kind} onChange={e=>change({...local,form:{...local.form,kind:e.target.value as Kind}})}>
                            {isArticle(local.form.kind)?<><option value="article">文章</option><option value="essay">随笔</option></>:<><option value="diary">日记</option><option value="memo">备忘录</option></>}
                        </select></label>
                        {(!cloud||cloud.draft||!isArticle(cloud.kind))&&<label>日期<input type="date" value={local.form.day} onChange={e=>change({...local,form:{...local.form,day:e.target.value}})} /></label>}
                        {(!cloud||cloud.draft||!isArticle(cloud.kind))&&<label><input type="checkbox" checked={local.form.pinned} onChange={e=>change({...local,form:{...local.form,pinned:e.target.checked}})} />置顶</label>}
                        {!isArticle(local.form.kind)&&<label><input type="checkbox" checked={local.form.draft} onChange={e=>change({...local,form:{...local.form,draft:e.target.checked}})} />存为笔记草稿</label>}
                    </div>
                    <label>标签（用逗号分隔）<input value={local.tagsInput} maxLength={1320} onChange={e=>change({...local,tagsInput:e.target.value})} /></label>
                    {!!tagOptions.length&&<div className="notes-markdown-tools" aria-label="已有标签">{tagOptions.slice(0,30).map(tag=>{
                        const selected=local.tagsInput.split(/[，,\n]/).map(value=>value.trim()).filter(Boolean);
                        const has=selected.includes(tag);
                        return <button key={tag} type="button" aria-pressed={has} onClick={()=>change({...local,tagsInput:(has?selected.filter(name=>name!==tag):[...selected,tag]).join('，')})}>{tag}</button>;
                    })}</div>}
                    {isArticle(local.form.kind)&&<label>摘要<textarea rows={3} value={local.form.summary??''} maxLength={5000} onChange={e=>change({...local,form:{...local.form,summary:e.target.value}})} /></label>}
                    {cloud?.draft&&<button type="button" onClick={()=>void removeDraft()}>删除云端草稿</button>}
                    {!isArticle(local.form.kind)&&<button type="button" onClick={()=>void copyAsArticle()}>复制为文章草稿</button>}
                    {canRecoverLegacy&&!local.form.content.trim()&&<button type="button" onClick={recoverOlderWriting}>恢复更早的浏览器写作稿</button>}
                </details>
                {cloud && local.revision!==cloud.revision && <details><summary>对照云端版本</summary>
                    <h3>{cloud.title}</h3><pre>{cloud.content}</pre>
                    <button type="button" onClick={()=>change({...local,revision:cloud.revision})}>确认以本机内容作为下一次保存版本</button>
                </details>}
            </fieldset>
        </form> : cloud ? <><header className="notes-detail-head">
            <div><h2>{cloud.title}</h2><small>{cloud.day} · {noteKindLabels[cloud.kind]}{cloud.draft?' · 草稿':''}</small></div>
            <div><button onClick={editCloud}>继续编辑</button>{!isArticle(cloud.kind)&&<button type="button" onClick={()=>void copyAsArticle()}>复制为文章草稿</button>}
            {isArticle(cloud.kind)&&!cloud.draft&&<Link href={`/blog/feed/${cloud.id}`}>查看公开文章</Link>}</div>
        </header><NoteMarkdown content={cloud.content} /></> : !status && <p role="status">正在打开笔记…</p>}
        {confirmPublish&&local&&<dialog ref={publishDialog} className="notes-publish-dialog" aria-label="确认公开发布" onClose={()=>setConfirmPublish(false)}>
            <h2>{cloud?.draft?'公开发布文章':'公开发布更新'}</h2>
            <p>确认后，以下版本会出现在公开 Blog。请核对正文、图片和链接。</p>
            <h3>{local.form.title||'（缺少标题）'}</h3>
            {local.form.summary&&<p>{local.form.summary}</p>}
            <div className="notes-publish-preview"><NoteMarkdown content={local.form.content} /></div>
            <div className="notes-publish-actions">
                <button autoFocus type="button" onClick={()=>publishDialog.current?.close()}>返回修改</button>
                <button className="notes-publish" type="button" onClick={()=>{publishDialog.current?.close();void publish();}}>确认公开发布</button>
            </div>
        </dialog>}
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

async function legacyWriting(owner:number,id:number|undefined,kind:Kind,base:NoteForm):Promise<LegacyWriting|undefined> {
    try {
        const slots = id===undefined&&isArticle(kind) ? ['new-public', undefined] as const : [id];
        for (const slot of slots) {
            const cache=Cache.forAccount(owner,slot);
            const previous=cache.get('kind');
            if (id===undefined && (isArticle(kind) ? previous && previous!=='article'&&previous!=='essay' : previous!==kind)) continue;
            const content=cache.get('content');
            const title=cache.get('title')??base.title;
            const summary=cache.get('summary')??base.summary;
            const tags=cache.get('tags')?.split('#').map(value=>value.trim()).filter(Boolean) ?? base.tags;
            if (content===null && title===base.title && summary===base.summary && tags===base.tags) continue;
            const actual=isArticle(kind)&&(previous==='essay'||previous==='article') ? previous : kind;
            const form={...base,kind:actual,title,summary,content:content??base.content,tags};
            if (JSON.stringify(form)===JSON.stringify(base)) continue;
            const source=String(slot??'new');
            if (!(await getCached<boolean>(importedKey(owner,source),owner).catch(()=>null))?.value) return {source,form};
        }
    } catch { return; }
}
