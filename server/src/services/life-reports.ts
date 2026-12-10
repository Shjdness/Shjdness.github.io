import {listReportJobs} from '../utils/report-jobs';
import Elysia, { t } from 'elysia';
import { setup } from '../setup';
import { getEnv } from '../utils/di';
import {allowBurst} from '../utils/rate-limit';
import {decodeReportRow} from '../utils/report-history';
import {readReportPreferences} from '../utils/report-settings';
import {REPORT_AI_MODEL,REPORT_AI_MONTHLY_FEN,REPORT_AI_PRICE_REVIEW_BEFORE} from '../utils/report-ai';
import {readReportAnalysis} from '../utils/report-analysis';
import {readReportAIConsent} from '../utils/report-ai-consent';
import {optionalCheckinVault} from '../utils/checkin-key-guard';
import {readReportCheckins} from '../utils/report-checkin-snapshot';
import {archiveReportCheckins} from '../utils/report-checkin-format';
import {readCheckinAnalysis} from '../utils/checkin-analysis';
import {readReportBrief} from '../utils/report-brief-snapshot';
import {briefMailContent} from '../utils/report-brief-mail';
import {readRssCapture} from '../utils/rss-daily-cycle';
import {readBriefConsent} from '../utils/report-brief-consent';
import {readSelectedAIConsent} from '../utils/selected-ai-consent';

import {previewLifeReport} from '../utils/report-data';
export {previewLifeReport,reportQueries} from '../utils/report-data';

