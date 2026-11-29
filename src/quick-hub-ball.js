/**
 * 世界书「快速开关」悬浮球 + 小面板。
 *
 * 目标（需求 13）：随时把**当前正在编辑的那本世界书**的条目开关拨一遍，不用绕去完整面板。
 * 设计约束（都是踩过的坑换来的）：
 *   - 球可拖动、贴边吸附、位置与面板尺寸都记住；
 *   - 面板默认 320×420（比参考实现小一圈），可拖动标题栏、可拖右下角缩放，最小 260×300、最大 92vw/80vh；
 *   - 只有点「×」或点面板外面才关（不会一点就跑）；
 *   - **有插件窗口打开时自动让位**（球/面板压在自己窗口的缩放角上会吞掉拖拽，这条在诊断球上验过）；
 *   - 样式全部内联 + 主题变量兜底，不往样式分片里写规则，避免 cascade 被动；
 *   - 与诊断球（`#wbo-diag-ball`）互不相干，id / 存储键 / 关闭规则各自独立。
 */

import { fetchWorldbookEntryList, getCurrentEditorWorldName, saveWorldbookEntryPatch, showToast } from './host.js';

const BALL_ID = 'wbo-quick-hub-ball';
const PANEL_ID = 'wbo-quick-hub-panel';
const POS_KEY = 'wbo-hub:ball-pos';
const PANEL_POS_KEY = 'wbo-hub:panel-pos';
const SIZE_KEY = 'wbo-hub:panel-size';
const BALL_SIZE = 46;
const MIN_W = 260;
const MIN_H = 300;
const MAX_W_RATIO = 0.92;
const MAX_H_RATIO = 0.8;

let _installed = false;
let _cleanup = null;

function readJSON(key, fallback) {
    try {
        const raw = globalThis.localStorage?.getItem(key);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
        return fallback;
    }
}

function writeJSON(key, value) {
    try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max));
}

function themeVars(el) {
    try {
        const computed = getComputedStyle(document.body);
        const surface = computed.getPropertyValue('--SmartThemeBlurTintColor').trim();
        const fg = computed.getPropertyValue('--SmartThemeBodyColor').trim();
        el.style.setProperty('--wbo-hub-surface', surface || 'rgba(30,32,38,0.94)');
        el.style.setProperty('--wbo-hub-fg', fg || '#e9e9e6');
    } catch { /* ignore */ }
}

/**
 * @param {{ onOpenManager?: () => void }} [options]
 */
