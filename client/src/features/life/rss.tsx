import {formatBytes} from './rss-state';
import {useState} from 'react';
import {getCookie} from 'typescript-cookie';
import {Helmet} from 'react-helmet';
import {lifeApi,type RssItem,type RssStorage,type RssSubscription} from './model';
import {useRssLibrary} from './rss-library';
import {RssReader,itemImage,itemDate} from './rss-reader';
import {SubscriptionDialogs} from './rss-subscriptions';
import {LifeSyncStatus} from './sync-host';

export function RssView() {
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const {data,filter,setFilter,sourceId,setSourceId,selectedGroup,setSelectedGroup,selectedItem,setSelectedItem,
    queryDraft,setQueryDraft,year,setYear,loading,load,readError,marking,openItem,updateItem,markAllRead}=useRssLibrary(setMessage);
  const [showAdd, setShowAdd] = useState(false);
  const [showGroups, setShowGroups] = useState(false);
  const [editingSource, setEditingSource] = useState<RssSubscription | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [storage, setStorage] = useState<RssStorage | null>(null);
  const [storageLoading,setStorageLoading]=useState(false);
  const loadStorage=async()=>{
    if(storage||storageLoading)return;
    const token=getCookie('token');
    setStorageLoading(true);
    try {
      const remote=await lifeApi<Omit<RssStorage,'local'>>('/rss/storage');
      const local=await navigator.storage?.estimate?.();
      if(getCookie('token')===token)setStorage({...remote,local:{usedBytes:local?.usage||0,limitBytes:local?.quota||0}});
    } catch { /* A storage query must not interrupt reading. */ }
    finally { if(getCookie('token')===token)setStorageLoading(false); }
  };

  const refreshAll = async () => {
    if (busy || !data?.subscriptions.length) return;
    setBusy(true);
    let cursor=0, added=0, updated=0, unchanged=0;
    const sources=[...data.subscriptions];
    const failures:string[]=[];
    try {
      // Each channel has its own invocation, so 36 channels cannot exhaust
      // one Worker's D1/subrequest allowance. Bound browser concurrency too.
      await Promise.all(Array.from({length:Math.min(2,sources.length)},async()=>{
        while(cursor<sources.length) {
          const source=sources[cursor++];
          try {
            const result=await lifeApi<{added:number;updated:number;unchanged:number}>(`/rss/subscriptions/${source.id}/refresh`,{method:'POST'},120_000);
            added+=result.added || 0; updated+=result.updated || 0; unchanged+=result.unchanged || 0;
          } catch { failures.push(source.alias || source.title); }
        }
      }));
      setMessage(`已更新 ${sources.length-failures.length}/${sources.length} 个频道，新增 ${added}，变化 ${updated}，跳过 ${unchanged} 条未变化内容${failures.length ? `；失败：${failures.slice(0,2).join('、')}` : ''}。`);
      await load();
    } finally { setBusy(false); }
  };
  const subscriptions = data?.subscriptions || []; const items = data?.items || []; const counts = data?.counts || { all: 0, unread: 0, starred: 0 };
  const persistedGroups = data?.groups || [];
  const subscriptionsForView = subscriptions;
  const groupNames = [...new Set(subscriptionsForView.map(source => source.category || '其他'))];
  const allGroupsExpanded = groupNames.length > 0 && groupNames.every(group => expandedGroups.has(group));
  const displayName = (source: RssSubscription) => source.alias || source.title || new URL(source.feedUrl).hostname;
  const sourceOf = (item: RssItem) => subscriptions.find(source => source.id === item.subscriptionId);
  const renderCard = (item: RssItem) => {
    const source = sourceOf(item);
    return <article key={item.id} className={`rss-card rss-card-video ${itemImage(item) ? 'has-media' : 'no-media'} ${item.read ? 'is-read' : ''}`} onClick={() => void openItem(item)}>{itemImage(item) ? <div className="rss-card-media"><img src={itemImage(item)} alt="" loading="lazy" /><i className="ri-play-large-fill" /></div> : <div className="rss-card-placeholder"><i className="ri-video-line" /></div>}<div className="rss-card-copy"><span>{source ? displayName(source) : item.author || 'YouTube'} · {itemDate(item)}</span><strong>{item.title}</strong></div><button className={item.starred ? 'starred' : ''} title="收藏" onClick={event => { event.stopPropagation(); void updateItem(item, { starred: !item.starred }); }}><i className={item.starred ? 'ri-star-fill' : 'ri-star-line'} /></button></article>;
  };

  return <main className="rss-standalone"><Helmet><title>RSS · 格式塔核心</title></Helmet><section className="rss-standalone-shell">
    <LifeSyncStatus />
    {readError&&<button onClick={()=>void load()}>{readError}</button>}
    {message && <p className="rss-message">{message}</p>}
    <div className={`rss-workspace rss-workspace-wide ${sidebarCollapsed ? 'is-sidebar-collapsed' : ''}`}>
      <aside className="rss-library">
        <nav className="rss-sidebar-tools" aria-label="RSS 工具">
          <button onClick={() => setShowAdd(true)} title="新增订阅"><i className="ri-add-line" /></button>
          <button onClick={refreshAll} disabled={busy || !subscriptions.length} title="更新来源"><i className={`ri-refresh-line ${busy ? 'spin' : ''}`} /></button>
          <button onClick={() => setSidebarCollapsed(value => !value)} title={sidebarCollapsed ? '展开来源栏' : '收起来源栏'}><i className={sidebarCollapsed ? 'ri-side-bar-fill' : 'ri-contract-left-line'} /></button>
        </nav>
        <div className="rss-library-content">
          <section className="rss-sidebar-card">
            <div className="rss-side-heading"><span>阅读状态</span>{filter !== 'all' && <button onClick={() => setFilter('all')} title="清除阅读状态筛选"><i className="ri-close-circle-line" /></button>}</div>
            <button className={filter === 'unread' ? 'active' : ''} onClick={() => setFilter(current => current === 'unread' ? 'all' : 'unread')}><i className="ri-mail-unread-line" /><span>未读</span><b>{counts.unread}</b></button>
            <button className={filter === 'starred' ? 'active' : ''} onClick={() => setFilter(current => current === 'starred' ? 'all' : 'starred')}><i className="ri-star-line" /><span>收藏</span><b>{counts.starred}</b></button>
            {filter === 'unread' && counts.unread > 0 && <button className="rss-clear-unread" disabled={marking||loading} onClick={() => void markAllRead()}><i className="ri-check-double-line" /><span>标为已读</span></button>}
          </section>
          <section className="rss-sidebar-card rss-source-card">
            <div className="rss-side-heading"><span>来源</span><span className="rss-heading-actions"><button onClick={() => setShowGroups(true)} title="管理分组"><i className="ri-folder-settings-line" /></button><button onClick={() => setExpandedGroups(allGroupsExpanded ? new Set() : new Set(groupNames))} title={allGroupsExpanded ? '收起所有分组' : '展开所有分组'}><i className={allGroupsExpanded ? 'ri-collapse-diagonal-line' : 'ri-expand-up-down-line'} /></button></span></div>
            <button className={!selectedGroup && !sourceId ? 'active' : ''} onClick={() => { setSelectedGroup(null); setSourceId(null); }}><i className="ri-folders-line" /><span>全部分组</span></button>
            {groupNames.map(group => { const sources = subscriptionsForView.filter(source => (source.category || '其他') === group); if (!sources.length) return null; const folded = !expandedGroups.has(group); return <section className="rss-source-group" key={group}><div className="rss-source-group-head"><button className={selectedGroup === group && !sourceId ? 'active' : ''} onClick={() => { setSelectedGroup(group); setSourceId(null); }}><strong>{group}</strong><b>{sources.length}</b></button><button aria-expanded={!folded} title={folded ? '展开' : '收起'} onClick={() => setExpandedGroups(current => { const next = new Set(current); next.has(group) ? next.delete(group) : next.add(group); return next; })}><i className={folded ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'} /></button></div>{!folded && sources.map(source => <div className="rss-source-row" key={source.id}><button className={sourceId === source.id ? 'active' : ''} onClick={() => { setSourceId(source.id); setSelectedGroup(group); }}><img src={source.favicon || '/favicon.png'} alt="" loading="lazy" /><span>{displayName(source)}</span></button><button title="来源设置" onClick={() => setEditingSource(source)}><i className="ri-more-2-fill" /></button></div>)}</section>; })}
          </section>
          <details className="rss-sidebar-card rss-storage-card" onToggle={event=>{if(event.currentTarget.open)void loadStorage();}}><summary>存储与同步</summary>{!storage&&<button onClick={()=>void loadStorage()} disabled={storageLoading}>{storageLoading?"读取中…":"读取空间统计"}</button>}{storage&&<><label><span>D1 整库实测 <b>{storage.backend.measured ? formatBytes(storage.backend.usedBytes) : '暂未取得'}</b></span></label><label><span>RSS 文字字段 <b>{formatBytes(storage.rssBytes)}</b></span></label>{storage.local?.limitBytes ? <label><span>本站本机缓存 <b>{formatBytes(storage.local.usedBytes)}</b></span></label> : null}<small>文字按 UTF-8 计量，不含行与索引开销。整库包含日记等其他数据；容量上限以 Cloudflare 套餐为准。图片、视频不入库。每天主动抓取一次，推送另行接收。</small>{storage.metrics?.length ? <details><summary>近 24 小时入库计量</summary>{storage.metrics.map(metric => <p key={metric.kind}>{metric.kind === 'history' ? '历史补录' : metric.kind === 'push' ? '推送' : '日常同步'}：新增 {metric.added}，更新 {metric.updated}，跳过 {metric.unchanged}；读 {metric.rowsRead} / 写 {metric.rowsWritten} 行{metric.kind === 'history' && metric.sizeBefore && metric.sizeAfter ? `；整库区间 ${formatBytes(metric.sizeBefore)} → ${formatBytes(metric.sizeAfter)}` : ''}</p>)}<small>仅计入库查询，不含监控记录、订阅元数据更新；并非账户总额度。</small></details> : null}</>}</details>
        </div>
      </aside>
      <section className={`rss-main ${selectedItem ? 'is-reader is-video' : 'is-library'}`}>
        {!selectedItem && <div className="rss-history-tools"><label><span>搜索{sourceId ? '此频道' : '当前范围'}</span><input type="search" maxLength={120} value={queryDraft} onChange={event=>setQueryDraft(event.target.value)} aria-label="搜索 RSS 内容" /></label><label><span>发布年份</span><select aria-label="发布年份" value={year} onChange={event=>setYear(event.target.value)}><option value="">全部年份</option>{[...new Set([...(data?.years || []), ...(year && year !== 'unknown' ? [year] : [])])].sort().reverse().map(value=><option key={value} value={value}>{value}</option>)}<option value="unknown">日期未知</option></select></label><span role="status">{loading ? '正在查找…' : `已找到 ${data?.page?.total ?? items.length} 条`}</span></div>}

        {selectedItem ? <RssReader item={selectedItem} source={sourceOf(selectedItem)?displayName(sourceOf(selectedItem)!):selectedItem.author}
          onClose={()=>setSelectedItem(null)} onUpdate={updateItem} onMessage={setMessage}/>
        : <><div className="rss-card-grid rss-card-grid-video">{items.map(renderCard)}</div>{!items.length && <p className="rss-empty">这里暂时没有内容。</p>}{data?.page?.hasMore && <button className="rss-load-more" disabled={loading} onClick={() => void load(true)}>{loading ? '正在加载…' : '加载更早内容'}</button>}</>}
      </section>
    </div>

    <SubscriptionDialogs {...{groupNames,subscriptions,persistedGroups,editingSource,setEditingSource,showGroups,showAdd,setShowGroups,setShowAdd,setSourceId,load,message,setMessage}} />
  </section></main>;
}
