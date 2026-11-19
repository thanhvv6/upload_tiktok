import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { wantsGpm, prepareGpmProfile, launchProfileBrowser, cleanSingletonLock } from '../browser-launch.js';
import { loadTemplate, readGpmConfig, writeGpmConfig, GPM_CONFIG_REL } from '../gpm-config.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'browser-launch-'));
const CORE = { name: 'ChromiumCore_v157', number: 157, version: '157.0.8103.39', exe: '/fake/ChromiumCore_v157/Google Chrome' };
const MACHINE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const machineOffset = () => -new Date().getTimezoneOffset();
// Một múi giờ chắc chắn lệch với máy đang chạy test.
const FOREIGN_TZ = machineOffset() === 840 ? 'Pacific/Midway' : 'Pacific/Kiritimati';
const geoIn = (timezone) => ({ geo: { timezone, lat: 21.03652, lon: 105.82684, ip: '183.80.85.59', countryCode: 'VN' }, cached: false });

function fakeChromium() {
    const calls = [];
    return { calls, launchPersistentContext: async (dir, options) => { calls.push({ dir, options }); return { fake: true }; } };
}

function deps(extra = {}) {
    const logs = [];
    return {
        logs,
        chromium: fakeChromium(),
        pickCore: () => CORE,
        loadTemplate: () => loadTemplate('darwin'),
        resolveGeo: async () => null,
        log: (msg) => logs.push(msg),
        ...extra
    };
}

const baseOptions = (extra = {}) => ({ headless: false, args: ['--disable-blink-features=AutomationControlled'], ...extra });
const PROXY = { server: 'http://1.2.3.4:8080', username: 'u', password: 'p' };

test('wantsGpm is true only for use_gpm = 1', () => {
    assert.equal(wantsGpm({ use_gpm: 1 }), true);
    assert.equal(wantsGpm({ use_gpm: '1' }), true);
    assert.equal(wantsGpm({ use_gpm: 0 }), false);
    assert.equal(wantsGpm({}), false);
    assert.equal(wantsGpm(null), false);
});

test('non-GPM profile launches with its options untouched and no config file', async () => {
    const dir = tmp();
    const d = deps();
    const options = baseOptions();
    const snapshot = structuredClone(options);
    const ctx = await launchProfileBrowser(dir, { name: 'a', use_gpm: 0 }, options, d);
    assert.deepEqual(ctx, { fake: true });
    assert.equal(d.chromium.calls.length, 1);
    assert.equal(d.chromium.calls[0].options, options);
    assert.deepEqual(options, snapshot);
    assert.equal(fs.existsSync(path.join(dir, GPM_CONFIG_REL)), false);
});

test('launchProfileBrowser removes stale Singleton locks before launching', async () => {
    const dir = tmp();
    for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) fs.writeFileSync(path.join(dir, f), '');
    await launchProfileBrowser(dir, { name: 'a' }, baseOptions(), deps());
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('Singleton')), []);
});

test('a live SingletonLock (another Chromium has the profile open) refuses the launch and keeps the lock', async () => {
    const dir = tmp();
    const lock = path.join(dir, 'SingletonLock');
    fs.symlinkSync(`${os.hostname()}-4242`, lock);
    const d = deps({ isPidAlive: (pid) => pid === 4242 });
    await assert.rejects(launchProfileBrowser(dir, { name: 'a' }, baseOptions(), d), /đang mở/);
    assert.equal(d.chromium.calls.length, 0);
    assert.equal(fs.readlinkSync(lock), `${os.hostname()}-4242`);
});

test('a SingletonLock whose process is gone is removed and the launch proceeds', async () => {
    const dir = tmp();
    fs.symlinkSync(`${os.hostname()}-4242`, path.join(dir, 'SingletonLock'));
    const d = deps({ isPidAlive: () => false });
    await launchProfileBrowser(dir, { name: 'a' }, baseOptions(), d);
    assert.equal(d.chromium.calls.length, 1);
    assert.equal(fs.existsSync(path.join(dir, 'SingletonLock')), false);
});

