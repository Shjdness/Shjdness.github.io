import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {endpoint} from '../main';
import {headersWithAuth} from '../utils/auth';
import {ProfileContext} from '../state/profile';

const fallback=process.env.AVATAR && !['/avatar.jpg','https://shjdness.github.io/avatar.jpg'].includes(process.env.AVATAR)
    ? process.env.AVATAR : '/avatar-thumb.jpg';
const source=()=>endpoint+'/site-avatar';
const SiteAvatar=createContext<{image:string|null;update:(next:string|null)=>void}>({image:null,update:()=>{}});
export const useSiteAvatar=()=>useContext(SiteAvatar).image||fallback;

export function SiteAvatarProvider({children}:{children:ReactNode}){
    const [image,setImage]=useState<string|null>(null);
    const revision=useRef(0);
    useEffect(()=>{
        const controller=new AbortController();
        const initial=revision.current;
        fetch(source(),{cache:'no-store',signal:controller.signal}).then(r=>r.ok?r.json():null).then(data=>{
            if(!controller.signal.aborted&&revision.current===initial&&typeof data?.image==='string'&&data.image.startsWith('data:image/jpeg;base64,'))setImage(data.image);
        }).catch(()=>{});
        return ()=>controller.abort();
    },[]);
    return <SiteAvatar.Provider value={{image,update:next=>{revision.current++;setImage(next)}}}>{children}</SiteAvatar.Provider>;
}

async function square(file:File){
    if(!['image/jpeg','image/png','image/webp'].includes(file.type)||!file.size||file.size>5*1024*1024)throw Error();
    const bitmap=await createImageBitmap(file);
    try{
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=384;
        const ctx=canvas.getContext('2d')!;
        ctx.fillStyle='#fff';ctx.fillRect(0,0,384,384);
        const size=Math.min(bitmap.width,bitmap.height);
        ctx.drawImage(bitmap,(bitmap.width-size)/2,(bitmap.height-size)/2,size,size,0,0,384,384);
        for(const quality of [.91,.8,.68,.5]){
            const result=canvas.toDataURL('image/jpeg',quality);
            if(result.startsWith('data:image/jpeg;base64,')&&result.length<=131095)return result;
        }
        throw Error();
    }finally{bitmap.close()}
}

export function AvatarSettings(){
    const profile=useContext(ProfileContext);
    const {image,update}=useContext(SiteAvatar);
    const picker=useRef<HTMLInputElement>(null);
    const [draft,setDraft]=useState<string|null>(),[busy,setBusy]=useState(false),[message,notify]=useState('');
    if(profile?.role!=='owner')return null;
    const select=async(file:File)=>{
        setBusy(true);notify('');
        try{setDraft(await square(file))}
        catch{setDraft(undefined);notify('请选择 5 MB 以内的 JPG、PNG 或 WebP 图片。')}
        finally{setBusy(false)}
    };
    const save=async()=>{
        if(busy||draft===undefined)return;
        setBusy(true);notify('');
        try{
            const r=await fetch(source(),{method:'POST',headers:{...headersWithAuth(),'Content-Type':'application/json'},body:JSON.stringify({image:draft}),signal:AbortSignal.timeout(15000)});
            if(!r.ok||!(await r.json()).saved)throw Error();
            update(draft);setDraft(undefined);notify('网站头像已更新');
        }catch{notify('未确认保存结果，请刷新核对或重试。')}
        finally{setBusy(false)}
    };
    return <section className="appearance-section" aria-label="网站头像">
        <h3>网站头像</h3>
        <div className="avatar-controls">
            <img width="56" height="56" alt="网站头像预览" src={(draft===undefined?image:draft)||fallback}/>
            <input hidden type="file" accept="image/jpeg,image/png,image/webp" ref={picker} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void select(f)}}/>
            <button type="button" disabled={busy} onClick={()=>picker.current?.click()}>更换头像</button>
            {image&&draft===undefined&&<button type="button" disabled={busy} onClick={()=>{setDraft(null);notify('')}}>恢复默认</button>}
            {draft!==undefined&&<><button type="button" disabled={busy} onClick={()=>void save()}>保存并公开</button><button type="button" disabled={busy} onClick={()=>setDraft(undefined)}>取消</button></>}
        </div>
        {message&&<p role="status">{message}</p>}
    </section>;
}
