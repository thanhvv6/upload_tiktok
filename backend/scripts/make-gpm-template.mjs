// Tạo mẫu cấu hình GPM cho một hệ điều hành từ gpm_fg.dat của một profile GPM
// thật trên chính máy đó (vì khối webgl.parameter phản ánh GPU của máy).
//
//   node scripts/make-gpm-template.mjs <đường-dẫn-gpm_fg.dat> <darwin|win32>
//
// Ghi ra backend/gpm-default-config.<platform>.json. File nguồn chỉ được đọc.
// Mọi dữ liệu riêng (license, tên, IP, toạ độ, múi giờ, tài khoản proxy) bị xoá:
// tool tự điền chúng cho từng profile lúc mở trình duyệt.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Các nhóm cần khác nhau giữa các profile trên cùng một máy.
const NOISE_GROUPS = ['canvas', 'webgl', 'clientRect', 'font', 'audio', 'navigator'];
// Các nhóm tool tự căn theo proxy, hoặc để giá trị thật.
const REAL_GROUPS = ['screen', 'webRTC', 'geo_location'];

export function sanitizeGpmTemplate(config) {
    const g = structuredClone(config).gpm;
    if (!g) throw new Error('File không có khối "gpm" — không phải gpm_fg.dat?');

    g.name = '';
    g.timezone = '';
    g.license = { ...g.license, key: '', machineId: '', thirdparty_key: '' };
    g.webRTC = { ...g.webRTC, publicIP: '' };
    g.overlay_icon = { ...g.overlay_icon, short_title: '' };
    g.proxyAuth = { ...g.proxyAuth, username: '', password: '' };
    g.geo_location = { ...g.geo_location, latitude: 0, longitude: 0 };

    for (const group of NOISE_GROUPS) g[group] = { ...g[group], mode: 'noise' };
    for (const group of REAL_GROUPS) g[group] = { ...g[group], mode: 'real' };

    return { gpm: g };
}

function main() {
    const [source, platform] = process.argv.slice(2);
    if (!source || !['darwin', 'win32'].includes(platform)) {
        console.error('Cách dùng: node scripts/make-gpm-template.mjs <gpm_fg.dat> <darwin|win32>');
        process.exit(1);
    }
    const decoded = JSON.parse(Buffer.from(fs.readFileSync(source, 'utf8').trim(), 'base64').toString('utf8'));
    const out = path.join(__dirname, '..', `gpm-default-config.${platform}.json`);
    fs.writeFileSync(out, JSON.stringify(sanitizeGpmTemplate(decoded), null, 2) + '\n');
    console.log(`Đã ghi ${out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
