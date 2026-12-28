/**
 * Shared fullscreen text editor submodal for comfortable long-entry editing (A.7).
 * - Diagonal double-arrow linear SVG icon (consistent with SillyTavern native expand icon).
 * - Live character & estimated token counter, Ctrl+Z/Ctrl+Y, and unsaved leave protection.
 * - Supports both modal (accordion / entry-groups) and non-modal floating (stitch workbench) modes.
 */

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
import { createSubModal, closeSubModal, openConfirmDialog } from './panel-window.js';

export const FULLSCREEN_EXPAND_SVG = '<svg class="wbo-i" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';

function defaultFormatStats(text) {
    const s = String(text ?? '');
    const chars = s.length;
    const estTokens = Math.ceil(chars / 2);
    return `${chars} 字 · ≈ ${estTokens} tokens`;
}

export function openFullscreenTextEditor({
    title = '全屏编辑',
    value = '',
    mono = false,
    formatStats = defaultFormatStats,
    onApply = () => {},
    onInput = null,
    onClose = null,
    floating = false,
    desktopWindowId = '',
    extraWindowClass = '',
    readOnly = false,
    readOnlyTitle = '当前内容只读',
    applyText = '应用到条目',
    showCancel = true,
    confirmUnsaved = true,
} = {}) {
    const initialValue = String(value ?? '');
    const isMono = Boolean(mono);
    const isReadOnly = Boolean(readOnly);
    let closed = false;

    let requestCloseRef = null;
    let ta = null;

    const cleanup = () => {
        if (closed) return;
        closed = true;
        globalThis.visualViewport?.removeEventListener('resize', syncViewportHeight);
        onClose?.(ta ? ta.value : initialValue);
    };

    const windowClasses = ['wbo-fullscreen-editor-modal', String(extraWindowClass || '').trim()].filter(Boolean).join(' ');
    const { overlay, modal } = createSubModal(String(title ?? '').trim() || '全屏编辑', `
            <div class="wbo-fse-body">
                <textarea class="wbo-textarea wbo-fse-textarea${isMono ? ' is-mono' : ''}" data-fse-textarea spellcheck="false" placeholder="输入世界书条目正文..."${isReadOnly ? ' readonly disabled' : ''}></textarea>
            </div>
            <div class="wbo-modal-footer wbo-fse-footer">
                ${showCancel ? '<button type="button" class="wbo-btn" data-fse-cancel>取消</button>' : ''}
                <button type="button" class="wbo-btn wbo-btn-primary" data-fse-apply${isReadOnly ? ` disabled title="${esc(readOnlyTitle)}"` : ''}>${esc(applyText)}</button>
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
    if (ta) {
        ta.value = initialValue;
        ta.readOnly = isReadOnly;
        ta.disabled = isReadOnly;
        ta.addEventListener('input', () => {
            if (statsEl) statsEl.textContent = formatStats(ta.value);
            if (!isReadOnly) onInput?.(ta.value);
        });
    }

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

    const requestClose = async () => {
        const current = ta ? ta.value : initialValue;
        if (confirmUnsaved && current !== initialValue) {
            const ok = await openConfirmDialog({
                title: '放弃未应用的修改？',
                message: '全屏编辑区有尚未应用的正文修改，确定关闭并放弃吗？',
                confirmText: '放弃修改',
                cancelText: '继续编辑',
                danger: true,
            });
            if (!ok) return;
        }
        closeNow();
    };

    requestCloseRef = requestClose;
    modal.querySelector('[data-fse-cancel]')?.addEventListener('click', () => { void requestClose(); });
    modal.querySelector('[data-fse-apply]')?.addEventListener('click', async () => {
        if (isReadOnly) return;
        const nextVal = ta ? ta.value : initialValue;
        const result = await onApply(nextVal, { mono: isMono, close: closeNow });
        if (result !== false) closeNow();
    });

    // Keep read-first state on open; let the user tap/click the textarea when ready to edit.
    return { overlay, modal, close: closeNow };
}
