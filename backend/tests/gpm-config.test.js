import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    GPM_CONFIG_REL,
    loadTemplate,
    buildGpmConfig,
    encodeGpmConfig,
    decodeGpmConfig,
    readGpmConfig,
    writeGpmConfig,
    ensureGpmConfig,
    gpmLaunchArgs,
    applyProxyGeo,
    validateGpmConfig,
    utcOffsetMinutes,
    windowSizeFor
} from '../gpm-config.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gpm-config-'));

// Bộ sinh số giả ngẫu nhiên có seed, để test lặp lại được.
function seeded(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const template = loadTemplate('darwin');
const build = (seed, extra = {}) => buildGpmConfig({
    template, kernelVersion: '157.0.8103.39', profileName: 'kenh-a',
    random: seeded(seed), machineTimeZone: 'Asia/Ho_Chi_Minh', ...extra
});
const seedsOf = (cfg) => ({
    audio: cfg.gpm.audio.noise,
    canvas: cfg.gpm.canvas.noiseToken,
    clientRect: cfg.gpm.clientRect.noiseToken,
    webgl: cfg.gpm.webgl.noiseToken
});

test('GPM_CONFIG_REL points at Default/GPMSoft/gpm_fg.dat', () => {
    assert.equal(GPM_CONFIG_REL, path.join('Default', 'GPMSoft', 'gpm_fg.dat'));
});

test('loadTemplate fails loudly for a platform without a template', () => {
    assert.throws(() => loadTemplate('linux'), /gpm-default-config\.linux\.json[\s\S]*make-gpm-template/);
});

test('buildGpmConfig fills identity fields and keeps the UA empty', () => {
    const cfg = build(1);
    assert.equal(cfg.gpm.name, 'kenh-a');
    assert.equal(cfg.gpm.brand.version, '157.0.8103.39');
    assert.equal(cfg.gpm.userAgent, '');
    assert.equal(cfg.gpm.timezone, 'Asia/Ho_Chi_Minh');
});

test('buildGpmConfig defaults the timezone to the machine, never empty', () => {
    const cfg = buildGpmConfig({ template, kernelVersion: '157.0.8103.39', profileName: 'x' });
    assert.equal(cfg.gpm.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.notEqual(cfg.gpm.timezone, '');
});

test('buildGpmConfig draws per-profile seeds in range', () => {
    const s = seedsOf(build(1));
    assert.ok(s.audio > -2 && s.audio < 2, `audio.noise ${s.audio}`);
    for (const key of ['canvas', 'clientRect', 'webgl']) {
        assert.ok(Number.isInteger(s[key]) && s[key] > 0, `${key} ${s[key]}`);
    }
});

test('buildGpmConfig gives different seeds for different randomness', () => {
    const a = seedsOf(build(1));
    const b = seedsOf(build(2));
    for (const key of Object.keys(a)) assert.notEqual(a[key], b[key], key);
});

test('buildGpmConfig does not mutate the template', () => {
    const before = JSON.stringify(template);
    build(3);
    assert.equal(JSON.stringify(template), before);
});

test('encode/decode round-trips and decode rejects garbage', () => {
    const cfg = build(4);
    assert.deepEqual(decodeGpmConfig(encodeGpmConfig(cfg)), cfg);
    assert.throws(() => decodeGpmConfig('%%%'));
    assert.throws(() => decodeGpmConfig(Buffer.from('not json').toString('base64')));
    assert.throws(() => decodeGpmConfig(Buffer.from('{"other":1}').toString('base64')));
});

test('readGpmConfig returns null when the file does not exist', () => {
    assert.equal(readGpmConfig(tmp()), null);
});

test('readGpmConfig throws naming the file when it is empty or truncated', () => {
    for (const content of ['', encodeGpmConfig(build(5)).slice(0, 40)]) {
        const dir = tmp();
        const file = path.join(dir, GPM_CONFIG_REL);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
        assert.throws(() => readGpmConfig(dir), (err) => err.message.includes(file) && err.message.includes('xoá file này'));
    }
});

test('writeGpmConfig writes atomically and leaves no temp file', () => {
    const dir = tmp();
    const cfg = build(6);
    writeGpmConfig(dir, cfg);
    assert.deepEqual(readGpmConfig(dir), cfg);
    const left = fs.readdirSync(path.join(dir, 'Default', 'GPMSoft'));
    assert.deepEqual(left, ['gpm_fg.dat']);
});

test('ensureGpmConfig creates once and keeps the identity afterwards', () => {
    const dir = tmp();
    const opts = { template, kernelVersion: '157.0.8103.39', profileName: 'kenh-a', machineTimeZone: 'Asia/Ho_Chi_Minh' };
    const first = ensureGpmConfig(dir, { ...opts, random: seeded(7) });
    const second = ensureGpmConfig(dir, { ...opts, random: seeded(8) });
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.deepEqual(seedsOf(second.config), seedsOf(first.config));
});

test('ensureGpmConfig keeps seeds and updates brand.version on a core upgrade', () => {
    const dir = tmp();
    const opts = { template, profileName: 'kenh-a', machineTimeZone: 'Asia/Ho_Chi_Minh' };
    const first = ensureGpmConfig(dir, { ...opts, kernelVersion: '157.0.8103.39', random: seeded(9) });
    const upgraded = ensureGpmConfig(dir, { ...opts, kernelVersion: '160.0.1.2', random: seeded(10) });
    assert.equal(upgraded.created, false);
    assert.equal(upgraded.config.gpm.brand.version, '160.0.1.2');
    assert.deepEqual(seedsOf(upgraded.config), seedsOf(first.config));
    assert.equal(readGpmConfig(dir).gpm.brand.version, '160.0.1.2');
});

test('gpmLaunchArgs adds the machine-id flag and --lang=en without Preferences', () => {
    const args = gpmLaunchArgs(tmp());
    assert.ok(args.includes('--gpm-disable-machine-id'));
    assert.ok(args.includes('--lang=en'));
});

test('gpmLaunchArgs takes --lang from intl.selected_languages in Preferences', () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Default', 'Preferences'), JSON.stringify({ intl: { selected_languages: 'vi-VN,en' } }));
    assert.ok(gpmLaunchArgs(dir).includes('--lang=vi'));
});

test('applyProxyGeo aligns timezone, geo and WebRTC to the exit IP', () => {
    const cfg = build(11);
    const geo = { timezone: 'Asia/Bangkok', lat: 21.03652, lon: 105.82684, ip: '183.80.85.59' };
    assert.equal(applyProxyGeo(cfg, geo), true);
    assert.equal(cfg.gpm.timezone, 'Asia/Bangkok');
    assert.equal(cfg.gpm.geo_location.mode, 'fake');
    assert.equal(cfg.gpm.geo_location.latitude, 2103652);
    assert.equal(cfg.gpm.geo_location.longitude, 10582684);
    assert.equal(cfg.gpm.geo_location.accuracy, 100);
    assert.equal(cfg.gpm.webRTC.publicIP, '183.80.85.59');
    assert.equal(cfg.gpm.webRTC.mode, 'fake');
    assert.equal(applyProxyGeo(cfg, geo), false);
});

test('validateGpmConfig reports a version mismatch and invalid modes as errors', () => {
    const cfg = build(12);
    assert.deepEqual(validateGpmConfig(cfg, { kernelVersion: '157.0.8103.39' }).errors, []);
    assert.ok(validateGpmConfig(cfg, { kernelVersion: '160.0.1.2' }).errors.some((e) => e.includes('brand.version')));
    cfg.gpm.canvas.mode = 'custom';
    assert.ok(validateGpmConfig(cfg, { kernelVersion: '157.0.8103.39' }).errors.some((e) => e.includes('canvas.mode')));
});

test('validateGpmConfig warns about fake geo without timezone and fake WebRTC without IP', () => {
    const cfg = build(13);
    cfg.gpm.geo_location.mode = 'fake';
    cfg.gpm.timezone = '';
    cfg.gpm.webRTC.mode = 'fake';
    cfg.gpm.webRTC.publicIP = '';
    const { errors, warnings } = validateGpmConfig(cfg, { kernelVersion: '157.0.8103.39' });
    assert.deepEqual(errors, []);
    assert.ok(warnings.some((w) => w.includes('timezone')));
    assert.ok(warnings.some((w) => w.includes('publicIP')));
});

test('utcOffsetMinutes handles fixed and DST zones', () => {
    assert.equal(utcOffsetMinutes('Asia/Bangkok'), 420);
    assert.equal(utcOffsetMinutes('America/Los_Angeles', new Date('2026-01-15T12:00:00Z')), -480);
    assert.equal(utcOffsetMinutes('America/Los_Angeles', new Date('2026-07-15T12:00:00Z')), -420);
});

test('windowSizeFor is deterministic, varied and at least 1280x720', () => {
    const pool = ['1280x800', '1366x820', '1440x860', '1512x900'];
    const sizes = Array.from({ length: 10 }, (_, i) => windowSizeFor(`profile-${i}`));
    assert.deepEqual(windowSizeFor('abc'), windowSizeFor('abc'));
    assert.ok(new Set(sizes.map((s) => `${s.width}x${s.height}`)).size >= 2);
    for (const s of sizes) {
        assert.ok(pool.includes(`${s.width}x${s.height}`));
        assert.ok(s.width >= 1280 && s.height >= 720);
    }
});
