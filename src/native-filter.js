import { onWorldInfoDrawerActiveChange } from './core/drawer-lifecycle.js';
import { markManagerRenderRevision } from './core/runtime-handles.js';
import { createSharedThemeObserver } from './core/theme-observer.js';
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
import { groupLabel } from './worldbook-labels.js';
import { isInternalWboPicker } from './panel-window.js';
import { isNativeDropdownEnhanceEnabled, findNativeWorldOption, notifyNativeWorldChange, bindNativeHostEnhancement } from './core/native-host-actions.js';
import { createGlobalClearGesture } from './native-filter/global-clear-gesture.js';
import { clearDiagTraces } from './diag-trace.js';
import {
    _latestSettings,
    _latestClassification,
    detectEnhancedScriptSignals,
    ENHANCED_POPOVER_SELECTORS,
    detectEnhancedPopoverRole,
    getGlobalSelectEls,
    MOBILE_TRIGGER_ID,
    _duplicateGlobalDetached,
    getPrimaryGlobalSelectEl,
    _globalDetachedMap,
    isGlobalSelectElement,
    _editorDetachedMap,
    _diag,
    _currentlyEditingWorld,
    MOBILE_PICKER_OVERLAY_ID,
    customSelect2Matcher,
    matchesGlobalDropdownGroup,
    _activeGlobalPillId,
    getLiveWorldIndexMap,
    isSelectElement,
    isNativeMobileSelectMode,
    syncSelectOptionsWithLiveWorldNames,
    patchExistingSelect2InPlace,
    renderSelect2OptionResult,
    closeAllOpenWorldDropdowns,
    _pendingClearedEditingWorld,
    syncMobileEditorTriggerLabel,
    _closeMobileEditorPicker,
    consumeRecentDismissedTap,
    getBoundEditorDisplay,
    getEditorHostLayout,
    getEditorSelect2Copies,
    _isApplying,
    _editorSelectObserver,
    _openDropdownResultsObserver,
    _openGlobalDropdownCleanups,
    _activeEnhancedObservers,
    _observersActive,
    cleanupStaleEnhancedArtifacts,
    invalidateScriptTreesCache,
    NATIVE_WB_AREA_SELECTOR,
    getDetachedWorldNames,
    ENHANCED_STYLE_SELECTOR,
    cleanupOpenGlobalDropdown,
    consumePickerDismissClick,
    bindDrawerSafeBubbleGuard,
    _activeGlobalSyncDisposers,
    _openCustomPickerClosers,
    _containerObserverMap,
    restoreSelect2Options,
    isCurrentSelect2Patch,
    unbindDrawerSafeBubbleGuard,
    hasCompatibleDropdownScript,
    isTabletViewport,
    updateDropdownInstance,
    ACTIVE_GLOBAL_SECTION_ID,
    NATIVE_ACTION_HINT,
    NATIVE_ACTION_TEXT,
    SEARCH_MATCHES_GROUP_ID,
    _dropdownOpenLog,
    _enhancedSearchKeyboardIntent,
    _openDropdownCleanup,
    _pendingSearchTimers,
    _releaseNativeSearchLock,
    _sessionGlobalPillId,
    buildPopupGroupedSections,
    clearPendingSearchTimers,
    currentChatCharName,
    describeDiagTarget,
    diagNow,
    editingWorldForRender,
    elChainText,
    elTagClass,
    ensureSelect2RowsHavePinBtn,
    escHtml,
    findMetaByAnyName,
    getEnhancedOptionNodes,
    getEnhancedPopoverOptionText,
    hashDiagLabel,
    isPointInsideElementRect,
    markPickerDismissTap,
    matchKnownWorldName,
    mountedGlobalsForRender,
    nextDropdownHostSeq,
    nextGlobalSelectInstanceId,
    readEditorEntrypoints,
    resolveEnhancedRowMeta,
    setActiveGlobalPillId,
    setCloseMobileEditorPicker,
    setIsApplying,
    setOpenDropdownCleanup,
    setOpenDropdownResultsObserver,
    setPendingClearedEditingWorld,
    setReleaseNativeSearchLock,
    setSessionGlobalPillId,
    syncEnhancedPinButton,
    syncEnhancedWorldOptionTitle,
    bindNativeFilterActions,
    setEditingWorldValue,
    setLatestClassification,
    setLatestSettings,
    setObserversActive,
    setEnhancedSearchKeyboardIntent,
    setSharedPopoverOpening,
    setEditorSelectObserver,
} from './native-filter/runtime-state.js';
import {
    togglePinnedBook,
    compareZhCn,
    orderSectionsForExternalDropdown,
    isBookVisibleInSelector,
    SPECIAL_GROUPS,
} from './core.js';
import {
    saveSettings,
    getCurrentEditorWorldName,
    getCurrentCharacterAvatar,
    getActiveGlobalWorldSet,
    getHostContext,
    getCharLoreEntries,
    getPowerUserSettings,
    isTauriTavern,
} from './host.js';
import {
    beginPickerGesture,
    trackDiagEnvironment,
    pushDiagTrace,
    buildConsistencyAudit,
    installDrawerWatcher,
    installErrorCapture,
    pushDiagUi,
    noteNativeGestureDown,
    noteRenderTakeoverSample,
    isOwnUiElement,
    nativeActionLike,
    resolveNativeActionTarget,
    dialogOf,
    noteNativeDialogFollowUp,
    _gestureActive,
    noteUnresolvedRowClick,
    diagRowCount,
    rowRefOf,
    rowSetFingerprint,
    snapshotNativeEntryState,
    gestureSummary,
    describeOpenDialog,
    sanitizeDiagText,
    disposeDrawerWatcher,
    disposeGestureTailRecorders,
} from './native-filter/diagnostics.js';
import {
    hasPaintedDropdownBox, clearMirroredAppearance,
    mirrorNativeSelectAppearance,
    cancelPendingSurfaceRefresh,
    scheduleSurfaceRefresh,
    syncEnhancedHostTheme,
    SCRIPT_THEME_PROPERTIES,
    syncPickerFontFollow,
    mountDesktopBindingTheme,
    createHostWorldbookSurfaceReference,
    detectMobilePickerThemeClass,
    clearControlFontCache,
    getOutsideDropdownPalette,
    syncWorldbookPickerFont,
} from './native-filter/enhanced-theme.js';
import {
    resolveDropdownNode,
    disposeAllDropdownSurfaces,
    clearDropdownMaterialCache,
} from './native-filter/bar-mount.js';
import {
    scheduleContainerReEnhance,
    scheduleEnhancedRaf,
    markIfPersistentPopover,
    ensureEnhancedContainerObserver,
    _activePopoverRestoreTimers,
    _pendingContainerEnhance,
    _activeEnhancedRafs,
    _observedContainers,
    _observedHosts,
    _hostObserverMap,
    restoreBorrowedPopover,
} from './native-filter/enhanced-observer-utils.js';
import {
    groupedSelectControls,
    detachGroupedSelectControl,
    attachGroupedSelectControl,
    canVirtualizeGroupedSelect,
    closeGroupedSelectControl,
} from './native-filter/grouped-select-control.js';
import {
    _foldUserKeys,
    _dropdownMemory,
    bareTopTier,
    setDropdownGroupCollapsed,
    EDITOR_GLOBALS_GROUP_ID,
    isDropdownGroupCollapsed,
    manualFoldSet,
    readDropdownGroupFold,
    toggleDropdownGroupCollapsed,
} from './native-filter/fold-state.js';
import { disposePhoneLike } from './core/env.js';
import { clearPickerGhostClickGuards } from './native-filter/picker-controls.js';
import { schedulePickerOpenFocus } from './native-filter/picker-focus-diagnostics.js';
import { hasPendingEditorSelection, openMobileEditorPickerSheet } from './native-filter/mobile-editor-picker.js';
import {
    syncForeignBookJump,
    noteForeignBookJumpPress,
    syncForeignBookJumpDocks,
} from './native-filter/foreign-book-jump.js';
import { repairNativeRowActionAttrs } from './native-filter/dropdown-order.js';
import {
    refreshForeignGroupingIfNeeded,
    collectForeignDiagnostics,
    watchForeignDropdownOpen,
    scheduleForeignGrouping,
    teardownForeignGrouping,
} from './native-filter/foreign-grouper.js';
import { getEntryGroupingApi } from './entry-groups/loader.js';
import { isInternalPluginWorldbook } from './core/entry-favorites.js';
import { scrollNativeWorldEntry } from './content-scroll.js';
import { createDrawerOpeningGesture } from './native-filter/drawer-opening-gesture.js';
import {
    ensureDropdownInstanceId,
    captureOpenVisualSnapshot,
    clearEnhancedPresetGroups,
    recordDropdownSnapshot,
    bindDropdownPillsExpansion,
    captureMobilePickerSnapshot,
    collectRowGeometry,
    createDropdownFilterBar,
    desktopGeometrySafe,
    enhancePresetDropdownGroups,
    ensureDropdownBar,
    findScrollableListEl,
    fitBookLabels,
    isDiagnosticSnapshotEnabled,
    measureRowGeometry,
    mountEnhancedDropdownBar,
    rememberEditorListAnchor,
    restoreEditorListPosition,
    scheduleOpenSnapshot,
    setDiagnosticSnapshotEnabled,
    storeDropdownBarCheck,
    syncMobileEditorCharacterRows,
    themeIdentity,
    themeLabel,
} from './native-filter/dropdown-bar.js';
import { installReplaceCharacterComparison } from './panel-character-replace.js';
import { installDesktopEditorOpenFocus } from './native-filter/desktop-editor-focus.js';
import { buildDiagnosticReport } from './native-filter/diag-report.js';
import { clearEditorMaterialCaches, enhanceOpenEditorDropdown, cleanupOpenEditorDropdown } from './native-filter/editor-dropdown.js';
import { fastEmptySelection } from './native-filter/global-empty-selection.js';
import { enhanceOpenGlobalDropdown, globalOptionTemplate, globalSelect2Matcher, resetGlobalOptionTemplateQuota } from './native-filter/global-dropdown.js';
import {
    editorSelect2Matcher,
    isExternalDropdownGroupMode,
    getEditorTemplateScope,
    resolveExternalGroupId,
    selectorVisibility,
    syncExternalGroupFilters,
    teardownExternalGroupFilters,
} from './native-filter/external-group-filter.js';
import { enhanceCustomDropdownPopover } from './native-filter/enhanced-popover.js';
import {
    _extrasCleanups,
    enhanceCharBindPopup,
    enhanceStandardWorldSelectPopup,
    _extrasWaitTimers,
} from './native-filter/desktop-extras.js';
import {
    installListScrollAffordance,
    applyDesktopResultsFit,
    applyPickerListCap,
    keepLeadingBareSectionVisible,
    noteDropdownLimitStats,
    recordDesktopDropdownDiagnostics,
} from './native-filter/picker-height.js';

/** Tall touch screens in portrait (e.g. iPad); phones and desktops keep their original sizing. */
function isTallTouchPortraitViewport() {
    const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 0;
    const vh = globalThis.innerHeight || document.documentElement?.clientHeight || 0;
    const coarse = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches;
    return coarse && vw > 680 && vh > vw && vh >= 900;
}

let _pinDirtyOnClose = false;

let pinGeneration = 0;
let cancelPinTask = null;

function invalidatePinTask() {
    ++pinGeneration;
    cancelPinTask?.();
    cancelPinTask = null;
}

