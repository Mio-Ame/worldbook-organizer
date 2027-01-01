import { getEntryGroupingApi } from '../entry-groups/loader.js';

/** Runtime gate for optional native dropdown enhancement. No native-filter import
 * at module evaluation. Internal WBO pickers are not owned by this scope. */
export function isNativeDropdownEnhanceEnabled(settings) {
    return settings?.nativeDropdownEnhanceEnabled !== false && settings?.dropdownGroupFilterMode !== 'native';
}

export function createNativeEnhanceGate({ loadNative, mountStyles, unmountStyles, onError = () => {}, updateContext = () => {} }) {
    let importPromise = null;
    let generation = 0;
    let nativeOnlyScope = null;
    let latest = null;
    let api = null;
    let active = false;
    let pending = null;
    function stop() {
        generation++;
        nativeOnlyScope?.abort();
        nativeOnlyScope = null;
        pending = null;
        if (active) {
            active = false;
            try { api?.teardownNativeFilters({ nativeOnly: true }); }
            finally { unmountStyles(); }
        } else unmountStyles();
    }
    function refresh(request) {
        const { classification, settings, options } = request;
        api.setNativeFilterContext(classification, settings, { enabled: true });
        if (options.modeOnly) api.applyDropdownModeChange(classification, settings);
        else api.applyAllNativeWorldFilters(classification, settings, options);
    }
    function sync(classification, settings, options = {}) {
        latest = { classification, settings, options };
        const wanted = isNativeDropdownEnhanceEnabled(settings);
        if (!wanted) {
            stop();
            updateContext(classification, settings, false);
            return Promise.resolve(false);
        }
        updateContext(classification, settings, active);
        if (active) {
            refresh(latest);
            return Promise.resolve(true);
        }
        if (pending) return pending;
        const gen = ++generation;
        const scope = new AbortController();
        nativeOnlyScope = scope;
        const current = () => gen === generation && !scope.signal.aborted;
        if (!importPromise) importPromise = Promise.resolve().then(loadNative).catch(error => {
            importPromise = null;
            throw error;
        });
        pending = Promise.all([importPromise, mountStyles(scope.signal)]).then(([loaded, ready]) => {
            if (!current()) return false;
            if (ready === false) { stop(); updateContext(latest.classification, latest.settings, false); return false; }
            api = loaded;
            active = true;
            api.setNativeFilterContext(latest.classification, latest.settings, { enabled: true });
            api.startNativeObservers(latest.options.onUpstreamChanged || (() => {}));
            refresh({ ...latest, options: { ...latest.options, force: true, modeOnly: false } });
            return true;
        }).catch(error => {
            if (current()) {
                stop();
                updateContext(latest.classification, latest.settings, false);
                onError(error);
            }
            return false;
        }).finally(() => { if (current()) pending = null; });
        return pending;
    }
    return { sync, dispose: stop, get active() { return active; }, get ready() { return pending || Promise.resolve(active); } };
}

// Minimal host actions remain available without installing native enhancement.
// Do not manufacture options excluded by an external filter.
export function findNativeWorldOption(select, name) {
    return [...(select?.options || [])].find(option => option.value !== '' && option.textContent?.trim() === String(name ?? '').trim()) || null;
}

export function notifyNativeWorldChange(select) {
    const $ = globalThis.jQuery;
    if ($) $(select).trigger('change');
    else select.dispatchEvent(new Event('change', { bubbles: true }));
}

// Public host-facing entry points for W2a's static dependency cut. The
// optional feature installs its enhanced handlers once loaded; no import back
// to the native-filter graph is needed for ordinary host actions.
let enhancedActions = null;
export function bindNativeHostEnhancement(actions) { enhancedActions = actions; }
const enhanced = () => enhancedActions?.enabled?.() ? enhancedActions : null;

export function openWorldInNativeEditor(name, options = {}) {
    const adapter = enhanced();
    if (adapter) return adapter.open(name, options);
    const select = globalThis.document?.getElementById('world_editor_select');
    const opt = findNativeWorldOption(select, name);
    if (!opt) return false;
    select.value = opt.value;
    notifyNativeWorldChange(select);
    const drawer = document.getElementById('WorldInfo');
    if (drawer?.classList.contains('closedDrawer')) document.querySelector('#WI-SP-button .drawer-icon')?.click();
    if (options.focusUid != null && String(options.focusUid).trim()) {
        const uid = String(options.focusUid);
        let attempts = 0;
        const reveal = () => {
            const el = [...(document.getElementById('world_popup_entries_list')?.querySelectorAll('.world_entry[uid]') || [])]
                .find(row => row.getAttribute('uid') === uid);
            if (el) {
                getEntryGroupingApi()?.nativeEntryPoint?.revealNativeEntryGroup?.(name, uid);
                el.scrollIntoView?.({ block: 'center' });
                el.classList?.add('wbo-entry-locate-flash');
                setTimeout(() => el.classList?.remove('wbo-entry-locate-flash'), 1800);
            }
            else if (++attempts < 15) setTimeout(reveal, 120);
        };
        setTimeout(reveal, 180);
    }
    return true;
}

export function closePanelsThenOpenNative(name, { focusUid = null, closeSubModalFn = null, closeManagerModalFn = null } = {}) {
    try { closeSubModalFn?.(); } catch { /* ignore */ }
    try { closeManagerModalFn?.(); } catch { /* ignore */ }
    const run = () => openWorldInNativeEditor(name, { focusUid });
    if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(run);
    else setTimeout(run, 0);
}

export function setGlobalWorldActive(name, active) {
    const adapter = enhanced();
    if (adapter) return adapter.setGlobal(name, active);
    const select = globalThis.document?.getElementById('world_info');
    const option = findNativeWorldOption(select, name);
    if (!option) return false;
    option.selected = Boolean(active);
    notifyNativeWorldChange(select);
    return true;
}

export function setGlobalWorldsBatch(targetBookNames, { mode = 'replace' } = {}) {
    const adapter = enhanced();
    if (adapter) return adapter.setBatch(targetBookNames, { mode });
    const raw = typeof targetBookNames === 'string' ? [targetBookNames]
        : targetBookNames?.[Symbol.iterator] ? [...targetBookNames] : [targetBookNames];
    const invalidCount = raw.filter(name => typeof name !== 'string' || !name.trim()).length;
    const names = [...new Set(raw.filter(name => typeof name === 'string' && name.trim()).map(name => name.trim()))];
    const select = globalThis.document?.getElementById('world_info');
    const initial = [...(select?.options || [])].filter(opt => opt.value !== '');
    const prevActive = initial.filter(opt => opt.selected).map(opt => opt.textContent.trim());
    const fail = (reason, missing = []) => ({ ok: false, changed: false, prevActive, nextActive: [...prevActive], missing, reason });
    if (!select) return fail('missing-select', names);
    if (invalidCount) return { ...fail('invalid-targets'), invalidCount };
    const missing = names.filter(name => !findNativeWorldOption(select, name));
    if (missing.length) return fail('missing-books', missing);
    const want = new Set(mode === 'add' ? [...prevActive, ...names] : names);
    let changed = false;
    const nextActive = [];
    for (const option of initial) {
        const name = option.textContent.trim(), next = want.has(name);
        if (option.selected !== next) { option.selected = next; changed = true; }
        if (next) nextActive.push(name);
    }
    if (changed) notifyNativeWorldChange(select);
    return { ok: true, changed, prevActive, nextActive, missing: [] };
}
