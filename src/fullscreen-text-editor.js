/**
 * Shared fullscreen text editor submodal for comfortable long-entry editing (A.7).
 * - Diagonal double-arrow linear SVG icon (consistent with SillyTavern native expand icon).
 * - Native-style ghost toolbar (Undo / Redo / Find & Replace / Copy), live char & token counter,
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
const CLOSE_SVG = '<svg class="wbo-i" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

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

export function openFullscreenTextEditor({
    title = '全屏编辑',
    value = '',
    mono = false,
    formatStats = defaultFormatStats,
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
    const { overlay, modal } = createSubModal(String(title ?? '').trim() || '全屏编辑', `
            <div class="wbo-fse-body">
                <div class="wbo-fse-toolbar" data-fse-toolbar role="toolbar" aria-label="编辑器工具栏">
                    <button type="button" class="wbo-fse-tool-btn" data-fse-undo title="撤销 (Ctrl+Z)" aria-label="撤销" disabled>${UNDO_SVG}</button>
                    <button type="button" class="wbo-fse-tool-btn" data-fse-redo title="重做 (Ctrl+Y)" aria-label="重做" disabled>${REDO_SVG}</button>
                    <button type="button" class="wbo-fse-tool-btn" data-fse-find-toggle title="查找与替换 (Ctrl+F)" aria-label="查找与替换" aria-pressed="false">${SEARCH_SVG}</button>
                    <button type="button" class="wbo-fse-tool-btn" data-fse-copy title="复制全部正文" aria-label="复制全部正文">${COPY_SVG}</button>
                </div>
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
            isProtected: () => Boolean(modal?.querySelector('[data-fse-textarea]')?.value !== initialValue),
            requestClose: () => { void requestCloseRef?.(); },
        } : undefined,
    });

    const headerActions = modal.querySelector('.wbo-modal-header-actions');
    if (headerActions) {
        const statsSpan = document.createElement('span');
        statsSpan.className = 'wbo-acc-stats';
        statsSpan.dataset.fseStats = '';
        statsSpan.textContent = formatStats(initialValue);
        headerActions.prepend(statsSpan);
    }

    ta = modal.querySelector('[data-fse-textarea]');
    const statsEl = modal.querySelector('[data-fse-stats]');
    const undoBtn = modal.querySelector('[data-fse-undo]');
    const redoBtn = modal.querySelector('[data-fse-redo]');
    const findToggleBtn = modal.querySelector('[data-fse-find-toggle]');
    const copyBtn = modal.querySelector('[data-fse-copy]');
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
            const result = await onSave(nextVal, { mono: isMono, close: closeNow });
            if (result !== false) closeNow();
        } finally {
            if (!closed) setBusy(false);
        }
    };

    const requestClose = async () => {
        if (saving) return;
        const current = ta ? ta.value : initialValue;
        if (confirmUnsaved && current !== initialValue) {
            const ok = await openConfirmDialog({
                title: '放弃未保存的修改？',
                message: '全屏编辑区有尚未保存的正文修改，确定关闭并放弃吗？',
                confirmText: '放弃修改',
                cancelText: '继续编辑',
                danger: true,
            });
            if (!ok) return;
        }
        closeNow();
    };

    requestCloseRef = requestClose;
    cancelBtn?.addEventListener('click', () => { void requestClose(); });
    applyBtn?.addEventListener('click', async () => {
        if (isReadOnly || saving) return;
        const nextVal = ta ? ta.value : initialValue;
        const result = await onApply(nextVal, { mono: isMono, close: closeNow });
        if (result !== false) closeNow();
    });
    saveBtn?.addEventListener('click', () => { void handleDirectSave(); });

    syncHistoryButtons();
    // Keep read-first state on open; let the user tap/click the textarea when ready to edit.
    return { overlay, modal, close: closeNow };
}
