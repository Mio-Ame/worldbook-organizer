/**
 * Shared fullscreen text editor submodal for comfortable long-entry editing (A.7).
 * - Clean headerless native-preset-style canvas: optional collapsible entry properties
 *   (title/enabled/mode/position/depth/order/keywords, collapsed by default),
 *   token stats + Undo/Redo/Find&Replace/Copy toolbar with a soft inset divider,
 *   direct Save action (when onSave is provided), and unsaved leave protection.
 * - Supports both modal (accordion / entry-groups) and non-modal floating (stitch workbench) modes.
 */

import { createSubModal, closeSubModal, openConfirmDialog } from './panel-window.js';
import { showToast } from './host.js';

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export const FULLSCREEN_EXPAND_SVG = '<svg class="wbo-i" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';

const UNDO_SVG = '<svg class="wbo-i" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
const REDO_SVG = '<svg class="wbo-i" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg>';
const SEARCH_SVG = '<svg class="wbo-i" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const COPY_SVG = '<svg class="wbo-i" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const PREV_SVG = '<svg class="wbo-i" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>';
const NEXT_SVG = '<svg class="wbo-i" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const CLOSE_SVG = '<svg class="wbo-i" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
const CHEVRON_SVG = '<svg class="wbo-i wbo-fse-meta-chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

function defaultFormatStats(text) {
    const s = String(text ?? '');
    const chars = s.length;
    const estTokens = Math.ceil(chars / 2);
    return `${chars} 字 · ≈ ${estTokens} tokens`;
}

async function copyTextFallback(text) {
    const str = String(text ?? '');
    if (!str) return false;
    try {
        if (globalThis.navigator?.clipboard?.writeText) {
            await globalThis.navigator.clipboard.writeText(str);
            return true;
        }
    } catch {
        // Clipboard API unavailable or blocked
    }
    return false;
}

function normalizeEntryMeta(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const modeOptions = Array.isArray(raw.modeOptions) && raw.modeOptions.length > 0
        ? raw.modeOptions.map((o) => ({ value: String(o.value ?? ''), label: String(o.label ?? o.value ?? '') }))
        : [
            { value: 'blue', label: '蓝灯' },
            { value: 'green', label: '绿灯' },
        ];
    const positionOptions = Array.isArray(raw.positionOptions)
        ? raw.positionOptions.map((o) => ({ value: String(o.value ?? ''), label: String(o.label ?? o.value ?? '') }))
        : [];
    return {
        comment: String(raw.comment ?? ''),
        enabled: raw.enabled !== false,
        mode: String(raw.mode ?? modeOptions[0]?.value ?? ''),
        modeOptions,
        position: String(raw.position ?? positionOptions[0]?.value ?? ''),
        positionOptions,
        depth: String(raw.depth ?? ''),
        order: String(raw.order ?? ''),
        key: String(raw.key ?? ''),
    };
}

function formatMetaBrief(meta) {
    if (!meta) return '';
    const parts = [];
    const modeOpt = meta.modeOptions.find((o) => o.value === meta.mode);
    if (modeOpt) parts.push(modeOpt.label.replace(/（.*?）/g, '').trim());
    if (!meta.enabled) parts.push('已禁用');
    if (meta.depth !== '') parts.push(`深度 ${meta.depth}`);
    if (meta.order !== '') parts.push(`顺序 ${meta.order}`);
    return parts.join(' · ');
}

