import {useSiteAvatar} from './site-avatar';
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { removeCookie } from "typescript-cookie";
import { Link, useLocation } from "wouter";
import { useLoginModal } from "../hooks/useLoginModal";
import { ProfileContext } from "../state/profile";
import { AppearanceButton } from './appearance';
import { mayAccessLife } from '../features/life/model';
import '../styles/workspaces.css';


export function Header({ children }: { children?: React.ReactNode }) {
    const profile = useContext(ProfileContext);
    const { t } = useTranslation();
    const [location] = useLocation();
    const section=location.split('/')[2];
    const avatar=useSiteAvatar();
    const menu=useRef<HTMLDetailsElement>(null);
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
    useEffect(close,[location]);
    return <header className="stellar-header">
        <Link href="/" className="stellar-brand" aria-label={t("home")}>
            <img src="/orbital-hammer.svg" alt="" width="48" height="48" />
            <span>{process.env.NAME}</span>
        </Link>
        <nav aria-label="页面栏目">
            <NavItem href="/life/todos" title="待办" selected={location.startsWith('/life/')&&section==='todos'}/>
            <NavItem href="/blog/articles" title="文章" selected={location.startsWith('/blog/')&&!location.startsWith('/blog/notes')}/>
            <NavItem href="/life/habits" title="习惯" selected={location.startsWith('/life/')&&section==='habits'}/>
        </nav>
        <details ref={menu} className="stellar-menu" onBlur={e=>{
            if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))close();
        }}>
            <summary aria-label="更多栏目与账号" title="更多栏目与账号">
                <svg aria-hidden="true" width="22" height="22" viewBox="0 0 22 22" fill="currentColor">
                    <circle cx="4" cy="11" r="1.5"/><circle cx="11" cy="11" r="1.5"/><circle cx="18" cy="11" r="1.5"/>
                </svg>
            </summary>
            <div>
                <Link href="/" onClick={close}><img src={avatar} width="32" height="32" alt="网站头像"/>{process.env.NAME}</Link>
                {profile?.canWrite&&<Link href="/blog/notes" onClick={close}>笔记</Link>}
                <Link href="/life/calendar" onClick={close}>日历</Link>
                <Link href="/life/rss" onClick={close}>RSS</Link>
                {mayAccessLife(profile?.role)&&<>
                    <Link href="/life/plans" onClick={close}>周期计划</Link>
                    <Link href="/life/data" onClick={close}>数据与备份</Link>
                </>}
                <AppearanceButton label="外观与背景" />
                {profile ? <>
                    <LocalClock />
                    <button type="button" onClick={()=>{removeCookie('token');localStorage.removeItem('shjdshy-life-profile');window.location.reload();}}>
                        {profile.avatar&&<img width="24" height="24" src={profile.avatar} alt=""/>}退出登录
                    </button>
                </> : <button type="button" onClick={()=>{close();setIsOpened(true)}}>{t('github_login')}</button>}
            </div>
        </details>
        {children}
        <LoginModal />
    </header>;
}

function NavItem({ title, selected, href, when = true, mobile = true }: { title: string; selected: boolean; href: string; when?: boolean; mobile?: boolean }) {
    return when ? <Link href={href} aria-current={selected ? "page" : undefined} className={`site-nav-link${mobile ? '' : ' mobile-secondary'}`}>{title}</Link> : null;
}

export function SpaceSwitch({ onClick }: { onClick?: () => void }) {
    const [location] = useLocation();
    return <nav className="space-switch" aria-label="网站空间">
        <Link href="/" aria-label="首页"><img className="rss-emblem" width="24" height="24" src="/orbital-hammer.svg" alt=""/></Link>
        <Link href="/blog/articles" aria-current={location.startsWith('/blog') ? 'page' : undefined} onClick={onClick}>Blog</Link>
        <Link href="/life/todos" aria-current={location.startsWith('/life') ? 'page' : undefined} onClick={onClick}>Life</Link>
    </nav>;
}

function NavBar() {
    const profile = useContext(ProfileContext);
    const [location] = useLocation();
    const isBlog = location.startsWith('/blog');
    const isLife = location.startsWith('/life');
    const inNotes=/^\/blog\/(?:notes|drafts|writing|diary|memos)(?:\/|$)/.test(location);
    const section=location.split('/')[2]||'todos';
    return (
        <>
            {!isBlog && !isLife && <NavItem title="首页" selected={location === "/"} href="/" />}
            {isBlog && <>
                <NavItem title="文章" selected={!inNotes} href="/blog/articles" />
                <NavItem when={profile?.canWrite === true} title="笔记" selected={inNotes} href="/blog/notes" />
            </>}
            {isLife && <>
                <NavItem title="待办" selected={section==='todos'} href="/life/todos" />
                <NavItem title="习惯" selected={section==='habits'} href="/life/habits" />
                <NavItem title="日历" selected={['calendar','plans','reports','focus-history','check-in','year'].includes(section)} href="/life/calendar" />
                <NavItem title="RSS" selected={section==='rss'} href="/life/rss" />
            </>}
        </>
    )
}

/** RSS has its own desktop shell; phones still need the same four Life links. */
export function MobileLifeNav(){
    return <nav className="mobile-life-nav" aria-label="页面栏目"><NavBar /></nav>;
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
