import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { toAxiosProxy, fetchProxyGeo, resolveProxyGeo } from '../proxy-geo.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-geo-'));
const noSleep = async () => {};
const OK = { status: 'success', query: '183.80.85.59', timezone: 'Asia/Bangkok', lat: 21.03652, lon: 105.82684, countryCode: 'VN' };
const GEO = { timezone: 'Asia/Bangkok', lat: 21.03652, lon: 105.82684, ip: '183.80.85.59', countryCode: 'VN' };

// http giả: trả lần lượt từng phần tử của `script` (Error → reject).
function fakeHttp(script) {
    const calls = [];
    return {
        calls,
        get: async (url, config) => {
            calls.push({ url, config });
            const next = script[Math.min(calls.length - 1, script.length - 1)];
            if (next instanceof Error) throw next;
            return { data: next };
        }
    };
}

test('toAxiosProxy maps an http proxy with credentials', () => {
    assert.deepEqual(
        toAxiosProxy({ server: 'http://1.2.3.4:8080', username: 'u', password: 'p' }),
        { protocol: 'http', host: '1.2.3.4', port: 8080, auth: { username: 'u', password: 'p' } }
    );
    assert.deepEqual(toAxiosProxy({ server: 'http://1.2.3.4:8080' }), { protocol: 'http', host: '1.2.3.4', port: 8080 });
});

test('toAxiosProxy rejects socks and unparsable proxies', () => {
    assert.equal(toAxiosProxy({ server: 'socks5://1.2.3.4:1080' }), null);
    assert.equal(toAxiosProxy({ server: 'not a url' }), null);
    assert.equal(toAxiosProxy(null), null);
});

test('fetchProxyGeo queries ip-api through the proxy with an 8s timeout', async () => {
    const http = fakeHttp([OK]);
    const geo = await fetchProxyGeo({ server: 'http://1.2.3.4:8080' }, { http, sleep: noSleep });
    assert.deepEqual(geo, GEO);
    assert.equal(http.calls[0].url, 'http://ip-api.com/json/?fields=status,query,timezone,lat,lon,countryCode');
    assert.equal(http.calls[0].config.timeout, 8000);
    assert.equal(http.calls[0].config.proxy.host, '1.2.3.4');
});

test('fetchProxyGeo retries and succeeds on the third attempt', async () => {
    const http = fakeHttp([new Error('timeout'), new Error('reset'), OK]);
    assert.deepEqual(await fetchProxyGeo({ server: 'http://1.2.3.4:8080' }, { http, sleep: noSleep }), GEO);
    assert.equal(http.calls.length, 3);
});

test('fetchProxyGeo gives up after three failures, counting status=fail', async () => {
    const http = fakeHttp([new Error('timeout'), { status: 'fail' }, new Error('reset')]);
    assert.equal(await fetchProxyGeo({ server: 'http://1.2.3.4:8080' }, { http, sleep: noSleep }), null);
    assert.equal(http.calls.length, 3);
});

test('fetchProxyGeo returns null for socks without any request', async () => {
    const http = fakeHttp([OK]);
    assert.equal(await fetchProxyGeo({ server: 'socks5://1.2.3.4:1080' }, { http, sleep: noSleep }), null);
    assert.equal(http.calls.length, 0);
});

test('resolveProxyGeo caches per server|username and refetches when either changes', async () => {
    const dir = tmp();
    let fetches = 0;
    const fetchGeo = async () => { fetches++; return GEO; };
    const proxy = { server: 'http://1.2.3.4:8080', username: 'u', password: 'p' };

    assert.deepEqual(await resolveProxyGeo(dir, proxy, { fetchGeo }), { geo: GEO, cached: false });
    assert.ok(fs.existsSync(path.join(dir, 'Default', 'GPMSoft', 'proxy_geo.json')));
    assert.deepEqual(await resolveProxyGeo(dir, proxy, { fetchGeo }), { geo: GEO, cached: true });
    assert.equal(fetches, 1);

    await resolveProxyGeo(dir, { ...proxy, server: 'http://5.6.7.8:8080' }, { fetchGeo });
    await resolveProxyGeo(dir, { ...proxy, username: 'other' }, { fetchGeo });
    assert.equal(fetches, 3);
});

test('resolveProxyGeo returns null when the lookup fails and nothing is cached for that proxy', async () => {
    const dir = tmp();
    await resolveProxyGeo(dir, { server: 'http://1.2.3.4:8080' }, { fetchGeo: async () => GEO });
    assert.equal(await resolveProxyGeo(dir, { server: 'http://9.9.9.9:8080' }, { fetchGeo: async () => null }), null);
});
