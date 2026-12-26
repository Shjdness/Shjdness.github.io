const assert = require('node:assert/strict');
const {readFileSync, mkdirSync, copyFileSync} = require('node:fs');
const {resolve} = require('node:path');
const routes = Object.values(require('../client/src/site-routes.json'));
const dist = resolve(process.env.LIFE_DIST || 'client/dist');
const index = resolve(dist, 'index.html');

// Keep the public manifest in sync with Wouter. Dynamic routes use 404.html.
const source = readFileSync(resolve(__dirname, '../client/src/App.tsx'), 'utf8');
const fixed = [...source.matchAll(/<Route\w*\s+path=["'](\/[^"':*]*)["']/g)].map(match => match[1]);
assert.deepEqual([...routes].sort(), fixed.sort(), 'Update site-routes.json to match App.tsx');
assert.equal(new Set(routes).size, routes.length, 'Duplicate route');
for (const route of routes) assert.match(route, /^(?:\/|(?:\/[a-z-]+)+)$/);

copyFileSync(index, resolve(dist, '404.html'));
for (const route of routes) {
    if (route === '/') continue;
    const dir = resolve(dist, '.' + route);
    mkdirSync(dir, {recursive: true});
    copyFileSync(index, resolve(dir, 'index.html'));
}
console.log(routes.length, 'static routes and dynamic fallback ready');
