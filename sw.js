// L'app deve partire anche senza rete, in mezzo a una sfilata.
// A ogni pubblicazione che cambia un file va alzata la versione.
const PREFIX = 'metronomo-adattivo-';
const CACHE = PREFIX + '3';
const FILES = [
  './',
  'style.css',
  'app.js',
  'core/ear.js',
  'core/onset.js',
  'core/tempo.js',
  'core/guide.js',
  'core/capture-worklet.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-180.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)),
  )));
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(caches.open(CACHE).then(async (cache) =>
    (await cache.match(event.request, { ignoreSearch: true })) ?? fetch(event.request)));
});
