const EDGE = 16;
const WORKBENCHES = new Set(['manager', 'stitch', 'compare', 'expanded-editor']);
const boxes = new Map();

export function defaultDesktopBox(id, { vw, vh }) {
    const verticalInset = Math.min(EDGE, Math.floor((vh - 1) / 2));
    const height = Math.min(680, vh - verticalInset * 2);
    const preferredWidth = WORKBENCHES.has(id) ? 740 : id === 'scan' ? 620 : 560;
    const width = Math.min(preferredWidth, vw - EDGE * 2);
    const centerTop = Math.round((vh - height) / 2);
    const offset = id === 'dedup' ? 16 : 0;
    return {
        left: Math.round((vw - width) / 2),
        // WHY: Myriad host header heights must not shift the opening baseline of a main window.
        top: Math.min(centerTop + offset, vh - height - verticalInset),
        width,
        height,
    };
}

export function fitDesktopBox(box, { vw, vh }) {
    const verticalInset = Math.min(EDGE, Math.floor((vh - 1) / 2));
    const width = Math.min(Math.round(box.width), vw - EDGE * 2);
    const height = Math.min(Math.round(box.height), vh - verticalInset * 2);
    return {
        left: Math.max(EDGE, Math.min(Math.round(box.left), vw - width - EDGE)),
        top: Math.max(verticalInset, Math.min(Math.round(box.top), vh - height - verticalInset)),
        width,
        height,
    };
}

function storageKey(id) {
    return `wbo-desktop-window:${id}`;
}

export function readDesktopBox(id) {
    if (boxes.has(id)) return boxes.get(id);
    try {
        const box = JSON.parse(globalThis.localStorage?.getItem(storageKey(id)) || 'null');
        if ([box?.left, box?.top, box?.width, box?.height].every(Number.isFinite) && box.width >= 1 && box.height >= 1) {
            boxes.set(id, box);
            return box;
        }
    } catch { /* Invalid or unavailable storage uses the opening layout. */ }
    return null;
}

export function saveDesktopBox(id, box) {
    boxes.set(id, box);
    try {
        globalThis.localStorage?.setItem(storageKey(id), JSON.stringify(box));
    } catch { /* Window geometry still survives reopening in this page. */ }
}
