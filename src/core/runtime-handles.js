/** Small startup handles: optional panel imports are initiated only by an open action.
 * Shared picker state is intentionally independent of the native enhancement hub. */
import { compareZhCn, togglePinnedBook } from '../core.js';
import { saveSettings, showToast } from '../host.js';
import { isInternalPluginWorldbook } from './entry-favorites.js';
import { STYLE_ASSET_VERSION, STYLE_SHEETS } from '../style-manifest.js';
import { insertWboStylesheet } from '../style-loader.js';
import {
    bindNativeFilterActions, detectEnhancedScriptSignals, setLatestClassification, setLatestSettings,
    _latestClassification, _latestSettings, toggleWorldPinFromNative,
} from '../native-filter/runtime-state.js';

let nativeApi, nativePromise;
export const peekNativeFilterRuntime = () => nativeApi;
export function syncNativeRuntimeContext(classification, settings, enabled) {
    setLatestClassification(classification);
    setLatestSettings(settings);
    nativeApi?.setNativeFilterContext(classification, settings, { enabled });
}
export function loadNativeFilterRuntime() {
    nativePromise ??= Promise.all([
        import('../native-filter.js'),
        import('../panel-quick-view.js'),
        import('../native-filter/external-group-filter.js'),
        import('../native-filter/foreign-combo-shortcut.js'),
    ]).then(([api, quick, external, foreign]) => {
        quick.bindNativeQuickIntegrations({ ...external, ...foreign });
        nativeApi = api;
        return api;
    }).catch(error => { nativePromise = null; throw error; });
    return nativePromise;
}

// Internal selectors continue to pin and render groups while the native enhancement
// hub is cold. The hub replaces these bindings when enabled.
if (!toggleWorldPinFromNative) bindNativeFilterActions({
    PLUGIN_VERSION: STYLE_ASSET_VERSION,
    flushPinDirtyOnClose() {},
    isEnhancedScriptActive() {
        const mode = _latestSettings?.enhancedScriptMode || 'auto';
        if (mode !== 'auto') return mode === 'on';
        const signals = detectEnhancedScriptSignals();
        return Boolean(signals.scriptTree || signals.styleMarker || signals.runtimeDom);
    },
    toggleWorldPinFromNative(name, { source = '' } = {}) {
        const clean = String(name ?? '').trim();
        if (!_latestSettings || !clean) return false;
        const pinned = togglePinnedBook(_latestSettings, clean);
        const cls = _latestClassification;
        if (cls?.byName) {
            const meta = cls.byName.get(clean);
            if (meta) meta.isPinned = pinned;
            markManagerRenderRevision();
            cls.pinnedBooks = [...cls.byName.values()].filter(book => book.isPinned)
                .sort((a, b) => compareZhCn(a.primaryTitle || a.realName, b.primaryTitle || b.realName));
            cls.pinnedCount = cls.pinnedBooks.length;
        }
        saveSettings();
        try { globalThis.window?.dispatchEvent?.(new CustomEvent('wbo:pin-changed', { detail: { worldName: clean, isPinned: pinned, source } })); } catch { /* nonvisual host */ }
        return pinned;
    },
});

let syncComboStrip;
export function bindManagerComboStrip(fn) { syncComboStrip = fn; }
export function syncManagerComboStripUi() { return syncComboStrip?.(); }

let panelGeneration = 0;
const pendingPanels = new Map();
export function invalidatePendingPanelOpens() {
    panelGeneration++;
    pendingPanels.clear();
}
export function openLazyPanel(loader, method, ...args) {
    const generation = panelGeneration;
    const source = globalThis.document?.getElementById?.('wbo-manager-overlay');
    const existing = pendingPanels.get(method);
    if (existing?.source === source && existing) return existing.promise;
    const pending = (async () => {
        try {
            const module = await loader();
            if (generation !== panelGeneration || source?.isConnected === false) return;
            return await module[method](...args);
        } catch (error) {
            if (generation === panelGeneration) showToast('error', '打开面板失败：' + error.message);
        }
    })().finally(() => { if (pendingPanels.get(method)?.promise === pending) pendingPanels.delete(method); });
    pendingPanels.set(method, { promise: pending, source });
    return pending;
}

