// Construit la version web installable (iPhone, Android) dans dist-web/
import { cpSync, rmSync, readdirSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
const out = 'dist-web';
rmSync(out, { recursive: true, force: true });
cpSync('renderer', out, { recursive: true });
const files = [];
(function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else files.push(relative(out, p).split('\\').join('/')); } })(out);
const hash = createHash('sha1');
for (const f of files.sort()) hash.update(f).update(readFileSync(join(out, f)));
const version = JSON.parse(readFileSync('package.json', 'utf8')).version + '-' + hash.digest('hex').slice(0, 10);
const list = ['./', ...files.filter((f) => f !== 'sw.js')];
writeFileSync(join(out, 'sw.js'), `// Fonctionnement hors ligne (généré par tools/build_web.mjs)
const CACHE = 'echiquier-${version}';
const FILES = ${JSON.stringify(list)};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request)));
});
`);
writeFileSync(join(out, '.nojekyll'), '');
console.log(`dist-web prêt : ${files.length} fichiers, version ${version}`);
