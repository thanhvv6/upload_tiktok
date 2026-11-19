// Cấu hình fingerprint cho core GPM: <user-data-dir>/Default/GPMSoft/gpm_fg.dat.
//
// File là base64 của JSON { "gpm": { ... } }. Core GPM đọc nó lúc khởi động và
// áp fingerprint ở mức C++. Tool sinh file từ mẫu theo hệ điều hành
// (gpm-default-config.<platform>.json), gieo seed nhiễu riêng cho từng profile,
// rồi giữ nguyên file đó qua mọi lần mở: seed đổi là danh tính đổi.
//
// Chế độ hợp lệ của mỗi nhóm: real | noise | fake. Core bỏ qua "custom".
// Toạ độ geo_location lưu dạng số nguyên = độ × 100000.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const GPM_CONFIG_REL = path.join('Default', 'GPMSoft', 'gpm_fg.dat');

const VALID_MODES = new Set(['real', 'noise', 'fake']);
const WINDOW_SIZES = [
    { width: 1280, height: 800 },
    { width: 1366, height: 820 },
    { width: 1440, height: 860 },
    { width: 1512, height: 900 }
];

const configPath = (userDataDir) => path.join(userDataDir, GPM_CONFIG_REL);
const machineTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Mẫu cấu hình của hệ điều hành. Thiếu mẫu là lỗi, không đoán. */
export function loadTemplate(platform = process.platform) {
    const file = path.join(__dirname, `gpm-default-config.${platform}.json`);
    if (!fs.existsSync(file)) {
        throw new Error(
            `Thiếu mẫu cấu hình GPM ${file}. Hãy tạo bằng: node scripts/make-gpm-template.mjs ` +
            `<gpm_fg.dat của một profile GPM trên máy này> ${platform}`
        );
    }
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Số nguyên dương 31 bit từ random() ∈ [0, 1).
const token = (random) => Math.floor(random() * 0x7fffffff) + 1;

/** Cấu hình mới cho một profile: mẫu + danh tính + seed nhiễu riêng. */
export function buildGpmConfig({ template, kernelVersion, profileName, random = Math.random, machineTimeZone = machineTz() }) {
    const cfg = structuredClone(template);
    const g = cfg.gpm;
    g.name = profileName ?? '';
    g.userAgent = '';
    g.timezone = machineTimeZone;
    g.brand = { ...g.brand, version: kernelVersion };

    // audio.noise nằm trong (-2, 2), đúng khoảng GPM tự sinh.
    g.audio.noise = random() * 3.98 - 1.99;
    g.canvas.noiseToken = token(random);
    g.clientRect.noiseToken = token(random);
    g.webgl.noiseToken = token(random);
    return cfg;
}

export function encodeGpmConfig(cfg) {
    return Buffer.from(JSON.stringify(cfg, null, 2), 'utf8').toString('base64');
}

export function decodeGpmConfig(text) {
    const json = Buffer.from(String(text).trim(), 'base64').toString('utf8');
    const cfg = JSON.parse(json);
    if (!cfg || typeof cfg !== 'object' || !cfg.gpm || typeof cfg.gpm !== 'object') {
        throw new Error('thiếu khối "gpm"');
    }
    return cfg;
}

/**
 * Cấu hình hiện có của profile. null khi chưa có file. File có mà hỏng thì ném
 * lỗi: sinh lại lặng lẽ là đổi danh tính của tài khoản mà không ai biết.
 */
export function readGpmConfig(userDataDir) {
    const file = configPath(userDataDir);
    if (!fs.existsSync(file)) return null;
    try {
        return decodeGpmConfig(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        throw new Error(
            `Không đọc được cấu hình GPM ${file} (${err.message}). Nếu muốn tạo danh tính mới ` +
            `cho profile này thì xoá file này rồi mở lại.`
        );
    }
}

/** Ghi qua file tạm rồi đổi tên, để không bao giờ để lại file ghi dở. */
export function writeGpmConfig(userDataDir, cfg) {
    const file = configPath(userDataDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, encodeGpmConfig(cfg));
    fs.renameSync(temp, file);
}

/**
 * Tạo cấu hình khi chưa có; có rồi thì giữ nguyên, chỉ nâng brand.version khi
 * core được cập nhật.
 */
export function ensureGpmConfig(userDataDir, { template, kernelVersion, profileName, random, machineTimeZone }) {
    const existing = readGpmConfig(userDataDir);
    if (existing) {
        if (kernelVersion && existing.gpm.brand?.version !== kernelVersion) {
            existing.gpm.brand = { ...existing.gpm.brand, version: kernelVersion };
            writeGpmConfig(userDataDir, existing);
        }
        return { created: false, config: existing };
    }
    const config = buildGpmConfig({ template, kernelVersion, profileName, random, machineTimeZone });
    writeGpmConfig(userDataDir, config);
    return { created: true, config };
}

function preferredLanguage(userDataDir) {
    try {
        const prefs = JSON.parse(fs.readFileSync(path.join(userDataDir, 'Default', 'Preferences'), 'utf8'));
        const first = String(prefs?.intl?.selected_languages ?? '').split(',')[0].trim();
        return first ? first.split('-')[0] : null;
    } catch {
        return null;
    }
}

/**
 * Cờ khởi chạy giống GPM launcher. Mặc định tiếng Anh: selector của tool đọc
 * chữ tiếng Anh trên TikTok Studio.
 */
export function gpmLaunchArgs(userDataDir) {
    return [`--lang=${preferredLanguage(userDataDir) ?? 'en'}`, '--gpm-disable-machine-id'];
}

/** Căn timezone, toạ độ và WebRTC theo IP thoát của proxy. true nếu có đổi. */
export function applyProxyGeo(cfg, geo) {
    const g = cfg.gpm;
    const before = JSON.stringify([g.timezone, g.geo_location, g.webRTC]);
    g.timezone = geo.timezone;
    g.geo_location = {
        ...g.geo_location,
        mode: 'fake',
        latitude: Math.round(geo.lat * 1e5),
        longitude: Math.round(geo.lon * 1e5),
        accuracy: 100
    };
    // WebRTC ở mode real/noise vẫn lộ IP thật của máy khi đi qua proxy (đo
    // trong GPM-INTEGRATION.md mục 5.2); chỉ fake mới đưa ra IP thoát.
    g.webRTC = { ...g.webRTC, mode: 'fake', publicIP: geo.ip };
    return JSON.stringify([g.timezone, g.geo_location, g.webRTC]) !== before;
}

function collectModes(node, at, out) {
    if (!node || typeof node !== 'object') return out;
    for (const [key, value] of Object.entries(node)) {
        if ((key === 'mode' || key === 'webglMetaMode') && typeof value === 'string') out.push([`${at}.${key}`, value]);
        else collectModes(value, `${at}.${key}`, out);
    }
    return out;
}

export function validateGpmConfig(cfg, { kernelVersion } = {}) {
    const g = cfg.gpm;
    const errors = [];
    const warnings = [];
    if (kernelVersion && g.brand?.version !== kernelVersion) {
        errors.push(`brand.version ${g.brand?.version} khác version core ${kernelVersion}`);
    }
    for (const [where, mode] of collectModes(g, 'gpm', [])) {
        if (!VALID_MODES.has(mode)) errors.push(`${where.replace(/^gpm\./, '')} = "${mode}" không hợp lệ (chỉ real/noise/fake)`);
    }
    if (g.geo_location?.mode === 'fake' && !g.timezone) {
        warnings.push('geo_location đang fake nhưng thiếu timezone');
    }
    if (g.webRTC?.mode === 'fake' && !g.webRTC.publicIP) {
        warnings.push('webRTC đang fake nhưng thiếu publicIP');
    }
    return { errors, warnings };
}

/** Độ lệch UTC (phút) của một múi giờ IANA tại thời điểm date. */
export function utcOffsetMinutes(timeZone, date = new Date()) {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
            timeZone, hourCycle: 'h23',
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit'
        }).formatToParts(date).map((p) => [p.type, p.value])
    );
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    const whole = Math.floor(date.getTime() / 1000) * 1000;
    return Math.round((asUtc - whole) / 60000);
}

/** Kích thước cửa sổ cố định theo seed (FNV-1a), không nhỏ hơn 1280×720. */
export function windowSizeFor(seed) {
    let h = 0x811c9dc5;
    for (const ch of String(seed)) {
        h ^= ch.codePointAt(0);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return { ...WINDOW_SIZES[h % WINDOW_SIZES.length] };
}
