// Run after the Vite production build. A route includes its static transitive
// dependencies only. The notebook preview assumes the list is already open.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {gzipSync} = require('node:zlib');
const {createHash} = require('node:crypto');
const dir = resolve(process.env.LIFE_DIST || 'client/dist');
const read = file => readFileSync(resolve(dir,file));
const manifest = JSON.parse(read('offline/build.json'));
const html = read('index.html').toString();
assert(!/<link[^>]*href=["']https?:[^>]*rel=["']stylesheet|<link[^>]*rel=["']stylesheet[^>]*href=["']https?:/i.test(html),'Blocking external stylesheet');
assert(html.includes('/'+manifest['index.html'].file),'Entry mismatch');

function files(route) {
  const start = Object.keys(manifest).find(key=>route===key||
    (manifest[key].isDynamicEntry && manifest[key].name===route));
  assert(start,'Missing route '+route);
  const all = new Set();
  function walk(key) {
    const part=manifest[key];
    if(all.has(part.file))return;
    all.add(part.file);
    for(const file of part.css||[])all.add(file);
    for(const next of part.imports||[])walk(next);
  }
  walk(start);
  return all;
}

const entry = files('index.html'), list = files('notes');
function measure(route,limit,preloaded=new Set()) {
  const items = [...files(route)].filter(file=>!preloaded.has(file));
  const bytes = items.reduce((sum,file)=>sum+gzipSync(read(file),{level:9}).length,0);
  console.log(route,(bytes/1024).toFixed(2),'KiB gzip /',limit,'KiB',items.length,'files');
  assert(bytes>0 && bytes<=limit*1024,'Invalid asset budget for '+route);
}
measure('index.html',150);
measure('notes',80,entry);
measure('note-preview',150,list);
measure('feed',160,entry);
assert(![...list].some(file=>/note-(?:image-)?editor-/.test(file)),'Eager editor');
const worker = read('sw.js').toString();
const {assets} = JSON.parse(worker.match(/^const BUILD = (.+);$/m)[1]);
for(const [file,integrity] of Object.entries(assets)){
  const bytes=read(file.slice(1));
  assert.equal(integrity,'sha256-'+createHash('sha256').update(bytes).digest('base64'),file);
}
for(const route of ['index.html','notes','note-editor','note-image-editor','note-file-library','note-preview','notes-backup','media-backup','life','backup','rss']){
  for(const file of files(route))assert(assets['/'+file],'Missing offline file '+file);
}
const avatars=['avatar','guest-avatar'];
for(const name of avatars){
  assert(!assets['/'+name+'.jpg'] && assets['/'+name+'-thumb.jpg'],'Use thumbnail '+name);
}
const total=avatars.reduce((n,name)=>n+read(name+'-thumb.jpg').length,0);
console.log('Avatars',(total/1024).toFixed(2),'KiB. Offline integrity checked for',Object.keys(assets).length,'files.');
assert(total<=40*1024);
