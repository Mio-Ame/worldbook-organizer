// One budget across all sections, including bare rows, favorites and search results.
// Inert markers preserve the insertion point even for sections with no initial rows.
export function createPickerRows(list, initial, syncRows, onComplete, { batchSize = 24, scrollList = list } = {}) {
    const frameLimit = Number.isFinite(batchSize) && batchSize > 0 ? Math.floor(batchSize) : 24;
    let budget = initial;
    const pending = [];
    let frame = null;
    let renderListGen = 0;
    const raf = typeof globalThis.requestAnimationFrame === 'function';
    const schedule = fn => raf ? requestAnimationFrame(fn) : setTimeout(fn, 16);

    function html(books, render) {
        const count = Math.min(budget, books.length);
        budget -= count;
        let result = books.slice(0, count).map(book => render(book)).join('');
        if (count < books.length) {
            const index = pending.push({ books, render, offset: count }) - 1;
            result += `<template data-wbo-tail="${index}"></template>`;
        }
        return result;
    }

    function cancel() {
        renderListGen++;
        if (frame !== null) {
            if (raf) globalThis.cancelAnimationFrame?.(frame);
            else clearTimeout(frame);
        }
        frame = null;
        pending.length = 0;
        scrollList._wboYieldDrainFrame = false;
        scrollList._wboSetDraining?.(false);
    }

    function mount() {
        if (!pending.length) return;
        scrollList._wboYieldDrainFrame = false;
        scrollList._wboSetDraining?.(true);
        for (const marker of list.querySelectorAll('template[data-wbo-tail]')) {
            pending[Number(marker.dataset.wboTail)].marker = marker;
        }
        let firstBatch = true;
        const gen = renderListGen;
        function flushDeferredRows() {
            if (gen !== renderListGen || !list.isConnected) {
                if (gen === renderListGen) {
                    scrollList._wboYieldDrainFrame = false;
                    scrollList._wboSetDraining?.(false);
                }
                return;
            }
            frame = null;
            if (scrollList._wboYieldDrainFrame) {
                scrollList._wboYieldDrainFrame = false;
                frame = schedule(flushDeferredRows);
                return;
            }
            let remaining = frameLimit;
            const added = [];
            const owned = new Set();
            while (remaining && pending.length) {
                const item = pending[0];
                const { marker, books, render, offset } = item;
                if (!marker?.isConnected) {
                    pending.shift();
                    continue;
                }
                const batch = books.slice(offset, offset + remaining);
                const before = marker.previousSibling;
                const previous = marker.previousElementSibling;
                marker.insertAdjacentHTML('beforebegin', batch.map(book => render(book)).join(''));
                for (let node = marker.previousSibling; node && node !== before; node = node.previousSibling) {
                    owned.add(node);
                }
                for (let row = marker.previousElementSibling; row && row !== previous; row = row.previousElementSibling) {
                    added.push(row);
                }
                remaining -= batch.length;
                item.offset += batch.length;
                if (item.offset === books.length) {
                    owned.add(marker);
                    marker.remove();
                    pending.shift();
                }
            }
            scrollList._wboRowsInserted?.(owned, firstBatch, !pending.length);
            firstBatch = false;
            if (added.length) {
                syncRows?.(list, added);
            }
            if (pending.length) frame = schedule(flushDeferredRows);
            else onComplete?.();
        }
        frame = schedule(flushDeferredRows);
    }

    return { html, mount, cancel, get pending() { return pending.length > 0; } };
}
