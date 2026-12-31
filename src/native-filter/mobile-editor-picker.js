import { priorityRow, rememberDeepRow } from './picker-priority.js';
import { editorLeading } from './editor-leading.js';
import { beginPickerGesture } from './diagnostics.js';
/**
 * Mobile ordinary editor worldbook picker sheet (two-stage chunked row rendering,
 * pill bar horizontal scroll memory, fold persistence, and R16 height cap).
 *
 * Extracted from src/native-filter.js with behavior preserved.
 */
import { GLOBALS_LABEL, bookGroupLabel, groupLabel } from '../worldbook-labels.js';
import { isLowMemMobile } from '../core/env.js';
import { editorScroll } from './editor-scroll.js';
import { bindControlTaps, createListScrollGuard, createPillRenderer, pillRestoreTask } from './picker-controls.js';
import { createPickerRows, pickerRestoreBudget } from './picker-rows.js';
import {
    SPECIAL_GROUPS,
    allGroupsExpandLimit,
    compareZhCn,
    orderSectionsForExternalDropdown,
} from '../core.js';
import {
    getActiveGlobalWorldSet,
    getCurrentCharacterAvatar,
    getPowerUserSettings,
    readAuthoritativeWorldNames,
    saveSettings,
} from '../host.js';
import { scrollContentToItem } from '../content-scroll.js';
import { syncChevronIcon } from '../group-chevron-icon.js';
import { clearSubModalHostMarker, markSubModalHostDialog } from '../panel-window.js';
import { DEFAULT_PICKER_SEARCH_PLACEHOLDER, bindPickerSearch, matchesPickerSearch, pickerSearchHtml } from './picker-search.js';
import {
    ensureDropdownSurface,
    paintDropdownToolbarSurface,
    readDropdownBackground,
} from './bar-mount.js';
import {
    EDITOR_GLOBALS_GROUP_ID,
    _dropdownMemory,
    bareTopTier,
    isDropdownGroupCollapsed,
    manualFoldSet,
    readDropdownGroupFold,
    setDropdownGroupCollapsed,
    mobileGlobalsFoldKey,
} from './fold-state.js';
import {
    MOBILE_PICKER_OVERLAY_ID,
    MOBILE_TRIGGER_ID,
    _closeMobileEditorPicker,
    _currentlyEditingWorld,
    _diag,
    _editorDetachedMap,
    _editorSelectObserver,
    _isApplying,
    _latestClassification,
    _latestSettings,
    _openCustomPickerClosers,
    bindDrawerSafeBubbleGuard,
    clearPendingSearchTimers,
    editingWorldForRender,
    ensureEditorOptionAttached,
    escHtml,
    flushPinDirtyOnClose,
    isNativeMobileSelectMode,
    isPointInsideElementRect,
    isTabletViewport,
    markPickerDismissTap,
    mountedGlobalsForRender,
    notePickerOpenFocus,
    releaseGlobalSearchFocusOnce,
    releaseSearchFocusOnOpen,
    setCloseMobileEditorPicker,
    setIsApplying,
    syncEditorBeforeOpen,
    syncMobileEditorTriggerLabel,
    syncSelectOptionsWithLiveWorldNames,
    toggleWorldPinFromNative,
    updateDropdownInstance,
} from './runtime-state.js';
import {
    applyPickerListCap,
    installListScrollAffordance,
    keepLeadingBareSectionVisible,
    noteDropdownLimitStats,
} from './picker-height.js';
import {
    bindDropdownPillsExpansion,
    captureMobilePickerSnapshot,
    isDiagnosticSnapshotEnabled,
    rememberEditorListAnchor,
    restoreEditorListPosition,
    installCharacterFitQueue,
    syncMobileEditorCharacterRows,
} from './dropdown-bar.js';
import {
    createHostWorldbookSurfaceReference,
    detectMobilePickerThemeClass,
    getOutsideDropdownPalette,
    syncWorldbookPickerFont,
} from './enhanced-theme.js';
import {
    isExternalDropdownGroupMode,
    resolveExternalGroupId,
    selectorVisibility,
} from './external-group-filter.js';
import {
    applyDrilldownHostClasses,
    createDrilldownController,
    isDrilldownDropdownGroupMode,
    renderDrilldownBackbar,
    renderDrilldownDirectory,
} from './drilldown-controller.js';

// Reopening creates a new picker closure, but the host select survives.
const pendingSelection = new WeakMap();
export const hasPendingEditorSelection = select => pendingSelection.has(select);

let selectionGeneration = 0;

function uniqueWorldValue(name) {
    const names = readAuthoritativeWorldNames() ?? globalThis.SillyTavern?.getContext?.()?.world_names ?? [];
    const index = name ? names.indexOf(name) : -1;
    return index >= 0 && names.lastIndexOf(name) === index ? String(index) : null;
}

function matchesOption(select, value, name) {
    const options = select.querySelectorAll(`option[value="${value}"]`);
    return options.length === 1 && (value === '' || options[0].textContent.trim() === name);
}

