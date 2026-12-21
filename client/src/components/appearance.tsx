import {AvatarSettings} from './site-avatar';
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  CENTER, DEFAULT_WALLPAPERS, WALLPAPERS, prepareWallpaper, readWallpaperHistory, readWallpaperImage,
  readWallpaperSelections, removeWallpaper, saveWallpaper, wallpaperPosition,
} from '../data/wallpapers';
import type { ImportedWallpaper, Position, WallpaperArea, WallpaperEntry, WallpaperScope, WallpaperSelections } from '../data/wallpapers';
import { readThemeMode, setThemeMode, useColorMode } from '../utils/darkModeUtils';
import type { ThemeMode } from '../utils/darkModeUtils';

const BRIGHTNESS_KEY = 'rin-wallpaper-brightness';
const DEFAULT_BRIGHTNESS = { light: 100, dark: 100 };
const MIN_BRIGHTNESS = 35;
const MAX_BRIGHTNESS = 120;
const APPEARANCE_MODES: ReadonlyArray<[ThemeMode, string, string]> = [
  ['light', '浅色', 'ri-sun-line'], ['dark', '深色', 'ri-moon-line'], ['system', '跟随系统', 'ri-computer-line'],
];

type ColorMode = 'light' | 'dark';
type Brightness = Record<ColorMode, number>;
type Draft = Position & { id: string; name: string; src?: string; image?: Blob; imported?: ImportedWallpaper };

const AppearanceContext = createContext<(opener: HTMLButtonElement) => void>(() => undefined);

function readBrightness(): Brightness {
  try {
    const saved = JSON.parse(localStorage.getItem(BRIGHTNESS_KEY) || '{}');
    const valid = (mode: ColorMode) => typeof saved[mode] === 'number' && saved[mode] >= MIN_BRIGHTNESS && saved[mode] <= MAX_BRIGHTNESS;
    return { light: valid('light') ? saved.light : DEFAULT_BRIGHTNESS.light, dark: valid('dark') ? saved.dark : DEFAULT_BRIGHTNESS.dark };
  } catch { return DEFAULT_BRIGHTNESS; }
}

