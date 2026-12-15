import {useSiteAvatar} from '../components/site-avatar';
import { Helmet } from 'react-helmet';
import { Link } from 'wouter';
import {useMobileViewport} from '../hooks/useMobileViewport';
import { AppearanceButton } from '../components/appearance';

export function HomePage() {
  const mobile=useMobileViewport();
  return (
    <main className="home-landing">
      <Helmet><title>{process.env.NAME}</title></Helmet>
      <AppearanceButton className="home-appearance" />
      <section className="home-landing-card">
        <img className="home-avatar" src={useSiteAvatar()} alt={`${process.env.NAME} 的头像`} />
        <p className="home-kicker">VALLHALLA</p>
        <h1>{process.env.NAME}</h1>
        <p className="home-motto">{process.env.DESCRIPTION}</p>
        <nav className="home-portals" aria-label="网站空间">
          <Link href="/blog/articles"><span><small>PUBLIC WRITING</small><strong>Blog</strong></span><i className="ri-arrow-right-line" /></Link>
          <Link href={mobile?'/life/todos':'/life'}><span><small>PRIVATE SPACE</small><strong>Life</strong></span><i className="ri-arrow-right-line" /></Link>
        </nav>
      </section>
    </main>
  );
}
