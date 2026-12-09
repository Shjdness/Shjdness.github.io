import {useEffect,useState} from 'react';
import {getCookie} from 'typescript-cookie';
import {Link,useLocation,useSearch} from 'wouter';
import {LifeLayout} from './layout';
import {lifeApi,shanghaiDay,type PomodoroSession} from './model';

const pageSize=40;
const stamp=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
export function FocusHistory() {
    const [_,navigate]=useLocation();
    const value=new URLSearchParams(useSearch()).get('month')??'';
    const month=/^\d{4}-(0[1-9]|1[0-2])$/.test(value)?value:shanghaiDay().slice(0,7);
    return <LifeLayout section="focus-history" title="专注历史">
        <div className="workspace-filters"><label>月份 <input type="month" value={month} onChange={event=>{
            if(event.target.value)navigate('/life/focus-history?'+new URLSearchParams({month:event.target.value}));
        }}/></label><Link href="/life/pomodoro">打开番茄钟</Link></div>
        <Sessions key={month} month={month} />
    </LifeLayout>;
}
function Sessions({month}:{month:string}) {
    const [rows,setRows]=useState<PomodoroSession[]>();
    const [next,setNext]=useState<string>();
    const [before,setBefore]=useState<string>();
    const [failed,setFailed]=useState(false);
    const [retry,setRetry]=useState(0);
    useEffect(()=>{
        const controller=new AbortController(),token=getCookie('token');
        const query=new URLSearchParams({month,limit:String(pageSize+1)});
        if(before)query.set('before',before);
        setFailed(false);
        void lifeApi<PomodoroSession[]>('/pomodoro/sessions?'+query,{signal:controller.signal}).then(data=>{
            if(controller.signal.aborted||getCookie('token')!==token)return;
            if(!Array.isArray(data))throw new Error('Invalid focus history');
            const items=data.slice(0,pageSize),last=items.at(-1);
            setRows(previous=>before&&previous?[...previous,...items]:items);
            setNext(data.length>pageSize&&last?`${new Date(last.startedAt).getTime()}:${last.id}`:undefined);
        }).catch(()=>{if(!controller.signal.aborted&&getCookie('token')===token)setFailed(true);});
        return ()=>controller.abort();
    },[before,month,retry]);
    return <section className="life-focus-history" aria-label="已保存的专注时段">
        {!rows&&!failed&&<p role="status">正在读取专注记录…</p>}
        {rows?.length===0&&<p>这个月暂无专注记录。</p>}
        {!!rows?.length&&<ul>{rows.map(row=><li key={row.id}>
            <time dateTime={new Date(row.startedAt).toISOString()}>{stamp.format(new Date(row.startedAt))}</time>
            <strong>{row.taskName||'专注'}</strong>
            <span>{row.focusMinutes} 分钟{row.completedEarly?' · 提前结束':''}</span>
        </li>)}</ul>}
        {failed?<p role="alert">暂时无法读取专注记录。 <button type="button" onClick={()=>setRetry(value=>value+1)}>重试</button></p>:
            next&&<button type="button" disabled={before===next} onClick={()=>setBefore(next)}>{before===next?'正在读取…':'加载更多'}</button>}
    </section>;
}
