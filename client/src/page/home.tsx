import { Helmet } from 'react-helmet';
import { Link } from 'wouter';
import { Header } from '../components/header';
import { StellarIntro } from '../components/stellar';
import { useSiteAvatar } from '../components/site-avatar';

export function HomePage() {
  const avatar=useSiteAvatar();
  return <>
    <Helmet><title>{process.env.NAME}</title></Helmet>
    <Header />
    <main className="stellar-page stellar-home">
      <StellarIntro title={process.env.NAME} subtitle={process.env.DESCRIPTION} />
      <nav className="stellar-portals" aria-label="网站空间">
        <Link href="/blog/articles">Blog <span>文章与影集</span> ↗</Link>
        <Link href="/life/todos">Life <span>私人生活</span> ↗</Link>
      </nav>
      {avatar.startsWith('data:')&&<img className="stellar-portrait" width="54" height="54" src={avatar} alt="网站头像" />}
    </main>
  </>;
}
