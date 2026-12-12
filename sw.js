/* Study FlipBook – Offline PWA Service Worker */

const PRECACHE_NAME = 'study-flipbook-precache-v1';
const PDFJS_CACHE = 'pdfjs-local-cache';
const RUNTIME_CACHE = 'app-runtime-assets';
const ALLOWED_CACHES = new Set([PRECACHE_NAME, PDFJS_CACHE, RUNTIME_CACHE]);

// Injected at build time by vite-plugin-pwa (and seeded with /index.html in dev)
const PRECACHE_MANIFEST = self.__WB_MANIFEST || [];

const CORE_SHELL_PATHS = ['/', '/index.html', '/manifest.json'];

function getPrecacheUrls() {
  const urls = new Set(CORE_SHELL_PATHS);
  for (const entry of PRECACHE_MANIFEST) {
    const rawUrl = typeof entry === 'string' ? entry : entry && entry.url;
    if (!rawUrl) continue;
    urls.add(rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`);
  }
  return Array.from(urls);
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PRECACHE_NAME);
      const urls = getPrecacheUrls();
      await Promise.allSettled(
        urls.map(async (path) => {
          try {
            const reqUrl = new URL(path, self.location.origin).href;
            const res = await fetch(reqUrl, { cache: 'reload' });
            if (res && res.ok) {
              await cache.put(reqUrl, res);
            }
          } catch {
            // Skip any optional asset unavailable during dev install
          }
        })
      );
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cacheKeys = await caches.keys();
      await Promise.all(
        cacheKeys.map((key) => {
          if (!ALLOWED_CACHES.has(key)) {
            return caches.delete(key);
          }
          return Promise.resolve(false);
        })
      );
      await self.clients.claim();
    })()
  );
});

async function fetchWithTimeout(request, timeoutMs = 2000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request, { ignoreVary: true });
  if (cached) return cached;

  const cache = await caches.open(cacheName);
  const response = await fetch(request);
  if (response && response.ok) {
    await cache.put(request, response.clone());
  }
  return response;
}

async function networkFirst(request, cacheName, timeoutMs = 2000) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetchWithTimeout(request, timeoutMs);
    if (response && response.ok) {
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached =
      (await cache.match(request, { ignoreVary: true })) ||
      (await caches.match(request, { ignoreVary: true }));
    if (cached) return cached;
    throw new Error(`Offline cache miss for ${request.url}`);
  }
}

function isRuntimeAssetPath(pathname) {
  return (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname.startsWith('/src/') ||
    pathname.startsWith('/node_modules/') ||
    pathname.startsWith('/@vite/') ||
    pathname.startsWith('/@vite-plugin-pwa/') ||
    pathname.startsWith('/@react-refresh') ||
    pathname.startsWith('/@id/') ||
    pathname.startsWith('/assets/') ||
    /\.(?:js|mjs|ts|tsx|css|json|png|svg|ico|woff2?)$/i.test(pathname)
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 1. Page navigations -> network first with offline HTML shell fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetchWithTimeout(request, 2000);
          if (response && response.ok) {
            const cache = await caches.open(RUNTIME_CACHE);
            await cache.put(request, response.clone());
          }
          return response;
        } catch {
          return (
            (await caches.match(request, { ignoreVary: true })) ||
            (await caches.match('/index.html', { ignoreVary: true })) ||
            (await caches.match('/', { ignoreVary: true })) ||
            new Response('Offline', { status: 503, statusText: 'Offline' })
          );
        }
      })()
    );
    return;
  }

  // 2. Local PDF.js worker, cmaps, and standard_fonts -> cache-first
  if (url.pathname.startsWith('/pdfjs/')) {
    event.respondWith(cacheFirst(request, PDFJS_CACHE));
    return;
  }

  // 3. Same-origin app shell & runtime assets -> precache match or network-first
  if (isRuntimeAssetPath(url.pathname)) {
    event.respondWith(
      (async () => {
        const precache = await caches.open(PRECACHE_NAME);
        const preHit = await precache.match(request, { ignoreVary: true });
        if (preHit && url.pathname.startsWith('/assets/')) {
          return preHit;
        }
        try {
          return await networkFirst(request, RUNTIME_CACHE, 2000);
        } catch {
          if (preHit) return preHit;
          return new Response('', { status: 504, statusText: 'Offline' });
        }
      })()
    );
  }
});
