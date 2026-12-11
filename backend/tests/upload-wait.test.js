import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

import { waitForUploadReady, UploadStuckError, findRetryDialog } from '../upload-wait.js';

// Đồng hồ giả: mỗi lượt sleep tiến đúng stepMs, để test 20 phút chạy tức thì.
function harness({ stepMs = 11000, readyAt = Infinity, discardAt = () => false, retryAt = () => false } = {}) {
    let clock = 0;
    let polls = 0;
    let dismissed = 0;
    let retries = 0;
    return {
        stats: () => ({ clock, polls, dismissed, retries }),
        deps: {
            now: () => clock,
            sleep: async () => { clock += stepMs; polls++; },
            hasDiscardDialog: async () => discardAt(polls),
            dismiss: async () => { dismissed++; },
            hasRetryDialog: async () => retryAt(polls),
            clickRetry: async () => { retries++; },
            isReady: async () => polls >= readyAt,
        },
    };
}

test('trả về ngay khi nút Post sẵn sàng', async () => {
    const h = harness({ readyAt: 3 });
    await waitForUploadReady(h.deps);
    assert.equal(h.stats().polls, 3);
});

test('hộp thoại "Discard this post?" lặp quá 5 lần thì dừng', async () => {
    const h = harness({ discardAt: () => true });
    await assert.rejects(waitForUploadReady(h.deps), (err) => {
        assert.ok(err instanceof UploadStuckError);
        assert.match(err.message, /Discard this post/);
        return true;
    });
    assert.equal(h.stats().polls, 6);
});

test('hộp thoại hiện đúng 5 lần rồi upload xong thì vẫn đạt', async () => {
    const h = harness({ readyAt: 8, discardAt: (n) => n <= 5 });
    await waitForUploadReady(h.deps);
    assert.equal(h.stats().polls, 8);
});

// Trần phải tính theo đồng hồ: vòng cũ đếm 600 lượt và ghi "max 20 phút",
// nhưng mỗi lượt tốn ~11 giây nên thực tế chờ gần 110 phút.
test('quá 20 phút thật thì dừng, dù mỗi lượt dò chậm', async () => {
    const h = harness({ stepMs: 11000 });
    await assert.rejects(waitForUploadReady(h.deps), UploadStuckError);
    const { clock } = h.stats();
    assert.ok(clock >= 20 * 60000 && clock < 20 * 60000 + 11000, `clock=${clock}`);
});

// Popup tải lỗi (nút Replace / Retry): nút Post vẫn bật trong lúc popup hiện,
// nên không được coi là tải xong.
test('popup Retry hiện thì bấm Retry, chưa coi là tải xong', async () => {
    const h = harness({ readyAt: 1, retryAt: (n) => n <= 2 });
    await waitForUploadReady(h.deps);
    assert.equal(h.stats().retries, 2);
    assert.equal(h.stats().polls, 3);
});

test('bấm Retry 3 lần mà popup vẫn hiện thì dừng', async () => {
    const h = harness({ readyAt: 1, retryAt: () => true });
    await assert.rejects(waitForUploadReady(h.deps), (err) => {
        assert.ok(err instanceof UploadStuckError);
        assert.match(err.message, /Retry/);
        return true;
    });
    assert.equal(h.stats().retries, 3);
});

// UploadStuckError phải xuyên qua cả hai catch của uploadVideo, nếu không thì
// lượt chạy lết tiếp xuống bấm Post hoặc thử lại thêm 3 lần và vẫn giữ luồng.
test('uploadVideo ném tiếp UploadStuckError ở cả hai catch', () => {
    const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('async function uploadVideo('));
    assert.match(body, /await waitForUploadReady\(/);
    assert.match(body, /isBrowserGone\(e\) \|\| e instanceof UploadStuckError\) throw e;/);
    assert.match(body, /isBrowserGone\(videoErr\) \|\| videoErr instanceof UploadStuckError\) throw videoErr;/);
});

// Nút của TikTok để chữ trong thẻ con. Bản đầu dùng button:text-is() nên không
// khớp lần nào, và test với hàm giả không thể phát hiện -- phải dò trên DOM thật.
test('nhận ra popup "Couldn’t upload" và bấm đúng nút Retry', async () => {
    const btn = (t) => `<button onclick="window.clicked='${t}'"><div><div>${t}</div></div></button>`;
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        await page.setContent(`<div class="TUXModal" role="dialog"><h2>Couldn’t upload</h2>${btn('Replace')}${btn('Retry')}</div>`);
        const { dialog, retryButton } = findRetryDialog(page);
        assert.equal(await dialog.isVisible(), true);
        await retryButton.click({ timeout: 2000 });
        assert.equal(await page.evaluate(() => window.clicked), 'Retry');

        await page.setContent(`<div class="TUXModal">${btn('Cancel')}${btn('Retry')}</div>`);
        assert.equal(await findRetryDialog(page).dialog.isVisible(), false);
    } finally {
        await browser.close();
    }
});
