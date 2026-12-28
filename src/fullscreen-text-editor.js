/**
 * Shared fullscreen text editor submodal for comfortable long-entry editing (A.7).
 * - Diagonal double-arrow linear SVG icon (consistent with SillyTavern native expand icon).
 * - Live character & estimated token counter, monospace toggle, Ctrl+Z/Ctrl+Y, and unsaved leave protection.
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
    title = '全屏编辑正文',
    value = '',
    mono = false,
    formatStats = defaultFormatStats,
    onApply = () => {},
} = {}) {
    const initialValue = String(value ?? '');
    let isMono = Boolean(mono);

    let requestCloseRef = null;
    const { overlay, modal } = createSubModal(title, `
            <div class="wbo-fse-body">
                <textarea class="wbo-textarea wbo-fse-textarea${isMono ? ' is-mono' : ''}" data-fse-textarea spellcheck="false" placeholder="输入世界书条目正文..."></textarea>
            </div>
            <div class="wbo-modal-footer wbo-fse-footer">
                <button type="button" class="wbo-btn" data-fse-cancel>取消</button>
                <button type="button" class="wbo-btn wbo-btn-primary" data-fse-apply>应用到条目</button>
            </div>
        `, {
        stack: true,
        wide: true,
        windowClass: 'wbo-fullscreen-editor-modal',
        closeProtection: {
            isProtected: () => Boolean(modal?.querySelector('[data-fse-textarea]')?.value !== initialValue),
            requestClose: () => { void requestCloseRef?.(); },
        },
    });
    const headerActions = modal.querySelector('.wbo-modal-header-actions');
    if (headerActions) {
        const statsSpan = document.createElement('span');
        statsSpan.className = 'wbo-acc-stats';
        statsSpan.dataset.fseStats = '';
        statsSpan.textContent = formatStats(initialValue);
        const monoButton = document.createElement('button');
        monoButton.type = 'button';
        monoButton.className = `wbo-btn wbo-acc-mini-btn${isMono ? ' is-active' : ''}`;
        monoButton.dataset.fseMono = '';
        monoButton.setAttribute('aria-pressed', isMono ? 'true' : 'false');
        monoButton.title = '切换等宽代码字体';
        monoButton.textContent = '等宽';
        headerActions.prepend(statsSpan, monoButton);
    }

    const ta = modal.querySelector('[data-fse-textarea]');
    const statsEl = modal.querySelector('[data-fse-stats]');
    const monoBtn = modal.querySelector('[data-fse-mono]');
    if (ta) {
        ta.value = initialValue;
        ta.addEventListener('input', () => {
            if (statsEl) statsEl.textContent = formatStats(ta.value);
        });
    }

    const syncViewportHeight = () => {
        const vv = globalThis.visualViewport;
        if (!vv || !modal) return;
        modal.style.maxHeight = `${Math.max(280, Math.floor(vv.height - 24))}px`;
    };
    globalThis.visualViewport?.addEventListener('resize', syncViewportHeight, { passive: true });
    syncViewportHeight();

    const cleanup = () => {
        globalThis.visualViewport?.removeEventListener('resize', syncViewportHeight);
    };

    const requestClose = async () => {
        const current = ta ? ta.value : initialValue;
        if (current !== initialValue) {
            const ok = await openConfirmDialog({
                title: '放弃未应用的修改？',
                message: '全屏编辑区有尚未应用的正文修改，确定关闭并放弃吗？',
                confirmText: '放弃修改',
                cancelText: '继续编辑',
                danger: true,
            });
            if (!ok) return;
        }
        cleanup();
        closeSubModal({ overlay });
    };

    requestCloseRef = requestClose;
    monoBtn?.addEventListener('click', () => {
        isMono = !isMono;
        monoBtn.classList.toggle('is-active', isMono);
        monoBtn.setAttribute('aria-pressed', isMono ? 'true' : 'false');
        ta?.classList.toggle('is-mono', isMono);
    });
    modal.querySelector('[data-fse-cancel]')?.addEventListener('click', () => { void requestClose(); });
    modal.querySelector('[data-fse-apply]')?.addEventListener('click', () => {
        const nextVal = ta ? ta.value : initialValue;
        cleanup();
        closeSubModal({ overlay });
        onApply(nextVal, { mono: isMono });
    });

    if (ta && typeof ta.focus === 'function') {
        try { ta.focus(); } catch { /* ignore */ }
    }
    return { overlay, modal };
}
