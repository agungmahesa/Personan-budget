/* BudgetFlow Service Worker — v1.0.0 */
const CACHE_NAME = 'budgetflow-v1';
const ASSETS = [
  '/app/',
  '/app/index.html',
  '/app/assets/styles.css',
  '/app/assets/app.js',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

/* Network-first for Google Apps Script calls, cache-first for app shell */
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  // Always network for Google Apps Script (live data)
  if (url.hostname.includes('script.google.com')) {
    return; // let it pass through without caching
  }

  // Cache-first for app shell assets
  e.respondWith(
    caches.match(e.request).then(cached => {
      if (cached) return cached;
      return fetch(e.request).then(res => {
        // Only cache same-origin GET requests
        if (e.request.method === 'GET' && url.origin === self.location.origin) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(e.request, clone));
        }
        return res;
      }).catch(() => caches.match('/app/index.html'));
    })
  );
});
