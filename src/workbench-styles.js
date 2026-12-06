import { STYLE_ASSET_VERSION, WORKBENCH_STYLE_SHEETS } from './style-manifest.js';

let ready;

export function loadWorkbenchStyles() {
    if (!globalThis.document?.head || import.meta.url.startsWith('file:')) return;
    // WHY: Await both lazy sheets before measuring; startup and the manager must load neither.
    ready ??= (() => {
        const links = [];
        return Promise.all(WORKBENCH_STYLE_SHEETS.map((path) => new Promise((resolve) => {
            const link = document.createElement('link');
            links.push(link);
            link.rel = 'stylesheet';
            link.href = new URL('../' + path + '?v=' + STYLE_ASSET_VERSION, import.meta.url).href;
            link.dataset.wboWorkbenchStyle = '';
            link.addEventListener('load', () => resolve(true), { once: true });
            link.addEventListener('error', () => resolve(false), { once: true });
            document.head.append(link);
        }))).then((loaded) => {
            if (loaded.every(Boolean)) return;
            // Retry the pair together after an asset failure, without duplicating successful links.
            for (const link of links) link.remove();
            ready = null;
        });
    })();
    return ready;
}
