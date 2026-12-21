import {SiteAvatarProvider} from './components/site-avatar'
import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Helmet } from 'react-helmet'
import { getCookie, removeCookie } from 'typescript-cookie'
import { DefaultParams, PathPattern, Redirect, Route, Switch, useLocation, useSearch } from 'wouter'
import Footer from './components/footer'
import { Header } from './components/header'
import { AppearanceShell } from './components/appearance'
import { Padding } from './components/padding'
import useTableOfContents from './hooks/useTableOfContents.tsx'
import { client } from './main'
import { CallbackPage } from './page/callback'
import { TOCHeader } from './components/toc-header'
import { FeedsPage } from './page/feeds'
import { ClientConfigContext, ConfigWrapper, defaultClientConfig } from './state/config.tsx'
import { Profile, ProfileContext } from './state/profile'
import { headersWithAuth } from './utils/auth'
import { Tips, TipsPage } from './components/tips.tsx'
import { useTranslation } from 'react-i18next'
import { HomePage } from './page/home.tsx'
import { articleSince,type ArticleView } from './page/blog-library'
import { accountIdFromToken } from './data/local-first'

const FeedPage = lazy(() => import('./page/feed').then(module => ({ default: module.FeedPage })))
const NotesPage = lazy(() => import('./page/notes').then(module => ({ default: module.NotesPage })))
const PrivateLifePage = lazy(() => import('./page/life.tsx').then(module => ({ default: module.PrivateLifePage })))

const ReminderHost=lazy(()=>import('./features/life/reminder-host'));
const LIFE_PROFILE_CACHE = 'shjdshy-life-profile';
const cachedProfile = () => {
  const accountId = accountIdFromToken(getCookie('token'));
  if (!accountId) return undefined;
  try {
    const cached = JSON.parse(localStorage.getItem(LIFE_PROFILE_CACHE) || 'null') as Profile | undefined;
    return cached?.id === accountId ? cached : undefined;
  } catch { return undefined; }
};

