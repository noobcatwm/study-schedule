// 離線快取：程式檔「有網路先抓最新、抓不到才用存起來的」，字型則「先用存起來的、背景更新」。
// 更新版本時把 CACHE 的版號一起改，舊的快取會在啟用時被清掉。
const CACHE = 'study-planner-v1.4.0';
const SHELL = [
  './', 'index.html', 'style.css',
  'config-state.js', 'extras.js', 'main.js', 'vocab-manage.js', 'vocab-quiz.js',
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
