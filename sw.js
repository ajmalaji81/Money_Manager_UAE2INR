// Offline support: always try the network first, fall back to the saved copy.
const C='mm-v4',F=['./','index.html','styles.css','app.js','icons.js','config.js','manifest.webmanifest','icons/icon.svg'];
const FONTS=['https://fonts.googleapis.com','https://fonts.gstatic.com'];
self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(F.map(f=>new Request(f,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url),own=u.origin===location.origin;
  if(e.request.method!=='GET'||!(own||FONTS.includes(u.origin))||(own&&/\/(api|health)$/.test(u.pathname)))return;
  const saved=()=>caches.match(e.request).then(r=>r||(e.request.mode==='navigate'?caches.match('./'):undefined));
  const net=fetch(e.request).then(r=>{if(r.ok||r.type==='opaque'){const c=r.clone();e.waitUntil(caches.open(C).then(x=>x.put(e.request,c)))}return r});
  // on a very slow connection, show the saved copy after 4 seconds
  const slow=new Promise(done=>setTimeout(done,4000)).then(saved).then(r=>r||net);
  e.respondWith(Promise.race([net,slow]).then(r=>r.status>=500?saved().then(s=>s||r):r).catch(()=>saved().then(r=>r||Response.error())));
});
