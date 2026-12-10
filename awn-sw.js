// Awn service worker v9 - network-first HTML/API, notifications
const CACHE='awn-v11';
const FILES=['index.html','awn-logo.webp','awn-splash.webp','manifest.webmanifest'];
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
// Push (Web Push needs VAPID keys on server; stub ready)
self.addEventListener('push',e=>{
  var d={title:'عون — خدامك',body:'عندك جديد في عون.'};
  try{ if(e.data) d=Object.assign(d,e.data.json()); }catch(err){}
  e.waitUntil(self.registration.showNotification(d.title,{body:d.body,icon:'awn-logo.webp',badge:'awn-logo.webp'}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(clients.matchAll({type:'window',includeControlled:true}).then(function(list){
    for(var c of list){ if('focus' in c) return c.focus(); }
    if(clients.openWindow) return clients.openWindow('index.html');
  }));
});
