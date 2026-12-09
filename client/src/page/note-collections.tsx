import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { notesError, notesFetch } from './notes-api';

export const collectionPrefix='组：';
export const followupTag=(id:string)=>'后日谈关联-'+id;
export const collections = {
    阅读:'## 书名与作者\n\n## 想记住的段落（页码）\n\n## 它让我想到什么\n\n## 我想带走的理解\n',
    观影:'## 作品与创作者\n\n## 想记住的场景（时间点）\n\n## 它让我想到什么\n\n## 我想带走的理解\n',
    后日谈:'## 我还记得什么\n\n## 我的理解发生了什么变化\n\n## 想关联的作品或记录\n',
    特供备忘录:'## 专题\n\n## 材料与已验证事实\n\n## 待验证的问题\n\n## 下一步\n',
} as const;
export function collectionName(value:string|null) {
    const name=value?.trim();
    return name&&name.length<=48&&!/[#,，\r\n]/.test(name)?name:undefined;
}

type Scope='blog'|'diary'|'memo';
async function tagCall<T>(token:string, path:string, data?:Record<string,unknown>) {
    return await (await notesFetch(token,'/tag/options'+path,data?{method:'POST',body:JSON.stringify(data)}:undefined)).json() as T;
}
export function WorkspaceCollections({token,scope,route,selected,onChange}:
    {token:string;scope:Scope;route:string;selected?:string;onChange:()=>void}) {
    const [options,setOptions]=useState<string[]>([]);
    const [open,setOpen]=useState(false);
    const [busy,setBusy]=useState(false);
    const [message,setMessage]=useState('');
    const [refresh,setRefresh]=useState(0);
    useEffect(()=>{
        let active=true;
        void tagCall<{name:string}[]>(token,'?scope='+scope).then(data=>{if(active)setOptions(data.map(row=>row.name));})
            .catch(error=>{if(active)setMessage(notesError(error));});
        return ()=>{active=false;};
    },[token,scope,refresh]);
    const legacyGroups=new Set(['后日谈','特供备忘录']);
    const groupNames=[...new Set([...(scope==='memo'?['阅读','观影']:[]),...options.filter(name=>name.startsWith(collectionPrefix))
        .map(name=>name.slice(collectionPrefix.length)).filter(name=>name!=='周期计划')])];
    const groupLink=(name:string)=><Link key={name} href={(scope==='memo'?'/blog/notes/memo':route)+'?'+new URLSearchParams({collection:name})}
        aria-current={name===selected?'page':undefined}>{name}</Link>;
    const pick=async (from:string,rename:boolean)=>{
        if(busy)return;
        const isGroup=from.startsWith(collectionPrefix);
        const entered=rename?window.prompt('改为',isGroup?from.slice(collectionPrefix.length):from)?.trim():undefined;
        if(rename&&!entered)return;
        if(entered&&(isGroup?!collectionName(entered):entered.length>64||/[#,，\r\n]/.test(entered))) {setMessage('请输入有效名称。');return;}
        const to=entered?(isGroup?collectionPrefix+entered:entered):undefined;
        if(to===from||to===collectionPrefix+'周期计划')return;
        setBusy(true);
        try {
            const {count}=await tagCall<{count:number}>(token,'/usage?'+new URLSearchParams({scope,name:from}));
            const description=isGroup?'分组':'标签';
            if(!window.confirm(`${rename?'重命名':'删除'}此${description}？涉及 ${count} 条记录，正文会保留。`))return;
            await tagCall(token,'/change',{scope,from,to,count});
            setMessage(rename?'已修改。':'已移除。');setRefresh(value=>value+1);onChange();
        } catch(error) {setMessage(notesError(error));}
        finally {setBusy(false);}
    };
    const add=async (group:boolean)=>{
        const name=window.prompt(group?'新分组名称':'新标签名称')?.trim()??'';
        if(!name)return;
        if(name==='周期计划' || (group?!collectionName(name):name.length>64||/[#,，\r\n]/.test(name))) {setMessage('请输入有效名称。');return;}
        setBusy(true);
        try {await tagCall(token,'',{scope,name:group?collectionPrefix+name:name});setMessage('已保存。');setRefresh(value=>value+1);onChange();}
        catch(error){setMessage(notesError(error));}
        finally {setBusy(false);}
    };
    return <>
        {scope!=='diary'&&groupNames.filter(name=>!legacyGroups.has(name)||name===selected).map(groupLink)}
        {scope==='memo'&&groupNames.some(name=>legacyGroups.has(name)&&name!==selected)&&<details>
            <summary>历史分组</summary>{groupNames.filter(name=>legacyGroups.has(name)&&name!==selected).map(groupLink)}
        </details>}
        <details onToggle={event=>setOpen(event.currentTarget.open)}>
            <summary>{scope!=='diary'?'管理分组与标签':'管理标签'}</summary>
            {open&&<fieldset disabled={busy} className="notes-collection-admin">
                <button type="button" onClick={()=>void add(false)}>新增标签</button>
                {scope!=='diary'&&<button type="button" onClick={()=>void add(true)}>新增分组</button>}
                {options.filter(name=>name!==collectionPrefix+'周期计划'&&!name.startsWith('后日谈关联-')).map(name=><div key={name}>
                    <strong>{name}</strong><button type="button" onClick={()=>void pick(name,true)}>改名</button>
                    <button type="button" onClick={()=>void pick(name,false)}>删除</button>
                </div>)}
            </fieldset>}
            {message&&<p role="status">{message}</p>}
        </details>
    </>;
}
