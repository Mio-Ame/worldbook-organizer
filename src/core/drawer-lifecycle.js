/** Shared, reference-counted WorldInfo drawer lifecycle. No optional-module imports. */
const hubs = new WeakMap();

function createHub(doc) {
    const callbacks = new Set();
    let drawer = null;
    let active = null;
    let nodeObserver, treeObserver;
    let frame = null;
    const isActive = node => Boolean(node && !node.hidden
        && !node.classList.contains('closedDrawer') && node.style?.display !== 'none');
    const notify = (value, force = false) => {
        if (!force && active === value) return;
        active = value;
        for (const cb of [...callbacks]) cb(value);
    };
    const refresh = () => {
        frame = null;
        if (!callbacks.size) return;
        const next = doc.getElementById('WorldInfo');
        const replaced = next !== drawer;
        const wasActive = active;
        if (replaced) {
            if (active) notify(false);
            nodeObserver?.disconnect();
            drawer = next;
            if (drawer) nodeObserver?.observe(drawer, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
        }
        notify(isActive(drawer), replaced && wasActive === false && !isActive(drawer));
    };
    const schedule = () => {
        if (frame !== null) return;
        if (typeof doc.defaultView?.requestAnimationFrame === 'function') {
            frame = doc.defaultView.requestAnimationFrame(refresh);
        } else refresh();
    };
    const start = () => {
        const MO = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
        if (typeof MO === 'function') {
            nodeObserver = new MO(() => {
                // Close owned overlays before the next paint. Reactivation and
                // structural replacement still use the coalesced frame refresh.
                if (active && !isActive(drawer)) notify(false);
                schedule();
            });
            // Observe only direct child lists along the drawer's ancestor path.
            const bindTree = () => {
                treeObserver.disconnect();
                const next = doc.getElementById('WorldInfo');
                for (let n = next?.parentElement || doc.body; n; n = n.parentElement) {
                    treeObserver.observe(n, { childList: true });
                }
            };
            treeObserver = new MO(records => {
                if (drawer && drawer.isConnected && !records.some(r => [...r.addedNodes].some(n =>
                    n.id === 'WorldInfo' || n.querySelector?.('#WorldInfo')))) return;
                bindTree();
                schedule();
            });
            bindTree();
        }
        refresh();
    };
    return {
        subscribe(cb) {
            const subscriber = value => cb(value);
            callbacks.add(subscriber);
            if (callbacks.size === 1) start();
            else subscriber(Boolean(active));
            let disposed = false;
            return () => {
                if (disposed) return;
                disposed = true;
                callbacks.delete(subscriber);
                if (callbacks.size) return;
                if (frame !== null) doc.defaultView?.cancelAnimationFrame?.(frame);
                frame = null;
                nodeObserver?.disconnect();
                treeObserver?.disconnect();
                nodeObserver = treeObserver = null;
                drawer = null;
                active = null;
                hubs.delete(doc);
            };
        },
    };
}

/** Immediately report the drawer's current state, then report active transitions. */
export function onWorldInfoDrawerActiveChange(cb, doc = globalThis.document) {
    if (typeof cb !== 'function') return () => {};
    if (!doc?.getElementById) { cb(false); return () => {}; }
    let hub = hubs.get(doc);
    if (!hub) { hub = createHub(doc); hubs.set(doc, hub); }
    return hub.subscribe(cb);
}
