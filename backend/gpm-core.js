// Tìm Chromium core mà GPM Login đã cài trên máy.
//
// Core của GPM là một Chromium đã vá ở mức C++: nó tự đọc fingerprint từ
// <user-data-dir>/Default/GPMSoft/gpm_fg.dat nên chạy độc lập được, không cần
// app GPM hay Local API (đo trên máy, core v157, 2026-11-18). Tool chỉ cần biết
// file chạy nằm ở đâu.
//
// Hai kiểu cài đặt đang gặp:
//   macOS   ~/Library/Application Support/GPMLoginGlobal/Browsers/
//             ChromiumCore_v157/chrome.app/Contents/MacOS/Google Chrome
//           version nằm ở tên thư mục trong
//             chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/
//           (file `version` cạnh đó chỉ ghi 1.0.0, không dùng được).
//   Windows %LOCALAPPDATA%\Programs\GPMLogin\gpm_browser\
//             gpm_browser_chromium_core_142\chrome.exe
//           version là thư mục con tên kiểu 142.0.7444.163.
// Biến môi trường GPM_BROWSER_DIR thay thư mục gốc ở cả hai hệ điều hành.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERSION_RE = /^\d+\.\d+\.\d+\.\d+$/;

const LAYOUTS = {
    darwin: {
        dirRe: /^ChromiumCore_v(\d+)$/,
        exe: (dir) => path.join(dir, 'chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
        versionsDir: (dir) => path.join(dir, 'chrome.app', 'Contents', 'Frameworks', 'Google Chrome Framework.framework', 'Versions'),
        defaultRoot: ({ home }) => path.join(home, 'Library', 'Application Support', 'GPMLoginGlobal', 'Browsers')
    },
    win32: {
        dirRe: /^gpm_browser_chromium_core_(\d+)$/,
        exe: (dir) => path.join(dir, 'chrome.exe'),
        versionsDir: (dir) => dir,
        defaultRoot: ({ env }) => env.LOCALAPPDATA
            ? path.join(env.LOCALAPPDATA, 'Programs', 'GPMLogin', 'gpm_browser')
            : null
    }
};

function resolveOpts({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
    return { platform, env, home };
}

/** Thư mục gốc chứa các core GPM, hoặc null nếu hệ điều hành không hỗ trợ. */
export function gpmCoreRoot(opts) {
    const o = resolveOpts(opts);
    if (o.env.GPM_BROWSER_DIR) return o.env.GPM_BROWSER_DIR;
    const layout = LAYOUTS[o.platform];
    return layout ? layout.defaultRoot(o) : null;
}

function readVersion(dir) {
    try {
        const found = fs.readdirSync(dir).filter((name) => VERSION_RE.test(name));
        return found.length > 0 ? found.sort().at(-1) : null;
    } catch {
        return null;
    }
}

/** Mọi core GPM đã cài, core mới nhất (số lớn nhất) đứng đầu. */
export function findGpmCores(opts) {
    const o = resolveOpts(opts);
    const layout = LAYOUTS[o.platform];
    const root = gpmCoreRoot(o);
    if (!layout || !root) return [];

    let entries;
    try {
        entries = fs.readdirSync(root);
    } catch {
        return [];
    }

    const cores = [];
    for (const name of entries) {
        const match = layout.dirRe.exec(name);
        if (!match) continue;
        const dir = path.join(root, name);
        const exe = layout.exe(dir);
        if (!fs.existsSync(exe)) continue;
        cores.push({ name, number: Number(match[1]), version: readVersion(layout.versionsDir(dir)), exe });
    }
    return cores.sort((a, b) => b.number - a.number);
}

/**
 * Core mới nhất đã cài xong (đọc được version), hoặc null khi máy chưa có
 * core nào. Core mới hơn mà chưa có version là bản GPM đang tải dở: bỏ qua nó
 * để không chạy trên một core cài chưa xong. Không có core nào hoàn chỉnh thì
 * trả core mới nhất để chỗ gọi báo đúng lỗi thiếu version.
 */
export function pickGpmCore(opts) {
    const cores = findGpmCores(opts);
    return cores.find((core) => core.version) ?? cores[0] ?? null;
}

/** Đúng core có tên này (vd ChromiumCore_v157), hoặc null nếu máy không còn nó. */
export function findGpmCoreByName(name, opts) {
    if (!name) return null;
    return findGpmCores(opts).find((core) => core.name === name) ?? null;
}

/** Các core cài xong (đọc được version), mới nhất trước: danh sách cho ô chọn. */
export function listUsableGpmCores(opts) {
    return findGpmCores(opts).filter((core) => core.version);
}

/**
 * Chuẩn hoá lựa chọn trình duyệt của một profile trước khi ghi DB.
 * Playwright → { use_gpm: 0, gpm_core: null }. GPM → luôn khoá vào một core cụ
 * thể (core đã chọn, hoặc core mới nhất nếu không nêu tên), để lần cập nhật
 * core sau của GPM không lặng lẽ đổi fingerprint của kênh.
 */
export function resolveGpmSelection({ use_gpm, gpm_core }, { find = findGpmCoreByName, pick = pickGpmCore } = {}) {
    if (!Number(use_gpm)) return { ok: true, use_gpm: 0, gpm_core: null };
    if (gpm_core) {
        const core = find(gpm_core);
        if (!core || !core.version) {
            return { ok: false, error: `Core GPM ${gpm_core} không có trên máy hoặc chưa tải xong.` };
        }
        return { ok: true, use_gpm: 1, gpm_core: core.name };
    }
    const newest = pick();
    if (!newest || !newest.version) return canEnableGpm(() => null);
    return { ok: true, use_gpm: 1, gpm_core: newest.name };
}

/** Có bật được "Dùng GPM" không: chỉ khi máy đã có core. */
export function canEnableGpm(pick = pickGpmCore) {
    if (pick()) return { ok: true };
    return {
        ok: false,
        error: 'Không tìm thấy core của GPM Login trên máy này. Cài GPM Login và mở thử một profile GPM để nó tải core, rồi bật lại.'
    };
}

/** Đường dẫn này có phải file chạy của một core GPM không. */
export function isGpmKernel(exe) {
    if (typeof exe !== 'string' || exe === '') return false;
    return /ChromiumCore_v\d+/.test(exe) || /gpm_browser_chromium_core_\d+/.test(exe);
}
