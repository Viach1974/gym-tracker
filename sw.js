// Increment for each release. Keep the previous shell until its windows close.
const prefix='gym-tracker-shell-';
const version=prefix+'4';
const root=self.registration.scope;
const shell=['index.html','drive.js','manifest.webmanifest','icon-192.png','icon-512.png']
  .map(path=>new URL(path,root).href);
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(version);
  await cache.addAll(shell.map(url=>new Request(url,{cache:'reload'})));
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys()){
    if(key.startsWith(prefix)&&key!==version)await caches.delete(key);
  }
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const req=event.request;
  if(req.method!=='GET')return;
  const url=new URL(req.url);
  url.search='';
  url.hash='';
  const target=url.href===root?shell[0]:url.href;
  if(!shell.includes(target))return;
  event.respondWith((async()=>{
    const cache=await caches.open(version);
    return await cache.match(target)||fetch(req);
  })());
});
