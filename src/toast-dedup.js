/**
 * Deduplicate rapid identical toast notifications and suppress stacking a second
 * identical visible toast while the previous one is still on screen.
 */

const DEFAULT_DEDUP_WINDOW_MS = 1800;

/** @type {WeakMap<object, Map<string, number>>} */
const _recentByHost = new WeakMap();
const _fallbackRecent = new Map();

function normalizeToastText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function getRecentMap(host) {
    if (host && (typeof host === 'object' || typeof host === 'function')) {
        let map = _recentByHost.get(host);
        if (!map) {
            map = new Map();
            _recentByHost.set(host, map);
        }
        return map;
    }
    return _fallbackRecent;
}

function hasVisibleIdenticalDomToast(message, title) {
    const doc = globalThis.document;
    if (!doc || typeof doc.getElementById !== 'function') return false;
    const container = doc.getElementById('toast-container');
    if (!container || typeof container.querySelectorAll !== 'function') return false;
    const msgNorm = normalizeToastText(message);
    if (!msgNorm) return false;
    const titleNorm = normalizeToastText(title);
    for (const toastEl of container.querySelectorAll('.toast')) {
        if (typeof toastEl.getClientRects === 'function' && toastEl.getClientRects().length === 0) continue;
        const msgEl = toastEl.querySelector?.('.toast-message') || toastEl.querySelector?.('.toast-body');
        const msgText = normalizeToastText(msgEl ? msgEl.textContent : toastEl.textContent);
        if (!msgText) continue;
        if (msgEl ? msgText !== msgNorm : !msgText.includes(msgNorm)) continue;
        if (titleNorm) {
            const titleEl = toastEl.querySelector?.('.toast-title');
            if (titleEl && normalizeToastText(titleEl.textContent) !== titleNorm) continue;
        }
        return true;
    }
    return false;
}

/**
 * @param {any} host
 * @param {string} type
 * @param {string} message
 * @param {string} [title='']
 * @param {{ now?: number, windowMs?: number }} [opts]
 * @returns {boolean}
 */
export function shouldSuppressDuplicateToast(host, type, message, title = '', opts = {}) {
    const msgNorm = normalizeToastText(message);
    if (!msgNorm) return true;
    const windowMs = Number.isFinite(Number(opts.windowMs)) ? Math.max(0, Number(opts.windowMs)) : DEFAULT_DEDUP_WINDOW_MS;
    const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
    const key = `${String(type ?? '')}|${normalizeToastText(title)}|${msgNorm}`;
    const hostTarget = (host && typeof host[type] === 'function') ? host[type] : host;
    const recent = getRecentMap(hostTarget);

    for (const [k, ts] of recent) {
        if (now - ts > windowMs * 2) recent.delete(k);
    }

    const prevAt = recent.get(key);
    if (prevAt !== undefined && now - prevAt < windowMs) {
        return true;
    }
    if (hasVisibleIdenticalDomToast(message, title)) {
        recent.set(key, now);
        return true;
    }
    recent.set(key, now);
    return false;
}
