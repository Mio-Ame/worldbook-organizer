/**
 * Shared Charter v1.4 interaction primitives:
 * - Two-step in-place `armed` confirmation for high-risk actions (B.3)
 * - Singleton 5-second undo Toast for reversible actions (B.3)
 * - Unified pagination capsule ([5, 10, 15, 25, 50]) + scroll-to-top micro button (B.4)
 */

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export const PAGE_SIZE_OPTIONS = Object.freeze([5, 10, 15, 25, 50]);

/**
 * Two-step in-place armed confirmation helper.
 * First click arms the button with `armLabel` for `timeoutMs`; second click executes `onConfirm`.
 */
export function armConfirmButton(button, {
    armLabel = '再点确认',
    timeoutMs = 4000,
    onConfirm = () => {},
} = {}) {
    if (!button) return () => {};
    let timer = 0;
    let originalHtml = '';

    const reset = () => {
        if (timer) {
            clearTimeout(timer);
            timer = 0;
        }
        if (button.dataset.wboArmed === '1') {
            button.dataset.wboArmed = '0';
            button.classList.remove('is-armed');
            if (originalHtml) button.innerHTML = originalHtml;
        }
    };

    const handler = async (ev) => {
        if (button.dataset.wboArmed !== '1') {
            ev.preventDefault();
            ev.stopImmediatePropagation();
            originalHtml = button.innerHTML;
            button.dataset.wboArmed = '1';
            button.classList.add('is-armed');
            button.textContent = armLabel;
            timer = setTimeout(reset, Math.max(1200, Number(timeoutMs) || 4000));
            return;
        }
        reset();
        await onConfirm(ev);
    };

    button.addEventListener('click', handler);
    return () => {
        reset();
        button.removeEventListener('click', handler);
    };
}

let _activeUndoToast = null;
let _activeUndoTimer = 0;

/**
 * Singleton 5-second Toast with an inline Undo action button (never stacks).
 */
export function showUndoToast({
    message = '',
    undoLabel = '撤销',
    durationMs = 5000,
    onUndo = null,
    host = globalThis.document?.body,
} = {}) {
    if (!host || !globalThis.document) return () => {};
    if (_activeUndoTimer) {
        clearTimeout(_activeUndoTimer);
        _activeUndoTimer = 0;
    }
    if (_activeUndoToast) {
        _activeUndoToast.remove();
        _activeUndoToast = null;
    }

    const toast = globalThis.document.createElement('div');
    toast.className = 'wbo-undo-toast';
    toast.setAttribute('role', 'status');
    toast.innerHTML = `
        <span class="wbo-undo-toast-msg">${esc(message)}</span>
        ${typeof onUndo === 'function' ? `<button type="button" class="wbo-undo-toast-btn" data-wbo-undo-act>${esc(undoLabel)}</button>` : ''}
    `;

    const dismiss = () => {
        if (_activeUndoTimer) {
            clearTimeout(_activeUndoTimer);
            _activeUndoTimer = 0;
        }
        if (_activeUndoToast === toast) _activeUndoToast = null;
        toast.remove();
    };

    toast.querySelector('[data-wbo-undo-act]')?.addEventListener('click', async () => {
        dismiss();
        if (typeof onUndo === 'function') await onUndo();
    });

    host.appendChild(toast);
    _activeUndoToast = toast;
    _activeUndoTimer = setTimeout(dismiss, Math.max(1500, Number(durationMs) || 5000));
    return dismiss;
}

/**
 * Render unified pagination capsule HTML (transparent outer wrapper + centered L3 glass capsule).
 */
export function renderPaginationCapsuleHtml({
    page = 1,
    totalPages = 1,
    pageSize = 25,
    totalItems = 0,
} = {}) {
    const safeTotalPages = Math.max(1, Number(totalPages) || 1);
    const safePage = Math.min(safeTotalPages, Math.max(1, Number(page) || 1));
    const safeSize = PAGE_SIZE_OPTIONS.includes(Number(pageSize)) ? Number(pageSize) : 25;
    const sizeOpts = PAGE_SIZE_OPTIONS
        .map((n) => `<option value="${n}"${n === safeSize ? ' selected' : ''}>${n} 条/页</option>`)
        .join('');
    return `
        <div class="wbo-pagination-wrap" data-wbo-pagination>
            <div class="wbo-pagination-capsule">
                <button type="button" class="wbo-page-btn" data-wbo-page-prev${safePage <= 1 ? ' disabled' : ''} aria-label="上一页">‹</button>
                <span class="wbo-page-indicator">${safePage} / ${safeTotalPages}（共 ${Math.max(0, Number(totalItems) || 0)} 条）</span>
                <button type="button" class="wbo-page-btn" data-wbo-page-next${safePage >= safeTotalPages ? ' disabled' : ''} aria-label="下一页">›</button>
                <select class="wbo-page-size-select" data-wbo-page-size aria-label="每页条数">${sizeOpts}</select>
                <button type="button" class="wbo-scroll-top-btn" data-wbo-scroll-top hidden title="回到顶部" aria-label="回到顶部">↑</button>
            </div>
        </div>
    `;
}

/**
 * Toggle the `↑ 回顶` micro button once scrollHost scrolls past one viewport height.
 */
export function bindScrollTopMicroButton(scrollHost, container) {
    const btn = container?.querySelector?.('[data-wbo-scroll-top]');
    if (!scrollHost || !btn) return () => {};
    const sync = () => {
        const threshold = Math.max(240, scrollHost.clientHeight || 400);
        btn.hidden = (scrollHost.scrollTop || 0) <= threshold;
    };
    const onTop = () => {
        if (typeof scrollHost.scrollTo === 'function') {
            scrollHost.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
            scrollHost.scrollTop = 0;
        }
    };
    scrollHost.addEventListener('scroll', sync, { passive: true });
    btn.addEventListener('click', onTop);
    sync();
    return () => {
        scrollHost.removeEventListener('scroll', sync);
        btn.removeEventListener('click', onTop);
    };
}