const optionalLinks = new Map();
export function loadOptionalStyles(paths, { signal } = {}) {
    if (!globalThis.document?.head || import.meta.url.startsWith('file:')) return Promise.resolve(true);
    if (signal?.aborted) return Promise.resolve(false);
    return Promise.all(paths.map(path => {
        const href = new URL('../../' + path + '?v=' + STYLE_ASSET_VERSION, import.meta.url).href;
        const prior = optionalLinks.get(path);
        if (prior?.link.isConnected) return prior.ready;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.setAttribute('data-wbo-optional-style', path);
        let cancel;
        const ready = new Promise(resolve => {
            let settled = false;
            const finish = ok => {
                if (settled) return;
                settled = true;
                link.removeEventListener('load', loaded);
                link.removeEventListener('error', failed);
                signal?.removeEventListener('abort', aborted);
                if (!ok) {
                    if (optionalLinks.get(path)?.link === link) optionalLinks.delete(path);
                    link.remove();
                }
                resolve(ok);
            };
            const loaded = () => finish(true);
            const failed = () => finish(false);
            const aborted = () => finish(false);
            cancel = aborted;
            link.addEventListener('load', loaded, { once: true });
            link.addEventListener('error', failed, { once: true });
            signal?.addEventListener('abort', aborted, { once: true });
        });
        optionalLinks.set(path, { link, ready, cancel });
        insertWboStylesheet(document.head, link, 'module', STYLE_SHEETS.indexOf(path));
        return ready;
    })).then(results => results.every(Boolean));
}
export function withOptionalStyles(paths, render) {
    if (!globalThis.document?.head || import.meta.url.startsWith('file:') ||
        paths.every(path => optionalLinks.get(path)?.link.sheet)) return render();
    const generation = panelGeneration;
    const source = document.getElementById('wbo-manager-overlay');
    return loadOptionalStyles(paths).then(ready => {
        if (ready && generation === panelGeneration && source?.isConnected !== false) return render();
    });
}
export function unmountOptionalStyle(path) {
    const item = optionalLinks.get(path);
    item?.cancel();
    item?.link.remove();
    optionalLinks.delete(path);
}

export function unmountAllOptionalStyles() {
    for (const path of optionalLinks.keys()) unmountOptionalStyle(path);
}

