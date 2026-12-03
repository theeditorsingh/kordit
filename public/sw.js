// Kordit service worker v5
//
// - Pages: network first. The last good copy of each page is kept, so boards
//   you opened before still load offline; pages never opened show /offline.html.
// - /api/boards: network first with a saved copy for offline use.
// - Other API calls and changes always go to the network (no replay queue:
//   replaying old requests later could overwrite newer work).
// - Static files (/_next/static, icons): cache first; they are content-hashed.
// - Saved pages and data hold account data, so they are deleted when the app
//   lands on /login (sign-out or an expired session) or when asked to.

const VERSION = 'v5';
const STATIC_CACHE = `kordit-static-${VERSION}`;
const PAGE_CACHE = `kordit-pages-${VERSION}`;
const DATA_CACHE = `kordit-data-${VERSION}`;
const OFFLINE_URL = '/offline.html';
// Every file listed here must exist: one missing file makes the whole install fail
const PRECACHE = [OFFLINE_URL, '/manifest.json', '/Kordit_Logo.svg'];
const MAX_PAGES = 40;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const keep = new Set([STATIC_CACHE, PAGE_CACHE, DATA_CACHE]);
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function clearUserData() {
  return Promise.all([caches.delete(PAGE_CACHE), caches.delete(DATA_CACHE)]);
}

async function trimCache(name, max) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

function isCacheable(res) {
  return res && res.ok && res.type === 'basic' && !res.redirected;
}

async function handleNavigation(request) {
  const url = new URL(request.url);
  try {
    const res = await fetch(request);
    const landedOnLogin = new URL(res.url || request.url).pathname.startsWith('/login');
    if (landedOnLogin || url.pathname.startsWith('/login')) {
      await clearUserData();
    } else if (isCacheable(res) && !url.pathname.startsWith('/share/')) {
      const copy = res.clone();
      caches.open(PAGE_CACHE)
        .then((cache) => cache.put(url.pathname + url.search, copy))
        .then(() => trimCache(PAGE_CACHE, MAX_PAGES));
    }
    return res;
  } catch {
    const cache = await caches.open(PAGE_CACHE);
    const cached = (await cache.match(url.pathname + url.search)) || (await cache.match(url.pathname));
    return cached || (await caches.match(OFFLINE_URL)) || Response.error();
  }
}

async function networkFirstData(request) {
  try {
    const res = await fetch(request);
    if (isCacheable(res)) {
      const copy = res.clone();
      caches.open(DATA_CACHE).then((cache) => cache.put(request, copy));
    }
    return res;
  } catch {
    const cached = await caches.match(request, { cacheName: DATA_CACHE });
    return cached || new Response(JSON.stringify({ error: 'offline' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
  }
}

async function cacheFirstStatic(request) {
  const cached = await caches.match(request, { cacheName: STATIC_CACHE });
  if (cached) return cached;
  const res = await fetch(request);
  if (isCacheable(res)) {
    const copy = res.clone();
    caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy));
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (url.pathname === '/api/boards') {
    event.respondWith(networkFirstData(request));
    return;
  }

  // Everything else under /api (auth, attachments, search…) is never cached
  if (url.pathname.startsWith('/api/')) return;

  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/fonts/') ||
    /\.(svg|png|ico|webp|woff2?)$/.test(url.pathname)
  ) {
    event.respondWith(cacheFirstStatic(request));
  }
});

self.addEventListener('message', (event) => {
  if (event.data === 'CLEAR_USER_DATA') event.waitUntil(clearUserData());
});

// Notification click: focus an open window (on the notification's link if it has one)
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          if (target !== '/' && 'navigate' in client) client.navigate(target).catch(() => {});
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
