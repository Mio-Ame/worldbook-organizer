import { isPickerDraining } from './picker-rows.js';

// Character rows have a shared layout and stay in document order. Seek the new
// viewport after a scroll without measuring the entire outstanding queue.
function nearRows(list, pending) {
    const rows = list.getElementsByClassName('wbo-mp-character-row');
    const { top, bottom } = list.getBoundingClientRect();
    const end = Math.min(bottom, top + 480) + 144;
    let lo = 0, hi = rows.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rows[mid].getBoundingClientRect().bottom < top - 144) lo = mid + 1;
        else hi = mid;
    }
    const visible = [];
    for (let i = lo; i < rows.length; i++) {
        const row = rows[i];
        if (row.getBoundingClientRect().top > end) break;
        if (pending.delete(row)) visible.push(row);
    }
    return visible;
}

const PAUSED_SCROLL_THROTTLE_MS = 120;

export function createCharacterFitQueue(list, fit, refit, signal, { checkLayout } = {}) {
    const pending = new Set();
    let generation = 0, frame = null, scrolled = false, paused = false;
    let scrollTimer = null, lastPausedFitAt = 0;
    let width, resizeFrame = null;
    let epoch = list._wboTypographyEpoch;
    function clearScrollTimer() {
        if (scrollTimer !== null) {
            clearTimeout(scrollTimer);
            scrollTimer = null;
        }
    }
    function cancel() {
        generation++;
        clearScrollTimer();
        if (resizeFrame !== null) globalThis.cancelAnimationFrame?.(resizeFrame);
        resizeFrame = null;
        if (frame !== null) globalThis.cancelAnimationFrame?.(frame);
        frame = null;
        scrolled = false;
        paused = isPickerDraining(list);
        if (!paused) list._wboYieldDrainFrame = false;
        pending.clear();
    }
    function schedule() {
        if (!pending.size || frame !== null) return;
        if (paused && !scrolled) return;
        const current = generation;
        frame = requestAnimationFrame(() => {
            if (current !== generation) return;
            frame = null;
            if (!list.isConnected || signal.aborted) return cancel();
            if (epoch !== list._wboTypographyEpoch) {
                cancel();
                return refit();
            }
            let batch;
            if (paused) {
                lastPausedFitAt = Date.now();
                batch = scrolled ? nearRows(list, pending) : [];
                scrolled = false;
            } else {
                batch = scrolled ? nearRows(list, pending) : [];
                scrolled = false;
                for (const row of pending) {
                    if (batch.length >= 16) break;
                    pending.delete(row);
                    if (list.contains(row)) batch.push(row);
                }
            }
            if (batch.length) {
                if (checkLayout?.(list, batch)) {
                    const keepPaused = paused;
                    cancel();
                    refit();
                    if (keepPaused) setPaused(true);
                    return;
                }
                fit(list, batch);
            }
            schedule();
        });
    }
    function setPaused(nextPaused) {
        const next = Boolean(nextPaused);
        if (paused === next) return;
        paused = next;
        if (!paused) {
            clearScrollTimer();
            if (pending.size) schedule();
        }
    }
    function add(rows) {
        if (signal.aborted) return;
        if (!rows) {
            cancel();
            epoch = list._wboTypographyEpoch;
            const added = list.getElementsByClassName('wbo-mp-character-row');
            if (!added.length) return;
            for (const row of added) pending.add(row);
            const now = nearRows(list, pending);
            scrolled = false;
            if (now.length) fit(list, now);
            schedule();
            return;
        }
        // Append batches run on the same frame as insertAdjacentHTML. Enqueue
        // only and defer all layout/rect reads to an independent rAF.
        const added = rows.filter(row => row.classList.contains('wbo-mp-character-row'));
        if (!added.length) return;
        for (const row of added) pending.add(row);
        schedule();
    }
    list.addEventListener('scroll', () => {
        scrolled = true;
        if (!pending.size) return;
        if (!paused) {
            schedule();
            return;
        }
        const elapsed = Date.now() - lastPausedFitAt;
        if (elapsed >= PAUSED_SCROLL_THROTTLE_MS && scrollTimer === null) {
            list._wboYieldDrainFrame = true;
            schedule();
            return;
        }
        if (scrollTimer === null) {
            const delay = Math.max(16, PAUSED_SCROLL_THROTTLE_MS - elapsed);
            scrollTimer = setTimeout(() => {
                scrollTimer = null;
                if (!pending.size || !list.isConnected || signal.aborted) return;
                if (paused && scrolled) {
                    list._wboYieldDrainFrame = true;
                    schedule();
                }
            }, delay);
        }
    }, { passive: true, signal });
    const resize = typeof ResizeObserver === 'function' && new ResizeObserver(entries => {
        const next = entries[0]?.contentRect?.width;
        if (!next || next === width || signal.aborted) return;
        const changed = width !== undefined;
        width = next;
        if (changed) {
            cancel();
            const current = generation;
            resizeFrame = requestAnimationFrame(() => {
                if (current !== generation) return;
                resizeFrame = null;
                if (!signal.aborted && list.isConnected) refit();
            });
        }
    });
    if (resize) resize.observe(list);
    signal.addEventListener('abort', () => {
        cancel();
        if (resize) resize.disconnect();
    }, { once: true });
    return { add, cancel, setPaused };
}
