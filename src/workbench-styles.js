import { STYLE_ASSET_VERSION, WORKBENCH_STYLE_SHEETS, WORKBENCH_FEATURE_ASSETS } from './style-manifest.js';
import { insertWboStylesheet } from './style-loader.js';

const byDocument = new WeakMap();
const requestsByDocument = new WeakMap();
function pathsFor(feature) {
    return feature === undefined ? WORKBENCH_STYLE_SHEETS : WORKBENCH_FEATURE_ASSETS[feature];
}
function recordsFor(doc) {
    let records = byDocument.get(doc);
    if (!records) { records = new Map(); byDocument.set(doc, records); }
    return records;
}
function nonvisual(doc) {
    return !doc?.head || import.meta.url.startsWith('file:');
}
export function workbenchStylesReady(feature, doc = globalThis.document) {
    const paths = pathsFor(feature);
    if (!paths) return false;
    if (nonvisual(doc)) return true;
    const records = recordsFor(doc);
    return paths.every(path => {
        const r = records.get(path);
        return r?.loaded && r.link.isConnected !== false;
    });
}

export function loadWorkbenchStyles(feature, doc = globalThis.document) {
    const paths = pathsFor(feature);
    if (!paths) return Promise.resolve(false);
    if (nonvisual(doc)) return Promise.resolve(true);
    const records = recordsFor(doc);
    let requests = requestsByDocument.get(doc);
    if (!requests) requestsByDocument.set(doc, requests = new Map());
    const existing = requests.get(feature);
    if (existing && paths.every(path => records.get(path)?.link.isConnected !== false && records.has(path) && !records.get(path).failed)) return existing;
    const load = path => {
        const prior = records.get(path);
        if (prior && !prior.failed && prior.link.isConnected !== false) { if (feature !== undefined) prior.featureOwned = true; return prior.promise; }
        if (prior?.failed) prior.link.remove?.();
        const link = doc.createElement('link');
        link.rel = 'stylesheet';
        link.href = new URL('../' + path + '?v=' + STYLE_ASSET_VERSION, import.meta.url).href;
        link.dataset.wboWorkbenchStyle = '';
        const record = { link, loaded: false, promise: null, featureOwned: feature !== undefined };
        record.promise = new Promise(resolve => {
            const done = ok => {
                link.removeEventListener?.('load', success);
                link.removeEventListener?.('error', fail);
                record.loaded = ok;
                if (!ok) record.failed = true;
                resolve(ok);
            };
            const success = () => done(true);
            const fail = () => done(false);
            link.addEventListener('load', success, { once: true });
            link.addEventListener('error', fail, { once: true });
        });
        records.set(path, record);
        insertWboStylesheet(doc.head, link, 'workbench', WORKBENCH_STYLE_SHEETS.indexOf(path));
        return record.promise;
    };
    const pending = feature === undefined ? WORKBENCH_STYLE_SHEETS.map(load) : paths.map(load);
    const promise = Promise.all(pending).then(results => {
        const ok = results.every(Boolean);
        if (!ok) {
            for (const path of paths) {
                const record = records.get(path);
                if (record?.failed) { record.link.remove(); records.delete(path); }
            }
            if (requests.get(feature) === promise) requests.delete(feature);
            // Legacy all-workbench callers retain group rollback. Never drop a stylesheet owned
            // by another feature; explicit callers retry just the missing path.
            if (feature === undefined) for (const path of paths) {
                const record = records.get(path);
                if (record && !record.featureOwned) { record.link.remove(); records.delete(path); }
            }
        }
        return ok;
    });
    requests.set(feature, promise);
    return promise;
}