function flushPinDirtyOnClose({ beforeOpen = false, editorScan } = {}) {
    if (!_pinDirtyOnClose || !_latestSettings || !_latestClassification) return;
    invalidatePinTask();
    const generation = pinGeneration;
    const run = () => {
        if (generation !== pinGeneration || !_pinDirtyOnClose) return;
        cancelPinTask = null;
        if (_isApplying || (!beforeOpen && hasPendingEditorSelection(document.getElementById('world_editor_select')))) {
            flushPinDirtyOnClose();
            return;
        }
        applyAllNativeWorldFilters(_latestClassification, _latestSettings, { skipSelectionSync: beforeOpen, editorScan });
    };
    if (beforeOpen && !_isApplying) run();
    else if (typeof globalThis.requestAnimationFrame === 'function') {
        const frame = requestAnimationFrame(run);
        cancelPinTask = () => globalThis.cancelAnimationFrame?.(frame);
    } else {
        const timer = setTimeout(run, 16);
        cancelPinTask = () => clearTimeout(timer);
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
        markManagerRenderRevision();
        const pinnedBooks = [];
        for (const m of _latestClassification.byName.values()) {
            if (m.isPinned) pinnedBooks.push(m);
        }
        pinnedBooks.sort((a, b) => compareZhCn(a.primaryTitle || a.realName, b.primaryTitle || b.realName));
        _latestClassification.pinnedBooks = pinnedBooks;
        _latestClassification.pinnedCount = pinnedBooks.length;
    }
    invalidatePinTask();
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
            btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="${nextPinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z"/></svg>`;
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

/** Original index of each detached option, so a restore keeps the host's index↔world_names mapping. */
const _globalDetachedIndex = new Map();

const _editorDetachedIndex = new Map();


let enhancedHostThemeObserver = null;

let enhancedGlobalRecoveryTimer = null;

let enhancedGlobalClickHandler = null;

let removePluginSelectIsolation = null;

const ENHANCED_GLOBAL_DISPLAY = '#WIMultiSelector .gr-select2-display[data-gr-select-id="world_info"]';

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
    syncGlobalMobileFallbackControl(select, _latestSettings);
    if (!open) return;
    if (select2) $select.select2('open');
    else {
        try { select.showPicker?.(); } catch { /* The restored native control is available for the next tap. */ }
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
            node.classList.contains('wbo-ext-group-trigger') ||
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
    if (t.closest('#world_info_sort_order, #world_popup_entries_list, .wbo-ext-group-trigger, .wbo-ext-group-popover')) return false;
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

let _lastGlobalSignatures = new WeakMap();

let _lastEditorSignature = null;
const inlineEditorTriggers = new WeakSet();
let editorStructurePending = false;
let lastEditingOption = null;
let pendingEditorTitle = false;

let _deferredGlobalTimer = null;

// The actual Select2 open/close events own this session. Enhancer cleanup also
// runs on re-decoration and must never schedule a structural refresh.
let primarySession = null;
let primarySettleTimer = null;
let pendingGlobalClearChange = null;

function selectedGlobalOptions(select) {
    const selected = new Map();
    for (const option of select.selectedOptions) {
        if (option.value !== '') selected.set(option.textContent.trim(), option);
    }
    return selected;
}

function sameSelection(a, b) {
    if (a.size !== b.size) return false;
    for (const [name, option] of a) if (b.get(name) !== option) return false;
    return true;
}

function primaryIsOpen(session) {
    if (!session || session.closed || !session.select.isConnected || !_observersActive
        || document.getElementById('world_info') !== session.select) return false;
    const instance = globalThis.jQuery?.(session.select)?.data?.('select2');
    return Boolean(instance && instance === session.instance && (instance.isOpen?.() ?? true));
}

export function invalidatePrimaryGlobalChange() {
    if (primarySession) primarySession.changedAt = null;
    pendingGlobalClearChange = null;
}

export function notePrimaryGlobalChange(select) {
    const keepPendingClear = Boolean(
        pendingGlobalClearChange
        && pendingGlobalClearChange.select === select
        && Date.now() - pendingGlobalClearChange.changedAt <= 250,
    );
    if (primarySession) primarySession.changedAt = null;
    if (!keepPendingClear) pendingGlobalClearChange = null;
    const session = primarySession;
    if (!session || session.select !== select || _syncingGlobalSelects || _isApplying || !primaryIsOpen(session)) return;
    const next = selectedGlobalOptions(select);
    if (sameSelection(next, session.selected)) return;
    session.selected = next;
    session.changedAt = Date.now();
}

export function consumePrimaryGlobalChange() {
    if (pendingGlobalClearChange) {
        const clearRec = pendingGlobalClearChange;
        pendingGlobalClearChange = null;
        const elapsed = Date.now() - clearRec.changedAt;
        if (elapsed >= 0 && elapsed <= 250
            && clearRec.select === getPrimaryGlobalSelectEl()
            && clearRec.select?.isConnected
            && _observersActive
            && selectedGlobalOptions(clearRec.select).size === 0) {
            if (primarySession) primarySession.changedAt = null;
            return true;
        }
    }
    const session = primarySession;
    if (session?.changedAt == null) return false;
    const elapsed = Date.now() - session.changedAt;
    invalidatePrimaryGlobalChange();
    return elapsed >= 0 && elapsed <= 250 && primaryIsOpen(session)
        && sameSelection(session.selected, selectedGlobalOptions(session.select));
}

function resetPrimarySession() {
    clearTimeout(primarySettleTimer);
    primarySettleTimer = null;
    primarySession = null;
}

function needsPrimarySettle(session) {
    if (!_latestClassification || !_latestSettings) return false;
    const { hidden: hiddenGroupIds, reveal: showCharBooks } = selectorVisibility(_latestSettings, 'global');
    for (const [name, option] of session.initial) {
        if (option.selected || !session.select.contains(option)) continue;
        if (isInternalPluginWorldbook(name) || !isBookVisibleInSelector({
            bookMeta: _latestClassification.byName.get(name), activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
            hiddenGroupIds, showCharBooks, isSelected: false,
        })) return true;
    }
    return false;
}

function flushPrimarySettle(session) {
    if (!session || session !== primarySession || !session.closed) return;
    resetPrimarySession();
    if (!_observersActive || _isApplying || session.select !== getPrimaryGlobalSelectEl()
        || !needsPrimarySettle(session)) return;
    setIsApplying(true);
    try {
        applyGlobalWorldSelectFilterToSelect(session.select, _latestClassification, _latestSettings);
    } finally {
        _globalSelectObserver?.takeRecords();
        setIsApplying(false);
    }
}

function closePrimarySession(select) {
    const session = primarySession;
    if (!session || session.select !== select || session.closed) return;
    session.closed = true;
    if (!needsPrimarySettle(session)) return resetPrimarySession();
    // A rapid reopen consumes this work before the new query. Identity guards
    // against already-dispatched callbacks from a previous open or lifecycle.
    primarySettleTimer = setTimeout(() => flushPrimarySettle(session), 0);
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
 * box still says it is off". We match the stable visible world name first (clones can rebuild or
 * reverse numeric option values), and only use a value when one side has no usable name. Options
 * absent from the source are left untouched: filtered clones do not represent hidden books.
 * @param {HTMLSelectElement} source
 */
function syncGlobalSelectSelection(source) {
    if (_syncingGlobalSelects || !isGlobalSelectElement(source)) return;
    const targets = getGlobalSelectEls().filter((el) => el !== source);
    if (!targets.length) return;
    const sourceByName = new Map();
    const sourceByValue = new Map();
    const sourceNameByValue = new Map();
    const ambiguousSourceValues = new Set();
    for (const opt of source.options) {
        if (!opt.value) continue;
        const name = (opt.textContent || '').trim();
        if (sourceByValue.has(opt.value)) {
            sourceByValue.delete(opt.value);
            ambiguousSourceValues.add(opt.value);
        } else if (!ambiguousSourceValues.has(opt.value)) {
            sourceByValue.set(opt.value, opt);
        }
        sourceNameByValue.set(opt.value, name);
        if (name) sourceByName.set(name, opt);
    }
    _syncingGlobalSelects = true;
    try {
        for (const target of targets) {
            let changed = false;
            for (const opt of target.options) {
                if (!opt.value) continue;
                const name = (opt.textContent || '').trim();
                const sourceByStableName = name ? sourceByName.get(name) : null;
                const sourceByValueMatch = ambiguousSourceValues.has(opt.value) ? null : sourceByValue.get(opt.value);
                const sourceOpt = sourceByStableName
                    || (!name || !sourceNameByValue.get(opt.value) ? sourceByValueMatch : null)
                    || null;
                // The source can be a filtered clone. Do not infer "off" from an option it does
                // not contain, and do not let a reused numeric index select a different book.
                if (sourceOpt && opt.selected !== sourceOpt.selected) {
                    opt.selected = sourceOpt.selected;
                    changed = true;
                }
            }
            if (changed) target.dispatchEvent(new Event('change', { bubbles: true }));
        }
    } finally {
        _syncingGlobalSelects = false;
    }
}

/** @type {MutationObserver | null} */
let _globalSelectObserver = null;

/** @type {MutationObserver | null} */
let _charPopupObserver = null;

let _resyncTimer = null;
let cancelPendingEditorResync = null;

/** @type {any[]} */
const _sweepPopoverTimers = new Set();

/** 当前编辑书，同样按"渲染 pass 一次"缓存（每行 `getElementById` + `selectedOptions` 也省掉）。 */
let _editingWorldMicro;

let _editingWorldMicroValid = false;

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
function restoreAllDetachedOptions() {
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
        setEditingWorldValue(null);
        setPendingClearedEditingWorld(true);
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
    setEditingWorldValue(clean);
    if (clean) setPendingClearedEditingWorld(false);
    if (typeof document !== 'undefined' && nativeEnhancementEnabled()) syncOpenEditingBadges();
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
    const select = globalThis.document?.getElementById?.('world_editor_select');
    const dropdown = resolveDropdownNode($ && select ? $(select).data('select2')?.$dropdown?.[0] : null);
    dropdown?.querySelectorAll('.wbo-s2-item[data-wbo-world]').forEach((row) => {
        // WHY: an external 3+ globals block parks the source and displays its mirror.
        const parked = isExternalDropdownGroupMode(_latestSettings)
            ? row.closest('.wbo-dd-dupe-hidden, .wbo-dd-group-hidden') : row.closest('li.wbo-dd-global-mirror');
        updateBadge(row.querySelector('.wbo-s2-right'), !parked && row.getAttribute('data-wbo-world') === active);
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

/** Bumped together with manifest.json by the release script. */
export const PLUGIN_VERSION = '2.36.42';

let _themeDirty = false;
let _flushThemeSync = null;
export function flushDeferredThemeSyncIfDirty() {
    _flushThemeSync?.();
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

// Diagnostic report builder & row-geometry sampler extracted to ./native-filter/diag-report.js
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
 * Restore all detached options back into a `<select>` and unwrap ALL `<optgroup>`s
 * so leftover or foreign empty group headers never remain.
 * @param {HTMLSelectElement} selectEl
 * @param {Map<string, HTMLOptionElement>} detachedMap
 */
function clearSelectChildren(selectEl) {
    if (typeof selectEl.replaceChildren === 'function') {
        selectEl.replaceChildren();
        return;
    }
    if (typeof selectEl.removeChild === 'function') {
        while (selectEl.firstChild) selectEl.removeChild(selectEl.firstChild);
        return;
    }
    for (const child of Array.from(selectEl.children || [])) child.remove?.();
}

// Record only host structure; never resurrect options that an outside filter
// detached. WBO's own parked nodes are tracked separately by detachedMap.
const nativeOptionLayouts = new Map();

function rememberHostOptionLayout(select, parked = null) {
    for (const old of nativeOptionLayouts.keys()) if (!old.isConnected) nativeOptionLayouts.delete(old);
    const bound = globalThis.jQuery?.(select)?.data?.('select2') || null;
    let record = nativeOptionLayouts.get(select);
    if (!record) {
        record = { groups: new Map(), order: new Map(), next: 0, instance: bound };
        nativeOptionLayouts.set(select, record);
    }
    if (record.instance !== bound) {
        record.instance = bound;
        // A recreated Select2 presents a new host ordering, not our former one.
        record.order.clear();
        record.next = 0;
    }
    const keep = new Set([...(select.options || []), ...(parked?.values() || [])]);
    for (const option of record.order.keys()) if (!keep.has(option)) record.order.delete(option);
    for (const option of record.groups.keys()) if (!keep.has(option)) record.groups.delete(option);
    for (const option of select.options || []) {
        const parent = option.parentElement;
        if (!record.order.has(option)) record.order.set(option, record.next++);
        if (parent?.tagName === 'OPTGROUP' && !parent.hasAttribute('data-wbo-group')) record.groups.set(option, parent);
    }
}

function hasHostFilterControl(select) {
    const bound = globalThis.jQuery?.(select)?.data?.('select2')?.$container?.[0];
    // Generic native-filter data contract, plus a bound container displaced by
    // another real control; do not key this off a third-party plugin name.
    const scope = select.parentElement;
    if (scope?.querySelector?.('[data-nf-type]')) return true;
    return Boolean(bound && select.nextElementSibling && select.nextElementSibling !== bound
        && !select.nextElementSibling.id?.startsWith('wbo-')
        && !select.nextElementSibling.className?.includes?.('wbo-'));
}

// Structural filter contract. Do not infer ownership from vendor class prefixes.
const worldFilterContract = '[data-nf-type="worldinfo"], [data-nf-type="globalworldinfo"]';
function editorCompatibilityYield(settings = _latestSettings, select = document.getElementById('world_editor_select')) {
    return Boolean(settings?.cfmCompatMode && select && (hasHostFilterControl(select)
        || select.closest('#world_popup')?.querySelector('[data-nf-type="worldinfo"].menu_button')));
}
function foreignWorldFilterTarget(target) {
    if (!(target instanceof Element)) return false;
    if (target.closest(worldFilterContract)) return true;
    const button = target.closest('.menu_button');
    const parent = button?.parentElement;
    // The matching activation-group button is an adjacent host tool, not a WBO node.
    return Boolean(parent && parent.closest('#WIMultiSelector, #WorldInfo')
        && [...parent.children].some(node => node !== button && node.matches('[data-nf-type="globalworldinfo"].menu_button'))
        && !button.closest('[data-wbo-ui], .wbo-native-toolbar-btn'));
}
function closeForeignWorldFilterPanel() {
    // Ask the host's matching toggle to close its own open panel; no foreign DOM deletion.
    for (const panel of document.querySelectorAll(worldFilterContract)) {
        if (panel.classList.contains('menu_button') || !panel.isConnected || panel.hidden || !panel.getClientRects().length) continue;
        const type = panel.getAttribute('data-nf-type');
        if (panel.hasAttribute('data-nf-kind')) continue; // separate character selector
        const button = document.querySelector(`[data-nf-type="${type}"].menu_button`);
        if (button && button !== panel && button.getClientRects().length) button.click();
    }
}
let yieldedEditor = null;
function releaseEditorEnhancement(select) {
    if (!select) return;
    if (yieldedEditor !== select || nativeOptionLayouts.has(select)) {
        const jq = globalThis.jQuery?.(select);
        const record = nativeOptionLayouts.get(select);
        const instance = jq?.data?.('select2') || null;
        restoreSelect2Options(jq);
        // A host rebuild owns its option universe. Only undo our current generation.
        if (record && record.instance === instance) {
            restoreOwnedNativeOptions(select, _editorDetachedMap);
            jq?.trigger?.('change.select2');
        } else { nativeOptionLayouts.delete(select); _editorDetachedMap.clear(); }
        _editorDetachedIndex.clear();
        delete select.dataset.wboS2Ready;
        cleanupOpenEditorDropdown();
    }
    yieldedEditor = select;
    editorStructurePending = false;
    _lastEditorSignature = null;
    syncMobileEditorTrigger(select, false);
    select.classList.remove('wbo-editor-select2-backed', 'wbo-ext-paired-select');
    const display = getBoundEditorDisplay(select);
    display?.classList.remove('wbo-editor-font-follow', 'wbo-ext-editor-display');
    select.closest('#world_popup')?.querySelectorAll('.wbo-inactive-editor-select2').forEach(node => node.classList.remove('wbo-inactive-editor-select2'));
}
function syncCompatibleExternalGroupFilters(classification, settings, options) {
    const yielded = editorCompatibilityYield(settings);
    const current = () => {
        const trigger = document.getElementById('wbo-ext-editor-group-trigger');
        if (trigger) {
            if (yielded) {
                trigger.hidden = true;
                trigger.parentElement?.classList.remove('wbo-ext-group-host', 'wbo-ext-editor-host');
                trigger._wboEditorDisplay?.classList.remove('wbo-ext-editor-display');
                document.getElementById('world_editor_select')?.classList.remove('wbo-ext-paired-select');
            } else if (trigger.hidden) trigger.hidden = false;
        }
        if (!yielded) options?.onEditorLayoutChanged?.();
    };
    const result = syncExternalGroupFilters(classification, settings, { ...options, onEditorLayoutChanged: current });
    current();
    return result;
}
function restoreOwnedNativeOptions(select, detachedMap) {
    const record = nativeOptionLayouts.get(select);
    if (!record) return;
    const selected = new Set([...select.selectedOptions]);
    const options = [...select.options];
    const attached = new Set(options);
    const names = new Set(options.map(opt => opt.textContent?.trim()));
    for (const opt of detachedMap.values()) {
        const name = opt.textContent?.trim();
        if (!attached.has(opt) && !names.has(name)) { options.push(opt); names.add(name); }
    }
    detachedMap.clear();
    // Restore the captured host order. A replacement instance has already
    // rebased the record to the vendor's current option set and ordering.
    options.sort((a,b) =>
        (record.order.get(a) ?? Number.MAX_SAFE_INTEGER) - (record.order.get(b) ?? Number.MAX_SAFE_INTEGER));
    const fragment = document.createDocumentFragment();
    const mountedGroups = new Set();
    for (const opt of options) {
        const externalParent = opt.parentElement?.tagName === 'OPTGROUP' && !opt.parentElement.hasAttribute('data-wbo-group')
            ? opt.parentElement : record.groups.get(opt);
        if (externalParent) {
            if (!mountedGroups.has(externalParent)) {
                clearSelectChildren(externalParent);
                mountedGroups.add(externalParent);
                fragment.appendChild(externalParent);
            }
            externalParent.appendChild(opt);
        } else fragment.appendChild(opt);
        delete opt.dataset.wboEditing;
    }
    clearSelectChildren(select);
    select.appendChild(fragment);
    for (const opt of select.options) opt.selected = selected.has(opt);
    if (!selected.size) select.selectedIndex = -1;
    nativeOptionLayouts.delete(select);
}

function restoreSelectOptions(selectEl, detachedMap) {
    const optgroups = Array.from(selectEl.querySelectorAll('optgroup'));
    if (optgroups.length > 0) {
        const unwrapFrag = document.createDocumentFragment();
        for (const grp of optgroups) {
            // Detach the optgroup BEFORE draining its children so moving hundreds of
            // <option> nodes happens off-DOM instead of firing N live <select> reindexes.
            grp.remove();
            while (grp.firstChild) {
                unwrapFrag.appendChild(grp.firstChild);
            }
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

function optionComparator(classification, bareMeta) {
    const ranks = buildBookOrderRankMap(classification);
    const keys = new Map();
    function key(opt) {
        if (!keys.has(opt)) {
            const name = (opt.textContent || '').trim();
            const tier = bareMeta ? bareTopTier(bareMeta.get(opt)) : 0;
            const pinned = classification.byName.get(name)?.isPinned;
            keys.set(opt, (tier * 2 + (pinned ? 0 : 1)) * (ranks.size + 1) + (ranks.get(name) ?? ranks.size));
        }
        return keys.get(opt);
    }
    return (a, b) => key(a) - key(b);
}

const compareAsciiKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Compute a stable signature of what `#world_info` or `#world_editor_select`
 * should contain, so we skip touching Select2 completely when nothing changed.
 */
function computeSelectSignature(selectEl, detachedMap, classification, settings, mode, scan = null) {
    const liveIndexMap = getLiveWorldIndexMap();
    const editor = mode === 'editor';
    const attached = editor ? new Map() : null;
    let validated = liveIndexMap.size > 0;
    const allNames = [];
    const seen = new Set();
    selectEl.querySelectorAll('option').forEach((opt) => {
        if (opt.value === '') return;
        const name = (opt.textContent || '').trim();
        if (name && !seen.has(name)) {
            seen.add(name);
            const liveVal = liveIndexMap.size > 0 ? (liveIndexMap.get(name) ?? '__deleted__') : opt.value;
            if (editor) {
                attached.set(name, opt);
                if (opt.value !== liveVal || detachedMap.has(name)) validated = false;
            }
            allNames.push(`${name}:${opt.value}:${liveVal}` + (editor ? '' : opt.selected ? ':1' : ':0'));
        } else if (editor) {
            validated = false;
            allNames.push('__duplicate__');
        }
    });
    for (const [name, opt] of detachedMap.entries()) {
        if (!seen.has(name)) {
            seen.add(name);
            const liveVal = liveIndexMap.size > 0 ? (liveIndexMap.get(name) ?? '__deleted__') : (opt?.value ?? '');
            allNames.push(`${name}:${opt?.value ?? ''}:${liveVal}` + (editor ? '' : ':0'));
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

    const scope = mode === 'global' ? 'global' : 'editor';
    const { hidden: hiddenList, reveal: revealAllExcludedGroups } = selectorVisibility(settings, scope);
    const hiddenSig = [...hiddenList].sort().join(',');
    // WHY: Follow changes visibility even when both exclusion arrays and showCharBooks stay unchanged.
    const followExclusions = settings?.editorHiddenGroupsFollowGlobal === true;
    const pinnedSig = [...(Array.isArray(settings.pinnedBooks) ? settings.pinnedBooks : [])].sort().join(',');
    const currentChatAvatarSig = mode === 'editor' && settings.pinCurrentChatCharBookInEditor !== false
        ? (getCurrentCharacterAvatar() || '')
        : '';
    const globals = editor ? getActiveGlobalWorldSet() : null;
    const activeGlobalSig = editor ? [...globals].sort().join(',') : '';
    // Temporary attachment removes the book from detachedMap. Derive the exception
    // from current policy, including hoisting and the stronger internal-book rule.
    const editing = editor && (getCurrentEditorWorldName() || _currentlyEditingWorld);
    let exception = '';
    if (editing) {
        const meta = classification.byName.get(editing);
        const hoisted = globals.has(editing) || (currentChatAvatarSig
            && meta?.charOwners?.some(owner => owner.avatar === currentChatAvatarSig));
        if ((!attached.has(editing) && !detachedMap.has(editing))
            || isInternalPluginWorldbook(editing)
            || (!hoisted && !revealAllExcludedGroups && hiddenList.has(meta?.groupId || SPECIAL_GROUPS.UNGROUPED))) {
            exception = editing;
        }
    }
    if (scan && editor) {
        scan.attached = attached;
        scan.validated = validated;
        scan.editing = editing;
        scan.globals = globals;
    }

    return JSON.stringify([
        mode,
        Boolean(settings.showCharBooks),
        followExclusions,
        revealAllExcludedGroups,
        hiddenSig,
        pinnedSig,
        currentChatAvatarSig,
        activeGlobalSig,
        Boolean(settings.showNativeOptgroups),
        settings.charBookTitleMode,
        settings.aliasTitleMode,
        exception,
        groupSig,
        assignmentSig,
        aliasSig,
        charSig,
        allNames.join(','),
    ]);
}

// Grouping changes the select structure itself. Cache the resulting shape so
// the first open can skip a rebuild, while host flattening still invalidates it.
function editorGroupSignature(select, content) {
    const own = select.querySelectorAll('optgroup[data-wbo-group]').length;
    const foreign = select.querySelectorAll('optgroup:not([data-wbo-group])').length;
    return own + ':' + foreign + ':' + content;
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
    const previous = _splitGlobalSearchStates.get(select);
    if (field && previous?.field === field) return;
    previous?.cleanup?.();
    _splitGlobalSearchStates.delete(select);
    if (!(field instanceof HTMLElement)) return;
    const selectionHost = select.parentElement;
    const before = { readOnly: field.readOnly, inputMode: field.getAttribute('inputmode'), tabIndex: field.getAttribute('tabindex') };
    field.readOnly = true;
    field.setAttribute('inputmode', 'none');
    field.setAttribute('tabindex', '-1');
    field.setAttribute('data-wbo-inline-search-isolated', '1');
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
            if (before.tabIndex === null) field.removeAttribute('tabindex');
            else field.setAttribute('tabindex', before.tabIndex);
            field.removeAttribute('data-wbo-inline-search-isolated');
        },
    });
}

