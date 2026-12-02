import {SignJWT} from 'jose';
import {it,expect,vi} from 'vitest';
import {authenticate} from './authentication';
import {githubSubject} from './github-subject';
it('keeps identities request-local, requires expiry and the existing HS256 algorithm',async()=>{
  const key=new TextEncoder().encode('test-only-authentication-secret');
  const token=async(id:number,alg='HS256',expiry=true)=>{let jwt=new SignJWT({id}).setProtectedHeader({alg});if(expiry)jwt=jwt.setExpirationTime('1h');return jwt.sign(key);};
  const db={query:{users:{findFirst:vi.fn(async()=>({id:1,username:'test',permission:1}))}}} as any;
  const env={JWT_SECRET:new TextDecoder().decode(key)} as any;
  const request=new Request('https://api.invalid',{headers:{authorization:'Bearer '+await token(1)}});
  expect((await authenticate(request,db,env)).uid).toBe(1);await authenticate(request,db,env);
  expect(db.query.users.findFirst).toHaveBeenCalledTimes(1);
  expect((await authenticate(new Request('https://api.invalid'),db,env)).uid).toBeUndefined();
  for(const value of [await token(1,'HS512'),await token(1,'HS256',false),'invalid']) {
    expect((await authenticate(new Request('https://api.invalid',{headers:{authorization:'Bearer '+value}}),db,env)).uid).toBeUndefined();
  }
});

it('binds new tokens to the current account while retaining request-local verification and live permissions',async()=>{
  const key=new TextEncoder().encode('fixture-stable-account-signing-secret');
  const subject=await githubSubject(7,'42');
  const token=await new SignJWT({id:7,sub:subject}).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(key);
  let user={id:7,openid:'42.0',username:'before',permission:1,accessExpiresAt:null as Date|null};
  const findFirst=vi.fn(async()=>user);
  const db={query:{users:{findFirst}}} as any;
  const env={JWT_SECRET:new TextDecoder().decode(key)} as any;
  const request=()=>new Request('https://api.invalid',{headers:{authorization:'Bearer '+token}});
  const sameRequest=request();
  expect(await authenticate(sameRequest,db,env)).toMatchObject({uid:7,role:'owner',admin:true,lifeAccess:true});
  await authenticate(sameRequest,db,env);expect(findFirst).toHaveBeenCalledTimes(1);
  user={...user,openid:'42',username:'renamed',permission:2};
  expect(await authenticate(request(),db,env)).toMatchObject({uid:7,username:'renamed',role:'trusted',admin:false,lifeAccess:true});
  user={...user,accessExpiresAt:new Date(Date.now()-1000)};
  expect(await authenticate(request(),db,env)).toMatchObject({uid:7,role:'member',writer:false,lifeAccess:false});
  for(const openid of ['43','guest:fixture','merged:42','42\n']){
    user={...user,openid};expect(await authenticate(request(),db,env)).toEqual({});
  }
});

it('never downgrades an invalid subject into the compatible legacy identity path',async()=>{
  const key=new TextEncoder().encode('fixture-invalid-subject-signing-secret');
  const db={query:{users:{findFirst:vi.fn(async()=>({id:7,openid:'42',username:'fixture',permission:1}))}}} as any;
  const env={JWT_SECRET:new TextDecoder().decode(key)} as any;
  const check=async(payload:Record<string,unknown>)=>{
    const token=await new SignJWT(payload).setProtectedHeader({alg:'HS256'}).setExpirationTime('1h').sign(key);
    return authenticate(new Request('https://api.invalid',{headers:{authorization:'Bearer '+token}}),db,env);
  };
  for(const sub of [null,'',42,false,{},[], 'not-a-subject','0'.repeat(64),await githubSubject(8,'42'),await githubSubject(7,'43')]){
    expect(await check({id:7,sub})).toEqual({});
  }
  expect(await check({id:7})).toMatchObject({uid:7,role:'owner'});
});
