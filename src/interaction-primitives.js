import { createSharedThemeObserver } from './core/theme-observer.js';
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

/**
 * Gesture-sequence-level outside-click pass-through guard (R21-11).
 * Swallows only the trailing `click` synthesized by the same outside `pointerdown`
 * that dismissed a floating menu/flyout, and releases immediately on any new
 * `pointerdown`, `pointercancel`, explicit `clear()`, or safety timeout.
 */
export function createOutsideClickGuard({
    doc = globalThis.document,
    timeoutMs = 400,
} = {}) {
    let active = null;

    const clear = () => {
        if (!active) return;
        const current = active;
        active = null;
        if (current.timer) clearTimeout(current.timer);
        current.doc?.removeEventListener('click', current.onClick, true);
        current.doc?.removeEventListener('pointerdown', current.onPointerDown, true);
        current.doc?.removeEventListener('pointercancel', current.onPointerCancel, true);
    };

    const arm = (downEvent = null) => {
        clear();
        const targetDoc = doc || globalThis.document;
        if (!targetDoc || typeof targetDoc.addEventListener !== 'function') return;
        const armedPointerId = Number.isFinite(downEvent?.pointerId) ? downEvent.pointerId : null;
        const state = {
            doc: targetDoc,
            pointerId: armedPointerId,
            timer: null,
            onPointerDown: (ev) => {
                if (ev === downEvent) return;
                clear();
            },
            onPointerCancel: (ev) => {
                if (state.pointerId !== null && Number.isFinite(ev?.pointerId) && ev.pointerId !== state.pointerId) return;
                clear();
            },
            onClick: (ev) => {
                clear();
                ev.preventDefault?.();
                ev.stopPropagation?.();
                ev.stopImmediatePropagation?.();
            },
        };
        active = state;
        targetDoc.addEventListener('pointerdown', state.onPointerDown, true);
        targetDoc.addEventListener('pointercancel', state.onPointerCancel, true);
        targetDoc.addEventListener('click', state.onClick, true);
        state.timer = setTimeout(clear, Math.max(50, Number(timeoutMs) || 400));
        state.timer?.unref?.();
    };

    return {
        arm,
        clear,
        isArmed: () => Boolean(active),
    };
}

let _activeUndoToast = null;
let _activeUndoTimer = null;
let _registeredUndoBannerHandler = null;

/**
 * Register the single global `showUndoBanner` implementation (R21-31/36) so
 * legacy `showUndoToast` callers share the exact same singleton banner & timer.
 */
export function registerUndoBannerHandler(handler) {
    _registeredUndoBannerHandler = typeof handler === 'function' ? handler : null;
}

let _registeredChronoToastHandler = null;
let _activeChronoToast = null;
let _activeChronoTimer = null;
let _activeChronoViewportCleanup = null;
let _undoBannerActive = false;
let _deferredChronoToast = null;

export const CHRONO_TOAST_ID = 'wbo-chrono-toast';

const TOAST_AVOID_BAR_SELECTOR = [
    '.wbo-batch-bar:not([hidden])',
    '.wbo-modal-footer.wbo-fse-footer',
    '.wbo-modal-footer.wbo-pinned-footer',
    '.weg-footer',
    '.wbo-stitch-footer',
    '.wbo-dedup-footer',
].join(', ');

/**
 * Measure visible bottom toolbars/footers on demand (zero ResizeObserver / setInterval)
 * so floating toasts & undo banners clear active bottom bars without occlusion (R24-2).
 */
export function measureVisibleBottomBarClearance(doc = globalThis.document, noticeEl = null) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
    const viewport = globalThis.window?.visualViewport;
    const vh = viewport?.height || doc.documentElement?.clientHeight || globalThis.innerHeight || 0;
    const vBottom = (viewport?.offsetTop || 0) + vh;
    if (!vh) return 0;
    let maxBar = 0;
    for (const el of doc.querySelectorAll(TOAST_AVOID_BAR_SELECTOR)) {
        if (!el || el === noticeEl || el.hidden) continue;
        try {
            const st = globalThis.getComputedStyle?.(el);
            if (st && (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0)) continue;
            const rect = el.getBoundingClientRect?.();
            if (!rect || rect.height <= 0 || rect.width <= 0) continue;
            if (rect.bottom >= vBottom - 96 && rect.top < vBottom) {
                const intrusion = Math.min(Math.round(rect.height), Math.round(vBottom - rect.top));
                if (intrusion > maxBar) maxBar = intrusion;
            }
        } catch { /* mock DOM */ }
    }
    return maxBar > 0 ? Math.min(maxBar + 10, Math.round(vh * 0.45)) : 0;
}

