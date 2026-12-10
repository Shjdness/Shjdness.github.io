import Elysia,{t} from 'elysia';
import {setup} from '../setup';
import {getEnv} from '../utils/di';
import {checkinVault} from '../utils/checkin-vault';
import {checkinDate} from '../utils/checkin-format';
import {readCheckin} from '../utils/checkin-store';
import {allowBurst} from '../utils/rate-limit';
import {checkinKeyGuard} from '../utils/checkin-key-guard';
export function LifeCheckinsService(){
  const env=getEnv(),db=env.DB;
  const authorize=(c:{uid?:number;admin?:boolean;set:{headers:Record<string,unknown>;status?:number|string}})=>{c.set.headers['Cache-Control']='private, no-store, max-age=0';c.set.headers['Vary']='Origin, Authorization';if(!c.uid||!c.admin){c.set.status=403;return null;}return c.uid;};
  const vault=async()=>{const v=await checkinVault(env.LIFE_CHECKIN_KEY??'',[env.JWT_SECRET,env.REPORT_MAIL_VAULT_KEY??'',env.DEEPSEEK_API_KEY??'',env.REPORT_QQ_SMTP_AUTH_CODE??'']);await checkinKeyGuard(db,v);return v;};
  const dateSchema=t.String({pattern:'^20[0-9]{2}-[0-9]{2}-[0-9]{2}$'});
  return new Elysia({aot:false}).use(setup())
    .get('/life/checkins/status',async c=>{const owner=authorize(c);if(!owner)return 'Owner access is required';let configured=false;try{await vault();configured=true;}catch{}return {ownerId:owner,configured,scopeVersion:1,externalAnalysisAvailable:false};})
    .get('/life/checkins',async c=>{const owner=authorize(c);if(!owner)return 'Owner access is required';if(!allowBurst(`checkin-read:${owner}`,30)){c.set.status=429;return {ownerId:owner,code:'RATE_LIMIT'};}
      const before=c.query.before??'2099-12-31';try{checkinDate(before);}catch{c.set.status=400;return {ownerId:owner,code:'INVALID_DATE'};}
      const rows=await db.prepare('SELECT record_date AS date,revision,updated_at AS updatedAt FROM life_checkins WHERE owner_id=? AND record_date<? ORDER BY record_date DESC LIMIT 31').bind(owner,before).all();if(!rows.success)throw Error('Check-in history unavailable');const items=rows.results.slice(0,30);return {ownerId:owner,items,nextBefore:rows.results.length>30?(items[29] as {date:string}).date:null};
    },{query:t.Object({before:t.Optional(dateSchema)},{additionalProperties:false})})
    .get('/life/checkins/:date/revisions',async c=>{const owner=authorize(c);if(!owner)return 'Owner access is required';try{checkinDate(c.params.date);}catch{c.set.status=400;return {ownerId:owner,code:'INVALID_DATE'};}
      if(!allowBurst(`checkin-history:${owner}`,10)){c.set.status=429;return {ownerId:owner,code:'RATE_LIMIT'};}
      let v;try{v=await vault();}catch{c.set.status=503;return {ownerId:owner,code:'CHECKIN_KEY_UNAVAILABLE'};}
      const rows=await db.prepare('SELECT revision,sealed_json,updated_at FROM life_checkin_revisions WHERE owner_id=? AND record_date=? ORDER BY revision DESC LIMIT 10').bind(owner,c.params.date).all<{revision:number;sealed_json:string;updated_at:number}>();if(!rows.success)throw Error('Check-in revisions unavailable');
      const items=[];for(const r of rows.results)items.push({revision:r.revision,updatedAt:r.updated_at,record:await v.open(owner,c.params.date,r.revision,r.sealed_json)});return {ownerId:owner,date:c.params.date,items};
    },{params:t.Object({date:dateSchema})})
    .get('/life/checkins/:date',async c=>{const owner=authorize(c);if(!owner)return 'Owner access is required';try{checkinDate(c.params.date);}catch{c.set.status=400;return {ownerId:owner,code:'INVALID_DATE'};}
      let v;try{v=await vault();}catch{c.set.status=503;return {ownerId:owner,code:'CHECKIN_KEY_UNAVAILABLE'};}
      return {ownerId:owner,record:await readCheckin(db,v,owner,c.params.date)};
    },{params:t.Object({date:dateSchema})});
}
