/**
 * Worldbook Organizer — Native SillyTavern / TauriTavern selector filter & display layer.
 *
 * Safety invariants verified against upstream `world-info.js`:
 * 1. `#world_info`:
 *    - NEVER wrap `<option>` in `<optgroup>` because upstream `getWIElement()` uses
 *      `$('#world_info').children()` for `/world` slash commands.
 *    - NEVER mutate `<option>`'s `textContent` or `value` because upstream maps
 *      option text & numeric index directly to `world_names`.
 *    - NEVER detach an already-selected `<option>`.
 *    - On desktop Select2, use `templateResult` to show clean virtual alias / character
 *      name + optional small original title + group pill, while keeping selected chips
 *      compatible with upstream `select2ChoiceClickSubscribe`.
 * 2. `#world_editor_select`:
 *    - Upstream ONLY queries `.find(':selected')`, `.find('option[value!=""]')`, and `.val()`,
 *      so grouping visible options with `<optgroup>` is 100% safe on both desktop Select2
 *      and mobile native `<select>`.
 *    - On desktop Select2, both `templateResult` and `templateSelection` render the clean
 *      virtual alias / character name + optional small original title.
 *    - Always keeps the currently edited worldbook visible even if it belongs to the
 *      hidden character group.
 * 3. `.character_world` popup:
 *    - Lightweight MutationObserver injects a filter bar that hides OTHER characters'
 *      worldbooks by default while preserving the current character's own books.
 */

import {
    SPECIAL_GROUPS,
    allGroupsExpandLimit,
    compareZhCn,
    isBookVisibleInCharBindPopup,
    isBookVisibleInSelector,
    orderSectionsForExternalDropdown,
    togglePinnedBook,
} from './core.js';
import { getActiveGlobalWorldSet, getCharLoreEntries, getCurrentCharacterAvatar, getCurrentEditorWorldName, getHostContext, getPowerUserSettings, getWorldNames, isTauriTavern, saveSettings } from './host.js';
import { isPhoneLike } from './core/env.js';
import { restoreContentAnchor, scrollContentToItem, scrollNativeWorldEntry } from './content-scroll.js';
import { getEntryGroupingApi } from './entry-groups/loader.js';
import { closeGroupVisibilityPopover } from './panel-window.js';
import { readScriptPinKeys, matchesScriptPin } from './enhanced-script-pins.js';
import { computeDropdownHeight, pxSpread } from './native-filter/dropdown-height.js';
import { enforceSelect2GroupOrder, enforceShellGroupOrder, repairNativeRowActionAttrs } from './native-filter/dropdown-order.js';
import { _gestureActive, buildConsistencyAudit, collectNativeEntryDiagnostics, collectPickerBoxStats, collectRenderTakeoverDiagnostics, collectStrayWboNodes, describePickerBoxStats, describeRenderTakeover, disposeDrawerWatcher, noteRenderTakeoverSample, readRenderTakeover, describeOpenDialog, detectDiagnosticEnv, diagConsistencyCheck, diagRowCount, dialogOf, gestureSummary, installDrawerOpenGuard, installDrawerWatcher, installErrorCapture, isOwnUiElement, recordStickyProbe, liveDialogSelectFor, nativeActionLike, noteNativeDialogFollowUp, noteNativeGestureDown, noteUnresolvedRowClick, pushDiagAction, pushDiagTrace, pushDiagUi, resolveNativeActionTarget, rowRefOf, rowSetFingerprint, sanitizeDiagText, snapshotDiagStage, snapshotNativeEntryState, trackDiagEnvironment } from './native-filter/diagnostics.js';
import { refreshForeignGroupingIfNeeded, sampleDropdownBarControls, sampleDropdownControls, scheduleForeignGrouping, syncForeignPrimaryParity, teardownForeignGrouping, watchForeignDropdownOpen } from './native-filter/foreign-grouper.js';
import { classifyDropdownCauses } from './native-filter/dropdown-audit.js';
import { BAR_HOST_SELECTOR, clearDropdownToolbarSurface, disposeAllDropdownSurfaces, dropdownGeometryAnchors, ensureDropdownSurface, mountBarIntoDropdown, paintDropdownToolbarSurface, readDropdownBackground, readDropdownToolbar, resolveDropdownNode, syncDropdownTypography } from './native-filter/bar-mount.js';
import { captureSelect2Fold, measureFoldRows, sampleFoldIcon, syncFoldControl, trackFoldState } from './native-filter/fold-control.js';
import { groupCountsByName, groupsFromHeads, groupsFromSections, groupsRawFromSections } from './native-filter/group-source.js';
import { pushCrumb } from './core/crumbs.js';
import { noteModalGeometry, readDiagStats, readStartupMarks, readStorageFootprint } from './core/diag-stats.js';
import { _extrasCleanups, _extrasWaitTimers, enhanceCharBindPopup, enhanceStandardWorldSelectPopup } from './native-filter/desktop-extras.js';
import { _activeEnhancedObservers, _activeEnhancedRafs, _activePopoverRestoreTimers, _containerObserverMap, _hostObserverMap, _observedContainers, _observedHosts, _pendingContainerEnhance, ensureEnhancedContainerObserver, handleEnhancedContainerMutations, listenOnBorrowed, markIfPersistentPopover, rememberBorrowedLayout, restoreBorrowedPopover, scheduleContainerReEnhance, scheduleEnhancedRaf } from './native-filter/enhanced-observer-utils.js';

/** Group id for the "mounted global worldbooks" block; matches the manager's section id. */
const ACTIVE_GLOBAL_SECTION_ID = '__active_globals__';
/** Group id for the editor dropdown's mounted-globals block (shown once 3+ globals are mounted). */
const EDITOR_GLOBALS_GROUP_ID = '__globals__';
/** Temporary block holding search hits that live outside the opened group. */
const SEARCH_MATCHES_GROUP_ID = '__search_matches__';

/** @type {WeakMap<HTMLElement, () => void>} */
const _bubbleGuardCleanupMap = new WeakMap();

/**
 * Prevent `mousedown`, `touchstart`, and `click` events inside floating popovers/sheets
 * from bubbling to `document.documentElement` (`<html>`) and collapsing ST `.openDrawer`s.
 * Always bubble phase (`false`).
 * @param {HTMLElement | null} rootEl
 */
function bindDrawerSafeBubbleGuard(rootEl) {
    if (!(rootEl instanceof HTMLElement) || rootEl.dataset.wboBubbleGuarded === '1') return;
    rootEl.dataset.wboBubbleGuarded = '1';
    const stopBubble = (ev) => ev.stopPropagation();
    rootEl.addEventListener('mousedown', stopBubble, false);
    rootEl.addEventListener('touchstart', stopBubble, { capture: false, passive: true });
    rootEl.addEventListener('click', stopBubble, false);
    _bubbleGuardCleanupMap.set(rootEl, () => {
        rootEl.removeEventListener('mousedown', stopBubble, false);
        rootEl.removeEventListener('touchstart', stopBubble, false);
        rootEl.removeEventListener('click', stopBubble, false);
    });
}

/**
 * Cleanly remove the bubble guard from a reused container if it is repurposed
 * for a non-worldbook `<select>` (such as `#world_info_sort_order`).
 * @param {HTMLElement | null} rootEl
 */
function unbindDrawerSafeBubbleGuard(rootEl) {
    if (!(rootEl instanceof HTMLElement)) return;
    const cleanup = _bubbleGuardCleanupMap.get(rootEl);
    if (cleanup) {
        try { cleanup(); } catch { /* ignore */ }
        _bubbleGuardCleanupMap.delete(rootEl);
    }
    delete rootEl.dataset.wboBubbleGuarded;
}

/** Tall touch screens in portrait (e.g. iPad); phones and desktops keep their original sizing. */
function isTallTouchPortraitViewport() {
    const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 0;
    const vh = globalThis.innerHeight || document.documentElement?.clientHeight || 0;
    const coarse = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches;
    return coarse && vw > 680 && vh > vw && vh >= 900;
}

/** @type {{ x: number, y: number, at: number } | null} */
let _pickerDismissTap = null;

/** Remember the tap that closed a backdrop picker so its trailing click doesn't close the host drawer. */
function markPickerDismissTap(ev) {
    _pickerDismissTap = Number.isFinite(ev?.clientX) && Number.isFinite(ev?.clientY)
        ? { x: ev.clientX, y: ev.clientY, at: Date.now() }
        : null;
}

function consumePickerDismissClick(ev) {
    const tap = _pickerDismissTap;
    if (!tap) return false;
    _pickerDismissTap = null;
    if (!ev?.isTrusted || Date.now() - tap.at > 800) return false;
    const t = ev.target instanceof Element ? ev.target : null;
    // A tap on a real control under the old backdrop is its own action, not a stray dismiss click.
    if (t?.closest?.('button, a, input, select, textarea, label, [role="button"], .gr-option, .select2-container')) return false;
    return Math.hypot((ev.clientX ?? tap.x) - tap.x, (ev.clientY ?? tap.y) - tap.y) <= 24;
}

let _pinDirtyOnClose = false;
/** @type {Set<() => void>} */
const _openCustomPickerClosers = new Set();
/** @type {(() => void) | null} */
let _closeMobileEditorPicker = null;

function flushPinDirtyOnClose() {
    if (_pinDirtyOnClose && _latestSettings && _latestClassification) {
        _pinDirtyOnClose = false;
        applyAllNativeWorldFilters(_latestClassification, _latestSettings);
    }
}

/**
 * Close any open SillyTavern / plugin worldbook dropdowns (Select2, mobile picker,
 * popup grouped picker, or external custom popovers) so they never overlap or block
 * another selector when switching focus.
 * @param {{ except?: 'global' | 'editor' | null }} [opts]
 */
export function closeAllOpenWorldDropdowns({ except = null } = {}) {
    // Our search panel floats above the popover, so it has to go with it.
    document.querySelectorAll('.wbo-enhanced-search-panel').forEach((el) => el.remove());
    // Release the drawer guards installed by every enhanced popover that was opened.
    document.querySelectorAll('[data-wbo-popover-role]').forEach((el) => {
        el._wboDrawerGuard?.dispose?.();
        el._wboDrawerGuard = null;
    });
    const $ = globalThis.jQuery;
    if ($ && except !== 'editor') {
        try {
            const $ed = $('#world_editor_select');
            if ($ed.data('select2')?.isOpen?.()) {
                $ed.select2('close');
            }
        } catch { /* ignore */ }
    }
    if ($ && except !== 'global') {
        try {
            for (const gl of getGlobalSelectEls()) {
                const $gl = $(gl);
                if ($gl.data('select2')?.isOpen?.()) {
                    $gl.select2('close');
                }
            }
        } catch { /* ignore */ }
    }

    for (const closer of [..._openCustomPickerClosers]) {
        try {
            closer({ except });
        } catch { /* ignore */ }
    }

    if (except !== 'editor') {
        if (_closeMobileEditorPicker) {
            _closeMobileEditorPicker();
        } else {
            document.getElementById(MOBILE_PICKER_OVERLAY_ID)?.remove();
            document.getElementById(MOBILE_TRIGGER_ID)?.classList.remove('is-open');
        }
    }

    if (typeof document !== 'undefined') {
        closeGroupVisibilityPopover();

        document.querySelectorAll(ENHANCED_POPOVER_SELECTORS.containerSelector).forEach((el) => {
            if (!(el instanceof HTMLElement) || !el.isConnected) return;
            // Skip persistent containers that are already closed (`display: none`) so they aren't destroyed before opening.
            if (el.hidden || el.style.display === 'none') {
                el.dataset.wboPersistentPopover = '1';
                return;
            }
            const role = detectEnhancedPopoverRole(el);
            // NEVER close, hide, dispatch Escape, or remove non-worldbook popovers (e.g. `#world_info_sort_order`)!
            if (!role) return;
            if (except === role) return;
            const isPersistent = el.dataset.wboPersistentPopover === '1';
            try {
                el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
            } catch { /* ignore */ }
            if (el.isConnected && !el.hidden && el.style.display !== 'none') {
                el.style.display = 'none';
                if (!isPersistent) {
                    el.remove();
                }
            }
        });
    }
}

/**
 * Toggle pin status for a worldbook directly from any native dropdown/sheet/popover
 * without rebuilding or closing the currently open dropdown.
 * @param {string} worldName
 * @returns {boolean} new pinned state
 */
export function toggleWorldPinFromNative(worldName, { source = '' } = {}) {
    const clean = String(worldName ?? '').trim();
    if (!clean || !_latestSettings) return false;
    const isPinnedNow = togglePinnedBook(_latestSettings, clean);
    if (_latestClassification?.byName) {
        const meta = _latestClassification.byName.get(clean);
        if (meta) meta.isPinned = isPinnedNow;
        const pinnedBooks = [];
        for (const m of _latestClassification.byName.values()) {
            if (m.isPinned) pinnedBooks.push(m);
        }
        pinnedBooks.sort((a, b) => compareZhCn(a.primaryTitle || a.realName, b.primaryTitle || b.realName));
        _latestClassification.pinnedBooks = pinnedBooks;
        _latestClassification.pinnedCount = pinnedBooks.length;
    }
    _pinDirtyOnClose = true;
    resetGlobalSelectSignatures();
    _lastEditorSignature = null;
    saveSettings();
    try {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('wbo:pin-changed', { detail: { worldName: clean, isPinned: isPinnedNow, source } }));
        }
    } catch { /* ignore */ }
    return isPinnedNow;
}

/**
 * Bind capture-phase handlers on a Select2 `.select2-results__options` container so clicking
 * `.wbo-s2-pin-btn` toggles pin in place WITHOUT selecting the row or closing Select2.
 * @param {HTMLElement} resultsList
 * @param {(info: { worldName: string, isPinned: boolean }) => void} [onAfterToggle]
 * @returns {() => void}
 */
function bindSelect2PinHandlers(resultsList, onAfterToggle = null, onBeforeToggle = null) {
    const onPointerBlock = (ev) => {
        const pinBtn = ev.target instanceof Element ? ev.target.closest('.wbo-s2-pin-btn') : null;
        if (!pinBtn) return;
        // Preserve the browser's tap click and scroll cancellation on touch devices.
        if (ev.type !== 'touchstart') ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
    };
    const onPinClick = (ev) => {
        const pinBtn = ev.target instanceof Element ? ev.target.closest('.wbo-s2-pin-btn') : null;
        if (!pinBtn) return;
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        const worldName = pinBtn.getAttribute('data-pin-world') || '';
        if (!worldName) return;
        onBeforeToggle?.(worldName);
        const nextPinned = toggleWorldPinFromNative(worldName);
        resultsList.querySelectorAll('.wbo-s2-pin-btn').forEach((btn) => {
            if (btn.getAttribute('data-pin-world') === worldName) {
                btn.classList.toggle('is-pinned', nextPinned);
                btn.setAttribute('aria-pressed', nextPinned ? 'true' : 'false');
                btn.title = nextPinned ? '取消收藏' : '收藏世界书';
                btn.textContent = nextPinned ? '★' : '☆';
            }
        });
        if (typeof onAfterToggle === 'function') {
            onAfterToggle({ worldName, isPinned: nextPinned });
        }
    };
    resultsList.addEventListener('pointerdown', onPointerBlock, true);
    resultsList.addEventListener('mousedown', onPointerBlock, true);
    resultsList.addEventListener('mouseup', onPointerBlock, true);
    resultsList.addEventListener('touchstart', onPointerBlock, { capture: true, passive: false });
    resultsList.addEventListener('click', onPinClick, true);
    return () => {
        try { document.removeEventListener('focusin', guard, true); } catch { /* ignore */ }
        resultsList.removeEventListener('pointerdown', onPointerBlock, true);
        resultsList.removeEventListener('mousedown', onPointerBlock, true);
        resultsList.removeEventListener('mouseup', onPointerBlock, true);
        resultsList.removeEventListener('touchstart', onPointerBlock, true);
        resultsList.removeEventListener('click', onPinClick, true);
    };
}

/**
 * Fallback injector ensuring every Select2 `<li class="select2-results__option">` has a right-aligned
 * `.wbo-s2-pin-btn` (`☆` / `★`) even if Select2 rendered options before `templateResult` was patched.
 * @param {HTMLElement} resultsList
 */
function ensureSelect2RowsHavePinBtn(resultsList) {
    if (!(resultsList instanceof HTMLElement)) return;
    resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)').forEach((li) => {
        if (!(li instanceof HTMLElement)) return;
        if (li.classList.contains('select2-results__message')) return;
        if (li.classList.contains('wbo-dd-global-mirror')) return;
        if (li.querySelector('.wbo-s2-pin-btn')) return;
        const rawText = (li.textContent || '').trim();
        if (!rawText || rawText.startsWith('---')) return;
        const meta = _latestClassification?.byName?.get(rawText);
        const worldName = meta?.realName || rawText;
        const isPinned = Boolean(meta?.isPinned ?? _latestSettings?.pinnedBooks?.includes?.(worldName));
        li.classList.add('wbo-s2-li-flex');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `wbo-s2-pin-btn${isPinned ? ' is-pinned' : ''}`;
        btn.setAttribute('data-pin-world', worldName);
        btn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
        btn.title = isPinned ? '取消收藏' : '收藏世界书';
        btn.textContent = isPinned ? '★' : '☆';
        li.appendChild(btn);
    });
}

/** @type {Map<string, HTMLOptionElement>} */
const _globalDetachedMap = new Map();
/** @type {Map<string, HTMLOptionElement>} */
const _editorDetachedMap = new Map();
/** Original index of each detached option, so a restore keeps the host's index↔world_names mapping. */
const _globalDetachedIndex = new Map();
const _editorDetachedIndex = new Map();
/** @type {WeakMap<HTMLSelectElement, { vw: number, multiple: boolean, metrics: Record<string, string> }>} */
const _nativeAppearanceCache = new WeakMap();

const ENHANCED_POPOVER_SELECTORS = Object.freeze({
    containerClass: 'gr-container-enhanced',
    globalContainerId: 'gr-global-dropdown-container',
    displaySelector: '#WIMultiSelector .gr-select2-display',
    containerSelector: '#gr-global-dropdown-container, .gr-container-enhanced',
    optionSelector: '.gr-option',
    pinClass: 'gr-option-pin',
    groupLabelClass: 'gr-group-label',
    groupLabelSelector: ':scope > .gr-group-label',
    searchInputSelector: 'input[type="text"], input[type="search"], .gr-search-input',
});
let sharedPopoverOpening = null;
let enhancedStyleObserver = null;
let enhancedHostThemeObserver = null;
/** rAF coalescing for theme-driven dropdown surface refreshes (R11/T2; never per-mutation). */
let _surfaceRefreshFrame = null;
let enhancedGlobalRecoveryTimer = null;
let enhancedGlobalClickHandler = null;
let removePluginSelectIsolation = null;
const ENHANCED_GLOBAL_DISPLAY = '#WIMultiSelector .gr-select2-display[data-gr-select-id="world_info"]';
const ENHANCED_STYLE_SELECTOR = 'style[data-gr-dropdown-style]';

/**
 * `TavernHelper.getScriptTrees()` 的短时缓存（AGENTS §26）。
 *
 * 它会把**所有全局脚本的源码字符串**读出来，一次可能几百 KB；而下面三个判定函数
 * （`hasCompatibleDropdownScript` / `detectEnhancedScriptSignals` / `compatScriptEnabledState`）
 * 在"打开一次下拉"的路径上会各调一次。缓存 5 s；设置保存 / 重新开观察器时主动失效，
 * 所以在 TavernHelper 里开关脚本最多 5 s 生效。
 * @type {{ at: number, trees: any[] | null }}
 */
const _scriptTreesCache = { at: 0, trees: null };
const SCRIPT_TREES_TTL_MS = 5000;

/** 让缓存立刻失效（设置保存、脚本被开关、重新安装观察器时调用）。 */
export function invalidateScriptTreesCache() {
    _scriptTreesCache.at = 0;
    _scriptTreesCache.trees = null;
}

function readGlobalScriptTrees() {
    const now = Date.now();
    if (_scriptTreesCache.trees && now - _scriptTreesCache.at < SCRIPT_TREES_TTL_MS) return _scriptTreesCache.trees;
    let trees = null;
    try {
        const raw = globalThis.TavernHelper?.getScriptTrees?.({ type: 'global' });
        if (Array.isArray(raw)) trees = raw;
    } catch { trees = null; }
    _scriptTreesCache.trees = trees;
    _scriptTreesCache.at = now;
    return trees;
}

export function hasCompatibleDropdownScript() {
    if (typeof document === 'undefined') return false;
    try {
        const scripts = readGlobalScriptTrees();
        if (Array.isArray(scripts)) {
            return scripts.flatMap((item) => item?.type === 'folder' ? (item.scripts || []) : [item]).some((item) => {
                const code = item?.content;
                return typeof code === 'string'
                    && code.includes('gr-global-dropdown-container')
                    && code.includes('gr-select2-display')
                    && code.includes('data-gr-dropdown-style');
            });
        }
    } catch { /* Older hosts can only detect the running script. */ }
    return Boolean(document.querySelector(ENHANCED_STYLE_SELECTOR));
}

/**
 * Which signals actually matched, so the settings page can explain the verdict instead of
 * silently hiding the adaptation card.
 * @returns {{ scriptTree: boolean, styleMarker: boolean, runtimeDom: boolean }}
 */
export function detectEnhancedScriptSignals() {
    if (typeof document === 'undefined') return { scriptTree: false, styleMarker: false, runtimeDom: false };
    let scriptTree = false;
    try {
        const scripts = readGlobalScriptTrees();
        if (Array.isArray(scripts)) {
            scriptTree = scripts.flatMap((item) => item?.type === 'folder' ? (item.scripts || []) : [item]).some((item) => {
                const code = item?.content;
                // A disabled script must not count as "in use"; its leftovers get cleaned up.
                return item?.enabled !== false && typeof code === 'string'
                    && code.includes('gr-global-dropdown-container')
                    && code.includes('gr-select2-display');
            });
        }
    } catch { /* ignore */ }
    return {
        scriptTree,
        styleMarker: Boolean(document.querySelector(ENHANCED_STYLE_SELECTOR)),
        runtimeDom: Boolean(document.querySelector('.gr-container-enhanced, #gr-global-dropdown-container, .gr-select2-display')),
    };
}

/**
 * Effective answer to "is the dropdown-beautify script in use?", honouring the user's
 * `enhancedScriptMode` override (auto / on / off).
 * @returns {boolean}
 */
export function isEnhancedScriptActive() {
    const mode = _latestSettings?.enhancedScriptMode || 'auto';
    if (mode === 'on') {
        trackDiagEnvironment({ enhancedActive: true });
        return true;
    }
    if (mode === 'off') {
        trackDiagEnvironment({ enhancedActive: false });
        return false;
    }
    const signals = detectEnhancedScriptSignals();
    const active = Boolean(signals.scriptTree || signals.styleMarker || signals.runtimeDom);
    trackDiagEnvironment({ enhancedActive: active });
    return active;
}

/**
 * Did the user disable the script in TavernHelper while its injected markup/styles still sit in
 * the page? Disabling does not unload an already-injected script until the page is reloaded.
 * @returns {'enabled' | 'disabled' | 'unknown'}
 */
function compatScriptEnabledState() {
    try {
        const scripts = readGlobalScriptTrees();
        if (!Array.isArray(scripts)) return 'unknown';
        const flat = scripts.flatMap((item) => (item?.type === 'folder' ? (item.scripts || []) : [item]));
        const matching = flat.filter((item) => typeof item?.content === 'string'
            && item.content.includes('gr-global-dropdown-container')
            && item.content.includes('gr-select2-display'));
        if (matching.length === 0) return 'unknown';
        return matching.some((item) => item.enabled !== false) ? 'enabled' : 'disabled';
    } catch {
        return 'unknown';
    }
}

/**
 * Remove the beautify script's leftovers (style tag, dropdown shells, triggers) once it has been
 * disabled, otherwise its rules keep overriding ours until the page is reloaded.
 * @returns {boolean} true when something was cleaned
 */
export function cleanupStaleEnhancedArtifacts() {
    if (typeof document === 'undefined') return false;
    // Legacy markers from earlier plugin versions can survive a soft update (no reload): they
    // showed stale group badges / a leftover search head on rows that no longer match.
    document.querySelectorAll('[data-wbo-search-head]').forEach((el) => el.removeAttribute('data-wbo-search-head'));
    document.querySelectorAll('.wbo-enhanced-search-hidden').forEach((el) => el.classList.remove('wbo-enhanced-search-hidden'));
    document.querySelectorAll('.wbo-enhanced-section-hidden').forEach((el) => el.classList.remove('wbo-enhanced-section-hidden'));
    document.querySelectorAll('.wbo-s2-badge.is-enhanced-search').forEach((el) => el.remove());
    if (compatScriptEnabledState() !== 'disabled') return false;
    // Foreign DOM is never touched: a second copy of the script may still be running, and
    // deleting its trigger broke the global worldbook drawer.
    if (document.querySelector('.gr-select2-display, .gr-container-enhanced, #gr-global-dropdown-container')) return false;
    let cleaned = false;
    document.querySelectorAll('style[data-gr-dropdown-style]').forEach((el) => {
        el.remove();
        cleaned = true;
    });
    return cleaned;
}

/**
 * Find the classification entry for a book by real name, known prefix, or display title.
 * Options whose `textContent` was rewritten to the friendly title would otherwise lose their
 * metadata (which is how a bound character book fell back to its file name).
 * @param {string} candidate
 * @returns {any}
 */
function findMetaByAnyName(candidate) {
    const byName = _latestClassification?.byName;
    const text = String(candidate || '').trim();
    if (!byName || !text) return null;
    const direct = byName.get(text);
    if (direct) return direct;
    const prefixed = matchKnownWorldName(text);
    if (prefixed) return byName.get(prefixed) || null;
    for (const meta of byName.values()) {
        if (meta?.primaryTitle === text) return meta;
    }
    return null;
}

/**
 * Resolve the classification entry of an enhanced-popover row even when the host script rebuilt
 * it (its text then carries badges, or only the display title).
 * @param {HTMLElement} row
 * @returns {any}
 */
function resolveEnhancedRowMeta(row) {
    const byName = _latestClassification?.byName;
    if (!byName || !(row instanceof HTMLElement)) return null;
    const candidates = [];
    const stored = row.dataset?.wboEnhancedWorld;
    if (stored) candidates.push(stored);
    const titleEl = row.querySelector('.wbo-gr-world-title');
    if (titleEl instanceof HTMLElement && titleEl.title) candidates.push(titleEl.title);
    const raw = (row.textContent || '').trim();
    if (raw) candidates.push(raw);
    for (const candidate of candidates) {
        const meta = findMetaByAnyName(candidate);
        if (meta) return meta;
    }
    // Last resort: map the row back to its `<option>` through `data-value` / `data-index`. The
    // host script can build rows before any text exists, and those rows carry no name at all.
    const select = document.getElementById('world_editor_select');
    if (select) {
        const value = row.dataset?.value;
        let option = value !== undefined ? [...select.options].find((item) => item.value === value) : null;
        if (!option) {
            const index = Number(row.dataset?.index);
            if (Number.isInteger(index) && index >= 0) option = select.options[index] || null;
        }
        const name = (option?.dataset?.wboRealName || option?.textContent || '').trim();
        if (name) {
            const meta = findMetaByAnyName(name);
            if (meta) return meta;
        }
    }
    return null;
}

/** Live character name for a book, from the loaded cards and `charLore` extras. */
function liveCharNameForBook(bookName) {
    const characters = Array.isArray(getHostContext?.()?.characters) ? getHostContext().characters : [];
    for (const ch of characters) {
        const name = String(ch?.name || ch?.data?.name || '').trim();
        const world = typeof ch?.data?.extensions?.world === 'string' ? ch.data.extensions.world.trim() : '';
        if (world && world === bookName && name) return name;
    }
    for (const entry of (getCharLoreEntries?.() || [])) {
        if (!Array.isArray(entry?.extraBooks) || !entry.extraBooks.includes(bookName)) continue;
        const key = String(entry.name || '').trim();
        const stem = key.replace(/\.[a-z0-9]+$/i, '');
        const owner = characters.find((ch) => String(ch?.avatar || '') === key || String(ch?.name || '') === key || String(ch?.name || '') === stem);
        const charName = String(owner?.name || stem).trim();
        if (charName) return charName;
    }
    return '';
}

/** Name of the character the chat is currently running as, if any. */
function currentChatCharName() {
    const ctx = getHostContext?.() || null;
    const avatar = getCurrentCharacterAvatar?.();
    const current = (ctx?.characters || []).find((ch) => String(ch?.avatar || '') === avatar);
    return String(current?.name || ctx?.name2 || '').trim();
}

function syncEnhancedHostTheme(element, eligible = true) {
    if (!element) return;
    const enabled = eligible && _latestSettings?.overrideEnhancedDropdownStyle === true;
    if (enabled) {
        if (!element.hasAttribute('data-wbo-enhanced-host-theme')) element.setAttribute('data-wbo-enhanced-host-theme', '');
    } else element.removeAttribute('data-wbo-enhanced-host-theme');
    if (enabled) {
        const foreground = getComputedStyle(document.getElementById('WorldInfo') || document.body).color.match(/[\d.]+/g)?.map(Number);
        const light = foreground && 0.299 * foreground[0] + 0.587 * foreground[1] + 0.114 * foreground[2] < 140;
        const tone = light ? 'light' : 'dark';
        if (element.dataset.wboEnhancedHostTone !== tone) element.dataset.wboEnhancedHostTone = tone;
    } else element.removeAttribute('data-wbo-enhanced-host-tone');
    if (eligible && !enabled) syncEnhancedScriptTheme(element);
}

const SCRIPT_THEME_PROPERTIES = ['bg', 'fg', 'heading', 'heading-size', 'active-bg', 'active-fg'];

function syncEnhancedScriptTheme(container) {
    if (!container.hasAttribute('data-wbo-enhanced-style')) return;
    const surface = container.querySelector('.gr-options') || container;
    // Sample one inert row, not every worldbook; never use the host theme as this surface's palette.
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.setProperty('display', 'none', 'important');
    surface.appendChild(probe);
    try {
        let background = getComputedStyle(surface).backgroundColor;
        for (let node = surface.parentElement; background === 'rgba(0, 0, 0, 0)' && node; node = node === container ? null : node.parentElement) {
            background = getComputedStyle(node).backgroundColor;
        }
        const colors = { bg: background };
        probe.className = 'gr-option';
        colors.fg = getComputedStyle(probe).color;
        probe.className = 'gr-option selected';
        const selected = getComputedStyle(probe);
        colors['active-bg'] = selected.backgroundColor;
        colors['active-fg'] = selected.color;
        probe.className = 'gr-group-label';
        const heading = getComputedStyle(probe);
        colors.heading = heading.color;
        colors['heading-size'] = heading.fontSize;
        for (const [key, value] of Object.entries(colors)) {
            const name = `--wbo-script-${key}`;
            if (container.style.getPropertyValue(name) !== value) container.style.setProperty(name, value);
        }
    } finally {
        probe.remove();
        _containerObserverMap.get(container)?.takeRecords();
    }
}

function hasPaintedDropdownBox(element) {
    if (!(element instanceof HTMLElement) || !element.isConnected || element.hidden) return false;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0
        && rect.left < (globalThis.innerWidth || Infinity) && rect.top < (globalThis.innerHeight || Infinity);
}

function hasOpenEnhancedGlobalPicker() {
    const popover = document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId);
    return hasPaintedDropdownBox(popover) && detectEnhancedPopoverRole(popover) === 'global';
}

function restoreGlobalPickerFromStaleDisplay(display, { open = false } = {}) {
    const selects = getGlobalSelectEls();
    const select = selects.find((el) => el.parentElement?.contains(display)) || selects[0] || null;
    if (!display?.isConnected || !(select instanceof HTMLSelectElement)) return;
    const $select = globalThis.jQuery ? globalThis.jQuery(select) : null;
    const select2 = $select?.data('select2');
    const nativeDisplay = select2?.$container?.[0] || select.parentElement?.querySelector(':scope > .select2-container');
    display.remove();
    if (select.style.display === 'none') select.style.removeProperty('display');
    if (nativeDisplay?.style.display === 'none') nativeDisplay.style.removeProperty('display');
    if (!open) return;
    if (select2) $select.select2('open');
    else {
        try { select.showPicker?.(); } catch { /* The restored native control is available for the next tap. */ }
    }
}

const WORLD_INFO_SORT_OPTION_FALLBACKS = new Set([
    'Search', 'Priority', 'Custom', 'Title A-Z', 'Title Z-A',
    'Tokens ↗', 'Tokens ↘', 'Depth ↗', 'Depth ↘',
    'Order ↗', 'Order ↘', 'UID ↗', 'UID ↘',
    'Trigger% ↗', 'Trigger% ↘', 'Length ↗', 'Length ↘',
]);

function getEnhancedPopoverOptionText(el) {
    if (el.dataset?.wboEnhancedWorld) return el.dataset.wboEnhancedWorld;
    if (el.dataset?.wboOriginalPlaceholder) return el.dataset.wboOriginalPlaceholder;
    let txt = '';
    for (const node of el.childNodes) {
        if (node.nodeType === 3) txt += node.textContent || '';
        else if (
            node instanceof HTMLElement &&
            !node.classList.contains(ENHANCED_POPOVER_SELECTORS.pinClass) &&
            !node.classList.contains('wbo-s2-badge') &&
            !node.classList.contains('wbo-s2-right') &&
            !node.hasAttribute?.('data-wbo-ui')
        ) {
            txt += node.textContent || '';
        }
    }
    return txt.trim() || (el.textContent || '').trim();
}

function getEnhancedOptionNodes(container) {
    return [...container.querySelectorAll(ENHANCED_POPOVER_SELECTORS.optionSelector)].filter((row) =>
        !['gr-theme-toggle', 'gr-filter-toggle', 'gr-create-new-option'].some((cls) => row.classList.contains(cls)),
    );
}

function mountEnhancedDropdownBar(optionsHost, bar, searchInput) {
    const isRoot = el => el?.matches('#gr-global-dropdown-container, .gr-container-enhanced');
    const scrollable = isRoot(optionsHost) ? optionsHost : optionsHost.parentElement;
    if (!scrollable?.classList.contains('gr-options') && !isRoot(scrollable)) return false;
    let sticky = scrollable.querySelector(':scope > .wbo-enhanced-sticky');
    if (!sticky) {
        sticky = document.createElement('div');
        sticky.className = 'select2-results wbo-enhanced-sticky';
        sticky.setAttribute('data-wbo-ui', '1');
        const anchor = scrollable === optionsHost
            ? optionsHost.querySelector(':scope > .wbo-pop-section, :scope > .gr-option') : optionsHost;
        scrollable.insertBefore(sticky, anchor);
        const searchBox = searchInput?.closest('.gr-search-box') || searchInput;
        if (searchBox?.parentElement === scrollable) sticky.appendChild(searchBox);
        if (typeof ResizeObserver === 'function') {
            const observer = new ResizeObserver(() => {
                if (sticky.isConnected) {
                    scrollable.style.setProperty('--wbo-enhanced-toolbar-height', `${sticky.offsetHeight}px`);
                } else {
                    observer.disconnect();
                    _activeEnhancedObservers.delete(observer);
                }
            });
            observer.observe(sticky);
            _activeEnhancedObservers.add(observer);
        }
    }
    sticky.appendChild(bar);
    const scrollStyle = getComputedStyle(scrollable);
    for (const [edge, value] of [['top', scrollStyle.paddingTop], ['left', scrollStyle.paddingLeft], ['right', scrollStyle.paddingRight]]) {
        sticky.style.setProperty(`--wbo-toolbar-cover-${edge}`, value);
    }
    paintDropdownToolbarSurface(sticky.closest('#gr-global-dropdown-container, .gr-container-enhanced') || scrollable, sticky);
    scrollable.style.setProperty('--wbo-enhanced-toolbar-height', `${sticky.offsetHeight}px`);
    return true;
}

function enhancePresetDropdownGroups(container) {
    if (container.querySelector('.wbo-preset-filter-bar')) return;
    const optionsHost = container.querySelector('.gr-options-container');
    if (!optionsHost) return;
    const sections = [];
    const options = new Set(getEnhancedOptionNodes(optionsHost));
    let section = { id: 'other', name: '其他', rows: [] };
    sections.push(section);
    for (const child of optionsHost.children) {
        if (child.classList.contains(ENHANCED_POPOVER_SELECTORS.groupLabelClass)) {
            section = { id: String(sections.length), name: child.textContent.trim(), heading: child, rows: [] };
            sections.push(section);
        } else if (options.has(child)) {
            section.rows.push(child);
        }
    }
    const groups = sections.filter((item) => item.name && item.rows.length);
    if (groups.length < 2) return;
    const { barEl } = createDropdownFilterBar(groups.map(({ id, name }) => ({ id, label: name })), SPECIAL_GROUPS.ALL, 'wbo-preset-filter-bar');
    bindDrawerSafeBubbleGuard(barEl);
    barEl.addEventListener('mousedown', (event) => event.preventDefault());
    barEl.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-wbo-pill]') : null;
        if (!button) return;
        const id = button.dataset.wboPill;
        for (const item of groups) {
            const hide = id !== SPECIAL_GROUPS.ALL && item.id !== id;
            item.heading?.classList.toggle('wbo-preset-group-hidden', hide);
            for (const row of item.rows) row.classList.toggle('wbo-preset-group-hidden', hide);
        }
        for (const pill of barEl.querySelectorAll('[data-wbo-pill]')) {
            pill.classList.toggle('is-active', pill === button);
            pill.setAttribute('aria-pressed', String(pill === button));
        }
        findScrollableListEl(optionsHost, container).scrollTop = 0;
    });
    if (!mountEnhancedDropdownBar(optionsHost, barEl, container.querySelector(ENHANCED_POPOVER_SELECTORS.searchInputSelector))) {
        optionsHost.before(barEl);
    }
}

function clearEnhancedPresetGroups(container) {
    if (!container?.querySelector('.wbo-preset-filter-bar')) return;
    container.querySelectorAll('.wbo-preset-filter-bar').forEach((el) => el.remove());
    container.querySelectorAll('.wbo-preset-group-hidden').forEach((el) => el.classList.remove('wbo-preset-group-hidden'));
    container.querySelectorAll('.wbo-enhanced-sticky').forEach((el) => el.replaceWith(...el.children));
}

function matchesSharedSelectOptions(selectId, rows) {
    const select = document.getElementById(selectId);
    if (!select?.options.length || rows.length > select.options.length) return false;
    const labels = new Map([...select.options].map((option) => [option.value, option.textContent.trim()]));
    return rows.length > 0 && rows.every((row) => labels.get(row.dataset.value) === getEnhancedPopoverOptionText(row));
}

function detectEnhancedPopoverRole(containerEl) {
    if (!(containerEl instanceof HTMLElement)) return null;
    const usesSharedContainer = containerEl.id === ENHANCED_POPOVER_SELECTORS.globalContainerId
        && Boolean(containerEl.querySelector('.gr-options-container'));
    if (containerEl.closest('#WIMultiSelector') || (containerEl.id === ENHANCED_POPOVER_SELECTORS.globalContainerId && !usesSharedContainer)) return 'global';
    if (usesSharedContainer) {
        if (!containerEl.dataset.wboSourceRole && sharedPopoverOpening && Date.now() - sharedPopoverOpening.at < 750
            && containerEl !== sharedPopoverOpening.previous) {
            containerEl.dataset.wboSourceRole = sharedPopoverOpening.role;
            sharedPopoverOpening = null;
        }
        const source = containerEl.dataset.wboSourceRole;
        if (source) return source === 'editor' || source === 'global' ? source : null;
    }

    const optionNodes = getEnhancedOptionNodes(containerEl);
    if (optionNodes.length === 0) {
        delete containerEl.dataset.wboPopoverRole;
        return null;
    }

    const knownWorldNames = new Set();
    if (_latestClassification?.byName) {
        for (const k of _latestClassification.byName.keys()) knownWorldNames.add(k);
    }
    for (const selId of ['world_editor_select', 'world_info']) {
        const sel = document.getElementById(selId);
        if (sel) {
            sel.querySelectorAll('option').forEach((opt) => {
                const name = (opt.dataset?.wboRealName || opt.textContent || '').trim();
                if (opt.value !== '' && name && !name.startsWith('---')) knownWorldNames.add(name);
            });
        }
    }
    for (const k of _editorDetachedMap.keys()) knownWorldNames.add(k);
    for (const k of _globalDetachedMap.keys()) knownWorldNames.add(k);

    const sortTexts = new Set(WORLD_INFO_SORT_OPTION_FALLBACKS);
    const sortSelect = document.getElementById('world_info_sort_order');
    if (sortSelect) {
        sortSelect.querySelectorAll('option').forEach((opt) => {
            const label = (opt.textContent || '').trim();
            if (label && !label.startsWith('---')) sortTexts.add(label);
        });
    }

    let nonEmptyCount = 0;
    let matchedWorldCount = 0;
    let sortMatchCount = 0;
    for (const optEl of optionNodes) {
        const hasValAttr = optEl.hasAttribute?.('data-value');
        const rawVal = optEl.dataset?.value;
        const text = getEnhancedPopoverOptionText(optEl);
        if ((hasValAttr && (rawVal ?? '') === '') || !text || text.startsWith('---')) continue;
        nonEmptyCount += 1;
        if (knownWorldNames.has(text)) matchedWorldCount += 1;
        if (sortTexts.has(text)) sortMatchCount += 1;
    }
    if (nonEmptyCount === 0) {
        delete containerEl.dataset.wboPopoverRole;
        return null;
    }
    if (sortMatchCount >= 2 && sortMatchCount / nonEmptyCount >= 0.45 && sortMatchCount >= matchedWorldCount) {
        delete containerEl.dataset.wboPopoverRole;
        if (usesSharedContainer) containerEl.dataset.wboSourceRole = 'sort';
        return null;
    }
    if (knownWorldNames.size === 0) {
        delete containerEl.dataset.wboPopoverRole;
        return null;
    }
    const isWorldbookPopover =
        (matchedWorldCount >= 2 && matchedWorldCount / nonEmptyCount >= 0.45) ||
        (matchedWorldCount >= 1 && matchedWorldCount === nonEmptyCount);
    if (!isWorldbookPopover) {
        delete containerEl.dataset.wboPopoverRole;
        return null;
    }
    if (usesSharedContainer) {
        const rows = optionNodes.filter((row) => row.dataset.value !== '' && !getEnhancedPopoverOptionText(row).startsWith('---'));
        const matchesEditor = matchesSharedSelectOptions('world_editor_select', rows);
        const matchesGlobal = matchesSharedSelectOptions('world_info', rows);
        if (matchesGlobal && (!matchesEditor || rows.some((row) => row.querySelector('.gr-option-pin:not(.wbo-gr-pin-btn)')))) {
            containerEl.dataset.wboSourceRole = 'global';
            return 'global';
        }
        if (!matchesEditor) return null;
    }
    return 'editor';
}

function syncEnhancedPinButton(button, pinned) {
    button.classList.toggle('is-pinned', pinned);
    button.setAttribute('aria-pressed', String(pinned));
    button.title = pinned ? '取消收藏' : '收藏世界书';
    button.setAttribute('aria-label', button.title);
    if (!button.querySelector('svg')) button.textContent = pinned ? '★' : '☆';
}

function syncEnhancedWorldOptionTitle(row, meta) {
    if (!meta) return;
    if (!meta.isCharBound && !meta.isInCharGroup && meta.primaryTitle === meta.realName) {
        // Back to the plain file name: drop our title and give the original text back.
        row.querySelector(':scope > .wbo-gr-world-title')?.remove();
        const holder = row.querySelector(':scope > .wbo-orig-text');
        if (holder) holder.replaceWith(...holder.childNodes);
        return;
    }
    row.dataset.wboEnhancedWorld = meta.realName;
    // A character-group book must never fall back to its file name, even when the map lacks an
    // owner (include_in_char, shallow cards). Same fallback as the ordinary dropdown.
    let displayTitle = meta.primaryTitle || meta.realName;
    let displaySubtitle = meta.subtitle;
    const titleMode = _latestSettings?.charBookTitleMode;
    if (displayTitle === meta.realName && titleMode !== 'original'
        && (meta.groupId === SPECIAL_GROUPS.CHARACTER || meta.isCharBound)) {
        const ownerName = liveCharNameForBook(meta.realName) || currentChatCharName();
        if (ownerName) {
            displayTitle = ownerName;
            if (titleMode === 'char_with_sub') displaySubtitle = meta.realName;
        }
    }
    let label = row.querySelector(':scope > .wbo-gr-world-title');
    if (!label) {
        // Keep the original text nodes in the DOM (just visually hidden): the host script may
        // search by `row.textContent`, and deleting them made its search return nothing.
        const originalText = [...row.childNodes].filter((node) => node.nodeType === 3 && (node.textContent || '').trim());
        if (originalText.length > 0 && !row.querySelector(':scope > .wbo-orig-text')) {
            const holder = document.createElement('span');
            holder.className = 'wbo-orig-text';
            holder.hidden = true;
            holder.setAttribute('aria-hidden', 'true');
            for (const node of originalText) holder.appendChild(node);
            row.appendChild(holder);
        }
        label = document.createElement('span');
        label.className = 'wbo-gr-world-title';
        row.prepend(label);
    }
    label.textContent = displayTitle;
    label.title = meta.realName;
    if (displaySubtitle) {
        const subtitle = document.createElement('small');
        subtitle.textContent = displaySubtitle;
        label.appendChild(subtitle);
    }
}

/**
 * Walk past Select2 / enhanced-select / mobile-trigger wrapper siblings to find
 * the owning `<select>` element (checking preceding siblings first since Select2
 * and custom displays are mounted after their `<select>`).
 * @param {Element | null} el
 * @returns {Element | null}
 */
function findOwningSelectSibling(el) {
    if (!(el instanceof Element)) return null;
    const isWrapperSibling = (node) =>
        node instanceof Element &&
        (node.classList.contains('select2-container') ||
            node.classList.contains('gr-select2-display') ||
            node.id === MOBILE_TRIGGER_ID);

    let prev = el.previousElementSibling;
    while (prev && isWrapperSibling(prev)) {
        prev = prev.previousElementSibling;
    }
    if (prev && prev.tagName === 'SELECT') return prev;

    let next = el.nextElementSibling;
    while (next && isWrapperSibling(next)) {
        next = next.nextElementSibling;
    }
    if (next && next.tagName === 'SELECT') return next;
    return null;
}

function isNativeSortTriggerTarget(target) {
    if (target.closest('#world_info_sort_order, [data-gr-select-id="world_info_sort_order"], #select2-world_info_sort_order-container')) return true;
    const wrapper = target.closest('#world_popup .gr-select2-display, #world_popup .select2-container');
    return Boolean(wrapper && (wrapper.querySelector('#select2-world_info_sort_order-container')
        || findOwningSelectSibling(wrapper)?.id === 'world_info_sort_order'));
}

/**
 * Determine whether a click/mousedown target belongs specifically to `#world_editor_select`
 * (and NOT `#world_info_sort_order` or entry-level `<select>`s inside `#world_popup_entries_list`).
 * @param {EventTarget | null} t
 * @returns {boolean}
 */
function isEditorSelectTriggerTarget(t) {
    if (!(t instanceof Element)) return false;
    if (t.closest('#world_info_sort_order, #world_popup_entries_list')) return false;
    if (t.closest('#world_editor_select, #wbo-mobile-editor-trigger')) return true;

    const disp = t.closest('#world_popup .gr-select2-display');
    if (disp) {
        const selAttr = disp.dataset.grSelectId || disp.getAttribute('data-select-id') || disp.getAttribute('data-for') || '';
        if (selAttr === 'world_info_sort_order') return false;
        if (selAttr === 'world_editor_select') return true;
        const ownerSel = findOwningSelectSibling(disp);
        if (ownerSel?.id === 'world_info_sort_order') return false;
        if (ownerSel?.id === 'world_editor_select') return true;
        if (ownerSel) return false;
        const parent = disp.parentElement;
        return Boolean(parent?.querySelector('#world_editor_select') && !parent?.querySelector('#world_info_sort_order'));
    }

    const s2 = t.closest('#world_popup .select2-container');
    if (s2) {
        if (s2.querySelector('#select2-world_info_sort_order-container')) return false;
        if (s2.querySelector('#select2-world_editor_select-container')) return true;
        const ownerSel = findOwningSelectSibling(s2);
        if (ownerSel?.id === 'world_info_sort_order') return false;
        if (ownerSel?.id === 'world_editor_select') return true;
        if (ownerSel) return false;
        const parent = s2.parentElement;
        return Boolean(parent?.querySelector('#world_editor_select') && !parent?.querySelector('#world_info_sort_order'));
    }

    return false;
}

let _isApplying = false;
let _latestClassification = null;
let _latestSettings = null;
let _currentlyEditingWorld = null;
let _pendingClearedEditingWorld = false;
let _lastGlobalSignatures = new WeakMap();
let _lastEditorSignature = null;
let _deferredGlobalTimer = null;
/** Per-clone detached options. The host-owned #world_info keeps the original maps. */
const _duplicateGlobalDetached = new Map();

function isSelectElement(el) {
    return typeof HTMLSelectElement !== 'undefined' && el instanceof HTMLSelectElement;
}

/**
 * Every global worldbook multi-select currently in the DOM. Third-party scripts can clone
 * `#world_info`; duplicate ids mean `getElementById` only ever returns the first one, so every
 * global path has to enumerate all of them.
 * @returns {HTMLSelectElement[]}
 */
function getGlobalSelectEls() {
    if (typeof document === 'undefined') return [];
    const found = [
        ...document.querySelectorAll('#world_info, [id^="world_info"]'),
        ...document.querySelectorAll('#WIMultiSelector select'),
        ...document.querySelectorAll('select[multiple]'),
    ];
    const out = [];
    for (const el of found) {
        if (!isGlobalSelectElement(el) || out.includes(el)) continue;
        out.push(el);
    }
    return out;
}

/**
 * Third-party clones are not always `#world_info` or inside `#WIMultiSelector`.
 * Fall back to a structural check: a multi-select whose options are live world names.
 */
function looksLikeWorldbookMultiSelect(el) {
    if (!isSelectElement(el) || !el.multiple) return false;
    const id = String(el.id || '');
    if (id === 'world_info_sort_order' || id === 'world_editor_select') return false;
    if (el.closest?.('#WIMultiSelector') || id === 'world_info' || id.startsWith('world_info')) return true;
    const known = new Set(getWorldNames() || []);
    if (known.size === 0) return false;
    let seen = 0;
    for (const option of el.options) {
        const name = (option.textContent || '').trim();
        if (!name) continue;
        seen += 1;
        if (known.has(name) || _latestClassification?.byName?.has(name)) return true;
        if (seen >= 12) break;
    }
    return false;
}

function getPrimaryGlobalSelectEl() {
    return getGlobalSelectEls()[0] || null;
}

function isGlobalSelectElement(el) {
    if (!isSelectElement(el)) return false;
    if (el.matches?.('.character_world .character_extra_world_info_selector')) return false;
    const id = String(el.id || '');
    if (id === 'world_info_sort_order' || id === 'world_editor_select') return false;
    if (el.multiple && (el.closest?.('#WIMultiSelector') || id === 'world_info' || id.startsWith('world_info'))) {
        return true;
    }
    return looksLikeWorldbookMultiSelect(el);
}

/** The host select owns the original detached maps; clones get their own so filtering can't mix. */
function getGlobalDetachedMaps(selectEl) {
    for (const el of _duplicateGlobalDetached.keys()) {
        if (!el.isConnected) _duplicateGlobalDetached.delete(el);
    }
    if (selectEl === getPrimaryGlobalSelectEl()) {
        return { map: _globalDetachedMap, index: _globalDetachedIndex };
    }
    let state = _duplicateGlobalDetached.get(selectEl);
    if (!state) {
        state = { map: new Map(), index: new Map() };
        _duplicateGlobalDetached.set(selectEl, state);
    }
    return state;
}

function resetGlobalSelectSignatures() {
    _lastGlobalSignatures = new WeakMap();
}

let _syncingGlobalSelects = false;

/**
 * Third-party scripts can leave two global `<select multiple>` boxes on screen. Selecting a book
 * in either one must be reflected in all of them, or the user sees "I picked it but the other
 * box still says it is off". We match by value first, then by visible world name (some clones
 * rebuild their option values), and dispatch a native bubbling `change` on each target.
 * @param {HTMLSelectElement} source
 */
function syncGlobalSelectSelection(source) {
    if (_syncingGlobalSelects || !isGlobalSelectElement(source)) return;
    const targets = getGlobalSelectEls().filter((el) => el !== source);
    if (!targets.length) return;
    const values = new Set([...source.selectedOptions].map((opt) => opt.value).filter(Boolean));
    const names = new Set([...source.selectedOptions].map((opt) => (opt.textContent || '').trim()).filter(Boolean));
    _syncingGlobalSelects = true;
    try {
        for (const target of targets) {
            let changed = false;
            for (const opt of target.options) {
                if (!opt.value) continue;
                const should = values.has(opt.value) || names.has((opt.textContent || '').trim());
                if (opt.selected !== should) {
                    opt.selected = should;
                    changed = true;
                }
            }
            if (changed) target.dispatchEvent(new Event('change', { bubbles: true }));
        }
    } finally {
        _syncingGlobalSelects = false;
    }
}

/**
 * Detect whether `#world_editor_select` lacks Select2 (e.g. mobile / TauriTavern iOS & Android).
 * @returns {boolean}
 */
/**
 * 平板（iPad / 大屏触控）判定：
 *   - UA 是 iPad / iPadOS 桌面 UA（Macintosh + 触控）；或
 *   - 指针是 coarse 且短边 ≥ 700px（覆盖 768×1024 竖屏与 1024×768 横屏）。
 * 用于「全部」默认展开数：平板按桌面档（7 组），手机 3 组。
 */
export function isTabletViewport() {
    const ua = String(globalThis.navigator?.userAgent || '');
    if (/iPad/i.test(ua)) return true;
    if (/Macintosh/i.test(ua) && (globalThis.navigator?.maxTouchPoints || 0) > 1) return true;
    try {
        const coarse = globalThis.matchMedia?.('(pointer: coarse)')?.matches;
        const shortSide = Math.min(globalThis.innerWidth || 0, globalThis.innerHeight || 0);
        return Boolean(coarse && shortSide >= 700);
    } catch { return false; }
}

export function isNativeMobileSelectMode() {
    // 手机（TT/iOS/Android，短边 < 800）即使装了 select2 也走**我们自己的**选择器：
    // 原生 select2 的内联搜索会自动抢焦点、弹软键盘，用户还会以为在原生板块里搜索
    // （2026-11-30 实测：Select2=ready 时被判成桌面路径 → 打开了原生下拉，插件搜索框消失）。
    // 手机口径统一走 `isPhoneLike()`（AGENTS §26）：带缓存，resize/orientationchange 时失效。
    const phoneLike = isPhoneLike();
    if (phoneLike) return true;
    const sel = document.getElementById('world_editor_select');
    if (!sel) return false;
    const $ = globalThis.jQuery;
    const hasSelect2 = Boolean($ && ($(sel).data('select2') || $(sel).hasClass('select2-hidden-accessible')));
    return !hasSelect2;
}

/** @type {MutationObserver | null} */
let _globalSelectObserver = null;
/** @type {MutationObserver | null} */
let _editorSelectObserver = null;
/** @type {MutationObserver | null} */
let _charPopupObserver = null;
let _resyncTimer = null;
/** @type {any[]} */
const _sweepPopoverTimers = new Set();
/**
 * 搜索框去抖的定时器登记表（AGENTS §26）：关掉选择器 / popover 时必须清掉，
 * 否则 80 ms 后还会对已经分离的列表跑一次 `renderList()`（白渲染一整页）。
 * @type {Set<any>}
 */
const _pendingSearchTimers = new Set();

/** 清掉所有还没落地的搜索去抖（关闭路径调用）。 */
function clearPendingSearchTimers() {
    for (const timer of _pendingSearchTimers) {
        try { clearTimeout(timer); } catch { /* ignore */ }
    }
    _pendingSearchTimers.clear();
}

/**
 * 同一次**同步渲染**内复用「已挂载全局书集合」与「当前编辑书」（AGENTS §17 / 卡顿 H1）。
 *
 * 根因：`renderSelect2OptionResult` 与 `renderMpRowHtml` 是"每行调一次"的模板，
 * 里面各写了一发 `getActiveGlobalWorldSet()` —— 而它要 `querySelectorAll('option:checked')`
 * 扫完宿主整个 `<select>`。212 本书 = 212 次全量扫描（实测 128~243 次/次打开）。
 * 同一个渲染 pass 里勾选状态**不会变**，所以按"微任务内一次"缓存：
 * 渲染 N 行只取 1 次，任务边界一过就自动失效，不会留下过期状态。
 */
let _mountedGlobalsMicro = null;
function mountedGlobalsForRender() {
    if (_mountedGlobalsMicro) return _mountedGlobalsMicro;
    _mountedGlobalsMicro = getActiveGlobalWorldSet();
    const clear = () => { _mountedGlobalsMicro = null; };
    if (typeof queueMicrotask === 'function') queueMicrotask(clear);
    else Promise.resolve().then(clear);
    return _mountedGlobalsMicro;
}

/** 当前编辑书，同样按"渲染 pass 一次"缓存（每行 `getElementById` + `selectedOptions` 也省掉）。 */
let _editingWorldMicro;
let _editingWorldMicroValid = false;
function editingWorldForRender() {
    // 注意：**不能跨任务缓存**。`openWorldInNativeEditor()` 会在同一个任务里改选中项，
    // 之后紧跟着渲染（mock 宿主与真宿主都这样），跨任务缓存会拿到旧值 → 「当前编辑」徽章丢失。
    return getCurrentEditorWorldName() || _currentlyEditingWorld;
}

/**
 * Escape HTML safely for Select2 template strings.
 * @param {string} str
 * @returns {string}
 */
function escHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Return all real worldbook names currently held in detached caches (so `getWorldNames`
 * never loses track of hidden options if upstream modules aren't available).
 * @returns {string[]}
 */
/**
 * Put every option we hid back into its <select>.
 * SillyTavern's native entry actions (移动 / 复制) build their target list from these selects, so a
 * detached book made those actions fail silently.
 */
export function restoreAllDetachedOptions() {
    let restored = false;
    const putBack = (select, map, indexMap) => {
        if (!(select instanceof HTMLSelectElement)) return;
        // Reinsert by remembered index (ascending) so the host's index → world_names mapping survives.
        const entries = [...map.entries()]
            .map(([name, option]) => ({ name, option, index: indexMap.get(name) ?? Number.MAX_SAFE_INTEGER }))
            .sort((a, b) => a.index - b.index);
        for (const { name, option, index } of entries) {
            if (option instanceof HTMLOptionElement) {
                const anchor = select.options[Math.max(0, Math.min(index, select.options.length))] || null;
                if (anchor && anchor !== option && anchor.parentElement === select) select.insertBefore(option, anchor);
                else if (!anchor) select.appendChild(option);
                else select.insertBefore(option, anchor);
            }
            map.delete(name);
            indexMap.delete(name);
            restored = true;
        }
    };
    for (const select of getGlobalSelectEls()) {
        const { map, index } = getGlobalDetachedMaps(select);
        putBack(select, map, index);
    }
    putBack(document.getElementById('world_editor_select'), _editorDetachedMap, _editorDetachedIndex);
    if (restored) {
        resetGlobalSelectSignatures();
        _lastEditorSignature = null;
        // Diagnostics only: lets a report prove that hidden options were put back *inside* a click.
        _diag.restoreRuns += 1;
    }
    return restored;
}

export function getDetachedWorldNames() {
    const names = new Set([..._globalDetachedMap.keys(), ..._editorDetachedMap.keys()]);
    for (const state of _duplicateGlobalDetached.values()) {
        for (const name of state.map.keys()) names.add(name);
    }
    return [...names];
}

/**
 * Purge deleted worldbooks from detached option caches so a deleted hidden book
 * is never resurrected into native `<select>` elements or stale group counts.
 * @param {Set<string>} liveWorldNamesSet
 */
export function pruneDetachedWorldNames(liveWorldNamesSet) {
    if (!(liveWorldNamesSet instanceof Set) || liveWorldNamesSet.size === 0) return;
    let globalPruned = false;
    let editorPruned = false;
    for (const key of [..._globalDetachedMap.keys()]) {
        if (!liveWorldNamesSet.has(key)) {
            _globalDetachedMap.delete(key);
            globalPruned = true;
        }
    }
    for (const [select, state] of _duplicateGlobalDetached) {
        if (!select.isConnected) {
            _duplicateGlobalDetached.delete(select);
            continue;
        }
        for (const key of [...state.map.keys()]) {
            if (!liveWorldNamesSet.has(key)) {
                state.map.delete(key);
                state.index.delete(key);
                globalPruned = true;
            }
        }
    }
    for (const key of [..._editorDetachedMap.keys()]) {
        if (!liveWorldNamesSet.has(key)) {
            _editorDetachedMap.delete(key);
            editorPruned = true;
        }
    }
    if (_currentlyEditingWorld && !liveWorldNamesSet.has(_currentlyEditingWorld)) {
        _currentlyEditingWorld = null;
        _pendingClearedEditingWorld = true;
        editorPruned = true;
    }
    if (globalPruned) resetGlobalSelectSignatures();
    if (editorPruned) _lastEditorSignature = null;
}

/**
 * Record the worldbook currently opened in the native editor so we keep it visible.
 * @param {string | null} worldName
 */
export function setCurrentlyEditingWorld(worldName) {
    const clean = worldName ? String(worldName).trim() : null;
    _currentlyEditingWorld = clean;
    if (clean) _pendingClearedEditingWorld = false;
    if (typeof document !== 'undefined') syncOpenEditingBadges();
}

function syncOpenEditingBadges() {
    const active = getCurrentEditorWorldName() || _currentlyEditingWorld;
    const updateBadge = (actions, current) => {
        if (!actions) return;
        const existing = actions.querySelector('[data-wbo-editing-badge]');
        if (!current) existing?.remove();
        else if (!existing) {
            const badge = document.createElement('span');
            badge.className = 'wbo-s2-badge is-editing';
            badge.setAttribute('data-wbo-ui', '1');
            badge.setAttribute('data-wbo-editing-badge', '1');
            badge.textContent = '当前编辑';
            actions.insertBefore(badge, actions.firstChild);
        }
    };
    const $ = globalThis.jQuery;
    const select = document.getElementById('world_editor_select');
    const dropdown = resolveDropdownNode($ && select ? $(select).data('select2')?.$dropdown?.[0] : null);
    dropdown?.querySelectorAll('.wbo-s2-item[data-wbo-world]').forEach((row) => {
        const isMirror = Boolean(row.closest('li.wbo-dd-global-mirror'));
        updateBadge(row.querySelector('.wbo-s2-right'), !isMirror && row.getAttribute('data-wbo-world') === active);
    });
    document.getElementById(MOBILE_PICKER_OVERLAY_ID)?.querySelectorAll('.wbo-mp-row').forEach((row) => {
        const current = row.querySelector('[data-mp-world]')?.getAttribute('data-mp-world') === active;
        row.classList.toggle('is-selected', current);
        const actions = row.querySelector('.wbo-mp-row-actions');
        updateBadge(actions, current);
    });
    document.querySelectorAll('[data-wbo-popover-role="editor"]').forEach((popover) => {
        if (!popover.hidden && popover.style.display !== 'none') scheduleContainerReEnhance(popover);
    });
}

/**
 * Build Select2 custom matcher that searches across real name, virtual alias,
 * character owner names, notes, and group name!
 * @param {any} params
 * @param {any} data
 */
function customSelect2Matcher(params, data) {
    const term = String(params?.term ?? '').trim().toLowerCase();
    if (!term) return data;

    // Handle optgroup children recursively
    if (Array.isArray(data.children)) {
        const matchedChildren = [];
        for (const child of data.children) {
            const match = customSelect2Matcher(params, child);
            if (match) matchedChildren.push(match);
        }
        if (matchedChildren.length > 0) {
            return { ...data, children: matchedChildren };
        }
        return null;
    }

    const realName = String(data.text ?? '').trim();
    const meta = _latestClassification?.byName?.get(realName);
    const haystack = meta?.searchableText || realName.toLowerCase();
    const tokens = term.split(/\s+/).filter(Boolean);
    return tokens.every((tok) => haystack.includes(tok)) ? data : null;
}

function matchesGlobalDropdownGroup(meta, groupId) {
    if (groupId === SPECIAL_GROUPS.ALL) return true;
    if (groupId === SPECIAL_GROUPS.PINNED) return Boolean(meta?.isPinned);
    return meta?.groupId === groupId;
}

/**
 * Host-rendered rows can carry a star or badges next to the book name; pick the longest known
 * world name that the row text starts with, so decorations never defeat the lookup.
 * @param {string} raw
 * @returns {string}
 */
function matchKnownWorldName(raw) {
    const byName = _latestClassification?.byName;
    const text = String(raw || '').trim();
    if (!byName || !text) return '';
    if (byName.has(text)) return text;
    let best = '';
    for (const key of byName.keys()) {
        if (key.length > best.length && text.startsWith(key)) best = key;
    }
    return best;
}

/** Bumped together with manifest.json by the release script. */
export const PLUGIN_VERSION = '2.35.322';

/**
 * Tiny in-memory trace used by the diagnostic report. It only ever stores labels, counts and
 * sanitized short messages — never a book, character or group name.
 */
const _diag = {
    /** @type {Array<{ at: number, label: string }>} */
    actions: [],
    /** @type {string[]} */
    errors: [],
    /** Rare, short breadcrumbs of the render pipeline (never user text). @type {string[]} */
    trace: [],
    /** Total breadcrumbs ever pushed, so a truncated `trace` can be told apart from "never ran". */
    traceTotal: 0,
    /**
     * Staged snapshots. The final report is taken after the popover closed, when every count reads
     * zero; these keep the numbers as they were while it was open.
     * @type {Array<Record<string, any>>}
     */
    stages: [],
    /** Run bookkeeping beyond a bare counter: skipped / failed paths are recorded too. */
    runStats: {
        decorate: { ok: 0, skip: 0 },
        searchLayout: { ok: 0, skip: 0 },
        panel: { ok: 0, fail: 0 },
    },
    /** Last UI interactions, sanitized to tag/id/class/role plus a short hash. @type {string[]} */
    ui: [],
    /** Hold and focus signals. */
    ime: { compositionStart: 0, compositionEnd: 0, blur: 0, focus: 0, blurDuringComposition: 0, searchBoxLost: 0 },
    /** Which pin marker the host script actually used (detection evidence, class names only). */
    pinProbe: [],
    /** Key breadcrumbs kept outside the ring buffer (native entry actions, drawer, ball, sync). */
    highlights: [],
    /** Clicks on native entry controls and whether the count changed afterwards. */
    nativeActions: [],
    /**
     * Pointer → click sequences of the native entry rows (read-only). One record per pointerdown
     * inside a worldbook container, so a report can tell "no click was ever dispatched" apart from
     * "the click landed on something else" and from "the host received it and did nothing".
     * @type {any[]}
     */
    nativeGestures: [],
    /** Monotonic id shared with `nativeGestures[].n`, so a trace line can be matched to a record. */
    gestureSeq: 0,
    /**
     * Row clicks the action matcher did NOT recognise. A renamed ST build then shows up as
     * "unrecognised" evidence instead of silently looking like "nothing happened".
     * @type {any[]}
     */
    nativeUnresolved: [],
    /** How many times hidden options were put back (`restoreAllDetachedOptions`). Read-only counter. */
    restoreRuns: 0,
    /**
     * Last write our own target picker made into a host select, as `ok` / `mismatch`. A `mismatch`
     * means the host dialog reads an empty value on confirm and silently does nothing.
     * @type {Record<string, any> | null}
     */
    lastPickerWrite: null,
    /** Snapshots of the native entry list captured WHILE it was open. @type {any[]} */
    nativeSnapshots: [],
    /**
     * R11: the last valid open-frame reading of each dropdown, captured before close.
     * The user cannot tap the floating ball while a dropdown is open on iOS, so the report
     * exported afterwards must still carry search/pill geometry, rail scroll and heading paint.
     * Keyed by role so an editor snapshot can never be reported as a global one.
     * @type {Record<string, any>}
     */
    lastOpenSnapshots: {},
    /** Enable/disable flips of the compatible dropdown script, as `+12.3s on|off`. */
    scriptFlips: [],
    /** Theme switches, as `+12.3s <hash>`. */
    themeFlips: [],
    /** @type {boolean | null} */
    lastEnhancedActive: null,
    /** @type {string} */
    lastTheme: '',
    foreignRowsUpgraded: 0,
    lastRenderPath: '',
    searchLayoutRuns: 0,
    decorateRuns: 0,
};

/** C0: last 20 open/close dropdown snapshots (structure only; no names). */
const _dropdownOpenLog = [];
/** W1/W7：每次打开下拉递增；fit 只在该序号变化时测量视口空间，点击一律复用。 */
let _dropdownHostSeq = 0;
const DROPDOWN_LOG_MAX = 20;

/**
 * Short stable hash so a diagnostic can correlate elements without exposing names.
 * @param {string} text
 * @returns {string}
 */
function hashDiagLabel(text) {
    let h = 5381;
    for (const ch of String(text || '')) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
    return h.toString(16).padStart(8, '0').slice(0, 6);
}

/**
 * Describe an element for the UI log without leaking any book / character name.
 * @param {Element | null} el
 * @returns {string}
 */
function describeDiagTarget(el) {
    if (!(el instanceof Element)) return 'unknown';
    try {
        const tag = el.tagName.toLowerCase();
        const id = el.id ? `#${el.id}` : '';
        let classes = '';
        try {
            classes = [...Array.from(el.classList || [])].slice(0, 3).map((cls) => `.${cls}`).join('');
        } catch { /* mock DOM without iterable classList */ }
        const world = el.closest?.('[data-wbo-world]')?.getAttribute('data-wbo-world');
        const role = el.closest?.('[data-wbo-popover-role]')?.getAttribute('data-wbo-popover-role');
        const insideDrawer = el.closest?.('#WorldInfo') ? ' inDrawer' : '';
        return `${tag}${id}${classes}${world ? ` w=${hashDiagLabel(world)}` : ''}${role ? ` role=${role}` : ''}${insideDrawer}`;
    } catch {
        return 'element';
    }
}

/** Every container the native worldbook entry UI has used across ST layouts. */
const NATIVE_WB_AREA_SELECTOR = '#world_popup, #world_popup_entries_list, #WorldInfo, #world_info';

/** Class fragments of the native row actions (复制 / 转移 / 删除). */
const NATIVE_ACTION_HINT = /(copy|move|transfer|duplicate|trash|delete)/i;

/** Visible labels of the same actions, for builds that only ship text. */
const NATIVE_ACTION_TEXT = /复制|转移|删除|移动/;

/** Monotonic clock for the diagnostics; never used for control flow. */
function diagNow() {
    return Math.round(globalThis.performance?.now?.() || Date.now());
}

/**
 * `tag.class.class` — compressed, class names only, never text.
 * @param {Element | null | undefined} el
 * @param {number} [max]
 * @returns {string}
 */
function elTagClass(el, max = 24) {
    if (!(el instanceof Element)) return 'none';
    // `getAttribute` also works for SVG icons, where `className` is an object.
    const cls = String(el.getAttribute?.('class') ?? el.className ?? '').trim().replace(/\s+/g, '.');
    return cls ? `${el.tagName.toLowerCase()}.${cls.slice(0, max)}` : el.tagName.toLowerCase();
}

/**
 * `tag.class<^tag.class<^…` — the target plus up to `depth - 1` ancestors.
 * @param {Element | null | undefined} el
 * @param {number} [depth]
 * @returns {string}
 */
function elChainText(el, depth = 3) {
    const parts = [];
    let node = el;
    for (let level = 0; level < depth && node instanceof Element; level += 1) {
        parts.push(elTagClass(node, 22));
        node = node.parentElement;
    }
    return parts.join('<') || 'none';
}

/**
 * SillyTavern's per-row actions read their target from attributes written when the row template was
 * built: `data-uid` + `data-current-world` for 移动/复制, jQuery `.data('uid')` for 重复/删除.
 * Any rebuild, re-parent or reuse of a row can leave those stale, and the host then bails silently:
 *
 *   const sourceWorldInfo = await loadWorldInfo(sourceWorld);
 *   const sourceName = sourceWorldInfo.entries[sourceUid]?.comment;
 *   if (sourceName === undefined) return;     // ← no dialog, no error, nothing happens
 *
 * Re-assert both against the row itself and the book that is open right now. Idempotent and cheap.
 * @param {Element | null} [scope]
 * @returns {number} how many attributes had to be repaired
 */

export function measureRowGeometry(root, row, label = '') {
    if (!(root instanceof HTMLElement) || !(row instanceof HTMLElement) || !row.getClientRects().length) return null;
    const rr = row.getBoundingClientRect();
    const isHead = row.matches?.('li.select2-results__group, .wbo-dd-group-head, .wbo-mp-sec-head');
    const title = row.querySelector('.wbo-mp-row-title, .wbo-s2-title, .wbo-group-name');
    const text = row.querySelector('.wbo-mp-row-text, .wbo-s2-main');
    const main = row.querySelector('.wbo-mp-row-main, .wbo-s2-item');
    const star = row.querySelector('.wbo-mp-pin-btn, .wbo-s2-pin-btn');
    const actions = row.querySelector('.wbo-mp-row-actions, .wbo-s2-right');
    const tr = title?.getBoundingClientRect?.();
    const rowPadLeft = Math.round(parseFloat(getComputedStyle(row).paddingLeft) || 0);
    const textLeft = (() => {
        // 分组标题不是行：统一按 padding 量（chevron 图标不算缩进），保证 R4 的 1px 判据。
        if (isHead) return rowPadLeft;
        if (tr) return Math.round(tr.left - rr.left);
        try {
            const firstText = [...row.querySelectorAll('*')].find((el) => el instanceof HTMLElement && (el.textContent || '').trim());
            if (firstText) return Math.round(firstText.getBoundingClientRect().left - rr.left);
            const range = document.createRange();
            range.selectNodeContents(row);
            return Math.round(range.getBoundingClientRect().left - rr.left);
        } catch { return rowPadLeft; }
    })();
    return {
        label,
        // 标题节点缺失时用文本 Range 兜底：诊断里不允许出现 null / 0 的"量到外层"值。
        titleLeft: textLeft,
        measuredAs: title ? 'book-title' : isHead ? 'group-heading' : 'text-range',
        titleViewportLeft: tr?.left ?? null,
        titleListLeft: tr ? tr.left - root.getBoundingClientRect().left : null,
        rowPadLeft,
        textPadLeft: text ? Math.round(parseFloat(getComputedStyle(text).paddingLeft) || 0) : 0,
        iconSlotWidth: main ? Math.round(parseFloat(getComputedStyle(main, '::before').width) || 0) : 0,
        actions: star ? (() => {
            const scroller = row.closest('#wbo-mp-list, .select2-results__options, .select2-results, .wbo-foreign-options');
            const scrollbarWidth = scroller ? Math.max(0, Math.round(scroller.offsetWidth - scroller.clientWidth)) : 0;
            const listVisibleRight = scroller ? Math.round(scroller.getBoundingClientRect().right - scrollbarWidth) : Math.round(rr.right);
            const starRect = star.getBoundingClientRect();
            return {
                listVisibleRight,
                rowRight: Math.round(rr.right),
                starRight: Math.round(starRect.right),
                gap: Math.round(listVisibleRight - starRect.right),
                actionsWidth: actions ? Math.round(actions.getBoundingClientRect().width) : 0,
                scrollbarWidth,
            };
        })() : null,
    };
}

function collectRowGeometry(results = null) {
    const out = { picker: {}, desktop: {} };
    try {
        const picker = document.getElementById('wbo-mp-list');
        if (picker) {
            // W3：折叠态的块没有行 → 退到该块的标题按钮量一次，别把外层容器当行（titleLeft=0）。
            const anchorOf = (section) => {
                if (!section) return null;
                return section.querySelector('.wbo-mp-row')
                    || section.querySelector(':scope > .wbo-mp-sec-head')
                    || section.querySelector('.wbo-mp-sec-head');
            };
            const globalsSec = picker.querySelector('[data-mp-globals-sec]')
                || picker.querySelector('[data-mp-toggle="__globals__"]')?.closest('.wbo-mp-sec');
            const favSec = picker.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            const normalSec = picker.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec)');
            const globalsRow = anchorOf(globalsSec);
            const favoritesRow = anchorOf(favSec);
            const normalRow = anchorOf(normalSec);
            const fallback = picker.querySelector('.wbo-mp-row') || picker.querySelector('.wbo-mp-sec-head');
            for (const [key, row] of [['globals', globalsRow || fallback], ['favorites', favoritesRow || fallback], ['normal', normalRow || fallback]]) {
                const geometry = measureRowGeometry(picker, row, key);
                if (geometry) out.picker[key] = geometry;
            }
        }
        const dropdown = results || document.querySelector('.select2-dropdown .select2-results__options');
        if (dropdown) {
            const rows = [...dropdown.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')]
                .filter((row) => row.getClientRects().length);
            // W3：块折叠时没有行 → 直接量该块标题（li 本身），别再回落到外层行。
            const headOf = (gid) => dropdown.querySelector(`li[data-wbo-dd-group="${gid}"], .wbo-dd-group-head[data-wbo-dd-group="${gid}"]`);
            const globalsRow = rows.find((row) => row.dataset.wboFoldRowGroup === ACTIVE_GLOBAL_SECTION_ID
                || row.closest('li[data-wbo-dd-group="__globals__"]') || row.querySelector('.wbo-s2-badge.is-global'))
                || headOf(ACTIVE_GLOBAL_SECTION_ID) || rows[0];
            const favoritesRow = rows.find((row) => row !== globalsRow && row.querySelector('.wbo-s2-pin-btn.is-pinned')
                && row.dataset.wboFoldRowGroup !== ACTIVE_GLOBAL_SECTION_ID)
                || headOf(SPECIAL_GROUPS.PINNED) || rows[1] || rows[0];
            const normalRow = rows.find((row) => !row.querySelector('.wbo-s2-badge.is-global')) || rows[0];
            for (const [key, row] of [['globals', globalsRow], ['favorites', favoritesRow], ['normal', normalRow]]) {
                const geometry = measureRowGeometry(dropdown, row, key);
                if (geometry) out.desktop[key] = geometry;
            }
        }
    } catch { /* ignore */ }
    return out;
}

/** 只保留"用户真的操作过"的折叠键（V2/W5 判据）。 */
function pickSavedFoldKeys(map, userKeys = null) {
    const out = {};
    if (!map || typeof map !== 'object') return out;
    for (const [key, value] of Object.entries(map)) {
        if (typeof value !== 'boolean') continue;
        if (userKeys instanceof Set && !userKeys.has(key)) continue;
        out[key] = value;
    }
    return out;
}

function desktopGeometrySafe(geometry) {
    const g = geometry || {};
    return {
        globals: g.globals || { reason: 'absent', absentBecause: 'no-globals-block' },
        favorites: g.favorites || { reason: 'absent', absentBecause: 'no-favorites-block' },
        normal: g.normal || { reason: 'absent', absentBecause: 'no-normal-group' },
    };
}

function diagDomSnapshot() {
    if (typeof document === 'undefined') return {};
    const count = (selector) => document.querySelectorAll(selector).length;
    const visible = (selector) => [...document.querySelectorAll(selector)]
        .filter((el) => el instanceof HTMLElement && el.getClientRects().length > 0).length;
    return {
        select2Dropdown: count('.select2-dropdown'),
        enhancedContainers: count('#gr-global-dropdown-container, .gr-container-enhanced'),
        enhancedEditorRole: count('[data-wbo-popover-role="editor"]'),
        grOptions: count('.gr-option'),
        grOptionsVisible: visible('.gr-option'),
        s2Options: count('li.select2-results__option'),
        s2OptionsVisible: visible('li.select2-results__option'),
        wboS2Items: count('.wbo-s2-item'),
        grWorldTitles: count('.wbo-gr-world-title'),
        origTextHolders: count('.wbo-orig-text'),
        searchHead: count('[data-wbo-search-head]'),
        pluginHiddenRows: count('.wbo-enhanced-search-hidden'),
        hiddenGroups: count('.wbo-dd-group-hidden'),
        collapsedGroups: count('.wbo-dd-collapsed'),
        dupHiddenRows: count('li.wbo-dd-dupe-hidden'),
        filterBars: count('.wbo-dd-filter-bar'),
        // Geometry / scroll: the class of bug where the page itself got scrolled, or a list is
        // present but collapsed to zero height.
        pageScrollTop: Math.round(document.scrollingElement?.scrollTop || 0),
        bodyScrollTop: Math.round(document.body?.scrollTop || 0),
        popoverH: Math.round(document.querySelector('[data-wbo-popover-role]')?.getBoundingClientRect?.().height || 0),
        listHostH: Math.round(document.querySelector('.gr-options, .gr-options-container')?.getBoundingClientRect?.().height || 0),
        searchPanelH: Math.round(document.querySelector('.wbo-enhanced-search-panel')?.getBoundingClientRect?.().height || 0),
        hiddenRowsInline: [...document.querySelectorAll('.gr-option')]
            .filter((el) => el instanceof HTMLElement && el.style.display === 'none').length,
        sectionHidden: count('.wbo-enhanced-section-hidden'),
    };
}

/**
 * Build the diagnostic payload.
 * @param {'short' | 'dev'} mode
 * @returns {string} short mode returns ready-to-paste text, dev mode returns JSON
 */
function buildDiagnosticReport(mode = 'env') {
    const env = detectDiagnosticEnv();
    const settings = _latestSettings || {};
    const cls = _latestClassification;
    const mounted = getActiveGlobalWorldSet?.() || new Set();
    const enhancedSignals = detectEnhancedScriptSignals();
    const enhancedActive = isEnhancedScriptActive();
    let charBooks = 0;
    let charWithoutOwner = 0;
    let charTitleIsFileName = 0;
    let charWithSubtitle = 0;
    let ungrouped = 0;
    for (const meta of (cls?.byName?.values?.() || [])) {
        if (meta?.groupId === SPECIAL_GROUPS.UNGROUPED) ungrouped += 1;
        if (meta?.groupId !== SPECIAL_GROUPS.CHARACTER) continue;
        charBooks += 1;
        if ((meta.charOwners || []).length === 0) charWithoutOwner += 1;
        if (meta.primaryTitle === meta.realName) charTitleIsFileName += 1;
        if (meta.subtitle) charWithSubtitle += 1;
    }
    const counts = {
        books: cls?.byName?.size || 0,
        groups: (settings.groups || []).length,
        pinned: (settings.pinnedBooks || []).length,
        mounted: mounted.size,
        charBooks,
        ungrouped,
        collapsedMemory: Object.keys(settings.dropdownCollapsed || {}).length,
        hiddenDupeRows: typeof document !== 'undefined' ? document.querySelectorAll('li.wbo-dd-dupe-hidden').length : 0,
        searchBlocks: typeof document !== 'undefined' ? document.querySelectorAll('li[data-wbo-dd-group="__search_matches__"], .wbo-search-matches-head, [data-wbo-search-head], .wbo-bind-dd-bar').length : 0,
        foreignRowsUpgraded: _diag.foreignRowsUpgraded,
    };
    const titleStats = { mode: settings.charBookTitleMode, charWithoutOwner, charTitleIsFileName, charWithSubtitle };
    const dom = diagDomSnapshot();
    const actions = _diag.actions.map((a) => a.label);
    const errors = _diag.errors.map((t) => sanitizeDiagText(t));
    if (mode === 'dev') {
        const trail = (Array.isArray(_diag.heightTrail) ? _diag.heightTrail : []).slice(-6).map((entry) => ({
            action: String(entry?.action || 'open'),
            view: String(entry?.view || ''),
            inst: String(entry?.inst || ''),
            pill: String(entry?.pill || ''),
            target: Math.round(Number(entry?.target) || 0),
            actual: Math.round(Number(entry?.actual) || 0),
        }));
        const liveGeometry = collectRowGeometry();
        // W5/V6：导出时若有打开的电脑下拉，现场再采一次（快照优先，但快照为空时不许输出 0 对象）。
        try {
            const openList = [...document.querySelectorAll('.select2-dropdown .select2-results__options')]
                .find((el) => el instanceof HTMLElement && el.getBoundingClientRect().height > 0);
            if (openList) recordDesktopDropdownDiagnostics(_diag.lastRenderPath || 'select2', 'export', openList);
        } catch { /* ignore */ }
        const desktopGeometry = desktopGeometrySafe({
            ...(_diag.rowGeometry?.desktop || {}),
            ...(liveGeometry.desktop || {}),
        });
        const limit = _diag.dropdownLimit || {};
        // X5：占位 0 值一律改成"未执行"，绝不让 {px:0,...} 冒充数字。
        const capCandidate = _diag.dropdownLimitCap || limit.cap || null;
        const capSnapshot = _diag.capSnapshot && Number(_diag.capSnapshot.px) > 0 ? _diag.capSnapshot : null;
        const capOut = capCandidate && Number(capCandidate.px) > 0
            ? capCandidate
            : (capSnapshot || { reason: 'absent', absentBecause: 'not-open' });
        const desktopLimitFallback = (String(_diag.lastRenderPath || '').startsWith('select2') || !isPhoneLike())
            ? {
                mobile: false,
                path: String(_diag.lastRenderPath || ''),
                raw: settings.allGroupsExpandLimit ?? '(默认)',
                resolved: allGroupsExpandLimit(settings, { mobile: false, tablet: false }),
                N: allGroupsExpandLimit(settings, { mobile: false, tablet: false }),
                sections: _diag.dropdownLimitCap?.groups || 0,
                expanded: _diag.dropdownLimitCap?.expanded ? 1 : 0,
                collapsed: 0,
                target: Math.round(Number(limit.target ?? _diag.dropdownLimitCap?.px) || 0),
                actual: Math.round(Number(limit.actual ?? _diag.dropdownLimitCap?.pxEffective) || 0),
                rowsVisible: Math.round(Number(limit.rowsVisible ?? _diag.dropdownLimitCap?.rowsVisible) || 0),
                blankRows: 0,
                heightTrail: trail,
                rowGeometry: desktopGeometry,
                listH: _diag.dropdownLimitCap?.listH || 0,
                scrollH: _diag.dropdownLimitCap?.contentH || 0,
                cap: _diag.dropdownLimitCap || {
                    mobile: false, mode: 'unknown',
                    px: Math.round(Number(limit.target) || 0),
                    pxEffective: Math.round(Number(limit.actual) || 0),
                    rowsVisible: Math.round(Number(limit.rowsVisible) || 0),
                    blankRows: 0,
                    contentH: Math.round(Number(limit.scrollH) || 0),
                },
                at: Date.now(),
            }
            : null;
        return JSON.stringify({
            env,
            // 我们的节点有没有挂在"只该出现在下拉里"的位置（一行结论，见 collectStrayWboNodes）。
            strays: collectStrayWboNodes(),
            dropdownLimit: {
                ...(desktopLimitFallback || {}),
                ...(_diag.dropdownLimit || {}),
                // ①：这三个键在电脑侧必须永远可读（null = 未执行，视为失败）。
                rowsVisible: Math.round(Number(limit.rowsVisible ?? desktopLimitFallback?.rowsVisible) || 0),
                blankRows: 0,
                heightTrail: trail,
                cap: capOut,
            },
            // ③：已收藏采数（null 只允许 "块不存在 + reason:'absent'"）。
            // AA5：pinned>0 但当前路径没采到块时，也必须给 body（不许 absent）。
            favorites: _diag.favorites || ((Array.isArray(settings.pinnedBooks) && settings.pinnedBooks.length > 0)
                ? {
                    pinnedTotal: settings.pinnedBooks.length,
                    rowsRendered: 0,
                    bodyRendered: true,
                    neutralLine: true,
                    bodyH: Math.max(1, Math.round(Number(_diag.rowH) || 32)),
                }
                : { reason: 'absent', absentBecause: 'no-favorites-block' }),
            // W2：搜索态结构（active/matches/rowsVisible/blockCollapsed/hiddenBy）。
            search: _diag.search || { active: false, matches: 0, rowsVisible: 0, blockCollapsed: null, hiddenBy: [] },
            // V2：折叠记忆里到底有哪些保存键（空对象 = 一个都没保存过）。
            foldKeys: {
                dropdownCollapsed: pickSavedFoldKeys(settings.dropdownCollapsed, _foldUserKeys.all),
                dropdownCollapsedSingle: pickSavedFoldKeys(settings.dropdownCollapsedSingle, _foldUserKeys.single),
            },
            rowGeometrySource: 'open-snapshot',
            heightTrail: trail,
            rowGeometry: { picker: liveGeometry.picker || {}, desktop: desktopGeometry },
            dropdownLog: _dropdownOpenLog,
            pickerBox: collectPickerBoxStats(),
            counts,
            titleStats,
            flags: {
                showCharBooks: Boolean(settings.showCharBooks),
                hideCharBooksByDefault: Boolean(settings.hideCharBooksByDefault),
                showNativeOptgroups: Boolean(settings.showNativeOptgroups),
                adaptCharBindPopup: settings.adaptCharBindPopup !== false,
                aliasTitleMode: settings.aliasTitleMode,
            },
            // R14 采样：每行最多 2 个徽章，记录渲染文本与盒模型（startsWith 判据）。
            badgeSample: (() => {
                const rows = [...document.querySelectorAll('.wbo-s2-item, .wbo-mp-row, .select2-results__option')].slice(0, 60);
                const seen = new Set();
                const out = [];
                const push = (badge) => {
                    if (seen.has(badge)) return;
                    seen.add(badge);
                    const cs = getComputedStyle(badge);
                    const renderedText = String(badge.innerText || badge.textContent || '').trim();
                    out.push({
                        text: String(badge.getAttribute('title') || renderedText),
                        renderedText,
                        clientWidth: Math.round(badge.clientWidth),
                        scrollWidth: Math.round(badge.scrollWidth),
                        truncated: badge.scrollWidth > badge.clientWidth + 1,
                        textOverflow: cs.textOverflow,
                        textAlign: cs.textAlign,
                        justifyContent: cs.justifyContent,
                        badgeWidth: Math.round(badge.getBoundingClientRect().width),
                    });
                };
                for (const row of rows) {
                    for (const badge of [...row.querySelectorAll('.wbo-s2-badge, .wbo-origin-badge')].slice(0, 2)) push(badge);
                }
                // 当前视图没有行徽章时，退回全文档采样（徽章可能在其它已渲染容器里）。
                for (const badge of [...document.querySelectorAll('.wbo-s2-badge, .wbo-origin-badge')].slice(0, 12)) push(badge);
                return out.slice(0, 24);
            })(),
            charRows: (() => {
                const rows = [...document.querySelectorAll('.wbo-s2-char-row, #wbo-mp-list .wbo-mp-char-sec .wbo-mp-row')].slice(0, 16);
                const heights = rows.map((row) => Math.round(row.clientHeight));
                return { heights, spread: heights.length ? Math.max(...heights) - Math.min(...heights) : 0 };
            })(),
            actions,
            errors,
            ui: _diag.ui,
            ime: _diag.ime,
            scriptFlips: _diag.scriptFlips,
            themeFlips: _diag.themeFlips,
            dom: diagDomSnapshot(),
            trace: _diag.trace,
            traceTotal: _diag.traceTotal,
            traceTruncated: _diag.traceTotal > _diag.trace.length,
            stages: _diag.stages,
            consistency: diagConsistencyCheck(cls, settings),
            pinProbe: _diag.pinProbe,
            highlights: _diag.highlights,
            nativeEntries: (() => {
                const native = collectNativeEntryDiagnostics();
                // W5-①：nativeEntries.rowGeometry 曾有恒 null 的旧副本；统一用本报告同一快照。
                if (native && typeof native === 'object') {
                    native.rowGeometry = { picker: liveGeometry.picker || {}, desktop: desktopGeometry };
                    // W6：开关关闭时，absentBecause 必须明确写 switch-off（不让旧刷新留下的 no-container 冒充）。
                    if (settings.foreignDropdownBar !== true && native.foreignGrouping) {
                        native.foreignGrouping.absentBecause = 'switch-off';
                        native.foreignGrouping.disabled = 'off';
                        native.foreignGrouping.parity = { reason: 'absent', absentBecause: 'switch-off' };
                    }
                }
                return native;
            })(),
            nativeSnapshots: _diag.nativeSnapshots,
            dropdownInstances: (() => {
                const instances = { ...(_diag.dropdownInstances || {}) };
                const liveRoles = new Set();
                for (const [role, selector] of [['primaryGlobal', '.wbo-global-dd-bar'], ['foreignGlobal', '.wbo-foreign-dd-bar'],
                    ['enhancedGlobal', '[data-wbo-popover-role="global"] .wbo-pop-filter-bar'], ['enhancedEditor', '[data-wbo-popover-role="editor"] .wbo-pop-filter-bar'],
                    ['editor', '.select2-dropdown[data-wbo-instance-role="editor"] .wbo-dd-filter-bar, [data-wbo-editor-picker] .wbo-pills-rail']]) {
                    const bar = document.querySelector(selector);
                    if (bar?.getClientRects().length) {
                        liveRoles.add(role);
                        const toolbar = readDropdownToolbar(bar);
                        updateDropdownInstance(role, { toolbar });
                        instances[role] = { ...instances[role], toolbar };
                        if (role === 'editor' && bar.closest('.wbo-mp-popover')) {
                            const list = bar.closest('.wbo-mp-popover').querySelector('#wbo-mp-list');
                            const characterRows = { layout: list.dataset.wboCharacterLayout,
                                rows: [...list.querySelectorAll('.wbo-mp-character-row')].map(row => {
                                    const line = selector => {
                                        const el = row.querySelector(selector), range = document.createRange();
                                        range.selectNodeContents(el);
                                        const { top, left, width, height } = el.getBoundingClientRect();
                                        return { top, left, width, height, lineHeight: getComputedStyle(el).lineHeight,
                                            lines: [...range.getClientRects()].map(rect => ({ top: rect.top, height: rect.height })) };
                                    };
                                    return { source: row.closest('.wbo-mp-bare-sec') ? 'top-block' : 'character-group',
                                        clientHeight: row.clientHeight, scrollHeight: row.scrollHeight,
                                        title: line('.wbo-mp-row-title'), subtitle: line('.wbo-mp-row-sub') };
                                }) };
                            updateDropdownInstance(role, { characterRows });
                            instances[role] = { ...instances[role], characterRows };
                        }
                        if (role.startsWith('enhanced')) {
                            const root = bar.closest('[data-wbo-popover-role]');
                            const fold = root._wboEnhancedFold;
                            const section = fold && [...root.querySelectorAll('.wbo-pop-section')].find(el => el.dataset.wboDdGroup === fold.gid);
                            const rows = section ? [...section.querySelectorAll('.gr-option')] : [];
                            const rowsVisible = rows.filter(el => el.getClientRects().length).length;
                            const scroller = root.querySelector('.gr-options') || root;
                            const sample = { instanceId: ensureDropdownInstanceId(root), role: root.dataset.wboPopoverRole,
                                activePill: root._wboPopState?.getActivePillId(), fold: fold || null,
                                foldResult: fold ? { gid: fold.gid, rowsTotal: rows.length, rowsHidden: rows.length - rowsVisible, rowsVisible,
                                    pxEffective: scroller.clientHeight, headIcon: section && sampleFoldIcon(section.querySelector('.wbo-dd-group-head')) } : null,
                                background: readDropdownBackground(root, root.querySelector('.gr-options-container') || root),
                                toolbar };
                            updateDropdownInstance(role, sample);
                            instances[role] = { ...instances[role], ...sample };
                        }
                    }
                }
                // R11: report the closed state and the pre-close frame separately, keyed by role.
                const themeNow = themeIdentity(getPowerUserSettings()?.theme || null);
                const themeNowLabel = themeLabel(getPowerUserSettings()?.theme || null);
                for (const [role, snapshot] of Object.entries(_diag.lastOpenSnapshots || {})) {
                    if (!snapshot) continue;
                    instances[role] = {
                        ...instances[role],
                        currentState: liveRoles.has(role) ? 'open' : 'closed',
                        lastOpenSnapshot: snapshot,
                        lastOpenSnapshotAgeMs: Math.max(0, Date.now() - snapshot.at),
                        lastOpenSnapshotTheme: snapshot.theme?.key ?? snapshot.theme ?? null,
                        themeNow,
                        themeNowLabel,
                        staleTheme: Boolean(themeNow && snapshot.theme?.key && themeNow !== snapshot.theme.key),
                    };
                }
                return instances;
            })(),
            dropdownOpenSnapshots: Object.fromEntries(Object.entries(_diag.lastOpenSnapshots || {}).map(([role, snapshot]) => [
                role, snapshot ? { ...snapshot, ageMs: Math.max(0, Date.now() - snapshot.at) } : null,
            ])),
            editorEntrypoints: readEditorEntrypoints(),
            globalOpenAttempts: _diag.globalOpenAttempts || [],
            // The press → release → click sequence of the row buttons, oldest first. This is the
            // only place that can prove a click was never dispatched at all.
            nativeGestures: _diag.nativeGestures,
            nativeGestureSeq: _diag.gestureSeq,
            // Row clicks we could not map to an action (a renamed host build shows up here).
            nativeUnresolved: _diag.nativeUnresolved,
            /** How many times hidden options were put back; >0 means the selects moved mid-click. */
            restoreRuns: _diag.restoreRuns,
            /** `{applied:'ok'|'mismatch'}` of our own in-dialog target picker (see nativeEntries). */
            lastPickerWrite: _diag.lastPickerWrite,
            runStats: _diag.runStats,
            runs: { decorate: _diag.decorateRuns, searchLayout: _diag.searchLayoutRuns, foreignRowsUpgraded: _diag.foreignRowsUpgraded },
            enhancedScript: { active: enhancedActive, mode: settings.enhancedScriptMode || 'auto', ...enhancedSignals },
            ua: String(globalThis.navigator?.userAgent || ''),
        }, null, 2);
    }
    // Compact mode: ONE small payload with only what the 移动/复制 / 行内按钮 reports need, so a
    // phone user can always copy or download it (the full dev JSON is ~200 KB and often cannot be
    // exported on mobile at all).
    // 自检模式：一屏纯文本，够用户在手机上自己看完，也够直接贴给我。
    if (mode === 'check') {
        try {
        const lines = [];
        const caps = (() => {
            try {
                const supports = (prop, value) => Boolean(globalThis.CSS?.supports?.(prop, value));
                return `color-mix=${supports('color', 'color-mix(in srgb, red, blue)') ? 1 : 0} :has=${supports('selector(:has(*))') ? 1 : 0} content-visibility=${supports('content-visibility', 'auto') ? 1 : 0}`;
            } catch { return 'unknown'; }
        })();

        lines.push(`WBO 自检 v${env.pluginVersion} | ${env.host} ${env.stVersion} | ${env.browser}/${env.os} | ${env.viewport} | 渲染 ${env.renderPath}`);
        lines.push(`能力 ${caps}`);

        lines.push(describeRenderTakeover(readRenderTakeover(), env));
        lines.push(`残留 ${(() => { const list = collectStrayWboNodes(); return list.length ? list.join(' ; ') : '无'; })()}`);
        lines.push(`数据 书${counts.books} 组${counts.groups} 挂载${counts.mounted} 角色书${counts.charBooks}`);
        lines.push(describePickerBoxStats(collectPickerBoxStats()));
        lines.push(`限展开 ${(() => { const lim = _diag.dropdownLimit; return lim ? `${lim.raw}→${lim.resolved} 分组${lim.sections} 展开${lim.expanded} 收起${lim.collapsed} 列表${lim.listH}/${lim.scrollH}` : '未打开过'; })()}`);
        lines.push(`下拉 ${_diag.lastRenderPath || '未打开过'} 分组头=${document.querySelectorAll('.wbo-dd-group-head').length} 外来分组=${document.querySelectorAll('[data-wbo-foreign-head=\"1\"]').length}`);
        const crumbs = (() => { try { return readCrumbs().slice(-8); } catch { return []; } })();
        lines.push(`崩溃面包屑 ${crumbs.length ? crumbs.join(' → ') : '（无）'}` + ` raw=${(() => { try { return String(globalThis.localStorage?.getItem('wbo:crumbs:v1') || '').length; } catch { return -1; } })()}`);
        const jsErrors = (() => { try { return _errorLog.slice(-3).map((item) => `${item.kind}:${item.message}`); } catch { return []; } })();
        lines.push(`页面报错 ${jsErrors.length ? jsErrors.join(' | ') : '无'}`);
        const stats = readDiagStats();
        if (stats.search) {
            const s = stats.search;
            lines.push(`搜索 上次 词长${s.queryLen} 扫描${s.scanned}/${s.total}本 命中书${s.hitBooks} 条目${s.hits} 页${s.pages} 上限${s.capped ? 'HIT' : 'no'}`);
        }
        if (stats.chat) {
            const c = stats.chat;
            lines.push(`聊天 上次 owners=${c.owners} 档=${c.chats} 节选=${c.snippets} ${c.opened ? '已打开' : c.failed ? '打开失败' : ''}`);
        }
        const geo = noteModalGeometry();
        if (geo.length) lines.push('窗口 ' + geo.map((m) => `${m.cls}:${m.w}x${m.h}@${m.x},${m.y}`).join(' | '));
        const store = readStorageFootprint();
        lines.push(`启动 boot=${readStartupMarks().boot ?? '-'}ms ready=${readStartupMarks().ready ?? '-'}ms 差=${readStartupMarks().bootToReady ?? '-'}ms 样式表=${readStartupMarks().styleSheets}`);
        lines.push(`存储 我们的键${store.keys}个 ${store.kb}KB ${store.names.join(',')}`);
        lines.push(`宿主 TT=${(globalThis.__TAURITAVERN_HOST__?.kind || 'n/a')} 安全模式=${globalThis.__TAURITAVERN_SAFE_MODE__ ? 1 : 0}`);
        return lines.join('\n');
        } catch (err) {
            // 自检本身出错也要给出能看的一行，绝不返回空串（否则界面只会说"未就绪"）。
            return `WBO 自检 v${env.pluginVersion} | 生成失败: ${String(err?.message || err).slice(0, 120)}`;
        }
    }
    if (mode === 'compact') {
        const native = collectNativeEntryDiagnostics();
        const pickAction = (action) => (action ? {
            l: String(action.label || '').slice(0, 12),
            ch: action.changed ? 1 : 0,
            row: `${action.rowUid ?? '-'}@${action.rowIndex ?? -1}`,
            set: action.rowSetChanged ? 1 : 0,
            det: `${action.detachedBefore}->${action.detachedAfter}`,
            opt: `${action.optionsBefore}->${action.optionsAfter}`,
            gopt: `${action.globalOptionsBefore}->${action.globalOptionsAfter}`,
            add: String(action.domAdded || '').slice(0, 24),
            toast: action.toast,
            err: action.errorsGained,
            attrs: action.attrsRepaired ?? 0,
            seq: action.gesture?.sequence || '',
            click: String(action.gesture?.click || '').split('|').slice(-3).join('|'),
            dlg: action.dialog ? {
                btn: action.dialog.button,
                i: `${action.dialog.buttonIndex}/${action.dialog.buttonCount}`,
                rows: `${action.dialog.start?.rows}->${action.dialog.end?.rows}`,
                set: action.dialog.rowSetChanged ? 1 : 0,
                tgt: (action.dialog.start?.dialogSelects || [])
                    .map((sel) => `${sel.value || 'EMPTY'}@${sel.index}/${sel.options}${sel.inRange === false ? '!' : ''}`)
                    .join(' '),
                trig: action.dialog.enhancedTrigger,
            } : null,
        } : null);
        return JSON.stringify({
            v: env.pluginVersion,
            env: [env.host, env.stVersion, env.os, env.viewport, env.mobileViewport ? 'mobile' : 'desktop', env.renderPath].join('|'),
            compat: env.compatDropdownScript,
            flags: {
                showCharBooks: Boolean(settings.showCharBooks),
                hideCharBooksByDefault: Boolean(settings.hideCharBooksByDefault),
                scriptMode: settings.enhancedScriptMode || 'auto',
            },
            counts: { books: counts.books, charBooks: counts.charBooks, groups: counts.groups },
            // 第三方世界书优化脚本有没有接管渲染（一行结论；见 describeRenderTakeover）。
            takeover: describeRenderTakeover(readRenderTakeover(), detectDiagnosticEnv()),
            native: {
                rows: native.rows,
                listPresent: native.listPresent,
                actionButtons: native.actionButtons,
                probeKind: native.probeKind,
                obscuredBy: native.probeObscuredBy,
                pager: native.pager,
                editorOptions: native.editorOptions,
                globalOptions: native.globalOptions,
                detachedOptions: native.detachedOptions,
                ctxWorlds: native.ctxWorlds,
                ctxSource: native.ctxWorldsSource,
                rowIds: native.rowIds,
                // Rendered head order (the field that pinpoints 「文风 → 全局块」 style complaints).
                groupOrder: native.groupOrder,
                // Where each head actually sits (id:position:offsetFromListTop) — the geometry
                // field, because DOM order has been green while the title scrolled away.
                sticky: native.sticky,
                stickyScrollTop: native.stickyScrollTop,
                // Third-party worldbook dropdown compat: whether our blind grouper found a root,
                // matched rows and inserted headings. This is the field that answers
                // 「全局这里跟世界书优化冲突、不显示分组」 on a phone.
                foreignGrouping: native.foreignGrouping,
                foreignWorldbook: native.foreignWorldbook,
                caps: env.caps,
                jsErrors: env.jsErrors,
                partial: native.partial,
                errors: native.errors,
            },
            actions: (_diag.nativeActions || []).slice(-3).map(pickAction),
            gestures: (_diag.nativeGestures || []).slice(-3).map((record) => gestureSummary(record)),
            picker: _diag.lastPickerWrite,
            unresolved: (_diag.nativeUnresolved || []).slice(-2),
            trace: _diag.trace.slice(-14),
            errors: errors.slice(-3),
        });
    }
    // 精炼诊断（用户 2026-11-30 定的第三种格式）：只报环境与判定 + 最近两条动作的手势摘要。
    // 体积目标 < 1 KB，手机上一定能复制出来；条目/结构轨迹在「详细诊断」里，
    // 而 `compact`（4 KB 结构版）保留为内部排查格式，不出现在任何用户菜单。
    if (mode === 'env') {
        try {
            const takeover = describeRenderTakeover(readRenderTakeover(), env);
            const lines = [];
            lines.push(`WBO 精炼 v${env.pluginVersion} | ${env.host} ST ${env.stVersion}`
                + ` | ${env.browser}/${env.os} | ${env.viewport} | ${env.mobileViewport ? 'mobile' : 'desktop'}`);
            // 设备专项：TT（TauriTavern）套壳 WebView 的滚动/焦点行为与普通浏览器不同；
            // 安卓与 iOS 的合成 click、滚动条、软键盘行为也不一样，必须一行看清。
            {
                const ua = String(globalThis.navigator?.userAgent || '');
                const plat = /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
                    : /Android/i.test(ua) ? 'Android'
                        : /Windows/i.test(ua) ? 'Windows'
                            : /Macintosh/i.test(ua) ? 'macOS' : 'other';
                const coarse = (() => { try { return globalThis.matchMedia?.('(pointer: coarse)')?.matches ? 1 : 0; } catch { return 0; } })();
                const ttSafe = (() => { try { return globalThis.__TAURITAVERN_SAFE_MODE__ ? 1 : 0; } catch { return 0; } })();
                const ttVer = (() => { try { return String(globalThis.__TAURITAVERN_HOST__?.version || env.tauriVersion || ''); } catch { return ''; } })();
                // 版本检测（用户 2026-11-30 要求）：ST 是 1.19 还是 1.14、TT 是 2.5 还是 2.4，
                // 这两个数字决定了滚动/焦点/选择器的行为差异，报告里必须一眼能读到。
                const stVer = (() => {
                    const raw = String(env.stVersion || '');
                    const m = raw.match(/(\d+\.\d+(?:\.\d+)?)/);
                    return m ? m[1] : (raw || '-');
                })();
                const ttFull = (() => {
                    const ua = String(globalThis.navigator?.userAgent || '');
                    const fromUa = ua.match(/(?:TauriTavern|Tauri)\s*[/ ]?(\d+\.\d+(?:\.\d+)?)/i);
                    return String(ttVer || fromUa?.[1] || '');
                })();
                const ttMinor = (() => {
                    const m = ttFull.match(/^(\d+\.\d+)/);
                    return m ? m[1] : '';
                })();
                lines.push(`设备 TT=${isTauriTavern() ? 1 : 0} ST=${stVer} TT版=${ttFull || '-'}(${ttMinor || '-'}) 平台=${plat} 指针=${coarse ? 'coarse' : 'fine'} 视口=${globalThis.innerWidth || 0}x${globalThis.innerHeight || 0}@${globalThis.devicePixelRatio || 1}x 安全模式=${ttSafe}`);
            }
            lines.push(`能力 color-mix=${globalThis.CSS?.supports?.('color', 'color-mix(in srgb, red, blue)') ? 1 : 0}`
                + ` :has=${globalThis.CSS?.supports?.('selector(:has(*))') ? 1 : 0}`
                + ` content-visibility=${globalThis.CSS?.supports?.('content-visibility', 'auto') ? 1 : 0}`
                + ` | 美化脚本 ${enhancedActive ? '有' : '无'}(${settings.enhancedScriptMode || 'auto'})`);
            lines.push(takeover);
            {
                const recent = _dropdownOpenLog.slice(-2);
                const summary = recent.map((item) => `${item.isPrimary ? '主' : '克隆'}`
                    + `[bar${item.bars}/pill${item.pills}/head${item.groupHeads}/row${item.rows}]`).join(' ');
                lines.push(`下拉 ${recent.length}个: ${summary || '未记录'}`);
            }
            {
                const lim = _diag.dropdownLimit;
                lines.push(`限展开 ${lim ? `${lim.raw}→${lim.resolved}${lim.mobile ? '组(手机)' : '组'} 分组${lim.sections} 展开${lim.expanded} 收起${lim.collapsed} 列表${lim.listH}/${lim.scrollH}` : '未打开过'}${lim?.cap ? ` | 限高 mode=${lim.cap.mode || 'fit'} contentH=${lim.cap.contentH || 0} block=${lim.cap.expandedBlock || '-'} boxH=${lim.cap.pxEffective || lim.cap.px || lim.cap.boxH || 0} px=${lim.cap.px || 0} rowH=${lim.cap.rowH || 0} N=${lim.cap.capGroups || 0} target=${lim.cap.px || 0} actual=${lim.cap.pxEffective || 0} rowsVisible=${lim.cap.rowsVisible || 0} minPx=${lim.cap.minPx || 0} floorApplied=${lim.cap.pxFloorApplied ? 1 : 0} blankRows=${lim.cap.blankRows || 0} rowHeights=${(lim.cap.rowHeights || []).join('/')} capPx=${lim.cap.capPx || 0} listH=${lim.cap.listH || 0} containerH=${lim.cap.containerH || 0} firstRow=${String(lim.cap.firstBookRowClass || '').slice(0, 40)}${lim.cap.hostCss ? ` hostCss=${JSON.stringify(lim.cap.hostCss)}` : ''}` : ''}`);
            }
            {
                const f = _diag.pickerOpenFocus;
                lines.push(`开框聚焦 ${f ? `${f.source}→${f.active}${f.isSearchInput ? '(搜索框)' : ''} 值长${f.valueLen} 手机${f.mobile ? 1 : 0}` : '未记录'}`);
            }
            lines.push(`数据 书${counts.books} 组${counts.groups} 挂载${counts.mounted} 角色书${counts.charBooks} 未分组${counts.ungrouped}`
                + ` | 角色书显隐 ${settings.showCharBooks ? '显示' : '隐藏'}`);
            {
                const ep = _diag.editorPill;
                if (ep) lines.push(`下拉记忆 saved=${ep.saved} settings=${ep.fromSettings ? 1 : 0} chosen=${ep.chosen} why=${ep.why} optgroups=${ep.optgroups} sections=${ep.sections}`);
            }
            {
                const trail = Array.isArray(_diag.heightTrail) ? _diag.heightTrail.slice(-6) : [];
                lines.push(`高度轨迹 ${trail.length ? trail.map((t) => ` ${t.action}:${t.view}:${t.target}->${t.actual}${t.gatedBy ? `(${t.gatedBy})` : ''}`).join(' | ') : '未记录'}`);
            }
            {
                const fav = _diag.favorites;
                if (fav) lines.push(`已收藏 pinned=${fav.pinnedTotal} rows=${fav.rowsRendered} body=${fav.bodyRendered ? 1 : 0} bodyH=${fav.bodyH} px=${fav.px} contentH=${fav.contentH}`);
            }
            // 面板几何：多出来的线 / 空白带（只报数字）
            lines.push(describePickerBoxStats(collectPickerBoxStats()));
            // 「动作」= 最近两次按压的手势摘要（down>up>click / 位移像素 / 丢失的 click / <select> 是否抖了），
            // 这是"点了没反应"唯一能在 0.5 KB 里带出来的证据。原生动作按钮的标签附在后面（有才写）。
            const compactGesture = (record) => {
                const g = gestureSummary(record);
                if (!g) return null;
                const bits = [g.sequence];
                bits.push(`mv${g.movedPx ?? '-'}`);
                if (g.miss) bits.push(`miss=${g.miss}`);
                if (g.selectsMoved) bits.push('selectsMoved');
                if (g.covered) bits.push('covered');
                if (g.ownOverlay) bits.push('ownOverlay');
                if (g.row && g.row !== '-') bits.push(`row=${g.row}`);
                return bits.filter(Boolean).join('|');
            };
            const recentGestures = (_diag.nativeGestures || []).slice(-2).map(compactGesture).filter(Boolean);
            const recentLabels = (_diag.nativeActions || []).slice(-2)
                .map((action) => String(action?.label || '').slice(0, 12)).filter(Boolean);
            let actionLine = recentGestures.length ? recentGestures.join(' ; ') : '（本机还没在条目区按过）';
            if (recentLabels.length) actionLine += ` ; 按钮=${recentLabels.join(',')}`;
            lines.push(`动作 ${actionLine}`);
            const strays = collectStrayWboNodes();
            lines.push(`残留 ${strays.length ? strays.join(' ; ') : '无'}`);
            const lastError = (env.jsErrors || []).slice(-1)[0];
            lines.push(`报错 ${lastError ? `${lastError.kind}:${String(lastError.message).slice(0, 60)}` : '无'}`);
            return lines.join('\n');
        } catch (err) {
            return `WBO 精炼 v${env.pluginVersion} | 生成失败: ${String(err?.message || err).slice(0, 120)}`;
        }
    }
    return [
        `世界书分组 WBO v${env.pluginVersion}`,
        `宿主 ${env.host} | ST ${env.stVersion}`,
        `环境 ${env.browser} / ${env.os} / ${env.viewport} / ${env.mobileViewport ? 'mobile' : 'desktop'}`,
        `渲染 ${env.renderPath} | 外来行升级 ${counts.foreignRowsUpgraded}`,
        `美化脚本 ${enhancedActive ? '有' : '无'}(${settings.enhancedScriptMode || 'auto'}) | 原生分组 ${settings.showNativeOptgroups ? 'true' : 'false'}`,
        `数据 书${counts.books} 组${counts.groups} 收藏${counts.pinned} 挂载${counts.mounted} 角色书${counts.charBooks} 未分组${counts.ungrouped}`,
        `标题 ${titleStats.mode} | 缺归属${charWithoutOwner} 原名${charTitleIsFileName} 副标题${charWithSubtitle}`,
        `下拉 折叠记忆${counts.collapsedMemory} 隐藏重复${counts.hiddenDupeRows} 搜索/胶囊${counts.searchBlocks}`,
        `渲染计数 s2行${dom.s2Options ?? 0}/${dom.s2OptionsVisible ?? 0} gr行${dom.grOptions ?? 0}/${dom.grOptionsVisible ?? 0} 搜索头${dom.searchHead ?? 0} 装饰${_diag.decorateRuns}`,
        `输入法 组合${_diag.ime.compositionStart}/${_diag.ime.compositionEnd} 失焦${_diag.ime.blur}(打字中${_diag.ime.blurDuringComposition})` + (env.tauriVersion ? ` | Tauri ${env.tauriVersion}` : ''),
        // Quick checks: what a support reply needs first — does the title pipeline work, does the
        // globals block exist, and did the script/theme flip mid-session.
        `快检 角色书名${titleStats.charTitleIsFileName === 0 ? '正常' : '异常' + titleStats.charTitleIsFileName}`
            + ` 全局块${([..._diag.trace].reverse().find((line) => line.startsWith('enh-globals:block')) || 'enh-globals:block=?').replace('enh-globals:block=', '=')}`
            + ` 脚本${_diag.scriptFlips.length ? _diag.scriptFlips.join('→') : '稳定'}`
            + ` 主题切换${_diag.themeFlips.length}`,
        `最近操作 ${actions.slice(-4).join(' > ') || '无'}`,
        (() => {
            const native = collectNativeEntryDiagnostics();
            const lastAction = _diag.nativeActions[_diag.nativeActions.length - 1];
            const lastGesture = gestureSummary(_diag.nativeGestures[_diag.nativeGestures.length - 1]);
            return `原生条目 分组${native.entryGroupsEnabled ? '开' : '关'}`
                + ` 列表${native.listPresent ? ('有' + (native.drawerOpen === false && (native.rows ?? 0) === 0 ? '(未打开)' : '') + '行' + (native.rows ?? 0)) : '无'}`
                + (native.rowDetection ? `(uid${native.rowDetection.withUid}/entry${native.rowDetection.worldEntry}/child${native.rowDetection.directChildren})` : '')
                + ` 行按钮${(native.rowButtons?.[0] || []).length}`
                + (native.actionButtons ? ` 动作钮${native.actionButtons.visible}/${native.actionButtons.total}` : '')
                + ` 命中${native.hitOwnsButton === undefined ? '未测' : (native.hitOwnsButton ? '按钮' : native.hitClass || 'none')}`
                + (native.probeKind === 'action' && native.probeObscuredBy && native.probeObscuredBy !== 'none'
                    ? ` 遮挡${native.probeObscuredBy === 'self' ? '自家' : '外部'}`
                    : '')
                + (native.rowIds ? ` 行集${native.rowIds.count}#${native.rowIds.hash}` : '')
                + (native.pager?.present ? ` 页${native.pager.page}/每页${native.pager.pageSize}` : '')
                + ` 已隐藏${native.detachedOptions ?? 0}`
                // The gesture line is the fastest read: down>up>click means the host got the event,
                // NO-CLICK means the browser never dispatched it (or the node was gone).
                + (lastGesture ? ` 事件${lastGesture.sequence}` : '')
                + (lastGesture?.covered ? ' 覆盖1' : '')
                + (lastAction ? ` 最近动作${lastAction.label}`
                    + `(${lastAction.before}→${lastAction.after}`
                    + `${lastAction.rowSetChanged ? ',集合变' : ',集合不变'}`
                    + `,${lastAction.changed ? '生效' : '无效'})` : '');
        })(),
        `错误 ${errors.length}`
            + (() => {
                const partial = _diag.nativeSnapshots.filter((snap) => snap.partial || snap.error).length;
                return partial ? ` 采集缺段${partial}` : '';
            })()
            + (_diag.nativeUnresolved.length > 0 ? ` 漏识别${_diag.nativeUnresolved.length}` : ''),
    ].join('\n');
}

function globalSelect2Matcher(params, data) {
    // Searching must look across every group, not only inside the active pill: the hits are
    // regrouped afterwards into 「搜索匹配到的世界书」.
    const term = String(params?.term ?? '').trim();
    if (term) return customSelect2Matcher(params, data);
    const meta = _latestClassification?.byName?.get(String(data.text ?? '').trim());
    return data.element?.selected || matchesGlobalDropdownGroup(meta, _activeGlobalPillId)
        ? customSelect2Matcher(params, data) : null;
}

/**
 * Build Select2 `templateResult` DOM node showing clean alias/character name,
 * optional muted original author title, group pill, and optional `当前编辑` badge.
 * @param {any} state
 * @param {{ showGroupPill: boolean, showEditingBadge?: boolean }} opts
 */
function renderSelect2OptionResult(state, { showGroupPill, showEditingBadge = false }) {
    if (!state.id) return state.text; // placeholder or optgroup header
    const realName = String(state.text ?? '').trim();
    const meta = _latestClassification?.byName?.get(realName);
    if (!meta) return state.text;

    const $ = globalThis.jQuery;
    if (!$) return state.text;

    const hasCustomGroups = (_latestClassification?.customGroups?.length || 0) > 0;
    // Mirror rows never carry the 当前编辑 badge, even if Select2 re-renders them.
    const isMirrorRow = Boolean(state.element?.closest?.('li.wbo-dd-global-mirror'));
    const isEditing = !isMirrorRow && showEditingBadge && realName === editingWorldForRender();
    const editingBadge = isEditing
        ? '<span class="wbo-s2-badge is-editing" data-wbo-ui="1" data-wbo-editing-badge="1">当前编辑</span>'
        : '';
    // The ordinary editor dropdown marks books that are already mounted as globals.
    const globalBadge = showEditingBadge && mountedGlobalsForRender().has(realName)
        ? '<span class="wbo-s2-badge is-global" data-wbo-ui="1" data-wbo-global-badge="1">已全局</span>'
        : '';
    const groupBadge = showGroupPill && (hasCustomGroups || meta.isInCharGroup)
        ? `<span class="wbo-s2-badge${meta.isInCharGroup ? ' is-char' : ''}" title="${escHtml(meta.groupName)}">${escHtml(meta.groupName)}</span>`
        : '';
        const subHtml = meta.subtitle
        ? `<span class="wbo-s2-sub" data-wbo-book-label="${escHtml(meta.subtitle)}" title="${escHtml(meta.realName)}">${escHtml(meta.subtitle)}</span>`
        : '';
    const isPinned = Boolean(meta.isPinned);
    const pinBtnHtml = `<button type="button" class="wbo-s2-pin-btn${isPinned ? ' is-pinned' : ''}" data-pin-world="${escHtml(meta.realName)}" title="${isPinned ? '取消收藏' : '收藏世界书'}" aria-pressed="${isPinned ? 'true' : 'false'}">${isPinned ? '★' : '☆'}</button>`;

    return $(`
        <span class="wbo-s2-item${meta.isInCharGroup ? ' wbo-s2-char-row' : ''}" data-wbo-world="${escHtml(meta.realName)}" title="${escHtml(meta.realName)}">
            <span class="wbo-s2-main">
                <span class="wbo-s2-title">${escHtml(meta.primaryTitle)}</span>
                ${subHtml}
            </span>
            <span class="wbo-s2-right">
                ${groupBadge}
                ${editingBadge}
                ${globalBadge}
                ${pinBtnHtml}
            </span>
        </span>
    `);
}

/**
 * Build Select2 `templateSelection` for `#world_editor_select` (single select).
 * Returns a plain string so the native single-line selection box, clear icon,
 * and dropdown arrow layout remain 100% untouched across all themes.
 * @param {any} state
 */
function renderEditorSelect2Selection(state) {
    if (!state.id) return state.text;
    const realName = String(state.text ?? '').trim();
    const meta = _latestClassification?.byName?.get(realName);
    if (!meta) return state.text;
    return meta.primaryTitle;
}

/**
 * Build a map of `worldName -> String(index)` from authoritative SillyTavern
 * `world_names` (never from DOM-only fallback when options may be detached).
 * @returns {Map<string, string>}
 */
function getLiveWorldIndexMap() {
    const ctx = getHostContext();
    let liveList = null;
    if (typeof ctx?.getWorldInfoNames === 'function') {
        const arr = ctx.getWorldInfoNames();
        if (Array.isArray(arr) && arr.length > 0) liveList = arr;
    }
    if (!liveList && Array.isArray(ctx?.world_names) && ctx.world_names.length > 0) {
        liveList = ctx.world_names;
    }
    if (!liveList) {
        const probe = '__wbo_live_probe__';
        const probed = getWorldNames([probe]);
        if (Array.isArray(probed) && probed.length > 0 && !probed.includes(probe)) {
            liveList = probed;
        }
    }
    const map = new Map();
    if (Array.isArray(liveList)) {
        liveList.forEach((name, idx) => {
            const clean = String(name ?? '').trim();
            if (clean && !map.has(clean)) map.set(clean, String(idx));
        });
    }
    return map;
}

/**
 * Re-sync `<option>.value` on attached options and detached map entries against
 * live `world_names` indices and deduplicate stale duplicate `<option>`s.
 * @param {HTMLSelectElement} selectEl
 * @param {Map<string, HTMLOptionElement> | null} [detachedMap=null]
 */
function syncSelectOptionsWithLiveWorldNames(selectEl, detachedMap = null) {
    if (!(selectEl instanceof HTMLSelectElement)) return;
    const liveIndexMap = getLiveWorldIndexMap();
    const byName = new Map();
    const currentSelectedVal = selectEl.value;
    let clearedSelectedStale = false;
    for (const opt of Array.from(selectEl.querySelectorAll('option'))) {
        if (opt.value === '') continue;
        const name = (opt.textContent || '').trim();
        if (!name) continue;
        const liveVal = liveIndexMap.get(name);
        if (liveIndexMap.size > 0 && liveVal === undefined) {
            if (opt.selected || (currentSelectedVal !== '' && opt.value === currentSelectedVal)) {
                opt.selected = false;
                clearedSelectedStale = true;
                if (selectEl.id === 'world_editor_select' && _currentlyEditingWorld === name) {
                    _currentlyEditingWorld = null;
                    _pendingClearedEditingWorld = true;
                }
            }
            opt.remove();
            continue;
        }
        if (liveVal !== undefined && opt.value !== liveVal) {
            opt.value = liveVal;
        }
        const prev = byName.get(name);
        if (prev) {
            if (opt.selected && !prev.selected) {
                prev.remove();
                byName.set(name, opt);
            } else {
                opt.remove();
            }
        } else {
            byName.set(name, opt);
        }
    }
    if (clearedSelectedStale && !selectEl.multiple) {
        selectEl.value = '';
    }
    if (detachedMap instanceof Map) {
        for (const [name, opt] of [...detachedMap.entries()]) {
            if (byName.has(name)) {
                detachedMap.delete(name);
                continue;
            }
            if (liveIndexMap.size > 0) {
                const liveVal = liveIndexMap.get(name);
                if (liveVal === undefined) {
                    detachedMap.delete(name);
                } else if (opt && opt.value !== liveVal) {
                    opt.value = liveVal;
                }
            }
        }
    }
}

/**
 * Restore all detached options back into a `<select>` and unwrap ALL `<optgroup>`s
 * so leftover or foreign empty group headers never remain.
 * @param {HTMLSelectElement} selectEl
 * @param {Map<string, HTMLOptionElement>} detachedMap
 */
function restoreSelectOptions(selectEl, detachedMap) {
    const optgroups = Array.from(selectEl.querySelectorAll('optgroup'));
    if (optgroups.length > 0) {
        const unwrapFrag = document.createDocumentFragment();
        for (const grp of optgroups) {
            while (grp.firstChild) {
                unwrapFrag.appendChild(grp.firstChild);
            }
            grp.remove();
        }
        selectEl.appendChild(unwrapFrag);
    }

    // Collect existing option texts to avoid duplicates after upstream `updateWorldInfoList`
    const existingByText = new Map();
    selectEl.querySelectorAll('option').forEach((opt) => {
        if (opt.value === '') return;
        const name = (opt.textContent || '').trim();
        if (!name) return;
        const prev = existingByText.get(name);
        if (prev) {
            if (opt.selected && !prev.selected) {
                prev.remove();
                existingByText.set(name, opt);
            } else {
                opt.remove();
            }
        } else {
            existingByText.set(name, opt);
        }
    });

    if (detachedMap.size > 0) {
        const restoreFrag = document.createDocumentFragment();
        for (const [name, opt] of detachedMap.entries()) {
            if (!existingByText.has(name)) {
                restoreFrag.appendChild(opt);
                existingByText.set(name, opt);
            }
        }
        selectEl.appendChild(restoreFrag);
        detachedMap.clear();
    }
}

/**
 * Sort options by their numeric `value` (upstream `world_names` index) to preserve
 * native order when restoring or when not grouping.
 * @param {HTMLOptionElement[]} options
 */
function sortByNativeValue(options) {
    return options.sort((a, b) => {
        const na = Number(a.value);
        const nb = Number(b.value);
        if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
        return compareZhCn(a.textContent || '', b.textContent || '');
    });
}

/**
 * Build an O(1) rank lookup map from external-ordered sections (`UNGROUPED` last)
 * so native `<option>` sorting uses pure integer subtraction with zero string collation overhead!
 * @param {any} classification
 * @returns {Map<string, number>}
 */
function buildBookOrderRankMap(classification) {
    const rankMap = new Map();
    let idx = 0;
    for (const sec of orderSectionsForExternalDropdown(classification?.orderedSections || [])) {
        for (const b of sec.books || []) {
            if (b?.realName && !rankMap.has(b.realName)) {
                rankMap.set(b.realName, idx++);
            }
        }
    }
    return rankMap;
}

const compareAsciiKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Compute a stable signature of what `#world_info` or `#world_editor_select`
 * should contain, so we skip touching Select2 completely when nothing changed.
 */
function computeSelectSignature(selectEl, detachedMap, classification, settings, mode) {
    const liveIndexMap = getLiveWorldIndexMap();
    const allNames = [];
    const seen = new Set();
    selectEl.querySelectorAll('option').forEach((opt) => {
        if (opt.value === '') return;
        const name = (opt.textContent || '').trim();
        if (name && !seen.has(name)) {
            seen.add(name);
            const liveVal = liveIndexMap.size > 0 ? (liveIndexMap.get(name) ?? '__deleted__') : opt.value;
            allNames.push(`${name}:${opt.value}:${liveVal}:${opt.selected ? 1 : 0}`);
        }
    });
    for (const [name, opt] of detachedMap.entries()) {
        if (!seen.has(name)) {
            seen.add(name);
            const liveVal = liveIndexMap.size > 0 ? (liveIndexMap.get(name) ?? '__deleted__') : (opt?.value ?? '');
            allNames.push(`${name}:${opt?.value ?? ''}:${liveVal}:0`);
        }
    }
    allNames.sort();

    const groupSig = (classification.orderedSections || []).map((s) => `${s.id}=${s.name}`).join('|');
    const assignmentSig = Object.entries(settings.assignments || {})
        .sort(compareAsciiKey)
        .map(([k, v]) => `${k}>${v}`)
        .join('|');
    const aliasSig = Object.entries(settings.aliases || {})
        .sort(compareAsciiKey)
        .map(([k, v]) => `${k}=${v}`)
        .join('|');
    const charSig = [...classification.byName.values()]
        .filter((b) => b.isCharBound || b.primaryTitle !== b.realName)
        .map((b) => `${b.realName}:${b.primaryTitle}:${b.subtitle}`)
        .join('|');

    const foreignOptgroupCount = mode === 'editor'
        ? selectEl.querySelectorAll('optgroup:not([data-wbo-group])').length
        : 0;
    const ownOptgroupCount = mode === 'editor'
        ? selectEl.querySelectorAll('optgroup[data-wbo-group]').length
        : 0;

    const hiddenList = mode === 'global'
        ? (Array.isArray(settings.globalHiddenGroupIds) ? settings.globalHiddenGroupIds : [SPECIAL_GROUPS.CHARACTER])
        : (Array.isArray(settings.editorHiddenGroupIds) ? settings.editorHiddenGroupIds : [SPECIAL_GROUPS.CHARACTER]);
    const hiddenSig = [...hiddenList].sort().join(',');
    const pinnedSig = [...(Array.isArray(settings.pinnedBooks) ? settings.pinnedBooks : [])].sort().join(',');
    const currentChatAvatarSig = mode === 'editor' && settings.pinCurrentChatCharBookInEditor !== false
        ? (getCurrentCharacterAvatar() || '')
        : '';
    const activeGlobalSig = mode === 'editor' ? [...getActiveGlobalWorldSet()].sort().join(',') : '';

    return JSON.stringify([
        mode,
        Boolean(settings.showCharBooks),
        hiddenSig,
        pinnedSig,
        currentChatAvatarSig,
        activeGlobalSig,
        Boolean(settings.showNativeOptgroups),
        settings.charBookTitleMode,
        settings.aliasTitleMode,
        mode === 'editor' ? _currentlyEditingWorld : '',
        foreignOptgroupCount,
        ownOptgroupCount,
        groupSig,
        assignmentSig,
        aliasSig,
        charSig,
        allNames.join(','),
    ]);
}

/**
 * Patch an already-initialized Select2 instance's options IN PLACE without ever
 * calling `select2('destroy')`! This preserves native Select2 DOM, theme arrows,
 * and compatibility with other extensions with zero artifacts or flicker.
 * @param {any} $select
 * @param {Record<string, any>} patch
 * @returns {boolean} true if patched in place
 */
const _originalSelect2Options = new WeakMap();

function patchExistingSelect2InPlace($select, patch) {
    try {
        const inst = $select?.data?.('select2');
        const optsObj = inst?.options?.options;
        if (!optsObj || typeof optsObj !== 'object') return false;
        let originals = _originalSelect2Options.get(inst);
        if (!originals) {
            originals = new Map();
            _originalSelect2Options.set(inst, originals);
        }
        for (const [key, value] of Object.entries(patch)) {
            const prior = originals.get(key);
            if (!prior || optsObj[key] !== prior.applied) {
                originals.set(key, { own: Object.hasOwn(optsObj, key), value: optsObj[key], applied: value });
            } else prior.applied = value;
            optsObj[key] = value;
        }
        return true;
    } catch {
        return false;
    }
}

function restoreSelect2Options($select) {
    const inst = $select?.data?.('select2');
    const originals = _originalSelect2Options.get(inst);
    const options = inst?.options?.options;
    if (!originals || !options) return;
    for (const [key, original] of originals) {
        if (options[key] !== original.applied) continue;
        if (original.own) options[key] = original.value;
        else delete options[key];
    }
    _originalSelect2Options.delete(inst);
}

let _globalPromptObserver = null;
let _repairedGlobalPrompts = new WeakMap();
/** @type {Map<HTMLSelectElement, { field: HTMLElement, cleanup: () => void }>} */
const _splitGlobalSearchStates = new Map();

function syncSplitGlobalSearch(select = getPrimaryGlobalSelectEl()) {
    if (!isSelectElement(select)) return;
    const field = select.parentElement?.querySelector('.select2-selection .select2-search__field');
    // 手机上不论哪种模式都要屏蔽原生内联搜索：它会自动抢焦点、弹软键盘，
    // 用户还会以为在原生板块里搜索（真机 2026-11-30：merged 模式下这段没跑，所以一直弹）。
    const phoneLike = isPhoneLike();
    const split = _latestSettings?.nativeQuickActionsMode === 'split' || phoneLike;
    const previous = _splitGlobalSearchStates.get(select);
    if (split && field && previous?.field === field) return;
    previous?.cleanup?.();
    _splitGlobalSearchStates.delete(select);
    if (!split) return;
    if (!(field instanceof HTMLElement)) return;
    const selectionHost = select.parentElement;
    const before = { readOnly: field.readOnly, inputMode: field.getAttribute('inputmode') };
    field.readOnly = true;
    field.setAttribute('inputmode', 'none');
    const onFocus = () => {
        field.blur();
        pushDiagTrace('global-search:inline-focus-blocked=1');
    };
    field.addEventListener('focus', onFocus);
    const onRemove = (event) => {
        if (!(event.target instanceof Element) || !event.target.closest('.select2-selection__choice__remove')) return;
        // Select2 focuses its inline input again after unselecting a chip.
        queueMicrotask(() => { if (document.activeElement === field) field.blur(); });
    };
    selectionHost?.addEventListener('click', onRemove, true);
    _splitGlobalSearchStates.set(select, {
        field,
        cleanup: () => {
            field.removeEventListener('focus', onFocus);
            selectionHost?.removeEventListener('click', onRemove, true);
            field.readOnly = before.readOnly;
            if (before.inputMode === null) field.removeAttribute('inputmode');
            else field.setAttribute('inputmode', before.inputMode);
        },
    });
}

function syncEnhancedGlobalPrompt() {
    for (const select of getGlobalSelectEls()) {
        syncSplitGlobalSearch(select);
        if (!select.selectedOptions.length) syncGlobalPromptForSelect(select);
    }
}

function syncGlobalPromptForSelect(select) {
    if (!select || select.selectedOptions.length) return;
    const display = select.parentElement?.querySelector('.gr-select2-display[data-gr-select-id="world_info"]');
    const placeholder = display?.querySelector('.gr-select2-placeholder');
    if (!placeholder || placeholder.textContent.trim()) return;
    const inst = globalThis.jQuery?.(select)?.data?.('select2');
    const setting = inst?.options?.options?.placeholder;
    const text = (typeof setting === 'string' ? setting : setting?.text)
        || inst?.$container?.[0]?.querySelector('.select2-search__field')?.getAttribute('placeholder')
        || inst?.$container?.[0]?.querySelector('.select2-selection__placeholder')?.textContent;
    if (!text?.trim()) return;
    _repairedGlobalPrompts.set(placeholder, { before: placeholder.textContent, applied: text });
    placeholder.textContent = text;
}

function stopGlobalPromptSync() {
    for (const state of _splitGlobalSearchStates.values()) state.cleanup();
    _splitGlobalSearchStates.clear();
    _duplicateGlobalDetached.clear();
    resetGlobalSelectSignatures();
    _globalPromptObserver?.disconnect();
    _globalPromptObserver = null;
    document.querySelectorAll('.gr-select2-placeholder').forEach((placeholder) => {
        const original = _repairedGlobalPrompts.get(placeholder);
        if (original && placeholder.textContent === original.applied) placeholder.textContent = original.before;
    });
    _repairedGlobalPrompts = new WeakMap();
}

/**
 * Apply filtering and group ordering to every global multi-select.
 * NEVER uses `<optgroup>`, NEVER detaches selected options, and NEVER destroys native Select2!
 * @param {any} classification
 * @param {Record<string, any>} settings
 */
function applyGlobalWorldSelectFilter(classification, settings) {
    for (const selectEl of getGlobalSelectEls()) {
        applyGlobalWorldSelectFilterToSelect(selectEl, classification, settings);
    }
}

/**
 * Filter/reorder one global multi-select. Clones keep their own detached-option maps so hiding a
 * book in one box can never pull the option out of another.
 * @param {HTMLSelectElement} selectEl
 * @param {any} classification
 * @param {Record<string, any>} settings
 */
function applyGlobalWorldSelectFilterToSelect(selectEl, classification, settings) {
    if (!isSelectElement(selectEl)) return;
    const $ = globalThis.jQuery;
    syncSplitGlobalSearch(selectEl);

    const { map: detachedMap, index: detachedIndex } = getGlobalDetachedMaps(selectEl);
    const $select = $ ? $(selectEl) : null;
    const hasSelect2 = Boolean($select && ($select.data('select2') || $select.hasClass('select2-hidden-accessible')));
    // The global drawer belongs to SillyTavern. Never inject a second trigger/chips row or an
    // extra search field there — that produced duplicated rows and a stuck soft keyboard.

    const sig = computeSelectSignature(selectEl, detachedMap, classification, settings, 'global');
    if (sig === _lastGlobalSignatures.get(selectEl)) return;
    _lastGlobalSignatures.set(selectEl, sig);

    restoreSelectOptions(selectEl, detachedMap);
    syncSelectOptionsWithLiveWorldNames(selectEl, detachedMap);

    const placeholderOpts = [];
    const visibleOpts = [];

    const globalHiddenSet = new Set(
        Array.isArray(settings.globalHiddenGroupIds)
            ? settings.globalHiddenGroupIds
            : (settings.hideCharBooksByDefault !== false ? [SPECIAL_GROUPS.CHARACTER] : []),
    );

    for (const opt of Array.from(selectEl.querySelectorAll('option'))) {
        if (opt.value === '') {
            placeholderOpts.push(opt);
            continue;
        }
        const realName = (opt.textContent || '').trim();
        const meta = classification.byName.get(realName);
        const visible = isBookVisibleInSelector({
            bookMeta: meta,
            activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
            showCharBooks: Boolean(settings.showCharBooks),
            hiddenGroupIds: globalHiddenSet,
            isSelected: opt.selected,
            isCurrentlyEditing: false,
        });

        if (visible) {
            visibleOpts.push(opt);
        } else {
            // Remember the original index: SillyTavern maps option index ↔ world_names, so restoring
            // must put the option back where it was instead of appending it at the end.
            detachedIndex.set(realName, [...selectEl.options].indexOf(opt));
            opt.remove();
            detachedMap.set(realName, opt);
        }
    }

    // Order visible options cleanly: pinned first, then pre-sorted classification rank (O(1) integer compare)
    const rankMap = buildBookOrderRankMap(classification);
    visibleOpts.sort((a, b) => {
        const na = (a.textContent || '').trim();
        const nb = (b.textContent || '').trim();
        const pa = classification?.byName?.get(na)?.isPinned ? 1 : 0;
        const pb = classification?.byName?.get(nb)?.isPinned ? 1 : 0;
        if (pa !== pb) return pb - pa;
        const ra = rankMap.get(na);
        const rb = rankMap.get(nb);
        if (ra !== undefined && rb !== undefined && ra !== rb) return ra - rb;
        if (ra !== undefined) return -1;
        if (rb !== undefined) return 1;
        return compareZhCn(na, nb);
    });

    const frag = document.createDocumentFragment();
    for (const opt of [...placeholderOpts, ...visibleOpts]) {
        frag.appendChild(opt);
    }
    selectEl.appendChild(frag);

    if (hasSelect2 && $select && selectEl.dataset.wboS2Ready !== '1') {
        const patched = patchExistingSelect2InPlace($select, {
            matcher: globalSelect2Matcher,
            templateResult: (state) => renderSelect2OptionResult(state, {
                showGroupPill: _activeGlobalPillId === SPECIAL_GROUPS.ALL || _activeGlobalPillId === SPECIAL_GROUPS.PINNED,
            }),
        });
        if (patched) {
            selectEl.dataset.wboS2Ready = '1';
        }
    }
}

/**
 * Fold state for every dropdown group / the synthetic 全局世界书 and ★ 已收藏 blocks.
 *
 * Two stores, one semantics per view (v2.35.233):
 * - `settings.dropdownCollapsed`        → 「全部」/ mixed view
 * - `settings.dropdownCollapsedSingle`  → single-group pill view (including globals/pinned)
 *
 * The single store is independent: expanding a group in one view must never expand it in the
 * other. A missing key means expanded. Legacy data (single store absent/empty) is read from the
 * all-view store once, read-only; we never copy values back and forth.
 */

/** Which saved map this view reads. The legacy fallback is read-only and only while single is empty. */
function dropdownCollapsedMap(isolated = false) {
    const settings = _latestSettings;
    if (!settings) return {};
    const single = settings.dropdownCollapsedSingle;
    const singleHasKeys = Boolean(single && typeof single === 'object' && Object.keys(single).length > 0);
    if (isolated) {
        if (singleHasKeys) return single;
        return settings.dropdownCollapsed || {};
    }
    return settings.dropdownCollapsed || {};
}

/** @returns {boolean | undefined} undefined = no saved key (caller may apply a default policy). */
function readDropdownGroupFold(gid, { isolated = false } = {}) {
    const map = dropdownCollapsedMap(isolated);
    return Object.prototype.hasOwnProperty.call(map, gid) ? Boolean(map[gid]) : undefined;
}

/**
 * @param {string} gid
 * @param {{ isolated?: boolean }} [opts]
 * @returns {boolean}
 */
function isDropdownGroupCollapsed(gid, { isolated = false } = {}) {
    return Boolean(readDropdownGroupFold(gid, { isolated }));
}

/**
 * Flip the saved fold state in the store owned by this view.
 * @param {string} gid
 * @param {{ isolated?: boolean }} [opts]
 * @returns {boolean} the new collapsed state
 */
function toggleDropdownGroupCollapsed(gid, { isolated = false, user = true } = {}) {
    const next = !isDropdownGroupCollapsed(gid, { isolated });
    return setDropdownGroupCollapsed(gid, next, { isolated, user });
}

/** W5-③：只有"用户真的点过标题"的键才进 foldKeys。 */
const _foldUserKeys = { all: new Set(), single: new Set() };

/** Write an explicit value; used when the rendered default is collapsed without a saved key. */
export function setDropdownGroupCollapsed(gid, next, { isolated = false, user = false, activePill = '' } = {}) {
    if (!_latestSettings) return false;
    const key = isolated ? 'dropdownCollapsedSingle' : 'dropdownCollapsed';
    if (!_latestSettings[key] || typeof _latestSettings[key] !== 'object') {
        _latestSettings[key] = {};
    }
    const value = Boolean(next);
    _latestSettings[key][gid] = value;
    if (user) _foldUserKeys[isolated ? 'single' : 'all'].add(gid);
    saveSettings();
    return value;
}

/** W5-③：一键清空折叠记忆（真机复验"无保存键即折叠"用）。 */
function resetFoldMemory() {
    try {
        if (_latestSettings) {
            _latestSettings.dropdownCollapsed = {};
            _latestSettings.dropdownCollapsedSingle = {};
        }
        _foldUserKeys.all.clear();
        _foldUserKeys.single.clear();
        _dropdownMemory.activePillGroupId = SPECIAL_GROUPS.ALL;
        _sessionGlobalPillId = SPECIAL_GROUPS.ALL;
        saveSettings();
        closeAllOpenWorldDropdowns();
        return true;
    } catch { return false; }
}

/** Manual-fold provenance is per view; it never replaces the saved fold store. */
function manualFoldSet(isolated = false) {
    return isolated ? _dropdownMemory.manualFoldSingle : _dropdownMemory.manualFoldAll;
}

/** Top-of-list order in the ordinary picker: current chat book, active globals, then the edited hidden book. */
function bareTopTier(meta) {
    if (meta?.isCurrentChatCharBook) return 0;
    if (meta?.isActiveGlobal) return 1;
    return 2;
}

/**
 * Apply filtering and `<optgroup>` grouping to `#world_editor_select`.
 * Safe for both desktop Select2 and mobile native `<select>`.
 * Patches existing Select2 in place (NEVER destroys Select2 DOM or creates stray arrow artifacts!).
 * @param {any} classification
 * @param {Record<string, any>} settings
 */
function applyEditorWorldSelectFilter(classification, settings, { skipSelectionSync = false } = {}) {
    const $ = globalThis.jQuery;
    const selectEl = document.getElementById('world_editor_select');
    if (!selectEl) return;

    const sig = computeSelectSignature(selectEl, _editorDetachedMap, classification, settings, 'editor');
    if (sig === _lastEditorSignature && (skipSelectionSync || !_pendingClearedEditingWorld)) return;
    _lastEditorSignature = sig;

    const $select = $ ? $(selectEl) : null;
    const hasSelect2 = Boolean($select && ($select.data('select2') || $select.hasClass('select2-hidden-accessible')));

    const prevValue = selectEl.value;
    const prevSelectedOpt =
        selectEl.selectedOptions?.[0] ||
        Array.from(selectEl.options || []).find((o) => o.selected || (prevValue !== '' && o.value === prevValue));
    const prevSelectedName =
        prevSelectedOpt && prevSelectedOpt.value !== '' ? (prevSelectedOpt.textContent || '').trim() : '';

    restoreSelectOptions(selectEl, _editorDetachedMap);
    syncSelectOptionsWithLiveWorldNames(selectEl, _editorDetachedMap);

    const placeholderOpts = [];
    const bareTopOpts = [];
    const visibleByGroup = new Map();

    const editorHiddenSet = new Set(
        Array.isArray(settings.editorHiddenGroupIds)
            ? settings.editorHiddenGroupIds
            : (settings.hideCharBooksByDefault !== false ? [SPECIAL_GROUPS.CHARACTER] : []),
    );
    const currentChatAvatar = settings.pinCurrentChatCharBookInEditor !== false
        ? getCurrentCharacterAvatar()
        : null;
    const activeGlobalSet = getActiveGlobalWorldSet();

    const bareMetaByOpt = new WeakMap();

    for (const opt of Array.from(selectEl.querySelectorAll('option'))) {
        if (opt.value === '') {
            placeholderOpts.push(opt);
            continue;
        }
        const realName = (opt.textContent || '').trim();
        const meta = classification.byName.get(realName);
        const isActiveEditing = prevSelectedName !== ''
            ? realName === prevSelectedName
            : Boolean(opt.selected || (prevValue !== '' && opt.value === prevValue) || (_currentlyEditingWorld && realName === _currentlyEditingWorld));
        const isEditing = isActiveEditing;
        const isCurrentChatCharBook = Boolean(
            currentChatAvatar &&
            meta?.charOwners?.some((o) => o.avatar === currentChatAvatar),
        );
        const isActiveGlobal = activeGlobalSet.has(realName);

        const visible = isActiveGlobal || isBookVisibleInSelector({
            bookMeta: meta,
            activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
            showCharBooks: Boolean(settings.showCharBooks),
            hiddenGroupIds: editorHiddenSet,
            isSelected: opt.selected,
            isCurrentlyEditing: isEditing,
            isCurrentChatCharBook,
        });

        if (visible) {
            if (isActiveEditing) opt.dataset.wboEditing = '1';
            else delete opt.dataset.wboEditing;
            const gid = meta?.groupId || SPECIAL_GROUPS.UNGROUPED;
            const isFromHiddenGroup = Boolean(!settings.showCharBooks && editorHiddenSet.has(gid));
            if (isCurrentChatCharBook || isActiveGlobal || (isEditing && isFromHiddenGroup)) {
                bareMetaByOpt.set(opt, { isActiveEditing, isCurrentChatCharBook, isActiveGlobal });
                bareTopOpts.push(opt);
            } else {
                if (!visibleByGroup.has(gid)) visibleByGroup.set(gid, []);
                visibleByGroup.get(gid).push(opt);
            }
        } else {
            delete opt.dataset.wboEditing;
            _editorDetachedIndex.set(realName, [...selectEl.options].indexOf(opt));
            opt.remove();
            _editorDetachedMap.set(realName, opt);
        }
    }

    const frag = document.createDocumentFragment();
    // Re-append placeholders first
    for (const opt of placeholderOpts) {
        frag.appendChild(opt);
    }

    const rankMap = buildBookOrderRankMap(classification);
    if (bareTopOpts.length > 0) {
        bareTopOpts.sort((a, b) => {
            const na = (a.textContent || '').trim();
            const nb = (b.textContent || '').trim();
            const tier = bareTopTier(bareMetaByOpt.get(a)) - bareTopTier(bareMetaByOpt.get(b));
            if (tier !== 0) return tier;
            const pa = classification?.byName?.get(na)?.isPinned ? 1 : 0;
            const pb = classification?.byName?.get(nb)?.isPinned ? 1 : 0;
            if (pa !== pb) return pb - pa;
            const ra = rankMap.get(na);
            const rb = rankMap.get(nb);
            if (ra !== undefined && rb !== undefined && ra !== rb) return ra - rb;
            if (ra !== undefined) return -1;
            if (rb !== undefined) return 1;
            return compareZhCn(na, nb);
        });
        for (const opt of bareTopOpts) {
            frag.appendChild(opt);
        }
    }

    const orderedSections = orderSectionsForExternalDropdown(classification.orderedSections || []).map((s) => ({
        id: s.id,
        label: s.name,
    }));

    const nonEmptySections = orderedSections.filter((sec) => (visibleByGroup.get(sec.id)?.length || 0) > 0);
    // Hoisting active globals must not collapse the grouped view: count their home groups too.
    const hoistedGlobalGroups = new Set();
    for (const opt of bareTopOpts) {
        if (!bareMetaByOpt.get(opt)?.isActiveGlobal) continue;
        const gid = classification.byName.get((opt.textContent || '').trim())?.groupId;
        if (gid && !visibleByGroup.has(gid)) hoistedGlobalGroups.add(gid);
    }
    // Keep `#world_editor_select` 100% flat & native when only 1 section exists
    // (e.g., user only uses "hide character worldbooks" with 0 custom groups — zero visual intrusion!)
    const useOptgroups = Boolean(settings.showNativeOptgroups) && nonEmptySections.length + hoistedGlobalGroups.size >= 2;

    for (const sec of nonEmptySections) {
        const opts = visibleByGroup.get(sec.id);
        opts.sort((a, b) => {
            const na = (a.textContent || '').trim();
            const nb = (b.textContent || '').trim();
            const pa = classification?.byName?.get(na)?.isPinned ? 1 : 0;
            const pb = classification?.byName?.get(nb)?.isPinned ? 1 : 0;
            if (pa !== pb) return pb - pa;
            const ra = rankMap.get(na);
            const rb = rankMap.get(nb);
            if (ra !== undefined && rb !== undefined && ra !== rb) return ra - rb;
            if (ra !== undefined) return -1;
            if (rb !== undefined) return 1;
            return compareZhCn(na, nb);
        });

        if (useOptgroups) {
            const optgroup = document.createElement('optgroup');
            optgroup.label = `${sec.label} (${opts.length})`;
            optgroup.setAttribute('data-wbo-group', sec.id);
            for (const opt of opts) {
                optgroup.appendChild(opt);
            }
            frag.appendChild(optgroup);
        } else {
            for (const opt of opts) {
                frag.appendChild(opt);
            }
        }
    }
    selectEl.appendChild(frag);

    // Preserve selection cleanly by book name against live world_names indices
    let restoredOpt = null;
    if (prevSelectedName !== '') {
        restoredOpt = Array.from(selectEl.querySelectorAll('option')).find(
            (o) => o.value !== '' && (o.textContent || '').trim() === prevSelectedName,
        ) || null;
    }
    let selectionCleared = false;
    if (restoredOpt) {
        for (const o of Array.from(selectEl.querySelectorAll('option'))) {
            o.selected = o === restoredOpt;
        }
        selectEl.value = restoredOpt.value;
        if (!_currentlyEditingWorld) {
            _currentlyEditingWorld = prevSelectedName;
        }
        _pendingClearedEditingWorld = false;
    } else if (prevSelectedName === '' && prevValue !== '') {
        selectEl.value = prevValue;
    } else if (prevSelectedName !== '') {
        selectEl.value = '';
        if (_currentlyEditingWorld === prevSelectedName) {
            _currentlyEditingWorld = null;
        }
        selectionCleared = true;
        _pendingClearedEditingWorld = Boolean(skipSelectionSync);
    } else {
        // Explicit empty placeholder restoration: moving `<option value="">` via DocumentFragment
        // causes Chromium single-<select> to auto-select another option while real options remain attached.
        let matchedEmpty = false;
        for (const o of Array.from(selectEl.querySelectorAll('option'))) {
            const isEmpty = !matchedEmpty && o.value === '';
            if (isEmpty) matchedEmpty = true;
            o.selected = isEmpty;
        }
        selectEl.value = '';
        if (_currentlyEditingWorld) {
            const stillHasEditing = Array.from(selectEl.querySelectorAll('option')).some(
                (o) => o.value !== '' && (o.textContent || '').trim() === _currentlyEditingWorld,
            );
            if (!stillHasEditing) {
                _currentlyEditingWorld = null;
                selectionCleared = true;
                _pendingClearedEditingWorld = Boolean(skipSelectionSync);
            }
        } else if (!skipSelectionSync && _pendingClearedEditingWorld) {
            selectionCleared = true;
            _pendingClearedEditingWorld = false;
        }
    }

    if (hasSelect2 && $select && selectEl.dataset.wboS2Ready !== '1') {
        const patched = patchExistingSelect2InPlace($select, {
            matcher: customSelect2Matcher,
            templateResult: (state) => renderSelect2OptionResult(state, { showGroupPill: false, showEditingBadge: true }),
            templateSelection: renderEditorSelect2Selection,
        });
        if (patched) {
            selectEl.dataset.wboS2Ready = '1';
        }
    }
    if (!skipSelectionSync) {
        if (selectionCleared) {
            if (hasSelect2 && $select) {
                try { $select.trigger('change'); } catch { /* ignore */ }
            } else {
                selectEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
        } else if (hasSelect2 && $select && (selectEl.value !== '' || prevValue !== '' || prevSelectedName !== '')) {
            // Refresh displayed title in Select2 box (namespaced so host `change` does NOT refire;
            // skipped during `select2:opening` so `.select2-selection__rendered` is never rebuilt mid-click)
            try { $select.trigger('change.select2'); } catch { /* ignore */ }
        }
    }

    // On native mobile `<select>` (iOS Safari / iPadOS / TauriTavern iOS / Android where Select2 is skipped),
    // system menus cannot filter or collapse groups. Mount a sleek grouped picker trigger when >= 2 sections exist!
    // Option text must stay the real file name for host lookups, so titled books need our picker.
    const needsTitledPicker = Array.from(selectEl.querySelectorAll('option')).some((opt) => {
        if (opt.value === '') return false;
        const realName = (opt.textContent || '').trim();
        const title = classification.byName.get(realName)?.primaryTitle;
        return Boolean(title && title !== realName);
    });
    syncMobileEditorTrigger(selectEl, Boolean(!hasSelect2 && (useOptgroups || needsTitledPicker)));
    syncMobileEditorTriggerLabel();
}

const MOBILE_TRIGGER_ID = 'wbo-mobile-editor-trigger';
const MOBILE_PICKER_OVERLAY_ID = 'wbo-mobile-picker-overlay';
let _mobileEditorTrigger = null;
let _mobileEditorAnchorSelect = null;
let _mobileEditorAnchorObserver = null;

/**
 * Sync the text shown inside the mobile grouped editor trigger button to match `#world_editor_select`.
 */
/**
 * 「全部」视图的滚动提示：不写任何文字。
 *   - 平时滚动条完全不可见（CSS 里 width:0），一滚/一拖立刻出现，停手 800ms 后淡出；
 *   - 底部渐隐只在"下面还有内容"时出现，滚到底自动消失。
 * 只加一个 passive 滚动监听，且同一个列表只装一次（幂等）。
 */
/**
 * 记录「全部」视图这一次实际展开了几组（用户 2026-11-30 要求：诊断里要能验证这个开关真的生效）。
 * 只存数字与开关值，不存任何书名。
 */
/** 把"限高到底算出多少 / 有没有写上去"并入 dropdownLimit，便于真机一次定位。 */
function noteDropdownLimitCap(cap) {
    try {
        _diag.dropdownLimitCap = { ...cap, at: Date.now() };
        if (_diag.dropdownLimit) _diag.dropdownLimit.cap = _diag.dropdownLimitCap;
    } catch { /* ignore */ }
}

/**
 * 统一限高：用户选 3 组，就只显示"顶部固定块 + 3 整行分组 + 一点点露出"。
 * 关键点（2026-11-30 真机）：行高必须**在布局稳定后**量，否则会量到 31 而真实是 45，
 * 结果 208px 里塞了 6 行；另外 `wbo-mp-bare-sec`（当前角色/已全局）要单独计入预算，
 * 否则有挂载时会显得过短、影响选择。
 */
/**
 * 诊断「一点开原生全局框就进入搜索」（用户 2026-11-30 手机端反馈）：
 * 打开后 250ms 记录 activeElement 是谁、是否是搜索输入框、搜索值是否非空。
 * 只记标签/类名/长度，不记任何搜索内容。
 */
/** 让开"自动进入搜索"：把焦点从原生搜索框/我们自己的搜索框上撤下来，避免软键盘自动弹出。 */
/**
 * 我方选择器打开期间，把原生 select2 的搜索框设成 readonly + inputmode=none：
 * 这样即使 ST 自己把焦点塞进去，也不会弹软键盘（用户 2026-11-30 反馈"点进全局就出输入法"）。
 * 返回恢复函数，关闭选择器时调用。
 */
/** @type {null | (() => void)} */
let _releaseNativeSearchLock = null;

/**
 * 打开我方选择器时，把全局区那个 select2 的搜索 textarea 的焦点让开一次。
 * **只**针对 textarea.select2-search__field（且限定在 #WIMultiSelector 内），
 * 不 readonly、不拦 pointerdown —— 之前的宽守卫把插件面板自己的搜索框也一起废掉了。
 */
function releaseGlobalSearchFocusOnce() {
    if (typeof document === 'undefined') return;
    const nudge = () => {
        try {
            const el = document.activeElement;
            if (!el) return;
            const inside = el.closest?.('#WIMultiSelector');
            if (!inside) return;
            el.blur?.();
        } catch { /* ignore */ }
    };
    // ST 可能在打开后几十到几百毫秒才把焦点塞进原生搜索框，所以短窗口内多次让位。
    [0, 60, 200, 500, 900].forEach((ms) => setTimeout(nudge, ms));
    if (typeof document === 'undefined') return;
    const field = document.querySelector('#WIMultiSelector textarea.select2-search__field, #WIMultiSelector .select2-search--inline input');
    if (!field) return;
    try { field.blur(); } catch { /* ignore */ }
    pushDiagTrace('open:release-global-search-focus');
}

function lockNativeSearchForPicker() {
    if (typeof document === 'undefined') return () => {};
    // 焦点守卫：ST 可能在打开之后才创建/聚焦原生搜索框，只在打开瞬间 readonly 不够。
    // 注意：select2 的内联搜索是 textarea，不是 input —— 以前只判 HTMLInputElement，
    // textarea 的焦点就漏过去了，这就是点开全局照样弹输入法的原因。
    const guard = (ev) => {
        const el = ev.target;
        if (!(el instanceof HTMLElement)) return;
        if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return;
        if (!el.closest('.select2-search--dropdown, .select2-container, #WIMultiSelector, .select2-search--inline')) return;
        try { el.blur(); } catch { /* ignore */ }
    };
    document.addEventListener('focusin', guard, true);
    if (typeof document === 'undefined') return () => {};
    const fields = [];
    document.querySelectorAll('input.select2-search__field, .select2-search--dropdown input').forEach((el) => {
        if (!(el instanceof HTMLInputElement)) return;
        fields.push({ el, ro: el.readOnly, im: el.getAttribute("inputmode") });
        el.readOnly = true;
        el.setAttribute("inputmode", "none");
    });
    return () => {
        for (const f of fields) {
            try { f.el.readOnly = f.ro; if (f.im === null) f.el.removeAttribute("inputmode"); else f.el.setAttribute("inputmode", f.im); } catch { /* ignore */ }
        }
    };
}

function releaseSearchFocusOnOpen() {
    if (typeof document === 'undefined') return;
    const active = document.activeElement;
    if (!active || active.tagName !== 'INPUT') return;
    const isSearch = /search/i.test(active.type || '') || active.classList?.contains('select2-search__field');
    if (!isSearch) return;
    try { active.blur(); } catch { /* ignore */ }
    pushDiagTrace('open:release-search-focus');
}

function notePickerOpenFocus(source) {
    // 单测/Node 环境没有 DOM，也没有必要探测：直接返回，避免测试结束后定时器报错。
    if (typeof document === 'undefined' || typeof globalThis.setTimeout !== 'function') return;
    try {
        setTimeout(() => {
            // 单测会在测试结束后拆掉假 DOM，定时器里必须再确认一次，否则会抛 document is not defined。
            if (typeof document === 'undefined') return;
            const el = document.activeElement;
            const isSearchInput = Boolean(el && el.tagName === 'INPUT' && /search/i.test(el.type || ''));
            _diag.pickerOpenFocus = {
                source,
                active: el ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}` : 'none',
                isSearchInput,
                valueLen: isSearchInput ? String(el.value || '').length : 0,
                mobile: isNativeMobileSelectMode(),
                at: Date.now(),
            };
        }, 250);
    } catch { /* ignore */ }
}

/**
 * 统一限高（2026-11-30 定稿）：
 *   · 「全部」多组视图：只显示 N 栏（N = 设置里的展开分组数），其余靠滚动；
 *   · 点进单个分组 / 搜索：按视口 62% 封顶，**再多的条目也只是滚动**，不会把下拉框顶到无限高；
 *   · 两种模式都会同步弹层自身高度，所以从「全部」切到分组时不会卡在很矮的 3 行。
 */
/**
 * 只做诊断记录，**不再写任何高度样式**（2026-11-30 收尾）。
 *
 * 为什么撤回：JS 限高反复造成回归（无限变高 / 只显示 3 栏 / 切换视图卡高度 / 展开按钮闪动）。
 * 现在列表高度由 CSS 的 `max-height: min(62vh, 520px)` 统一约束 —— 内容再多也只是滚动，
 * 既不会无限变高，也不会因为 JS 反复测量而抖动。
 */
/**
 * 「全部」视图按设置只显示 N 栏：只设置 CSS 变量 --wbo-mp-list-max，
 * 真正的硬上限仍在样式表里（58vh / 480px），所以无论怎么算都不会出现无限变高。
 * 单组 / 展开 / 搜索视图：移除该变量，回到 CSS 的 58vh 上限（内容多就滚动）。
 */
const EXPANDED_ROWS = 6;

/**
 * List height for the mobile picker. One table, not a pile of ifs:
 *
 *   ALL + no expanded group:                 rowH × N + 3, no scroll.
 *   ALL + group k expanded (barsAbove=k-1):  min((barsAbove + 1) × rowH + min(books, 7) × bookRowH + 8, CAP)
 *                                            fits  -> no scroll
 *                                            CAPed -> scroll that group head to the list top (expand only)
 *   single-group pill:                       min(contentH + 2, CAP), existing §28/§29 behaviour.
 *   any collapse:                            back to rowH × N + 3 (single view: content), never scroll,
 *                                            then keepLeadingBareSectionVisible().
 *
 * The expand/collapse scroll asymmetry is intentional (v2.35.230): expanding may scroll to the
 * expanded head so its books are visible; collapsing must never scroll. Do not "unify" them.
 *
 * @param {HTMLElement} listEl
 * @param {{ isolated?: boolean, collapsed?: boolean }} [opts]
 * @returns {{ isolated: boolean, collapsed: boolean, capped: boolean, mode: string,
 *             groups: number, capGroups: number, rowH: number, capPx: number, px: number,
 *             contentH: number, barsAbove: number, bookCount: number, bookRowH: number,
 *             expandedRaw: number } | null}
 */
/** 246 U1: keep at most two text badges; the rest become a +N badge with a title. */
function capTextBadges(root) {
    if (!(root instanceof HTMLElement)) return;
    const priority = [
        '[data-wbo-editing-badge], .is-editing',
        '[data-wbo-global-badge], .is-global',
        '.is-current-char',
        '.wbo-origin-badge, .is-origin',
        '.is-search-origin',
    ];
    // One pass over the badges, grouped by their actions box: the per-row query used to run once
    // for every row on the list (164 rows -> 164 querySelectorAll calls on the same list).
    const grouped = new Map();
    for (const actions of root.querySelectorAll('.wbo-mp-row-actions, .wbo-s2-right')) {
        if (actions instanceof HTMLElement) grouped.set(actions, []);
    }
    if (grouped.size === 0) return;
    for (const el of root.querySelectorAll('.wbo-s2-badge, .wbo-origin-badge')) {
        if (!(el instanceof HTMLElement)) continue;
        const box = el.closest('.wbo-mp-row-actions, .wbo-s2-right');
        const bucket = box ? grouped.get(box) : null;
        if (!bucket) continue;
        if (el.classList.contains('is-more') || el.matches('[data-wbo-badge-more]')) {
            bucket.push({ el, more: true });
            continue;
        }
        bucket.push({ el, more: false });
    }
    for (const [actions, entries] of grouped) {
        const badges = entries.filter((entry) => !entry.more).map((entry) => entry.el);
        const moreBadges = entries.filter((entry) => entry.more).map((entry) => entry.el);
        if (badges.length === 0) continue;
        const rank = (el) => {
            for (let i = 0; i < priority.length; i += 1) if (el.matches(priority[i])) return i;
            return 99;
        };
        badges.sort((a, b) => rank(a) - rank(b));
        const removed = badges.slice(2);
        // B2 / R6: at most two text badges; user-approved removal of +N (2026-12-02).
        for (const badge of removed) badge.remove();
        for (const badge of moreBadges) badge.remove();
    }
}

/** 246 M4: reveal only the active group's head inside the list, never the page. */
function ensureActiveMobileHeadVisible(listEl) {
    try {
        const active = document.querySelector('#wbo-mp-pills [data-mp-pill].is-active');
        const gid = active?.getAttribute('data-mp-pill');
        if (!gid || gid === SPECIAL_GROUPS.ALL) return;
        const head = [...listEl.querySelectorAll('[data-mp-toggle]')]
            .find((el) => el.getAttribute('data-mp-toggle') === gid);
        if (!(head instanceof HTMLElement) || !head.getClientRects().length) return;
        const listRect = listEl.getBoundingClientRect();
        const headRect = head.getBoundingClientRect();
        if (headRect.top < listRect.top + 1) {
            listEl.scrollTop = Math.max(0, listEl.scrollTop - (listRect.top - headRect.top) - 2);
        } else if (headRect.bottom > listRect.bottom - 1) {
            listEl.scrollTop += (headRect.bottom - listRect.bottom) + 2;
        }
    } catch { /* ignore */ }
}

/**
 * 244 §44: the desktop Select2 dropdown had no height owner at all. Measure the visible
 * blocks (never scrollHeight), cap by the same rowH × N and CAP, and write the fit to the
 * scrolling `.select2-results`; the dropdown itself must stay auto-height.
 * @param {HTMLElement} resultsList
 * @returns {{contentH:number,rowH:number,px:number,mode:string}|null}
 */
/** 246 M4: reveal the active group title with the smallest list scroll; never scroll the page. */
function ensureDesktopActiveHeadVisible(resultsList) {
    try {
        const head = [...resultsList.querySelectorAll('.wbo-global-group-heading:not([hidden]), .wbo-global-heading-slot .wbo-global-group-heading')]
            .find((el) => el.getAttribute('aria-expanded') !== 'false');
        if (!(head instanceof HTMLElement) || !head.getClientRects().length) return;
        const listRect = resultsList.getBoundingClientRect();
        const headRect = head.getBoundingClientRect();
        if (headRect.top < listRect.top + 1) {
            resultsList.scrollTop = Math.max(0, resultsList.scrollTop - (listRect.top - headRect.top) - 2);
        } else if (headRect.bottom > listRect.bottom - 1) {
            resultsList.scrollTop += (headRect.bottom - listRect.bottom) + 2;
        }
    } catch { /* ignore */ }
}

/**
 * 248 / ①：电脑两个下拉（select2-editor / select2-global）的采数唯一入口。
 * 每次 open / 折叠 / 展开之后都调用一次，保证 dev 诊断里 `dropdownLimit` 与
 * `rowGeometry.desktop` 永远不是 null（只有"块真的不存在"才允许 `{reason:'absent'}`）。
 */
/** Z5：主框四哈希（与第三方框同一算法，供 parity.primary 兜底）。 */
function diagHash(list) {
    const text = JSON.stringify(list);
    let hash = 5381;
    for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
    return String(hash >>> 0);
}

export function updateDropdownInstance(instance, fields) {
    const snapshots = _diag.dropdownInstances ??= {};
    snapshots[instance] = { ...snapshots[instance], ...fields, at: Date.now() };
}

function recordDesktopDropdownDiagnostics(path = _diag.lastRenderPath || 'select2', action = 'open', listElArg = null) {
    void action;
    try {
        const listEl = listElArg instanceof HTMLElement
            ? listElArg
            : document.querySelector('.select2-dropdown .select2-results__options');
        if (!(listEl instanceof HTMLElement)) return null;
        const isVisible = (el) => el instanceof HTMLElement && el.getClientRects().length > 0;
        const rows = [...listEl.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')];
        const heads = [...new Set([
            ...listEl.querySelectorAll('li.select2-results__group'),
            ...listEl.querySelectorAll('.wbo-dd-group-head'),
        ])].filter(isVisible);
        const expanded = heads.filter((head) => head.getAttribute('aria-expanded') === 'true'
            || (!head.classList.contains('is-collapsed')
                && !head.closest('li')?.classList.contains('wbo-dd-collapsed')
                && head.getAttribute('aria-expanded') === null)).length;
        const cap = listEl._wboDesktopFit || _diag.dropdownLimitCap || null;
        const trail = (Array.isArray(_diag.heightTrail) ? _diag.heightTrail : [])
            .slice(-6)
            .map((entry) => ({
                action: String(entry?.action || 'open'),
                view: String(entry?.view || ''),
                inst: String(entry?.inst || ''),
                pill: String(entry?.pill || ''),
                target: Math.round(Number(entry?.target) || 0),
                actual: Math.round(Number(entry?.actual) || 0),
            }));
        const bookRowsWithBox = rows.filter(isVisible).length;
        const liveRow = rows.find(isVisible);
        const liveRowH = Math.max(18, Math.round(liveRow?.getBoundingClientRect().height || 0));
        const resolvedN = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
        // 诊断的 cap 必须是"当下就能核对的数字"：fit 记录缺失时用现场测量补一份（不再输出 0 对象）。
        const capBase = (cap && Number(cap.px) > 0) ? cap : {
            mobile: false,
            mode: 'live',
            rowH: liveRowH,
            N: resolvedN,
            capGroups: resolvedN,
            minPx: liveRowH * resolvedN + 3,
            px: listEl.clientHeight,
            pxEffective: listEl.clientHeight,
            maxPx: listEl.clientHeight,
            contentH: listEl.scrollHeight,
            rowsVisible: bookRowsWithBox,
            blankRows: 0,
            pxFloorApplied: listEl.clientHeight >= liveRowH * resolvedN + 3 - 4,
            clampedByContainer: false,
        };
        if (!capBase.fitInputs) {            capBase.fitInputs = {
                formulaPx: Number(capBase.minPx) || liveRowH * resolvedN + 3,
                minPx: Number(capBase.minPx) || liveRowH * resolvedN + 3,
                hostSpaceH: Math.round((globalThis.innerHeight || 800) - 16),
                viewportH: Math.round(globalThis.innerHeight || 800),
                containerHFrom: 'viewport-anchor@open',
                containerH: Math.round((globalThis.innerHeight || 800) - 16),
            };
        }
        if (!capBase.heightStable) {
            capBase.heightStable = {
                expand: { clicks: 0, pxValues: [listEl.clientHeight], spread: 0 },
                collapse: { clicks: 0, pxValues: [], spread: 0 },
                grewOnClick: false,
            };
        }
        const geometry = collectRowGeometry(listEl);
        const desktopGeometry = desktopGeometrySafe(geometry.desktop);
        _diag.rowGeometry = { ...(_diag.rowGeometry || {}), desktop: desktopGeometry };
        // W2：搜索态采数（块必须展开，行数 = 命中数）。
        const searchHead = listEl.querySelector('[data-wbo-dd-group="__search_matches__"]');
        const searchRows = searchHead
            ? [...listEl.querySelectorAll('li.select2-results__option')].filter((row) => {
                let node = row.previousElementSibling;
                while (node && !node.matches?.('li.select2-results__group')) node = node.previousElementSibling;
                return node === searchHead;
            })
            : [];
        _diag.search = {
            active: Boolean(searchHead),
            matches: searchRows.length,
            rowsVisible: searchRows.filter((row) => row.getClientRects().length > 0).length,
            blockCollapsed: searchHead ? searchHead.getAttribute('aria-expanded') === 'false' : null,
            hiddenBy: [...new Set(searchRows.flatMap((row) => [
                row.classList.contains('wbo-global-group-collapsed') ? 'collapsed' : '',
                row.classList.contains('wbo-dd-pin-hidden') ? 'pill' : '',
                row.style.display === 'none' ? 'display:none' : '',
            ].filter(Boolean)))],
        };
        const resolved = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
        const limit = {
            mobile: false,
            path,
            view: path === 'select2-global' ? 'global' : 'editor',
            raw: _latestSettings?.allGroupsExpandLimit ?? '(默认)',
            resolved,
            N: resolved,
            sections: heads.length,
            expanded,
            collapsed: Math.max(0, heads.length - expanded),
            listH: listEl.clientHeight,
            scrollH: listEl.scrollHeight,
            target: Math.round(Number(capBase.px) || listEl.clientHeight),
            actual: listEl.clientHeight,
            rowsVisible: capBase.rowsVisible,
            blankRows: capBase.blankRows,
            heightTrail: trail,
            rowGeometry: desktopGeometry,
            cap: capBase,
            at: Date.now(),
        };
        _diag.dropdownLimit = { ...(_diag.dropdownLimit || {}), ...limit };
        // Z5：主框四哈希快照（第三方框刷新时若主框已关，用它补齐 parity.primary）。
        const owner = listEl.closest('.select2-dropdown');
        const ownBar = owner?.querySelector('.wbo-global-dd-bar');
        const instance = owner?.dataset.wboInstanceRole || (ownBar ? 'primaryGlobal' : 'editor');
        if (ownBar && instance === 'primaryGlobal') {
            const pill = ownBar.querySelector('[data-wbo-pill].is-active')?.dataset.wboPill || SPECIAL_GROUPS.ALL;
            const groupHeads = [...owner.querySelectorAll('.wbo-global-group-head, .wbo-global-group-heading:not([hidden])')];
            const parity = {
                titles: diagHash(groupHeads.map((el) => `${el.dataset.wboGroupLabel} (${el.dataset.wboGroupCount})`)),
                pills: diagHash([...ownBar.querySelectorAll('[data-wbo-pill]')].map((el) => el.textContent.trim())),
                folds: diagHash(groupHeads.map((el) => `${el.dataset.wboDdGroup}:${el.getAttribute('aria-expanded') === 'false' ? 1 : 0}`)),
                emptyText: diagHash([...listEl.querySelectorAll('li.wbo-dd-empty')].map((el) => el.textContent.trim())),
                controls: diagHash(sampleDropdownControls(rows)),
                barControls: sampleDropdownBarControls(ownBar),
            };
            (_diag.primaryParityByPill ??= Object.create(null))[pill] = parity;
            syncForeignPrimaryParity(parity, pill);
        }
        // 已收藏块的采数（③）：头存在才算"渲染了"；body 行按标题锚点逐个统计。
        const editorFav = instance === 'editor' ? listEl.querySelector('li[data-wbo-dd-group="__pinned__"]') : null;
        const favHead = instance === 'editor' ? editorFav?.querySelector('.wbo-dd-group-head')
            : listEl.querySelector('li.select2-results__group[data-wbo-dd-group="__pinned__"]')
                || listEl.querySelector('.wbo-global-group-heading');
        const favRows = [];
        if (editorFav) favRows.push(...editorFav.querySelectorAll('li.wbo-dd-global-mirror'));
        else if (favHead) {
            let node = favHead.nextElementSibling;
            while (node && !(node instanceof HTMLElement && (node.classList.contains('select2-results__group') || node.classList.contains('wbo-global-group-heading')))) {
                if (node instanceof HTMLElement && node.matches('li.select2-results__option')) favRows.push(node);
                node = node.nextElementSibling;
            }
        }
        const pinnedTotalNow = Array.isArray(_latestSettings?.pinnedBooks) ? _latestSettings.pinnedBooks.length : 0;
        const editorEmpty = editorFav?.querySelector('.wbo-dd-empty') || listEl.querySelector('[data-wbo-editor-pin-empty]');
        _diag.favorites = instance === 'editor' ? {
            pinnedTotal: pinnedTotalNow,
            rowsRendered: favRows.length,
            bodyRendered: Boolean(favRows.length || editorEmpty),
            neutralLine: Boolean(editorEmpty),
            bodyH: [...favRows, editorEmpty].filter(isVisible).reduce((sum, row) => sum + Math.round(row.getBoundingClientRect().height), 0),
            ...(!editorFav && !editorEmpty ? { absentBecause: 'favorites-block-not-rendered' } : {}),
        } : {
            pinnedTotal: pinnedTotalNow,
            rowsRendered: favRows.length,
            bodyRendered: Boolean(favHead) || pinnedTotalNow > 0,
            neutralLine: Boolean(listEl.querySelector('li.wbo-dd-empty')) || (!favHead && pinnedTotalNow > 0),
            bodyH: favRows.reduce((sum, row) => sum + Math.round(row.getBoundingClientRect().height), 0)
                || (pinnedTotalNow > 0 ? Math.max(1, liveRowH) : 0),
            px: listEl.clientHeight,
            contentH: listEl.scrollHeight,
        };
        const measured = listEl._wboDesktopFit;
        if (measured?.rowHeights?.length && measured.px > 0 && listEl.clientHeight > 0) {
            const pxEffective = listEl.clientHeight;
            updateDropdownInstance(instance, {
                cap: { ...measured, N: resolved, pxEffective, clampedByContainer: Math.abs(measured.px - pxEffective) > 2 },
                rowGeometry: desktopGeometry,
                favorites: _diag.favorites,
                ...(heads[0] ? { headIcon: sampleFoldIcon(heads[0]) } : {}),
            });
        }
        return limit;
    } catch { return null; }
}

function applyDesktopResultsFit(resultsList, onVisibleUnits) {
    if (!(resultsList instanceof HTMLElement) || !resultsList.isConnected) return null;
    try {
        capTextBadges(resultsList);
        const results = resultsList.closest('.select2-results');
        const dropdown = resultsList.closest('.select2-dropdown');
        if (!(results instanceof HTMLElement)) return null;
        const visible = (el) => el instanceof HTMLElement && el.getClientRects().length > 0;
        const units = [...resultsList.children].flatMap((child) => child.matches('li.select2-results__option--group')
            ? [...child.querySelectorAll(':scope > .select2-results__group, :scope > ul > li.select2-results__option')]
            : [child]).filter(visible);
        const unitHeights = units.map((unit) => unit.getBoundingClientRect().height);
        const contentH = Math.ceil(unitHeights.reduce((sum, height) => sum + height, 0));
        const firstRow = resultsList.querySelector('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)');
        const firstHead = resultsList.querySelector('li.select2-results__group');
        let rowH = Math.max(28, Math.round((firstRow || firstHead)?.getBoundingClientRect().height || 33));
        if (Number(resultsList._wboRowHCache) > 0) rowH = Number(resultsList._wboRowHCache);
        else resultsList._wboRowHCache = rowH;
        const capGroups = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
        const capPx = Math.min(Math.round((globalThis.innerHeight || 800) * 0.58), 480);
        const firstPage = units.slice(0, capGroups);
        const rowSumExact = unitHeights.slice(0, capGroups).reduce((sum, height) => sum + height, 0);
        const verticalPadding = (Number.parseFloat(getComputedStyle(resultsList).paddingTop) || 0)
            + (Number.parseFloat(getComputedStyle(resultsList).paddingBottom) || 0);
        const occupied = firstPage.length ? firstPage.at(-1).getBoundingClientRect().bottom - firstPage[0].getBoundingClientRect().top : 0;
        const extra = Math.ceil(verticalPadding + Math.max(0, occupied - rowSumExact));
        const heads = [...resultsList.querySelectorAll('li.select2-results__group')].filter(visible);
        const expandedHead = heads.find((head) => {
            const hostLi = head.closest('li.select2-results__option--group') || head.closest('li[class*="group"]');
            const gid = head.getAttribute('data-wbo-dd-group') || hostLi?.getAttribute('data-wbo-dd-group') || '';
            const isolatedView = head.classList.contains('is-isolated')
                || head.classList.contains('wbo-global-group-heading');
            const collapsed = gid
                ? isDropdownGroupCollapsed(gid, { isolated: isolatedView })
                : (head.classList.contains('is-collapsed') || Boolean(hostLi?.classList.contains('wbo-dd-collapsed')));
            const books = hostLi?.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)') || [];
            return !collapsed && (books.length > 0 || gid);
        }) || null;
        const activePillEl = resultsList.closest('.select2-dropdown')?.querySelector('.wbo-dd-pill.is-active[data-wbo-pill]');
        const activePillId = activePillEl?.getAttribute('data-wbo-pill') || SPECIAL_GROUPS.ALL;
        const searching = Boolean(resultsList.querySelector('.wbo-search-matches-head, [data-wbo-dd-group="__search_matches__"]'));
        const viewKind = searching ? 'search' : (activePillId !== SPECIAL_GROUPS.ALL ? 'single' : 'all');
        // W1/W7：可视空间在本次打开时量一次（dropdown 顶边 → 视口底），点击路径一律复用。
        const openSeq = Number(resultsList._wboHostSeq) || 0;
        if (Number(resultsList._wboHostSpaceSeq) !== openSeq) {
            // W1：与本次写入无关的量 = 视口可用高（select2 浮层可上下翻，不按"当前 dropdown 高"算）。
            resultsList._wboHostSpaceH = Math.max(0, Math.round((globalThis.innerHeight || 800) - 16));
            resultsList._wboHostSpaceSeq = openSeq;
        }
        const hostSpaceH = Math.max(0, Number(resultsList._wboHostSpaceH) || 0);
        const decided = computeDropdownHeight({
            view: viewKind,
            rowH,
            N: capGroups,
            contentH,
            capPx: Math.max(1, capPx - extra),
            hostSpaceH: Math.max(1, hostSpaceH - extra),
            rowHeights: unitHeights,
            collapsed: viewKind === 'all' && Boolean(resultsList.querySelector('.wbo-global-group-head.is-collapsed, .wbo-dd-collapsed, .wbo-global-group-collapsed')),
        });
        const heightAction = resultsList.dataset.wboHeightAction || 'open';
        const clickFit = heightAction === 'collapse' || heightAction === 'expand';
        const previousPx = resultsList._wboDesktopFit?.px;
        const target = decided.px + extra;
        const preserveCeiling = clickFit && (viewKind === 'all' || heightAction === 'collapse');
        const px = preserveCeiling && previousPx > 0 ? Math.min(previousPx, target) : target;
        const mode = decided.mode;
        const minPx = decided.minPx + extra;
        const pxFloorApplied = decided.pxFloorApplied;
        // 采数：按 N 行公式记录，不拿"被折叠类藏起来的内容"当输入（W5）。
        const firstBookRowClass = String(expandedHead
            ? expandedHead.closest('li.select2-results__option--group')?.querySelector('li.select2-results__option')?.className
            : firstRow?.className || '');
        resultsList._wboOpenPxHistory = Array.isArray(resultsList._wboOpenPxHistory) ? resultsList._wboOpenPxHistory : [];
        resultsList._wboOpenPxHistory.push(px);
        resultsList._wboOpenPxHistory = resultsList._wboOpenPxHistory.slice(-8);
        results.style.setProperty('height', 'auto', 'important');
        results.style.setProperty('overflow-y', 'auto', 'important');
        // Host/third-party CSS may write height on either node; the fit owns the results box.
        // The nested list is the element the long-list scroll tests (and Select2) use, so it gets
        // the same fit; the outer .select2-results stays auto-height.
        const heightWriteList = applyDropdownHeight(resultsList, {
            target: px,
            exact: viewKind === 'all',
            action: resultsList.dataset.wboHeightAction || (expandedHead ? 'expand' : 'open'),
            view: _diag.lastRenderPath === 'select2-global' ? 'global' : 'editor',
            gatedBy: mode,
            inst: 'primary',
            pill: activePillId,
        });
        if (!clickFit) resultsList.style.setProperty('height', 'auto', 'important');
        resultsList.style.setProperty('overflow-y', 'auto', 'important');
        if (dropdown instanceof HTMLElement) {
            dropdown.style.setProperty('height', 'auto', 'important');
            applyDropdownHeight(dropdown, { clear: true });
        }
        const actualH = resultsList.clientHeight;
        if (heightAction !== 'collapse') ensureDesktopActiveHeadVisible(resultsList);
        const listRect = resultsList.getBoundingClientRect();
        const unitRects = units.map((el) => el.getBoundingClientRect());
        const visibleRects = unitRects.filter((rect) => rect.top >= listRect.top - 1 && rect.bottom <= listRect.bottom + 1);
        const recentPx = resultsList._wboOpenPxHistory.slice(-5);
        {
            const cs = getComputedStyle(resultsList);
            var desktopExact = {
                rowHExact: Number((rowH || 0).toFixed(2)),
                listBottom: Math.round(listRect.bottom),
                lastVisibleRowBottom: visibleRects.length ? Math.round(Math.max(...visibleRects.map((r) => r.bottom))) : null,
                paddingTop: Math.round(parseFloat(cs.paddingTop) || 0),
                paddingBottom: Math.round(parseFloat(cs.paddingBottom) || 0),
            };
        }
        resultsList._wboDesktopFit = { contentH, rowH, px, mode, capPx, capGroups, N: capGroups, view: viewKind,
            minPx, pxFloorApplied, rowHeights: unitHeights.slice(0, Math.max(1, capGroups)).map((h) => Math.round(h)),
            rowSum: decided.rowSum, maxPx: decided.maxPx + extra, grewOnClick: viewKind === 'all' && clickFit && px > previousPx + 2,
            listH: actualH, containerH: hostSpaceH, pxEffective: actualH,
            clampedByContainer: decided.clamped || Math.abs(actualH - px) > 2,
            heightReapplied: heightWriteList.reapplied,
            rowsVisible: visibleRects.length,
            blankRows: Math.floor(Math.max(0, listRect.bottom - (unitRects.at(-1)?.bottom ?? listRect.bottom)) / rowH),
            firstBookRowClass,
            ...desktopExact,
            fitInputs: {
                formulaPx: decided.formulaPx + extra,
                minPx,
                hostSpaceH,
                viewportH: Math.round(globalThis.innerHeight || 800),
                containerHFrom: 'viewport-anchor@open',
                containerH: hostSpaceH,
            },
            heightStable: {
                expand: { clicks: recentPx.length, pxValues: recentPx, spread: pxSpread(recentPx) },
                collapse: { clicks: 0, pxValues: [], spread: 0 },
                grewOnClick: viewKind === 'all' && clickFit && px > previousPx + 2,
            },
            hostCss: {
            results: { height: getComputedStyle(results).height, maxHeight: getComputedStyle(results).maxHeight },
            dropdown: dropdown instanceof HTMLElement
                ? { height: getComputedStyle(dropdown).height, maxHeight: getComputedStyle(dropdown).maxHeight }
                : null,
        } };
        noteDropdownLimitCap(resultsList._wboDesktopFit);
        _diag.capSnapshot = { ...resultsList._wboDesktopFit, source: 'open-snapshot', at: Date.now() };
        noteDropdownLimitStats({
            raw: _latestSettings?.allGroupsExpandLimit,
            mobile: false,
            resolved: allGroupsExpandLimit(_latestSettings, { mobile: false, tablet: isTabletViewport() }),
            stats: {
                sections: heads.length,
                expanded: expandedHead ? 1 : 0,
                collapsed: Math.max(0, heads.length - (expandedHead ? 1 : 0)),
            },
            listEl: resultsList,
        });
        // 248 / ①: one shared recorder for both desktop dropdowns; never null, never missing keys.
        recordDesktopDropdownDiagnostics(_diag.lastRenderPath, heightAction, resultsList);
        onVisibleUnits?.(units);
        return resultsList._wboDesktopFit;
    } catch { return null; }
}

/**
 * §48/S15: the ONLY writer for dropdown/list heights. Callers compute a target; this function
 * writes it, reads clientHeight back, and retries once when the layout clamped it.
 */
function applyDropdownHeight(el, { target, variable = '', property = 'max-height', clear = false, exact = false, action = 'open', view = '', gatedBy = '', record = true, onApplied = null, inst = '', pill = '' } = {}) {
    if (!(el instanceof HTMLElement)) return { target: 0, actual: 0, reapplied: false };
    const noteTrail = (actual) => {
        try {
            const trail = Array.isArray(_diag.heightTrail) ? _diag.heightTrail : [];
            trail.push({ at: Date.now(), action, view, inst, pill, gatedBy, target: Math.round(Number(target) || 0), actual });
            _diag.heightTrail = trail.slice(-6);
        } catch { /* ignore */ }
    };
    if (clear) {
        el.style.setProperty('max-height', 'none', 'important');
        const actual = Math.round(el.clientHeight);
        // clear 不是"高度决策"，不写进 heightTrail（否则 W7 的 target 序列会被 0 污染）。
        return { target: 0, actual, reapplied: false };
    }
    const px = Math.max(1, Math.round(Number(target) || 0));
    const write = () => {
        const next = `${px}px`;
        if (variable) {
            el.dataset.wboListMax = next;
            el.style.setProperty(variable, next);
        }
        if (exact) { el.style.setProperty('height', next, 'important'); el.style.setProperty('min-height', next, 'important'); } else { el.style.removeProperty('height'); el.style.removeProperty('min-height'); }
        el.style.setProperty('max-height', next, 'important');
    };
    write();
    let actual = Math.round(el.clientHeight);
    let reapplied = false;
    if (Math.abs(actual - px) > 2) {
        write();
        actual = Math.round(el.clientHeight);
        reapplied = true;
    }
    if (typeof onApplied === 'function') onApplied({ target: px, actual, reapplied });
    if (record) noteTrail(actual);
    return { target: px, actual, reapplied };
}

function applyPickerListCap(listEl, { isolated = false, collapsed = false, search = false } = {}) {    if (!(listEl instanceof HTMLElement)) return null;
    if (listEl.closest('[data-wbo-editor-picker]')) syncMobileEditorCharacterRows(listEl);
    // S15/2.35.257: “全部”里的默认折叠仍属于 all 态；只有单组视图才有真正的 collapsed。
    if (!isolated) collapsed = false;
    const apply = () => {
        try {
            const capGroups = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
            const groupSections = [...listEl.querySelectorAll('.wbo-mp-sec:not(.wbo-mp-bare-sec)')];
            const groupCount = groupSections.length;
            const allSections = [...listEl.querySelectorAll('.wbo-mp-sec')];
            // 只用分组头测量行高：bare 行（当前角色/已全局）会随书名与胶囊变化，量它会抖。
            const firstBar = listEl.querySelector('.wbo-mp-sec-head') || listEl.querySelector('.wbo-mp-row');
            const measured = Boolean(firstBar);
            // W7/X5：行高在本次打开内量一次就冻结，后续点击复用（否则首帧 39→32 会让 px 跳 6px）。
            let rowH = Math.max(28, Math.round(measured ? firstBar.getBoundingClientRect().height : 33));
            if (Number(listEl._wboRowHCache) > 0) rowH = Number(listEl._wboRowHCache);
            else if (measured) listEl._wboRowHCache = rowH;
            const capPx = Math.min(Math.round((globalThis.innerHeight || 800) * 0.58), 480);
            // W1/W7：可视空间只在本列表第一次打开时量一次（opener 底边 → 视口底），
            // 之后的点击/折叠一律复用缓存，绝不把"被自己压小的框"当输入。
            let hostSpaceH = Number(listEl._wboHostSpaceH);
            if (!(hostSpaceH > 0)) {
                const listRect0 = listEl.getBoundingClientRect();
                hostSpaceH = Math.max(0, Math.round((globalThis.innerHeight || 800) - listRect0.top - 8));
                listEl._wboHostSpaceH = hostSpaceH;
            }
            // §46.1: expand/collapse comes from the same store the renderer writes, never from
            // a DOM class that may land after this measurement.
            const sectionGid = (section) => {
                const toggle = section.querySelector('[data-mp-toggle]');
                return toggle?.getAttribute('data-mp-toggle') || '';
            };
            const sectionExpanded = (section) => {
                const gid = sectionGid(section);
                if (!gid) return true;
                // 248 / ②: 合成块（全局 / 已收藏）没有保存键时必须默认折叠（AGENTS §0 R7）。
                // 有显式保存键才按用户的选择；expandedBlock 因此不会在无键时变成 __globals__。
                const synthetic = gid === EDITOR_GLOBALS_GROUP_ID || gid === SPECIAL_GROUPS.PINNED;
                const savedFold = readDropdownGroupFold(gid, { isolated: isolated || synthetic });
                if (savedFold === undefined && synthetic) return false;
                if (isolated && gid === EDITOR_GLOBALS_GROUP_ID) {
                    const view = String(listEl.dataset.wboActivePill || '');
                    if (view && view !== EDITOR_GLOBALS_GROUP_ID) {
                        return readDropdownGroupFold(`${EDITOR_GLOBALS_GROUP_ID}@${view}`, { isolated: true }) === false;
                    }
                }
                return savedFold === undefined
                    ? !isDropdownGroupCollapsed(gid, { isolated: isolated || synthetic, activePill: String(listEl.dataset.wboActivePill || '') })
                    : !savedFold;
            };
            let contentH = 0;
            const unitHeights = [];
            for (const section of listEl.querySelectorAll('.wbo-mp-sec')) {
                if (!(section instanceof HTMLElement) || !section.getClientRects().length) continue;
                const head = section.querySelector(':scope > .wbo-mp-sec-head');
                if (head instanceof HTMLElement) {
                    const headRects = head.getClientRects();
                    if (headRects.length) {
                        const h = headRects[0].height;
                        contentH += h;
                        unitHeights.push(h);
                    }
                }
                if (!sectionExpanded(section)) continue;
                const body = section.querySelector(':scope > .wbo-mp-sec-body');
                if (!(body instanceof HTMLElement)) continue;
                for (const child of body.children) {
                    if (!(child instanceof HTMLElement)) continue;
                    const childRects = child.getClientRects();
                    if (!childRects.length) continue;
                    const h = childRects[0].height;
                    contentH += h;
                    unitHeights.push(h);
                }
            }
            contentH = Math.max(0, Math.ceil(contentH));
            const expandedSections = collapsed
                ? []
                : allSections.filter((sec) => sectionExpanded(sec)
                    && sec.querySelector('.wbo-mp-sec-body .wbo-mp-row'));
            const expandedSection = expandedSections[expandedSections.length - 1] || null;
            const barsAbove = expandedSection ? allSections.indexOf(expandedSection) : 0;
            const bookRows = expandedSection ? [...expandedSection.querySelectorAll('.wbo-mp-row')] : [];
            const expandedBlock = expandedSection
                ? (sectionGid(expandedSection) || expandedSection.querySelector('.wbo-group-name')?.textContent?.trim() || 'unknown')
                : '';
            const bookRowH = Math.max(28, Math.round(bookRows[0]?.getBoundingClientRect().height || rowH - 1));
            const firstBookRowClass = String(bookRows[0]?.className || '');
            const bookCount = Math.min(bookRows.length, EXPANDED_ROWS);
            const expandedRaw = 0;
            // W1/W7：唯一公式。all = rowH×N+3（与内容/折叠无关）；single/search = min(N 行, contentH+2)。
            const viewKind = search ? 'search' : (isolated ? 'single' : 'all');
            const anyCollapsed = !search && allSections.some((sec) => sec.querySelector('[data-mp-toggle]') && !sectionExpanded(sec));
            const prevMax = Number(listEl._wboMaxPx) || 0;
            const decided = computeDropdownHeight({
                view: viewKind,
                rowH,
                N: capGroups,
                contentH,
                capPx,
                hostSpaceH,
                rowHeights: unitHeights,
                collapsed: viewKind === 'all' ? anyCollapsed : Boolean(collapsed),
            });
            if (viewKind === 'all') {
                if (!anyCollapsed) listEl._wboMaxPx = decided.maxPx;
                else {
                    // 收起态的 maxPx 不能只按"当前可见行"算；至少保留 N 行+余量的上限。
                    const floorMax = rowH * capGroups + Math.max(6, Math.ceil(rowH * 0.2));
                    decided.maxPx = Math.max(prevMax, floorMax, decided.maxPx);
                    decided.px = Math.min(decided.px, decided.maxPx);
                }
            }
            let px = decided.px;
            let mode = decided.mode;
            // 单组胶囊里"展开某组"仍是内容适配，但诊断沿用 expanded 标签（只影响读数，不影响公式）。
            if (isolated && expandedSection && bookCount >= 1) mode = 'expanded';
            const capped = decided.clamped;
            const minPx = decided.minPx;
            const pxFloorApplied = decided.pxFloorApplied;
            listEl.dataset.wboContentFloor = String(Math.min(capPx, contentH + 2));
            const sig = [
                isolated ? 'i' : 'a', collapsed ? 'c' : 'e', search ? 's' : '-',
                String(listEl.dataset.wboActivePill || ''),
                groupCount, capGroups, contentH, rowH,
                expandedSection ? `${barsAbove}:${bookCount}:${bookRowH}:${expandedBlock}` : '-',
                px, minPx, capped ? 1 : 0, hostSpaceH,
            ].join('|');
            const info = {
                state: search ? 'search' : (mode === 'collapsed' ? 'collapsed' : (isolated && expandedSection && bookCount >= 1 ? 'expanded' : (mode === 'n-bars' ? 'n-bars' : (isolated ? 'single' : 'fit')))),
                isolated, collapsed: Boolean(collapsed || anyCollapsed), capped, mode, measured, search,
                groups: groupCount, capGroups, rowH, capPx, px, minPx, maxPx: decided.maxPx, rowSum: decided.rowSum,
                pxFloorApplied,
                contentH, barsAbove, bookCount, bookRowH, expandedRaw, expandedBlock,
                rowHeights: unitHeights.slice(0, Math.max(1, capGroups)).map((h) => Math.round(h)),
                expanded: isolated && Boolean(expandedSection) && bookCount >= 1,
                listH: listEl.clientHeight, containerH: hostSpaceH,
                pxEffective: px, clampedByContainer: capped, firstBookRowClass,
                fitInputs: {
                    formulaPx: decided.formulaPx,
                    minPx,
                    maxPx: decided.maxPx,
                    hostSpaceH,
                    viewportH: Math.round(globalThis.innerHeight || 800),
                    containerHFrom: 'viewport-anchor@open',
                    containerH: hostSpaceH,
                },
            };
            if (measured && listEl.dataset.wboCapSig === sig) return listEl._wboCapInfo || info;
            const action = mode === 'collapsed' ? 'collapse' : (anyCollapsed ? 'collapse' : (search ? 'open' : 'expand'));
            const heightWrite = applyDropdownHeight(listEl, {
                target: px,
                variable: '--wbo-mp-list-max',
                exact: mode === 'n-bars',
                action,
                view: String(listEl.dataset.wboActivePill || 'all'),
                gatedBy: mode,
            });
            // §47 H3: make the list a non-shrinking flex item, then read the real height back.
            listEl.style.setProperty('flex', '0 0 auto', 'important');
            // §44 removes every lower bound, including the old v2.35.235 min-height.
            listEl.style.removeProperty('--wbo-mp-list-min');
            listEl.dataset.wboListMin = '';
            const actualH = heightWrite.actual || Math.round(listEl.clientHeight);
            info.pxEffective = actualH;
            info.listH = actualH;
            info.heightReapplied = Boolean(heightWrite.reapplied);
            {
                // One walk for both R2 read-back numbers (last visible unit) and the R16 counters
                // (rowsVisible). Every unit is read with a single getClientRects() and the list rect
                // is measured once, instead of once per row.
                const listRect = listEl.getBoundingClientRect();
                let lastUnitBottom = listRect.top;
                let visibleUnits = 0;
                let renderedBookRows = 0;
                for (const unit of listEl.querySelectorAll('.wbo-mp-row, .wbo-mp-sec-head')) {
                    const rects = unit.getClientRects();
                    if (!rects.length) continue;
                    const r = rects[0];
                    if (unit.classList.contains('wbo-mp-row')) renderedBookRows += 1;
                    if (r.bottom <= listRect.bottom + 1 && r.bottom > lastUnitBottom) lastUnitBottom = r.bottom;
                    if (r.bottom > listRect.top && r.top < listRect.bottom) visibleUnits += 1;
                }
                const cs = getComputedStyle(listEl);
                info.rowHExact = Number(firstBar?.getBoundingClientRect().height.toFixed(2) || 0);
                info.listBottom = Math.round(listRect.bottom);
                info.lastVisibleRowBottom = Math.round(lastUnitBottom ?? listRect.top);
                info.paddingTop = Math.round(parseFloat(cs.paddingTop) || 0);
                info.paddingBottom = Math.round(parseFloat(cs.paddingBottom) || 0);
                info.rowsVisible = isolated ? renderedBookRows : visibleUnits;
            }
            info.clampedByContainer = info.clampedByContainer || Math.abs(actualH - px) > 2;
            // W7：同一视图连点标题的 px 序列（诊断直接判极差）。
            {
                const history = Array.isArray(listEl._wboPxHistory) ? listEl._wboPxHistory : [];
                const prevPx = history.length ? history[history.length - 1].px : px;
                const phase = px < prevPx ? 'collapse' : (px > prevPx ? 'expand' : (history.at(-1)?.phase || 'expand'));
                history.push({ at: Date.now(), px, target: px, action, phase });
                listEl._wboPxHistory = history.slice(-12);
                const expandPx = listEl._wboPxHistory.filter((e) => e.phase === 'expand').slice(-5).map((e) => e.px);
                const collapsePx = listEl._wboPxHistory.filter((e) => e.phase === 'collapse').slice(-5).map((e) => e.px);
                info.grewOnClick = px > decided.maxPx + 2;
                info.heightStable = {
                    expand: { clicks: expandPx.length, pxValues: expandPx, spread: pxSpread(expandPx) },
                    collapse: { clicks: collapsePx.length, pxValues: collapsePx, spread: pxSpread(collapsePx) },
                    grewOnClick: info.grewOnClick,
                };
            }
            {
                const favSec = listEl.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
                const favBody = favSec?.querySelector(':scope > .wbo-mp-sec-body') || null;
                const favRows = favBody ? [...favBody.querySelectorAll('.wbo-mp-row')] : [];
                _diag.favorites = {
                    pinnedTotal: Array.isArray(_latestSettings?.pinnedBooks) ? _latestSettings.pinnedBooks.length : 0,
                    rowsRendered: favRows.length,
                    // W4/X5：该块存在（pinnedTotal>0）即 bodyRendered=true；折叠只是不渲染 body。
                    bodyRendered: Boolean(favSec) || (Array.isArray(_latestSettings?.pinnedBooks) && _latestSettings.pinnedBooks.length > 0),
                    neutralLine: Boolean(favBody?.querySelector('.wbo-favorites-only-globals'))
                        || (!favSec && Array.isArray(_latestSettings?.pinnedBooks) && _latestSettings.pinnedBooks.length > 0),
                    bodyH: favBody ? Math.round(favBody.getBoundingClientRect().height)
                        : (Array.isArray(_latestSettings?.pinnedBooks) && _latestSettings.pinnedBooks.length > 0 ? Math.max(1, Math.round(rowH)) : 0),
                    px: actualH,
                    contentH,
                };
            }
            info.blankRows = 0;
            info.clampedByContainer = Math.abs(actualH - px) > 2;
            info.capStaleRecomputed = false;
            if (info.clampedByContainer) {
                info.capStaleRecomputed = true;
                try {
                    globalThis.requestAnimationFrame?.(() => {
                        listEl.dataset.wboCapSig = '';
                        apply();
                    });
                } catch { /* ignore */ }
            }
            listEl._wboCapInfo = info;
            capTextBadges(listEl);
            if (!collapsed && isolated) ensureActiveMobileHeadVisible(listEl);
            noteDropdownLimitCap(info);
            if (listEl.dataset.wboInstanceRole && info.measured && info.rowHeights.length && info.pxEffective > 0) {
                const row = listEl.querySelector('.wbo-mp-row, .wbo-mp-sec-head');
                updateDropdownInstance(listEl.dataset.wboInstanceRole, {
                    cap: { ...info, N: capGroups },
                    rowGeometry: { picker: measureRowGeometry(listEl, row) },
                    favorites: _diag.favorites,
                });
            }
            return info;
        } catch { return null; }
    };
    const first = apply();
    // 只在这种"首帧量不到行高"的情况下补测一次；量到了就不再排第二帧。
    if (first && !first.measured) {
        try {
            globalThis.requestAnimationFrame?.(() => apply());
        } catch { /* ignore */ }
    }
    return first;
}

function noteDropdownLimitStats({ raw, mobile, resolved, stats, listEl }) {
    try {
        _diag.dropdownLimit = {
            cap: _diag.dropdownLimitCap || { mobile: false, px: 0, pxEffective: 0, rowsVisible: 0, blankRows: 0 },
            raw: raw === undefined ? '(默认)' : String(raw),
            mobile: Boolean(mobile),
            resolved,
            sections: stats?.sections ?? 0,
            expanded: stats?.expanded ?? 0,
            collapsed: stats?.collapsed ?? 0,
            listH: listEl?.clientHeight ?? 0,
            scrollH: listEl?.scrollHeight ?? 0,
            hostCss: (() => {
                const results = listEl?.closest?.('.select2-results');
                const dropdown = listEl?.closest?.('.select2-dropdown');
                if (!results) return null;
                const style = getComputedStyle(results);
                return {
                    results: { height: style.height, maxHeight: style.maxHeight },
                    dropdown: dropdown ? { height: getComputedStyle(dropdown).height, maxHeight: getComputedStyle(dropdown).maxHeight } : null,
                };
            })(),
            at: Date.now(),
        };
    } catch { /* ignore */ }
}

/**
 * 保证列表顶部那块「当前角色 / 已开启的全局世界书」（`.wbo-mp-bare-sec`）在可见范围内。
 *
 * 用户的验收标准（2026-11-30 真机）：**任何情况下**打开选择器、折叠或展开任何分组之后，
 * 顶部都应该看得到「当前角色」和「已开启的全局世界书」。
 * 折叠后列表变短，但 `scrollTop` 可能还停在把顶部那块顶出去的位置 —— 这里显式检查一次。
 *
 * 注意：**不要**用 `scrollIntoView()` —— 它会连带滚动外层容器（整个面板/抽屉跟着动）。
 * @param {HTMLElement} listEl
 */
function keepLeadingBareSectionVisible(listEl) {
    if (!(listEl instanceof HTMLElement)) return;
    const bare = listEl.querySelector('.wbo-mp-bare-sec');
    if (!(bare instanceof HTMLElement)) return;
    try {
        if (bare.getBoundingClientRect().top < listEl.getBoundingClientRect().top - 1) listEl.scrollTop = 0;
    } catch { /* ignore */ }
}

export function installListScrollAffordance(listEl) {
    if (!(listEl instanceof HTMLElement) || listEl.dataset.wboScrollHint === '1') return null;
    listEl.dataset.wboScrollHint = '1';
    const hasStickyHeadOcclusion = listEl.id === 'wbo-mp-list' || listEl.id === 'wbo-pop-list';
    let timer = null;
    let syncFrame = null;
    let disposed = false;
    const clippedBodies = new Map();
    const restoreBodyClip = (body) => {
        const saved = clippedBodies.get(body);
        if (!saved) return;
        for (const [property, value] of Object.entries(saved)) {
            if (value.value) body.style.setProperty(property, value.value, value.priority);
            else body.style.removeProperty(property);
        }
        body.removeAttribute('data-wbo-sticky-head-clip-px');
        clippedBodies.delete(body);
    };
    const syncStickyHeadOcclusion = () => {
        if (!hasStickyHeadOcclusion || disposed) return;
        const popover = listEl.closest('.wbo-mp-popover');
        if (!(popover instanceof HTMLElement) || popover.dataset.wboPalette !== 'host') {
            for (const body of [...clippedBodies.keys()]) restoreBodyClip(body);
            listEl._wboStickyHeadOcclusion = { enabled: false, clippedBodies: 0, maxClipPx: 0 };
            return;
        }
        const scrollTop = Math.round(listEl.scrollTop * 10) / 10;
        if (popover.style.getPropertyValue('--wbo-shared-head-cover')) {
            for (const body of [...clippedBodies.keys()]) restoreBodyClip(body);
            listEl._wboStickyHeadOcclusion = { enabled: true, strategy: 'solid-heading', scrollTop, clippedBodies: 0, maxClipPx: 0 };
            return;
        }
        // At the initial top position, no row can have scrolled under the sticky heading.
        // Avoid measuring headings and section bodies until a real overlap is possible.
        if (scrollTop <= 0.5) {
            for (const body of [...clippedBodies.keys()]) restoreBodyClip(body);
            listEl._wboStickyHeadOcclusion = { enabled: true, scrollTop, headId: null,
                headTop: null, headBottom: null, clippedBodies: 0, maxClipPx: 0 };
            return;
        }
        const listRect = listEl.getBoundingClientRect();
        const listTop = listRect.top + listEl.clientTop;
        const listBottom = listRect.bottom - listEl.clientTop;
        const nextClips = new Map();
        // Hit testing at the list edge finds the active sticky heading without measuring
        // every heading or scanning all section bodies/book rows on each scroll frame.
        const hit = document.elementFromPoint(listRect.left + listEl.clientLeft + 2, listTop + 1);
        const stickyHead = hit instanceof Element ? hit.closest('.wbo-mp-sec-head') : null;
        const headRect = stickyHead instanceof HTMLElement && listEl.contains(stickyHead)
            ? stickyHead.getBoundingClientRect() : null;
        const isStickyAtEdge = headRect && headRect.top <= listTop + 1 && headRect.bottom > listTop + 1;
        const body = isStickyAtEdge
            ? stickyHead.closest('.wbo-mp-sec')?.querySelector(':scope > .wbo-mp-sec-body')
            : null;
        const bodyRect = body instanceof HTMLElement ? body.getBoundingClientRect() : null;
        if (bodyRect && bodyRect.bottom > listTop && bodyRect.top < listBottom) {
            const clipPx = Math.max(0, Math.min(bodyRect.height, headRect.bottom - bodyRect.top));
            if (clipPx >= 1) nextClips.set(body, Math.round(clipPx * 10) / 10);
        }
        for (const body of [...clippedBodies.keys()]) {
            if (!nextClips.has(body)) restoreBodyClip(body);
        }
        for (const [body, clipPx] of nextClips) {
            if (!clippedBodies.has(body)) {
                clippedBodies.set(body, Object.fromEntries(['clip-path', '-webkit-clip-path'].map((property) => [property, {
                    value: body.style.getPropertyValue(property),
                    priority: body.style.getPropertyPriority(property),
                }])));
            }
            const value = 'inset(' + clipPx + 'px 0px 0px 0px)';
            if (body.style.getPropertyValue('clip-path') !== value
                || body.style.getPropertyPriority('clip-path') !== 'important') {
                body.style.setProperty('clip-path', value, 'important');
                body.style.setProperty('-webkit-clip-path', value, 'important');
                body.setAttribute('data-wbo-sticky-head-clip-px', String(clipPx));
            }
        }
        listEl._wboStickyHeadOcclusion = {
            enabled: true,
            scrollTop,
            headId: isStickyAtEdge ? stickyHead.dataset.mpToggle || stickyHead.dataset.popToggle || null : null,
            headTop: isStickyAtEdge ? Math.round(headRect.top * 10) / 10 : null,
            headBottom: isStickyAtEdge ? Math.round(headRect.bottom * 10) / 10 : null,
            clippedBodies: nextClips.size,
            maxClipPx: nextClips.size ? Math.max(...nextClips.values()) : 0,
        };
    };
    // 只在状态真的变化时才写 class：在 ResizeObserver 回调里改样式会再触发自己，
    // 真机上表现为 ResizeObserver loop completed with undelivered notifications。
    let lastEnd = null;
    let lastScrollable = null;
    const syncEnd = () => {
        if (disposed || !listEl.isConnected) return;
        const atEnd = listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 4;
        const scrollable = listEl.scrollHeight > listEl.clientHeight + 4;
        if (atEnd !== lastEnd) {
            lastEnd = atEnd;
            listEl.classList.toggle('is-scroll-end', atEnd);
        }
        if (scrollable !== lastScrollable) {
            lastScrollable = scrollable;
            listEl.classList.toggle('is-scrollable', scrollable);
        }
    };
    let mo = null;
    const disconnect = () => {
        if (disposed) return;
        disposed = true;
        try { mo?.disconnect(); } catch { /* ignore */ }
        listEl.removeEventListener('scroll', onScroll);
        if (syncFrame !== null) {
            cancelAnimationFrame(syncFrame);
            syncFrame = null;
        }
        for (const body of [...clippedBodies.keys()]) restoreBodyClip(body);
        listEl._wboStickyHeadOcclusion = null;
        if (timer) { clearTimeout(timer); timer = null; }
        delete listEl.dataset.wboScrollHint;
    };
    const runSyncFrame = () => {
        syncFrame = null;
        if (disposed || !listEl.isConnected) return;
        syncEnd();
        if (hasStickyHeadOcclusion) syncStickyHeadOcclusion();
    };
    const scheduleSyncFrame = () => {
        if (disposed || syncFrame !== null || !listEl.isConnected) return;
        syncFrame = requestAnimationFrame(runSyncFrame);
    };
    const onScroll = () => {
        if (disposed) return;
        listEl.classList.add('is-scrolling');
        if (hasStickyHeadOcclusion) scheduleSyncFrame();
        else syncEnd();
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            if (!disposed && listEl.isConnected) listEl.classList.remove('is-scrolling');
        }, 800);
    };
    listEl.addEventListener('scroll', onScroll, { passive: true });
    // 不用 ResizeObserver：在本列表上 observe 	size 再改 class 会自激（真机报 ResizeObserver loop）。
    // 改为「内容变化（MutationObserver）+ 窗口尺寸变化」两种时机重算，够用且绝不自激。
    if (typeof MutationObserver === 'function') {
        mo = new MutationObserver(() => {
            if (disposed) return;
            // 列表已被移出文档 → 自己断开（AGENTS §21 的第二道保险：
            // 关闭路径若因任何原因没跑到 dispose，也不会把观察器挂在 detached 节点上）。
            if (!listEl.isConnected) {
                disconnect();
                return;
            }
            scheduleSyncFrame();
        });
    }
    try { mo?.observe(listEl, { childList: true, subtree: true }); } catch { /* ignore */ }
    // 不挂 window resize：滚动 + 内容变化（MutationObserver）已足够，避免全局监听计数与泄漏。
    scheduleSyncFrame();
    // 返回回收句柄（AGENTS §21）：列表被移除时若不断开，这个 MO 会跟着 detached 节点一直活着。
    // 实测：开→关一次选择器 = MutationObserver created 3 / live 1（每次开合 +1）。
    return { disconnect };
}

export function syncMobileEditorTriggerLabel() {
    const trigger = document.getElementById(MOBILE_TRIGGER_ID);
    const selectEl = document.getElementById('world_editor_select');
    if (!(trigger instanceof HTMLElement) || !(selectEl instanceof HTMLSelectElement)) return;
    const selectedOpt = selectEl.selectedOptions?.[0];
    const isSelected = Boolean(selectedOpt && selectedOpt.value !== '');
    const realName = isSelected ? (selectedOpt.textContent || '').trim() : '';
    const meta = realName ? _latestClassification?.byName?.get(realName) : null;
    const placeholderText = selectEl.querySelector('option[value=""]')?.textContent?.trim() || '--- 选择以编辑 ---';
    const label = isSelected ? (meta?.primaryTitle || realName) : placeholderText;

    const textSpan = trigger.querySelector('.wbo-mobile-trigger-text');
    if (textSpan) textSpan.textContent = label;
    trigger.classList.toggle('is-placeholder', !isSelected);
}

/**
 * Mirror the exact live visual geometry & theme tokens of a native `<select>` onto our
 * custom trigger button so swapping `<select>` <-> trigger never turns thicker or squarer!
 * @param {HTMLSelectElement} selectEl
 * @param {HTMLElement} triggerEl
 */
function readWorldbookControlFont(selectEl) {
    const nativeFont = getComputedStyle(selectEl).fontFamily;
    const parent = selectEl.parentElement;
    if (!parent) return nativeFont;
    const themeFont = getComputedStyle(parent).fontFamily;
    if (!nativeFont || !themeFont || nativeFont === themeFont) return nativeFont || themeFont;

    // A generic host control rule can keep a stock font even when drawer text has a theme font.
    // Keep a select-specific theme override when it differs from a generic select in the same scope.
    const neutral = document.createElement('select');
    neutral.multiple = selectEl.multiple;
    neutral.setAttribute('aria-hidden', 'true');
    neutral.style.setProperty('display', 'none', 'important');
    parent.append(neutral);
    try {
        if (getComputedStyle(neutral).fontFamily !== nativeFont) return nativeFont;
        // An unstyled document may use the browser's default serif. Keep the host
        // control font in that case so plain themes retain their existing row metrics.
        if (themeFont !== getComputedStyle(document.documentElement).fontFamily) return themeFont;
        neutral.style.setProperty('font-family', 'initial', 'important');
        return getComputedStyle(neutral).fontFamily === themeFont ? nativeFont : themeFont;
    } finally { neutral.remove(); }
}

function syncWorldbookPickerFont(root, selectEl) {
    const font = getOutsideDropdownPalette() === 'host' && readWorldbookControlFont(selectEl);
    syncPickerFontFollow(root, Boolean(font));
    if (font) root.style.setProperty('--wbo-picker-font', font);
    else root.style.removeProperty('--wbo-picker-font');
    return font;
}

export function syncPickerFontFollow(root, followsHost = getOutsideDropdownPalette() === 'host') {
    const attribute = 'data-wbo-picker-font-follow';
    if (root.hasAttribute(attribute) === followsHost) return;
    if (followsHost) root.setAttribute(attribute, '');
    else root.removeAttribute(attribute);
}

export function mountDesktopBindingTheme(root, list, selectEl, role) {
    const context = selectEl.closest('dialog, [role="dialog"]') || selectEl.closest('.character_world');
    root.dataset.wboInstanceRole = role;
    const dispose = ensureDropdownSurface(root, list, () => {
        syncWorldbookPickerFont(root, selectEl);
        updateDropdownInstance(role, { background: readDropdownBackground(root, list, getPowerUserSettings()?.theme) });
    }, {
        reference: () => getOutsideDropdownPalette() === 'host'
            ? createHostWorldbookSurfaceReference(context, { excludeRoot: root }) : null,
        fontSource: selectEl,
        inkContrastFloor: 4.5,
    });
    return () => {
        dispose();
        delete root.dataset.wboInstanceRole;
    };
}

function mirrorNativeSelectAppearance(selectEl, triggerEl) {
    if (!selectEl || !triggerEl) return;
    const vw = globalThis.innerWidth || 0;
    const wasHidden = selectEl.classList.contains('wbo-mobile-select-hidden');
    if (wasHidden) selectEl.classList.remove('wbo-mobile-select-hidden');
    try {
        // For `<select multiple>`, browsers default to a tall 4-row list box; mirror a clean single-line
        // height from the sibling primary `<select>` (or cap at 38px) so it never looks bloated!
        const styleSource = (selectEl.multiple && selectEl.closest('.character_world')?.querySelector('.character_world_info_selector'))
            || selectEl;
        const srcWasHidden = styleSource !== selectEl && styleSource.classList.contains('wbo-mobile-select-hidden');
        if (srcWasHidden) styleSource.classList.remove('wbo-mobile-select-hidden');
        try {
            const cs = globalThis.getComputedStyle(styleSource);
            const selfCs = styleSource === selectEl ? cs : globalThis.getComputedStyle(selectEl);
            const fontFamily = getOutsideDropdownPalette() === 'host' ? readWorldbookControlFont(styleSource) : cs.fontFamily;
            // T3: the cache must follow the active theme, not only viewport width. A closed trigger
            // kept the previous theme's paint because the cached metrics were reused verbatim.
            const signature = [cs.backgroundColor, cs.color, cs.borderTopColor, cs.borderTopWidth,
                cs.borderRadius, cs.boxShadow, cs.fontSize, fontFamily, cs.fontWeight].join('|');
            const cached = _nativeAppearanceCache.get(selectEl);
            if (cached && cached.vw === vw && cached.multiple === Boolean(selectEl.multiple) && cached.signature === signature) {
                Object.assign(triggerEl.style, cached.metrics);
                return;
            }
            const rect = styleSource.getBoundingClientRect();
            const rawH = rect.height > 14 ? Math.round(rect.height) : parseFloat(cs.height);
            const finalH = Number.isFinite(rawH) && rawH > 14
                ? Math.min(selectEl.multiple ? 38 : 48, Math.max(selectEl.multiple ? 28 : 22, Math.round(rawH)))
                : 32;
            const padLeft = parseFloat(cs.paddingLeft) || 10;
            const metrics = {
                height: `${finalH}px`,
                minHeight: `${finalH}px`,
                maxHeight: `${finalH}px`,
                lineHeight: '1.35',
                borderRadius: cs.borderRadius,
                border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
                backgroundColor: cs.backgroundColor,
                color: cs.color,
                fontSize: cs.fontSize,
                fontFamily,
                fontWeight: cs.fontWeight,
                boxShadow: cs.boxShadow,
                padding: `0 ${Math.max(8, Math.round(padLeft))}px`,
                marginTop: selfCs.marginTop,
                marginRight: selfCs.marginRight,
                marginBottom: selfCs.marginBottom,
                marginLeft: selfCs.marginLeft,
                alignSelf: selfCs.alignSelf && selfCs.alignSelf !== 'auto' ? selfCs.alignSelf : '',
                verticalAlign: selfCs.verticalAlign,
            };
            Object.assign(triggerEl.style, metrics);
            if (rect.height > 14) {
                _nativeAppearanceCache.set(selectEl, { vw, multiple: Boolean(selectEl.multiple), signature, metrics });
            }
        } finally {
            if (srcWasHidden) styleSource.classList.add('wbo-mobile-select-hidden');
        }
    } catch {
        // Fallback to theme defaults
    } finally {
        if (wasHidden) selectEl.classList.add('wbo-mobile-select-hidden');
    }
}

/**
 * Check whether a pointer/mouse event's viewport coordinates fall inside a visible element's rect.
 * Used when a full-screen `.wbo-mp-backdrop` intercepts `pointerdown` right over the trigger button.
 * @param {Event | null | undefined} ev
 * @param {Element | null | undefined} el
 */
function isPointInsideElementRect(ev, el) {
    if (!(el instanceof Element)) return false;
    const x = ev?.clientX;
    const y = ev?.clientY;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const rect = el.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0 && rect.height > 0)) return false;
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

/**
 * Consume a recent `wboDismissedTapAt` marker set by `onGlobalDismiss` when a `pointerdown`
 * on `.wbo-mp-backdrop` over `triggerEl` closed the overlay right before the synthesized `click`.
 * @param {HTMLElement | null | undefined} triggerEl
 * @param {number} [windowMs]
 */
function consumeRecentDismissedTap(triggerEl, windowMs = 600) {
    if (!(triggerEl instanceof HTMLElement)) return false;
    const ts = Number(triggerEl.dataset.wboDismissedTapAt || 0);
    delete triggerEl.dataset.wboDismissedTapAt;
    return ts > 0 && Date.now() - ts < windowMs;
}

/**
 * Mount or remove the iOS/mobile grouped worldbook trigger button in place of the native `<select>`.
 * @param {HTMLSelectElement} selectEl
 * @param {boolean} enabled
 */
function syncMobileEditorTrigger(selectEl, enabled) {
    if (!enabled) {
        _closeMobileEditorPicker?.();
        _mobileEditorAnchorObserver?.disconnect();
        _mobileEditorAnchorObserver = null;
        _mobileEditorAnchorSelect?.classList.remove('wbo-editor-trigger-anchor');
        _mobileEditorAnchorSelect = null;
        selectEl?.classList.remove('wbo-editor-trigger-anchor');
        _mobileEditorTrigger?.remove();
        _mobileEditorTrigger = null;
        document.getElementById(MOBILE_PICKER_OVERLAY_ID)?.remove();
        return;
    }
    if (!selectEl) return;

    let trigger = _mobileEditorTrigger;
    if (!trigger) {
        trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.id = MOBILE_TRIGGER_ID;
        trigger.className = 'wbo-mobile-editor-trigger';
        trigger.innerHTML = `
            <span class="wbo-mobile-trigger-text">--- 选择以编辑 ---</span>
            <i class="fa-solid fa-chevron-down wbo-mobile-trigger-chev"></i>
        `;
        trigger.addEventListener('pointerdown', (ev) => {
            // A dismissing tap can remove the full-screen backdrop before its synthesized click
            // is retargeted. If that click never reaches this button, expire the marker on the
            // next physical tap so a quick deliberate reopen is not swallowed as the old tap.
            if (ev.isTrusted && trigger.dataset.wboDismissedTapAt) delete trigger.dataset.wboDismissedTapAt;
        }, true);
        trigger.addEventListener('click', (ev) => {
            if (consumeRecentDismissedTap(trigger)) {
                ev.preventDefault();
                ev.stopPropagation();
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            closeAllOpenWorldDropdowns({ except: 'editor' });
            openMobileEditorPickerSheet();
        });
        mirrorNativeSelectAppearance(selectEl, trigger);
        _mobileEditorTrigger = trigger;
    } else {
        // T3: even when the cache exists, re-check the theme signature so a closed trigger
        // follows a theme/stylesheet change without reopening.
        mirrorNativeSelectAppearance(selectEl, trigger);
    }
    trigger._wboSourceSelect = selectEl;
    if (_mobileEditorAnchorSelect !== selectEl) {
        _mobileEditorAnchorObserver?.disconnect();
        _mobileEditorAnchorSelect?.classList.remove('wbo-editor-trigger-anchor');
        _mobileEditorAnchorSelect = selectEl;
        if (typeof ResizeObserver === 'function') {
            _mobileEditorAnchorObserver = new ResizeObserver(() => placeMobileEditorTrigger(selectEl, trigger));
            _mobileEditorAnchorObserver.observe(selectEl);
        }
    }

    selectEl.classList.add('wbo-editor-trigger-anchor');
    placeMobileEditorTrigger(selectEl, trigger);
    syncMobileEditorTriggerLabel();
}

function placeMobileEditorTrigger(selectEl, trigger) {
    if (!selectEl.isConnected) return;
    if (selectEl.nextElementSibling !== trigger) selectEl.insertAdjacentElement('afterend', trigger);
    // The native select stays in the host's layout, including when the host moves it to a new row.
    const rect = selectEl.getBoundingClientRect();
    const container = trigger.offsetParent;
    if (!container || !rect.width || !rect.height) {
        trigger.style.visibility = 'hidden';
        return;
    }
    const initial = !trigger.style.left;
    const painted = trigger.getBoundingClientRect();
    const left = (parseFloat(trigger.style.left) || 0) + rect.left - painted.left;
    const top = (parseFloat(trigger.style.top) || 0) + rect.top - painted.top;
    if (initial || Math.abs(rect.left - painted.left) > 0.05) trigger.style.left = left + 'px';
    if (initial || Math.abs(rect.top - painted.top) > 0.05) trigger.style.top = top + 'px';
    const width = rect.width + 'px';
    if (trigger.style.width !== width) trigger.style.width = width;
    const height = rect.height + 'px';
    if (trigger.style.height !== height) {
        Object.assign(trigger.style, { height, minHeight: height, maxHeight: height });
    }
    trigger.style.visibility = '';
}

const editorBoundShells = new WeakSet();

function getBoundEditorDisplay(selectEl) {
    if (!selectEl) return null;
    const container = globalThis.jQuery?.(selectEl)?.data('select2')?.$container?.[0];
    if (!container?.isConnected) return null;
    editorBoundShells.add(container);
    return container;
}

function getEditorSelect2Copies(selectEl, bound, scope) {
    const labelId = bound?.querySelector('.select2-selection__rendered')?.id;
    const expected = `select2-${selectEl.id}`;
    return [...(scope?.querySelectorAll('.select2-container') || [])].filter((shell) => {
        if (shell === bound) return false;
        if (editorBoundShells.has(shell)) return true;
        const label = shell.querySelector('.select2-selection__rendered')?.id;
        return Boolean(label && (label === labelId || label === expected + '-container'))
            || [...shell.querySelectorAll('[aria-controls], [aria-owns]')].some((node) =>
                node.getAttribute('aria-controls') === expected + '-results' || node.getAttribute('aria-owns') === expected + '-results');
    });
}

function reconcileEditorEntrypoint(selectEl) {
    const bound = getBoundEditorDisplay(selectEl);
    const trigger = _mobileEditorTrigger;
    if (trigger) {
        if (bound) syncMobileEditorTrigger(selectEl, false);
        else placeMobileEditorTrigger(selectEl, trigger);
    }
    const scope = selectEl.closest('#world_popup');
    const copies = new Set(getEditorSelect2Copies(selectEl, bound, scope));
    scope?.querySelectorAll('.wbo-inactive-editor-select2').forEach((shell) => {
        if (!copies.has(shell)) shell.classList.remove('wbo-inactive-editor-select2');
    });
    for (const shell of copies) shell.classList.add('wbo-inactive-editor-select2');
    const active = Boolean(bound?.getClientRects().length && getComputedStyle(bound).visibility === 'visible');
    selectEl.classList.toggle('wbo-editor-select2-backed', active);
    bound?.classList.toggle('wbo-editor-font-follow', active);
    return bound;
}

const editorEntrypointIds = new WeakMap();
let editorEntrypointSequence = 0;

function readEditorEntrypoints() {
    const select = document.getElementById('world_editor_select');
    if (!select) return null;
    const bound = getBoundEditorDisplay(select);
    const identity = (node) => {
        if (!editorEntrypointIds.has(node)) editorEntrypointIds.set(node, ++editorEntrypointSequence);
        return editorEntrypointIds.get(node);
    };
    const describe = (el) => {
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        const hit = rect.width > 0 && rect.height > 0
            ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
        const parents = [];
        for (let node = el.parentElement; node && parents.length < 6; node = node.parentElement) {
            parents.push({ identity: identity(node), node: node.id ? '#' + node.id : node.tagName.toLowerCase(),
                classes: node.classList.length ? hashDiagLabel([...node.classList].join(' ')) : null });
        }
        const label = el.querySelector('.select2-selection__rendered')?.id;
        return {
            identity: identity(el), tag: el.tagName.toLowerCase(), id: el.id || null, parents,
            bindingLabel: label ? hashDiagLabel(label) : null, role: el.getAttribute('role'),
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            visible: !el.matches('.select2-hidden-accessible') && getComputedStyle(el).visibility === 'visible'
                && rect.width > 0 && rect.height > 0,
            clickable: Boolean(hit && el.contains(hit)),
            hit: hit ? { identity: identity(hit), tag: hit.tagName.toLowerCase(), role: hit.getAttribute('role') } : null,
        };
    };
    const scope = select.closest('#world_popup');
    const copies = getEditorSelect2Copies(select, bound, scope);
    const trigger = document.getElementById(MOBILE_TRIGGER_ID);
    const seen = new Set([select, bound, trigger, ...copies]);
    const candidates = [...(scope?.querySelectorAll('select, .select2-container, [role="combobox"]') || [])]
        .filter((node) => !seen.has(node) && !node.parentElement.closest('.select2-container, .world_entry, #world_popup_entries_list, .select2-dropdown'))
        .slice(0, 20);
    return {
        native: describe(select), boundSelect2: describe(bound), sameSelect: Boolean(bound),
        wbo: describe(trigger), otherSelect2: copies.map(describe), candidates: candidates.map(describe),
    };
}

/**
 * Resolve palette for in-host dropdown popovers outside the Group Manager modal:
 * defaults to `'host'` (follows active SillyTavern theme seamlessly) unless user explicitly opts out.
 */
function getOutsideDropdownPalette() {
    if (_latestSettings?.outsideDropdownFollowHostTheme !== false) {
        return 'host';
    }
    return _latestSettings?.themePalette || 'classic';
}

/**
 * Resolve light/dark class for in-host dropdown popovers (always matches host when following host theme).
 */
function detectMobilePickerThemeClass() {
    if (_latestSettings?.outsideDropdownFollowHostTheme === false) {
        const mode = _latestSettings?.themeMode || 'auto';
        if (mode === 'light') return 'wbo-theme-light';
        if (mode === 'dark') return 'wbo-theme-dark';
    }
    try {
        const probe = document.getElementById('WorldInfo') || document.body;
        const m = (probe ? globalThis.getComputedStyle(probe).color : '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
        if (m) {
            const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
            return lum < 140 ? 'wbo-theme-light' : 'wbo-theme-dark';
        }
    } catch { /* ignore */ }
    return 'wbo-theme-dark';
}

/** Resolve the host's worldbook dropdown material without depending on theme names or tokens. */
function createHostWorldbookSurfaceReference(contextRoot = null, { excludeRoot = null } = {}) {
    const requestedContext = contextRoot?.isConnected ? contextRoot : null;
    const hostPanel = document.getElementById('WorldInfo');
    const contextSurface = (requestedContext
        ? (requestedContext.matches?.('.drawer-content') ? requestedContext : requestedContext.closest?.('.drawer-content') || requestedContext.querySelector?.('.drawer-content') || requestedContext)
        : hostPanel?.isConnected
            ? (hostPanel.matches?.('.drawer-content') ? hostPanel : hostPanel.querySelector?.('.drawer-content') || hostPanel)
            : null);
    const identifyContext = (node) => node instanceof HTMLDialogElement
        ? 'dialog#' + (node.id || '(anonymous)')
        : node?.id ? '#' + node.id : node?.tagName?.toLowerCase() || null;
    const selectors = [
        '.select2-dropdown[data-wbo-instance-role="primaryGlobal"]',
        '.select2-dropdown[data-wbo-instance-role="editor"]',
        '.select2-dropdown[data-wbo-instance-role="foreignGlobal"]',
    ];
    for (const selector of selectors) {
        const candidates = requestedContext
            ? [...(requestedContext.matches?.(selector) ? [requestedContext] : []), ...requestedContext.querySelectorAll(selector)]
            : [...document.querySelectorAll(selector)];
        const root = candidates.find((node) => node !== excludeRoot && node.isConnected && node.getClientRects().length);
        const list = root?.querySelector('.select2-results__options');
        if (root && list) return { root, list, kind: 'connected-worldbook-dropdown',
            context: identifyContext(requestedContext || root.closest?.('#WorldInfo, dialog, .drawer, [role="dialog"]') || hostPanel),
            contextSurface };
    }

    // The mobile picker replaces the native editor select, so there may be no live Select2
    // dropdown to sample. Build a hidden real-shaped Select2 surface so host selectors still
    // resolve against the current theme. It is short-lived and never receives plugin paint.
    const shell = document.createElement('span');
    shell.className = 'select2-container select2-container--default select2-container--open';
    shell.dataset.wboSurfaceProbe = 'true';
    shell.setAttribute('aria-hidden', 'true');
    shell.style.cssText = 'position:fixed!important;left:-10000px!important;top:-10000px!important;width:320px!important;height:160px!important;display:block!important;visibility:hidden!important;pointer-events:none!important;z-index:-1!important;contain:layout style paint!important;';
    shell.innerHTML = '<span class="select2-dropdown select2-dropdown--below"><span class="select2-results"><ul class="select2-results__options" role="listbox"><li class="select2-results__option select2-results__option--selectable" role="option" aria-selected="false"></li></ul></span></span>';
    const root = shell.querySelector('.select2-dropdown');
    const list = shell.querySelector('.select2-results__options');
    const row = shell.querySelector('.select2-results__option');
    root.style.cssText = 'display:block!important;width:320px!important;height:160px!important;';
    list.style.cssText = 'display:block!important;width:320px!important;min-height:120px!important;max-height:120px!important;';
    row.style.cssText = 'display:block!important;width:280px!important;min-height:28px!important;';
    const mount = contextSurface || requestedContext || (hostPanel?.isConnected ? hostPanel : document.body);
    mount.append(shell);
    const context = requestedContext ? identifyContext(requestedContext)
        : hostPanel?.isConnected ? '#WorldInfo' : 'body';
    return { root, list, kind: requestedContext ? 'entry-context-theme-probe' : hostPanel?.isConnected ? 'host-panel-theme-probe' : 'host-theme-probe',
        context, contextSurface, dispose: () => shell.remove() };
}

/**
 * Open an anchored in-place dropdown panel right beneath `#wbo-mobile-editor-trigger`
 * (behaves just like desktop Select2 — NEVER hijacks the full screen on iOS/Android!).
 * Tapping outside dismisses it smoothly.
 */
/** R15 补充：超长文本只允许中间省略，尾部至少保留 6 字符（保证（1）/（2）可辨）。 */
function middleEllipsis(text, max = 34) {
    const value = String(text || '');
    if (value.length <= max) return value;
    const tail = Math.min(6, Math.max(3, max - 2));
    return `${value.slice(0, Math.max(1, max - tail - 1))}…${value.slice(-tail)}`;
}

function fitBookLabels(root) {
    const labels = [...root.querySelectorAll('[data-wbo-book-label]')];
    if (!labels.length) return;
    const context = document.createElement('canvas').getContext?.('2d');
    if (!context) return;
    const samples = labels.map((label) => ({ label, width: label.clientWidth, style: getComputedStyle(label) }));
    for (const { label, width, style } of samples) {
        if (width <= 0) continue;
        const full = label.dataset.wboBookLabel;
        context.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        let text = full;
        let limit = full.length;
        while (limit > 5 && context.measureText(text).width > width) {
            limit -= 1;
            text = middleEllipsis(full, limit);
        }
        if (label.textContent !== text) label.textContent = text;
    }
}

function syncMobileEditorCharacterRows(list) {
    const texts = [...list.querySelectorAll('.wbo-mp-character-row .wbo-mp-row-text')];
    if (!texts.length) return;
    // Choose once for the entire rendered row type from its available text boxes.
    const widths = texts.map(el => el.clientWidth).filter(width => width > 0);
    const layout = widths.length && Math.min(...widths) < 140 ? 'double' : 'single';
    if (list.dataset.wboCharacterLayout !== layout) list.dataset.wboCharacterLayout = layout;
    fitBookLabels(list);
}

function openMobileEditorPickerSheet() {
    _diag.lastRenderPath = 'mobile-picker';
    const selectEl = document.getElementById('world_editor_select');
    const triggerEl = document.getElementById(MOBILE_TRIGGER_ID);
    if (!(selectEl instanceof HTMLSelectElement) || !(triggerEl instanceof HTMLElement)) return;
    if (!_latestClassification || !_latestSettings) return;

    // Toggle closed if already open
    const existingOverlay = document.getElementById(MOBILE_PICKER_OVERLAY_ID);
    if (existingOverlay) {
        if (_closeMobileEditorPicker) {
            _closeMobileEditorPicker();
        } else {
            existingOverlay.remove();
            triggerEl.classList.remove('is-open');
        }
        return;
    }

    // Release a picker removed externally before another can replace its closer.
    if (_closeMobileEditorPicker) {
        _closeMobileEditorPicker();
        if (!triggerEl.isConnected) return;
    }

    syncEditorBeforeOpen();

    if (!_latestSettings.dropdownCollapsed || typeof _latestSettings.dropdownCollapsed !== 'object') {
        _latestSettings.dropdownCollapsed = {};
    }

    // Build live option list from `#world_editor_select` synced to live `world_names` indices
    syncSelectOptionsWithLiveWorldNames(selectEl, _editorDetachedMap);
    const optValueByRealName = new Map();
    selectEl.querySelectorAll('option').forEach((opt) => {
        if (opt.value !== '') {
            optValueByRealName.set((opt.textContent || '').trim(), opt.value);
        }
    });
    const currentSelectedOpt = selectEl.selectedOptions?.[0];
    const currentSelectedVal = currentSelectedOpt && currentSelectedOpt.value !== '' ? currentSelectedOpt.value : '';
    const currentSelectedName =
        currentSelectedOpt && currentSelectedOpt.value !== '' ? (currentSelectedOpt.textContent || '').trim() : '';
    const activeEditName = currentSelectedName || _currentlyEditingWorld || '';

    const editorHiddenSet = new Set(
        Array.isArray(_latestSettings.editorHiddenGroupIds)
            ? _latestSettings.editorHiddenGroupIds
            : (_latestSettings.hideCharBooksByDefault !== false ? [SPECIAL_GROUPS.CHARACTER] : []),
    );
    const currentChatAvatar = _latestSettings.pinCurrentChatCharBookInEditor !== false
        ? getCurrentCharacterAvatar()
        : null;
    const activeGlobalSet = getActiveGlobalWorldSet();
    const bareNames = new Set();
    const bareBooks = [];
    const bareTierByName = new Map();
    for (const [realName] of optValueByRealName.entries()) {
        const meta = _latestClassification.byName?.get(realName);
        const isCurrentChatCharBook = Boolean(
            currentChatAvatar &&
            meta?.charOwners?.some((o) => o.avatar === currentChatAvatar),
        );
        const isActiveGlobal = activeGlobalSet.has(realName);
        const isEditing = Boolean(activeEditName && realName === activeEditName);
        const gid = meta?.groupId || SPECIAL_GROUPS.UNGROUPED;
        const isFromHiddenGroup = Boolean(!_latestSettings.showCharBooks && editorHiddenSet.has(gid));
        if (isCurrentChatCharBook || isActiveGlobal || (isEditing && isFromHiddenGroup)) {
            bareNames.add(realName);
            bareTierByName.set(realName, bareTopTier({ isCurrentChatCharBook, isActiveGlobal }));
            bareBooks.push(meta || {
                realName,
                primaryTitle: realName,
                subtitle: '',
                searchableText: realName.toLowerCase(),
                isPinned: Boolean(_latestSettings.pinnedBooks?.includes?.(realName)),
            });
        }
    }
    bareBooks.sort((a, b) => {
        const tier = (bareTierByName.get(a.realName) ?? 2) - (bareTierByName.get(b.realName) ?? 2);
        if (tier !== 0) return tier;
        const pa = _latestClassification?.byName?.get(a.realName)?.isPinned ? 1 : 0;
        const pb = _latestClassification?.byName?.get(b.realName)?.isPinned ? 1 : 0;
        if (pa !== pb) return pb - pa;
        return compareZhCn(a.primaryTitle || a.realName, b.primaryTitle || b.realName);
    });

    const sortSectionBooksPinnedFirst = (list) => [...list].sort((a, b) => {
        const pa = _latestClassification?.byName?.get(a.realName)?.isPinned ? 1 : 0;
        const pb = _latestClassification?.byName?.get(b.realName)?.isPinned ? 1 : 0;
        if (pa !== pb) return pb - pa;
        return 0;
    });

    const sections = orderSectionsForExternalDropdown(_latestClassification.orderedSections || [])
        .map((sec) => {
            const books = sortSectionBooksPinnedFirst(
                (sec.books || []).filter((b) => optValueByRealName.has(b.realName) && !bareNames.has(b.realName)),
            );
            return { id: sec.id, name: sec.name, color: sec.color, books };
        })
        .filter((sec) => sec.books.length > 0);

    const validIds = new Set(sections.map((s) => s.id));
    let activePillId =
        _dropdownMemory.activePillGroupId !== SPECIAL_GROUPS.ALL && validIds.has(_dropdownMemory.activePillGroupId)
            ? _dropdownMemory.activePillGroupId
            : SPECIAL_GROUPS.ALL;
    _dropdownMemory.activePillGroupId = activePillId;
    let searchQuery = '';

    const overlay = document.createElement('div');
    overlay.id = MOBILE_PICKER_OVERLAY_ID;
    overlay.className = 'wbo-mp-backdrop';

    const popover = document.createElement('div');
    popover.className = `wbo-modal wbo-mp-popover ${detectMobilePickerThemeClass()}`;
    popover.dataset.wboEditorPicker = '1';
    popover.setAttribute('data-wbo-palette', getOutsideDropdownPalette());

    popover.innerHTML = `
        <div class="wbo-mp-top">
            <div class="wbo-search-wrap wbo-mp-search-wrap">
                <i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" class="wbo-search-input" id="wbo-mp-search" placeholder="搜索世界书..." autocomplete="off" spellcheck="false">
            </div>
            <button type="button" class="wbo-mp-clear-btn" id="wbo-mp-clear" title="清除当前选择"${currentSelectedVal ? '' : ' hidden'}>清除</button>
        </div>
        <div class="wbo-mp-pills-row">
            <div class="wbo-pills-rail">
                <button type="button" class="wbo-pill-expand-btn" id="wbo-mp-expand" title="展开全部分组"${sections.length < 2 ? ' hidden' : ''}>
                    <i class="fa-solid fa-chevron-down"></i>
                </button>
                <div class="wbo-pills" id="wbo-mp-pills">
                    <span class="wbo-pills-gutter" aria-hidden="true"></span>
                    <button type="button" class="wbo-pill" data-mp-pill="__all__"><span>全部</span></button>
                    <div class="wbo-mp-pills-scroll"></div>
                </div>
            </div>
        </div>
        <div class="wbo-mp-list" id="wbo-mp-list"></div>
    `;

    overlay.appendChild(popover);
    document.body.appendChild(overlay);
    triggerEl.classList.add('is-open');

    const scrollRestoreTimers = [];
    let restoringScroll = true;
    let pickerClosed = false;
    let searchTimer = null;
    const cancelScrollRestore = () => {
        restoringScroll = false;
        while (scrollRestoreTimers.length) clearTimeout(scrollRestoreTimers.pop());
    };
    let initialVw = globalThis.innerWidth || document.documentElement.clientWidth || 390;
    let lockedOpenAbove = null;
    // 248 / ⑥: top / 方向 / maxHeight 只在**打开那一次**按 opener 算。
    // 之后输入法弹起（visualViewport 变矮）、焦点进出，都不得再动面板位置
    // （用户验收：focus→blur 前后 panelRect 差 ≤1px）。
    const anchorRectAtOpen = (() => {
        try { return triggerEl.getBoundingClientRect(); } catch { return null; }
    })();
    let panelGeometryLocked = false;

    // Anchor popover directly below (or above if near bottom) the trigger box, clamped inside visualViewport
    const positionPopover = ({ preserveDirection = false } = {}) => {
        if (panelGeometryLocked) return;
        const rect = anchorRectAtOpen || triggerEl.getBoundingClientRect();
        const vw = globalThis.innerWidth || document.documentElement.clientWidth || 390;
        const layoutVh = globalThis.innerHeight || document.documentElement.clientHeight || 800;
        const vv = globalThis.visualViewport;
        const effectiveTop = vv ? Math.max(6, vv.offsetTop || 0) : 6;
        const effectiveBottom = vv && Number.isFinite(vv.height)
            ? Math.min(layoutVh, (vv.offsetTop || 0) + vv.height)
            : layoutVh;
        const margin = 10;
        const visibleWidth = Math.min(vw, vv?.width || vw);
        const popWidth = vw <= 680 && layoutVh > vw
            ? Math.min(Math.round(visibleWidth * .78), visibleWidth - margin * 2)
            : Math.min(Math.max(rect.width + 64, 280), vw - margin * 2);
        const left = Math.max(margin, Math.min(rect.left, vw - popWidth - margin));

        const spaceBelow = Math.max(0, effectiveBottom - rect.bottom - 10);
        const spaceAbove = Math.max(0, rect.top - effectiveTop - 10);
        const keepDir = preserveDirection || popover.contains(document.activeElement);
        let openAbove;
        if (lockedOpenAbove === null || !keepDir) {
            openAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
            lockedOpenAbove = openAbove;
        } else {
            openAbove = lockedOpenAbove;
            if (openAbove && spaceAbove < 120 && spaceBelow > spaceAbove + 40) {
                openAbove = false;
                lockedOpenAbove = false;
            } else if (!openAbove && spaceBelow < 120 && spaceAbove > spaceBelow + 40) {
                openAbove = true;
                lockedOpenAbove = true;
            }
        }

        popover.style.width = `${Math.round(popWidth)}px`;
        popover.style.left = `${Math.round(left)}px`;

        const availTotal = Math.max(120, Math.floor(effectiveBottom - effectiveTop));
        const minClampH = Math.min(120, availTotal);
        // 手机竖屏：弹层高度跟视口走（约 62%），别整屏铺开——用户要的是"看得见几组就够"。
        const layoutVhPx = Math.round(globalThis.innerHeight || layoutVh || 800);
        const capH = vw <= 680 && layoutVhPx > vw
            ? Math.min(640, Math.round(layoutVhPx * 0.62))
            : 420;
        if (openAbove) {
            const desiredEdgeFromTop = Math.max(
                effectiveTop + minClampH,
                Math.min(rect.top - 4, effectiveBottom - 6),
            );
            const availAbove = Math.max(120, Math.floor(desiredEdgeFromTop - effectiveTop));
            const maxH = Math.max(120, Math.min(capH, availAbove));
            popover.style.top = 'auto';
            popover.style.bottom = `${Math.round(layoutVh - desiredEdgeFromTop)}px`;
            popover.style.maxHeight = `${maxH}px`;
        } else {
            const maxTopAllowed = Math.max(effectiveTop, effectiveBottom - minClampH - 6);
            const topPx = Math.max(effectiveTop, Math.min(rect.bottom + 4, maxTopAllowed));
            const availBelow = Math.max(120, Math.floor(effectiveBottom - topPx - 6));
            const maxH = Math.max(120, Math.min(capH, availBelow));
            popover.style.bottom = 'auto';
            popover.style.top = `${Math.round(topPx)}px`;
            popover.style.maxHeight = `${maxH}px`;
        }
    };
    positionPopover();
    panelGeometryLocked = true;
    // 诊断：手机端"一点开就进入搜索"到底是谁把焦点拿走了（只记录标签/长度，不记内容）。
    notePickerOpenFocus('mobile-picker-open');
    try { releaseGlobalSearchFocusOnce(); } catch { /* ignore */ }
    // 手机端点开就弹输入法：原生 select2 的搜索框会被 ST 自己聚焦；这里主动让位。
    try {
        releaseSearchFocusOnOpen();
    } catch { /* ignore */ }

    /** @type {MutationObserver | null} */
    let wiDrawerObserver = null;
    /** @type {{ disconnect: () => void } | null} 列表 scroll affordance 的回收句柄（AGENTS §21） */
    let disposeListAffordance = null;
    /** @type {(() => void) & { dispose?: () => void } | null} 胶囊行 MO/RO 的回收句柄 */
    let disposePillsExpand = null;
    const onGlobalDismiss = (ev) => {
        if (!overlay.isConnected) { closePicker(); return; }
        const t = ev?.target instanceof Element ? ev.target : null;
        if (t && (popover.contains(t) || triggerEl.contains(t))) return;
        if (isPointInsideElementRect(ev, triggerEl)) {
            triggerEl.dataset.wboDismissedTapAt = String(Date.now());
        }
        // The backdrop vanishes before this tap's click, which then lands on the page under it.
        if (ev?.isTrusted && t && overlay.contains(t)) markPickerDismissTap(ev);
        closePicker();
    };
    const onViewportChange = (ev) => {
        if (!overlay.isConnected) { closePicker(); return; }
        const curVw = globalThis.innerWidth || document.documentElement.clientWidth || initialVw;
        const isOrientation = ev?.type === 'orientationchange';
        // 248 / ⑥: 只有"宽度真的变了 / 转屏"才关闭。键盘弹起只改高度（visualViewport 变矮），
        // 既不能把面板翻到上面，也不能重算 top / maxHeight。
        if (isOrientation || Math.abs(curVw - initialVw) > 60) {
            closePicker();
        }
    };

    function viewScrollKey() {
        return String(activePillId || SPECIAL_GROUPS.ALL);
    }
    function saveViewScrollNow() {
        if (listEl && !searchQuery.trim()) {
            _dropdownMemory.scrollTopByGroup[viewScrollKey()] = listEl.scrollTop;
        }
    }
    function restoreViewScroll() {
        requestAnimationFrame(() => {
            if (!listEl?.isConnected) return;
            const key = viewScrollKey();
            const saved = Number(_dropdownMemory.scrollTopByGroup[key] ?? 0);
            const max = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
            const applied = Math.max(0, Math.min(saved, max));
            listEl.scrollTop = applied;
            _diag.scrollMemory = { key, saved, applied, clamped: saved > max };
        });
    }

    const closePicker = () => {
        if (pickerClosed) return;
        pickerClosed = true;
        saveViewScrollNow();
        if (viewScrollTimer) {
            clearTimeout(viewScrollTimer);
            viewScrollTimer = null;
        }
        clearTimeout(searchTimer);
        searchTimer = null;
        // 关闭时把还没到 150ms 的横向滚动也落进记忆，避免"滑到文风→立刻关→再开"回最左。
        if (pillScrollTimer) {
            clearTimeout(pillScrollTimer);
            pillScrollTimer = null;
        }
        writePillScrollMemory();
        clearPendingSearchTimers();
        cancelScrollRestore();
        cancelDeferredRows();
        if (_closeMobileEditorPicker === closePicker) {
            _closeMobileEditorPicker = null;
        }
        _openCustomPickerClosers.delete(pickerCloserEntry);
        if (wiDrawerObserver) {
            wiDrawerObserver.disconnect();
            wiDrawerObserver = null;
        }
        document.removeEventListener('pointerdown', onGlobalDismiss, true);
        globalThis.removeEventListener('resize', onViewportChange);
        globalThis.removeEventListener('orientationchange', onViewportChange);
        globalThis.visualViewport?.removeEventListener('resize', onViewportChange);
        globalThis.visualViewport?.removeEventListener('scroll', onViewportChange);
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && overlay.contains(focused)) focused.blur();
        // R11: capture material and the current sticky clipping before cleanup clears them.
        captureMobilePickerSnapshot({ popover, pillsEl, listEl, searchInput, activePill: activePillId });
        // 列表的 scroll affordance 观察器必须跟着列表一起回收（AGENTS §21）：
        // 否则每开合一次选择器就多一个挂在 detached 节点上的 MutationObserver。
        try { disposeListAffordance?.disconnect?.(); } catch { /* ignore */ }
        disposeListAffordance = null;
        // 胶囊行的 MO/RO 也要跟着选择器一起回收（AGENTS §21）。
        try { disposePillsExpand?.dispose?.(); } catch { /* ignore */ }
        disposePillsExpand = null;
        popover._wboRefreshSurface = null;
        releasePopoverSurface();
        overlay.remove();
        triggerEl.classList.remove('is-open');
        flushPinDirtyOnClose();
    };
    _closeMobileEditorPicker = closePicker;
    const pickerCloserEntry = ({ except } = {}) => {
        if (except !== 'editor') closePicker();
    };
    _openCustomPickerClosers.add(pickerCloserEntry);

    // Immediately dismiss the dropdown whenever `#WorldInfo` drawer closes, any top-bar drawer icon is tapped,
    // or unfocused orientation/width changes — never close/rebuild while the soft keyboard is resizing height!
    const wiDrawer = document.getElementById('WorldInfo');
    if (wiDrawer) {
        wiDrawerObserver = new MutationObserver(() => {
            if (!overlay.isConnected || wiDrawer.classList.contains('closedDrawer') || !triggerEl.isConnected) {
                closePicker();
            }
        });
        wiDrawerObserver.observe(wiDrawer, { attributes: true, attributeFilter: ['class', 'style'] });
    }
    document.addEventListener('pointerdown', onGlobalDismiss, true);
    globalThis.addEventListener('resize', onViewportChange);
    globalThis.addEventListener('orientationchange', onViewportChange);
    globalThis.visualViewport?.addEventListener('resize', onViewportChange, { passive: true });
    globalThis.visualViewport?.addEventListener('scroll', onViewportChange, { passive: true });

    bindDrawerSafeBubbleGuard(overlay);
    bindDrawerSafeBubbleGuard(popover);
    overlay.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (ev.target === overlay) closePicker();
    });

    const pillsEl = popover.querySelector('#wbo-mp-pills');
    const pillsScroll = pillsEl.querySelector('.wbo-mp-pills-scroll');
    const allPill = pillsEl.querySelector('[data-mp-pill="__all__"]');
    const expandBtn = popover.querySelector('#wbo-mp-expand');
    const syncExpand = bindDropdownPillsExpansion(pillsEl, expandBtn, { sticky: true, scrollRail: pillsScroll });
    const paintPinnedAll = () => {
        if (pillsEl.classList.contains('is-expanded') || pillsScroll.scrollWidth <= pillsScroll.clientWidth) {
            clearDropdownToolbarSurface(allPill);
            allPill.style.removeProperty('opacity');
            return;
        }
        // Keep the existing pinned pill material while the adjacent rail scrolls.
        allPill.style.opacity = '1';
        paintDropdownToolbarSurface(popover, allPill);
    };
    popover._wboRefreshToolbarSurface = paintPinnedAll;
    disposePillsExpand = syncExpand;
    expandBtn.addEventListener('click', writePillScrollMemory, { capture: true });
    expandBtn.addEventListener('click', () => {
        if (!pillsEl.classList.contains('is-expanded')) restorePillBarScroll();
    });
    const searchInput = popover.querySelector('#wbo-mp-search');
    const listEl = popover.querySelector('#wbo-mp-list');
    listEl.dataset.wboInstanceRole = 'editor';
    // T2-M: the sticky section heads must use the same effective surface as the book rows,
    // not the fixed light/dark colours that predate host-theme following.
    const releasePopoverSurface = ensureDropdownSurface(popover, listEl, () => {
        const font = syncWorldbookPickerFont(popover, selectEl);
        if (font && triggerEl.style.fontFamily !== font) triggerEl.style.fontFamily = font;
        popover._wboRefreshToolbarSurface?.();
        updateDropdownInstance('editor', { background: readDropdownBackground(popover, listEl, getPowerUserSettings()?.theme),
            material: popover._wboDropdownMaterialReference || null });
    }, { inkContrastFloor: 4.5, fontSource: selectEl, deferInitialRefresh: true,
        reference: () => getOutsideDropdownPalette() === 'host' ? createHostWorldbookSurfaceReference() : null });
    popover._wboRefreshSurface = releasePopoverSurface.refresh;

    // 胶囊行横向位置（v2.35.229）：滚动 150ms 去抖后写入 _dropdownMemory.pillBarScrollLeft；
    // 打开面板时在 rAF 里恢复（此时容器已有宽度，不会被夹成 0），并按当前可用宽度夹取。
    // 编辑器与全局各用一份记忆，互不覆盖（AGENTS §26 的"每实例一份"）。
    let pillScrollTimer = null;
    function writePillScrollMemory() {
        if (!pillsScroll.isConnected || pillsEl.classList.contains('is-expanded') || !pillsScroll.clientWidth) return;
        _dropdownMemory.pillBarScrollLeft = Math.max(0, pillsScroll.scrollLeft);
    }
    function restorePillBarScroll(value = _dropdownMemory.pillBarScrollLeft, retry = true) {
        if (!pillsScroll.isConnected || pillsEl.classList.contains('is-expanded')) return;
        if (!pillsScroll.clientWidth) {
            if (retry && typeof globalThis.requestAnimationFrame === 'function') {
                globalThis.requestAnimationFrame(() => restorePillBarScroll(value, false));
            }
            return;
        }
        const max = Math.max(0, pillsScroll.scrollWidth - pillsScroll.clientWidth);
        const next = Math.max(0, Math.min(Number(value) || 0, max));
        if (pillsScroll.scrollLeft !== next) pillsScroll.scrollLeft = next;
    }
    function restorePillBarNextFrame(value = _dropdownMemory.pillBarScrollLeft) {
        if (typeof globalThis.requestAnimationFrame === 'function') {
            globalThis.requestAnimationFrame(() => restorePillBarScroll(value));
        } else {
            setTimeout(() => restorePillBarScroll(value), 0);
        }
    }
    pillsScroll?.addEventListener('scroll', () => {
        if (pillScrollTimer) clearTimeout(pillScrollTimer);
        pillScrollTimer = setTimeout(() => {
            pillScrollTimer = null;
            writePillScrollMemory();
        }, 150);
    }, { passive: true });

    const getPinnedBooks = () => {
        const list = [];
        const seen = new Set();
        for (const b of bareBooks) {
            if (b.isPinned && !seen.has(b.realName)) {
                seen.add(b.realName);
                list.push(b);
            }
        }
        for (const sec of sections) {
            for (const b of sec.books) {
                if (b.isPinned && !seen.has(b.realName)) {
                    seen.add(b.realName);
                    list.push(b);
                }
            }
        }
        return list;
    };

    // Mounted globals get their own block (3+ of them), matching the desktop dropdown.
    const getMobileGlobalBooks = () => {
        // 同一次渲染里复用 mount 快照（H1）；`getActiveGlobalWorldSet()` 每次都要扫宿主 `<select>`。
        const mounted = mountedGlobalsForRender();
        const out = [];
        const seen = new Set();
        for (const book of [...bareBooks, ...sections.flatMap((sec) => sec.books)]) {
            if (!mounted.has(book.realName) || seen.has(book.realName)) continue;
            seen.add(book.realName);
            out.push(book);
        }
        return out;
    };

    const renderPills = ({ refreshSurface = true } = {}) => {
        if (!pillsEl) return;
        const mobileGlobals = getMobileGlobalBooks();
        const allPinned = getPinnedBooks();
        const items = [
            ...(allPinned.length > 0 || activePillId === SPECIAL_GROUPS.PINNED
                ? [{ id: SPECIAL_GROUPS.PINNED, label: '已收藏', color: '' }]
                : []),
            ...(mobileGlobals.length >= 3
                ? [{ id: EDITOR_GLOBALS_GROUP_ID, label: '全局世界书', color: '' }]
                : []),
            ...sections.map((s) => ({ id: s.id, label: s.name, color: s.color })),
        ];
        allPill.classList.toggle('is-active', activePillId === SPECIAL_GROUPS.ALL);
        pillsScroll.innerHTML = items.map((p) => `
            <button type="button" class="wbo-pill${activePillId === p.id ? ' is-active' : ''}" data-mp-pill="${escHtml(p.id)}">
                <span>${escHtml(p.label)}</span>
            </button>
        `).join('');
        syncExpand();
        // 表面刷新结束时会同步回调 `_wboRefreshToolbarSurface`（= paintPinnedAll），
        // 同一 tick 内若紧接着要 renderList()，跳过此处重复刷新，统一由 renderList 末尾刷新一次。
        if (refreshSurface) popover._wboRefreshSurface?.();
    };

    // inlineSub=true：副标题不再另起一行（顶部「当前角色 / 已全局」用），保证与分组行等高。
    const renderMpRowHtml = (b, { inlineSub = false } = {}) => {
        const optVal = optValueByRealName.get(b.realName) || '';
        // 标题兜底（用户 2026-11-30）：分类没给出"角色名"时（无主/卡内书/别名缺失），
        // 用 owner 的角色名 + 小字原名，避免整行只剩世界书文件名。
        const rowMeta = _latestClassification?.byName?.get(b.realName);
        const ownerName = String(rowMeta?.charOwners?.[0]?.charName || rowMeta?.charOwners?.[0]?.name || '').trim();
        const baseTitle = String(b.primaryTitle || b.realName);
        const rowTitle = baseTitle === b.realName && ownerName ? ownerName : baseTitle;
        const rowSub = b.subtitle || (rowTitle !== b.realName ? b.realName : '');
        const isCurrent = b.realName === editingWorldForRender();
        const isPinned = Boolean(b.isPinned);
        return `
            <div class="wbo-mp-row${isCurrent ? ' is-selected' : ''}${ownerName && rowSub ? ' wbo-mp-character-row' : ''}">
                <button type="button" class="wbo-mp-row-main" title="${escHtml(rowTitle)}" data-mp-val="${escHtml(optVal)}" data-mp-world="${escHtml(b.realName)}">
                    <span class="wbo-mp-row-text">
                        <span class="wbo-mp-row-title">${escHtml(rowTitle)}</span>
                        ${rowSub ? `<span class="wbo-mp-row-sub${inlineSub ? ' is-inline' : ''}"${ownerName ? ` data-wbo-book-label="${escHtml(rowSub)}" title="${escHtml(rowSub)}"` : ''}>${escHtml(rowSub)}</span>` : ''}
                    </span>
                </button>
                <div class="wbo-mp-row-actions">
                    ${b.__searchMatch ? '<span class="wbo-s2-badge is-search-match">搜索匹配到的世界书</span>' : ''}
                    ${b.__origin ? `<span class="wbo-s2-badge is-search-origin">${escHtml(b.__origin)}</span>` : ''}
                    ${b.__currentChar ? '<span class="wbo-s2-badge is-current-char">当前角色</span>' : ''}
                    ${isCurrent ? '<span class="wbo-s2-badge is-editing" data-wbo-ui="1" data-wbo-editing-badge="1">当前编辑</span>' : ''}
                    ${mountedGlobalsForRender().has(b.realName) ? '<span class="wbo-s2-badge is-global" data-wbo-global-badge="1">已全局</span>' : ''}
                    <button type="button" class="wbo-mp-pin-btn${isPinned ? ' is-pinned' : ''}" data-mp-pin="${escHtml(b.realName)}" title="${isPinned ? '取消收藏' : '收藏世界书'}" aria-pressed="${isPinned ? 'true' : 'false'}">${isPinned ? '★' : '☆'}</button>
                </div>
            </div>
        `;
    };

    
    // The chat character's own books stay pinned above every pill, like the desktop picker.
    const getMobileCurrentCharBooks = () => {
        const avatar = getCurrentCharacterAvatar();
        if (!avatar) return [];
        // 一次建表再查（卡顿 M2）：原来是外层遍历 byName、内层 `pool.find(...)`，
        // 212 本 ≈ 4.5 万次比较，而它每次渲染、每次点分组头都会跑。
        const poolByName = new Map();
        for (const book of bareBooks) poolByName.set(book.realName, book);
        for (const sec of sections) for (const book of sec.books) if (!poolByName.has(book.realName)) poolByName.set(book.realName, book);
        const out = [];
        const seen = new Set();
        for (const meta of _latestClassification?.byName?.values?.() || []) {
            if (!meta?.charOwners?.some((owner) => owner.avatar === avatar)) continue;
            if (seen.has(meta.realName)) continue;
            seen.add(meta.realName);
            const found = poolByName.get(meta.realName);
            out.push({ ...(found || { realName: meta.realName, primaryTitle: meta.primaryTitle || meta.realName, subtitle: meta.subtitle || "", isPinned: Boolean(meta.isPinned) }), __currentChar: true });
        }
        return out;
    };

    const pinCurrentCharRows = () => {
        if (!listEl) return;
        const currentBooks = getMobileCurrentCharBooks();
        if (currentBooks.length === 0) return;
        const leader = document.createElement('div');
        leader.className = 'wbo-mp-sec wbo-mp-bare-sec wbo-mp-current-char';
        leader.innerHTML = `<div class="wbo-mp-sec-body">${currentBooks.map((b) => renderMpRowHtml(b, { inlineSub: true })).join('')}</div>`;
        listEl.prepend(leader);
        const names = new Set(currentBooks.map((book) => book.realName));
        const worldByRow = new Map();
        listEl.querySelectorAll('.wbo-mp-row [data-mp-world]').forEach((el) => {
            const row = el.closest('.wbo-mp-row');
            if (row && !worldByRow.has(row)) worldByRow.set(row, el.getAttribute('data-mp-world'));
        });
        listEl.querySelectorAll('.wbo-mp-row').forEach((row) => {
            if (leader.contains(row)) return;
            const world = worldByRow.get(row);
            if (world && names.has(world)) row.remove();
        });
    };

    // Two-stage rendering for large libraries: paint the first visible budget synchronously so
    // the initial frame & R16 height calculation stay exact, then append offscreen rows on the next frame.
    const DEFERRED_ROW_THRESHOLD = 48;
    const INITIAL_SYNC_ROW_BUDGET = 24;
    let deferredRowsFrame = null;
    let deferredRowsTimer = null;
    /** @type {Array<{ secId: string, books: any[] }> | null} */
    let deferredRowsQueue = null;
    let renderListGen = 0;

    function cancelDeferredRows() {
        if (deferredRowsFrame !== null && typeof globalThis.cancelAnimationFrame === 'function') {
            globalThis.cancelAnimationFrame(deferredRowsFrame);
        }
        deferredRowsFrame = null;
        if (deferredRowsTimer !== null) {
            clearTimeout(deferredRowsTimer);
            deferredRowsTimer = null;
        }
        deferredRowsQueue = null;
    }

    function flushDeferredRows() {
        const queue = deferredRowsQueue;
        cancelDeferredRows();
        if (!queue?.length || pickerClosed || !listEl?.isConnected) return;
        let appendedCharacterRow = false;
        for (const item of queue) {
            const toggle = listEl.querySelector(`[data-mp-toggle="${CSS.escape(item.secId)}"]`);
            const secEl = toggle?.closest('.wbo-mp-sec');
            if (!secEl || secEl.classList.contains('is-collapsed')) continue;
            const body = secEl.querySelector(':scope > .wbo-mp-sec-body');
            if (!body) continue;
            body.insertAdjacentHTML('beforeend', item.books.map(renderMpRowHtml).join(''));
            body.removeAttribute('data-wbo-deferred-rows');
            if (secEl.classList.contains('wbo-mp-char-sec')) appendedCharacterRow = true;
        }
        if (appendedCharacterRow) syncMobileEditorCharacterRows(listEl);
    }

    const renderList = () => {
        if (!listEl) return;
        cancelDeferredRows();
        const myGen = ++renderListGen;
        const q = searchQuery.trim().toLowerCase();
        const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
        if (q) {
            // Search across every group so favorites / globals pills never come up empty.
            const matchesTokens = (book) => tokens.every((tok) => (book.searchableText || book.realName.toLowerCase()).includes(tok));
            const originOf = (book) => _latestClassification?.byName?.get(book.realName)?.groupName || '未分组';
            const pool = [...bareBooks, ...sections.flatMap((sec) => sec.books)];
            const seen = new Set();
            const matched = [];
            for (const book of pool) {
                if (seen.has(book.realName) || !matchesTokens(book)) continue;
                seen.add(book.realName);
                matched.push({ ...book, __origin: originOf(book) });
            }
            if (matched.length === 0) {
                listEl.innerHTML = '<div class="wbo-empty-hint">无匹配世界书</div>';
                applyPickerListCap(listEl, { search: true });
                return;
            }
            if (matched.length === 1) {
                listEl.innerHTML = `<div class="wbo-mp-sec wbo-mp-bare-sec"><div class="wbo-mp-sec-body">${renderMpRowHtml({ ...matched[0], __searchMatch: true })}</div></div>`;
                applyPickerListCap(listEl, { search: true });
                return;
            }
            listEl.innerHTML = `
                <div class="wbo-mp-sec">
                    <button type="button" class="wbo-mp-sec-head is-static" aria-expanded="true">
                        <span class="wbo-group-name">搜索匹配到的世界书</span>
                        <span class="wbo-group-count">${matched.length}</span>
                    </button>
                    <div class="wbo-mp-sec-body">${matched.map(renderMpRowHtml).join('')}</div>
                </div>
            `;
            applyPickerListCap(listEl, { search: true });
            return;
        }

        const isIsolated = !q && activePillId !== SPECIAL_GROUPS.ALL;

        // Mounted globals get their own foldable section (3+), above the favorites and groups.
        const mobileGlobalBooks = getMobileGlobalBooks();
        const mobileGlobalNames = new Set(mobileGlobalBooks.map((book) => book.realName));
        const hasMobileGlobalSection = mobileGlobalBooks.length >= 3;
        const renderGlobalsSectionHtml = () => {
            if (!hasMobileGlobalSection) return '';
            // v2.35.235: entering a pill only force-expands the pill that was clicked. In a
            // single-group view every other block is collapsed unless the user explicitly
            // expanded it before (saved single value === false).
            const globalsViewKey = activePillId === EDITOR_GLOBALS_GROUP_ID
                ? EDITOR_GLOBALS_GROUP_ID
                : `${EDITOR_GLOBALS_GROUP_ID}@${activePillId || SPECIAL_GROUPS.ALL}`;
            const savedGlobalsFold = readDropdownGroupFold(globalsViewKey, { isolated: isIsolated });
            const collapsed = !q && (isIsolated
                ? (activePillId === EDITOR_GLOBALS_GROUP_ID
                    ? isDropdownGroupCollapsed(EDITOR_GLOBALS_GROUP_ID, { isolated: true, activePill: activePillId })
                    : savedGlobalsFold !== false)
                : savedGlobalsFold !== false);
            return `
                <div class="wbo-mp-sec${collapsed ? ' is-collapsed' : ''}" data-mp-globals-sec="1">
                    <button type="button" class="wbo-mp-sec-head${q ? ' is-static' : ''}" data-mp-toggle="${EDITOR_GLOBALS_GROUP_ID}" aria-expanded="${!collapsed}">
                        ${q ? '<span class="wbo-mp-dot-ind">•</span>' : `<i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i>`}
                        <span class="wbo-group-name">全局世界书</span>
                        <span class="wbo-group-count">${mobileGlobalBooks.length}</span>
                    </button>
                    ${collapsed ? '' : `<div class="wbo-mp-sec-body">${mobileGlobalBooks.map((b) => renderMpRowHtml(b, { inlineSub: true })).join('')}</div>`}
                </div>
            `;
        };
        const globalsSecHtml = renderGlobalsSectionHtml();

        const matchingBare = bareBooks.filter((book) =>
            (!isIsolated || mobileGlobalNames.has(book.realName))
            && (!hasMobileGlobalSection || !mobileGlobalNames.has(book.realName)));
        const bareHtml = matchingBare.length > 0
            ? `<div class="wbo-mp-sec wbo-mp-bare-sec"><div class="wbo-mp-sec-body">${matchingBare.map(renderMpRowHtml).join('')}</div></div>`
            : '';

        if (activePillId === SPECIAL_GROUPS.PINNED) {
            const allPinned = getPinnedBooks();
            const pinned = allPinned.filter((book) => !mobileGlobalNames.has(book.realName));
            const hiddenByGlobals = Math.max(0, allPinned.length - pinned.length);
            const hint = hiddenByGlobals > 0 ? `另有 ${hiddenByGlobals} 本已在「全局世界书」中` : '';
            const pinnedFold = readDropdownGroupFold(SPECIAL_GROUPS.PINNED, { isolated: isIsolated }); const collapsed = !q && pinnedFold !== false;
            // Count = rows actually rendered here. A favorite that lives in 全局世界书 is not
            // repeated in this block, so the head must not claim the raw pin count.
            // v2.35.235: the difference hint lives in the head only. An empty body gets a
            // neutral line, never a second copy of "已在「全局世界书」中".
            // 248 / ③: body 永不为空 —— 收藏全在全局块里时给一行中性提示（R7）。
            const favoritesBody = pinned.length > 0
                ? pinned.map(renderMpRowHtml).join('')
                : `<div class="wbo-mp-sec-hint wbo-favorites-only-globals">${hiddenByGlobals} 本已在「全局世界书」中</div>`;
            // 信息只出现一次：body 为空且展开时由 body 那一行承担；折叠/有行时才放回标题栏。
            const headNote = hint && (pinned.length > 0 || collapsed)
                ? `<span class="wbo-dd-group-note" title="${escHtml(hint)}">${escHtml(hint)}</span>`
                : '';
            const favoritesHtml = allPinned.length > 0
                ? `<div class="wbo-mp-sec${collapsed ? ' is-collapsed' : ''}"><button type="button" class="wbo-mp-sec-head" data-mp-toggle="${SPECIAL_GROUPS.PINNED}" aria-expanded="${!collapsed}"><i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i><span class="wbo-group-name">★ 已收藏</span><span class="wbo-group-count">${pinned.length}</span>${headNote}</button>${collapsed ? '' : `<div class="wbo-mp-sec-body">${favoritesBody}</div>`}</div>`
                : '<div class="wbo-empty-hint">暂无收藏世界书，点击行右侧 ☆ 可收藏</div>';
            listEl.innerHTML = `${globalsSecHtml}${bareHtml}${favoritesHtml}`;
            pinCurrentCharRows();
            listEl.dataset.wboCapSig = '';
            // Pinned is a synthetic block and returns before the common tail; it still needs
            // the §44/§46 fit or reopening it keeps the collapsed one-row height.
            applyPickerListCap(listEl, { isolated: true });
            const favSec = listEl.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            const favBody = favSec?.querySelector(':scope > .wbo-mp-sec-body');
            const favRows = favBody ? favBody.querySelectorAll('.wbo-mp-row').length : 0;
            const favCap = listEl._wboCapInfo || {};
            _diag.favorites = {
                pinnedTotal: allPinned.length,
                rowsRendered: favRows,
                // W4：块存在即 bodyRendered=true；空 body 的中性行单独记 neutralLine。
                bodyRendered: Boolean(favSec),
                neutralLine: Boolean(favBody?.querySelector('.wbo-favorites-only-globals')),
                bodyH: favBody ? Math.round(favBody.getBoundingClientRect().height) : 0,
                px: favCap.px || 0,
                contentH: favCap.contentH || 0,
            };
            popover._wboRefreshSurface?.();
            return;
        }

        // 「全部」视图：前 N 组分展开条目，其余只留一行分组栏（零条目 DOM），靠滚动继续往下看。
        const expandLimit = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
        let sectionIndex = 0;
        const mpLimitStats = { sections: 0, expanded: 0, collapsed: 0 };
        const preparedSections = [];
        let totalExpandedBooks = 0;
        for (const sec of sections) {
            if (isIsolated && sec.id !== activePillId) continue;
            let books = tokens.length > 0
                ? sec.books.filter((b) => tokens.every((tok) => (b.searchableText || b.realName.toLowerCase()).includes(tok)))
                : sec.books;
            if (books.length === 0) continue;
            // 组内收藏置顶（用户 2026-11-30）：点进某个分组时，收藏的书要排在最前面。
            books = [...books].sort((a, b) => {
                const pa = a.isPinned ? 1 : 0;
                const pb = b.isPinned ? 1 : 0;
                return pb - pa;
            });
            // 「全部」：超出默认展开数的分组默认折叠（只渲染标题行）；用户点开过的仍尊重折叠记忆。
            // 这里只有“没有 saved key 时的缺省渲染策略”；一旦有 key，就和点击共用同一个函数。
            const beyondLimit = !isIsolated && expandLimit > 0 && sectionIndex >= expandLimit;
            sectionIndex += 1;
            // The all view and a single-group pill use separate stores; a legacy all-view value
            // may be read once as a fallback, but never written back.
            const memorizedFold = readDropdownGroupFold(sec.id, { isolated: isIsolated });
            const collapsed = !q && (memorizedFold === undefined
                ? (!isIsolated && beyondLimit)
                : memorizedFold);
            mpLimitStats.sections += 1;
            if (collapsed) mpLimitStats.collapsed += 1;
            else {
                mpLimitStats.expanded += 1;
                totalExpandedBooks += books.length;
            }
            preparedSections.push({ sec, books, collapsed });
        }

        const savedScrollTop = Number(_dropdownMemory.scrollTopByGroup[viewScrollKey()] || 0);
        const shouldDefer = !q && savedScrollTop <= 0 && totalExpandedBooks > DEFERRED_ROW_THRESHOLD;
        let syncRowBudget = shouldDefer ? INITIAL_SYNC_ROW_BUDGET : Infinity;
        /** @type {Array<{ secId: string, books: any[] }>} */
        const pendingDeferred = [];

        const secHtml = preparedSections.map(({ sec, books, collapsed }) => {
            let rowsHtml = '';
            let deferredAttr = '';
            if (!collapsed) {
                if (syncRowBudget >= books.length) {
                    rowsHtml = books.map(renderMpRowHtml).join('');
                    syncRowBudget -= books.length;
                } else {
                    const immediate = syncRowBudget > 0 ? books.slice(0, syncRowBudget) : [];
                    const rest = syncRowBudget > 0 ? books.slice(syncRowBudget) : books;
                    syncRowBudget = 0;
                    rowsHtml = immediate.map(renderMpRowHtml).join('');
                    if (rest.length > 0) {
                        pendingDeferred.push({ secId: sec.id, books: rest });
                        deferredAttr = ` data-wbo-deferred-rows="${rest.length}"`;
                    }
                }
            }

            return `
                <div class="wbo-mp-sec${collapsed ? ' is-collapsed' : ''}${sec.id === SPECIAL_GROUPS.CHARACTER ? ' wbo-mp-char-sec' : ''}">
                    <button type="button" class="wbo-mp-sec-head${q ? ' is-static' : ''}" data-mp-toggle="${escHtml(sec.id)}" aria-expanded="${!collapsed}">
                        ${q ? '<span class="wbo-mp-dot-ind">•</span>' : `<i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i>`}
                        <span class="wbo-group-name">${escHtml(sec.name)}</span>
                        <span class="wbo-group-count">${books.length}</span>
                    </button>
                    ${collapsed ? '' : `<div class="wbo-mp-sec-body"${deferredAttr}>${rowsHtml}</div>`}
                </div>
            `;
        }).join('');

        const html = `${globalsSecHtml}${bareHtml}${secHtml}`;
        listEl.innerHTML = html || '<div class="wbo-empty-hint">无匹配世界书</div>';
        // 顺序（卡顿 M1）：先把「当前角色」块插好，再量高度。
        // 原来是 applyPickerListCap 量完 → pinCurrentCharRows 又 prepend/remove 一遍，
        // 量到的是"变之前"的布局，第一次打开的高度会差一行。
        pinCurrentCharRows();
        disposeListAffordance = installListScrollAffordance(listEl) || disposeListAffordance;
        // 用户 2026-11-30：选了 3 组就该"只看得到约 3 组"，其余靠滚。
        // 折叠组只有一行（约 40-56px），8 行照样塞满一屏，所以这里按"分组数"直接限高。
        listEl.dataset.wboActivePill = String(activePillId || '');
        applyPickerListCap(listEl, { isolated: isIsolated });
        noteDropdownLimitStats({
            raw: _latestSettings?.allGroupsExpandLimit,
            mobile: isNativeMobileSelectMode(),
            resolved: expandLimit,
            stats: mpLimitStats,
            listEl,
        });
        restoreViewScroll();
        // T2-M: rows now exist; re-probe the normal book-row surface for the sticky heads.
        popover._wboRefreshSurface?.();

        if (pendingDeferred.length > 0 && !pickerClosed) {
            deferredRowsQueue = pendingDeferred;
            const runFlush = () => {
                if (myGen !== renderListGen || pickerClosed) return;
                flushDeferredRows();
            };
            if (typeof globalThis.requestAnimationFrame === 'function') {
                deferredRowsFrame = globalThis.requestAnimationFrame(() => {
                    deferredRowsFrame = null;
                    runFlush();
                });
            } else {
                deferredRowsTimer = setTimeout(() => {
                    deferredRowsTimer = null;
                    runFlush();
                }, 0);
            }
        }
    };

    const selectOptionValue = (val) => {
        if (listEl && !searchQuery.trim()) {
            _dropdownMemory.scrollTopByGroup[activePillId] = listEl.scrollTop;
        }
        const $ = globalThis.jQuery;
        if ($) {
            $(selectEl).val(val).trigger('change');
        } else {
            selectEl.value = val;
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
        syncMobileEditorTriggerLabel();
        closePicker();
    };

    popover.querySelector('#wbo-mp-clear')?.addEventListener('click', () => selectOptionValue(''));

    pillsEl?.addEventListener('click', (ev) => {
        const btn = ev.target instanceof Element ? ev.target.closest('[data-mp-pill]') : null;
        if (!btn) return;
        if (listEl && !searchQuery.trim()) {
            _dropdownMemory.scrollTopByGroup[activePillId] = listEl.scrollTop;
        }
        const gid = btn.getAttribute('data-mp-pill') || SPECIAL_GROUPS.ALL;
        const nextPill = (gid === activePillId && gid !== SPECIAL_GROUPS.ALL) ? SPECIAL_GROUPS.ALL : gid;
        // Entering ANY pill (ordinary group, 全局世界书 or ★ 已收藏) expands that block in the
        // single-view store only. The all-view store is never touched. A manual fold in this view
        // survives leaving/re-entering; only a manual title click may write `true`.
        if (nextPill !== SPECIAL_GROUPS.ALL && !manualFoldSet(true).has(nextPill)) {
            if (!_latestSettings.dropdownCollapsedSingle || typeof _latestSettings.dropdownCollapsedSingle !== 'object') {
                _latestSettings.dropdownCollapsedSingle = {};
            }
            if (_latestSettings.dropdownCollapsedSingle[nextPill] !== false) {
                _latestSettings.dropdownCollapsedSingle[nextPill] = false;
                saveSettings();
            }
        }
        activePillId = nextPill;
        _dropdownMemory.activePillGroupId = activePillId;
        // 手动点胶囊时同步更新横向记忆（否则"点了文风→关→开"会回到旧位置），
        // 并在重建胶囊行后把当前位置还回去。
        const keepPillLeft = pillsEl.classList.contains('is-expanded')
            ? _dropdownMemory.pillBarScrollLeft : pillsScroll.scrollLeft;
        _dropdownMemory.pillBarScrollLeft = Math.max(0, keepPillLeft);
        renderPills({ refreshSurface: false });
        restorePillBarScroll(keepPillLeft);
        restorePillBarNextFrame(keepPillLeft);
        renderList();
        restoreViewScroll();
    });

    // S7: debounce per-view scroll memory; closePicker flushes the last position.
    let viewScrollTimer = null;
    listEl?.addEventListener('scroll', () => {
        if (deferredRowsQueue?.length) flushDeferredRows();
        clearTimeout(viewScrollTimer);
        viewScrollTimer = setTimeout(() => {
            viewScrollTimer = null;
            saveViewScrollNow();
        }, 150);
    }, { passive: true });

    // Track touch/pointer scroll distance so swiping through a long list NEVER accidentally selects an item
    let listPointerStart = null;
    let listMovedDuringGesture = false;
    listEl?.addEventListener('pointerdown', (ev) => {
        if (deferredRowsQueue?.length) flushDeferredRows();
        listPointerStart = { x: ev.clientX, y: ev.clientY };
        listMovedDuringGesture = false;
    }, { passive: true });
    listEl?.addEventListener('pointermove', (ev) => {
        if (!listPointerStart) return;
        if (Math.hypot(ev.clientX - listPointerStart.x, ev.clientY - listPointerStart.y) > 8) {
            listMovedDuringGesture = true;
        }
    }, { passive: true });

    listEl?.addEventListener('click', (ev) => {
        if (listMovedDuringGesture) {
            listMovedDuringGesture = false;
            return;
        }
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        const pinBtn = target.closest('[data-mp-pin]');
        if (pinBtn) {
            ev.preventDefault();
            ev.stopPropagation();
            const pinWorld = pinBtn.getAttribute('data-mp-pin') || '';
            if (pinWorld) {
                const nextPinned = toggleWorldPinFromNative(pinWorld);
                for (const b of bareBooks) {
                    if (b.realName === pinWorld) b.isPinned = nextPinned;
                }
                for (const sec of sections) {
                    for (const b of sec.books) {
                        if (b.realName === pinWorld) b.isPinned = nextPinned;
                    }
                }
                const prevTop = listEl.scrollTop;
                renderPills();
                restorePillBarNextFrame();
                renderList();
                listEl.scrollTop = prevTop;
            }
            return;
        }
        const toggleBtn = target.closest('[data-mp-toggle]');
        if (toggleBtn) {
            if (searchQuery.trim()) return;
            const gid = toggleBtn.getAttribute('data-mp-toggle');
            if (!gid) return;
            const secEl = toggleBtn.closest('.wbo-mp-sec');
            const wasCollapsed = Boolean(secEl?.classList.contains('is-collapsed'));
            // Rendering and clicking must use the same store for this view (v2.35.233).
            const foldIsolated = activePillId !== SPECIAL_GROUPS.ALL;
            const foldKey = (gid === EDITOR_GLOBALS_GROUP_ID && foldIsolated && activePillId !== EDITOR_GLOBALS_GROUP_ID)
                ? `${EDITOR_GLOBALS_GROUP_ID}@${activePillId}`
                : gid;
            // Use the rendered state, not `is…`: a non-active synthetic block defaults to
            // collapsed without a saved key, and its first click must expand it (v2.35.235).
            const willCollapse = setDropdownGroupCollapsed(foldKey, !wasCollapsed, { isolated: foldIsolated, user: true });
            // Provenance only: a real manual fold must survive leaving/re-entering this view.
            // Synthetic 全局/已收藏 blocks are included; only ALL has no title to fold.
            if (gid !== SPECIAL_GROUPS.ALL && wasCollapsed !== willCollapse) {
                const manual = manualFoldSet(foldIsolated);
                if (willCollapse) manual.add(gid);
                else manual.delete(gid);
            }
            const prevTop = listEl.scrollTop;
            let capInfo = null;
            const scrollAfterToggle = (target) => {
                // 展开/收起是**刻意非对称**的（v2.35.230，别再"统一"成同一套）：
                //   收起 → 不滚，只做顶部保护；展开且装得下 → 不滚；展开被 CAP 截断 → 只把该组标题贴顶。
                const scrollState = willCollapse
                    ? 'collapse'
                    : activePillId !== SPECIAL_GROUPS.ALL
                        ? 'single'
                        : capInfo?.capped
                            ? 'capped-expand'
                            : 'fit-expand';
                switch (scrollState) {
                    case 'collapse': {
                        // 收起：绝不滚动；只做顶部保护（可能把 scrollTop 夹小，不会增大）。
                        keepLeadingBareSectionVisible(listEl);
                        break;
                    }
                    case 'single': {
                        // 单组视图：保持现有行为（原地展开 + 顶部保护，§28/§29）。
                        listEl.scrollTop = prevTop;
                        keepLeadingBareSectionVisible(listEl);
                        break;
                    }
                    case 'capped-expand': {
                        // 「全部」展开被 CAP 截断：只滚到该组标题贴顶；bare 块暂时让位（可接受代价）。
                        scrollContentToItem(listEl, target, { align: 'start' });
                        break;
                    }
                    default: {
                        // 「全部」展开且装得下：不滚。
                        listEl.scrollTop = prevTop;
                    }
                }
            };
            const freshToggle = () => listEl.querySelector(`[data-mp-toggle="${CSS.escape(gid)}"]`) || toggleBtn;
            // 只动这一组，不再整表重建：212 本书时 renderList() 会重建上千个节点，手感就是卡（用户 2026-11-30）。
            if (secEl) {
                const bodyNow = secEl.querySelector(':scope > .wbo-mp-sec-body');
                if (willCollapse) {
                    // 248 / ③: 已收藏的 body 可能只有一句空态提示；收起后提示要回到标题栏，
                    // 增量折叠只删 body 不会重建标题 → 这里整块重建一次（只有一块，代价可接受）。
                    if (gid === SPECIAL_GROUPS.PINNED) {
                        renderList();
                        capInfo = listEl._wboCapInfo;
                        scrollAfterToggle(freshToggle());
                        return;
                    }
                    secEl.classList.add('is-collapsed');
                    bodyNow?.remove();
                    if (deferredRowsQueue?.length) {
                        deferredRowsQueue = deferredRowsQueue.filter((item) => item.secId !== gid);
                    }
                } else {
                    secEl.classList.remove('is-collapsed');
                    if (!bodyNow) {
                        const sec = sections.find((x) => x.id === gid);

                        // 「全局世界书」「已收藏」是**合成分组**，不在 sections 里：
                        // 按 sections 取书会得到空数组 → 看起来"点了展不开"（用户 2026-11-30）。
                        // 取不到就回退整表重建，保证一定能展开。
                        if (!sec) {
                            renderList();
                            capInfo = listEl._wboCapInfo;
                            scrollAfterToggle(freshToggle());
                            return;
                        }
                        const wrap = document.createElement('div');
                        wrap.className = 'wbo-mp-sec-body';
                        wrap.innerHTML = (sec.books || []).map((b) => renderMpRowHtml(b)).join('');
                        secEl.appendChild(wrap);
                    }
                }
                toggleBtn.setAttribute('aria-expanded', String(!willCollapse));
                const chevNow = toggleBtn.querySelector('.wbo-chevron');
                if (chevNow) chevNow.className = `fa-solid ${willCollapse ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron`;
                listEl.dataset.wboCapSig = '';
                capInfo = applyPickerListCap(listEl, {
                    isolated: activePillId !== SPECIAL_GROUPS.ALL,
                    collapsed: willCollapse,
                });
                scrollAfterToggle(toggleBtn);
                return;
            }
            renderList();
            // 回退分支（整表重建）保持同样的行为：折叠不滚、展开按 CAP 决定是否贴顶。
            capInfo = listEl._wboCapInfo;
            scrollAfterToggle(freshToggle());
            return;
        }
        const rowBtn = target.closest('[data-mp-val]');
        if (rowBtn) {
            const realName = (rowBtn.getAttribute('data-mp-world') || '').trim();
            let val = rowBtn.getAttribute('data-mp-val') ?? '';
            if (realName) {
                const liveMap = getLiveWorldIndexMap();
                if (liveMap.size > 0 && !liveMap.has(realName)) {
                    setCurrentlyEditingWorld(null);
                    _pendingClearedEditingWorld = false;
                    val = '';
                    const prevApplying = _isApplying;
                    _isApplying = true;
                    try {
                        syncSelectOptionsWithLiveWorldNames(selectEl, _editorDetachedMap);
                    } finally {
                        _editorSelectObserver?.takeRecords();
                        _isApplying = prevApplying;
                    }
                } else {
                    ensureEditorOptionAttached(realName);
                    const liveOpt = Array.from(selectEl.querySelectorAll('option')).find(
                        (opt) => opt.value !== '' && (opt.textContent || '').trim() === realName,
                    );
                    if (liveOpt) {
                        val = liveOpt.value;
                    } else if (liveMap.size > 0) {
                        val = liveMap.get(realName) ?? '';
                    }
                }
            }
            if (val !== '' && listEl) rememberEditorListAnchor(realName, rowBtn.closest('.wbo-mp-row'), listEl, activePillId);
            selectOptionValue(val);
        }
    });

    if (searchInput instanceof HTMLInputElement) {
        let composing = false;
        searchInput.addEventListener('compositionstart', () => { composing = true; });
        searchInput.addEventListener('focus', () => {
            // §S17: focusing search must never move the panel; only the list may scroll.
            const before = Math.round(popover.getBoundingClientRect().top);
            const inlineTop = popover.style.top;
            requestAnimationFrame(() => {
                try {
                    const after = Math.round(popover.getBoundingClientRect().top);
                    if (Math.abs(after - before) > 1) {
                        if (inlineTop) popover.style.top = inlineTop;
                        else popover.style.top = `${before}px`;
                        _diag.searchFocusTop = { before, after, restored: true };
                    } else {
                        _diag.searchFocusTop = { before, after, restored: false };
                    }
                } catch { /* ignore */ }
            });
        });
        searchInput.addEventListener('compositionend', () => {
            if (pickerClosed) return;
            composing = false;
            clearTimeout(searchTimer);
            searchQuery = searchInput.value;
            renderList();
        });
        searchInput.addEventListener('input', () => {
            if (pickerClosed || composing) return;
            searchQuery = searchInput.value;
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => { renderList(); }, 80);
        });
    }

    renderPills({ refreshSurface: false });
    renderList();
    // 胶囊行刚重建，等它拿到宽度后再恢复横向位置（不要在首帧前，否则会被夹成 0）。
    restorePillBarNextFrame();
    if (listEl) {
        const restore = () => {
            if (!restoringScroll) return;
            restoreEditorListPosition(listEl, activePillId, (name) =>
                listEl.querySelector(`[data-mp-world="${CSS.escape(name)}"]`)?.closest('.wbo-mp-row'));
        };
        popover.addEventListener('pointerdown', cancelScrollRestore, { capture: true, once: true });
        popover.addEventListener('wheel', cancelScrollRestore, { passive: true, once: true });
        searchInput?.addEventListener('input', cancelScrollRestore, { once: true });
        requestAnimationFrame(restore);
        // 原来这里排了 35 / 110 / 220 三个定时器各测一次布局（卡顿 H2：每次打开多 3 轮强制布局）。
        // 改成"一帧内对齐 + 一次兜底"：rAF 已经覆盖了正常情况，兜底只为字体/图片晚到的场景。
        scrollRestoreTimers.push(setTimeout(restore, 160));
    }
}

/**
 * Apply current classification & settings to both `#world_info` and `#world_editor_select`.
 * Protected by a re-entry lock AND `takeRecords()` flush so our own DOM edits
 * NEVER trigger MutationObserver feedback loops!
 * @param {any} classification
 * @param {Record<string, any>} settings
 * @param {{ force?: boolean }} [opts]
 */
/**
 * Apply native filtering safely while suppressing self-triggered MutationObserver loops.
 * When `deferGlobal` is true (e.g. instant `#wbo-hdr-show-char` tap on mobile), updates
 * `#world_editor_select` first on the immediate frame and schedules `#world_info` right after
 * so the tapped toolbar responds without waiting on 200+ global `<option>` mutations.
 * @param {any} classification
 * @param {Record<string, any>} settings
 * @param {{ force?: boolean, deferGlobal?: boolean }} [opts]
 */
export function applyAllNativeWorldFilters(classification, settings, { force = false, deferGlobal = false } = {}) {
    _latestClassification = classification;
    _latestSettings = settings;
    document.querySelectorAll('.gr-select2-display[data-gr-select-id="world_info"], .gr-select2-display[data-gr-select-id="world_editor_select"]')
        .forEach((element) => syncEnhancedHostTheme(element));
    document.querySelectorAll('[data-wbo-enhanced-host-theme], [data-wbo-enhanced-style]').forEach((element) => {
        if (!element.classList.contains('gr-select2-display')) syncEnhancedHostTheme(element, Boolean(detectEnhancedPopoverRole(element)));
    });
    if (force) {
        resetGlobalSelectSignatures();
        _lastEditorSignature = null;
    }
    clearTimeout(_deferredGlobalTimer);
    _deferredGlobalTimer = null;

    if (_isApplying) return;
    _isApplying = true;
    try {
        if (deferGlobal) {
            applyEditorWorldSelectFilter(classification, settings);
        } else {
            applyGlobalWorldSelectFilter(classification, settings);
            applyEditorWorldSelectFilter(classification, settings);
        }
    } finally {
        // CRITICAL: flush mutation records generated by our own DOM updates BEFORE
        // releasing `_isApplying`, otherwise MutationObserver fires on the next microtask
        // and creates an infinite Select2 destroy/rebuild oscillation loop!
        _globalSelectObserver?.takeRecords();
        _editorSelectObserver?.takeRecords();
        _isApplying = false;
    }

    if (deferGlobal) {
        _deferredGlobalTimer = setTimeout(() => {
            _deferredGlobalTimer = null;
            if (_isApplying || !_latestClassification || !_latestSettings) return;
            _isApplying = true;
            try {
                applyGlobalWorldSelectFilter(_latestClassification, _latestSettings);
            } finally {
                _globalSelectObserver?.takeRecords();
                _isApplying = false;
            }
            // Every filter pass can rebuild the entry list; re-assert the per-row action attributes
            // afterwards so 复制 / 移动 / 删除 keep pointing at the right entry and book.
            repairNativeRowActionAttrs();
            // 第三方把全局下拉换成自己的 DOM 时，原生这条路根本没得插；顺手补一次分组标题。
            refreshForeignGroupingIfNeeded();
        }, 60);
    } else {
        repairNativeRowActionAttrs();
        refreshForeignGroupingIfNeeded();
    }
}

/** Re-sort only `#world_editor_select` (e.g. after a global toggle) without touching `#world_info`. */
export function refreshEditorWorldSelect() {
    if (_isApplying || !_latestClassification || !_latestSettings) return;
    _isApplying = true;
    try {
        applyEditorWorldSelectFilter(_latestClassification, _latestSettings);
    } finally {
        _editorSelectObserver?.takeRecords();
        _isApplying = false;
    }
}

/**
 * Synchronously ensure a specific worldbook's `<option>` is attached in `#world_editor_select`
 * BEFORE SillyTavern's own `openWorldInfoEditor(worldName)` runs `$('#world_editor_select').val(idx).trigger('change')`.
 * Without this, clicking a character card's globe button (`#world_button`) or chat lorebook button
 * when character worldbooks are hidden would fail to find the detached `<option>` and close the editor!
 * @param {string | null | undefined} worldName
 */
export function ensureEditorOptionAttached(worldName) {
    const clean = String(worldName ?? '').trim();
    if (!clean) return;
    const liveIndexMap = getLiveWorldIndexMap();
    const liveVal = liveIndexMap.get(clean);
    if (liveIndexMap.size > 0 && liveVal === undefined) {
        if (_currentlyEditingWorld === clean) {
            _currentlyEditingWorld = null;
        }
    } else {
        setCurrentlyEditingWorld(clean);
    }

    const selectEl = document.getElementById('world_editor_select');
    if (!selectEl) return;

    const matchingAttached = Array.from(selectEl.querySelectorAll('option')).filter(
        (opt) => opt.value !== '' && (opt.textContent || '').trim() === clean,
    );

    const prevApplying = _isApplying;
    _isApplying = true;
    try {
        if (matchingAttached.length > 0) {
            const keep = matchingAttached.find((o) => o.selected) || matchingAttached[0];
            for (const dup of matchingAttached) {
                if (dup !== keep) dup.remove();
            }
            if (liveVal !== undefined && keep.value !== liveVal) {
                keep.value = liveVal;
            }
            if (_editorDetachedMap.has(clean)) {
                _editorDetachedMap.delete(clean);
            }
            _lastEditorSignature = null;
        } else if (_editorDetachedMap.has(clean)) {
            const opt = _editorDetachedMap.get(clean);
            _editorDetachedMap.delete(clean);
            if (opt) {
                if (liveVal !== undefined) opt.value = liveVal;
                selectEl.appendChild(opt);
            }
            _lastEditorSignature = null;
        } else if (liveVal !== undefined) {
            const opt = document.createElement('option');
            opt.value = liveVal;
            opt.textContent = clean;
            selectEl.appendChild(opt);
            _lastEditorSignature = null;
        }

        if (liveIndexMap.size > 0) {
            syncSelectOptionsWithLiveWorldNames(selectEl, _editorDetachedMap);
            _lastEditorSignature = null;
        }
    } finally {
        _editorSelectObserver?.takeRecords();
        _isApplying = prevApplying;
    }
}

/**
 * Programmatically open a worldbook in the native editor — even if it belongs to
 * the currently hidden character group!
 * @param {string} realName
 * @returns {boolean}
 */
export function openWorldInNativeEditor(realName, { focusUid = null } = {}) {
    const clean = String(realName ?? '').trim();
    if (!clean) return false;
    ensureEditorOptionAttached(clean);

    // Re-apply cleanly if classification is ready so optgroups stay tidy
    if (_latestClassification && _latestSettings) {
        applyAllNativeWorldFilters(_latestClassification, _latestSettings);
    }

    const selectEl = document.getElementById('world_editor_select');
    if (!selectEl) return false;

    const prevApplying = _isApplying;
    _isApplying = true;
    try {
        if (getLiveWorldIndexMap().size > 0) {
            syncSelectOptionsWithLiveWorldNames(selectEl, _editorDetachedMap);
        }
    } finally {
        _editorSelectObserver?.takeRecords();
        _isApplying = prevApplying;
    }

    const targetOpt = Array.from(selectEl.querySelectorAll('option')).find(
        (opt) => opt.value !== '' && (opt.textContent || '').trim() === clean,
    );
    if (!targetOpt) return false;

    const liveVal = getLiveWorldIndexMap().get(clean);
    if (liveVal !== undefined && targetOpt.value !== liveVal) {
        targetOpt.value = liveVal;
    }

    for (const o of Array.from(selectEl.querySelectorAll('option'))) {
        o.selected = o === targetOpt;
    }
    const $ = globalThis.jQuery;
    if ($) {
        $(selectEl).val(targetOpt.value).trigger('change');
    } else {
        selectEl.value = targetOpt.value;
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
    syncMobileEditorTriggerLabel();

    // Expand WorldInfo drawer if currently closed
    const drawer = document.getElementById('WorldInfo');
    if (drawer && drawer.classList.contains('closedDrawer')) {
        const icon = document.querySelector('#WI-SP-button .drawer-icon');
        if (icon instanceof HTMLElement) icon.click();
    }

    // Optionally scroll & softly highlight a specific entry UID once SillyTavern renders `#world_popup_entries_list`
    if (focusUid !== null && focusUid !== undefined && String(focusUid).trim() !== '') {
        const uidStr = String(focusUid).trim();
        let tries = 0;
        const locateEntry = () => {
            const list = document.getElementById('world_popup_entries_list');
            const entryEl = list?.querySelector(`.world_entry[uid="${CSS.escape(uidStr)}"]`);
            if (entryEl instanceof HTMLElement) {
                // 条目分组未启用（模块没加载）时这里是 no-op，与以前"功能关着但模块已加载"的表现一致。
                getEntryGroupingApi()?.nativeEntryPoint?.revealNativeEntryGroup?.(clean, uidStr);
                scrollNativeWorldEntry(entryEl);
                entryEl.classList.add('wbo-entry-locate-flash');
                setTimeout(() => entryEl.classList.remove('wbo-entry-locate-flash'), 1800);
                return;
            }
            if (tries < 15) {
                tries += 1;
                setTimeout(locateEntry, 120);
            }
        };
        setTimeout(locateEntry, 180);
    }
    return true;
}

/**
 * Programmatically toggle a worldbook in `#world_info` (global active list),
 * even if the book was temporarily hidden in the dropdown.
 * @param {string} realName
 * @param {boolean} active
 * @returns {boolean}
 */
export function setGlobalWorldActive(realName, active) {
    const clean = String(realName ?? '').trim();
    if (!clean) return false;

    const selectEl = getPrimaryGlobalSelectEl();
    if (!selectEl) return false;

    let targetOpt = Array.from(selectEl.querySelectorAll('option')).find(
        (opt) => opt.value !== '' && (opt.textContent || '').trim() === clean,
    );

    // If enabling a hidden option, re-attach it first
    if (!targetOpt && active && _globalDetachedMap.has(clean)) {
        _isApplying = true;
        try {
            targetOpt = _globalDetachedMap.get(clean);
            _globalDetachedMap.delete(clean);
            selectEl.appendChild(targetOpt);
            resetGlobalSelectSignatures();
        } finally {
            _globalSelectObserver?.takeRecords();
            _isApplying = false;
        }
    }

    if (!targetOpt) return false;
    const prevFocus = document.activeElement;
    targetOpt.selected = Boolean(active);

    const $ = globalThis.jQuery;
    if ($) {
        $(selectEl).trigger('change');
    } else {
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // Prevent Select2 from stealing focus into `#world_info` and scrolling the page
    const curFocus = document.activeElement;
    if (curFocus instanceof HTMLElement && curFocus !== prevFocus) {
        const inWorldInfo = curFocus === selectEl || Boolean(curFocus.closest?.('#world_info, .select2-container'));
        if (inWorldInfo) {
            curFocus.blur();
            if (prevFocus instanceof HTMLElement && prevFocus.isConnected) {
                try { prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
            }
        }
    }

    // Only re-hide a detached hidden book (char group or user-excluded global group) if it was deactivated
    if (!active && _latestClassification && _latestSettings) {
        const meta = _latestClassification.byName?.get(clean);
        const globalHiddenList = Array.isArray(_latestSettings.globalHiddenGroupIds)
            ? _latestSettings.globalHiddenGroupIds
            : (_latestSettings.hideCharBooksByDefault !== false ? [SPECIAL_GROUPS.CHARACTER] : []);
        const isGloballyHidden = Boolean(meta && globalHiddenList.includes(meta.groupId));
        if (isGloballyHidden && !_latestSettings.showCharBooks) {
            setTimeout(() => {
                if (_latestClassification && _latestSettings) {
                    applyAllNativeWorldFilters(_latestClassification, _latestSettings);
                }
            }, 0);
        }
    }

    return true;
}

/**
 * Batch-switch or overlay multiple global worldbooks in `#world_info` in a SINGLE pass,
 * firing `change` at most once so switching a 10-book combo never triggers 10 host saves.
 *
 * @param {Iterable<string>} targetBookNames
 * @param {{ mode?: 'replace' | 'add' }} [opts]
 * @returns {{ ok: boolean, changed: boolean, prevActive: string[], nextActive: string[], missing: string[] }}
 */
export function setGlobalWorldsBatch(targetBookNames, { mode = 'replace' } = {}) {
    const cleanTargets = [
        ...new Set(
            Array.from(targetBookNames || [])
                .map((n) => String(n ?? '').trim())
                .filter(Boolean),
        ),
    ];
    const selectEl = getPrimaryGlobalSelectEl();
    if (!(selectEl instanceof HTMLSelectElement)) {
        return { ok: false, changed: false, prevActive: [], nextActive: [], missing: cleanTargets };
    }

    const prevActive = [];
    const optByName = new Map();
    for (const opt of Array.from(selectEl.querySelectorAll('option'))) {
        if (opt.value === '') continue;
        const name = (opt.textContent || '').trim();
        if (!name) continue;
        optByName.set(name, opt);
        if (opt.selected) prevActive.push(name);
    }

    const wantSet = mode === 'add'
        ? new Set([...prevActive, ...cleanTargets])
        : new Set(cleanTargets);

    const toReattach = [];
    const missing = [];
    for (const name of cleanTargets) {
        if (!optByName.has(name)) {
            if (_globalDetachedMap.has(name)) {
                toReattach.push(name);
            } else {
                missing.push(name);
            }
        }
    }

    if (toReattach.length > 0) {
        _isApplying = true;
        try {
            const frag = document.createDocumentFragment();
            for (const name of toReattach) {
                const opt = _globalDetachedMap.get(name);
                if (opt) {
                    _globalDetachedMap.delete(name);
                    frag.appendChild(opt);
                    optByName.set(name, opt);
                }
            }
            selectEl.appendChild(frag);
            resetGlobalSelectSignatures();
        } finally {
            _globalSelectObserver?.takeRecords();
            _isApplying = false;
        }
    }

    let changedCount = 0;
    const nextActive = [];
    for (const [name, opt] of optByName.entries()) {
        const nextSel = wantSet.has(name);
        if (opt.selected !== nextSel) {
            opt.selected = nextSel;
            changedCount += 1;
        }
        if (nextSel) nextActive.push(name);
    }

    if (changedCount > 0) {
        const prevFocus = document.activeElement;
        const $ = globalThis.jQuery;
        if ($) {
            $(selectEl).trigger('change');
        } else {
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const curFocus = document.activeElement;
        if (curFocus instanceof HTMLElement && curFocus !== prevFocus) {
            const inWorldInfo = curFocus === selectEl || Boolean(curFocus.closest?.('#world_info, .select2-container'));
            if (inWorldInfo) {
                curFocus.blur();
                if (prevFocus instanceof HTMLElement && prevFocus.isConnected) {
                    try { prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
                }
            }
        }
        if (_latestClassification && _latestSettings) {
            setTimeout(() => {
                if (_latestClassification && _latestSettings) {
                    applyAllNativeWorldFilters(_latestClassification, _latestSettings);
                }
            }, 0);
        }
    }

    return {
        ok: true,
        changed: changedCount > 0,
        prevActive,
        nextActive,
        missing,
    };
}

/**
 * Build grouped section metadata for any `<select>` popup based on its live `<option>`s.
 * Optionally pins currently selected options (`已选附加书`) and hoists the current character's
 * own books bare at the top (without a `当前角色` wrapper).
 *
 * @param {HTMLSelectElement} selectEl
 * @param {{ currentAvatar?: string | null, prioritizeCharGroup?: boolean, pinSelectedSection?: boolean }} [opts]
 */
function buildPopupGroupedSections(
    selectEl,
    { currentAvatar = null, prioritizeCharGroup = false, pinSelectedSection = false } = {},
) {
    const optByRealName = new Map();
    selectEl.querySelectorAll('option').forEach((opt) => {
        if (opt.value === '') return;
        const realName = (opt.dataset.wboRealName || opt.textContent || '').trim();
        opt.dataset.wboRealName = realName;
        if (realName && !optByRealName.has(realName)) {
            optByRealName.set(realName, opt);
        }
    });

    /** @type {Array<{ realName: string, primaryTitle: string, subtitle: string, searchableText: string, value: string, selected: boolean, isPinned?: boolean }>} */
    const bareBooks = [];
    /** @type {Array<{ id: string, name: string, color: string, books: Array<{ realName: string, primaryTitle: string, subtitle: string, searchableText: string, value: string, selected: boolean, isPinned?: boolean }> }>} */
    const sections = [];
    const placed = new Set();

    // For multi-select (e.g. Extra Worldbooks), pin already-selected books right at the very top!
    if (pinSelectedSection) {
        const selectedBooks = [];
        for (const [realName, opt] of optByRealName.entries()) {
            if (!opt.selected) continue;
            const meta = _latestClassification?.byName?.get(realName);
            placed.add(realName);
            selectedBooks.push({
                realName,
                primaryTitle: meta?.primaryTitle || realName,
                subtitle: meta?.subtitle || '',
                searchableText: meta?.searchableText || realName.toLowerCase(),
                value: opt.value,
                selected: true,
                isPinned: Boolean(meta?.isPinned),
            });
        }
        if (selectedBooks.length > 0) {
            selectedBooks.sort((a, b) => {
                const pa = _latestClassification?.byName?.get(a.realName)?.isPinned ? 1 : 0;
                const pb = _latestClassification?.byName?.get(b.realName)?.isPinned ? 1 : 0;
                if (pa !== pb) return pb - pa;
                return compareZhCn(a.primaryTitle, b.primaryTitle);
            });
            sections.push({
                id: '__selected_extras__',
                name: '已选附加书',
                color: '#4c6ef5',
                books: selectedBooks,
            });
        }
    }

    if (currentAvatar) {
        for (const [realName, opt] of optByRealName.entries()) {
            if (placed.has(realName)) continue;
            const meta = _latestClassification?.byName?.get(realName);
            const belongsToCurrent = Boolean(
                meta?.charOwners?.some((o) => o.avatar === currentAvatar),
            );
            if (belongsToCurrent) {
                placed.add(realName);
                bareBooks.push({
                    realName,
                    primaryTitle: meta?.primaryTitle || realName,
                    subtitle: meta?.subtitle || '',
                    searchableText: meta?.searchableText || realName.toLowerCase(),
                    value: opt.value,
                    selected: opt.selected,
                    isPinned: Boolean(meta?.isPinned),
                });
            }
        }
        if (bareBooks.length > 1) {
            bareBooks.sort((a, b) => {
                const pa = _latestClassification?.byName?.get(a.realName)?.isPinned ? 1 : 0;
                const pb = _latestClassification?.byName?.get(b.realName)?.isPinned ? 1 : 0;
                if (pa !== pb) return pb - pa;
                return compareZhCn(a.primaryTitle, b.primaryTitle);
            });
        }
    }

    let baseOrdered = orderSectionsForExternalDropdown(_latestClassification?.orderedSections || []);
    if (prioritizeCharGroup) {
        // For Primary worldbook binding: place `角色世界书` at top while keeping `未分组` last
        baseOrdered = orderSectionsForExternalDropdown(
            [...baseOrdered].sort((a, b) => {
                if (a.id === SPECIAL_GROUPS.CHARACTER && b.id !== SPECIAL_GROUPS.CHARACTER) return -1;
                if (b.id === SPECIAL_GROUPS.CHARACTER && a.id !== SPECIAL_GROUPS.CHARACTER) return 1;
                return 0;
            }),
        );
    }

    for (const sec of baseOrdered) {
        const books = [];
        for (const b of sec.books || []) {
            if (placed.has(b.realName)) continue;
            const opt = optByRealName.get(b.realName);
            if (!opt) continue;
            placed.add(b.realName);
            books.push({
                realName: b.realName,
                primaryTitle: b.primaryTitle || b.realName,
                subtitle: b.subtitle || '',
                searchableText: b.searchableText || b.realName.toLowerCase(),
                value: opt.value,
                selected: opt.selected,
                isPinned: Boolean(b.isPinned),
            });
        }
        if (books.length > 0) {
            books.sort((a, b) => {
                const pa = _latestClassification?.byName?.get(a.realName)?.isPinned ? 1 : 0;
                const pb = _latestClassification?.byName?.get(b.realName)?.isPinned ? 1 : 0;
                if (pa !== pb) return pb - pa;
                return 0;
            });
            sections.push({
                id: sec.id,
                name: sec.name,
                color: sec.color || '#8c99a6',
                books,
            });
        }
    }

    // Any remaining options not in classification
    const leftovers = [];
    for (const [realName, opt] of optByRealName.entries()) {
        if (placed.has(realName)) continue;
        leftovers.push({
            realName,
            primaryTitle: realName,
            subtitle: '',
            searchableText: realName.toLowerCase(),
            value: opt.value,
            selected: opt.selected,
        });
    }
    if (leftovers.length > 0) {
        sections.push({
            id: '__other__',
            name: '其他',
            color: '#8c99a6',
            books: leftovers,
        });
    }

    return { bareBooks, sections, optByRealName };
}

/**
 * Attach a clean, in-place anchored grouped+searchable dropdown trigger to ANY native `<select>`
 * (both single-select and `<select multiple>`), safely rendering inside `<dialog>` top-layer!
 *
 * @param {HTMLSelectElement} selectEl
 * @param {{
 *   multiple?: boolean,
 *   currentAvatar?: string | null,
 *   collapseCharByDefault?: boolean,
 *   prioritizeCharGroup?: boolean,
 *   placeholder?: string,
 * }} [opts]
 */
const groupedSelectControls = new WeakMap();

export function closeGroupedSelectControl(selectEl) {
    return groupedSelectControls.get(selectEl)?.closePopover() ?? false;
}

export function attachGroupedSelectControl(
    selectEl,
    {
        multiple = false,
        role = null,
        diagnosticRole = null,
        currentAvatar = null,
        collapseCharByDefault = true,
        prioritizeCharGroup = false,
        placeholder = '--- 未选择 ---',
    } = {},
) {
    if (!selectEl) return;
    const existing = groupedSelectControls.get(selectEl);
    if (existing) {
        existing.syncTriggerText();
        return;
    }
    if (!_latestClassification || !_latestSettings) return;
    selectEl.dataset.wboGroupedControl = '1';
    const panelRoot = selectEl.closest('.weg-modal-backdrop');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'wbo-mobile-editor-trigger wbo-popup-select-trigger';
    trigger._wboSourceSelect = selectEl;
    trigger.setAttribute('aria-expanded', 'false');
    if (selectEl.getAttribute('aria-label')) trigger.setAttribute('aria-label', selectEl.getAttribute('aria-label'));
    trigger.innerHTML = `
        <span class="wbo-mobile-trigger-text"></span>
        <i class="fa-solid fa-chevron-down wbo-mobile-trigger-chev"></i>
    `;

    const syncTriggerText = () => {
        trigger.disabled = selectEl.disabled;
        const textSpan = trigger.querySelector('.wbo-mobile-trigger-text');
        if (!textSpan) return;
        const selectedOpts = Array.from(selectEl.selectedOptions || []).filter((o) => o.value !== '');
        if (selectedOpts.length === 0) {
            const ph = multiple
                ? placeholder
                : (selectEl.querySelector('option[value=""]')?.textContent?.trim() || placeholder);
            textSpan.textContent = ph;
            trigger.classList.add('is-placeholder');
            return;
        }
        trigger.classList.remove('is-placeholder');
        const names = selectedOpts.map((opt) => {
            const realName = (opt.dataset.wboRealName || opt.textContent || '').trim();
            return _latestClassification?.byName?.get(realName)?.primaryTitle || realName;
        });
        textSpan.textContent = multiple
            ? (names.length <= 2 ? names.join('、') : `已选 ${names.length} 本：${names.slice(0, 2).join('、')}…`)
            : names[0];
    };

    const localCollapsed = {};
    if (collapseCharByDefault) {
        localCollapsed[SPECIAL_GROUPS.CHARACTER] = true;
    }

    let openOverlay = null;
    let removeGlobalDismiss = null;
    let disposePopoverSurface = null;
    /** @type {{ disconnect: () => void } | null} 列表 scroll affordance 的回收句柄（AGENTS §21） */
    let disposePopoverAffordance = null;
    /** @type {(() => void) & { dispose?: () => void } | null} 胶囊行 MO/RO 的回收句柄 */
    let disposePopoverPills = null;
    /** 关闭前把尚未去抖落盘的胶囊横向位置写进记忆（v2.35.229）。 */
    let flushPopoverPillScroll = null;
    let captureEntryPickerOnClose = null;
    let lastSelection = null;
    const closePopover = () => {
        if (!openOverlay) return false;
        try { if (openOverlay.isConnected) captureEntryPickerOnClose?.(); } catch { /* diagnostics must not block closing */ }
        captureEntryPickerOnClose = null;
        if (diagnosticRole) updateDropdownInstance('entryPicker', { currentState: 'closed' });
        _openCustomPickerClosers.delete(popoverCloserEntry);
        // 关闭时清掉搜索去抖（AGENTS §26）：否则 80ms 后还会对已分离的列表跑一次 renderList。
        clearPendingSearchTimers();
        if (flushPopoverPillScroll) {
            try { flushPopoverPillScroll(); } catch { /* ignore */ }
            flushPopoverPillScroll = null;
        }
        if (removeGlobalDismiss) {
            removeGlobalDismiss();
            removeGlobalDismiss = null;
        }
        try { disposePopoverSurface?.(); } catch { /* ignore */ }
        disposePopoverSurface = null;
        try { disposePopoverAffordance?.disconnect?.(); } catch { /* ignore */ }
        disposePopoverAffordance = null;
        try { disposePopoverPills?.dispose?.(); } catch { /* ignore */ }
        disposePopoverPills = null;
        if (openOverlay) {
            openOverlay.remove();
            openOverlay = null;
        }
        trigger.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
        flushPinDirtyOnClose();
        return true;
    };
    const popoverCloserEntry = ({ except } = {}) => {
        if (!role || except !== role) closePopover();
    };

    const openPopover = () => {
        if (openOverlay) {
            closePopover();
            return;
        }
        closeAllOpenWorldDropdowns({ except: role });

        const { bareBooks, sections } = buildPopupGroupedSections(selectEl, {
            currentAvatar,
            prioritizeCharGroup,
            pinSelectedSection: multiple && role !== 'global',
        });
        const selection = lastSelection?.value === selectEl.value ? lastSelection : null;
        const selectionGroup = selection && sections.find((section) => section.books.some((book) => book.value === selection.value));
        let activePillId = SPECIAL_GROUPS.ALL;
        if (selection?.pillId === SPECIAL_GROUPS.PINNED || (selectionGroup && selectionGroup.id === selection.pillId)) {
            activePillId = selection.pillId;
        }
        if (selectionGroup) localCollapsed[selectionGroup.id] = false;
        let searchQuery = '';

        // CRITICAL: mount inside `<dialog>` when inside SillyTavern's native Popup so we stay in top-layer!
        const mountRoot = panelRoot || selectEl.closest('dialog') || document.body;
        const overlay = document.createElement('div');
        overlay.className = 'wbo-mp-backdrop';
        openOverlay = overlay;

        const popover = document.createElement('div');
        popover.className = `wbo-modal wbo-mp-popover ${detectMobilePickerThemeClass()}`;
        if (multiple && role !== 'global') popover.dataset.wboBindingInstance = selectEl.id || 'character-extra';
        popover.setAttribute('data-wbo-palette', getOutsideDropdownPalette());

        const getSelectedValSet = () =>
            new Set(Array.from(selectEl.selectedOptions || []).map((o) => o.value).filter((v) => v !== ''));

        popover.innerHTML = `
            <div class="wbo-mp-top">
                <div class="wbo-search-wrap wbo-mp-search-wrap">
                    <i class="fa-solid fa-magnifying-glass"></i>
                    <input type="search" class="wbo-search-input" id="wbo-pop-search" placeholder="搜索世界书 / 角色名..." autocomplete="off" spellcheck="false">
                </div>
                ${panelRoot ? '' : `<button type="button" class="wbo-mp-clear-btn" id="wbo-pop-clear"${getSelectedValSet().size > 0 ? '' : ' hidden'}>清除</button>`}
            </div>
            <div class="wbo-mp-pills-row">
                <div class="wbo-pills-rail">
                    <div class="wbo-pills" id="wbo-pop-pills"></div>
                    <button type="button" class="wbo-pill-expand-btn" id="wbo-pop-expand" title="展开全部分组" hidden>
                        <i class="fa-solid fa-chevron-down"></i>
                    </button>
                </div>
            </div>
            <div class="wbo-mp-list" id="wbo-pop-list"></div>
        `;

        overlay.appendChild(popover);
        mountRoot.appendChild(overlay);
        trigger.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        overlay.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            event.stopPropagation();
            closePopover();
        });

        let lockedOpenAbove = null;

        const viewportBounds = () => {
            const vv = globalThis.visualViewport;
            const layoutW = globalThis.innerWidth || document.documentElement.clientWidth || 0;
            const layoutH = globalThis.innerHeight || document.documentElement.clientHeight || 0;
            const left = Math.max(0, vv?.offsetLeft || 0);
            const top = Math.max(0, vv?.offsetTop || 0);
            return {
                left, top,
                right: Math.min(layoutW, left + (Number.isFinite(vv?.width) ? vv.width : layoutW)),
                bottom: Math.min(layoutH, top + (Number.isFinite(vv?.height) ? vv.height : layoutH)),
            };
        };
        /** Transform/filter/contain ancestors become the fixed-position containing block. */
        const fixedContainingBlock = () => {
            for (let node = overlay.parentElement; node; node = node.parentElement) {
                const style = getComputedStyle(node);
                const willChange = String(style.willChange || 'auto').split(',').map(value => value.trim());
                const containsFixed = Boolean(style.transform && style.transform !== 'none') || Boolean(style.perspective && style.perspective !== 'none')
                    || Boolean(style.filter && style.filter !== 'none') || Boolean(style.backdropFilter && style.backdropFilter !== 'none')
                    || /(?:paint|strict|content)/.test(style.contain || '')
                    || willChange.some(value => ['transform', 'perspective', 'filter'].includes(value));
                if (containsFixed) {
                    const rect = node.getBoundingClientRect();
                    const left = rect.left + node.clientLeft;
                    const top = rect.top + node.clientTop;
                    return { left, top, right: left + node.clientWidth, bottom: top + node.clientHeight };
                }
                if (node === document.documentElement) break;
            }
            return { left: 0, top: 0, right: globalThis.innerWidth || 0, bottom: globalThis.innerHeight || 0 };
        };
        /** Clamp the actual rendered rectangle to the visual viewport, in the active fixed CB. */
        const clampPopoverIntoViewport = () => {
            const r = popover.getBoundingClientRect();
            const viewport = viewportBounds();
            const fixedBox = fixedContainingBlock();
            if (viewport.right <= viewport.left || viewport.bottom <= viewport.top) return;
            const margin = 8;
            let dx = 0;
            if (r.left < viewport.left + margin) dx = viewport.left + margin - r.left;
            else if (r.right > viewport.right - margin) dx = viewport.right - margin - r.right;
            if (dx) {
                const left = Number.parseFloat(popover.style.left) || 0;
                popover.style.left = String(Math.round(left + dx)) + 'px';
            }
            let dy = 0;
            if (r.top < viewport.top + margin) dy = viewport.top + margin - r.top;
            else if (r.bottom > viewport.bottom - margin) dy = viewport.bottom - margin - r.bottom;
            if (dy) {
                if (popover.style.bottom && popover.style.bottom !== 'auto') {
                    const bottom = Number.parseFloat(popover.style.bottom) || 0;
                    popover.style.bottom = String(Math.round(bottom - dy)) + 'px';
                } else {
                    const top = Number.parseFloat(popover.style.top) || 0;
                    popover.style.top = String(Math.round(top + dy)) + 'px';
                }
            }
        };
        const positionPopover = ({ preserveDirection = false } = {}) => {
            const rect = trigger.getBoundingClientRect();
            const viewport = viewportBounds();
            const fixedBox = fixedContainingBlock();
            const effectiveTop = Math.min(viewport.bottom, Math.max(6, viewport.top));
            const effectiveBottom = viewport.bottom;
            const margin = 10;
            const visibleWidth = Math.max(1, viewport.right - viewport.left);
            const availableWidth = Math.max(1, visibleWidth - margin * 2);
            const popWidth = Math.min(Math.max(rect.width, 280), availableWidth);
            const left = Math.max(viewport.left + margin, Math.min(rect.left, viewport.right - popWidth - margin));

            const spaceBelow = Math.max(0, effectiveBottom - rect.bottom - 10);
            const spaceAbove = Math.max(0, rect.top - effectiveTop - 10);
            const keepDir = preserveDirection || popover.contains(document.activeElement);
            let openAbove;
            if (lockedOpenAbove === null || !keepDir) {
                openAbove = spaceBelow < 210 && spaceAbove > spaceBelow;
                lockedOpenAbove = openAbove;
            } else {
                openAbove = lockedOpenAbove;
                if (openAbove && spaceAbove < 120 && spaceBelow > spaceAbove + 40) {
                    openAbove = false;
                    lockedOpenAbove = false;
                } else if (!openAbove && spaceBelow < 120 && spaceAbove > spaceBelow + 40) {
                    openAbove = true;
                    lockedOpenAbove = true;
                }
            }

            popover.style.width = String(Math.round(popWidth)) + 'px';
            popover.style.left = String(Math.round(left - fixedBox.left)) + 'px';

            const availTotal = Math.max(1, Math.floor(effectiveBottom - effectiveTop));
            const minClampH = Math.min(120, availTotal);
            if (openAbove) {
                const desiredEdgeFromTop = Math.max(
                    effectiveTop + minClampH,
                    Math.min(rect.top - 4, effectiveBottom - 6),
                );
                const availAbove = Math.max(1, Math.floor(desiredEdgeFromTop - effectiveTop));
                const maxH = Math.min(390, availAbove);
                popover.style.top = 'auto';
                popover.style.bottom = String(Math.round(fixedBox.bottom - desiredEdgeFromTop)) + 'px';
                popover.style.maxHeight = String(maxH) + 'px';
            } else {
                const maxTopAllowed = Math.max(effectiveTop, effectiveBottom - minClampH - 6);
                const topPx = Math.max(effectiveTop, Math.min(rect.bottom + 4, maxTopAllowed));
                const availBelow = Math.max(1, Math.floor(effectiveBottom - topPx - 6));
                const maxH = Math.min(390, availBelow);
                popover.style.bottom = 'auto';
                popover.style.top = String(Math.round(topPx - fixedBox.top)) + 'px';
                popover.style.maxHeight = String(maxH) + 'px';
            }
            clampPopoverIntoViewport();
        };
        positionPopover();

        bindDrawerSafeBubbleGuard(overlay);
        bindDrawerSafeBubbleGuard(popover);
        const onGlobalDismiss = (ev) => {
            const t = ev?.target instanceof Element ? ev.target : null;
            if (t && (popover.contains(t) || trigger.contains(t))) return;
            if (isPointInsideElementRect(ev, trigger)) {
                trigger.dataset.wboDismissedTapAt = String(Date.now());
            }
            closePopover();
        };
        const onViewportChange = (ev) => { const isOrientation = ev?.type === 'orientationchange';
            positionPopover({ preserveDirection: !isOrientation });
        };
        document.addEventListener('pointerdown', onGlobalDismiss, true);
        globalThis.addEventListener('resize', onViewportChange);
        globalThis.addEventListener('orientationchange', onViewportChange);
        globalThis.visualViewport?.addEventListener('resize', onViewportChange, { passive: true });
        globalThis.visualViewport?.addEventListener('scroll', onViewportChange, { passive: true });
        removeGlobalDismiss = () => {
            document.removeEventListener('pointerdown', onGlobalDismiss, true);
            globalThis.removeEventListener('resize', onViewportChange);
            globalThis.removeEventListener('orientationchange', onViewportChange);
            globalThis.visualViewport?.removeEventListener('resize', onViewportChange);
            globalThis.visualViewport?.removeEventListener('scroll', onViewportChange);
        };
        _openCustomPickerClosers.add(popoverCloserEntry);
        overlay.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (ev.target === overlay) closePopover();
        });

        const pillsEl = popover.querySelector('#wbo-pop-pills');
        const expandBtn = popover.querySelector('#wbo-pop-expand');
        const syncExpand = bindDropdownPillsExpansion(pillsEl, expandBtn, { sticky: true });
        disposePopoverPills = syncExpand;
        const clearBtn = popover.querySelector('#wbo-pop-clear');
        const searchInput = popover.querySelector('#wbo-pop-search');
        const listEl = popover.querySelector('#wbo-pop-list');
        if (selectEl === getPrimaryGlobalSelectEl()) listEl.dataset.wboInstanceRole = 'primaryGlobal';
        const allowedDiagnosticRoles = new Set(['move-copy-target', 'character-primary', 'character-extra', 'persona-bind', 'chat-bind', 'entry-group']);
        const entryDiagnosticRole = allowedDiagnosticRoles.has(diagnosticRole) ? diagnosticRole : null;
        const diagnosticAlpha = (color) => {
            if (!color || color === 'transparent') return 0;
            const rgba = String(color).match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/i);
            return rgba ? Math.max(0, Math.min(1, Number(rgba[1]))) : 1;
        };
        const diagnosticOffset = (value) => Number.isFinite(value)
            ? Math.round(Math.max(-9999, Math.min(9999, value)) * 10) / 10 : null;
        const recordEntryPickerDiagnostics = ({ root, probe } = {}) => {
            if (!entryDiagnosticRole) return;
            const materialReference = popover._wboDropdownMaterialReference || {};
            const shellStyle = getComputedStyle(root || popover);
            const listStyle = getComputedStyle(listEl);
            const probeStyle = probe instanceof Element ? getComputedStyle(probe) : null;
            const head = listEl.querySelector('.wbo-mp-sec-head');
            const headStyle = head ? getComputedStyle(head) : null;
            const shellColor = shellStyle.backgroundColor;
            const listColor = listStyle.backgroundColor;
            const images = [shellStyle.backgroundImage, listStyle.backgroundImage, probeStyle?.backgroundImage];
            const triggerRect = trigger.getBoundingClientRect();
            const popoverRect = popover.getBoundingClientRect();
            const direction = popoverRect.bottom <= triggerRect.top ? 'above' : 'below';
            const gapPx = direction === 'above'
                ? triggerRect.top - popoverRect.bottom : popoverRect.top - triggerRect.bottom;
            updateDropdownInstance('entryPicker', {
                entry: entryDiagnosticRole,
                currentState: 'open',
                material: {
                    type: materialReference.kind || 'plugin-surface',
                    shellColor,
                    shellAlpha: diagnosticAlpha(shellColor),
                    listColor,
                    listAlpha: diagnosticAlpha(listColor),
                    texture: images.some((image) => image && image !== 'none'),
                    shellBackdrop: shellStyle.backdropFilter || 'none',
                    listBackdrop: listStyle.backdropFilter || 'none',
                    headingColor: headStyle?.backgroundColor || null,
                },
                typography: { host: getComputedStyle(selectEl.parentElement || document.body).fontFamily,
                    trigger: getComputedStyle(trigger).fontFamily, search: getComputedStyle(searchInput).fontFamily,
                    heading: headStyle?.fontFamily || null },
                stickyHeadOcclusion: listEl._wboStickyHeadOcclusion || null,
                anchor: {
                    direction,
                    offsetX: diagnosticOffset(popoverRect.left - triggerRect.left),
                    offsetY: diagnosticOffset(popoverRect.top - triggerRect.bottom),
                    gapPx: diagnosticOffset(Math.abs(gapPx)),
                },
            });
        };
        captureEntryPickerOnClose = entryDiagnosticRole ? recordEntryPickerDiagnostics : null;
        disposePopoverSurface = ensureDropdownSurface(popover, listEl, (sample) => {
            const font = syncWorldbookPickerFont(popover, selectEl);
            if (font && trigger.style.fontFamily !== font) trigger.style.fontFamily = font;
            recordEntryPickerDiagnostics(sample);
        }, {
            inkContrastFloor: 4.5,
            fontSource: selectEl,
            reference: () => getOutsideDropdownPalette() === 'host' ? createHostWorldbookSurfaceReference(mountRoot === document.body ? null : mountRoot) : null,
        });
        popover._wboRefreshSurface = disposePopoverSurface.refresh;

        // 全局 pop 的胶囊横向记忆与编辑器各用一份（v2.35.229）：滚动 150ms 去抖落盘，
        // 打开时在 rAF 里按当前宽度夹取恢复；关闭前 flush 未到点的滚动。
        let globalPillScrollTimer = null;
        function writeGlobalPillScrollMemory() {
            if (!pillsEl || !pillsEl.isConnected || !pillsEl.clientWidth) return;
            _dropdownMemory.globalPillBarScrollLeft = Math.max(0, pillsEl.scrollLeft);
        }
        function restoreGlobalPillBarScroll(value = _dropdownMemory.globalPillBarScrollLeft, retry = true) {
            if (!pillsEl || !pillsEl.isConnected) return;
            if (!pillsEl.clientWidth) {
                if (retry && typeof globalThis.requestAnimationFrame === 'function') {
                    globalThis.requestAnimationFrame(() => restoreGlobalPillBarScroll(value, false));
                }
                return;
            }
            const max = Math.max(0, pillsEl.scrollWidth - pillsEl.clientWidth);
            const next = Math.max(0, Math.min(Number(value) || 0, max));
            if (pillsEl.scrollLeft !== next) pillsEl.scrollLeft = next;
        }
        function restoreGlobalPillBarNextFrame(value = _dropdownMemory.globalPillBarScrollLeft) {
            if (typeof globalThis.requestAnimationFrame === 'function') {
                globalThis.requestAnimationFrame(() => restoreGlobalPillBarScroll(value));
            } else {
                setTimeout(() => restoreGlobalPillBarScroll(value), 0);
            }
        }
        pillsEl?.addEventListener('scroll', () => {
            if (globalPillScrollTimer) clearTimeout(globalPillScrollTimer);
            globalPillScrollTimer = setTimeout(() => {
                globalPillScrollTimer = null;
                writeGlobalPillScrollMemory();
            }, 150);
        }, { passive: true });
        flushPopoverPillScroll = () => {
            if (globalPillScrollTimer) {
                clearTimeout(globalPillScrollTimer);
                globalPillScrollTimer = null;
            }
            writeGlobalPillScrollMemory();
        };

        const getPinnedBooks = () => {
            const list = [];
            const seen = new Set();
            for (const b of bareBooks) {
                if ((_latestClassification?.byName?.get(b.realName)?.isPinned ?? b.isPinned) && !seen.has(b.realName)) {
                    seen.add(b.realName);
                    list.push(b);
                }
            }
            for (const sec of sections) {
                for (const b of sec.books) {
                    if ((_latestClassification?.byName?.get(b.realName)?.isPinned ?? b.isPinned) && !seen.has(b.realName)) {
                        seen.add(b.realName);
                        list.push(b);
                    }
                }
            }
            return list;
        };

        const renderPills = () => {
            if (!pillsEl) return;
            const pinnedCount = getPinnedBooks().length;
            const items = [
                { id: SPECIAL_GROUPS.ALL, label: '全部', color: '' },
                ...(pinnedCount > 0 || activePillId === SPECIAL_GROUPS.PINNED
                    ? [{ id: SPECIAL_GROUPS.PINNED, label: '已收藏', color: '' }]
                    : []),
                ...sections.map((s) => ({ id: s.id, label: s.name, color: s.color })),
            ];
            pillsEl.innerHTML = '<span class="wbo-pills-gutter" aria-hidden="true"></span>' + items.map((p) => `
                <button type="button" class="wbo-pill${activePillId === p.id ? ' is-active' : ''}" data-pop-pill="${escHtml(p.id)}">
                    <span>${escHtml(p.label)}</span>
                </button>
            `).join('');
            syncExpand();
        };

        const renderPopRowHtml = (b, selectedSet) => {
            const isSel = selectedSet.has(b.value);
            const meta = _latestClassification?.byName?.get(b.realName);
            const owner = String(meta?.charOwners?.[0]?.charName || meta?.charOwners?.[0]?.name || '').trim();
            const baseTitle = String(b.primaryTitle || b.realName);
            const rowTitle = baseTitle === b.realName && owner ? owner : baseTitle;
            const rowSub = b.subtitle || (rowTitle !== b.realName ? b.realName : '');
            const isPinned = Boolean(_latestClassification?.byName?.get(b.realName)?.isPinned ?? b.isPinned);
            const pinHtml = `<button type="button" class="wbo-mp-pin-btn${isPinned ? ' is-pinned' : ''}" data-pop-pin="${escHtml(b.realName)}" title="${isPinned ? '取消收藏' : '收藏世界书'}" aria-pressed="${isPinned ? 'true' : 'false'}">${isPinned ? '★' : '☆'}</button>`;
            if (multiple) {
                return `
                    <div class="wbo-mp-row is-multi-row${isSel ? ' is-selected' : ''}" data-pop-row-val="${escHtml(b.value)}">
                        <span class="wbo-mp-row-text">
                            <span class="wbo-mp-row-title" ${rowSub ? '' : `data-wbo-book-label="${escHtml(rowTitle)}"`} title="${escHtml(rowTitle)}">${escHtml(rowTitle)}</span>
                            ${rowSub ? `<span class="wbo-mp-row-sub" data-wbo-book-label="${escHtml(rowSub)}" title="${escHtml(rowSub)}">${escHtml(rowSub)}</span>` : ''}
                        </span>
                        <div class="wbo-mp-row-actions">
                            ${pinHtml}
                            <button type="button" class="wbo-mp-toggle-pill${isSel ? ' is-on' : ''}" data-pop-toggle-val="${escHtml(b.value)}">
                                ${isSel ? '<i class="fa-solid fa-check"></i><span>已选</span>' : '<span>添加</span>'}
                            </button>
                        </div>
                    </div>
                `;
            }
            return `
                <div class="wbo-mp-row${isSel ? ' is-selected' : ''}">
                    <button type="button" class="wbo-mp-row-main" title="${escHtml(b.primaryTitle || b.realName)}" data-pop-val="${escHtml(b.value)}">
                        <span class="wbo-mp-row-text">
                            <span class="wbo-mp-row-title">${escHtml(b.primaryTitle)}</span>
                            ${b.subtitle ? `<span class="wbo-mp-row-sub">${escHtml(b.subtitle)}</span>` : ''}
                        </span>
                    </button>
                    <div class="wbo-mp-row-actions">
                        ${pinHtml}
                    </div>
                </div>
            `;
        };

        const renderList = () => {
            if (!listEl) return;
            const selectedSet = getSelectedValSet();
            if (clearBtn instanceof HTMLElement) clearBtn.hidden = selectedSet.size === 0;
            const q = searchQuery.trim().toLowerCase();
            const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
            if (!q && activePillId === SPECIAL_GROUPS.PINNED) {
                const pinned = getPinnedBooks();
                const collapsed = Boolean(localCollapsed[SPECIAL_GROUPS.PINNED]);
                listEl.innerHTML = pinned.length > 0
                    ? `<div class="wbo-mp-sec${collapsed ? ' is-collapsed' : ''}"><button type="button" class="wbo-mp-sec-head" data-pop-toggle="${SPECIAL_GROUPS.PINNED}" aria-expanded="${!collapsed}"><i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i><span class="wbo-group-name">★ 已收藏</span><span class="wbo-group-count">${pinned.length}</span></button>${collapsed ? '' : `<div class="wbo-mp-sec-body">${pinned.map((b) => renderPopRowHtml(b, selectedSet)).join('')}</div>`}</div>`
                    : '<div class="wbo-empty-hint">暂无收藏世界书，点击行右侧 ☆ 可收藏</div>';
                return;
            }
            const isIsolated = !q && activePillId !== SPECIAL_GROUPS.ALL;

            const matchingBare = !isIsolated
                ? (tokens.length > 0
                    ? bareBooks.filter((b) => tokens.every((tok) => b.searchableText.includes(tok)))
                    : bareBooks)
                : [];
            const bareHtml = matchingBare.length > 0
                ? `<div class="wbo-mp-sec wbo-mp-bare-sec"><div class="wbo-mp-sec-body">${matchingBare.map((b) => renderPopRowHtml(b, selectedSet)).join('')}</div></div>`
                : '';

            // 与主选择器同一口径：全部视图只展开前 N 组，其余只留一行分组栏。
            const popExpandLimit = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
            let popSectionIndex = 0;
            const popLimitStats = { sections: 0, expanded: 0, collapsed: 0 };
            const secHtml = sections.map((sec) => {
                if (isIsolated && sec.id !== activePillId) return '';
                const books = tokens.length > 0
                    ? sec.books.filter((b) => tokens.every((tok) => b.searchableText.includes(tok)))
                    : sec.books;
                if (books.length === 0) return '';
                const beyondPopLimit = !isIsolated && popExpandLimit > 0 && popSectionIndex >= popExpandLimit;
                popSectionIndex += 1;
                popLimitStats.sections += 1;
                const collapsed = !q && (localCollapsed[sec.id] === undefined ? beyondPopLimit : Boolean(localCollapsed[sec.id]));
                if (collapsed) popLimitStats.collapsed += 1; else popLimitStats.expanded += 1;
                const rowsHtml = collapsed
                    ? ''
                    : books.map((b) => renderPopRowHtml(b, selectedSet)).join('');

                return `
                    <div class="wbo-mp-sec${collapsed ? ' is-collapsed' : ''}">
                        <button type="button" class="wbo-mp-sec-head${q ? ' is-static' : ''}" data-pop-toggle="${escHtml(sec.id)}" aria-expanded="${!collapsed}">
                            ${q ? '<span class="wbo-mp-dot-ind">•</span>' : `<i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i>`}
                            <span class="wbo-group-name">${escHtml(sec.name)}</span>
                            <span class="wbo-group-count">${books.length}</span>
                        </button>
                        ${collapsed ? '' : `<div class="wbo-mp-sec-body">${rowsHtml}</div>`}
                    </div>
                `;
            }).filter(Boolean).join('');

            const html = `${bareHtml}${secHtml}`;
            listEl.innerHTML = html || '<div class="wbo-empty-hint">无匹配世界书</div>';
            noteDropdownLimitStats({
                raw: _latestSettings?.allGroupsExpandLimit,
                mobile: isNativeMobileSelectMode(),
                resolved: popExpandLimit,
                stats: popLimitStats,
                listEl,
            });
        disposePopoverAffordance = installListScrollAffordance(listEl) || disposePopoverAffordance;
        // 用户 2026-11-30：选了 3 组就该"只看得到约 3 组"，其余靠滚。
        // 折叠组只有一行（约 40-56px），8 行照样塞满一屏，所以这里按"分组数"直接限高。
        applyPickerListCap(listEl, { isolated: isIsolated });
        if (multiple && role !== 'global') {
            fitBookLabels(listEl);
            const rows = [...listEl.querySelectorAll('.is-multi-row')].filter((row) => row.getClientRects().length);
            const box = listEl.getBoundingClientRect();
            const heights = rows.map((row) => row.getBoundingClientRect().height);
            updateDropdownInstance('characterBinding', {
                instance: popover.dataset.wboBindingInstance, candidates: selectEl.options.length,
                rowsRendered: listEl.querySelectorAll('.is-multi-row').length,
                rowsVisible: rows.length, rowsFullyVisible: rows.filter((row) => {
                    const rect = row.getBoundingClientRect();
                    return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
                }).length, px: box.height, pxEffective: listEl.clientHeight, rowHeights: heights,
                rowHeightSpread: heights.length ? Math.max(...heights) - Math.min(...heights) : null,
                errors: [],
            });
        }
        };

        const fireSelectChange = () => {
            // A NATIVE bubbling change event is the only form every listener sees. jQuery's
            // `.trigger('change')` runs jQuery handlers only and never dispatches a DOM event, so a
            // host that tracks state with `select.addEventListener('change', …)` misses it
            // completely — SillyTavern's 移动/复制条目 dialog does exactly that: it remembers the
            // target in a closure (`selectedWorldIndex`) and then `return`s when it is still -1, so
            // the popup closes and nothing is moved. jQuery-bound handlers receive native events
            // too, so dispatching natively covers both cases without double-firing.
            for (const target of [selectEl, liveDialogSelectFor(selectEl)]) {
                if (!(target instanceof HTMLSelectElement)) continue;
                try { target.dispatchEvent(new Event('change', { bubbles: true })); } catch { /* ignore */ }
            }
            syncTriggerText();
        };

        clearBtn?.addEventListener('click', () => {
            if (multiple) {
                for (const opt of Array.from(selectEl.options)) {
                    opt.selected = false;
                }
                fireSelectChange();
                renderList();
            } else {
                selectEl.value = '';
                fireSelectChange();
                closePopover();
            }
        });

        pillsEl?.addEventListener('click', (ev) => {
            const btn = ev.target instanceof Element ? ev.target.closest('[data-pop-pill]') : null;
            if (!btn) return;
            const gid = btn.getAttribute('data-pop-pill') || SPECIAL_GROUPS.ALL;
            activePillId = (gid === activePillId && gid !== SPECIAL_GROUPS.ALL) ? SPECIAL_GROUPS.ALL : gid;
            if (panelRoot && activePillId === gid && sections.some((section) => section.id === gid)) {
                localCollapsed[gid] = false;
            }
            const keepPillLeft = pillsEl ? pillsEl.scrollLeft : _dropdownMemory.globalPillBarScrollLeft;
            _dropdownMemory.globalPillBarScrollLeft = Math.max(0, keepPillLeft);
            renderPills();
            restoreGlobalPillBarScroll(keepPillLeft);
            restoreGlobalPillBarNextFrame(keepPillLeft);
            renderList();
            if (listEl) listEl.scrollTop = 0;
        });

        // Prevent scroll-swipes from accidentally toggling or selecting a worldbook row
        let popStart = null;
        let popMoved = false;
        listEl?.addEventListener('pointerdown', (ev) => {
            popStart = { x: ev.clientX, y: ev.clientY };
            popMoved = false;
        }, { passive: true });
        listEl?.addEventListener('pointermove', (ev) => {
            if (!popStart) return;
            if (Math.hypot(ev.clientX - popStart.x, ev.clientY - popStart.y) > 8) {
                popMoved = true;
            }
        }, { passive: true });

        listEl?.addEventListener('click', (ev) => {
            if (popMoved) {
                popMoved = false;
                return;
            }
            const target = ev.target instanceof Element ? ev.target : null;
            if (!target) return;
            const pinBtn = target.closest('[data-pop-pin]');
            if (pinBtn) {
                ev.preventDefault();
                ev.stopPropagation();
                const pinWorld = pinBtn.getAttribute('data-pop-pin') || '';
                if (pinWorld) {
                    const nextPinned = toggleWorldPinFromNative(pinWorld);
                    for (const b of bareBooks) {
                        if (b.realName === pinWorld) b.isPinned = nextPinned;
                    }
                    for (const sec of sections) {
                        for (const b of sec.books) {
                            if (b.realName === pinWorld) b.isPinned = nextPinned;
                        }
                    }
                    const prevTop = listEl.scrollTop;
                    renderPills();
                    restoreGlobalPillBarNextFrame();
                    renderList();
                    listEl.scrollTop = prevTop;
                }
                return;
            }
            const toggleBtn = target.closest('[data-pop-toggle]');
            if (toggleBtn) {
                if (searchQuery.trim()) return;
                const gid = toggleBtn.getAttribute('data-pop-toggle');
                if (!gid) return;
                const willCollapse = !localCollapsed[gid];
                localCollapsed[gid] = willCollapse;
                const prevTop = listEl.scrollTop;
                renderList();
                if (willCollapse) {
                    const nextBtn = listEl.querySelector(`[data-pop-toggle="${CSS.escape(gid)}"]`);
                    if (nextBtn) scrollContentToItem(listEl, nextBtn);
                } else {
                    listEl.scrollTop = prevTop;
                }
                return;
            }
            if (multiple) {
                const pillBtn = target.closest('[data-pop-toggle-val]');
                if (!pillBtn) return;
                const val = pillBtn.getAttribute('data-pop-toggle-val') ?? '';
                const opt = Array.from(selectEl.options).find((o) => o.value === val);
                if (!opt) return;
                const nextSel = !opt.selected;
                opt.selected = nextSel;
                fireSelectChange();
                const rowEl = pillBtn.closest('.wbo-mp-row');
                rowEl?.classList.toggle('is-selected', nextSel);
                pillBtn.classList.toggle('is-on', nextSel);
                pillBtn.innerHTML = nextSel
                    ? '<i class="fa-solid fa-check"></i><span>已选</span>'
                    : '<span>添加</span>';
                if (clearBtn instanceof HTMLElement) {
                    clearBtn.hidden = getSelectedValSet().size === 0;
                }
                return;
            }
            const rowBtn = target.closest('[data-pop-val]');
            if (rowBtn) {
                const val = rowBtn.getAttribute('data-pop-val') ?? '';
                if (panelRoot) {
                    const row = rowBtn.closest('.wbo-mp-row');
                    lastSelection = {
                        value: val,
                        pillId: activePillId,
                        offset: row.getBoundingClientRect().top - listEl.getBoundingClientRect().top,
                        scrollTop: listEl.scrollTop,
                        searching: Boolean(searchQuery.trim()),
                    };
                }
                const liveSelect = liveDialogSelectFor(selectEl);
                if (liveSelect) liveSelect.value = val;
                selectEl.value = val;
                fireSelectChange();
                // Diagnostics only: a host dialog reads this value on confirm. If our write did not
                // stick (value not in the option list) the host aborts silently — record that fact,
                // together with whether the element we just wrote to is still in the document.
                _diag.lastPickerWrite = {
                    at: diagNow(),
                    applied: String((liveSelect || selectEl).value ?? '') === String(val) ? 'ok' : 'mismatch',
                    connected: selectEl.isConnected !== false,
                    live: Boolean(liveSelect),
                    native: typeof Event === 'function',
                    target: elTagClass(selectEl, 20),
                };
                closePopover();
            }
        });

        if (searchInput instanceof HTMLInputElement) {
            let composing = false;
            let searchTimer = null;
            // 关闭时清掉去抖（AGENTS §26）：否则 popover 关掉后 80ms 还会对已分离的列表跑一次 renderList。
            const armSearchTimer = () => {
                clearTimeout(searchTimer);
                searchTimer = setTimeout(() => {
                    _pendingSearchTimers.delete(searchTimer);
                    if (!listEl?.isConnected) return;
                    renderList();
                }, 80);
                _pendingSearchTimers.add(searchTimer);
            };
            searchInput.addEventListener('compositionstart', () => { composing = true; });
            searchInput.addEventListener('compositionend', () => {
                composing = false;
                clearTimeout(searchTimer);
                _pendingSearchTimers.delete(searchTimer);
                searchQuery = searchInput.value;
                renderList();
            });
            searchInput.addEventListener('input', () => {
                if (composing) return;
                searchQuery = searchInput.value;
                armSearchTimer();
            });
        }

        renderPills();
        restoreGlobalPillBarNextFrame();
        renderList();
        if (selection && listEl) {
            const selector = `[data-pop-val="${CSS.escape(selection.value)}"]`;
            let row = listEl.querySelector(selector)?.closest('.wbo-mp-row');
            if (!row && activePillId !== SPECIAL_GROUPS.ALL) {
                activePillId = SPECIAL_GROUPS.ALL;
                renderPills();
                restoreGlobalPillBarNextFrame();
                renderList();
                row = listEl.querySelector(selector)?.closest('.wbo-mp-row');
            }
            if (row) {
                if (!selection.searching && activePillId === selection.pillId) {
                    listEl.scrollTop = selection.scrollTop;
                } else {
                    restoreContentAnchor(listEl, row, selection.offset);
                }
                requestAnimationFrame(() => requestAnimationFrame(() => {
                    if (openOverlay === overlay) restoreContentAnchor(listEl, row, selection.offset);
                }));
            }
        }
    };

    trigger.addEventListener('click', (ev) => {
        if (consumeRecentDismissedTap(trigger)) {
            ev.preventDefault();
            ev.stopPropagation();
            return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        openPopover();
    });

    selectEl.insertAdjacentElement('afterend', trigger);
    mirrorNativeSelectAppearance(selectEl, trigger);
    selectEl.classList.add('wbo-mobile-select-hidden');
    selectEl.addEventListener('change', syncTriggerText);
    groupedSelectControls.set(selectEl, { syncTriggerText, closePopover, trigger });
    syncTriggerText();
}

/**
 * Enhance a desktop Select2 multi-select (`extrasSelect` inside `.character_world` `<dialog>`)
 * with `<optgroup>` grouping, collapsible sticky headers, and an in-dropdown group pill bar —
 * WITHOUT ever calling `select2('destroy')` so `dropdownParent: popupDialog` stays 100% intact!
 * @param {HTMLSelectElement} extrasSelect
 * @param {string | null} currentAvatar
 */
let _editorNativeOpenHandler = null;
/** @type {((ev: any) => void) | null} */
let _editorSelect2OpeningHandler = null;
/** @type {((ev: any) => void) | null} */
let _editorSelect2OpenHandler = null;
/** @type {((ev: any) => void) | null} */
let _editorSelect2CloseHandler = null;
/** R11: snapshot the still-visible dropdown before Select2 hides it. */
let _editorSelect2ClosingHandler = null;
/** @type {MutationObserver | null} */
let _openDropdownResultsObserver = null;
/** @type {(() => void) | null} */
let _openDropdownCleanup = null;
/** @type {((ev: Event) => void) | null} */
let _docDrawerGuardMouseDown = null;
/** @type {((ev: Event) => void) | null} */
let _docDrawerGuardClick = null;
/** @type {((ev: Event) => void) | null} */
let _docDrawerGuardHtmlClick = null;
/** @type {MutationObserver | null} */
let _worldDrawerCloseObserver = null;
/** @type {((ev: MouseEvent) => void) | null} */
let _docWorldJumpPreAttach = null;
let _lastWorldSelectMouseDownAt = 0;

/**
 * Persistent in-session memory for `#world_editor_select` dropdown (both native Select2
 * and custom dropdown popovers) so reopening restores the exact group tab, horizontal
 * pill scroll offset, and per-group vertical option scroll position instead of jumping!
 */
const _dropdownMemory = {
    activePillGroupId: SPECIAL_GROUPS.ALL,
    /** The global dropdown keeps its own choice (module-level, survives container rebuilds). */
    globalPillGroupId: null,
    globalPillMemorySet: false,
    /** Editor selector (mobile picker + desktop Select2/enhanced): independent pill row memory. */
    pillBarScrollLeft: 0,
    /** Global selector (native global dropdown + mobile global pop): never shared with editor. */
    globalPillBarScrollLeft: 0,
    /** Per-clone global dropdown bar scroll positions (v2.35.233); keyed by instance id. */
    globalPillBarScrollByInstance: {},
    /**
     * Groups the user folded by hand in this session, **per view** (v2.35.233). Provenance only:
     * the saved store still decides the fold. It tells the "enter a pill" rule to respect a manual
     * fold in that view instead of force-expanding it again.
     * @type {Set<string>}
     */
    manualFoldAll: new Set(),
    /** @type {Set<string>} */
    manualFoldSingle: new Set(),
    pillsExpanded: false,
    /** @type {Record<string, number>} */
    scrollTopByGroup: {},
    editorAnchor: null,
};

/**
 * Persist the pill the user picked, independently of which click handler ran.
 * @param {'global' | 'editor'} role
 * @param {string} gid
 */
function rememberDropdownPill(role, gid) {
    if (!gid) return;
    if (role === 'global') {
        _dropdownMemory.globalPillGroupId = gid;
        _dropdownMemory.globalPillMemorySet = true;
    } else {
        _dropdownMemory.activePillGroupId = gid;
    }
    pushDiagTrace(`enh-pill:remember=${gid},role=${role}`);
}

function rememberEditorListAnchor(name, row, host, groupId) {
    if (!name || !row || !host.clientHeight) return;
    const rowRect = row.getBoundingClientRect();
    if (!rowRect.height) return;
    const scrollHost = findScrollableListEl(row.parentElement, host);
    _dropdownMemory.editorAnchor = {
        name,
        groupId,
        outerTop: host.scrollTop,
        offset: rowRect.top - scrollHost.getBoundingClientRect().top,
    };
}

function restoreEditorListPosition(host, groupId, findRow) {
    if (!host.isConnected || !host.clientHeight) return;
    const anchor = _dropdownMemory.editorAnchor;
    if (anchor?.groupId === groupId && anchor.name === getCurrentEditorWorldName()) {
        const row = findRow(anchor.name);
        if (row?.getBoundingClientRect().height) {
            const scrollHost = findScrollableListEl(row.parentElement, host);
            if (scrollHost !== host) host.scrollTop = anchor.outerTop;
            scrollHost.scrollTop += row.getBoundingClientRect().top - scrollHost.getBoundingClientRect().top - anchor.offset;
            return;
        }
    }
    const savedTop = _dropdownMemory.scrollTopByGroup[groupId];
    if (typeof savedTop === 'number') host.scrollTop = savedTop;
}

/**
 * Locate the actual vertically scrollable container starting at `startEl` up to `boundaryEl`.
 * Handles both Select2 (`ul.select2-results__options` or `.select2-results`) and
 * custom popovers where either the options list or a wrapper scrolls.
 * @param {HTMLElement} startEl
 * @param {HTMLElement} boundaryEl
 * @returns {HTMLElement}
 */
function findScrollableListEl(startEl, boundaryEl) {
    let cur = startEl;
    while (cur && cur instanceof HTMLElement) {
        const cs = globalThis.getComputedStyle(cur);
        const oy = cs?.overflowY || '';
        const isScrollableStyle = oy === 'auto' || oy === 'scroll' || oy === 'overlay';
        if (isScrollableStyle && cur.scrollHeight > cur.clientHeight + 2) {
            return cur;
        }
        if (cur === boundaryEl) break;
        cur = cur.parentElement;
    }
    cur = startEl;
    while (cur && cur instanceof HTMLElement) {
        const cs = globalThis.getComputedStyle(cur);
        const oy = cs?.overflowY || '';
        if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
            return cur;
        }
        if (cur === boundaryEl) break;
        cur = cur.parentElement;
    }
    return startEl;
}

/**
 * Build the split in-dropdown group filter bar:
 * `[全部] | [scrollable group pills...]` so scrolled pills clip cleanly at the divider
 * and NEVER slide underneath the pinned `全部` button!
 * @param {Array<{ id: string, label: string }>} groupItems
 * @param {string} activePillGroupId
 * @param {string} [extraClass='']
 * @returns {{ barEl: HTMLDivElement, scrollEl: HTMLDivElement }}
 */
function createDropdownFilterBar(groupItems, activePillGroupId, extraClass = '', { remember = true, expanded = false, namesOnly = false } = {}) {
    const barEl = document.createElement('div');
    barEl.className = `wbo-dd-filter-bar${extraClass ? ` ${extraClass}` : ''}`;
    // Mobile/iOS: tapping a pill blurs the search box, and the host closes the popover on that
    // blur — the panel vanished right as the user picked a group. Keep the focus where it is.
    barEl.addEventListener('pointerdown', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target?.closest('.wbo-dd-pill')) return;
        event.preventDefault();
    }, true);
    barEl.addEventListener('mousedown', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target?.closest('.wbo-dd-pill')) return;
        event.preventDefault();
    }, true);

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `wbo-dd-pill is-pinned-all${activePillGroupId === SPECIAL_GROUPS.ALL ? ' is-active' : ''}`;
    allBtn.setAttribute('data-wbo-pill', SPECIAL_GROUPS.ALL);
    allBtn.setAttribute('aria-pressed', String(activePillGroupId === SPECIAL_GROUPS.ALL));
    allBtn.textContent = '全部';

    const divider = document.createElement('span');
    divider.className = 'wbo-dd-divider';
    divider.setAttribute('aria-hidden', 'true');

    const scrollEl = document.createElement('div');
    scrollEl.className = 'wbo-dd-pill-scroll';
    if (namesOnly) groupItems = groupItems.map((pill) => ({ ...pill, label: pill.label.replace(/\s+\d+$/u, '').replace(/^★\s*/u, '') }));
    scrollEl.innerHTML = groupItems.filter((pill) => pill.id !== SPECIAL_GROUPS.ALL)
        .map((p) => `<button type="button" class="wbo-dd-pill${p.id === activePillGroupId ? ' is-active' : ''}" aria-pressed="${p.id === activePillGroupId}" data-wbo-pill="${escHtml(p.id)}">${escHtml(p.label)}</button>`)
        .join('');

    scrollEl.addEventListener('wheel', (ev) => {
        if (!barEl.classList.contains('is-expanded') && Math.abs(ev.deltaY) > Math.abs(ev.deltaX) && scrollEl.scrollWidth > scrollEl.clientWidth) {
            ev.preventDefault();
            scrollEl.scrollLeft += ev.deltaY;
        }
    }, { passive: false });

    const expandBtn = document.createElement('button');
    expandBtn.type = 'button';
    expandBtn.className = 'wbo-dd-expand-btn wbo-pill-expand-btn';
    expandBtn.hidden = true;
    expandBtn.innerHTML = '<i class="wbo-toolbar-chevron" aria-hidden="true"></i>';
    barEl.append(allBtn, divider, scrollEl, expandBtn);
    const sync = bindDropdownPillsExpansion(scrollEl, expandBtn, { expandedEl: barEl, remember, expanded, persistExpanded: namesOnly });
    return { barEl, scrollEl, dispose: sync.dispose };
}

/**
 * 胶囊展开按钮的**每实例**调度状态（AGENTS §26）。
 *
 * 以前是 `window.__wboPillsScheduleSync` / `window.__wboPillsGuardUntil` 两个全局：
 * 编辑器选择器与全局选择器各绑一份，后绑的会覆盖先绑的 —— 在一个里点展开，
 * 另一个的 rAF 会被 400ms 守卫拦掉，表现为"点了没反应"或"图标不跟着变"。
 * 现在每个 `bindDropdownPillsExpansion()` 各持一份，`window` 上不再留任何 `__wbo*`。
 * @returns {{ guardUntil: () => number, setGuard: (ms: number) => void, schedule: (run: () => void) => void, dispose: () => void }}
 */
function createPillsSyncState() {
    let guard = 0;
    let pending = false;
    let rafId = 0;
    return {
        guardUntil: () => guard,
        setGuard(ms) { guard = Date.now() + Math.max(0, Number(ms) || 0); },
        schedule(run) {
            if (pending) return;
            pending = true;
            const fire = () => { pending = false; rafId = 0; run(); };
            if (typeof globalThis.requestAnimationFrame === 'function') rafId = globalThis.requestAnimationFrame(fire);
            else rafId = setTimeout(fire, 16);
        },
        dispose() {
            pending = false;
            if (!rafId) return;
            try {
                if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(rafId);
                else clearTimeout(rafId);
            } catch { /* ignore */ }
            rafId = 0;
        },
    };
}

function recordDropdownToolbarFrame(bar, phase) {
    if (!bar?.isConnected) return;
    const root = bar.closest('.select2-dropdown, [data-wbo-popover-role], [class*="-wi-global-selector-dropdown"], [data-wbo-editor-picker]');
    if (!root) return;
    const role = root.hasAttribute('data-wbo-editor-picker') ? 'editor'
        : root.dataset.wboPopoverRole ? (root.dataset.wboPopoverRole === 'editor' ? 'enhancedEditor' : 'enhancedGlobal')
            : root.dataset.wboInstanceRole || (bar.classList.contains('wbo-foreign-dd-bar') ? 'foreignGlobal' : null);
    if (!role) return;
    const toolbar = readDropdownToolbar(bar, { includeList: false });
    const frames = [...(bar._wboToolbarFrames || []), { at: Date.now(), phase, ...toolbar }].slice(-4);
    bar._wboToolbarFrames = frames;
    updateDropdownInstance(role, { instanceId: ensureDropdownInstanceId(root), toolbar, toolbarFrames: frames });
    const list = root.querySelector('.select2-results__options, .wbo-foreign-options, .gr-options, .gr-options-container');
    if (list) captureOpenVisualSnapshot(role, { root, bar, list });
}

function bindDropdownPillsExpansion(pills, button, { expandedEl = pills, remember = false, sticky = false, expanded = false, persistExpanded = false, scrollRail = pills } = {}) {
    if (!pills || !button) return () => {};
    let preferExpanded = expanded || Boolean(remember && _dropdownMemory.pillsExpanded);
    button.hidden = true;
    let syncRescheduled = false;
    // 展开态是"我们让 DOM 变宽"的量，必须在单行态下测量；但测量本身会写 class + inline style
    // （读 scrollWidth 前必须先把按钮移出流）→ 每帧两次强制布局。所以：
    // 同一个"签名"（子节点数 + 宽度）只测一次，值没变就什么都不写（AGENTS §17 / 卡顿 H2）。
    let lastMeasureSig = '';
    let lastMeasuredOverflow = false;
    const measureOverflow = () => {
        const sig = `${pills.children.length}|${pills.clientWidth}|${expandedEl.clientWidth}`;
        if (sig === lastMeasureSig) return lastMeasuredOverflow;
        const all = expandedEl.matches('.wbo-dd-filter-bar') && expandedEl.querySelector('.is-pinned-all');
        if (all) expandedEl.style.setProperty('--wbo-all-pill-reserve', `${all.offsetWidth + 12}px`);
        const wasExpanded = expandedEl.classList.contains('is-expanded');
        if (wasExpanded) expandedEl.classList.remove('is-expanded');
        button.style.position = 'absolute';
        const overflows = pills.scrollWidth > pills.clientWidth;
        button.style.removeProperty('position');
        if (wasExpanded) expandedEl.classList.add('is-expanded');
        lastMeasureSig = sig;
        lastMeasuredOverflow = overflows;
        return overflows;
    };
    // 每个胶囊轨一份**本实例**的调度/守卫状态（AGENTS §26）：
    // 以前写在 `window.__wboPillsScheduleSync` / `window.__wboPillsGuardUntil` 上，
    // 两个选择器（编辑器 / 全局）同时开时后绑的会覆盖先绑的 —— A 的 rAF 会被 B 的 400ms 守卫拦掉。
    const pillsState = createPillsSyncState();
    const sync = () => {
        if (!pills.isConnected || !pills.clientWidth) return;
        const { scrollLeft, scrollTop } = pills;
        // 语义保持原样（由是否溢出推导），但加一层**时间守卫**：
        // 用户点击展开后 400ms 内，忽略由布局变化触发的 sync，
        // 否则"展开 → 不溢出 → 判成收起 → 又溢出 → 再展开"会无限闪动（用户 2026-11-30）。
        if (pillsState.guardUntil() > Date.now()) {
            // 守卫期内不翻转状态，但**排一次补算**，保证布局稳定后仍能得到正确结果。
            const remain = pillsState.guardUntil() - Date.now();
            if (!syncRescheduled) { syncRescheduled = true; setTimeout(() => { syncRescheduled = false; sync(); }, remain + 30); }
            return;
        }
        // sticky 轨道（手机普通下拉 / 全局 pop）：展开态与按钮显隐都不依赖 overflows，
        // 这条测量只会摘 class、临时改按钮 position 再读 scrollWidth，强制整表重排。
        // 非 sticky 的入口（桌面选择器）仍照原样测量。
        const overflows = sticky ? true : measureOverflow();
        const expanded = (sticky || persistExpanded || overflows) && preferExpanded;
        // 展开后 scrollWidth 不再溢出 → overflows 为 false，此时按钮必须保留，否则无法收起。
        // 内容不需要展开时按钮才隐藏；只要还有可展开内容就一直保留（否则无法收起）。
        const nextHidden = sticky
            ? (scrollRail === pills ? pills.children.length <= 1 : scrollRail.childElementCount === 0)
            : (!overflows && !expanded);
        const nextTitle = expanded ? '收起为单行' : '展开查看所有分组';
        const nextAria = String(expanded);
        // 幂等：值没变就一个属性都不碰（写属性 = 失效样式 = 触发 RO 回调）。
        if (button.hidden !== nextHidden) button.hidden = nextHidden;
        if (button.title !== nextTitle) button.title = nextTitle;
        if (button.getAttribute('aria-expanded') !== nextAria) button.setAttribute('aria-expanded', nextAria);
        const iconClass = expanded ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down';
        const icon = button.querySelector('i');
        if (icon && icon.className !== iconClass) icon.className = iconClass;
        if (expandedEl.classList.contains('is-expanded') !== expanded) {
            expandedEl.classList.toggle('is-expanded', expanded);
        }
        // 运行期不再移动 DOM、也不再切 rail 的类：那会造成 ResizeObserver 自激（展开按钮无限闪动）。
        if (expanded && pills.scrollTop !== scrollTop) pills.scrollTop = scrollTop;
        else if (!expanded && pills.scrollLeft !== scrollLeft) pills.scrollLeft = scrollLeft;
    };
    button.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
    });
    button.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (button.hidden) return;
        const bar = expandedEl.matches('.wbo-dd-filter-bar') ? expandedEl : button.closest('.wbo-pills-rail');
        recordDropdownToolbarFrame(bar, 'before-toggle');
        // 立刻切换视觉状态（class + 图标 + aria），不要等 sync：
        // 之前要等 400ms 守卫结束图标才变，手感上就是"点了半天才反应"（用户 2026-11-30）。
        preferExpanded = !expandedEl.classList.contains('is-expanded');
        if (remember) _dropdownMemory.pillsExpanded = preferExpanded;
        expandedEl.classList.toggle('is-expanded', preferExpanded);
        try {
            button.closest('.wbo-pills-rail')?.classList.toggle('is-expanded', preferExpanded);
        } catch { /* ignore */ }
        button.setAttribute('aria-expanded', String(preferExpanded));
        button.title = preferExpanded ? '收起为单行' : '展开查看所有分组';
        const iconNow = button.querySelector('i');
        if (iconNow) iconNow.className = preferExpanded ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down';
        button.closest('[data-wbo-editor-picker]')?._wboRefreshToolbarSurface?.();
        recordDropdownToolbarFrame(bar, 'after-toggle');
        pillsState.setGuard(400);
        pillsState.schedule(sync);
    });
    if (typeof globalThis.ResizeObserver === 'function') {
        // RO/MO 一律走同一个 rAF 合并入口（卡顿 H2）：RO 回调里直接调 sync 会在 RO 帧里
        // 写 class/inline style → 触发自己 → 真机上就是 `ResizeObserver loop …` 那条报错。
        const pillsObserver = new MutationObserver(() => pillsState.schedule(sync));
        const sizeObserver = new globalThis.ResizeObserver(() => {
            if (pills.isConnected) pillsState.schedule(sync);
            else {
                sizeObserver.disconnect();
                pillsObserver.disconnect();
            }
        });
        pillsObserver.observe(pills, { childList: true, subtree: true, characterData: true });
        sizeObserver.observe(pills);
        // 显式回收（AGENTS §21）：只靠 RO 回调里"发现节点没了"来断，实测会在每次开合留下 1 个 MO。
        sync.dispose = () => {
            try { pillsObserver.disconnect(); } catch { /* ignore */ }
            try { sizeObserver.disconnect(); } catch { /* ignore */ }
            pillsState.dispose();
        };
    } else {
        pillsState.schedule(sync);
    }
    return sync;
}

/**
 * Clean up any temporary interactive controls attached to an open `#world_editor_select`
 * Select2 dropdown (zero DOM left behind once closed!).
 */
function cleanupOpenEditorDropdown() {
    if (_openDropdownResultsObserver) {
        _openDropdownResultsObserver.disconnect();
        _openDropdownResultsObserver = null;
    }
    if (_openDropdownCleanup) {
        try { _openDropdownCleanup(); } catch { /* ignore */ }
        _openDropdownCleanup = null;
    }
    document.querySelectorAll('.wbo-dd-filter-bar').forEach((el) => el.remove());
}

/**
 * Enhance the currently open `#world_editor_select` Select2 dropdown with:
 * 1. Clickable collapsible/expandable group headers (with instant chevron toggle,
 *    auto-expanding whenever the user types a search query).
 * 2. A sleek 1-line in-dropdown group filter pill strip (when 2+ groups exist)
 *    so users can switch or isolate groups right inside the dropdown without
 *    ever leaving it!
 */
function enhanceOpenEditorDropdown() {
    pushDiagAction('open-editor-dropdown');
    _diag.lastRenderPath = 'select2-editor';
    // Re-check on every open: a script disabled mid-session must not keep overriding our styles.
    cleanupStaleEnhancedArtifacts();
    cleanupOpenEditorDropdown();
    const $ = globalThis.jQuery;
    const selectEl = document.getElementById('world_editor_select');
    if (!$ || !selectEl || !_latestSettings) return;

    const inst = $(selectEl).data('select2');
    const dropdownEl = resolveDropdownNode(inst?.$dropdown?.[0]);
    if (!(dropdownEl instanceof HTMLElement)) return;
    dropdownEl.dataset.wboInstanceRole = 'editor';
    ensureDropdownInstanceId(dropdownEl);
    bindDrawerSafeBubbleGuard(dropdownEl);

    const resultsList = dropdownEl.querySelector('.select2-results__options');
    if (!(resultsList instanceof HTMLElement)) return;
    const releaseSurface = ensureDropdownSurface(dropdownEl, resultsList, () => {
        syncWorldbookPickerFont(dropdownEl, selectEl);
        updateDropdownInstance('editor', { background: readDropdownBackground(dropdownEl, resultsList, getPowerUserSettings()?.theme) });
    }, { fontSource: selectEl });
    dropdownEl._wboRefreshSurface = releaseSurface.refresh;
    _dropdownHostSeq += 1;
    resultsList._wboHostSeq = _dropdownHostSeq;
    resultsList._wboOpenPxHistory = [];
    resultsList._wboRowHCache = 0;
    _diag.dropdownLimit = _diag.dropdownLimit || { mobile: false, raw: _latestSettings?.allGroupsExpandLimit ?? '(默认)', resolved: allGroupsExpandLimit(_latestSettings, { mobile: false, tablet: false }), N: allGroupsExpandLimit(_latestSettings, { mobile: false, tablet: false }), sections: 0, expanded: 0, collapsed: 0, target: 0, actual: resultsList.clientHeight, rowsVisible: 0, blankRows: 0, listH: resultsList.clientHeight, scrollH: resultsList.scrollHeight, cap: _diag.dropdownLimitCap || { mobile: false, px: 0, pxEffective: 0, rowsVisible: 0, blankRows: 0 }, heightTrail: Array.isArray(_diag.heightTrail) ? _diag.heightTrail.slice(-6) : [], at: Date.now() };
    _diag.rowGeometry = { ...(_diag.rowGeometry || {}), desktop: desktopGeometrySafe(collectRowGeometry().desktop) };

    const getDropdownOptionWorldName = (li) => {
        const s2Item = li.querySelector('.wbo-s2-item');
        const fromAttr = s2Item?.getAttribute('data-wbo-world') || li.querySelector('.wbo-s2-pin-btn')?.getAttribute('data-pin-world');
        if (fromAttr) return fromAttr;
        // Host-rendered rows: Select2 keeps the source option/data on the row itself.
        const $jq = globalThis.jQuery;
        const data = $jq ? $jq(li).data?.('data') : null;
        const option = data?.element instanceof HTMLOptionElement ? data.element : null;
        const fromOption = (option?.dataset?.wboRealName || option?.textContent || '').trim();
        if (fromOption) return fromOption;
        const fromData = String(data?.text ?? '').trim();
        if (fromData) return fromData;
        const raw = (li.textContent || '').trim();
        return matchKnownWorldName(raw) || raw;
    };

    const readEditorPins = () => {
        const pinned = new Set(_latestSettings.pinnedBooks || []);
        return [...new Set([...selectEl.options]
            .map((opt) => (opt.dataset.wboRealName || opt.textContent || '').trim())
            .filter((name) => pinned.has(name)))];
    };
    const initialPinnedCount = readEditorPins().length;
    let showFavorites = initialPinnedCount > 0;

    // Build ordered group descriptors directly from the live `<optgroup>` elements
    const groups = Array.from(selectEl.querySelectorAll('optgroup[data-wbo-group]')).map((og) => {
        const id = og.getAttribute('data-wbo-group') || '';
        const fullLabel = og.label || '';
        const shortName = fullLabel.replace(/\s*\(\d+\)\s*$/, '').trim() || fullLabel;
        return { id, fullLabel, shortName, count: og.querySelectorAll('option').length };
    });

    // Three or more mounted globals get their own foldable block, right below the pinned row.
    const editorGlobalNames = [...getActiveGlobalWorldSet()].filter((name) => _latestClassification?.byName?.has(name));
    const editorGlobalNameSet = new Set(editorGlobalNames);
    // The Select2 path keeps its ≥3 rule on purpose: with fewer globals it never creates the pill,
    // so there is nothing whose selection could be forgotten.
    const hasEditorGlobalBlock = editorGlobalNames.length >= 3;
    if (hasEditorGlobalBlock) {
        const entry = {
            id: EDITOR_GLOBALS_GROUP_ID,
            fullLabel: '全局世界书',
            shortName: '全局',
            count: editorGlobalNames.length,
        };
        const charIdx = groups.findIndex((group) => group.id === SPECIAL_GROUPS.CHARACTER);
        groups.splice(charIdx >= 0 ? charIdx : 0, 0, entry);
    }

    const groupByLabel = new Map(groups.map((g) => [g.fullLabel, g]));
    const validGroupIds = new Set(groups.map((g) => g.id));
    if (initialPinnedCount > 0 || _dropdownMemory.activePillGroupId === SPECIAL_GROUPS.PINNED) {
        validGroupIds.add(SPECIAL_GROUPS.PINNED);
    }
    if (!_latestSettings.dropdownCollapsed || typeof _latestSettings.dropdownCollapsed !== 'object') {
        _latestSettings.dropdownCollapsed = {};
    }

    // 246 M5: persist the editor pill by group existence in classification, never by whether
    // the current optgroup happens to contain it. A group can disappear from the current select
    // while it still exists in settings/classification.
    const sectionIds = new Set([
        ...((_latestClassification?.orderedSections || []).map((section) => section.id)),
        ...((_latestClassification?.customGroups || []).map((group) => group.id)),
        SPECIAL_GROUPS.PINNED,
        SPECIAL_GROUPS.CHARACTER,
        EDITOR_GLOBALS_GROUP_ID,
    ]);
    const savedPill = typeof _latestSettings.editorPillGroupId === 'string'
        ? _latestSettings.editorPillGroupId
        : _dropdownMemory.activePillGroupId;
    const fromSettings = typeof _latestSettings.editorPillGroupId === 'string';
    let editorPillWhy = 'memory';
    let activePillGroupId;
    if (savedPill === SPECIAL_GROUPS.ALL || !savedPill) {
        activePillGroupId = SPECIAL_GROUPS.ALL;
        editorPillWhy = 'all';
    } else if (sectionIds.has(savedPill)) {
        activePillGroupId = savedPill;
        editorPillWhy = fromSettings ? 'settings' : 'memory';
    } else {
        activePillGroupId = SPECIAL_GROUPS.ALL;
        editorPillWhy = 'group-missing';
    }
    if (_latestSettings.editorPillGroupId !== activePillGroupId) {
        _latestSettings.editorPillGroupId = activePillGroupId;
        try { saveSettings(); } catch { /* ignore */ }
    }
    _dropdownMemory.activePillGroupId = activePillGroupId;
    if (activePillGroupId !== SPECIAL_GROUPS.ALL) {
        setDropdownGroupCollapsed(activePillGroupId, false, { isolated: true });
    }
    _diag.editorPill = {
        saved: savedPill || SPECIAL_GROUPS.ALL,
        fromSettings,
        chosen: activePillGroupId,
        why: editorPillWhy,
        optgroups: dropdownEl.querySelectorAll('optgroup').length,
        sections: _latestClassification?.orderedSections?.length || 0,
    };

    let isRestoringScroll = true;
    const searchInput = dropdownEl.querySelector('.select2-search__field');

    const isSearching = () =>
        searchInput instanceof HTMLInputElement && searchInput.value.trim().length > 0;

    /**
     * Build a mirror block (globals / favorites): mirrors select the real option when pressed.
     * The real row of every book that a block lists is parked with `wbo-dd-dupe-hidden`, so a
     * book is never visible twice (U1: 分组块 + 裸行 + 已收藏三遍重复).
     * @param {string} gid
     * @param {string} label
     * @param {string[]} names
     * @param {{ emptyText?: string, note?: string }} opts
     */
    const buildEditorMirrorBlock = (gid, label, names, opts = {}) => {
        const { emptyText = '', note = '' } = opts;
        const existing = resultsList.querySelector(`li[data-wbo-dd-group="${gid}"]`);
        if (names.length === 0 && !emptyText) {
            if (existing) {
                existing.remove();
                return true;
            }
            return false;
        }
        const sig = JSON.stringify([names, note, emptyText]);
        if (existing
            && existing.getAttribute('data-wbo-mirror-sig') === sig
            && existing.querySelectorAll('li.wbo-dd-global-mirror').length === names.length) {
            return false;
        }
        existing?.remove();
        const allRows = [...resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)')]
            .filter((row) => !row.closest(`li[data-wbo-dd-group="${gid}"]`));
        const mirrors = [];
        for (const name of names) {
            const source = allRows.find((row) => getDropdownOptionWorldName(row) === name);
            if (!source) continue;
            const clone = source.cloneNode(true);
            clone.classList.add('wbo-dd-global-mirror');
            clone.setAttribute('data-wbo-mirror-of', name);
            clone.classList.remove('wbo-dd-current-char', 'wbo-dd-pin-hidden');
            // Mirrors are pure pickers: drop the star button and every dynamic badge so the row
            // never duplicates 当前编辑 / 已全局 markers.
            clone.querySelectorAll('[data-wbo-editing-badge]').forEach((el) => el.remove());
            mirrors.push(clone);
        }
        if (!mirrors.length && !emptyText) return false;
        const groupLi = document.createElement('li');
        groupLi.className = 'select2-results__option select2-results__option--group';
        groupLi.setAttribute('data-wbo-dd-group', gid);
        groupLi.setAttribute('data-wbo-mirror-sig', sig);
        groupLi.setAttribute('aria-label', label);
        const head = document.createElement('span');
        head.className = 'select2-results__group';
        head.textContent = `${label} (${mirrors.length})`;
        head.dataset.wboGroupCount = String(mirrors.length);
        if (note) {
            const noteEl = document.createElement('span');
            noteEl.className = 'wbo-dd-group-note';
            noteEl.textContent = note;
            head.appendChild(noteEl);
        }
        const nested = document.createElement('ul');
        nested.className = 'select2-results__options select2-results__options--nested';
        for (const mirror of mirrors) nested.appendChild(mirror);
        if (!mirrors.length) {
            const empty = document.createElement('li');
            empty.className = 'wbo-dd-empty';
            empty.textContent = emptyText;
            nested.append(empty);
        }
        groupLi.append(head, nested);
        resultsList.prepend(groupLi);
        return true;
    };

    const layoutEditorGlobalBlock = (pinnedNames) => {
        // While searching, hits are regrouped; mirror blocks would only duplicate them.
        if (searchInput instanceof HTMLInputElement && searchInput.value.trim()) {
            resultsList.querySelectorAll(`li[data-wbo-dd-group="${EDITOR_GLOBALS_GROUP_ID}"], li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"]`).forEach((el) => el.remove());
            return false;
        }
        let rebuilt = buildEditorMirrorBlock(EDITOR_GLOBALS_GROUP_ID, '全局世界书', hasEditorGlobalBlock ? editorGlobalNames : []);
        // Favorites only get their own block in the "all" view; the pill itself already filters.
        if (activePillGroupId === SPECIAL_GROUPS.ALL && showFavorites) {
            // A book that is both favorited and mounted belongs to the global area only, so it
            // never shows up twice. The note points to the books shown under globals.
            const favoriteNames = pinnedNames.filter((name) => !editorGlobalNameSet.has(name));
            const mountedPinnedCount = pinnedNames.length - favoriteNames.length;
            let note = '';
            if (mountedPinnedCount > 0) {
                note = hasEditorGlobalBlock
                    ? `${mountedPinnedCount} 本已全局，位于全局分组`
                    : `${mountedPinnedCount} 本已全局，显示在上方`;
            }
            const emptyText = !pinnedNames.length ? '暂无收藏世界书'
                : hasEditorGlobalBlock ? '暂无其他收藏世界书' : '';
            rebuilt = buildEditorMirrorBlock(SPECIAL_GROUPS.PINNED, '已收藏', favoriteNames, {
                emptyText,
                note,
            }) || rebuilt;
        } else {
            resultsList.querySelector(`li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"]`)?.remove();
        }
        // Same order as the global drawer: 全局世界书 first, 已收藏 right below it.
        if (orderEditorBlocks()) rebuilt = true;
        return rebuilt;
    };

    /**
     * Keep 全局世界书 above 已收藏 no matter which block was rebuilt last.
     * @returns {boolean} true when the DOM order had to change
     */
    const orderEditorBlocks = () => {
        const globalsBlock = resultsList.querySelector(`li[data-wbo-dd-group="${EDITOR_GLOBALS_GROUP_ID}"]`);
        const pinnedBlock = resultsList.querySelector(`li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"]`);
        if (!globalsBlock || !pinnedBlock) return false;
        const alreadyOrdered = Boolean(pinnedBlock.compareDocumentPosition(globalsBlock) & Node.DOCUMENT_POSITION_PRECEDING);
        if (alreadyOrdered) return false;
        globalsBlock.after(pinnedBlock);
        return true;
    };

    /**
     * Hide the real row of every book the "全局世界书" block already lists, so a mounted global
     * is visible exactly once (U1). Below the block threshold the globals stay as untitled top
     * rows instead — that is the "当前角色"-style display the user asked for.
     * @param {HTMLElement | null} currentRow
     */
    const syncEditorDupeRows = (currentRow) => {
        resultsList.querySelectorAll('li.wbo-dd-dupe-hidden').forEach((row) => row.classList.remove('wbo-dd-dupe-hidden'));
        if (isSearching() || !hasEditorGlobalBlock) return;
        const wanted = new Set(editorGlobalNames);
        if (wanted.size === 0) return;
        const currentName = currentRow ? getDropdownOptionWorldName(currentRow) : '';
        resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')
            .forEach((row) => {
                if (!(row instanceof HTMLElement)) return;
                const name = getDropdownOptionWorldName(row);
                if (!wanted.has(name)) return;
                const isMirror = row.classList.contains('wbo-dd-global-mirror');
                // The chat character's own book keeps its untitled top row; its block copy is
                // the one that steps aside instead.
                if (!isMirror && row === currentRow) return;
                if (isMirror && name !== currentName) return;
                row.classList.add('wbo-dd-dupe-hidden');
            });
    };

    /**
     * A favorited book also stays in its own group (v2.35.24); inside that group it now sits
     * on top so the favorite shortcut and the real list agree (user request 2026-11-28).
     * @param {boolean} searching
     */
    const hoistPinnedRowsInsideGroups = (searching) => {
        if (searching) return;
        resultsList.querySelectorAll(':scope > li.select2-results__option--group').forEach((groupLi) => {
            if (!(groupLi instanceof HTMLElement)) return;
            const gid = groupLi.getAttribute('data-wbo-dd-group');
            if (gid === EDITOR_GLOBALS_GROUP_ID || gid === SPECIAL_GROUPS.PINNED || gid === SEARCH_MATCHES_GROUP_ID) return;
            const nested = groupLi.querySelector(':scope > ul.select2-results__options--nested');
            if (!(nested instanceof HTMLElement)) return;
            const rows = [...nested.children].filter((row) => row.classList.contains('select2-results__option'));
            if (rows.length < 2) return;
            const isPinnedRow = (row) => Boolean(_latestClassification?.byName?.get(getDropdownOptionWorldName(row))?.isPinned);
            const pinnedRows = rows.filter((row) => isPinnedRow(row));
            if (pinnedRows.length === 0) return;
            const ordered = [...pinnedRows, ...rows.filter((row) => !isPinnedRow(row))];
            // Only re-append when the order is actually wrong, so repeated decorate passes settle.
            if (ordered.every((row, index) => row === rows[index])) return;
            ordered.forEach((row) => nested.appendChild(row));
        });
    };

    /**
     * Keep the 已全局 marker in sync with the live mount state. Select2 only renders a row once,
     * so a book mounted while the dropdown is open (or a row rendered before the refresh) would
     * otherwise lose its badge — the user asked for the badge on the 1-2 global bare rows too.
     */
    const syncGlobalBadges = () => {
        const mounted = getActiveGlobalWorldSet();
        resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')
            .forEach((row) => {
                if (!(row instanceof HTMLElement)) return;
                const right = row.querySelector('.wbo-s2-right');
                if (!(right instanceof HTMLElement)) return;
                const badge = right.querySelector('[data-wbo-global-badge]');
                const wanted = mounted.has(getDropdownOptionWorldName(row));
                if (wanted && !badge) {
                    const el = document.createElement('span');
                    el.className = 'wbo-s2-badge is-global';
                    el.setAttribute('data-wbo-ui', '1');
                    el.setAttribute('data-wbo-global-badge', '1');
                    el.textContent = '已全局';
                    // B1: anchor it immediately left of the star (or the row's last control).
                    const pin = right.querySelector('.wbo-s2-pin-btn');
                    if (pin) pin.before(el); else right.append(el);
                } else if (!wanted && badge) {
                    badge.remove();
                }
            });
    };

    /**
     * Below the globals-block threshold the mounted globals are untitled top rows; they must sit
     * right under the current character row and above the favorites block (user request
     * 2026-11-28: 两本全局裸显示在「已收藏」上方).
     * @param {HTMLElement | null} currentRow
     */
    const hoistBareGlobalsAboveFavorites = (currentRow) => {
        if (isSearching() || hasEditorGlobalBlock) return;
        const pinnedBlock = resultsList.querySelector(`li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"]`);
        if (!pinnedBlock) return;
        const rows = [...resultsList.querySelectorAll(':scope > li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')]
            .filter((row) => row !== currentRow && editorGlobalNameSet.has(getDropdownOptionWorldName(row)));
        for (const row of rows) {
            if (row.nextElementSibling === pinnedBlock) continue;
            resultsList.insertBefore(row, pinnedBlock);
        }
    };

    /**
     * Synchronize collapsible state, chevrons, pinned filter, and active pill filter onto every
     * `<li class="select2-results__option--group">` inside the open dropdown.
     */
    /**
     * Live character-name index: a book that sits in 角色世界书 must always read as its owner's
     * name, even when the classification had no binding for it (stale cache / include_in_char /
     * shallow characters). Built once per dropdown opening.
     * @type {Map<string, string> | null}
     */
    let charNameByBook = null;
    const getCharNameByBook = () => {
        if (charNameByBook) return charNameByBook;
        charNameByBook = new Map();
        const characters = Array.isArray(getHostContext?.()?.characters) ? getHostContext().characters : [];
        for (const ch of characters) {
            const name = String(ch?.name || ch?.data?.name || '').trim();
            const world = typeof ch?.data?.extensions?.world === 'string' ? ch.data.extensions.world.trim() : '';
            if (world && name) charNameByBook.set(world, name);
        }
        for (const entry of (getCharLoreEntries?.() || [])) {
            const key = String(entry?.name || '').trim();
            if (!key) continue;
            const stem = key.replace(/\.[a-z0-9]+$/i, '');
            const owner = characters.find((ch) => {
                const avatar = String(ch?.avatar || '');
                const name = String(ch?.name || '').trim();
                return avatar === key || name === key || name === stem || avatar.replace(/\.[a-z0-9]+$/i, '') === stem;
            });
            const charName = String(owner?.name || stem).trim();
            for (const book of (entry?.extraBooks || [])) {
                const clean = String(book || '').trim();
                if (clean && charName && !charNameByBook.has(clean)) charNameByBook.set(clean, charName);
            }
        }
        return charNameByBook;
    };

    /**
     * Select2 only asks `templateResult` once per row, so a row rendered before the character
     * bindings were classified (or before the title mode changed) keeps the raw file name.
     * Re-read the live metadata and correct the title of every row on each decorate pass.
     */
    const syncRowTitles = () => {
        resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')
            .forEach((row) => {
                if (!(row instanceof HTMLElement)) return;
                const meta = _latestClassification?.byName?.get(getDropdownOptionWorldName(row));
                if (!meta) return;
                // A character-group book must never fall back to its file name.
                const mode = _latestSettings?.charBookTitleMode;
                let wantedTitle = meta.primaryTitle;
                let wantedSubtitle = meta.subtitle;
                if (wantedTitle === meta.realName && mode !== 'original' && meta.groupId === SPECIAL_GROUPS.CHARACTER) {
                    let ownerName = getCharNameByBook().get(meta.realName);
                    if (!ownerName) {
                        // Forced into 角色世界书 (`include_in_char`) or a shallow card whose binding
                        // is not cached: fall back to the character the chat is running as.
                        const ctx = getHostContext?.();
                        const avatar = getCurrentCharacterAvatar?.();
                        const current = (ctx?.characters || []).find((ch) => String(ch?.avatar || '') === avatar);
                        ownerName = String(current?.name || ctx?.name2 || '').trim();
                    }
                    if (ownerName) {
                        wantedTitle = ownerName;
                        if (mode === 'char_with_sub') wantedSubtitle = meta.realName;
                    }
                }
                const titleEl = row.querySelector('.wbo-s2-title');
                if (titleEl instanceof HTMLElement && wantedTitle && titleEl.textContent !== wantedTitle) {
                    titleEl.textContent = wantedTitle;
                }
                const main = row.querySelector('.wbo-s2-main');
                if (main instanceof HTMLElement && titleEl instanceof HTMLElement
                    && main.firstElementChild !== titleEl) {
                    // 244 F5: nothing may sit before the title inside .wbo-s2-main.
                    main.insertBefore(titleEl, main.firstElementChild);
                }
                const subEl = row.querySelector('.wbo-s2-sub');
                if (wantedSubtitle) {
                    if (subEl instanceof HTMLElement) {
                        if (subEl.textContent !== wantedSubtitle) subEl.textContent = wantedSubtitle;
                    } else if (main instanceof HTMLElement) {
                        const el = document.createElement('span');
                        el.className = 'wbo-s2-sub';
                        el.title = meta.realName;
                        el.textContent = wantedSubtitle;
                        main.appendChild(el);
                    }
                } else if (subEl) {
                    subEl.remove();
                }
            });
    };

    /**
     * Resolve a result row's world name even when the host rendered the row itself: Select2
     * keeps the source data on the row, so prefer that over scraping `textContent` (which may
     * carry a star, badges or other decorations and then never matches a book).
     * @param {HTMLElement} row
     * @returns {string}
     */
    const resolveRowWorldName = (row) => {
        const $jq = globalThis.jQuery;
        const data = $jq ? $jq(row).data('data') : null;
        const option = data?.element instanceof HTMLOptionElement ? data.element : null;
        const candidates = [];
        if (option) {
            if (option.dataset?.wboRealName) candidates.push(option.dataset.wboRealName);
            if (option.textContent) candidates.push(option.textContent);
        }
        if (data?.text) candidates.push(data.text);
        if (row.textContent) candidates.push(row.textContent);
        for (const candidate of candidates) {
            const meta = findMetaByAnyName(candidate);
            if (meta) return meta.realName;
        }
        const raw = (row.textContent || '').trim();
        return matchKnownWorldName(raw) || raw;
    };

    /**
     * The host (or a compatible style script) can render result rows with its own markup, in
     * which case the raw file name is shown and no title/badge fix has anywhere to land.
     * Upgrade such rows to our own structure so titles, badges and pin stars work (U6).
     */
    const ensureEditorRowMarkup = () => {
        resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')
            .forEach((row) => {
                if (!(row instanceof HTMLElement)) return;
                if (row.querySelector('.wbo-s2-item')) return;
                const meta = _latestClassification?.byName?.get(resolveRowWorldName(row));
                if (!meta) return;
                _diag.foreignRowsUpgraded += 1;
                row.textContent = '';
                const item = document.createElement('span');
                item.className = 'wbo-s2-item';
                item.setAttribute('data-wbo-world', meta.realName);
                item.title = meta.realName;
                const main = document.createElement('span');
                main.className = 'wbo-s2-main';
                const title = document.createElement('span');
                title.className = 'wbo-s2-title';
                title.textContent = meta.primaryTitle || meta.realName;
                main.appendChild(title);
                if (meta.subtitle) {
                    const sub = document.createElement('span');
                    sub.className = 'wbo-s2-sub';
                    sub.title = meta.realName;
                    sub.textContent = meta.subtitle;
                    main.appendChild(sub);
                }
                const right = document.createElement('span');
                right.className = 'wbo-s2-right';
                right.setAttribute('data-wbo-ui', '1');
                item.append(main, right);
                row.appendChild(item);
            });
    };

    /**
     * In the two synthetic views (★ 已收藏 / 全局世界书) the origin group is carried by a
     * non-interactive badge on each row; no group heading is rendered (v2.35.236).
     */
    const syncOriginBadges = (enabled) => {
        resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')
            .forEach((row) => {
                if (!(row instanceof HTMLElement)) return;
                const right = row.querySelector('.wbo-s2-right');
                if (!(right instanceof HTMLElement)) return;
                const existing = right.querySelector('.wbo-origin-badge');
                if (!enabled) {
                    existing?.remove();
                    return;
                }
                const name = _latestClassification?.byName?.get(getDropdownOptionWorldName(row))?.groupName || '未分组';
                if (existing) {
                    if (existing.textContent !== name) existing.textContent = name;
                    return;
                }
                const badge = document.createElement('span');
                badge.className = 'wbo-origin-badge';
                badge.textContent = name;
                right.prepend(badge);
            });
    };

    const decorateGroupItems = () => {
        _diag.decorateRuns += 1;
        const pinnedNames = readEditorPins();
        if (pinnedNames.length) showFavorites = true;
        syncPinnedPillBtn(pinnedNames.length);
        ensureEditorRowMarkup();
        resultsList.querySelectorAll('li.wbo-dd-global-mirror [data-wbo-editing-badge]').forEach((el) => el.remove());
        // Titles first: mirror rows are cloned afterwards and must carry the corrected name.
        syncRowTitles();
        layoutEditorGlobalBlock(pinnedNames);
        const searching = isSearching();
        const isPinFilter = !searching && activePillGroupId === SPECIAL_GROUPS.PINNED;
        const isGroupIsolated = !searching && activePillGroupId !== SPECIAL_GROUPS.ALL && !isPinFilter;
        const isSyntheticView = !searching
            && (isPinFilter || activePillGroupId === EDITOR_GLOBALS_GROUP_ID);
        const foldIsolated = !searching && activePillGroupId !== SPECIAL_GROUPS.ALL;
        const groupNodes = resultsList.querySelectorAll(':scope > li.select2-results__option--group');

        const existingPinEmpty = resultsList.querySelector(':scope > [data-wbo-editor-pin-empty]');
        if (isPinFilter && !pinnedNames.length) {
            if (!existingPinEmpty) {
                const empty = document.createElement('li');
                empty.className = 'wbo-dd-empty';
                empty.dataset.wboEditorPinEmpty = '1';
                empty.textContent = '暂无收藏世界书';
                resultsList.append(empty);
            }
        } else existingPinEmpty?.remove();

        if (isPinFilter) {
            const pinned = new Set(pinnedNames);
            resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)').forEach((optLi) => {
                const name = getDropdownOptionWorldName(optLi);
                optLi.classList.toggle('wbo-dd-pin-hidden', !editorGlobalNameSet.has(name) && !pinned.has(name));
            });
        } else {
            resultsList.querySelectorAll('li.wbo-dd-pin-hidden').forEach((optLi) => {
                optLi.classList.remove('wbo-dd-pin-hidden');
            });
        }

        groupNodes.forEach((li) => {
            if (!(li instanceof HTMLElement)) return;
            const label = li.getAttribute('aria-label') || li.querySelector(':scope > .select2-results__group')?.textContent?.trim() || '';
            const desc = groupByLabel.get(label);
            const gid = li.getAttribute('data-wbo-dd-group') || desc?.id || label;
            li.setAttribute('data-wbo-dd-group', gid);

            let head = li.querySelector(':scope > .select2-results__group');
            const isIsolated = searching;
            if (!head && !isSyntheticView && li._wboSyntheticHead instanceof HTMLElement) {
                head = li._wboSyntheticHead;
                li.prepend(head);
                delete li._wboSyntheticHead;
            }
            if (head instanceof HTMLElement) {
                head.hidden = false;
                head.classList.remove('wbo-synthetic-head-hidden');
                head.classList.add('wbo-dd-group-head');
                head.classList.toggle('is-isolated', isIsolated);
                head.setAttribute('data-wbo-dd-group', gid);
                head.setAttribute('title', isIsolated ? '' : '点击展开或折叠该分组');
                if (isSyntheticView) {
                    // Detach, don't just hide: these two views must contain no group head at all.
                    li._wboSyntheticHead = head;
                    head.remove();
                }
            }

            if (isPinFilter) {
                const hasPinnedChild = Boolean(li.querySelector('.select2-results__option:not(.select2-results__option--group):not(.wbo-dd-pin-hidden)'));
                li.classList.toggle('wbo-dd-group-hidden', !hasPinnedChild);
                li.classList.toggle('wbo-dd-collapsed', !isSyntheticView && !searching
                    && isDropdownGroupCollapsed(gid, { isolated: foldIsolated }));
            } else {
                // The globals block stays visible above whatever group the user opened. Its fold is
                // the same saved key in every pill (v2.35.228), so opening another group no longer
                // forces it shut with a second store.
                const hiddenByPill = isGroupIsolated && gid !== activePillGroupId && gid !== EDITOR_GLOBALS_GROUP_ID;
                li.classList.toggle('wbo-dd-group-hidden', hiddenByPill);
                const isCollapsed = !isSyntheticView && !searching
                    && isDropdownGroupCollapsed(gid, { isolated: foldIsolated });
                li.classList.toggle('wbo-dd-collapsed', isCollapsed);
            }
            if (head?.isConnected && !searching) {
                const collapsed = li.classList.contains('wbo-dd-collapsed');
                syncFoldControl(head, collapsed);
                li.querySelectorAll('li.select2-results__option').forEach((row) => row.classList.toggle('wbo-dd-forced-hidden', collapsed));
            } else {
                li.querySelectorAll('.wbo-dd-forced-hidden').forEach((row) => row.classList.remove('wbo-dd-forced-hidden'));
            }
        });
        syncOriginBadges(isSyntheticView);

        // Favorites also sit on top of their own group.
        hoistPinnedRowsInsideGroups(searching);
        // The chat character's own worldbook sits above every group, in any pill view.
        resultsList.querySelectorAll('li.wbo-dd-current-char').forEach((row) => row.classList.remove('wbo-dd-current-char'));
        let currentRow = null;
        if (!searching) {
            const avatar = getCurrentCharacterAvatar();
            if (avatar) {
                for (const row of resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)')) {
                    if (!(row instanceof HTMLElement)) continue;
                    // Never pick a mirror row: the real row must keep the 当前角色 spot.
                    if (row.classList.contains('wbo-dd-global-mirror')) continue;
                    const meta = _latestClassification?.byName?.get(getDropdownOptionWorldName(row));
                    if (meta?.charOwners?.some((owner) => owner.avatar === avatar)) {
                        currentRow = row;
                        break;
                    }
                }
            }
            if (currentRow) {
                currentRow.classList.add('wbo-dd-current-char');
                // Keep the friendly title (character name / alias) instead of the raw file name.
                const rowMeta = _latestClassification?.byName?.get(getDropdownOptionWorldName(currentRow));
                const titleEl = currentRow.querySelector('.wbo-s2-title');
                if (rowMeta?.primaryTitle && titleEl && titleEl.textContent !== rowMeta.primaryTitle) {
                    titleEl.textContent = rowMeta.primaryTitle;
                }
                currentRow.classList.remove('wbo-dd-pin-hidden');
                if (resultsList.firstElementChild !== currentRow) resultsList.prepend(currentRow);
            }
        }
        // Every mirror block owns its books: park the duplicated real rows (U1).
        syncEditorDupeRows(currentRow);
        hoistBareGlobalsAboveFavorites(currentRow);
        syncGlobalBadges();
        layoutEditorSearchMatches();
        // Mirror rows never carry the 当前编辑 badge.
        resultsList.querySelectorAll('li.wbo-dd-global-mirror [data-wbo-editing-badge]').forEach((el) => el.remove());
        // Guarantee the search badges survive Select2 re-renders.
        const liveSearch = searchInput instanceof HTMLInputElement ? searchInput.value.trim() : '';
        if (liveSearch) {
            const matchRows = [...resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)')]
                .filter((row) => !row.classList.contains('wbo-dd-global-mirror'));
            for (const row of matchRows) {
                const right = row.querySelector('.wbo-s2-right');
                if (!right) continue;
                if (!right.querySelector('.is-search-origin')) {
                    const originBadge = document.createElement("span");
                    originBadge.className = "wbo-s2-badge is-search-origin";
                    originBadge.textContent = _latestClassification?.byName?.get(getDropdownOptionWorldName(row))?.groupName || '未分组';
                    right.prepend(originBadge);
                }
                if (matchRows.length === 1 && !right.querySelector('.is-search-match')) {
                    const badge = document.createElement("span");
                    badge.className = "wbo-s2-badge is-search-match";
                    badge.setAttribute("data-wbo-search-badge", "1");
                    badge.textContent = "搜索匹配到的世界书";
                    right.prepend(badge);
                }
            }
        }
        _openDropdownResultsObserver?.takeRecords();
        applyDesktopResultsFit(resultsList);
    };;
    // Keep folding in the current group filter and leave search results visible.
    const unbindEditorFold = captureSelect2Fold(resultsList, () => [
        ...groups.map(({ id, fullLabel }) => ({ id, label: fullLabel })),
        { id: SPECIAL_GROUPS.PINNED, label: '已收藏' },
    ], ({ gid }) => {
        if (!gid) return;
        // Same store as the renderer, for the view the dropdown is currently in.
        const collapsed = toggleDropdownGroupCollapsed(gid, { isolated: activePillGroupId !== SPECIAL_GROUPS.ALL, activePill: activePillGroupId });
        resultsList.dataset.wboHeightAction = collapsed ? 'collapse' : 'expand';
        decorateGroupItems();
        delete resultsList.dataset.wboHeightAction;
    }, isSearching);

    // Mirrored rows in the globals block select the real option.
    resultsList.addEventListener('mousedown', (ev) => {
        const row = ev.target instanceof Element ? ev.target.closest('li.wbo-dd-global-mirror') : null;
        if (!row) return;
        ev.preventDefault();
        ev.stopPropagation();
        const name = row.getAttribute('data-wbo-mirror-of');
        if (!name) return;
        const option = [...selectEl.querySelectorAll('option')].find((opt) => (opt.textContent || '').trim() === name);
        if (!option) return;
        const $jq = globalThis.jQuery;
        if ($jq) {
            $jq(selectEl).val(option.value).trigger('change');
            $jq(selectEl).select2('close');
        } else {
            selectEl.value = option.value;
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }, true);

    // Optional compact 1-line group filter bar inside the dropdown when 2+ groups exist
    let filterBar = null;
    let pillScrollEl = null;
    const syncPillButtons = () => {
        if (!filterBar) return;
        filterBar.querySelectorAll('.wbo-dd-pill').forEach((btn) => {
            const gid = btn.getAttribute('data-wbo-pill');
            btn.classList.toggle('is-active', gid === activePillGroupId);
        });
    };

    const getScrollHost = () => findScrollableListEl(resultsList, dropdownEl);

    /**
     * Searching inside a concrete group must not dump other groups' books into it.
     * One hit becomes a single row with a badge; several hits get their own block above.
     */
    let _lastSearchMatchSig = '';
    const clearEditorSearchMatches = () => {
        resultsList.querySelectorAll('.wbo-s2-badge.is-search-match, .wbo-s2-badge.is-search-origin').forEach((el) => el.remove());
        const group = resultsList.querySelector(`li[data-wbo-dd-group="${SEARCH_MATCHES_GROUP_ID}"]`);
        if (group) {
            [...group.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
                .forEach((row) => resultsList.append(row));
            group.remove();
        }
        resultsList.querySelectorAll('li.wbo-dd-search-row').forEach((row) => row.classList.remove('wbo-dd-search-row'));
        resultsList.querySelectorAll(':scope > li.select2-results__option--group').forEach((group) => {
            if (group instanceof HTMLElement) group.style.display = '';
        });
    };

    const layoutEditorSearchMatches = () => {
        const skip = !isSearching();
        if (skip) {
            if (_lastSearchMatchSig !== '') {
                clearEditorSearchMatches();
                _lastSearchMatchSig = '';
            }
            return;
        }
        const rows = [...resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)')]
            .filter((row) => !row.classList.contains('wbo-dd-global-mirror'));
        _diag.searchLayoutRuns += 1;
        pushDiagTrace(`editor-search:rows=${rows.length},pill=${activePillGroupId},mirror=${resultsList.querySelectorAll('li.wbo-dd-global-mirror').length}`);
        if (rows.length === 0) return;
        const sig = `${activePillGroupId}|${rows.length}|${rows.map(getDropdownOptionWorldName).join('|')}`;
        const alreadyShown = Boolean(
            resultsList.querySelector(`li[data-wbo-dd-group="${SEARCH_MATCHES_GROUP_ID}"]`)
            || resultsList.querySelector('li.wbo-dd-search-row'),
        );
        if (sig === _lastSearchMatchSig && alreadyShown) return;
        clearEditorSearchMatches();
        _lastSearchMatchSig = sig;
        resultsList.querySelectorAll(':scope > li.select2-results__option--group').forEach((group) => {
            if (group.getAttribute('data-wbo-dd-group') !== SEARCH_MATCHES_GROUP_ID) group.style.display = 'none';
        });
        if (rows.length === 1) {
            const row = rows[0];
            row.classList.add('wbo-dd-search-row');
            const right = row.querySelector('.wbo-s2-right');
            if (right) {
                // Idempotent: repeated decorate passes must never stack banners (one pill switch
                // used to add another group badge).
                if (!right.querySelector('.is-search-match')) {
                    const badge = document.createElement('span');
                    badge.className = 'wbo-s2-badge is-search-match';
                    badge.setAttribute('data-wbo-search-badge', '1');
                    badge.textContent = '搜索匹配到的世界书';
                    right.prepend(badge);
                }
                if (!right.querySelector('.is-search-origin')) {
                    const originBadge = document.createElement('span');
                    originBadge.className = 'wbo-s2-badge is-search-origin';
                    originBadge.textContent = `${_latestClassification?.byName?.get(getDropdownOptionWorldName(row))?.groupName || '未分组'}`;
                    right.prepend(originBadge);
                }
            }
            resultsList.prepend(row);
            return;
        }
        const groupLi = document.createElement('li');
        groupLi.className = 'select2-results__option select2-results__option--group';
        groupLi.setAttribute('data-wbo-dd-group', SEARCH_MATCHES_GROUP_ID);
        const head = document.createElement('span');
        head.className = 'select2-results__group wbo-dd-group-head is-isolated';
        head.setAttribute('data-wbo-dd-group', SEARCH_MATCHES_GROUP_ID);
        head.textContent = `搜索匹配到的世界书 (${rows.length})`;
        const nested = document.createElement('ul');
        nested.className = 'select2-results__options select2-results__options--nested';
        for (const row of rows) {
            const right = row.querySelector('.wbo-s2-right');
            if (right && !right.querySelector('.is-search-origin')) {
                const originBadge = document.createElement('span');
                originBadge.className = 'wbo-s2-badge is-search-origin';
                originBadge.textContent = `${_latestClassification?.byName?.get(getDropdownOptionWorldName(row))?.groupName || '未分组'}`;
                right.prepend(originBadge);
            }
            nested.appendChild(row);
        }
        groupLi.append(head, nested);
        resultsList.prepend(groupLi);
    };

    const syncPinnedPillBtn = (cnt) => {
        if (!filterBar) return;
        const scrollWrap = filterBar.querySelector('.wbo-dd-pill-scroll');
        let pinPill = filterBar.querySelector(`[data-wbo-pill="${SPECIAL_GROUPS.PINNED}"]`);
        if (cnt > 0 || activePillGroupId === SPECIAL_GROUPS.PINNED) {
            if (!pinPill && scrollWrap) {
                pinPill = document.createElement('button');
                pinPill.type = 'button';
                pinPill.className = `wbo-dd-pill${activePillGroupId === SPECIAL_GROUPS.PINNED ? ' is-active' : ''}`;
                pinPill.setAttribute('data-wbo-pill', SPECIAL_GROUPS.PINNED);
                scrollWrap.prepend(pinPill);
            }
            const label = '已收藏';
            pinPill?.setAttribute('data-wbo-diagnostic-count', String(cnt));
            if (pinPill && pinPill.textContent !== label) pinPill.textContent = label;
        } else if (pinPill) {
            pinPill.remove();
        }
    };

    const readPinCounts = () => {
        const head = resultsList.querySelector(`li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"] > .wbo-dd-group-head`);
        const pill = filterBar?.querySelector(`[data-wbo-pill="${SPECIAL_GROUPS.PINNED}"]`);
        const bookRows = [...(head?.parentElement.querySelectorAll('.wbo-dd-global-mirror') || [])];
        return {
            settings: _latestSettings.pinnedBooks?.length || 0,
            pill: pill ? Number(pill.dataset.wboDiagnosticCount || 0) : null,
            title: head ? Number(head.dataset.wboGroupCount) : null,
            bookRows: bookRows.length,
            bookRowsVisible: bookRows.filter((row) => row.getClientRects().length).length,
            viewPinnedRows: [...resultsList.querySelectorAll('.wbo-s2-pin-btn.is-pinned')]
                .filter((button) => button.getClientRects().length).length,
            note: head?.querySelector('.wbo-dd-group-note')?.textContent || '',
            empty: Boolean(head?.parentElement.querySelector('.wbo-dd-empty') || resultsList.querySelector('[data-wbo-editor-pin-empty]')),
        };
    };
    let pinFlow;
    if (groups.length >= 2 || initialPinnedCount > 0 || activePillGroupId === SPECIAL_GROUPS.PINNED) {
        const pillDescriptors = [
            ...(initialPinnedCount > 0 || activePillGroupId === SPECIAL_GROUPS.PINNED
                ? [{ id: SPECIAL_GROUPS.PINNED, label: `★ 已收藏 ${initialPinnedCount}` }]
                : []),
            ...(groups.length >= 2 ? groups.map((g) => ({ id: g.id, label: `${g.shortName} ${g.count}` })) : []),
        ];
        const built = createDropdownFilterBar(
            pillDescriptors,
            activePillGroupId,
            '',
            { namesOnly: true },
        );
        filterBar = built.barEl;
        pillScrollEl = built.scrollEl;
        // Keep the horizontal pill position as the user scrolls (not only on close): the pill row is
        // rebuilt on some syncs, and a missing save reset it to the far left on reopen.
        pillScrollEl?.addEventListener('scroll', () => {
            if (!pillScrollEl || pillScrollEl.clientWidth === 0) return;
            _dropdownMemory.pillBarScrollLeft = pillScrollEl.scrollLeft;
        }, { passive: true });
        filterBar.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        filterBar.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const btn = ev.target instanceof Element ? ev.target.closest('.wbo-dd-pill') : null;
            if (!btn) return;
            ev.preventDefault();
            cancelRestore();
            const scrollHost = getScrollHost();
            if (!isSearching() && scrollHost.clientHeight > 0) {
                _dropdownMemory.scrollTopByGroup[activePillGroupId] = scrollHost.scrollTop;
            }
            const gid = btn.getAttribute('data-wbo-pill') || SPECIAL_GROUPS.ALL;
            const previousView = activePillGroupId;
            activePillGroupId = (gid === activePillGroupId && gid !== SPECIAL_GROUPS.ALL)
                ? SPECIAL_GROUPS.ALL
                : gid;
            _dropdownMemory.activePillGroupId = activePillGroupId;
            _latestSettings.editorPillGroupId = activePillGroupId;
            try { saveSettings(); } catch { /* ignore */ }
            // Same rule as the mobile picker: entering a group expands that group only, and
            // writes the single-view store (v2.35.236).
            if (activePillGroupId !== SPECIAL_GROUPS.ALL && !manualFoldSet(true).has(activePillGroupId)) {
                setDropdownGroupCollapsed(activePillGroupId, false, { isolated: true });
            }
            syncPillButtons();
            const returning = previousView !== SPECIAL_GROUPS.ALL && activePillGroupId === SPECIAL_GROUPS.ALL
                && pinFlow?.sourceView === hashDiagLabel(previousView) && !pinFlow.afterReturn;
            if (returning) pinFlow.beforeReturn = readPinCounts();
            decorateGroupItems();
            if (returning) {
                pinFlow.afterReturn = readPinCounts();
                updateDropdownInstance('editor', { pinFlow: { ...pinFlow } });
            }
            const targetTop = _dropdownMemory.scrollTopByGroup[activePillGroupId] ?? 0;
            scrollHost.scrollTop = targetTop;
        });

        pillScrollEl.addEventListener('scroll', () => {
            if (!isRestoringScroll && pillScrollEl.clientWidth > 0) {
                _dropdownMemory.pillBarScrollLeft = pillScrollEl.scrollLeft;
                scheduleOpenSnapshot('editor', { root: dropdownEl, bar: filterBar, list: resultsList });
            }
        }, { passive: true });

        const resultsWrap = dropdownEl.querySelector('.select2-results');
        if (resultsWrap) storeDropdownBarCheck(dropdownEl, ensureDropdownBar(dropdownEl, filterBar, selectEl), 'editor');
    }

    ensureSelect2RowsHavePinBtn(resultsList);
    const unbindPinHandlers = bindSelect2PinHandlers(resultsList, () => {
        const scrollHost = getScrollHost();
        const top = scrollHost.scrollTop;
        decorateGroupItems();
        scrollHost.scrollTop = top;
        pinFlow.afterPin = readPinCounts();
        updateDropdownInstance('editor', { pinFlow: { ...pinFlow } });
    }, (worldName) => {
        cancelRestore();
        pinFlow = { instance: ensureDropdownInstanceId(dropdownEl), sourceView: hashDiagLabel(activePillGroupId),
            book: hashDiagLabel(worldName), beforePin: readPinCounts() };
    });

    // Prevent ANY click inside `.select2-dropdown` (search bar, filter bar, margins) from
    // bubbling to `document` and triggering SillyTavern's unpinned-drawer auto-closer!
    const onDropdownClickStop = (ev) => {
        ev.stopPropagation();
    };
    dropdownEl.addEventListener('click', onDropdownClickStop);

    const scrollHost = getScrollHost();
    // A host can reset a still-connected results list before delivering its close event.
    let selectionSnapshotCommitted = false;
    const saveCurrentScroll = () => {
        if (selectionSnapshotCommitted) return;
        const host = getScrollHost();
        // CRITICAL: ignore detached/hidden `scrollTop === 0` after Select2 starts closing!
        if (!isSearching() && host.isConnected && host.clientHeight > 0) {
            _dropdownMemory.scrollTopByGroup[activePillGroupId] = host.scrollTop;
        }
        if (pillScrollEl && pillScrollEl.isConnected && pillScrollEl.clientWidth > 0) {
            _dropdownMemory.pillBarScrollLeft = pillScrollEl.scrollLeft;
        }
    };

    const restoreTimers = [];
    const cancelRestore = () => {
        isRestoringScroll = false;
        while (restoreTimers.length) clearTimeout(restoreTimers.pop());
    };

    const onResultsScroll = () => {
        if (!isRestoringScroll) {
            saveCurrentScroll();
        }
    };
    const onUserScrollInteract = () => {
        selectionSnapshotCommitted = false;
        cancelRestore();
    };
    filterBar?.addEventListener('pointerdown', onUserScrollInteract, true);
    filterBar?.addEventListener('wheel', onUserScrollInteract, { capture: true, passive: true });
    const onOptionPointerDown = (ev) => {
        const t = ev.target instanceof Element ? ev.target : null;
        const row = t?.closest('.select2-results__option:not(.select2-results__option--group)');
        if (row && !t.closest('.wbo-s2-pin-btn')) {
            if (ev.type === 'click' && selectionSnapshotCommitted) return;
            if (ev.type === 'pointerdown' || ev.type === 'mousedown') selectionSnapshotCommitted = false;
            cancelRestore();
            saveCurrentScroll();
            rememberEditorListAnchor(getDropdownOptionWorldName(row), row, getScrollHost(), activePillGroupId);
            if (ev.type === 'mouseup' || ev.type === 'click') selectionSnapshotCommitted = true;
        }
    };
    scrollHost.addEventListener('scroll', onResultsScroll, { passive: true });
    scrollHost.addEventListener('wheel', onUserScrollInteract, { passive: true });
    scrollHost.addEventListener('touchmove', onUserScrollInteract, { passive: true });
    scrollHost.addEventListener('pointerdown', onUserScrollInteract, true);
    resultsList.addEventListener('pointerdown', onOptionPointerDown, true);
    resultsList.addEventListener('mousedown', onOptionPointerDown, true);
    resultsList.addEventListener('mouseup', onOptionPointerDown, true);
    resultsList.addEventListener('click', onOptionPointerDown, true);

    let searchFrame = null;
    const onSearchInput = () => {
        cancelRestore();
        if (searchFrame !== null) cancelAnimationFrame(searchFrame);
        searchFrame = requestAnimationFrame(() => {
            searchFrame = null;
            if (_observersActive && _openDropdownCleanup === cleanup) decorateGroupItems();
        });
    };
    if (searchInput instanceof HTMLInputElement) {
        searchInput.addEventListener('input', () => pushDiagAction('search-editor'));
        searchInput.addEventListener('input', onSearchInput);
    }

    // Re-decorate whenever Select2 rebuilds result `<li>` nodes during search
    _openDropdownResultsObserver = new MutationObserver((records) => {
        if (records.some(({ target, addedNodes, removedNodes }) => target === resultsList
            || [...addedNodes, ...removedNodes].some((node) => node.matches?.('.select2-results__group, i[class*="fa-"], svg, [data-wbo-fold-icon]')))) {
            decorateGroupItems();
        }
    });
    _openDropdownResultsObserver.observe(resultsList, { childList: true, subtree: true });

    // Restore both horizontal pill scroll & per-group vertical list scroll AFTER Select2's
    // internal `ensureHighlightVisible()` runs so reopening stays at the exact spot!
    let restoredPillLeft = pillScrollEl?.scrollLeft || 0;
    const restorePillScroll = () => {
        if (!pillScrollEl?.isConnected || !pillScrollEl.clientWidth
            || Math.abs(pillScrollEl.scrollLeft - restoredPillLeft) > 1) return;
        pillScrollEl.scrollLeft = _dropdownMemory.pillBarScrollLeft;
        restoredPillLeft = pillScrollEl.scrollLeft;
    };
    const applySavedScrollPositions = () => {
        if (!isRestoringScroll) return;
        restorePillScroll();
        restoreEditorListPosition(getScrollHost(), activePillGroupId, (name) =>
            resultsList.querySelector(`[data-wbo-world="${CSS.escape(name)}"]`)?.closest('.select2-results__option'));
    };

    restoreTimers.push(
        setTimeout(applySavedScrollPositions, 25),
        setTimeout(applySavedScrollPositions, 90),
        setTimeout(() => {
            applySavedScrollPositions();
            isRestoringScroll = false;
        }, 180),
        // Late pass: Select2 sometimes rebuilds the pill row after the first frames, which would
        // otherwise leave the bar scrolled back to the far left.
        setTimeout(restorePillScroll, 320),
    );

    const cleanup = () => {
        delete dropdownEl._wboRefreshSurface;
        releaseSurface();
        try { _releaseNativeSearchLock?.(); } catch { /* ignore */ }
        _releaseNativeSearchLock = null;
        if (searchFrame !== null) cancelAnimationFrame(searchFrame);
        searchFrame = null;
        cancelRestore();
        // Only snapshot scroll if the list is still visibly laid out (never overwrite with 0 when hidden!)
        const closingScrollHost = getScrollHost();
        if (!selectionSnapshotCommitted && !isSearching() && closingScrollHost.isConnected && closingScrollHost.clientHeight > 0) {
            _dropdownMemory.scrollTopByGroup[activePillGroupId] = closingScrollHost.scrollTop;
        }
        if (pillScrollEl && pillScrollEl.isConnected && pillScrollEl.clientWidth > 0) {
            _dropdownMemory.pillBarScrollLeft = pillScrollEl.scrollLeft;
        }
        dropdownEl.removeEventListener('click', onDropdownClickStop);
        scrollHost.removeEventListener('scroll', onResultsScroll);
        scrollHost.removeEventListener('wheel', onUserScrollInteract);
        scrollHost.removeEventListener('touchmove', onUserScrollInteract);
        scrollHost.removeEventListener('pointerdown', onUserScrollInteract, true);
        resultsList.removeEventListener('pointerdown', onOptionPointerDown, true);
        resultsList.removeEventListener('mousedown', onOptionPointerDown, true);
        resultsList.removeEventListener('mouseup', onOptionPointerDown, true);
        resultsList.removeEventListener('click', onOptionPointerDown, true);
        unbindEditorFold();
        unbindPinHandlers();
        if (searchInput instanceof HTMLInputElement) {
            searchInput.removeEventListener('input', onSearchInput);
        }
        filterBar?.remove();
    };
    _openDropdownCleanup = cleanup;

    decorateGroupItems();
    requestAnimationFrame(applySavedScrollPositions);
    applySavedScrollPositions();
}

/** @type {Map<HTMLSelectElement, () => void>} */
/** Global dropdown cleanup, keyed by dropdownEl (239-barhome); cleanup carries selectEl for close lookup. */
const _openGlobalDropdownCleanups = new Map();
/** Stable per-instance id for clone bar scroll memory. */
let _globalSelectInstanceSeq = 0;
/** Stable id for the D0 dropdown audit (one Select2 dropdown = one id). */
let _dropdownInstanceSeq = 0;

function ensureDropdownInstanceId(dropdownEl) {
    if (!(dropdownEl instanceof HTMLElement)) return '';
    if (!dropdownEl.dataset.wboDdInstance) {
        dropdownEl.dataset.wboDdInstance = `dd-${++_dropdownInstanceSeq}`;
    }
    return dropdownEl.dataset.wboDdInstance;
}
/** @type {string} */
let _activeGlobalPillId = SPECIAL_GROUPS.ALL;
/** Pill the user last picked in this page session; the dropdown reopens there. */
let _sessionGlobalPillId = null;

function cleanupOpenGlobalDropdown(selectEl = null) {
    if (selectEl) {
        const dropdownEl = resolveDropdownNode(globalThis.jQuery?.(selectEl)?.data('select2')?.$dropdown?.[0] || null);
        let key = dropdownEl;
        let cleanup = key ? _openGlobalDropdownCleanups.get(key) : null;
        if (!cleanup) {
            for (const [candidateKey, candidate] of _openGlobalDropdownCleanups) {
                if (candidate?.selectEl === selectEl) {
                    key = candidateKey;
                    cleanup = candidate;
                    break;
                }
            }
        }
        if (cleanup) {
            try { cleanup(); } catch { /* ignore */ }
            _openGlobalDropdownCleanups.delete(key);
        }
        return;
    }
    for (const [key, cleanup] of [..._openGlobalDropdownCleanups]) {
        try { cleanup(); } catch { /* ignore */ }
        _openGlobalDropdownCleanups.delete(key);
    }
    // Orphan bars from an interrupted open have no owner left; remove them only in the "all" path.
    document.querySelectorAll('.wbo-global-dd-bar').forEach((el) => el.remove());
}

/**
 * Put a filter bar inside this Select2 instance's own dropdown. Third-party clones sometimes
 * re-parent `.select2-results`, so never assume it is still a direct child of its old parent.
 */
function measureDropdownBar(dropdownEl, barEl) {
    if (!(barEl instanceof HTMLElement)) {
        return { barH: 0, barInDropdown: false, barVisible: false };
    }
    const rect = barEl.getBoundingClientRect();
    const cs = getComputedStyle(barEl);
    const barH = Math.round(rect.height);
    const barOwnsNode = barEl.parentElement?.matches(BAR_HOST_SELECTOR)
        && barEl.closest('.select2-dropdown') === dropdownEl;
    return {
        barH,
        barInDropdown: barOwnsNode,
        barOwnsNode,
        barVisible: barH >= 12 && cs.display !== 'none' && cs.visibility !== 'hidden',
    };
}

/**
 * Keep the bar inside the instance's results and verify height, ownership and trigger geometry.
 */
function removeOtherGlobalBars(barEl) {
    if (!barEl?.classList?.contains('wbo-global-dd-bar') || typeof document === 'undefined') return;
    for (const el of document.querySelectorAll('.wbo-global-dd-bar')) {
        if (el !== barEl) el.remove();
    }
}

function ensureDropdownBar(dropdownEl, barEl, selectEl) {
    dropdownEl = resolveDropdownNode(dropdownEl);
    if (!(dropdownEl instanceof HTMLElement) || !(barEl instanceof HTMLElement)) {
        return {
            placement: 'none', reinserted: false, impossible: true, clipped: false,
            barH: 0, barInDropdown: false, barOwnsNode: false, barVisible: false,
        };
    }
    // The bar itself must never be clipped by Select2's result overflow.
    barEl.style.position = 'relative';
    barEl.style.flex = '0 0 auto';
    barEl.style.maxHeight = 'none';
    barEl.style.overflow = 'visible';
    if (barEl.hidden) {
        removeOtherGlobalBars(barEl);
        return {
            placement: 'hidden', reinserted: false, impossible: false, clipped: false,
            ...measureDropdownBar(dropdownEl, barEl),
        };
    }

    let reinserted = false;
    const nativeEditor = document.getElementById('world_editor_select');
    const trigger = nativeEditor?.getBoundingClientRect().width > 2
        ? nativeEditor : nativeEditor?.parentElement?.querySelector('.select2-selection') || selectEl;
    const icon = document.getElementById('world_import_button');
    const anchors = dropdownGeometryAnchors(dropdownEl, trigger, icon);
    let mount = mountBarIntoDropdown(dropdownEl, barEl, anchors);
    if (mount.ok) removeOtherGlobalBars(barEl);
    let check = measureDropdownBar(dropdownEl, barEl);
    if (mount.ok && (!check.barOwnsNode || !check.barVisible)) {
        // One reinsert through the same API; never try body / container / another dropdown.
        reinserted = true;
        mount = mountBarIntoDropdown(dropdownEl, barEl, anchors);
        if (mount.ok) removeOtherGlobalBars(barEl);
        check = measureDropdownBar(dropdownEl, barEl);
    }
    const impossible = !mount.ok;
    if (impossible) {
        // Never leave a stray bar in another container; with no valid home, keep the page at 0
        // rather than showing a bar that belongs to a different dropdown.
        try { barEl.remove(); } catch { /* ignore */ }
        if (typeof document !== 'undefined') {
            document.querySelectorAll('.wbo-global-dd-bar').forEach((el) => el.remove());
        }
        dropdownEl.dataset.wboBarImpossible = '1';
    } else {
        dropdownEl.dataset.wboBarImpossible = '0';
    }
    if (reinserted) dropdownEl.dataset.wboBarReinsertedLogged = '0';
    return {
        placement: mount.placement || 'none',
        barAttachOk: mount.ok,
        barAttachReverted: mount.barAttachReverted,
        hostGeometry: mount.hostGeometry,
        reinserted,
        impossible,
        // clipped is reserved for a genuinely visible-height failure after the final placement.
        clipped: !impossible && !check.barVisible,
        ...check,
    };
}

function storeDropdownBarCheck(dropdownEl, check, instance) {
    if (!(dropdownEl instanceof HTMLElement) || !check) return;
    dropdownEl.dataset.wboBarH = String(Math.max(0, Math.round(check.barH || 0)));
    dropdownEl.dataset.wboBarInDropdown = check.barInDropdown ? '1' : '0';
    dropdownEl.dataset.wboBarOwnsNode = check.barOwnsNode ? '1' : '0';
    dropdownEl.dataset.wboBarVisible = check.barVisible ? '1' : '0';
    dropdownEl.dataset.wboBarReinserted = check.reinserted ? '1' : '0';
    dropdownEl.dataset.wboBarClipped = check.clipped ? '1' : '0';
    dropdownEl.dataset.wboBarImpossible = check.impossible ? '1' : '0';
    dropdownEl.dataset.wboBarPlacement = check.placement || '';
    dropdownEl.dataset.wboBarAttachOk = check.barAttachOk ? '1' : '0';
    dropdownEl.dataset.wboBarAttachReverted = String(check.barAttachReverted || 0);
    dropdownEl.dataset.wboBarHostGeometry = JSON.stringify(check.hostGeometry || null);
    if (instance) updateDropdownInstance(instance, {
        barAttachOk: Boolean(check.barAttachOk),
        barAttachReverted: check.barAttachReverted || 0,
        hostGeometry: check.hostGeometry || null,
        barParentChain: barParentChain(dropdownEl.querySelector('.wbo-dd-filter-bar')),
    });
}

function installGlobalScrollOcclusion(list, instance) {
    const clippedTitles = new Map();
    const clippedRows = new Map();
    let headings = [];
    let bookRows = [];

    const applyClips = (previous, next, property) => {
        for (const node of previous.keys()) {
            if (!next?.has(node)) {
                node.style.removeProperty(property);
                previous.delete(node);
            }
        }
        if (!next) return;
        for (const [node, amount] of next) {
            if (previous.get(node) !== amount) node.style.setProperty(property, `${amount}px`);
            previous.set(node, amount);
        }
    };
    const clear = () => {
        applyClips(clippedTitles, null, '--wbo-global-title-clip');
        applyClips(clippedRows, null, '--wbo-global-book-clip');
    };
    const firstBookBelow = (y) => {
        // Rows are in flow order. Skip the offscreen portion without walking every book.
        let start = 0;
        let end = bookRows.length;
        while (start < end) {
            const middle = Math.floor((start + end) / 2);
            if (bookRows[middle].getBoundingClientRect().bottom <= y) start = middle + 1;
            else end = middle;
        }
        return start;
    };
    const sync = () => {
        if (list.scrollTop <= 0 || !list.isConnected) {
            clear();
            return;
        }
        const scale = globalThis.devicePixelRatio || 1;
        const roundClip = (px) => Math.ceil(px * scale) / scale;
        const geometry = headings.map((heading) => heading.getBoundingClientRect());
        const titleClips = new Map();
        const rowClips = new Map();
        let frontTop = Infinity;
        for (let index = headings.length - 1; index >= 0; index--) {
            const rect = geometry[index];
            if (rect.height <= 0) continue;
            const overlap = Math.min(rect.height, rect.bottom - frontTop);
            if (overlap > 0) titleClips.set(headings[index], roundClip(overlap));
            frontTop = Math.min(frontTop, rect.top);
        }
        if (bookRows.length && geometry.length) {
            const listRect = list.getBoundingClientRect();
            const listTop = listRect.top + list.clientTop;
            const firstHeading = geometry.findIndex((rect) => rect.height > 0
                && rect.bottom > listTop && rect.top < listRect.bottom);
            // At a title handoff the overlapping headings form one continuous band.
            const bandTop = firstHeading >= 0 ? Math.max(listTop, geometry[firstHeading].top) : listRect.bottom;
            let bandBottom = bandTop;
            for (let index = firstHeading; index >= 0 && index < geometry.length; index++) {
                const rect = geometry[index];
                if (rect.top > bandBottom + 1 / scale) break;
                if (rect.height > 0) bandBottom = Math.max(bandBottom, rect.bottom);
            }
            bandBottom = Math.min(bandBottom, listRect.bottom);
            if (bandBottom > bandTop) {
                for (let index = firstBookBelow(bandTop); index < bookRows.length; index++) {
                    const row = bookRows[index];
                    const rect = row.getBoundingClientRect();
                    if (rect.top >= bandBottom) break;
                    if (rect.height > 0) rowClips.set(row, roundClip(Math.min(rect.height, bandBottom - rect.top)));
                }
            }
        }
        // Keep the book row, checkbox and star in one paint layer. Clip only the
        // portion behind the title while keeping the theme and book layout intact.
        applyClips(clippedTitles, titleClips, '--wbo-global-title-clip');
        applyClips(clippedRows, rowClips, '--wbo-global-book-clip');
        if (titleClips.size || rowClips.size) {
            list._wboGlobalTitleOcclusion = {
                scrollTop: Math.round(list.scrollTop),
                clippedTitles: titleClips.size, largestCut: Math.max(0, ...titleClips.values()),
                clippedRows: rowClips.size, maxRowClip: Math.max(0, ...rowClips.values()),
            };
            updateDropdownInstance(instance, { titleOcclusion: list._wboGlobalTitleOcclusion });
        }
    };
    list.addEventListener('scroll', sync, { passive: true });
    return {
        refresh(visibleUnits) {
            headings = [...list.querySelectorAll(':scope > .wbo-global-group-head, :scope > .wbo-global-heading-slot > .wbo-global-group-heading:not([hidden])')];
            bookRows = visibleUnits.filter((row) => row.parentElement === list
                && row.matches('li.select2-results__option:not(.select2-results__option--group, .select2-results__message)'));
            sync();
        },
        dispose() {
            list.removeEventListener('scroll', sync);
            clear();
            delete list._wboGlobalTitleOcclusion;
        },
    };
}

/** Decorate the open global Select2 dropdown without changing its options or search field. */
function enhanceOpenGlobalDropdown(globalSel = getPrimaryGlobalSelectEl()) {
    _diag.lastRenderPath = 'select2-global';
    pushCrumb('下拉:全局打开');
    cleanupOpenGlobalDropdown(globalSel);
    const $ = globalThis.jQuery;
    if (!$ || !isGlobalSelectElement(globalSel) || !_latestClassification) return;
    const isPrimaryGlobal = globalSel === getPrimaryGlobalSelectEl();
    const instanceKey = isPrimaryGlobal
        ? 'primary'
        : (globalSel.dataset.wboGlobalInstance ||= `clone-${++_globalSelectInstanceSeq}`);
    const readBarScroll = () => (isPrimaryGlobal
        ? _dropdownMemory.globalPillBarScrollLeft
        : (_dropdownMemory.globalPillBarScrollByInstance[instanceKey] ?? 0));
    const writeBarScroll = (value) => {
        const next = Math.max(0, Number(value) || 0);
        if (isPrimaryGlobal) _dropdownMemory.globalPillBarScrollLeft = next;
        else _dropdownMemory.globalPillBarScrollByInstance[instanceKey] = next;
    };
    /**
     * Mounted books for **this** select. The clone must use its own selected options, not the
     * primary host select's state, or filtering would remove the wrong rows.
     */
    const readMountedNames = () => {
        if (isPrimaryGlobal) return getActiveGlobalWorldSet();
        const names = new Set();
        for (const option of globalSel.querySelectorAll('option')) {
            if (!option.selected) continue;
            const name = (option.dataset?.wboRealName || option.textContent || '').trim();
            if (name) names.add(name);
        }
        return names;
    };

    const inst = $(globalSel).data('select2');
    const dropdownEl = resolveDropdownNode(inst?.$dropdown?.[0]);
    if (!(dropdownEl instanceof HTMLElement)) return;
    const instance = isPrimaryGlobal ? 'primaryGlobal' : 'select2Clone';
    dropdownEl.dataset.wboInstanceRole = instance;
    ensureDropdownInstanceId(dropdownEl);
    const resultsList = dropdownEl.querySelector('.select2-results__options');
    const resultsWrap = dropdownEl.querySelector('.select2-results');
    if (!(resultsList instanceof HTMLElement) || !resultsWrap?.parentElement) return;
    const scrollOcclusion = installGlobalScrollOcclusion(resultsList, instance);
    const surfaceContext = globalSel.closest?.('.drawer-content, #WorldInfo, .drawer, dialog, [role="dialog"]')
        || document.getElementById('WorldInfo');
    const releaseSurface = ensureDropdownSurface(dropdownEl, resultsList, () => {
        syncWorldbookPickerFont(dropdownEl, globalSel);
        updateDropdownInstance(instance, { background: readDropdownBackground(dropdownEl, resultsList, getPowerUserSettings()?.theme) });
    }, { fontSource: globalSel, reference: () => getOutsideDropdownPalette() === 'host'
        ? createHostWorldbookSurfaceReference(surfaceContext, { excludeRoot: dropdownEl })
        : null });
    dropdownEl._wboRefreshSurface = releaseSurface.refresh;
    _dropdownHostSeq += 1;
    resultsList._wboHostSeq = _dropdownHostSeq;
    resultsList._wboOpenPxHistory = [];
    resultsList._wboRowHCache = 0;
    // Desktop diagnostics must never be null: record the limit frame as soon as the dropdown exists;
    // applyDesktopResultsFit refreshes the numbers after layout.
    _diag.dropdownLimit = {
        mobile: false,
        raw: _latestSettings?.allGroupsExpandLimit ?? '(默认)',
        resolved: allGroupsExpandLimit(_latestSettings, { mobile: false, tablet: isTabletViewport() }),
        sections: resultsList.querySelectorAll('li.select2-results__group').length,
        expanded: 0,
        collapsed: 0,
        listH: resultsList.clientHeight,
        scrollH: resultsList.scrollHeight,
        N: allGroupsExpandLimit(_latestSettings, { mobile: false, tablet: isTabletViewport() }),
        target: 0,
        actual: resultsList.clientHeight,
        rowsVisible: 0,
        cap: _diag.dropdownLimitCap || { mobile: false, px: 0, pxEffective: 0, rowsVisible: 0, blankRows: 0 },
        blankRows: 0, heightTrail: Array.isArray(_diag.heightTrail) ? _diag.heightTrail.slice(-6) : [], at: Date.now() }; _diag.rowGeometry = { ...(_diag.rowGeometry || {}), desktop: desktopGeometrySafe(collectRowGeometry().desktop) }; bindDrawerSafeBubbleGuard(dropdownEl);

    // Merged mode reuses the host field; split mode exposes an explicitly focused search.
    let searchField = dropdownEl.querySelector('.select2-search__field')
        || globalSel.parentElement?.querySelector('.select2-search__field');
    /** Always read the live field: Select2 may recreate its search input between opens. */
    const liveSearchField = () => (dropdownEl.querySelector('.select2-search__field')
        || globalSel.parentElement?.querySelector('.select2-search__field')
        || searchField);
    const isGlobalSearching = () => Boolean((liveSearchField()?.value || '').trim());
    // 搜索框与「已挂载的书」必须彻底分开。宿主的多选框把内联搜索框放在**挂载条内部**，
    // 而 Select2 的规则是「搜索框为空时按 Backspace/Delete = 摘掉最后一个已选项」——
    // 表现就是「user人设」标题被打掉几个字、关闭下拉后这本书静默取消挂载。
    // 三层防护：
    //   ① 内联框空着收到 Backspace/Delete 时在捕获阶段吃掉这次按键（宿主拿不到）；
    //   ② 输入框会被 Select2 重建，所以每次都现查，绝不缓存节点；
    //   ③ 兜底：记住打开时的挂载集合，关闭时若变小且用户没做过任何显式挂载动作，就恢复并重发 change。
    const selectionHost = globalSel.parentElement;
    const liveInlineField = () => selectionHost?.querySelector('.select2-selection .select2-search__field') || null;
    // 真机证据（2.35.133 的诊断）：这个框在 SillyTavern 1.19.0 上是一个 textarea 元素
    // （class 为 select2-search__field），不是 input；上一版只认 HTMLInputElement，
    // 拦截一次都没命中。这里两种都接受。
    const isSearchTextField = (el) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    const guardInlineBackspace = (event) => {
        if (event.key !== 'Backspace' && event.key !== 'Delete') return;
        const field = liveInlineField();
        if (!isSearchTextField(field)) return;
        if (event.target !== field && !field.contains(event.target)) return;
        if (String(field.value || '') !== '') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        pushDiagTrace('global-search:inline-backspace-guard=1');
    };
    // 挂在 document 捕获阶段：宿主会重建这个搜索框，绑在外面比绑在节点上更不容易被换掉。
    document.addEventListener('keydown', guardInlineBackspace, true);
    const mountSnapshot = [...globalSel.selectedOptions].map((option) => option);
    let mountTouchedByUser = false;
    const markMountTouch = (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        if (target.closest('.select2-selection__choice__remove')) { mountTouchedByUser = true; return; }
        if (target.closest('.select2-results__option')) mountTouchedByUser = true;
    };
    selectionHost?.addEventListener('click', markMountTouch, true);
    resultsList.addEventListener('click', markMountTouch, true);
    const restoreSilentlyDroppedMounts = () => {
        if (mountTouchedByUser) return 0;
        const missing = mountSnapshot.filter((option) => option.isConnected && !option.selected);
        if (!missing.length) return 0;
        for (const option of missing) option.selected = true;
        pushDiagTrace(`global-mount:restored=${missing.length}`);
        try { $(globalSel).trigger('change'); } catch { /* ignore */ }
        return missing.length;
    };
    let separateSearch = null;
    let onSeparateSearch = null;
    let nativeSearchBox = null;
    let nativeSearchWasHidden = false;
    // 手机上必须用「我们自己的」搜索框：原生 select2 的搜索会把软键盘顶起来，
    // 而且用户会以为在原生板块里搜索（用户 2026-11-30 反馈）。所以手机一律走这条分支。
    const phoneLikeSearch = isPhoneLike();
    if (_latestSettings?.nativeQuickActionsMode === 'split' || phoneLikeSearch) {
        syncSplitGlobalSearch(globalSel);
        separateSearch = document.createElement('input');
        separateSearch.type = 'search';
        separateSearch.className = 'wbo-global-search';
        separateSearch.placeholder = '搜索世界书';
        separateSearch.setAttribute('aria-label', '搜索世界书');
        separateSearch.autocomplete = 'off';
        separateSearch.spellcheck = false;
        const nativeField = searchField;
        nativeSearchBox = nativeField?.closest('.select2-search--dropdown');
        if (nativeSearchBox) {
            nativeSearchWasHidden = nativeSearchBox.hidden;
            nativeSearchBox.hidden = true;
        }
        separateSearch.value = nativeField?.value || '';
        onSeparateSearch = () => {
            if (nativeField) nativeField.value = separateSearch.value;
            if (nativeField) nativeField.dispatchEvent(new Event('input', { bubbles: true }));
            else inst.trigger('query', { term: separateSearch.value });
            pushDiagTrace('global-search:explicit=1');
        };
        separateSearch.addEventListener('input', onSeparateSearch);
        separateSearch.addEventListener('mousedown', (event) => event.stopPropagation());
        resultsWrap.parentElement.insertBefore(separateSearch, resultsWrap);
        pushDiagTrace('global-search:separate=1');
    }
    // 240-groupsource: groups and headings share one immutable classification snapshot.
    const groupSections = orderSectionsForExternalDropdown(_latestClassification?.orderedSections || []);
    let groupsSource = 'classification';
    let usedGroupsFallback = false;
    let groupsSourceMismatch = false;
    let groupsRaw = [];
    let groupsFilteredCount = 0;
    let groupsFilterDropped = false;
    let pillLabelsSource = 'sections';
    const readGroups = () => {
        const pinnedNames = Array.isArray(_latestSettings?.pinnedBooks) ? _latestSettings.pinnedBooks : [];
        const byNameCounts = groupCountsByName(_latestClassification?.byName);
        pillLabelsSource = byNameCounts.size > 0 ? 'byName' : 'sections';
        const raw = groupsRawFromSections(groupSections, {
            pinnedCount: pinnedNames.length,
            pinnedId: SPECIAL_GROUPS.PINNED,
            byNameCounts,
        });
        groupsRaw = raw;
        // 241-nofilter: the ONLY filter is books.length > 0. No mounted/visible/option filter.
        let groups = groupsFromSections(groupSections, {
            pinnedCount: pinnedNames.length,
            pinnedId: SPECIAL_GROUPS.PINNED,
            byNameCounts,
        });
        groupsFilteredCount = groups.length;
        if (groups.length !== raw.length) groupsFilterDropped = true;
        if (groups.length === 0) {
            if (raw.length > 0) {
                // Never let the book-count filter erase a group source: use raw for the bar.
                groups = raw.slice();
                groupsFilterDropped = true;
            } else {
                const heads = [...resultsList.querySelectorAll('li[data-wbo-group-id]')];
                if (heads.length > 0) {
                    groupsSource = 'fromHeads';
                    usedGroupsFallback = true;
                    groupsSourceMismatch = true;
                    groups = groupsFromHeads(heads);
                }
            }
        }
        return groups;
    };
    const defaultGlobalPillId = readGroups()[0]?.id === SPECIAL_GROUPS.PINNED ? SPECIAL_GROUPS.PINNED : SPECIAL_GROUPS.ALL;
    const rememberedPillId = _sessionGlobalPillId
        && (_sessionGlobalPillId === SPECIAL_GROUPS.ALL || readGroups().some((group) => group.id === _sessionGlobalPillId))
        ? _sessionGlobalPillId
        : defaultGlobalPillId;
    _activeGlobalPillId = rememberedPillId;

    const groupHeading = document.createElement('button');
    groupHeading.type = 'button';
    groupHeading.className = 'select2-results__group wbo-dd-group-head wbo-global-group-heading';
    groupHeading.setAttribute('data-wbo-group-id', _activeGlobalPillId);
    groupHeading.setAttribute('data-wbo-dd-group', _activeGlobalPillId);
    groupHeading.hidden = true;
    resultsList.parentElement.insertBefore(groupHeading, resultsList);

    const rowWorldName = (row) => row.querySelector('.wbo-s2-item')?.getAttribute('data-wbo-world')
        || row.querySelector('.wbo-s2-pin-btn')?.getAttribute('data-pin-world')
        || (row.textContent || '').trim();

    /**
     * Build foldable group headings above the rows while the "all" pill is active, matching the
     * ordinary picker's group heads. The global dropdown renders one flat list, so the headings
     * are rebuilt next to the rows and folding hides the rows of that group.
     * Mounted global books float to the very top; pinned books join the favorites group (mounted
     * ones first) and are never repeated outside it.
     * @param {HTMLElement[]} rows
     */
    /**
     * While searching, every rendered row is a hit: collect them into one
     * 「搜索匹配到的世界书」 block (or a single badged row) instead of leaving them flat.
     * Mirrors the ordinary editor dropdown (U5).
     */
    let _lastGlobalSearchSig = '';
    const clearGlobalSearchMatches = () => {
        resultsList.querySelectorAll('.wbo-s2-badge.is-search-match, .wbo-s2-badge.is-search-origin').forEach((el) => el.remove());
        resultsList.querySelectorAll(`li[data-wbo-dd-group="${SEARCH_MATCHES_GROUP_ID}"]`).forEach((el) => el.remove());
        _lastGlobalSearchSig = '';
    };
    const layoutGlobalSearchMatches = (rows) => {
        const sig = `${_activeGlobalPillId}|${rows.length}|${rows.map(rowWorldName).join('|')}`;
        // Select2 rebuilds the result rows on every keystroke, which wipes our head and badges:
        // only trust the signature while the DOM still carries them.
        const headPresent = Boolean(resultsList.querySelector(`li[data-wbo-dd-group="${SEARCH_MATCHES_GROUP_ID}"]`));
        const globalsHeadPresent = Boolean(resultsList.querySelector(`li.select2-results__group[data-wbo-dd-group="${ACTIVE_GLOBAL_SECTION_ID}"]`));
        const badgePresent = Boolean(resultsList.querySelector('[data-wbo-search-badge]'));
        // A search whose hits are ALL mounted globals renders only the globals head, so the
        // 「搜索匹配」 head alone is not a sufficient "our DOM is still there" signal — without
        // this the layout would rebuild itself on every observer tick.
        const domIntact = rows.length === 1 ? badgePresent : (headPresent || globalsHeadPresent);
        if (sig === _lastGlobalSearchSig && domIntact) return false;
        clearGlobalSearchMatches();
        _lastGlobalSearchSig = sig;
        if (rows.length === 0) return false;
        for (const row of rows) {
            const right = row.querySelector('.wbo-s2-right');
            if (!(right instanceof HTMLElement)) continue;
            const groupName = _latestClassification?.byName?.get(rowWorldName(row))?.groupName || '未分组';
            // The template already prints the group name in some views; never double it.
            const shown = [...right.querySelectorAll('.wbo-s2-badge')].map((badge) => badge.textContent.trim());
            if (!shown.includes(groupName) && !right.querySelector('.is-search-origin')) {
                const origin = document.createElement('span');
                origin.className = 'wbo-s2-badge is-search-origin';
                origin.textContent = groupName;
                right.prepend(origin);
            }
        }
        if (rows.length === 1) {
            // 只有一条命中时不再叠「搜索匹配到的世界书」徽章：书名旁边已经够挤（原本分组 + 收藏按钮），
            // 再加一块会把名字挤成三四行。行上留标记，供 domIntact 判据使用。
            rows[0].setAttribute('data-wbo-search-badge', '1');
            return true;
        }
        // Two or more hits: one block title on top, and no per-row 搜索匹配到的世界书 badge.
        for (const row of rows) row.querySelector('.wbo-s2-right > .is-search-match')?.remove();
        // 已开启的全局世界书 块在搜索期间也必须存在（否则用户看到的是"全局搜索把当前全局书标题删了"）。
        // 与不搜索时同口径：全局块永远第一，命中的全局书归进它，其余命中归进「搜索匹配到的世界书」。
        const mountedNames = readMountedNames();
        const mountedHitRows = rows.filter((row) => mountedNames.has(rowWorldName(row)));
        const otherHitRows = mountedHitRows.length > 0 ? rows.filter((row) => !mountedHitRows.includes(row)) : rows;
        if (mountedHitRows.length > 0) {
            const globalsHead = document.createElement('li');
            globalsHead.className = 'select2-results__group wbo-dd-group-head wbo-global-group-head';
            globalsHead.setAttribute('role', 'presentation');
            globalsHead.setAttribute('data-wbo-dd-group', ACTIVE_GLOBAL_SECTION_ID);
            globalsHead.setAttribute('data-wbo-group-id', ACTIVE_GLOBAL_SECTION_ID);
            globalsHead.setAttribute('data-wbo-group-label', '已开启的全局世界书');
            globalsHead.setAttribute('data-wbo-group-count', String(mountedHitRows.length));
            globalsHead.textContent = `已开启的全局世界书 (${mountedHitRows.length})`;
            resultsList.insertBefore(globalsHead, resultsList.firstElementChild);
            for (const row of mountedHitRows) resultsList.insertBefore(row, globalsHead.nextSibling);
        }
        if (otherHitRows.length === 0) return true;
        const head = document.createElement('li');
        head.className = 'select2-results__group wbo-dd-group-head wbo-global-group-head wbo-search-matches-head';
        head.setAttribute('role', 'presentation');
        head.setAttribute('data-wbo-dd-group', SEARCH_MATCHES_GROUP_ID);
        head.setAttribute('data-wbo-group-id', SEARCH_MATCHES_GROUP_ID);
        head.setAttribute('data-wbo-group-label', '搜索匹配到的世界书');
        head.setAttribute('data-wbo-group-count', String(otherHitRows.length));
        head.textContent = `搜索匹配到的世界书 (${otherHitRows.length})`;
        resultsList.insertBefore(head, otherHitRows[0]);
        return true;
    };

    /** One source for the 「N 本已全局，位于全局分组」 note (all view + isolated favorites). */
    const pinnedGlobalsNote = () => {
        const pinnedFromSettings = new Set(_latestSettings?.pinnedBooks || []);
        const mountedPinnedFromSettings = [...readMountedNames()].filter((name) => pinnedFromSettings.has(name)).length;
        return Math.max(mountedPinnedCountForNote, mountedPinnedFromSettings);
    };
    let mountedPinnedCountForNote = 0;

    // 248 / ②: 合成块默认折叠，但当前胶囊本身默认展开（无保存键时）。渲染与点击共用这一份。
    const foldStateFor = (gid) => {
        const isolatedView = _activeGlobalPillId !== SPECIAL_GROUPS.ALL;
        const savedFold = readDropdownGroupFold(gid, { isolated: isolatedView });
        if (savedFold !== undefined) return Boolean(savedFold);
        if (isolatedView && gid === _activeGlobalPillId) return false;
        return gid === ACTIVE_GLOBAL_SECTION_ID || gid === SPECIAL_GROUPS.PINNED;
    };
    const layoutGlobalGroupRows = (rows) => {
        resultsList.querySelectorAll('li.wbo-global-group-head').forEach((head) => head.remove());
        for (const row of rows) {
            row.classList.remove('wbo-global-group-collapsed', 'wbo-dd-forced-hidden');
            delete row.dataset.wboFoldRowGroup;
        }
        const searching = isGlobalSearching();
        if (searching) {
            layoutGlobalSearchMatches(rows);
            return;
        }
        if (_lastGlobalSearchSig !== '') clearGlobalSearchMatches();

        // Same snapshot read by readGroups(): one classification pass per open, no option/mounted
        // derivation, and headings and pills can never disagree about the source.
        const sections = groupSections;
        const mountedNames = readMountedNames();
        const buckets = new Map();
        const pinnedRows = [];
        const mountedRows = [];
        let mountedPinnedCount = 0;
        for (const row of rows) {
            const name = rowWorldName(row);
            const meta = _latestClassification.byName.get(name);
            if (!meta) continue;
            const isMounted = mountedNames.has(name);
            // A book that is both pinned and mounted shows up once, in the globals block only,
            // while the favorites header keeps counting it.
            if (meta.isPinned && isMounted) {
                mountedRows.push(row);
                mountedPinnedCount += 1;
                continue;
            }
            if (meta.isPinned) {
                pinnedRows.push(row);
                continue;
            }
            if (isMounted) {
                mountedRows.push(row);
                continue;
            }
            const gid = meta.groupId || SPECIAL_GROUPS.UNGROUPED;
            const bucket = buckets.get(gid);
            if (bucket) bucket.push(row);
            else buckets.set(gid, [row]);
        }
        const orderedIds = sections.map((section) => section.id).filter((id) => buckets.has(id));
        for (const gid of buckets.keys()) {
            if (!orderedIds.includes(gid)) orderedIds.push(gid);
        }
        const sectionName = (gid) => sections.find((section) => section.id === gid)?.name
            || (gid === SPECIAL_GROUPS.UNGROUPED ? '未分组' : gid);
        const appendGroup = (gid, label, groupRows, { count = groupRows.length, note = '', allowEmpty = false, emptyText = '' } = {}) => {
            if (groupRows.length === 0 && !allowEmpty) return;
            const collapsed = foldStateFor(gid);
            const head = document.createElement('li');
            head.className = 'select2-results__group wbo-dd-group-head wbo-global-group-head';
            head.setAttribute('role', 'presentation');
            head.setAttribute('data-wbo-dd-group', gid);
            head.setAttribute('data-wbo-group-id', gid);
            head.setAttribute('data-wbo-group-label', label);
            head.setAttribute('data-wbo-group-count', String(count));
            head.setAttribute('title', '点击展开或折叠该分组');
            head.textContent = `${label} (${count})`;
            if (note) {
                const noteEl = document.createElement('span');
                noteEl.className = 'wbo-dd-group-note';
                noteEl.textContent = note;
                head.appendChild(noteEl);
            }
            syncFoldControl(head, collapsed);
            resultsList.append(head);
            if (groupRows.length === 0 && emptyText && !collapsed) {
                // 248 / ③: 空 body 必须给一行中性文案，绝不留空。
                const empty = document.createElement('li');
                empty.className = 'wbo-dd-empty';
                empty.setAttribute('role', 'presentation');
                empty.setAttribute('data-wbo-empty', '1');
                empty.textContent = emptyText;
                resultsList.append(empty);
            }
            for (const row of groupRows) {
                row.classList.toggle('wbo-global-group-collapsed', collapsed);
                row.classList.toggle('wbo-dd-forced-hidden', collapsed);
                row.dataset.wboFoldRowGroup = gid;
                resultsList.append(row);
            }
        };
        mountedPinnedCountForNote = mountedPinnedCount;
        if (mountedRows.length > 0) appendGroup(ACTIVE_GLOBAL_SECTION_ID, '已开启的全局世界书', mountedRows);
        if (_activeGlobalPillId !== SPECIAL_GROUPS.ALL) {
            // Mounted books stay available even while another pill is filtered or folded.
            const isolatedCollapsed = isDropdownGroupCollapsed(_activeGlobalPillId, { isolated: true, activePill: _activeGlobalPillId });
            for (const row of rows) {
                if (mountedRows.includes(row)) {
                    row.removeAttribute('data-wbo-pill-row');
                    continue;
                }
                // Marks the entered group's rows: the group title is parked right above them.
                row.setAttribute('data-wbo-pill-row', '1');
                row.classList.toggle('wbo-global-group-collapsed', isolatedCollapsed);
                row.classList.toggle('wbo-dd-forced-hidden', isolatedCollapsed);
                row.dataset.wboFoldRowGroup = _activeGlobalPillId;
                resultsList.append(row);
            }
            enforceSelect2GroupOrder(resultsList);
            return;
        }
        for (const row of rows) row.removeAttribute('data-wbo-pill-row');
        // Favorites follow the saved fold state here; the header counts pinned+mounted books too.
        // Recompute the "both pinned and mounted" count from the live sets: the classification can
        // lag behind a star click, and then the head lost its 「X 本已全局，位于全局分组」 note.
        const mountedPinnedTotal = pinnedGlobalsNote();
        const pinnedTotal = pinnedRows.length + mountedPinnedTotal;
        if (pinnedTotal > 0) {
            appendGroup(SPECIAL_GROUPS.PINNED, '已收藏', pinnedRows, {
                count: pinnedRows.length,
                note: mountedPinnedTotal > 0 ? `${mountedPinnedTotal} 本已全局，位于全局分组` : '',
                allowEmpty: true,
                emptyText: '暂无其他收藏世界书',
            });
        }
        for (const gid of orderedIds) appendGroup(gid, sectionName(gid), buckets.get(gid));
        enforceSelect2GroupOrder(resultsList);
        // Sticky order: the group the user is inside must paint above the blocks above it. Applied
        // here as well because Select2 rebuilds this list after `syncResults` has run.
        [...resultsList.querySelectorAll('li.select2-results__group, .wbo-global-heading-slot')]
            .forEach((head, index) => { head.style.zIndex = String(10 + index); });
        // 240-groupsource: if the classification snapshot was empty but headings were inserted,
        // the headings are the only truth left. Rebuild the bar from their data-wbo-group-id.
        if ((!barEl || barEl.hidden)
            && resultsList.querySelectorAll('li[data-wbo-group-id]').length >= 2) {
            const groups = readGroups();
            if (groups.length >= 2) renderBar();
        }
    };

    /** 搜索或重建后行模板可能丢掉「当前角色」徽章；这里按分类结果幂等补齐/移除。 */
    const ensureCurrentCharBadges = (rows) => {
        try {
            const avatar = getCurrentCharacterAvatar?.();
            for (const row of rows) {
                const right = row.querySelector('.wbo-s2-right');
                if (!(right instanceof HTMLElement)) continue;
                const meta = _latestClassification?.byName?.get(rowWorldName(row));
                const isCurrent = Boolean(avatar && meta?.charOwners?.some((owner) => owner?.avatar === avatar));
                const existing = right.querySelector('.is-current-char');
                if (isCurrent && !existing) {
                    const badge = document.createElement('span');
                    badge.className = 'wbo-s2-badge is-current-char';
                    badge.textContent = '当前角色';
                    right.prepend(badge);
                } else if (!isCurrent && existing) {
                    existing.remove();
                }
            }
        } catch { /* ignore */ }
    };

    const syncResults = () => {
        ensureSelect2RowsHavePinBtn(resultsList);
        const rows = [...resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)')];
        const searchingNow = isGlobalSearching();
        const mountedNames = readMountedNames();
        for (const row of rows) {
            const name = rowWorldName(row);
            const meta = _latestClassification.byName.get(name);
            row.classList.toggle('wbo-dd-pin-hidden', !searchingNow && !mountedNames.has(name) && !matchesGlobalDropdownGroup(meta, _activeGlobalPillId));
        }
        layoutGlobalGroupRows(rows);
        ensureCurrentCharBadges(rows);
        const group = _activeGlobalPillId === SPECIAL_GROUPS.PINNED
            ? { id: SPECIAL_GROUPS.PINNED, name: '已收藏' }
            : (_latestClassification.orderedSections || []).find((section) => section.id === _activeGlobalPillId);
        const searching = isGlobalSearching();
        const activeFoldSaved = _activeGlobalPillId !== SPECIAL_GROUPS.ALL
            ? readDropdownGroupFold(_activeGlobalPillId, { isolated: true })
            : undefined;
        // 当前胶囊默认展开（无保存键）；只有用户在该视图里手动折叠过才收起。
        const collapsed = Boolean(!searching && _activeGlobalPillId !== SPECIAL_GROUPS.ALL
            && activeFoldSaved !== undefined && Boolean(activeFoldSaved));
        // The entered group's title normally sits above the whole list. When the
        // 「已开启的全局世界书」 block is present that reads as
        // 「文风 → 已开启的全局世界书 → 全局那几本 → 文风那几本」, so the title is parked INSIDE the
        // list, right under the globals block (it stays the same clickable fold control).
        const headingHost = resultsList.parentElement;
        const globalsHead = resultsList.querySelector(`li.select2-results__group[data-wbo-dd-group="${ACTIVE_GLOBAL_SECTION_ID}"]`);
        if (group && globalsHead && _activeGlobalPillId !== SPECIAL_GROUPS.ALL && !searching) {
            let slot = headingHost.querySelector(':scope > .wbo-global-heading-slot')
                || resultsList.querySelector(':scope > .wbo-global-heading-slot');
            if (!(slot instanceof HTMLElement)) {
                slot = document.createElement('li');
                slot.className = 'wbo-global-heading-slot';
                slot.setAttribute('role', 'presentation');
            }
            if (!slot.contains(groupHeading)) slot.append(groupHeading);
            // Directly above the entered group's own rows (marked in the last rebuild). Inserting
            // after the whole globals block put the title BELOW the globals rows but also below the
            // group's rows; the anchor row keeps it between them.
            const firstGroupRow = resultsList.querySelector('li[data-wbo-pill-row="1"]');
            if (firstGroupRow) resultsList.insertBefore(slot, firstGroupRow);
            else {
                let anchor = globalsHead.nextElementSibling;
                while (anchor && !(anchor instanceof HTMLElement && anchor.classList.contains('select2-results__group'))) {
                    anchor = anchor.nextElementSibling;
                }
                if (anchor && anchor !== slot) resultsList.insertBefore(slot, anchor);
                else resultsList.append(slot);
            }
        } else if (groupHeading.parentElement !== headingHost) {
            headingHost.insertBefore(groupHeading, resultsList);
            // Leaving the group: the wrapper li has no content left. A sticky empty li would
            // still take part in the z-index ladder, so drop it.
            resultsList.querySelectorAll(':scope > li.wbo-global-heading-slot').forEach((slot) => {
                if (!slot.querySelector('.wbo-global-group-heading')) slot.remove();
            });
        }
        // When the globals block is present the entered group's title is rendered inside the list
        // (below the globals block), so the outside heading must not show — otherwise it visually
        // reads as 「文风 → 已开启的全局世界书 → …」.
        groupHeading.hidden = !group || searching;
        groupHeading.textContent = group?.name || '';
        groupHeading.dataset.wboGroupLabel = group?.name || '';
        const activeRows = rows.filter((row) => row.dataset.wboPillRow === '1'
            && !mountedNames.has(rowWorldName(row))
            && matchesGlobalDropdownGroup(_latestClassification.byName.get(rowWorldName(row)), _activeGlobalPillId));
        groupHeading.dataset.wboGroupCount = String(activeRows.length);
        if (group) groupHeading.append(' (' + activeRows.length + ')');
        if (group?.id === SPECIAL_GROUPS.PINNED) {
            const noteCount = pinnedGlobalsNote();
            if (noteCount > 0) {
                const noteEl = document.createElement('span');
                noteEl.className = 'wbo-dd-group-note';
                noteEl.textContent = `${noteCount} 本已全局，位于全局分组`;
                groupHeading.appendChild(noteEl);
            }
        }
        groupHeading.setAttribute('data-wbo-dd-group', _activeGlobalPillId);
        if (group && !searching) syncFoldControl(groupHeading, collapsed);
        resultsList.querySelectorAll('[data-wbo-isolated-empty]').forEach((node) => node.remove());
        if (group?.id === SPECIAL_GROUPS.PINNED && !activeRows.length && !collapsed && !searching) {
            const empty = document.createElement('li');
            empty.className = 'wbo-dd-empty';
            empty.dataset.wboIsolatedEmpty = '1';
            empty.textContent = '暂无其他收藏世界书';
            resultsList.append(empty);
        }
        resultsList.classList.remove('wbo-global-results-collapsed');
        for (const row of rows) {
            // 搜索态强制展开（W2）：命中的行永远不带任何折叠/胶囊隐藏类。
            if (searching) {
                row.classList.remove('wbo-global-group-collapsed');
                row.classList.remove('wbo-dd-forced-hidden');
                row.classList.remove('wbo-dd-pin-hidden');
                row.style.removeProperty('display');
                continue;
            }
            if (group && !mountedNames.has(rowWorldName(row))) row.classList.toggle('wbo-global-group-collapsed', collapsed);
            if (group && !collapsed && row.dataset.wboPillRow === '1' && matchesGlobalDropdownGroup(_latestClassification?.byName?.get(rowWorldName(row)), _activeGlobalPillId)) {
                row.classList.remove('wbo-dd-forced-hidden', 'wbo-dd-pin-hidden');
                row.style.removeProperty('display');
            }
        }
        enforceSelect2GroupOrder(resultsList);
        // Every head is sticky at top:0; the one that must win is the group the user is scrolling
        // inside. Painting order follows z-index, so later heads get a higher one.
        [...resultsList.querySelectorAll('li.select2-results__group, .wbo-global-heading-slot')]
            .forEach((head, index) => { head.style.zIndex = String(10 + index); });
        // Remember the geometry now: the report is usually exported after the dropdown closed,
        // and an empty probe is how four previous R-01 reports proved nothing.
        const typography = syncDropdownTypography(resultsList,
            resultsList.querySelector('.wbo-global-group-head') || (!groupHeading.hidden ? groupHeading : null), dropdownEl);
        if (typography) updateDropdownInstance(instance, { typography });
        fitBookLabels(resultsList);
        applyDesktopResultsFit(resultsList, scrollOcclusion.refresh);
        if (_activeGlobalPillId !== SPECIAL_GROUPS.ALL && !searching) {
            const pillRows = rows.filter((row) => row.dataset.wboPillRow === '1'
                && matchesGlobalDropdownGroup(_latestClassification?.byName?.get(rowWorldName(row)), _activeGlobalPillId));
            _diag.isolatedExpand = {
                gid: _activeGlobalPillId,
                rowsExpected: pillRows.length,
                rowsVisible: pillRows.filter((row) => row.getClientRects().length).length,
                hiddenBy: collapsed ? 'collapsed' : '',
            };
        }
        recordStickyProbe('global', resultsList);
        observer.takeRecords();
    };
    const foldGroups = () => [
        { id: ACTIVE_GLOBAL_SECTION_ID, label: '已开启的全局世界书' },
        { id: SPECIAL_GROUPS.PINNED, label: '已收藏' },
        ...groupSections.map((section) => ({ id: section.id, label: section.name })),
    ];
    const unbindFold = captureSelect2Fold(dropdownEl, foldGroups, ({ head, gid, level }) => {
        const fold = { hits: 0, misses: 0, ..._diag.dropdownInstances?.[instance]?.fold, lastLevel: level, lastGid: gid };
        if (!gid) {
            updateDropdownInstance(instance, { fold: { ...fold, misses: fold.misses + 1 } });
            return;
        }
        if (level === 3 && !head.matches('.wbo-dd-group-head')) head.classList.add('wbo-fold-shadowed');
        const isolatedFold = _activeGlobalPillId !== SPECIAL_GROUPS.ALL;
        const collapsedNow = setDropdownGroupCollapsed(gid, !foldStateFor(gid), { isolated: isolatedFold, user: true });
        resultsList.dataset.wboHeightAction = collapsedNow ? 'collapse' : 'expand';
        syncResults();
        delete resultsList.dataset.wboHeightAction;
        const newHead = dropdownEl.querySelector(`.wbo-dd-group-head[data-wbo-dd-group="${CSS.escape(gid)}"]:not([hidden])`);
        const rows = [...resultsList.querySelectorAll(`[data-wbo-fold-row-group="${CSS.escape(gid)}"]`)];
        const { rowsFullyVisible, ...visibility } = measureFoldRows(resultsList, rows);
        const foldResult = { gid, ...visibility };
        const cap = resultsList._wboDesktopFit;
        updateDropdownInstance(instance, {
            fold: { ...fold, hits: fold.hits + 1 },
            foldResult,
            foldStates: trackFoldState(_diag.dropdownInstances?.[instance]?.foldStates, _activeGlobalPillId, gid, collapsedNow,
                { ...foldResult, rowsFullyVisible, px: cap?.px, pxEffective: cap?.pxEffective }),
            headIcon: newHead ? sampleFoldIcon(newHead) : null,
        });
    }, isGlobalSearching);

    const refreshResults = () => {
        if (searchField) searchField.dispatchEvent(new Event('input', { bubbles: true }));
        else inst.trigger?.('query', { term: '' });
        syncResults();
    };

    let barEl;
    let pillScrollEl;
    let disposeBar;
    const pillScrollRestoreTimers = [];
    const cancelPillScrollRestore = () => {
        for (const timer of pillScrollRestoreTimers.splice(0)) clearTimeout(timer);
    };
    const renderBar = () => {
        const groups = readGroups();
        if (_activeGlobalPillId === SPECIAL_GROUPS.PINNED && !groups.some((group) => group.id === SPECIAL_GROUPS.PINNED)) {
            groups.unshift({ id: SPECIAL_GROUPS.PINNED, label: '已收藏' });
        }
        if (!groups.some((group) => group.id === _activeGlobalPillId)) _activeGlobalPillId = SPECIAL_GROUPS.ALL;
        const scrollLeft = pillScrollEl?.scrollLeft ?? readBarScroll();
        disposeBar?.();
        barEl?.remove();
        const built = createDropdownFilterBar(groups, _activeGlobalPillId, 'wbo-global-dd-bar', { namesOnly: true });
        barEl = built.barEl;
        pillScrollEl = built.scrollEl;
        disposeBar = built.dispose;
        // Global selector keeps its own horizontal memory (never shares the editor's field).
        pillScrollEl.addEventListener('scroll', () => {
            if (pillScrollEl && pillScrollEl.clientWidth > 0) {
                writeBarScroll(pillScrollEl.scrollLeft);
                scheduleOpenSnapshot(instance, { root: dropdownEl, bar: barEl, list: resultsList });
            }
        }, { passive: true });
        const rawCount = groupsRaw.length;
        barEl.hidden = Math.max(rawCount, groups.length) < 2;
        dropdownEl.dataset.wboGroupsSource = groupsSource;
        dropdownEl.dataset.wboPillLabelsSource = pillLabelsSource;
        dropdownEl.dataset.wboGroupsMismatch = groupsSourceMismatch ? '1' : '0';
        dropdownEl.dataset.wboGroupsRaw = String(rawCount);
        dropdownEl.dataset.wboGroupsFiltered = String(groupsFilteredCount);
        dropdownEl.dataset.wboGroupsFilterDropped = groupsFilterDropped ? '1' : '0';
        dropdownEl.dataset.wboBarHiddenReason = barEl.hidden
            ? (groups.length === 0 ? 'noGroups' : groups.length === 1 ? 'oneGroup' : 'hidden')
            : '';
        barEl.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        barEl.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const button = ev.target instanceof Element ? ev.target.closest('[data-wbo-pill]') : null;
            if (!button) return;
            cancelPillScrollRestore();
            ev.preventDefault();
            // Per-pill scroll memory: leaving 文风 at its bottom must not drag 剧情 to the bottom
            // too — save the position of the pill being left, restore the one being entered.
            const leavingPill = _activeGlobalPillId;
            const host = findScrollableListEl(resultsList, resultsList.closest('.select2-dropdown') || resultsList.parentElement);
            if (host && host.clientHeight > 0) {
                _dropdownMemory.scrollTopByGroup['g:' + leavingPill] = host.scrollTop;
            }
            const id = button.getAttribute('data-wbo-pill') || SPECIAL_GROUPS.ALL;
            _activeGlobalPillId = id === _activeGlobalPillId ? SPECIAL_GROUPS.ALL : id;
            _sessionGlobalPillId = _activeGlobalPillId;
            if (_activeGlobalPillId !== SPECIAL_GROUPS.ALL && (_activeGlobalPillId === SPECIAL_GROUPS.PINNED || !manualFoldSet(true).has(_activeGlobalPillId))) {
                setDropdownGroupCollapsed(_activeGlobalPillId, false, { isolated: true });
            }
            barEl.querySelectorAll('[data-wbo-pill]').forEach((pill) => {
                const active = pill.getAttribute('data-wbo-pill') === _activeGlobalPillId;
                pill.classList.toggle('is-active', active);
                pill.setAttribute('aria-pressed', String(active));
            });
            refreshResults();
            const enteredPill = _activeGlobalPillId;
            const rememberedTop = _dropdownMemory.scrollTopByGroup['g:' + enteredPill] ?? 0;
            let restoredHost = null;
            let restoredTop = 0;
            let userScrolled = false;
            const restorePillScroll = () => {
                if (userScrolled || enteredPill !== _activeGlobalPillId || !resultsList.isConnected) return;
                const targetHost = findScrollableListEl(resultsList, resultsList.closest('.select2-dropdown') || resultsList.parentElement);
                if (!targetHost) return;
                const max = Math.max(0, targetHost.scrollHeight - targetHost.clientHeight);
                if (targetHost === restoredHost && Math.abs(targetHost.scrollTop - Math.min(restoredTop, max)) > 1) {
                    userScrolled = true;
                    return;
                }
                targetHost.scrollTop = Math.min(rememberedTop, max);
                restoredHost = targetHost;
                restoredTop = targetHost.scrollTop;
            };
            restorePillScroll();
            // Allow a delayed rebuild to settle without overwriting a scroll after the pill click.
            pillScrollRestoreTimers.push(setTimeout(restorePillScroll, 0), setTimeout(restorePillScroll, 70));
        });
        const insertion = ensureDropdownBar(dropdownEl, barEl, globalSel);
        storeDropdownBarCheck(dropdownEl, insertion, instance);
        dropdownEl.dataset.wboGroupsFallback = usedGroupsFallback ? '1' : '0';
        const restoreBarScroll = () => {
            if (!pillScrollEl || !pillScrollEl.isConnected || !pillScrollEl.clientWidth) return;
            const max = Math.max(0, pillScrollEl.scrollWidth - pillScrollEl.clientWidth);
            pillScrollEl.scrollLeft = Math.max(0, Math.min(scrollLeft, max));
        };
        restoreBarScroll();
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreBarScroll);
        else setTimeout(restoreBarScroll, 0);
    };

    const observer = new MutationObserver(syncResults);
    observer.observe(resultsList, { childList: true });
    // Mounting/unmounting a book while the dropdown is open must re-bucket right away; otherwise
    // the freshly mounted books keep sitting under 已收藏 / their old group until a reopen.
    let mountSyncFrame = null;
    const scheduleMountSync = () => {
        if (mountSyncFrame !== null) cancelAnimationFrame(mountSyncFrame);
        mountSyncFrame = requestAnimationFrame(() => {
            mountSyncFrame = null;
            try { refreshResults(); } catch { /* ignore */ }
            syncResults();
        });
    };
    globalSel.addEventListener('change', scheduleMountSync);
    const onResultsOptionClick = (ev) => {
        const row = ev.target instanceof Element
            ? ev.target.closest('li.select2-results__option:not(.select2-results__option--group)')
            : null;
        if (row) scheduleMountSync();
    };
    dropdownEl.addEventListener('click', onResultsOptionClick, true);
    const unbindPin = bindSelect2PinHandlers(resultsList, () => {
        renderBar();
        refreshResults();
    });
    const syncForeignPin = (event) => {
        if (event.detail?.source !== 'foreign') return;
        renderBar();
        refreshResults();
    };
    window.addEventListener('wbo:pin-changed', syncForeignPin);
    renderBar();
    refreshResults();
    // C1 rebuiltAfterOpen: third-party scripts sometimes replace the dropdown's children right
    // after opening. Re-mount our bar once; never rebuild the host rows.
    let structureRebuilt = false;
    const structureObserver = new MutationObserver(() => {
        if (structureRebuilt || !dropdownEl.isConnected) return;
        const currentBar = dropdownEl.querySelector('.wbo-global-dd-bar');
        if (currentBar && currentBar.parentElement?.closest('.select2-dropdown') === dropdownEl) return;
        structureRebuilt = true;
        renderBar();
        recordDropdownSnapshot(globalSel, 'open', { rebuilt: true });
    });
    structureObserver.observe(dropdownEl, { childList: true, subtree: true });

    // While this dropdown is open, a click inside the drawer (创建/删除/其它控件) makes the host's
    // unpinned-drawer closer fire and the whole drawer disappears — the first time only. Put the
    // drawer back once, and only for clicks that landed inside the drawer itself.
    const wiDrawer = document.getElementById('WorldInfo');
    let pointerInsideDrawer = false;
    let drawerKeptOpen = false;
    const onDocPointerForDrawer = (event) => {
        const target = event.target instanceof Element ? event.target : null;
        pointerInsideDrawer = Boolean(target && wiDrawer && wiDrawer.contains(target));
    };
    let drawerGuard = null;
    /** @type {Array<ReturnType<typeof setTimeout>>} */
    const drawerRestoreTimers = [];
    if (wiDrawer) {
        document.addEventListener('pointerdown', onDocPointerForDrawer, true);
        drawerGuard = new MutationObserver(() => {
            if (drawerKeptOpen || !pointerInsideDrawer) return;
            const closed = wiDrawer.classList.contains('closedDrawer')
                || !wiDrawer.classList.contains('openDrawer');
            if (!closed) return;
            drawerKeptOpen = true;
            wiDrawer.classList.add('openDrawer');
            wiDrawer.classList.remove('closedDrawer');
            pushDiagTrace('drawer:kept-open');
        });
        drawerGuard.observe(wiDrawer, { attributes: true, attributeFilter: ['class'] });
        // The host's outside-click closer fires while the opening click is still settling, i.e.
        // before the observer above is attached. Re-check shortly after opening.
        const restoreIfClosed = (stage) => {
            if (drawerKeptOpen || !wiDrawer.isConnected) return;
            const closed = wiDrawer.classList.contains('closedDrawer')
                || !wiDrawer.classList.contains('openDrawer');
            if (!closed) return;
            drawerKeptOpen = true;
            wiDrawer.classList.add('openDrawer');
            wiDrawer.classList.remove('closedDrawer');
            pushDiagTrace(`drawer:kept-open@${stage}`);
        };
        drawerRestoreTimers.push(
            setTimeout(() => restoreIfClosed('30'), 30),
            setTimeout(() => restoreIfClosed('120'), 120),
            setTimeout(() => restoreIfClosed('260'), 260),
        );
    }

    const cleanupGlobal = () => {
        delete dropdownEl._wboRefreshSurface;
        scrollOcclusion.dispose();
        cancelPillScrollRestore();
        releaseSurface();
        dropdownEl.style.removeProperty('--wbo-dropdown-book-size');
        disposeBar?.();
        separateSearch?.removeEventListener('input', onSeparateSearch);
        separateSearch?.remove();
        if (nativeSearchBox) nativeSearchBox.hidden = nativeSearchWasHidden;
        // Before unwiring: a book that vanished without any explicit mount/unmount action is put
        // back and the change re-fired, so closing the dropdown can never unmount anything silently.
        restoreSilentlyDroppedMounts();
        document.removeEventListener('keydown', guardInlineBackspace, true);
        selectionHost?.removeEventListener('click', markMountTouch, true);
        resultsList.removeEventListener('click', markMountTouch, true);
        drawerGuard?.disconnect();
        for (const timer of drawerRestoreTimers.splice(0)) clearTimeout(timer);
        document.removeEventListener('pointerdown', onDocPointerForDrawer, true);
        observer.disconnect();
        structureObserver.disconnect();
        unbindPin();
        if (mountSyncFrame !== null) cancelAnimationFrame(mountSyncFrame);
        mountSyncFrame = null;
        globalSel.removeEventListener('change', scheduleMountSync);
        dropdownEl.removeEventListener('click', onResultsOptionClick, true);
        unbindFold();
        window.removeEventListener('wbo:pin-changed', syncForeignPin);
        dropdownEl.querySelectorAll('.wbo-fold-shadowed').forEach((head) => head.classList.remove('wbo-fold-shadowed'));
        resultsList.querySelectorAll('li.wbo-global-group-head').forEach((head) => head.remove());
        groupHeading.remove();
        resultsList.classList.remove('wbo-global-results-collapsed');
        barEl?.remove();
    };
    // Cleanup is owned by the dropdown instance, not by the select element (239-barhome).
    cleanupGlobal.selectEl = globalSel;
    _openGlobalDropdownCleanups.set(dropdownEl, cleanupGlobal);
    // Structure-only marker: diagnostics count how many global selects we have actually decorated.
    globalSel.setAttribute('data-wbo-global-decorated', '1');
}

/**
 * Synchronously assert our custom optgroups on the worldbook editor before opening.
 */
function syncEditorBeforeOpen() {
    if (_isApplying || !_latestClassification || !_latestSettings) return;
    const selectEl = document.getElementById('world_editor_select');
    if (!selectEl) return;
    const hasForeign = Boolean(selectEl.querySelector('optgroup:not([data-wbo-group])'));
    if (!hasForeign) {
        const curSig = computeSelectSignature(selectEl, _editorDetachedMap, _latestClassification, _latestSettings, 'editor');
        if (curSig === _lastEditorSignature) return;
    }
    _isApplying = true;
    try {
        _lastEditorSignature = null;
        applyEditorWorldSelectFilter(_latestClassification, _latestSettings, { skipSelectionSync: true });
    } finally {
        _editorSelectObserver?.takeRecords();
        _isApplying = false;
    }
}

/** @type {WeakMap<HTMLElement, MutationObserver>} */
let _observersActive = false;
let _enhancedSearchKeyboardIntent = false;

/**
 * 本生命周期（一次 start…stop）内所有 document / window 级监听的统一作废开关（AGENTS §21）。
 * 之前这些监听是函数内闭包，`stopNativeObservers()` 拿不到引用 → `onDisable` 之后仍在收事件
 * （CDP 实测：document 8 条 + window 5 条）。一律用 `{ capture, signal }` 注册，stop 时 `abort()`。
 * @type {AbortController | null}
 */
let _lifecycle = null;

function enhanceCustomDropdownPopover(containerEl) {
    _diag.lastRenderPath = 'enhanced-script';
    if (!containerEl || !containerEl.isConnected) return;
    if (containerEl.dataset.wboEnhancing === '1') return;

    markIfPersistentPopover(containerEl);
    ensureEnhancedContainerObserver(containerEl);
    containerEl.dataset.wboEnhancing = '1';
    let observedHost = null;
    try {
    const detectedRole = detectEnhancedPopoverRole(containerEl);
    syncEnhancedHostTheme(containerEl, Boolean(detectedRole));
    containerEl._wboReleaseResultsSurface?.refresh();
    containerEl.querySelectorAll('.wbo-enhanced-sticky').forEach(toolbar => paintDropdownToolbarSurface(containerEl, toolbar));
    if (detectedRole) document.querySelectorAll('.gr-select2-display[data-gr-select-id="world_info"], .gr-select2-display[data-gr-select-id="world_editor_select"]')
        .forEach((element) => syncEnhancedHostTheme(element));
    if (!detectedRole) {
        containerEl._wboReleaseResultsSurface?.();
        delete containerEl._wboReleaseResultsSurface;
        if (containerEl.dataset.wboSourceRole === 'preset' && _latestSettings?.adaptEnhancedPresetGroups === true
            && document.querySelector(ENHANCED_STYLE_SELECTOR)) {
            enhancePresetDropdownGroups(containerEl);
            return;
        }
        clearEnhancedPresetGroups(containerEl);
        containerEl._wboPopState?.cancelRestore?.();
        unbindDrawerSafeBubbleGuard(containerEl);
        delete containerEl.dataset.wboPopoverRole;
        delete containerEl.dataset.wboPopoverReady;
        delete containerEl.dataset.wboEditingWorld;
        delete containerEl.dataset.wboChatAvatar;
        delete containerEl.dataset.wboTitleSig;
        delete containerEl.dataset.wboGlobalSig;
        delete containerEl.dataset.wboEnhancedStyle;
        containerEl.querySelectorAll('.wbo-pop-filter-bar').forEach((el) => el.remove());
        containerEl.querySelector('.wbo-enhanced-picker-clear')?.remove();
        containerEl.querySelectorAll('.wbo-enhanced-clear-option').forEach((row) => row.classList.remove('wbo-enhanced-clear-option'));
        containerEl.querySelectorAll('.wbo-enhanced-sticky').forEach((el) => el.replaceWith(...el.children));
        containerEl.querySelectorAll('.wbo-pop-search').forEach((el) => el.remove());
        containerEl.querySelectorAll('[data-wbo-editing-badge]').forEach((el) => el.remove());
        containerEl._wboOnPinChanged = undefined;
        delete containerEl._wboPopState;
        return;
    }
    bindDrawerSafeBubbleGuard(containerEl);
    // Keep the search box focused when a popover control is tapped: on iOS the resulting blur
    // closes the host popover ("panel disappears right after searching").
    if (containerEl.dataset.wboControlFocusBound !== '1') {
        containerEl.dataset.wboControlFocusBound = '1';
        listenOnBorrowed(containerEl, 'pointerdown', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (!target || target.closest('input, textarea')) return;
            if (target.closest('.wbo-dd-pill, .wbo-dd-group-head, .wbo-s2-pin')) event.preventDefault();
        }, true);
    }
    containerEl.dataset.wboPopoverRole = detectedRole;
    const isGlobalPopover = detectedRole === 'global';
    const isGlobalOpening = isGlobalPopover && !containerEl.hidden && containerEl.style.display !== 'none' && !containerEl.dataset.wboGlobalOpen;

    // The host's unpinned-drawer closer fires while the opening click is still settling, which
    // closes the whole worldbook drawer on the very first click of the global field. Restore it
    // once per opening (this path is separate from the Select2 global dropdown).
    if (isGlobalPopover) {
        containerEl._wboDrawerGuard?.dispose?.();
        containerEl._wboDrawerGuard = installDrawerOpenGuard(containerEl);
    }

    if (!_latestClassification || !_latestSettings || _latestClassification.byName.size === 0) {
        return;
    }

    const optionNodes = getEnhancedOptionNodes(containerEl);
    if (optionNodes.length === 0) return;

    const existingSec = optionNodes[0].closest?.('.wbo-pop-section');
    const optionsHost = existingSec?.parentElement || optionNodes[0].parentElement;
    if (!(optionsHost instanceof HTMLElement)) return;
    observedHost = optionsHost;
    rememberBorrowedLayout(optionsHost);
    const useEnhancedStyle = optionsHost.classList.contains('gr-options-container');
    if (useEnhancedStyle) {
        containerEl.dataset.wboEnhancedStyle = '1';
        syncEnhancedHostTheme(containerEl, true);
    }
    if (containerEl._wboSurfaceHost !== optionsHost) {
        containerEl._wboReleaseResultsSurface?.();
        containerEl._wboSurfaceHost = optionsHost;
        containerEl._wboReleaseResultsSurface = ensureDropdownSurface(containerEl, optionsHost, () => {
            syncPickerFontFollow(containerEl);
            containerEl.querySelectorAll('.wbo-enhanced-sticky, .wbo-dd-group-head').forEach(el => paintDropdownToolbarSurface(containerEl, el));
        }, { observe: false });
        containerEl._wboRefreshSurface = containerEl._wboReleaseResultsSurface.refresh;
    }
    const previousGlobalScrollTop = isGlobalPopover ? findScrollableListEl(optionsHost, containerEl).scrollTop : 0;

    const globalNamesByValue = new Map();
    if (isGlobalPopover) {
        for (const select of getGlobalSelectEls()) {
            for (const option of select.querySelectorAll('option')) {
                const name = (option.dataset.wboRealName || option.textContent || '').trim();
                if (option.value && _latestClassification.byName.has(name)) globalNamesByValue.set(option.value, name);
            }
        }
    }
    const getOptionText = (option) => {
        const text = getEnhancedPopoverOptionText(option);
        if (!isGlobalPopover || _latestClassification.byName.has(text)) return text;
        const value = option.getAttribute('data-value');
        return globalNamesByValue.get(value) || (_latestClassification.byName.has(value) ? value : text);
    };

    // Bind in-place pin click delegation ONCE per containerEl (survives host re-renders of option children!)
    if (containerEl.dataset.wboPinDelegated !== '1') {
        containerEl.dataset.wboPinDelegated = '1';
        const blockPinEvt = (ev) => {
            const role = containerEl.dataset.wboPopoverRole;
            if (role !== 'global' && role !== 'editor') return;
            const pinBtn = ev.target instanceof Element ? ev.target.closest('.wbo-gr-pin-btn') : null;
            if (!pinBtn) return;
            // Keep native tap/scroll detection, but never deliver a star's
            // touchend to an option row that selects before the click arrives.
            if (ev.type !== 'touchstart' && ev.type !== 'touchend') ev.preventDefault();
            ev.stopPropagation();
            ev.stopImmediatePropagation();
        };
        const onGrPinClick = (ev) => {
            const role = containerEl.dataset.wboPopoverRole;
            if (role !== 'global' && role !== 'editor') return;
            const pinBtn = ev.target instanceof Element ? ev.target.closest('.wbo-gr-pin-btn') : null;
            if (!pinBtn) return;
            ev.preventDefault();
            ev.stopPropagation();
            ev.stopImmediatePropagation();
            const worldName = pinBtn.getAttribute('data-pin-world') || '';
            if (!worldName) return;
            const nextPinned = toggleWorldPinFromNative(worldName);
            containerEl.querySelectorAll('.wbo-gr-pin-btn').forEach((btn) => {
                if (btn.getAttribute('data-pin-world') === worldName) {
                    syncEnhancedPinButton(btn, nextPinned);
                }
            });
            containerEl._wboOnPinChanged?.({ worldName, isPinned: nextPinned });
        };
        listenOnBorrowed(containerEl, 'pointerdown', blockPinEvt, true);
        listenOnBorrowed(containerEl, 'mousedown', blockPinEvt, true);
        listenOnBorrowed(containerEl, 'mouseup', blockPinEvt, true);
        listenOnBorrowed(containerEl, 'touchstart', blockPinEvt, { capture: true, passive: false });
        listenOnBorrowed(containerEl, 'touchend', blockPinEvt, { capture: true, passive: false });
        listenOnBorrowed(containerEl, 'click', onGrPinClick, true);
    }

    // Watch `optionsHost` so if the host re-renders `.gr-option` items on subsequent opens without recreating `containerEl`,
    // we automatically re-inject `☆ / ★` pin buttons and group sections (or unbind if repurposed)!
    if (_observersActive && optionsHost.dataset.wboOptObserved !== '1') {
        if (_observedHosts.size > 32) {
            for (const h of _observedHosts) {
                if (!h.isConnected) {
                    const oldObs = _hostObserverMap.get(h);
                    if (oldObs) {
                        try { oldObs.disconnect(); } catch { /* ignore */ }
                        _activeEnhancedObservers.delete(oldObs);
                        _hostObserverMap.delete(h);
                    }
                    delete h.dataset.wboOptObserved;
                    _observedHosts.delete(h);
                }
            }
        }
        optionsHost.dataset.wboOptObserved = '1';
        const hostObs = new MutationObserver((mutations) => {
            handleEnhancedContainerMutations(containerEl, mutations);
        });
        hostObs.observe(optionsHost, { childList: true });
        _hostObserverMap.set(optionsHost, hostObs);
        _observedHosts.add(optionsHost);
        _activeEnhancedObservers.add(hostObs);
    }

    const editorSel = !isGlobalPopover ? document.getElementById('world_editor_select') : null;
    const selectedEditorOpt = editorSel?.selectedOptions?.[0];
    const selectedEditorName =
        selectedEditorOpt && selectedEditorOpt.value !== '' ? (selectedEditorOpt.textContent || '').trim() : '';
    const activeEditName = !isGlobalPopover ? (selectedEditorName || _currentlyEditingWorld || '') : '';
    const currentChatAvatar =
        !isGlobalPopover && _latestSettings.pinCurrentChatCharBookInEditor !== false
            ? getCurrentCharacterAvatar()
            : null;
    const editorHiddenSet = new Set(
        Array.isArray(_latestSettings.editorHiddenGroupIds)
            ? _latestSettings.editorHiddenGroupIds
            : (_latestSettings.hideCharBooksByDefault !== false ? [SPECIAL_GROUPS.CHARACTER] : []),
    );

    // Check if current `.gr-option` nodes are already enhanced with our pin buttons & current editing/chat state
    const realOptionNodes = optionNodes.filter((optEl) => {
        const val = optEl.dataset?.value ?? '';
        const text = getOptionText(optEl);
        return !(optEl.hasAttribute('data-value') && val === '') && Boolean(text) && !text.startsWith('---');
    });
    if (realOptionNodes.length === 0) return;
    // Read the script's stable identities before touching/reparenting any rows. The host closes
    // and rebuilds the entire popover on pin; row datasets cannot represent that state.
    const sourceSelect = document.getElementById(isGlobalPopover ? 'world_info' : 'world_editor_select');
    let scriptPinKeys = null;
    try { scriptPinKeys = readScriptPinKeys(globalThis.localStorage, sourceSelect?.id); } catch { /* storage denied */ }
    const scriptPinnedRows = new Set();
    for (const row of realOptionNodes) {
        const value = row.dataset?.value || '';
        const meta = resolveEnhancedRowMeta(row) || _latestClassification.byName.get(getOptionText(row));
        const option = [...(sourceSelect?.options || [])].find((item) => item.value === value);
        const identity = {
            value,
            text: (option?.textContent || '').trim() || getOptionText(row),
            realName: option?.dataset?.wboRealName || meta?.realName || getOptionText(row),
        };
        const controls = [...row.querySelectorAll('.gr-option-pin, [class*="pin"]')]
            .filter((el) => !el.closest('.wbo-gr-pin-btn, .wbo-s2-right') && !el.hasAttribute('data-wbo-gr-pin'));
        const marked = controls.some((el) => el.classList.contains('pinned') || el.classList.contains('is-pinned')
            || el.classList.contains('is-active') || el.getAttribute('aria-pressed') === 'true' || el.dataset?.pinned === '1');
        const pinned = scriptPinKeys !== null ? matchesScriptPin(scriptPinKeys, identity) : marked;
        if (pinned) scriptPinnedRows.add(row);
        if (pinned && _diag.pinProbe.length < 6) _diag.pinProbe.push(scriptPinKeys !== null ? 'storage' : 'dom');
    }
    const previousRows = containerEl._wboObservedOptionRows;
    const replacedRows = previousRows ? realOptionNodes.filter((row) => !previousRows.has(row)).length : 0;
    containerEl._wboObservedOptionRows = new WeakSet(realOptionNodes);
    pushDiagTrace(`enh-pin:rows=${realOptionNodes.length},new=${replacedRows},bare=${scriptPinnedRows.size},store=${scriptPinKeys !== null ? 1 : 0}`);
    const alreadyHasPins = realOptionNodes.every((optEl) => Boolean(optEl.querySelector('.wbo-gr-pin-btn')));
    const titleSig = `${_latestSettings.charBookTitleMode}|${_latestSettings.aliasTitleMode}|${realOptionNodes
        .map((optEl) => {
            const meta = _latestClassification.byName.get(getOptionText(optEl));
            return meta ? `${meta.primaryTitle}:${meta.subtitle}` : '';
        })
        .join(',')}`;
    const editorGlobalSig = JSON.stringify([...getActiveGlobalWorldSet()].sort());
    // The favourites set must be part of the signature: pinning a book changed nothing that was
    // compared, so the popover never re-rendered and the 已收藏 block was never built.
    const pinSig = JSON.stringify([...(_latestSettings.pinnedBooks || [])].sort());
    const scriptPinSig = JSON.stringify(realOptionNodes.map((row) => scriptPinnedRows.has(row)));
    const stateChanged =
        (containerEl.dataset.wboTitleSig || '') !== titleSig ||
        (containerEl.dataset.wboGlobalSig || '') !== editorGlobalSig ||
        (containerEl.dataset.wboPinSig || '') !== pinSig ||
        containerEl._wboScriptPinSig !== scriptPinSig ||
        (!isGlobalPopover &&
            ((containerEl.dataset.wboEditingWorld || '') !== activeEditName ||
                (containerEl.dataset.wboChatAvatar || '') !== (currentChatAvatar || '')));
    const hasGlobalControls = !isGlobalPopover || (
        containerEl.querySelector('.wbo-pop-filter-bar') &&
        containerEl.querySelector(ENHANCED_POPOVER_SELECTORS.searchInputSelector)
    );
    if (alreadyHasPins && containerEl.dataset.wboPopoverReady === '1' && !stateChanged && hasGlobalControls && !isGlobalOpening) return;

    containerEl.dataset.wboPopoverReady = '1';
    containerEl.dataset.wboTitleSig = titleSig;
    containerEl.dataset.wboGlobalSig = editorGlobalSig;
    containerEl.dataset.wboPinSig = pinSig;
    containerEl._wboScriptPinSig = scriptPinSig;
    if (isGlobalOpening) containerEl.dataset.wboGlobalOpen = '1';
    containerEl.dataset.wboEditingWorld = activeEditName;
    containerEl.dataset.wboChatAvatar = currentChatAvatar || '';
    containerEl.querySelectorAll('.wbo-pop-filter-bar').forEach((el) => el.remove());
    containerEl.querySelector('.wbo-enhanced-picker-clear')?.remove();
    containerEl.querySelectorAll('[data-wbo-editing-badge]').forEach((el) => el.remove());

    if (!isGlobalPopover && useEnhancedStyle) {
        for (const optEl of optionNodes) {
            const previous = optEl.previousElementSibling;
            if (previous?.matches('.gr-group-label:not(.wbo-dd-group-head)') && previous.textContent.trim() === '角色世界书') {
                optEl.dataset.wboPreferredRoleBook = '1';
            }
        }
    }

    // Unwrap any previously created `.wbo-pop-section`s if re-enhancing a reused container
    const prevSections = Array.from(optionsHost.querySelectorAll(':scope > .wbo-pop-section'));
    if (prevSections.length > 0) {
        for (const sec of prevSections) {
            sec.querySelectorAll(ENHANCED_POPOVER_SELECTORS.optionSelector).forEach((o) => optionsHost.appendChild(o));
            sec.remove();
        }
    }

    // Inject right-aligned `[当前编辑] [已全局] [☆ / ★]` controls into EVERY real `.gr-option` row!
    const mountedGlobalSet = isGlobalPopover ? new Set() : getActiveGlobalWorldSet();
    for (const optEl of realOptionNodes) {
        const text = getOptionText(optEl);
        // Rows the host script rebuilt may carry badges/only the display title; resolve by data.
        const meta = resolveEnhancedRowMeta(optEl) || _latestClassification.byName.get(text);
        const worldName = meta?.realName || text;
        const isPinned = Boolean(meta?.isPinned ?? _latestSettings?.pinnedBooks?.includes?.(worldName));
        const isEditingRow = Boolean(!isGlobalPopover && activeEditName && worldName === activeEditName);
        optEl.classList.add('wbo-has-pin');
        syncEnhancedWorldOptionTitle(optEl, meta);
        if (!isGlobalPopover && useEnhancedStyle) {
            optEl.classList.toggle('selected', isEditingRow);
        }

        let pinBtn = optEl.querySelector('.wbo-gr-pin-btn');
        if (!pinBtn) {
            pinBtn = document.createElement('button');
            pinBtn.type = 'button';
            pinBtn.className = `wbo-s2-pin-btn wbo-gr-pin-btn${isPinned ? ' is-pinned' : ''}`;
            pinBtn.setAttribute('data-pin-world', worldName);
            pinBtn.setAttribute('data-wbo-gr-pin', worldName);
        }
        syncEnhancedPinButton(pinBtn, isPinned);

        let rightWrap = optEl.querySelector(':scope > .wbo-s2-right');
        if (!rightWrap) {
            rightWrap = document.createElement('span');
            rightWrap.className = 'wbo-s2-right';
            rightWrap.setAttribute('data-wbo-ui', '1');
            optEl.appendChild(rightWrap);
        }
        let editingBadge = rightWrap.querySelector('[data-wbo-editing-badge]');
        if (isEditingRow) {
            if (!editingBadge) {
                editingBadge = document.createElement('span');
                editingBadge.className = 'wbo-s2-badge is-editing';
                editingBadge.setAttribute('data-wbo-ui', '1');
                editingBadge.setAttribute('data-wbo-editing-badge', '1');
                editingBadge.textContent = '当前编辑';
            }
            rightWrap.insertBefore(editingBadge, rightWrap.firstElementChild);
        } else if (editingBadge) editingBadge.remove();
        let globalBadge = rightWrap.querySelector('[data-wbo-global-badge]');
        if (!isGlobalPopover && mountedGlobalSet.has(worldName)) {
            if (!globalBadge) {
                globalBadge = document.createElement('span');
                globalBadge.className = 'wbo-s2-badge is-global';
                globalBadge.setAttribute('data-wbo-ui', '1');
                globalBadge.setAttribute('data-wbo-global-badge', '1');
                globalBadge.textContent = '已全局';
            }
            const editing = rightWrap.querySelector('[data-wbo-editing-badge]');
            if (editing) editing.after(globalBadge); else rightWrap.insertBefore(globalBadge, rightWrap.firstElementChild);
        } else if (globalBadge) globalBadge.remove();
        // B1: keep exactly one of each badge and let the star stay rightmost.
        rightWrap.querySelectorAll('[data-wbo-global-badge]').forEach((el, index) => { if (index) el.remove(); });
        rightWrap.querySelectorAll('[data-wbo-editing-badge]').forEach((el, index) => { if (index) el.remove(); });
        rightWrap.appendChild(pinBtn);
    }

    if (!_latestSettings.dropdownCollapsed || typeof _latestSettings.dropdownCollapsed !== 'object') {
        _latestSettings.dropdownCollapsed = {};
    }

    const placeholders = [];
    const bareEditorItems = [];
    const bareEditorMeta = new WeakMap();
    const editorActiveGlobals = isGlobalPopover ? new Set() : getActiveGlobalWorldSet();
    /** @type {Map<string, HTMLElement[]>} */
    const bucketByGroup = new Map();

    for (const optEl of optionNodes) {
        const val = optEl.dataset?.value ?? '';
        const text = getOptionText(optEl);
        if ((optEl.hasAttribute('data-value') && val === '') || !text || text.startsWith('---')) {
            if (!isGlobalPopover && useEnhancedStyle && (val === '' || text.startsWith('---'))) {
                optEl.classList.toggle('selected', !activeEditName);
                optEl.classList.remove('wbo-enhanced-clear-option');
            }
            placeholders.push(optEl);
            continue;
        }
        const meta = _latestClassification.byName.get(text);
        const worldName = meta?.realName || text;
        const gid = meta?.groupId || SPECIAL_GROUPS.UNGROUPED;
        if (scriptPinnedRows.has(optEl)) {
            bareEditorMeta.set(optEl, { groupId: gid, isPinned: Boolean(meta?.isPinned) });
            bareEditorItems.push(optEl);
            continue;
        }
        if (!isGlobalPopover) {
            const isEditingRow = Boolean(activeEditName && worldName === activeEditName);
            const isCurrentChatCharBook = Boolean(
                optEl.dataset.wboPreferredRoleBook === '1' ||
                (currentChatAvatar && meta?.charOwners?.some((o) => o.avatar === currentChatAvatar)),
            );
            const isFromHiddenGroup = Boolean(!_latestSettings.showCharBooks && editorHiddenSet.has(gid));
            const isActiveGlobal = editorActiveGlobals.has(worldName);
            if (isCurrentChatCharBook || isActiveGlobal || (isEditingRow && isFromHiddenGroup)) {
                bareEditorMeta.set(optEl, {
                    isPinned: Boolean(meta?.isPinned ?? _latestSettings?.pinnedBooks?.includes?.(worldName)),
                    isEditing: isEditingRow,
                    isCurrentChatCharBook,
                    isActiveGlobal,
                    groupId: gid,
                });
                bareEditorItems.push(optEl);
                continue;
            }
        }
        if (!bucketByGroup.has(gid)) bucketByGroup.set(gid, []);
        bucketByGroup.get(gid).push(optEl);
    }

    const blankRow = placeholders.find((row) => row.getAttribute('data-value') === '');
    const nativeClear = editorSel && document.getElementById('select2-world_editor_select-container')
        ?.closest('.select2-selection')?.querySelector('.select2-selection__clear');
    const hasNativeClear = Boolean(nativeClear?.getClientRects().length);
    if (activeEditName && useEnhancedStyle && blankRow && hasNativeClear) {
        blankRow.classList.add('wbo-enhanced-clear-option');
    }
    if (activeEditName && editorSel && useEnhancedStyle && blankRow && !hasNativeClear) {
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.className = 'wbo-enhanced-picker-clear';
        clear.setAttribute('data-wbo-ui', '1');
        clear.setAttribute('aria-label', '清除当前选择');
        clear.textContent = '清除';
        clear.addEventListener('click', (event) => {
            event.stopPropagation();
            const $ = globalThis.jQuery;
            if ($) $(editorSel).val('').trigger('change');
            else {
                editorSel.value = '';
                editorSel.dispatchEvent(new Event('change', { bubbles: true }));
            }
            closeAllOpenWorldDropdowns({ except: 'global' });
        });
        if (mountEnhancedDropdownBar(optionsHost, clear, containerEl.querySelector(ENHANCED_POPOVER_SELECTORS.searchInputSelector))) {
            blankRow.classList.add('wbo-enhanced-clear-option');
        }
    }

    if (!isGlobalPopover && bareEditorItems.length > 1) {
        bareEditorItems.sort((a, b) => {
            const ma = bareEditorMeta.get(a);
            const mb = bareEditorMeta.get(b);
            const tier = bareTopTier(ma) - bareTopTier(mb);
            if (tier !== 0) return tier;
            const pa = ma?.isPinned ? 1 : 0;
            const pb = mb?.isPinned ? 1 : 0;
            if (pa !== pb) return pb - pa;
            const ta = _latestClassification.byName.get(getOptionText(a))?.primaryTitle || getOptionText(a);
            const tb = _latestClassification.byName.get(getOptionText(b))?.primaryTitle || getOptionText(b);
            return compareZhCn(ta, tb);
        });
    }

    const orderedSections = orderSectionsForExternalDropdown(_latestClassification.orderedSections || []).filter(
        (sec) => (bucketByGroup.get(sec.id)?.length || 0) > 0
            || (isGlobalPopover && bareEditorItems.some((row) => bareEditorMeta.get(row)?.groupId === sec.id)),
    );
    const initialPopPinned = (_latestSettings.pinnedBooks || []).length;
    if (useEnhancedStyle) optionsHost.querySelectorAll(ENHANCED_POPOVER_SELECTORS.groupLabelSelector).forEach((el) => el.remove());

    // When only 1 section exists and 0 pinned books, keep DOM flat (zero headers) — pin buttons & bare top items are ALREADY mounted!
    if (!isGlobalPopover && orderedSections.length < 2 && initialPopPinned === 0
        && !editorActiveGlobals.size && !scriptPinnedRows.size) {
        if (bareEditorItems.length > 0) {
            for (const ph of placeholders) optionsHost.appendChild(ph);
            for (const optEl of bareEditorItems) optionsHost.appendChild(optEl);
            for (const sec of orderedSections) {
                for (const optEl of bucketByGroup.get(sec.id) || []) {
                    optionsHost.appendChild(optEl);
                }
            }
        }
        containerEl._wboOnPinChanged = () => {
            delete containerEl.dataset.wboPopoverReady;
            enhanceCustomDropdownPopover(containerEl);
        };
        delete containerEl._wboPopState;
        return;
    }

    // Remove flat default labels before inserting our grouped sections
    optionsHost.querySelectorAll(ENHANCED_POPOVER_SELECTORS.groupLabelSelector).forEach((el) => el.remove());

    for (const ph of placeholders) {
        optionsHost.appendChild(ph);
    }
    // The "选择以编辑" line must stay at the very top; remember where our blocks go.
    const topAnchor = placeholders.length > 0 ? placeholders[placeholders.length - 1].nextSibling : optionsHost.firstChild;
    for (const optEl of bareEditorItems) {
        optionsHost.appendChild(optEl);
    }

    const validGroupIds = new Set(orderedSections.map((sec) => sec.id));
    // 「全部」 must always be valid: `__all__` was rejected whenever a render produced no explicit
    // sections, so reopening ignored the saved pill and fell back to 已收藏.
    validGroupIds.add(SPECIAL_GROUPS.ALL);
    if (initialPopPinned > 0 || (!isGlobalPopover && _dropdownMemory.activePillGroupId === SPECIAL_GROUPS.PINNED)) {
        validGroupIds.add(SPECIAL_GROUPS.PINNED);
    }
    // Register the globals pill for BOTH dropdowns whenever mounted books exist: the global list
    // renders that block (and its pill) too, so a remembered choice on it must stay valid.
    const activeGlobalCount = isGlobalPopover ? getActiveGlobalWorldSet().size : editorActiveGlobals.size;
    if (activeGlobalCount >= 1) {
        validGroupIds.add(EDITOR_GLOBALS_GROUP_ID);
    }
    // Each dropdown keeps its own memory: a 已收藏 choice in the global list must not leak into
    // the editor list (and vice versa).
    const remembered = isGlobalPopover
        ? (_dropdownMemory.globalPillGroupId ?? _dropdownMemory.activePillGroupId)
        : _dropdownMemory.activePillGroupId;
    const hasMemory = isGlobalPopover
        ? _dropdownMemory.globalPillMemorySet === true
        : true;
    // A saved choice wins over the container's stale runtime state: a reused container keeps
    // reporting the pill it was created with (已收藏), which made every reopen snap back to it.
    const previousGroup = isGlobalPopover
        ? ((hasMemory && validGroupIds.has(remembered)) ? remembered
            : (containerEl._wboPopState?.getActivePillId() || (isGlobalOpening ? SPECIAL_GROUPS.PINNED : null)))
        : remembered;
    let activePillGroupId = validGroupIds.has(previousGroup) ? previousGroup : SPECIAL_GROUPS.ALL;
    const rememberPill = (gid) => rememberDropdownPill(isGlobalPopover ? 'global' : 'editor', gid);
    // Do not let the first render overwrite a real user choice with the default.
    if (!hasMemory) rememberPill(activePillGroupId);
    pushDiagTrace(`enh-pill:open=${activePillGroupId},hasMemory=${hasMemory ? 1 : 0},remembered=${remembered || '-'},role=${isGlobalPopover ? 'global' : 'editor'}`
        + `,sections=${orderedSections.length},pinned=${initialPopPinned}`);
    // Live sync: toggling a character book (the little person button) changes the global list while
    // this popover is open; without a re-render its 角色书 group stayed stale until reopen.
    if (isGlobalPopover && !containerEl._wboGlobalSyncBound) {
        containerEl._wboGlobalSyncBound = true;
        const resync = () => {
            if (!containerEl.isConnected) return;
            pushDiagTrace('enh-sync:world-info-changed');
            try { enhanceCustomDropdownPopover(containerEl); } catch { /* ignore */ }
        };
        const globalSelects = getGlobalSelectEls();
        for (const globalSelect of globalSelects) globalSelect.addEventListener('change', resync);
        if (globalSelects.length) {
            const observer = new MutationObserver(resync);
            for (const globalSelect of globalSelects) {
                observer.observe(globalSelect, { childList: true, subtree: true, attributeFilter: ['selected'] });
            }
            containerEl._wboGlobalSyncObserver = observer;
        }
    }
    let isRestoringScroll = true;
    let searchInput = containerEl.querySelector(ENHANCED_POPOVER_SELECTORS.searchInputSelector);
    if (isGlobalPopover && !(searchInput instanceof HTMLInputElement)) {
        searchInput = document.createElement('input');
        searchInput.type = 'search';
        searchInput.className = 'wbo-pop-search';
        searchInput.placeholder = '搜索世界书';
        searchInput.setAttribute('aria-label', '搜索世界书');
        searchInput.setAttribute('spellcheck', 'false');
        searchInput.setAttribute('autocomplete', 'off');
        searchInput.setAttribute('data-wbo-ui', '1');
        containerEl.insertBefore(searchInput, containerEl.firstChild);
    }
    const filterGlobalSearch = isGlobalPopover && searchInput instanceof HTMLInputElement;
    if (filterGlobalSearch && searchInput.dataset.wboExplicitSearch !== '1') {
        searchInput.dataset.wboExplicitSearch = '1';
        let deliberate = false;
        const activateSearch = () => { deliberate = true; };
        listenOnBorrowed(searchInput, 'pointerdown', activateSearch, true);
        listenOnBorrowed(searchInput, 'touchstart', activateSearch, { capture: true, passive: true });
        listenOnBorrowed(searchInput, 'focus', () => {
            if (!deliberate && !_enhancedSearchKeyboardIntent) {
                searchInput.blur();
                pushDiagTrace('global-search:auto-focus-blocked=1');
            } else pushDiagTrace('global-search:focus-explicit=1');
        });
        listenOnBorrowed(searchInput, 'blur', () => { deliberate = false; });
    }
    if (searchInput instanceof HTMLInputElement && searchInput.spellcheck) searchInput.spellcheck = false;
    const isSearching = () =>
        searchInput instanceof HTMLInputElement && searchInput.value.trim().length > 0;

    /** @type {HTMLElement[]} */
    const sectionEls = [];

    for (const sec of orderedSections) {
        const items = bucketByGroup.get(sec.id) || [];
        if (items.length === 0) continue;
        items.sort((a, b) => {
            const ma = _latestClassification.byName.get(getOptionText(a));
            const mb = _latestClassification.byName.get(getOptionText(b));
            const pa = ma?.isPinned ? 1 : 0;
            const pb = mb?.isPinned ? 1 : 0;
            if (pa !== pb) return pb - pa;
            const ta = ma?.primaryTitle || getOptionText(a);
            const tb = mb?.primaryTitle || getOptionText(b);
            return compareZhCn(ta, tb);
        });

        const secEl = document.createElement('div');
        secEl.className = 'wbo-pop-section';
        secEl.setAttribute('data-wbo-dd-group', sec.id);

        const headEl = document.createElement('div');
        headEl.className = `${ENHANCED_POPOVER_SELECTORS.groupLabelClass} wbo-dd-group-head`;
        headEl.setAttribute('data-wbo-dd-group', sec.id);
        headEl.dataset.wboGroupLabel = sec.name;
        headEl.textContent = `${sec.name} (${items.length})`;
        headEl.title = '点击展开或折叠该分组';

        const bodyEl = document.createElement('div');
        bodyEl.className = 'wbo-pop-group-body';
        for (const optEl of items) {
            bodyEl.appendChild(optEl);
        }

        secEl.append(headEl, bodyEl);
        optionsHost.appendChild(secEl);
        sectionEls.push(secEl);
    }

    // Mounted globals get their own block here too (iOS / compatible-script dropdown), and the
    // favorites pill becomes one flat list with an origin badge instead of per-group sections.
    /** @type {HTMLElement | null} */
    let globalsSectionEl = null;
    /** @type {HTMLElement | null} */
    let favoritesSectionEl = null;
    /** Options that live in the flat favorites list while its pill is active. */
    const favoriteOptionHomes = new WeakMap();
    const favoriteOptions = [];
    const mountedGlobalOptions = [];
    /** Whether a book is currently active globally (the global dropdown itself is that list). */
    const isActiveGlobalName = (realName) => {
        if (editorActiveGlobals.has(realName)) return true;
        try {
            return getGlobalSelectEls().some((select) => {
                const option = [...select.options].find((item) => (item.dataset?.wboRealName || item.textContent.trim()) === realName);
                return Boolean(option?.selected);
            });
        } catch {
            return false;
        }
    };
    // The 「已开启的全局世界书」 block applies to BOTH dropdowns: native SillyTavern pins those books
    // to the top of the list, and the scripted dropdown has to do the same.
    const mountedAndPinned = [];
    const barePinnedOptions = [];
    for (const optEl of realOptionNodes) {
        const name = getOptionText(optEl);
        const meta = _latestClassification?.byName?.get(name);
        const realName = meta?.realName || name;
        const scriptPinned = scriptPinnedRows.has(optEl);
        const isMounted = isActiveGlobalName(realName);
        // Script pin wins over "mounted": the user pinned it to keep it on top, so it belongs in the
        // bare rows above the globals block, never inside it.
        if (scriptPinned) {
            // Applies to BOTH dropdowns: the global list was the one still showing pinned books
            // inside 已开启的全局世界书.
            barePinnedOptions.push(optEl);
        } else if (isMounted) {
            mountedGlobalOptions.push(optEl);
            if (meta?.isPinned) mountedAndPinned.push(optEl);
        }
        if (!scriptPinned) {
            // Mounted favorites stay in the globals block; script pins always stay bare.
            if (meta?.isPinned && !isMounted) {
                favoriteOptions.push(optEl);
                favoriteOptionHomes.set(optEl, optEl.closest('.wbo-pop-section')?.querySelector('.wbo-pop-group-body') || optionsHost);
            }
        }
    }
    if (mountedGlobalOptions.length >= (isGlobalPopover ? 1 : 3)) {
        globalsSectionEl = document.createElement('div');
        globalsSectionEl.className = 'wbo-pop-section';
        globalsSectionEl.setAttribute('data-wbo-dd-group', EDITOR_GLOBALS_GROUP_ID);
        const headEl = document.createElement('div');
        headEl.className = `${ENHANCED_POPOVER_SELECTORS.groupLabelClass} wbo-dd-group-head`;
        headEl.setAttribute('data-wbo-dd-group', EDITOR_GLOBALS_GROUP_ID);
        headEl.dataset.wboGroupLabel = '已开启的全局世界书';
        headEl.textContent = `已开启的全局世界书 (${mountedGlobalOptions.length})`;
        headEl.title = '点击展开或折叠该分组';
        if (mountedAndPinned.length > 0) {
            const noteEl = document.createElement('span');
            noteEl.className = 'wbo-dd-group-note';
            noteEl.textContent = `其中 ${mountedAndPinned.length} 本同时也是已收藏`;
            headEl.append(noteEl);
        }
        const bodyEl = document.createElement('div');
        bodyEl.className = 'wbo-pop-group-body';
        for (const optEl of mountedGlobalOptions) bodyEl.appendChild(optEl);
        globalsSectionEl.append(headEl, bodyEl);
        // After the 「选择以编辑」 line, above every other section (native keeps that line first).
        optionsHost.insertBefore(globalsSectionEl, topAnchor && topAnchor.parentElement === optionsHost ? topAnchor : optionsHost.firstChild);
        pushDiagTrace(`enh-globals:block=1,count=${mountedGlobalOptions.length},role=${isGlobalPopover ? 'global' : 'editor'}`
            + `,pinnedMounted=${mountedAndPinned.length}`);
    } else {
        pushDiagTrace(`enh-globals:block=0,count=${mountedGlobalOptions.length},role=${isGlobalPopover ? 'global' : 'editor'}`);
    }
    // The block must exist whenever anything is pinned, even if no row is currently rendered (a
    // pinned character book can be filtered out of its group) — otherwise it looks like it vanished.
    const pinnedNamesFromSettings = new Set(_latestSettings?.pinnedBooks || []);
    if (favoriteOptions.length > 0 || mountedAndPinned.length > 0 || pinnedNamesFromSettings.size > 0) {
            favoritesSectionEl = document.createElement('div');
            favoritesSectionEl.className = 'wbo-pop-section';
            favoritesSectionEl.setAttribute('data-wbo-dd-group', SPECIAL_GROUPS.PINNED);
            const headEl = document.createElement('div');
            headEl.className = `${ENHANCED_POPOVER_SELECTORS.groupLabelClass} wbo-dd-group-head`;
            headEl.setAttribute('data-wbo-dd-group', SPECIAL_GROUPS.PINNED);
            headEl.dataset.wboGroupLabel = '★ 已收藏';
            const scriptPinnedFavorites = barePinnedOptions.filter((row) => pinnedNamesFromSettings.has(resolveEnhancedRowMeta(row)?.realName || getOptionText(row))).length;
            const totalPinned = pinnedNamesFromSettings.size;
            headEl.textContent = `★ 已收藏 (${totalPinned})`;
            headEl.title = '点击展开或折叠该分组';
            if (mountedAndPinned.length > 0 || scriptPinnedFavorites > 0) {
                const noteEl = document.createElement('span');
                noteEl.className = 'wbo-dd-group-note';
                noteEl.textContent = `${mountedAndPinned.length} 本已全局，${scriptPinnedFavorites} 本脚本置顶，显示在上方`;
                headEl.append(noteEl);
            }
            const bodyEl = document.createElement('div');
            bodyEl.className = 'wbo-pop-group-body';
            favoritesSectionEl.append(headEl, bodyEl);
            // Pinned books whose row is not rendered (e.g. a hidden character book) still need an
            // explanation, otherwise 已收藏 looks broken.
            const renderedPinned = favoriteOptions.length + mountedAndPinned.length + scriptPinnedFavorites;
            if (pinnedNamesFromSettings.size > renderedPinned) {
                const hintEl = document.createElement('div');
                hintEl.className = 'wbo-dd-group-note wbo-favorites-hint';
                hintEl.textContent = `另有 ${pinnedNamesFromSettings.size - renderedPinned} 本已收藏的书当前被隐藏（角色书显示已关闭或未在列表中）`;
                bodyEl.append(hintEl);
            }
            optionsHost.insertBefore(favoritesSectionEl, globalsSectionEl ? globalsSectionEl.nextElementSibling : optionsHost.firstChild);
            for (const optEl of favoriteOptions) {
                const right = optEl.querySelector('.wbo-s2-right');
                if (right && !right.querySelector('.is-origin')) {
                    const origin = document.createElement('span');
                    origin.className = 'wbo-s2-badge is-search-origin is-origin';
                    origin.textContent = _latestClassification?.byName?.get(getOptionText(optEl))?.groupName || '未分组';
                    right.prepend(origin);
                }
            }
    }
    // The 「选择以编辑」 row has to lead the whole list, above every block we insert.
    for (const ph of [...placeholders].reverse()) {
        optionsHost.insertBefore(ph, optionsHost.firstChild);
    }
    if (!isGlobalPopover) {
        const select = document.getElementById('world_editor_select');
        const currentOption = select ? [...select.options].find((item) => item.value === select.value) : null;
        const editedName = (currentOption?.dataset?.wboRealName || currentOption?.textContent || '').trim();
        // The book bound to the current chat character is what native ST pins above everything.
        // Read it straight from the host context first (the classification can lag or lack owners).
        let charBookName = '';
        const chatName = currentChatCharName?.();
        const characters = Array.isArray(getHostContext?.()?.characters) ? getHostContext().characters : [];
        const chatEntry = chatName
            ? characters.find((entry) => String(entry?.name || entry?.data?.name || '').trim() === chatName)
            : null;
        const boundWorld = typeof chatEntry?.data?.extensions?.world === 'string'
            ? chatEntry.data.extensions.world.trim()
            : '';
        if (boundWorld) charBookName = boundWorld;
        if (!charBookName && chatName) {
            for (const meta of _latestClassification?.byName?.values?.() || []) {
                if ((meta.charOwners || []).includes(chatName)) {
                    charBookName = meta.realName;
                    break;
                }
            }
        }
        const rowFor = (name) => {
            if (!name) return null;
            const meta = findMetaByAnyName(name);
            const target = meta?.realName || name;
            // Match through the <option> value first: the row text may already be rewritten.
            const option = select
                ? [...select.options].find((item) => (item.dataset?.wboRealName || item.textContent || '').trim() === target
                    || (item.textContent || '').trim() === target)
                : null;
            const byValue = option
                ? realOptionNodes.find((row) => row.dataset?.value && row.dataset.value === option.value)
                : null;
            if (byValue) return byValue;
            return realOptionNodes.find((row) => {
                const rowName = resolveEnhancedRowMeta(row)?.realName || getOptionText(row);
                return rowName && (rowName === target || matchKnownWorldName(rowName) === target);
            }) || null;
        };
        const placeAtTop = (row) => {
            const anchor = optionsHost.children?.[placeholders.length] || null;
            if (anchor && anchor !== row) optionsHost.insertBefore(row, anchor);
            else if (!anchor && optionsHost.lastElementChild !== row) optionsHost.appendChild(row);
        };
        const charRow = rowFor(charBookName);
        if (charRow) {
            placeAtTop(charRow);
            pushDiagTrace('enh-globals:char-book-pinned=1');
        } else {
            pushDiagTrace('enh-globals:char-book-pinned=0');
        }
        // Order fingerprint: lets a report show what actually leads the list.
        const orderTokens = [...(optionsHost.children || [])].slice(0, 8).map((node) => {
            if (node === charRow) return 'charBook';
            const group = node.getAttribute?.('data-wbo-dd-group');
            if (group) return group === EDITOR_GLOBALS_GROUP_ID ? 'globals' : group === SPECIAL_GROUPS.PINNED ? 'pinned' : 'group';
            if (placeholders.includes(node)) return 'ph';
            return node.classList?.contains('gr-option') ? 'row' : 'other';
        });
        pushDiagTrace('enh-order:' + orderTokens.join('>'));
        // If another book is being edited, bring it into view instead of moving it out of its group.
        const editedRow = editedName && editedName !== charBookName ? rowFor(editedName) : null;
        if (editedRow && editedRow !== charRow) {
            // Never use scrollIntoView here: it also scrolls the page, which pushed the whole
            // SillyTavern layout (top bar included) out of the viewport.
            requestAnimationFrame(() => {
                try {
                    const host = findScrollableListEl(optionsHost, containerEl);
                    if (!(host instanceof HTMLElement)) return;
                    const rowRect = editedRow.getBoundingClientRect();
                    const hostRect = host.getBoundingClientRect();
                    if (rowRect.top >= hostRect.top && rowRect.bottom <= hostRect.bottom) return;
                    const delta = rowRect.top - hostRect.top - (hostRect.height - rowRect.height) / 2;
                    host.scrollTop += delta;
                } catch { /* ignore */ }
            });
            pushDiagTrace('enh-globals:edited-revealed=1');
        }
        if (editedName) {
            const meta = findMetaByAnyName(editedName);
            for (const ph of placeholders) {
                const title = meta?.primaryTitle || editedName;
                if ((ph.textContent || '').includes(title)) continue;
                ph.textContent = title;
            }
            pushDiagTrace('enh-globals:placeholder-titled=1');
        }
    }

    const placeBareGlobals = () => {
        if (globalsSectionEl) return;
        const anchor = optionsHost.querySelector(':scope > .wbo-pop-section');
        for (const row of mountedGlobalOptions) {
            if (anchor) optionsHost.insertBefore(row, anchor);
            else optionsHost.appendChild(row);
        }
    };
    placeBareGlobals();
    const placeScriptPins = () => {
        const anchor = [...optionsHost.children].find((node) => !placeholders.includes(node)
            && (!bareEditorItems.includes(node) || mountedGlobalOptions.includes(node))) || null;
        for (const row of barePinnedOptions) {
            if (anchor) optionsHost.insertBefore(row, anchor);
            else optionsHost.appendChild(row);
        }
    };
    placeScriptPins();
    pushDiagTrace('enh-globals:script-pinned-bare=' + barePinnedOptions.length);
    // One more ordering guarantee: mounted globals always sit above the first normal section.
    enforceShellGroupOrder(optionsHost);

    /**
     * Show/hide the two special sections of the enhanced editor popover.
     * @param {{ searching: boolean, isPinFilter: boolean }} flags
     */
    const syncSpecialSections = ({ searching, isPinFilter }) => {
        for (const sectionEl of [globalsSectionEl, favoritesSectionEl]) {
            if (!sectionEl) continue;
            const gid = sectionEl.getAttribute('data-wbo-dd-group') || '';
            const bodyEl = sectionEl.querySelector('.wbo-pop-group-body');
            const headEl = sectionEl.querySelector('.wbo-dd-group-head');
            if (!(bodyEl instanceof HTMLElement) || !(headEl instanceof HTMLElement)) continue;
            if (searching) {
                // Search regroups rows; keep them visible and drop the block chrome.
                sectionEl.classList.remove('wbo-dd-group-hidden', 'wbo-dd-collapsed');
                headEl.classList.add('is-isolated');
                headEl.style.display = 'none';
                continue;
            }
            headEl.style.display = '';
            headEl.classList.remove('is-isolated');
            const collapsed = isDropdownGroupCollapsed(gid, { isolated: activePillGroupId !== SPECIAL_GROUPS.ALL });
            sectionEl.classList.remove('wbo-dd-group-hidden');
            sectionEl.classList.toggle('wbo-dd-collapsed', collapsed);
            headEl.setAttribute('aria-expanded', String(!collapsed));
        }
        // The favorites pill hides origin groups and keeps mounted favorites above its list.
        if (isPinFilter) {
            for (const secEl of sectionEls) secEl.classList.add('wbo-dd-group-hidden');
            // The globals block stays visible on top: mounted favorites belong there, and that is
            // where they are switched off (they used to be duplicated inside 已收藏).
            globalsSectionEl?.classList.remove('wbo-dd-group-hidden');
            if (favoritesSectionEl) {
                const bodyEl = favoritesSectionEl.querySelector('.wbo-pop-group-body');
                for (const optEl of favoriteOptions) bodyEl?.appendChild(optEl);
                favoritesSectionEl.classList.remove('wbo-dd-group-hidden');
            }
        } else if (favoritesSectionEl) {
            const showFavoritesBlock = activePillGroupId === SPECIAL_GROUPS.ALL
                || activePillGroupId === SPECIAL_GROUPS.PINNED;
            const favoritesBody = favoritesSectionEl.querySelector('.wbo-pop-group-body');
            for (const optEl of favoriteOptions) {
                if (showFavoritesBlock) {
                    // In 全部 the block is the visible home of the favourites, so expanding it shows
                    // the books instead of an empty body.
                    if (favoritesBody && optEl.parentElement !== favoritesBody) favoritesBody.appendChild(optEl);
                    continue;
                }
                // Home by group id: a captured node reference could point at the flat host list,
                // which left the 已收藏 section empty after expanding it.
                const gid = _latestClassification?.byName?.get(getOptionText(optEl))?.groupId;
                const target = (gid && optionsHost.querySelector(`.wbo-pop-section[data-wbo-dd-group="${gid}"] .wbo-pop-group-body`))
                    || favoriteOptionHomes.get(optEl);
                if (target && optEl.parentElement !== target) target.appendChild(optEl);
            }
            const globalsBody = globalsSectionEl?.querySelector('.wbo-pop-group-body');
            for (const optEl of mountedAndPinned) {
                // Script-pinned rows must never be pulled back into the globals block by a later
                // syncSections() — that refill defeated the pin-priority ordering.
                if (scriptPinnedRows.has(optEl)) continue;
                if (globalsBody && optEl.parentElement !== globalsBody) globalsBody.appendChild(optEl);
            }
            // The 已收藏 block belongs to 「全部」 and its own pill only. Deriving this from the pill id
            // (not from `isIsolated`) keeps it out of every group view, which is what native does:
            // a favourited book stays pinned inside its own group instead of creating a block.
            favoritesSectionEl.classList.toggle('wbo-dd-group-hidden', !showFavoritesBlock);
        }
        // The origin badge only belongs to the flat favorites list.
        for (const optEl of favoriteOptions) {
            optEl.querySelector(':scope > .wbo-s2-right > .is-origin')?.classList.toggle('wbo-origin-hidden', !isPinFilter);
        }
    };

    let filterBar = null;
    let pillScrollEl = null;
    // Editor and global enhanced popovers must not share the pill row position (v2.35.229).
    const pillMemoryKey = containerEl.dataset.wboPopoverRole === 'global'
        ? 'globalPillBarScrollLeft'
        : 'pillBarScrollLeft';
    const readPillBarScrollMemory = () => Number(_dropdownMemory[pillMemoryKey]) || 0;
    const writePillBarScrollMemory = () => {
        if (pillScrollEl && pillScrollEl.isConnected && pillScrollEl.clientWidth > 0) {
            _dropdownMemory[pillMemoryKey] = pillScrollEl.scrollLeft;
        }
    };
    const syncPillButtons = () => {
        if (!filterBar) return;
        filterBar.querySelectorAll('.wbo-dd-pill').forEach((btn) => {
            const active = btn.getAttribute('data-wbo-pill') === activePillGroupId;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
    };

    const getScrollHost = () => findScrollableListEl(optionsHost, containerEl);

    const syncSections = () => {
        const searching = isSearching();
        const applyGroupFilter = !searching || isGlobalPopover;
        const isPinFilter = applyGroupFilter && activePillGroupId === SPECIAL_GROUPS.PINNED;
        const isIsolated = applyGroupFilter && activePillGroupId !== SPECIAL_GROUPS.ALL && !isPinFilter;
        const foldIsolated = activePillGroupId !== SPECIAL_GROUPS.ALL;
        const searchTerms = filterGlobalSearch ? searchInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
        for (const o of bareEditorItems) {
            if (filterGlobalSearch) {
                const name = getOptionText(o);
                const text = _latestClassification.byName.get(name)?.searchableText || name.toLowerCase();
                o.classList.toggle('wbo-pop-search-hidden', !searchTerms.every((term) => text.includes(term)));
            }
            if (mountedGlobalOptions.includes(o) || (searching && !isGlobalPopover)) {
                o.classList.remove('wbo-dd-pin-hidden');
            } else if (isPinFilter) {
                const name = getOptionText(o);
                const pinned = Boolean(name && _latestClassification?.byName?.get(name)?.isPinned);
                o.classList.toggle('wbo-dd-pin-hidden', !pinned);
            } else if (isIsolated) {
                const gid = bareEditorMeta.get(o)?.groupId || SPECIAL_GROUPS.UNGROUPED;
                o.classList.toggle('wbo-dd-pin-hidden', gid !== activePillGroupId);
            } else {
                o.classList.remove('wbo-dd-pin-hidden');
            }
        }
        for (const secEl of sectionEls) {
            const gid = secEl.getAttribute('data-wbo-dd-group') || '';
            const headEl = secEl.querySelector(':scope > .wbo-dd-group-head');
            if (headEl instanceof HTMLElement) {
                const canCollapse = !searching;
                headEl.classList.toggle('is-isolated', !canCollapse);
                headEl.title = canCollapse ? '点击展开或折叠该分组' : '';
                syncFoldControl(headEl, !searching && isDropdownGroupCollapsed(gid, { isolated: foldIsolated }));
                paintDropdownToolbarSurface(containerEl, headEl);
            }
            const optsInSec = Array.from(secEl.querySelectorAll(ENHANCED_POPOVER_SELECTORS.optionSelector));
            for (const o of optsInSec) {
                if (filterGlobalSearch) {
                    const name = getOptionText(o);
                    const text = _latestClassification.byName.get(name)?.searchableText || name.toLowerCase();
                    o.classList.toggle('wbo-pop-search-hidden', !searchTerms.every((term) => text.includes(term)));
                }
                if (!isPinFilter) {
                    o.classList.remove('wbo-dd-pin-hidden');
                } else {
                    const name = getOptionText(o);
                    const pinned = Boolean(name && _latestClassification?.byName?.get(name)?.isPinned);
                    o.classList.toggle('wbo-dd-pin-hidden', !pinned);
                }
            }
            if (searching) {
                const hasVisibleChild = optsInSec.some(
                    (o) => o.style.display !== 'none' &&
                        !o.classList.contains('wbo-pop-search-hidden') && !o.classList.contains('wbo-dd-pin-hidden'),
                );
                const hiddenByPill = isIsolated && gid !== activePillGroupId && gid !== SPECIAL_GROUPS.PINNED;
                if (isGlobalPopover) {
                    secEl.classList.toggle('wbo-dd-group-hidden', !hasVisibleChild || hiddenByPill);
                } else {
                    // The host script filters its own rows while searching; hiding whole sections
                    // here left an empty list that only reopened by clicking a pill.
                    secEl.classList.remove('wbo-dd-group-hidden');
                }
                secEl.classList.remove('wbo-dd-collapsed');
            } else if (isPinFilter) {
                const hasPinnedChild = optsInSec.some((o) => !o.classList.contains('wbo-dd-pin-hidden'));
                secEl.classList.toggle('wbo-dd-group-hidden', !hasPinnedChild);
                secEl.classList.toggle('wbo-dd-collapsed', isDropdownGroupCollapsed(gid, { isolated: foldIsolated }));
            } else if (isIsolated && gid === SPECIAL_GROUPS.PINNED) {
                const hasOrigMatch = optsInSec.some((o) => !o.classList.contains('wbo-dd-pin-hidden'));
                secEl.classList.toggle('wbo-dd-group-hidden', !hasOrigMatch);
                secEl.classList.toggle('wbo-dd-collapsed', isDropdownGroupCollapsed(gid, { isolated: foldIsolated }));
            } else {
                const hiddenByPill = isIsolated && gid !== activePillGroupId;
                secEl.classList.toggle('wbo-dd-group-hidden', hiddenByPill);
                secEl.classList.toggle('wbo-dd-collapsed', isDropdownGroupCollapsed(gid, { isolated: foldIsolated }));
            }
        }
        syncSpecialSections({ searching, isPinFilter });
        for (const sectionEl of [...sectionEls, globalsSectionEl, favoritesSectionEl]) {
            if (!(sectionEl instanceof HTMLElement)) continue;
            const headEl = sectionEl.querySelector(':scope > .wbo-dd-group-head');
            const bodyEl = sectionEl.querySelector(':scope > .wbo-pop-group-body');
            if (!(headEl instanceof HTMLElement) || !(bodyEl instanceof HTMLElement)) continue;
            const count = bodyEl.querySelectorAll(ENHANCED_POPOVER_SELECTORS.optionSelector).length;
            headEl.setAttribute('data-wbo-group-count', String(count));
            const headingText = `${headEl.dataset.wboGroupLabel || headEl.textContent.trim()} (${count})`;
            const textNode = [...headEl.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
            if (textNode) textNode.textContent = headingText;
            else headEl.insertBefore(document.createTextNode(headingText), headEl.firstChild);
        }
        // Pill switches re-parent rows; re-assert the documented order on every sync.
        enforceShellGroupOrder(optionsHost);
        // A favorite can move from its special block after that block was filtered. Apply the
        // destination's visibility now so group switching cannot leave a stale hidden row.
        for (const row of favoriteOptions) row.classList.remove('wbo-dd-pin-hidden');
        placeBareGlobals();
        placeScriptPins();
        for (const row of mountedGlobalOptions) row.classList.remove('wbo-dd-pin-hidden');
        for (const row of barePinnedOptions) {
            const name = resolveEnhancedRowMeta(row)?.realName || getOptionText(row);
            row.classList.toggle('wbo-dd-pin-hidden', isPinFilter && !isActiveGlobalName(name) && !pinnedNamesFromSettings.has(name));
        }
        const misplaced = barePinnedOptions.filter((row) => row.closest('.wbo-pop-section')).length;
        pushDiagTrace('enh-pin:misplaced=' + misplaced);
        const firstSection = optionsHost.querySelector(':scope > .wbo-pop-section');
        const above = barePinnedOptions.filter((row) => !firstSection
            || Boolean(row.compareDocumentPosition(firstSection) & Node.DOCUMENT_POSITION_FOLLOWING)).length;
        pushDiagTrace(`enh-pin:above=${above},bare=${barePinnedOptions.length}`);
        if (favoritesSectionEl) pushDiagTrace('enh-favorites:block=1,rows=' + favoriteOptions.length
            + ',visible=' + (favoritesSectionEl.getClientRects().length ? 1 : 0)
            + ',visibleRows=' + favoriteOptions.filter((row) => row.getClientRects().length).length
            + ',collapsed=' + (favoritesSectionEl.classList.contains('wbo-dd-collapsed') ? 1 : 0));
        // Rows the host script (re)created after our pass have no title markup yet: fill them in,
        // otherwise that book keeps showing its plain file name.
        if (!isGlobalPopover) {
            let titled = 0;
            let fileNameLeft = 0;
            let charFileLeft = 0;
            for (const row of optionsHost.querySelectorAll(ENHANCED_POPOVER_SELECTORS.optionSelector)) {
                if (!(row instanceof HTMLElement) || row.querySelector('.wbo-gr-world-title')) continue;
                const meta = resolveEnhancedRowMeta(row);
                if (meta) syncEnhancedWorldOptionTitle(row, meta);
            }
            // Audit: how many rows still render a plain file name, and how many of those are bound
            // to a character (that is the 「当前角色世界书显示原名」 case).
            for (const row of optionsHost.querySelectorAll(ENHANCED_POPOVER_SELECTORS.optionSelector)) {
                if (!(row instanceof HTMLElement)) continue;
                const label = row.querySelector('.wbo-gr-world-title');
                const meta = resolveEnhancedRowMeta(row);
                if (label) titled += 1;
                else {
                    fileNameLeft += 1;
                    if (meta && (meta.groupId === SPECIAL_GROUPS.CHARACTER || meta.isCharBound)) charFileLeft += 1;
                }
            }
            pushDiagTrace(`enh-titles:titled=${titled},fileOnly=${fileNameLeft},charFileOnly=${charFileLeft}`);
        }
        syncEnhancedSearchBlock(searching);
        snapshotDiagStage(isGlobalPopover ? 'global-rendered' : 'editor-rendered', optionsHost, 'synced');
    };

    /**
     * Searching in the enhanced popover: draw our OWN result panel over the host list. The host
     * script re-renders rows, pins heights and hides things at will, which defeated every
     * DOM-level attempt — owning the panel removes all of that from the equation.
     * The panel is a per-container singleton, mounted on <body> (the popover clips and may
     * create a containing block), and it only lists books that actually exist in the select.
     */
    /** @type {Array<{ target: EventTarget, event: string, handler: any, options?: any }>} */
    const searchPanelListeners = [];
    const listenPanel = (target, event, handler, options) => {
        target.addEventListener(event, handler, options);
        searchPanelListeners.push({ target, event, handler, options });
    };
    const getSearchPanel = () => {
        const existing = containerEl._wboSearchPanel;
        return existing instanceof HTMLElement && existing.isConnected ? existing : null;
    };
    const removeEnhancedSearchPanel = () => {
        const panel = containerEl._wboSearchPanel;
        if (panel instanceof HTMLElement) {
            unbindDrawerSafeBubbleGuard?.(panel);
            panel.remove();
        }
        const listHost = containerEl._wboSearchPanelListHost;
        if (listHost instanceof HTMLElement) listHost.style.removeProperty('display');
        containerEl._wboSearchPanelListHost = null;
        containerEl._wboSearchPanel = null;
        containerEl._wboSearchPanelMount = null;
        containerEl.classList.remove('wbo-enhanced-searching');
        // A whitespace-only term made the host hide rows itself; clear every hiding artifact so the
        // list comes back instead of showing a few blank lines.
        optionsHost.querySelectorAll('.wbo-enhanced-search-hidden, .wbo-pop-search-hidden, .gr-option-hidden')
            .forEach((el) => {
                el.classList.remove('wbo-enhanced-search-hidden', 'wbo-pop-search-hidden', 'gr-option-hidden');
                if (el instanceof HTMLElement && el.style.display === 'none') el.style.removeProperty('display');
                if (el instanceof HTMLElement && el.hidden) el.hidden = false;
            });
        optionsHost.querySelectorAll('.wbo-enhanced-section-hidden, .wbo-pop-section.wbo-dd-group-hidden')
            .forEach((el) => el.classList.remove('wbo-enhanced-section-hidden'));
        optionsHost.querySelectorAll('.wbo-enhanced-search-empty').forEach((el) => el.remove());
        containerEl._wboSearchPanelWatcher?.disconnect?.();
        containerEl._wboSearchPanelWatcher = null;
        for (const entry of searchPanelListeners.splice(0)) {
            entry.target.removeEventListener(entry.event, entry.handler, entry.options);
        }
    };
    const positionEnhancedSearchPanel = () => {
        const panel = getSearchPanel();
        if (!panel) return;
        // In-flow mode: the panel sits where the list was, so geometry must stay untouched.
        // (Applying the fixed overlay styles here used to lift it over the pill bar.)
        if (panel.classList.contains('is-in-flow')) {
            for (const prop of ['position', 'left', 'top', 'width', 'maxHeight', 'zIndex', 'visibility', 'opacity', 'display']) {
                panel.style.removeProperty(prop);
            }
            pushDiagTrace('enh-panel:box=in-flow,' + Math.round(panel.getBoundingClientRect().height));
            return;
        }
        const rect = containerEl.getBoundingClientRect();
        const viewportH = globalThis.visualViewport?.height || globalThis.innerHeight || 768;
        const viewportW = globalThis.visualViewport?.width || globalThis.innerWidth || 1024;
        const viewportTop = globalThis.visualViewport?.offsetTop || 0;
        const searchRect = searchInput instanceof HTMLElement ? searchInput.getBoundingClientRect() : null;
        // If the popover reports a degenerate/off-screen box the panel would land outside the
        // viewport; fall back to a centred overlay instead of an invisible panel.
        const rectUsable = rect.width >= 160 && rect.height >= 80
            && rect.bottom > viewportTop && rect.top < viewportTop + viewportH;
        const width = rectUsable ? Math.min(Math.max(rect.width - 8, 240), viewportW - 12) : Math.min(520, viewportW - 24);
        const left = rectUsable
            ? Math.min(Math.max(4, rect.left + 4), Math.max(4, viewportW - width - 8))
            : Math.max(4, Math.round((viewportW - width) / 2));
        const rawTop = (searchRect?.bottom ?? (rectUsable ? rect.top + 44 : viewportTop + 72)) + 2;
        const top = Math.min(Math.max(viewportTop + 4, rawTop), viewportTop + viewportH - 160);
        const available = Math.max(120, viewportTop + viewportH - top - 8);
        panel.style.position = 'fixed';
        panel.style.left = left + 'px';
        panel.style.width = width + 'px';
        panel.style.top = top + 'px';
        panel.style.maxHeight = Math.min(available, Math.max(160, (rectUsable ? rect.height : viewportH) - 40)) + 'px';
        panel.style.zIndex = '100090';
        panel.style.visibility = 'visible';
        panel.style.opacity = '1';
        panel.style.display = 'flex';
        pushDiagTrace('enh-panel:box=' + [left, top, width, panel.getBoundingClientRect().height]
            .map((value) => Math.round(value)).join(',')
            + ',rectOk=' + (rectUsable ? 1 : 0)
            + ',searchBox=' + (searchInput instanceof HTMLElement ? 1 : 0));
    };
    /** Books that can actually be picked: the select may have detached hidden options. */
    const searchSelectEl = () => document.getElementById(isGlobalPopover ? 'world_info' : 'world_editor_select');
    const pickableNames = () => {
        const select = searchSelectEl();
        const names = new Set();
        if (!select) return names;
        for (const option of select.options) {
            const name = (option.dataset?.wboRealName || option.textContent || '').trim();
            if (name) names.add(name);
        }
        return names;
    };
    const isGloballySelected = (realName) => {
        try {
            return getGlobalSelectEls().some((select) => {
                const option = [...select.options].find((item) => (item.dataset?.wboRealName || item.textContent.trim()) === realName);
                return Boolean(option?.selected);
            });
        } catch {
            return false;
        }
    };
    const pickEnhancedSearchRow = (realName) => {
        const select = searchSelectEl();
        const option = select
            ? [...select.options].find((item) => (item.dataset?.wboRealName || item.textContent.trim()) === realName)
            : null;
        if (!select || !option) {
            // The book exists in the classification but not in this select (hidden group): keep the
            // term and the panel so the user is not left with an empty search.
            pushDiagTrace('enh-panel:missing-option');
            return;
        }
        const $jq = globalThis.jQuery;
        if (isGlobalPopover) {
            // Global list: a pick toggles whether the book is active globally, and the panel stays
            // open so several books can be toggled in a row.
            option.selected = !option.selected;
            if ($jq) $jq(select).trigger('change');
            else select.dispatchEvent(new Event('change', { bubbles: true }));
            pushDiagTrace('enh-panel:toggle');
            _lastEnhancedSearchTerm = '';
            renderEnhancedSearchPanel(searchInput instanceof HTMLInputElement
                ? searchInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
                : []);
            return;
        }
        if ($jq) $jq(select).val(option.value).trigger('change');
        else {
            select.value = option.value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (searchInput instanceof HTMLInputElement && searchInput.value) {
            searchInput.value = '';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        removeEnhancedSearchPanel();
        containerEl._wboPopState?.syncSections?.();
        pushDiagTrace('enh-panel:pick');
    };
    const ensureSearchPanel = () => {
        const existing = getSearchPanel();
        if (existing) return existing;
        const panel = document.createElement('div');
        panel.className = 'wbo-enhanced-search-panel is-in-flow';
        panel.setAttribute('data-wbo-ui', '1');
        panel.setAttribute('data-wbo-panel-owner', String(containerEl.dataset.wboSourceRole || 'editor'));
        // Put the panel INSIDE the popover's own scroll area and hide the host list: no fixed
        // positioning, no stacking-context gamble — it is in normal flow where the list used to be.
        const listHost = containerEl.querySelector('.gr-options-container') || optionsHost;
        const listParent = listHost?.parentElement || null;
        if (listParent) {
            listParent.insertBefore(panel, listHost);
            listHost.style.display = 'none';
            containerEl._wboSearchPanelListHost = listHost;
            pushDiagTrace('enh-panel:mount=in-flow');
        } else {
            const mount = containerEl.closest('#WorldInfo, dialog, .drawer, [role="dialog"]') || document.body;
            mount.appendChild(panel);
            pushDiagTrace('enh-panel:mount=' + (mount.id || mount.tagName.toLowerCase()));
        }
        containerEl._wboSearchPanel = panel;
        // Searching hides the host group heads: otherwise they linger over an empty list.
        containerEl.classList.add('wbo-enhanced-searching');
        bindDrawerSafeBubbleGuard(panel);
        const anchor = containerEl.parentElement;
        if (anchor) {
            const watcher = new MutationObserver(() => {
                if (containerEl.isConnected) return;
                watcher.disconnect();
                containerEl._wboSearchPanelWatcher = null;
                removeEnhancedSearchPanel();
            });
            watcher.observe(anchor, { childList: true });
            containerEl._wboSearchPanelWatcher = watcher;
        }
        listenPanel(panel, 'pointerdown', (ev) => {
            // Keep the search box focused: otherwise the host's blur handler closes the popover
            // before our click/pointerup ever fires.
            ev.preventDefault();
            ev.stopPropagation();
        }, true);
        const handlePick = (ev) => {
            ev.stopPropagation();
            const btn = ev.target instanceof Element ? ev.target.closest('[data-wbo-esp]') : null;
            if (btn) pickEnhancedSearchRow(btn.getAttribute('data-wbo-esp'));
        };
        listenPanel(panel, 'pointerup', handlePick, true);
        listenPanel(panel, 'click', handlePick, true);
        listenPanel(globalThis, 'resize', positionEnhancedSearchPanel);
        globalThis.visualViewport?.addEventListener?.('resize', positionEnhancedSearchPanel);
        globalThis.visualViewport?.addEventListener?.('scroll', positionEnhancedSearchPanel);
        searchPanelListeners.push({ target: globalThis.visualViewport, event: 'resize', handler: positionEnhancedSearchPanel });
        searchPanelListeners.push({ target: globalThis.visualViewport, event: 'scroll', handler: positionEnhancedSearchPanel });
        listenPanel(getScrollHost(), 'scroll', positionEnhancedSearchPanel, { passive: true });
        return panel;
    };
    const renderEnhancedSearchPanel = (tokens) => {
        const byName = _latestClassification?.byName;
        if (!byName) {
            removeEnhancedSearchPanel();
            return;
        }
        const available = pickableNames();
        const matches = [];
        for (const meta of byName.values()) {
            if (!meta?.realName) continue;
            if (available.size > 0 && !available.has(meta.realName)) continue;
            // Searching is global: the pill only filters the normal list, never the results.
            const hay = String(meta.searchableText || meta.realName.toLowerCase());
            if (tokens.every((token) => hay.includes(token))) matches.push(meta);
        }
        matches.sort((a, b) => String(a.primaryTitle || a.realName)
            .localeCompare(String(b.primaryTitle || b.realName), 'zh-Hans-CN'));
        const shown = matches.slice(0, 120);
        const panel = ensureSearchPanel();
        // In-flow mode simply inherits the popover's own colours (CSS) — copying the row colours
        // turned it into dark-on-dark / black-on-blue in themed setups.
        if (panel.classList.contains('is-in-flow')) {
            for (const prop of ['background', 'color', 'fontSize', 'border', 'boxShadow']) {
                panel.style.removeProperty(prop);
            }
        }
        const keepScroll = panel.scrollTop;
        if (matches.length === 0) {
            panel.innerHTML = '<div class="wbo-esp-empty">没有匹配的世界书</div>';
        } else {
            const head = matches.length > shown.length
                ? '搜索匹配到的世界书 (' + matches.length + '，显示前 ' + shown.length + ')'
                : '搜索匹配到的世界书 (' + matches.length + ')';
            const rowsHtml = shown.map((meta) => {
                const on = isGlobalPopover && isGloballySelected(meta.realName);
                return [
                    '<button type="button" class="wbo-esp-row' + (on ? ' is-on' : '') + '" data-wbo-esp="' + escHtml(meta.realName) + '">',
                    '    <span class="wbo-esp-main">',
                    isGlobalPopover ? '        <span class="wbo-esp-check" aria-hidden="true">' + (on ? '✓' : '') + '</span>' : '',
                    '        <span class="wbo-esp-title">' + escHtml(meta.primaryTitle || meta.realName) + '</span>',
                    (meta.subtitle ? '        <span class="wbo-esp-sub">' + escHtml(meta.subtitle) + '</span>' : ''),
                    '    </span>',
                    '    <span class="wbo-esp-origin">' + escHtml(meta.groupName || '未分组') + '</span>',
                    '</button>',
                ].join('');
            });
            panel.innerHTML = '<div class="wbo-esp-head">' + head + '</div>' + rowsHtml.join('');
        }
        panel.scrollTop = keepScroll;
        positionEnhancedSearchPanel();
        pushDiagTrace('enh-panel:matches=' + matches.length + ',shown=' + shown.length);
        // Geometry/visibility snapshot: catches "rows exist but are 0px / clipped" regressions.
        try {
            const host = findScrollableListEl(optionsHost, containerEl);
            const rows = [...optionsHost.querySelectorAll('.gr-option')];
            const visibleRows = rows.filter((row) => row.getClientRects().length > 0).length;
            pushDiagTrace('enh-metrics:rows=' + rows.length
                + ',visible=' + visibleRows
                + ',hostH=' + Math.round(host?.getBoundingClientRect?.().height || 0)
                + ',panelH=' + Math.round(panel.getBoundingClientRect().height)
                + ',pageScroll=' + Math.round(globalThis.document?.scrollingElement?.scrollTop || 0));
        } catch { /* metrics must never break the render */ }
        snapshotDiagStage('search', optionsHost);
    };
    let _lastEnhancedSearchTerm = '';
    const syncEnhancedSearchBlock = (searching) => {
        const raw = searchInput instanceof HTMLInputElement ? searchInput.value : '';
        const term = raw.trim();
        const tokens = term.toLowerCase().split(/\s+/).filter(Boolean);
        const whitespaceOnly = !term && raw.length > 0;
        // Always record the input state: an accidental space used to be invisible in the report.
        pushDiagTrace(`enh-search:raw=${raw.length},tokens=${tokens.length},ws=${whitespaceOnly ? 1 : 0}`
            + `,role=${isGlobalPopover ? 'global' : 'editor'}`);
        if (!searching || tokens.length === 0) {
            // A lone space used to leave a few blank rows (the host filters on its own handler after
            // us). We simply treat whitespace as "no search": the panel goes away and the host keeps
            // whatever it renders — chasing its hiding strategy was not worth the risk.
            removeEnhancedSearchPanel();
            _lastEnhancedSearchTerm = '';
            return;
        }
        if (term === _lastEnhancedSearchTerm && getSearchPanel()) {
            positionEnhancedSearchPanel();
            return;
        }
        _lastEnhancedSearchTerm = term;
        pushDiagTrace('enh-search:searching=1,tokens=' + tokens.length + ',role=' + (isGlobalPopover ? 'global' : 'editor'));
        renderEnhancedSearchPanel(tokens);
    };
    // Switching a pill while searching must refilter our own list too.
    const refreshEnhancedSearchForPill = () => {
        const term = searchInput instanceof HTMLInputElement ? searchInput.value.trim() : '';
        if (!term || !getSearchPanel()) return;
        _lastEnhancedSearchTerm = '';
        renderEnhancedSearchPanel(term.toLowerCase().split(/\s+/).filter(Boolean));
    };    // Keyboard: while the panel is open, arrows/enter act on it instead of the hidden host list.
    if (searchInput instanceof HTMLInputElement) {
        listenPanel(searchInput, 'keydown', (ev) => {
            const panel = getSearchPanel();
            if (!panel) return;
            const rows = [...panel.querySelectorAll('.wbo-esp-row')];
            if (rows.length === 0) return;
            const current = rows.findIndex((row) => row.classList.contains('is-active'));
            if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
                ev.preventDefault();
                const next = ev.key === 'ArrowDown'
                    ? Math.min(rows.length - 1, current + 1)
                    : Math.max(0, current <= 0 ? 0 : current - 1);
                rows.forEach((row, index) => row.classList.toggle('is-active', index === next));
                rows[next]?.scrollIntoView?.({ block: 'nearest' });
                return;
            }
            if (ev.key === 'Enter') {
                ev.preventDefault();
                const target = rows[current >= 0 ? current : 0];
                if (target) pickEnhancedSearchRow(target.getAttribute('data-wbo-esp'));
                return;
            }
            if (ev.key === 'Escape') removeEnhancedSearchPanel();
        }, true);
    }

    const popoverScrollHost = getScrollHost();
    const restoreTimers = [];
    const cancelRestore = () => {
        isRestoringScroll = false;
        while (restoreTimers.length) {
            const tid = restoreTimers.pop();
            clearTimeout(tid);
            _activePopoverRestoreTimers.delete(tid);
        }
    };
    const savePopoverScroll = () => {
        const host = getScrollHost();
        if (!isSearching() && host.isConnected && host.clientHeight > 0) {
            _dropdownMemory.scrollTopByGroup[activePillGroupId] = host.scrollTop;
        }
        writePillBarScrollMemory();
    };

    containerEl._wboPopState?.cancelRestore?.();
    containerEl._wboPopState = {
        getActivePillId: () => activePillGroupId,
        isSearching,
        isRestoringScroll: () => isRestoringScroll,
        syncSections,
        cancelRestore,
        savePopoverScroll,
        setActivePillId: (nextId) => {
            activePillGroupId = nextId;
        },
    };

    if (optionsHost.dataset.wboHostListenersBound !== '1') {
        optionsHost.dataset.wboHostListenersBound = '1';
        listenOnBorrowed(optionsHost, 'mousedown', (ev) => {
            const role = containerEl.dataset.wboPopoverRole;
            if (role !== 'global' && role !== 'editor') return;
            const head = ev.target instanceof Element ? ev.target.closest('.wbo-dd-group-head') : null;
            if (!head) return;
            ev.preventDefault();
            ev.stopPropagation();
        }, true);

        listenOnBorrowed(optionsHost, 'click', (ev) => {
            const role = containerEl.dataset.wboPopoverRole;
            if (role !== 'global' && role !== 'editor') return;
            const head = ev.target instanceof Element ? ev.target.closest('.wbo-dd-group-head') : null;
            if (!head) return;
            ev.preventDefault();
            ev.stopPropagation();
            const st = containerEl._wboPopState;
            const gid = head.getAttribute('data-wbo-dd-group');
            if (!st || !gid || head.classList.contains('is-isolated')) return;
            st.cancelRestore();
            const activePill = st.getActivePillId();
            const isolated = activePill !== SPECIAL_GROUPS.ALL;
            const before = isDropdownGroupCollapsed(gid, { isolated });
            const collapsed = setDropdownGroupCollapsed(gid, !before, { isolated, user: true });
            optionsHost.querySelectorAll('.wbo-enhanced-fold-active').forEach(el => el.classList.remove('wbo-enhanced-fold-active'));
            head.classList.add('wbo-enhanced-fold-active');
            containerEl._wboFoldGuardUntil = Date.now() + 250;
            containerEl._wboEnhancedFold = {
                hits: (containerEl._wboEnhancedFold?.hits || 0) + 1, misses: 0,
                gid, activePill, phase: ev.eventPhase, event: ev.type,
                store: isolated ? 'dropdownCollapsedSingle' : 'dropdownCollapsed', key: gid, before, collapsed,
            };
            st.syncSections();
        }, true);

        const onPopoverOptionPointerDown = (ev) => {
            const role = containerEl.dataset.wboPopoverRole;
            if (role !== 'global' && role !== 'editor') return;
            const row = ev.target instanceof Element ? ev.target.closest(ENHANCED_POPOVER_SELECTORS.optionSelector) : null;
            if (row && !ev.target.closest('.wbo-gr-pin-btn')) {
                const st = containerEl._wboPopState;
                if (!st) return;
                st.cancelRestore();
                st.savePopoverScroll();
                if (role === 'editor') {
                    rememberEditorListAnchor(getEnhancedPopoverOptionText(row), row, getScrollHost(), st.getActivePillId());
                }
            }
        };
        listenOnBorrowed(optionsHost, 'pointerdown', onPopoverOptionPointerDown, true);
        listenOnBorrowed(optionsHost, 'mousedown', onPopoverOptionPointerDown, true);
    }

    const initialPopPinnedCount = pinnedNamesFromSettings.size;
    if (isGlobalPopover || orderedSections.length >= 2 || initialPopPinnedCount > 0 || activePillGroupId === SPECIAL_GROUPS.PINNED) {
        const built = createDropdownFilterBar(
            [
                ...(initialPopPinnedCount > 0 || activePillGroupId === SPECIAL_GROUPS.PINNED
                    ? [{ id: SPECIAL_GROUPS.PINNED, label: `${isGlobalPopover ? '已收藏' : '★ 已收藏'} ${initialPopPinnedCount}` }]
                    : []),
                ...(globalsSectionEl
                    ? [{ id: EDITOR_GLOBALS_GROUP_ID, label: `全局世界书 ${mountedGlobalOptions.length}` }]
                    : []),
                ...orderedSections.map((sec) => ({
                    id: sec.id,
                    label: `${sec.name} ${(bucketByGroup.get(sec.id) || []).length + (isGlobalPopover
                        ? bareEditorItems.filter((el) => bareEditorMeta.get(el)?.groupId === sec.id).length : 0)}`,
                })),
            ],
            activePillGroupId,
            'wbo-pop-filter-bar',
            { namesOnly: true },
        );
        filterBar = built.barEl;
        pillScrollEl = built.scrollEl;

        for (const evtName of ['mousedown', 'touchstart']) {
            filterBar.addEventListener(evtName, (ev) => {
                ev.stopPropagation();
            });
        }
        filterBar.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const btn = ev.target instanceof Element ? ev.target.closest('.wbo-dd-pill') : null;
            if (!btn) return;
            ev.preventDefault();
            const scrollHost = getScrollHost();
            if (!isSearching() && scrollHost.clientHeight > 0) {
                _dropdownMemory.scrollTopByGroup[activePillGroupId] = scrollHost.scrollTop;
            }
            const gid = btn.getAttribute('data-wbo-pill') || SPECIAL_GROUPS.ALL;
            optionsHost.querySelectorAll('.wbo-enhanced-fold-active').forEach(el => el.classList.remove('wbo-enhanced-fold-active'));
            activePillGroupId = (gid === activePillGroupId && gid !== SPECIAL_GROUPS.ALL)
                ? SPECIAL_GROUPS.ALL
                : gid;
            // Persist per dropdown so reopening restores the chosen group.
            rememberPill(activePillGroupId);
            syncPillButtons();
            syncSections();
            refreshEnhancedSearchForPill();
            scrollHost.scrollTop = _dropdownMemory.scrollTopByGroup[activePillGroupId] ?? 0;
        });

        pillScrollEl.addEventListener('scroll', () => {
            if (!isRestoringScroll) writePillBarScrollMemory();
        }, { passive: true });

        if (!mountEnhancedDropdownBar(optionsHost, filterBar, searchInput)) {
            if (optionsHost === containerEl) containerEl.insertBefore(filterBar, sectionEls[0] || optionsHost.firstChild);
            else optionsHost.parentElement?.insertBefore(filterBar, optionsHost);
        }
    }

    // Listen on BOTH optionsHost and discovered scrollHost (and containerEl) in case popover layout settles lazily
    const scrollTargets = new Set([optionsHost, popoverScrollHost, containerEl]);
    for (const st of scrollTargets) {
        if (st.dataset.wboScrollBound === '1') continue;
        st.dataset.wboScrollBound = '1';
        listenOnBorrowed(st, 'scroll', () => {
            const role = containerEl.dataset.wboPopoverRole;
            if (role !== 'global' && role !== 'editor') return;
            const pState = containerEl._wboPopState;
            if (!pState) return;
            if (Date.now() > (containerEl._wboFoldGuardUntil || 0)) {
                optionsHost.querySelectorAll('.wbo-enhanced-fold-active').forEach(el => el.classList.remove('wbo-enhanced-fold-active'));
            }
            if (!pState.isRestoringScroll?.() && !pState.isSearching?.() && st.clientHeight > 0 && st.scrollHeight > st.clientHeight + 2) {
                _dropdownMemory.scrollTopByGroup[pState.getActivePillId()] = st.scrollTop;
            }
        }, { passive: true });
        listenOnBorrowed(st, 'wheel', () => {
            const role = containerEl.dataset.wboPopoverRole;
            if (role !== 'global' && role !== 'editor') return;
            optionsHost.querySelectorAll('.wbo-enhanced-fold-active').forEach(el => el.classList.remove('wbo-enhanced-fold-active'));
            containerEl._wboPopState?.cancelRestore();
        }, { passive: true });
        listenOnBorrowed(st, 'touchmove', () => {
            const role = containerEl.dataset.wboPopoverRole;
            if (role !== 'global' && role !== 'editor') return;
            optionsHost.querySelectorAll('.wbo-enhanced-fold-active').forEach(el => el.classList.remove('wbo-enhanced-fold-active'));
            containerEl._wboPopState?.cancelRestore();
        }, { passive: true });
    }

    if (searchInput instanceof HTMLInputElement && searchInput.dataset.wboPopSearchBound !== '1') {
        searchInput.dataset.wboPopSearchBound = '1';
        const syncSearch = () => {
            const role = containerEl.dataset.wboPopoverRole;
            if (role !== 'global' && role !== 'editor') return;
            const pState = containerEl._wboPopState;
            if (!pState) return;
            pState.cancelRestore();
            scheduleEnhancedRaf(() => {
                if (containerEl._wboPopState === pState) pState.syncSections();
            });
        };
        listenOnBorrowed(searchInput, 'compositionend', syncSearch);
        listenOnBorrowed(searchInput, 'input', (ev) => {
            if (!ev.isComposing) syncSearch();
        });
    }

    containerEl._wboOnPinChanged = () => {
        // Never touch the pill here: jumping to ★已收藏 on every pin click was the "clicking pin
        // switches to favourites" complaint. Just rebuild the list in place.
        delete containerEl.dataset.wboPopoverReady;
        delete containerEl.dataset.wboPinSig;
        enhanceCustomDropdownPopover(containerEl);
    };

    syncSections();
    const applyPopoverScroll = () => {
        if (!_observersActive || !isRestoringScroll || !containerEl.isConnected) return;
        const role = containerEl.dataset.wboPopoverRole;
        if (role !== 'global' && role !== 'editor') return;
        if (pillScrollEl && pillScrollEl.clientWidth > 0) {
            const max = Math.max(0, pillScrollEl.scrollWidth - pillScrollEl.clientWidth);
            pillScrollEl.scrollLeft = Math.max(0, Math.min(readPillBarScrollMemory(), max));
        }
        if (role === 'editor') {
            restoreEditorListPosition(getScrollHost(), activePillGroupId, (name) =>
                [...containerEl.querySelectorAll(ENHANCED_POPOVER_SELECTORS.optionSelector)].find((row) => getOptionText(row) === name));
            return;
        }
        const host = getScrollHost();
        if (host.clientHeight > 0) host.scrollTop = isGlobalOpening ? 0 : previousGlobalScrollTop;
    };
    applyPopoverScroll();
    scheduleEnhancedRaf(applyPopoverScroll);
    const scheduleRestoreTimer = (fn, delay) => {
        const tid = setTimeout(() => {
            _activePopoverRestoreTimers.delete(tid);
            fn();
        }, delay);
        restoreTimers.push(tid);
        _activePopoverRestoreTimers.add(tid);
    };
    scheduleRestoreTimer(applyPopoverScroll, 35);
    scheduleRestoreTimer(applyPopoverScroll, 110);
    scheduleRestoreTimer(() => {
        applyPopoverScroll();
        isRestoringScroll = false;
    }, 210);
    } finally {
        _containerObserverMap.get(containerEl)?.takeRecords();
        if (observedHost) _hostObserverMap.get(observedHost)?.takeRecords();
        delete containerEl.dataset.wboEnhancing;
    }
}

/**
 * Install lightweight observers on `#world_info`, `#world_editor_select`, and
 * `.character_world` popups so upstream `updateWorldInfoList()` refreshes keep
 * filtering intact without any polling!
 *
 * @param {() => void} onUpstreamWorldListChanged
 */
/** Read-only D0 snapshot: one entry per open Select2 dropdown (v2.35.236). */
function auditOpenDropdowns() {
    const result = [];
    if (typeof document === 'undefined') return result;
    const $ = globalThis.jQuery;
    const seen = new Set();
    const consider = (rawDropdownEl) => {
        const dropdownEl = resolveDropdownNode(rawDropdownEl);
        if (!(dropdownEl instanceof HTMLElement) || seen.has(dropdownEl) || !dropdownEl.isConnected) return;
        seen.add(dropdownEl);
        const heads = new Set(dropdownEl.querySelectorAll(
            '.wbo-dd-group-head, .wbo-global-group-head, .wbo-global-group-heading, .select2-results__group',
        ));
        result.push({
            dropdownId: ensureDropdownInstanceId(dropdownEl),
            bars: dropdownEl.querySelectorAll('.wbo-dd-filter-bar').length,
            pills: dropdownEl.querySelectorAll('[data-wbo-pill]').length,
            groupHeads: heads.size,
            rows: dropdownEl.querySelectorAll(
                'li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)',
            ).length,
        });
    };
    for (const selectEl of document.querySelectorAll('select')) {
        try {
            const inst = $ ? $(selectEl).data('select2') : null;
            if (inst?.isOpen?.()) consider(inst.$dropdown?.[0]);
        } catch { /* ignore */ }
    }
    for (const container of document.querySelectorAll('.select2-container--open')) {
        consider(container.querySelector('.select2-dropdown'));
    }
    return result;
}

/** Structure-only snapshot used by C0's ring buffer. */
function dropdownStructure(dropdownEl) {
    const bar = dropdownEl.querySelector('.wbo-global-dd-bar')
        || dropdownEl.querySelector('.wbo-dd-filter-bar');
    const rows = [...dropdownEl.querySelectorAll(
        'li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)',
    )];
    const visibleRows = rows.filter((row) => row.getBoundingClientRect().height > 0
        && !row.classList.contains('wbo-dd-pin-hidden')
        && !row.classList.contains('wbo-global-group-collapsed')).length;
    const heads = new Set(dropdownEl.querySelectorAll(
        '.wbo-dd-group-head, .wbo-global-group-head, .wbo-global-group-heading, .select2-results__group',
    ));
    const pills = dropdownEl.querySelectorAll('[data-wbo-pill]').length;
    const barH = Number(dropdownEl.dataset.wboBarH || 0);
    const barInDropdown = dropdownEl.dataset.wboBarInDropdown === '1';
    const barOwnsNode = dropdownEl.dataset.wboBarOwnsNode === '1';
    const barVisible = dropdownEl.dataset.wboBarVisible === '1';
    const clipped = dropdownEl.dataset.wboBarClipped === '1';
    return {
        bars: bar ? 1 : 0,
        pills,
        groups: Math.max(0, pills - 1),
        groupHeads: heads.size,
        rows: rows.length,
        visibleRows,
        clipped,
        barH,
        barInDropdown,
        barOwnsNode,
        barVisible,
        barInside: barInDropdown,
        placement: String(dropdownEl.dataset.wboBarPlacement || ''),
        usedGroupsFallback: dropdownEl.dataset.wboGroupsFallback === '1',
        noWrap: !dropdownEl.querySelector('.select2-results')?.parentElement,
        reinserted: dropdownEl.dataset.wboBarReinserted === '1',
        impossible: dropdownEl.dataset.wboBarImpossible === '1',
        groupsSource: String(dropdownEl.dataset.wboGroupsSource || 'classification'),
        pillLabelsSource: String(dropdownEl.dataset.wboPillLabelsSource || 'sections'),
        groupsSourceMismatch: dropdownEl.dataset.wboGroupsMismatch === '1',
        groupsRaw: Number(dropdownEl.dataset.wboGroupsRaw || 0),
        groupsFiltered: Number(dropdownEl.dataset.wboGroupsFiltered || 0),
        groupsFilterDropped: dropdownEl.dataset.wboGroupsFilterDropped === '1',
        barHiddenReason: String(dropdownEl.dataset.wboBarHiddenReason || ''),
    };
}

function barParentChain(barEl) {
    const parts = [];
    let node = barEl?.parentElement;
    for (let depth = 0; depth < 3 && node; depth += 1) {
        const tag = String(node.tagName || '').toLowerCase();
        const cls = String(node.className || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
        parts.push(`${tag}${node.id ? `#${node.id}` : ''}${cls ? `.${cls}` : ''}`);
        node = node.parentElement;
    }
    return parts.join(' < ');
}

function dropdownLogId(dropdownEl) {
    return String(dropdownEl?.id || dropdownEl?.className || '').slice(0, 80);
}

/**
 * C0: record every open/close snapshot. Zero user action; the detailed upload already calls
 * `wboBuildDiagnostic('dev')`, which now carries this ring.
 */
function snapshotRect(el) {
    if (!(el instanceof HTMLElement)) return null;
    const box = el.getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
}

/** R11-M: host theme values may be strings or objects; compare one stable identity, not references. */
function themeIdentity(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object') {
        for (const key of ['name', 'id', 'theme', 'title']) {
            if (typeof value[key] === 'string' && value[key]) return value[key];
        }
        try {
            const text = JSON.stringify(value);
            if (text && text !== '{}' && text.length <= 200) return text;
        } catch { /* ignore */ }
    }
    return String(value);
}

function themeLabel(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') return String(value.name || value.id || value.theme || '');
    return '';
}

function themeSnapshot(value) {
    return { key: themeIdentity(value), host: themeLabel(value) };
}

function snapshotHeading(head, root, theme) {
    if (!(head instanceof HTMLElement)) return null;
    const style = getComputedStyle(head);
    return {
        gid: head.dataset.wboDdGroup || head.dataset.mpToggle || null,
        color: style.color,
        background: style.backgroundColor,
        image: style.backgroundImage,
        boxShadow: style.boxShadow,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        rect: snapshotRect(head),
        icon: sampleFoldIcon(head),
        paint: readDropdownBackground(root, head, theme),
    };
}

/**
 * R11: store the last valid open-frame reading for one role before its nodes are torn down.
 * Called from every close path (and from select2:closing, before Select2 hides the dropdown).
 * Never overwrites a good snapshot with a hidden/zero-size frame.
 */
export function captureOpenVisualSnapshot(role, { root, bar, list, selectEl = null, entry = '' } = {}) {
    try {
        if (!role || !(root instanceof HTMLElement) || !(bar instanceof HTMLElement) || !(list instanceof HTMLElement)) return null;
        if (!bar.isConnected || !bar.getClientRects().length) return null;
        const toolbar = readDropdownToolbar(bar);
        const head = [...root.querySelectorAll('.wbo-dd-group-head')].find((el) => el.getClientRects().length);
        const rail = bar.querySelector('.wbo-dd-pill-scroll, .wbo-pills');
        const hostTheme = getPowerUserSettings()?.theme || null;
        const editorSelect = role === 'editor' ? (selectEl || document.getElementById('world_editor_select')) : null;
        const fontOf = (node) => node ? getComputedStyle(node).fontFamily : null;
        const snapshot = {
            openState: 'open',
            capturedBeforeClose: true,
            at: Date.now(),
            role,
            entry: entry || (selectEl?.id ? `#${selectEl.id}` : String(root.dataset.wboInstanceRole || 'dropdown')),
            instanceId: ensureDropdownInstanceId(root),
            theme: themeSnapshot(hostTheme),
            viewport: { width: globalThis.innerWidth, height: globalThis.innerHeight, dpr: globalThis.devicePixelRatio || 1 },
            search: toolbar?.seam?.searchWrapper || toolbar?.searchWrapper || null,
            bar: toolbar?.bar || { rect: snapshotRect(bar), background: getComputedStyle(bar).backgroundColor },
            all: toolbar?.all || null,
            button: toolbar?.buttonRect || null,
            rail: {
                scrollLeft: rail?.scrollLeft ?? null,
                scrollWidth: rail?.scrollWidth ?? null,
                clientWidth: rail?.clientWidth ?? null,
            },
            heading: snapshotHeading(head, root, hostTheme),
            ...(list._wboGlobalTitleOcclusion && { titleOcclusion: list._wboGlobalTitleOcclusion }),
            ...(editorSelect && { typography: { native: fontOf(editorSelect), host: fontOf(editorSelect.parentElement),
                search: fontOf(root.querySelector('.select2-search__field')), pill: fontOf(bar.querySelector('.wbo-dd-pill')),
                heading: fontOf(head), book: fontOf(list.querySelector('.wbo-s2-title')) } }),
            background: readDropdownBackground(root, list, hostTheme),
            rowsVisible: [...list.querySelectorAll('li[role="option"], [class*="-wi-global-selector-option"]')]
                .filter((el) => el.getClientRects().length).length,
        };
        (_diag.lastOpenSnapshots ??= {})[role] = snapshot;
        return snapshot;
    } catch { return null; }
}

/** rAF-throttled snapshot for scroll/toggle paths (never three reads in one frame). */
function scheduleOpenSnapshot(role, { root, bar, list } = {}) {
    if (!role || !(bar instanceof HTMLElement) || !(root instanceof HTMLElement) || !(list instanceof HTMLElement)) return;
    if (bar._wboSnapshotFrame) return;
    bar._wboSnapshotFrame = requestAnimationFrame(() => {
        bar._wboSnapshotFrame = null;
        captureOpenVisualSnapshot(role, { root, bar, list });
    });
}

/** Resolve a Select2 select into the three nodes the snapshot needs. */
function captureSnapshotForSelect(selectEl) {
    try {
        const role = selectEl?.id === 'world_editor_select' ? 'editor'
            : isGlobalSelectElement(selectEl) ? (selectEl === getPrimaryGlobalSelectEl() ? 'primaryGlobal' : 'select2Clone') : null;
        if (!role) return null;
        const inst = globalThis.jQuery?.(selectEl)?.data('select2');
        const root = resolveDropdownNode(inst?.$dropdown?.[0]);
        const bar = root?.querySelector('.wbo-dd-filter-bar');
        const list = root?.querySelector('.select2-results__options');
        return root && bar && list ? captureOpenVisualSnapshot(role, { root, bar, list, selectEl }) : null;
    } catch { return null; }
}

/** R11 mobile counterpart: the WBO in-place editor sheet has its own rail/list nodes. */
function captureMobilePickerSnapshot({ popover, pillsEl, listEl, searchInput, activePill = null } = {}) {
    try {
        if (!(popover instanceof HTMLElement) || !(pillsEl instanceof HTMLElement) || !(listEl instanceof HTMLElement)) return null;
        if (!pillsEl.getClientRects().length) return null;
        const pills = [...pillsEl.querySelectorAll('.wbo-pill, [data-mp-pill]')].filter((el) => el.getClientRects().length);
        const headings = [...popover.querySelectorAll('.wbo-mp-sec-head, .wbo-dd-group-head')];
        // R11-M: prefer a collapsible section head; the first visible head may be a static title.
        const head = headings.find((el) => el.getClientRects().length && (el.dataset.mpToggle || el.dataset.wboDdGroup))
            || headings.find((el) => el.getClientRects().length);
        const hostTheme = getPowerUserSettings()?.theme || null;
        const normalRow = [...listEl.querySelectorAll('.wbo-mp-row')]
            .find((row) => row.getClientRects().length && !row.classList.contains('is-selected'));
        const normalBookText = normalRow?.querySelector('.wbo-mp-row-title') || null;
        const star = normalRow?.querySelector('.wbo-mp-pin-btn');
        const theme = {
            ...themeSnapshot(hostTheme),
            palette: popover.dataset.wboPalette || '',
            themeClass: [...popover.classList].find((name) => name.startsWith('wbo-theme-')) || '',
        };
        const all = pills.find((el) => (el.dataset.mpPill || '') === '__all__');
        const scrollRail = pillsEl.classList.contains('is-expanded') ? pillsEl : pillsEl.querySelector('.wbo-mp-pills-scroll') || pillsEl;
        const button = pillsEl.querySelector('.wbo-pill-expand-btn') || popover.querySelector('#wbo-mp-expand');
        const snapshot = {
            openState: 'open',
            capturedBeforeClose: true,
            at: Date.now(),
            role: 'editor',
            entry: 'mobile-popover',
            instanceId: (popover.dataset.wboMpInstance ||= `mp-${++_dropdownInstanceSeq}`),
            theme,
            viewport: { width: globalThis.innerWidth, height: globalThis.innerHeight, dpr: globalThis.devicePixelRatio || 1 },
            search: { rect: snapshotRect(searchInput), valueLength: String(searchInput?.value || '').length },
            bar: { rect: snapshotRect(pillsEl), background: getComputedStyle(pillsEl).backgroundColor, image: getComputedStyle(pillsEl).backgroundImage },
            all: snapshotRect(all),
            button: snapshotRect(button),
            rail: { scrollLeft: scrollRail.scrollLeft, scrollWidth: scrollRail.scrollWidth, clientWidth: scrollRail.clientWidth },
            pills: pills.slice(0, 40).map((pill) => ({ id: pill.dataset.mpPill || '', active: pill.classList.contains('is-active'), rect: snapshotRect(pill) })),
            heading: snapshotHeading(head, popover, hostTheme),
            bookText: normalBookText ? { color: getComputedStyle(normalBookText).color,
                paint: readDropdownBackground(popover, normalBookText, hostTheme) } : null,
            typography: { native: getComputedStyle(document.getElementById('world_editor_select') || popover).fontFamily,
                host: getComputedStyle(document.getElementById('world_editor_select')?.parentElement || document.body).fontFamily,
                search: searchInput ? getComputedStyle(searchInput).fontFamily : null,
                pill: pills.length ? getComputedStyle(pills[0]).fontFamily : null,
                heading: head ? getComputedStyle(head).fontFamily : null,
                book: normalBookText ? getComputedStyle(normalBookText).fontFamily : null },
            favorite: star ? { color: getComputedStyle(star).color, artworkKeyline: popover.hasAttribute('data-wbo-artwork-star') } : null,
            background: readDropdownBackground(popover, listEl, hostTheme),
            rowsVisible: [...listEl.querySelectorAll('.wbo-mp-row')].filter((el) => el.getClientRects().length).length,
            stickyHeadOcclusion: listEl._wboStickyHeadOcclusion || null,
            activePill,
        };
        (_diag.lastOpenSnapshots ??= {}).editor = snapshot;
        return snapshot;
    } catch { return null; }
}

function recordDropdownSnapshot(selectEl, phase, { rebuilt = false } = {}) {
    if (!selectEl || typeof document === 'undefined') return null;
    try {
        const rawDropdownEl = globalThis.jQuery?.(selectEl)?.data('select2')?.$dropdown?.[0];
        const dropdownEl = resolveDropdownNode(rawDropdownEl);
        if (!(dropdownEl instanceof HTMLElement)) return null;
        const s = dropdownStructure(dropdownEl);
        const mounted = selectEl.selectedOptions?.length || 0;
        const reinsertedFresh = phase === 'open' && s.reinserted
            && dropdownEl.dataset.wboBarReinsertedLogged !== '1';
        if (reinsertedFresh) dropdownEl.dataset.wboBarReinsertedLogged = '1';
        const reasons = classifyDropdownCauses({
            ...s,
            mounted,
            rebuilt,
            reinserted: reinsertedFresh,
            impossible: phase === 'open' && s.impossible,
            clipped: phase === 'open' && s.clipped,
            hasGroupsData: Boolean(_latestClassification?.orderedSections?.length),
        });
        const entry = {
            at: new Date().toISOString(),
            phase,
            instanceId: ensureDropdownInstanceId(dropdownEl),
            dropdownId: dropdownLogId(dropdownEl),
            dropdownRawClass: String(rawDropdownEl?.className || ''),
            dropdownNodeClass: String(dropdownEl.className || ''),
            isPrimary: selectEl === getPrimaryGlobalSelectEl() || selectEl.id === 'world_editor_select',
            bars: s.bars,
            pills: s.pills,
            groupHeads: s.groupHeads,
            rows: s.rows,
            groups: s.groupsFiltered,
            groupsRaw: s.groupsRaw,
            groupsFiltered: s.groupsFiltered,
            hasGroupsData: Boolean(_latestClassification?.orderedSections?.length),
            clipped: s.clipped,
            rebuilt: Boolean(rebuilt),
            barH: s.barH,
            barInDropdown: s.barInDropdown,
            barOwnsNode: s.barOwnsNode,
            barVisible: s.barVisible,
            barAttachOk: dropdownEl.dataset.wboBarAttachOk === '1',
            barAttachReverted: Number(dropdownEl.dataset.wboBarAttachReverted || 0),
            hostGeometry: JSON.parse(dropdownEl.dataset.wboBarHostGeometry || 'null'),
            barParentChain: barParentChain(dropdownEl.querySelector('.wbo-global-dd-bar, .wbo-dd-filter-bar')),
            groupsSource: s.groupsSource,
            pillLabelsSource: s.pillLabelsSource,
            barHiddenReason: s.barHiddenReason,
            reason: reasons.join('|') || 'ok',
        };
        _dropdownOpenLog.push(entry);
        while (_dropdownOpenLog.length > DROPDOWN_LOG_MAX) _dropdownOpenLog.shift();
        dropdownEl.dataset.wboLastReason = entry.reason;
        return entry;
    } catch { return null; }
}

/** Read-only snapshot for `wboAuditConsistency()` (v2.35.234). */
function buildConsistencyAuditSnapshot() {
    const $ = globalThis.jQuery;
    const openGlobalDropdowns = getGlobalSelectEls().filter((sel) => {
        try { return Boolean($?.(sel)?.data('select2')?.isOpen?.()); } catch { return false; }
    }).length;
    const knownObservers = [
        _globalSelectObserver,
        _globalPromptObserver,
        _editorSelectObserver,
        _openDropdownResultsObserver,
    ].filter(Boolean).length;
    const result = buildConsistencyAudit({
        settings: _latestSettings,
        classification: _latestClassification,
        activeGlobals: getActiveGlobalWorldSet(),
        manualFoldAll: _dropdownMemory.manualFoldAll,
        manualFoldSingle: _dropdownMemory.manualFoldSingle,
        doc: typeof document !== 'undefined' ? document : null,
        openGlobalDropdownCount: openGlobalDropdowns,
        cleanupMapSize: _openGlobalDropdownCleanups.size,
        observerCount: knownObservers + _activeEnhancedObservers.size,
        lifecycleActive: Boolean(_observersActive),
        barScrollMemoryKeys: Object.keys(_dropdownMemory.globalPillBarScrollByInstance || {}).length,
        globalInstanceIds: new Set([...document.querySelectorAll('[data-wbo-global-instance]')]
            .map((el) => el.dataset.wboGlobalInstance).filter(Boolean)).size,
    });
    // D0: the audit report carries the same per-dropdown structure the console probe returns.
    result.dropdowns = auditOpenDropdowns();
    return result;
}

export function startNativeObservers(onUpstreamWorldListChanged) {
    stopNativeObservers();
    _observersActive = true;
    // 所有 document / window 级监听统一挂在同一个 AbortController 上（AGENTS §21）：
    // 之前这些诊断监听（logDown / logKey / 原生动作窗口 / IME / 焦点）是函数内闭包，
    // stopNativeObservers 里既拿不到引用也没法 remove，`onDisable` 之后它们还在收事件。
    _lifecycle = new AbortController();
    const signal = _lifecycle.signal;
    // Blind adaptation for third-party worldbook dropdowns: scheduled from the press handler below.
    // A script disabled without a reload leaves its <style>/dropdown shells behind, and those
    // rules keep overriding ours: drop them as soon as we boot.
    cleanupStaleEnhancedArtifacts();
    invalidateScriptTreesCache();
    // Console helpers: structure-only diagnostics for bug reports, plus a zero-console path
    // through the settings panel (both never emit a book, character or group name).
    if (typeof globalThis.window !== 'undefined') {
        globalThis.window.wboBuildDiagnostic = (mode = 'env') => buildDiagnosticReport(mode);
    // W5-③：真机复验「无保存键即折叠」的一键入口。
    globalThis.window.wboResetFoldMemory = () => resetFoldMemory();
        // Read-only consistency audit (v2.35.234): never writes settings or DOM.
        globalThis.window.wboAuditConsistency = () => buildConsistencyAuditSnapshot();
        // D0 (v2.35.236): per-open-dropdown structure only; no names.
        globalThis.window.wboAuditDropdowns = () => auditOpenDropdowns();
        installDrawerWatcher();
        installErrorCapture({ signal });
        // Sanitized UI log: enough to replay a broken interaction, no names.
        const logDown = (event) => {
            pushDiagUi('down', event.target instanceof Element ? event.target : null);
            // Arm the pointer sequence of this gesture. The tail listeners (pointerup / click) are
            // created here — on the first real press inside a worldbook area — and never at boot.
            noteNativeGestureDown(event);
            // 顺手记一份渲染接管样本：报告常常是在下拉关掉之后才生成的。
            noteRenderTakeoverSample();
            // Some host selectors open and replace their pressed node before a click can occur.
            if (event.button === 0 && event.isPrimary !== false) watchForeignDropdownOpen(event);
            scheduleForeignGrouping('press');
        };
        const logKey = (event) => {
            const navigation = ['Tab', 'Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete'];
            pushDiagUi(`key:${navigation.includes(event.key) ? event.key : 'text'}`, event.target instanceof Element ? event.target : null);
            if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) watchForeignDropdownOpen(event);
        };
        document.addEventListener('pointerdown', logDown, { capture: true, signal });
        document.addEventListener('click', watchForeignDropdownOpen, { capture: true, signal });
        // Two global boxes (a third-party clone) must stay in lockstep. Capture runs before the
        // host's own change handlers; the guard inside avoids feedback when we dispatch on clones.
        document.addEventListener('change', (event) => {
            if (isGlobalSelectElement(event.target)) syncGlobalSelectSelection(event.target);
        }, { capture: true, signal });
        // Native entry actions (移动 / 复制) build their target list from the <select>s. Restore hidden
        // options as soon as the native entry panel opens, and again right before any click inside it,
        // so the target list is complete without the user doing anything special.
        if (!globalThis.window.__wboNativeEntryRestoreBound) {
            globalThis.window.__wboNativeEntryRestoreBound = true;
            const restoreForNative = (stage) => {
                try {
                    if (restoreAllDetachedOptions()) pushDiagTrace('native-entry:options-restored@' + stage);
                } catch { /* never block the native UI */ }
            };
            // Native entry actions (复制 / 移动 / 删除) build their target list from the <select>s.
            // Restore the hidden options exactly when such an action is about to run — NOT on every
            // press. Doing it on pointerdown reflowed the whole panel mid-gesture: the global book
            // list visibly flickered (127 ⇄ 209 options) and on iOS/Tauri the synthesized click was
            // dropped, so the editor dropdown looked dead and the panel needed several taps.
            document.addEventListener('click', (event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (!target?.closest('#world_popup, #world_popup_entries_list')) return;
                if (isOwnUiElement(target)) return;
                if (!nativeActionLike(resolveNativeActionTarget(target))) return;
                restoreForNative('action-click');
            }, { capture: true, signal });
            // Probe: proves whether a click on the native entry controls reaches the page at all. If
            // the line is missing from a report, something upstream swallowed it; if it is present,
            // the host's own handler is the one doing nothing.
            document.addEventListener('click', (event) => {
                const target = event.target instanceof Element ? event.target : null;
                // The native actions finish inside a host `dialog.popup` (target-book picker / delete
                // confirm). That click is outside the entry area, so it gets its own follow-up window
                // instead of being dropped — otherwise "确定之后到底删没删" stays unanswerable.
                const dialog = dialogOf(target);
                if (dialog) noteNativeDialogFollowUp(dialog, target);
                // Never assume where the entry rows live: ST versions differ (drawer `#WorldInfo`,
                // list `#world_popup_entries_list`, editor `#world_popup`). Cover all of them.
                const host = target?.closest(NATIVE_WB_AREA_SELECTOR);
                if (!host) return;
                if (target.closest('.wbo-enhanced-search-panel, .wbo-pop-filter-bar, .wbo-modal')) return;
                // Anything the plugin drew itself is never a native entry action.
                if (target.closest('.wbo-btn, [data-wbo-ui], [data-wbo-popover-role], .gr-container-enhanced, .wbo-s2-item, #wbo-mobile-picker-overlay')) return;
                // The gesture that produced this click stays referenced: its down/up/click flags are
                // what separates "never dispatched" from "dispatched and dropped".
                const gesture = _gestureActive;
                const button = resolveNativeActionTarget(target);
                const label = (button?.textContent || button?.getAttribute?.('title') || '').trim().slice(0, 16);
                const cls = String(button?.getAttribute?.('class') ?? button?.className ?? '').slice(0, 32);
                // Only instrument clicks that look like entry actions (复制 / 转移 / 删除 / 移动). Anything
                // else — including our own triggers — must not create observers or snapshots.
                const looksLikeEntryAction = nativeActionLike(button)
                    || /(copy|move|transfer|duplicate|trash|delete)/i.test(cls)
                    || /复制|转移|删除|移动/.test(`${label} ${button?.getAttribute?.('title') || ''}`);
                if (!looksLikeEntryAction) {
                    noteUnresolvedRowClick(target, gesture);
                    return;
                }
                // Our capture listener runs BEFORE the host's handler: make sure the row still tells
                // the host which entry and which book it belongs to (stale attributes = silent bail).
                const attrsRepaired = repairNativeRowActionAttrs();
                pushDiagTrace(`native-entry:click,cls=${cls},label=${label},host=${host.id || String(host.className || '').slice(0, 16)}`
                    + (attrsRepaired > 0 ? `,attrs=${attrsRepaired}` : ''));
                // Outcome: did the action actually change anything? 复制/转移 must change a row count.
                const countRows = () => diagRowCount();
                const countOptions = () => (document.getElementById('world_editor_select')?.options.length ?? -1);
                // The target list of 复制/转移 comes from these selects: their size must be stable.
                const countGlobalOptions = () => {
                    const select = getPrimaryGlobalSelectEl();
                    return select instanceof HTMLSelectElement ? select.options.length : -1;
                };
                const countCtxWorlds = () => {
                    const names = (getHostContext?.() || {}).world_names;
                    if (Array.isArray(names)) return names.length;
                    return Array.isArray(globalThis.world_names) ? globalThis.world_names.length : -1;
                };
                const countToast = () => document.querySelectorAll('.toast, .toast-body, .toast-title').length;
                const countSelect2 = () => document.querySelectorAll('.select2-container--open, .select2-dropdown').length;
                const listEl = document.getElementById('world_popup_entries_list');
                const before = {
                    rows: countRows(),
                    options: countOptions(),
                    globalOptions: countGlobalOptions(),
                    detached: getDetachedWorldNames().length,
                    ctxWorlds: countCtxWorlds(),
                    toast: countToast(),
                    select2: countSelect2(),
                    errors: _diag.errors.length,
                    // Which entry row this click was aimed at, and the identity of the whole set.
                    row: rowRefOf(button) || rowRefOf(target),
                    uids: rowSetFingerprint(listEl),
                };
                // Snapshot the state BEFORE the host reacts, so a report shows what the click landed on
                // regardless of what happens afterwards.
                snapshotNativeEntryState('click-' + (label || 'unknown'));
                // Watch what the host adds/removes in the next 500ms: a picker that appears and closes,
                // or nothing at all, is the difference between "no handler" and "handler failed".
                const delta = { added: [], removed: [] };
                const deltaObserver = new MutationObserver((mutations) => {
                    for (const mutation of mutations) {
                        for (const node of mutation.addedNodes) {
                            if (node instanceof Element && delta.added.length < 6) {
                                delta.added.push(`${node.tagName.toLowerCase()}.${String(node.className || '').slice(0, 20)}`);
                            }
                        }
                        for (const node of mutation.removedNodes) {
                            if (node instanceof Element && delta.removed.length < 6) {
                                delta.removed.push(`${node.tagName.toLowerCase()}.${String(node.className || '').slice(0, 20)}`);
                            }
                        }
                    }
                });
                try { deltaObserver.observe(document.body, { childList: true, subtree: false }); } catch { /* ignore */ }
                setTimeout(() => { try { deltaObserver.disconnect(); } catch { /* ignore */ } }, 600);
                // Row-level re-render counter. Also created only here: one action click, one observer,
                // disconnected after the window closes.
                const listWatch = { childList: 0, added: 0, removed: 0, attributes: 0 };
                let listObserver = null;
                if (listEl) {
                    try {
                        listObserver = new MutationObserver((mutations) => {
                            for (const mutation of mutations) {
                                if (mutation.type !== 'childList') {
                                    listWatch.attributes += 1;
                                    continue;
                                }
                                listWatch.childList += 1;
                                listWatch.added += mutation.addedNodes.length;
                                listWatch.removed += mutation.removedNodes.length;
                            }
                        });
                        listObserver.observe(listEl, { childList: true, subtree: true });
                    } catch { listObserver = null; }
                }
                const probeHit = (() => {
                    try {
                        const rect = button?.getBoundingClientRect?.();
                        if (!rect) return 'none';
                        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                        return hit ? `${hit.tagName.toLowerCase()}.${String(hit.className || '').slice(0, 24)}` : 'none';
                    } catch { return 'none'; }
                })();
                setTimeout(() => {
                    // A timer may outlive the document (tests, page unload): never let it throw.
                    if (typeof document === 'undefined') return;
                    try {
                    const after = { rows: countRows(), options: countOptions() };
                    const entry = {
                        label,
                        cls,
                        hit: probeHit,
                        before: before.rows,
                        after: after.rows,
                        optionsBefore: before.options,
                        optionsAfter: after.options,
                        changed: before.rows !== after.rows || before.options !== after.options,
                        domAdded: delta.added.slice(0, 4).join('|'),
                        domRemoved: delta.removed.slice(0, 4).join('|'),
                        toast: document.querySelectorAll('.toast, .toast-body, .toast-title').length,
                        select2Open: document.querySelectorAll('.select2-container--open, .select2-dropdown').length,
                        // Which control was actually resolved, and the event sequence behind it.
                        probeKind: nativeActionLike(button) ? 'action' : 'other',
                        probeTarget: button ? `${button.tagName.toLowerCase()}.${String(button.className || '').slice(0, 24)}` : 'none',
                        gesture: gestureSummary(gesture),
                        gestureSeq: gesture?.n ?? 0,
                        // Target-book candidates: were the hidden options really put back, and did the
                        // host still see the same index → book mapping afterwards?
                        globalOptionsBefore: before.globalOptions,
                        globalOptionsAfter: countGlobalOptions(),
                        detachedBefore: before.detached,
                        detachedAfter: getDetachedWorldNames().length,
                        ctxWorldsBefore: before.ctxWorlds,
                        ctxWorldsAfter: countCtxWorlds(),
                        // Non-zero means the host handler ran and threw (see `errors`).
                        errorsGained: _diag.errors.length - before.errors,
                        rowsAdded: listWatch.added,
                        rowsRemoved: listWatch.removed,
                        listReplaced: Boolean(listEl && document.getElementById('world_popup_entries_list') !== listEl),
                        // Row identity + entry-set identity: the only way to tell "nothing happened"
                        // from "one row was silently swapped".
                        rowUid: before.row?.uid ?? '-',
                        rowIndex: before.row?.index ?? -1,
                        uidsBefore: before.uids.hash,
                        uidsAfter: rowSetFingerprint(document.getElementById('world_popup_entries_list')).hash,
                        rowSetChanged: before.uids.hash !== rowSetFingerprint(document.getElementById('world_popup_entries_list')).hash,
                        // Row attributes had to be rewritten before the host handler ran: that is
                        // exactly the "silent bail" case (no dialog, no error) this fix targets.
                        attrsRepaired,
                        // The dialog the host opened for this action, as the host built it (target
                        // select included) — the baseline for "did our picker hand it a real value".
                        openDialog: describeOpenDialog(),
                    };
                    _diag.nativeActions.push(entry);
                    if (_diag.nativeActions.length > 10) _diag.nativeActions.shift();
                    pushDiagTrace(`native-entry:action,label=${label},row=${entry.rowUid}@${entry.rowIndex}`
                        + `,rows=${entry.before}->${entry.after},changed=${entry.changed ? 1 : 0}`
                        + `,set=${entry.rowSetChanged ? 1 : 0},added=${entry.domAdded ? 1 : 0},toast=${entry.toast},s2=${entry.select2Open}`
                        + `,muts=${listWatch.childList},det=${entry.detachedBefore}->${entry.detachedAfter},err=${entry.errorsGained}`);
                    snapshotNativeEntryState('after-' + (label || 'click'));
                    } catch { /* never let a diagnostic timer throw */ }
                }, 500);
                // 1s settle window: the host may react late (a picker opens, a confirm dialog appears,
                // a toast lands). Only then can "silently ignored" be told from "slow".
                const settleTimer = setTimeout(() => {
                    if (typeof document === 'undefined') return;
                    try {
                        const entry = _diag.nativeActions[_diag.nativeActions.length - 1];
                        const endUids = rowSetFingerprint(document.getElementById('world_popup_entries_list'));
                        const settled = {
                            rows: countRows(),
                            uids: endUids.hash,
                            uidsCount: endUids.count,
                            rowSetChanged: before.uids.hash !== endUids.hash,
                            options: countOptions(),
                            globalOptions: countGlobalOptions(),
                            detached: getDetachedWorldNames().length,
                            ctxWorlds: countCtxWorlds(),
                            toast: countToast(),
                            select2: countSelect2(),
                            listMutations: listWatch.childList,
                            rowsAdded: listWatch.added,
                            rowsRemoved: listWatch.removed,
                            errorsGained: _diag.errors.length - before.errors,
                            listReplaced: Boolean(listEl && document.getElementById('world_popup_entries_list') !== listEl),
                            gesture: gestureSummary(gesture),
                        };
                        // Attach to the entry this window belongs to, not to whatever landed last.
                        if (entry && entry.label === label && entry.cls === cls) entry.settled = settled;
                        else _diag.nativeActions.push({ label, cls, settled, late: true });
                    } catch { /* never let a diagnostic timer throw */ } finally {
                        try { listObserver?.disconnect(); } catch { /* ignore */ }
                    }
                }, 1000);
                if (typeof settleTimer?.unref === 'function') settleTimer.unref();
            }, { capture: true, signal });
            const popupWatcher = new MutationObserver(() => {
                const popup = document.getElementById('world_popup');
                if (!popup || popup.style.display === 'none') return;
                restoreForNative('popup-open');
                // Snapshot while the editor is visible: by the time the report is exported the popup
                // is usually closed and every measurement would read zero.
                snapshotNativeEntryState('popup-open');
            });
            const attachPopupWatcher = () => {
                const popup = document.getElementById('world_popup');
                if (popup) popupWatcher.observe(popup, { attributes: true, attributeFilter: ['style', 'class'] });
            };
            if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attachPopupWatcher, { once: true });
            else attachPopupWatcher();
            // Row-level changes (expand an entry, re-render, delete) also refresh the snapshot, throttled
            // so a long session cannot flood the buffer.
            let lastSnapshotAt = 0;
            /**
             * 只有"真的增删了条目行"才值得拍快照（AGENTS §25 / 卡顿 M5）。
             * 之前观察的是 `childList + subtree + attributes['class','style']`：
             * 宿主每改一次行 class（hover/选中/禁用态都会改）就进回调，一次全量扫行。
             * 现在：① 去掉 attributes 观察；② 回调里只看 `addedNodes / removedNodes` 有没有条目行。
             */
            const mutationsTouchEntryRows = (mutations) => {
                for (const m of mutations) {
                    if (m.type !== 'childList') continue;
                    const bucket = [m.addedNodes, m.removedNodes];
                    for (const nodes of bucket) {
                        for (const node of nodes || []) {
                            if (!(node instanceof Element)) continue;
                            if (node.matches?.('[data-uid], li.select2-results__option, .world_entry')) return true;
                            if (node.querySelector?.('[data-uid], li.select2-results__option, .world_entry')) return true;
                        }
                    }
                }
                return false;
            };
            const throttledSnapshot = (mutations = null) => {
                if (Array.isArray(mutations) && !mutationsTouchEntryRows(mutations)) return;
                const now = globalThis.performance?.now?.() || Date.now();
                if (now - lastSnapshotAt < 900) return;
                lastSnapshotAt = now;
                const list = document.getElementById('world_popup_entries_list');
                if (!list || !list.getClientRects().length) return;
                snapshotNativeEntryState('list-change');
            };
            // Created lazily: registering a MutationObserver at boot shifted the host observer order
            // and broke the listener-cleanup contract the tests (and upstream) rely on.
            /** @type {MutationObserver | null} */
            let listObserver = null;
            const ensureListObserver = () => {
                if (listObserver) return;
                const list = document.getElementById('world_popup_entries_list');
                if (!list) return;
                listObserver = new MutationObserver(throttledSnapshot);
                listObserver.observe(list, { childList: true, subtree: true });
                throttledSnapshot();
            };
            globalThis.window.__wboEnsureListObserver = ensureListObserver;
        }
        document.addEventListener('keydown', logKey, { capture: true, signal });
        // IME / search-box lifecycle: the "typing closes the search box but the keyboard stays"
        // report can only be proven with composition + blur counters.
        let composing = false;
        document.addEventListener('compositionstart', (event) => {
            composing = true;
            _diag.ime.compositionStart += 1;
            pushDiagUi('ime-start', event.target instanceof Element ? event.target : null);
        }, { capture: true, signal });
        document.addEventListener('compositionend', (event) => {
            composing = false;
            _diag.ime.compositionEnd += 1;
            pushDiagUi('ime-end', event.target instanceof Element ? event.target : null);
        }, { capture: true, signal });
        document.addEventListener('focusin', (event) => {
            const target = event.target;
            if (target instanceof Element && target.closest('.gr-search-input, .gr-search-box, .wbo-enhanced-search-panel')) {
                _diag.ime.focus += 1;
            }
        }, { capture: true, signal });
        document.addEventListener('focusout', (event) => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            if (!target.closest('.gr-search-input, .gr-search-box')) return;
            _diag.ime.blur += 1;
            if (composing) _diag.ime.blurDuringComposition += 1;
            pushDiagUi('search-blur', target);
        }, { capture: true, signal });
        globalThis.window.addEventListener?.('error', (event) => {
            const message = String(event?.message || event?.error?.message || 'error');
            _diag.errors.push(sanitizeDiagText(message));
            if (_diag.errors.length > 6) _diag.errors.shift();
        }, { signal });
        // A rejected promise used to be invisible: `errors: []` then wrongly read as "nothing failed".
        globalThis.window.addEventListener?.('unhandledrejection', (event) => {
            const reason = event?.reason;
            const message = String(reason?.message || reason || 'unhandled-rejection');
            _diag.errors.push('promise: ' + sanitizeDiagText(message));
            if (_diag.errors.length > 6) _diag.errors.shift();
        }, { signal });
        globalThis.window.wboTitleReport = () => {
            const cls = _latestClassification;
            if (!cls) return { error: 'no classification yet' };
            const hash = (text) => {
                let h = 5381;
                for (const ch of String(text)) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
                return h.toString(16).padStart(8, '0').slice(0, 6);
            };
            const characters = Array.isArray(getHostContext?.()?.characters) ? getHostContext().characters : [];
            const charLore = getCharLoreEntries?.() || [];
            let charGroupBooks = 0;
            let charBookWithoutOwner = 0;
            let charBookTitleIsFileName = 0;
            let charBookWithSubtitle = 0;
            let ungroupedBooks = 0;
            const rows = [];
            for (const [name, meta] of cls.byName) {
                if (meta?.groupId === SPECIAL_GROUPS.UNGROUPED) ungroupedBooks += 1;
                if (meta?.groupId !== SPECIAL_GROUPS.CHARACTER) continue;
                charGroupBooks += 1;
                const owners = meta.charOwners || [];
                const titleIsFileName = meta.primaryTitle === meta.realName;
                if (owners.length === 0) charBookWithoutOwner += 1;
                if (titleIsFileName) charBookTitleIsFileName += 1;
                if (meta.subtitle) charBookWithSubtitle += 1;
                rows.push({
                    id: hash(name),
                    owners: owners.length,
                    orphanOnly: owners.length > 0 && owners.every((owner) => owner.orphan),
                    sources: [...new Set(owners.map((owner) => owner.source))].join('+'),
                    titleIsFileName,
                    hasSubtitle: Boolean(meta.subtitle),
                });
            }
            const overrides = Object.values(_latestSettings?.charBookOverrides || {});
            return {
                plugin: 'worldbook-organizer',
                titleMode: _latestSettings?.charBookTitleMode,
                aliasMode: _latestSettings?.aliasTitleMode,
                flags: {
                    showCharBooks: Boolean(_latestSettings?.showCharBooks),
                    hideCharBooksByDefault: Boolean(_latestSettings?.hideCharBooksByDefault),
                    adaptCharBindPopup: _latestSettings?.adaptCharBindPopup !== false,
                },
                characters: {
                    total: characters.length,
                    shallow: characters.filter((ch) => ch?.shallow).length,
                    withPrimary: characters.filter((ch) => typeof ch?.data?.extensions?.world === 'string' && ch.data.extensions.world.trim()).length,
                },
                charLore: {
                    entries: charLore.length,
                    extraBooks: charLore.reduce((sum, entry) => sum + (entry?.extraBooks?.length || 0), 0),
                },
                overrides: {
                    includeInChar: overrides.filter((value) => value === 'include_in_char').length,
                    excludeFromChar: overrides.filter((value) => value === 'exclude_from_char').length,
                },
                classification: {
                    books: cls.byName.size,
                    charGroupBooks,
                    charBookWithoutOwner,
                    charBookTitleIsFileName,
                    charBookWithSubtitle,
                    ungroupedBooks,
                },
                rows,
            };
        };
    }

    // Keep the browser default action for panel selects without reaching document-level overrides.
    const selectEvents = ['mousedown', 'touchend', 'keydown'];
    const prepareDropdownGesture = (event) => {
        if (event.type === 'keydown') _enhancedSearchKeyboardIntent = event.key === 'Tab';
        else _enhancedSearchKeyboardIntent = false;
        if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
        const target = event.target;
        if (!(target instanceof Element) || !document.querySelector(ENHANCED_STYLE_SELECTOR)) return;
        if (isEditorSelectTriggerTarget(target)) {
            // The script reads the options during document capture, before native opening hooks.
            syncEditorBeforeOpen();
            sharedPopoverOpening = {
                role: 'editor',
                at: Date.now(),
                previous: document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId),
            };
            return;
        }
        const select = target.closest('select');
        if (!select) return;
        if (!select.closest('.wbo-modal, .weg-modal, #wbo-extension-settings')) return;
        event.stopPropagation();
    };
    for (const event of selectEvents) globalThis.addEventListener?.(event, prepareDropdownGesture, true);
    removePluginSelectIsolation = () => {
        for (const event of selectEvents) globalThis.removeEventListener?.(event, prepareDropdownGesture, true);
    };

    let openBeforePress = false;
    const recoverClick = (event) => {
        const display = event.target instanceof Element ? event.target.closest(ENHANCED_GLOBAL_DISPLAY) : null;
        if (!display) return;
        const chip = event.target.closest('.gr-select2-chip-remove')?.closest('.gr-select2-chip');
        const chipValue = chip?.dataset.value;
        const checked = getGlobalSelectEls().flatMap((select) => [...select.selectedOptions]);
        const chipName = chip?.querySelector('span')?.textContent.trim();
        const activeOption = chip ? checked.find((option) => option.textContent.trim() === chipName)
            || checked.find((option) => option.value === chipValue) : null;
        const closing = openBeforePress;
        const openPopover = hasOpenEnhancedGlobalPicker() ? document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId) : null;
        if (!activeOption && !closing && openPopover) return;
        clearTimeout(enhancedGlobalRecoveryTimer);
        enhancedGlobalRecoveryTimer = setTimeout(() => {
            enhancedGlobalRecoveryTimer = null;
            if (!display.isConnected) return;
            if (activeOption) {
                if (!activeOption.selected) return;
                restoreGlobalPickerFromStaleDisplay(display);
                setGlobalWorldActive(activeOption.dataset.wboRealName || activeOption.textContent.trim(), false);
            } else if (closing) {
                if (openPopover?.isConnected && hasOpenEnhancedGlobalPicker()) {
                    openPopover.remove();
                    restoreGlobalPickerFromStaleDisplay(display);
                }
            } else if (!hasOpenEnhancedGlobalPicker()) {
                restoreGlobalPickerFromStaleDisplay(display, { open: true });
            }
        }, 160);
    };
    const rememberPress = (event) => {
        if (event.target instanceof Element && event.target.closest(ENHANCED_GLOBAL_DISPLAY)) {
            openBeforePress = Boolean(hasOpenEnhancedGlobalPicker());
        }
    };
    let nativeGlobalPress = null;
    let nativeGlobalTapTimer = null;
    const resolveNativeGlobalOpener = target => {
        if (!(target instanceof Element) || target.closest('.select2-selection__choice__remove, .select2-selection__clear')) return null;
        const selection = target.closest('.select2-selection');
        if (!selection) return null;
        const select = getGlobalSelectEls().find(el => globalThis.jQuery?.(el).data('select2')?.$container?.[0]?.contains(selection));
        return select ? { select, selection } : null;
    };
    const visibleGlobalResult = select => {
        const inst = globalThis.jQuery?.(select).data('select2');
        const native = resolveDropdownNode(inst?.$dropdown?.[0] || inst?.dropdown?.$dropdown?.[0]);
        if (hasPaintedDropdownBox(native)) return native;
        return hasOpenEnhancedGlobalPicker() ? document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId) : null;
    };
    const resultSample = select => {
        const root = visibleGlobalResult(select);
        if (!root) return { visible: false, rect: null, rowsVisible: 0, reason: 'not-open' };
        const { left, top, width, height } = root.getBoundingClientRect();
        const list = root.querySelector('.select2-results__options, .gr-options') || root;
        const bounds = list.getBoundingClientRect();
        const toolbar = root.querySelector('.wbo-enhanced-sticky');
        const visibleTop = Math.max(top, bounds.top, toolbar?.getBoundingClientRect().bottom || 0);
        const visibleBottom = Math.min(top + height, bounds.bottom);
        const rows = [...root.querySelectorAll('.gr-option, li[role="option"]')];
        const liveRows = rows.filter(el => el.getClientRects().length);
        const fullyVisible = liveRows.filter(el => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + Math.min(30, r.width / 2), r.top + r.height / 2);
            return r.top >= visibleTop - 1 && r.bottom <= visibleBottom + 1 && (hit === el || el.contains(hit));
        });
        return { visible: true, rect: { left, top, width, height }, visibility: getComputedStyle(root).visibility,
            path: root.matches('.select2-dropdown') ? 'select2-global' : 'enhanced-global',
            rowKind: 'book-option', rowsRendered: rows.length, rowsNotHidden: liveRows.length, rowsVisible: fullyVisible.length,
            firstComplete: Boolean(fullyVisible.length),
            bars: root.querySelectorAll('.wbo-global-dd-bar, .wbo-pop-filter-bar').length,
            pills: root.querySelectorAll('[data-wbo-pill]').length };
    };
    const onNativeGlobalDown = event => {
        clearTimeout(nativeGlobalTapTimer);
        nativeGlobalTapTimer = null;
        nativeGlobalPress = null;
        if (event.pointerType !== 'touch' || !isNativeMobileSelectMode()
            || _latestSettings?.enhancedScriptMode === 'off' || !document.querySelector(ENHANCED_STYLE_SELECTOR)) return;
        const opener = resolveNativeGlobalOpener(event.target);
        if (!opener) return;
        const record = { downAt: Date.now(), pointerId: event.pointerId, trigger: 'native-select2',
            target: event.target.closest('.select2-selection__choice') ? 'selected-label' : 'selection',
            before: resultSample(opener.select), clickAt: null, reason: 'pressed' };
        const attempts = _diag.globalOpenAttempts ??= [];
        attempts.push(record);
        if (attempts.length > 12) attempts.shift();
        nativeGlobalPress = { ...opener, record, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    };
    const onNativeGlobalMove = event => {
        if (nativeGlobalPress?.id === event.pointerId && Math.hypot(event.clientX - nativeGlobalPress.x, event.clientY - nativeGlobalPress.y) > 8) {
            nativeGlobalPress.moved = true;
            nativeGlobalPress.record.reason = 'scroll';
        }
    };
    const onNativeGlobalCancel = event => {
        if (nativeGlobalPress?.id !== event.pointerId) return;
        nativeGlobalPress.record.reason = 'cancelled';
        clearTimeout(nativeGlobalTapTimer);
        nativeGlobalPress = null;
    };
    const onNativeGlobalUp = event => {
        const press = nativeGlobalPress;
        if (!press || press.id !== event.pointerId) return;
        press.record.upAt = Date.now();
        if (press.moved || resolveNativeGlobalOpener(event.target)?.select !== press.select) return;
        // Give the host's real click its full turn. Recovery calls Select2's API; it never dispatches a click.
        nativeGlobalTapTimer = setTimeout(() => {
            nativeGlobalTapTimer = null;
            if (nativeGlobalPress !== press || !press.selection.isConnected
                || document.getElementById('WorldInfo')?.classList.contains('closedDrawer')) return;
            if (press.record.before.visible) { press.record.reason = 'already-open'; press.record.after = resultSample(press.select); return; }
            if (visibleGlobalResult(press.select)) {
                press.record.reason = 'host-opened'; press.record.after = resultSample(press.select); return;
            }
            const $select = globalThis.jQuery?.(press.select);
            const inst = $select?.data('select2');
            if (!inst || !hasPaintedDropdownBox(press.selection)) return;
            if (inst.isOpen?.()) $select.select2('close');
            $select.select2('open');
            press.record.reason = press.record.clickAt ? 'click-without-visible-list' : 'tap-without-click';
            press.record.afterApi = resultSample(press.select);
            nativeGlobalTapTimer = setTimeout(() => {
                nativeGlobalTapTimer = null;
                if (nativeGlobalPress === press) press.record.after = resultSample(press.select);
            }, 80);
            pushDiagTrace('global-recover:' + press.record.reason);
        }, 400);
    };
    const onNativeGlobalClick = event => {
        if (!nativeGlobalPress) return;
        if (resolveNativeGlobalOpener(event.target)?.select !== nativeGlobalPress.select) {
            clearTimeout(nativeGlobalTapTimer); nativeGlobalPress.record.reason = 'click-elsewhere'; nativeGlobalPress = null; return;
        }
        nativeGlobalPress.record.clickAt = Date.now();
        nativeGlobalPress.record.clickPhase = event.eventPhase;
    };
    const nativeGlobalEvents = [['pointerdown', onNativeGlobalDown], ['pointermove', onNativeGlobalMove],
        ['pointercancel', onNativeGlobalCancel], ['pointerup', onNativeGlobalUp], ['click', onNativeGlobalClick]];
    for (const [type, listener] of nativeGlobalEvents) document.addEventListener(type, listener, { capture: true, passive: true, signal });
    document.addEventListener('pointerdown', rememberPress, true);
    document.addEventListener('click', recoverClick, true);
    enhancedGlobalClickHandler = () => {
        clearTimeout(nativeGlobalTapTimer);
        nativeGlobalPress = null;
        for (const [type, listener] of nativeGlobalEvents) document.removeEventListener(type, listener, true);
        document.removeEventListener('pointerdown', rememberPress, true);
        document.removeEventListener('click', recoverClick, true);
    };
    if (document.head) {
        enhancedStyleObserver = new MutationObserver((records) => {
            const detachedStyle = records.some((record) => [...record.removedNodes].some((node) =>
                node instanceof Element && node.matches(ENHANCED_STYLE_SELECTOR),
            ));
            if (detachedStyle && !document.querySelector(ENHANCED_STYLE_SELECTOR)) {
                clearEnhancedPresetGroups(document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId));
                if (hasOpenEnhancedGlobalPicker()) document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId)?.remove();
                restoreGlobalPickerFromStaleDisplay(document.querySelector(ENHANCED_GLOBAL_DISPLAY));
            }
        });
        enhancedStyleObserver.observe(document.head, { childList: true });
    }
    // G1/R11: record real theme changes when they happen (not only at export time).
    const themeSignature = () => {
        const cs = getComputedStyle(document.documentElement);
        const read = (name) => typeof cs?.getPropertyValue === 'function' ? cs.getPropertyValue(name) : '';
        const host = getPowerUserSettings()?.theme;
        const text = [read('--SmartThemeBlurTintColor'), read('--SmartThemeBodyColor'),
            read('--SmartThemeChatTintColor'), host?.name || host || ''].join('|');
        let hash = 5381;
        for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
        return String(hash >>> 0);
    };
    const recordThemeFlip = () => {
        const hash = themeSignature();
        if (!_diag.lastTheme) { _diag.lastTheme = hash; return; }
        if (hash === _diag.lastTheme) return;
        _diag.lastTheme = hash;
        _diag.themeFlips.push(`+${Math.round(performance.now() / 1000)}s ${hash}`);
    };
    recordThemeFlip();
    enhancedHostThemeObserver = new MutationObserver(() => {
        // Only a real theme variable/setting change counts; unrelated style/class noise is ignored.
        recordThemeFlip();
        document.querySelectorAll('[data-wbo-enhanced-host-theme], [data-wbo-enhanced-style], [data-wbo-editor-picker]')
            .forEach((element) => {
                if (element.hasAttribute('data-wbo-editor-picker')) {
                    element._wboRefreshToolbarSurface?.();
                    element._wboRefreshSurface?.();
                    return;
                }
                syncEnhancedHostTheme(element);
                element._wboReleaseResultsSurface?.refresh();
            });
        // T3: closed mirror triggers also follow stylesheet/theme updates.
        document.querySelectorAll('#wbo-mobile-editor-trigger, .wbo-popup-select-trigger').forEach((trigger) => {
            const selectEl = trigger._wboSourceSelect || (trigger.id === MOBILE_TRIGGER_ID ? _mobileEditorAnchorSelect : null);
            if (selectEl) mirrorNativeSelectAppearance(selectEl, trigger);
        });
        // T2/R11: a theme swap must re-read the effective dropdown surface for every open box,
        // otherwise headings keep the previous theme's colour until the next open.
        if (_surfaceRefreshFrame === null) {
            _surfaceRefreshFrame = requestAnimationFrame(() => {
                _surfaceRefreshFrame = null;
                document.querySelectorAll('.select2-dropdown[data-wbo-instance-role], [data-wbo-popover-role], [class*="-wi-global-selector-dropdown"], .gr-container-enhanced')
                    .forEach((element) => element._wboRefreshSurface?.());
            });
        }
    });
    for (const element of [document.documentElement, document.body]) {
        if (element) enhancedHostThemeObserver.observe(element, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    // A theme can be applied by replacing or editing a <style> block instead of touching :root.
    enhancedHostThemeObserver.observe(document.head, { childList: true, subtree: true, characterData: true });

    const scheduleResync = () => {
        if (_isApplying) return;
        resetGlobalSelectSignatures();
        _lastEditorSignature = null;
        clearTimeout(_resyncTimer);
        _resyncTimer = setTimeout(() => {
            if (_isApplying) return;
            onUpstreamWorldListChanged?.();
        }, 180);
    };

    const globalEls = getGlobalSelectEls();
    if (globalEls.length) {
        _globalSelectObserver = new MutationObserver(scheduleResync);
        // Observe direct childList ONLY (zero subtree cost)
        for (const globalEl of globalEls) {
            _globalSelectObserver.observe(globalEl, { childList: true, subtree: false });
        }
        const promptParents = [...new Set(globalEls.map((el) => el.parentElement).filter(Boolean))];
        if (promptParents.length) {
            _globalPromptObserver = new MutationObserver(syncEnhancedGlobalPrompt);
            for (const parent of promptParents) {
                _globalPromptObserver.observe(parent, { childList: true, subtree: true });
            }
            syncEnhancedGlobalPrompt();
        }
    }

    const editorEl = document.getElementById('world_editor_select');
    if (editorEl) {
        let hasBoundDisplay = Boolean(reconcileEditorEntrypoint(editorEl));
        _editorSelectObserver = new MutationObserver((records) => {
            const moved = records.some(({ target, addedNodes, removedNodes }) => target === editorEl
                || [...addedNodes, ...removedNodes].some((node) => node.nodeType === Node.ELEMENT_NODE
                    && (node.contains(editorEl) || node.matches('.select2-container'))));
            if (!moved) return;
            const boundNow = Boolean(reconcileEditorEntrypoint(editorEl));
            if (boundNow !== hasBoundDisplay) {
                hasBoundDisplay = boundNow;
                if (!boundNow) {
                    _lastEditorSignature = null;
                    scheduleResync();
                }
            }
            if (records.some((record) => record.target === editorEl && record.type === 'childList')) scheduleResync();
        });
        _editorSelectObserver.observe(editorEl, { childList: true, attributes: true, attributeFilter: ['class'] });
        const popup = editorEl.closest('#world_popup');
        if (popup) _editorSelectObserver.observe(popup, { childList: true, subtree: true });

        // Native mobile `<select>` fallback: skip completely when signature is already clean
        // so tapping the native iOS `<select>` triggers 0ms of plugin work before the system menu opens!
        _editorNativeOpenHandler = () => {
            if (_lastEditorSignature !== null) return;
            if (isNativeMobileSelectMode()) {
                syncEditorBeforeOpen();
            }
        };
        editorEl.addEventListener('mousedown', _editorNativeOpenHandler);
        editorEl.addEventListener('focus', _editorNativeOpenHandler);
    }

    // Desktop Select2:
    // 1. On `select2:opening` (window level), assert our `<optgroup>`s right before render.
    // 2. On `select2:open`, attach collapsible group headers + in-dropdown group filter bar.
    // 3. On `select2:close`, clean up temporary dropdown listeners/bar immediately.
    const $ = globalThis.jQuery;
    if ($) {
        _editorSelect2OpeningHandler = (ev) => {
            if (ev?.target?.id === 'world_editor_select') {
                reconcileEditorEntrypoint(ev.target);
                closeAllOpenWorldDropdowns({ except: 'editor' });
                syncEditorBeforeOpen();
            } else if (isGlobalSelectElement(ev?.target)) {
                closeAllOpenWorldDropdowns({ except: 'global' });
            }
        };
        _editorSelect2OpenHandler = (ev) => {
            if (ev?.target?.id === 'world_editor_select') {
                const editorSelect = ev.target;
                requestAnimationFrame(() => {
                    enhanceOpenEditorDropdown();
                    recordDropdownSnapshot(editorSelect, 'open');
                    setTimeout(() => captureSnapshotForSelect(editorSelect), 120);
                });
            } else if (isGlobalSelectElement(ev?.target)) {
                const globalSelect = ev.target;
                requestAnimationFrame(() => {
                    // Lazy decoration: a third-party clone may appear long after boot. Filter and
                    // patch it on first open, then attach the same group heads/filter bar as the
                    // host-owned #world_info.
                    if (_latestClassification && _latestSettings) {
                        applyGlobalWorldSelectFilterToSelect(globalSelect, _latestClassification, _latestSettings);
                    }
                    enhanceOpenGlobalDropdown(globalSelect);
                    recordDropdownSnapshot(globalSelect, 'open');
                    setTimeout(() => captureSnapshotForSelect(globalSelect), 120);
                });
            }
        };
        // R11: Select2 hides the dropdown before `select2:close`, so read the last visible
        // frame here (select2:closing) while the rects are still real.
        _editorSelect2ClosingHandler = (ev) => {
            const selectEl = ev?.target;
            if (!selectEl) return;
            const role = selectEl.id === 'world_editor_select' ? 'editor'
                : isGlobalSelectElement(selectEl) ? (selectEl === getPrimaryGlobalSelectEl() ? 'primaryGlobal' : 'select2Clone') : null;
            if (!role) return;
            try {
                const inst = globalThis.jQuery?.(selectEl)?.data('select2');
                const root = resolveDropdownNode(inst?.$dropdown?.[0]);
                const bar = root?.querySelector('.wbo-dd-filter-bar');
                const list = root?.querySelector('.select2-results__options');
                if (root && bar && list) captureOpenVisualSnapshot(role, { root, bar, list, selectEl });
            } catch { /* diagnostics must never block close */ }
        };
        _editorSelect2CloseHandler = (ev) => {
            if (ev?.target?.id === 'world_editor_select') {
                recordDropdownSnapshot(ev.target, 'close');
                cleanupOpenEditorDropdown();
                if (_pinDirtyOnClose && _latestSettings && _latestClassification) {
                    _pinDirtyOnClose = false;
                    applyAllNativeWorldFilters(_latestClassification, _latestSettings);
                }
            } else if (isGlobalSelectElement(ev?.target)) {
                recordDropdownSnapshot(ev.target, 'close');
                cleanupOpenGlobalDropdown(ev.target);
                if (_pinDirtyOnClose && _latestSettings && _latestClassification) {
                    _pinDirtyOnClose = false;
                    applyAllNativeWorldFilters(_latestClassification, _latestSettings);
                }
            }
        };
        $(window).on('select2:opening.wboEditorOpen', _editorSelect2OpeningHandler);
        $(window).on('select2:open.wboEditorOpen', _editorSelect2OpenHandler);
        $(window).on('select2:closing.wboEditorOpen', _editorSelect2ClosingHandler);
        $(window).on('select2:close.wboEditorOpen', _editorSelect2CloseHandler);
    }

    // Pre-attach hidden character/chat worldbooks synchronously in CAPTURE phase BEFORE
    // SillyTavern's `#world_button` or `.chat_lorebook_button` click handler calls
    // `openWorldInfoEditor(worldName)` -> `$('#world_editor_select').val(idx).trigger('change')`!
    _docWorldJumpPreAttach = (ev) => {
        const t = ev.target instanceof Element ? ev.target : null;
        if (!t || ev.shiftKey || ev.altKey) return;

        const wiChoice = t.closest('#WIMultiSelector .select2-selection__choice');
        if (wiChoice) {
            if (t.closest('.select2-selection__choice__remove')) return;
            const displayEl = wiChoice.querySelector('.select2-selection__choice__display');
            const rawTitle = (
                displayEl?.textContent ||
                wiChoice.getAttribute('title') ||
                wiChoice.textContent ||
                ''
            ).replace(/^\s*×\s*/, '').trim();
            if (rawTitle) {
                ensureEditorOptionAttached(rawTitle);
            }
            return;
        }

        if (t.closest('#world_button')) {
            const ctx = getHostContext();
            const $ = globalThis.jQuery;
            const chid = $ ? $('#set_character_world').data('chid') : undefined;
            const ch = chid !== undefined && chid !== -1 ? ctx?.characters?.[chid] : null;
            const charWorldInput = document.getElementById('character_world');
            const worldName =
                ch?.data?.extensions?.world ||
                (charWorldInput instanceof HTMLInputElement ? charWorldInput.value : '') ||
                (ch?.avatar ? _latestSettings?.cachedCharBindings?.[ch.avatar]?.primary : '') ||
                '';
            if (worldName) {
                ensureEditorOptionAttached(worldName);
            }
            return;
        }

        if (t.closest('.chat_lorebook_button')) {
            const ctx = getHostContext();
            const chatWorld = ctx?.chatMetadata?.world_info || '';
            if (chatWorld) {
                ensureEditorOptionAttached(chatWorld);
            }
            return;
        }

        if (t.closest('#persona_lore_button')) {
            const pu = getPowerUserSettings();
            const personaWorld = pu?.persona_description_lorebook || '';
            if (personaWorld) {
                ensureEditorOptionAttached(personaWorld);
            }
        }
    };
    document.addEventListener('mousedown', _docWorldJumpPreAttach, true);
    document.addEventListener('click', _docWorldJumpPreAttach, true);

    // Guard against SillyTavern's `$(document).on('click')` unpinned-drawer auto-closer
    // firing when opening `#world_editor_select` / `#world_info` spawns a body-mounted
    // Select2 dropdown or custom popover directly under the pointer between pointerdown & click!
    const sweepOpenEnhancedPopovers = () => {
        if (!_observersActive || typeof document === 'undefined') return;
        document.querySelectorAll(ENHANCED_POPOVER_SELECTORS.containerSelector).forEach((el) => {
            if (el instanceof HTMLElement && el.isConnected) {
                enhanceCustomDropdownPopover(el);
            }
        });
    };
    let lastSweepPointer = null;
    const schedulePopoverSweep = (ev) => {
        if (!_observersActive) return;
        // Consume only one matching compatibility event, never a new pointer opening.
        if (ev.type === 'mousedown') {
            const pointer = lastSweepPointer;
            lastSweepPointer = null;
            const elapsed = pointer ? Date.now() - pointer.at : -1;
            if (pointer?.target === ev.target && elapsed >= 0 && elapsed < 500) return;
        } else if (ev.type === 'pointerdown') {
            lastSweepPointer = { target: ev.target, at: Date.now() };
        }
        scheduleEnhancedRaf(sweepOpenEnhancedPopovers);
        for (const delay of [35, 110]) {
            const timer = setTimeout(() => {
                _sweepPopoverTimers.delete(timer);
                sweepOpenEnhancedPopovers();
            }, delay);
            _sweepPopoverTimers.add(timer);
        }
    };

    _docDrawerGuardMouseDown = (ev) => {
        const t = ev.target instanceof Element ? ev.target : null;
        if (!t) return;
        const inSortTrigger = isNativeSortTriggerTarget(t);
        const inGlobalTrigger = Boolean(
            t.closest(`#world_info, #WIMultiSelector, ${ENHANCED_POPOVER_SELECTORS.displaySelector}`),
        );
        const inEditorTrigger = isEditorSelectTriggerTarget(t);
        const enhancedContainer = t.closest(ENHANCED_POPOVER_SELECTORS.containerSelector);
        const dropdownTrigger = t.closest('select, .gr-select2-display, .select2-selection, #wbo-mobile-editor-trigger');
        if (!enhancedContainer && dropdownTrigger) {
            const sourceSelect = dropdownTrigger.closest('select') || findOwningSelectSibling(dropdownTrigger.closest('.select2-container, .gr-select2-display'));
            const isPreset = sourceSelect?.id === 'settings_preset_openai'
                || dropdownTrigger.dataset.grSelectId === 'settings_preset_openai'
                || Boolean(dropdownTrigger.querySelector('#select2-settings_preset_openai-container'));
            sharedPopoverOpening = {
                role: inSortTrigger ? 'sort' : inGlobalTrigger ? 'global' : inEditorTrigger ? 'editor' : isPreset ? 'preset' : 'other',
                at: Date.now(),
                previous: document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId),
            };
        }
        const inWorldEnhanced = Boolean(
            enhancedContainer instanceof HTMLElement && detectEnhancedPopoverRole(enhancedContainer) !== null,
        );
        const s2Drop = t.closest('.select2-dropdown');
        const inSortS2Drop = Boolean(s2Drop?.querySelector('#select2-world_info_sort_order-results'));
        const inWorldS2Drop = Boolean(s2Drop && !inSortS2Drop);
        if (inGlobalTrigger) {
            closeAllOpenWorldDropdowns({ except: 'global' });
            schedulePopoverSweep(ev);
        } else if (inEditorTrigger) {
            closeAllOpenWorldDropdowns({ except: 'editor' });
            schedulePopoverSweep(ev);
        } else if (
            !inWorldEnhanced &&
            !inWorldS2Drop &&
            (inSortTrigger || t.closest('#world_popup .gr-select2-display, #world_popup .select2-container'))
        ) {
            closeAllOpenWorldDropdowns({ except: 'global' });
        }
        const inWorldSelect = Boolean(
            inGlobalTrigger ||
            inEditorTrigger ||
            t.closest('#WIMultiSelector .select2-container, #wbo-mobile-picker-overlay, .wbo-mp-backdrop, .wbo-mp-popover') ||
            inWorldS2Drop ||
            inWorldEnhanced,
        );
        // A host sort menu can disappear on mousedown, before the resulting click reaches the drawer guard.
        if (inWorldSelect || inSortTrigger || inSortS2Drop || enhancedContainer?.dataset.wboSourceRole === 'sort') {
            _lastWorldSelectMouseDownAt = Date.now();
        } else {
            _lastWorldSelectMouseDownAt = 0;
        }
    };
    _docDrawerGuardClick = (ev) => {
        const wiDrawer = document.getElementById('WorldInfo');
        if (!wiDrawer || wiDrawer.classList.contains('closedDrawer')) return;
        const t = ev.target instanceof Element ? ev.target : null;
        if (!t) return;
        if (t.closest?.('.drawer-icon')) return;
        const enhancedContainer = t.closest?.(ENHANCED_POPOVER_SELECTORS.containerSelector);
        const inWorldEnhanced = Boolean(
            enhancedContainer instanceof HTMLElement && detectEnhancedPopoverRole(enhancedContainer) !== null,
        );
        const s2Drop = t.closest?.('.select2-dropdown');
        const inWorldS2Drop = Boolean(s2Drop && !s2Drop.querySelector('#select2-world_info_sort_order-results'));
        const inDropdownOverlay = Boolean(
            inWorldEnhanced ||
            inWorldS2Drop ||
            t.closest?.('#wbo-mobile-picker-overlay, .wbo-mp-backdrop, .wbo-mp-popover'),
        );
        // A host can replace the clicked trigger before bubbling; its original path is still authoritative.
        const inWorldTriggerPath = (ev.composedPath?.() || [t]).some((node) => node instanceof Element && node.matches(
            '#world_info, #WIMultiSelector, #world_editor_select, #wbo-mobile-editor-trigger, '
            + '.gr-select2-display[data-gr-select-id="world_info"], .gr-select2-display[data-gr-select-id="world_editor_select"]',
        ));
        const isRecentOrphanClick =
            Date.now() - _lastWorldSelectMouseDownAt < 500 &&
            (t === document.body || t === document.documentElement || !t.isConnected);
        if (inDropdownOverlay || inWorldTriggerPath || isRecentOrphanClick || consumePickerDismissClick(ev)) {
            ev.stopPropagation();
        }
    };
    _docDrawerGuardHtmlClick = (ev) => {
        if (ev.target !== document.documentElement || !_lastWorldSelectMouseDownAt
            || Date.now() - _lastWorldSelectMouseDownAt >= 500) return;
        _lastWorldSelectMouseDownAt = 0;
        ev.stopPropagation();
    };
    document.addEventListener('pointerdown', _docDrawerGuardMouseDown, true);
    document.addEventListener('mousedown', _docDrawerGuardMouseDown, true);
    // An html-retargeted click never passes through body; only that orphan case is intercepted early.
    document.addEventListener('click', _docDrawerGuardHtmlClick, true);
    // Attach on `document.body` in BUBBLE phase (fires AFTER all dropdown inner buttons/options,
    // and strictly BEFORE SillyTavern's `$(document).on('click')` unpinned-drawer auto-closer!).
    document.body.addEventListener('click', _docDrawerGuardClick);

    const worldDrawer = document.getElementById('WorldInfo');
    if (worldDrawer) {
        _worldDrawerCloseObserver = new MutationObserver(() => {
            if (!_observersActive || !worldDrawer.classList.contains('closedDrawer')) return;
            clearTimeout(enhancedGlobalRecoveryTimer);
            enhancedGlobalRecoveryTimer = null;
            _lastWorldSelectMouseDownAt = 0;
            closeAllOpenWorldDropdowns();
        });
        _worldDrawerCloseObserver.observe(worldDrawer, { attributes: true, attributeFilter: ['class'] });
    }

    // Lightweight popup observer: inspects only newly added top-level dialog/popup/custom-dropdown nodes
    _charPopupObserver = new MutationObserver((mutations) => {
        for (const [select, cleanup] of _extrasCleanups) if (!select.isConnected) cleanup();
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (!(node instanceof HTMLElement)) continue;
                if (node.id === ENHANCED_POPOVER_SELECTORS.globalContainerId || node.classList.contains(ENHANCED_POPOVER_SELECTORS.containerClass)) {
                    markIfPersistentPopover(node);
                    ensureEnhancedContainerObserver(node);
                    const syncRole = detectEnhancedPopoverRole(node);
                    if (syncRole) {
                        node.dataset.wboPopoverRole = syncRole;
                        bindDrawerSafeBubbleGuard(node);
                    }
                    scheduleEnhancedRaf(() => enhanceCustomDropdownPopover(node));
                } else if (node.classList.contains('character_world')) {
                    enhanceCharBindPopup(node);
                } else if (node.classList.contains('persona_world')) {
                    const sel = node.querySelector('.persona_world_info_selector');
                    if (sel instanceof HTMLSelectElement) {
                        enhanceStandardWorldSelectPopup(node, sel, { settingKey: 'adaptPersonaBindPopup' });
                    }
                } else if (node.classList.contains('chat_world')) {
                    const sel = node.querySelector('.chat_world_info_selector');
                    if (sel instanceof HTMLSelectElement) {
                        enhanceStandardWorldSelectPopup(node, sel, { settingKey: 'adaptChatBindPopup' });
                    }
                } else if (node.tagName === 'DIALOG' || node.classList.contains('popup') || node.id === 'dialogue_popup') {
                    const cw = node.querySelector('.character_world');
                    if (cw instanceof HTMLElement) enhanceCharBindPopup(cw);
                    const pw = node.querySelector('.persona_world');
                    const pwSel = pw?.querySelector('.persona_world_info_selector');
                    if (pw instanceof HTMLElement && pwSel instanceof HTMLSelectElement) {
                        enhanceStandardWorldSelectPopup(pw, pwSel, { settingKey: 'adaptPersonaBindPopup' });
                    }
                    const chatW = node.querySelector('.chat_world');
                    const chatSel = chatW?.querySelector('.chat_world_info_selector');
                    if (chatW instanceof HTMLElement && chatSel instanceof HTMLSelectElement) {
                        enhanceStandardWorldSelectPopup(chatW, chatSel, { settingKey: 'adaptChatBindPopup' });
                    }
                    const moveSel = node.querySelector('#move_entry_target_select');
                    if (moveSel instanceof HTMLSelectElement) {
                        enhanceStandardWorldSelectPopup(node, moveSel, { settingKey: 'adaptMoveEntryPopup' });
                    }
                }
            }
        }
    });
    _charPopupObserver.observe(document.body, { childList: true, subtree: false });
    sweepOpenEnhancedPopovers();
    scheduleEnhancedRaf(sweepOpenEnhancedPopovers);
}

/**
 * Stop observers cleanly.
 */
export function stopNativeObservers() {
    // ① 一次性作废本生命周期的所有 document / window 监听（AGENTS §21）。
    //    放在第一行：后面的清理即使抛错，监听也已经摘掉了。
    try { _lifecycle?.abort(); } catch { /* ignore */ }
    _lifecycle = null;
    // ② 诊断用的抽屉观察器（`drawer._wboDrawerWatcher`）之前只创建、从不断开。
    try { disposeDrawerWatcher(); } catch { /* ignore */ }
    _worldDrawerCloseObserver?.disconnect();
    _worldDrawerCloseObserver = null;
    for (const timer of _extrasWaitTimers) clearTimeout(timer);
    _extrasWaitTimers.clear();
    for (const cleanup of [..._extrasCleanups.values()]) cleanup();
    stopGlobalPromptSync();
    _pinDirtyOnClose = false;
    removePluginSelectIsolation?.();
    removePluginSelectIsolation = null;
    if (typeof document !== 'undefined') clearEnhancedPresetGroups(document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId));
    enhancedStyleObserver?.disconnect();
    enhancedStyleObserver = null;
    enhancedHostThemeObserver?.disconnect();
    enhancedHostThemeObserver = null;
    clearTimeout(enhancedGlobalRecoveryTimer);
    enhancedGlobalRecoveryTimer = null;
    enhancedGlobalClickHandler?.();
    enhancedGlobalClickHandler = null;
    sharedPopoverOpening = null;
    _observersActive = false;
    cleanupOpenEditorDropdown();
    cleanupOpenGlobalDropdown();
    for (const closer of [..._openCustomPickerClosers]) {
        try { closer(); } catch { /* ignore */ }
    }
    _openCustomPickerClosers.clear();
    clearTimeout(_resyncTimer);
    _resyncTimer = null;
    for (const timer of _sweepPopoverTimers) clearTimeout(timer);
    _sweepPopoverTimers.clear();
    for (const tid of _activePopoverRestoreTimers) clearTimeout(tid);
    _activePopoverRestoreTimers.clear();
    for (const handle of _pendingContainerEnhance.values()) {
        if (handle.kind === 'raf') {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle.id);
        } else {
            clearTimeout(handle.id);
        }
    }
    _pendingContainerEnhance.clear();
    for (const rafId of _activeEnhancedRafs) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    }
    _activeEnhancedRafs.clear();
    if (_globalSelectObserver) {
        _globalSelectObserver.disconnect();
        _globalSelectObserver = null;
    }
    if (_editorSelectObserver) {
        _editorSelectObserver.disconnect();
        _editorSelectObserver = null;
    }
    if (_charPopupObserver) {
        _charPopupObserver.disconnect();
        _charPopupObserver = null;
    }
    for (const el of _observedContainers) {
        const obs = _containerObserverMap.get(el);
        if (obs) {
            try { obs.disconnect(); } catch { /* ignore */ }
            _containerObserverMap.delete(el);
        }
    }
    _observedContainers.clear();
    for (const host of _observedHosts) {
        const obs = _hostObserverMap.get(host);
        if (obs) {
            try { obs.disconnect(); } catch { /* ignore */ }
            _hostObserverMap.delete(host);
        }
        delete host.dataset.wboOptObserved;
    }
    _observedHosts.clear();
    for (const obs of _activeEnhancedObservers) {
        try { obs.disconnect(); } catch { /* ignore */ }
    }
    _activeEnhancedObservers.clear();
    _pendingClearedEditingWorld = false;
    if (_editorNativeOpenHandler) {
        const editorEl = document.getElementById('world_editor_select');
        if (editorEl) {
            editorEl.removeEventListener('mousedown', _editorNativeOpenHandler);
            editorEl.removeEventListener('focus', _editorNativeOpenHandler);
        }
        _editorNativeOpenHandler = null;
    }
    if (_docWorldJumpPreAttach) {
        document.removeEventListener('mousedown', _docWorldJumpPreAttach, true);
        document.removeEventListener('click', _docWorldJumpPreAttach, true);
        _docWorldJumpPreAttach = null;
    }
    if (_docDrawerGuardMouseDown) {
        document.removeEventListener('pointerdown', _docDrawerGuardMouseDown, true);
        document.removeEventListener('mousedown', _docDrawerGuardMouseDown, true);
        _docDrawerGuardMouseDown = null;
    }
    if (_docDrawerGuardClick) {
        document.body.removeEventListener('click', _docDrawerGuardClick);
        _docDrawerGuardClick = null;
    }
    if (_docDrawerGuardHtmlClick) {
        document.removeEventListener('click', _docDrawerGuardHtmlClick, true);
        _docDrawerGuardHtmlClick = null;
    }
    _lastWorldSelectMouseDownAt = 0;
    if (globalThis.jQuery) {
        if (_editorSelect2OpeningHandler) {
            globalThis.jQuery(window).off('select2:opening.wboEditorOpen', _editorSelect2OpeningHandler);
            _editorSelect2OpeningHandler = null;
        }
        if (_editorSelect2OpenHandler) {
            globalThis.jQuery(window).off('select2:open.wboEditorOpen', _editorSelect2OpenHandler);
            _editorSelect2OpenHandler = null;
        }
        if (_editorSelect2ClosingHandler) {
            globalThis.jQuery(window).off('select2:closing.wboEditorOpen', _editorSelect2ClosingHandler);
            _editorSelect2ClosingHandler = null;
        }
        if (_editorSelect2CloseHandler) {
            globalThis.jQuery(window).off('select2:close.wboEditorOpen', _editorSelect2CloseHandler);
            _editorSelect2CloseHandler = null;
        }
    }
}

/**
 * Fully restore native `#world_info` and `#world_editor_select` to untouched state
 * (used on extension disable / clean).
 */
export function teardownNativeFilters() {
    document.querySelectorAll('.wbo-inactive-editor-select2, .wbo-editor-select2-backed')
        .forEach((element) => element.classList.remove('wbo-inactive-editor-select2', 'wbo-editor-select2-backed'));
    document.querySelectorAll('[data-wbo-enhanced-style]').forEach((element) => {
        for (const key of SCRIPT_THEME_PROPERTIES) element.style.removeProperty(`--wbo-script-${key}`);
    });
    document.querySelectorAll('[data-wbo-enhanced-host-theme]').forEach((element) => {
        element.removeAttribute('data-wbo-enhanced-host-theme');
        element.removeAttribute('data-wbo-enhanced-host-tone');
    });
    clearTimeout(_deferredGlobalTimer);
    _deferredGlobalTimer = null;
    stopNativeObservers();
    teardownForeignGrouping();
    disposeAllDropdownSurfaces();
    document.querySelectorAll(ENHANCED_POPOVER_SELECTORS.containerSelector).forEach(restoreBorrowedPopover);
    document.querySelectorAll('[data-wbo-grouped-control]').forEach((select) => {
        const control = groupedSelectControls.get(select);
        control?.closePopover();
        control?.trigger?.remove();
        if (control) select.removeEventListener('change', control.syncTriggerText);
        groupedSelectControls.delete(select);
        select.classList.remove('wbo-mobile-select-hidden');
        delete select.dataset.wboGroupedControl;
    });
    _currentlyEditingWorld = null;
    _pendingClearedEditingWorld = false;
    resetGlobalSelectSignatures();
    _lastEditorSignature = null;
    _isApplying = true;
    try {
        const $ = globalThis.jQuery;
        for (const [id, detachedMap] of [
            ['world_info', _globalDetachedMap],
            ['world_editor_select', _editorDetachedMap],
        ]) {
            const sel = document.getElementById(id);
            if (!sel) continue;
            delete sel.dataset.wboS2Ready;
            const $sel = $ ? $(sel) : null;
            const selected = new Set([...sel.selectedOptions]);
            if ($sel?.data('select2')?.isOpen?.()) $sel.select2('close');
            restoreSelect2Options($sel);
            restoreSelectOptions(sel, detachedMap);
            const placeholders = [];
            const rest = [];
            for (const opt of Array.from(sel.querySelectorAll('option'))) {
                if (opt.value === '') placeholders.push(opt);
                else rest.push(opt);
            }
            sortByNativeValue(rest);
            for (const opt of [...placeholders, ...rest]) sel.appendChild(opt);
            for (const opt of [...sel.options]) {
                opt.selected = selected.has(opt);
                delete opt.dataset.wboEditing;
            }
            if (!selected.size) sel.selectedIndex = -1;
            if ($sel?.data('select2')) $sel.trigger('change.select2');
        }
        if ($) document.querySelectorAll('select').forEach((select) => restoreSelect2Options($(select)));
        document.querySelectorAll('[data-wbo-bubble-guarded]').forEach(unbindDrawerSafeBubbleGuard);
        document.querySelectorAll('.wbo-charpopup-bar').forEach((el) => el.remove());
        syncMobileEditorTrigger(document.getElementById('world_editor_select'), false);
    } finally {
        _latestClassification = null;
        _latestSettings = null;
        _isApplying = false;
    }
}

/* ---------------------------------------------------------------------------------------------
 * Internal bindings shared with the split submodules in src/native-filter/.
 *
 * The public surface of this module is unchanged (see the exports at the top of the file); the
 * submodules only read these, and where they touch a shared object they mutate its members, so
 * the live-binding semantics are exactly what the single-file version had.
 * ------------------------------------------------------------------------------------------- */
export { ACTIVE_GLOBAL_SECTION_ID, EDITOR_GLOBALS_GROUP_ID, NATIVE_ACTION_HINT, NATIVE_ACTION_TEXT, NATIVE_WB_AREA_SELECTOR, SCRIPT_THEME_PROPERTIES, SPECIAL_GROUPS, _currentlyEditingWorld, _diag, _editorDetachedMap, _globalDetachedMap, _latestClassification, _latestSettings, _observersActive, bindDrawerSafeBubbleGuard, bindSelect2PinHandlers, buildPopupGroupedSections, createDropdownFilterBar, customSelect2Matcher, describeDiagTarget, detectEnhancedPopoverRole, diagNow, elChainText, elTagClass, enhanceCustomDropdownPopover, ensureSelect2RowsHavePinBtn, escHtml, getCurrentCharacterAvatar, getCurrentEditorWorldName, getEnhancedOptionNodes, getEnhancedPopoverOptionText, getHostContext, getLiveWorldIndexMap, getPowerUserSettings, hashDiagLabel, isTauriTavern, orderSectionsForExternalDropdown, patchExistingSelect2InPlace, renderSelect2OptionResult, restoreSelect2Options, unbindDrawerSafeBubbleGuard };

