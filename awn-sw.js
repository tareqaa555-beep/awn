// Awn service worker v5 - network-first for HTML/API so updates appear immediately
const CACHE='awn-v5';
const FILES=['index.html','awn-logo.webp','manifest.webmanifest'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(keys=>Promise.all(keys.map(k=>k!==CACHE?caches.delete(k):null))).then(()=>self.clients&&self.clients.claim()));});
self.addEventListener('fetch',e=>{
  const url=e.request.url||'';
  if(url.indexOf('/api/')!==-1){ return; }
  if(e.request.mode==='navigate' || url.endsWith('.html') || url.endsWith('/')){
    e.respondWith(fetch(e.request).then(r=>{ const copy=r.clone(); caches.open(CACHE).then(c=>c.put('index.html',copy)); return r; }).catch(()=>caches.match(e.request).then(r=>r||caches.match('index.html'))));
    return;
  }
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)));
});
