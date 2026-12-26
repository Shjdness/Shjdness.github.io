import { Helmet } from 'react-helmet';
import { Link } from 'wouter';
import type { LifeSection } from './model';
import { LifeSyncStatus } from './sync-host';
import { StellarDate } from '../../components/stellar';
import { SyncConflicts } from './sync-conflicts';

export function LifeDenied() {
  return <main className="life-page"><section className="life-panel life-denied"><p className="life-kicker">PRIVATE LIFE</p><h1>这里是私人生活空间</h1><p>登录本身不等于私人访问权限。此区域仅向 Owner 与受信任账户开放。</p><Link className="life-link" href="/">返回公开首页</Link></section></main>;
}

export function LifeLayout({ section, title, children, day }: { section: LifeSection; day?: string; title: string; children: React.ReactNode }) {
  const dated=section==='habits'||section==='todos';
  return <main className="life-page" data-section={section}><Helmet><title>{title} - {process.env.NAME}</title></Helmet><section className="life-panel life-section">
    <div className="life-title-row">
      {dated ? <StellarDate day={day}/> : <h1>{title}</h1>}
      {(dated||section==='calendar'||section==='data')&&<LifeSyncStatus showSynced={section==='data'} />}
    </div>
    <SyncConflicts />{children}
  </section></main>;
}