/**
 * Classify single-line pill vs multi-line card radius from actual rendered height (R24-2),
 * never guessing from string length.
 */
export function syncChronoToastShape(toastEl) {
    if (!toastEl || typeof toastEl.getBoundingClientRect !== 'function') return false;
    try {
        const rect = toastEl.getBoundingClientRect();
        if (!rect || rect.height <= 0) return false;
        const st = globalThis.getComputedStyle?.(toastEl);
        const lineHeight = parseFloat(st?.lineHeight) || (parseFloat(st?.fontSize) || 13) * 1.4;
        const padY = (parseFloat(st?.paddingTop) || 0) + (parseFloat(st?.paddingBottom) || 0);
        const borderY = (parseFloat(st?.borderTopWidth) || 0) + (parseFloat(st?.borderBottomWidth) || 0);
        const contentHeight = rect.height - padY - borderY;
        const multiline = contentHeight > lineHeight * 1.45;
        toastEl.classList.toggle('is-multiline', multiline);
        if (multiline) toastEl.dataset.wboToastMultiline = '1';
        else delete toastEl.dataset.wboToastMultiline;
        return multiline;
    } catch {
        return false;
    }
}

/**
 * Shared element factory for both interaction-primitives fallback and panel-window themed Toast (R24-2).
 */
export function createChronoToastElement(doc, { type = 'info', message = '' } = {}) {
    const safeType = ['success', 'info', 'warning', 'error'].includes(type) ? type : 'info';
    const toast = doc.createElement('div');
    toast.id = CHRONO_TOAST_ID;
    toast.className = `wbo-chrono-toast wbo-chrono-toast-${safeType} is-${safeType} wbo-theme-scope`;
    toast.setAttribute('role', safeType === 'error' ? 'alert' : 'status');
    toast.setAttribute('aria-live', safeType === 'error' ? 'assertive' : 'polite');
    toast.dataset.wboToastType = safeType;
    toast.textContent = String(message ?? '');
    return toast;
}

/**
 * On-demand bottom clearance + visualViewport sync for active floating notices (R24-2).
 * Zero ResizeObserver, zero setInterval; tears down all listeners immediately on dismiss.
 */
export function bindNoticeBottomClearance(notice) {
    if (!notice) return () => {};
    const doc = notice.ownerDocument || globalThis.document;
    const viewport = globalThis.window?.visualViewport;
    const sync = () => {
        if (!notice.isConnected) return;
        const layoutH = doc?.documentElement?.clientHeight || globalThis.window?.innerHeight || globalThis.innerHeight || 0;
        const keyboardBottom = viewport && Number.isFinite(viewport.height) && Number.isFinite(viewport.offsetTop)
            ? Math.max(0, Math.round(layoutH - viewport.height - viewport.offsetTop))
            : 0;
        const barClearance = measureVisibleBottomBarClearance(doc, notice);
        const totalOffset = keyboardBottom + barClearance;
        notice.style.bottom = totalOffset > 0
            ? `calc(max(18px, env(safe-area-inset-bottom, 0px)) + ${totalOffset}px)`
            : '';
        if (viewport && Number.isFinite(viewport.width) && viewport.width > 0 && Number.isFinite(viewport.offsetLeft)) {
            notice.style.left = `${viewport.offsetLeft + viewport.width / 2}px`;
            notice.style.maxWidth = `min(92vw, 440px, ${Math.max(1, viewport.width - 24)}px)`;
        }
        if (notice.classList?.contains('wbo-chrono-toast')) {
            syncChronoToastShape(notice);
        }
    };
    viewport?.addEventListener?.('resize', sync);
    viewport?.addEventListener?.('scroll', sync, { passive: true });
    globalThis.window?.addEventListener?.('resize', sync);
    sync();
    return () => {
        viewport?.removeEventListener?.('resize', sync);
        viewport?.removeEventListener?.('scroll', sync);
        globalThis.window?.removeEventListener?.('resize', sync);
    };
}

