import { useContext,useState } from 'react';
import {ProfileContext} from '../../state/profile';
import { getCookie } from 'typescript-cookie';
import { accountIdFromToken, getLegacySyncQueueCount, getSyncQueue } from '../../data/local-first';
import { lifeApi, isoDay } from './model';
import { decryptBackup, encryptBackup, validateBackup,type Backup } from './backup-format';
import BackupDrill from './backup-drill-panel';
import RescuePanel from '../../page/rescue-panel';
import MediaBackup from '../../page/media-backup';
import {checkinDraftCopiesForBackup} from '../../data/checkin-drafts';
import {withoutCheckinGrants} from '../../../../server/src/utils/checkin-backup';
import {reportDigest} from '../../../../server/src/utils/report-analysis-format';

export function LifeBackupButton() {
  const profile=useContext(ProfileContext);
  const token=getCookie('token');
  const [verified,setVerified]=useState<Backup>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [excludeCheckins,setExcludeCheckins]=useState(false);
  if(!token||!profile?.canWrite||profile.id!==accountIdFromToken(token))return null;
  const guard=()=>{if(getCookie('token')!==token)throw Error('账号已切换，操作已停止。');};
  const download = async () => {
    if (busy) return;
    setVerified(undefined);
    setBusy(true);
    setMessage('');
    try {
      guard();
      const ownerId=profile.id;
      if (passphrase.length < 12 || passphrase !== confirmation) throw new Error('请输入至少 12 字符且两次一致的备份口令');
      const [pending, legacy] = await Promise.all([getSyncQueue(), getLegacySyncQueueCount()]);
      guard();
      if (pending.length || legacy) throw new Error(`还有 ${pending.length + legacy} 条离线操作待核对。可先生成本机救援文件，同步后再导出云端数据。`);
      const backup = await validateBackup(await lifeApi<unknown>('/life/backup?version='+(profile?.role==='owner'&&!excludeCheckins?'7':'6'), { cache: 'no-store' }, 60_000), ownerId);
      if(backup.version===7){const copies=await checkinDraftCopiesForBackup(ownerId);backup.data.lifeCheckinDraftCopies=copies.map(r=>({ownerId,recordDate:r.date,updatedAt:r.updatedAt,record:withoutCheckinGrants(r.draft.value)}));backup.counts.lifeCheckinDraftCopies=copies.length;backup.sha256=await reportDigest(JSON.stringify(backup.data));await validateBackup(backup,ownerId);}
      const encrypted = await encryptBackup(backup, passphrase);
      guard();setPassphrase('');setConfirmation('');
      const blob = new Blob([JSON.stringify(encrypted)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `shjdshy-personal-backup-${isoDay()}.encrypted.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setMessage(`已加密并下载：文章/日记 ${backup.counts.feeds} 条、待办 ${backup.counts.lifeTodos} 条、日程 ${backup.counts.lifeEvents??0} 条、历史番茄钟 ${backup.counts.pomodoroSessions} 条${backup.version>=3?`、复盘报告 ${backup.counts.lifeReports} 份${backup.version>=4?`、分析记录 ${backup.counts.lifeReportAnalyses} 条`:'（旧版未包含 AI 分析记录）'}`:'；旧版备份范围不含复盘历史'}${backup.version===7?`、生活复盘 ${backup.counts.lifeCheckins} 天、本机草稿副本 ${backup.counts.lifeCheckinDraftCopies} 份（恢复后需重新确认外发范围）`:``}；请另行保管口令`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '备份失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };
  const verifyFile = async (file?: File) => {
    if (!file || busy) return;
    setVerified(undefined);
    setBusy(true);
    setMessage('');
    try {
      guard();
      const ownerId=profile.id;
      if (file.size > 100 * 1024 * 1024) throw new Error('备份文件超过 100 MB，请使用离线恢复工具核对');
      const backup = await decryptBackup(JSON.parse(await file.text()), passphrase, ownerId);
      guard();setVerified(backup);setPassphrase('');setConfirmation('');
      setMessage(`备份有效：${new Date(backup.exportedAt).toLocaleString('zh-CN')}；文章/日记 ${backup.counts.feeds} 条、待办 ${backup.counts.lifeTodos} 条、日程 ${backup.counts.lifeEvents??0} 条、历史番茄钟 ${backup.counts.pomodoroSessions} 条${backup.version>=3?`、复盘报告 ${backup.counts.lifeReports} 份${backup.version>=4?`、分析记录 ${backup.counts.lifeReportAnalyses} 条`:'（旧版未包含 AI 分析记录）'}`:'；旧版备份范围不含复盘历史'}。此处仅验证，不会覆盖网站数据。`);
    } catch (error) {
      setMessage(error instanceof Error&&!(error instanceof SyntaxError) ? error.message : '备份文件格式无效');
    } finally {
      setBusy(false);
    }
  };
  return <>
    <RescuePanel token={token}/>
    <div className="life-backup-row"><MediaBackup token={token}/></div>
    <details className="life-backup-row" onToggle={event=>{
      if(!event.currentTarget.open){setVerified(undefined);setPassphrase('');setConfirmation('');setMessage('');}
    }}>
      <summary>私人数据备份与验证</summary>
      <div className="life-backup-controls">
        <label>备份口令<input type="password" autoComplete="new-password" disabled={busy} value={passphrase} onChange={event=>setPassphrase(event.target.value)} minLength={12}/></label>
        <label>再次输入导出口令<input type="password" autoComplete="new-password" disabled={busy} value={confirmation} onChange={event=>setConfirmation(event.target.value)} minLength={12}/></label>
        {profile.role==='owner'&&<label><input type="checkbox" disabled={busy} checked={excludeCheckins} onChange={event=>setExcludeCheckins(event.target.checked)}/>排除生活复盘和本机复盘草稿</label>}
        <button type="button" onClick={()=>void download()} disabled={busy}>{busy?'正在处理…':'下载加密备份'}</button>
        <label className="life-backup-verify">验证已有备份<input type="file" accept=".json,application/json" disabled={busy} onChange={event=>{
          void verifyFile(event.target.files?.[0]);event.target.value='';
        }}/></label>
        <small>新口令至少 12 位，忘记后无法恢复。验证文件时只需填写第一栏。验证通过后，可另选原图分卷演练恢复。</small>
        {message&&<span role="status">{message}</span>}
      </div>
      {verified&&<BackupDrill backup={verified} token={token}/>}
    </details>
  </>;
}
