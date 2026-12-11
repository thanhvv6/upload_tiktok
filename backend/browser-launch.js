// Một chỗ duy nhất mở trình duyệt cho profile.
//
// Profile thường: y như trước, Chromium của Playwright.
// Profile bật "Dùng GPM" (use_gpm = 1): chạy trên core GPM Login đã cài, với
// fingerprint riêng ghi trong <user-data-dir>/Default/GPMSoft/gpm_fg.dat.
//
// Mọi trục trặc của nhánh GPM đều DỪNG kèm lỗi rõ ràng chứ không lùi về
// Chromium thường: chạy một tài khoản lúc bằng fingerprint GPM, lúc bằng
// Chromium trần là đổi danh tính của nó giữa chừng.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium as playwrightChromium } from 'playwright';

import { pickGpmCore, findGpmCoreByName } from './gpm-core.js';
import {
    loadTemplate as loadGpmTemplate,
    ensureGpmConfig,
    gpmLaunchArgs,
    applyProxyGeo,
    writeGpmConfig,
    validateGpmConfig,
    windowSizeFor
} from './gpm-config.js';
import { resolveProxyGeo } from './proxy-geo.js';

const defaultIsPidAlive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err.code === 'EPERM';
    }
};

// SingletonLock trên macOS/Linux là symlink trỏ tới "<hostname>-<pid>" của
// Chromium đang giữ profile. null khi không có khoá hoặc khoá của máy khác.
function lockHolderPid(userDataDir) {
    try {
        const match = /^(.*)-(\d+)$/.exec(fs.readlinkSync(path.join(userDataDir, 'SingletonLock')));
        return match && match[1] === os.hostname() ? Number(match[2]) : null;
    } catch {
        return null;
    }
}

/**
 * Xoá file khoá Singleton* do Chromium bỏ lại sau khi bị tắt ngang. Khoá còn
 * sống (tiến trình giữ nó vẫn chạy) thì KHÔNG xoá mà báo lỗi: xoá nó là mở
 * profile lần thứ hai chồng lên phiên đang chạy, hai Chromium cùng ghi một
 * kho cookie.
 */
export function cleanSingletonLock(userDataDir, { isPidAlive = defaultIsPidAlive } = {}) {
    const holder = lockHolderPid(userDataDir);
    if (holder && isPidAlive(holder)) {
        throw new Error(`Profile đang mở ở một Chromium khác (pid ${holder}). Đóng cửa sổ đó hoặc chờ lượt đang chạy xong rồi thử lại.`);
    }
    for (const file of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
        const filePath = path.join(userDataDir, file);
        try {
            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
                console.log(`[Cleanup] Removed stale lock: ${filePath}`);
            }
        } catch {
            // có thể đang bị giữ — để Chromium tự báo
        }
    }
}

export function wantsGpm(profile) {
    return Number(profile?.use_gpm) === 1;
}

const isProxyAligned = (cfg) => cfg.gpm.webRTC?.mode === 'fake' || cfg.gpm.geo_location?.mode === 'fake';

/**
 * Chuẩn bị options để mở profile trên core GPM. Sửa trực tiếp `options`:
 * executablePath, cờ GPM, --window-size, viewport = null.
 */
