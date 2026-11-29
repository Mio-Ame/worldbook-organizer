/**
 * 诊断悬浮球（dev 版常驻）。
 *
 * 用户 2026-11-29 明确要求：dev 分支里要有一个随手可点的球，快速把**详细诊断**带出设备。
 * 它和历史上的 `#wbo-quick-diag` 不是同一个东西（那个是调试残留，曾被整轮删掉）；这里：
 *   - 独立 id `wbo-diag-ball`，独立模块，设置里可以关掉（`showDiagBall !== false`）；
 *   - 点一下 = 导出**详细**诊断（手机优先分享文件 → 再退到下载 → 最后复制到剪贴板）；
 *   - 长按 600ms = 复制精简诊断（详细版在手机上实在导不出去时的兜底）。
 * 任何书名 / 角色名都不会进报告。
 */

import { getSettings, showToast } from './host.js';

const BALL_ID = 'wbo-diag-ball';
const BALL_SIZE = 44;
const LONG_PRESS_MS = 600;
/** 按住更久 = 自检（把一屏结论复制到剪贴板，替代 F12）。 */
const LONG_PRESS_DEEP_MS = 1500;

/**
 * 诊断直传的默认出口（作者自己的 Cloudflare Worker + KV）。
 * 用户点一下球就直接把详细诊断 POST 上去，不用下载文件、不用去 Discord。
 * 令牌会随扩展源码公开 —— 与同类扩展的做法一致；服务端靠「随机路径 + 令牌 + 每 IP 每分钟 10 条 +
 * 128 KB 上限」挡滥用，只存纯文本、不执行、30 天自动过期。
 * 想换成自己的接收端：设置 `diagnosticUploadUrl` / `diagnosticUploadToken` 覆盖即可。
 */
const DEFAULT_UPLOAD_URL = 'https://wbo-feedback.16738231.workers.dev/feedback/9f3a7c1d';
const DEFAULT_UPLOAD_TOKEN = 'wbo-5cd7abe63c0b4e9d9d613a7630d4a94e';

let _installed = false;
let _cleanup = null;

function buildDiagnostic(mode) {
    try {
        return globalThis.window?.wboBuildDiagnostic?.(mode) || '';
    } catch {
        return '';
    }
}

function stamp() {
    return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

async function copyText(text, okMessage) {
    try {
        await navigator.clipboard.writeText(text);
        showToast('success', okMessage);
        return true;
    } catch {
        console.log('[worldbook-organizer] 诊断\n' + text);
        showToast('warning', '自动复制失败，已打印到控制台');
        return false;
    }
}

async function exportDetailed() {
    const text = buildDiagnostic('dev');
    if (!text) {
        showToast('warning', '诊断尚未就绪，请先打开一次世界书下拉再试');
        return;
    }
    const sizeKb = Math.max(1, Math.round(text.length / 1024));
    // 直传作者：默认就走作者自己的接收端；设置里可覆盖。失败才退回下载 + 复制。
    const settings = (() => {
        try { return getSettings() || {}; } catch { return {}; }
    })();
    const uploadUrl = String(settings.diagnosticUploadUrl || DEFAULT_UPLOAD_URL).trim();
    const uploadToken = String(settings.diagnosticUploadToken || DEFAULT_UPLOAD_TOKEN).trim();
    if (uploadUrl) {
        try {
            const res = await fetch(uploadUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'text/plain;charset=utf-8',
                    'x-wbo-token': uploadToken,
                },
                body: text,
            });
            if (res.ok) {
                const payload = await res.json().catch(() => null);
                const id = payload?.id ? ` #${String(payload.id).slice(-8)}` : '';
                showToast('success', `诊断已直接上传（${sizeKb} KB${id}）`);
                return;
            }
            showToast('warning', `上传失败（HTTP ${res.status}），改为本地导出`);
        } catch {
            showToast('warning', '上传失败（网络），改为本地导出');
        }
    }
    const name = `wbo-diagnostic-detailed-${stamp()}.txt`;
    const file = (() => {
        try { return new File([text], name, { type: 'text/plain' }); } catch { return null; }
    })();
    // 桌面版 Edge/Chrome 的 navigator.share 会弹 Windows 共享面板，常常直接报
    // 「我们无法为你显示所有共享方法」——所以桌面只走下载 + 剪贴板，手机上才先试分享。
    const mobile = Boolean(globalThis.matchMedia?.('(max-width: 680px)')?.matches)
        || (Boolean(globalThis.matchMedia?.('(pointer: coarse)')?.matches)
            && Number(globalThis.innerWidth || 0) <= 1024);
    if (mobile && file && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
        try {
            await navigator.share({ files: [file], title: name });
            showToast('success', `已分享详细诊断（${sizeKb} KB）`);
            return;
        } catch { /* 用户取消或平台不支持：继续走下载 */ }
    }
    try {
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        showToast('success', `已生成详细诊断文件（${sizeKb} KB）`);
    } catch {
        await copyText(text, `已复制详细诊断（${sizeKb} KB）`);
        return;
    }
    // 下载在手机上也可能是静默失败，顺手留一份在剪贴板。
    copyText(text, `已复制详细诊断（${sizeKb} KB）`).catch(() => {});
}

