/** Exact-option, reference-counted MutationObserver hub.
 * Direct attribute-only peers with identical options can share one physical
 * observer. Child-list and drawer watches keep distinct target ownership.
 * Subtree registrations share only the identical root: a moved/detached node
 * cannot reliably be attributed by inspecting its parent at delivery time.
 * No observer exists until an actual target is subscribed.
 */
const hubs = new WeakMap();
const fallbackDocument = {};
const flags = ['childList', 'subtree', 'attributes', 'characterData', 'attributeOldValue', 'characterDataOldValue'];

function normalizeOptions(input = {}) {
    const opts = {};
    for (const key of flags) if (input[key]) opts[key] = true;
    opts.subtree = Boolean(input.subtree);
    if (input.attributes === undefined && (input.attributeOldValue !== undefined || input.attributeFilter !== undefined)) opts.attributes = true;
    if (input.characterData === undefined && input.characterDataOldValue !== undefined) opts.characterData = true;
    if (input.attributeFilter !== undefined) opts.attributeFilter = [...new Set(Array.from(input.attributeFilter, String))].sort();
    if (!opts.attributes && (opts.attributeOldValue || opts.attributeFilter !== undefined)
        || !opts.characterData && opts.characterDataOldValue
        || !opts.attributes && !opts.characterData && !opts.childList) throw new TypeError('Invalid MutationObserver options');
    return opts;
}

function keyFor(options) {
    return JSON.stringify([...flags.map(key => Boolean(options[key])), options.attributeFilter ?? null]);
}

function matchesType(record, opts) {
    if (record.type === 'attributes') return opts.attributes
        && (!opts.attributeFilter || opts.attributeFilter.includes(record.attributeName));
    if (record.type === 'characterData') return opts.characterData;
    return record.type === 'childList' && opts.childList;
}

function getHub(doc) {
    let hub = hubs.get(doc);
    if (!hub) {
        hub = { direct: new Map(), anchored: new WeakMap() };
        hubs.set(doc, hub);
    }
    return hub;
}

function flush(entry) {
    if (!entry.pending.length) return;
    const records = entry.pending.splice(0).map(item => item.record);
    try {
        entry.callback.call(entry.facade, records, entry.facade);
    } catch (error) {
        // A broken consumer must never starve another consumer in the same pool.
        console.error('[WBO] shared observer callback failed', error);
    }
}

function enqueue(entry, target, record) {
    entry.pending.push({ target, record });
    if (entry.scheduled) return;
    entry.scheduled = true;
    queueMicrotask(() => {
        entry.scheduled = false;
        flush(entry);
    });
}

function route(pool, records) {
    const recipients = new Set();
    for (const supplied of records) {
        if (!supplied) continue;
        // Some lightweight host adapters provide the child-list shape rather
        // than a native MutationRecord. Attribute it only when unambiguous;
        // native records are passed through without transformation.
        const target = pool.root || supplied.target || (pool.targets.size === 1 ? pool.targets.keys().next().value : null);
        if (!target) continue;
        const type = supplied.type || ('addedNodes' in supplied || 'removedNodes' in supplied ? 'childList' : null);
        const record = supplied.target && supplied.type ? supplied : { ...supplied, target: supplied.target || target, type };
        if (!matchesType(record, pool.options)) continue;
        // Native delivery for a subtree pool is authoritative, even after detach.
        if (pool.root && !pool.options.subtree && record.target !== pool.root) continue;
        for (const entry of pool.targets.get(target) || []) {
            enqueue(entry, target, record);
            recipients.add(entry);
        }
    }
    return recipients;
}

function drain(pool) {
    route(pool, pool.observer.takeRecords?.() || []);
}

function createPool(registry, key, options, root) {
    const pool = { registry, key, options, root, targets: new Map(), observer: null };
    pool.observer = new MutationObserver(records => {
        const recipients = route(pool, records);
        // Normal native deliveries remain synchronous within the MO turn. A
        // takeRecords()/rebind drain instead schedules the other owners.
        for (const entry of recipients) flush(entry);
    });
    registry.set(key, pool);
    return pool;
}

function add(entry, target, options) {
    const doc = target.ownerDocument || entry.doc || (target.nodeType === 9 ? target : fallbackDocument);
    const hub = getHub(doc);
    let registry = hub.direct;
    // Child-list and drawer lifecycle registrations need exact rebind ownership:
    // a frequently replaced options host must not force other hosts to
    // disconnect. Direct attribute-only peers can share compatible pools.
    const pinnedTarget = options.subtree || options.childList || target.id === 'WorldInfo';
    if (pinnedTarget) {
        registry = hub.anchored.get(target);
        if (!registry) {
            registry = new Map();
            hub.anchored.set(target, registry);
        }
    }
    const key = keyFor(options);
    let pool = registry.get(key);
    if (!pool) pool = createPool(registry, key, options, pinnedTarget ? target : null);
    let owners = pool.targets.get(target);
    // A new subscription must not inherit mutations queued before its bind.
    drain(pool);
    if (!owners) {
        try {
            pool.observer.observe(target, options);
        } catch (error) {
            if (!pool.targets.size) {
                pool.observer.disconnect();
                registry.delete(key);
            }
            throw error;
        }
        owners = new Set();
        pool.targets.set(target, owners);
    }
    owners.add(entry);
    return pool;
}

function removeTargets(entry, targets, pool) {
    drain(pool);
    let changed = false;
    for (const target of targets) {
        const owners = pool.targets.get(target);
        owners?.delete(entry);
        if (owners?.size) continue;
        changed = pool.targets.delete(target) || changed;
    }
    if (!changed) return;
    // No native unobserve(): retain pending records for all other owners before
    // rebuilding only the exact registrations still in this physical pool.
    // Batch disconnects once per pool, rather than reobserving N times.
    pool.observer.disconnect();
    if (pool.targets.size === 0) {
        pool.registry.delete(pool.key);
    } else {
        for (const node of pool.targets.keys()) pool.observer.observe(node, pool.options);
    }
}

export function createSharedThemeObserver(callback, doc = globalThis.document) {
    const entry = { callback, doc, targets: new Map(), pending: [], scheduled: false, facade: null };
    const facade = {
        observe(target, options) {
            if (!target || typeof MutationObserver !== 'function') return;
            const normalized = normalizeOptions(options);
            const old = entry.targets.get(target);
            if (old?.key === keyFor(normalized)) return;
            const pool = add(entry, target, normalized);
            if (old) {
                removeTargets(entry, [target], old);
                // Do not deliver obsolete records on an options rebind, but
                // keep this subscriber's other registered targets untouched.
                entry.pending = entry.pending.filter(item => item.target !== target);
            }
            entry.targets.set(target, pool);
        },
        takeRecords() {
            for (const pool of new Set(entry.targets.values())) drain(pool);
            return entry.pending.splice(0).map(item => item.record);
        },
        disconnect() {
            const grouped = new Map();
            for (const [target, pool] of entry.targets) {
                if (!grouped.has(pool)) grouped.set(pool, []);
                grouped.get(pool).push(target);
            }
            for (const [pool, targets] of grouped) removeTargets(entry, targets, pool);
            entry.targets.clear();
            entry.pending.length = 0;
        },
    };
    entry.facade = facade;
    return facade;
}