function useObjectUrl(blob?: Blob) {
  const [value, setValue] = useState<{ blob: Blob; src: string }>();
  useEffect(() => {
    if (!blob) return;
    const src = URL.createObjectURL(blob);
    setValue({ blob, src });
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  return value?.blob === blob ? value?.src : undefined;
}

export function AppearanceButton({ className = '', label }: { className?: string; label?: string }) {
  const open = useContext(AppearanceContext);
  return <button type="button" className={`appearance-trigger ${className}`} title="外观与背景" aria-label="外观与背景" aria-haspopup="dialog"
    onClick={event => open(event.currentTarget)}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="15.5" cy="9" r="1.5" /><path d="m4 17 5-5 4 4 2-2 5 4" />
    </svg>{label}
  </button>;
}

export function AppearanceShell({ area, className, children }: { area: WallpaperArea; className: string; children: ReactNode }) {
  const mode = useColorMode();
  const [brightness, setBrightness] = useState(readBrightness);
  const [selections, setSelections] = useState<WallpaperSelections>({});
  const [picture, setPicture] = useState<{ id: string; blob: Blob }>();
  const [decodedUrl, setDecodedUrl] = useState<string>();
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const selection = selections[area] ?? DEFAULT_WALLPAPERS[area];
  const builtin = WALLPAPERS.find(item => item.id === selection.id);
  const previewUrl = useObjectUrl(picture?.id === selection.id ? picture.blob : undefined);

  useEffect(() => {
    let active = true;
    const sync = () => void readWallpaperSelections().then(value => { if (active) setSelections(value); }).catch(() => undefined);
    const refresh = (event: StorageEvent) => {
      if (event.key === BRIGHTNESS_KEY) setBrightness(readBrightness());
      if (event.key === 'rin-wallpaper-revision') sync();
    };
    window.addEventListener('storage', refresh);
    sync();
    return () => { active = false; window.removeEventListener('storage', refresh); };
  }, []);

  useEffect(() => {
    if (builtin) return;
    let active = true;
    void readWallpaperImage(selection.id).then(blob => {
      if (active) setPicture(blob ? { id: selection.id, blob } : undefined);
    }).catch(() => { if (active) setPicture(undefined); });
    return () => { active = false; };
  }, [builtin, selection.id]);

  useEffect(() => {
    if (!previewUrl) return;
    let active = true;
    const image = new Image();
    image.src = previewUrl;
    void image.decode().then(() => { if (active) setDecodedUrl(previewUrl); }).catch(() => undefined);
    return () => { active = false; };
  }, [previewUrl]);

  const src = builtin?.id === 'stellar' ? undefined : builtin?.src ?? (previewUrl === decodedUrl ? previewUrl : undefined);
  const style = {
    '--wallpaper-brightness': brightness[mode] / 100,
    ...(src ? { '--wallpaper-image': `url("${src}")`, '--wallpaper-position': `${selection.x}% ${selection.y}%` } : {}),
  } as CSSProperties;

  function adjust(value: number) {
    const next = { ...brightness, [mode]: value };
    setBrightness(next);
    try { localStorage.setItem(BRIGHTNESS_KEY, JSON.stringify(next)); } catch { /* Use the current session. */ }
  }

  function updateSelections(value: WallpaperSelections) {
    setSelections(value);
    try { localStorage.setItem('rin-wallpaper-revision', String(Date.now())); } catch { /* The local database has already committed. */ }
  }

  return <AppearanceContext.Provider value={setOpener}>
    <div className={`site-shell ${className}`} data-background={src ? "picture" : "stellar"} style={style}>{children}</div>
    {opener && <AppearanceDialog initialArea={area} brightness={brightness[mode]} mode={mode} onAdjust={adjust}
      selections={selections} onSelections={updateSelections} onClose={() => {
        setOpener(null);
        if (opener.isConnected) opener.focus();
      }} />}
  </AppearanceContext.Provider>;
}

function AppearanceDialog({ initialArea, brightness, mode, selections, onAdjust, onSelections, onClose }: {
  initialArea: WallpaperArea; brightness: number; mode: ColorMode; selections: WallpaperSelections;
  onAdjust: (value: number) => void; onSelections: (value: WallpaperSelections) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const draftArea = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [theme, setTheme] = useState(readThemeMode);
  const [scope, setScope] = useState<WallpaperScope>('all');
  const [history, setHistory] = useState<WallpaperEntry[] | null>(null);
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<WallpaperEntry>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const draftSrc = useObjectUrl(draft?.image);
  const draftId = draft?.id;

  useEffect(() => {
    if (draftId) draftArea.current?.focus();
  }, [draftId]);

  useEffect(() => {
    const element = dialog.current;
    if (!element?.open) element?.showModal();
    let active = true;
    void readWallpaperHistory().then(rows => { if (active) setHistory(rows); })
      .catch(() => { if (active) { setHistory([]); setError('当前浏览器无法读取背景历史。'); } });
    const updateTheme = () => setTheme(readThemeMode());
    window.addEventListener('colorSchemeChange', updateTheme);
    return () => { active = false; window.removeEventListener('colorSchemeChange', updateTheme); };
  }, []);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try { await action(); }
    catch (reason) {
      const message = reason instanceof DOMException
        ? reason.name === 'QuotaExceededError' ? '浏览器存储空间不足，已保留原有背景。' : '浏览器暂时无法访问背景存储。'
        : reason instanceof Error ? reason.message : '无法完成背景操作。';
      setError(message);
    } finally { setBusy(false); }
  }

  function selectBuiltin(item: typeof WALLPAPERS[number]) {
    const current = selections[initialArea] ?? DEFAULT_WALLPAPERS[initialArea];
    const position = current.id === item.id ? current : item.id === 'garden' ? {x:50,y:0} : CENTER;
    setDraft({ ...position, id: item.id, name: item.name, src: item.src });
    setError('');
    setMessage('');
  }

  async function selectHistory(item: WallpaperEntry) {
    const image = await readWallpaperImage(item.id);
    if (!image) throw new Error('这张背景已无法读取，请重新添加图片。');
    setDraft({ id: item.id, name: item.name, x: item.x, y: item.y, image });
  }

  function usedIn(id: string) {
    const home = (selections.home ?? DEFAULT_WALLPAPERS.home).id === id;
    const inner = (selections.inner ?? DEFAULT_WALLPAPERS.inner).id === id;
    return home && inner ? '全站使用中' : home ? '首页使用中' : inner ? '内页使用中' : '';
  }

  const close = () => { if (!busy) dialog.current?.close(); };

  return <dialog ref={dialog} aria-labelledby={titleId} className="appearance-dialog" onClose={onClose}
    onCancel={event => { if (busy) event.preventDefault(); }} onClick={event => {
      if (event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
    }}>
    <header className="appearance-dialog-head">
      <h2 id={titleId}>外观与背景</h2>
      <button autoFocus type="button" onClick={close} disabled={busy} className="appearance-close" aria-label="关闭外观设置">×</button>
    </header>

    <AvatarSettings/>
    <section className="appearance-section" aria-label="界面主题">
      <h3>界面主题</h3>
      <div className="appearance-modes">
        {APPEARANCE_MODES.map(([value, label, icon]) => <button type="button" key={value} aria-pressed={theme === value}
          onClick={() => setThemeMode(value)}><i className={icon} aria-hidden="true" />{label}</button>)}
      </div>
      <div className="appearance-brightness">
        <label>背景亮度 <output>{brightness}%</output>
          <input aria-label="背景亮度" type="range" min={MIN_BRIGHTNESS} max={MAX_BRIGHTNESS} value={brightness}
            onChange={event => onAdjust(event.target.valueAsNumber)} />
        </label>
        <button type="button" onClick={() => onAdjust(DEFAULT_BRIGHTNESS[mode])}>重置亮度</button>
      </div>
    </section>

    <section className="appearance-section" aria-label="更换背景">
      <div className="appearance-section-head">
        <h3>背景图片</h3>
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          void perform(async () => {
            const imported = await prepareWallpaper(file);
            const saved = history?.find(item => item.id === imported.id);
            setDraft({ ...(saved ?? CENTER), id: imported.id, name: imported.name, image: imported.image, imported });
          });
        }} />
        <button className="appearance-add" type="button" disabled={busy} onClick={() => fileInput.current?.click()}>＋ 从本机选图</button>
      </div>
      <div className="appearance-scope">
        <label>应用范围 <select value={scope} disabled={busy} onChange={event => setScope(event.target.value as WallpaperScope)}>
          <option value="all">全站</option><option value="home">仅首页</option><option value="inner">仅内页</option>
        </select></label>
        <button type="button" disabled={busy} onClick={() => void perform(async () => {
          onSelections(await saveWallpaper(scope, null));
          setDraft(undefined);
          setMessage('已恢复所选范围的默认背景。');
        })}>恢复默认背景</button>
      </div>
      {draft && <div ref={draftArea} tabIndex={-1} className="appearance-draft">
        <h4>{draft.name}</h4>
        <CropPreview src={draft.src ?? draftSrc} position={draft} brightness={brightness} onPosition={position => setDraft({ ...draft, ...position })} />
        <div className="appearance-draft-actions">
          <button type="button" disabled={busy} onClick={() => setDraft({ ...draft, ...CENTER })}>图片居中</button>
          <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>取消预览</button>
          <button className="appearance-primary" type="button" disabled={busy || !(draft.src ?? draftSrc)} onClick={() => void perform(async () => {
            onSelections(await saveWallpaper(scope, { id: draft.id, x: draft.x, y: draft.y }, draft.imported));
            setDraft(undefined);
            setMessage('已应用背景。');
            setHistory(await readWallpaperHistory());
          })}>应用背景</button>
        </div>
      </div>}
      <div className="appearance-library" aria-label="内置背景">
        {WALLPAPERS.map(item => <WallpaperTile key={item.id} name={item.name} src={item.thumbnail}
          active={usedIn(item.id)} selected={draft?.id === item.id} disabled={busy} onSelect={() => selectBuiltin(item)} />)}
      </div>
    </section>

    <section className="appearance-section" aria-label="背景历史">
      <h3>背景历史</h3>
      {!history ? <p>正在读取…</p> : <>
        <p>保存在当前浏览器{history.length ? ` · ${history.length} 张` : ' · 暂无自定义背景'}</p>
        {!!history.length && <div className="appearance-library">
          {history.map(item => <HistoryTile key={item.id} entry={item} active={usedIn(item.id)} selected={draft?.id === item.id}
            disabled={busy} onSelect={() => void perform(() => selectHistory(item))} onRemove={() => setPendingRemoval(item)} />)}
        </div>}
      </>}
      {pendingRemoval && <div className="appearance-remove-confirm" role="group" aria-label="确认移除背景">
        <p>移除「{pendingRemoval.name}」？正在使用它的页面将恢复默认图。</p>
        <button type="button" disabled={busy} onClick={() => setPendingRemoval(undefined)}>取消</button>
        <button type="button" disabled={busy} onClick={() => void perform(async () => {
          onSelections(await removeWallpaper(pendingRemoval.id));
          if (draft?.id === pendingRemoval.id) setDraft(undefined);
          setPendingRemoval(undefined);
          setMessage('已移除背景。');
          setHistory(await readWallpaperHistory());
        })}>移除</button>
      </div>}
    </section>
    {busy && <p className="appearance-feedback" role="status">正在处理…</p>}
    {message && <p className="appearance-feedback" role="status">{message}</p>}
    {error && <p className="appearance-feedback appearance-error" role="alert">{error}</p>}
  </dialog>;
}

function CropPreview({ src, position, brightness, onPosition }: { src?: string; position: Position; brightness: number; onPosition: (position: Position) => void }) {
  const drag = useRef<{ pointer: number; x: number; y: number; start: Position }>();
  return <div className="appearance-crop" role="group" tabIndex={0} aria-label="背景裁切预览，拖动图片或用方向键调整位置"
    onPointerDown={event => {
      if (!src || event.button !== 0 || drag.current) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, start: position };
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (!start || event.pointerId !== start.pointer) return;
      onPosition({ x: wallpaperPosition(start.start.x - (event.clientX - start.x) * 100 / event.currentTarget.clientWidth),
        y: wallpaperPosition(start.start.y - (event.clientY - start.y) * 100 / event.currentTarget.clientHeight) });
    }} onLostPointerCapture={() => { drag.current = undefined; }}
    onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      onPosition({ x: wallpaperPosition(position.x + (event.key === 'ArrowLeft' ? 5 : event.key === 'ArrowRight' ? -5 : 0)),
        y: wallpaperPosition(position.y + (event.key === 'ArrowUp' ? 5 : event.key === 'ArrowDown' ? -5 : 0)) });
    }}>
    {src && <img src={src} alt="" draggable={false} style={{ objectPosition: `${position.x}% ${position.y}%`, filter: `brightness(${brightness / 100})` }} />}
  </div>;
}

type TileProps = { name: string; src?: string; active: string; selected: boolean; disabled: boolean; onSelect: () => void; onRemove?: () => void };

function HistoryTile({ entry, ...props }: Omit<TileProps, 'name' | 'src'> & { entry: WallpaperEntry }) {
  const src = useObjectUrl(entry.thumbnail);
  return <WallpaperTile name={entry.name} src={src} {...props} />;
}

function WallpaperTile({ name, src, active, selected, disabled, onSelect, onRemove }: TileProps) {
  return <div className="appearance-tile">
    <button type="button" disabled={disabled} aria-label={`预览 ${name}${active ? `，${active}` : ''}`} aria-pressed={selected} onClick={onSelect}>
      <span className="appearance-thumb">{src && <img src={src} alt="" loading="lazy" />}{active && <span aria-hidden="true">✓</span>}</span>
      <span className="appearance-tile-name" title={name}>{name}</span>
      {active && <small>{active}</small>}
    </button>
    {onRemove && <button className="appearance-tile-remove" type="button" disabled={disabled} aria-label={`移除 ${name}`} onClick={onRemove}>移除</button>}
  </div>;
}