export function openFullscreenTextEditor({
    title = '全屏编辑',
    value = '',
    mono = false,
    formatStats = defaultFormatStats,
    entryMeta = null,
    onApply = () => {},
    onSave = null,
    onInput = null,
    onClose = null,
    floating = false,
    desktopWindowId = '',
    extraWindowClass = '',
    readOnly = false,
    readOnlyTitle = '当前内容只读',
    applyText = '应用到条目',
    saveText = '保存',
    showCancel = true,
    confirmUnsaved = true,
} = {}) {
    const initialValue = String(value ?? '');
    const initialMeta = normalizeEntryMeta(entryMeta);
    const isMono = Boolean(mono);
    const isReadOnly = Boolean(readOnly);
    const hasDirectSave = typeof onSave === 'function';
    let closed = false;
    let saving = false;

    let requestCloseRef = null;
    let ta = null;

    const cleanup = () => {
        if (closed) return;
        closed = true;
        globalThis.visualViewport?.removeEventListener('resize', syncViewportHeight);
        onClose?.(ta ? ta.value : initialValue);
    };

    const windowClasses = ['wbo-fullscreen-editor-modal', String(extraWindowClass || '').trim()].filter(Boolean).join(' ');
    const applyBtnClass = hasDirectSave ? 'wbo-btn' : 'wbo-btn wbo-btn-primary';
    const disabledAttr = isReadOnly ? ` disabled title="${esc(readOnlyTitle)}"` : '';
    const metaTitleInitial = (initialMeta?.comment || String(title ?? '')).trim() || '未命名条目';
    const metaBriefInitial = initialMeta ? formatMetaBrief(initialMeta) : '';

    const metaSectionHtml = initialMeta ? `
        <div class="wbo-fse-meta-bar" data-fse-meta-bar>
            <button type="button" class="wbo-fse-meta-toggle" data-fse-meta-toggle aria-expanded="false">
                <span class="wbo-fse-meta-title" data-fse-meta-title>${esc(metaTitleInitial)}</span>
                ${metaBriefInitial ? `<span class="wbo-fse-meta-brief" data-fse-meta-brief>${esc(metaBriefInitial)}</span>` : '<span class="wbo-fse-meta-brief" data-fse-meta-brief></span>'}
                ${CHEVRON_SVG}
            </button>
            <button type="button" class="wbo-fse-tool-btn wbo-fse-close-btn" data-fse-close title="关闭" aria-label="关闭">${CLOSE_SVG}</button>
        </div>
        <div class="wbo-fse-meta-panel" data-fse-meta-panel hidden>
            <div class="wbo-fse-meta-grid wbo-fse-meta-grid-top">
                <label class="wbo-fse-meta-field wbo-fse-meta-field-grow">
                    <span class="wbo-fse-meta-label">标题</span>
                    <input type="text" class="wbo-input wbo-fse-meta-input" data-fse-meta-field="comment" value="${esc(initialMeta.comment)}" placeholder="条目名称..."${disabledAttr} />
                </label>
                <label class="wbo-fse-meta-field">
                    <span class="wbo-fse-meta-label">触发</span>
                    <select class="wbo-select wbo-fse-meta-input" data-fse-meta-field="mode"${disabledAttr}>
                        ${initialMeta.modeOptions.map((o) => `<option value="${esc(o.value)}"${o.value === initialMeta.mode ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}
                    </select>
                </label>
                <label class="wbo-fse-meta-field wbo-fse-meta-field-check">
                    <span class="wbo-fse-meta-label">状态</span>
                    <button type="button" class="wbo-fse-meta-pill${initialMeta.enabled ? ' is-on' : ''}" data-fse-meta-field="enabled" role="switch" aria-checked="${initialMeta.enabled ? 'true' : 'false'}"${disabledAttr}>${initialMeta.enabled ? '已启用' : '已禁用'}</button>
                </label>
            </div>
            <div class="wbo-fse-meta-grid wbo-fse-meta-grid-mid">
                ${initialMeta.positionOptions.length > 0 ? `
                <label class="wbo-fse-meta-field wbo-fse-meta-field-grow">
                    <span class="wbo-fse-meta-label">位置</span>
                    <select class="wbo-select wbo-fse-meta-input" data-fse-meta-field="position"${disabledAttr}>
                        ${initialMeta.positionOptions.map((o) => `<option value="${esc(o.value)}"${o.value === initialMeta.position ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}
                    </select>
                </label>` : ''}
                <label class="wbo-fse-meta-field wbo-fse-meta-field-num">
                    <span class="wbo-fse-meta-label">深度</span>
                    <input type="number" class="wbo-input wbo-fse-meta-input" data-fse-meta-field="depth" min="0" step="1" value="${esc(initialMeta.depth)}"${disabledAttr} />
                </label>
                <label class="wbo-fse-meta-field wbo-fse-meta-field-num">
                    <span class="wbo-fse-meta-label">顺序</span>
                    <input type="number" class="wbo-input wbo-fse-meta-input" data-fse-meta-field="order" step="1" value="${esc(initialMeta.order)}"${disabledAttr} />
                </label>
            </div>
            <label class="wbo-fse-meta-field">
                <span class="wbo-fse-meta-label">关键词（逗号分隔）</span>
                <input type="text" class="wbo-input wbo-fse-meta-input" data-fse-meta-field="key" value="${esc(initialMeta.key)}" placeholder="留空或以逗号分隔..."${disabledAttr} />
            </label>
        </div>
    ` : '';

    let readMetaSnapshot = () => null;
    const isDirtyNow = () => {
        if (ta && ta.value !== initialValue) return true;
        if (initialMeta) {
            const cur = readMetaSnapshot();
            if (!cur) return false;
            return cur.comment !== initialMeta.comment
                || cur.enabled !== initialMeta.enabled
                || cur.mode !== initialMeta.mode
                || cur.position !== initialMeta.position
                || cur.depth !== initialMeta.depth
                || cur.order !== initialMeta.order
                || cur.key !== initialMeta.key;
        }
        return false;
    };

    const { overlay, modal } = createSubModal(String(title ?? '').trim() || '全屏编辑', `
            <div class="wbo-fse-body">
                ${metaSectionHtml}
                <div class="wbo-fse-toolbar" data-fse-toolbar role="toolbar" aria-label="编辑器工具栏">
                    <span class="wbo-acc-stats wbo-fse-stats" data-fse-stats>${esc(formatStats(initialValue))}</span>
                    <div class="wbo-fse-tool-group">
                        <button type="button" class="wbo-fse-tool-btn" data-fse-undo title="撤销 (Ctrl+Z)" aria-label="撤销" disabled>${UNDO_SVG}</button>
                        <button type="button" class="wbo-fse-tool-btn" data-fse-redo title="重做 (Ctrl+Y)" aria-label="重做" disabled>${REDO_SVG}</button>
                        <button type="button" class="wbo-fse-tool-btn" data-fse-find-toggle title="查找与替换 (Ctrl+F)" aria-label="查找与替换" aria-pressed="false">${SEARCH_SVG}</button>
                        <button type="button" class="wbo-fse-tool-btn" data-fse-copy title="复制全部正文" aria-label="复制全部正文">${COPY_SVG}</button>
                        ${initialMeta ? '' : `<button type="button" class="wbo-fse-tool-btn wbo-fse-close-btn" data-fse-close title="关闭" aria-label="关闭">${CLOSE_SVG}</button>`}
                    </div>
                </div>
                <div class="wbo-fse-divider" aria-hidden="true"></div>
                <div class="wbo-fse-find-bar" data-fse-find-row hidden>
                    <div class="wbo-fse-find-line">
                        <input type="text" class="wbo-input wbo-fse-find-input" data-fse-find-input placeholder="查找..." autocomplete="off" spellcheck="false" />
                        <span class="wbo-fse-find-count" data-fse-find-count>0/0</span>
                        <button type="button" class="wbo-fse-tool-btn wbo-fse-find-nav" data-fse-find-prev title="上一个 (Shift+Enter)" aria-label="上一个匹配">${PREV_SVG}</button>
                        <button type="button" class="wbo-fse-tool-btn wbo-fse-find-nav" data-fse-find-next title="下一个 (Enter)" aria-label="下一个匹配">${NEXT_SVG}</button>
                        <button type="button" class="wbo-fse-tool-btn wbo-fse-find-nav" data-fse-find-close title="关闭查找 (Esc)" aria-label="关闭查找">${CLOSE_SVG}</button>
                    </div>
                    ${isReadOnly ? '' : `
                    <div class="wbo-fse-find-line">
                        <input type="text" class="wbo-input wbo-fse-find-input" data-fse-replace-input placeholder="替换为..." autocomplete="off" spellcheck="false" />
                        <button type="button" class="wbo-btn wbo-fse-find-btn" data-fse-replace-one>替换</button>
                        <button type="button" class="wbo-btn wbo-fse-find-btn" data-fse-replace-all>全部</button>
                    </div>`}
                </div>
                <textarea class="wbo-textarea wbo-fse-textarea${isMono ? ' is-mono' : ''}" data-fse-textarea spellcheck="false" placeholder="输入世界书条目正文..."${isReadOnly ? ' readonly disabled' : ''}></textarea>
            </div>
            <div class="wbo-modal-footer wbo-fse-footer">
                ${showCancel ? '<button type="button" class="wbo-btn" data-fse-cancel>取消</button>' : ''}
                <button type="button" class="${applyBtnClass}" data-fse-apply${disabledAttr}>${esc(applyText)}</button>
                ${hasDirectSave ? `<button type="button" class="wbo-btn wbo-btn-primary" data-fse-save${disabledAttr}>${esc(saveText)}</button>` : ''}
            </div>
        `, {
        stack: true,
        wide: !floating,
        floating: Boolean(floating),
        desktopWindowId: desktopWindowId || undefined,
        windowClass: windowClasses,
        onCleanup: cleanup,
        closeProtection: confirmUnsaved ? {
            isProtected: () => isDirtyNow(),
            requestClose: () => { void requestCloseRef?.(); },
        } : undefined,
    });

    ta = modal.querySelector('[data-fse-textarea]');
    const statsEl = modal.querySelector('[data-fse-stats]');
    const undoBtn = modal.querySelector('[data-fse-undo]');
    const redoBtn = modal.querySelector('[data-fse-redo]');
    const findToggleBtn = modal.querySelector('[data-fse-find-toggle]');
    const copyBtn = modal.querySelector('[data-fse-copy]');
    const closeBtn = modal.querySelector('[data-fse-close]');
    const findBar = modal.querySelector('[data-fse-find-row]');
    const findInput = modal.querySelector('[data-fse-find-input]');
    const findCountEl = modal.querySelector('[data-fse-find-count]');
    const findPrevBtn = modal.querySelector('[data-fse-find-prev]');
    const findNextBtn = modal.querySelector('[data-fse-find-next]');
    const findCloseBtn = modal.querySelector('[data-fse-find-close]');
    const replaceInput = modal.querySelector('[data-fse-replace-input]');
    const replaceOneBtn = modal.querySelector('[data-fse-replace-one]');
    const replaceAllBtn = modal.querySelector('[data-fse-replace-all]');
    const cancelBtn = modal.querySelector('[data-fse-cancel]');
    const applyBtn = modal.querySelector('[data-fse-apply]');
    const saveBtn = modal.querySelector('[data-fse-save]');

    // Collapsible entry properties panel wiring
    if (initialMeta) {
        const metaToggle = modal.querySelector('[data-fse-meta-toggle]');
        const metaPanel = modal.querySelector('[data-fse-meta-panel]');
        const metaTitleEl = modal.querySelector('[data-fse-meta-title]');
        const metaBriefEl = modal.querySelector('[data-fse-meta-brief]');
        const mComment = modal.querySelector('[data-fse-meta-field="comment"]');
        const mMode = modal.querySelector('[data-fse-meta-field="mode"]');
        const mEnabled = modal.querySelector('[data-fse-meta-field="enabled"]');
        const mPos = modal.querySelector('[data-fse-meta-field="position"]');
        const mDepth = modal.querySelector('[data-fse-meta-field="depth"]');
        const mOrder = modal.querySelector('[data-fse-meta-field="order"]');
        const mKey = modal.querySelector('[data-fse-meta-field="key"]');

        let enabledVal = initialMeta.enabled;
        readMetaSnapshot = () => ({
            comment: mComment ? String(mComment.value ?? '') : initialMeta.comment,
            enabled: enabledVal,
            mode: mMode ? String(mMode.value ?? '') : initialMeta.mode,
            position: mPos ? String(mPos.value ?? '') : initialMeta.position,
            depth: mDepth ? String(mDepth.value ?? '') : initialMeta.depth,
            order: mOrder ? String(mOrder.value ?? '') : initialMeta.order,
            key: mKey ? String(mKey.value ?? '') : initialMeta.key,
        });

        const syncMetaSummary = () => {
            const snap = readMetaSnapshot();
            if (metaTitleEl) metaTitleEl.textContent = snap.comment.trim() || '未命名条目';
            if (metaBriefEl) {
                metaBriefEl.textContent = formatMetaBrief({
                    ...initialMeta,
                    ...snap,
                });
            }
        };

        metaToggle?.addEventListener('click', () => {
            if (!metaPanel) return;
            const nextOpen = Boolean(metaPanel.hidden);
            metaPanel.hidden = !nextOpen;
            metaToggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
            metaToggle.classList.toggle('is-open', nextOpen);
        });

        mEnabled?.addEventListener('click', () => {
            if (isReadOnly || saving) return;
            enabledVal = !enabledVal;
            mEnabled.classList.toggle('is-on', enabledVal);
            mEnabled.setAttribute('aria-checked', enabledVal ? 'true' : 'false');
            mEnabled.textContent = enabledVal ? '已启用' : '已禁用';
            syncMetaSummary();
        });

        for (const el of [mComment, mMode, mPos, mDepth, mOrder, mKey]) {
            el?.addEventListener('input', syncMetaSummary);
            el?.addEventListener('change', syncMetaSummary);
        }
    }

    // Per-editor undo / redo stack (survives programmatic replace & mobile virtual keyboards)
    const MAX_UNDO_STEPS = 80;
    const undoStack = [{
        content: initialValue,
        selectionStart: 0,
        selectionEnd: 0,
        at: 0,
        coalesceable: false,
    }];
    const redoStack = [];

    const syncHistoryButtons = () => {
        if (undoBtn) undoBtn.disabled = isReadOnly || saving || undoStack.length <= 1;
        if (redoBtn) redoBtn.disabled = isReadOnly || saving || redoStack.length === 0;
    };

    const pushHistoryState = ({ coalesce = false } = {}) => {
        if (!ta || isReadOnly) return;
        const curVal = ta.value;
        const top = undoStack[undoStack.length - 1];
        if (top && top.content === curVal) return;
        const now = Date.now();
        const selStart = ta.selectionStart ?? curVal.length;
        const selEnd = ta.selectionEnd ?? curVal.length;

        if (coalesce && top?.coalesceable && undoStack.length > 1 && now - top.at < 650) {
            undoStack[undoStack.length - 1] = {
                content: curVal,
                selectionStart: selStart,
                selectionEnd: selEnd,
                at: now,
                coalesceable: true,
            };
        } else {
            undoStack.push({
                content: curVal,
                selectionStart: selStart,
                selectionEnd: selEnd,
                at: now,
                coalesceable: coalesce,
            });
            if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
        }
        redoStack.length = 0;
        syncHistoryButtons();
    };

    const notifyContentMutated = () => {
        if (!ta) return;
        if (statsEl) statsEl.textContent = formatStats(ta.value);
        if (!isReadOnly) onInput?.(ta.value);
        if (findBar && !findBar.hidden) syncFindMatches({ selectActive: false });
    };

    const applyHistorySnapshot = (snap) => {
        if (!ta || !snap) return;
        ta.value = snap.content;
        try {
            const len = ta.value.length;
            const start = Math.max(0, Math.min(len, snap.selectionStart ?? len));
            const end = Math.max(start, Math.min(len, snap.selectionEnd ?? start));
            ta.setSelectionRange?.(start, end);
        } catch {
            // Ignore selection errors in detached/mock environments
        }
        notifyContentMutated();
        syncHistoryButtons();
    };

    const performUndo = () => {
        if (isReadOnly || saving || undoStack.length <= 1) return false;
        const cur = undoStack.pop();
        if (cur) redoStack.push(cur);
        applyHistorySnapshot(undoStack[undoStack.length - 1]);
        return true;
    };

    const performRedo = () => {
        if (isReadOnly || saving || redoStack.length === 0) return false;
        const next = redoStack.pop();
        if (!next) return false;
        undoStack.push(next);
        applyHistorySnapshot(next);
        return true;
    };

    // Find & Replace state
    let findMatches = [];
    let findCursor = -1;
    let findComposing = false;

    const computeFindMatches = (query) => {
        const q = String(query ?? '');
        if (!q || !ta) return [];
        const hay = ta.value.toLowerCase();
        const needle = q.toLowerCase();
        const out = [];
        let from = 0;
        while (from <= hay.length - needle.length) {
            const idx = hay.indexOf(needle, from);
            if (idx < 0) break;
            out.push({ start: idx, end: idx + needle.length });
            from = idx + Math.max(1, needle.length);
        }
        return out;
    };

    const selectMatchRange = (match, { focusTextarea = false } = {}) => {
        if (!ta || !match) return;
        try {
            if (focusTextarea) ta.focus?.();
            ta.setSelectionRange?.(match.start, match.end);
        } catch {
            // Ignore selection errors in mock DOM
        }
    };

    const syncFindMatches = ({ selectActive = false, focusTextarea = false } = {}) => {
        const q = findInput ? findInput.value : '';
        findMatches = computeFindMatches(q);
        if (findMatches.length === 0) {
            findCursor = -1;
            if (findCountEl) findCountEl.textContent = '0/0';
            return;
        }
        if (findCursor < 0 || findCursor >= findMatches.length) findCursor = 0;
        if (findCountEl) findCountEl.textContent = `${findCursor + 1}/${findMatches.length}`;
        if (selectActive) selectMatchRange(findMatches[findCursor], { focusTextarea });
    };

    const stepFindMatch = (delta, { focusTextarea = false } = {}) => {
        const q = findInput ? findInput.value : '';
        findMatches = computeFindMatches(q);
        if (findMatches.length === 0) {
            findCursor = -1;
            if (findCountEl) findCountEl.textContent = '0/0';
            return false;
        }
        if (findCursor < 0) {
            findCursor = delta >= 0 ? 0 : findMatches.length - 1;
        } else {
            findCursor = (findCursor + delta + findMatches.length) % findMatches.length;
        }
        if (findCountEl) findCountEl.textContent = `${findCursor + 1}/${findMatches.length}`;
        selectMatchRange(findMatches[findCursor], { focusTextarea });
        return true;
    };

    const setFindBarOpen = (open) => {
        if (!findBar) return;
        findBar.hidden = !open;
        if (findToggleBtn) {
            findToggleBtn.classList.toggle('is-active', open);
            findToggleBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
        }
        if (open) {
            syncFindMatches({ selectActive: false });
            try {
                findInput?.focus?.();
                findInput?.select?.();
            } catch {
                // Ignore focus errors
            }
        }
    };

    const replaceCurrentMatch = () => {
        if (isReadOnly || saving || !ta || !findInput) return false;
        const q = findInput.value;
        if (!q) return false;
        if (findMatches.length === 0) syncFindMatches({ selectActive: false });
        if (findMatches.length === 0) return false;
        const idx = findCursor >= 0 && findCursor < findMatches.length ? findCursor : 0;
        const match = findMatches[idx];
        const rep = replaceInput ? replaceInput.value : '';
        pushHistoryState({ coalesce: false });
        const before = ta.value.slice(0, match.start);
        const after = ta.value.slice(match.end);
        ta.value = before + rep + after;
        const nextPos = match.start + rep.length;
        try { ta.setSelectionRange?.(nextPos, nextPos); } catch {}
        pushHistoryState({ coalesce: false });
        notifyContentMutated();
        syncFindMatches({ selectActive: true, focusTextarea: false });
        return true;
    };

    const replaceAllMatches = () => {
        if (isReadOnly || saving || !ta || !findInput) return 0;
        const q = findInput.value;
        if (!q) return 0;
        const matches = computeFindMatches(q);
        if (matches.length === 0) return 0;
        const rep = replaceInput ? replaceInput.value : '';
        pushHistoryState({ coalesce: false });
        let out = '';
        let last = 0;
        for (const m of matches) {
            out += ta.value.slice(last, m.start) + rep;
            last = m.end;
        }
        out += ta.value.slice(last);
        ta.value = out;
        pushHistoryState({ coalesce: false });
        notifyContentMutated();
        syncFindMatches({ selectActive: false });
        showToast('success', `已替换 ${matches.length} 处`);
        return matches.length;
    };

    if (ta) {
        ta.value = initialValue;
        ta.readOnly = isReadOnly;
        ta.disabled = isReadOnly;
        ta.addEventListener('input', () => {
            pushHistoryState({ coalesce: true });
            notifyContentMutated();
        });
        ta.addEventListener('keydown', (ev) => {
            const mod = Boolean(ev.ctrlKey || ev.metaKey);
            if (!mod) return;
            const key = String(ev.key || '').toLowerCase();
            if (key === 'z' && !ev.altKey) {
                ev.preventDefault();
                if (ev.shiftKey) performRedo();
                else performUndo();
            } else if (key === 'y' && !ev.shiftKey && !ev.altKey) {
                ev.preventDefault();
                performRedo();
            } else if (key === 'f' && !ev.altKey) {
                ev.preventDefault();
                setFindBarOpen(true);
            } else if (key === 's' && !ev.shiftKey && !ev.altKey && hasDirectSave && !isReadOnly) {
                ev.preventDefault();
                void handleDirectSave();
            }
        });
    }

    undoBtn?.addEventListener('click', () => { performUndo(); });
    redoBtn?.addEventListener('click', () => { performRedo(); });
    findToggleBtn?.addEventListener('click', () => {
        setFindBarOpen(Boolean(findBar?.hidden));
    });
    findCloseBtn?.addEventListener('click', () => { setFindBarOpen(false); });
    copyBtn?.addEventListener('click', async () => {
        const text = ta ? ta.value : initialValue;
        if (!text) {
            showToast('info', '正文为空');
            return;
        }
        const ok = await copyTextFallback(text);
        showToast(ok ? 'success' : 'warning', ok ? '已复制正文' : '复制受限，请手动全选复制');
    });

    if (findInput) {
        findInput.addEventListener('compositionstart', () => { findComposing = true; });
        findInput.addEventListener('compositionend', () => {
            findComposing = false;
            findCursor = 0;
            syncFindMatches({ selectActive: true, focusTextarea: false });
        });
        findInput.addEventListener('input', (ev) => {
            if (findComposing || ev?.isComposing) return;
            findCursor = 0;
            syncFindMatches({ selectActive: true, focusTextarea: false });
        });
        findInput.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229 || findComposing) return;
            if (ev.key === 'Enter') {
                ev.preventDefault();
                stepFindMatch(ev.shiftKey ? -1 : 1, { focusTextarea: false });
            } else if (ev.key === 'Escape') {
                ev.preventDefault();
                setFindBarOpen(false);
            }
        });
    }
    findPrevBtn?.addEventListener('click', () => { stepFindMatch(-1, { focusTextarea: true }); });
    findNextBtn?.addEventListener('click', () => { stepFindMatch(1, { focusTextarea: true }); });
    replaceOneBtn?.addEventListener('click', () => { replaceCurrentMatch(); });
    replaceAllBtn?.addEventListener('click', () => { replaceAllMatches(); });

    function syncViewportHeight() {
        const vv = globalThis.visualViewport;
        if (!vv || !modal) return;
        modal.style.maxHeight = `${Math.max(280, Math.floor(vv.height - 24))}px`;
    }
    globalThis.visualViewport?.addEventListener('resize', syncViewportHeight, { passive: true });
    syncViewportHeight();

    const closeNow = () => {
        cleanup();
        if (overlay) closeSubModal({ overlay });
    };

    const setBusy = (nextBusy) => {
        saving = nextBusy;
        if (saveBtn) {
            saveBtn.disabled = isReadOnly || nextBusy;
            saveBtn.textContent = nextBusy ? '保存中...' : saveText;
        }
        if (applyBtn) applyBtn.disabled = isReadOnly || nextBusy;
        if (cancelBtn) cancelBtn.disabled = nextBusy;
        syncHistoryButtons();
    };

    const handleDirectSave = async () => {
        if (!hasDirectSave || isReadOnly || saving) return;
        setBusy(true);
        try {
            const nextVal = ta ? ta.value : initialValue;
            const meta = readMetaSnapshot();
            const result = await onSave(nextVal, { mono: isMono, meta, close: closeNow });
            if (result !== false) closeNow();
        } finally {
            if (!closed) setBusy(false);
        }
    };

    const requestClose = async () => {
        if (saving) return;
        if (confirmUnsaved && isDirtyNow()) {
            const ok = await openConfirmDialog({
                title: '放弃未保存的修改？',
                message: '全屏编辑区有尚未保存的修改，确定关闭并放弃吗？',
                confirmText: '放弃修改',
                cancelText: '继续编辑',
                danger: true,
            });
            if (!ok) return;
        }
        closeNow();
    };

    requestCloseRef = requestClose;
    closeBtn?.addEventListener('click', () => { void requestClose(); });
    cancelBtn?.addEventListener('click', () => { void requestClose(); });
    applyBtn?.addEventListener('click', async () => {
        if (isReadOnly || saving) return;
        const nextVal = ta ? ta.value : initialValue;
        const meta = readMetaSnapshot();
        const result = await onApply(nextVal, { mono: isMono, meta, close: closeNow });
        if (result !== false) closeNow();
    });
    saveBtn?.addEventListener('click', () => { void handleDirectSave(); });

    syncHistoryButtons();
    // Keep read-first state on open; let the user tap/click the textarea when ready to edit.
    return { overlay, modal, close: closeNow };
}
