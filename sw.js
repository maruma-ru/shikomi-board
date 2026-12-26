// DANDORI の画面ファイルをキャッシュして、通信が不安定でも画面が開けるようにする。
// データ（Supabase）はキャッシュしない。
// 更新したら CACHE の番号と、index.html の ?v= の番号を上げる。
const CACHE = "shikomi-v17";
const SHELL = ["./", "index.html", "app.css?v=10", "app.js?v=10", "config.js?v=10", "manifest.webmanifest",
               "icons/icon-192.png", "icons/logo-mark.svg", "icons/apple-touch-icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, {cache: "reload"}))))
    .then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// network first, and never answer from the browser's own HTTP cache for our files
// (GitHub Pages lets browsers keep files for 10 minutes, which hid updates)
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const cdn = url.hostname === "cdn.jsdelivr.net" || url.hostname.endsWith("fonts.googleapis.com") || url.hostname.endsWith("fonts.gstatic.com");
  if (!sameOrigin && !cdn) return;
  const fresh = sameOrigin ? fetch(req, {cache: "no-cache"}) : fetch(req);
  e.respondWith(
    fresh.then(res => {
      if (res.ok || res.type === "opaque") { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then(r => r || caches.match("index.html")))
  );
});
