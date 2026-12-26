import {isArticle,draftKey,legacyKey,deletedKey,importedKey,initialForm,sameForm,legacyWriting,type Local,type LegacyWriting,type Detail} from './note-drafts';
import {diaryTitle,retitleDiary} from '../../../server/src/utils/diary-title';
import { useContext, useDeferredValue, useEffect, useRef, useState } from 'react';
import { getCookie } from 'typescript-cookie';
import { Link} from 'wouter';
import {lazy,Suspense} from 'react';
import {hasFileReference,noteFiles,replaceFileRefs,validFileReferences,type NoteFileMatch} from '../../../server/src/utils/note-file';
import {NoteFileError} from './note-files';
import {useAttachments} from './note-attachments';
const Preview=lazy(()=>import('./note-preview'));
function NoteMarkdown(props:{content:string;owner:number;token:string;onFile?:(file:NoteFileMatch)=>void}){
    return <Suspense fallback={<p role="status">正在排版…</p>}><Preview {...props}/></Suspense>;
}
import { ArticleImage } from '../components/article-image';
import { maxNoteImages,noteImageIds,normalizeImageUrl,setArticleCover } from '../../../server/src/utils/image';
import { getCached, setCached } from '../data/local-first';
import { ProfileContext } from '../state/profile';
import { Cache } from '../utils/cache';
import { readNotesList,notesError, notesRequest, NotesRequestError} from './notes-api';
import { noteWriteFields,prepareNoteCreate,type Kind,type NoteCreateAttempt,type NoteForm } from './notes-form';
import { client } from '../main';
import { headersWithAuth } from '../utils/auth';
import {collectionPrefix,collections,followupTag} from './note-collections';
import { currentWindow,icPlanBody,milestones,nextAction,planBody,planCollection,planTags,readWindow,type Period } from './note-plans';
import { readLifeTodos,type LifeTodo } from '../features/life/model';
import {type ImageInEditor,type PictureEditorHandle } from './note-image-editor';
import { ImageLibrary } from './note-image-library';
import {createNote,publishNote,updateNote} from './note-sync';
import { asMarkdownImage,rememberNoteImage,pendingNoteImages } from './note-media';
import {noteKindLabels,type NoteSummary,type Result} from './note-types';
import {RelatedNotes} from './note-related';
import {DraftStore,addLocalCopy,privateCopy} from './note-store';
import {CompareDrafts,RescueActions,useDraftGuard} from './note-recovery';
const PictureEditor=lazy(()=>import('./note-image-editor').then(m=>({default:m.PictureEditor})));

