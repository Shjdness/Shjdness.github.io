export const WALLPAPERS = [
  { id: 'stellar', name: '深空跃迁', src: '/deep-space.svg', thumbnail: '/deep-space.svg' },
  { id: 'garden', name: '首页背景', src: '/background-garden.png', thumbnail: '/wallpaper-garden-thumb.jpg' },
  { id: 'interior', name: '蓝调背景', src: '/background-inner-20261022.jpg', thumbnail: '/wallpaper-interior-thumb.jpg' },
  { id: 'previous', name: '旧内页背景', src: '/background-inner.jpg', thumbnail: '/wallpaper-previous-thumb.jpg' },
] as const;

export type Position = { x: number; y: number };
export type WallpaperChoice = Position & { id: string };
export type WallpaperArea = 'home' | 'inner';
export type WallpaperScope = 'all' | WallpaperArea;
export type WallpaperSelections = Partial<Record<WallpaperArea, WallpaperChoice>>;
export type WallpaperEntry = WallpaperChoice & { name: string; thumbnail: Blob; bytes: number; lastUsed: number };
export type ImportedWallpaper = { id: string; name: string; thumbnail: Blob; image: Blob };

export const CENTER: Position = { x: 50, y: 50 };
export const DEFAULT_WALLPAPERS = {
  home: { id: 'stellar', ...CENTER },
  inner: { id: 'stellar', ...CENTER },
} satisfies Record<WallpaperArea, WallpaperChoice>;

const MAX_ITEMS = 20;
const MAX_LIBRARY = 24 * 1024 * 1024;
const STORES = ['settings', 'history', 'images'];

export function wallpaperPosition(value: number) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

function openDatabase(): Promise<IDBDatabase> {
  const operation = indexedDB.open('summer-radio-wallpapers', 1);
  operation.onupgradeneeded = () => {
    const db = operation.result;
    db.createObjectStore('settings');
    db.createObjectStore('history', { keyPath: 'id' });
    db.createObjectStore('images');
  };
  return request(operation);
}

async function read<T>(store: string, query: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDatabase();
  try { return await request(query(db.transaction(store).objectStore(store))); }
  finally { db.close(); }
}

export async function readWallpaperSelections(): Promise<WallpaperSelections> {
  return (await read('settings', store => store.get('selections'))) || {};
}

export function readWallpaperImage(id: string): Promise<Blob | undefined> {
  return read('images', store => store.get(id));
}

export async function readWallpaperHistory(): Promise<WallpaperEntry[]> {
  const rows = await read('history', store => store.getAll() as IDBRequest<WallpaperEntry[]>);
  return rows.sort((a, b) => b.lastUsed - a.lastUsed);
}

async function changeLibrary(change: (tx: IDBTransaction, selections: WallpaperSelections) => Promise<void>) {
  const db = await openDatabase();
  try {
    const tx = db.transaction(STORES, 'readwrite');
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('保存失败'));
    });
    const settings = tx.objectStore('settings');
    const update = (async () => {
      const selections: WallpaperSelections = await request(settings.get('selections')) || {};
      await change(tx, selections);
      settings.put(selections, 'selections');
      return selections;
    })().catch(error => {
      try { tx.abort(); } catch { /* Transaction has already finished. */ }
      throw error;
    });
    const [selections] = await Promise.all([update, done]);
    return selections;
  } finally { db.close(); }
}

export function saveWallpaper(scope: WallpaperScope, choice: WallpaperChoice | null, imported?: ImportedWallpaper) {
  return changeLibrary(async (tx, selections) => {
    if (choice && !WALLPAPERS.some(wallpaper => wallpaper.id === choice.id)) {
      const history = tx.objectStore('history');
      const images = tx.objectStore('images');
      const [entry, image] = await Promise.all([request(history.get(choice.id)), request(images.get(choice.id))]);
      if (entry && image instanceof Blob) {
        history.put({ ...entry, ...choice, lastUsed: Date.now() });
      } else if (imported?.id === choice.id) {
        const items = (await request(history.getAll())) as WallpaperEntry[];
        const others = items.filter(item => item.id !== choice.id);
        const bytes = imported.image.size + imported.thumbnail.size;
        if (others.length >= MAX_ITEMS || others.reduce((total, item) => total + item.bytes, 0) + bytes > MAX_LIBRARY) {
          throw new Error('背景历史已满，请先移除一张不用的图片。');
        }
        history.put({ ...choice, name: imported.name, thumbnail: imported.thumbnail, bytes, lastUsed: Date.now() });
        images.put(imported.image, choice.id);
      } else {
        throw new Error('这张背景无法读取，请重新添加图片。');
      }
    }
    const areas: WallpaperArea[] = scope === 'all' ? ['home', 'inner'] : [scope];
    for (const area of areas) {
      if (choice) selections[area] = choice;
      else delete selections[area];
    }
  });
}

export function removeWallpaper(id: string) {
  return changeLibrary(async (tx, selections) => {
    tx.objectStore('history').delete(id);
    tx.objectStore('images').delete(id);
    for (const area of ['home', 'inner'] as const) {
      if (selections[area]?.id === id) delete selections[area];
    }
  });
}

const MAX_UPLOAD = 12 * 1024 * 1024;

function rasterType(bytes: Uint8Array) {
  const has = (signature: number[], offset = 0) => signature.every((byte, index) => bytes[index + offset] === byte);
  if (has([255, 216, 255])) return 'image/jpeg';
  if (has([137, 80, 78, 71, 13, 10, 26, 10])) return 'image/png';
  if (has([82, 73, 70, 70]) && has([87, 69, 66, 80], 8)) return 'image/webp';
  return null;
}

async function encode(bitmap: ImageBitmap, maxSide: number, quality: number) {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('当前浏览器无法处理背景图片。');
  context.fillStyle = '#182635';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  try {
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('无法压缩这张图片。')), 'image/jpeg', quality,
    ));
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function prepareWallpaper(file: File): Promise<ImportedWallpaper> {
  if (!file.size || file.size > MAX_UPLOAD) throw new Error('请选择一张 12 MB 以内的图片。');
  const type = rasterType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  if (!type) throw new Error('请选择 JPG、PNG 或 WebP 图片。');
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const bitmap = await createImageBitmap(file.slice(0, file.size, type), { imageOrientation: 'from-image' })
    .catch(() => { throw new Error('这张图片无法打开，请换一张试试。'); });
  try {
    if (bitmap.width * bitmap.height > 32_000_000) throw new Error('图片像素过高，请先缩小图片。');
    const image = await encode(bitmap, 2560, .86);
    const thumbnail = await encode(bitmap, 320, .77);
    return { id, image, thumbnail, name: file.name.replace(/\.[^.]+$/, '').trim().slice(0, 60) || '自定义背景' };
  } finally { bitmap.close(); }
}
