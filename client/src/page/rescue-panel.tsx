import {useContext,useEffect,useMemo,useRef,useState} from 'react';
import {getCookie} from 'typescript-cookie';
import {Link} from 'wouter';
import {ProfileContext} from '../state/profile';
import {accountIdFromToken} from '../data/local-first';
import {absentOriginals,decodeRescue,encodeRescue,rescueSource,restoreRescue,type Rescue} from './note-rescue';
import '../styles/backup.css';

type Counts={drafts:number;history:number;images:number;queue:number;files:number;absent:string[]};
function counts(data:Rescue['manifest']):Counts{
  const {drafts,history,images,queue,documents=[]}=data;
  return {drafts:drafts.length,history:history.length,images:images.length,queue:queue.length,files:documents.length,absent:absentOriginals(data,documents)};
}
function describe(row:Counts){
  return '本机稿 '+row.drafts+' 份 · 历史 '+row.history+' 份 · 待传原图 '+row.images+' 张 · 离线操作 '+row.queue+' 条'
    +(row.files?' · 附件 '+row.files+' 份':'')+(row.absent.length?'。另有 '+row.absent.length+' 份仅保留引用，原件需从云端取得。':'');
}
async function read(owner:number){
  const {files,data,documents}=await rescueSource(owner);
  return {drafts:data.drafts.length,history:data.history.length,images:files.length,queue:data.queue.length,files:documents.length,absent:absentOriginals(data,documents)};
}

export default function RescuePanel({token,onRestored}:{token:string;onRestored?:()=>void}){
  const profile=useContext(ProfileContext),owner=accountIdFromToken(token);
  const [summary,setSummary]=useState<Counts>();
  const [password,setPassword]=useState(''),[repeat,setRepeat]=useState('');
  const [message,tell]=useState(''),[busy,setBusy]=useState(false);
  const [preview,setPreview]=useState<Rescue>(),[download,setDownload]=useState<string>();
  const details=useMemo(()=>preview&&counts(preview.manifest),[preview]);
  const active=useRef(false),runId=useRef(0);
  useEffect(()=>{
    active.current=true;
    const id=++runId.current;
    if(owner)void read(owner).then(result=>{if(active.current&&id===runId.current)setSummary(result);})
      .catch(()=>{if(active.current&&id===runId.current)tell('未能读取本机记录，暂时无法确认是否有待传内容。');});
    return ()=>{active.current=false;};
  },[owner]);
  useEffect(()=>()=>{if(download)URL.revokeObjectURL(download);},[download]);
  if(!owner||owner!==profile?.id||!profile.canWrite)return null;
  const guard=()=>{if(!active.current||getCookie('token')!==token)throw Error('当前会话已变更。');};
  const run=async(action:()=>Promise<void>)=>{
    if(busy)return;
    runId.current++;setBusy(true);tell('正在处理…');setDownload(undefined);setPreview(undefined);
    try{guard();await action();}
    catch(error){tell(error instanceof Error&&!(error instanceof SyntaxError)?error.message:'文件无法读取，请检查备份。');}
    finally{setBusy(false);}
  };
  const save=()=>run(async()=>{
    if(password.length<12||password!==repeat)throw Error('请使用至少 12 位的口令，两次输入须一致。');
    const {files,data,documents}=await rescueSource(owner);
    guard();
    if(!files.length&&!documents.length&&!data.drafts.length&&!data.history.length&&!data.queue.length)throw Error('暂时没有可导出的本机记录。');
    const file=await encodeRescue(owner,data,files,password,documents);
    guard();
    const rescue=await decodeRescue(file,owner,password);
    guard();
    setSummary(counts(rescue.manifest));setDownload(URL.createObjectURL(file));
    setPassword('');setRepeat('');tell('加密和校验已完成。请下载文件，口令需另行保管。');
  });
  const check=(file:File)=>run(async()=>{
    const rescue=await decodeRescue(file,owner,password);
    guard();
    setPreview(rescue);setPassword('');setRepeat('');
    tell('文件已验证，尚未写入。');
  });
  const restore=()=>run(async()=>{
    if(!preview)return;
    const result=await restoreRescue(preview);
    guard();onRestored?.();
    tell('已生成 '+result+' 份私人副本，可在笔记中查看。离线操作仅保留为备忘录。');
    const updated=await read(owner).catch(()=>undefined);
    guard();setSummary(updated);
  });
  return <section className="backup-guide" aria-label="备份范围与本机救援">
    <p>{summary?describe(summary):message||'正在核对本机记录…'}</p>
    <p>{profile.role==='owner'&&<>{onRestored?'云备份':<Link href="/blog/notes/?panel=backup">云备份</Link>}保留已同步的笔记、文稿草稿和笔记引用的附件原件。</>}
      {onRestored?<Link href="/life/data">Life 加密导出</Link>:'Life 加密导出'}含已发布文章与日程。云端原图需另存分卷。</p>
    <details onToggle={event=>{if(!event.currentTarget.open&&!busy){setPassword('');setRepeat('');setPreview(undefined);setDownload(undefined);tell('');}}}>
      <summary>本机救援 · 加密导出与恢复</summary>
      <p>仅限当前账号在此浏览器保存的记录。优先保留待传附件，余量用于本机稿和历史引用的已同步附件。不含仅在云端的原件、旧版未归属记录、生活复盘草稿和未写入的改动。单份上限 96 MB，忘记口令无法恢复。</p>
      {!!summary?.absent.length&&<p>仅有引用，未含原件　{summary.absent.join('、')}</p>}
      <label>救援口令（至少 12 位）<input type="password" autoComplete="new-password" disabled={busy} value={password} onChange={event=>setPassword(event.target.value)}/></label>
      <label>再次输入导出口令<input type="password" autoComplete="new-password" disabled={busy} value={repeat} onChange={event=>setRepeat(event.target.value)}/></label>
      <button type="button" disabled={busy} onClick={()=>void save()}>生成本机救援文件</button>
      {download&&<a href={download} download={'本机救援-'+new Date().toISOString().slice(0,10)+'.gtrescue'}>下载救援文件</a>}
      <label>输入救援口令后选择文件预览<input type="file" accept=".gtrescue" disabled={busy} onChange={event=>{
        const file=event.target.files?.[0];event.target.value='';if(file)void check(file);
      }}/></label>
      {message&&<p role="status">{message}</p>}
      {preview&&details&&<>
        <p>{new Date(preview.manifest.created).toLocaleString('zh-CN')} · {describe(details)}</p>
        {!!details.absent.length&&<p>救援文件未包含　{details.absent.join('、')}</p>}
        <p>恢复为新的私人稿件，不覆盖现有内容。离线操作将转为备忘录，需手动核对，不会自动执行。</p>
        <button type="button" disabled={busy} onClick={()=>void restore()}>恢复为本机副本</button>
        <button type="button" onClick={()=>{setPreview(undefined);tell('');}}>取消</button>
      </>}
    </details>
  </section>;
}
