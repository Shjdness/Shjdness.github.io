/** Explicit versioned personal-data boundary. Operational consent, queues,
 * delivery proofs, secrets and global spend ledgers never belong here.
 * New business modules extend a new version instead of accepting arbitrary SQL
 * table names from a file. V1 retains its historical optional tag-options table. */
export const BACKUP_TABLES=['feeds','comments','hashtags','feedHashtags','habits','habitLogs','lifeDailyNotes','dailyBasics','lifeTodos','pomodoroSessions','rssSubscriptions','rssSourceGroups','rssItems','appearancePreferences','writingTagOptions'] as const;
export const REPORT_BACKUP_TABLES=['lifeReports','lifeReportPreferences'] as const;
export function validBackupManifest(value:unknown,version:number){
  if(!value||typeof value!=='object'||Array.isArray(value)||![1,2,3,4,5,6,7].includes(version))return false;
  const tables=version===5||version===7?[...BACKUP_TABLES,...REPORT_BACKUP_TABLES,'lifeReportAnalyses','lifeCheckins','lifeCheckinRevisions','lifeCheckinDraftCopies','lifeReportCheckinArchives','lifeReportCheckinAnalysisArchives','lifeReportBriefArchives']:version===4||version===6?[...BACKUP_TABLES,...REPORT_BACKUP_TABLES,'lifeReportAnalyses']:version===3?[...BACKUP_TABLES,...REPORT_BACKUP_TABLES]:BACKUP_TABLES;
  const allowed:readonly string[]=version>=6?[...tables,"lifeEvents"]:tables;
  const required=version===1?BACKUP_TABLES.filter(name=>name!=='writingTagOptions'):version===5?allowed.filter(name=>name!=='lifeReportBriefArchives'):allowed;
  return required.every(name=>Object.hasOwn(value,name))&&Object.keys(value).every(name=>allowed.includes(name));
}
