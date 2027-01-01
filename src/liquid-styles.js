import { STYLE_ASSET_VERSION, LIQUID_STYLE_SHEETS } from './style-manifest.js';
import { insertWboStylesheet } from './style-loader.js';

// Pending loads own only temporary listeners. Removal settles them, including a rapid toggle.
const pending = new Map();
export function syncLiquidStyleSheets(enabled) {
    const head = globalThis.document?.head;
    if (!head) return Promise.resolve([]);
    const links = [...head.querySelectorAll('[data-wbo-liquid-sheet]')];
    if (!enabled) {
        for (const link of links) {
            pending.get(link)?.finish(false);
            link.remove();
        }
        return Promise.resolve([]);
    }
    return Promise.all(LIQUID_STYLE_SHEETS.map((path, index) => {
        const href = new URL('../' + path + '?v=' + STYLE_ASSET_VERSION, import.meta.url).href;
        const existing = links.find(link => link.href === href);
        if (existing) return pending.get(existing)?.promise ?? Promise.resolve(true);
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.setAttribute('data-wbo-liquid-sheet', path);
        const promise = new Promise(resolve => {
            const finish = success => {
                link.removeEventListener('load', onLoad);
                link.removeEventListener('error', onError);
                pending.delete(link);
                if (!success) link.remove();
                resolve(success);
            };
            const onLoad = () => finish(true);
            const onError = () => finish(false);
            pending.set(link, { finish });
            link.addEventListener('load', onLoad);
            link.addEventListener('error', onError);
        });
        pending.get(link).promise = promise;
        insertWboStylesheet(head, link, 'liquid', index);
        return promise;
    }));
}