export async function prepareGpmProfile(userDataDir, profile, options, deps = {}) {
    const {
        pickCore = pickGpmCore,
        findCoreByName = findGpmCoreByName,
        loadTemplate = loadGpmTemplate,
        resolveGeo = resolveProxyGeo,
        log = (msg) => console.log(`[${profile?.name}] ${msg}`)
    } = deps;

    // Profile đã khoá vào một core thì chỉ chạy đúng core đó. Core ấy mất thì
    // dừng, không tự chuyển core khác: đổi core là đổi fingerprint của kênh.
    if (profile?.gpm_core && !findCoreByName(profile.gpm_core)) {
        throw new Error(`Profile đã chọn core GPM ${profile.gpm_core} nhưng máy không còn core này. Chọn lại trình duyệt trong cài đặt profile (đổi core là đổi fingerprint của kênh).`);
    }
    const core = profile?.gpm_core ? findCoreByName(profile.gpm_core) : pickCore();
    if (!core) {
        throw new Error('Profile bật "Dùng GPM" nhưng không tìm thấy core GPM Login trên máy. Cài GPM Login (và mở một profile GPM để nó tải core) hoặc bỏ tích "Dùng GPM".');
    }
    if (!core.version) {
        throw new Error(`Không đọc được version của core GPM ${core.name} (có thể GPM đang tải dở). Chờ GPM tải xong rồi chạy lại.`);
    }

    const template = loadTemplate();
    const { created, config } = ensureGpmConfig(userDataDir, {
        template, kernelVersion: core.version, profileName: profile?.name
    });
    log(`GPM core ${core.version ?? core.name}: ${created ? 'created' : 'reused'} gpm_fg.dat`);

    const size = windowSizeFor(profile?.id ?? profile?.name ?? userDataDir);
    options.executablePath = core.exe;
    options.args = [...(options.args ?? []), ...gpmLaunchArgs(userDataDir), `--window-size=${size.width},${size.height}`];
    // Cửa sổ thật thay cho 1280×720 ép của Playwright, nếu không screen và
    // innerWidth lệch với fingerprint GPM.
    options.viewport = null;

    if (options.proxy) {
        const resolved = await resolveGeo(userDataDir, options.proxy);
        if (!resolved) {
            throw new Error(`Không tra được vị trí IP thoát của proxy ${options.proxy.server} (proxy chết, socks, hoặc ip-api.com không trả lời). Chưa mở để tránh lộ IP thật qua WebRTC.`);
        }
        if (applyProxyGeo(config, resolved.geo)) writeGpmConfig(userDataDir, config);
        log(`GPM config aligned to proxy: ${resolved.geo.timezone} (${resolved.geo.countryCode}) ${resolved.geo.ip}${resolved.cached ? ' [cache]' : ''}`);
    } else if (isProxyAligned(config)) {
        log(`Cảnh báo: profile đang chạy không proxy nhưng timezone/WebRTC vẫn theo proxy cũ (${config.gpm.timezone}, ${config.gpm.webRTC?.publicIP}).`);
    }

    const { errors, warnings } = validateGpmConfig(config, { kernelVersion: core.version });
    for (const w of warnings) log(`Cảnh báo cấu hình GPM: ${w}`);
    if (errors.length > 0) throw new Error(`Cấu hình GPM không hợp lệ: ${errors.join('; ')}`);

    return { core, created, config };
}

// Các profile đang trong lúc mở. Khoá Singleton chỉ có sau khi Chromium chạy
// lên, nên hai lượt mở cùng lúc phải được chặn ở đây: không thì cả hai cùng
// thấy chưa có gpm_fg.dat và mỗi bên sinh một danh tính khác nhau.
const launching = new Set();

/** launchPersistentContext cho profile, đi qua core GPM khi profile bật use_gpm. */
export async function launchProfileBrowser(userDataDir, profile, options, deps = {}) {
    const { chromium = playwrightChromium } = deps;
    const key = path.resolve(userDataDir);
    if (launching.has(key)) {
        throw new Error(`Profile ${profile?.name ?? key} đang mở dở ở một lượt khác. Chờ lượt đó xong rồi thử lại.`);
    }
    launching.add(key);
    try {
        if (fs.existsSync(userDataDir)) cleanSingletonLock(userDataDir, deps);
        let scheduleTimeZone = null;
        if (wantsGpm(profile)) {
            const { config } = await prepareGpmProfile(userDataDir, profile, options, deps);
            scheduleTimeZone = config?.gpm?.timezone || null;
        }
        const context = await chromium.launchPersistentContext(userDataDir, options);
        // Múi giờ mà form đặt lịch của TikTok ("Local Time") đang hiểu: GPM chạy theo IP thoát
        // của proxy, trình duyệt thường chạy theo đồng hồ máy (null). Dùng để đổi giờ hẹn khi điền.
        try { Object.defineProperty(context, 'scheduleTimeZone', { value: scheduleTimeZone, enumerable: false, configurable: true }); } catch { /* context đóng băng: coi như giờ máy */ }
        return context;
    } finally {
        launching.delete(key);
    }
}
