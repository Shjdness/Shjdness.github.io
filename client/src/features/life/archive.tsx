import {lazy,Suspense,useEffect,useState} from 'react';
import {getCookie} from 'typescript-cookie';
import {Link,useLocation,useSearch} from 'wouter';
import {loadCheckinDrafts,type CheckinDraftCopy} from '../../data/checkin-drafts';
import type {Checkin} from '../../../../server/src/utils/checkin-format';
import {reportSnapshot,type LifeReportPreview} from '../../../../server/src/utils/life-report';
import {LifeLayout} from './layout';
import {isoDayParam,lifeApi,shanghaiDay} from './model';
import '../../styles/workspaces.css';
const LifeBackupButton=lazy(()=>import('./backup').then(m=>({default:m.LifeBackupButton})));

type Result<T>={value?:T;error?:boolean};
function useArchive<T extends {ownerId:number}>(owner:number,path?:string) {
  const [state,setState]=useState<Result<T>>({});
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    setState({});
    if(!path)return;
    const token=getCookie('token'),controller=new AbortController();
    const current=()=>!controller.signal.aborted&&getCookie('token')===token;
    void lifeApi<T>(path,{cache:'no-store',signal:controller.signal}).then(value=>{
      if(value?.ownerId!==owner)throw Error('Archive account mismatch');
      if(current())setState({value});
    }).catch(()=>{if(current())setState({error:true});});
    return ()=>controller.abort();
  },[owner,path,attempt]);
  return {...state,retry:()=>retry(value=>value+1)};
}
function Failure({retry}:{retry:()=>void}) {return <p role="alert">暂时无法读取档案。 <button type="button" onClick={retry}>重试</button></p>;}

export function LifeData({owner}:{owner:boolean}) {
  return <LifeLayout section="data" title="数据与备份">
    <Suspense fallback={<p>载入备份工具…</p>}><LifeBackupButton /></Suspense>
    {owner&&<nav className="workspace-filters" aria-label="私人档案"><Link href="/life/check-in">生活记录档案</Link><Link href="/life/reports">历史报告</Link></nav>}
  </LifeLayout>;
}

type CheckinRow={revision:number;value:Checkin};
type SavedRevision={revision:number;record:Checkin};
type CheckinPage={ownerId:number;items:{date:string;revision:number}[];nextBefore:string|null};
export function CheckinArchive({owner}:{owner:number}) {
  const params=new URLSearchParams(useSearch());
  const date=isoDayParam(params.get('date')??params.get('day'))??shanghaiDay();
  const before=/^20\d\d-\d\d-\d\d$/.test(params.get('before')??'')?params.get('before'):null;
  const [,navigate]=useLocation();
  const index=useArchive<CheckinPage>(owner,'/life/checkins'+(before?'?before='+before:''));
  return <LifeLayout section="check-in" title="生活记录档案">
    <nav className="workspace-filters"><Link href="/life/data">加密备份与导出</Link><label>日期 <input type="date" value={date} onChange={event=>{
      if(isoDayParam(event.target.value))navigate('/life/check-in?date='+event.target.value);
    }}/></label></nav>
    <CheckinDay key={date} owner={owner} date={date}/>
    <details className="workspace-details"><summary>已保存日期</summary>
      {index.error?<Failure retry={index.retry}/>:!index.value?<p role="status">正在读取日期…</p>:<>
        <ul className="life-archive-list">{index.value.items.map(item=><li key={item.date}><Link href={'/life/check-in?date='+item.date}>{item.date}</Link></li>)}</ul>
        {!index.value.items.length&&<p>暂无云端生活记录。</p>}
        <nav className="workspace-pagination">{before&&<Link href={'/life/check-in?date='+date}>最近日期</Link>}{index.value.nextBefore&&<Link href={'/life/check-in?'+new URLSearchParams({date,before:index.value.nextBefore})}>更早日期</Link>}</nav>
      </>}
    </details>
  </LifeLayout>;
}
function CheckinDay({owner,date}:{owner:number;date:string}) {
  const [showVersions,setShowVersions]=useState(false);
  const [drafts,setDrafts]=useState<CheckinDraftCopy[]>();
  const [draftError,setDraftError]=useState(false);
  const cloud=useArchive<{ownerId:number;record:CheckinRow|null}>(owner,'/life/checkins/'+date);
  const revisions=useArchive<{ownerId:number;items:SavedRevision[]}>(owner,showVersions?'/life/checkins/'+date+'/revisions':undefined);
  useEffect(()=>{
    let active=true;
    const token=getCookie('token');
    void loadCheckinDrafts(owner,date).then(rows=>{if(active&&getCookie('token')===token)setDrafts(rows.filter(row=>row.draft.dirty));})
      .catch(()=>{if(active)setDraftError(true);});
    return ()=>{active=false;};
  },[owner,date]);
  return <section className="life-archive-day" aria-label={date}>
    <h2>{date}</h2>
    {cloud.error?<Failure retry={cloud.retry}/>:!cloud.value?<p role="status">正在读取云端记录…</p>:cloud.value.record
      ?<CheckinRecord value={cloud.value.record.value}/>:<p>这一天暂无云端生活记录。</p>}
    {cloud.value?.record&&<details className="workspace-details" onToggle={event=>{if(event.currentTarget.open)setShowVersions(true);}}><summary>云端版本历史</summary>
      {revisions.error?<Failure retry={revisions.retry}/>:revisions.value?.items.map(item=><details key={item.revision}><summary>版本 {item.revision}</summary><CheckinRecord value={item.record}/></details>)}
    </details>}
    {draftError&&<p role="alert">本机草稿暂时无法读取。</p>}
    {!!drafts?.length&&<details className="workspace-details"><summary>未同步的本机草稿（{drafts.length}）</summary>
      {drafts.map(copy=><details key={copy.editor}><summary>{new Date(copy.updatedAt).toLocaleString('zh-CN')}</summary><CheckinRecord value={copy.draft.value}/></details>)}
    </details>}
  </section>;
}
function CheckinRecord({value}:{value:Checkin}) {
  const result={done:'完成',missed:'未完成',unrecorded:'未记录',na:'不适用'};
  const time=(stamp:string|null)=>stamp?.slice(0,16).replace('T',' ')||'未记录';
  return <div className="life-archive-record">
    {!!value.items.length&&<section><h3>打卡与习惯</h3><ul>{value.items.map(item=><li key={item.key}>{item.name} · {result[item.result]}{item.note&&<p>{item.note}</p>}</li>)}</ul></section>}
    {!!value.meals.length&&<section><h3>饮食与食谱</h3><ul>{value.meals.map(meal=><li key={meal.key}>{meal.kind==='plan'?'计划':'已吃'} · {meal.description} {meal.portion}</li>)}</ul></section>}
    {(value.sleep.bedAt||value.sleep.wakeAt||value.targets.bedMinute!==null||value.targets.wakeMinute!==null)&&<section><h3>作息</h3><p>上床 {time(value.sleep.bedAt)} · 起床 {time(value.sleep.wakeAt)}</p>
      {(value.targets.bedMinute!==null||value.targets.wakeMinute!==null)&&<p>目标 {formatClock(value.targets.bedMinute)} 上床 · {formatClock(value.targets.wakeMinute)} 起床</p>}</section>}
  </div>;
}
function formatClock(minutes:number|null) {return minutes===null?'未设置':`${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`;}