test('two concurrent launches of the same profile: the second is refused', async () => {
    const dir = tmp();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const slow = { calls: [], launchPersistentContext: async (d, o) => { slow.calls.push(o); await gate; return { fake: true }; } };
    const first = launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions(), deps({ chromium: slow }));
    await assert.rejects(launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions(), deps({ chromium: slow })), /đang mở/);
    release();
    await first;
    assert.equal(slow.calls.length, 1);
    // Sau khi lượt đầu xong thì mở lại được.
    await launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions(), deps({ chromium: slow }));
});

test('profile pinned to a core launches on that core, not the newest', async () => {
    const OLD = { name: 'ChromiumCore_v140', number: 140, version: '140.0.0.1', exe: '/fake/ChromiumCore_v140/Google Chrome' };
    const d = deps({ findCoreByName: (name) => (name === OLD.name ? OLD : null) });
    const dir = tmp();
    await launchProfileBrowser(dir, { name: 'a', use_gpm: 1, gpm_core: OLD.name }, baseOptions(), d);
    assert.equal(d.chromium.calls[0].options.executablePath, OLD.exe);
    assert.equal(readGpmConfig(dir).gpm.brand.version, OLD.version);
});

test('profile pinned to a core that is no longer installed fails loudly, no fallback', async () => {
    const d = deps({ findCoreByName: () => null });
    await assert.rejects(
        launchProfileBrowser(tmp(), { name: 'a', use_gpm: 1, gpm_core: 'ChromiumCore_v140' }, baseOptions(), d),
        /ChromiumCore_v140/
    );
    assert.equal(d.chromium.calls.length, 0);
});

test('GPM core without a readable version fails loudly and never launches', async () => {
    const d = deps({ pickCore: () => ({ ...CORE, version: null }) });
    await assert.rejects(launchProfileBrowser(tmp(), { name: 'a', use_gpm: 1 }, baseOptions(), d), /version/);
    assert.equal(d.chromium.calls.length, 0);
});

test('cleanSingletonLock tolerates a missing directory', () => {
    assert.doesNotThrow(() => cleanSingletonLock(path.join(tmp(), 'absent')));
});

test('GPM profile launches on the core with GPM flags, real window and a config file', async () => {
    const dir = tmp();
    const d = deps();
    const options = baseOptions({ viewport: { width: 1280, height: 720 } });
    await launchProfileBrowser(dir, { name: 'kenh-a', use_gpm: 1 }, options, d);
    const used = d.chromium.calls[0].options;
    assert.equal(used.executablePath, CORE.exe);
    assert.ok(used.args.includes('--gpm-disable-machine-id'));
    assert.ok(used.args.includes('--disable-blink-features=AutomationControlled'));
    assert.ok(used.args.some((a) => /^--window-size=\d+,\d+$/.test(a)));
    assert.ok(used.args.some((a) => a.startsWith('--lang=')));
    assert.equal(used.viewport, null);
    const cfg = readGpmConfig(dir);
    assert.equal(cfg.gpm.brand.version, CORE.version);
    assert.equal(cfg.gpm.name, 'kenh-a');
});

test('GPM profile with no core installed fails loudly and never launches', async () => {
    const d = deps({ pickCore: () => null });
    await assert.rejects(launchProfileBrowser(tmp(), { name: 'a', use_gpm: 1 }, baseOptions(), d), /GPM/);
    assert.equal(d.chromium.calls.length, 0);
});

test('GPM profile with no template fails loudly and never launches', async () => {
    const d = deps({ loadTemplate: () => loadTemplate('linux') });
    await assert.rejects(launchProfileBrowser(tmp(), { name: 'a', use_gpm: 1 }, baseOptions(), d), /make-gpm-template/);
    assert.equal(d.chromium.calls.length, 0);
});

test('GPM profile with a corrupt config fails loudly and keeps the file', async () => {
    const dir = tmp();
    const file = path.join(dir, GPM_CONFIG_REL);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'garbage');
    const d = deps();
    await assert.rejects(launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions(), d), /xoá file này/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'garbage');
    assert.equal(d.chromium.calls.length, 0);
});

test('proxy geo is applied and written to the config', async () => {
    const dir = tmp();
    const d = deps({ resolveGeo: async () => geoIn('Asia/Bangkok') });
    await launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions({ proxy: PROXY }), d);
    const cfg = readGpmConfig(dir);
    assert.equal(cfg.gpm.timezone, 'Asia/Bangkok');
    assert.equal(cfg.gpm.webRTC.mode, 'fake');
    assert.equal(cfg.gpm.webRTC.publicIP, '183.80.85.59');
});

