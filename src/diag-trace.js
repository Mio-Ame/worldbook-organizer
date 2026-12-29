/**
 * Lightweight, strictly anonymous runtime diagnostics for R11 Wave 1:
 *  - 2a: In-plugin fold/expand gesture & state-chain trace (manager / entry-groups / stitch)
 *  - 2b: Native entry-groups book-switch staged timing trace
 *
 * Privacy & lifecycle guarantees:
 *  - NEVER stores worldbook names, group names, entry content, or any user text.
 *  - Zero allocation and zero work when diagnostics are disabled.
 *  - Bounded ring buffers (24 records each); all listeners/timers/rAFs are cleaned up on dispose/clear.
 */

const MAX_FOLD_TRACES = 24;
const MAX_SWITCH_TRACES = 24;

let _enabledPredicate = null;
let _foldSeq = 0;
let _switchSeq = 0;
const _foldTraces = [];
const _switchTraces = [];
/** @type {Map<string, { record: Record<string, any>, targetEl: Element | null, readDomState: Function | null }>} */
const _pendingByPanel = new Map();
const _pendingTimers = new Set();
const _pendingRafs = new Set();
let _activeSwitch = null;

function nowMs() {
    try {
        if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
            return Math.round(performance.now() * 10) / 10;
        }
    } catch { /* ignore */ }
    return Date.now();
}

function scheduleTimer(fn, ms) {
    const id = setTimeout(() => {
        _pendingTimers.delete(id);
        fn();
    }, ms);
    _pendingTimers.add(id);
    return id;
}

function scheduleRaf(fn) {
    if (typeof globalThis.requestAnimationFrame === 'function') {
        const id = globalThis.requestAnimationFrame(() => {
            _pendingRafs.delete(id);
            fn();
        });
        _pendingRafs.add(id);
        return id;
    }
    return scheduleTimer(fn, 16);
}

export function registerDiagTraceEnabledHook(predicate) {
    _enabledPredicate = typeof predicate === 'function' ? predicate : null;
}

export function isDiagTraceEnabled() {
    try {
        if (globalThis.__WBO_DIAG_CAPTURE__ === true) return true;
        if (_enabledPredicate && _enabledPredicate()) return true;
    } catch { /* ignore */ }
    return false;
}

function pushBounded(list, item, cap) {
    list.push(item);
    if (list.length > cap) list.shift();
}

function normalizeDomState(raw, targetEl) {
    if (typeof raw === 'string') {
        const v = raw.trim();
        if (v === 'expanded') return { collapsed: false, expanded: true, bodyMounted: null, connected: targetEl instanceof Element ? targetEl.isConnected : true };
        if (v === 'collapsed') return { collapsed: true, expanded: false, bodyMounted: null, connected: targetEl instanceof Element ? targetEl.isConnected : true };
        if (v === 'detached') return { collapsed: null, expanded: null, bodyMounted: false, connected: false };
        return null;
    }
    if (!raw || typeof raw !== 'object') return null;
    return {
        collapsed: raw.collapsed == null ? null : Boolean(raw.collapsed),
        expanded: raw.expanded == null ? null : Boolean(raw.expanded),
        bodyMounted: raw.bodyMounted == null ? null : Boolean(raw.bodyMounted),
        connected: raw.connected == null ? (targetEl instanceof Element ? targetEl.isConnected : null) : Boolean(raw.connected),
    };
}

function safeDomState(readDomState, targetEl) {
    try {
        const raw = typeof readDomState === 'function' ? readDomState(targetEl) : null;
        return normalizeDomState(raw, targetEl);
    } catch {
        return null;
    }
}

function sameDomState(a, b) {
    if (!a || !b) return false;
    return a.collapsed === b.collapsed && a.expanded === b.expanded && a.bodyMounted === b.bodyMounted;
}

function findScrollParent(el) {
    let cur = el instanceof Element ? el.parentElement : null;
    while (cur) {
        if (cur.scrollHeight > cur.clientHeight + 1) return cur;
        cur = cur.parentElement;
    }
    return null;
}

function isDragActive(el) {
    try {
        const root = el?.closest?.('.wbo-modal, .weg-modal');
        if (!root) return false;
        return Boolean(
            root.querySelector?.('.is-dragging, .wbo-dragging, .wbo-touch-dragging, .weg-dragging')
            || document.body?.classList?.contains('wbo-touch-dragging'),
        );
    } catch {
        return false;
    }
}

