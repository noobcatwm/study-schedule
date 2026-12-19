// 離線快取：程式檔「有網路先抓最新、抓不到才用存起來的」，字型則「先用存起來的、背景更新」。
// 更新版本時只要改 version.js，舊的快取會在啟用時被清掉。
// 版本號從 version.js 讀（網頁也用同一個檔案），改版只要改那一個檔案。
// 瀏覽器檢查 service worker 有沒有更新時，也會比對 importScripts 進來的檔案，所以改了 version.js 就會觸發更新。
try { importScripts('version.js'); } catch (e) { /* 讀不到就用備用名稱 */ }
const CACHE = 'study-planner-' + (typeof APP_VERSION === 'string' ? APP_VERSION : 'dev');
const SHELL = [
  './', 'index.html', 'style.css',
  'version.js', 'fsrs.js', 'config-state.js', 'vocab-fsrs.js', 'extras.js', 'main.js', 'vocab-manage.js', 'vocab-quiz.js', 'vocab-scan.js', 'vocab-scan-edit.js',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => Promise.all(SHELL.map(url => cache.add(url).catch(() => { /* 缺一個檔不影響其他 */ }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Google 字型：先用快取，同時在背景更新
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(CACHE).then(cache =>
        cache.match(req).then(hit => {
          const fetching = fetch(req).then(res => { cache.put(req, res.clone()); return res; }).catch(() => hit);
          return hit || fetching;
        })
      )
    );
    return;
  }

  // 同網站的檔案：網路優先，離線時用快取（網頁導覽失敗就回首頁）
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
          return res;
        })
        .catch(() => caches.match(req).then(hit => hit || (req.mode === 'navigate' ? caches.match('index.html') : undefined)))
    );
  }
});
