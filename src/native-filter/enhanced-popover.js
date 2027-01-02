import { createSharedThemeObserver } from '../core/theme-observer.js';
import { ACTIVE_GLOBALS_LABEL, GLOBALS_LABEL, bookGroupLabel, groupLabel } from '../worldbook-labels.js';
import { cancelPendingSurfaceRefresh } from './enhanced-theme.js';
/**
 * Third-party enhanced dropdown popover adapter (borrowed container grouping,
 * search preservation, synthetic global/favorites blocks, pin delegation, and theme sync).
 *
 * Extracted from src/native-filter.js with behavior preserved.
 */
import {
    SPECIAL_GROUPS,
    compareZhCn,
    getEffectiveHiddenGroupIds,
    shouldRevealAllExcludedGroups,
    orderSectionsForExternalDropdown,
} from '../core.js';
import { isInternalPluginWorldbook } from '../core/entry-favorites.js';
import {
    getActiveGlobalWorldSet,
    getCurrentCharacterAvatar,
    getHostContext,
} from '../host.js';
import { matchesScriptPin, readScriptPinKeys } from '../enhanced-script-pins.js';
import { enforceShellGroupOrder } from './dropdown-order.js';
import { installDrawerOpenGuard } from './drawer-open-guard.js';
import {
    pushDiagTrace,
    snapshotDiagStage,
} from '../core/diag-proxy.js';
import { isDiagnosticSnapshotEnabled } from './dropdown-bar.js';
import {
    ensureDropdownSurface,
    paintDropdownToolbarSurface,
} from './bar-mount.js';
import { syncFoldControl } from './fold-control.js';
import {
    _activeEnhancedObservers,
    _activePopoverRestoreTimers,
    _containerObserverMap,
    _hostObserverMap,
    _observedHosts,
    ensureEnhancedContainerObserver,
    handleEnhancedContainerMutations,
    listenOnBorrowed,
    markIfPersistentPopover,
    rememberBorrowedLayout,
    registerBorrowedNode,
    restoreBorrowedPopover,
    hideBorrowedDisplay,
    restoreBorrowedDisplay,
    pruneBorrowedNodes,
    scheduleEnhancedRaf,
} from './enhanced-observer-utils.js';
import {
    EDITOR_GLOBALS_GROUP_ID,
    _dropdownMemory,
    bareTopTier,
    isDropdownGroupCollapsed,
    setDropdownGroupCollapsed,
} from './fold-state.js';
import {
    ENHANCED_POPOVER_SELECTORS,
    ENHANCED_STYLE_SELECTOR,
    _currentlyEditingWorld,
    _diag,
    _enhancedSearchKeyboardIntent,
    _latestClassification,
    _latestSettings,
    _observersActive,
    _activeGlobalSyncDisposers,
    bindDrawerSafeBubbleGuard,
    closeAllOpenWorldDropdowns,
    currentChatCharName,
    detectEnhancedPopoverRole,
    escHtml,
    findMetaByAnyName,
    getEnhancedOptionNodes,
    getEnhancedPopoverOptionText,
    getGlobalSelectEls,
    matchKnownWorldName,
    rememberDropdownPill,
    resolveEnhancedRowMeta,
    syncEnhancedPinButton,
    syncEnhancedWorldOptionTitle,
    toggleWorldPinFromNative,
    unbindDrawerSafeBubbleGuard,
} from './runtime-state.js';
import { dropdownTitleMeta } from './runtime-state.js';
import {
    clearEnhancedPresetGroups,
    createDropdownFilterBar,
    enhancePresetDropdownGroups,
    findScrollableListEl,
    mountEnhancedDropdownBar,
    rememberEditorListAnchor,
    restoreEditorListPosition,
} from './dropdown-bar.js';
import { syncEnhancedHostTheme, syncPickerFontFollow } from './enhanced-theme.js';