function resolveTopLayerToastHost(explicitHost = null) {
    if (explicitHost) return explicitHost;
    const doc = globalThis.document;
    if (!doc) return null;
    if (typeof doc.querySelectorAll === 'function') {
        const openDialogs = [...doc.querySelectorAll('dialog[open]')].filter((dlg) => {
            try {
                const st = globalThis.getComputedStyle?.(dlg);
                if (st?.display === 'none' || st?.visibility === 'hidden') return false;
                const rect = dlg.getBoundingClientRect?.();
                return !rect || (rect.width > 0 && rect.height > 0);
            } catch {
                return true;
            }
        });
        if (openDialogs.length) return openDialogs.at(-1);
    }
    return doc.body || null;
}

/**
 * Register a themed Chrono singleton Toast renderer (R22-16) without creating host <-> panel-window cycles.
 */
export function registerChronoToastHandler(handler) {
    _registeredChronoToastHandler = typeof handler === 'function' ? handler : null;
}

export function getChronoToastHandler() {
    return _registeredChronoToastHandler;
}

let _activeChronoDismiss = null;

export function dismissChronoToast() {
    if (_activeChronoTimer) {
        clearTimeout(_activeChronoTimer);
        _activeChronoTimer = null;
    }
    if (_activeChronoViewportCleanup) {
        const clean = _activeChronoViewportCleanup;
        _activeChronoViewportCleanup = null;
        try { clean(); } catch { /* ignore */ }
    }
    if (_activeChronoDismiss) {
        const fn = _activeChronoDismiss;
        _activeChronoDismiss = null;
        try { fn(); } catch { /* ignore */ }
    }
    if (_activeChronoToast) {
        _activeChronoToast.remove();
        _activeChronoToast = null;
    }
}

export function isUndoBannerActive() {
    return _undoBannerActive;
}

/**
 * Track Undo banner priority state. When an Undo banner opens, any active ordinary Chrono Toast
 * is immediately dismissed; when the Undo banner closes, the latest queued Toast (if any) flushes.
 */
export function setUndoBannerActive(active) {
    const next = Boolean(active);
    _undoBannerActive = next;
    if (next) {
        dismissChronoToast();
        return;
    }
    if (_deferredChronoToast) {
        const pending = _deferredChronoToast;
        _deferredChronoToast = null;
        showChronoToast(pending);
    }
}

/**
 * Chrono singleton self-rendered Toast (R22-16).
 * - Undo banner strictly preempts ordinary Toasts (queued until undo banner closes).
 * - Mounts inside the top-most open `<dialog>` (top-layer) when present, else `document.body`.
 */
export function showChronoToast({
    type = 'info',
    message = '',
    durationMs = 3200,
    host = null,
    decorate = null,
} = {}) {
    const text = String(message ?? '').trim();
    if (!text) return () => {};
    if (_undoBannerActive) {
        _deferredChronoToast = { type, message: text, durationMs, host, decorate };
        return () => {
            if (_deferredChronoToast?.message === text) _deferredChronoToast = null;
        };
    }
    if (_registeredChronoToastHandler && !decorate) {
        dismissChronoToast();
        const dismiss = _registeredChronoToastHandler({ type, message: text, durationMs, host });
        const wrapped = typeof dismiss === 'function'
            ? () => {
                if (_activeChronoDismiss === wrapped) _activeChronoDismiss = null;
                dismiss();
            }
            : () => {};
        _activeChronoDismiss = wrapped;
        return wrapped;
    }
    const targetHost = resolveTopLayerToastHost(host);
    if (!targetHost || !globalThis.document) return () => {};

    dismissChronoToast();
    const safeType = ['success', 'info', 'warning', 'error'].includes(type) ? type : 'info';
    const toast = createChronoToastElement(globalThis.document, { type: safeType, message: text });
    if (typeof decorate === 'function') {
        try { decorate(toast, targetHost); } catch { /* ignore */ }
    }

    let myTimer = null;
    let myViewportCleanup = null;
    const dismiss = () => {
        if (myTimer) {
            clearTimeout(myTimer);
            myTimer = null;
        }
        if (myViewportCleanup) {
            const clean = myViewportCleanup;
            myViewportCleanup = null;
            if (_activeChronoViewportCleanup === clean) _activeChronoViewportCleanup = null;
            try { clean(); } catch { /* ignore */ }
        }
        if (_activeChronoToast === toast) {
            _activeChronoToast = null;
            _activeChronoTimer = null;
        }
        toast.remove();
    };

    targetHost.appendChild(toast);
    myViewportCleanup = bindNoticeBottomClearance(toast);
    _activeChronoViewportCleanup = myViewportCleanup;
    _activeChronoToast = toast;
    const ms = Math.max(1500, Number(durationMs) || (safeType === 'error' ? 4500 : 3200));
    myTimer = setTimeout(dismiss, ms);
    myTimer?.unref?.();
    _activeChronoTimer = myTimer;
    return dismiss;
}