export function LifeReportsService() {
  const env=getEnv(),db=env.DB;
  const savedReport=async(owner:number,id:number)=>{
    const rows=await db.prepare('SELECT id,kind,period_start,period_end,snapshot_json,snapshot_sha256 FROM life_reports WHERE owner_id=? AND id=?').bind(owner,id).all<Record<string,unknown>>();
    if(!rows.success)throw Error('Report read unavailable');
    return rows.results[0]?decodeReportRow(owner,rows.results[0]):null;
  };
  const authorize=({uid,admin,set}:{uid?:number;admin?:boolean;set:{headers:Record<string,unknown>;status?:number|string}})=>{
    set.headers['Cache-Control']='private, no-store, max-age=0';
    set.headers['Pragma']='no-cache';
    set.headers['Vary']='Origin, Authorization';
    if(!uid||!admin){set.status=403;return null;}return uid;
  };
  const kind=t.Optional(t.Union([t.Literal('daily'),t.Literal('weekly')]));
  return new Elysia({aot:false}).use(setup())
    .get('/life/reports/preview',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      if(!allowBurst(`life-report:${owner}`,6)){context.set.status=429;context.set.headers['Retry-After']='60';return 'Report refresh limit reached';}
      return previewLifeReport(db,owner,context.query.kind ?? 'daily');
    },{query:t.Object({kind})})
    .get('/life/reports/status',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      const month=new Date(Date.now()+8*3600000).toISOString().slice(0,7);
      const rows=await db.prepare('SELECT reserved_fen FROM life_report_ai_budget WHERE month=?').bind(month).all<{reserved_fen:number}>();
      if(!rows.success)throw Error('AI budget read unavailable');
      const reservedMonthlyFen=rows.results[0]?.reserved_fen??0;
      return {ownerId:owner,deepseekConfigured:Boolean(env.DEEPSEEK_API_KEY?.trim()),apiVerified:false,aiEnabled:false,emailEnabled:false,automationEnabled:false,schedulerAvailable:false,manualAIAvailable:false,model:REPORT_AI_MODEL,monthlyBudgetFen:REPORT_AI_MONTHLY_FEN,reservedMonthlyFen,aiScope:'statistics'};
    })
    .get('/life/reports/settings',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      const preferences=await readReportPreferences(db,owner);
      return {ownerId:owner,preferences,automationEnabled:false};
    })
    .get('/life/reports/selected-ai',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      const month=new Date(Date.now()+8*3600000).toISOString().slice(0,7),budget=await db.prepare('SELECT reserved_fen FROM life_report_ai_budget WHERE month=?').bind(month).all<{reserved_fen:number}>();
      if(!budget.success)throw Error('AI budget unavailable');
      return {...await readSelectedAIConsent(db,owner),scope:'selected',configured:Boolean(env.DEEPSEEK_API_KEY?.trim())&&Boolean(await optionalCheckinVault(env)),paused:true,pricingValid:Date.now()<REPORT_AI_PRICE_REVIEW_BEFORE,model:REPORT_AI_MODEL,monthlyBudgetFen:REPORT_AI_MONTHLY_FEN,reservedMonthlyFen:budget.results[0]?.reserved_fen??0};
    })
    .get('/life/reports/brief-mail',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      return {...await readBriefConsent(db,owner),configured:Boolean(await optionalCheckinVault(env)),paused:true};
    })
    .get('/life/reports/ai-automation',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      const consent=await readReportAIConsent(db,owner);
      const month=new Date(Date.now()+8*3600000).toISOString().slice(0,7);
      const rows=await db.prepare('SELECT reserved_fen FROM life_report_ai_budget WHERE month=?').bind(month).all<{reserved_fen:number}>();if(!rows.success)throw Error('AI budget unavailable');
      return {ownerId:owner,enabled:consent.enabled,revision:consent.revision,enabledAt:consent.enabledAt,scope:'statistics',model:REPORT_AI_MODEL,configured:Boolean(env.DEEPSEEK_API_KEY?.trim()),paused:true,pricingValid:Date.now()<REPORT_AI_PRICE_REVIEW_BEFORE,monthlyBudgetFen:REPORT_AI_MONTHLY_FEN,reservedMonthlyFen:rows.results[0]?.reserved_fen??0};
    })
    .get('/life/reports/jobs',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      return {ownerId:owner,items:await listReportJobs(db,owner)};
    })
    .get('/life/reports/history',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      const before=context.query.before?Number(context.query.before):Number.MAX_SAFE_INTEGER;
      if(!Number.isSafeInteger(before)||before<1){context.set.status=400;return 'Invalid history cursor';}
      const result=await db.prepare('SELECT id,kind,period_start,period_end,created_at FROM life_reports WHERE owner_id=? AND id<? ORDER BY id DESC LIMIT 21').bind(owner,before).all();
      if(!result.success)throw Error('Report history unavailable');
      const items=result.results.slice(0,20);
      return {ownerId:owner,items,nextBefore:result.results.length>20?String(items[items.length-1].id):null};
    },{query:t.Object({before:t.Optional(t.String({pattern:'^[0-9]{1,16}$'}))})})
    .get('/life/reports/history/:id/analysis',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      const id=Number(context.params.id);if(!Number.isSafeInteger(id)||id<1){context.set.status=400;return 'Invalid report id';}
      const saved=await savedReport(owner,id);if(!saved){context.set.status=404;return 'Report not found';}
      return {ownerId:owner,reportId:id,...await readReportAnalysis(db,owner,saved)};
    })
    .get('/life/reports/history/:id/checkins',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      const id=Number(context.params.id);if(!Number.isSafeInteger(id)||id<1){context.set.status=400;return 'Invalid report id';}
      if(!allowBurst(`life-report-details:${owner}`,10)){context.set.status=429;return {ownerId:owner,code:'RATE_LIMIT'};}
      const saved=await savedReport(owner,id);if(!saved){context.set.status=404;return 'Report not found';}
      const exists=await db.prepare('SELECT report_id FROM life_report_checkin_snapshots WHERE owner_id=? AND report_id=?').bind(owner,id).all();if(!exists.success)throw Error('Report extension unavailable');
      if(!exists.results.length)return {ownerId:owner,reportId:id,details:null};
      const vault=await optionalCheckinVault(env);if(!vault){context.set.status=503;return {ownerId:owner,code:'CHECKIN_KEY_UNAVAILABLE'};}
      const details=await readReportCheckins(db,vault,owner,saved);return {ownerId:owner,reportId:id,report:saved.report,details:details?{current:details.current,archived:!('sources' in details.snapshot),snapshot:'sources' in details.snapshot?archiveReportCheckins(details.snapshot,saved.report):details.snapshot}:null};
    })
    .get('/life/reports/history/:id/brief',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      const id=Number(context.params.id);if(!Number.isSafeInteger(id)||id<1){context.set.status=400;return 'Invalid report id';}
      if(!allowBurst(`life-report-brief-read:${owner}`,10)){context.set.status=429;return {ownerId:owner,code:'RATE_LIMIT'};}
      const saved=await savedReport(owner,id);if(!saved){context.set.status=404;return 'Report not found';}
      const exists=await db.prepare('SELECT report_id FROM life_report_briefs WHERE owner_id=? AND report_id=?').bind(owner,id).all();if(!exists.success)throw Error('Brief unavailable');
      if(!exists.results.length)return {ownerId:owner,reportId:id,details:null};
      const vault=await optionalCheckinVault(env);if(!vault){context.set.status=503;return {ownerId:owner,code:'CHECKIN_KEY_UNAVAILABLE'};}
      const brief=await readReportBrief(db,vault,owner,saved);if(!brief)throw Error('Brief unavailable');
      const checkins=await readReportCheckins(db,vault,owner,saved),rssRefresh=await readRssCapture(db,owner,id,saved.sha256);
      const preview=briefMailContent({context:brief.context,facts:brief.facts,report:saved.report,rss:brief.rss??undefined,rssRefresh,checkins:checkins?.snapshot});
      return {ownerId:owner,reportId:id,details:{facts:brief.facts,rss:brief.rss,sourcesCurrent:Boolean(checkins?.current),preview:{subject:preview.subject,text:preview.text},previewOnly:true}};
    })
    .get('/life/reports/history/:id/checkin-analysis',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';const id=Number(context.params.id);if(!Number.isSafeInteger(id)||id<1){context.set.status=400;return 'Invalid report id';}
      if(!allowBurst(`life-checkin-analysis-read:${owner}`,10)){context.set.status=429;return {ownerId:owner,code:'RATE_LIMIT'};}
      const saved=await savedReport(owner,id);if(!saved){context.set.status=404;return 'Report not found';}const exists=await db.prepare('SELECT report_id FROM life_report_checkin_snapshots WHERE owner_id=? AND report_id=?').bind(owner,id).all();if(!exists.success)throw Error('Report extension unavailable');if(!exists.results.length)return {ownerId:owner,reportId:id,scopeVersion:2,report:saved.report,snapshot:null,state:'none',analysis:null,reason:'no-snapshot',available:false,unavailableReason:'no-snapshot',requestBytes:0,mailSafe:false};const vault=await optionalCheckinVault(env);if(!vault){context.set.status=503;return {ownerId:owner,code:'CHECKIN_KEY_UNAVAILABLE'};}
      const details=await readReportCheckins(db,vault,owner,saved),view=await readCheckinAnalysis(db,vault,owner,saved);
      return {ownerId:owner,reportId:id,scopeVersion:2,report:saved.report,snapshot:details?('sources' in details.snapshot?archiveReportCheckins(details.snapshot,saved.report):details.snapshot):null,...view,available:false,unavailableReason:'archive-read-only',requestBytes:0,mailSafe:false};
    })
    .get('/life/reports/history/:id',async context=>{
      const owner=authorize(context);if(!owner)return 'Owner access is required';
      const id=Number(context.params.id);if(!Number.isSafeInteger(id)||id<1){context.set.status=400;return 'Invalid report id';}
      const result=await db.prepare('SELECT id,kind,period_start,period_end,snapshot_json,snapshot_sha256 FROM life_reports WHERE owner_id=? AND id=?').bind(owner,id).all<Record<string,unknown>>();
      if(!result.success)throw Error('Report history unavailable');
      if(!result.results.length){context.set.status=404;return 'Report not found';}
      return {ownerId:owner,...await decodeReportRow(owner,result.results[0])};
    });
}