const FOREIGN_GLOBAL_CONTROL_SELECTOR = [
    '[class*="-wi-global-selector-display"]',
    '[class*="-wi-global-selector"]',
    '[class*="-wi-global-selection"]',
    '[id*="-wi-global-selection"]',
].join(', ');

function hasVisibleForeignGlobalControl(root) {
    if (!(root instanceof Element)) return false;
    for (const el of root.querySelectorAll(FOREIGN_GLOBAL_CONTROL_SELECTOR)) {
        if (!(el instanceof HTMLElement)) continue;
        if (el.matches('[class*="-wi-global-selector-dropdown"]') || el.closest('[class*="-wi-global-selector-dropdown"]')) continue;
        if (el.hidden || el.style.display === 'none') continue;
        try {
            if (typeof getComputedStyle === 'function' && getComputedStyle(el).display === 'none') continue;
        } catch { /* ignore */ }
        return true;
    }
    return false;
}

function shouldAttachGlobalMobileFallback(selectEl) {
    if (!isSelectElement(selectEl) || selectEl !== getPrimaryGlobalSelectEl()) return false;
    if (!isNativeMobileSelectMode()) return false;
    if (selectEl.hidden || selectEl.style.display === 'none') return false;
    const $select = globalThis.jQuery ? globalThis.jQuery(selectEl) : null;
    const hasSelect2 = Boolean(
        selectEl.classList.contains('select2-hidden-accessible')
        || $select?.data?.('select2')
        || selectEl.parentElement?.querySelector(':scope > .select2-container'),
    );
    if (hasSelect2) return false;
    const scope = selectEl.closest('#WIMultiSelector') || selectEl.parentElement;
    if (scope?.querySelector('.gr-select2-display[data-gr-select-id="world_info"]')) return false;
    if (hasVisibleForeignGlobalControl(scope) || hasVisibleForeignGlobalControl(scope?.parentElement)) return false;
    return true;
}

function syncGlobalMobileFallbackControl(selectEl, settings = _latestSettings, { refreshText = false } = {}) {
    if (!isSelectElement(selectEl) || selectEl !== getPrimaryGlobalSelectEl()) return;
    const attached = Boolean(groupedSelectControls.get(selectEl));
    const want = shouldAttachGlobalMobileFallback(selectEl);
    if (!want) {
        if (attached) detachGroupedSelectControl(selectEl);
        return;
    }
    if (!attached) {
        attachGroupedSelectControl(selectEl, {
            multiple: true,
            role: 'global',
            diagnosticRole: 'primaryGlobal',
            collapseCharByDefault: !Boolean(settings?.showCharBooks),
            placeholder: '没有激活的世界书。点击这里选择。',
        });
    } else if (refreshText) {
        groupedSelectControls.get(selectEl)?.syncTriggerText();
    }
}

function syncEnhancedGlobalPrompt() {
    for (const select of getGlobalSelectEls()) {
        syncSplitGlobalSearch(select);
        syncGlobalMobileFallbackControl(select, _latestSettings);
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
    rememberHostOptionLayout(selectEl, detachedMap);
    const $select = $ ? $(selectEl) : null;
    const hasSelect2 = Boolean($select && ($select.data('select2') || $select.hasClass('select2-hidden-accessible')));
    // WHY: Phones without Select2 still need the same grouped picker (R3); never duplicate
    // native Select2 or any third-party global selector that attaches after boot.
    syncGlobalMobileFallbackControl(selectEl, settings, { refreshText: true });

    const sig = computeSelectSignature(selectEl, detachedMap, classification, settings, 'global');
    if (sig === _lastGlobalSignatures.get(selectEl) && (!hasSelect2 || isCurrentSelect2Patch($select))) return;
    _lastGlobalSignatures.set(selectEl, sig);

    restoreSelectOptions(selectEl, detachedMap);
    syncSelectOptionsWithLiveWorldNames(selectEl, detachedMap);

    const placeholderOpts = [];
    const visibleOpts = [];

    const { hidden: globalHiddenSet, reveal } = selectorVisibility(settings, 'global');
    const hostFiltered = hasHostFilterControl(selectEl);
    const allOpts = Array.from(selectEl.querySelectorAll('option'));
    // Clear the live <select> once before partitioning so hiding hundreds of character
    // worldbooks triggers 1 atomic clear + 1 append instead of N live opt.remove() reindexes.
    clearSelectChildren(selectEl);

    for (const [index, opt] of allOpts.entries()) {
        if (opt.value === '') {
            placeholderOpts.push(opt);
            continue;
        }
        const realName = (opt.textContent || '').trim();
        const meta = classification.byName.get(realName);
        const visible = isInternalPluginWorldbook(realName) && !opt.selected
            ? false
            : isBookVisibleInSelector({
                bookMeta: meta,
                activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
                showCharBooks: reveal,
                hiddenGroupIds: globalHiddenSet,
                isSelected: opt.selected,
                isCurrentlyEditing: false,
            });

        if (visible || hostFiltered) {
            visibleOpts.push(opt);
        } else {
            // Remember the original index: SillyTavern maps option index ↔ world_names, so restoring
            // must put the option back where it was instead of appending it at the end.
            detachedIndex.set(realName, index);
            detachedMap.set(realName, opt);
        }
    }

    // Order visible options cleanly: pinned first, then pre-sorted classification rank (O(1) integer compare)
    visibleOpts.sort(optionComparator(classification));

    const frag = document.createDocumentFragment();
    for (const opt of [...placeholderOpts, ...visibleOpts]) {
        frag.appendChild(opt);
    }
    selectEl.appendChild(frag);

    if (hasSelect2 && $select && !isCurrentSelect2Patch($select)) {
        const patched = patchExistingSelect2InPlace($select, {
            matcher: (params, data) => globalSelect2Matcher(params, data, selectEl),
            templateResult: (state) => globalOptionTemplate(state, _observersActive, selectEl),
        });
        if (patched) {
            selectEl.dataset.wboS2Ready = '1';
        }
    }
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
        setSessionGlobalPillId(SPECIAL_GROUPS.ALL);
        saveSettings();
        closeAllOpenWorldDropdowns();
        return true;
    } catch { return false; }
}

/**
 * Apply filtering and `<optgroup>` grouping to `#world_editor_select`.
 * Safe for both desktop Select2 and mobile native `<select>`.
 * Patches existing Select2 in place (NEVER destroys Select2 DOM or creates stray arrow artifacts!).
 * @param {any} classification
 * @param {Record<string, any>} settings
 */
