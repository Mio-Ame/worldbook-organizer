/** Shared frame-paced render queue. No timers, observers or DOM work before enqueue. */
export function createWorldbookListQueue({ batchSize = 48, runtime = globalThis, onIdle = () => {} } = {}) {
    const budget = Math.max(1, Math.floor(Number(batchSize) || 48));
    const jobs = new Map();
    let frame = null;
    let generation = 0;
    function stopFrame() {
        if (frame != null) {
            if (runtime.cancelAnimationFrame) runtime.cancelAnimationFrame(frame);
            else runtime.clearTimeout?.(frame);
        }
        frame = null;
    }
    function cancel(key) {
        const job = jobs.get(key);
        job?.signal?.removeEventListener('abort', job.abort);
        jobs.delete(key);
        if (!jobs.size) { stopFrame(); generation++; onIdle(); }
    }
    function cancelAll() {
        for (const key of [...jobs.keys()]) cancel(key);
    }
    function schedule() {
        if (frame != null || !jobs.size) return;
        const gen = generation;
        const run = () => {
            if (gen !== generation) return;
            frame = null;
            flush();
        };
        // Some test/host adapters invoke RAF synchronously. Don't leave a stale frame id.
        frame = -1;
        const id = runtime.requestAnimationFrame ? runtime.requestAnimationFrame(run) : runtime.setTimeout(run, 0);
        if (frame === -1) frame = id;
    }
    function flush() {
        let left = budget;
        // Round-robin sections, with one bounded global frame budget.
        while (left > 0 && jobs.size) for (const [key, job] of [...jobs]) {
            if (jobs.get(key) !== job) continue;
            if (job.signal?.aborted || !job.isActive()) { cancel(key); continue; }
            if (left <= 0) break;
            const end = Math.min(job.items.length, job.offset + Math.min(24, left));
            const values = job.items.slice(job.offset, end);
            job.offset = end;
            left -= values.length;
            job.append(values);
            if (jobs.get(key) !== job) continue;
            if (job.offset >= job.items.length) { cancel(key); job.onComplete?.(); }
            else { jobs.delete(key); jobs.set(key, job); }
        }
        schedule();
    }
    function enqueue(key, items, { append, isActive = () => true, signal, onComplete } = {}) {
        cancel(key);
        if (signal?.aborted || !isActive()) return;
        const list = Array.from(items || []);
        if (!list.length) { onComplete?.(); return; }
        const job = { items: list, append, isActive, signal, onComplete, offset: 0, abort: () => cancel(key) };
        jobs.set(key, job);
        signal?.addEventListener('abort', job.abort, { once: true });
        schedule();
    }
    return { enqueue, cancel, cancelAll, get pending() { return jobs.size; } };
}

/** A retained modal body can be hidden/cleared while RAF is suspended. Watch only
 * while jobs are live; disconnect immediately when the queue drains or closes. */
export function createModalFoldQueue({ batchSize = 48, runtime = globalThis } = {}) {
    let observer = null, watched = null;
    const stopWatching = () => { observer?.disconnect(); observer = null; watched = null; };
    const queue = createWorldbookListQueue({ batchSize, runtime, onIdle: stopWatching });
    return {
        ...queue,
        get pending() { return queue.pending; },
        watch(body, root) {
            if (!queue.pending || !body || !root || typeof runtime.MutationObserver !== 'function' || watched === body) return;
            stopWatching();
            watched = body;
            observer = new runtime.MutationObserver(() => {
                if (!body.isConnected || root.hidden || !body.querySelector('[data-weg-group-card]')) queue.cancelAll();
            });
            observer.observe(root, { attributes: true, attributeFilter: ['hidden'] });
            observer.observe(body, { childList: true });
        },
    };
}

/** Small group-selector/list base for W3. Host owns book identities and row rendering;
 * we own selection, generation, bounded DOM mounts and disposal. */
