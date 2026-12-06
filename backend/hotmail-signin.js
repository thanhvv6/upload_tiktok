// Đăng nhập Hotmail/Outlook để đọc mã TikTok, theo kiểu máy trạng thái: mỗi vòng
// đọc màn hình hiện tại, nhận ra đang ở màn nào rồi xử lý. Không phụ thuộc thứ
// tự các bước, vì Microsoft đổi màn tuỳ tài khoản (passkey, chọn cách đăng nhập,
// mã gửi về mail phụ, "Stay signed in?"...).
//
// Mã gửi về mail phụ @fviainboxes.com đọc được qua API công khai của trang đó.
// Mail phụ khác (vd Gmail) không đọc được: dừng chờ người nhập mã.

const FVIA_DOMAINS = new Set(['fviainboxes.com', 'fviadropinbox.com', 'fviamail.work', 'dropinboxes.com']);
const FVIA_BASE = 'https://fviainboxes.com';

export function splitEmail(email) {
    if (typeof email !== 'string') return null;
    const m = email.trim().toLowerCase().match(/^([^@\s]+)@([^@\s]+)$/);
    return m ? { username: m[1], domain: m[2] } : null;
}

export const isFviaEmail = (email) => FVIA_DOMAINS.has(splitEmail(email)?.domain);

/** "yu*****@gmail.com" khớp "yumekute92@gmail.com": cùng domain, phần đầu lộ ra khớp. */
export function maskMatches(mask, email) {
    const a = splitEmail(mask);
    const b = splitEmail(email);
    if (!a || !b || a.domain !== b.domain) return false;
    const shown = a.username.replace(/\*+$/, '');
    return shown.length > 0 && b.username.startsWith(shown);
}

/** Mã xác minh của Microsoft: 6-7 chữ số, bỏ qua năm đứng riêng. */
export function extractMsCode(text) {
    const body = String(text ?? '').replace(/\s+/g, ' ');
    const m = body.match(/\b(\d{6,7})\b/);
    return m ? m[1] : null;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const WEEKDAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/**
 * Thời điểm (ms) của một dòng thư trong danh sách Outlook, đọc từ chữ hiển thị:
 * "10:45 AM" (hôm nay), "Thu 3:20 PM", "Fri 11/28", "11/28/2026", "Nov 28".
 * Không đọc được thì trả null. Dùng để chọn thư mới nhất giữa Inbox/Other/Junk.
 */
export function parseRowTime(text, now = new Date()) {
    const t = String(text ?? '');
    let hh = 0;
    let mm = 0;
    let hasTime = false;
    const tm = t.match(/\b(\d{1,2}):(\d{2})\s*(AM|PM|SA|CH)?\b/i);
    if (tm) {
        hasTime = true;
        hh = Number(tm[1]);
        mm = Number(tm[2]);
        const ap = (tm[3] || '').toUpperCase();
        if ((ap === 'PM' || ap === 'CH') && hh < 12) hh += 12;
        if ((ap === 'AM' || ap === 'SA') && hh === 12) hh = 0;
    }
    const at = (y, mo, d) => new Date(y, mo, d, hh, mm).getTime();
    const y = now.getFullYear();

    // Ngày dạng số: 11/28/2026, 28/11/2026, 11/28
    const dm = t.match(/\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b/);
    if (dm) {
        let a = Number(dm[1]);
        let b = Number(dm[2]);
        let mo = a;
        let d = b;
        if (a > 12) { mo = b; d = a; }
        let year = dm[3] ? Number(dm[3]) : y;
        if (year < 100) year += 2000;
        let ts = at(year, mo - 1, d);
        if (!dm[3] && ts > now.getTime() + 86400000) ts = at(year - 1, mo - 1, d);
        return ts;
    }
    // Ngày dạng chữ: Nov 28 / 28 Nov
    const mn = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i)
        || t.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i);
    if (mn) {
        const [mon, day] = Number.isNaN(Number(mn[1])) ? [mn[1], mn[2]] : [mn[2], mn[1]];
        let ts = at(y, MONTHS[mon.slice(0, 3).toLowerCase()], Number(day));
        if (ts > now.getTime() + 86400000) ts = at(y - 1, MONTHS[mon.slice(0, 3).toLowerCase()], Number(day));
        return ts;
    }
    // Thứ trong tuần (+ giờ): lần gần nhất trong quá khứ
    const wd = t.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i);
    if (wd) {
        const diff = (now.getDay() - WEEKDAYS[wd[1].toLowerCase()] + 7) % 7;
        return at(now.getFullYear(), now.getMonth(), now.getDate() - (diff || 7));
    }
    // Chỉ có giờ: hôm nay
    if (hasTime) return at(now.getFullYear(), now.getMonth(), now.getDate());
    return null;
}