export function enhanceCustomDropdownPopover(containerEl) {
    _diag.lastRenderPath = 'enhanced-script';
    if (!containerEl || !containerEl.isConnected) return;
    if (containerEl.dataset.wboEnhancing === '1') return;
    pruneBorrowedNodes(containerEl);
    registerBorrowedNode(containerEl, containerEl);

    markIfPersistentPopover(containerEl);
    ensureEnhancedContainerObserver(containerEl);
    containerEl.dataset.wboEnhancing = '1';
    let observedHost = null;
    try {
    const detectedRole = detectEnhancedPopoverRole(containerEl);
    if (detectedRole === 'editor' && _latestSettings?.cfmCompatMode === true
        && document.getElementById('world_editor_select')?.closest('#world_popup')?.querySelector('[data-nf-type="worldinfo"].menu_button')) {
        restoreBorrowedPopover(containerEl);
        return;
    }
    syncEnhancedHostTheme(containerEl, Boolean(detectedRole));
    containerEl._wboReleaseResultsSurface?.refresh();
    containerEl.querySelectorAll('.wbo-enhanced-sticky').forEach(toolbar => paintDropdownToolbarSurface(containerEl, toolbar));
    if (detectedRole) document.querySelectorAll('.gr-select2-display[data-gr-select-id="world_info"], .gr-select2-display[data-gr-select-id="world_editor_select"]')
        .forEach((element) => syncEnhancedHostTheme(element));
    if (!detectedRole) {
        try { containerEl._wboDisposeGlobalSync?.(); } catch { /* ignore */ }
        try { containerEl._wboFilterBarDispose?.(); } catch { /* ignore */ }
        delete containerEl._wboFilterBarDispose;
        try { containerEl._wboRemoveSearchPanel?.(); } catch { /* ignore */ }
        delete containerEl._wboRemoveSearchPanel;
        cancelPendingSurfaceRefresh();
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
    registerBorrowedNode(optionsHost, containerEl);
    for (const row of optionNodes) registerBorrowedNode(row, containerEl);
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
        listenOnBorrowed(containerEl, 'touchstart', blockPinEvt, { capture: true, passive: true });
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
        const hostObs = createSharedThemeObserver((mutations) => {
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
    const editorHiddenSet = new Set(getEffectiveHiddenGroupIds(_latestSettings, 'editor'));
    const revealAllEditorExclusions = shouldRevealAllExcludedGroups(_latestSettings, 'editor');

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
    const sourceOptionByValue = new Map();
    if (sourceSelect?.options) {
        for (let i = 0; i < sourceSelect.options.length; i += 1) {
            const item = sourceSelect.options[i];
            if (!sourceOptionByValue.has(item.value)) sourceOptionByValue.set(item.value, item);
        }
    }
    const scriptPinnedRows = new Set();
    for (const row of realOptionNodes) {
        const value = row.dataset?.value || '';
        const meta = resolveEnhancedRowMeta(row) || _latestClassification.byName.get(getOptionText(row));
        const option = sourceOptionByValue.get(value);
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
        if (pinned && isDiagnosticSnapshotEnabled() && _diag.pinProbe.length < 6) _diag.pinProbe.push(scriptPinKeys !== null ? 'storage' : 'dom');
    }
    const previousRows = containerEl._wboObservedOptionRows;
    const replacedRows = previousRows ? realOptionNodes.filter((row) => !previousRows.has(row)).length : 0;
    containerEl._wboObservedOptionRows = new WeakSet(realOptionNodes);
    if (isDiagnosticSnapshotEnabled()) pushDiagTrace(`enh-pin:rows=${realOptionNodes.length},new=${replacedRows},bare=${scriptPinnedRows.size},store=${scriptPinKeys !== null ? 1 : 0}`);
    const alreadyHasPins = realOptionNodes.every((optEl) => Boolean(optEl.querySelector('.wbo-gr-pin-btn')));
    const titleSig = `${_latestSettings.charBookTitleMode}|${_latestSettings.aliasTitleMode}|${realOptionNodes
        .map((optEl) => {
            const meta = _latestClassification.byName.get(getOptionText(optEl));
            const title = meta && dropdownTitleMeta(meta);
            return title ? `${title.primaryTitle}:${title.subtitle}` : '';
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
    // Only release previous helpers once this pass is committed to rebuilding the popover.
    try { containerEl._wboRemoveSearchPanel?.(); } catch { /* ignore */ }
    delete containerEl._wboRemoveSearchPanel;
    try { containerEl._wboFilterBarDispose?.(); } catch { /* ignore */ }
    delete containerEl._wboFilterBarDispose;
    cancelPendingSurfaceRefresh();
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
        if (isInternalPluginWorldbook(worldName)) {
            const isKeep = isGlobalPopover
                ? optEl.classList.contains('selected') || optEl.getAttribute('aria-selected') === 'true'
                : Boolean(activeEditName && worldName === activeEditName);
            if (!isKeep) {
                optEl.hidden = true;
                continue;
            }
        }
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
            const isFromHiddenGroup = Boolean(!revealAllEditorExclusions && editorHiddenSet.has(gid));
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

    const bareRows = new Set(bareEditorItems);
    const placeholderRows = new Set(placeholders);
    const bareCounts = new Map();
    if (isGlobalPopover) {
        for (const row of bareEditorItems) {
            const id = bareEditorMeta.get(row)?.groupId;
            bareCounts.set(id, (bareCounts.get(id) || 0) + 1);
        }
    }
    const orderedSections = orderSectionsForExternalDropdown(_latestClassification.orderedSections || []).filter(
        (sec) => (bucketByGroup.get(sec.id)?.length || 0) > 0
            || (isGlobalPopover && bareCounts.has(sec.id)),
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
    if (isDiagnosticSnapshotEnabled()) pushDiagTrace(`enh-pill:open=${activePillGroupId},hasMemory=${hasMemory ? 1 : 0},remembered=${remembered || '-'},role=${isGlobalPopover ? 'global' : 'editor'}`
        + `,sections=${orderedSections.length},pinned=${initialPopPinned}`);
    // Live sync: toggling a character book (the little person button) changes the global list while
    // this popover is open; without a re-render its 角色书 group stayed stale until reopen.
    if (isGlobalPopover) {
        for (const dispose of [..._activeGlobalSyncDisposers]) {
            if (dispose?._wboContainer === containerEl) {
                try { dispose(); } catch { /* ignore */ }
            }
        }
        try { containerEl._wboDisposeGlobalSync?.(); } catch { /* ignore */ }
        if (containerEl._wboGlobalSyncBound && !containerEl._wboDisposeGlobalSync) {
            delete containerEl._wboGlobalSyncBound;
            delete containerEl._wboGlobalSyncObserver;
        }
    }
    if (isGlobalPopover && !containerEl._wboGlobalSyncBound) {
        containerEl._wboGlobalSyncBound = true;
        const globalSelects = getGlobalSelectEls();
        let observer = null;
        const disposeGlobalSync = () => {
            if (containerEl._wboDisposeGlobalSync === disposeGlobalSync) {
                for (const globalSelect of globalSelects) globalSelect.removeEventListener('change', resync);
                try { observer?.disconnect(); } catch { /* ignore */ }
                observer = null;
                delete containerEl._wboGlobalSyncBound;
                delete containerEl._wboGlobalSyncObserver;
                delete containerEl._wboDisposeGlobalSync;
            }
            _activeGlobalSyncDisposers.delete(disposeGlobalSync);
        };
        const resync = () => {
            // WHY: Third-party scripts may replace the popover container; self-dispose on detach
            // so MutationObservers and change listeners never leak across sessions.
            if (!containerEl.isConnected) {
                disposeGlobalSync();
                return;
            }
            pushDiagTrace('enh-sync:world-info-changed');
            try { enhanceCustomDropdownPopover(containerEl); } catch { /* ignore */ }
        };
        for (const globalSelect of globalSelects) globalSelect.addEventListener('change', resync);
        if (globalSelects.length) {
            observer = createSharedThemeObserver(resync);
            for (const globalSelect of globalSelects) {
                observer.observe(globalSelect, { childList: true, subtree: true, attributeFilter: ['selected'] });
            }
            containerEl._wboGlobalSyncObserver = observer;
        }
        disposeGlobalSync._wboContainer = containerEl;
        _activeGlobalSyncDisposers.add(disposeGlobalSync);
        containerEl._wboDisposeGlobalSync = disposeGlobalSync;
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
    if (searchInput instanceof HTMLElement) registerBorrowedNode(searchInput, containerEl);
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
        headEl.dataset.wboGroupLabel = groupLabel(sec.id, sec.name);
        headEl.textContent = `${headEl.dataset.wboGroupLabel} (${items.length})`;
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
    /** Precomputed O(1) set of globally active worldbook names. */
    const selectedGlobalNameSet = new Set(editorActiveGlobals);
    try {
        for (const select of getGlobalSelectEls()) {
            for (let i = 0; i < select.options.length; i += 1) {
                const item = select.options[i];
                if (!item?.selected) continue;
                const name = (item.dataset?.wboRealName || item.textContent || '').trim();
                if (name) selectedGlobalNameSet.add(name);
            }
        }
    } catch { /* ignore */ }
    const isActiveGlobalName = (realName) => selectedGlobalNameSet.has(realName);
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
    const globalsLabel = isGlobalPopover ? ACTIVE_GLOBALS_LABEL : GLOBALS_LABEL;
    const mountedRows = new Set(mountedGlobalOptions);
    if (mountedGlobalOptions.length >= (isGlobalPopover ? 1 : 3)) {
        globalsSectionEl = document.createElement('div');
        globalsSectionEl.className = 'wbo-pop-section';
        globalsSectionEl.setAttribute('data-wbo-dd-group', EDITOR_GLOBALS_GROUP_ID);
        const headEl = document.createElement('div');
        headEl.className = `${ENHANCED_POPOVER_SELECTORS.groupLabelClass} wbo-dd-group-head`;
        headEl.setAttribute('data-wbo-dd-group', EDITOR_GLOBALS_GROUP_ID);
        headEl.dataset.wboGroupLabel = globalsLabel;
        headEl.textContent = `${globalsLabel} (${mountedGlobalOptions.length})`;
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
        if (isDiagnosticSnapshotEnabled()) pushDiagTrace(`enh-globals:block=1,count=${mountedGlobalOptions.length},role=${isGlobalPopover ? 'global' : 'editor'}`
            + `,pinnedMounted=${mountedAndPinned.length}`);
    } else {
        if (isDiagnosticSnapshotEnabled()) pushDiagTrace(`enh-globals:block=0,count=${mountedGlobalOptions.length},role=${isGlobalPopover ? 'global' : 'editor'}`);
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
    }
    // The 「选择以编辑」 row has to lead the whole list, above every block we insert.
    for (const ph of [...placeholders].reverse()) {
        optionsHost.insertBefore(ph, optionsHost.firstChild);
    }
    if (!isGlobalPopover) {
        const select = document.getElementById('world_editor_select');
        const currentOption = select ? (select.selectedOptions?.[0] ?? select.options?.[select.selectedIndex] ?? null) : null;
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
        if (isDiagnosticSnapshotEnabled()) {
            const orderTokens = [...(optionsHost.children || [])].slice(0, 8).map((node) => {
                if (node === charRow) return 'charBook';
                const group = node.getAttribute?.('data-wbo-dd-group');
                if (group) return group === EDITOR_GLOBALS_GROUP_ID ? 'globals' : group === SPECIAL_GROUPS.PINNED ? 'pinned' : 'group';
                if (placeholderRows.has(node)) return 'ph';
                return node.classList?.contains('gr-option') ? 'row' : 'other';
            });
            pushDiagTrace('enh-order:' + orderTokens.join('>'));
        }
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
        const anchor = [...optionsHost.children].find((node) => !placeholderRows.has(node)
            && (!bareRows.has(node) || mountedRows.has(node))) || null;
        for (const row of barePinnedOptions) {
            if (anchor) optionsHost.insertBefore(row, anchor);
            else optionsHost.appendChild(row);
        }
    };
    placeScriptPins();
    if (isDiagnosticSnapshotEnabled()) pushDiagTrace('enh-globals:script-pinned-bare=' + barePinnedOptions.length);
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
    const escapedGid = CSS.escape(String(gid));
    const target = (gid && optionsHost.querySelector(`.wbo-pop-section[data-wbo-dd-group="${escapedGid}"] .wbo-pop-group-body`))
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
            if (mountedRows.has(o) || (searching && !isGlobalPopover)) {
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
        if (isDiagnosticSnapshotEnabled()) {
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
        }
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
        if (listHost instanceof HTMLElement) restoreBorrowedDisplay(listHost);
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
            try { entry.target?.removeEventListener?.(entry.event, entry.handler, entry.options); } catch { /* ignore */ }
        }
        if (containerEl._wboRemoveSearchPanel === removeEnhancedSearchPanel) delete containerEl._wboRemoveSearchPanel;
    };
    containerEl._wboRemoveSearchPanel = removeEnhancedSearchPanel;
    const positionEnhancedSearchPanel = () => {
        const panel = getSearchPanel();
        if (!panel) return;
        // In-flow mode: the panel sits where the list was, so geometry must stay untouched.
        // (Applying the fixed overlay styles here used to lift it over the pill bar.)
        if (panel.classList.contains('is-in-flow')) {
            for (const prop of ['position', 'left', 'top', 'width', 'maxHeight', 'zIndex', 'visibility', 'opacity', 'display']) {
                panel.style.removeProperty(prop);
            }
            if (isDiagnosticSnapshotEnabled()) {
                pushDiagTrace('enh-panel:box=in-flow,' + Math.round(panel.getBoundingClientRect().height));
            }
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
        if (isDiagnosticSnapshotEnabled()) {
            pushDiagTrace('enh-panel:box=' + [left, top, width, panel.getBoundingClientRect().height]
                .map((value) => Math.round(value)).join(',')
                + ',rectOk=' + (rectUsable ? 1 : 0)
                + ',searchBox=' + (searchInput instanceof HTMLElement ? 1 : 0));
        }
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
    const readGloballySelected = () => {
        const names = new Set();
        try {
            for (const select of getGlobalSelectEls()) {
                for (const item of (select.selectedOptions ?? select.options)) {
                    if (!item?.selected) continue;
                    const name = (item.dataset?.wboRealName || item.textContent || '').trim();
                    if (name) names.add(name);
                }
            }
        } catch { /* detached host */ }
        return names;
    };
    const pickEnhancedSearchRow = (realName) => {
        const select = searchSelectEl();
        let option = null;
        if (select?.options) {
            for (let i = 0; i < select.options.length; i += 1) {
                const item = select.options[i];
                if ((item.dataset?.wboRealName || item.textContent.trim()) === realName) {
                    option = item;
                    break;
                }
            }
        }
        if (!select || !option) {
            // The book exists in the classification but not in this select (hidden group): keep the
            // term and the panel so the user is not left with an empty search.
            pushDiagTrace('enh-panel:missing-option');
            return;
        }
        const $jq = globalThis.jQuery;
        const scheduleHostChange = (fn) => {
            if (typeof globalThis.requestAnimationFrame === 'function') {
                globalThis.requestAnimationFrame(fn);
            } else {
                setTimeout(fn, 0);
            }
        };
        if (isGlobalPopover) {
            // Global list: a pick toggles whether the book is active globally, and the panel stays
            // open so several books can be toggled in a row.
            option.selected = !option.selected;
            pushDiagTrace('enh-panel:toggle');
            _lastEnhancedSearchTerm = '';
            renderEnhancedSearchPanel(searchInput instanceof HTMLInputElement
                ? searchInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
                : []);
            scheduleHostChange(() => {
                if (!select.isConnected) return;
                if ($jq) $jq(select).trigger('change');
                else select.dispatchEvent(new Event('change', { bubbles: true }));
            });
            return;
        }
        const nextVal = option.value;
        select.value = nextVal;
        if (searchInput instanceof HTMLInputElement && searchInput.value) {
            searchInput.value = '';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        removeEnhancedSearchPanel();
        containerEl._wboPopState?.syncSections?.();
        pushDiagTrace('enh-panel:pick');
        scheduleHostChange(() => {
            if (!select.isConnected) return;
            if ($jq) $jq(select).val(nextVal).trigger('change');
            else {
                select.value = nextVal;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
    };
    const ensureSearchPanel = () => {
        const existing = getSearchPanel();
        if (existing) return existing;
        const panel = document.createElement('div');
        panel.className = 'wbo-enhanced-search-panel';
        panel.setAttribute('data-wbo-ui', '1');
        panel.setAttribute('data-wbo-panel-owner', String(containerEl.dataset.wboSourceRole || 'editor'));
        // Put the panel INSIDE the popover's own scroll area and hide the host list: no fixed
        // positioning, no stacking-context gamble — it is in normal flow where the list used to be.
        const listHost = containerEl.querySelector('.gr-options-container') || optionsHost;
        const listParent = listHost?.parentElement || null;
        if (listParent) {
            panel.classList.add('is-in-flow');
            listParent.insertBefore(panel, listHost);
            hideBorrowedDisplay(listHost, containerEl);
            containerEl._wboSearchPanelListHost = listHost;
            pushDiagTrace('enh-panel:mount=in-flow');
        } else {
            panel.classList.remove('is-in-flow');
            const mount = containerEl.closest('#WorldInfo, dialog, .drawer, [role="dialog"]') || document.body;
            mount.appendChild(panel);
            if (isDiagnosticSnapshotEnabled()) pushDiagTrace('enh-panel:mount=' + (mount.id || mount.tagName.toLowerCase()));
        }
        containerEl._wboSearchPanel = panel;
        // Searching hides the host group heads: otherwise they linger over an empty list.
        containerEl.classList.add('wbo-enhanced-searching');
        bindDrawerSafeBubbleGuard(panel);
        const anchor = containerEl.parentElement;
        if (anchor) {
            containerEl._wboSearchPanelWatcher?.disconnect?.();
            const watcher = createSharedThemeObserver(() => {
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
        let lastPointerPickAt = 0;
        const handlePick = (ev) => {
            ev.stopPropagation();
            const btn = ev.target instanceof Element ? ev.target.closest('[data-wbo-esp]') : null;
            if (!btn) return;
            const now = Date.now();
            if (ev.type === 'pointerup') {
                lastPointerPickAt = now;
            } else if (ev.type === 'click' && (now - lastPointerPickAt) < 400) {
                return;
            }
            pickEnhancedSearchRow(btn.getAttribute('data-wbo-esp'));
        };
        listenPanel(panel, 'pointerup', handlePick, true);
        listenPanel(panel, 'click', handlePick, true);
        let posRafId = 0;
        const schedulePositionEnhancedSearchPanel = () => {
            if (panel.classList.contains('is-in-flow')) return;
            if (posRafId) return;
            if (typeof globalThis.requestAnimationFrame === 'function') {
                posRafId = globalThis.requestAnimationFrame(() => {
                    posRafId = 0;
                    positionEnhancedSearchPanel();
                });
            } else {
                positionEnhancedSearchPanel();
            }
        };
        listenPanel(globalThis, 'resize', schedulePositionEnhancedSearchPanel);
        const viewport = globalThis.visualViewport;
        if (viewport?.addEventListener) {
            listenPanel(viewport, 'resize', schedulePositionEnhancedSearchPanel);
            listenPanel(viewport, 'scroll', schedulePositionEnhancedSearchPanel);
        }
        listenPanel(getScrollHost(), 'scroll', schedulePositionEnhancedSearchPanel, { passive: true });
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
            const selectedNames = isGlobalPopover ? readGloballySelected() : new Set();
            const rowsHtml = shown.map((meta) => {
                const on = isGlobalPopover && selectedNames.has(meta.realName);
                return [
                    '<button type="button" class="wbo-esp-row' + (on ? ' is-on' : '') + '" data-wbo-esp="' + escHtml(meta.realName) + '">',
                    '    <span class="wbo-esp-main">',
                    isGlobalPopover ? '        <span class="wbo-esp-check" aria-hidden="true">' + (on ? '✓' : '') + '</span>' : '',
                    '        <span class="wbo-esp-title">' + escHtml(dropdownTitleMeta(meta).primaryTitle) + '</span>',
                    (dropdownTitleMeta(meta).subtitle ? '        <span class="wbo-esp-sub">' + escHtml(dropdownTitleMeta(meta).subtitle) + '</span>' : ''),
                    '    </span>',
                    '    <span class="wbo-esp-origin">' + escHtml(bookGroupLabel(meta)) + '</span>',
                    '</button>',
                ].join('');
            });
            panel.innerHTML = '<div class="wbo-esp-head">' + head + '</div>' + rowsHtml.join('');
        }
        panel.scrollTop = keepScroll;
        positionEnhancedSearchPanel();
        if (isDiagnosticSnapshotEnabled()) pushDiagTrace('enh-panel:matches=' + matches.length + ',shown=' + shown.length);
        // Geometry/visibility snapshot: catches "rows exist but are 0px / clipped" regressions.
        if (isDiagnosticSnapshotEnabled()) {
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
        }
        snapshotDiagStage('search', optionsHost);
    };
    let _lastEnhancedSearchTerm = '';
    const syncEnhancedSearchBlock = (searching) => {
        const raw = searchInput instanceof HTMLInputElement ? searchInput.value : '';
        const term = raw.trim();
        const tokens = term.toLowerCase().split(/\s+/).filter(Boolean);
        const whitespaceOnly = !term && raw.length > 0;
        // Always record the input state: an accidental space used to be invisible in the report.
        if (isDiagnosticSnapshotEnabled()) pushDiagTrace(`enh-search:raw=${raw.length},tokens=${tokens.length},ws=${whitespaceOnly ? 1 : 0}`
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
        if (isDiagnosticSnapshotEnabled()) pushDiagTrace('enh-search:searching=1,tokens=' + tokens.length + ',role=' + (isGlobalPopover ? 'global' : 'editor'));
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
                // 不用 scrollIntoView（会连带滚动酒馆外层页面），只滚列表自身
                const row = rows[next];
                const listEl = panel.classList.contains('is-in-flow')
                    ? (findScrollableListEl(optionsHost, containerEl) || panel)
                    : (row?.parentElement || panel);
                if (row && listEl) {
                    const rowRect = row.getBoundingClientRect();
                    const listRect = listEl.getBoundingClientRect();
                    if (rowRect.top < listRect.top) {
                        listEl.scrollTop -= (listRect.top - rowRect.top);
                    } else if (rowRect.bottom > listRect.bottom) {
                        listEl.scrollTop += (rowRect.bottom - listRect.bottom);
                    }
                }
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
                    ? [{ id: EDITOR_GLOBALS_GROUP_ID, label: `${globalsLabel} ${mountedGlobalOptions.length}` }]
                    : []),
                ...orderedSections.map((sec) => ({
                    id: sec.id,
                    label: `${groupLabel(sec.id, sec.name)} ${(bucketByGroup.get(sec.id) || []).length + (isGlobalPopover
                        ? (bareCounts.get(sec.id) || 0) : 0)}`,
                })),
            ],
            activePillGroupId,
            'wbo-pop-filter-bar',
            { namesOnly: true },
        );
        filterBar = built.barEl;
        pillScrollEl = built.scrollEl;
        containerEl._wboFilterBarDispose = built.dispose;

        for (const evtName of ['mousedown', 'touchstart']) {
            filterBar.addEventListener(evtName, (ev) => {
                ev.stopPropagation();
            }, { passive: true });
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
        registerBorrowedNode(st, containerEl);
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

    if (searchInput instanceof HTMLInputElement) registerBorrowedNode(searchInput, containerEl);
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
        let searchDebounceTimer = null;
        const syncSearchDebounced = () => {
            if (searchDebounceTimer !== null) {
                clearTimeout(searchDebounceTimer);
                searchDebounceTimer = null;
            }
            const raw = (searchInput.value || '').trim();
            if (!raw) {
                syncSearch();
                return;
            }
            searchDebounceTimer = setTimeout(() => {
                searchDebounceTimer = null;
                syncSearch();
            }, 90);
        };
        listenOnBorrowed(searchInput, 'compositionend', () => {
            if (searchDebounceTimer !== null) {
                clearTimeout(searchDebounceTimer);
                searchDebounceTimer = null;
            }
            syncSearch();
        });
        listenOnBorrowed(searchInput, 'input', (ev) => {
            if (!ev.isComposing) syncSearchDebounced();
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