export function mountWorldbookPickerList({ pills, list, groups = [], activeGroupId = 'all',
    renderItem, onGroupChange = () => {}, firstBatch = 24, batchSize = 48, signal, runtime = globalThis,
} = {}) {
    const doc = list?.ownerDocument || pills?.ownerDocument;
    if (!doc || !pills || !list || typeof renderItem !== 'function') throw new TypeError('picker requires pills, list and renderItem');
    const queue = createWorldbookListQueue({ batchSize, runtime });
    let source = groups, active = activeGroupId, disposed = false;
    function setGroups(nextGroups, preferred = active) {
        if (disposed) return;
        source = Array.from(nextGroups || []);
        active = source.some(group => String(group.id) === String(preferred)) ? String(preferred) : String(source[0]?.id ?? '');
        pills.setAttribute('role', 'tablist');
        const fragment = doc.createDocumentFragment();
        for (const group of source) {
            const button = doc.createElement('button');
            button.type = 'button';
            button.className = 'wbo-mp-pill';
            button.dataset.wboPickerGroup = String(group.id);
            button.textContent = String(group.label ?? group.name ?? '');
            button.setAttribute('role','tab');
            fragment.appendChild(button);
        }
        pills.replaceChildren(fragment);
        selectGroup(active, { notify: false });
    }
    function selectGroup(id, { notify = true } = {}) {
        if (disposed || signal?.aborted) return false;
        const group = source.find(item => String(item.id) === String(id));
        if (!group) { queue.cancelAll(); list.replaceChildren(); return false; }
        active = String(id);
        queue.cancelAll();
        for (const button of pills.querySelectorAll('[data-wbo-picker-group]')) {
            const selected = button.dataset.wboPickerGroup === active;
            button.classList.toggle('is-active', selected);
            button.setAttribute('aria-selected', String(selected));
        }
        list.replaceChildren();
        list.scrollTop = 0;
        const items = Array.from(group.items || []);
        const append = rows => {
            const fragment = doc.createDocumentFragment();
            for (const item of rows) {
                const node = renderItem(item, group);
                if (node) fragment.appendChild(node);
            }
            list.appendChild(fragment);
        };
        const initial = Math.min(Math.max(0, Math.floor(Number(firstBatch) || 0)), items.length);
        append(items.slice(0, initial));
        queue.enqueue('picker', items.slice(initial), { append, signal, isActive: () => !disposed && list.isConnected !== false });
        if (notify) onGroupChange(active, group);
        return true;
    }
    const click = event => {
        const button = event.target?.closest?.('[data-wbo-picker-group]');
        if (button && pills.contains(button) && button.dataset.wboPickerGroup !== active) selectGroup(button.dataset.wboPickerGroup);
    };
    function dispose() {
        if (disposed) return;
        disposed = true;
        queue.cancelAll();
        pills.removeEventListener('click', click);
        signal?.removeEventListener('abort', dispose);
        pills.replaceChildren();
        list.replaceChildren();
        source = [];
    }
    if (signal?.aborted) dispose();
    else {
        pills.addEventListener('click', click);
        signal?.addEventListener('abort', dispose, { once: true });
        setGroups(source, active);
    }
    return { setGroups, selectGroup, dispose, get activeGroupId() { return active; } };
}

/** Debounce only view-state fields; merge onto the latest configuration at write time. */
export function createDeferredGroupFoldStore({ readSettings, readConfig, writeConfig, getOwner,
    ungroupedId, onError = () => {}, delay = 100, runtime = globalThis }) {
    const records = new Map();
    let timer = null;
    const merge = (config, changes) => {
        if (!changes) return config;
        for (const group of config.groups || []) if (changes.has(group.id)) group.collapsed = changes.get(group.id);
        if (changes.has(ungroupedId)) config.ungroupedCollapsed = changes.get(ungroupedId);
        return config;
    };
    const read = (settings, book) => {
        const record = records.get(book);
        return merge(readConfig(settings, book), record && record.owner === getOwner() ? record.changes : null);
    };
    function flush() {
        if (timer != null) runtime.clearTimeout(timer);
        timer = null;
        const batch = [...records];
        records.clear();
        for (const [book, { changes, owner }] of batch) {
            if (getOwner() !== owner) continue;
            try {
                const settings = readSettings();
                writeConfig(settings, book, merge(readConfig(settings, book), changes));
            } catch (error) { onError(error); }
        }
    }
    function enqueue(book, entries) {
        if (!book || !entries.length) return;
        const owner = getOwner();
        let record = records.get(book);
        if (!record || record.owner !== owner) records.set(book, record = { changes: new Map(), owner });
        for (const [id, collapsed] of entries) record.changes.set(id, collapsed);
        if (timer != null) runtime.clearTimeout(timer);
        timer = runtime.setTimeout(flush, delay);
    }
    return { read, enqueue, flush };
}

