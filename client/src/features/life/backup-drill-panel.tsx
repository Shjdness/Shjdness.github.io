import {useEffect,useRef,useState} from 'react';
import {getCookie} from 'typescript-cookie';
import {inventory} from '../../page/media-check';
import {notesError,NotesRequestError} from '../../page/notes-api';
import type {Backup} from './backup-format';
import {references,rehearse} from './backup-drill';

export default function BackupDrill({backup,token}:{backup:Backup;token:string}){
  const [password,setPassword]=useState(''),[busy,setBusy]=useState(false),[message,tell]=useState('');
  const [result,setResult]=useState<Awaited<ReturnType<typeof rehearse>>>();
  const active=useRef(true);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const guard=()=>{if(!active.current||token!==getCookie('token'))throw Error('会话已变更。');};
  const run=async(files:File[])=>{
    if(busy)return;
    setBusy(true);setResult(undefined);tell('正在核对…');
    try{
      guard();
      const catalog=files.length||references(backup).ids.size?await inventory(token,backup.ownerId,guard):
        {ownerId:backup.ownerId,account:'',items:[]};
      const report=await rehearse(backup,catalog,files,password,guard);
      guard();setResult(report);setPassword('');
      tell(report.missing?'演练发现缺图。':'演练完成，所检查的站内图片引用均能对应。');
    }catch(error){
      tell(error instanceof NotesRequestError?notesError(error):error instanceof Error&&!(error instanceof SyntaxError)?error.message:'暂时无法验证清单。');
    }finally{setBusy(false);}
  };
  return <section aria-label="隔离恢复演练" className="backup-drill">
    <h3>隔离恢复演练</h3>
    <p>有图时联网读取当前账号的原图目录。原图、正文、日程和引用只在临时内存中逐项核对，不上传文件，不写入网站。外链图片不在范围内。</p>
    <button type="button" disabled={busy} onClick={()=>void run([])}>核对数据与所需分卷</button>
    <label>原图分卷口令<input type="password" autoComplete="new-password" value={password} disabled={busy} onChange={event=>setPassword(event.target.value)}/></label>
    <label>一次选择所需的 .gtimg 分卷演练<input type="file" accept=".gtimg" multiple disabled={busy} onChange={event=>{
      const files=Array.from(event.target.files??[]);event.target.value='';if(files.length)void run(files);
    }}/></label>
    {message&&<p role="status">{message}</p>}
    {result&&<>
      <p>已核验原图 {result.verified} 张，载入 {result.rows} 条数据，含已发布文章 {result.published} 篇、日程 {result.events} 条。共引用 {result.referenced} 张，缺 {result.missing} 张。</p>
      {!!result.parts.length&&<p>缺图对应当前清单的第 {result.parts.join('、')} 卷。旧备份卷号可能不同，以文件实际校验为准。</p>}
      {!!result.unknown&&<p>其中 {result.unknown} 张已不在当前云端清单，请检查旧分卷。</p>}
    </>}
  </section>;
}
