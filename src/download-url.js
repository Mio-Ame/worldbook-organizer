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

/** Build File instances carrying real filenames so iOS Share Sheet does not show blob UUIDs. */
export function buildShareFiles(volumes) {
    if (typeof File !== 'function' || !Array.isArray(volumes) || volumes.length === 0) return null;
    const files = [];
    for (const vol of volumes) {
        if (!vol?.blob) continue;
        const name = String(vol.filename || 'worldbooks.zip').trim() || 'worldbooks.zip';
        const type = vol.blob.type || (name.endsWith('.json') ? 'application/json' : 'application/zip');
        files.push(new File([vol.blob], name, { type }));
    }
    return files.length > 0 ? files : null;
}

/** Check whether the current browser/WebView supports sharing File objects via the native share sheet. */
export function canShareFiles(volumes) {
    try {
        const nav = globalThis.navigator;
        if (!nav || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return false;
        const files = buildShareFiles(volumes);
        return Boolean(files && nav.canShare({ files }));
    } catch {
        return false;
    }
}

/** Share one or more exported files through the OS share sheet with real filenames intact. */
export async function shareFiles(volumes) {
    const nav = globalThis.navigator;
    const files = buildShareFiles(volumes);
    if (!nav || typeof nav.share !== 'function' || !files) {
        return { shared: false, unsupported: true };
    }
    try {
        await nav.share({ files });
        return { shared: true };
    } catch (error) {
        if (error?.name === 'AbortError') return { shared: false, cancelled: true };
        if (error?.name === 'NotAllowedError') return { shared: false, notAllowed: true, error };
        return { shared: false, error };
    }
}