export function createListAnchor({ rowAttribute, headerAttribute, escapeId }) {
    const selector = `[${rowAttribute}], [${headerAttribute}]`;
    function capture(body, preferredHeading = null) {
        if (!body) return null;
        const box = body.getBoundingClientRect();
        let anchor = preferredHeading;
        if (!anchor) {
            const hit = body.ownerDocument?.elementFromPoint?.(box.left + Math.min(12, box.width / 2), box.top + 2);
            anchor = hit?.closest?.(selector);
            if (!anchor || !body.contains(anchor)) {
                anchor = [...body.querySelectorAll(`[${headerAttribute}]`)].find(el => el.getBoundingClientRect().bottom > box.top);
            }
        }
        if (!anchor) return null;
        const attr = anchor.hasAttribute(rowAttribute) ? rowAttribute : headerAttribute;
        return { attr, id: anchor.getAttribute(attr), offset: anchor.getBoundingClientRect().top - box.top };
    }
    function restore(body, anchor) {
        if (!body || !anchor) return;
        const node = body.querySelector(`[${anchor.attr}="${escapeId(anchor.id)}"]`);
        if (!node || !node.getClientRects?.().length) return;
        const displacement = node.getBoundingClientRect().top - body.getBoundingClientRect().top - anchor.offset;
        if (displacement) body.scrollTop += displacement;
    }
    return { capture, restore };
}

/** Remove clean rows while keeping caller-marked dirty/saving DOM nodes. */
export function discardGroupedListRows(list, { rowAttribute, retain, release }) {
    if (!list) return 0;
    list.hidden = true;
    let kept = 0;
    for (const item of [...list.querySelectorAll(`[${rowAttribute}]`)]) {
        const uid = item.getAttribute(rowAttribute);
        if (retain(uid, item)) { kept++; continue; }
        release(uid, item);
        item.remove();
    }
    if (!kept) list.remove();
    return kept;
}

/** Bounded re-expansion preserving retained row identity and list order. */
export function mountGroupedListRows({ key, queue, list, rowAttribute, source, requested = source,
    renderRow, getId = entry => String(entry.uid), firstBatch = 24, isActive, beforeBatch = () => null,
    afterBatch = () => {}, onComplete,
}) {
    const doc = list.ownerDocument;
    const existing = new Map([...list.querySelectorAll(`[${rowAttribute}]`)].map(el => [el.getAttribute(rowAttribute), el]));
    const indexes = new Map(source.map((entry, index) => [getId(entry), index]));
    const retained = [...existing].map(([uid, node]) => ({ node, index: indexes.get(uid) ?? Infinity })).sort((a,b)=>a.index-b.index);
    const remaining = requested.filter(entry => !existing.has(getId(entry)));
    let count = existing.size;
    function append(rows) {
        const anchor = beforeBatch();
        let fragment = doc.createDocumentFragment();
        let before = null;
        const flush = () => {
            if (fragment.childNodes.length) list.insertBefore(fragment, before);
            fragment = doc.createDocumentFragment();
        };
        for (const entry of rows) {
            const index = indexes.get(getId(entry));
            const next = retained.find(item => item.index > index)?.node || null;
            if (next !== before) { flush(); before = next; }
            const template = doc.createElement('template');
            template.innerHTML = renderRow(entry);
            fragment.appendChild(template.content);
            count++;
        }
        flush();
        afterBatch(count, anchor);
    }
    const initial = Math.min(firstBatch, remaining.length);
    if (initial) append(remaining.slice(0, initial));
    queue.enqueue(key, remaining.slice(initial), { append, isActive, onComplete });
    return count;
}

