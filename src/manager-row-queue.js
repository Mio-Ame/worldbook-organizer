/** Bound the first paint by book rows rather than whole, arbitrarily large groups. */
export function createManagerRowQueue({ firstRows = 8, runtime = globalThis } = {}) {
    const pending = new Map();
    let remaining = firstRows;
    let generation = 0;
    let frame = null;
    let idle = null;
    let timer = null;

    function reset() {
        generation += 1;
        if (frame !== null) runtime.cancelAnimationFrame?.(frame);
        if (idle !== null) runtime.cancelIdleCallback?.(idle);
        if (timer !== null) runtime.clearTimeout?.(timer);
        frame = idle = timer = null;
        pending.clear();
        remaining = firstRows;
    }

    function partition(id, books, context, enabled = true) {
        if (!enabled) return books;
        const count = Math.min(remaining, books.length);
        remaining -= count;
        if (count < books.length) pending.set(id, { books: books.slice(count), context });
        return books.slice(0, count);
    }

    function schedule(list, renderRows) {
        if (!pending.size) return;
        const token = generation;
        const flush = () => {
            frame = idle = timer = null;
            if (token !== generation || !list.isConnected) return;
            for (const [id, spec] of pending) {
                pending.delete(id);
                const body = [...list.querySelectorAll('[data-wbo-defer-group]')]
                    .find(el => el.getAttribute('data-wbo-defer-group') === id);
                if (!body) continue;
                body.insertAdjacentHTML('beforeend', renderRows(spec.books, spec.context));
                body.removeAttribute('data-wbo-defer-group');
                body.classList.remove('wbo-group-body-deferred');
            }
        };
        // WHY: rAF runs before paint; filling every row there defeated the first-screen budget.
        frame = runtime.requestAnimationFrame(() => {
            frame = null;
            if (token !== generation || !list.isConnected) return;
            if (typeof runtime.requestIdleCallback === 'function') idle = runtime.requestIdleCallback(flush, { timeout: 200 });
            else timer = runtime.setTimeout(flush, 0);
        });
    }

    return { reset, partition, schedule, has: id => pending.has(id) };
}
