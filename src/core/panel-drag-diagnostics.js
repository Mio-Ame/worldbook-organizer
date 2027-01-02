const recentDrags = [];
const maxDrags = 3;

function describeSurface(element) {
    if (!element) return null;
    const style = getComputedStyle(element);
    return {
        color: style.backgroundColor,
        hasImage: style.backgroundImage !== 'none',
        display: style.display,
        visibility: style.visibility,
        opacity: style.opacity,
        position: style.position,
        zIndex: style.zIndex,
        transformed: style.transform !== 'none',
        backdropFiltered: (style.backdropFilter || style.webkitBackdropFilter || 'none') !== 'none',
    };
}

export function clearPanelDragDiagnostics() { recentDrags.length = 0; }

export function beginPanelDragDiagnostic(modal, signal) {
    if (!signal || signal.aborted) return;
    const started = performance.now();
    const trace = {};
    const record = (phase) => {
        if (signal.aborted || trace[phase]) return;
        const doc = modal.ownerDocument;
        const { x, y, width, height } = modal.getBoundingClientRect();
        const viewport = globalThis.visualViewport;
        trace[phase] = {
            ms: Math.round(performance.now() - started),
            rect: { x, y, width, height },
            tauriSurface: modal.getAttribute('data-tt-mobile-surface'),
            viewport: viewport
                ? { x: viewport.offsetLeft, y: viewport.offsetTop, width: viewport.width, height: viewport.height, scale: viewport.scale }
                : { x: 0, y: 0, width: globalThis.innerWidth, height: globalThis.innerHeight, scale: 1 },
            surfaces: {
                panel: describeSurface(modal),
                overlay: describeSurface(modal.closest('#wbo-manager-overlay')),
                root: describeSurface(doc.documentElement),
                body: describeSurface(doc.body),
                hostBackground: describeSurface(doc.getElementById('bg1')),
                hostCustomBackground: describeSurface(doc.getElementById('bg_custom')),
            },
        };
    };
    record('before');
    recentDrags.push(trace);
    if (recentDrags.length > maxDrags) recentDrags.shift();
    return record;
}

export function readPanelDragDiagnostics() {
    return recentDrags.slice();
}
