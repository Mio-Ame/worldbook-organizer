import { splitPriority } from './picker-priority.js';

// All bodies in one scroll container share one write budget per frame.
const drains = new WeakMap();
export const isPickerDraining = list => drains.has(list);

function enqueue(list, flush) {
    let drain = drains.get(list);
    if (!drain) {
        const tasks = new Set();
        const raf = typeof globalThis.requestAnimationFrame === 'function';
        let frame;
        function schedule() {
            frame = raf ? requestAnimationFrame(flushDeferredRows) : setTimeout(flushDeferredRows, 16);
        }
        function flushDeferredRows() {
            if (drains.get(list) !== drain) return;
            frame = null;
            if (list._wboYieldDrainFrame) list._wboYieldDrainFrame = false;
            else {
                const next = tasks.values().next().value;
                tasks.delete(next);
                tasks.add(next);
                next(tasks.size === 1);
            }
            if (tasks.size) schedule();
        }
        drain = { tasks, remove(task) {
            if (!tasks.delete(task) || tasks.size) return;
            drains.delete(list);
            if (frame !== null) {
                if (raf) globalThis.cancelAnimationFrame?.(frame);
                else clearTimeout(frame);
            }
            list._wboYieldDrainFrame = false;
            list._wboSetDraining?.(false);
        } };
        drains.set(list, drain);
        list._wboSetDraining?.(true);
        schedule();
    }
    drain.tasks.add(flush);
    return () => drain.remove(flush);
}

// WHY: a warm picker must have enough real rows to restore scrollTop before the first paint.
export function pickerRestoreBudget(restore, globals, bare, sections) {
    if (!restore || (!restore.anchor && !(restore.saved > 0))) return 24;
    const estRowH = 36;
    const estClientH = 480;
    let neededRows = Math.ceil((restore.saved + estClientH) / estRowH);
    if (restore.anchor) {
        let index = 0;
        // Follow rows.html order, skipping collapsed sections and stopping at the synchronous cap.
        const blocks = [globals, bare, ...sections.filter(s => !s.collapsed).map(s => s.books)];
        outer: for (const books of blocks) {
            for (const book of books) {
                index++;
                if (book.realName === restore.anchor.name || index >= 180) {
                    neededRows = index;
                    break outer;
                }
            }
        }
    }
    return Math.min(Math.max(24, neededRows + 12), 180);
}

// One budget across all sections, including bare rows, favorites and search results.
// Inert markers preserve the insertion point even for sections with no initial rows.
export function createPickerRows(list, initial, syncRows, onComplete, { batchSize = 24, scrollList = list, priority = null } = {}) {
    const frameLimit = Number.isFinite(batchSize) && batchSize > 0 ? Math.floor(batchSize) : 24;
    let budget = initial;
    const pending = [];
    let release;

    function html(books, render) {
        const count = Math.min(budget, books.length);
        budget -= count;
        const split = splitPriority(books, count, priority);
        let result = books.slice(0, split?.head ?? count).map(book => render(book)).join('');
        if (split) {
            const index = pending.push({ books, render, offset: split.head, end: split.start }) - 1;
            priority.gap = true;
            result += '<template data-wbo-tail="' + index + '"></template>';
            result += books.slice(split.start, split.end).map(book => render(book)).join('');
            if (split.end < books.length) {
                const tail = pending.push({ books, render, offset: split.end }) - 1;
                result += '<template data-wbo-tail="' + tail + '"></template>';
            }
            return result;
        }
        if (count < books.length) {
            const index = pending.push({ books, render, offset: count }) - 1;
            result += `<template data-wbo-tail="${index}"></template>`;
        }
        return result;
    }

    function cancel() {
        release?.();
        release = null;
        pending.length = 0;
    }

    function mount(scope = list) {
        if (!pending.length) return;
        for (const marker of scope.querySelectorAll('template[data-wbo-tail]')) {
            pending[Number(marker.dataset.wboTail)].marker = marker;
        }
        if (release) return;
        let firstBatch = true;
        function appendBatch(lastQueue) {
            if (!list.isConnected) return cancel();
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
                const end = item.end ?? books.length;
                const batch = books.slice(offset, Math.min(end, offset + remaining));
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
                if (item.offset === end) {
                    if (item.end) priority.gap = false;
                    owned.add(marker);
                    marker.remove();
                    pending.shift();
                }
            }
            scrollList._wboRowsInserted?.(owned, firstBatch, lastQueue && !pending.length);
            firstBatch = false;
            if (added.length) {
                syncRows?.(list, added);
            }
            if (!pending.length) {
                cancel();
                onComplete?.();
            }
        }
        release = enqueue(scrollList, appendBatch);
    }

    // Bind only the new body's markers. Existing indexes may have shifted as rows drained.
    function appendSection(body, books, render) {
        budget = initial;
        body.innerHTML = html(books, render);
        mount(body);
    }

    return { html, mount, appendSection, cancel, get pending() { return pending.length > 0; } };
}
