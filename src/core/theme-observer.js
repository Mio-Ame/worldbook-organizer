/** One observer per document, covering all live local surfaces and the head.
 * Logical subscriptions can overlap without multiplying head observation.
 * Each listener receives only its own targets; their existing frame coalescers
 * handle rendering. Last unsubscribe cancels the physical observer. */
const hubs = new WeakMap();
function contains(target, node) {
    if (target === node) return true;
    if (typeof target?.contains === 'function') return target.contains(node);
    for (let p = node?.parentNode || node?.parentElement; p; p = p.parentNode || p.parentElement) if (p === target) return true;
    return false;
}
function mergedOptions(list) {
    const result = {};
    for (const key of ['childList','subtree','attributes','characterData','attributeOldValue','characterDataOldValue'])
        if (list.some(item => item[key])) result[key] = true;
    const attrs = list.filter(item => item.attributes);
    if (attrs.length && attrs.every(item => Array.isArray(item.attributeFilter))) result.attributeFilter = [...new Set(attrs.flatMap(item => item.attributeFilter))];
    return result;
}
function matching(record, targets) {
    if (!record?.target) return false;
    for (const [target, options] of targets) {
        if (target !== record.target && !(options.subtree && contains(target, record.target))) continue;
        if (record.type === 'attributes' && options.attributes && (!options.attributeFilter || !record.attributeName || options.attributeFilter.includes(record.attributeName))) return true;
        if (record.type === 'childList' && options.childList) return true;
        if (record.type === 'characterData' && options.characterData) return true;
    }
    return false;
}
export function createSharedThemeObserver(callback, doc = globalThis.document) {
    if (!doc || typeof MutationObserver !== 'function') return { observe() {}, disconnect() {}, takeRecords() { return []; } };
    let hub = hubs.get(doc);
    if (!hub) {
        const subscriptions = new Set();
        const dispatch = records => {
            for (const entry of [...subscriptions]) {
                if (!subscriptions.has(entry)) continue;
                const own = records.filter(record => matching(record, entry.targets));
                if (own.length) entry.callback(own);
            }
        };
        const observer = new MutationObserver(dispatch);
        hub = { observer, subscriptions, dispatch };
        hubs.set(doc, hub);
    }
    const entry = { callback, targets: new Map() };
    hub.subscriptions.add(entry);
    // Aggregate all requests for a target; observing it with the last
    // subscriber's options would silently erase another subscriber's flags.
    function refreshTarget(target) {
        const list = [...hub.subscriptions].map(s => s.targets.get(target)).filter(Boolean);
        if (list.length) hub.observer.observe(target, mergedOptions(list));
    }
    return {
        observe(target, options) {
            if (!target || !hub.subscriptions.has(entry)) return;
            entry.targets.set(target, options);
            refreshTarget(target);
        },
        takeRecords() {
            const records = hub.observer.takeRecords?.() || [];
            // Other owners' queued records must not disappear when one drains.
            const own = records.filter(record => matching(record, entry.targets));
            for (const sub of hub.subscriptions) {
                if (sub === entry) continue;
                const others = records.filter(record => matching(record, sub.targets));
                if (others.length) sub.callback(others);
            }
            return own;
        },
        disconnect() {
            if (!hub.subscriptions.has(entry)) return;
            const pending = hub.observer.takeRecords?.() || [];
            hub.subscriptions.delete(entry);
            entry.targets.clear();
            hub.observer.disconnect();
            if (!hub.subscriptions.size) { hubs.delete(doc); return; }
            const targets = new Set([...hub.subscriptions].flatMap(sub => [...sub.targets.keys()]));
            for (const target of targets) refreshTarget(target);
            if (pending.length) hub.dispatch(pending);
        },
    };
}