test('proxy present but geo unresolved with no cache fails loudly', async () => {
    const d = deps({ resolveGeo: async () => null });
    await assert.rejects(launchProfileBrowser(tmp(), { name: 'a', use_gpm: 1 }, baseOptions({ proxy: PROXY }), d), /proxy/);
    assert.equal(d.chromium.calls.length, 0);
});

test('cached geo is enough to launch', async () => {
    const d = deps({ resolveGeo: async () => ({ ...geoIn('Asia/Bangkok'), cached: true }) });
    await launchProfileBrowser(tmp(), { name: 'a', use_gpm: 1 }, baseOptions({ proxy: PROXY }), d);
    assert.equal(d.chromium.calls.length, 1);
});

test('launch without proxy after proxy alignment keeps config and warns', async () => {
    const dir = tmp();
    await launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions({ proxy: PROXY }), deps({ resolveGeo: async () => geoIn('Asia/Bangkok') }));
    const before = fs.readFileSync(path.join(dir, GPM_CONFIG_REL), 'utf8');
    const d = deps();
    await launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions(), d);
    assert.equal(fs.readFileSync(path.join(dir, GPM_CONFIG_REL), 'utf8'), before);
    assert.ok(d.logs.some((m) => m.includes('proxy')), d.logs.join('\n'));
    assert.equal(d.chromium.calls.length, 1);
});

test('requireMachineTimezone refuses a timezone whose offset differs from the machine', async () => {
    const d = deps({ resolveGeo: async () => geoIn(FOREIGN_TZ), requireMachineTimezone: true });
    await assert.rejects(launchProfileBrowser(tmp(), { name: 'a', use_gpm: 1 }, baseOptions({ proxy: PROXY }), d), /múi giờ/);
    assert.equal(d.chromium.calls.length, 0);
});

test('requireMachineTimezone accepts the machine timezone', async () => {
    const d = deps({ resolveGeo: async () => geoIn(MACHINE_TZ), requireMachineTimezone: true });
    await launchProfileBrowser(tmp(), { name: 'a', use_gpm: 1 }, baseOptions({ proxy: PROXY }), d);
    assert.equal(d.chromium.calls.length, 1);
});

test('requireMachineTimezone skips the check when the config timezone is empty', async () => {
    const dir = tmp();
    await launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions(), deps());
    const cfg = readGpmConfig(dir);
    cfg.gpm.timezone = '';
    writeGpmConfig(dir, cfg);
    const d = deps({ requireMachineTimezone: true });
    await launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions(), d);
    assert.equal(d.chromium.calls.length, 1);
});

test('foreign timezone is fine without requireMachineTimezone', async () => {
    const d = deps({ resolveGeo: async () => geoIn(FOREIGN_TZ) });
    await launchProfileBrowser(tmp(), { name: 'a', use_gpm: 1 }, baseOptions({ proxy: PROXY }), d);
    assert.equal(d.chromium.calls.length, 1);
});

test('second launch keeps the same seeds and window size', async () => {
    const dir = tmp();
    const d1 = deps();
    await launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions(), d1);
    const first = readGpmConfig(dir);
    const d2 = deps();
    await launchProfileBrowser(dir, { name: 'a', use_gpm: 1 }, baseOptions(), d2);
    const second = readGpmConfig(dir);
    assert.equal(second.gpm.audio.noise, first.gpm.audio.noise);
    assert.equal(second.gpm.canvas.noiseToken, first.gpm.canvas.noiseToken);
    const size = (calls) => calls[0].options.args.find((a) => a.startsWith('--window-size='));
    assert.equal(size(d2.chromium.calls), size(d1.chromium.calls));
});

test('prepareGpmProfile reports the core and whether the config was created', async () => {
    const dir = tmp();
    const r1 = await prepareGpmProfile(dir, { name: 'a', use_gpm: 1 }, baseOptions(), deps());
    const r2 = await prepareGpmProfile(dir, { name: 'a', use_gpm: 1 }, baseOptions(), deps());
    assert.equal(r1.core, CORE);
    assert.equal(r1.created, true);
    assert.equal(r2.created, false);
});
