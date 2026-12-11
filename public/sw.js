const VERSION = 'fieldboard-shell-v1';
self.addEventListener('install', event => event.waitUntil((async () => {
  const response = await fetch('/', {cache:'reload'});
  if (!response.ok) throw Error('Shell not available');
  const text = await response.clone().text();
  const paths = [...text.matchAll(/(?:src|href)="(\/assets\/[^"\s]+)"/g)].map(m=>m[1]);
  const cache = await caches.open(VERSION);
  await cache.put('/', response);
  await cache.addAll(paths);
  await self.skipWaiting();
})()));
self.addEventListener('activate', event=>event.waitUntil((async()=> {
  const keys=await caches.keys();
  await Promise.all(keys.filter(key=>key.startsWith('fieldboard-shell-')&&key!==VERSION).map(k=>caches.delete(k)));
  await self.clients.claim();
})()));
self.addEventListener('fetch', event=>{
  const request=event.request, url=new URL(request.url);
  if (request.method!=='GET'||url.origin!==self.location.origin) return;
  if(request.mode==='navigate'&&url.pathname==='/') event.respondWith(fetch(request).catch(()=>caches.match('/')));
  else if(url.pathname.startsWith('/assets/')) event.respondWith(caches.match(request).then(cached=>cached||fetch(request)));
});
