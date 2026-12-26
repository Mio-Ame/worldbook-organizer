import { STYLE_ASSET_VERSION, WORKBENCH_STYLE_SHEETS } from './style-manifest.js';

let ready;
/** @type {HTMLLinkElement[]} */
let loadedLinks = [];

export function loadWorkbenchStyles() {
    if (!globalThis.document?.head || import.meta.url.startsWith('file:')) return;
    if (ready && loadedLinks.length > 0 && loadedLinks.some((link) => link.isConnected === false)) {
        ready = null;
        loadedLinks = [];
    }
    // WHY: Await all lazy sheets before measuring; startup and manager must load none.
    ready ??= (() => {
        const links = [];
        loadedLinks = links;
        return Promise.all(WORKBENCH_STYLE_SHEETS.map((path) => new Promise((resolve) => {
            const link = document.createElement('link');
            links.push(link);
            link.rel = 'stylesheet';
            link.href = new URL('../' + path + '?v=' + STYLE_ASSET_VERSION, import.meta.url).href;
            link.dataset.wboWorkbenchStyle = '';
            link.addEventListener('load', () => resolve(true), { once: true });
            link.addEventListener('error', () => resolve(false), { once: true });
            const liquidLink = document.head.querySelector('link[href*="95-ui-liquid.css"]');
            if (liquidLink) document.head.insertBefore(link, liquidLink);
            else document.head.append(link);
        }))).then((loaded) => {
            if (loaded.every(Boolean)) return;
            // Retry the group together after an asset failure, without duplicating successful links.
            for (const link of links) link.remove();
            loadedLinks = [];
            ready = null;
        });
    })();
    return ready;
}
