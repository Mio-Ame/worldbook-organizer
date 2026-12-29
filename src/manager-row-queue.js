/** Bound the first paint by book rows rather than whole, arbitrarily large groups. */
export function createManagerRowQueue({ firstRows = 8, chunkSize = 30, runtime = globalThis } = {}) {
    const perFrameLimit = Number.isFinite(chunkSize) && chunkSize > 0 ? Math.floor(chunkSize) : 30;
    const pending = new Map();
    const expansions = new Map();
    function cancelGroup(id) {
        pending.delete(id);
        expansions.get(id)?.reset();
        expansions.delete(id);
    }

    function expandGroup(id, books, body, context, renderRows) {
        cancelGroup(id);
        const live = () => body.isConnected && body.closest('.wbo-group')?.getAttribute('data-group-id') === id;
        if (!live()) return;
        const child = createManagerRowQueue({ firstRows, chunkSize, runtime });
        expansions.set(id, child);
        const first = child.partition(id, books, context);
        const html = renderRows(first, context);
        if (!live() || expansions.get(id) !== child) return;
        body.innerHTML = html;
        if (!child.has(id)) return;
        body.setAttribute('data-wbo-defer-group', id);
        body.classList.add('wbo-group-body-deferred');
        child.schedule(body.parentElement, renderRows, () => live() && expansions.get(id) === child);
    }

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
        for (const child of expansions.values()) child.reset();
        expansions.clear();
        remaining = firstRows;
    }

    function partition(id, books, context, enabled = true) {
        if (!enabled) return books;
        const count = Math.min(remaining, books.length);
        remaining -= count;
        if (count < books.length) pending.set(id, { books: books.slice(count), offset: 0, context });
        return books.slice(0, count);
    }

    function schedule(list, renderRows, valid = () => true) {
        if (!pending.size) return;
        const token = generation;
        const bodyCache = new Map();
        const collectBodies = () => {
            bodyCache.clear();
            for (const el of list.querySelectorAll('[data-wbo-defer-group]')) {
                const gid = el.getAttribute('data-wbo-defer-group');
                if (gid) bodyCache.set(gid, el);
            }
        };
        const queueNext = (fn) => {
            frame = runtime.requestAnimationFrame(() => {
                frame = null;
                if (token !== generation || !list.isConnected) return;
                if (typeof runtime.requestIdleCallback === 'function') idle = runtime.requestIdleCallback(fn, { timeout: 200 });
                else timer = runtime.setTimeout(fn, 0);
            });
        };
        const flush = () => {
            frame = idle = timer = null;
            if (token !== generation || !list.isConnected) return;
            if (bodyCache.size === 0) collectBodies();
            let budget = perFrameLimit;
            for (const [id, spec] of pending) {
                if (budget <= 0) break;
                let body = bodyCache.get(id);
                if (body && body.isConnected === false) {
                    bodyCache.delete(id);
                    body = null;
                }
                if (!body || !valid() || body.getAttribute('data-wbo-defer-group') !== id) {
                    pending.delete(id);
                    continue;
                }
                const batch = spec.books.slice(spec.offset, spec.offset + budget);
                if (batch.length > 0) {
                    const html = renderRows(batch, spec.context);
                    if (!valid() || body.isConnected === false || pending.get(id) !== spec) continue;
                    body.insertAdjacentHTML('beforeend', html);
                    spec.offset += batch.length;
                    budget -= batch.length;
                }
                if (spec.offset >= spec.books.length) {
                    pending.delete(id);
                    bodyCache.delete(id);
                    body.removeAttribute('data-wbo-defer-group');
                    body.classList.remove('wbo-group-body-deferred');
                }
            }
            if (pending.size > 0) queueNext(flush);
        };
        // WHY: rAF runs before paint; filling every row there defeated the first-screen budget.
        queueNext(flush);
    }

    return { reset, partition, schedule, cancelGroup, expandGroup, has: id => pending.has(id) || Boolean(expansions.get(id)?.has(id)) };
}