/** Entry-group adapter on the shared fold queue. Caller supplies live settings/editor state. */
export function createEntryGroupFoldRenderer({ panel, getSections, getDatabaseDisplay, step, foldQueue,
    openEditors, mountedEditorEls, renderEntryItemHtml, restoreMountedEditors, captureFoldAnchor, restoreFoldAnchor,
}) {
    function updateFoldLoadMore(body) {
        if (!body) return;
        const shown = getDatabaseDisplay().shown + getSections().reduce((n, sec) => n + (sec.effectiveCollapsed ? 0 : sec.mountedCount || 0), 0);
        const total = getDatabaseDisplay().total + getSections().reduce((n, sec) => n + (sec.effectiveCollapsed ? 0 : sec.visibleEntries.length), 0);
        const hidden = Math.max(0, total - shown);
        let bar = body.querySelector('#weg-load-more-bar');
        if (!hidden) { bar?.remove(); return; }
        if (!bar) {
            bar = body.ownerDocument.createElement('div');
            bar.id = 'weg-load-more-bar';
            bar.className = 'weg-load-more-bar';
            bar.innerHTML = '<span class="weg-load-more-info"></span><div class="weg-load-more-actions"><button type="button" class="weg-btn weg-btn-subtle" id="weg-btn-load-more-60"></button><button type="button" class="weg-btn weg-btn-subtle" id="weg-btn-load-all"></button></div>';
            body.appendChild(bar);
        }
        bar.querySelector('.weg-load-more-info').textContent = `已显示 ${shown} / ${total} 条（还有 ${hidden} 条未展开）`;
        bar.querySelector('#weg-btn-load-more-60').textContent = `继续加载 ${Math.min(step, hidden)} 条`;
        const all = bar.querySelector('#weg-btn-load-all');
        all.hidden = hidden <= step;
        all.textContent = `展开全部（剩余 ${hidden} 条）`;
    }

    function discardFoldBody(card, section) {
        foldQueue.cancel(section.id);
        const list = card.querySelector('.weg-entry-list');
        let dirty = false;
        discardGroupedListRows(list, {
            rowAttribute: 'data-weg-entry-item',
            retain(uid) {
                const state = openEditors.get(uid);
                state?.syncDraftFromDom?.();
                dirty ||= Boolean(state?.dirty);
                return state?.dirty || state?.saving || state?.externalDeleted;
            },
            release(uid) {
                const state = openEditors.get(uid);
                if (state) state.loadSeq = -1;
                state?.stats?.dispose();
                openEditors.delete(uid);
                mountedEditorEls.delete(uid);
            },
        });
        card.querySelector('.weg-group-empty')?.remove();
        section.mountedCount = 0;
        if (dirty && !card.querySelector('.weg-badge-dirty')) {
            const badge = card.ownerDocument.createElement('span');
            badge.className = 'weg-badge weg-badge-dirty';
            badge.textContent = '未保存';
            badge.title = '该折叠分组内存在未保存的内联编辑草稿';
            card.querySelector('.weg-group-header-main')?.appendChild(badge);
        }
    }

    function expandFoldBody(card, section, bookCfg, requestedEntries, immediate = 24) {
        foldQueue.cancel(section.id);
        card.querySelector('.weg-badge-dirty')?.remove();
        let list = card.querySelector('.weg-entry-list');
        if (!section.visibleEntries.length) {
            if (!card.querySelector('.weg-group-empty')) {
                const empty = card.ownerDocument.createElement('div');
                empty.className = 'weg-group-empty';
                empty.textContent = '暂无条目，可通过「批量」或条目菜单移入';
                card.appendChild(empty);
            }
            section.mountedCount = 0;
            return;
        }
        if (!list) {
            list = card.ownerDocument.createElement('div');
            list.className = 'weg-entry-list';
            card.appendChild(list);
        }
        list.hidden = false;
        const book = panel.currentBook;
        const generation = panel.bookLoadGeneration;
        const body = card.closest('#weg-body');
        const pinned = new Set(bookCfg.pinnedEntryUids || []);
        section.mountedCount = mountGroupedListRows({
            key: section.id, queue: foldQueue, list, rowAttribute: 'data-weg-entry-item',
            source: section.visibleEntries, requested: requestedEntries || section.visibleEntries, firstBatch: immediate,
            renderRow: entry => renderEntryItemHtml(entry, pinned.has(entry.uid)),
            beforeBatch: () => captureFoldAnchor(body),
            afterBatch(count, anchor) {
                section.mountedCount = count;
                restoreMountedEditors(list, true);
                restoreFoldAnchor(body, anchor);
                updateFoldLoadMore(body);
            },
            isActive: () => panel.isOpen && panel.currentBook === book && panel.bookLoadGeneration === generation
                && list.isConnected && card.contains(list) && !section.effectiveCollapsed,
        });
        foldQueue.watch?.(body, card.closest('.weg-modal-backdrop'));
    }

    return { updateFoldLoadMore, discardFoldBody, expandFoldBody };
}