async function runSelfCheck() {
    const text = (() => {
        try { return globalThis.window?.wboBuildDiagnostic?.('check') || ''; } catch { return ''; }
    })();
    if (!text) {
        showToast('warning', '自检尚未就绪，请先打开一次世界书下拉再试');
        return;
    }
    try {
        await navigator.clipboard.writeText(text);
        showToast('success', '自检结果已复制（' + text.split('\n').length + ' 行）');
    } catch {
        console.log('[worldbook-organizer] 自检\n' + text);
        showToast('warning', '自检结果已打印到控制台');
    }
}

function exportCompact() {
    const text = buildDiagnostic('compact');
    if (!text) {
        showToast('warning', '诊断尚未就绪，请先打开一次世界书下拉再试');
        return;
    }
    copyText(text, `已复制精简诊断（${Math.max(1, Math.round(text.length / 1024))} KB）`);
}

export function installDevDiagBall() {
    if (_installed) return;
    const doc = globalThis.document;
    if (!doc) return;
    doc.getElementById(BALL_ID)?.remove();
    const ball = doc.createElement('button');
    ball.id = BALL_ID;
    ball.type = 'button';
    ball.title = '点击：上传详细诊断 / 长按 0.6 秒：复制精简 / 长按 1.5 秒：自检';
    ball.setAttribute('aria-label', '导出详细诊断（长按可自检）');
    ball.textContent = '诊';
    // 样式写死在内联里：不碰样式分片，也避免和「不许出现调试球」的旧守卫互相牵连。
    ball.style.cssText = [
        'position:fixed',
        'right:10px',
        `bottom:${BALL_SIZE + 24}px`,
        `width:${BALL_SIZE}px`,
        `height:${BALL_SIZE}px`,
        'border-radius:50%',
        'border:1px solid rgba(255,255,255,0.35)',
        'background:rgba(38,40,48,0.82)',
        'color:#f2f2f0',
        'font-size:15px',
        'font-weight:600',
        'line-height:1',
        'z-index:2147483000',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'cursor:pointer',
        'touch-action:manipulation',
        'box-shadow:0 2px 10px rgba(0,0,0,0.35)',
        'opacity:0.9',
    ].join(';');

    let longPressTimer = null;
    let longPressDeepTimer = null;
    let longPressFired = false;
    const clearLongPress = () => {
        if (longPressTimer !== null) clearTimeout(longPressTimer);
        if (longPressDeepTimer !== null) clearTimeout(longPressDeepTimer);
        longPressTimer = null;
        longPressDeepTimer = null;
    };
    const onPointerDown = (event) => {
        event.stopPropagation();
        longPressFired = false;
        clearLongPress();
        longPressTimer = setTimeout(() => {
            longPressFired = true;
            exportCompact();
            longPressDeepTimer = setTimeout(() => {
                longPressFired = true;
                runSelfCheck();
            }, LONG_PRESS_DEEP_MS - LONG_PRESS_MS);
        }, LONG_PRESS_MS);
    };
    const onPointerUp = (event) => {
        event.stopPropagation();
        clearLongPress();
    };
    const onClick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (longPressFired) { longPressFired = false; return; }
        exportDetailed();
    };
    ball.addEventListener('pointerdown', onPointerDown);
    ball.addEventListener('pointerup', onPointerUp);
    ball.addEventListener('pointercancel', onPointerUp);
    ball.addEventListener('pointerleave', onPointerUp);
    ball.addEventListener('click', onClick);
    doc.body.append(ball);

    // 「悬浮球的面板问题」：球固定在右下角，而我们自己的窗口右下角正是缩放把手 —— 球压在上面
    // 会吞掉拖拽。所以只要有插件窗口/遮罩打开，球就先隐藏（窗口里的「设置 → 诊断」仍然可用）。
    const overlaySelector = '.wbo-overlay, .wbo-modal, .wbo-gm-floating-panel, .wbo-diag-menu';
    let visFrame = null;
    const syncVisibility = () => {
        if (visFrame !== null) return;
        visFrame = requestAnimationFrame(() => {
            visFrame = null;
            ball.style.display = doc.querySelector(overlaySelector) ? 'none' : 'flex';
        });
    };
    const visObserver = new MutationObserver(syncVisibility);
    visObserver.observe(doc.body, { childList: true, subtree: true });
    syncVisibility();

    _installed = true;
    _cleanup = () => {
        clearLongPress();
        visObserver.disconnect();
        if (visFrame !== null) cancelAnimationFrame(visFrame);
        visFrame = null;
        ball.removeEventListener('pointerdown', onPointerDown);
        ball.removeEventListener('pointerup', onPointerUp);
        ball.removeEventListener('pointercancel', onPointerUp);
        ball.removeEventListener('pointerleave', onPointerUp);
        ball.removeEventListener('click', onClick);
        ball.remove();
        _installed = false;
        _cleanup = null;
    };
}

export function uninstallDevDiagBall() {
    try { _cleanup?.(); } catch { /* ignore */ }
    _installed = false;
    _cleanup = null;
}
