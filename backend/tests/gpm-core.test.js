import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { gpmCoreRoot, findGpmCores, pickGpmCore, isGpmKernel, findGpmCoreByName, listUsableGpmCores, resolveGpmSelection } from '../gpm-core.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gpm-core-'));
const touch = (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
};

// Cây thư mục giống bản cài GPMLoginGlobal trên macOS.
function makeDarwinCore(root, n, version) {
    const app = path.join(root, `ChromiumCore_v${n}`, 'chrome.app', 'Contents');
    touch(path.join(app, 'MacOS', 'Google Chrome'));
    if (version) {
        fs.mkdirSync(path.join(app, 'Frameworks', 'Google Chrome Framework.framework', 'Versions', version), { recursive: true });
    }
    return path.join(app, 'MacOS', 'Google Chrome');
}

// Cây thư mục giống bản cài GPMLogin trên Windows.
function makeWinCore(root, n, version) {
    const dir = path.join(root, `gpm_browser_chromium_core_${n}`);
    touch(path.join(dir, 'chrome.exe'));
    if (version) fs.mkdirSync(path.join(dir, version), { recursive: true });
    return path.join(dir, 'chrome.exe');
}

test('darwin: default root is under Application Support/GPMLoginGlobal/Browsers', () => {
    const root = gpmCoreRoot({ platform: 'darwin', env: {}, home: '/Users/x' });
    assert.equal(root, path.join('/Users/x', 'Library', 'Application Support', 'GPMLoginGlobal', 'Browsers'));
});

test('darwin: newest core first by number, with version from Frameworks/Versions', () => {
    const home = tmp();
    const root = path.join(home, 'Library', 'Application Support', 'GPMLoginGlobal', 'Browsers');
    const exe157 = makeDarwinCore(root, 157, '157.0.8103.39');
    makeDarwinCore(root, 9, null);

    const cores = findGpmCores({ platform: 'darwin', env: {}, home });
    assert.deepEqual(cores.map((c) => c.number), [157, 9]);
    assert.equal(cores[0].version, '157.0.8103.39');
    assert.equal(cores[0].exe, exe157);
    assert.ok(cores[0].exe.endsWith(path.join('Contents', 'MacOS', 'Google Chrome')));
    assert.equal(cores[0].name, 'ChromiumCore_v157');
    assert.equal(cores[1].version, null);
});

test('win32: version from the numbered subdirectory; firefox cores ignored', () => {
    const local = tmp();
    const root = path.join(local, 'Programs', 'GPMLogin', 'gpm_browser');
    const exe = makeWinCore(root, 142, '142.0.7444.163');
    touch(path.join(root, 'gpm_browser_firefox_core_1', 'firefox.exe'));

    const cores = findGpmCores({ platform: 'win32', env: { LOCALAPPDATA: local }, home: '/nowhere' });
    assert.equal(cores.length, 1);
    assert.equal(cores[0].number, 142);
    assert.equal(cores[0].version, '142.0.7444.163');
    assert.equal(cores[0].exe, exe);
});

test('GPM_BROWSER_DIR overrides the default root', () => {
    const custom = tmp();
    makeDarwinCore(custom, 200, '200.0.0.1');
    assert.equal(gpmCoreRoot({ platform: 'darwin', env: { GPM_BROWSER_DIR: custom }, home: '/Users/x' }), custom);
    const cores = findGpmCores({ platform: 'darwin', env: { GPM_BROWSER_DIR: custom }, home: '/Users/x' });
    assert.equal(cores[0].number, 200);
});

test('core folder without its executable is skipped', () => {
    const custom = tmp();
    fs.mkdirSync(path.join(custom, 'ChromiumCore_v150', 'chrome.app', 'Contents', 'MacOS'), { recursive: true });
    assert.deepEqual(findGpmCores({ platform: 'darwin', env: { GPM_BROWSER_DIR: custom } }), []);
});

test('missing root gives no cores and pickGpmCore returns null', () => {
    const opts = { platform: 'darwin', env: { GPM_BROWSER_DIR: path.join(tmp(), 'absent') } };
    assert.deepEqual(findGpmCores(opts), []);
    assert.equal(pickGpmCore(opts), null);
});

