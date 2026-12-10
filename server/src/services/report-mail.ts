import Elysia from 'elysia';
import {setup} from '../setup';
import {getEnv} from '../utils/di';
import {reportMailArchiveConfiguration} from '../utils/report-mail-config';
import {reportMailContactState,readMailContact} from '../utils/report-mail-contacts';

/** Owner-only historical mail status and delivery receipts. */
export function ReportMailService(){
  const env=getEnv(),db=env.DB;
  const authorize=({uid,admin,set}:{uid?:number;admin?:boolean;set:{headers:Record<string,unknown>;status?:number|string}})=>{
    Object.assign(set.headers,{'Cache-Control':'private, no-store, max-age=0','Pragma':'no-cache','Vary':'Origin, Authorization'});
    if(!uid||!admin){set.status=403;return null;}return uid;
  };
  return new Elysia({aot:false}).use(setup())
    .onError(({code,set})=>{set.headers['Cache-Control']='private, no-store';if(code==='VALIDATION'||code==='PARSE'){set.status=400;return {code:'INVALID_MAIL_REQUEST'};}set.status=503;return {code:'MAIL_UNAVAILABLE'};})
    .get('/life/reports/mail',async context=>{
      const owner=authorize(context);if(!owner)return {code:'OWNER_REQUIRED'};
      const config=await reportMailArchiveConfiguration(env);
      if(config.vault){
        try{return {storageConfigured:true,deliveryConfigured:false,feedbackMode:config.feedbackMode,...await reportMailContactState(db,owner,config.vault),enabled:false};}
        catch{/* Keep delivery history available when the old vault key is unavailable. */}
      }
      const contact=await readMailContact(db,owner),prefs=await db.prepare('SELECT revision,email_enabled FROM life_report_preferences WHERE owner_id=?').bind(owner).all<{revision:number;email_enabled:number}>();
      if(!prefs.success)throw Error();
      return {storageConfigured:false,deliveryConfigured:false,feedbackMode:config.feedbackMode,ownerId:owner,maskedRecipient:null,contactRevision:contact?.revision??0,preferencesRevision:prefs.results[0]?.revision??0,verified:Boolean(contact?.verified_at),enabled:false,pausedReason:contact?.paused_reason??null};
    })
    .get('/life/reports/mail/deliveries',async context=>{
      const owner=authorize(context);if(!owner)return {code:'OWNER_REQUIRED'};
      const rows=await db.prepare(`SELECT kind,state,error_code,created_at,updated_at FROM life_report_mail_deliveries WHERE owner_id=? ORDER BY created_at DESC,delivery_key DESC LIMIT 20`).bind(owner).all();
      if(!rows.success)throw Error();return {ownerId:owner,items:rows.results.map(row=>({...row,state:row.state==='submitting'&&Date.now()/1000-Number(row.updated_at)>=60?'unknown':row.state}))};
    });
}
