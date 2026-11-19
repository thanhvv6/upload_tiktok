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
import path from 'node:path';
import { chromium as playwrightChromium } from 'playwright';

import { pickGpmCore } from './gpm-core.js';
import {
    loadTemplate as loadGpmTemplate,
    ensureGpmConfig,
    gpmLaunchArgs,
    applyProxyGeo,
    writeGpmConfig,
    validateGpmConfig,
    utcOffsetMinutes,
    windowSizeFor
} from './gpm-config.js';
import { resolveProxyGeo } from './proxy-geo.js';

/** Xoá file khoá Singleton* do Chromium bỏ lại sau khi bị tắt ngang. */
export function cleanSingletonLock(userDataDir) {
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
        loadTemplate = loadGpmTemplate,
        resolveGeo = resolveProxyGeo,
        requireMachineTimezone = false,
        log = (msg) => console.log(`[${profile?.name}] ${msg}`)
    } = deps;

    const core = pickCore();
    if (!core) {
        throw new Error('Profile bật "Dùng GPM" nhưng không tìm thấy core GPM Login trên máy. Cài GPM Login (và mở một profile GPM để nó tải core) hoặc bỏ tích "Dùng GPM".');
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

    if (requireMachineTimezone && config.gpm.timezone) {
        const browserOffset = utcOffsetMinutes(config.gpm.timezone);
        const machineOffset = -new Date().getTimezoneOffset();
        if (browserOffset !== machineOffset) {
            throw new Error(`Múi giờ của trình duyệt (${config.gpm.timezone}) lệch múi giờ máy: giờ đặt lịch được tính theo đồng hồ máy nên sẽ lệch ${(browserOffset - machineOffset) / 60} giờ. Chưa chạy upload cho profile này.`);
        }
    }

    return { core, created, config };
}

/** launchPersistentContext cho profile, đi qua core GPM khi profile bật use_gpm. */
export async function launchProfileBrowser(userDataDir, profile, options, deps = {}) {
    const { chromium = playwrightChromium } = deps;
    if (fs.existsSync(userDataDir)) cleanSingletonLock(userDataDir);
    if (wantsGpm(profile)) await prepareGpmProfile(userDataDir, profile, options, deps);
    return chromium.launchPersistentContext(userDataDir, options);
}
