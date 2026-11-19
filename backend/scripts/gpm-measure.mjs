// Đo xem các profile chạy core GPM có thật sự khác nhau không.
//
//   node scripts/gpm-measure.mjs
//
// Tạo ba thư mục tạm: profile A mở hai lần (A1, A2), profile B mở một lần.
// Kỳ vọng: A1 == A2 ở mọi chỉ số (danh tính ổn định), A != B ở canvas, audio,
// clientRect (danh tính riêng). Không dùng proxy, không mở trang ngoài, không
// đụng thư mục profiles/ thật. Xoá thư mục tạm khi xong.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { launchProfileBrowser } from '../browser-launch.js';
import { pickGpmCore } from '../gpm-core.js';

// Chạy trong trang: thu các chỉ số fingerprint, băm phần lớn bằng FNV-1a
// (about:blank không phải secure context nên không có crypto.subtle).
async function probe() {
    const sha = async (text) => {
        let h = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        return h.toString(16).padStart(8, '0');
    };

    const canvas = document.createElement('canvas');
    canvas.width = 240; canvas.height = 60;
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'top';
    ctx.font = '16px Arial';
    ctx.fillStyle = '#f60'; ctx.fillRect(10, 10, 100, 30);
    ctx.fillStyle = '#069'; ctx.fillText('GPM measure ✓ 123', 4, 20);
    ctx.fillStyle = 'rgba(102, 204, 0, 0.7)'; ctx.fillText('GPM measure ✓ 123', 6, 24);
    const canvasHash = await sha(canvas.toDataURL());

    const audioCtx = new OfflineAudioContext(1, 44100, 44100);
    const osc = audioCtx.createOscillator();
    osc.type = 'triangle'; osc.frequency.value = 10000;
    const comp = audioCtx.createDynamicsCompressor();
    osc.connect(comp); comp.connect(audioCtx.destination); osc.start(0);
    const rendered = await audioCtx.startRendering();
    const samples = rendered.getChannelData(0).slice(4500, 5000);
    const audioHash = await sha(Array.from(samples).join(','));

    const glCanvas = document.createElement('canvas');
    const gl = glCanvas.getContext('webgl');
    let webglRenderer = null; let webglPixels = null;
    if (gl) {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        webglRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null;
        gl.clearColor(0.2, 0.4, 0.6, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        const px = new Uint8Array(4 * 16);
        gl.readPixels(0, 0, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, px);
        webglPixels = await sha(Array.from(px).join(','));
    }

    const span = document.createElement('span');
    span.style.font = '23px Georgia'; span.textContent = 'GPM clientRect measure';
    document.body.appendChild(span);
    const r = span.getBoundingClientRect();
    const rectHash = await sha([r.x, r.y, r.width, r.height].join(','));
    span.remove();

    return {
        canvas: canvasHash,
        audio: audioHash,
        webglPixels,
        clientRect: rectHash,
        webglRenderer,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        languages: navigator.languages.join(','),
        screen: `${screen.width}x${screen.height}`,
        inner: `${innerWidth}x${innerHeight}`,
        cores: navigator.hardwareConcurrency,
        memory: navigator.deviceMemory,
        webdriver: navigator.webdriver
    };
}

async function measure(dir, profile) {
    const ctx = await launchProfileBrowser(dir, profile, {
        headless: false,
        args: ['--disable-blink-features=AutomationControlled']
    }, { log: () => {} });
    try {
        const page = ctx.pages()[0] ?? await ctx.newPage();
        await page.goto('about:blank');
        return await page.evaluate(probe);
    } finally {
        await ctx.close();
    }
}

async function main() {
    const core = pickGpmCore();
    if (!core) {
        console.error('Không tìm thấy core GPM trên máy.');
        process.exit(1);
    }
    console.log(`Core: ${core.name} ${core.version}`);

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpm-measure-'));
    const dirA = path.join(root, 'A');
    const dirB = path.join(root, 'B');
    try {
        const a1 = await measure(dirA, { id: 'measure-A', name: 'measure-A', use_gpm: 1 });
        const a2 = await measure(dirA, { id: 'measure-A', name: 'measure-A', use_gpm: 1 });
        const b = await measure(dirB, { id: 'measure-B', name: 'measure-B', use_gpm: 1 });

        console.table({ A1: a1, A2: a2, B: b });

        let failed = 0;
        const check = (label, ok) => {
            console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
            if (!ok) failed++;
        };
        for (const key of Object.keys(a1)) check(`A1 == A2: ${key}`, a1[key] === a2[key]);
        for (const key of ['canvas', 'audio', 'clientRect']) check(`A != B: ${key}`, a1[key] !== b[key]);
        check('webdriver is false', a1.webdriver === false && b.webdriver === false);
        process.exitCode = failed > 0 ? 1 : 0;
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
