const CACHE_NAME = 'umbc-food-radar-v6';

self.addEventListener('install', (e) => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // API calls are always network-only (never from this cache). The API itself
  // decides how long Vercel's CDN may reuse an answer.
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    e.respondWith(
      fetch(e.request).catch(() =>
        new Response(
          JSON.stringify({ error: 'Offline and no live data available' }),
          {
            status: 503,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
            },
          }
        )
      )
    );
    return;
  }

  // Network-first for scripts/styles to avoid stale client code.
  if (e.request.destination === 'script' || e.request.destination === 'style') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  // Network-first for the page. Each good answer for the main page is kept as
  // "/" (not event.html, which only redirects), so the app
  // still opens with no connection (script.js then shows its saved list).
  // Before, nothing ever stored "/", so offline visits got the browser's error.
  if (e.request.mode === 'navigate' || e.request.destination === 'document') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok && res.type === 'basic' && url.origin === self.location.origin && (url.pathname === '/' || url.pathname === '/index.html')) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', clone));
          }
          return res;
        })
        .catch(() =>
          caches.match('/').then((r) => r || caches.match(e.request))
        )
    );
    return;
  }

  // Fonts and icons: from the cache when there, else from the network, and
  // kept for next time so the offline page looks the same.
  if (url.origin === self.location.origin && (e.request.destination === 'font' || e.request.destination === 'image')) {
    e.respondWith(
      caches.match(e.request).then((r) => r || fetch(e.request).then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
        }
        return res;
      }))
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then((r) => r || fetch(e.request))
  );
});
