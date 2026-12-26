import {useState} from 'react';
import {SourcePanel} from './rss-source-panel';
import {lifeApi,type RssGroup,type RssSubscription,type RssItem} from './model';
import {readableRssError} from './rss-state';
type RssPreviewItem = Pick<RssItem, 'title' | 'url' | 'summary' | 'publishedAt' | 'thumbnailUrl'> & { externalId: string };
type ResolvedFeed = { sourceUrl: string; feedUrl: string; provider: string; platform: string; externalId: string; title: string; description: string; siteUrl: string; icon: string; category: string; preview: RssPreviewItem[] };

type Props={
  groupNames:string[];
  subscriptions:RssSubscription[];
  persistedGroups:RssGroup[];
  editingSource:RssSubscription|null;
  setEditingSource:(item:RssSubscription|null)=>void;
  showGroups:boolean;
  showAdd:boolean;
  setShowGroups:(value:boolean)=>void;
  setShowAdd:(value:boolean)=>void;
  setSourceId:(value:number|null)=>void;
  load:()=>Promise<void>;
  message:string;
  setMessage:(text:string)=>void;
};
export function SubscriptionDialogs({groupNames,subscriptions,persistedGroups,editingSource,setEditingSource,showGroups,showAdd,setShowGroups,setShowAdd,setSourceId,load,message,setMessage}:Props){
  const [busy,setBusy]=useState(false);
  const [sourceUrl, setSourceUrl] = useState('');
  const [candidate, setCandidate] = useState<ResolvedFeed | null>(null);
  const [alias, setAlias] = useState('');
  const [category, setCategory] = useState('其他');
  const [newGroup, setNewGroup] = useState('');
  const detect = async () => { if (!sourceUrl.trim() || busy) return; setBusy(true); setMessage(''); setCandidate(null); try { const result = await lifeApi<{ candidates: ResolvedFeed[] }>('/rss/resolve', { method: 'POST', body: JSON.stringify({ sourceUrl: sourceUrl.trim() }) }); const first = result.candidates[0] || null; setCandidate(first); setAlias(''); setCategory(first?.category || '其他'); } catch (error) { setMessage(readableRssError(error, '未发现可订阅频道')); } finally { setBusy(false); } };
  const subscribe = async () => { if (!candidate || busy) return; setBusy(true); try { const payload = { feedUrl: candidate.feedUrl, sourceUrl: candidate.sourceUrl, title: candidate.title, alias: alias.trim(), description: candidate.description, category: category.trim() || '其他', provider: candidate.provider, platform: candidate.platform, externalId: candidate.externalId, icon: candidate.icon }; await lifeApi('/rss/subscriptions', { method: 'POST', body: JSON.stringify(payload) }); setMessage('订阅成功，视频已加入资料库。'); setShowAdd(false); setSourceUrl(''); setCandidate(null); await load(); } catch (error) { setMessage(readableRssError(error, '订阅失败')); } finally { setBusy(false); } };
  const createGroup = async () => { const name = newGroup.trim(); if (!name) return; await lifeApi('/rss/groups', { method: 'POST', body: JSON.stringify({ name }) }); setNewGroup(''); await load(); };
  const renameGroup = async (group: RssGroup) => { const name = window.prompt('新的分组名称', group.name)?.trim(); if (!name || name === group.name) return; await lifeApi(`/rss/groups/${group.id}`, { method: 'POST', body: JSON.stringify({ name }) }); await load(); };
  const deleteGroup = async (group: RssGroup) => { if (!window.confirm(`删除分组「${group.name}」？其中来源会移动到“其他”。`)) return; await lifeApi(`/rss/groups/${group.id}`, { method: 'DELETE' }); await load(); };
  const moveGroup = async (group: RssGroup, direction: -1 | 1) => { const index = persistedGroups.findIndex(item => item.id === group.id); const target = index + direction; if (index < 0 || target < 0 || target >= persistedGroups.length) return; const next = [...persistedGroups]; [next[index], next[target]] = [next[target], next[index]]; await lifeApi('/rss/groups/reorder', { method: 'POST', body: JSON.stringify({ ids: next.map(item => item.id) }) }); await load(); };
  const removeSource = async (source: RssSubscription) => { if (!window.confirm(`取消订阅「${source.alias || source.title}」？`)) return; await lifeApi(`/rss/subscriptions/${source.id}`, { method: 'DELETE' }); setEditingSource(null); setSourceId(null); await load(); };
  const refreshSource = async (source: RssSubscription) => { setBusy(true); try { const result = await lifeApi<{ added: number }>(`/rss/subscriptions/${source.id}/refresh`, { method: 'POST' }, 30_000); setMessage(`「${source.alias || source.title}」新增 ${result.added || 0} 条。`); await load(); } catch (error) { setMessage(readableRssError(error, `「${source.alias || source.title}」更新失败`)); } finally { setBusy(false); } };


  return <>
    {showAdd && <div className="rss-modal-backdrop" onMouseDown={() => setShowAdd(false)}><section className="rss-modal" onMouseDown={event => event.stopPropagation()}><header><div><small>ADD YOUTUBE</small><h2>新增 YouTube 订阅</h2></div><button onClick={() => setShowAdd(false)}><i className="ri-close-line" /></button></header><p>支持官方 Feed、/channel/UC… 频道链接及 @handle 频道主页。</p>{message && !candidate && <p className="rss-modal-message">{message}</p>}<label>频道地址<input autoFocus value={sourceUrl} onChange={event => setSourceUrl(event.target.value)} /></label><button className="rss-save" onClick={() => void detect()} disabled={busy || !sourceUrl.trim()}>{busy ? '正在检测…' : '检测频道'}</button>{candidate && <div className="rss-detected"><small>YOUTUBE · VIDEO</small><h3>{candidate.title}</h3><label>显示名称<input value={alias} onChange={event => setAlias(event.target.value)} /></label><label>分组<select value={category} onChange={event => setCategory(event.target.value)}>{groupNames.map(name => <option key={name} value={name}>{name}</option>)}{!groupNames.includes(category) && <option value={category}>{category}</option>}</select></label><div className="rss-preview-list">{candidate.preview.map(item => <span key={item.externalId}>{item.title}</span>)}</div><button className="rss-save" onClick={() => void subscribe()} disabled={busy}>确认订阅</button></div>}</section></div>}
    {showGroups && <div className="rss-modal-backdrop" onMouseDown={() => setShowGroups(false)}><section className="rss-modal rss-group-manager" onMouseDown={event => event.stopPropagation()}><header><div><small>SOURCE GROUPS</small><h2>管理分组</h2></div><button onClick={() => setShowGroups(false)}><i className="ri-close-line" /></button></header><div className="rss-group-create"><label>新分组名称<input value={newGroup} onChange={event => setNewGroup(event.target.value)} /></label><button onClick={() => void createGroup()}>创建</button></div>{persistedGroups.map((group, index) => <div className="rss-group-manage-row" key={group.id}><strong>{group.name}</strong><span>{subscriptions.filter(source => source.category === group.name).length} 个来源</span><button disabled={index === 0} title="上移" onClick={() => void moveGroup(group, -1)}><i className="ri-arrow-up-line" /></button><button disabled={index === persistedGroups.length - 1} title="下移" onClick={() => void moveGroup(group, 1)}><i className="ri-arrow-down-line" /></button><button onClick={() => void renameGroup(group)}><i className="ri-edit-line" /></button><button onClick={() => void deleteGroup(group)}><i className="ri-delete-bin-line" /></button></div>)}</section></div>}
    {editingSource && <div className="rss-modal-backdrop" onMouseDown={() => setEditingSource(null)}><section className="rss-modal" onMouseDown={event => event.stopPropagation()}><header><div><small>SOURCE SETTINGS</small><h2>{editingSource.alias||editingSource.title}</h2></div><button onClick={() => setEditingSource(null)}><i className="ri-close-line" /></button></header><SourcePanel source={editingSource} groups={groupNames} busy={busy} onRefresh={() => void refreshSource(editingSource)} onRemove={() => void removeSource(editingSource)} onSaved={() => { setEditingSource(null); void load(); }} /></section></div>}

  </>;
}
