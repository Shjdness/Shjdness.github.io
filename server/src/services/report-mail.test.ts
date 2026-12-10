import 'reflect-metadata';
import {drizzle} from 'drizzle-orm/d1';
import {SignJWT} from 'jose';
import {expect,it} from 'vitest';
import * as schema from '../db/schema';
import {runRequestContext} from '../utils/di';
import {mailFixture} from '../utils/report-mail-fixture';
import {reportMailArchiveConfiguration,reportMailReceiverConfiguration} from '../utils/report-mail-config';
import {ReportMailService} from './report-mail';

const vaultKey=btoa(String.fromCharCode(...Array.from({length:32},(_,i)=>i+1)));
const sender={REPORT_MAIL_VAULT_KEY:vaultKey,REPORT_MAIL_ENABLED:'true',REPORT_MAIL_PROVIDER:'resend',REPORT_MAIL_PROVIDER_ID:'fixture-v1',REPORT_MAIL_API_KEY:'fixture-provider-secret-only',REPORT_MAIL_FROM:'sender@example.invalid',REPORT_MAIL_WEBHOOK_SECRET:'whsec_'+btoa('fixture-webhook-key-never-real')};
async function fixture(){
  const f=await mailFixture(),db=drizzle(f.raw,{schema});
  const env={DB:f.raw,JWT_SECRET:'fixture-owner-signing-key-with-32-characters',RIN_GITHUB_CLIENT_ID:'fixture',RIN_GITHUB_CLIENT_SECRET:'fixture'} as any;
  const service=runRequestContext(env,db,()=>ReportMailService());
  const request=async(id:number|undefined,path='',body?:unknown)=>{
    const headers:Record<string,string>={};
    if(id)headers.Authorization='Bearer '+await new SignJWT({id}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(new TextEncoder().encode(env.JWT_SECRET));
    if(body!==undefined)headers['Content-Type']='application/json';
    return runRequestContext(env,db,()=>service.handle(new Request('http://localhost/life/reports/mail'+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)})));
  };return {...f,env,request};
}

it('only configures historical mail reads and independent callback authentication',async()=>{
  const f=await fixture();try{
    const configured={...f.env,...sender};
    expect((await reportMailArchiveConfiguration(configured)).vault).toBeTruthy();
    expect((await reportMailArchiveConfiguration({...configured,REPORT_MAIL_VAULT_KEY:f.env.JWT_SECRET})).vault).toBeNull();
    expect(reportMailReceiverConfiguration({...configured,REPORT_MAIL_ENABLED:'false'})?.kind).toBe('resend');
    expect(reportMailReceiverConfiguration({...configured,REPORT_MAIL_WEBHOOK_SECRET:''})).toBeNull();
    expect(reportMailReceiverConfiguration({...configured,REPORT_MAIL_PROVIDER:'qq-smtp'})).toBeNull();
  }finally{f.sqlite.close();}
});

it('protects all mail routes, isolates owner reads and excludes private bindings/bodies from responses',async()=>{
  const f=await fixture();try{
    Object.assign(f.env,sender);await f.configure();
    const before=f.sqlite.prepare('SELECT total_changes() AS n').get().n;
    for(const owner of [undefined,3])for(const path of ['','/deliveries']){const response=await f.request(owner,path);expect(response.status).toBe(403);expect(response.headers.get('cache-control')).toContain('no-store');}
    expect(f.sqlite.prepare('SELECT total_changes() AS n').get().n).toBe(before);
    const own=await (await f.request(1)).text();expect(own).toContain('f***@example.invalid');expect(own).not.toContain('fixture@example.invalid');
    for(const secret of [f.env.JWT_SECRET,...Object.values(sender).filter(v=>v.includes('secret')||v===vaultKey)])expect(own).not.toContain(secret);
    expect(await (await f.request(2)).json()).toMatchObject({ownerId:2,maskedRecipient:null,verified:false,enabled:false});
    expect(await (await f.request(2,'/deliveries')).json()).toMatchObject({ownerId:2,items:[]});
    expect(await (await f.request(1)).json()).toMatchObject({deliveryConfigured:false,enabled:false});
    delete f.env.REPORT_MAIL_VAULT_KEY;
    expect(await (await f.request(1)).json()).toMatchObject({deliveryConfigured:false,storageConfigured:false,maskedRecipient:null});
  }finally{f.sqlite.close();}
});