export function __resetChronoToastForTest() {
    dismissChronoToast();
    _undoBannerActive = false;
    _deferredChronoToast = null;
}


/**
 * Singleton Undo notification (delegates to the unified `showUndoBanner` singleton
 * when registered; falls back to an instance-scoped timer toast otherwise).
 */
export function showUndoToast({
    message = '',
    undoLabel = '撤销',
    durationMs = 5000,
    onUndo = null,
    host = globalThis.document?.body,
} = {}) {
    if (_registeredUndoBannerHandler) {
        const dismiss = _registeredUndoBannerHandler({ message, undoLabel, durationMs, onUndo });
        return typeof dismiss === 'function' ? dismiss : () => {};
    }
    if (!host || !globalThis.document) return () => {};
    if (_activeUndoTimer) {
        clearTimeout(_activeUndoTimer);
        _activeUndoTimer = null;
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

    let myTimer = null;
    const dismiss = () => {
        if (myTimer) {
            clearTimeout(myTimer);
            myTimer = null;
        }
        if (_activeUndoToast === toast) {
            _activeUndoToast = null;
            _activeUndoTimer = null;
        }
        toast.remove();
    };

    toast.querySelector('[data-wbo-undo-act]')?.addEventListener('click', async () => {
        dismiss();
        if (typeof onUndo === 'function') await onUndo();
    });

    host.appendChild(toast);
    _activeUndoToast = toast;
    myTimer = setTimeout(dismiss, Math.max(1500, Number(durationMs) || 5000));
    myTimer?.unref?.();
    _activeUndoTimer = myTimer;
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
                <span class="wbo-page-indicator" aria-label="${safePage} / ${safeTotalPages}，共 ${Math.max(0, Number(totalItems) || 0)} 条">${safePage}/${safeTotalPages} · ${Math.max(0, Number(totalItems) || 0)}条</span>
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
    '.wbo-trigger-seg',
    '.weg-settings-tabs',
    '.wbo-acc-mode-seg',
    '.wbo-import-suffix-mode-group',
].join(', ');

const SEGMENTED_ITEM_SELECTOR = ':scope > button:not([hidden])';
const liveSlidingTracks = new Set();

// Window cleanup also releases controls built by a later render, not just the
// tracks present during createSubModal(). No extra observer target is needed.
export function destroySegmentedTracks(rootEl = null) {
    for (const track of [...liveSlidingTracks]) {
        if (!track.isConnected || rootEl?.contains?.(track)
            || track.closest?.('#weg-modal-backdrop[hidden]')) track._wboSlidingApi?.destroy();
    }
}

/**
 * Attach an Apple-style sliding capsule indicator (`transform: translateX(...)`) to a
 * segmented control or tab bar track. Degrades gracefully in headless/mock DOMs without layout.
 * @param {HTMLElement | null} trackEl
 * @param {{ itemSelector?: string, activeSelector?: string }} [opts]
 * @returns {{ sync: () => void, destroy: () => void }}
 */
export function attachSlidingIndicator(trackEl, {
    batch = null,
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
    let destroyed = false;

    const measureAndPlace = (writes = null) => {
        const place = fn => Array.isArray(writes) ? writes.push(fn) : fn();
        rafId = 0;
        if (destroyed) return;
        if (!trackEl.isConnected || trackEl.closest?.('#weg-modal-backdrop[hidden]')) { destroy(); return; }
        if (trackEl.closest?.('[data-settings-pane][hidden]')) return;
        let items = [];
        try {
            items = [...trackEl.querySelectorAll(itemSelector)];
        } catch {
            items = [...trackEl.children].filter((el) => el.tagName === 'BUTTON' && !el.hidden);
        }
        const active = items.find((el) => el.matches?.(activeSelector) || el.classList?.contains('is-active'));
        if (!(active instanceof HTMLElement)) {
            place(() => { trackEl.classList.remove('has-seg-indicator'); indicator.style.opacity = '0'; });
            return;
        }
        const width = active.offsetWidth || 0;
        const height = active.offsetHeight || 0;
        if (width <= 0 || height <= 0) {
            // Mock DOM or hidden pane: keep native active styling visible without empty thumb.
            place(() => { trackEl.classList.remove('has-seg-indicator'); indicator.style.opacity = '0'; });
            return;
        }
        const x = active.offsetLeft || 0;
        const y = active.offsetTop || 0;
        place(() => {
            if (destroyed || !trackEl.isConnected) return;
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
        });
    };

    const scheduleSync = () => {
        if (destroyed) return;
        if (!trackEl.isConnected || trackEl.closest?.('#weg-modal-backdrop[hidden]')) { destroy(); return; }
        if (batch) { batch.schedule(measureAndPlace); return; }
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
        observer = createSharedThemeObserver(() => scheduleSync());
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

    if (!batch) measureAndPlace();
    scheduleSync();

    function destroy() {
        if (destroyed) return;
        destroyed = true;
        if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
        rafId = 0;
        trackEl.removeEventListener('click', onClick);
        observer?.disconnect();
        resizeObserver?.disconnect();
        globalThis.removeEventListener?.('resize', onResize);
        liveSlidingTracks.delete(trackEl);
        delete trackEl._wboSlidingApi;
    }
    const api = { sync: scheduleSync, destroy };
    if (!destroyed) {
        trackEl._wboSlidingApi = api;
        liveSlidingTracks.add(trackEl);
    }
    return api;
}

/**
 * Bind sliding capsule indicators to all segmented controls and tab bars inside `rootEl`.
 * @param {Element | null} rootEl
 * @returns {{ syncAll: () => void, destroy: () => void }}
 */
export function bindSegmentedTracks(rootEl) {
    if (!rootEl?.querySelectorAll) return { syncAll: () => {}, destroy: () => {} };
    const settingsTracks = Boolean(rootEl.querySelector?.('[data-settings-pane]'));
    const scheduleFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0);
    const cancelFrame = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout;
    const pending = new Set();
    let frame = null, disposed = false;
    const flush = () => {
        frame = null;
        const writes = [];
        for (const measure of pending) measure(writes);
        pending.clear();
        for (const write of writes) write();
    };
    const batch = settingsTracks ? { schedule(measure) {
        if (disposed) return;
        pending.add(measure);
        if (frame === null) frame = scheduleFrame(flush);
    } } : null;
    const bound = new Map();
    const syncAll = (scope = rootEl) => {
        if (disposed) return;
        for (const [el, api] of bound) {
            if (!el.isConnected || !rootEl.contains?.(el) || el.closest?.('[data-settings-pane][hidden]')) {
                api.destroy();
                bound.delete(el);
            }
        }
        const tracks = [...scope.querySelectorAll(SEGMENTED_TRACK_SELECTOR)];
        if (scope.matches?.(SEGMENTED_TRACK_SELECTOR)) tracks.unshift(scope);
        for (const el of tracks) {
            if (el.closest?.('[data-settings-pane][hidden]')) continue;
            // A settings render may replace its NAV or add new conditional
            // tracks after initial binding. Register each with this owner.
            if (!bound.has(el) || el._wboSlidingApi !== bound.get(el)) bound.set(el, attachSlidingIndicator(el, { batch }));
            else bound.get(el).sync();
        }
    };
    rootEl._wboVisibleTracks = syncAll;
    syncAll();
    return { syncAll, destroy() {
        if (disposed) return;
        disposed = true;
        if (rootEl._wboVisibleTracks === syncAll) delete rootEl._wboVisibleTracks;
        if (frame !== null) cancelFrame(frame);
        pending.clear();
        for (const api of bound.values()) api.destroy();
        bound.clear();
    } };
}

/**
 * Re-measure and synchronize all segmented tracks inside `rootEl` (e.g. after switching
 * into a previously hidden tab pane or toggling conditional rows).
 * @param {Element | null} rootEl
 */
export function syncSegmentedTracks(rootEl) {
    if (!rootEl?.querySelectorAll) return;
    destroySegmentedTracks();
    for (let owner = rootEl; owner; owner = owner.parentElement) {
        if (owner._wboVisibleTracks) return owner._wboVisibleTracks(rootEl);
    }
    const tracks = [...rootEl.querySelectorAll(SEGMENTED_TRACK_SELECTOR)];
    if (rootEl.matches?.(SEGMENTED_TRACK_SELECTOR)) tracks.unshift(rootEl);
    for (const el of tracks) {
        if (el.closest?.('[data-settings-pane][hidden]')) continue;
        if (el._wboSlidingApi) {
            el._wboSlidingApi.sync();
        } else {
            attachSlidingIndicator(el).sync();
        }
    }
}

/**
 * Render unified activation/trigger mode segmented control (常驻 / 关键词 [/ 向量]).
 * Preserves a hidden input carrying `fieldAttr` so existing form readers and change listeners stay compatible.
 */
export function renderTriggerModeSegmented({
    value = 'selective',
    includeVector = false,
    fieldAttr = '',
    disabled = false,
    ariaLabel = '触发方式',
    values = { constant: 'constant', selective: 'selective', vectorized: 'vectorized' },
    extraClass = '',
} = {}) {
    const valConst = String(values.constant ?? 'constant');
    const valSel = String(values.selective ?? 'selective');
    const valVec = String(values.vectorized ?? 'vectorized');
    const raw = String(value ?? valSel);
    const showVec = Boolean(includeVector) || raw === valVec;
    const resolved = raw === valConst ? valConst : (showVec && raw === valVec ? valVec : valSel);
    const disAttr = disabled ? ' disabled' : '';
    const opts = [
        { val: valConst, label: '常驻', dotClass: 'is-const', title: '蓝灯 · 常驻' },
        { val: valSel, label: '关键词', dotClass: 'is-key', title: '绿灯 · 关键词' },
    ];
    if (showVec) {
        opts.push({ val: valVec, label: '向量', dotClass: 'is-vec', title: '紫灯 · 向量' });
    }
    const cls = ['wbo-trigger-seg', 'wbo-seg-track', showVec ? 'has-vector' : '', disabled ? 'is-disabled' : '', extraClass].filter(Boolean).join(' ');
    return `<div class="${cls}" role="radiogroup" aria-label="${ariaLabel}" data-wbo-trigger-seg>`
        + `<input type="hidden" ${fieldAttr} value="${resolved}"${disAttr}>`
        + opts.map((opt) => {
            const active = resolved === opt.val;
            return `<button type="button" class="wbo-trigger-seg-btn${active ? ' is-active' : ''}" data-trigger-seg-opt="${opt.val}" role="radio" aria-checked="${active ? 'true' : 'false'}" title="${opt.title}"${disAttr}>`
                + `<span class="wbo-eb-dot ${opt.dotClass}" aria-hidden="true"></span><span>${opt.label}</span>`
                + `</button>`;
        }).join('')
        + `</div>`;
}

export function syncTriggerModeSegmented(segEl, nextValue) {
    if (!(segEl instanceof HTMLElement)) return;
    const hidden = segEl.querySelector('input[type="hidden"]');
    const btns = [...segEl.querySelectorAll('[data-trigger-seg-opt]')];
    if (!btns.length) return;
    const targetVal = String(nextValue ?? hidden?.value ?? btns[0].getAttribute('data-trigger-seg-opt') ?? '');
    const matched = btns.some((b) => b.getAttribute('data-trigger-seg-opt') === targetVal)
        ? targetVal
        : (btns[0].getAttribute('data-trigger-seg-opt') || '');
    if (hidden instanceof HTMLInputElement) hidden.value = matched;
    for (const btn of btns) {
        const active = btn.getAttribute('data-trigger-seg-opt') === matched;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
    }
    syncSegmentedTracks(segEl.parentElement || segEl);
}

export function wireTriggerModeSegmented(rootEl, { onChange } = {}) {
    if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
    const segs = [...rootEl.querySelectorAll('[data-wbo-trigger-seg]')];
    for (const seg of segs) {
        if (seg.dataset.wboTriggerBound === '1') continue;
        seg.dataset.wboTriggerBound = '1';
        const hidden = seg.querySelector('input[type="hidden"]');
        const btns = [...seg.querySelectorAll('[data-trigger-seg-opt]')];
        for (const btn of btns) {
            btn.addEventListener('click', () => {
                if (btn.disabled || seg.classList.contains('is-disabled')) return;
                const nextVal = btn.getAttribute('data-trigger-seg-opt') || '';
                if (hidden instanceof HTMLInputElement && hidden.value === nextVal) return;
                syncTriggerModeSegmented(seg, nextVal);
                if (hidden instanceof HTMLInputElement) {
                    hidden.dispatchEvent(new Event('change', { bubbles: true }));
                }
                onChange?.(nextVal, seg, hidden);
            });
        }
    }
    if (segs.length) syncSegmentedTracks(rootEl);
}
