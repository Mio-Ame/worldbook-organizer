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

const SEGMENTED_TRACK_SELECTOR = [
    '.wbo-seg-track',
    '#wbo-settings-tabs .wbo-tabs',
    '.wbo-tabs',
    '.wbo-dedup-seg',
    '.wbo-mode-group',
    '.wbo-tok-tabs',
    '.wbo-tok-filter-group',
    '.wbo-replace-segment-tabs',
    '.wbo-stitch-kind-seg',
    '.wbo-stitch-tools-policy-seg',
    '.wbo-stitch-toolbox-kind-seg',
    '.wbo-acc-mode-seg',
    '.wbo-import-suffix-mode-group',
].join(', ');

const SEGMENTED_ITEM_SELECTOR = ':scope > button:not([hidden])';

/**
 * Attach an Apple-style sliding capsule indicator (`transform: translateX(...)`) to a
 * segmented control or tab bar track. Degrades gracefully in headless/mock DOMs without layout.
 * @param {HTMLElement | null} trackEl
 * @param {{ itemSelector?: string, activeSelector?: string }} [opts]
 * @returns {{ sync: () => void, destroy: () => void }}
 */
export function attachSlidingIndicator(trackEl, {
    itemSelector = SEGMENTED_ITEM_SELECTOR,
    activeSelector = '.is-active, [aria-selected="true"], [aria-pressed="true"]',
} = {}) {
    if (!(trackEl instanceof HTMLElement)) {
        return { sync: () => {}, destroy: () => {} };
    }
    if (trackEl._wboSlidingApi) {
        trackEl._wboSlidingApi.sync();
        return trackEl._wboSlidingApi;
    }

    trackEl.classList.add('wbo-seg-track');
    let indicator = trackEl.querySelector(':scope > .wbo-seg-indicator');
    if (!(indicator instanceof HTMLElement)) {
        indicator = globalThis.document?.createElement('span');
        if (!indicator) return { sync: () => {}, destroy: () => {} };
        indicator.className = 'wbo-seg-indicator';
        indicator.setAttribute('aria-hidden', 'true');
        trackEl.insertBefore(indicator, trackEl.firstChild);
    }

    let rafId = 0;
    let mounted = false;

    const measureAndPlace = () => {
        rafId = 0;
        if (!trackEl.isConnected) return;
        let items = [];
        try {
            items = [...trackEl.querySelectorAll(itemSelector)];
        } catch {
            items = [...trackEl.children].filter((el) => el.tagName === 'BUTTON' && !el.hidden);
        }
        const active = items.find((el) => el.matches?.(activeSelector) || el.classList?.contains('is-active'));
        if (!(active instanceof HTMLElement)) {
            trackEl.classList.remove('has-seg-indicator');
            indicator.style.opacity = '0';
            return;
        }
        const width = active.offsetWidth || 0;
        const height = active.offsetHeight || 0;
        if (width <= 0 || height <= 0) {
            // Mock DOM or hidden pane: keep native active styling visible without empty thumb.
            trackEl.classList.remove('has-seg-indicator');
            indicator.style.opacity = '0';
            return;
        }
        const x = active.offsetLeft || 0;
        const y = active.offsetTop || 0;
        if (!mounted) {
            indicator.style.transition = 'none';
        }
        indicator.style.width = `${Math.round(width)}px`;
        indicator.style.height = `${Math.round(height)}px`;
        indicator.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
        indicator.style.opacity = '1';
        trackEl.classList.add('has-seg-indicator');
        if (!mounted) {
            mounted = true;
            // Re-enable CSS transition after initial paint so opening a modal never flies from x=0.
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => { indicator.style.transition = ''; });
            } else {
                indicator.style.transition = '';
            }
        }
    };

    const scheduleSync = () => {
        if (rafId) return;
        if (typeof requestAnimationFrame === 'function') {
            rafId = requestAnimationFrame(measureAndPlace);
        } else {
            measureAndPlace();
        }
    };

    const onClick = () => scheduleSync();
    trackEl.addEventListener('click', onClick);

    let observer = null;
    if (typeof MutationObserver === 'function') {
        observer = new MutationObserver(() => scheduleSync());
        observer.observe(trackEl, {
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'aria-selected', 'aria-pressed', 'hidden'],
            childList: true,
        });
    }

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => scheduleSync());
        resizeObserver.observe(trackEl);
    }
    const onResize = () => scheduleSync();
    globalThis.addEventListener?.('resize', onResize, { passive: true });

    measureAndPlace();
    scheduleSync();

    const api = {
        sync: scheduleSync,
        destroy: () => {
            if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
            rafId = 0;
            trackEl.removeEventListener('click', onClick);
            observer?.disconnect();
            resizeObserver?.disconnect();
            globalThis.removeEventListener?.('resize', onResize);
            delete trackEl._wboSlidingApi;
        },
    };
    trackEl._wboSlidingApi = api;
    return api;
}

/**
 * Bind sliding capsule indicators to all segmented controls and tab bars inside `rootEl`.
 * @param {Element | null} rootEl
 * @returns {{ syncAll: () => void, destroy: () => void }}
 */
export function bindSegmentedTracks(rootEl) {
    if (!rootEl?.querySelectorAll) return { syncAll: () => {}, destroy: () => {} };
    const tracks = [...rootEl.querySelectorAll(SEGMENTED_TRACK_SELECTOR)];
    const apis = tracks.map((el) => attachSlidingIndicator(el));
    return {
        syncAll: () => { apis.forEach((a) => a.sync()); },
        destroy: () => { apis.forEach((a) => a.destroy()); },
    };
}

/**
 * Re-measure and synchronize all segmented tracks inside `rootEl` (e.g. after switching
 * into a previously hidden tab pane or toggling conditional rows).
 * @param {Element | null} rootEl
 */
export function syncSegmentedTracks(rootEl) {
    if (!rootEl?.querySelectorAll) return;
    const tracks = [...rootEl.querySelectorAll(SEGMENTED_TRACK_SELECTOR)];
    for (const el of tracks) {
        if (el._wboSlidingApi) {
            el._wboSlidingApi.sync();
        } else {
            attachSlidingIndicator(el).sync();
        }
    }
}