export function installQuickHubBall({ onOpenManager } = {}) {
    if (_installed) return;
    const doc = globalThis.document;
    if (!doc?.body) return;

    doc.getElementById(BALL_ID)?.remove();
    doc.getElementById(PANEL_ID)?.remove();

    /* ---------- 球 ---------- */
    const ball = doc.createElement('button');
    ball.id = BALL_ID;
    ball.type = 'button';
    ball.textContent = '书';
    ball.title = '快速开关当前世界书的条目（可拖动）';
    ball.setAttribute('aria-label', '快速开关世界书条目');
    const savedPos = readJSON(POS_KEY, null);
    const clampBall = (x, y) => ({
        x: clamp(x, 4, globalThis.innerWidth - BALL_SIZE - 4),
        y: clamp(y, 4, globalThis.innerHeight - BALL_SIZE - 4),
    });
    const startPos = clampBall(
        Number.isFinite(savedPos?.x) ? savedPos.x : globalThis.innerWidth - BALL_SIZE - 14,
        Number.isFinite(savedPos?.y) ? savedPos.y : globalThis.innerHeight - BALL_SIZE - 96,
    );
    ball.style.cssText = [
        'position:fixed',
        `left:${startPos.x}px`,
        `top:${startPos.y}px`,
        `width:${BALL_SIZE}px`,
        `height:${BALL_SIZE}px`,
        'border-radius:50%',
        'border:1px solid rgba(255,255,255,0.28)',
        'background:var(--wbo-hub-surface, rgba(32,34,40,0.92))',
        'color:var(--wbo-hub-fg, #ececea)',
        'font-size:16px',
        'font-weight:600',
        'line-height:1',
        'z-index:2147482900',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'cursor:grab',
        'touch-action:none',
        'box-shadow:0 3px 12px rgba(0,0,0,0.35)',
        'opacity:0.94',
        'padding:0',
        'user-select:none',
    ].join(';');
    themeVars(ball);

    /* ---------- 面板 ---------- */
    const savedSize = readJSON(SIZE_KEY, null);
    const savedPanelPos = readJSON(PANEL_POS_KEY, null);
    const panel = doc.createElement('div');
    panel.id = PANEL_ID;
    panel.hidden = true;
    panel.style.display = 'none';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '世界书快速开关');
    const size = {
        w: clamp(Number(savedSize?.w) || 320, MIN_W, Math.round(globalThis.innerWidth * MAX_W_RATIO)),
        h: clamp(Number(savedSize?.h) || 420, MIN_H, Math.round(globalThis.innerHeight * MAX_H_RATIO)),
    };
    panel.style.cssText = [
        'position:fixed',
        `width:${size.w}px`,
        `height:${size.h}px`,
        'min-width:260px',
        'min-height:300px',
        'z-index:2147482901',
        'flex-direction:column',
        'border-radius:12px',
        'border:1px solid rgba(255,255,255,0.18)',
        'background:var(--wbo-hub-surface, rgba(30,32,38,0.96))',
        'color:var(--wbo-hub-fg, #e9e9e6)',
        'box-shadow:0 12px 36px rgba(0,0,0,0.45)',
        'font-size:var(--wbo-hub-font, 13px)',
        'overflow:hidden',
        'box-sizing:border-box',
    ].join(';');

    const placePanel = () => {
        const px = Number.isFinite(savedPanelPos?.x) ? savedPanelPos.x : Math.max(8, startPos.x - size.w - 10);
        const py = Number.isFinite(savedPanelPos?.y) ? savedPanelPos.y : startPos.y;
        panel.style.left = `${clamp(px, 8, globalThis.innerWidth - size.w - 8)}px`;
        panel.style.top = `${clamp(py, 8, globalThis.innerHeight - size.h - 8)}px`;
    };

    panel.innerHTML = `
        <div data-hub-header style="display:flex;align-items:center;gap:8px;padding:8px 10px;cursor:move;border-bottom:1px solid rgba(255,255,255,0.12);font-weight:600">
            <span data-hub-title style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">快速开关</span>
            <button type="button" data-hub-close title="关闭" aria-label="关闭" style="border:0;background:transparent;color:inherit;font-size:15px;cursor:pointer;line-height:1;padding:2px 4px">✕</button>
        </div>
        <div style="display:flex;gap:6px;padding:8px 10px;align-items:center">
            <input data-hub-search type="search" spellcheck="false" placeholder="搜索条目…" style="flex:1;min-width:0;padding:5px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.2);background:rgba(0,0,0,0.22);color:inherit;font-size:inherit">
            <button type="button" data-hub-all="1" title="全部开启" style="border:1px solid rgba(255,255,255,0.2);background:transparent;color:inherit;border-radius:6px;padding:4px 6px;cursor:pointer;font-size:inherit">全开</button>
            <button type="button" data-hub-all="0" title="全部关闭" style="border:1px solid rgba(255,255,255,0.2);background:transparent;color:inherit;border-radius:6px;padding:4px 6px;cursor:pointer;font-size:inherit">全关</button>
        </div>
        <div data-hub-list style="flex:1;overflow:auto;padding:2px 6px 8px"></div>
        <div style="display:flex;align-items:center;gap:8px;padding:7px 10px;border-top:1px solid rgba(255,255,255,0.12);font-size:0.9em;opacity:0.9">
            <span data-hub-status style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">—</span>
            <button type="button" data-hub-open title="打开完整面板" style="border:1px solid rgba(255,255,255,0.2);background:transparent;color:inherit;border-radius:6px;padding:4px 8px;cursor:pointer;font-size:inherit">完整面板</button>
        </div>
        <div data-hub-resize title="拖动调整窗口大小" style="position:absolute;right:0;bottom:0;width:14px;height:14px;cursor:nwse-resize;background:linear-gradient(135deg,transparent 50%,rgba(255,255,255,0.35) 50%)"></div>
    `;
    placePanel();

    const titleEl = panel.querySelector('[data-hub-title]');
    const listEl = panel.querySelector('[data-hub-list]');
    const statusEl = panel.querySelector('[data-hub-status]');
    const searchEl = panel.querySelector('[data-hub-search]');
    const rows = [];
    let bookName = '';

    const renderRows = () => {
        const term = String(searchEl?.value || '').trim().toLowerCase();
        let shown = 0;
        for (const row of rows) {
            const hit = !term || row.text.toLowerCase().includes(term);
            row.el.hidden = !hit;
            if (hit) shown += 1;
        }
        const enabledCount = rows.filter((row) => row.input.checked).length;
        statusEl.textContent = bookName
            ? `${bookName} · 显示 ${shown}/${rows.length} · 已开 ${enabledCount}`
            : '未选择世界书';
    };

    const load = async () => {
        bookName = String(getCurrentEditorWorldName?.() || '');
        rows.length = 0;
        listEl.textContent = '';
        if (!bookName) {
            titleEl.textContent = '快速开关';
            statusEl.textContent = '请先在世界书面板里选择一本书';
            return;
        }
        titleEl.textContent = `快速开关 · ${bookName}`;
        statusEl.textContent = '读取条目…';
        const result = await fetchWorldbookEntryList(bookName).catch(() => null);
        if (!result?.ok) {
            statusEl.textContent = result?.error || '读取失败';
            return;
        }
        for (const item of result.items || []) {
            const rowEl = doc.createElement('label');
            rowEl.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:6px;cursor:pointer';
            rowEl.addEventListener('pointerenter', () => { rowEl.style.background = 'rgba(255,255,255,0.06)'; });
            rowEl.addEventListener('pointerleave', () => { rowEl.style.background = 'transparent'; });
            const input = doc.createElement('input');
            input.type = 'checkbox';
            input.checked = !item.disable;
            input.spellcheck = false;
            input.dataset.uid = String(item.uid);
            const text = doc.createElement('span');
            text.textContent = String(item.title || `条目 ${item.uid}`);
            text.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
            rowEl.append(input, text);
            input.addEventListener('change', async () => {
                input.disabled = true;
                const res = await saveWorldbookEntryPatch(bookName, item.uid, { disable: !input.checked }).catch(() => null);
                input.disabled = false;
                if (!res?.ok) {
                    input.checked = !input.checked;
                    showToast?.('warning', res?.error || '切换失败');
                    return;
                }
                renderRows();
            });
            listEl.append(rowEl);
            rows.push({ el: rowEl, input, text: String(item.title || '') });
        }
        renderRows();
    };

    /* ---------- 开关与关闭规则 ---------- */
    const onDocPointerDown = (event) => {
        if (panel.hidden) return;
        const target = event.target instanceof Node ? event.target : null;
        if (!target) return;
        if (panel.contains(target) || ball.contains(target)) return;
        closePanel();
    };
    const onKeyDown = (event) => {
        if (event.key === 'Escape' && !panel.hidden) closePanel();
    };
    const openPanel = () => {
        panel.hidden = false;
        panel.style.display = 'flex';
        themeVars(ball);
        themeVars(panel);
        load();
    };
    const closePanel = () => {
        panel.hidden = true;
        panel.style.display = 'none';
    };
    panel.querySelector('[data-hub-close]')?.addEventListener('click', closePanel);
    panel.querySelector('[data-hub-open]')?.addEventListener('click', () => { try { onOpenManager?.(); } catch { /* ignore */ } });
    searchEl?.addEventListener('input', renderRows);
    panel.querySelectorAll('[data-hub-all]').forEach((button) => {
        button.addEventListener('click', async () => {
            const wantEnabled = button.getAttribute('data-hub-all') === '1';
            const targets = rows.filter((row) => !row.el.hidden && row.input.checked !== wantEnabled);
            if (!targets.length) return;
            button.disabled = true;
            for (const row of targets) {
                const res = await saveWorldbookEntryPatch(bookName, row.input.dataset.uid || '', { disable: !wantEnabled }).catch(() => null);
                void res;
            }
            button.disabled = false;
            await load();
        });
    });

    /* ---------- 球：拖动 / 点击 ---------- */
    let dragging = null;
    const onBallDown = (event) => {
        event.preventDefault();
        event.stopPropagation();
        dragging = { id: event.pointerId, startX: event.clientX, startY: event.clientY, moved: 0, originLeft: ball.offsetLeft, originTop: ball.offsetTop };
        try { ball.setPointerCapture?.(event.pointerId); } catch { /* 合成事件没有活动指针 */ }
        ball.style.cursor = 'grabbing';
    };
    const onBallMove = (event) => {
        if (!dragging || event.pointerId !== dragging.id) return;
        const dx = event.clientX - dragging.startX;
        const dy = event.clientY - dragging.startY;
        dragging.moved = Math.max(dragging.moved, Math.hypot(dx, dy));
        const next = clampBall(dragging.originLeft + dx, dragging.originTop + dy);
        ball.style.left = `${next.x}px`;
        ball.style.top = `${next.y}px`;
    };
    const onBallUp = (event) => {
        if (!dragging || event.pointerId !== dragging.id) return;
        const moved = dragging.moved;
        dragging = null;
        ball.style.cursor = 'grab';
        // 贴边吸附：离哪边近就吸哪边
        const x = ball.offsetLeft;
        const snappedX = x + BALL_SIZE / 2 < globalThis.innerWidth / 2 ? 10 : globalThis.innerWidth - BALL_SIZE - 10;
        ball.style.left = `${snappedX}px`;
        writeJSON(POS_KEY, { x: snappedX, y: ball.offsetTop });
        if (moved < 5) {
            if (panel.hidden) openPanel(); else closePanel();
        }
    };
    ball.addEventListener('pointerdown', onBallDown);
    ball.addEventListener('pointermove', onBallMove);
    ball.addEventListener('pointerup', onBallUp);
    ball.addEventListener('pointercancel', onBallUp);

    /* ---------- 面板：拖动标题栏 / 拖右下角缩放 ---------- */
    const header = panel.querySelector('[data-hub-header]');
    let panelDrag = null;
    header?.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        panelDrag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, left: panel.offsetLeft, top: panel.offsetTop };
        try { header.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    });
    header?.addEventListener('pointermove', (event) => {
        if (!panelDrag || event.pointerId !== panelDrag.id) return;
        const x = clamp(panelDrag.left + (event.clientX - panelDrag.startX), 4, globalThis.innerWidth - panel.offsetWidth - 4);
        const y = clamp(panelDrag.top + (event.clientY - panelDrag.startY), 4, globalThis.innerHeight - panel.offsetHeight - 4);
        panel.style.left = `${x}px`;
        panel.style.top = `${y}px`;
    });
    header?.addEventListener('pointerup', () => {
        if (!panelDrag) return;
        panelDrag = null;
        writeJSON(PANEL_POS_KEY, { x: panel.offsetLeft, y: panel.offsetTop });
    });

    const resizeHandle = panel.querySelector('[data-hub-resize]');
    let resizing = null;
    resizeHandle?.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
        resizing = { id: event.pointerId, startX: event.clientX, startY: event.clientY, w: panel.offsetWidth, h: panel.offsetHeight };
        try { resizeHandle.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    });
    resizeHandle?.addEventListener('pointermove', (event) => {
        if (!resizing || event.pointerId !== resizing.id) return;
        const w = clamp(resizing.w + (event.clientX - resizing.startX), MIN_W, Math.round(globalThis.innerWidth * MAX_W_RATIO));
        const h = clamp(resizing.h + (event.clientY - resizing.startY), MIN_H, Math.round(globalThis.innerHeight * MAX_H_RATIO));
        panel.style.width = `${w}px`;
        panel.style.height = `${h}px`;
    });
    resizeHandle?.addEventListener('pointerup', () => {
        if (!resizing) return;
        resizing = null;
        writeJSON(SIZE_KEY, { w: panel.offsetWidth, h: panel.offsetHeight });
    });

    doc.addEventListener('pointerdown', onDocPointerDown, true);
    doc.addEventListener('keydown', onKeyDown, true);
    doc.body.append(ball);
    doc.body.append(panel);

    // 插件自己的窗口打开时让位（压在缩放角上会吞拖拽）。
    const overlaySelector = '.wbo-overlay, .wbo-modal, .wbo-gm-floating-panel';
    let visFrame = null;
    const syncVisibility = () => {
        if (visFrame !== null) return;
        visFrame = requestAnimationFrame(() => {
            visFrame = null;
            const blocked = Boolean(doc.querySelector(overlaySelector));
            ball.style.display = blocked ? 'none' : 'flex';
            if (blocked) closePanel();
        });
    };
    const observer = new MutationObserver(syncVisibility);
    observer.observe(doc.body, { childList: true, subtree: true });
    syncVisibility();

    _installed = true;
    _cleanup = () => {
        observer.disconnect();
        if (visFrame !== null) cancelAnimationFrame(visFrame);
        visFrame = null;
        doc.removeEventListener('pointerdown', onDocPointerDown, true);
        doc.removeEventListener('keydown', onKeyDown, true);
        ball.remove();
        panel.remove();
        _installed = false;
        _cleanup = null;
    };
}

export function uninstallQuickHubBall() {
    try { _cleanup?.(); } catch { /* ignore */ }
    _installed = false;
    _cleanup = null;
}
