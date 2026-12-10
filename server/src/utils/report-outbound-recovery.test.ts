import 'reflect-metadata';
import {drizzle} from 'drizzle-orm/d1';
import {SignJWT} from 'jose';
import {expect,it} from 'vitest';
import * as schema from '../db/schema';
import {mailFixture,now,seconds} from './report-mail-fixture';
import {setReportAIConsent} from './report-ai-consent';
import {runReportSchedule} from './report-jobs';
import {LifeBackupService} from '../services/life-backup';
import {runRequestContext} from './di';
import {validateBackup,encryptBackup,decryptBackup} from '../../../client/src/features/life/backup-format';

it('exports the real owner-scoped v2-v4 HTTP snapshots without operational proofs/consent/ledgers and preserves encrypted readability',async()=>{
  const f=await mailFixture();try{
    await f.configure();const tokenProof=await f.issueFixture();
    await setReportAIConsent({db:f.raw,ownerId:1,enabled:true,allowNumericAnalysis:true,baseRevision:1,now:new Date(now.getTime()-1000)});
    await runReportSchedule(f.raw,now);
    f.sqlite.prepare('UPDATE life_report_mail_contacts SET verified_at=?,enabled_at=?').run(seconds-10,seconds-10);f.sqlite.exec('UPDATE life_report_preferences SET email_enabled=1');
    f.sqlite.exec("INSERT INTO life_report_ai_budget(month,reserved_fen) VALUES('2026-11',995);INSERT INTO life_report_ai_reservations(request_key,month,reserved_fen) VALUES('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','2026-11',5)");
    const contact=f.sqlite.prepare('SELECT email_sealed FROM life_report_mail_contacts').get();
    const db=drizzle(f.raw,{schema}),env={DB:f.raw,JWT_SECRET:'synthetic-backup-jwt-32-characters-only',RIN_GITHUB_CLIENT_ID:'fixture',RIN_GITHUB_CLIENT_SECRET:'fixture'} as any;
    const jwt=await new SignJWT({id:1}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(env.JWT_SECRET));
    const service=runRequestContext(env,db,()=>LifeBackupService());
    const denied=await runRequestContext(env,db,()=>service.handle(new Request('https://api.example.invalid/life/backup?version=4')));
    expect(denied.status).toBe(403);expect(denied.headers.get('cache-control')).toContain('no-store');expect(denied.headers.get('vary')).toContain('Authorization');
    for(const version of [2,3,4]){
      const response=await runRequestContext(env,db,()=>service.handle(new Request('https://api.example.invalid/life/backup'+(version===2?'':'?version='+version),{headers:{Authorization:'Bearer '+jwt}})));
      expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toContain('no-store');
      const text=await response.text(),value=JSON.parse(text);expect(value.version).toBe(version);expect(Object.keys(value.data)).toHaveLength(version===2?15:version===3?17:18);
      for(const forbidden of [tokenProof,contact.email_sealed,'fixture@example.invalid','life_report_ai_consent','life_report_mail_deliveries','life_report_ai_reservations',env.JWT_SECRET])expect(text).not.toContain(forbidden);
      expect((await validateBackup(value,1)).version).toBe(version);
      if(version===4){const encrypted=await encryptBackup(value,'isolated-outbound-backup-passphrase');expect((await decryptBackup(encrypted,'isolated-outbound-backup-passphrase',1)).data.lifeReports).toHaveLength(2);}
    }
    expect(f.sqlite.prepare('SELECT reserved_fen FROM life_report_ai_budget').get().reserved_fen).toBe(995);
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM life_report_ai_reservations').get().n).toBe(1);
  }finally{f.sqlite.close();}
});