// A closed inspector retains only the latest turn's slim text/ref records; never
// tokenizes or imports the heavy counter until a real consumer opens it.
const TTL = 10 * 60 * 1000;
let tokenApi, inspector, openingToken, activated, prompt, reply;
function plainText(msg) {
    if (typeof msg === 'string') return msg;
    const content = msg?.content ?? msg?.mes ?? msg?.text;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.flatMap(part => typeof part === 'string' ? [part]
        : part && (part.type === 'text' || typeof part.text === 'string') ? [String(part.text ?? '')] : []).join('\n');
    return '';
}
export function stageLastActivatedWorldInfo(payload, now = Date.now()) {
    if (tokenApi) return tokenApi.stageLastActivatedWorldInfo(payload, now);
    const rows = Array.isArray(payload) ? payload : payload?.entries ?? payload?.activatedEntries;
    const entries = [], seen = new Set();
    for (const row of Array.isArray(rows) ? rows : []) {
        if (!row || typeof row !== 'object') continue;
        const bookName = String(row.world ?? row.bookName ?? row.book ?? '').trim();
        const uid = row.uid == null ? '' : String(row.uid).trim();
        const key = bookName + '\0' + uid;
        if (!bookName || !uid || isInternalPluginWorldbook(bookName) || seen.has(key)) continue;
        seen.add(key);
        entries.push({ bookName, uid, content: typeof row.content === 'string' ? row.content : '' });
        if (entries.length >= 2000) break;
    }
    activated = { entries, now };
}
export function stageChatCompletionPromptReady(data, now = Date.now()) {
    if (tokenApi) return tokenApi.stageChatCompletionPromptReady(data, now);
    if (data?.dryRun === true) return;
    const rows = Array.isArray(data) ? data : Array.isArray(data?.chat) ? data.chat : data?.messages;
    if (!Array.isArray(rows) || !rows.length) return;
    const field = (row, key) => typeof row?.[key] === 'string' ? row[key] : '';
    prompt = { now, messages: rows.map(row => ({
        role: field(row, 'role'), name: field(row, 'name'), identifier: field(row, 'identifier'), source: field(row, 'source'), content: plainText(row),
    })) };
}
export function stageMessageReceivedTokens(arg, { ctx = null, now = Date.now() } = {}) {
    if (tokenApi) return tokenApi.stageMessageReceivedTokens(arg, { ctx, now });
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    let latestMessage;
    for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i] && !chat[i].is_user && !chat[i].is_system) { latestMessage = chat[i]; break; }
    }
    const msg = typeof arg === 'number' && Number.isInteger(arg) && Array.isArray(ctx?.chat) ? chat[arg]
        : typeof arg === 'string' || (arg && typeof arg === 'object') ? arg
            : latestMessage;
    reply = { text: plainText(msg), now };
}
export const isTokenInspectorOpen = () => Boolean(inspector?.isOpen());
export function recordLastActivatedWorldInfo(...args) { return tokenApi?.recordLastActivatedWorldInfo(...args); }
export async function captureChatCompletionPromptReady(...args) { return tokenApi?.captureChatCompletionPromptReady(...args); }
export async function captureMessageReceivedTokens(...args) { return tokenApi?.captureMessageReceivedTokens(...args); }
export function clearLastTurnTokenSnapshots() {
    activated = prompt = reply = null;
    tokenApi?.clearLastTurnTokenSnapshots();
}
export function registerTokenInspector(api, panel) {
    tokenApi = api;
    inspector = panel;
    // Hand off before the first real open. Preserve activated refs after TTL
    // but never retain expired raw entry bodies.
    const now = Date.now();
    if (activated) api.stageLastActivatedWorldInfo(activated.entries.map(entry =>
        now - activated.now <= TTL ? entry : { bookName: entry.bookName, uid: entry.uid }), activated.now);
    if (prompt && now - prompt.now <= TTL) api.stageChatCompletionPromptReady(prompt.messages, prompt.now);
    if (reply && now - reply.now <= TTL) api.stageMessageReceivedTokens(reply.text, { now: reply.now });
    activated = prompt = reply = null;
}
export function openTokenInspectorModal(opts = {}) {
    if (openingToken) return openingToken;
    const generation = panelGeneration;
    const source = globalThis.document?.getElementById?.('wbo-manager-overlay');
    openingToken = Promise.all([
        import('../panel-token-inspector.js'),
        loadOptionalStyles(['styles/83-token-inspector.css']),
    ]).then(([module, ready]) => {
        if (generation === panelGeneration && source?.isConnected !== false && ready) return module.openTokenInspectorModal(opts);
    }).catch(error => showToast('error', '打开 Token 检视失败：' + error.message))
        .finally(() => { openingToken = null; });
    return openingToken;
}
export function closeTokenInspectorModal() {
    invalidatePendingPanelOpens();
    inspector?.close();
}

// The manager is a necessary startup shell; drafts are not. The draft module
// is only read on teardown if a workbench was actually opened.
let stitchDraftApi;
let stitchDraftGeneration = 0;
let lastStitchOpenGeneration = -1;
export function noteStitchWorkbenchOpened() {
    const generation = stitchDraftGeneration;
    lastStitchOpenGeneration = generation;
    void import('../stitch-draft.js').then(api => {
        if (generation === stitchDraftGeneration) stitchDraftApi = api;
        else if (lastStitchOpenGeneration < stitchDraftGeneration) api.resetStitchSessionStore();
    }).catch(() => {});
}
export function resetLoadedStitchSessionStore() {
    stitchDraftGeneration++;
    stitchDraftApi?.resetStitchSessionStore();
    stitchDraftApi = undefined;
}
let managerRenderRevision = 0;
export function markManagerRenderRevision() { return ++managerRenderRevision; }
export function getManagerRenderRevision() { return managerRenderRevision; }

let managerCloseHandler;
export function bindManagerCloseHandle(fn) { managerCloseHandler = fn; }
export function closeManagerIfOpen() { return managerCloseHandler?.(); }

let managerSelectionRevision = 0;
export function markManagerSelectionRevision() { return ++managerSelectionRevision; }
export function getManagerSelectionRevision() { return managerSelectionRevision; }
