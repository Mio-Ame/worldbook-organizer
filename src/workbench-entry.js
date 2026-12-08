import { showToast } from './host.js';

// WHY: startup and the manager must never request the workbench modules until an open action.
export async function openWorldbookStitchModal(options, { loadIntoActive = false, source = null } = {}) {
    try {
        const stitch = await import('./panel-stitch.js');
        if (source && !source.isConnected) return;
        if (loadIntoActive && stitch.loadBookIntoActiveStitchModal(options.leftBook)) return;
        stitch.openWorldbookStitchModal(options);
    } catch (error) {
        showToast('error', '打开缝合失败：' + error.message);
    }
}

let _openingDedupPromise = null;

export function openWorldbookDedupModal(options, source) {
    if (_openingDedupPromise) return _openingDedupPromise;
    _openingDedupPromise = (async () => {
        try {
            const dedup = await import('./panel-dedup.js');
            if (source && !source.isConnected) return;
            dedup.openWorldbookDedupModal(options);
        } catch (error) {
            showToast('error', '打开去重失败：' + error.message);
        } finally {
            _openingDedupPromise = null;
        }
    })();
    return _openingDedupPromise;
}