/** Compatibility layer for existing grouped pickers with custom section markup.
 * All tails share the common frame budget; one reset invalidates every section.
 * Keep HTML generation in the consumer so controls, IDs and selection stay intact.
 */
export function createWorldbookHTMLListRenderer({ firstBatch = 40, batchSize = 60, runtime = globalThis } = {}) {
    const queue = createWorldbookListQueue({ batchSize, runtime });
    const initial = Math.max(0, Math.floor(Number(firstBatch) || 0));
    let available = initial, generation = 0, tails = [];
    function cancel() { generation++; queue.cancelAll(); tails = []; available = initial; }
    function chunkHtml(items, renderItem) {
        const rows = Array.isArray(items) ? items : [];
        const count = Math.min(available, rows.length);
        available -= count;
        let html = '';
        for (let i = 0; i < count; i++) html += renderItem(rows[i], i);
        if (count < rows.length) {
            const index = tails.push({ rows: rows.slice(count), offset: count, renderItem }) - 1;
            html += `<template data-wbo-chunk-tail="${index}"></template>`;
        }
        return html;
    }
    function mount(container, { isActive = () => true, onBatch, onComplete } = {}) {
        queue.cancelAll();
        const gen = generation;
        const jobs = tails;
        tails = [];
        if (!container || !jobs.length) { if (container) onComplete?.(); return; }
        const markers = [...container.querySelectorAll('template[data-wbo-chunk-tail]')];
        const valid = markers.map(marker => ({ marker, job: jobs[Number(marker.getAttribute('data-wbo-chunk-tail'))] })).filter(item => item.job);
        let remaining = valid.length;
        if (!remaining) { onComplete?.(); return; }
        const active = () => gen === generation && container.isConnected !== false && isActive();
        for (const {marker,job} of valid) {
            let offset = job.offset;
            queue.enqueue(marker, job.rows, {
                isActive: () => active() && marker.isConnected !== false,
                append(rows) {
                    if (!active()) return;
                    const html = rows.map(item => job.renderItem(item, offset++)).join('');
                    if (html) {
                        if (typeof marker.insertAdjacentHTML === 'function') marker.insertAdjacentHTML('beforebegin', html);
                        else if (marker.parentElement) {
                            const holder = (marker.ownerDocument || runtime.document || globalThis.document).createElement('div');
                            holder.innerHTML = html;
                            for (const row of [...holder.children]) marker.parentElement.insertBefore(row, marker);
                        }
                    }
                    onBatch?.(rows.length);
                },
                onComplete() {
                    marker.remove();
                    if (--remaining === 0 && active()) onComplete?.();
                },
            });
        }
    }
    return { reset: cancel, cancel, chunkHtml, mount, get pending() { return tails.length > 0 || queue.pending > 0; } };
}