test('pickGpmCore returns the newest core', () => {
    const custom = tmp();
    makeDarwinCore(custom, 140, '140.0.0.1');
    makeDarwinCore(custom, 157, '157.0.8103.39');
    assert.equal(pickGpmCore({ platform: 'darwin', env: { GPM_BROWSER_DIR: custom } }).number, 157);
});

test('pickGpmCore skips a newer core whose version cannot be read (half-installed)', () => {
    const custom = tmp();
    makeDarwinCore(custom, 157, '157.0.8103.39');
    makeDarwinCore(custom, 158, null);
    assert.equal(pickGpmCore({ platform: 'darwin', env: { GPM_BROWSER_DIR: custom } }).number, 157);
});

test('findGpmCoreByName returns that exact core, or null when it is not installed', () => {
    const custom = tmp();
    makeDarwinCore(custom, 140, '140.0.0.1');
    makeDarwinCore(custom, 157, '157.0.8103.39');
    const opts = { platform: 'darwin', env: { GPM_BROWSER_DIR: custom } };
    assert.equal(findGpmCoreByName('ChromiumCore_v140', opts).version, '140.0.0.1');
    assert.equal(findGpmCoreByName('ChromiumCore_v999', opts), null);
    assert.equal(findGpmCoreByName('', opts), null);
});

test('listUsableGpmCores lists only fully installed cores, newest first', () => {
    const custom = tmp();
    makeDarwinCore(custom, 140, '140.0.0.1');
    makeDarwinCore(custom, 157, '157.0.8103.39');
    makeDarwinCore(custom, 158, null);
    const names = listUsableGpmCores({ platform: 'darwin', env: { GPM_BROWSER_DIR: custom } }).map((c) => c.name);
    assert.deepEqual(names, ['ChromiumCore_v157', 'ChromiumCore_v140']);
});

const CORE_157 = { name: 'ChromiumCore_v157', number: 157, version: '157.0.8103.39', exe: '/x' };
const finders = (cores) => ({
    find: (name) => cores.find((c) => c.name === name) ?? null,
    pick: () => cores.find((c) => c.version) ?? null
});

test('resolveGpmSelection: Playwright clears the core', () => {
    assert.deepEqual(resolveGpmSelection({ use_gpm: 0, gpm_core: 'ChromiumCore_v157' }, finders([CORE_157])), { ok: true, use_gpm: 0, gpm_core: null });
});

test('resolveGpmSelection: a chosen installed core is pinned', () => {
    assert.deepEqual(resolveGpmSelection({ use_gpm: 1, gpm_core: 'ChromiumCore_v157' }, finders([CORE_157])), { ok: true, use_gpm: 1, gpm_core: 'ChromiumCore_v157' });
});

test('resolveGpmSelection: GPM without a named core pins the newest usable core', () => {
    assert.deepEqual(resolveGpmSelection({ use_gpm: 1 }, finders([CORE_157])), { ok: true, use_gpm: 1, gpm_core: 'ChromiumCore_v157' });
});

test('resolveGpmSelection refuses a core that is missing or half-installed', () => {
    const missing = resolveGpmSelection({ use_gpm: 1, gpm_core: 'ChromiumCore_v999' }, finders([CORE_157]));
    assert.equal(missing.ok, false);
    assert.match(missing.error, /ChromiumCore_v999/);
    const half = resolveGpmSelection({ use_gpm: 1, gpm_core: 'ChromiumCore_v158' }, finders([{ ...CORE_157, name: 'ChromiumCore_v158', version: null }]));
    assert.equal(half.ok, false);
});

test('resolveGpmSelection refuses GPM when no core is installed', () => {
    const r = resolveGpmSelection({ use_gpm: 1 }, finders([]));
    assert.equal(r.ok, false);
    assert.match(r.error, /GPM Login/);
});

test('isGpmKernel recognises GPM core executables only', () => {
    assert.equal(isGpmKernel('/Users/x/Library/Application Support/GPMLoginGlobal/Browsers/ChromiumCore_v157/chrome.app/Contents/MacOS/Google Chrome'), true);
    assert.equal(isGpmKernel('C:\\Users\\x\\AppData\\Local\\Programs\\GPMLogin\\gpm_browser\\gpm_browser_chromium_core_142\\chrome.exe'), true);
    assert.equal(isGpmKernel('/usr/bin/chromium'), false);
    assert.equal(isGpmKernel(''), false);
});