function applyEditorWorldSelectFilter(classification, settings, { skipSelectionSync = false, precomputedSig, scan = {} } = {}) {
    const $ = globalThis.jQuery;
    const selectEl = document.getElementById('world_editor_select');
    if (!selectEl) return;
    if (editorCompatibilityYield(settings, selectEl)) { releaseEditorEnhancement(selectEl); return false; }
    if (yieldedEditor === selectEl) yieldedEditor = null;
    rememberHostOptionLayout(selectEl, _editorDetachedMap);

    editorStructurePending = false;
    const sig = precomputedSig ?? computeSelectSignature(selectEl, _editorDetachedMap, classification, settings, 'editor', scan);
    const $select = $ ? $(selectEl) : null;
    const hasSelect2 = Boolean($select && ($select.data('select2') || $select.hasClass('select2-hidden-accessible')));
    // WHY: A replaced Select2 instance can have the same option signature.
    if (hasSelect2 && $select && !isCurrentSelect2Patch($select)) {
        const patched = patchExistingSelect2InPlace($select, {
            matcher: editorSelect2Matcher,
            templateResult: (state) => {
                // Select2 constructs even folded results. Keep a lightweight name until
                // the enhancer knows which rows (and mirror sources) are actually needed.
                const gid = state.element?.parentElement?.dataset?.wboGroup;
                const pill = getEditorTemplateScope();
                const isolated = pill !== SPECIAL_GROUPS.ALL;
                if (_observersActive && gid && state.id && _latestClassification?.byName?.has(state.text)
                    && (isolated || isDropdownGroupCollapsed(gid, { isolated }))) {
                    const stub = document.createElement('span');
                    stub.dataset.wboDeferredWorld = state.text;
                    stub.textContent = state.text;
                    return $(stub);
                }
                return renderSelect2OptionResult(state, { showGroupPill: false, showEditingBadge: true });
            },
            templateSelection: renderEditorSelect2Selection,
        });
        if (patched) {
            selectEl.dataset.wboS2Ready = '1';
        }
    }
    if (editorGroupSignature(selectEl, sig) === _lastEditorSignature && (skipSelectionSync || !_pendingClearedEditingWorld)) {
        const next = scan.attached.get(scan.editing);
        if (lastEditingOption !== next) {
            if (lastEditingOption) delete lastEditingOption.dataset.wboEditing;
            if (next) next.dataset.wboEditing = '1';
            lastEditingOption = next;
            pendingEditorTitle = hasSelect2;
        }
        if (!skipSelectionSync && pendingEditorTitle && hasSelect2) {
            pendingEditorTitle = false;
            try { $select.trigger('change.select2'); } catch { /* host may have disposed Select2 */ }
        }
        if (!skipSelectionSync && next && selectEl.value !== '') {
            setPendingClearedEditingWorld(false);
            if (!_currentlyEditingWorld) setEditingWorldValue(scan.editing);
        }
        syncMobileEditorTriggerLabel();
        return false;
    }

    const prevValue = selectEl.value;
    const prevSelectedOpt =
        selectEl.selectedOptions?.[0] ||
        (selectEl.selectedOptions?.[0] ?? (selectEl.selectedIndex >= 0 ? selectEl.options?.[selectEl.selectedIndex] : null) ??
            (prevValue !== '' ? Array.from(selectEl.options || []).find(o => o.value === prevValue) : null));
    const prevSelectedName =
        prevSelectedOpt && prevSelectedOpt.value !== '' ? (prevSelectedOpt.textContent || '').trim() : '';

    restoreSelectOptions(selectEl, _editorDetachedMap);
    syncSelectOptionsWithLiveWorldNames(selectEl, _editorDetachedMap);

    const placeholderOpts = [];
    const bareTopOpts = [];
    const visibleByGroup = new Map();

    const { hidden: editorHiddenSet, reveal: revealAllEditorExclusions } = selectorVisibility(settings, 'editor');
    const hostFiltered = hasHostFilterControl(selectEl);
    const currentChatAvatar = settings.pinCurrentChatCharBookInEditor !== false
        ? getCurrentCharacterAvatar()
        : null;
    const activeGlobalSet = scan.globals;
    const mounted = new Map();
    let needsTitledPicker = false;
    lastEditingOption = null;
    const mountOption = (parent, opt) => {
        parent.appendChild(opt);
        const name = (opt.textContent || '').trim();
        mounted.set(name, opt);
        const title = classification.byName.get(name)?.primaryTitle;
        if (title && title !== name) needsTitledPicker = true;
        if (opt.dataset.wboEditing) lastEditingOption = opt;
    };

    const bareMetaByOpt = new WeakMap();
    const allOpts = Array.from(selectEl.querySelectorAll('option'));
    // Clear the live <select> once before partitioning so hiding hundreds of character
    // worldbooks triggers 1 atomic clear + 1 append instead of N live opt.remove() reindexes.
    clearSelectChildren(selectEl);

    for (const [index, opt] of allOpts.entries()) {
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

        const visible = isInternalPluginWorldbook(realName) && !isActiveEditing && !opt.selected
            ? false
            : isActiveGlobal || isBookVisibleInSelector({
                bookMeta: meta,
                activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
                showCharBooks: revealAllEditorExclusions,
                hiddenGroupIds: editorHiddenSet,
                isSelected: opt.selected,
                isCurrentlyEditing: isEditing,
                isCurrentChatCharBook,
            });

        if (visible || hostFiltered) {
            if (isActiveEditing) opt.dataset.wboEditing = '1';
            else delete opt.dataset.wboEditing;
            const gid = meta?.groupId || SPECIAL_GROUPS.UNGROUPED;
            const isFromHiddenGroup = Boolean(!revealAllEditorExclusions && editorHiddenSet.has(gid));
            if (isCurrentChatCharBook || isActiveGlobal || (isEditing && isFromHiddenGroup)) {
                bareMetaByOpt.set(opt, { isActiveEditing, isCurrentChatCharBook, isActiveGlobal });
                bareTopOpts.push(opt);
            } else {
                if (!visibleByGroup.has(gid)) visibleByGroup.set(gid, []);
                visibleByGroup.get(gid).push(opt);
            }
        } else {
            delete opt.dataset.wboEditing;
            _editorDetachedIndex.set(realName, index);
            _editorDetachedMap.set(realName, opt);
        }
    }

    const frag = document.createDocumentFragment();
    // Re-append placeholders first
    for (const opt of placeholderOpts) {
        frag.appendChild(opt);
    }

    const compareOptions = optionComparator(classification, bareMetaByOpt);
    if (bareTopOpts.length > 0) {
        bareTopOpts.sort(compareOptions);
        for (const opt of bareTopOpts) {
            mountOption(frag, opt);
        }
    }

    const orderedSections = orderSectionsForExternalDropdown(classification.orderedSections || []).map((s) => ({
        id: s.id,
        label: groupLabel(s.id, s.name),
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
        opts.sort(compareOptions);

        if (useOptgroups) {
            const optgroup = document.createElement('optgroup');
            optgroup.label = `${sec.label} (${opts.length})`;
            optgroup.setAttribute('data-wbo-group', sec.id);
            for (const opt of opts) {
                mountOption(optgroup, opt);
            }
            frag.appendChild(optgroup);
        } else {
            for (const opt of opts) {
                mountOption(frag, opt);
            }
        }
    }
    selectEl.appendChild(frag);

    _lastEditorSignature = editorGroupSignature(selectEl, sig);

    // Preserve selection cleanly by book name against live world_names indices
    scan.attached = mounted;
    scan.validated = true; // rebuilt from syncSelectOptionsWithLiveWorldNames above
    const restoredOpt = mounted.get(prevSelectedName);
    let selectionCleared = false;
    if (restoredOpt) {
        restoredOpt.selected = true;
        selectEl.value = restoredOpt.value;
        if (!_currentlyEditingWorld) {
            setEditingWorldValue(prevSelectedName);
        }
        setPendingClearedEditingWorld(false);
    } else if (prevSelectedName === '' && prevValue !== '') {
        selectEl.value = prevValue;
    } else if (prevSelectedName !== '') {
        selectEl.value = '';
        if (_currentlyEditingWorld === prevSelectedName) {
            setEditingWorldValue(null);
        }
        selectionCleared = true;
        setPendingClearedEditingWorld(Boolean(skipSelectionSync));
    } else {
        // Explicit empty placeholder restoration: moving `<option value="">` via DocumentFragment
        // causes Chromium single-<select> to auto-select another option while real options remain attached.
        if (placeholderOpts[0]) placeholderOpts[0].selected = true;
        selectEl.value = '';
        if (_currentlyEditingWorld) {
            const stillHasEditing = mounted.has(_currentlyEditingWorld);
            if (!stillHasEditing) {
                setEditingWorldValue(null);
                selectionCleared = true;
                setPendingClearedEditingWorld(Boolean(skipSelectionSync));
            }
        } else if (!skipSelectionSync && _pendingClearedEditingWorld) {
            selectionCleared = true;
            setPendingClearedEditingWorld(false);
        }
    }

    pendingEditorTitle = skipSelectionSync && hasSelect2;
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
    const mobileOverlay = hasSelect2 && isNativeMobileSelectMode();
    if ((!hasSelect2 || mobileOverlay) && (useOptgroups || needsTitledPicker)) inlineEditorTriggers.add(selectEl);
    else inlineEditorTriggers.delete(selectEl);
    syncMobileEditorTrigger(selectEl, Boolean(mobileOverlay || (!hasSelect2 && (useOptgroups || needsTitledPicker || isExternalDropdownGroupMode(settings)))));
    syncMobileEditorTriggerLabel();
    return true;
}

let _mobileEditorTrigger = null;

let _mobileEditorTriggerHost = null;

let _mobileEditorAnchorSelect = null;

let _mobileEditorAnchorRow = null;

let _mobileEditorAnchorObserver = null;

let _mobileEditorAnchorTargets = new Set();

let _mobileEditorPlaceRaf = 0;

/**
 * 打开我方选择器时，把全局区那个 select2 的搜索 textarea 的焦点让开一次。
 * **只**针对 textarea.select2-search__field（且限定在 #WIMultiSelector 内），
 * 不 readonly、不拦 pointerdown —— 之前的宽守卫把插件面板自己的搜索框也一起废掉了。
 */
function releaseGlobalSearchFocusOnce(signal) {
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
    if (signal?.aborted) return;
    const timers = [0, 60, 200, 500, 900].map(ms => setTimeout(nudge, ms));
    signal?.addEventListener('abort', () => {
        for (const timer of timers) clearTimeout(timer);
    }, { once: true });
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
    try {
        schedulePickerOpenFocus(source, {
            signal: _lifecycle?.signal,
            diagnostics: _diag,
            isMobile: isNativeMobileSelectMode,
        });
    } catch { /* ignore */ }
}

function clearMobileEditorAnchorRow() {
    if (_mobileEditorPlaceRaf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_mobileEditorPlaceRaf);
        else clearTimeout(_mobileEditorPlaceRaf);
        _mobileEditorPlaceRaf = 0;
    }
    _mobileEditorAnchorRow?.classList.remove('wbo-editor-trigger-row');
    _mobileEditorAnchorRow = null;
    _mobileEditorAnchorTargets.clear();
}

function syncMobileEditorAnchorRow(selectEl) {
    const nextRow = selectEl?.parentElement || null;
    if (_mobileEditorAnchorRow && _mobileEditorAnchorRow !== nextRow) {
        _mobileEditorAnchorRow.classList.remove('wbo-editor-trigger-row');
    }
    _mobileEditorAnchorRow = nextRow;
    nextRow?.classList.add('wbo-editor-trigger-row');
}

function collectMobileEditorObserveTargets(selectEl) {
    const wiScope = selectEl?.closest('#WorldInfo, #world_popup');
    const multiSelector = document.getElementById('WIMultiSelector');
    const globalSelect = document.getElementById('world_info');
    const globalS2 = globalSelect?.nextElementSibling?.classList?.contains('select2-container')
        ? globalSelect.nextElementSibling
        : null;
    return new Set([
        selectEl,
        selectEl?.parentElement,
        selectEl?.closest('#world_popup'),
        multiSelector,
        ...(multiSelector ? multiSelector.querySelectorAll('.select2-container') : []),
        globalS2,
        document.getElementById('wiActivationSettings'),
        ...(wiScope ? wiScope.querySelectorAll('.inline-drawer-content') : []),
    ].filter(Boolean));
}

function syncMobileEditorAnchorObserver(selectEl, trigger) {
    if (typeof ResizeObserver !== 'function' || !selectEl || !trigger) return;
    if (selectEl.closest?.('#WorldInfo.closedDrawer, #WorldInfo[hidden]')) { _mobileEditorAnchorObserver?.disconnect(); _mobileEditorAnchorObserver = null; return; }
    const targets = collectMobileEditorObserveTargets(selectEl);
    const sameTargets = _mobileEditorAnchorObserver
        && targets.size === _mobileEditorAnchorTargets.size
        && [...targets].every((target) => _mobileEditorAnchorTargets.has(target));
    if (sameTargets) return;
    _mobileEditorAnchorObserver?.disconnect();
    _mobileEditorAnchorTargets = targets;
    _mobileEditorAnchorObserver = new ResizeObserver(() => {
        if (_mobileEditorTrigger === trigger && _mobileEditorAnchorSelect === selectEl) {
            scheduleMobileEditorTriggerPlacement();
        }
    });
    for (const target of targets) _mobileEditorAnchorObserver.observe(target);
}

export function scheduleMobileEditorTriggerPlacement() {
    if (!nativeEnhancementEnabled()) return;
    if (!_mobileEditorTrigger || !_mobileEditorAnchorSelect || _mobileEditorAnchorSelect.closest?.('#WorldInfo.closedDrawer, #WorldInfo[hidden]')) return;
    if (_mobileEditorPlaceRaf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_mobileEditorPlaceRaf);
        else clearTimeout(_mobileEditorPlaceRaf);
    }
    const run = () => {
        _mobileEditorPlaceRaf = 0;
        const trigger = _mobileEditorTrigger;
        const selectEl = _mobileEditorAnchorSelect;
        if (!trigger?.isConnected || !selectEl?.isConnected) return;
        syncMobileEditorAnchorObserver(selectEl, trigger);
        placeMobileEditorTrigger(selectEl, trigger);
    };
    _mobileEditorPlaceRaf = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(run)
        : setTimeout(run, 0);
}

/**
 * Mount or remove the iOS/mobile grouped worldbook trigger button in place of the native `<select>`.
 * @param {HTMLSelectElement} selectEl
 * @param {boolean} enabled
 */
function syncMobileEditorTrigger(selectEl, enabled) {
    const $jq = globalThis.jQuery;
    if (enabled && editorCompatibilityYield(_latestSettings, selectEl)) enabled = false;
    if (!enabled) {
        if ($jq) {
            if (_mobileEditorAnchorSelect) $jq(_mobileEditorAnchorSelect)?.off?.('select2:opening.wboMobilePathB');
            if (selectEl) $jq(selectEl)?.off?.('select2:opening.wboMobilePathB');
        }
        _closeMobileEditorPicker?.();
        _mobileEditorAnchorObserver?.disconnect();
        _mobileEditorAnchorObserver = null;
        clearMobileEditorAnchorRow();
        _mobileEditorAnchorSelect?.classList.remove('wbo-editor-trigger-anchor', 'wbo-editor-wide-anchor');
        _mobileEditorAnchorSelect = null;
        selectEl?.classList.remove('wbo-editor-trigger-anchor', 'wbo-editor-wide-anchor');
        selectEl?.parentElement?.classList.remove('wbo-editor-trigger-row');
        _mobileEditorTriggerHost?.classList?.remove('wbo-mobile-trigger-host');
        _mobileEditorTriggerHost = null;
        _mobileEditorTrigger?.classList?.remove('wbo-mobile-trigger-overlay');
        if (_mobileEditorTrigger) clearMirroredAppearance(selectEl, _mobileEditorTrigger);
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
            <span class="wbo-mobile-trigger-text">选择以编辑</span>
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
            closeForeignWorldFilterPanel();
            closeAllOpenWorldDropdowns({ except: 'editor' });
            flushDeferredThemeSyncIfDirty();
            openMobileEditorPickerSheet();
        });
        _mobileEditorTrigger = trigger;
    }
    mirrorNativeSelectAppearance(selectEl, trigger);
    trigger._wboSourceSelect = selectEl;
    syncMobileEditorAnchorRow(selectEl);
    if (_mobileEditorAnchorSelect !== selectEl) {
        _mobileEditorAnchorObserver?.disconnect();
        _mobileEditorAnchorObserver = null;
        _mobileEditorAnchorTargets.clear();
        _mobileEditorAnchorSelect?.classList.remove('wbo-editor-trigger-anchor', 'wbo-editor-wide-anchor');
        _mobileEditorAnchorSelect = selectEl;
    }
    syncMobileEditorAnchorObserver(selectEl, trigger);

    const layout = getEditorHostLayout(selectEl);
    selectEl.classList.toggle('wbo-editor-trigger-anchor', !layout.bound && !layout.wide);
    selectEl.classList.toggle('wbo-editor-wide-anchor', !layout.bound && layout.wide);
    if ($jq) {
        $jq(selectEl)?.off?.('select2:opening.wboMobilePathB')?.on?.('select2:opening.wboMobilePathB', (ev) => {
            if (isNativeMobileSelectMode() && _mobileEditorTrigger?.isConnected) {
                ev.preventDefault?.();
            }
        });
    }
    placeMobileEditorTrigger(selectEl, trigger);
    syncMobileEditorTriggerLabel();
}

function placeMobileEditorTrigger(selectEl, trigger, boundDisplay = null) {
    if (!selectEl.isConnected) return;
    const bound = boundDisplay || (isNativeMobileSelectMode() ? getBoundEditorDisplay(selectEl) : null);
    if (bound && isNativeMobileSelectMode()) {
        selectEl.classList.remove('wbo-editor-trigger-anchor', 'wbo-editor-wide-anchor');
        if (_mobileEditorTriggerHost && _mobileEditorTriggerHost !== bound) {
            _mobileEditorTriggerHost.classList.remove('wbo-mobile-trigger-host');
        }
        _mobileEditorTriggerHost = bound;
        bound.classList.add('wbo-mobile-trigger-host');
        trigger.classList.add('wbo-mobile-trigger-overlay');
        clearMirroredAppearance(selectEl, trigger);
        for (const prop of ['left', 'top', 'width', 'height', 'minHeight', 'maxHeight', 'visibility']) {
            trigger.style[prop] = '';
        }
        for (const child of trigger.children) child.hidden = true;
        const label = trigger.querySelector('.wbo-mobile-trigger-text')?.textContent?.trim() || '选择以编辑';
        trigger.setAttribute('aria-label', label);
        if (trigger.parentElement !== bound) bound.appendChild(trigger);
        return;
    }
    if (_mobileEditorTriggerHost) {
        _mobileEditorTriggerHost.classList.remove('wbo-mobile-trigger-host');
        _mobileEditorTriggerHost = null;
    }
    if (trigger.classList.contains('wbo-mobile-trigger-overlay')) {
        trigger.classList.remove('wbo-mobile-trigger-overlay');
        mirrorNativeSelectAppearance(selectEl, trigger);
    }
    for (const child of trigger.children) child.hidden = false;
    const layout = getEditorHostLayout(selectEl);
    selectEl.classList.toggle('wbo-editor-wide-anchor', layout.wide);
    selectEl.classList.toggle('wbo-editor-trigger-anchor', !layout.wide);
    syncMobileEditorAnchorRow(selectEl);
    if (selectEl.nextElementSibling !== trigger) selectEl.insertAdjacentElement('afterend', trigger);
    // The native select stays in the host's layout, including when the host moves it to a new row.
    const rect = selectEl.getBoundingClientRect();
    const container = trigger.offsetParent;
    if (!container || !rect.width || !rect.height) {
        trigger.style.visibility = 'hidden';
        return;
    }
    if (container === selectEl.offsetParent) {
        // Direct offset alignment avoids iOS WKWebView frame-delta drift when ancestor blocks resize.
        const left = selectEl.offsetLeft + 'px';
        const top = selectEl.offsetTop + 'px';
        if (trigger.style.left !== left) trigger.style.left = left;
        if (trigger.style.top !== top) trigger.style.top = top;
    } else {
        const initial = !trigger.style.left;
        const painted = trigger.getBoundingClientRect();
        const left = (parseFloat(trigger.style.left) || 0) + rect.left - painted.left;
        const top = (parseFloat(trigger.style.top) || 0) + rect.top - painted.top;
        if (initial || Math.abs(rect.left - painted.left) > 0.05) trigger.style.left = left + 'px';
        if (initial || Math.abs(rect.top - painted.top) > 0.05) trigger.style.top = top + 'px';
    }
    const width = rect.width + 'px';
    if (trigger.style.width !== width) trigger.style.width = width;
    const height = rect.height + 'px';
    if (trigger.style.height !== height) {
        Object.assign(trigger.style, { height, minHeight: height, maxHeight: height });
    }
    trigger.style.visibility = '';
}

