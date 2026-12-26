import { Helmet } from 'react-helmet';
import { Link } from 'wouter';
import { Header } from '../components/header';
import { useSiteNavigation } from '../components/site-navigation';
import { StellarIntro } from '../components/stellar';
import { useSiteAvatar } from '../components/site-avatar';

export function HomePage() {
  const avatar=useSiteAvatar();
  const spaces=useSiteNavigation();
  return <>
    <Helmet><title>{process.env.NAME}</title></Helmet>
    <Header />
    <main className="stellar-page stellar-home">
      <StellarIntro title={process.env.NAME} subtitle={process.env.DESCRIPTION} />
      <nav className="stellar-portals" aria-label="首页快捷入口">
        {spaces.map(space=><section key={space.href}>
          <h2><Link href={space.href}>{space.title}</Link><small>{space.description}</small></h2>
          <div>{space.sections.map(item=><Link key={item.href} href={item.href}>{item.title}</Link>)}</div>
        </section>)}
      </nav>
      {avatar.startsWith('data:')&&<img className="stellar-portrait" width="54" height="54" src={avatar} alt="网站头像" />}
    </main>
  </>;
}
