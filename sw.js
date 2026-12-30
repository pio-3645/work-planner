/* 업무 계획표 — Service Worker
 * - HTML 문서(./, index.html): network-first (cache: 'no-store')
 *   → 네트워크 성공(200) 시 캐시 갱신, 오프라인/타임아웃일 때만 캐시 index.html 폴백
 * - 아이콘·manifest 등 정적 자산: stale-while-revalidate (캐시 즉시 응답 + 백그라운드 갱신)
 * - install: skipWaiting() 즉시 활성화 / activate: 이 앱의 옛 캐시 삭제 + clients.claim()
 */
const CACHE_NAME = 'work-planner-pwa-v11';
const CACHE_PREFIX = 'work-planner-pwa-';
const HTML_TIMEOUT_MS = 4000;
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];
const INDEX_URL = new URL('./index.html', self.location.href).href;

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_URLS.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => {
        // 같은 오리진(pio-3645.github.io)의 다른 PWA 캐시는 건드리지 않고 이 앱의 옛 캐시만 삭제
        const oldCaches = keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME);
        return Promise.all(oldCaches.map(key => caches.delete(key)))
          .then(() => self.clients.claim())
          .then(() => {
            // 이전 버전 캐시가 있던 업데이트일 때만: 옛 index.html 을 들고 있는 열린 창도 새 HTML 로 이동
            if (oldCaches.length === 0 || !self.clients.matchAll) return;
            return self.clients.matchAll({ type: 'window', includeUncontrolled: true })
              .then(clients => Promise.all(clients.map(client => {
                if (!client || typeof client.navigate !== 'function') return;
                return client.navigate(client.url).catch(() => undefined);
              })))
              .catch(() => undefined);
          });
      })
  );
});

function isHtmlRequest(request, url) {
  if (request.mode === 'navigate' || request.destination === 'document') return true;
  if (url.pathname.endsWith('/')) return true;
  return /\/index\.html?$/i.test(url.pathname);
}

function fetchFreshHtml(request) {
  let timer = null;
  const options = { cache: 'no-store' };
  if (typeof AbortController !== 'undefined') {
    const controller = new AbortController();
    options.signal = controller.signal;
    timer = setTimeout(() => controller.abort(), HTML_TIMEOUT_MS);
  }
  let responsePromise;
  try {
    responsePromise = fetch(request, options);
  } catch (_) {
    // 내비게이션 Request 에 옵션을 붙여 다시 요청할 수 없는 구형 브라우저용 폴백
    responsePromise = fetch(request.url, options);
  }
  return responsePromise.finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function putInCache(requestOrUrl, response) {
  const copy = response.clone();
  return caches.open(CACHE_NAME).then(cache => cache.put(requestOrUrl, copy));
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) return;

  // 1) HTML 내비게이션: network-first — 항상 최신 index.html 을 먼저 받는다.
  if (isHtmlRequest(event.request, requestUrl)) {
    event.respondWith(
      fetchFreshHtml(event.request)
        .then(response => {
          if (response && response.ok && response.type === 'basic') {
            event.waitUntil(putInCache(INDEX_URL, response));
          }
          return response;
        })
        .catch(() =>
          caches.open(CACHE_NAME)
            .then(cache => cache.match(INDEX_URL))
            .then(cached => cached || new Response('오프라인 상태이며 저장된 업무 계획표가 없습니다.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' }
            }))
        )
    );
    return;
  }

  // 2) 정적 자산(아이콘·manifest 등): stale-while-revalidate
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(cached => {
      const networkPromise = fetch(event.request).then(response => {
        if (response && response.ok && response.type === 'basic') {
          event.waitUntil(putInCache(event.request, response));
        }
        return response;
      });
      if (cached) {
        event.waitUntil(networkPromise.catch(() => undefined));
        return cached;
      }
      return networkPromise.catch(() => new Response('', { status: 504, statusText: 'Offline' }));
    })
  );
});