function App() {
  const ref = useRef(false)
  const { t } = useTranslation()
  const [location] = useLocation()
  const [profile, setProfile] = useState<Profile | undefined>(cachedProfile)
  const [config, setConfig] = useState<ConfigWrapper>(new ConfigWrapper({}, new Map()))
  useEffect(() => {
    if (ref.current) return
    const token = getCookie('token');
    if (token) {
      client.user.profile.get({
        headers: headersWithAuth()
      }).then(({ data, error }) => {
        if (getCookie('token') !== token) return;
        if (data && typeof data !== 'string') {
          const nextProfile: Profile = {
            id: data.id,
            avatar: data.avatar || '',
            permission: data.permission,
            canWrite: data.canWrite,
            role: data.role === 'owner' || data.role === 'trusted' ? data.role : 'member',
            name: data.username
          };
          if (nextProfile.id !== accountIdFromToken(token)) return;
          setProfile(nextProfile)
          localStorage.setItem(LIFE_PROFILE_CACHE, JSON.stringify(nextProfile))
        } else if (Number(error?.status) === 401 || Number(error?.status) === 403) {
          removeCookie('token')
          localStorage.removeItem(LIFE_PROFILE_CACHE)
          setProfile(undefined)
        }
      })
    }
    const config = sessionStorage.getItem('config')
    if (config) {
      const configObj = JSON.parse(config)
      const configWrapper = new ConfigWrapper(configObj, defaultClientConfig)
      setConfig(configWrapper)
    } else {
      client.config({ type: "client" }).get().then(({ data }) => {
        if (data && typeof data !== 'string') {
          sessionStorage.setItem('config', JSON.stringify(data))
          const config = new ConfigWrapper(data, defaultClientConfig)
          setConfig(config)
        }
      })
    }
    ref.current = true
  }, [])
  const favicon = useMemo(() => config.get<string>("favicon"), [config])
  return (
    <ProfileContext.Provider value={profile}><SiteAvatarProvider>
    <AppearanceShell area={location === '/' ? 'home' : 'inner'}
      className={location === '/' ? 'site-shell--home' : location.startsWith('/life') ? 'site-shell--life' : 'site-shell--blog'}>
      <ClientConfigContext.Provider value={config}>
          <Fragment key={profile?.id??"anonymous"}>
            {profile&&profile.role!=='member'&&<Suspense fallback={null}><ReminderHost owner={profile.id}/></Suspense>}
            <Helmet>
              {favicon &&
                <link rel="icon" href={favicon} />}
            </Helmet>
            <Suspense fallback={<div className="route-loading" role="status">正在打开…</div>}>
            <Switch>
            <Route path="/"><HomePage /></Route>

            <Route path="/blog"><ArticleRedirect view="latest" /></Route>
            <RouteMe path="/blog/articles"><FeedsPage /></RouteMe>
            <Route path="/blog/drafts"><LegacyNotesRoute articles status="unpublished" /></Route>
            <Route path="/blog/timeline"><ArticleRedirect view="archive" /></Route>
            <Route path="/blog/diary"><Redirect to={/^#diary-[1-9]\d{0,14}$/.test(window.location.hash) ? '/blog/notes/diary?id=' + window.location.hash.slice(7) : '/blog/notes/diary'} /></Route>
            <Route path="/blog/memos"><Redirect to="/blog/notes/memo" /></Route>
            <RouteMe path="/blog/notes"><NotesPage /></RouteMe>
            <RouteMe path="/blog/notes/diary"><NotesPage view="diary" /></RouteMe>
            <RouteMe path="/blog/notes/memo"><NotesPage view="memo" /></RouteMe>
            <RouteMe path="/blog/notes/articles"><NotesPage view="articles" /></RouteMe>
            <Route path="/blog/notes/draft"><LegacyNotesRoute /></Route>
            <Route path="/blog/notes/article-drafts"><LegacyNotesRoute articles status="unpublished" /></Route>
            <Route path="/blog/notes/published"><LegacyNotesRoute articles status="published" /></Route>
            <Route path="/blog/gallery"><ArticleRedirect view="gallery" /></Route>
            <Route path="/blog/tag/:name">{({name})=><ArticleRedirect view="archive" tag={name} />}</Route>
            <Route path="/blog/writing"><Redirect to="/blog/notes/articles?id=new" /></Route>
            <Route path="/blog/writing/:id">{({id}) => <Redirect to={/^[1-9][0-9]{0,14}$/.test(id) ? '/blog/notes/articles?id='+id : '/blog/notes/articles'} />}</Route>
            <RouteWithIndex path="/blog/feed/:id">
              {(params, TOC, clean) => <FeedPage id={params.id || ""} TOC={TOC} clean={clean} />}
            </RouteWithIndex>
            <RouteWithIndex path="/blog/:alias">
              {(params, TOC, clean) => <FeedPage id={params.alias || ""} TOC={TOC} clean={clean} />}
            </RouteWithIndex>

            <Route path="/timeline"><ArticleRedirect view="archive" /></Route>
            <Route path="/hashtags"><ArticleRedirect view="archive" /></Route>

            <Route path="/gallery"><ArticleRedirect view="gallery" /></Route>

            <Route path="/hashtag/:name">{({name})=><ArticleRedirect view="archive" tag={name} />}</Route>
            <Route path="/writing"><Redirect to="/blog/writing" /></Route>
            <Route path="/writing/:id">{params => <Redirect to={`/blog/writing/${params.id || ''}`} />}</Route>

            <Route path="/appearance"><Redirect to="/life" /></Route>

            <Route path="/life"><Redirect to="/life/todos" /></Route>

            <RouteMe path="/life/habits" paddingClassName='mx-4'><PrivateLifePage section="habits" /></RouteMe>
            <RouteMe path="/life/todos" paddingClassName='mx-4'><PrivateLifePage section="todos" /></RouteMe>
            <RouteMe path="/life/reports" paddingClassName='mx-4'><PrivateLifePage section="reports" /></RouteMe>
            <RouteMe path="/life/plans" paddingClassName='mx-4'><PrivateLifePage section="plans" /></RouteMe>
            <RouteMe path="/life/check-in" paddingClassName='mx-4'><PrivateLifePage section="check-in" /></RouteMe>
            <RouteMe path="/life/calendar" paddingClassName='mx-4'><PrivateLifePage section="calendar" /></RouteMe>
            <Route path="/life/year"><LegacyLifeCalendar /></Route>
            <Route path="/life/focus-history"><LegacyLifeCalendar /></Route>
            <RouteMe path="/life/data" paddingClassName='mx-4'><PrivateLifePage section="data" /></RouteMe>
            <Route path="/life/pomodoro"><Redirect to="/life/todos" /></Route>
            <Route path="/life/rss"><PrivateLifePage section="rss" /></Route>

            <Route path="/habits"><Redirect to="/life/habits" /></Route>
            <Route path="/calendar"><Redirect to="/life/calendar" /></Route>
            <Route path="/year"><Redirect to="/life/year" /></Route>
            <Route path="/rss"><Redirect to="/life/rss" /></Route>

            <RouteMe path="/callback" >
              <CallbackPage />
            </RouteMe>

            <Route path="/feed/:id">{params => <Redirect to={`/blog/feed/${params.id || ''}`} />}</Route>
            <Route path="/:alias">{params => <Redirect to={`/blog/${params.alias || ''}`} />}</Route>

            <RouteMe path="/user/github">
              {_ => (
                <TipsPage>
                  <Tips value={t('error.api_url')} type='error' />
                </TipsPage>
              )}
            </RouteMe>

            <RouteMe path="/*/user/github">
              {_ => (
                <TipsPage>
                  <Tips value={t('error.api_url_slash')} type='error' />
                </TipsPage>
              )}
            </RouteMe>

            <RouteMe path="/user/github/callback">
              {_ => (
                <TipsPage>
                  <Tips value={t('error.github_callback')} type='error' />
                </TipsPage>
              )}
            </RouteMe>

            {/* Default route in a switch */}
            <Route>404: No such page!</Route>
            </Switch>
            </Suspense>
          </Fragment>
      </ClientConfigContext.Provider>
    </AppearanceShell>
    </SiteAvatarProvider></ProfileContext.Provider>
  )
}

function RouteMe({ path, children, headerComponent, paddingClassName }:
  { path: PathPattern, children: React.ReactNode | ((params: DefaultParams) => React.ReactNode), headerComponent?: React.ReactNode, paddingClassName?: string }) {
  return (
    <Route path={path} >
      {params => {
        return (<>
          <Header>
            {headerComponent}
          </Header>
          <Padding className={paddingClassName}>
            {typeof children === 'function' ? children(params) : children}
          </Padding>
          <Footer />
        </>)
      }}
    </Route>
  )
}


function RouteWithIndex({ path, children }:
  { path: PathPattern, children: (params: DefaultParams, TOC: () => JSX.Element, clean: (id: string) => void) => React.ReactNode }) {
  const { TOC, cleanup } = useTableOfContents(".toc-content");
  return (<RouteMe path={path} headerComponent={TOCHeader({ TOC: TOC })} paddingClassName='mx-4'>
    {params => {
      return children(params, TOC, cleanup)
    }}
  </RouteMe>)
}

export default App

function LegacyNotesRoute({articles=false,status}:{articles?:boolean;status?:'published'|'unpublished'}) {
  const query=new URLSearchParams(useSearch());
  if(status)query.set('status',status);
  const path=articles?'/blog/notes/articles':'/blog/notes';
  return <Redirect to={path+(query.size?'?'+query:'')} />;
}

function LegacyLifeCalendar() {
  const query=new URLSearchParams(useSearch());
  const month=query.get('month');
  if(month&&/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return <Redirect to={'/life/calendar?month='+month}/>;
  return <Redirect to="/life/calendar"/>;
}

function ArticleRedirect({view,tag}:{view:ArticleView;tag?:string}) {
  return <Redirect replace to={articleSince(useSearch(),view,tag)} />;
}
