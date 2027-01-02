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
    const entry = _downloadUrls.get(url);
    if (entry) clearTimeout(entry.timer);
    _downloadUrls.delete(url);
    try { URL.revokeObjectURL(url); } catch { /* Ignore unsupported or already released URLs. */ }
    if (_downloadUrls.size === 0) unbindDownloadUrlPageCleanup();
}

/** Release every retained download URL when the page is leaving, including its timers. */
export function cleanupDownloadUrls() {
    for (const [url, entry] of [..._downloadUrls]) { if (!entry.handoff) revokeDownloadUrl(url); }
    if (_downloadUrls.size === 0) unbindDownloadUrlPageCleanup();
}

/** Schedule normal download cleanup and bind a page lifecycle fallback for suspended tabs. */
export function scheduleDownloadUrlCleanup(url, delayMs = 1200, { handoff = false } = {}) {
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
    if (previous) clearTimeout(previous.timer);
    const timer = setTimeout(() => revokeDownloadUrl(url), Math.max(0, Number(delayMs) || 0));
    timer?.unref?.();
    _downloadUrls.set(url, { timer, handoff });
}

/** Test the standard anchor download capability, not an undocumented host bridge. */
export function canDownloadFile() {
    return typeof document !== 'undefined' && typeof URL.createObjectURL === 'function'
        && 'download' in document.createElement('a');
}

/** Let the browser begin consuming the blob before revoking its URL. */
export function triggerBlobDownload(blob, filename, delayMs = 1200, options) {
    const url = URL.createObjectURL(blob);
    let anchor;
    try {
        anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.hidden = true;
        document.body.appendChild(anchor);
        anchor.click();
        scheduleDownloadUrlCleanup(url, delayMs, options);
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
        files.push(vol.blob instanceof File && vol.blob.name === name ? vol.blob : new File([vol.blob], name, { type }));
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
    if (!nav || typeof nav.share !== 'function' || typeof File !== 'function') {
        return { shared: false, unsupported: true };
    }
    try {
        // Read only on the explicit share gesture; retain no extra raw archive buffer.
        // The export UI supplies one volume on low-memory hosts.
        const files = buildShareFiles(volumes);
        if (!files?.length) return { shared: false, unsupported: true };
        // The native consumer may read after the dialog closes; mark before invoking it.
        for (const volume of volumes || []) volume.markHandedOff?.();
        await nav.share({ files, title: files[0].name });
        return { shared: true };
    } catch (error) {
        if (error?.name === 'AbortError') return { shared: false, cancelled: true };
        console.warn('[WBO export] native share failed', {
            name: String(error?.name || 'Error'),
            message: String(error?.message || error),
        });
        return { shared: false, notAllowed: error?.name === 'NotAllowedError', error };
    }
}