const has = (text, re) => re.test(text);

/**
 * Nhận diện màn Microsoft từ ảnh chụp trang: { url, text, hasEmailInput,
 * hasPasswordInput, hasCodeInput }. Thứ tự kiểm tra quan trọng: màn cụ thể
 * trước, màn chung chung sau.
 */
export function detectMsState({ url = '', text = '', hasEmailInput, hasPasswordInput, hasCodeInput }) {
    const t = text;
    // Chỉ xét host + đường dẫn: tham số như ?login_hint=... không nghĩa là còn ở trang đăng nhập.
    const where = url.split(/[?#]/)[0];
    if (/outlook\.(live|office)\.com\/mail/i.test(where) && !/login|oauth|signin/i.test(where)) return 'inbox';
    if (hasPasswordInput && has(t, /incorrect|isn't correct|wrong password|sai mật khẩu/i)) return 'bad_password';
    if (hasPasswordInput) return 'password';
    if (hasCodeInput) return 'enter_code';
    if (hasEmailInput && has(t, /verify your email|enter the full|confirm your email|xác minh email|verify this is your email|enter it here|send a verification code to/i)) return 'verify_backup_email';
    if (hasEmailInput) return 'email';
    if (/account\.live\.com\/tou\//i.test(where) || has(t, /updating our terms|Microsoft Services Agreement|cập nhật điều khoản/i)) return 'terms';
    if (has(t, /stay signed in|giữ trạng thái đăng nhập/i)) return 'stay_signed_in';
    if (has(t, /sign in another way|use your password|send a code to|other ways to sign in|show more options|get a code/i)) return 'choose_method';
    if (has(t, /skip for now|not now|protect your account|passkey|don't show this again|keep your account secure|help us protect/i)) return 'skip_prompt';
    if (!t.trim()) return 'loading';
    return 'unknown';
}

// --- Đọc mã từ fviainboxes -------------------------------------------------

async function fviaJson(fetchImpl, path) {
    const res = await fetchImpl(`${FVIA_BASE}${path}`, { headers: { 'user-agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`fviainboxes ${res.status}`);
    return res.json();
}

/** id các thư đang có, để lấy mã chỉ từ thư mới sau khi bấm "gửi mã". */
export async function fviaBaseline(email, { fetchImpl = fetch } = {}) {
    const addr = splitEmail(email);
    if (!addr) return new Set();
    try {
        const data = await fviaJson(fetchImpl, `/messages?username=${encodeURIComponent(addr.username)}&domain=${encodeURIComponent(addr.domain)}&r=poll`);
        // Microsoft không gửi thư mới nếu mã vừa gửi còn hạn (~10 phút), nên chỉ coi thư
        // CŨ hơn 10 phút là "đã có từ trước"; thư trong 10 phút vẫn dùng được.
        const cutoff = Math.floor(Date.now() / 1000) - 600;
        return new Set((data.result ?? []).filter((m) => (m.createdAt ?? 0) < cutoff).map((m) => m.id));
    } catch {
        return new Set();
    }
}

/** Chờ thư mới có mã Microsoft; trả mã hoặc null khi hết giờ. */
export async function waitFviaCode(email, { baseline = new Set(), timeoutMs = 120000, intervalMs = 4000, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} } = {}) {
    const addr = splitEmail(email);
    if (!addr) return null;
    const q = `username=${encodeURIComponent(addr.username)}&domain=${encodeURIComponent(addr.domain)}`;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const data = await fviaJson(fetchImpl, `/messages?${q}&r=poll`);
            for (const msg of [...(data.result ?? [])].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))) {
                if (baseline.has(msg.id)) continue;
                const meta = `${msg.from ?? ''} ${msg.subject ?? ''}`;
                if (!/microsoft|account|security|code|mã/i.test(meta)) continue;
                baseline.add(msg.id);
                let body = '';
                try {
                    const raw = await fviaJson(fetchImpl, `/message?${q}&id=${encodeURIComponent(msg.id)}`);
                    body = typeof raw === 'string' ? raw : JSON.stringify(raw);
                } catch (err) {
                    log(`Hotmail: không đọc được thư ${msg.id}: ${err.message}`);
                }
                const plain = body.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
                const code = extractMsCode(plain) ?? extractMsCode(msg.subject);
                if (code) return code;
            }
        } catch (err) {
            log(`Hotmail: lỗi đọc fviainboxes (${err.message}), thử lại...`);
        }
        await sleep(intervalMs);
    }
    return null;
}

// --- Vòng lặp trên trang Playwright ----------------------------------------

async function snapshot(page) {
    return page.evaluate(() => {
        const vis = (el) => !!el && el.offsetParent !== null;
        const anyVisible = (sel) => [...document.querySelectorAll(sel)].some(vis);
        return {
            url: location.href,
            text: (document.body?.innerText ?? '').slice(0, 3000),
            hasEmailInput: anyVisible('input[type="email"], input[name="loginfmt"], input#i0116, input[name="proofEmail"], input#proof-confirmation-email-input'),
            hasPasswordInput: anyVisible('input[type="password"], input#passwordEntry, input#i0118'),
            typed: ([...document.querySelectorAll('input[type="email"], input[name="proofEmail"], input#proof-confirmation-email-input, input[type="text"]')].find(vis)?.value ?? ''),
            hasCodeInput: anyVisible('input[name="otc"], input#idTxtBx_SAOTCC_OTC, input[autocomplete="one-time-code"], input[aria-label*="code" i]')
        };
    }).catch(() => ({ url: '', text: '', hasEmailInput: false, hasPasswordInput: false, hasCodeInput: false, typed: '' }));
}

async function clickText(page, re) {
    const loc = page.getByText(re).first();
    if (await loc.isVisible().catch(() => false)) {
        await loc.click({ timeout: 5000 }).catch(() => null);
        return true;
    }
    return false;
}

async function clickPrimary(page, names = /^(next|sign in|verify|send code|submit|yes|continue)$/i) {
    const btn = page.getByRole('button', { name: names }).first();
    if (await btn.isVisible().catch(() => false)) {
        await btn.click({ timeout: 5000 }).catch(() => null);
        return true;
    }
    const legacy = page.locator('#idSIButton9, input[type="submit"]:visible, button[type="submit"]:visible').first();
    if (await legacy.isVisible().catch(() => false)) {
        await legacy.click({ timeout: 5000 }).catch(() => null);
        return true;
    }
    return false;
}

async function fillFirst(page, selector, value) {
    const input = page.locator(selector).filter({ visible: true }).first();
    await input.click({ timeout: 5000 }).catch(() => null);
    await input.fill(value, { timeout: 5000 });
}

/**
 * Nhập mã bằng bàn phím: Microsoft có màn mã chia thành 6 ô, mỗi ô 1 ký tự và tự nhảy
 * sang ô kế. `fill` cả chuỗi vào ô đầu chỉ giữ được ký tự đầu ("0"), gõ từng phím thì đủ.
 */
async function typeCode(page, selector, code) {
    const input = page.locator(selector).filter({ visible: true }).first();
    await input.click({ timeout: 5000 }).catch(() => null);
    await input.fill('', { timeout: 3000 }).catch(() => null);
    await page.keyboard.type(code, { delay: 120 });
}

/**
 * Microsoft hay gọi WebAuthn (tạo/dùng passkey) → Chrome bật hộp thoại gốc
 * "Passkeys & Security Keys" mà Playwright không bấm được, phải nhấn Cancel tay.
 * Từ chối ngay các lời gọi này (như khi người dùng bấm Cancel) để hộp thoại không
 * hiện và Microsoft quay về lựa chọn khác (mật khẩu / mã).
 */
export const BLOCK_WEBAUTHN_SCRIPT = `(() => {
    try {
        const reject = () => {
            try { console.debug('[webauthn-blocked]'); } catch (e) {}
            return Promise.reject(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'));
        };
        const proto = window.CredentialsContainer && CredentialsContainer.prototype;
        if (proto) {
            for (const name of ['create', 'get']) {
                const orig = proto[name];
                if (typeof orig !== 'function') continue;
                const wrapped = function (opts) {
                    return opts && opts.publicKey ? reject() : orig.apply(this, arguments);
                };
                Object.defineProperty(proto, name, { value: wrapped, writable: false, configurable: false });
            }
        }
        if (window.PublicKeyCredential) {
            const stub = (name, value) => {
                try { Object.defineProperty(PublicKeyCredential, name, { value: () => Promise.resolve(value), configurable: false }); } catch (e) {}
            };
            stub('isUserVerifyingPlatformAuthenticatorAvailable', false);
            stub('isConditionalMediationAvailable', false);
        }
    } catch (e) {}
})();`;

async function blockWebAuthn(page, log = () => {}) {
    try {
        page.on('console', (m) => { if (m.text().includes('[webauthn-blocked]')) log('Hotmail: đã chặn hộp thoại passkey'); });
        await page.context().addInitScript(BLOCK_WEBAUTHN_SCRIPT);
        await page.evaluate(BLOCK_WEBAUTHN_SCRIPT).catch(() => null);
    } catch {
        // không chặn được thì vẫn đăng nhập tiếp, chỉ là có thể phải bấm Cancel tay
    }
}

/**
 * Đăng nhập Hotmail trên `page` cho tới khi vào được hộp thư.
 * Trả { ok: true } hoặc { ok: false, reason }. Màn cần người (mã về Gmail, màn lạ)
 * thì chờ tối đa manualWaitMs rồi bỏ cuộc.
 */
export async function signInToHotmail(page, profile, log, opts = {}) {
    const {
        totalTimeoutMs = 10 * 60 * 1000,
        manualWaitMs = 5 * 60 * 1000,
        tickMs = 2500,
        fetchImpl = fetch,
        shots = null // (name) => đường dẫn lưu ảnh chụp màn lạ, hoặc null
    } = opts;

    await blockWebAuthn(page, log);

    const start = Date.now();
    let state = '';
    let sameStateSince = Date.now();
    let manualSince = null;
    let passwordTries = 0;
    let emailEntered = false;
    let backupTries = 0;
    let codeTries = 0;
    let baseline = new Set();
    let codeRequested = false;
    let unknownShots = 0;
    let codeSubmittedAt = 0; // vừa nhập mã: chờ Microsoft chuyển màn, đừng đi chờ thư mới ngay
    let lastMask = null; // địa chỉ che Microsoft hiển thị gần nhất, vd yu*****@gmail.com

    while (Date.now() - start < totalTimeoutMs) {
        const snap = await snapshot(page);
        const next = detectMsState(snap);
        if (next !== state) {
            log(`Hotmail: màn "${next}" (${snap.url.slice(0, 80)})`);
            state = next;
            sameStateSince = Date.now();
        }
        const stuckMs = Date.now() - sameStateSince;
        const seenMask = snap.text.match(/[^\s@]+\*+[^\s@]*@[^\s.,]+(?:\.[^\s.,]+)+/)?.[0];
        if (seenMask) lastMask = seenMask;

        switch (state) {
            case 'inbox':
                return { ok: true };

            case 'loading':
                break;

            case 'email':
                if (!emailEntered || stuckMs > 20000) {
                    await fillFirst(page, 'input[type="email"], input[name="loginfmt"], input#i0116', profile.email);
                    await clickPrimary(page);
                    emailEntered = true;
                    log('Hotmail: đã nhập email');
                    sameStateSince = Date.now();
                }
                break;

            case 'choose_method': {
                // Ưu tiên mật khẩu; không dùng được thì chọn gửi mã về mail phụ.
                const wantCode = passwordTries >= 2 || !profile.pass_email;
                if (!wantCode && await clickText(page, /use your password|dùng mật khẩu/i)) {
                    log('Hotmail: chọn "Use your password"');
                    break;
                }
                const masks = [...snap.text.matchAll(/send a code to\s+(\S+@\S+)/gi)].map((m) => m[1]);
                const mine = masks.find((m) => maskMatches(m, profile.backup_email));
                if (mine && isFviaEmail(profile.backup_email)) {
                    baseline = await fviaBaseline(profile.backup_email, { fetchImpl });
                    codeRequested = true;
                    await clickText(page, new RegExp(`send a code to\\s+${mine.replace(/[*.]/g, '\\$&')}`, 'i'));
                    log(`Hotmail: chọn gửi mã về ${mine}`);
                    break;
                }
                if (await clickText(page, /show more options|other ways to sign in|more ways|more options/i)) {
                    log('Hotmail: mở thêm lựa chọn');
                    break;
                }
                if (await clickText(page, /use your password|dùng mật khẩu/i)) break;
                // Chỉ còn cách gửi mã về một mail không đọc được (vd Gmail của người
                // dùng): vẫn bấm gửi để mã tới nơi, rồi màn nhập mã sẽ chờ người nhập.
                if (masks.length > 0 && !codeRequested) {
                    codeRequested = true;
                    await clickText(page, new RegExp(`send a code to\\s+${masks[0].replace(/[*.]/g, '\\$&')}`, 'i'));
                    log(`Hotmail: bấm gửi mã về ${masks[0]} (không đọc tự động được)`);
                    manualSince ??= Date.now();
                    break;
                }
                manualSince ??= Date.now();
                log('Hotmail: không có lựa chọn tự xử lý được, chờ người');
                break;
            }

            case 'password':
                if (!profile.pass_email) {
                    manualSince ??= Date.now();
                    log('Hotmail: thiếu pass_email, chờ người nhập mật khẩu');
                    break;
                }
                if (passwordTries < 2 && (stuckMs > 6000 || passwordTries === 0)) {
                    await fillFirst(page, 'input[type="password"], input#passwordEntry, input#i0118', profile.pass_email);
                    await clickPrimary(page);
                    passwordTries++;
                    log(`Hotmail: đã nhập mật khẩu (lần ${passwordTries})`);
                    sameStateSince = Date.now();
                }
                break;

            case 'bad_password':
                log('Hotmail: mật khẩu bị từ chối');
                passwordTries = 2;
                // Quay lại để chọn cách khác (mã về mail phụ) nếu có.
                if (!(await clickText(page, /sign in another way|other ways to sign in|forgot|use a different/i))) {
                    return { ok: false, reason: 'Mật khẩu Hotmail sai' };
                }
                break;

            case 'verify_backup_email': {
                // Màn này che địa chỉ (yu*****@gmail.com) và bắt nhập đủ. Mail nhận mã
                // khác nhau theo từng profile nên chỉ dùng `backup_email` của profile, và
                // chỉ khi nó khớp địa chỉ che; lệch thì dừng chờ người (log ghi địa chỉ che
                // để cập nhật lại trường backup_email).
                const mask = snap.text.match(/\S+\*+\S*@[^\s.,]+(?:\.[^\s.,]+)+/)?.[0] ?? null;
                const chosen = profile.backup_email && (!mask || maskMatches(mask, profile.backup_email)) ? profile.backup_email : null;
                if (chosen && backupTries < 2) {
                    if (isFviaEmail(chosen)) {
                        baseline = await fviaBaseline(chosen, { fetchImpl });
                        codeRequested = true;
                    }
                    await fillFirst(page, 'input[type="email"], input[name="proofEmail"], input#proof-confirmation-email-input, input[type="text"]', chosen);
                    await clickPrimary(page, /^(next|send code|verify|send|continue)$/i);
                    backupTries++;
                    log(`Hotmail: đã nhập ${chosen} để xác minh (màn che ${mask ?? '?'})`);
                    sameStateSince = Date.now();
                } else {
                    manualSince ??= Date.now();
                    if (mask && maskMatches(mask, snap.typed)) {
                        await clickPrimary(page, /^(next|send code|verify|send|continue)$/i);
                        log(`Hotmail: bạn đã gõ ${snap.typed}, app bấm tiếp`);
                        sameStateSince = Date.now();
                        break;
                    }
                    log(`Hotmail: backup_email của profile (${profile.backup_email ?? 'trống'}) không khớp địa chỉ che ${mask ?? '?'}, chờ người`);
                }
                break;
            }

            case 'enter_code': {
                const maskText = (snap.text.match(/[^\s@]+\*+[^\s@]*@[^\s.,]+(?:\.[^\s.,]+)+/)?.[0]) ?? lastMask;
                const ours = isFviaEmail(profile.backup_email)
                    && (!maskText || maskMatches(maskText, profile.backup_email));
                if (ours && Date.now() - codeSubmittedAt < 15000) break;
                if (ours && codeTries < 3) {
                    if (!codeRequested) { baseline = new Set(); codeRequested = true; }
                    log(`Hotmail: chờ mã từ ${profile.backup_email}`);
                    const code = await waitFviaCode(profile.backup_email, { baseline, fetchImpl, log });
                    codeTries++;
                    if (code) {
                        await typeCode(page, 'input[name="otc"], input#idTxtBx_SAOTCC_OTC, input[autocomplete="one-time-code"], input[aria-label*="code" i]', code);
                        await clickPrimary(page, /^(verify|next|submit|sign in|continue)$/i);
                        codeSubmittedAt = Date.now();
                        log('Hotmail: đã nhập mã xác minh');
                        sameStateSince = Date.now();
                    } else {
                        log(`Hotmail: không nhận được mã từ mail phụ. Màn hiện tại: ${snap.text.replace(/\s+/g, ' ').slice(0, 300)}`);
                        if (shots) await page.screenshot({ path: shots(`hotmail-nocode-${Date.now()}`) }).catch(() => null);
                        // Microsoft có thể chưa gửi/ gửi chậm: xin gửi lại rồi chờ tiếp
                        baseline = await fviaBaseline(profile.backup_email, { fetchImpl });
                        if (await clickText(page, /resend|send (a )?new code|get a new code|didn.t get a code|gửi lại/i)) {
                            log('Hotmail: đã bấm gửi lại mã');
                        }
                    }
                } else {
                    manualSince ??= Date.now();
                    log(`Hotmail: mã gửi về ${maskText ?? 'mail khác'}, chờ người nhập`);
                }
                break;
            }

            case 'terms':
                await clickPrimary(page, /^(next|accept|agree|continue|tiếp theo|đồng ý)$/i);
                log('Hotmail: bấm Next ở màn cập nhật điều khoản');
                break;

            case 'stay_signed_in':
                await clickPrimary(page, /^(yes|có)$/i);
                break;

            case 'skip_prompt':
                if (!(await clickText(page, /skip for now|not now|maybe later|cancel|no thanks|bỏ qua|don't show this again/i))) {
                    await clickPrimary(page, /^(next|skip|cancel|no)$/i);
                }
                break;

            default: // unknown
                if (shots && unknownShots < 3 && stuckMs > 8000) {
                    unknownShots++;
                    const file = shots(`hotmail-unknown-${Date.now()}`);
                    await page.screenshot({ path: file }).catch(() => null);
                    log(`Hotmail: màn lạ, đã chụp ${file}. Text: ${snap.text.replace(/\s+/g, ' ').slice(0, 300)}`);
                }
                manualSince ??= Date.now();
                break;
        }

        // Người xử lý xong thì màn đổi: bỏ đồng hồ chờ tay.
        if (manualSince && !['unknown', 'choose_method', 'password', 'enter_code', 'verify_backup_email'].includes(state)) {
            manualSince = null;
        }
        if (manualSince && Date.now() - manualSince > manualWaitMs) {
            return { ok: false, reason: `Cần người xử lý ở màn "${state}" nhưng hết ${Math.round(manualWaitMs / 60000)} phút` };
        }

        await page.waitForTimeout(tickMs).catch(() => null);
    }
    return { ok: false, reason: `Hết ${Math.round(totalTimeoutMs / 60000)} phút ở màn "${state}"` };
}
