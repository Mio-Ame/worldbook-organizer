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

import { showToast } from './host.js';
import { DIAG_PRIVACY_NOTICE, resolveUploadTarget, uploadDiagnostic } from './diag-upload.js';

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



let _installed = false;
let _cleanup = null;
/** 当前打开的菜单节点与其 document 级监听的摘除函数（两者必须成对清掉）。 */
let _menuEl = null;
let _menuCleanup = null;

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
    const target = resolveUploadTarget();
    if (target.url) {
        if (!globalThis.confirm(DIAG_PRIVACY_NOTICE)) return;
        const result = await uploadDiagnostic(text);
        if (result.ok) {
            showToast('success', `诊断已上传（${sizeKb} KB${result.id ? ' #' + String(result.id).slice(-8) : ''}）`);
            return;
        }
        showToast('warning', `上传失败（${result.status || result.error || '未知'}），改为本地导出`);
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

/** 下载详细诊断：与设置面板那条路用**同一份** dev 报告（不在手机上降级）。 */
function exportDetailedDownload() {
    const text = buildDiagnostic('dev');
    if (!text) {
        showToast('warning', '诊断尚未就绪，请先打开一次世界书下拉再试');
        return;
    }
    const sizeKb = Math.max(1, Math.round(text.length / 1024));
    try {
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `wbo-diagnostic-detailed-${stamp()}.txt`;
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        showToast('success', `已生成详细诊断文件（${sizeKb} KB）`);
        return;
    } catch { /* 落盘失败就走复制 */ }
    copyText(text, `已复制详细诊断（${sizeKb} KB）`);
}
function exportEnv() {
    const text = buildDiagnostic('env');
    if (!text) {
        showToast('warning', '诊断尚未就绪，请先打开一次世界书下拉再试');
        return;
    }
    copyText(text, `已复制精炼诊断（${Math.max(1, Math.round(text.length / 1024))} KB）`);
}

/**
 * 第三方收纳脚本接管判定（只看结构，不认任何具体类名/前缀，也不认版本号）：
 *   1) 球已被搬离 `document.body` —— 说明它被收进了别人的容器；
 *   2) 球上出现任意 `data-*ignore` 标记 —— 对端在要求各方让位。
 * 命中任一条即完全放手：不写 display、不写位置，避免每帧与对端互相抢夺同一只球（AGENTS §11）。
 */
function isAdoptedByCollector(ball, doc) {
    if (!ball || !doc?.body) return false;
    if (ball.parentElement !== doc.body) return true;
    return Array.from(ball.attributes || []).some((attr) => /^data-[\w-]*ignore$/i.test(attr.name));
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

    // 只用"点击"：不再有长按手势（用户不会去长按一个按钮）。
    // 菜单的两个收尾动作（移除节点 + 摘掉 document 上的「点外面关闭」监听）必须成对，
    // 否则每开一次菜单就在 document 上留下一个闭包持着已摘除的节点，属于泄漏。
    const openMenu = () => {
        closeMenu();
        const menu = doc.createElement('div');
        menu.id = 'wbo-diag-ball-menu';
        menu.style.cssText = [
            'position:fixed',
            'z-index:2147483001',
            'min-width:180px',
            'padding:6px',
            'border-radius:10px',
            'border:1px solid rgba(255,255,255,0.25)',
            'background:rgba(30,32,38,0.96)',
            'color:#eaeae7',
            'font-size:13px',
            'box-shadow:0 8px 24px rgba(0,0,0,0.45)',
            'display:flex',
            'flex-direction:column',
            'gap:4px',
        ].join(';');
        const rect = ball.getBoundingClientRect();
        menu.style.left = Math.max(8, Math.min(rect.left - 140, (globalThis.innerWidth || 800) - 200)) + 'px';
        menu.style.top = Math.max(8, rect.top - 8 - 132) + 'px';
        const item = (label, hint, onClick, action = '') => {
            const button = doc.createElement('button');
            button.type = 'button';
            if (action) button.setAttribute('data-diag-action', action);
            button.style.cssText = 'display:flex;flex-direction:column;align-items:flex-start;gap:1px;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:inherit;cursor:pointer;text-align:start';
            const main = doc.createElement('span');
            main.textContent = label;
            const sub = doc.createElement('span');
            sub.textContent = hint;
            sub.style.cssText = 'opacity:0.6;font-size:11px';
            button.append(main, sub);
            button.addEventListener('pointerenter', () => { button.style.background = 'rgba(255,255,255,0.08)'; });
            button.addEventListener('pointerleave', () => { button.style.background = 'transparent'; });
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                closeMenu();
                onClick();
            });
            menu.append(button);
        };
        item('上传详细诊断', '只含环境与脱敏日志，不含世界书/人设', () => { void exportDetailed(); }, 'upload');
        item('下载详细诊断', '生成 .txt，自己发送', () => { exportDetailedDownload(); }, 'download');
        item('复制精炼诊断', '约 0.5 KB，只含环境与判定', () => { exportEnv(); }, 'env');
        doc.body.append(menu);
        _menuEl = menu;
        const close = (event) => {
            if (menu.contains(event.target)) return;
            closeMenu();
        };
        doc.addEventListener('pointerdown', close, true);
        _menuCleanup = () => { doc.removeEventListener('pointerdown', close, true); };
    };
    const closeMenu = () => {
        if (_menuCleanup) {
            try { _menuCleanup(); } catch { /* ignore */ }
            _menuCleanup = null;
        }
        if (_menuEl) {
            _menuEl.remove();
            _menuEl = null;
        }
    };
    const onClick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (_menuEl) {
            closeMenu();
            return;
        }
        openMenu();
    };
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
            // 已被第三方收纳脚本接管就彻底让位：每帧写 display 只会和它互相抢同一只球（AGENTS §11）。
            if (isAdoptedByCollector(ball, doc)) return;
            ball.style.display = doc.querySelector(overlaySelector) ? 'none' : 'flex';
        });
    };
    const visObserver = new MutationObserver(syncVisibility);
    visObserver.observe(doc.body, { childList: true, subtree: true });
    syncVisibility();

    _installed = true;
    // 回收必须逐项成功：这里曾引用过 3 个从未声明的长按遗留标识符（clearLongPress / onPointerDown /
    // onPointerUp），第一个就抛 ReferenceError，被 uninstall 的 try/catch 吞掉 → 球与 body 观察器
    // 永远留在页面上（AGENTS §12 第 3 条）。现在只保留真实注册过的东西。
    _cleanup = () => {
        closeMenu();
        visObserver.disconnect();
        if (visFrame !== null) cancelAnimationFrame(visFrame);
        visFrame = null;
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
