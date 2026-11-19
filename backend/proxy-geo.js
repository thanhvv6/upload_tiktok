// Vị trí của IP thoát proxy, để timezone / toạ độ / IP WebRTC của trình duyệt
// khớp đúng IP mà website nhìn thấy.
//
// Truy vấn ip-api.com đi QUA chính proxy của profile, nên kết quả là vị trí IP
// thoát chứ không phải IP máy. Chỉ gửi truy vấn IP, không gửi gì của tài khoản.
// Kết quả được cache trong Default/GPMSoft/proxy_geo.json theo khoá
// server|username: chỉ tra lại khi proxy đổi.

import fs from 'node:fs';
import path from 'node:path';
import axios from 'axios';

const GEO_URL = 'http://ip-api.com/json/?fields=status,query,timezone,lat,lon,countryCode';
const TIMEOUT_MS = 8000;
const CACHE_REL = path.join('Default', 'GPMSoft', 'proxy_geo.json');

/** Cấu hình proxy kiểu Playwright → kiểu axios. Chỉ http/https; socks trả null. */
export function toAxiosProxy(proxy) {
    if (!proxy?.server) return null;
    let url;
    try {
        url = new URL(proxy.server);
    } catch {
        return null;
    }
    const protocol = url.protocol.replace(':', '');
    if (protocol !== 'http' && protocol !== 'https') return null;
    const out = { protocol, host: url.hostname, port: Number(url.port || (protocol === 'https' ? 443 : 80)) };
    if (proxy.username) out.auth = { username: proxy.username, password: proxy.password ?? '' };
    return out;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tra vị trí IP thoát, thử tối đa `attempts` lần. Thất bại hẳn → null. */
export async function fetchProxyGeo(proxy, { http = axios, attempts = 3, sleep = defaultSleep } = {}) {
    const axiosProxy = toAxiosProxy(proxy);
    if (!axiosProxy) return null;
    for (let i = 1; i <= attempts; i++) {
        try {
            const { data } = await http.get(GEO_URL, { proxy: axiosProxy, timeout: TIMEOUT_MS });
            if (data?.status === 'success') {
                return { timezone: data.timezone, lat: data.lat, lon: data.lon, ip: data.query, countryCode: data.countryCode };
            }
        } catch {
            // thử lại bên dưới
        }
        if (i < attempts) await sleep(1000 * i);
    }
    return null;
}

const cacheKey = (proxy) => `${proxy.server}|${proxy.username ?? ''}`;

function readCache(file) {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return parsed && typeof parsed.entries === 'object' ? parsed : { entries: {} };
    } catch {
        return { entries: {} };
    }
}

/** Vị trí IP thoát của proxy, dùng cache nếu proxy chưa đổi. null nếu tra không được. */
export async function resolveProxyGeo(userDataDir, proxy, { fetchGeo = fetchProxyGeo } = {}) {
    const file = path.join(userDataDir, CACHE_REL);
    const cache = readCache(file);
    const key = cacheKey(proxy);
    if (cache.entries[key]?.geo) return { geo: cache.entries[key].geo, cached: true };

    const geo = await fetchGeo(proxy);
    if (!geo) return null;
    cache.entries[key] = { geo, at: new Date().toISOString() };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cache, null, 2));
    return { geo, cached: false };
}