export default function NoteEditor({ owner, token, id, defaultKind, defaultDraft, canRecoverLegacy, onDraft, onSaved, onPublished, onCopy, onDeleted,onDiscarded,relatedNotes,group,related,slot,period,icTemplate }:
    {owner:number;token:string;id:string;defaultKind:Kind;defaultDraft:boolean;canRecoverLegacy:boolean;
        onDraft:()=>void;onSaved:(id?:number,form?:NoteForm)=>void;onPublished:(id:number)=>void;onCopy:(href:string)=>void;onDeleted:(id:number)=>void;onDiscarded:(uncertain:boolean)=>void;
        relatedNotes:NoteSummary[];group?:string;related?:string;slot?:string;period?:Period;icTemplate:boolean}) {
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
    const [imageWarning,setImageWarning]=useState('');
    const [pendingImages,setPendingImages]=useState(0);
    const [mayLeave,setMayLeave]=useState(false);
    const failedRef=useRef(false);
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
    const store=useRef<DraftStore>();
    const remoteRead=useRef(0);
    const [fork,setFork]=useState<Local>();
    const [branched,setBranched]=useState(false);
    const write = async(value:Local) => {
        localRef.current=value;setLocal(value);
        const matched=await store.current!.write(value);
        if(!matched&&isActive()){
            setBranched(true);
            setFork((await getCached<Local>(storage,owner).catch(()=>null))?.value);
        }
        return matched;
    };
    const fetchNote = (timeout?:number) => notesRequest<Detail>(token,'/'+id,undefined,timeout);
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
            store.current=new DraftStore(owner,record,cached?.value);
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
                const old=await getCached<Local|null>(legacyKey(id==='new'?defaultKind:record),owner).catch(()=>null);
                if (active) setUnassigned(Boolean(old?.value?.form.content.trim()));
            }
            if (id!=='new') {
                try {
                    const epoch=remoteRead.current;
                    const note=await fetchNote();
                    if(active&&remoteRead.current===epoch&&isActive()){
                        setCloud(note);
                        const old=await legacyWriting(owner,Number(id),note.kind,note);
                        if(active)setLegacy(old);
                    }
                }
                catch (error) {
                    if(active){setCloudUnread(true);setStatus(notesError(error)+(cached?.value?' 本机修改已保留。':''));}
                }
            } else if(canRecoverLegacy) {
                    const old=await legacyWriting(owner,undefined,defaultKind,initialForm(defaultKind,true));
                if(active)setLegacy(old);
            }
        })();
        return ()=>{active=false;loaded.current=false;window.clearTimeout(listRefresh.current);};
    },[id,owner,storage,token,record,canRecoverLegacy,defaultKind,defaultDraft,group,related,slot,period,icTemplate]);
    const imageIds=noteImageIds(local?.form.content??'').join(',');
    useEffect(()=>{
        let live=true;
        if(!imageIds){setPendingImages(0);return;}
        void pendingNoteImages(owner,imageIds.split(',')).then(ids=>{
            if(live)setPendingImages(ids.length);
        }).catch(()=>{if(live)setImageWarning('无法核对本机图片，请保留原文件。');});
        return ()=>{live=false;};
    },[owner,imageIds,busy]);
    const checking=useRef(false);
    const busyRef=useRef(busy);
    busyRef.current=busy;
    useDraftGuard(()=>!!pendingDraft.current||(!mayLeave&&(storageFailed||failedRef.current)),()=>setStatus('请先保存本机稿或导出正文。'),()=>pendingDraft.current?store.current?.whenIdle():undefined);
    const retryRead=async()=>{
        if(!isActive()||busyRef.current||checking.current||!store.current||id==='new')return;
        checking.current=true;
        const epoch=++remoteRead.current;
        try{
            const note=await fetchNote(4500);
            if(!isActive()||busyRef.current||epoch!==remoteRead.current)return;
            setCloud(note);
            setCloudUnread(false);
            setStatus(localRef.current?(note.revision===localRef.current.revision?'本机已保留，待同步。':'云端有其他版本，请先对照。'):'');
        }catch(error){if(isActive()&&!busyRef.current&&epoch===remoteRead.current){setCloudUnread(true);setStatus(notesError(error));}}
        finally{checking.current=false;}
    };
    useEffect(()=>{
        if(id==='new')return;
        let last=0;
        const check=()=>{
            if(document.hidden||!navigator.onLine||Date.now()-last<1000)return;
            last=Date.now();void retryRead();
        };
        window.addEventListener('focus',check);window.addEventListener('online',check);
        document.addEventListener('visibilitychange',check);
        return ()=>{
            window.removeEventListener('focus',check);window.removeEventListener('online',check);
            document.removeEventListener('visibilitychange',check);
        };
    },[id,token]);
    const change = (value:Local) => {
        // Persist immediately. A completed local write must not replace a newer sync or conflict message.
        const version=noticeVersion.current;
        setMayLeave(false);pendingDraft.current=value;
        void write(value).then(matched=>{
            if(pendingDraft.current!==value)return;
            pendingDraft.current=undefined;
            if(!isActive()||localRef.current!==value)return;
            failedRef.current=false;setStorageFailed(false);
            if(matched&&version===noticeVersion.current)displayStatus('本机已保留，待同步。');
            // Only refresh the sidebar after a pause. The draft itself has already been committed.
            window.clearTimeout(listRefresh.current);
            listRefresh.current=window.setTimeout(onDraft,500);
        }).catch(()=>{
            if(pendingDraft.current!==value)return;
            pendingDraft.current=undefined;
            if(isActive()&&localRef.current===value){failedRef.current=true;setStorageFailed(true);}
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
        if(!validFileReferences(form.content)||isArticle(form.kind)&&hasFileReference(form.content)){
            setStatus('请检查私人附件。仅备忘录和日记可以引用完整的附件。');return;
        }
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
        if (busy || !local || branched || storageFailed || cloudUnread) return;
        if (getCookie('token')!==token) {setStatus('会话已变化，请重新打开。');return;}
        const form = formForSave();
        if (!form || (cloud && isArticle(cloud.kind) && !cloud.draft)) return;
        const finishUpdate=async(saved:Detail,message:string)=>{
            const cleared=await store.current!.clear();
            if(!cleared)message='已上传。另一页较新的本机稿仍保留。';
            if(!isActive())return;
            setStorageFailed(false);
            window.clearTimeout(listRefresh.current);
            setCloud(saved);
            if(keepEditing&&cleared)editCloud(saved);
            else {localRef.current=undefined;setLocal(undefined);setEditing(false);}
            setStatus(message);
            if(isPlan)onSaved(saved.id,saved);else onSaved();
        };
        remoteRead.current++;setBusy(true);setStatus('正在同步…');
        let attempt:NoteCreateAttempt|undefined;
        try {
            if (id==='new') {
                attempt=prepareNoteCreate(form,local.attempt);
                if(!await write({...local,attempt}))return;
                if(!isActive())return;
                const result=await createNote({owner,token,isActive},attempt,form,local);
                await store.current!.clear();
                if(isActive()){
                    if(result.copy)onCopy(result.copy);
                    else onSaved(result.id,form);
                }
            } else {
                if (!local.revision) throw new Error('Missing revision');
                if (cloud && cloud.revision!==local.revision) {
                    throw new NotesRequestError(409);
                }
                if(!cloud||!await write(local))return;
                await store.current!.snapshot(privateCopy(cloud),'保存前');
                await updateNote({owner,token,isActive},id,form,local.revision,cloud.content);
                const saved = await fetchNote().catch(()=>undefined);
                if(!saved){if(isActive()){setCloudUnread(true);setStatus('已上传 · 暂未取得最新版本。');}return;}
                if (getCookie('token')!==token || !loaded.current) return;
                if(saved.id!==Number(id)||saved.content!==form.content){
                    if(saved.id===Number(id))setCloud(saved);
                    setStatus('已上传，但读取到另一版本，当前本机稿已保留。');return;
                }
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
                    if(latest){
                        setCloud(latest);
                        await store.current!.snapshot(local,'冲突副本').catch(()=>setStorageFailed(true));
                    }
                    setStatus('云端有其他版本，本机修改已保留。请先对照云端。');
                }
            } else setStatus((error instanceof NoteFileError?error.message:notesError(error))+' 本机内容已保留。');
        } finally { if(loaded.current)setBusy(false); }
    };
    const publish = async () => {
        if (!isActive() || busy || !local || branched || storageFailed || !cloud || !isArticle(cloud.kind)) return;
        const form = formForSave();
        if (!form || !form.title.trim() || !local.revision) {setStatus('请填写标题和正文，并确认云端稿件已载入。');return;}
        if (local.revision!==cloud.revision) {setStatus('请先核对云端版本。');return;}
        remoteRead.current++;setBusy(true);setStatus('正在发布…');
        try {
            if(!await write(local))return;
            await store.current!.snapshot(privateCopy(cloud),'发布前');
            const result=await publishNote({owner,token,isActive},id,form,local.revision);
            const published=await fetchNote();
            if(published.id!==result.id||published.draft||published.content!==form.content){
                setStatus('已提交发布，云端版本仍需核对。');return;
            }
            if (!isActive()) return;
            await store.current!.clear();setLocal(undefined);localRef.current=undefined;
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
        try {
            // Inline media is left in the original note. The copied body is reviewed before publication.
            const count=noteFiles(source.content).length;
            const stripped=replaceFileRefs(source.content,()=>'');
            if(hasFileReference(stripped)){setStatus('请先核对正文中的私人附件引用。');return;}
            if(count&&!window.confirm('文章副本将排除 '+count+' 处私人附件和文件名，原笔记不变。继续复制？'))return;
            const content=stripped.replace(/!\[[^\]\n]*\]\([^\n]*?\)/g,'');
            const copy=await addLocalCopy(owner,{...initialForm('article',true),title:source.title,content});
            if(isActive())onCopy(copy);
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
            if(isActive()){setImageWarning('');selectImage(image.src,image.alt,position);}
        } catch(error) {if(isActive()){setImageWarning(file.name.slice(0,100)+' 未能写入，请保留原图。');setStatus(error instanceof Error&&error.message.startsWith('请选择')?error.message:'正文仍保留。');}}
        finally {if(isActive())setBusy(false);}
    };
    const recoverUnassigned = async () => {
        try {
            const previous = (await getCached<Local|null>(legacyKey(id==='new'?defaultKind:record),owner))?.value;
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
        if (!cloud || !isActive() || busy || branched || storageFailed) return;
        remoteRead.current++;setBusy(true);
        const finish=async()=>{
            try{
                await setCached(deletedKey(owner,cloud.id),true,owner);
                await store.current!.clear();
            }catch{
                if(isActive())setStatus('云端已删除。本机历史已保留，列表清理待重试。');
                return;
            }
            if(isActive())onDeleted(cloud.id);
        };
        try {
            await store.current!.snapshot(privateCopy(cloud),'删除前');
            if(localRef.current)await store.current!.snapshot(localRef.current,'移除前');
            if(!isActive())return;
            const result=await notesRequest<{deleted:true}>(token,'/'+cloud.id,{method:'DELETE',body:JSON.stringify({revision:cloud.revision,...(hasFileReference(cloud.content)?{fileVersion:1}:{})})});
            if (!isActive()) return;
            if(!result?.deleted)throw Error('未确认删除');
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
            await store.current!.snapshot(localRef.current,'移除前');
            if(!await store.current!.clear()){setStatus('其他标签已更新，未移除该稿。');return;}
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
    const copyBranch=async()=>{
        if(!local)return;
        try {
            const href=await addLocalCopy(owner,{...local.form,tags:local.tagsInput.split(/[，,\n]/).map(t=>t.trim()).filter(Boolean)});
            if(isActive())onCopy(href);
        } catch{setStatus('另存失败，请先导出正文。');}
    };
    const activeTags=editing&&local?local.tagsInput.split(/[，,\n]/).map(tag=>tag.trim()):cloud?.tags;
    const sourceId=activeTags?.find(tag=>/^后日谈关联-[1-9]\d{0,14}$/.test(tag))?.slice(followupTag('').length);
    const sourcePath=sourceId&&'/blog/notes?id='+sourceId;
    const body=editing?local?.form.content:cloud?.content;
    const attachments=useAttachments({owner,token,body:body??'',editing,privateNote:!!local&&!isArticle(local.form.kind),
        busy,editor,active:isActive,setBusy,setStatus});
    return <>
        {(status||editing)&&<div className="notes-draft-status" role="status">{storageFailed
            ? <><span role="alert">本机未能保存，请保留页面。</span><button type="button" disabled={busy} onClick={()=>{if(localRef.current)change(localRef.current);}}>重试</button></>
            :branched?'另一页已修改本机稿。当前内容已在历史中保留。':status}
            {storageFailed&&local&&<RescueActions draft={local} allowLeave={()=>setMayLeave(true)}/>}
            {attachments.pending>0&&<span> 还有 {attachments.pending} 份附件待上传。</span>}
            {pendingImages>0&&<span> 还有 {pendingImages} 张原图待上传。</span>}
            {imageWarning&&<span role="alert"> {imageWarning}</span>}
            {branched&&local&&<button type="button" onClick={()=>void copyBranch()}>另存为私人副本</button>}
            {cloudUnread&&!storageFailed&&<button type="button" disabled={busy} onClick={()=>void retryRead()}>重新读取云端</button>}
        </div>}
        {sourcePath&&!body?.includes(']('+sourcePath+')')&&<Link className="life-link" href={sourcePath}>查看原记录</Link>}
        {legacy && !busy && !local?.attempt && (!local?.form.content.trim() || !editing) && <button type="button" onClick={()=>{
            setEditing(true);setBusy(true);
            void write({form:legacy.form,revision:cloud?.revision,tagsInput:legacy.form.tags.join('，')})
                .then(matched=>{if(!matched)throw Error();return setCached(importedKey(owner,legacy.source),true,owner);})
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
                        {!(cloud&&isArticle(cloud.kind)&&!cloud.draft) && <button type="submit" title="保存并同步（Ctrl / ⌘ + S）" aria-keyshortcuts="Control+s Meta+s" disabled={branched||cloudUnread||storageFailed||id!=='new'&&!cloud}>{isArticle(local.form.kind)?'保存文章':'保存并同步'}</button>}
                        <button type="button" aria-expanded={settingsOpen} aria-controls="note-editor-settings" onClick={()=>setSettingsOpen(value=>!value)}>设置</button>
                        {!branched&&!storageFailed&&cloud&&isArticle(cloud.kind)&&<button className="notes-publish" type="button" onClick={()=>setConfirmPublish(true)}>{cloud.draft?'发布文章':'发布更新'}</button>}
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
                    {isArticle(local.form.kind)&&local.form.pinned&&<p>置顶文章发布后，以「专题：」开头的标签会成为 Blog 专题入口。</p>}
                    {isArticle(local.form.kind)&&<label>摘要<textarea rows={3} value={local.form.summary??''} maxLength={5000} onChange={e=>change({...local,form:{...local.form,summary:e.target.value}})} /></label>}
                    <button type="button" disabled={branched||storageFailed} onClick={()=>setConfirmDelete('local')}>移除本机稿</button>
                    {cloud&&<button type="button" disabled={branched||storageFailed} onClick={()=>setConfirmDelete('cloud')}>删除云端记录</button>}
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
                    {!isArticle(local.form.kind)&&canLinkLife&&<button type="button" onClick={()=>{
                        void readLifeTodos().then(result=>{if(isActive())setTodoOptions(result.filter(item=>item.type==='task').slice(0,100));})
                            .catch(()=>{if(isActive())setStatus('暂时无法读取待办。');});
                    }}>关联待办</button>}
                    {!isArticle(local.form.kind)&&<button type="button" onClick={()=>{
                        const filters=new URLSearchParams({view:'all'});
                        if(planWindow?.period==='quarter') {
                            filters.set('group',collectionPrefix+planCollection);filters.set('tag',planTags.month);
                        }
                        void readNotesList<Result>(token,'/?'+filters).then(result=>{
                            if(isActive())setEvidenceOptions(result.notes.filter(row=>String(row.id)!==id));
                        }).catch(error=>{if(isActive())setStatus(notesError(error));});
                    }}>{planWindow?.period==='quarter'?'关联月度计划':isPlan?'关联证据笔记':'关联笔记'}</button>}
                    <button type="button" onClick={()=>setPicker(imagePosition())}>插入图片</button>
                    {attachments.tools}
                    <button type="button" aria-pressed={sourceMode} onClick={()=>setSourceMode(value=>!value)}>Markdown 源码</button>
                </div>}
                <div className={`notes-document${mode==='split'?' notes-document-split':''}`}>
                    <div hidden={mode==='preview'}>正文<Suspense fallback={<p role="status">正在加载编辑器…</p>}><PictureEditor ref={editor} owner={owner} token={token} source={sourceMode} disabled={busy}
                        value={local.form.content} onChange={content=>{const current=localRef.current;if(current)change({...current,form:{...current.form,content}});}}
                        onFiles={files=>void attachments.add(files)} onAttachment={attachments.open} onUrl={url=>selectImage(url,'图片')}
                        onImage={image=>{const current=localRef.current;if(!busy&&current){setDescription(image.alt);setSelectedImage({image,body:current.form.content});}}}/></Suspense></div>
                    {mode!=='edit'&&<section className="notes-document-preview" aria-label="正文预览"><NoteMarkdown content={mode==='split'?previewBody:local.form.content} owner={owner} token={token} onFile={attachments.read} /></section>}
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

                {fork&&<CompareDrafts local={local} other={fork} copy={copyBranch} label="对照另一页的草稿"/>}
                {!branched&&cloud&&local.revision!==cloud.revision&&<CompareDrafts key={cloud.revision} local={local} other={privateCopy(cloud)} label="对照云端版本" copy={copyBranch}
                    apply={content=>{
                        setBusy(true);
                        void store.current!.snapshot(local,'冲突副本').then(()=>{
                            if(isActive())change({...local,form:{...local.form,content},revision:cloud.revision});
                        }).catch(()=>setStatus('未能保留冲突副本，尚未合并。')).finally(()=>setBusy(false));
                    }}/> }
            </fieldset>
        </form> : cloud ? <><header className="notes-detail-head">
            <div><h2>{cloud.title}</h2><small>{isPlan&&planWindow?`${planTags[planWindow.period]} · ${planWindow.start} 至 ${planWindow.end}`:`${cloud.day} · ${noteKindLabels[cloud.kind]}`}{isArticle(cloud.kind)?cloud.draft?' · 未发布':' · 已发布':''}</small></div>
            <div><button onClick={()=>editCloud()}>继续编辑</button>{attachments.directory}<button disabled={busy} type="button" onClick={()=>setConfirmDelete('cloud')}>删除</button>
            {isPlan&&nextAction(cloud.content)&&<Link href={`/life/todos?plan=${cloud.id}`}>安排下一步</Link>}
            {!isPlan&&!isArticle(cloud.kind)&&<button type="button" onClick={()=>void copyAsArticle()}>复制为文章</button>}
            {isArticle(cloud.kind)&&!cloud.draft&&<Link href={`/blog/feed/${cloud.id}`}>查看公开文章</Link>}</div>
        </header>
        {isPlan&&<p>{milestones(cloud.content).done} / {milestones(cloud.content).total} 项里程碑完成</p>}
        {months.length>0&&<ul>{months.map(month=><li key={month.id}>
            <Link href={`/life/plans?period=month&id=${month.id}`}>{month.title}</Link>
            {' · '}{milestones(month.content).done} / {milestones(month.content).total} 项完成
        </li>)}</ul>}
        <NoteMarkdown content={cloud.content} owner={owner} token={token} onFile={attachments.read} />
        {!isPlan&&<RelatedNotes source={cloud} rows={relatedNotes}/>}
        </> : !status && <p role="status">正在打开笔记…</p>}
        {attachments.dialogs}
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
            <p>本次新增公开配图 {noteImageIds(local.form.content).filter(id=>cloud?.draft||!noteImageIds(cloud?.content??'').includes(id)).length} 张。</p>
            {/\/(?:life|blog\/notes)(?:[\/?#\s)]|$)/i.test(local.form.content+' '+local.form.summary)&&<p role="alert">包含私人工作区链接，请移除后再公开。</p>}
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
            <p>删除前会在本机历史中保留私人副本。</p>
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