function reconcileEditorEntrypoint(selectEl) {
    const bound = getBoundEditorDisplay(selectEl);
    if (editorCompatibilityYield(_latestSettings, selectEl)) { releaseEditorEnhancement(selectEl); return bound; }
    const trigger = _mobileEditorTrigger;
    if (trigger) {
        if (bound && !isNativeMobileSelectMode()) syncMobileEditorTrigger(selectEl, false);
        else placeMobileEditorTrigger(selectEl, trigger, bound);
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
let nativeEnhancementAllowed = true;

export function setNativeFilterContext(classification, settings, { enabled = isNativeDropdownEnhanceEnabled(settings) } = {}) {
    setLatestClassification(classification);
    setLatestSettings(settings);
    nativeEnhancementAllowed = enabled;
    refreshNativeDiagnosticListeners?.();
}

function nativeEnhancementEnabled(settings = _latestSettings) {
    return nativeEnhancementAllowed && isNativeDropdownEnhanceEnabled(settings);
}

export function applyAllNativeWorldFilters(classification, settings, { force = false, deferGlobal = false, skipSelectionSync = false, editorScan, deferClosedEditor = false } = {}) {
    setLatestClassification(classification);
    setLatestSettings(settings);
    refreshNativeDiagnosticListeners?.();
    if (!nativeEnhancementEnabled(settings)) return;
    document.documentElement?.setAttribute('data-wbo-native-enhance', '1');
    syncForeignBookJump(_lifecycle?.signal, settings);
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
    setIsApplying(true);
    try {
        if (deferGlobal) {
            applyEditorWorldSelectFilter(classification, settings);
        } else {
            const generation = pinGeneration;
            applyGlobalWorldSelectFilter(classification, settings);
            if (!deferClosedEditor) applyEditorWorldSelectFilter(classification, settings, { skipSelectionSync, scan: editorScan });
            if (generation === pinGeneration) {
                invalidatePinTask();
                _pinDirtyOnClose = false;
            }
        }
    } finally {
        // CRITICAL: flush mutation records generated by our own DOM updates BEFORE
        // releasing `_isApplying`, otherwise MutationObserver fires on the next microtask
        // and creates an infinite Select2 destroy/rebuild oscillation loop!
        _globalSelectObserver?.takeRecords();
        _editorSelectObserver?.takeRecords();
        setIsApplying(false);
    }

    if (deferClosedEditor) {
        globalSelectionChangedForEditor();
        for (const sel of document.querySelectorAll('select[data-wbo-grouped-control="1"]')) {
            const control = groupedSelectControls.get(sel);
            if (control?.trigger?.getAttribute('aria-expanded') === 'true') control.refreshBooks?.();
        }
    }
    if (deferGlobal) {
        syncCompatibleExternalGroupFilters(classification, settings, { onEditorLayoutChanged: scheduleMobileEditorTriggerPlacement, onVisibilityChanged: applyAllNativeWorldFilters });
        _deferredGlobalTimer = setTimeout(() => {
            _deferredGlobalTimer = null;
            if (_isApplying || !_latestClassification || !_latestSettings) return;
            setIsApplying(true);
            try {
                applyGlobalWorldSelectFilter(_latestClassification, _latestSettings);
            } finally {
                _globalSelectObserver?.takeRecords();
                setIsApplying(false);
            }
            syncCompatibleExternalGroupFilters(_latestClassification, _latestSettings, { onEditorLayoutChanged: scheduleMobileEditorTriggerPlacement, onVisibilityChanged: applyAllNativeWorldFilters });
            // 第三方把全局下拉换成自己的 DOM 时，原生这条路根本没得插；顺手补一次分组标题。
            refreshForeignGroupingIfNeeded();
        }, 60);
    } else {
        syncCompatibleExternalGroupFilters(classification, settings, { onEditorLayoutChanged: scheduleMobileEditorTriggerPlacement, onVisibilityChanged: applyAllNativeWorldFilters });
        refreshForeignGroupingIfNeeded();
    }
}

// WHY: the editor's trigger is needed immediately even when its option tree can wait.
export function applyDropdownModeChange(classification, settings) {
    if (!nativeEnhancementEnabled(settings)) return;
    const select = document.getElementById('world_editor_select');
    const external = isExternalDropdownGroupMode(settings);
    const other = { ...settings, dropdownGroupFilterMode: external ? 'inline' : 'external' };
    const unchanged = ['editor','global'].every(scope => {
        const effective = state => {
            const { hidden, reveal } = selectorVisibility(state, scope);
            return reveal ? new Set() : hidden;
        };
        const a = effective(settings), b = effective(other);
        return a.size === b.size && [...a].every(id => b.has(id));
    });
    if (select && !editorCompatibilityYield(settings, select)) {
        const jq = globalThis.jQuery?.(select);
        const hasSelect2 = Boolean(jq?.data?.('select2') || select.classList.contains('select2-hidden-accessible'));
        const mobileOverlay = hasSelect2 && isNativeMobileSelectMode();
        const native = !hasSelect2;
        syncMobileEditorTrigger(select, Boolean(mobileOverlay || (native && (external || inlineEditorTriggers.has(select)))));
        syncMobileEditorTriggerLabel();
    }
    applyAllNativeWorldFilters(classification, settings, { deferClosedEditor: unchanged });
}

// Only the open picker needs its backing select before the next paint.
export function refreshOpenWorldPicker(classification, settings) {
    setLatestClassification(classification);
    setLatestSettings(settings);
    if (!nativeEnhancementEnabled(settings)) return;
    const editor = document.getElementById(MOBILE_PICKER_OVERLAY_ID);
    if (editor?._wboRefreshBooks) {
        refreshEditorWorldSelect();
        editor._wboRefreshBooks?.();
    }
    const global = groupedSelectControls.get(getPrimaryGlobalSelectEl());
    if (global?.trigger.getAttribute('aria-expanded') === 'true' && !_isApplying) {
        setIsApplying(true);
        try {
            applyGlobalWorldSelectFilterToSelect(getPrimaryGlobalSelectEl(), classification, settings);
            global.refreshBooks();
        } finally {
            _globalSelectObserver?.takeRecords();
            setIsApplying(false);
        }
    }
}

/** Merge a pending deferred global option pass into the synchronous global-dropdown open. */
function flushDeferredGlobalFilter() {
    if (_deferredGlobalTimer === null || _isApplying) return false;
    clearTimeout(_deferredGlobalTimer);
    _deferredGlobalTimer = null;
    if (!_latestClassification || !_latestSettings) return false;
    setIsApplying(true);
    try {
        applyGlobalWorldSelectFilter(_latestClassification, _latestSettings);
    } finally {
        _globalSelectObserver?.takeRecords();
        setIsApplying(false);
    }
    refreshForeignGroupingIfNeeded();
    return true;
}

// Only global membership changed. Keep the native selection intact until the next
// structure consumer. The normal signature check coalesces even an immediate undo.
export function globalSelectionChangedForEditor() {
    if (!nativeEnhancementEnabled() || editorCompatibilityYield()) return;
    const select = document.getElementById('world_editor_select');
    if (!select || !_latestClassification || !_latestSettings) return;
    const mobile = document.getElementById(MOBILE_PICKER_OVERLAY_ID);
    const instance = globalThis.jQuery?.(select)?.data?.('select2');
    const enhanced = document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId);
    if (!mobile && !instance?.isOpen?.() && !_openDropdownResultsObserver
        && !(enhanced && detectEnhancedPopoverRole(enhanced) === 'editor') && !_pendingClearedEditingWorld) {
        editorStructurePending = true;
        return;
    }
    refreshEditorWorldSelect();
    mobile?._wboRefreshBooks?.();
}

/** Re-sort only `#world_editor_select` (e.g. after a global toggle) without touching `#world_info`. */
export function refreshEditorWorldSelect() {
    if (!nativeEnhancementEnabled()) return;
    if (_isApplying || !_latestClassification || !_latestSettings) return;
    setIsApplying(true);
    try {
        applyEditorWorldSelectFilter(_latestClassification, _latestSettings);
    } finally {
        _editorSelectObserver?.takeRecords();
        setIsApplying(false);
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
    if (editorStructurePending) refreshEditorWorldSelect();
    const clean = String(worldName ?? '').trim();
    if (!clean) return '';
    if (!nativeEnhancementEnabled() || editorCompatibilityYield()) return findNativeWorldOption(document.getElementById('world_editor_select'), clean)?.value || '';
    const liveIndexMap = getLiveWorldIndexMap();
    const liveVal = liveIndexMap.get(clean);
    if (liveIndexMap.size > 0 && liveVal === undefined) {
        if (_currentlyEditingWorld === clean) {
            setEditingWorldValue(null);
        }
    } else {
        setCurrentlyEditingWorld(clean);
    }

    const selectEl = document.getElementById('world_editor_select');
    if (!selectEl) return '';

    // options is live and already flattened across optgroups. Its order is unrelated to liveVal.
    const allOpts = selectEl.options || selectEl.querySelectorAll('option');
    const matchingAttached = [];
    for (const opt of allOpts) {
        if (opt.value !== '' && (opt.textContent || '').trim() === clean) {
            matchingAttached.push(opt);
        }
    }

    // Fast path: single attached option already matches liveVal and is not detached — zero rescan!
    if (matchingAttached.length === 1 && !_editorDetachedMap.has(clean)) {
        const keep = matchingAttached[0];
        if (!liveIndexMap.size || keep.value === liveVal) {
            return keep.value;
        }
    }

    let resolvedVal = '';
    const prevApplying = _isApplying;
    setIsApplying(true);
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
            resolvedVal = liveIndexMap.size && liveVal === undefined ? '' : keep.value;
            _lastEditorSignature = null;
        } else if (_editorDetachedMap.has(clean)) {
            const opt = _editorDetachedMap.get(clean);
            _editorDetachedMap.delete(clean);
            if (opt) {
                if (liveVal !== undefined) opt.value = liveVal;
                selectEl.appendChild(opt);
                resolvedVal = liveIndexMap.size && liveVal === undefined ? '' : opt.value;
            }
            _lastEditorSignature = null;
        } else if (liveVal !== undefined) {
            const opt = document.createElement('option');
            opt.value = liveVal;
            opt.textContent = clean;
            selectEl.appendChild(opt);
            resolvedVal = opt.value;
            _lastEditorSignature = null;
        }

        if (liveIndexMap.size > 0) {
            syncSelectOptionsWithLiveWorldNames(selectEl, _editorDetachedMap);
            _lastEditorSignature = null;
        }
    } finally {
        _editorSelectObserver?.takeRecords();
        setIsApplying(prevApplying);
    }
    return resolvedVal;
}

/**
 * Close plugin overlays synchronously and trigger native worldbook open on the next frame
 * so the browser paints the dismissed modal immediately without main-thread stall.
 */
