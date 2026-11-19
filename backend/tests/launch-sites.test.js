import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Mọi chỗ mở trình duyệt phải đi qua launchProfileBrowser, nếu không profile
// bật "Dùng GPM" sẽ lặng lẽ mở bằng Chromium thường ở đúng chỗ bị sót.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('server.js and stats-automation.mjs never call launchPersistentContext directly', () => {
    for (const file of ['server.js', 'stats-automation.mjs']) {
        assert.equal(/\.launchPersistentContext\(/.test(read(file)), false, file);
    }
});

test('uploadVideo launches with the machine-timezone guard', () => {
    const src = read('server.js');
    const start = src.indexOf('async function uploadVideo(');
    assert.ok(start >= 0, 'uploadVideo not found');
    const call = src.indexOf('launchProfileBrowser(', start);
    assert.ok(call >= 0, 'uploadVideo does not call launchProfileBrowser');
    const end = src.indexOf(';', call);
    assert.match(src.slice(call, end), /requireMachineTimezone:\s*true/);
});
