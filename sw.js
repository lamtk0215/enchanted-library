const CACHE_VERSION = 'pocket-library-v1.0.30';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/icons/icon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/apple-touch-icon.png',
  './css/variables.css',
  './css/layout.css',
  './css/components.css',
  './css/animations.css',
  './css/responsive.css',
  './js/vendor/dexie.mjs',
  './js/app.js',
  './js/router.js',
  './js/database.js',
  './js/books.js',
  './js/copies.js',
  './js/images.js',
  './js/reading.js',
  './js/notes.js',
  './js/wishlist.js',
  './js/categories.js',
  './js/search.js',
  './js/gemini.js',
  './js/barcode.js',
  './js/backup.js',
  './js/owl.js',
  './js/achievements.js',
  './js/i18n.js',
  './js/settings.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never cache Gemini API requests or any external API calls
  if (
    url.hostname.includes('generativelanguage.googleapis.com') ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  // Cache-first for same-origin static assets, with network fallback
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => {
          if (request.mode === 'navigate') {
            return caches.match('./index.html');
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        });
    })
  );
});
