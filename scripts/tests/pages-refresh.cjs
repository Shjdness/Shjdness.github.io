const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const routes = require('../../client/src/site-routes.json');
const base = new URL(process.env.WORKSPACE_QA_URL || 'http://127.0.0.1:4173');
assert.equal(base.hostname, '127.0.0.1', 'Use a local static preview');
const shell = readFileSync(resolve(process.env.LIFE_DIST || 'client/dist', 'index.html'), 'utf8');

(async () => {
    for (const route of [...Object.values(routes), '/404.html']) {
        const target = new URL(route + '?q=route-check', base);
        const response = await fetch(target, {redirect: 'manual'});
        const url = response.status === 301 ? new URL(response.headers.get('location'), target) : target;
        assert.equal(url.origin, base.origin);
        assert.equal(url.pathname, route + (response.status === 301 ? '/' : ''));
        assert.equal(url.search, target.search);
        const page = response.status === 301 ? await fetch(url, {redirect: 'error'}) : response;
        assert.equal(page.status, 200, route);
        assert.equal(await page.text(), shell, route);
        if (!route.endsWith('/') && route !== '/404.html') {
            const refresh = await fetch(new URL(route + '/', base), {redirect: 'error'});
            assert.equal(refresh.status, 200, route);
            assert.equal(await refresh.text(), shell, route);
        }
    }
    console.log('Verified static refresh and query preservation for', Object.keys(routes).length, 'routes');
})().catch(error => { console.error(error); process.exitCode = 1; });
