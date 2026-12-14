// Service Worker — Offline App Shell & Instant Repeat Loads for 10.Ielts (localhost + GitHub Pages subpath)
const CACHE_NAME = 'ielts-kb-cache-v3';
const CORE_SHELL = [
  './',
  './index.html',
  './manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept progress/AI APIs or Range-streamed audio files (works for both root & /tuhocielts/ subpath)
  if (url.pathname.includes('/api/') || url.pathname.includes('/audio/') || req.headers.has('range')) {
    return;
  }

  // Versioned CSS/JS (?v=...) and static images: Cache-First (0ms instant load; ?v= bump auto-updates)
  const isVersionedAsset = /\.(css|js)$/i.test(url.pathname) && url.searchParams.has('v');
  if (isVersionedAsset || url.pathname.includes('/images/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // JSON datasets (db.json, writing.json, speaking.json, vocab-extra.json, cam*/*.json):
  // Stale-while-revalidate (instant 0ms repeat load + background refresh, works on GitHub Pages subpath)
  if (url.pathname.includes('/data/') && url.pathname.endsWith('.json')) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          const networkFetch = fetch(req)
            .then((res) => {
              if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
              return res;
            })
            .catch(() => cached);
          return cached || networkFetch;
        })
      )
    );
    return;
  }

  // App shell HTML (index.html): Network-first so new ?v= asset versions apply immediately
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
