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

test('open-profile lands on TikTok Studio, never the home page', () => {
    // Có tài khoản cứ vào trang chủ là bị TikTok đăng xuất và xoá phiên.
    const src = read('server.js');
    const start = src.indexOf("app.post('/api/open-profile'");
    assert.ok(start >= 0, 'open-profile route not found');
    const body = src.slice(start, src.indexOf('\n});', start));
    const gotos = [...body.matchAll(/page\.goto\('([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(gotos, ['https://www.tiktok.com/tiktokstudio']);
});

test('uploadVideo fills and reads schedules in the browser timezone, with no machine-timezone guard', () => {
    // Form đặt lịch của TikTok chạy theo múi giờ của trình duyệt (GPM theo IP của VPN), không theo đồng hồ máy.
    const src = read('server.js');
    const start = src.indexOf('async function uploadVideo(');
    assert.ok(start >= 0, 'uploadVideo not found');
    const body = src.slice(start);
    assert.match(body, /const scheduleZone = browser\.scheduleTimeZone \|\| null/);
    assert.equal(/requireMachineTimezone/.test(src), false);
    // Mọi chỗ điền/đọc giờ phải mang múi giờ đó, không được sót chỗ nào dùng giờ máy.
    for (const m of src.matchAll(/formatScheduleValue\([^;]*\);/g)) assert.match(m[0], /scheduleZone\)/, m[0]);
    assert.match(src, /parseScheduleValue\(defaultDate, defaultTime, new Date\(\), scheduleZone\)/);
    assert.match(src, /parseStudioScheduleLabel\(timeText, new Date\(\), timeZone\)/);
    assert.match(src, /checkExistingScheduledTime\(page, log, 5, scheduleZone\)/);
});
