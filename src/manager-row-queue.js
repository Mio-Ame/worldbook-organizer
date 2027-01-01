/** Bound the first paint by book rows rather than whole, arbitrarily large groups. */
export function createManagerRowQueue({ firstRows = 8, chunkSize = 30, runtime = globalThis } = {}) {
    const softLimit = 120;
    const perFrameLimit = Number.isFinite(chunkSize) && chunkSize > 0 ? Math.floor(chunkSize) : 30;
    const pending = new Map();
    const expansions = new Map();
    const disposals = new Map();
    function release(id) {
        const job = disposals.get(id);
        if (!job) return;
        disposals.delete(id);
        if (job.idle) runtime.cancelIdleCallback?.(job.handle);
        else runtime.cancelAnimationFrame?.(job.handle);
        // Drop the detached tree even if the scheduler already captured the callback.
        job.body = null;
    }

    function discardBody(id, body) {
        release(id);
        if (!body) return;
        body.hidden = true;
        body.remove();
        if (body.childElementCount <= 80) return;
        const job = { body, idle: typeof runtime.requestIdleCallback === 'function' };
        disposals.set(id, job);
        function enqueue() {
            job.handle = job.idle
                ? runtime.requestIdleCallback(drain, { timeout: 200 })
                : runtime.requestAnimationFrame(drain);
        }
        function drain() {
            if (disposals.get(id) !== job) return;
            for (let i = 0; i < perFrameLimit && job.body.lastChild; i++) {
                job.body.lastChild.remove();
            }
            if (job.body.lastChild) enqueue();
            else disposals.delete(id);
        }
        enqueue();
    }

    function cancelGroup(id) {
        release(id);
        pending.get(id)?.unwatch?.();
        pending.delete(id);
        expansions.get(id)?.reset();
        expansions.delete(id);
    }

    function expandGroup(id, books, body, context, renderRows, options) {
        cancelGroup(id);
        const parent = options?.parent || body.parentElement;
        const live = () => body.isConnected && body.closest('.wbo-group')?.getAttribute('data-group-id') === id;
        if (!parent?.isConnected || (body.isConnected ? !live() : parent.getAttribute('data-group-id') !== id)) return;
        const child = createManagerRowQueue({ firstRows, chunkSize, runtime });
        expansions.set(id, child);
        const first = child.partition(id, books, context);
        const html = renderRows(first, context, options?.snapshot?.());
        if (!parent.isConnected || expansions.get(id) !== child) return;
        body.innerHTML = html;
        if (child.has(id)) {
            body.setAttribute('data-wbo-defer-group', id);
            body.classList.add('wbo-group-body-deferred');
        }
        if (!body.isConnected) parent.appendChild(body);
        if (!live() || !child.has(id)) return;
        child.schedule(body.parentElement, renderRows, () => live() && expansions.get(id) === child, options);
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
        for (const id of disposals.keys()) release(id);
        for (const spec of pending.values()) spec.unwatch?.();
        pending.clear();
        for (const child of expansions.values()) child.reset();
        expansions.clear();
        remaining = firstRows;
    }

    function partition(id, books, context, enabled = true, keep = 0) {
        if (!enabled) return books;
        const count = Math.min(Math.max(remaining, keep), books.length);
        remaining = Math.max(0, remaining - count);
        if (count < books.length) pending.set(id, { books, offset: count, context });
        return books.slice(0, count);
    }

    function schedule(list, renderRows, valid = () => true, { scrollHost = list, complete = false, snapshot } = {}) {
        if (!pending.size) return;
        const token = generation;
        let collected = false;
        const queueNext = (fn) => {
            frame = runtime.requestAnimationFrame(() => {
                if (token !== generation || !list.isConnected) return;
                frame = null;
                if (typeof runtime.requestIdleCallback === 'function') idle = runtime.requestIdleCallback(fn, { timeout: 200 });
                else timer = runtime.setTimeout(fn, 0);
            });
        };
        function pause(id, spec, body) {
            // WHY: paused groups must not keep an idle loop alive or block later groups.
            let check = null;
            function onScroll() {
                if (check !== null) return;
                check = runtime.requestAnimationFrame(() => {
                    check = null;
                    if (token !== generation || pending.get(id) !== spec || !valid() || !body.isConnected) return;
                    const bottom = body.getBoundingClientRect().bottom;
                    const view = scrollHost.getBoundingClientRect();
                    if (bottom > view.bottom + 400 || bottom < view.top - 400) return;
                    spec.unwatch();
                    spec.resume = true;
                    if (frame === null && idle === null && timer === null) queueNext(flush);
                });
            }
            spec.unwatch = () => {
                scrollHost.removeEventListener('scroll', onScroll);
                if (check !== null) runtime.cancelAnimationFrame?.(check);
                spec.unwatch = null;
            };
            scrollHost.addEventListener('scroll', onScroll, { passive: true });
        }

        const flush = () => {
            if (token !== generation) return;
            frame = idle = timer = null;
            if (!list.isConnected) return;
            if (!collected) {
                for (const body of list.querySelectorAll('[data-wbo-defer-group]')) {
                    const spec = pending.get(body.getAttribute('data-wbo-defer-group'));
                    if (spec) spec.body = body;
                }
                collected = true;
            }
            const frameSnapshot = snapshot?.();
            let budget = perFrameLimit;
            for (const [id, spec] of pending) {
                if (budget <= 0) break;
                if (spec.unwatch) continue;
                const body = spec.body;
                if (!body || body.isConnected === false || !valid() || body.getAttribute('data-wbo-defer-group') !== id) {
                    pending.delete(id);
                    continue;
                }
                const limit = complete || spec.resume ? Infinity : softLimit;
                const batch = spec.books.slice(spec.offset, Math.min(limit, spec.offset + budget));
                if (batch.length > 0) {
                    const html = renderRows(batch, spec.context, frameSnapshot);
                    if (!valid() || body.isConnected === false || pending.get(id) !== spec) continue;
                    body.insertAdjacentHTML('beforeend', html);
                    spec.offset += batch.length;
                    budget -= batch.length;
                }
                if (spec.offset >= spec.books.length) {
                    pending.delete(id);
                    body.removeAttribute('data-wbo-defer-group');
                    body.classList.remove('wbo-group-body-deferred');
                } else if (spec.offset >= limit) {
                    pause(id, spec, body);
                }
            }
            if ([...pending.values()].some(spec => !spec.unwatch)) queueNext(flush);
        };
        // WHY: rAF runs before paint; filling every row there defeated the first-screen budget.
        queueNext(flush);
    }

    return { reset, partition, schedule, cancelGroup, discardBody, expandGroup, has: id => pending.has(id) || Boolean(expansions.get(id)?.has(id)) };
}
