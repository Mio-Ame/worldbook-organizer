/**
 * Keep large checkbox lists responsive by updating the current viewport first
 * and then yielding between bounded batches of off-screen elements.
 */
export function createChunkedDomSync({ batchSize = 90 } = {}) {
    let frameId = 0;
    let generation = 0;

    const cancel = () => {
        generation += 1;
        if (frameId) {
            globalThis.cancelAnimationFrame?.(frameId);
            frameId = 0;
        }
    };

    const sync = (items, applyItem, {
        scrollHost = null,
        isActive = () => true,
        onComplete = null,
    } = {}) => {
        cancel();
        const gen = generation;
        const rect = scrollHost?.getBoundingClientRect?.();
        const top = rect ? rect.top + (scrollHost.clientTop || 0) : 0;
        const bottom = rect
            ? top + (scrollHost.clientHeight || rect.height)
            : (globalThis.innerHeight || globalThis.document?.documentElement?.clientHeight || Infinity);
        const visibleTop = Math.max(0, top);
        const visibleBottom = Math.min(
            bottom,
            globalThis.innerHeight || globalThis.document?.documentElement?.clientHeight || bottom,
        );
        const visible = [];
        const offscreen = [];
        const validItems = [];
        for (const item of items || []) {
            if (item?.getBoundingClientRect) validItems.push(item);
        }
        const useBinarySearch = validItems.length > 24
            && validItems[0].getBoundingClientRect().top < validItems[validItems.length - 1].getBoundingClientRect().top;
        if (useBinarySearch) {
            let lo = 0;
            let hi = validItems.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (validItems[mid].getBoundingClientRect().bottom <= visibleTop) lo = mid + 1;
                else hi = mid;
            }
            const startIdx = lo;
            lo = startIdx;
            hi = validItems.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (validItems[mid].getBoundingClientRect().top < visibleBottom) lo = mid + 1;
                else hi = mid;
            }
            const endIdx = lo;
            for (let i = 0; i < validItems.length; i += 1) {
                (i >= startIdx && i < endIdx ? visible : offscreen).push(validItems[i]);
            }
        } else {
            for (const item of validItems) {
                const itemRect = item.getBoundingClientRect();
                (itemRect.bottom > visibleTop && itemRect.top < visibleBottom ? visible : offscreen).push(item);
            }
        }
        for (const item of visible) applyItem(item);

        const complete = () => {
            if (gen !== generation) return;
            onComplete?.();
        };
        if (offscreen.length === 0 || typeof globalThis.requestAnimationFrame !== 'function') {
            for (const item of offscreen) applyItem(item);
            complete();
            return;
        }

        let cursor = 0;
        const flush = () => {
            frameId = 0;
            if (gen !== generation || !isActive()) return;
            const end = Math.min(cursor + Math.max(1, batchSize), offscreen.length);
            for (; cursor < end; cursor += 1) applyItem(offscreen[cursor]);
            if (cursor < offscreen.length) frameId = globalThis.requestAnimationFrame(flush);
            else complete();
        };
        frameId = globalThis.requestAnimationFrame(flush);
    };

    return { sync, cancel };
}

/**
 * Render large book/proposal lists progressively with a bounded first paint
 * across one or more sections, then drain remaining rows in frame-paced batches.
 * Avoids virtual scroll while keeping modal open, tab switch, and filtering snappy.
 */
export function createChunkedListRenderer({
    firstBatch = 40,
    batchSize = 60,
    runtime = globalThis,
} = {}) {
    const initialBudget = Number.isFinite(firstBatch) && firstBatch >= 0 ? Math.floor(firstBatch) : 40;
    const perFrameLimit = Number.isFinite(batchSize) && batchSize > 0 ? Math.floor(batchSize) : 60;
    let generation = 0;
    let frameId = 0;
    let timerId = 0;
    let remainingBudget = initialBudget;
    const pending = [];

    const clearTimers = () => {
        if (frameId) {
            runtime.cancelAnimationFrame?.(frameId);
            frameId = 0;
        }
        if (timerId) {
            runtime.clearTimeout?.(timerId);
            timerId = 0;
        }
    };

    const cancel = () => {
        generation += 1;
        clearTimers();
        pending.length = 0;
        remainingBudget = initialBudget;
    };

    const reset = () => {
        cancel();
    };

    const chunkHtml = (items, renderItem) => {
        const list = Array.isArray(items) ? items : [];
        if (list.length === 0) return '';
        const immediateCount = Math.min(remainingBudget, list.length);
        remainingBudget -= immediateCount;
        let html = '';
        for (let i = 0; i < immediateCount; i += 1) {
            html += renderItem(list[i], i);
        }
        if (immediateCount < list.length) {
            const tailIndex = pending.push({
                items: list,
                renderItem,
                offset: immediateCount,
                marker: null,
            }) - 1;
            html += `<template data-wbo-chunk-tail="${tailIndex}"></template>`;
        }
        return html;
    };

    const mount = (container, { isActive = () => true, onBatch = null, onComplete = null } = {}) => {
        clearTimers();
        const gen = generation;
        if (!pending.length) {
            onComplete?.();
            return;
        }
        if (!container) {
            pending.length = 0;
            return;
        }
        for (const marker of container.querySelectorAll('template[data-wbo-chunk-tail]')) {
            const idx = Number(marker.getAttribute('data-wbo-chunk-tail'));
            if (pending[idx]) pending[idx].marker = marker;
        }
        const scheduleNext = (fn) => {
            if (typeof runtime.requestAnimationFrame === 'function') {
                frameId = runtime.requestAnimationFrame(() => {
                    frameId = 0;
                    fn();
                });
            } else {
                timerId = runtime.setTimeout(() => {
                    timerId = 0;
                    fn();
                }, 0);
            }
        };
        const flush = () => {
            if (gen !== generation || !container.isConnected || !isActive()) {
                if (gen === generation) cancel();
                return;
            }
            let budget = perFrameLimit;
            let appended = 0;
            while (budget > 0 && pending.length > 0) {
                const job = pending[0];
                const { marker, items, renderItem } = job;
                if (!marker?.isConnected) {
                    pending.shift();
                    continue;
                }
                const end = Math.min(job.offset + budget, items.length);
                let html = '';
                for (let i = job.offset; i < end; i += 1) {
                    html += renderItem(items[i], i);
                }
                if (html) marker.insertAdjacentHTML('beforebegin', html);
                const count = end - job.offset;
                job.offset = end;
                budget -= count;
                appended += count;
                if (job.offset >= items.length) {
                    marker.remove();
                    pending.shift();
                }
            }
            if (appended > 0) onBatch?.(appended);
            if (pending.length > 0) {
                scheduleNext(flush);
            } else if (gen === generation) {
                onComplete?.();
            }
        };
        scheduleNext(flush);
    };

    return {
        reset,
        cancel,
        chunkHtml,
        mount,
        get pending() {
            return pending.length > 0;
        },
    };
}
