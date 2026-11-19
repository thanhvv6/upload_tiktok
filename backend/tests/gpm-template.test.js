import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = path.join(__dirname, '..', 'gpm-default-config.darwin.json');

const raw = () => fs.readFileSync(TEMPLATE_PATH, 'utf8');
const gpm = () => JSON.parse(raw()).gpm;

// Mọi giá trị mode trong cây cấu hình, kèm đường dẫn để báo lỗi rõ.
function collectModes(node, at = 'gpm', out = []) {
    if (!node || typeof node !== 'object') return out;
    for (const [key, value] of Object.entries(node)) {
        if ((key === 'mode' || key === 'webglMetaMode') && typeof value === 'string') out.push([`${at}.${key}`, value]);
        else collectModes(value, `${at}.${key}`, out);
    }
    return out;
}

test('darwin template parses with a top-level gpm object', () => {
    assert.equal(typeof gpm(), 'object');
});

test('darwin template carries no personal or licence data', () => {
    const g = gpm();
    assert.equal(g.license.key, '');
    assert.equal(g.license.machineId, '');
    assert.equal(g.name, '');
    assert.equal(g.webRTC.publicIP, '');
    assert.equal(g.timezone, '');
    assert.equal(g.overlay_icon.short_title, '');
    assert.equal(g.proxyAuth.username, '');
    assert.equal(g.proxyAuth.password, '');
    assert.equal(g.geo_location.latitude, 0);
    assert.equal(g.geo_location.longitude, 0);
    assert.equal(raw().includes('TR-'), false);
});

test('darwin template uses only modes the core accepts', () => {
    for (const [where, mode] of collectModes(gpm())) {
        assert.ok(['real', 'noise', 'fake'].includes(mode), `${where} = ${mode}`);
    }
});

test('darwin template noises the per-profile groups and keeps the rest real', () => {
    const g = gpm();
    for (const group of ['canvas', 'webgl', 'clientRect', 'font', 'audio', 'navigator']) {
        assert.equal(g[group].mode, 'noise', group);
    }
    for (const group of ['screen', 'webRTC', 'geo_location']) {
        assert.equal(g[group].mode, 'real', group);
    }
});
