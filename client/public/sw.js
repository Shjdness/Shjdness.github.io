// The build injects an integrity-checked list of public files. Never cache API requests.
const BUILD = /*__OFFLINE_BUILD__*/ null;
const PREFIX = 'shjdness-release-';
const CACHE = PREFIX + BUILD.version;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // addAll commits one atomic batch. A missing chunk or a stale HTML response
    // leaves the previous release in control, including its offline editor.
    const requests = Object.entries(BUILD.assets).map(([path, integrity]) =>
      new Request(path, { credentials:'omit', cache:'reload', integrity }));
    try {
      await cache.addAll(requests);
    } catch (error) {
      if (!(await cache.keys()).length) await caches.delete(CACHE);
      throw error;
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // An already-open editor may still request chunks from the previous release.
    const keys = await caches.keys();
    const older = keys.filter(key => key.startsWith(PREFIX) && key !== CACHE);
    await Promise.all(older.slice(0,-1).map(key => caches.delete(key)));
    if (older.length) {
      await Promise.all(keys.filter(key => /^shjdness-(?:pages|static)-v\d+$/.test(key)).map(key=>caches.delete(key)));
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data !== 'writing-ready' || !event.ports[0]) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const files = new Set((await cache.keys()).map(request => new URL(request.url).pathname));
    event.ports[0].postMessage(Object.keys(BUILD.assets).every(file => files.has(file)));
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      request.headers.has('Authorization') || request.headers.has('Range')) return;
  const navigation = request.mode === 'navigate' &&
    (url.pathname === '/index.html' || !/\.[^/]+$/.test(url.pathname));
  const path = navigation ? '/index.html' : url.pathname;
  const hashed = /^\/assets\/[\w.-]+\.(?:js|css|woff2?)$/.test(path);
  if (!navigation && (url.search || (!BUILD.assets[path] && !hashed))) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Match the active shell explicitly, never a root URL from the old v8 cache.
    const response = await cache.match(path) || (hashed && await caches.match(path));
    if (response) return response;
    const network = await fetch(request);
    if (hashed && network.ok && !network.redirected &&
        /^(?:text\/(?:javascript|css)|application\/javascript|font\/woff2?)/.test(network.headers.get('content-type') || '')) {
      await cache.put(path,network.clone()).catch(()=>undefined);
    }
    return network;
  })());
});

self.addEventListener('notificationclick', event => {
  if (!event.notification.tag.startsWith('life-')) return;
  event.notification.close();
  const date = event.notification.data?.date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) event.waitUntil(self.clients.openWindow('/life/calendar/?date='+date));
});
