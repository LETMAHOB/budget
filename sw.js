// Service worker: приложение открывается без сети.
//
// Файлы приложения — «сначала сеть»: при интернете всегда свежий код,
// без интернета — последняя сохранённая версия.
// Библиотека supabase-js с CDN — «сначала кэш»: версия закреплена и не меняется.
// Запросы к базе Supabase и к источнику курсов не кэшируются никогда.

const CACHE = 'budget-6.6';   // меняем вместе с APP_VERSION в js/config.js

const APP_FILES = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/config.js',
  './js/supabase.js',
  './js/db.js',
  './js/data.js',
  './js/rates.js',
  './js/fmt.js',
  './js/accounts.js',
  './js/deposits.js',
  './js/recurring.js',
  './js/icons.js',
  './js/queue.js',
  './js/operation.js',
  './js/feed.js',
  './js/oprow.js',
  './js/transfer.js',
  './js/home.js',
  './js/limits.js',
  './js/prefs.js',
  './js/settings.js',
  './js/reports.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/';

self.addEventListener('install', (event) => {
  // cache: 'reload' — мимо HTTP-кэша браузера: в новую версию кэша кладём свежие файлы с сервера
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(APP_FILES.map((u) => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req));
  } else if (url.href.startsWith(SUPABASE_JS) || isJsdelivrDependency(url)) {
    event.respondWith(cacheFirst(req));
  }
  // всё остальное (Supabase API, курсы валют) — напрямую в сеть, без кэша
});

// Модули supabase-js тянут зависимости с того же CDN (/npm/<пакет>@<версия>/+esm)
function isJsdelivrDependency(url) {
  return url.hostname === 'cdn.jsdelivr.net' && url.pathname.endsWith('/+esm') && !url.pathname.includes('currency-api');
}

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    // GitHub Pages разрешает браузеру держать файлы 10 минут. no-cache — всегда сверяться с сервером
    // (если файл не менялся, сервер отвечает коротким 304), чтобы обновление приходило сразу
    const res = await fetch(req, { cache: 'no-cache' });
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) return cached;
    if (req.mode === 'navigate') return cache.match('./index.html');
    throw new Error('offline');
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}
