const CACHE_NAME = 'lg-note-cache-v3';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './src/styles/app.css',
  './vendor/marked.min.js',
  './vendor/purify.min.js',
  './vendor/mermaid.min.js',
  './src/js/utils.js',
  './src/js/crypto.js',
  './src/js/storage.js',
  './src/js/diff3.js',
  './src/js/syncEngine.js',
  './src/js/cloudSync.js',
  './src/js/imageHelper.js',
  './src/js/markdown.js',
  './src/js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Never cache external sync API calls (GitHub / Custom API)
  if (url.origin !== self.location.origin) {
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => {
      return cached || fetch(event.request).then((resp) => {
        if (resp && resp.status === 200 && event.request.method === 'GET') {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return resp;
      });
    })
  );
});
