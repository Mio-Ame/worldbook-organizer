const _downloadUrls = new Map();
let _downloadUrlEventTarget = null;
let _downloadUrlPageCleanup = null;

function unbindDownloadUrlPageCleanup() {
    if (!_downloadUrlEventTarget || !_downloadUrlPageCleanup) return;
    _downloadUrlEventTarget.removeEventListener?.('pagehide', _downloadUrlPageCleanup);
    _downloadUrlEventTarget.removeEventListener?.('unload', _downloadUrlPageCleanup);
    _downloadUrlEventTarget = null;
    _downloadUrlPageCleanup = null;
}

function revokeDownloadUrl(url) {
    const timer = _downloadUrls.get(url);
    if (timer !== undefined) clearTimeout(timer);
    _downloadUrls.delete(url);
    try { URL.revokeObjectURL(url); } catch { /* Ignore unsupported or already released URLs. */ }
    if (_downloadUrls.size === 0) unbindDownloadUrlPageCleanup();
}

/** Release every retained download URL when the page is leaving, including its timers. */
export function cleanupDownloadUrls() {
    for (const url of [..._downloadUrls.keys()]) revokeDownloadUrl(url);
    unbindDownloadUrlPageCleanup();
}

/** Schedule normal download cleanup and bind a page lifecycle fallback for suspended tabs. */
export function scheduleDownloadUrlCleanup(url, delayMs = 1200) {
    if (!url) return;
    if (!_downloadUrlPageCleanup) {
        const target = globalThis.window && typeof globalThis.window.addEventListener === 'function'
            ? globalThis.window
            : (typeof globalThis.addEventListener === 'function' ? globalThis : null);
        if (target) {
            _downloadUrlEventTarget = target;
            _downloadUrlPageCleanup = cleanupDownloadUrls;
            target.addEventListener('pagehide', _downloadUrlPageCleanup);
            target.addEventListener('unload', _downloadUrlPageCleanup);
        }
    }
    const previous = _downloadUrls.get(url);
    if (previous !== undefined) clearTimeout(previous);
    _downloadUrls.set(url, setTimeout(() => revokeDownloadUrl(url), Math.max(0, Number(delayMs) || 0)));
}

/** Let the browser begin consuming the blob before revoking its URL. */
export function triggerBlobDownload(blob, filename, delayMs = 1200) {
    const url = URL.createObjectURL(blob);
    let anchor;
    try {
        anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.hidden = true;
        document.body.appendChild(anchor);
        anchor.click();
        scheduleDownloadUrlCleanup(url, delayMs);
    } catch (error) {
        revokeDownloadUrl(url);
        throw error;
    } finally {
        anchor?.remove();
    }
}