type ReportRow={id:number;kind:'daily'|'weekly';period_start:number};
type ReportPage={ownerId:number;items:ReportRow[];nextBefore:string|null};
export function ReportArchive({owner}:{owner:number}) {
  const params=new URLSearchParams(useSearch());
  const positive=(value:string|null)=>/^[1-9]\d{0,14}$/.test(value??'')?value!:null;
  const before=positive(params.get('before')),id=positive(params.get('id'));
  const list=useArchive<ReportPage>(owner,'/life/reports/history'+(before?'?before='+before:''));
  return <LifeLayout section="reports" title="历史报告">
    <nav className="workspace-filters"><Link href="/life/calendar">日历</Link><Link href="/life/data">数据与备份</Link></nav>
    {id&&<SavedReport key={id} owner={owner} id={id} />}
    {list.error?<Failure retry={list.retry}/>:!list.value?<p role="status">正在读取历史报告…</p>:<>
      <ul className="life-archive-list">{list.value.items.map(item=><li key={item.id}><Link aria-current={String(item.id)===id?'page':undefined}
        href={'/life/reports?'+new URLSearchParams({id:String(item.id),...(before?{before}:{})})}>
        {new Date(item.period_start*1000).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})} {item.kind==='daily'?'日报':'周报'}
      </Link></li>)}</ul>
      {!list.value.items.length&&<p>暂无已保存报告。</p>}
      <nav className="workspace-pagination">{before&&<Link href="/life/reports">最近报告</Link>}{list.value.nextBefore&&<Link href={'/life/reports?before='+list.value.nextBefore}>更早报告</Link>}</nav>
    </>}
  </LifeLayout>;
}
function SavedReport({owner,id}:{owner:number;id:string}) {
  const base='/life/reports/history/'+id;
  const saved=useArchive<{ownerId:number;report:LifeReportPreview}>(owner,base);
  const [expanded,setExpanded]=useState(false);
  const brief=useArchive<{ownerId:number;reportId:number;details:{preview:{subject:string;text:string}}|null}>(owner,expanded?base+'/brief':undefined);
  const standard=useArchive<{ownerId:number;reportId:number;analysis:{summary:string}|null}>(owner,expanded?base+'/analysis':undefined);
  const selected=useArchive<{ownerId:number;reportId:number;analysis:{summary:string}|null}>(owner,expanded?base+'/checkin-analysis':undefined);
  if(saved.error)return <Failure retry={saved.retry}/>;
  if(!saved.value)return <p role="status">正在读取报告…</p>;
  let report:LifeReportPreview;
  try{report=reportSnapshot(owner,saved.value.report);}catch{return <p role="alert">无法识别此报告格式，可从数据备份核对。</p>;}
  return <section className="workspace-details"><h2>{report.period.fromDate} {report.period.kind==='daily'?'日报':'周报'}</h2>
    <p>完成待办 {report.tasksCompleted} 项 · 习惯打卡 {report.habitCompletions} 次 · 专注 {report.focus.recordedMinutes} 分钟</p>
    <details onToggle={event=>{if(event.currentTarget.open)setExpanded(true);}}><summary>查看已保存的邮件预览与分析</summary>
      {brief.error?<Failure retry={brief.retry}/>:brief.value?.details&&<><h3>{brief.value.details.preview.subject}</h3><p className="life-archive-text">{brief.value.details.preview.text}</p></>}
      {standard.error?<Failure retry={standard.retry}/>:standard.value?.analysis&&<p>{standard.value.analysis.summary}</p>}
      {selected.error?<Failure retry={selected.retry}/>:selected.value?.analysis&&<p>{selected.value.analysis.summary}</p>}
      {brief.value&&standard.value&&selected.value&&!brief.value.details&&!standard.value.analysis&&!selected.value.analysis&&<p>这份报告只有统计记录。</p>}
    </details>
  </section>;
}
