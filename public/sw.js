const CACHE_NAME = 'acv-offline-v1';
const STATIC_ASSETS = [
  '/share',
  '/css/fonts.css',
  '/css/style.css',
  '/js/icons.js',
  '/js/share.js',
  '/fonts/dm-sans-latin.woff2',
  '/fonts/dm-sans-latin-ext.woff2',
  '/manifest.webmanifest'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache admin, auth, reveal, vCard, or ALTCHA endpoints
  if (
    url.pathname.startsWith('/api/admin') ||
    url.pathname.startsWith('/api/altcha') ||
    url.pathname.startsWith('/api/contact') ||
    url.pathname.startsWith('/api/vcard') ||
    url.pathname.startsWith('/admin') ||
    url.pathname.startsWith('/c/')
  ) {
    return;
  }

  // Network-first for card data, QR image, and share page; cache fallback for offline conference halls
  if (
    url.pathname === '/share' ||
    url.pathname === '/api/card' ||
    url.pathname === '/api/qrcode' ||
    url.pathname.startsWith('/uploads/')
  ) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Cache-first for static stylesheets, fonts, scripts
  if (
    url.pathname.startsWith('/css/') ||
    url.pathname.startsWith('/js/') ||
    url.pathname.startsWith('/fonts/')
  ) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      }))
    );
  }
});