export function openMobileEditorPickerSheet() {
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

    const scan = {};
    syncEditorBeforeOpen(scan);
    // WHY: Flushing pending pins can switch back to the native select and remove this trigger.
    if (!triggerEl.isConnected) return;
    if (!_latestSettings.dropdownCollapsed || typeof _latestSettings.dropdownCollapsed !== 'object') {
        _latestSettings.dropdownCollapsed = {};
    }

    // Reuse the single pass map when available to avoid triple full `<option>` scans on open.
    const initialSyncedByName = scan.validated && scan.attached instanceof Map
        ? scan.attached
        : syncSelectOptionsWithLiveWorldNames(selectEl, _editorDetachedMap);
    const optValueByRealName = new Map();
    let sections;
    let currentSelectedVal;
    const externalGroupMode = isExternalDropdownGroupMode(_latestSettings);
    const drilldownMode = isDrilldownDropdownGroupMode(_latestSettings);
    let activePillId, leading;
    const bareBooks = [];
    function readPickerBooks(preScannedByName = null) {
        if (externalGroupMode) activePillId = resolveExternalGroupId('editor', _latestClassification, _latestSettings);
        optValueByRealName.clear();
        if (preScannedByName instanceof Map) {
            for (const [name, opt] of preScannedByName.entries()) {
                if (opt && opt.value !== '') optValueByRealName.set(name, opt.value);
            }
        } else {
            const opts = selectEl.options ? Array.from(selectEl.options) : Array.from(selectEl.querySelectorAll('option'));
            for (const opt of opts) {
                if (opt.value !== '') {
                    optValueByRealName.set((opt.textContent || '').trim(), opt.value);
                }
            }
        }
        const currentSelectedOpt = selectEl.selectedOptions?.[0];
        currentSelectedVal = currentSelectedOpt && currentSelectedOpt.value !== '' ? currentSelectedOpt.value : '';
        const currentSelectedName =
            currentSelectedOpt && currentSelectedOpt.value !== '' ? (currentSelectedOpt.textContent || '').trim() : '';
        const activeEditName = currentSelectedName || _currentlyEditingWorld || '';

        const { hidden: editorHiddenSet, reveal: revealAllEditorExclusions } = selectorVisibility(_latestSettings, 'editor');
        const currentChatAvatar = _latestSettings.pinCurrentChatCharBookInEditor !== false
            ? getCurrentCharacterAvatar()
            : null;
        const activeGlobalSet = getActiveGlobalWorldSet();
        leading = externalGroupMode && editorLeading(selectEl, activeEditName, _latestClassification.byName,
            activePillId, activeGlobalSet, _latestSettings, currentChatAvatar);
        const bareNames = new Set();
        bareBooks.length = 0;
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
            const isFromHiddenGroup = Boolean(!revealAllEditorExclusions && editorHiddenSet.has(gid));
            if (isCurrentChatCharBook || isActiveGlobal || (externalGroupMode ? leading.cross === realName : isEditing && isFromHiddenGroup)) {
                bareNames.add(realName);
                bareTierByName.set(realName, bareTopTier({ isCurrentChatCharBook, isActiveGlobal }));
                bareBooks.push(leading?.cross === realName ? { ...meta, __origin: leading.origin } : meta || {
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

        sections = orderSectionsForExternalDropdown(_latestClassification.orderedSections || [])
            .map((sec) => {
                const books = sortSectionBooksPinnedFirst(
                    (sec.books || []).filter((b) => optValueByRealName.has(b.realName) && !bareNames.has(b.realName)),
                );
                return { id: sec.id, name: groupLabel(sec.id, sec.name), color: sec.color, books };
            })
            .filter((sec) => sec.books.length > 0);

    }
    readPickerBooks(initialSyncedByName);
    if (externalGroupMode) {
        if (activePillId !== SPECIAL_GROUPS.ALL && !manualFoldSet(true).has(activePillId)) {
            setDropdownGroupCollapsed(activePillId, false, { isolated: true });
        }
    } else {
        const validIds = new Set(sections.map(s => s.id));
        activePillId =
            _dropdownMemory.activePillGroupId !== SPECIAL_GROUPS.ALL && validIds.has(_dropdownMemory.activePillGroupId)
                ? _dropdownMemory.activePillGroupId
                : SPECIAL_GROUPS.ALL;
        _dropdownMemory.activePillGroupId = activePillId;
    }
    let searchQuery = '';

    const overlay = document.createElement('div');
    overlay.id = MOBILE_PICKER_OVERLAY_ID;
    overlay.className = 'wbo-mp-backdrop';

    const popover = document.createElement('div');
    popover.className = `wbo-modal wbo-mp-popover ${detectMobilePickerThemeClass()}`;
    popover.dataset.wboEditorPicker = '1';
    popover.setAttribute('data-wbo-palette', getOutsideDropdownPalette());
    popover.setAttribute('data-wbo-mobile-dd-width', _latestSettings?.mobileDropdownWidthMode || 'full');

    popover.innerHTML = `
        <div class="wbo-mp-top">
            ${pickerSearchHtml('wbo-mp-search', DEFAULT_PICKER_SEARCH_PLACEHOLDER, '搜索世界书')}
            <button type="button" class="wbo-mp-clear-selection" id="wbo-mp-clear"${currentSelectedVal ? '' : ' hidden'}>清空已选</button>
        </div>
        <div class="wbo-mp-pills-row"${(externalGroupMode || drilldownMode) ? ' hidden' : ''}>
            <div class="wbo-pills-rail">
                <button type="button" class="wbo-pill-expand-btn" id="wbo-mp-expand" title="展开全部分组"${sections.length < 2 ? ' hidden' : ''}>
                    <i class="fa-solid fa-chevron-down"></i>
                </button>
                <div class="wbo-pills" id="wbo-mp-pills">
                    <span class="wbo-pills-gutter" aria-hidden="true"></span>
                </div>
            </div>
        </div>
        <div class="wbo-dd-group-backbar" id="wbo-mp-dd-backbar" hidden></div>
        <div class="wbo-mp-list" id="wbo-mp-list"></div>
    `;

    overlay.appendChild(popover);
    const hostDialog = triggerEl.closest('dialog[open]') || selectEl.closest('dialog[open]');
    if (hostDialog instanceof HTMLElement) {
        markSubModalHostDialog(hostDialog);
        hostDialog.appendChild(overlay);
    } else {
        document.body.appendChild(overlay);
    }
    triggerEl.classList.add('is-open');

    let pendingScroll = null;
    let pickerClosed = false;
    const hostDialogLifecycle = new AbortController();
    const $sheetJq = globalThis.jQuery;
    if ($sheetJq) {
        $sheetJq(selectEl)?.off?.('select2:opening.wboMobileSheet')?.on?.('select2:opening.wboMobileSheet', (ev) => {
            ev.preventDefault?.();
        });
    }
    let rows = null;
    const sectionRowQueues = new Set();
    const cancelSectionRowQueues = () => {
        for (const queue of sectionRowQueues) queue?.cancel?.();
        sectionRowQueues.clear();
    };
    let searchTimer = null;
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
        const isMobilePortrait = vw <= 680 && layoutVh > vw;
        const popWidth = isMobilePortrait
            ? Math.max(0, visibleWidth - margin * 2)
            : Math.min(Math.max(rect.width + 64, 280), vw - margin * 2);
        const left = isMobilePortrait
            ? Math.max(margin, Math.round((vw - popWidth) / 2))
            : Math.max(margin, Math.min(rect.left, vw - popWidth - margin));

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
        let maxH = 420;
        if (openAbove) {
            const desiredEdgeFromTop = Math.max(
                effectiveTop + minClampH,
                Math.min(rect.top - 4, effectiveBottom - 6),
            );
            const availAbove = Math.max(120, Math.floor(desiredEdgeFromTop - effectiveTop));
            maxH = Math.max(120, Math.min(capH, availAbove));
            popover.style.top = 'auto';
            popover.style.bottom = `${Math.round(layoutVh - desiredEdgeFromTop)}px`;
            popover.style.maxHeight = `${maxH}px`;
        } else {
            const maxTopAllowed = Math.max(effectiveTop, effectiveBottom - minClampH - 6);
            const topPx = Math.max(effectiveTop, Math.min(rect.bottom + 4, maxTopAllowed));
            const availBelow = Math.max(120, Math.floor(effectiveBottom - topPx - 6));
            maxH = Math.max(120, Math.min(capH, availBelow));
            popover.style.bottom = 'auto';
            popover.style.top = `${Math.round(topPx)}px`;
            popover.style.maxHeight = `${maxH}px`;
        }
        popover.style.setProperty('--wbo-dropdown-bg-lock-h', `${maxH}px`);
    };
    positionPopover();
    panelGeometryLocked = true;
    // 诊断：手机端"一点开就进入搜索"到底是谁把焦点拿走了（只记录标签/长度，不记内容）。
    if (isDiagnosticSnapshotEnabled()) notePickerOpenFocus('mobile-picker-open');
    try { releaseGlobalSearchFocusOnce(hostDialogLifecycle.signal); } catch { /* ignore */ }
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
        const charBtn = document.getElementById('wbo-native-char-btn');
        if (charBtn && ((t && charBtn.contains(t)) || isPointInsideElementRect(ev, charBtn))) return;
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
    const shouldRememberScroll = () => _latestSettings?.rememberDropdownScroll !== false;
    function saveViewScrollNow() {
        if (!shouldRememberScroll() || !listEl || searchQuery.trim() || pendingScroll) return;
        const key = viewScrollKey();
        _dropdownMemory.scrollTopByGroup[key] = listEl.scrollTop;
        const anchor = _dropdownMemory.editorAnchor;
        if (anchor?.groupId === key && Math.abs(anchor.outerTop - listEl.scrollTop) > 1) {
            _dropdownMemory.editorAnchor = null;
        }
    }
    // Restore once the requested position fits. A long tail may still be rendering.
    // A user's gesture takes precedence over every subsequent batch.
    function restoreViewScroll(added) {
        if (!pendingScroll || !listEl?.isConnected || pickerClosed) return;
        const { key, saved, anchor, priority } = pendingScroll;
        if (priority?.gap) {
            if (!added) return;
            const target = priority.target ||= listEl.querySelector('[data-mp-world="' + CSS.escape(priority.name) + '"]')?.closest('.wbo-mp-row');
            if (!target) return;
            if (anchor) pendingScroll.row = target;
            const before = listEl.scrollTop;
            listEl.scrollTop += target.getBoundingClientRect().top - listEl.getBoundingClientRect().top - priority.offset;
            scroll.record(listEl, before);
            return;
        }
        if (anchor && !pendingScroll.row) {
            const selector = `[data-mp-world="${CSS.escape(anchor.name)}"]`;
            pendingScroll.row = added
                ? added.find(row => row.querySelector(selector))
                : listEl.querySelector(selector)?.closest('.wbo-mp-row');
            if (!pendingScroll.row && rows.pending) return;
        }
        const max = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
        const row = pendingScroll.row;
        if (rows.pending) {
            const target = row
                ? row.getBoundingClientRect().top - listEl.getBoundingClientRect().top + listEl.scrollTop - anchor.offset
                : saved;
            if (target > max + 1) return;
        }
        pendingScroll = null;
        const applied = Math.max(0, Math.min(saved, max));
        if (row) {
            restoreEditorListPosition(listEl, key, () => row, scroll.write);
            listEl._wboSyncStickyHeadOcclusionNow?.();
        } else {
            const before = listEl.scrollTop;
            listEl.scrollTop = applied;
            listEl._wboSyncStickyHeadOcclusionNow?.();
            scroll.record(listEl, before);
        }
        _diag.scrollMemory = { key, saved, applied: listEl.scrollTop, clamped: saved > max };
    }

    const runPickerCloseCleanup = () => {
        saveViewScrollNow();
        if (!pendingScroll && !searchQuery.trim() && shouldRememberScroll()) rememberDeepRow(selectEl, listEl, viewScrollKey());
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
        pendingScroll = null;
        rows?.cancel();
        cancelSectionRowQueues();
        if (_closeMobileEditorPicker === closePicker) {
            setCloseMobileEditorPicker(null);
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
        if (isDiagnosticSnapshotEnabled()) captureMobilePickerSnapshot({ popover, pillsEl, listEl, searchInput, activePill: activePillId });
        // 列表的 scroll affordance 观察器必须跟着列表一起回收（AGENTS §21）：
        // 否则每开合一次选择器就多一个挂在 detached 节点上的 MutationObserver。
        try { disposeListAffordance?.disconnect?.(); } catch { /* ignore */ }
        disposeListAffordance = null;
        // 胶囊行的 MO/RO 也要跟着选择器一起回收（AGENTS §21）。
        try { disposePillsExpand?.dispose?.(); } catch { /* ignore */ }
        disposePillsExpand = null;
        if (paintAllFrame !== null && typeof globalThis.cancelAnimationFrame === 'function') {
            globalThis.cancelAnimationFrame(paintAllFrame);
        }
        paintAllFrame = null;
        if ($sheetJq) $sheetJq(selectEl)?.off?.('select2:opening.wboMobileSheet');
        overlay._wboRefreshBooks = null;
        overlay._wboCancelBookRows = null;
        popover._wboRefreshSurface = null;
        releasePopoverSurface();
    };
    const closePicker = () => {
        if (pickerClosed) return;
        pickerClosed = true;
        // WHY: the sheet backdrop is a full-screen 10200 layer. Any throwing cleanup step must not
        // leave it behind, otherwise it would swallow every later tap (panel, menus, even the entry).
        try {
            hostDialogLifecycle.abort();
            runPickerCloseCleanup();
        } finally {
            overlay.remove();
            if (hostDialog instanceof HTMLElement) clearSubModalHostMarker(hostDialog);
            try {
                triggerEl.classList.remove('is-open');
                flushPinDirtyOnClose();
            } catch { /* ignore */ }
        }
    };
    hostDialog?.addEventListener('close', closePicker, { once: true, signal: hostDialogLifecycle.signal });
    setCloseMobileEditorPicker(closePicker);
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
    overlay.addEventListener('wbo:popover-close', () => closePicker());
    overlay.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const charBtn = document.getElementById('wbo-native-char-btn');
        if (charBtn && isPointInsideElementRect(ev, charBtn)) {
            charBtn.click();
            return;
        }
        if (ev.target === overlay) closePicker();
    });

    const pillsEl = popover.querySelector('#wbo-mp-pills');
    const expandBtn = popover.querySelector('#wbo-mp-expand');
    const syncExpand = bindDropdownPillsExpansion(pillsEl, expandBtn, { sticky: true });
    let paintAllFrame = null;
    const paintPinnedAll = () => {
        if (typeof globalThis.requestAnimationFrame !== 'function' || paintAllFrame !== null) return;
        // Defer toolbar measurement until after the refresh's style writes have been committed.
        paintAllFrame = globalThis.requestAnimationFrame(() => {
            paintAllFrame = null;
            if (pickerClosed || !popover.isConnected) return;
            const all = pillsEl?.querySelector('[data-mp-pill="__all__"]');
            if (!all || getComputedStyle(all).position !== 'sticky' || pillsEl.scrollWidth <= pillsEl.clientWidth) return;
            // A translucent sticky pill lets the scrolling sibling text paint through it.
            // Composite only this pill against the current visible surface; keep theme images.
            all.style.opacity = '1';
            paintDropdownToolbarSurface(popover, all);
        });
    };
    popover._wboRefreshToolbarSurface = paintPinnedAll;
    disposePillsExpand = syncExpand;
    const searchInput = popover.querySelector('#wbo-mp-search');
    const ddBackbarEl = popover.querySelector('#wbo-mp-dd-backbar');
    const listEl = popover.querySelector('#wbo-mp-list');
    const scroll = editorScroll(listEl, hostDialogLifecycle.signal, () => { pendingScroll = null; });
    const capList = options => applyPickerListCap(listEl, scroll.cap(options));
    listEl.dataset.wboInstanceRole = 'editor';
    let fittedEpoch = listEl._wboTypographyEpoch;
    const refitTypography = () => {
        if (pickerClosed || !listEl.isConnected) return;
        fittedEpoch = listEl._wboTypographyEpoch;
        syncMobileEditorCharacterRows(listEl);
        listEl._wboScheduleScrollAffordance?.();
    };
    const characterFits = installCharacterFitQueue(listEl, refitTypography, hostDialogLifecycle.signal);
    const syncCharacterFitPause = () => {
        characterFits?.setPaused?.(Boolean(rows?.pending || sectionRowQueues.size > 0));
    };
    // T2-M: the sticky section heads must use the same effective surface as the book rows,
    // not the fixed light/dark colours that predate host-theme following.
    const releasePopoverSurface = ensureDropdownSurface(popover, listEl, () => {
        const font = syncWorldbookPickerFont(popover, selectEl);
        if (font && triggerEl.style.fontFamily !== font) triggerEl.style.fontFamily = font;
        if (getOutsideDropdownPalette() === 'host' && popover.dataset.wboSampledTone) {
            const isDark = popover.dataset.wboSampledTone === 'dark';
            popover.classList.toggle('wbo-theme-dark', isDark);
            popover.classList.toggle('wbo-theme-light', !isDark);
        }
        if (fittedEpoch !== listEl._wboTypographyEpoch) refitTypography();
        popover._wboRefreshToolbarSurface?.();
        updateDropdownInstance('editor', { background: readDropdownBackground(popover, listEl, getPowerUserSettings()?.theme),
            material: popover._wboDropdownMaterialReference || null });
    }, { inkContrastFloor: 4.5, fontSource: selectEl, deferInitialRefresh: true,
        reference: getOutsideDropdownPalette() === 'host' ? () => createHostWorldbookSurfaceReference(null, { targetKind: 'mobile-popover' }) : null });
    popover._wboRefreshSurface = releasePopoverSurface.refresh;
    const initialFont = syncWorldbookPickerFont(popover, selectEl);
    if (initialFont && triggerEl.style.fontFamily !== initialFont) triggerEl.style.fontFamily = initialFont;

    // 胶囊行横向位置（v2.35.229）：滚动 150ms 去抖后写入 _dropdownMemory.pillBarScrollLeft；
    // 打开面板时在 rAF 里恢复（此时容器已有宽度，不会被夹成 0），并按当前可用宽度夹取。
    // 编辑器与全局各用一份记忆，互不覆盖（AGENTS §26 的"每实例一份"）。
    let pillScrollTimer = null;
    const schedulePillRestore = pillRestoreTask(pillsEl, hostDialogLifecycle.signal);
    function writePillScrollMemory() {
        if (!pillsEl || !pillsEl.isConnected || !pillsEl.clientWidth) return;
        _dropdownMemory.pillBarScrollLeft = Math.max(0, pillsEl.scrollLeft);
    }
    function restorePillBarScroll(value = _dropdownMemory.pillBarScrollLeft, retry = true) {
        if (!pillsEl || !pillsEl.isConnected) return;
        if (!pillsEl.clientWidth) {
            if (retry && typeof globalThis.requestAnimationFrame === 'function') {
                schedulePillRestore(() => restorePillBarScroll(value, false));
            }
            return;
        }
        const max = Math.max(0, pillsEl.scrollWidth - pillsEl.clientWidth);
        const next = Math.max(0, Math.min(Number(value) || 0, max));
        if (pillsEl.scrollLeft !== next) pillsEl.scrollLeft = next;
    }
    function restorePillBarNextFrame(value = _dropdownMemory.pillBarScrollLeft) {
        schedulePillRestore(() => restorePillBarScroll(value));
    }
    pillsEl?.addEventListener('scroll', () => {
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

    const paintPills = createPillRenderer(pillsEl, items => '<span class="wbo-pills-gutter" aria-hidden="true"></span>' + items.map((p) => `
            <button type="button" class="wbo-pill" data-mp-pill="${escHtml(p.id)}">
                <span>${escHtml(p.label)}</span>
            </button>
        `).join(''));
    const renderPills = ({ refreshSurface = true } = {}) => {
        if (!pillsEl) return;
        const mobileGlobals = getMobileGlobalBooks();
        const allPinned = getPinnedBooks();
        const items = [
            { id: SPECIAL_GROUPS.ALL, label: '全部', color: '' },
            ...(allPinned.length > 0 || activePillId === SPECIAL_GROUPS.PINNED
                ? [{ id: SPECIAL_GROUPS.PINNED, label: '已收藏', color: '' }]
                : []),
            ...(mobileGlobals.length >= 3
                ? [{ id: EDITOR_GLOBALS_GROUP_ID, label: GLOBALS_LABEL, color: '' }]
                : []),
            ...sections.map((s) => ({ id: s.id, label: s.name, color: s.color })),
        ];
        const rebuilt = paintPills(items, activePillId);
        syncExpand();
        // 表面刷新结束时会同步回调 `_wboRefreshToolbarSurface`（= paintPinnedAll），
        // 同一 tick 内若紧接着要 renderList()，跳过此处重复刷新，统一由 renderList 末尾刷新一次。
        if (refreshSurface) popover._wboRefreshSurface?.();
        return rebuilt;
    };

    // inlineSub=true：副标题不再另起一行（顶部「当前角色 / 已全局」用），保证与分组行等高。
    let mountedForList = new Set();
    let editingForList = '';
    const renderMpRowHtml = (b, { inlineSub = false, inGlobalSection = false } = {}) => {
        const optVal = optValueByRealName.get(b.realName) || '';
        // 标题兜底（用户 2026-11-30）：分类没给出"角色名"时（无主/卡内书/别名缺失），
        // 用 owner 的角色名 + 小字原名，避免整行只剩世界书文件名。
        const rowMeta = _latestClassification?.byName?.get(b.realName);
        const ownerName = String(rowMeta?.charOwners?.[0]?.charName || rowMeta?.charOwners?.[0]?.name || '').trim();
        const baseTitle = String(b.primaryTitle || b.realName);
        const rowTitle = baseTitle === b.realName && ownerName ? ownerName : baseTitle;
        const rowSub = b.subtitle || (rowTitle !== b.realName ? b.realName : '');
        const isCurrent = b.realName === editingForList;
        const isPinned = Boolean(b.isPinned);
        // Same priority as capTextBadges, without creating and removing overflow badges.
        const isGlobal = mountedForList.has(b.realName);
        const slots = 2 - Number(isCurrent) - Number(isGlobal);
        const showChar = Boolean(b.__currentChar && slots > 0);
        const showOrigin = Boolean(b.__origin && slots > Number(showChar));
        const showMatch = b.__searchMatch && slots > Number(showChar) + Number(showOrigin);
        return `
            <div class="wbo-mp-row${isCurrent ? ' is-selected' : ''}${ownerName && rowSub ? ' wbo-mp-character-row' : ''}">
                <button type="button" class="wbo-mp-row-main" title="${escHtml(rowTitle)}" data-mp-val="${escHtml(optVal)}" data-mp-world="${escHtml(b.realName)}">
                    <span class="wbo-mp-row-text">
                        <span class="wbo-mp-row-title">${escHtml(rowTitle)}</span>
                        ${rowSub ? `<span class="wbo-mp-row-sub${inlineSub ? ' is-inline' : ''}"${ownerName ? ` data-wbo-book-label="${escHtml(rowSub)}" title="${escHtml(rowSub)}"` : ''}>${escHtml(rowSub)}</span>` : ''}
                    </span>
                </button>
                <div class="wbo-mp-row-actions">
                    ${showMatch ? '<span class="wbo-s2-badge is-search-match">搜索匹配到的世界书</span>' : ''}
                    ${showOrigin ? `<span class="wbo-s2-badge is-search-origin">${escHtml(b.__origin)}</span>` : ''}
                    ${showChar ? '<span class="wbo-s2-badge is-current-char">当前角色</span>' : ''}
                    ${isCurrent ? '<span class="wbo-s2-badge is-editing" data-wbo-ui="1" data-wbo-editing-badge="1">当前编辑</span>' : ''}
                    ${isGlobal && !inGlobalSection ? '<span class="wbo-s2-badge is-global" data-wbo-global-badge="1">已全局</span>' : ''}
            <button type="button" class="wbo-mp-pin-btn${isPinned ? ' is-pinned' : ''}" data-mp-pin="${escHtml(b.realName)}" title="${isPinned ? '取消收藏' : '收藏世界书'}" aria-pressed="${isPinned ? 'true' : 'false'}"><svg width="14" height="14" viewBox="0 0 24 24" fill="${isPinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z"/></svg></button>
                </div>
            </div>
        `;
    };

    // The chat character's own books stay pinned above every pill, like the desktop picker.
    const getMobileCurrentCharBooks = () => {
        const avatar = getCurrentCharacterAvatar();
        if (!avatar || (externalGroupMode && _latestSettings.pinCurrentChatCharBookInEditor === false)) return [];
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
        listEl.querySelectorAll('.wbo-mp-row').forEach((row) => {
            if (leader.contains(row)) return;
            const world = row.querySelector('[data-mp-world]')?.getAttribute('data-mp-world');
            if (world && names.has(world)) row.remove();
        });
    };

    // Keep the exact filtered order for local re-expansion, including synthetic sections.
    const sectionBooks = new Map();
    const dirtySections = new Set();
    const refreshPinnedOrder = () => {
        if (!dirtySections.size) return;
        // Never reorder an array still being consumed by a tail queue.
        for (const sec of dirtySections) {
            sec.books = [...sec.books].sort((a, b) => Number(!!b.isPinned) - Number(!!a.isPinned));
            if (sectionBooks.has(sec.id)) sectionBooks.set(sec.id, sec.books);
        }
        dirtySections.clear();
        if (sectionBooks.has(SPECIAL_GROUPS.PINNED)) {
            const mounted = new Set(getMobileGlobalBooks().map(b => b.realName));
            sectionBooks.set(SPECIAL_GROUPS.PINNED, getPinnedBooks().filter(b => !mounted.has(b.realName)));
        }
    };
    const updateLocalLimitStats = () => {
        if (!isDiagnosticSnapshotEnabled() || searchQuery.trim()) return;
        const heads = listEl.querySelectorAll('[data-mp-toggle]');
        const collapsed = [...heads].filter(head => head.getAttribute('aria-expanded') === 'false').length;
        const mobile = isNativeMobileSelectMode();
        noteDropdownLimitStats({
            raw: _latestSettings?.allGroupsExpandLimit, mobile, listEl,
            resolved: allGroupsExpandLimit(_latestSettings, { mobile, tablet: isTabletViewport() }),
            stats: { sections: heads.length, collapsed, expanded: heads.length - collapsed },
        });
    };
    const getMobileDrilldownGroupBooks = (gid) => {
        if (gid === SPECIAL_GROUPS.PINNED) return getPinnedBooks();
        if (gid === EDITOR_GLOBALS_GROUP_ID) return getMobileGlobalBooks();
        const sec = sections.find((s) => s.id === gid);
        return sec ? sec.books : [];
    };
    const buildMobileDrilldownGroups = () => {
        const out = [];
        const globals = getMobileGlobalBooks();
        const pinned = getPinnedBooks();
        if (globals.length >= 3) out.push({ id: EDITOR_GLOBALS_GROUP_ID, name: GLOBALS_LABEL, count: globals.length });
        if (pinned.length > 0) out.push({ id: SPECIAL_GROUPS.PINNED, name: '已收藏', count: pinned.length });
        for (const sec of sections) {
            if (!sec.books?.length) continue;
            out.push({ id: sec.id, name: sec.name, count: sec.books.length });
        }
        return out;
    };
    const drilldownCtrl = drilldownMode
        ? createDrilldownController({ scope: 'editor', groups: buildMobileDrilldownGroups() })
        : null;

    const renderList = ({ restore = true, opening = false } = {}) => {
        sectionBooks.clear();
        refreshPinnedOrder();
        if (!listEl || pickerClosed) return;
        characterFits?.cancel();
        rows?.cancel();
        cancelSectionRowQueues();
        clearTimeout(viewScrollTimer);
        scroll.reset();
        mountedForList = mountedGlobalsForRender();
        editingForList = leading?.name || editingWorldForRender();
        if (restore && !searchQuery.trim() && shouldRememberScroll()) {
            const key = viewScrollKey();
            const saved = Number(_dropdownMemory.scrollTopByGroup[key]) || 0;
            const last = _dropdownMemory.editorAnchor;
            const anchor = opening && last?.groupId === key && last.name === editingForList ? last : null;
            pendingScroll = { key, saved, anchor };
            const target = opening && priorityRow(selectEl, pendingScroll);
            if (target) pendingScroll.priority = { name: target.name, offset: target.offset };
        } else if (!shouldRememberScroll()) {
            pendingScroll = null;
            listEl.scrollTop = 0;
        }
        const pickerBatchSize = isLowMemMobile() ? 20 : 24;
        const startRows = initial => createPickerRows(listEl, initial, (list, added) => {
            if (pendingScroll) restoreViewScroll(added);
            syncMobileEditorCharacterRows(list, added);
        }, () => { restoreViewScroll(); updateLocalLimitStats(); syncCharacterFitPause(); }, { batchSize: pickerBatchSize, priority: pendingScroll?.priority });
        listEl.dataset.wboActivePill = String(activePillId || '');
        const q = searchQuery.trim().toLowerCase();
        const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
        const hideDdBackbar = () => {
            if (!ddBackbarEl) return;
            ddBackbarEl.hidden = true;
            ddBackbarEl.textContent = '';
        };
        if (drilldownMode && drilldownCtrl) {
            if (!q) drilldownCtrl.resetSearchScope();
            const dirGroups = buildMobileDrilldownGroups();
            const ddState = drilldownCtrl.syncGroups(dirGroups);
            applyDrilldownHostClasses(popover, ddState.view, Boolean(q));
            const handleDrilldownBack = () => {
                if (searchQuery) {
                    searchQuery = '';
                    if (searchInput instanceof HTMLInputElement) searchInput.value = '';
                }
                drilldownCtrl.backToDirectory();
                renderList({ restore: false });
            };
            if (!q && ddState.view === 'directory') {
                hideDdBackbar();
                listEl.replaceChildren();
                const dirEl = renderDrilldownDirectory(dirGroups, {
                    onSelectGroup: (gid) => {
                        drilldownCtrl.enterGroup(gid);
                        renderList({ restore: false });
                    },
                });
                listEl.appendChild(dirEl);
                capList({ isolated: false });
                syncCharacterFitPause();
                return;
            }
            if (ddState.view === 'group' && ddState.groupId && (!q || !ddState.searchAll)) {
                const grp = drilldownCtrl.getGroup(ddState.groupId);
                const groupBooks = getMobileDrilldownGroupBooks(ddState.groupId);
                const filtered = q
                    ? groupBooks.filter((book) => matchesPickerSearch(book.searchableText || book.realName, searchQuery))
                    : groupBooks;
                rows = startRows(24);
                listEl.replaceChildren();
                renderDrilldownBackbar({
                    bar: ddBackbarEl,
                    title: grp?.name || ddState.groupId,
                    count: filtered.length,
                    showSearchAll: Boolean(q),
                    searchAllActive: false,
                    onBack: handleDrilldownBack,
                    onSearchAll: () => {
                        drilldownCtrl.setSearchAll(true);
                        renderList({ restore: false });
                    },
                });
                if (ddBackbarEl) ddBackbarEl.hidden = false;
                if (filtered.length === 0) {
                    const empty = document.createElement('div');
                    empty.className = 'wbo-empty-hint';
                    empty.textContent = '无匹配世界书';
                    listEl.appendChild(empty);
                } else {
                    const secWrap = document.createElement('div');
                    secWrap.className = 'wbo-mp-sec wbo-mp-bare-sec';
                    secWrap.innerHTML = `<div class="wbo-mp-sec-body">${rows.html(filtered, (b) => renderMpRowHtml(b, { inGlobalSection: ddState.groupId === EDITOR_GLOBALS_GROUP_ID }))}</div>`;
                    listEl.appendChild(secWrap);
                    rows.mount();
                }
                capList({ isolated: true, search: Boolean(q) });
                syncCharacterFitPause();
                return;
            }
        }
        hideDdBackbar();
        if (q) {
            rows = startRows(24);
            // Search across every group so favorites / globals pills never come up empty.
            const matchesTokens = (book) => matchesPickerSearch(book.searchableText || book.realName, searchQuery);
            const originOf = (book) => bookGroupLabel(_latestClassification?.byName?.get(book.realName));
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
                capList({ search: true });
                return;
            }
            if (matched.length === 1) {
                listEl.innerHTML = `<div class="wbo-mp-sec wbo-mp-bare-sec"><div class="wbo-mp-sec-body">${renderMpRowHtml({ ...matched[0], __searchMatch: true })}</div></div>`;
                capList({ search: true });
                return;
            }
            listEl.innerHTML = `
                <div class="wbo-mp-sec">
                    <button type="button" class="wbo-mp-sec-head is-static" aria-expanded="true">
                        <span class="wbo-group-name">搜索匹配到的世界书</span>
                        <span class="wbo-group-count">${matched.length}</span>
                    </button>
                    <div class="wbo-mp-sec-body">${rows.html(matched, renderMpRowHtml)}</div>
                </div>
            `;
            rows.mount();
            capList({ search: true });
            syncCharacterFitPause();
            return;
        }

        const isIsolated = !q && activePillId !== SPECIAL_GROUPS.ALL;

        // Mounted globals get their own foldable section (3+), above the favorites and groups.
        const globals = getMobileGlobalBooks();
        const mobileGlobalBooks = leading ? globals.filter(book => !leading.character(book)) : globals;
        const mobileGlobalNames = new Set(mobileGlobalBooks.map((book) => book.realName));
        const hasMobileGlobalSection = globals.length >= 3 && mobileGlobalBooks.length > 0;
        if (hasMobileGlobalSection) sectionBooks.set(EDITOR_GLOBALS_GROUP_ID, mobileGlobalBooks);
        const globalsCollapsed = (() => {
            if (!hasMobileGlobalSection) return true;
            // v2.35.235: entering a pill only force-expands the pill that was clicked. In a
            // single-group view every other block is collapsed unless the user explicitly
            // expanded it before (saved single value === false).
            const globalsViewKey = mobileGlobalsFoldKey(activePillId);
            const savedGlobalsFold = readDropdownGroupFold(globalsViewKey, { isolated: isIsolated });
            return !q && (isIsolated
                ? (activePillId === EDITOR_GLOBALS_GROUP_ID
                    ? isDropdownGroupCollapsed(EDITOR_GLOBALS_GROUP_ID, { isolated: true, activePill: activePillId })
                    : savedGlobalsFold !== false)
                : savedGlobalsFold !== false);
        })();
        const renderGlobalsSectionHtml = (collapsed) => {
            if (!hasMobileGlobalSection) return '';
            return `
                <div class="wbo-mp-sec${collapsed ? ' is-collapsed' : ''}" data-mp-globals-sec="1">
                    <button type="button" class="wbo-mp-sec-head${q ? ' is-static' : ''}" data-mp-toggle="${EDITOR_GLOBALS_GROUP_ID}" aria-expanded="${!collapsed}">
                        ${q ? '<span class="wbo-mp-dot-ind">•</span>' : `<i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i>`}
                        <span class="wbo-group-name">${GLOBALS_LABEL}</span>
                        <span class="wbo-group-count">${mobileGlobalBooks.length}</span>
                    </button>
                    ${collapsed ? '' : `<div class="wbo-mp-sec-body">${rows.html(mobileGlobalBooks, b => renderMpRowHtml(b, { inlineSub: true, inGlobalSection: true }))}</div>`}
                </div>
            `;
        };

        const matchingBare = bareBooks.filter((book) =>
            (!isIsolated || mobileGlobalNames.has(book.realName) || leading?.cross === book.realName)
            && (!hasMobileGlobalSection || !mobileGlobalNames.has(book.realName)));
        if (externalGroupMode && !hasMobileGlobalSection) {
            const rank = new Map([...mountedForList].map((name,i) => [name,i]));
            matchingBare.sort((a,b) => (rank.get(a.realName) ?? Infinity) - (rank.get(b.realName) ?? Infinity));
        }
        const renderLeadingSections = expanded => {
            const initial = pickerRestoreBudget(opening && pendingScroll, globalsCollapsed ? [] : mobileGlobalBooks, matchingBare, expanded);
            rows = startRows(initial);
            const globalsHtml = renderGlobalsSectionHtml(globalsCollapsed);
            const bareHtml = matchingBare.length > 0
                ? `<div class="wbo-mp-sec wbo-mp-bare-sec"><div class="wbo-mp-sec-body">${rows.html(matchingBare, renderMpRowHtml)}</div></div>`
                : '';
            const prefix = globalsHtml + bareHtml;
            return externalGroupMode && prefix && expanded.length
                ? prefix + '<hr class="wbo-ext-group-divider" role="presentation">' : prefix;
        };

        if (activePillId === SPECIAL_GROUPS.PINNED) {
            const allPinned = getPinnedBooks();
            const pinned = allPinned.filter(book => !mobileGlobalNames.has(book.realName) && !leading?.character?.(book));
            const hiddenByGlobals = Math.max(0, allPinned.length - pinned.length);
            const hint = hiddenByGlobals > 0 ? `另有 ${hiddenByGlobals} 本已在「全局」中` : '';
            const pinnedFold = readDropdownGroupFold(SPECIAL_GROUPS.PINNED, { isolated: isIsolated }); const collapsed = !q && pinnedFold !== false;
            // Count = rows actually rendered here. A favorite that lives in 全局世界书 is not
            // repeated in this block, so the head must not claim the raw pin count.
            // v2.35.235: the difference hint lives in the head only. An empty body gets a
            // neutral line, never a second copy of "已在「全局世界书」中".
            // 248 / ③: body 永不为空 —— 收藏全在全局块里时给一行中性提示（R7）。
            sectionBooks.set(SPECIAL_GROUPS.PINNED, pinned);
            const leadingHtml = renderLeadingSections([{ books: pinned, collapsed }]);
            const favoritesBody = collapsed ? '' : pinned.length > 0
                ? rows.html(pinned, renderMpRowHtml)
                : `<div class="wbo-mp-sec-hint wbo-favorites-only-globals">${hiddenByGlobals} 本已在「全局」中</div>`;
            // 信息只出现一次：body 为空且展开时由 body 那一行承担；折叠/有行时才放回标题栏。
            const headNote = hint && (pinned.length > 0 || collapsed)
                ? `<span class="wbo-dd-group-note" title="${escHtml(hint)}">${escHtml(hint)}</span>`
                : '';
            const favoritesHtml = allPinned.length > 0
                ? `<div class="wbo-mp-sec${collapsed ? ' is-collapsed' : ''}"><button type="button" class="wbo-mp-sec-head" data-mp-toggle="${SPECIAL_GROUPS.PINNED}" aria-expanded="${!collapsed}"><i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i><span class="wbo-group-name">★ 已收藏</span><span class="wbo-group-count">${pinned.length}</span>${headNote}</button>${collapsed ? '' : `<div class="wbo-mp-sec-body">${favoritesBody}</div>`}</div>`
                : '<div class="wbo-empty-hint">暂无收藏世界书，点击行右侧 ☆ 可收藏</div>';
            listEl.innerHTML = leadingHtml + favoritesHtml;
            pinCurrentCharRows();
            rows.mount();
            listEl.dataset.wboCapSig = '';
            // Pinned is a synthetic block and returns before the common tail; it still needs
            // the §44/§46 fit or reopening it keeps the collapsed one-row height.
            capList({ isolated: true });
            syncCharacterFitPause();
            restoreViewScroll();
            if (isDiagnosticSnapshotEnabled()) {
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
            }
            popover._wboRefreshSurface?.();
            return;
        }

        // 「全部」视图：前 N 组分展开条目，其余只留一行分组栏（零条目 DOM），靠滚动继续往下看。
        const expandLimit = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
        let sectionIndex = 0;
        const mpLimitStats = { sections: 0, expanded: 0, collapsed: 0 };
        const preparedSections = [];
        for (const sec of sections) {
            if (isIsolated && sec.id !== activePillId) continue;
            const books = sec.books;
            if (!books.length) continue;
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
            }
            sectionBooks.set(sec.id, books);
            preparedSections.push({ sec, books, collapsed });
        }

        const leadingHtml = renderLeadingSections(preparedSections);
        const secHtml = preparedSections.map(({ sec, books, collapsed }) => {
            const rowsHtml = collapsed ? '' : rows.html(books, renderMpRowHtml);
            return `
                <div class="wbo-mp-sec${collapsed ? ' is-collapsed' : ''}${sec.id === SPECIAL_GROUPS.CHARACTER ? ' wbo-mp-char-sec' : ''}">
                    <button type="button" class="wbo-mp-sec-head${q ? ' is-static' : ''}" data-mp-toggle="${escHtml(sec.id)}" aria-expanded="${!collapsed}">
                        ${q ? '<span class="wbo-mp-dot-ind">•</span>' : `<i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i>`}
                        <span class="wbo-group-name">${escHtml(sec.name)}</span>
                        <span class="wbo-group-count">${books.length}</span>
                    </button>
                    ${collapsed ? '' : `<div class="wbo-mp-sec-body">${rowsHtml}</div>`}
                </div>
            `;
        }).join('');

        const html = leadingHtml + secHtml;
        listEl.innerHTML = html || '<div class="wbo-empty-hint">无匹配世界书</div>';
        // 顺序（卡顿 M1）：先把「当前角色」块插好，再量高度。
        // 原来是 applyPickerListCap 量完 → pinCurrentCharRows 又 prepend/remove 一遍，
        // 量到的是"变之前"的布局，第一次打开的高度会差一行。
        pinCurrentCharRows();
        disposeListAffordance = installListScrollAffordance(listEl) || disposeListAffordance;
        // 用户 2026-11-30：选了 3 组就该"只看得到约 3 组"，其余靠滚。
        // 折叠组只有一行（约 40-56px），8 行照样塞满一屏，所以这里按"分组数"直接限高。
        capList({ isolated: isIsolated });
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

        rows.mount();
        syncCharacterFitPause();
    };

    const selectOptionValue = (name, record, lockedVal = null) => {
        saveViewScrollNow();
        // WHY: world_names can reorder between the write and the host's next-frame change.
        const clear = name === null;
        const prior = pendingSelection.get(selectEl);
        const previous = prior?.previous ?? (selectEl.value ? selectEl.selectedOptions[0]?.textContent.trim() : '');
        const ticket = { name, clear, previous, lockedVal, generation: ++selectionGeneration };
        pendingSelection.set(selectEl, ticket);
        const current = () => pendingSelection.get(selectEl) === ticket && selectEl.isConnected;
        if (record) Object.assign(record, { ticket: 'issued', generation: ticket.generation, path: clear ? 'clear' : 'select' });
        const resync = () => {
            const applying = _isApplying;
            setIsApplying(true);
            try {
                syncSelectOptionsWithLiveWorldNames(selectEl, _editorDetachedMap);
            } finally {
                _editorSelectObserver?.takeRecords();
                setIsApplying(applying);
            }
        };
        const cancel = reason => {
            if (record) record.identity = reason;
            if (pendingSelection.get(selectEl) !== ticket) return;
            if (selectEl.isConnected && reason !== 'superseded') {
                resync();
                const rollback = previous ? uniqueWorldValue(previous) : '';
                if (current() && rollback !== null && matchesOption(selectEl, rollback, previous)) selectEl.value = rollback;
            }
            if (pendingSelection.get(selectEl) === ticket) pendingSelection.delete(selectEl);
            if (selectEl.isConnected) syncMobileEditorTriggerLabel();
        };
        if (!clear) ensureEditorOptionAttached(name);
        const lockedMatch = !clear && lockedVal !== null && lockedVal !== '' && matchesOption(selectEl, lockedVal, name) ? lockedVal : null;
        const val = clear ? '' : (lockedMatch ?? uniqueWorldValue(name));
        if (record) record.mapping = clear ? 'clear' : val === null ? 'missing' : 'live';
        if (!current()) return cancel('stale');
        if (val === null || !matchesOption(selectEl, val, name)) {
            if (val !== null) resync();
            if (!current()) return cancel('stale');
            if (val === null || !matchesOption(selectEl, val, name)) {
                cancel('unavailable');
                closePicker();
                return;
            }
        }
        selectEl.value = val;
        if (record) record.attached = true;
        syncMobileEditorTriggerLabel();
        closePicker();
        const triggerHostChange = () => {
            if (record) Object.assign(record, { ticket: pendingSelection.get(selectEl) === ticket ? 'current' : 'stale',
                connected: selectEl.isConnected, valueMatches: selectEl.value === val });
            if (!current()) return cancel('stale');
            const resolved = ticket.clear ? '' : uniqueWorldValue(ticket.name);
            const value = ticket.clear ? '' : (resolved !== null ? resolved
                : (ticket.lockedVal !== null && ticket.lockedVal !== '' && matchesOption(selectEl, ticket.lockedVal, ticket.name) ? ticket.lockedVal : null));
            if (selectEl.value !== val && selectEl.value !== value) return cancel('superseded');
            if (value === null) return cancel('missing-or-ambiguous');
            const moved = value !== val;
            if (moved && !matchesOption(selectEl, value, name)) resync();
            if (!current() || !matchesOption(selectEl, value, name)) return cancel('option-mismatch');
            if (moved) selectEl.value = value;
            if (selectEl.value !== value || (moved && uniqueWorldValue(name) !== value)) return cancel('changed');
            pendingSelection.delete(selectEl);
            if (record) record.identity = moved ? 'relocated' : 'matched';
            const $ = globalThis.jQuery;
            if (record) record.changes++;
            if ($) {
                $(selectEl).trigger('change');
                $(selectEl).trigger('change.select2');
            } else {
                selectEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
        };
        if (typeof globalThis.requestAnimationFrame === 'function') {
            globalThis.requestAnimationFrame(triggerHostChange);
        } else {
            setTimeout(triggerHostChange, 0);
        }
    };

    popover.querySelector('#wbo-mp-clear')?.addEventListener('click', () => selectOptionValue(null, beginPickerGesture('mobile', 'clear')));

    const dragged = createListScrollGuard(listEl, hostDialogLifecycle.signal, scroll);
    bindControlTaps(document, pillsEl, listEl, (button, action, record) => {
        if (action === 'pin') togglePin(button);
        else if (action === 'val') selectBook(button, record);
        else if (action === 'toggle') toggleSection(button);
        else if (action === 'pill') switchPill(button);
    }, hostDialogLifecycle.signal, { dragged, restore: scroll, trace: action => beginPickerGesture('mobile', action) });

    function switchPill(btn) {
        saveViewScrollNow();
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
        const keepPillLeft = pillsEl ? pillsEl.scrollLeft : _dropdownMemory.pillBarScrollLeft;
        _dropdownMemory.pillBarScrollLeft = Math.max(0, keepPillLeft);
        if (renderPills({ refreshSurface: false })) {
            restorePillBarScroll(keepPillLeft);
            restorePillBarNextFrame(keepPillLeft);
        }
        renderList();
    }

    // S7: debounce per-view scroll memory; closePicker flushes the last position.
    let viewScrollTimer = null;
    listEl?.addEventListener('scroll', () => {
        clearTimeout(viewScrollTimer);
        viewScrollTimer = setTimeout(() => {
            viewScrollTimer = null;
            saveViewScrollNow();
        }, 150);
    }, { passive: true });

    function toggleSection(toggleBtn) {
        scroll.reset();
        if (searchQuery.trim()) return;
        const gid = toggleBtn.getAttribute('data-mp-toggle');
        if (!gid) return;
        characterFits?.cancel();
        const secEl = toggleBtn.closest('.wbo-mp-sec');
        const wasCollapsed = Boolean(secEl?.classList.contains('is-collapsed'));
        // Rendering and clicking must use the same store for this view (v2.35.233).
        const foldIsolated = activePillId !== SPECIAL_GROUPS.ALL;
        const foldKey = gid === EDITOR_GLOBALS_GROUP_ID
            ? mobileGlobalsFoldKey(activePillId)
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
            // Empty favorites move their explanation between the heading and body.
            refreshPinnedOrder();
            if (!sectionBooks.get(gid)?.length) {
                renderList({ restore: false });
                capInfo = listEl._wboCapInfo;
                scrollAfterToggle(freshToggle());
                return;
            }
            if (willCollapse) {
                secEl._wboSectionRows?.cancel?.();
                if (secEl._wboSectionRows) {
                    sectionRowQueues.delete(secEl._wboSectionRows);
                    secEl._wboSectionRows = null;
                }
                syncCharacterFitPause();
                secEl.classList.add('is-collapsed');
                bodyNow?.remove();
            } else {
                secEl.classList.remove('is-collapsed');
                if (!bodyNow) {
                    const books = sectionBooks.get(gid) || [];
                    const renderRow = gid === EDITOR_GLOBALS_GROUP_ID
                        ? book => renderMpRowHtml(book, { inlineSub: true, inGlobalSection: true })
                        : renderMpRowHtml;
                    const wrap = document.createElement('div');
                    wrap.className = 'wbo-mp-sec-body';
                    if (books.length > 24) {
                        secEl._wboSectionRows?.cancel?.();
                        const secBatchSize = isLowMemMobile() ? 20 : 24;
                        const secQueue = createPickerRows(wrap, 24, (_container, added) => {
                            syncMobileEditorCharacterRows(listEl, added);
                        }, () => {
                            updateLocalLimitStats();
                            sectionRowQueues.delete(secQueue);
                            if (secEl._wboSectionRows === secQueue) secEl._wboSectionRows = null;
                            syncCharacterFitPause();
                        }, { batchSize: secBatchSize, scrollList: listEl });
                        wrap.innerHTML = secQueue.html(books, renderRow);
                        secEl.appendChild(wrap);
                        secEl._wboSectionRows = secQueue;
                        sectionRowQueues.add(secQueue);
                        secQueue.mount();
                    } else {
                        wrap.innerHTML = books.map(book => renderRow(book)).join('');
                        secEl.appendChild(wrap);
                    }
                }
            }
            toggleBtn.setAttribute('aria-expanded', String(!willCollapse));
            syncChevronIcon(toggleBtn.querySelector('.wbo-chevron'), willCollapse ? 'right' : 'down');
            listEl.dataset.wboCapSig = '';
            capInfo = capList({
                isolated: activePillId !== SPECIAL_GROUPS.ALL,
                collapsed: willCollapse,
            });
            syncCharacterFitPause();
            updateLocalLimitStats();
            scrollAfterToggle(toggleBtn);
            return;
        }
        renderList({ restore: false });
        // 回退分支（整表重建）保持同样的行为：折叠不滚、展开按 CAP 决定是否贴顶。
        capInfo = listEl._wboCapInfo;
        scrollAfterToggle(freshToggle());
        return;
    }

    function togglePin(pinBtn) {
        const pinWorld = pinBtn.getAttribute('data-mp-pin') || '';
        if (pinWorld) {
            const nextPinned = toggleWorldPinFromNative(pinWorld);
            for (const b of bareBooks) {
                if (b.realName === pinWorld) b.isPinned = nextPinned;
            }
            for (const sec of sections) {
                for (const b of sec.books) {
                    if (b.realName === pinWorld) {
                        b.isPinned = nextPinned;
                        dirtySections.add(sec);
                    }
                }
            }
            const favoritesHead = listEl.querySelector(`[data-mp-toggle="${SPECIAL_GROUPS.PINNED}"]`);
            const favoritesSec = favoritesHead?.closest('.wbo-mp-sec');
            const favoritesExpanded = Boolean(favoritesSec && !favoritesSec.classList.contains('is-collapsed')
                && favoritesHead.getAttribute('aria-expanded') !== 'false');
            if (activePillId !== SPECIAL_GROUPS.PINNED && !favoritesExpanded) {
                for (const btn of listEl.querySelectorAll('[data-mp-pin]')) {
                    if (btn.getAttribute('data-mp-pin') !== pinWorld) continue;
                    btn.classList.toggle('is-pinned', nextPinned);
                    btn.title = nextPinned ? '\u53d6\u6d88\u6536\u85cf' : '\u6536\u85cf\u4e16\u754c\u4e66';
                    btn.setAttribute('aria-pressed', String(nextPinned));
                    btn.querySelector('svg')?.setAttribute('fill', nextPinned ? 'currentColor' : 'none');
                }
                if (favoritesHead) {
                    const mobileGlobalNames = new Set(getMobileGlobalBooks().map((b) => b.realName));
                    const pinnedCount = getPinnedBooks().filter((b) => !mobileGlobalNames.has(b.realName)).length;
                    const countEl = favoritesHead.querySelector('.wbo-group-count');
                    if (countEl) countEl.textContent = String(pinnedCount);
                }
                renderPills({ refreshSurface: false });
                restorePillBarNextFrame();
                return;
            }
            const prevTop = listEl.scrollTop;
            renderPills();
            restorePillBarNextFrame();
            saveViewScrollNow();
            renderList();
            listEl.scrollTop = prevTop;
            listEl._wboSyncStickyHeadOcclusionNow?.();
        }
    }

    function selectBook(rowBtn, record) {
        const realName = (rowBtn.getAttribute('data-mp-world') || '').trim();
        if (!realName) return;
        const lockedVal = rowBtn.getAttribute('data-mp-val');
        if (shouldRememberScroll() && listEl) rememberEditorListAnchor(realName, rowBtn.closest('.wbo-mp-row'), listEl, activePillId);
        selectOptionValue(realName, record, lockedVal);
    }

    if (searchInput instanceof HTMLInputElement) {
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
        bindPickerSearch(searchInput, (query, immediate) => {
            if (pickerClosed) return;
            clearTimeout(searchTimer);
            characterFits?.cancel();
            rows?.cancel();
            cancelSectionRowQueues();
            scroll.reset();
            searchQuery = query;
            if (immediate) renderList();
            else searchTimer = setTimeout(renderList, 80);
        });
    }

    overlay._wboCancelBookRows = () => {
        characterFits?.cancel();
        rows?.cancel();
        cancelSectionRowQueues();
    };
    overlay._wboRefreshBooks = () => {
        readPickerBooks();
        if (!externalGroupMode && ![SPECIAL_GROUPS.PINNED, EDITOR_GLOBALS_GROUP_ID].includes(activePillId)
            && !sections.some(sec => sec.id === activePillId)) {
            activePillId = SPECIAL_GROUPS.ALL;
        }
        if (!externalGroupMode) renderPills({ refreshSurface: false });
        renderList();
    };
    if (!externalGroupMode) renderPills({ refreshSurface: false });
    renderList({ opening: true });
    // 胶囊行刚重建，等它拿到宽度后再恢复横向位置（不要在首帧前，否则会被夹成 0）。
    if (!externalGroupMode) restorePillBarNextFrame();
    searchInput?.addEventListener('input', scroll.reset, { signal: hostDialogLifecycle.signal });
}
