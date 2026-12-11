/**
 * Chờ TikTok tải xong video (nút Post bấm được), có trần để không giữ luồng mãi.
 *
 * Đêm 2026-12-06, TT_user4025441652361 kẹt 45 phút: hộp thoại "Discard this
 * post?" đóng rồi lại hiện, 247 lần, và vòng "max 20 phút" cũ đếm 600 lượt dò
 * ~11 giây mỗi lượt nên trần thật gần 110 phút. Trong lúc đó vòng chạy kế tiếp
 * đứng chờ theo.
 *
 * Ngưỡng 5 lần lấy từ log: trong 152.605 lượt tải xong bình thường, chỉ 7 lượt
 * thấy hộp thoại này (6 lượt một lần, 1 lượt bảy lần).
 */
export const UPLOAD_WAIT_TIMEOUT_MS = 20 * 60 * 1000;
export const MAX_DISCARD_DIALOGS = 5;

/**
 * Tải lỗi thì TikTok hiện popup hai nút Replace / Retry. Trước đây không ai bấm
 * nó, mà nút Post vẫn bật, nên lượt chạy tưởng đã tải xong rồi hỏng ở các khâu
 * sau (log 2026-12-06/07: 50/56 video gặp popup này không đăng được).
 */
export const MAX_UPLOAD_RETRIES = 3;

// Nhận diện popup tải lỗi bằng đúng cặp nút Replace + Retry.
export function findRetryDialog(page) {
    const button = (name) => page.getByRole('button', { name, exact: true });
    const dialog = page.locator('div.TUXModal, div[role="dialog"]')
        .filter({ has: button('Replace') })
        .filter({ has: button('Retry') })
        .first();
    return { dialog, retryButton: dialog.locator(button('Retry')) };
}

export class UploadStuckError extends Error {
    constructor(message) {
        super(message);
        this.name = 'UploadStuckError';
    }
}

export async function waitForUploadReady({ sleep, hasDiscardDialog, hasRetryDialog, clickRetry, dismiss, isReady, now = Date.now }) {
    const deadline = now() + UPLOAD_WAIT_TIMEOUT_MS;
    let discardDialogs = 0;
    let uploadRetries = 0;

    while (now() < deadline) {
        await sleep();

        // Phải dò trước dismiss(), vì dismiss() đóng mất hộp thoại.
        if (await hasDiscardDialog()) discardDialogs++;
        if (discardDialogs > MAX_DISCARD_DIALOGS) {
            throw new UploadStuckError(
                `Hộp thoại "Discard this post?" hiện lại quá ${MAX_DISCARD_DIALOGS} lần, bỏ lượt này. Video vẫn nằm trong thư mục.`
            );
        }

        await dismiss();

        if (await hasRetryDialog()) {
            if (uploadRetries >= MAX_UPLOAD_RETRIES) {
                throw new UploadStuckError(
                    `Đã bấm Retry ${MAX_UPLOAD_RETRIES} lần mà video vẫn tải lỗi, bỏ lượt này. Video vẫn nằm trong thư mục.`
                );
            }
            uploadRetries++;
            await clickRetry(uploadRetries);
            continue;
        }

        if (await isReady()) return;
    }

    throw new UploadStuckError(
        `Quá ${UPLOAD_WAIT_TIMEOUT_MS / 60000} phút mà video chưa tải xong, bỏ lượt này. Video vẫn nằm trong thư mục.`
    );
}