function classifyOutcome(record) {
    if (!record.clickObserved) return 'missing-click';
    if (String(record.branch || '').startsWith('short-circuit:')) return 'short-circuit';
    if (record.branch === 'applied' || String(record.branch || '').startsWith('applied:')) {
        if (record.stateBefore && record.stateAfterSync && record.stateNextFrame
            && !sameDomState(record.stateBefore, record.stateAfterSync)
            && sameDomState(record.stateBefore, record.stateNextFrame)) {
            return 'overwritten-by-rerender';
        }
        return 'applied';
    }
    return record.branch || 'unknown';
}

/**
 * Attach anonymous gesture listener for fold/expand targets on a panel root.
 * Cleans up all listeners when `signal` aborts or returned `dispose()` is invoked.
 */
export function attachFoldGestureTrace(container, { panel, matchTarget, readDomState, signal = null } = {}) {
    if (!container || typeof container.addEventListener !== 'function') return () => {};
    const ac = new AbortController();
    const onExternalAbort = () => ac.abort();
    if (signal) {
        if (signal.aborted) {
            ac.abort();
            return () => {};
        }
        signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    let activePointerId = null;
    let activeRec = null;
    let activeTargetEl = null;
    let activeScroller = null;
    let downScrollTop = 0;

    const onPointerDown = (ev) => {
        if (!isDiagTraceEnabled()) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        const matched = typeof matchTarget === 'function' ? matchTarget(target) : null;
        if (!matched) return;
        const targetEl = matched.el instanceof Element ? matched.el : target;
        const scroller = findScrollParent(targetEl);
        activeScroller = scroller;
        downScrollTop = scroller ? Math.round(scroller.scrollTop || 0) : 0;
        activePointerId = ev.pointerId ?? 0;
        activeTargetEl = targetEl;
        const rec = {
            seq: ++_foldSeq,
            panel: String(panel || 'unknown'),
            kind: String(matched.kind || 'unknown'),
            side: matched.side ? String(matched.side) : null,
            pointerType: String(ev.pointerType || 'unknown'),
            tDown: nowMs(),
            tUp: null,
            tClick: null,
            downX: Math.round(Number(ev.clientX) || 0),
            downY: Math.round(Number(ev.clientY) || 0),
            movedPx: 0,
            scrolled: false,
            longPressDrag: false,
            upHitSelf: null,
            clickObserved: false,
            branch: 'pending',
            cacheHit: null,
            slotConnected: null,
            loadSeq: null,
            dirtyConfirm: null,
            stateBefore: safeDomState(readDomState, targetEl),
            stateAfterSync: null,
            stateNextFrame: null,
            outcome: 'pending',
        };
        activeRec = rec;
        pushBounded(_foldTraces, rec, MAX_FOLD_TRACES);
        _pendingByPanel.set(rec.panel, { record: rec, targetEl, readDomState });
    };

    const onPointerMove = (ev) => {
        if (!activeRec || (ev.pointerId ?? 0) !== activePointerId) return;
        const dx = (Number(ev.clientX) || 0) - activeRec.downX;
        const dy = (Number(ev.clientY) || 0) - activeRec.downY;
        const dist = Math.round(Math.hypot(dx, dy));
        if (dist > activeRec.movedPx) activeRec.movedPx = dist;
        if (activeScroller && Math.abs(Math.round(activeScroller.scrollTop || 0) - downScrollTop) > 2) {
            activeRec.scrolled = true;
        }
        if (isDragActive(activeTargetEl)) activeRec.longPressDrag = true;
    };

    const onPointerFinish = (ev) => {
        if (!activeRec || (ev.pointerId ?? 0) !== activePointerId) return;
        const rec = activeRec;
        const targetEl = activeTargetEl;
        rec.tUp = nowMs();
        const dx = (Number(ev.clientX) || 0) - rec.downX;
        const dy = (Number(ev.clientY) || 0) - rec.downY;
        const dist = Math.round(Math.hypot(dx, dy));
        if (dist > rec.movedPx) rec.movedPx = dist;
        if (activeScroller && Math.abs(Math.round(activeScroller.scrollTop || 0) - downScrollTop) > 2) {
            rec.scrolled = true;
        }
        if (ev.type === 'pointercancel' || isDragActive(targetEl)) {
            rec.longPressDrag = rec.longPressDrag || isDragActive(targetEl);
        }
        try {
            if (typeof document?.elementFromPoint === 'function' && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
                const hit = document.elementFromPoint(ev.clientX, ev.clientY);
                rec.upHitSelf = Boolean(hit && targetEl && (hit === targetEl || targetEl.contains(hit)));
            }
        } catch { rec.upHitSelf = null; }
        activeRec = null;
        activePointerId = null;
        activeTargetEl = null;
        activeScroller = null;

        scheduleTimer(() => {
            if (!rec.clickObserved && rec.branch === 'pending') {
                rec.branch = 'missing-click';
                rec.stateNextFrame = safeDomState(readDomState, targetEl);
                rec.outcome = classifyOutcome(rec);
            }
        }, 120);
    };

    const opts = { capture: true, passive: true, signal: ac.signal };
    container.addEventListener('pointerdown', onPointerDown, opts);
    container.addEventListener('pointermove', onPointerMove, opts);
    container.addEventListener('pointerup', onPointerFinish, opts);
    container.addEventListener('pointercancel', onPointerFinish, opts);

    return () => {
        if (signal) signal.removeEventListener('abort', onExternalAbort);
        ac.abort();
        if (_pendingByPanel.get(String(panel || 'unknown'))?.record === activeRec) {
            _pendingByPanel.delete(String(panel || 'unknown'));
        }
        activeRec = null;
        activePointerId = null;
        activeTargetEl = null;
        activeScroller = null;
    };
}

/**
 * Record the click & business branch outcome for a fold/expand interaction.
 */
export function recordFoldTraceBranch(panel, {
    kind = 'unknown',
    side = null,
    branch = 'applied',
    cacheHit = null,
    slotConnected = null,
    loadSeq = null,
    dirtyConfirm = null,
    targetEl = null,
    readDomState = null,
    stateBefore = null,
} = {}) {
    if (!isDiagTraceEnabled()) return null;
    const panelKey = String(panel || 'unknown');
    const pending = _pendingByPanel.get(panelKey);
    const now = nowMs();
    let rec = null;
    let stateReader = readDomState;
    let el = targetEl;
    if (pending && pending.record && !pending.record.clickObserved && (now - pending.record.tDown) <= 2000) {
        rec = pending.record;
        if (!stateReader) stateReader = pending.readDomState;
        if (!el) el = pending.targetEl;
        _pendingByPanel.delete(panelKey);
    } else {
        rec = {
            seq: ++_foldSeq,
            panel: panelKey,
            kind: String(kind),
            side: side ? String(side) : null,
            pointerType: 'synthetic-or-kbd',
            tDown: null,
            tUp: null,
            tClick: now,
            downX: null,
            downY: null,
            movedPx: 0,
            scrolled: false,
            longPressDrag: false,
            upHitSelf: null,
            clickObserved: true,
            branch: 'pending',
            cacheHit: null,
            slotConnected: null,
            loadSeq: null,
            dirtyConfirm: null,
            stateBefore: normalizeDomState(stateBefore, el) || safeDomState(stateReader, el),
            stateAfterSync: null,
            stateNextFrame: null,
            outcome: 'pending',
        };
        pushBounded(_foldTraces, rec, MAX_FOLD_TRACES);
    }
    rec.clickObserved = true;
    rec.tClick = now;
    if (kind && kind !== 'unknown') rec.kind = String(kind);
    if (side) rec.side = String(side);
    rec.branch = String(branch);
    if (cacheHit !== null && cacheHit !== undefined) rec.cacheHit = Boolean(cacheHit);
    if (slotConnected !== null && slotConnected !== undefined) rec.slotConnected = Boolean(slotConnected);
    if (loadSeq !== null && loadSeq !== undefined) rec.loadSeq = Number(loadSeq);
    if (dirtyConfirm !== null && dirtyConfirm !== undefined) rec.dirtyConfirm = String(dirtyConfirm);
    rec.stateAfterSync = safeDomState(stateReader, el);
    rec.outcome = classifyOutcome(rec);

    scheduleRaf(() => {
        rec.stateNextFrame = safeDomState(stateReader, el);
        rec.outcome = classifyOutcome(rec);
    });
    return rec;
}

export function readFoldGestureTraces() {
    return _foldTraces.map((item) => ({ ...item }));
}

/* ==================== 2b: Native entry-groups book-switch staged timing ==================== */

function measureRectHeight(el) {
    try {
        if (!(el instanceof Element)) return null;
        const h = el.getBoundingClientRect?.().height;
        return Number.isFinite(h) ? Math.round(h * 10) / 10 : null;
    } catch { return null; }
}

export function beginBookSwitchTiming() {
    if (!isDiagTraceEnabled()) return null;
    const rec = {
        switchSeq: ++_switchSeq,
        tChange: nowMs(),
        tFirstEntryMount: null,
        tLastEntryMount: null,
        mountBatches: 0,
        mountedRowCount: 0,
        tSyncStart: null,
        tSyncEnd: null,
        syncDurationMs: null,
        syncRowCount: 0,
        syncGroupCount: 0,
        tAlignDone: null,
        listHeightAtAlign: null,
        headHeightAtAlign: null,
        frame1: null,
        frame2: null,
    };
    _activeSwitch = rec;
    pushBounded(_switchTraces, rec, MAX_SWITCH_TRACES);
    return rec;
}

export function markBookSwitchEntryMount(rowCount = 0) {
    if (!isDiagTraceEnabled() || !_activeSwitch) return;
    const t = nowMs();
    if (_activeSwitch.tFirstEntryMount === null) _activeSwitch.tFirstEntryMount = t;
    _activeSwitch.tLastEntryMount = t;
    _activeSwitch.mountBatches += 1;
    _activeSwitch.mountedRowCount = Number(rowCount) || 0;
}

export function markBookSwitchSyncStart() {
    if (!isDiagTraceEnabled()) return null;
    const rec = _activeSwitch;
    if (!rec) return null;
    rec.tSyncStart = nowMs();
    return rec;
}

export function markBookSwitchSyncEnd(rowCount = 0, groupCount = 0) {
    if (!isDiagTraceEnabled() || !_activeSwitch) return;
    const t = nowMs();
    _activeSwitch.tSyncEnd = t;
    _activeSwitch.syncDurationMs = _activeSwitch.tSyncStart !== null
        ? Math.round((t - _activeSwitch.tSyncStart) * 10) / 10
        : null;
    _activeSwitch.syncRowCount = Number(rowCount) || 0;
    _activeSwitch.syncGroupCount = Number(groupCount) || 0;
}

export function markBookSwitchAlignDone(listEl, headingEl) {
    if (!isDiagTraceEnabled() || !_activeSwitch) return;
    const rec = _activeSwitch;
    const t0 = nowMs();
    rec.tAlignDone = t0;
    const listH0 = measureRectHeight(listEl);
    const headH0 = measureRectHeight(headingEl);
    rec.listHeightAtAlign = listH0;
    rec.headHeightAtAlign = headH0;

    scheduleRaf(() => {
        if (_activeSwitch !== rec && !_switchTraces.includes(rec)) return;
        const listH1 = measureRectHeight(listEl);
        const headH1 = measureRectHeight(headingEl);
        rec.frame1 = {
            dtMs: Math.round((nowMs() - t0) * 10) / 10,
            dListH: listH0 !== null && listH1 !== null ? Math.round((listH1 - listH0) * 10) / 10 : null,
            dHeadH: headH0 !== null && headH1 !== null ? Math.round((headH1 - headH0) * 10) / 10 : null,
        };
        scheduleRaf(() => {
            if (_activeSwitch !== rec && !_switchTraces.includes(rec)) return;
            const listH2 = measureRectHeight(listEl);
            const headH2 = measureRectHeight(headingEl);
            rec.frame2 = {
                dtMs: Math.round((nowMs() - t0) * 10) / 10,
                dListH: listH0 !== null && listH2 !== null ? Math.round((listH2 - listH0) * 10) / 10 : null,
                dHeadH: headH0 !== null && headH2 !== null ? Math.round((headH2 - headH0) * 10) / 10 : null,
            };
        });
    });
}

export function readBookSwitchTimings() {
    return _switchTraces.map((item) => ({ ...item }));
}

export function clearDiagTraces() {
    for (const id of _pendingTimers) clearTimeout(id);
    _pendingTimers.clear();
    if (typeof globalThis.cancelAnimationFrame === 'function') {
        for (const id of _pendingRafs) globalThis.cancelAnimationFrame(id);
    }
    _pendingRafs.clear();
    _pendingByPanel.clear();
    _foldTraces.length = 0;
    _switchTraces.length = 0;
    _activeSwitch = null;
}
