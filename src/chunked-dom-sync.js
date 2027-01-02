import { renderPaginationCapsuleHtml } from './interaction-primitives.js';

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

/** Bounded, ordinary pagination. Models/selection remain owned by callers.
 * A single shared budget spans expanded sections; a folded heading costs one
 * slot so thousands of collapsed groups cannot mount thousands of nodes.
 */
export function createPagedList({ pageSize = 25 } = {}) {
    const pages = new Map();
    const sizes = [5, 10, 15, 25, 50];
    const initialSize = sizes.includes(pageSize) ? pageSize : 25;
    function range(key, count, signature = '') {
        let view = pages.get(key);
        if (!view) {
            view = { page: 1, size: initialSize, signature, total: 0, totalPages: 1 };
            pages.set(key, view);
        }
        if (view.signature !== signature) { view.signature = signature; view.page = 1; }
        view.total = count;
        view.totalPages = Math.max(1, Math.ceil(count / view.size));
        view.page = Math.max(1, Math.min(view.page, view.totalPages));
        return { start: (view.page - 1) * view.size, end: view.page * view.size };
    }
    function slice(key, items, signature = '') {
        const { start, end } = range(key, items.length, signature);
        return items.slice(start, end);
    }
    function sections(key, sections, getItems, isFolded = () => false, signature = '') {
        const units = sections.map(section => {
            const items = getItems(section);
            const folded = isFolded(section);
            return { section, items, folded, count: folded ? 1 : Math.max(1, items.length) };
        });
        const { start, end } = range(key, units.reduce((n, unit) => n + unit.count, 0), signature);
        let offset = 0;
        const visible = [];
        for (const unit of units) {
            const localStart = Math.max(0, start - offset);
            const localEnd = Math.min(unit.count, end - offset);
            if (localEnd > localStart) visible.push({ section: unit.section, items: unit.folded ? [] : unit.items.slice(localStart, localEnd) });
            offset += unit.count;
            if (offset >= end) break;
        }
        return visible;
    }
    function render(key) {
        const view = pages.get(key);
        if (!view || (view.total <= initialSize && view.total <= view.size && view.size === initialSize)) return '';
        // Keep the page-size choice even when the chosen size fits one page.
        const safeKey = String(key).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return `<div data-wbo-page-scope="${safeKey}">${renderPaginationCapsuleHtml({
            page: view.page, totalPages: view.totalPages, pageSize: view.size, totalItems: view.total,
        })}</div>`;
    }
    function handle(event, onChange) {
        const control = event.target?.closest?.('[data-wbo-page-prev], [data-wbo-page-next], [data-wbo-page-size]');
        const key = control?.closest?.('[data-wbo-page-scope]')?.getAttribute('data-wbo-page-scope');
        const view = pages.get(key);
        if (!control || !view || control.disabled) return false;
        if (event.type === 'change' && control.hasAttribute('data-wbo-page-size')) {
            const size = Number(control.value);
            if (!sizes.includes(size) || size === view.size) return false;
            view.size = size; view.page = 1;
        } else if (event.type === 'click' && control.hasAttribute('data-wbo-page-prev')) view.page = Math.max(1, view.page - 1);
        else if (event.type === 'click' && control.hasAttribute('data-wbo-page-next')) view.page = Math.min(view.totalPages, view.page + 1);
        else return false;
        event.preventDefault?.();
        onChange(key);
        return true;
    }
    function bind(root, onChange) {
        const listener = event => handle(event, onChange);
        root?.addEventListener('click', listener);
        root?.addEventListener('change', listener);
        return () => { root?.removeEventListener('click', listener); root?.removeEventListener('change', listener); };
    }
    return { slice, sections, render, bind, handle, reset(key) { if (key === undefined) pages.clear(); else pages.delete(key); } };
}