export function closePanelsThenOpenNative(
    realName,
    { focusUid = null, closeSubModalFn = null, closeManagerModalFn = null } = {},
) {
    try { closeSubModalFn?.(); } catch { /* ignore */ }
    try { closeManagerModalFn?.(); } catch { /* ignore */ }
    const run = () => {
        openWorldInNativeEditor(realName, { focusUid });
    };
    if (typeof globalThis.requestAnimationFrame === 'function') {
        globalThis.requestAnimationFrame(run);
    } else {
        setTimeout(run, 0);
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

    const selectEl = document.getElementById('world_editor_select');
    if (!selectEl) return false;

    const allOpts = selectEl.options ? Array.from(selectEl.options) : Array.from(selectEl.querySelectorAll('option'));
    const targetOpt = allOpts.find(
        (opt) => opt.value !== '' && (opt.textContent || '').trim() === clean,
    );
    if (!targetOpt) return false;

    const liveVal = getLiveWorldIndexMap().get(clean);
    if (liveVal !== undefined && targetOpt.value !== liveVal) {
        targetOpt.value = liveVal;
    }

    for (const o of allOpts) {
        o.selected = o === targetOpt;
    }
    const $ = globalThis.jQuery;
    selectEl.value = targetOpt.value;
    notifyNativeWorldChange(selectEl);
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
        setIsApplying(true);
        try {
            targetOpt = _globalDetachedMap.get(clean);
            _globalDetachedMap.delete(clean);
            selectEl.appendChild(targetOpt);
            resetGlobalSelectSignatures();
        } finally {
            _globalSelectObserver?.takeRecords();
            setIsApplying(false);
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
    if (!active && nativeEnhancementEnabled() && _latestClassification && _latestSettings) {
        const meta = _latestClassification.byName?.get(clean);
        const { hidden, reveal } = selectorVisibility(_latestSettings, 'global');
        if (meta && hidden.has(meta.groupId) && !reveal) {
            setTimeout(() => {
                if (nativeEnhancementEnabled() && _latestClassification && _latestSettings) {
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
 * @returns {{ ok: boolean, changed: boolean, prevActive: string[], nextActive: string[], missing: string[], reason?: 'missing-select' | 'missing-books' | 'invalid-targets', invalidCount?: number }}
 */
export function setGlobalWorldsBatch(targetBookNames, { mode = 'replace' } = {}) {
    const rawTargets = typeof targetBookNames === 'string'
        ? [targetBookNames]
        : targetBookNames && typeof targetBookNames[Symbol.iterator] === 'function'
            ? Array.from(targetBookNames)
            : [targetBookNames];
    const invalidCount = rawTargets.filter((name) => typeof name !== 'string' || !name.trim()).length;
    const cleanTargets = [
        ...new Set(
            rawTargets
                .filter((n) => typeof n === 'string')
                .map((n) => n.trim())
                .filter(Boolean),
        ),
    ];
    const selectEl = getPrimaryGlobalSelectEl();
    if (!(selectEl instanceof HTMLSelectElement)) {
        return { ok: false, changed: false, prevActive: [], nextActive: [], missing: cleanTargets, reason: 'missing-select' };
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

    // `[]` is the explicit clear/empty-snapshot command. A non-empty payload that cleans to
    // nothing (or mixes valid targets with blank/invalid entries) is malformed, never a clear.
    if (invalidCount > 0) {
        return {
            ok: false,
            changed: false,
            prevActive,
            nextActive: [...prevActive],
            missing: [],
            reason: 'invalid-targets',
            invalidCount,
        };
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

    // A replace with unresolved names must be atomic. Otherwise an expired/incomplete preset
    // would clear every active book and still look successful to its caller.
    if (missing.length > 0) {
        return {
            ok: false,
            changed: false,
            prevActive,
            nextActive: [...prevActive],
            missing,
            reason: 'missing-books',
        };
    }

    if (toReattach.length > 0) {
        setIsApplying(true);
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
            setIsApplying(false);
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
                if (nativeEnhancementEnabled() && _latestClassification && _latestSettings) {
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

// Grouped select popover control extracted to ./native-filter/grouped-select-control.js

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

/** @type {((ev: Event) => void) | null} */
let _docDrawerGuardMouseDown = null;

/** @type {((ev: Event) => void) | null} */
let _docDrawerGuardClick = null;

/** @type {((ev: Event) => void) | null} */
let _docDrawerGuardCaptureClick = null;

/** @type {MutationObserver | null} */

/** @type {((ev: MouseEvent) => void) | null} */
let _docWorldJumpPreAttach = null;

const _drawerOpeningGesture = createDrawerOpeningGesture();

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

/**
 * Synchronously assert our custom optgroups on the worldbook editor before opening.
 */
function syncEditorBeforeOpen(scan = {}) {
    if (editorCompatibilityYield()) return false;
    if (_isApplying || !_latestClassification || !_latestSettings) return false;
    if (_pinDirtyOnClose) {
        const editorScan = {};
        flushPinDirtyOnClose({ beforeOpen: true, editorScan });
        if (editorScan.attached) {
            Object.assign(scan, editorScan);
            return true;
        }
    }
    const selectEl = document.getElementById('world_editor_select');
    if (!selectEl) return false;
    const precomputedSig = computeSelectSignature(selectEl, _editorDetachedMap, _latestClassification, _latestSettings, 'editor', scan);
    const external = selectEl.querySelector('optgroup:not([data-wbo-group])');
    if (external) _lastEditorSignature = null;
    setIsApplying(true);
    try {
        const rebuilt = applyEditorWorldSelectFilter(_latestClassification, _latestSettings, { skipSelectionSync: true, precomputedSig, scan });
        if (external && rebuilt && !selectEl.contains(external)) cancelPendingEditorResync?.();
        return rebuilt;
    } finally {
        _editorSelectObserver?.takeRecords();
        setIsApplying(false);
    }
}

/**
 * 本生命周期（一次 start…stop）内所有 document / window 级监听的统一作废开关（AGENTS §21）。
 * 之前这些监听是函数内闭包，`stopNativeObservers()` 拿不到引用 → `onDisable` 之后仍在收事件
 * （CDP 实测：document 8 条 + window 5 条）。一律用 `{ capture, signal }` 注册，stop 时 `abort()`。
 * @type {AbortController | null}
 */
let _lifecycle = null;
let refreshNativeDiagnosticListeners = null;
let diagnosticLifecycle = null;

// Third-party enhanced dropdown popover adapter extracted to ./native-filter/enhanced-popover.js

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

/** Resolve a Select2 select into the three nodes the snapshot needs. */
function captureSnapshotForSelect(selectEl) {
    if (!isDiagnosticSnapshotEnabled()) return null;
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
    if (!nativeEnhancementEnabled()) return;
    if (_lifecycle) stopNativeObservers({ nativeOnly: true });
    setObserversActive(true);
    // 所有 document / window 级监听统一挂在同一个 AbortController 上（AGENTS §21）：
    // 之前这些诊断监听（logDown / logKey / 原生动作窗口 / IME / 焦点）是函数内闭包，
    // stopNativeObservers 里既拿不到引用也没法 remove，`onDisable` 之后它们还在收事件。
    _lifecycle = new AbortController();
    const signal = _lifecycle.signal;
    installReplaceCharacterComparison(signal);
    installDesktopEditorOpenFocus(signal);
    if (_latestClassification && _latestSettings) syncForeignBookJump(signal, _latestSettings);
    // Blind adaptation for third-party worldbook dropdowns: scheduled from the press handler below.
    // A script disabled without a reload leaves its <style>/dropdown shells behind, and those
    // rules keep overriding ours: drop them as soon as we boot.
    cleanupStaleEnhancedArtifacts();
    invalidateScriptTreesCache();
    // Console helpers: structure-only diagnostics for bug reports, plus a zero-console path
    // through the settings panel (both never emit a book, character or group name).
    if (typeof globalThis.window !== 'undefined') {
        globalThis.window.wboBuildDiagnostic = (mode = 'env') => {
            if (mode === 'dev') collectForeignDiagnostics();
            return buildDiagnosticReport(mode);
        };
    // W5-③：真机复验「无保存键即折叠」的一键入口。
    globalThis.window.wboResetFoldMemory = () => resetFoldMemory();
        // Read-only consistency audit (v2.35.234): never writes settings or DOM.
        globalThis.window.wboAuditConsistency = () => buildConsistencyAuditSnapshot();
        // D0 (v2.35.236): per-open-dropdown structure only; no names.
        globalThis.window.wboAuditDropdowns = () => auditOpenDropdowns();
        // Sanitized UI log: enough to replay a broken interaction, no names.
        const logDown = (event) => {
            if (isDiagnosticSnapshotEnabled()) {
                refreshNativeDiagnosticListeners?.();
                pushDiagUi('down', event.target instanceof Element ? event.target : null);
                // Arm the pointer sequence of this gesture. The tail listeners (pointerup / click) are
                // created here — on the first real press inside a worldbook area — and never at boot.
                noteNativeGestureDown(event);
                // 顺手记一份渲染接管样本：报告常常是在下拉关掉之后才生成的。
                noteRenderTakeoverSample();
            } else if (diagnosticLifecycle) refreshNativeDiagnosticListeners?.();
            // Some host selectors open and replace their pressed node before a click can occur.
            if (event.button === 0 && event.isPrimary !== false) {
                noteForeignBookJumpPress(event.target);
                watchForeignDropdownOpen(event);
            }
            scheduleForeignGrouping('press');
        };
        const logKey = (event) => {
            const navigation = ['Tab', 'Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete'];
            if (diagnosticLifecycle) pushDiagUi(`key:${navigation.includes(event.key) ? event.key : 'text'}`, event.target instanceof Element ? event.target : null);
            if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) {
                if (foreignWorldFilterTarget(event.target)) closeAllOpenWorldDropdowns();
                else if (event.target?.closest?.('.wbo-ext-group-trigger')) closeForeignWorldFilterPanel();
                watchForeignDropdownOpen(event);
            }
        };
        const onForeignMouseDown = (event) => {
            if (event.button === 0) watchForeignDropdownOpen(event);
        };
        document.addEventListener('pointerdown', logDown, { capture: true, signal });
        document.addEventListener('mousedown', onForeignMouseDown, { capture: true, signal });
        document.addEventListener('pointercancel', watchForeignDropdownOpen, { capture: true, signal });
        document.addEventListener('click', watchForeignDropdownOpen, { capture: true, signal });
        // Two global boxes (a third-party clone) must stay in lockstep. Capture runs before the
        // host's own change handlers; the guard inside avoids feedback when we dispatch on clones.
        document.addEventListener('change', (event) => {
            if (isGlobalSelectElement(event.target)) {
                syncGlobalSelectSelection(event.target);
                scheduleMobileEditorTriggerPlacement();
            }
        }, { capture: true, signal });
        // Native entry actions (移动 / 复制) build their target list from the <select>s. Restore hidden
        // options as soon as the native entry panel opens, and again right before any click inside it,
        // so the target list is complete without the user doing anything special.
        { // startNativeObservers aborts the previous lifecycle before binding.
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
                if (dialog && diagnosticLifecycle) noteNativeDialogFollowUp(dialog, target);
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
                    if (diagnosticLifecycle) noteUnresolvedRowClick(target, gesture);
                    return;
                }
                // Our capture listener runs BEFORE the host's handler: make sure the row still tells
                // the host which entry and which book it belongs to (stale attributes = silent bail).
                const attrsRepaired = repairNativeRowActionAttrs();
                if (!diagnosticLifecycle) return;
                const diagSignal = diagnosticLifecycle.signal;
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
                const deltaTimer = setTimeout(() => { try { deltaObserver.disconnect(); } catch { /* ignore */ } }, 600);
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
                const snapshotTimer = setTimeout(() => {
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
                const cancelProbe = () => {
                    clearTimeout(deltaTimer);
                    clearTimeout(snapshotTimer);
                    clearTimeout(settleTimer);
                    deltaObserver.disconnect();
                    listObserver?.disconnect();
                };
                const settleTimer = setTimeout(() => {
                    signal.removeEventListener('abort', cancelProbe);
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
                diagSignal.addEventListener('abort', cancelProbe, { once: true });
                if (typeof settleTimer?.unref === 'function') settleTimer.unref();
            }, { capture: true, signal });
            const popupWatcher = new MutationObserver(() => {
                const popup = document.getElementById('world_popup');
                if (!popup || popup.style.display === 'none') {
                    listObserver?.disconnect();
                    listObserver = null;
                    return;
                }
                restoreForNative('popup-open');
                // Snapshot while the editor is visible: by the time the report is exported the popup
                // is usually closed and every measurement would read zero.
                if (isDiagnosticSnapshotEnabled()) { ensureListObserver(); snapshotNativeEntryState('popup-open'); }
            });
            const attachPopupWatcher = () => {
                const popup = document.getElementById('world_popup');
                if (popup) popupWatcher.observe(popup, { attributes: true, attributeFilter: ['style', 'class'] });
            };
            if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attachPopupWatcher, { once: true, signal });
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
                refreshNativeDiagnosticListeners?.();
                if (!diagnosticLifecycle || listObserver) return;
                const list = document.getElementById('world_popup_entries_list');
                if (!list) return;
                listObserver = new MutationObserver(throttledSnapshot);
                listObserver.observe(list, { childList: true, subtree: true });
                diagnosticLifecycle?.signal.addEventListener('abort', () => { listObserver?.disconnect(); listObserver = null; }, { once: true });
            };
            // WHY: Reset guard and disconnect popupWatcher/listObserver when lifecycle aborts so
            // disable -> re-enable restores native entry action handling and leaks zero observers.
            signal.addEventListener('abort', () => {
                try { popupWatcher.disconnect(); } catch { /* ignore */ }
                try { listObserver?.disconnect(); } catch { /* ignore */ }
                listObserver = null;
            }, { once: true });
        }
        document.addEventListener('keydown', logKey, { capture: true, signal });
        refreshNativeDiagnosticListeners = () => {
            const enabled = isDiagnosticSnapshotEnabled();
            if (!enabled) {
                if (diagnosticLifecycle) {
                    diagnosticLifecycle.abort();
                    diagnosticLifecycle = null;
                    disposeDrawerWatcher();
                    disposeGestureTailRecorders();
                    clearDiagTraces();
                    for (const key of ['ui', 'errors', 'nativeActions', 'nativeGestures', 'nativeUnresolved', 'nativeSnapshots', 'pickerGestures', 'trace', 'highlights']) {
                        if (Array.isArray(_diag[key])) _diag[key].length = 0;
                    }
                }
                return;
            }
            if (diagnosticLifecycle || signal.aborted) return;
            diagnosticLifecycle = new AbortController();
            const diagnosticSignal = diagnosticLifecycle.signal;
            installDrawerWatcher();
            installErrorCapture({ signal: diagnosticSignal });
            // IME / search-box lifecycle: the "typing closes the search box but the keyboard stays"
            // report can only be proven with composition + blur counters.
            let composing = false;
            document.addEventListener('compositionstart', (event) => {
                composing = true;
                _diag.ime.compositionStart += 1;
                pushDiagUi('ime-start', event.target instanceof Element ? event.target : null);
            }, { capture: true, signal: diagnosticSignal });
            document.addEventListener('compositionend', (event) => {
                composing = false;
                _diag.ime.compositionEnd += 1;
                pushDiagUi('ime-end', event.target instanceof Element ? event.target : null);
            }, { capture: true, signal: diagnosticSignal });
            document.addEventListener('focusin', (event) => {
                const target = event.target;
                if (target instanceof Element && target.closest('.gr-search-input, .gr-search-box, .wbo-enhanced-search-panel')) {
                    _diag.ime.focus += 1;
                }
            }, { capture: true, signal: diagnosticSignal });
            document.addEventListener('focusout', (event) => {
                const target = event.target;
                if (!(target instanceof Element)) return;
                if (!target.closest('.gr-search-input, .gr-search-box')) return;
                _diag.ime.blur += 1;
                if (composing) _diag.ime.blurDuringComposition += 1;
                pushDiagUi('search-blur', target);
            }, { capture: true, signal: diagnosticSignal });
            globalThis.window.addEventListener?.('error', (event) => {
                const message = String(event?.message || event?.error?.message || 'error');
                _diag.errors.push(sanitizeDiagText(message));
                if (_diag.errors.length > 6) _diag.errors.shift();
            }, { signal: diagnosticSignal });
            // A rejected promise used to be invisible: `errors: []` then wrongly read as "nothing failed".
            globalThis.window.addEventListener?.('unhandledrejection', (event) => {
                const reason = event?.reason;
                const message = String(reason?.message || reason || 'unhandled-rejection');
                _diag.errors.push('promise: ' + sanitizeDiagText(message));
                if (_diag.errors.length > 6) _diag.errors.shift();
            }, { signal: diagnosticSignal });
        };
        refreshNativeDiagnosticListeners();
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
    const selectEvents = ['pointerdown', 'mousedown', 'touchend', 'keydown'];
    const prepareDropdownGesture = (event) => {
        const prepared = editorStructurePending && isEditorSelectTriggerTarget(event.target);
        if (prepared) {
            syncEditorBeforeOpen();
        }
        if (event.type === 'pointerdown') return;
        if (event.type === 'keydown') setEnhancedSearchKeyboardIntent(event.key === 'Tab');
        else setEnhancedSearchKeyboardIntent(false);
        if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
        const target = event.target;
        if (!(target instanceof Element) || !document.querySelector(ENHANCED_STYLE_SELECTOR)) return;
        if (target.closest('#world_info, #WIMultiSelector, [data-gr-select-id="world_info"]')) {
            flushPinDirtyOnClose({ beforeOpen: true });
        }
        if (isEditorSelectTriggerTarget(target)) {
            if (editorCompatibilityYield()) return;
            // The script reads the options during document capture, before native opening hooks.
            if (!prepared) syncEditorBeforeOpen();
            setSharedPopoverOpening({
                role: 'editor',
                at: Date.now(),
                previous: document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId),
            });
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
        if (clearGesture.down(event)) return;
        if (event.pointerType !== 'touch' || !isNativeMobileSelectMode()) return;
        const opener = resolveNativeGlobalOpener(event.target);
        if (!opener) return;
        const record = { downAt: Date.now(), pointerId: event.pointerId, trigger: 'native-select2',
            target: event.target.closest('.select2-selection__choice') ? 'selected-label' : 'selection',
            before: resultSample(opener.select), clickAt: null, reason: 'pressed' };
        const attempts = _diag.globalOpenAttempts ??= [];
        attempts.push(record);
        if (attempts.length > 12) attempts.shift();
        nativeGlobalPress = {
            ...opener,
            record,
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            scrollTop: opener.selection.scrollTop || 0,
            editorValue: document.getElementById('world_editor_select')?.value ?? '',
            moved: false,
        };
    };
    const onNativeGlobalMove = event => {
        clearGesture.move(event);
        if (nativeGlobalPress?.id === event.pointerId && Math.hypot(event.clientX - nativeGlobalPress.x, event.clientY - nativeGlobalPress.y) > 8) {
            nativeGlobalPress.moved = true;
            nativeGlobalPress.record.reason = 'scroll';
        }
    };
    const onNativeGlobalCancel = event => {
        clearGesture.cancel(event);
        if (nativeGlobalPress?.id !== event.pointerId) return;
        nativeGlobalPress.record.reason = 'cancelled';
        clearTimeout(nativeGlobalTapTimer);
        nativeGlobalPress = null;
    };
    const onNativeGlobalUp = event => {
        clearGesture.up(event);
        const press = nativeGlobalPress;
        if (!press || press.id !== event.pointerId) return;
        press.record.upAt = Date.now();
        if (press.moved || resolveNativeGlobalOpener(event.target)?.select !== press.select) return;
        // Give the host's real click its full turn. Recovery calls Select2's API; it never dispatches a click.
        nativeGlobalTapTimer = setTimeout(() => {
            nativeGlobalTapTimer = null;
            if (nativeGlobalPress !== press || !press.selection.isConnected
                || document.getElementById('WorldInfo')?.classList.contains('closedDrawer')) return;
            if (Math.abs((press.selection.scrollTop || 0) - press.scrollTop) > 2) {
                press.record.reason = 'scroll'; return;
            }
            if ((document.getElementById('world_editor_select')?.value ?? '') !== press.editorValue) {
                press.record.reason = 'editor-jump'; return;
            }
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
    const executeSinglePassGlobalClear = (select) => {
        const selected = Array.from(select.selectedOptions || []).filter((opt) => opt.value !== '');
        if (selected.length === 0) return false;
        for (const opt of selected) opt.selected = false;
        if (select === getPrimaryGlobalSelectEl()) {
            pendingGlobalClearChange = { select, changedAt: Date.now() };
        }
        const $ = globalThis.jQuery;
        if ($) $(select).trigger('change');
        else select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    };
    const clearGesture = createGlobalClearGesture({
        primary: getPrimaryGlobalSelectEl, selects: getGlobalSelectEls, visible: visibleGlobalResult, signal,
        trace: () => beginPickerGesture('global', 'clear'), execute: executeSinglePassGlobalClear,
    });
    const nativeGlobalEvents = [['pointerdown', onNativeGlobalDown], ['pointermove', onNativeGlobalMove],
        ['pointercancel', onNativeGlobalCancel], ['pointerup', onNativeGlobalUp], ['click', onNativeGlobalClick]];
    const bindGlobalGestures = () => {
        for (const [type, listener] of nativeGlobalEvents) document.addEventListener(type, listener, { capture: true, passive: true, signal });
        document.addEventListener('mousedown', clearGesture.mouse, { capture: true, signal });
        document.addEventListener('click', clearGesture.mouse, { capture: true, signal });
        document.addEventListener('pointerdown', rememberPress, true);
        document.addEventListener('click', recoverClick, true);
    };
    enhancedGlobalClickHandler = () => {
        clearTimeout(nativeGlobalTapTimer);
        nativeGlobalPress = null;
        clearGesture.dispose();
        pendingGlobalClearChange = null;
        for (const [type, listener] of nativeGlobalEvents) document.removeEventListener(type, listener, true);
        document.removeEventListener('mousedown', clearGesture.mouse, true);
        document.removeEventListener('click', clearGesture.mouse, true);
        document.removeEventListener('pointerdown', rememberPress, true);
        document.removeEventListener('click', recoverClick, true);
    };
    const handleEnhancedStyleRemoval = records => {
        const detachedStyle = records.some(record => record.target === document.head && record.type === 'childList'
            && [...record.removedNodes].some(node => node instanceof Element && node.matches(ENHANCED_STYLE_SELECTOR)));
        if (detachedStyle && !document.querySelector(ENHANCED_STYLE_SELECTOR)) {
            clearEnhancedPresetGroups(document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId));
            if (hasOpenEnhancedGlobalPicker()) document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId)?.remove();
            restoreGlobalPickerFromStaleDisplay(document.querySelector(ENHANCED_GLOBAL_DISPLAY));
        }
    };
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
        clearEditorMaterialCaches();
        clearDropdownMaterialCache();
        clearControlFontCache();
        _diag.themeFlips.push(`+${Math.round(performance.now() / 1000)}s ${hash}`);
    };
    recordThemeFlip();
    const hasVisibleWboThemeTarget = () => {
        const isShown = (el) => Boolean(el && !el.hidden && el.style?.display !== 'none');
        const wi = document.getElementById('WorldInfo');
        if (wi && (wi.classList?.contains('openDrawer')
            || Boolean(wi.querySelector?.('.openDrawer'))
            || (!wi.classList?.contains('closedDrawer') && isShown(wi)))) {
            return true;
        }
        const candidates = document.querySelectorAll?.(
            '.wbo-modal-overlay:not([hidden]), .wbo-tok-overlay:not([hidden]), .wbo-floating-overlay:not([hidden]), '
            + '.select2-container--open, .select2-dropdown[data-wbo-instance-role], #wbo-mobile-editor-overlay:not([hidden]), '
            + '[data-wbo-editor-picker]:not([hidden]), [data-wbo-popover-role]:not([hidden]), .wbo-foreign-dd-bar',
        ) || [];
        for (const el of candidates) {
            if (isShown(el)) return true;
        }
        return false;
    };
    const runThemeSync = () => {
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
        scheduleSurfaceRefresh();
    };
    let themeObsFrame = null;
    _themeDirty = false;
    _flushThemeSync = () => {
        if (!_themeDirty || !_observersActive || document.hidden) return;
        _themeDirty = false;
        runThemeSync();
    };
    const worldInfoDrawer = document.getElementById('WorldInfo');
    const rawThemeObs = createSharedThemeObserver(records => {
        handleEnhancedStyleRemoval(records);
        // WHY: Skip synchronous getComputedStyle & DOM sweeps while hidden (iOS/TauriTavern app
        // background/resume fires safe-area/style mutations that can stall WKWebView resume).
        if (!_observersActive || document.hidden || themeObsFrame !== null) return;
        themeObsFrame = requestAnimationFrame(() => {
            themeObsFrame = null;
            if (!_observersActive || document.hidden) return;
            if (!hasVisibleWboThemeTarget()) {
                _themeDirty = true;
                return;
            }
            _themeDirty = false;
            runThemeSync();
        });
    });
    enhancedHostThemeObserver = {
        observe: (...args) => rawThemeObs.observe(...args),
        disconnect: () => {
            if (themeObsFrame !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(themeObsFrame);
                themeObsFrame = null;
            }
            _themeDirty = false;
            _flushThemeSync = null;
            cancelPendingSurfaceRefresh();
            rawThemeObs.disconnect();
        },
    };
    for (const element of [document.documentElement, document.body]) {
        if (element) enhancedHostThemeObserver.observe(element, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    // A theme can be applied by replacing or editing a <style> block instead of touching :root.
    enhancedHostThemeObserver.observe(document.head, { childList: true, subtree: true, characterData: true });

    let globalPending = false;
    let drawerClosedResyncDirty = false;
    const isWorldInfoDrawerClosed = () => {
        const drawer = document.getElementById('WorldInfo');
        return Boolean(drawer && (drawer.classList.contains('closedDrawer') || drawer.hidden));
    };
    const scheduleResync = (editorOnly = false) => {
        if (_isApplying) return;
        if (!editorOnly) globalPending = true;
        invalidatePrimaryGlobalChange();
        resetGlobalSelectSignatures();
        _lastEditorSignature = null;
        if (isWorldInfoDrawerClosed()) {
            drawerClosedResyncDirty = true;
            return;
        }
        clearTimeout(_resyncTimer);
        _resyncTimer = setTimeout(() => {
            _resyncTimer = null;
            globalPending = false;
            if (_isApplying) return;
            if (isWorldInfoDrawerClosed()) {
                drawerClosedResyncDirty = true;
                return;
            }
            onUpstreamWorldListChanged?.();
        }, 180);
    };
    let observedEditor = null;
    const disconnectDrawerSelectObservers = () => {
        _globalSelectObserver?.disconnect();
        _globalSelectObserver = null;
        _globalPromptObserver?.disconnect();
        _globalPromptObserver = null;
        _editorSelectObserver?.disconnect();
        setEditorSelectObserver(null);
        cancelPendingEditorResync?.();
        cancelPendingEditorResync = null;
        if (_editorNativeOpenHandler && observedEditor) {
            observedEditor.removeEventListener('mousedown', _editorNativeOpenHandler);
            observedEditor.removeEventListener('focus', _editorNativeOpenHandler);
        }
        _editorNativeOpenHandler = null;
        observedEditor = null;
    };
    const mountDrawerSelectObservers = active => {
        disconnectDrawerSelectObservers();
    const globalEls = getGlobalSelectEls().filter(el => active || !el.closest?.('#WorldInfo'));
    if (globalEls.length) {
        _globalSelectObserver = new MutationObserver(() => scheduleResync());
        // Observe direct childList ONLY (zero subtree cost)
        for (const globalEl of globalEls) {
            _globalSelectObserver.observe(globalEl, { childList: true, subtree: false });
        }
        const promptObserveTargets = new Map();
        for (const el of globalEls) {
            const scope = el.closest('#WIMultiSelector') || el.parentElement;
            if (scope) promptObserveTargets.set(scope, true);
            if (scope?.id === 'WIMultiSelector' && scope.parentElement && !promptObserveTargets.has(scope.parentElement)) {
                promptObserveTargets.set(scope.parentElement, false);
            }
        }
        if (promptObserveTargets.size) {
            _globalPromptObserver = new MutationObserver(syncEnhancedGlobalPrompt);
            for (const [target, subtree] of promptObserveTargets) {
                _globalPromptObserver.observe(
                    target,
                    subtree
                        ? { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] }
                        : { childList: true, subtree: false },
                );
            }
            syncEnhancedGlobalPrompt();
        }
    }

    const editorEl = active ? document.getElementById('world_editor_select') : null;
    observedEditor = editorEl;
    if (editorEl) {
        let boundDisplay = reconcileEditorEntrypoint(editorEl);
        let reconcileRaf = null;
        let pendingEditorChildList = false;
        cancelPendingEditorResync = () => {
            if (reconcileRaf !== null) globalThis.cancelAnimationFrame?.(reconcileRaf);
            reconcileRaf = null;
            pendingEditorChildList = false;
            // WHY: A simultaneous world_info mutation still owns the shared debounce.
            if (!globalPending) {
                clearTimeout(_resyncTimer);
                _resyncTimer = null;
            }
        };
        const flushReconcile = () => {
            reconcileRaf = null;
            const needResync = pendingEditorChildList;
            pendingEditorChildList = false;
            if (!editorEl.isConnected) return;
            const boundNow = reconcileEditorEntrypoint(editorEl);
            if (boundNow !== boundDisplay) {
                boundDisplay = boundNow;
                _lastEditorSignature = null;
                scheduleResync(true);
                return;
            }
            if (needResync) scheduleResync(true);
        };
        setEditorSelectObserver(new MutationObserver((records) => {
            let moved = false;
            for (const record of records) {
                const { target, addedNodes, removedNodes, type } = record;
                if (target instanceof Element && target.closest?.('#world_popup_entries_list')) continue;
                if (target === editorEl) {
                    moved = true;
                    if (type === 'childList') pendingEditorChildList = true;
                    continue;
                }
                for (const node of [...addedNodes, ...removedNodes]) {
                    if (node.nodeType === Node.ELEMENT_NODE
                        && (node === editorEl || node.contains(editorEl) || node.matches('.select2-container, [data-nf-type]'))) {
                        moved = true;
                        break;
                    }
                }
            }
            if (!moved) return;
            if (typeof globalThis.requestAnimationFrame === 'function') {
                if (reconcileRaf === null) reconcileRaf = globalThis.requestAnimationFrame(flushReconcile);
            } else {
                flushReconcile();
            }
        }));
        _editorSelectObserver.observe(editorEl, { childList: true, attributes: true, attributeFilter: ['class'] });
        const editorHost = editorEl.parentElement;
        if (editorHost) _editorSelectObserver.observe(editorHost, { childList: true, subtree: false });

        // Native mobile `<select>` fallback: skip completely when signature is already clean
        // so tapping the native iOS `<select>` triggers 0ms of plugin work before the system menu opens!
        _editorNativeOpenHandler = () => {
            flushPinDirtyOnClose({ beforeOpen: true });
            if (editorStructurePending) return syncEditorBeforeOpen();
            if (_lastEditorSignature !== null) return;
            if (isNativeMobileSelectMode()) {
                syncEditorBeforeOpen();
            }
        };
        editorEl.addEventListener('mousedown', _editorNativeOpenHandler);
        editorEl.addEventListener('focus', _editorNativeOpenHandler);
    }

    };

    // Desktop Select2:
    // 1. On `select2:opening` (window level), assert our `<optgroup>`s right before render.
    // 2. On `select2:open`, attach collapsible group headers + in-dropdown group filter bar.
    // 3. On `select2:close`, clean up temporary dropdown listeners/bar immediately.
    const $ = globalThis.jQuery;
    if ($) {
        _editorSelect2OpeningHandler = (ev) => {
            if (ev?.target?.id === 'world_editor_select') {
                if (editorCompatibilityYield(_latestSettings, ev.target)) return;
                if (isNativeMobileSelectMode() && _mobileEditorTrigger?.isConnected) {
                    ev.preventDefault?.();
                    return;
                }
                reconcileEditorEntrypoint(ev.target);
                closeForeignWorldFilterPanel();
                closeAllOpenWorldDropdowns({ except: 'editor' });
                syncEditorBeforeOpen();
            } else if (isGlobalSelectElement(ev?.target)) {
                closeForeignWorldFilterPanel();
                if (clearGesture.blockOpening(ev.target)) {
                    ev.preventDefault?.();
                    return;
                }
                resetGlobalOptionTemplateQuota();
                if (isExternalDropdownGroupMode(_latestSettings)) {
                    setActiveGlobalPillId(resolveExternalGroupId('global', _latestClassification, _latestSettings));
                }
                if (ev.target === getPrimaryGlobalSelectEl()) flushPrimarySettle(primarySession);
                flushDeferredGlobalFilter();
                closeAllOpenWorldDropdowns({ except: 'global' });
                flushPinDirtyOnClose({ beforeOpen: true });
                if (ev.target === getPrimaryGlobalSelectEl()) fastEmptySelection(ev.target, $);
            }
        };
        _editorSelect2OpenHandler = (ev) => {
            if (ev?.target?.id === 'world_editor_select') {
                if (editorCompatibilityYield(_latestSettings, ev.target)) return;
                const editorSelect = ev.target;
                requestAnimationFrame(() => {
                    if (signal.aborted) return;
                    flushDeferredThemeSyncIfDirty();
                    enhanceOpenEditorDropdown();
                    recordDropdownSnapshot(editorSelect, 'open');
                    if (isDiagnosticSnapshotEnabled()) {
                        const timer = setTimeout(() => { if (!signal.aborted) captureSnapshotForSelect(editorSelect); }, 120);
                        signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
                    }
                });
            } else if (isGlobalSelectElement(ev?.target)) {
                const globalSelect = ev.target;
                const primary = globalSelect.id === 'world_info' && globalSelect === getPrimaryGlobalSelectEl();
                if (primary) {
                    resetPrimarySession();
                    const initial = selectedGlobalOptions(globalSelect);
                    const instance = $(globalSelect).data('select2');
                    primarySession = { select: globalSelect, instance, initial, selected: initial, closed: false, changedAt: null };
                }
                const session = primarySession;
                requestAnimationFrame(() => {
                    if (signal.aborted || (primary && (session !== primarySession || session.closed))) return;
                    // Lazy decoration: a third-party clone may appear long after boot. Filter and
                    // patch it on first open, then attach the same group heads/filter bar as the
                    // host-owned #world_info.
                    if (_latestClassification && _latestSettings) {
                        const isPrimaryGlobal = globalSelect === getPrimaryGlobalSelectEl();
                        if (!isPrimaryGlobal || !_lastGlobalSignatures.has(globalSelect) || globalSelect.dataset.wboS2Ready !== '1') {
                            applyGlobalWorldSelectFilterToSelect(globalSelect, _latestClassification, _latestSettings);
                        }
                    }
                    flushDeferredThemeSyncIfDirty();
                    enhanceOpenGlobalDropdown(globalSelect);
                    recordDropdownSnapshot(globalSelect, 'open');
                    if (isDiagnosticSnapshotEnabled()) {
                        const timer = setTimeout(() => { if (!signal.aborted) captureSnapshotForSelect(globalSelect); }, 120);
                        signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
                    }
                });
            }
        };
        // R11: Select2 hides the dropdown before `select2:close`, so read the last visible
        // frame here (select2:closing) while the rects are still real.
        _editorSelect2ClosingHandler = (ev) => {
            if (!isDiagnosticSnapshotEnabled()) return;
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
                flushPinDirtyOnClose();
            } else if (isGlobalSelectElement(ev?.target)) {
                recordDropdownSnapshot(ev.target, 'close');
                cleanupOpenGlobalDropdown(ev.target);
                if (ev.target === getPrimaryGlobalSelectEl()) closePrimarySession(ev.target);
                flushPinDirtyOnClose();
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
        if (foreignWorldFilterTarget(t)) {
            closeAllOpenWorldDropdowns();
            _drawerOpeningGesture.begin(true);
            return;
        }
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
            setSharedPopoverOpening({
                role: inSortTrigger ? 'sort' : inGlobalTrigger ? 'global' : inEditorTrigger ? 'editor' : isPreset ? 'preset' : 'other',
                at: Date.now(),
                previous: document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId),
            });
        }
        const inWorldEnhanced = Boolean(
            enhancedContainer instanceof HTMLElement && detectEnhancedPopoverRole(enhancedContainer) !== null,
        );
        const s2Drop = t.closest('.select2-dropdown');
        const inSortS2Drop = Boolean(s2Drop?.querySelector('#select2-world_info_sort_order-results'));
        const inWorldS2Drop = Boolean(s2Drop && !inSortS2Drop);
        if (inGlobalTrigger || (inEditorTrigger && !editorCompatibilityYield()) || t.closest('.wbo-ext-group-trigger')) closeForeignWorldFilterPanel();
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
            t.closest('#WIMultiSelector .select2-container, #wbo-mobile-picker-overlay, .wbo-mp-backdrop, .wbo-mp-popover, .wbo-ext-group-trigger, .wbo-ext-group-popover') ||
            inWorldS2Drop ||
            inWorldEnhanced,
        );
        // A host sort menu can disappear on mousedown, before the resulting click reaches the drawer guard.
        _drawerOpeningGesture.begin(inWorldSelect || inSortTrigger || inSortS2Drop || enhancedContainer?.dataset.wboSourceRole === 'sort');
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
            t.closest?.('#wbo-mobile-picker-overlay, .wbo-mp-backdrop, .wbo-mp-popover, .wbo-ext-group-trigger, .wbo-ext-group-popover'),
        );
        // A host can replace the clicked trigger before bubbling; its original path is still authoritative.
        const inWorldTriggerPath = (ev.composedPath?.() || [t]).some((node) => node instanceof Element && node.matches(
            '#world_info, #WIMultiSelector, #world_editor_select, #wbo-mobile-editor-trigger, .wbo-ext-group-trigger, '
            + '.gr-select2-display[data-gr-select-id="world_info"], .gr-select2-display[data-gr-select-id="world_editor_select"]',
        ));
        const isRecentOrphanClick = _drawerOpeningGesture.protects(ev);
        if (foreignWorldFilterTarget(t) || inDropdownOverlay || inWorldTriggerPath || isRecentOrphanClick || consumePickerDismissClick(ev)) {
            ev.stopPropagation();
        }
    };
    _docDrawerGuardCaptureClick = (ev) => {
        // WHY: slow synchronous opening can exhaust a timer before its own click reaches body (R29).
        const orphan = ev.target === document.body || ev.target === document.documentElement || !ev.target?.isConnected;
        const protect = _drawerOpeningGesture.capture(ev, orphan);
        if (protect && ev.target === document.documentElement) ev.stopPropagation();
    };
    const bindDrawerGuards = () => {
        document.addEventListener('pointerdown', _docDrawerGuardMouseDown, true);
        document.addEventListener('mousedown', _docDrawerGuardMouseDown, true);
        document.addEventListener('pointercancel', _drawerOpeningGesture.reset, true);
        document.addEventListener('click', _docDrawerGuardCaptureClick, true);
        document.body.addEventListener('click', _docDrawerGuardClick);
    };
    const unbindDrawerGuards = () => {
        document.removeEventListener('pointerdown', _docDrawerGuardMouseDown, true);
        document.removeEventListener('mousedown', _docDrawerGuardMouseDown, true);
        document.removeEventListener('pointercancel', _drawerOpeningGesture.reset, true);
        document.removeEventListener('click', _docDrawerGuardCaptureClick, true);
        document.body.removeEventListener('click', _docDrawerGuardClick);
        _drawerOpeningGesture.reset();
    };
    let priorDrawerActive = null;
    const onDrawerActive = active => {
        if (signal.aborted) return;
        unbindDrawerGuards();
        enhancedGlobalClickHandler?.();
        mountDrawerSelectObservers(active);
        if (active) {
            bindGlobalGestures();
            bindDrawerGuards();
            invalidatePrimaryGlobalChange();
            resetGlobalSelectSignatures();
            _lastEditorSignature = null;
            const needsRefresh = priorDrawerActive === false || drawerClosedResyncDirty;
            drawerClosedResyncDirty = false;
            if (needsRefresh) {
                flushDeferredThemeSyncIfDirty();
                scheduleMobileEditorTriggerPlacement();
                scheduleResync();
            }
        } else {
            clearTimeout(enhancedGlobalRecoveryTimer);
            enhancedGlobalRecoveryTimer = null;
            clearTimeout(_resyncTimer);
            _resyncTimer = null;
            drawerClosedResyncDirty = true;
            _mobileEditorAnchorObserver?.disconnect();
            _mobileEditorAnchorObserver = null;
            if (_mobileEditorPlaceRaf) { globalThis.cancelAnimationFrame?.(_mobileEditorPlaceRaf); clearTimeout(_mobileEditorPlaceRaf); _mobileEditorPlaceRaf = 0; }
            if (priorDrawerActive === true) closeAllOpenWorldDropdowns();
        }
        priorDrawerActive = active;
    };
    let seenDrawer = Boolean(worldInfoDrawer);
    const unsubscribeDrawer = onWorldInfoDrawerActiveChange(active => {
        seenDrawer ||= Boolean(document.getElementById('WorldInfo'));
        onDrawerActive(active || !seenDrawer);
    });
    signal.addEventListener('abort', () => {
        unsubscribeDrawer();
        unbindDrawerGuards();
        disconnectDrawerSelectObservers();
    }, { once: true });

    // Lightweight popup observer: inspects only newly added top-level dialog/popup/custom-dropdown nodes
    _charPopupObserver = new MutationObserver((mutations) => {
        syncForeignBookJumpDocks(mutations);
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
export function stopNativeObservers({ nativeOnly = false } = {}) {
    resetPrimarySession();
    // ① 一次性作废本生命周期的所有 document / window 监听（AGENTS §21）。
    //    放在第一行：后面的清理即使抛错，监听也已经摘掉了。
    try { diagnosticLifecycle?.abort(); } catch { /* ignore */ }
    diagnosticLifecycle = null;
    refreshNativeDiagnosticListeners = null;
    try { _lifecycle?.abort(); } catch { /* ignore */ }
    _lifecycle = null;
    cancelPendingSurfaceRefresh();
    for (const dispose of [..._activeGlobalSyncDisposers]) {
        try { dispose(); } catch { /* ignore */ }
    }
    _activeGlobalSyncDisposers.clear();
    // ② 诊断用的抽屉观察器（`drawer._wboDrawerWatcher`）与手势尾端监听统一摘除。
    try { disposeDrawerWatcher(); } catch { /* ignore */ }
    try { disposeGestureTailRecorders(); } catch { /* ignore */ }
    if (typeof document !== 'undefined') {
        document.querySelectorAll(ENHANCED_POPOVER_SELECTORS.containerSelector).forEach((el) => {
            try { el._wboDisposeGlobalSync?.(); } catch { /* ignore */ }
            delete el._wboDisposeGlobalSync;
            delete el._wboGlobalSyncBound;
            delete el._wboGlobalSyncObserver;
            try { el._wboFilterBarDispose?.(); } catch { /* ignore */ }
            delete el._wboFilterBarDispose;
            try { el._wboPresetFilterBarDispose?.(); } catch { /* ignore */ }
            delete el._wboPresetFilterBarDispose;
            try { el._wboRemoveSearchPanel?.(); } catch { /* ignore */ }
        });
    }
    for (const timer of _extrasWaitTimers) clearTimeout(timer);
    _extrasWaitTimers.clear();
    for (const cleanup of [..._extrasCleanups.values()]) cleanup();
    stopGlobalPromptSync();
    invalidatePinTask();
    lastEditingOption = null;
    pendingEditorTitle = false;
    _pinDirtyOnClose = false;
    removePluginSelectIsolation?.();
    removePluginSelectIsolation = null;
    if (typeof document !== 'undefined') clearEnhancedPresetGroups(document.getElementById(ENHANCED_POPOVER_SELECTORS.globalContainerId));
    enhancedHostThemeObserver?.disconnect();
    enhancedHostThemeObserver = null;
    clearTimeout(enhancedGlobalRecoveryTimer);
    enhancedGlobalRecoveryTimer = null;
    enhancedGlobalClickHandler?.();
    enhancedGlobalClickHandler = null;
    setSharedPopoverOpening(null);
    setObserversActive(false);
    cleanupOpenEditorDropdown();
    cleanupOpenGlobalDropdown();
    if (!nativeOnly) {
        for (const closer of [..._openCustomPickerClosers]) {
            try { closer(); } catch { /* ignore */ }
        }
        _openCustomPickerClosers.clear();
    } else {
        _closeMobileEditorPicker?.();
        for (const select of document.querySelectorAll('select[data-wbo-grouped-control]')) {
            if (!isInternalWboPicker(select)) groupedSelectControls.get(select)?.closePopover?.();
        }
    }
    cancelPendingEditorResync?.();
    cancelPendingEditorResync = null;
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
        setEditorSelectObserver(null);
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
    setPendingClearedEditingWorld(false);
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
        document.removeEventListener('pointercancel', _drawerOpeningGesture.reset, true);
        _docDrawerGuardMouseDown = null;
    }
    if (_docDrawerGuardClick) {
        document.body.removeEventListener('click', _docDrawerGuardClick);
        _docDrawerGuardClick = null;
    }
    if (_docDrawerGuardCaptureClick) {
        document.removeEventListener('click', _docDrawerGuardCaptureClick, true);
        _docDrawerGuardCaptureClick = null;
    }
    _drawerOpeningGesture.reset();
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
export function teardownNativeFilters({ nativeOnly = false } = {}) {
    if (nativeOnly) nativeEnhancementAllowed = false;
    if (!nativeOnly) clearPickerGhostClickGuards();
    const cloneOptions = [..._duplicateGlobalDetached.entries()];
    document.documentElement?.removeAttribute('data-wbo-native-enhance');
    editorStructurePending = false;
    clearTimeout(_deferredGlobalTimer);
    _deferredGlobalTimer = null;
    stopNativeObservers({ nativeOnly });
    // WHY: startNativeObservers also stops observers after the initial filters have mounted.
    teardownExternalGroupFilters();
    teardownForeignGrouping();
    if (!nativeOnly) disposeAllDropdownSurfaces();
    clearDropdownMaterialCache();
    clearControlFontCache();
    clearEditorMaterialCaches();
    setDiagnosticSnapshotEnabled(false);
    document.querySelectorAll('.wbo-inactive-editor-select2, .wbo-editor-select2-backed, .wbo-editor-font-follow, .wbo-ext-editor-display, .wbo-editor-wide-anchor')
        .forEach((element) => element.classList.remove('wbo-inactive-editor-select2', 'wbo-editor-select2-backed', 'wbo-editor-font-follow', 'wbo-ext-editor-display', 'wbo-editor-wide-anchor'));
    document.querySelectorAll('[data-wbo-enhanced-style]').forEach((element) => {
        for (const key of SCRIPT_THEME_PROPERTIES) element.style.removeProperty(`--wbo-script-${key}`);
        element.removeAttribute('data-wbo-enhanced-style');
    });
    document.querySelectorAll('[data-wbo-enhanced-host-theme]').forEach((element) => {
        element.removeAttribute('data-wbo-enhanced-host-theme');
        element.removeAttribute('data-wbo-enhanced-host-tone');
        element.style.removeProperty('--wbo-enhanced-fg');
    });
    document.querySelectorAll(ENHANCED_POPOVER_SELECTORS.containerSelector).forEach(restoreBorrowedPopover);
    document.querySelectorAll('[data-wbo-grouped-control]').forEach((select) => {
        if (!nativeOnly || !isInternalWboPicker(select)) detachGroupedSelectControl(select);
    });
    setEditingWorldValue(null);
    setPendingClearedEditingWorld(false);
    resetGlobalSelectSignatures();
    _lastEditorSignature = null;
    setIsApplying(true);
    try {
        const $ = globalThis.jQuery;
        const ownedSelects = [
            [document.getElementById('world_info'), _globalDetachedMap],
            [document.getElementById('world_editor_select'), _editorDetachedMap],
            ...cloneOptions.map(([select, state]) => [select, state.map]),
        ];
        for (const [sel, detachedMap] of ownedSelects) {
            if (!sel?.isConnected) continue;
            delete sel.dataset.wboS2Ready;
            const $sel = $ ? $(sel) : null;
            if ($sel?.data?.('select2')?.isOpen?.()) $sel.select2('close');
            restoreSelect2Options($sel);
            restoreOwnedNativeOptions(sel, detachedMap);
            if ($sel?.data?.('select2')) $sel.trigger('change.select2');
        }
        nativeOptionLayouts.clear();
        _globalDetachedMap.clear(); _editorDetachedMap.clear();
        _globalDetachedIndex.clear(); _editorDetachedIndex.clear();
        if ($) document.querySelectorAll('select').forEach((select) => {
            if (!nativeOnly || !isInternalWboPicker(select)) restoreSelect2Options($(select));
        });
        document.querySelectorAll('[data-wbo-bubble-guarded]').forEach(el => { if (!nativeOnly || !isInternalWboPicker(el)) unbindDrawerSafeBubbleGuard(el); });
        document.querySelectorAll('.wbo-charpopup-bar').forEach((el) => el.remove());
        syncMobileEditorTrigger(document.getElementById('world_editor_select'), false);
    } finally {
        if (_diag.pickerGestures) _diag.pickerGestures = [];
        clearDiagTraces();
        if (!nativeOnly) {
            setLatestClassification(null);
            setLatestSettings(null);
            nativeEnhancementAllowed = true;
        }
        setIsApplying(false);
        // Opening a picker can lazily install the viewport cache listeners.
        disposePhoneLike();
    }
}

bindNativeHostEnhancement({
    enabled: nativeEnhancementEnabled,
    open: openWorldInNativeEditor,
    setGlobal: setGlobalWorldActive,
    setBatch: setGlobalWorldsBatch,
});

bindNativeFilterActions({
    PLUGIN_VERSION,
    bindSelect2PinHandlers,
    enhanceCustomDropdownPopover,
    ensureEditorOptionAttached,
    flushPinDirtyOnClose,
    isEnhancedScriptActive,
    notePickerOpenFocus,
    releaseGlobalSearchFocusOnce,
    releaseSearchFocusOnOpen,
    rememberDropdownPill,
    setCurrentlyEditingWorld,
    syncEditorBeforeOpen,
    syncSplitGlobalSearch,
    toggleWorldPinFromNative,
});

export {
    cancelPendingSurfaceRefresh,
    ACTIVE_GLOBAL_SECTION_ID,
    EDITOR_GLOBALS_GROUP_ID,
    ENHANCED_POPOVER_SELECTORS,
    ENHANCED_STYLE_SELECTOR,
    MOBILE_PICKER_OVERLAY_ID,
    MOBILE_TRIGGER_ID,
    NATIVE_ACTION_HINT,
    NATIVE_ACTION_TEXT,
    NATIVE_WB_AREA_SELECTOR,
    SCRIPT_THEME_PROPERTIES,
    SEARCH_MATCHES_GROUP_ID,
    SPECIAL_GROUPS,
    _activeGlobalPillId,
    _activeGlobalSyncDisposers,
    _closeMobileEditorPicker,
    _currentlyEditingWorld,
    _diag,
    _dropdownMemory,
    _dropdownOpenLog,
    _editorDetachedMap,
    _editorSelectObserver,
    _enhancedSearchKeyboardIntent,
    _foldUserKeys,
    _globalDetachedMap,
    _isApplying,
    _latestClassification,
    _latestSettings,
    _observersActive,
    _openCustomPickerClosers,
    _openDropdownCleanup,
    _openDropdownResultsObserver,
    _openGlobalDropdownCleanups,
    _pendingSearchTimers,
    _releaseNativeSearchLock,
    _sessionGlobalPillId,
    applyDesktopResultsFit,
    applyPickerListCap,
    attachGroupedSelectControl,
    bareTopTier,
    bindDrawerSafeBubbleGuard,
    bindDropdownPillsExpansion,
    bindSelect2PinHandlers,
    buildPopupGroupedSections,
    canVirtualizeGroupedSelect,
    captureMobilePickerSnapshot,
    captureOpenVisualSnapshot,
    cleanupOpenGlobalDropdown,
    cleanupStaleEnhancedArtifacts,
    clearEnhancedPresetGroups,
    clearPendingSearchTimers,
    closeAllOpenWorldDropdowns,
    closeGroupedSelectControl,
    collectRowGeometry,
    consumeRecentDismissedTap,
    createDropdownFilterBar,
    createHostWorldbookSurfaceReference,
    currentChatCharName,
    customSelect2Matcher,
    describeDiagTarget,
    desktopGeometrySafe,
    detachGroupedSelectControl,
    detectEnhancedPopoverRole,
    detectEnhancedScriptSignals,
    detectMobilePickerThemeClass,
    diagNow,
    editorSelect2Matcher,
    editingWorldForRender,
    elChainText,
    elTagClass,
    enhanceCustomDropdownPopover,
    enhancePresetDropdownGroups,
    ensureDropdownBar,
    ensureDropdownInstanceId,
    ensureSelect2RowsHavePinBtn,
    escHtml,
    findMetaByAnyName,
    findScrollableListEl,
    fitBookLabels,
    flushPinDirtyOnClose,
    getCurrentCharacterAvatar,
    getCurrentEditorWorldName,
    getDetachedWorldNames,
    getEnhancedOptionNodes,
    getEnhancedPopoverOptionText,
    getGlobalSelectEls,
    getHostContext,
    getLiveWorldIndexMap,
    getOutsideDropdownPalette,
    getPowerUserSettings,
    getPrimaryGlobalSelectEl,
    hasCompatibleDropdownScript,
    hashDiagLabel,
    installListScrollAffordance,
    invalidateScriptTreesCache,
    isDropdownGroupCollapsed,
    isExternalDropdownGroupMode,
    isGlobalSelectElement,
    isNativeMobileSelectMode,
    isPointInsideElementRect,
    isTabletViewport,
    isTauriTavern,
    keepLeadingBareSectionVisible,
    manualFoldSet,
    markPickerDismissTap,
    matchKnownWorldName,
    matchesGlobalDropdownGroup,
    measureRowGeometry,
    mirrorNativeSelectAppearance,
    mountDesktopBindingTheme,
    mountEnhancedDropdownBar,
    mountedGlobalsForRender,
    nextDropdownHostSeq,
    nextGlobalSelectInstanceId,
    noteDropdownLimitStats,
    notePickerOpenFocus,
    orderSectionsForExternalDropdown,
    patchExistingSelect2InPlace,
    readDropdownGroupFold,
    readEditorEntrypoints,
    recordDesktopDropdownDiagnostics,
    recordDropdownSnapshot,
    releaseGlobalSearchFocusOnce,
    releaseSearchFocusOnOpen,
    rememberDropdownPill,
    rememberEditorListAnchor,
    renderSelect2OptionResult,
    resolveEnhancedRowMeta,
    resolveExternalGroupId,
    restoreEditorListPosition,
    restoreSelect2Options,
    scheduleOpenSnapshot,
    setActiveGlobalPillId,
    setCloseMobileEditorPicker,
    setDropdownGroupCollapsed,
    setIsApplying,
    setOpenDropdownCleanup,
    setOpenDropdownResultsObserver,
    setPendingClearedEditingWorld,
    setReleaseNativeSearchLock,
    setSessionGlobalPillId,
    storeDropdownBarCheck,
    syncEditorBeforeOpen,
    syncExternalGroupFilters,
    syncEnhancedHostTheme,
    syncEnhancedPinButton,
    syncEnhancedWorldOptionTitle,
    syncMobileEditorCharacterRows,
    syncMobileEditorTriggerLabel,
    syncPickerFontFollow,
    syncSelectOptionsWithLiveWorldNames,
    syncSplitGlobalSearch,
    syncWorldbookPickerFont,
    themeIdentity,
    themeLabel,
    teardownExternalGroupFilters,
    toggleDropdownGroupCollapsed,
    unbindDrawerSafeBubbleGuard,
    updateDropdownInstance,
};
