import {useSiteAvatar} from './site-avatar';
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { signOut, signOutOthers } from '../utils/session';
import { Link, useLocation, useSearch } from "wouter";
import { useLoginModal } from "../hooks/useLoginModal";
import { ProfileContext } from "../state/profile";
import { AppearanceButton } from './appearance';
import { useSiteNavigation } from './site-navigation';
import '../styles/workspaces.css';


export function Header({ children }: { children?: React.ReactNode }) {
    const profile = useContext(ProfileContext);
    const { t } = useTranslation();
    const [location] = useLocation();
    const search = useSearch();
    const spaces = useSiteNavigation(location, search);
    const current = spaces.find(space => space.selected);
    const avatar=useSiteAvatar();
    const menu=useRef<HTMLDetailsElement>(null);
    const [revoking,setRevoking]=useState(false);
    const [result,setResult]=useState('');
    const revokeOthers=async()=>{
        if(revoking||!window.confirm('退出其他设备上的登录？本次登录将保留。离线设备已保存的本机内容无法远程清除。'))return;
        setRevoking(true);setResult('');
        const done=await signOutOthers();
        setRevoking(false);setResult(done?'其他登录已撤销。':'暂未确认撤销，请联网重试。');
    };
    const { LoginModal, setIsOpened } = useLoginModal();
    const close=()=>{if(menu.current)menu.current.open=false;};
    useEffect(()=>{
        const outside=(event:PointerEvent)=>{if(!menu.current?.contains(event.target as Node))close();};
        const escape=(event:KeyboardEvent)=>{
            if(event.key==='Escape'&&menu.current?.open){close();menu.current.querySelector('summary')?.focus();}
        };
        document.addEventListener('pointerdown',outside);
        document.addEventListener('keydown',escape);
        return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
    },[]);
    useEffect(close,[location,search]);
    return <header className="stellar-header">
        <Link href="/" className="stellar-brand" aria-label={t("home")}>
            <img src="/orbital-hammer.svg" alt="" width="48" height="48" />
            <span>{process.env.NAME}</span>
        </Link>
        <nav className="stellar-spaces" aria-label="网站空间">
            {spaces.map(space => <Link key={space.href} href={space.href} lang={space.title==='笔记'?'zh':'en'}
                aria-current={space.selected ? 'location' : undefined}>{space.title}</Link>)}
        </nav>
        {current && <nav className="stellar-sections" aria-label={current.title + ' 栏目'}>
            {current.sections.map(item => <Link key={item.title} href={item.href}
                aria-current={item.selected ? 'page' : undefined}>{item.title}</Link>)}
        </nav>}
        {children}
        <details ref={menu} className="stellar-menu" onBlur={e=>{
            if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))close();
        }}>
            <summary aria-label="账户与外观" title="账户与外观">
                <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
                    <path d="M10 2h4l.7 2.6 2 .9 2.5-1.2 2.3 3.6-2 2 .2 2.4 1.9 2-2 3.7-2.6-.8-2.1 1.4-.7 3.4H10l-.8-3.4-2.1-1.4-2.7.8-2-3.7 2-2 .1-2.4-2-2 2.3-3.6 2.5 1.2 2-.9Z"/>
                    <circle cx="12" cy="11.8" r="3.35"/>
                </svg>
            </summary>
            <div>
                <Link href="/" onClick={close}><img src={avatar} width="32" height="32" alt="网站头像"/>{process.env.NAME}</Link>
                <AppearanceButton label="外观与背景" />
                {profile ? <>
                    <LocalClock />
                    {profile.session?.canRevokeOthers&&<button type="button" disabled={revoking} onClick={()=>void revokeOthers()}>
                        {revoking?'正在撤销…':'退出其他设备'}
                    </button>}
                    {profile.session?.legacy&&<p className="text-sm w-44">重新登录后可管理其他设备。</p>}
                    {result&&<p role="status" className="text-sm w-44">{result}</p>}
                    <button type="button" onClick={()=>void signOut()}>
                        {profile.avatar&&<img width="24" height="24" src={profile.avatar} alt=""/>}退出登录
                    </button>
                </> : <button type="button" onClick={()=>{close();setIsOpened(true)}}>{t('github_login')}</button>}
            </div>
        </details>
        <LoginModal />
    </header>;
}


function LocalClock() {
    const [now, setNow] = useState(new Date());
    useEffect(() => {
        let timer = 0;
        const schedule = () => { const delay = 60000 - (Date.now() % 60000) + 50; timer = window.setTimeout(() => { setNow(new Date()); schedule(); }, delay); };
        const refresh = () => { if (document.visibilityState === 'visible') setNow(new Date()); };
        schedule(); document.addEventListener('visibilitychange', refresh);
        return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
    }, []);
    const date = now.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
    const time = now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    return <time className="header-clock" dateTime={now.toISOString()}><span className="header-date">{date}</span><span className="header-time">{time}</span></time>;
}
