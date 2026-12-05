import { STYLE_ASSET_VERSION, WORKBENCH_STYLE } from './style-manifest.js';

let ready;

export function loadWorkbenchStyles() {
    if (!globalThis.document?.head || import.meta.url.startsWith('file:')) return;
    // WHY: load the shared sheet before measuring workbench windows and the favorite picker.
    ready ??= new Promise((resolve) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = new URL('../' + WORKBENCH_STYLE + '?v=' + STYLE_ASSET_VERSION, import.meta.url).href;
        link.dataset.wboWorkbenchStyle = '';
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', () => {
            link.remove();
            ready = null;
            resolve();
        }, { once: true });
        document.head.append(link);
    });
    return ready;
}
