/**
 * Primary & cloned global Select2 worldbook dropdown enhancer
 * (sticky heading/row occlusion clipping, synthetic global/favorites sections,
 * group pills, fold controls, and desktop fit).
 *
 * Extracted from src/native-filter.js with behavior preserved.
 */
import { ACTIVE_GLOBALS_LABEL, bookGroupLabel, groupLabel } from '../worldbook-labels.js';
import {
    SPECIAL_GROUPS,
    allGroupsExpandLimit,
    getEffectiveHiddenGroupIds,
    shouldRevealAllExcludedGroups,
    orderSectionsForExternalDropdown,
} from '../core.js';
import {
    getActiveGlobalWorldSet,
    getCurrentCharacterAvatar,
    getPowerUserSettings,
} from '../host.js';
import { pushCrumb } from '../core/crumbs.js';
import { enforceSelect2GroupOrder } from './dropdown-order.js';
import { pushDiagTrace, recordStickyProbe } from './diagnostics.js';
import { installGlobalScrollOcclusion } from './scroll-occlusion.js';
import { viewportBatch } from './hydration-viewport.js';
import { bindControlTaps, pillRestoreTask } from './picker-controls.js';
import {
    ensureDropdownSurface,
    readDropdownBackground,
    resolveDropdownNode,
    syncDropdownTypography,
} from './bar-mount.js';
import {
    captureSelect2Fold,
    measureFoldRows,
    sampleFoldIcon,
    syncFoldControl,
    trackFoldState,
} from './fold-control.js';
import {
    groupCountsByName,
    groupsFromHeads,
    groupsFromSections,
    groupsRawFromSections,
} from './group-source.js';
import {
    ACTIVE_GLOBAL_SECTION_ID,
    SEARCH_MATCHES_GROUP_ID,
    _activeGlobalPillId,
    _diag,
    _latestClassification,
    _latestSettings,
    _openGlobalDropdownCleanups,
    _sessionGlobalPillId,
    bindDrawerSafeBubbleGuard,
    bindSelect2PinHandlers,
    cleanupOpenGlobalDropdown,
    customSelect2Matcher,
    ensureSelect2RowsHavePinBtn,
    getPrimaryGlobalSelectEl,
    isGlobalSelectElement,
    isTabletViewport,
    matchesGlobalDropdownGroup,
    mountedGlobalsForRender,
    renderSelect2OptionResult,
    nextDropdownHostSeq,
    nextGlobalSelectInstanceId,
    setActiveGlobalPillId,
    setSessionGlobalPillId,
    syncSplitGlobalSearch,
    updateDropdownInstance,
} from './runtime-state.js';
import {
    isExternalDropdownGroupMode,
    resolveExternalGroupId,
    resolveFastExternalGlobalGroupId,
} from './external-group-filter.js';
import {
    DRILLDOWN_ENABLED_GROUP_ID,
    applyDrilldownHostClasses,
    clearDrilldownHostClasses,
    createDrilldownController,
    isDrilldownDropdownGroupMode,
    matchesDrilldownGroup,
    readDrilldownView,
    renderDrilldownBackbar,
    renderDrilldownDirectory,
} from './drilldown-controller.js';
import {
    _dropdownMemory,
    isDropdownGroupCollapsed,
    manualFoldSet,
    readDropdownGroupFold,
    setDropdownGroupCollapsed,
} from './fold-state.js';
import { watchGlobalRail } from './global-rail-fit.js';
import { applyDesktopResultsFit, capTextBadges } from './picker-height.js';
import {
    collectRowGeometry,
    createDropdownFilterBar,
    desktopGeometrySafe,
    ensureDropdownBar,
    ensureDropdownInstanceId,
    findScrollableListEl,
    fitBookLabels,
    isDiagnosticSnapshotEnabled,
    recordDropdownSnapshot,
    scheduleOpenSnapshot,
    storeDropdownBarCheck,
} from './dropdown-bar.js';
import {
    createHostWorldbookSurfaceReference,
    getOutsideDropdownPalette,
    syncWorldbookPickerFont,
} from './enhanced-theme.js';

function foldStateFor(gid) {
    const isolated = _activeGlobalPillId !== SPECIAL_GROUPS.ALL;
    const saved = readDropdownGroupFold(gid, { isolated });
    if (saved !== undefined) return Boolean(saved);
    if (isolated && gid === _activeGlobalPillId) return false;
    return gid === ACTIVE_GLOBAL_SECTION_ID || gid === SPECIAL_GROUPS.PINNED;
}

// WHY: Only mixed results need an origin label. A normal section already names the group.
const showGroupPill = (name, mounted) => mounted || _activeGlobalPillId === SPECIAL_GROUPS.PINNED
    || (_activeGlobalPillId === SPECIAL_GROUPS.ALL && Boolean(_latestClassification?.byName.get(name)?.isPinned));

// Select2 runs its first query before the open enhancer, and subsequent queries
// while it is live. Keep the primary and any cloned selects independent.
const activeAtOpen = new WeakMap();
function inGlobalBlock(select, state, name) {
    const sessionSet = activeAtOpen.get(select);
    if (sessionSet) return sessionSet.has(name);
    if (state?.element) return Boolean(state.element.selected);
    if (state?.selected !== undefined) return Boolean(state.selected);
    return select === getPrimaryGlobalSelectEl() ? mountedGlobalsForRender().has(name) : false;
}

export function globalSelect2Matcher(params, data, select = data.element?.parentElement) {
    // Searching must look across every group, not only inside the active pill: the hits are
    // regrouped afterwards into 「搜索匹配到的世界书」.
    const term = String(params?.term ?? '').trim();
    if (term) return customSelect2Matcher(params, data);
    const name = String(data.text ?? '').trim();
    const meta = _latestClassification?.byName?.get(name);
    if (isDrilldownDropdownGroupMode(_latestSettings)) {
        const ddState = readDrilldownView('global');
        if (ddState.view !== 'group' || !ddState.groupId) return null;
        if (ddState.groupId === DRILLDOWN_ENABLED_GROUP_ID) {
            return inGlobalBlock(select, data, name) ? customSelect2Matcher(params, data) : null;
        }
        return matchesDrilldownGroup(meta, name, ddState.groupId)
            ? customSelect2Matcher(params, data) : null;
    }
    const targetPillId = isExternalDropdownGroupMode(_latestSettings)
        ? resolveFastExternalGlobalGroupId()
        : _activeGlobalPillId;
    return inGlobalBlock(select, data, name) || matchesGlobalDropdownGroup(meta, targetPillId)
        ? customSelect2Matcher(params, data) : null;
}

const GLOBAL_VISIBLE_TEMPLATE_QUOTA = 32;
const GLOBAL_SYNC_DECOR_LIMIT = 32;
const GLOBAL_HYDRATE_BATCH = 28;
let _globalTemplateVisibleCount = 0;
let _globalTemplateResetQueued = false;

export function resetGlobalOptionTemplateQuota() {
    _globalTemplateVisibleCount = 0;
    _globalTemplateResetQueued = false;
}

function scheduleGlobalTemplateQuotaReset() {
    if (_globalTemplateResetQueued) return;
    _globalTemplateResetQueued = true;
    queueMicrotask(() => {
        _globalTemplateVisibleCount = 0;
        _globalTemplateResetQueued = false;
    });
}

export function globalOptionTemplate(state, defer, select = state.element?.parentElement) {
    const name = String(state.text ?? '').trim();
    const meta = defer && state.id && _latestClassification?.byName.get(name);
    if (meta && globalThis.jQuery) {
        const mounted = inGlobalBlock(select, state, name);
        const gid = mounted ? ACTIVE_GLOBAL_SECTION_ID : _activeGlobalPillId !== SPECIAL_GROUPS.ALL
            ? _activeGlobalPillId : meta.isPinned ? SPECIAL_GROUPS.PINNED : meta.groupId || SPECIAL_GROUPS.UNGROUPED;
        const makeStub = () => {
            const stub = document.createElement('span');
            stub.dataset.wboDeferredWorld = name;
            stub.dataset.wboWorld = name;
            stub.textContent = name;
            return globalThis.jQuery(stub);
        };
        if (foldStateFor(gid) || (!mounted && !matchesGlobalDropdownGroup(meta, _activeGlobalPillId))) {
            return makeStub();
        }
        scheduleGlobalTemplateQuotaReset();
        if (_globalTemplateVisibleCount >= GLOBAL_VISIBLE_TEMPLATE_QUOTA) {
            return makeStub();
        }
        _globalTemplateVisibleCount += 1;
    }
    return renderSelect2OptionResult(state, { showGroupPill: showGroupPill(name, inGlobalBlock(select, state, name)) });
}

export function hydrateGlobalRow(row, globals) {
    const name = row.firstElementChild?.dataset?.wboDeferredWorld;
    if (name && _latestClassification.byName.has(name)) {
        row.innerHTML = renderSelect2OptionResult({ id: name, text: name }, { showGroupPill: showGroupPill(name, globals?.has(name)) }, {});
    }
}

function sameGlobalRows(prev, rows, list) {
    return list.isConnected && rows.length === prev.rows.length
        && rows.every(row => row.parentElement === list && prev.index.nodes.has(row));
}

function indexGlobalRows(rows, sessionActiveGlobals, nameOf, searching) {
    const buckets = new Map(), byName = new Map();
    const pinnedRows = [], mountedRows = [];
    let mountedPinnedCount = 0;
    for (const row of rows) {
        const name = nameOf(row);
        byName.set(name, row);
        if (searching) continue;
        const meta = _latestClassification.byName.get(name);
        if (!meta) continue;
        if (sessionActiveGlobals.has(name)) {
            mountedRows.push(row);
            if (meta.isPinned) mountedPinnedCount++;
        } else if (meta.isPinned) {
            pinnedRows.push(row);
        } else {
            const gid = meta.groupId || SPECIAL_GROUPS.UNGROUPED;
            if (!buckets.has(gid)) buckets.set(gid, []);
            buckets.get(gid).push(row);
        }
    }
    return { buckets, byName, nodes: new Set(rows), pinnedRows, mountedRows, mountedPinnedCount };
}

function syncRowSelected(row, selected) {
    if (!row) return;
    const value = String(selected);
    if (row.getAttribute('aria-selected') !== value) row.setAttribute('aria-selected', value);
    // Select2 4.1 also checks its selected class when handling the next tap.
    if (row.classList.contains('select2-results__option--selectable')
        && row.classList.contains('select2-results__option--selected') !== selected) {
        row.classList.toggle('select2-results__option--selected', selected);
    }
}

/** Decorate the open global Select2 dropdown without changing its options or search field. */
export function enhanceOpenGlobalDropdown(globalSel = getPrimaryGlobalSelectEl()) {
    _diag.lastRenderPath = 'select2-global';
    pushCrumb('下拉:全局打开');
    cleanupOpenGlobalDropdown(globalSel);
    const $ = globalThis.jQuery;
    if (!$ || !isGlobalSelectElement(globalSel) || !_latestClassification) return;
    const isPrimaryGlobal = globalSel === getPrimaryGlobalSelectEl();
    const instanceKey = isPrimaryGlobal
        ? 'primary'
        : (globalSel.dataset.wboGlobalInstance ||= `clone-${nextGlobalSelectInstanceId()}`);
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
    const readRows = () => [...resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)')];
    const rowWorldName = (row) => {
        if (row._wboWorldName) return row._wboWorldName;
        const fromAttr = row.firstElementChild?.dataset?.wboDeferredWorld
            || row.querySelector('.wbo-s2-item')?.getAttribute('data-wbo-world')
            || row.querySelector('.wbo-s2-pin-btn')?.getAttribute('data-pin-world');
        if (fromAttr) {
            row._wboWorldName = fromAttr;
            return fromAttr;
        }
        return (row.textContent || '').trim();
    };

    // Fold known rows before surface and toolbar geometry probes. Otherwise
    // laying out the whole library just to hide it dominates the opening frame.
    let initialRows = null;
    const sessionActiveGlobals = readMountedNames();
    activeAtOpen.set(globalSel, sessionActiveGlobals);
    if (globalSel.dataset.wboS2Ready === '1' && _activeGlobalPillId === SPECIAL_GROUPS.ALL
        && !(dropdownEl.querySelector('.select2-search__field')
            || globalSel.parentElement?.querySelector('.select2-search__field'))?.value?.trim()
        && resultsList.querySelector('.wbo-s2-item[data-wbo-world], [data-wbo-deferred-world]')) {
        initialRows = readRows();
        const folds = new Map();
        for (const row of initialRows) {
            const name = rowWorldName(row);
            const meta = _latestClassification.byName.get(name);
            if (!meta) continue;
            const gid = sessionActiveGlobals.has(name) ? ACTIVE_GLOBAL_SECTION_ID
                : meta.isPinned ? SPECIAL_GROUPS.PINNED : meta.groupId || SPECIAL_GROUPS.UNGROUPED;
            if (!folds.has(gid)) folds.set(gid, foldStateFor(gid));
            if (folds.get(gid)) row.classList.add('wbo-global-group-collapsed', 'wbo-dd-forced-hidden');
        }
    }
    const scrollOcclusion = installGlobalScrollOcclusion(resultsList, {
        externalStickySlot: true,
        onUpdate: (titleOcclusion) => updateDropdownInstance(instance, { titleOcclusion }),
    });
    const surfaceContext = globalSel.closest?.('.drawer-content, #WorldInfo, .drawer, dialog, [role="dialog"]')
        || document.getElementById('WorldInfo');
    const releaseSurface = ensureDropdownSurface(dropdownEl, resultsList, (sample) => {
        syncWorldbookPickerFont(dropdownEl, globalSel);
        if (sample?.cacheHit && !isDiagnosticSnapshotEnabled()) return;
        updateDropdownInstance(instance, { background: readDropdownBackground(dropdownEl, resultsList, getPowerUserSettings()?.theme) });
    }, { fontSource: globalSel, reference: getOutsideDropdownPalette() === 'host'
        ? () => createHostWorldbookSurfaceReference(surfaceContext, { excludeRoot: dropdownEl, targetKind: 'select2' })
        : null });
    dropdownEl._wboRefreshSurface = releaseSurface.refresh;
    resultsList._wboHostSeq = nextDropdownHostSeq();
    resultsList._wboOpenPxHistory = [];
    resultsList._wboRowHCache = 0;
    // Record desktop limit frame & row geometry only when diagnostic snapshots are enabled.
    if (isDiagnosticSnapshotEnabled()) {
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
            blankRows: 0, heightTrail: Array.isArray(_diag.heightTrail) ? _diag.heightTrail.slice(-6) : [], at: Date.now() };
        _diag.rowGeometry = { ...(_diag.rowGeometry || {}), desktop: desktopGeometrySafe(collectRowGeometry().desktop) };
    }
    bindDrawerSafeBubbleGuard(dropdownEl);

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
    const sibling = globalSel.nextElementSibling;
    const selectionHost = inst.$container?.[0] || (sibling?.matches('.select2-container') ? sibling : globalSel.parentElement);
    const selectionEl = selectionHost?.querySelector('.select2-selection');
    const railFit = watchGlobalRail(dropdownEl, resultsList, selectionEl, inst.dropdown);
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
    let separateSearchTimer = 0;
    let separateSearchComposing = false;
    let onSeparateCompositionStart = null;
    let onSeparateCompositionEnd = null;
    let nativeSearchBox = null;
    let nativeSearchWasHidden = false;
    // 电脑端与手机端统一使用下拉内独立搜索框，顶部内联输入由下方逻辑隔离。
    {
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
        const runSeparateSearch = () => {
            cancelHydration();
            resetGlobalOptionTemplateQuota();
            if (separateSearchTimer) {
                clearTimeout(separateSearchTimer);
                separateSearchTimer = 0;
            }
            if (nativeField) nativeField.value = separateSearch.value;
            if (nativeField) nativeField.dispatchEvent(new Event('input', { bubbles: true }));
            else inst.trigger('query', { term: separateSearch.value });
            pushDiagTrace('global-search:explicit=1');
        };
        onSeparateSearch = (event) => {
            if (separateSearchComposing || event?.isComposing) return;
            cancelHydration();
            if (!separateSearch.value) {
                runSeparateSearch();
                return;
            }
            if (separateSearchTimer) clearTimeout(separateSearchTimer);
            separateSearchTimer = setTimeout(runSeparateSearch, 120);
        };
        onSeparateCompositionStart = () => {
            separateSearchComposing = true;
            if (separateSearchTimer) {
                clearTimeout(separateSearchTimer);
                separateSearchTimer = 0;
            }
        };
        onSeparateCompositionEnd = () => {
            separateSearchComposing = false;
            onSeparateSearch();
        };
        separateSearch.addEventListener('input', onSeparateSearch);
        separateSearch.addEventListener('compositionstart', onSeparateCompositionStart);
        separateSearch.addEventListener('compositionend', onSeparateCompositionEnd);
        separateSearch.addEventListener('mousedown', (event) => event.stopPropagation());
        resultsWrap.parentElement.insertBefore(separateSearch, resultsWrap);
        pushDiagTrace('global-search:separate=1');
    }
    // 240-groupsource: groups and headings share one immutable classification snapshot.
    // WHY: Use the same effective visibility rule as filterGlobalSelect so follow mode cannot expose excluded sections through the pill bar.
    const globalHiddenSet = new Set(getEffectiveHiddenGroupIds(_latestSettings, 'global'));
    const hideExcludedGroups = !shouldRevealAllExcludedGroups(_latestSettings, 'global') && globalHiddenSet.size > 0;
    const groupSections = orderSectionsForExternalDropdown(_latestClassification?.orderedSections || [])
        .filter((sec) => !hideExcludedGroups || !globalHiddenSet.has(sec.id));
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
    const externalGroupMode = isExternalDropdownGroupMode(_latestSettings);
    const drilldownMode = isDrilldownDropdownGroupMode(_latestSettings);
    const initialGroups = readGroups();
    const defaultGlobalPillId = initialGroups[0]?.id === SPECIAL_GROUPS.PINNED ? SPECIAL_GROUPS.PINNED : SPECIAL_GROUPS.ALL;
    const rememberedPillId = externalGroupMode
        ? resolveExternalGroupId('global', _latestClassification, _latestSettings)
        : (_sessionGlobalPillId
            && (_sessionGlobalPillId === SPECIAL_GROUPS.ALL || initialGroups.some((group) => group.id === _sessionGlobalPillId))
            ? _sessionGlobalPillId
            : defaultGlobalPillId);
    const renderedPill = _activeGlobalPillId;
    setActiveGlobalPillId(rememberedPillId);

    const groupHeading = document.createElement('button');
    groupHeading.type = 'button';
    groupHeading.className = 'select2-results__group wbo-dd-group-head wbo-global-group-heading';
    groupHeading.setAttribute('data-wbo-group-id', _activeGlobalPillId);
    groupHeading.setAttribute('data-wbo-dd-group', _activeGlobalPillId);
    groupHeading.hidden = true;
    resultsList.parentElement.insertBefore(groupHeading, resultsList);
    let drilldownCtrl = null;
    let drilldownDirEl = null;
    let drilldownBackbarEl = null;
    const buildGlobalDrilldownGroups = () => {
        const mounted = readMountedNames();
        const pinnedCount = [...(_latestClassification?.byName?.values?.() || [])].filter((m) => m?.isPinned).length;
        const out = [];
        if (mounted.size > 0) {
            out.push({ id: DRILLDOWN_ENABLED_GROUP_ID, name: '已启用', count: mounted.size, isEnabledRow: true });
        }
        if (pinnedCount > 0) {
            out.push({ id: SPECIAL_GROUPS.PINNED, name: '已收藏', count: pinnedCount });
        }
        for (const sec of groupSections) {
            const books = sec.books || [];
            if (!books.length) continue;
            const enabledCount = books.filter((b) => mounted.has(b.realName)).length;
            out.push({ id: sec.id, name: groupLabel(sec.id, sec.name), count: books.length, enabledCount });
        }
        return out;
    };
    const syncGlobalDrilldownUi = (searching) => {
        if (!drilldownMode || !drilldownCtrl) return;
        const dirGroups = buildGlobalDrilldownGroups();
        const state = drilldownCtrl.syncGroups(dirGroups);
        applyDrilldownHostClasses(resultsWrap, state.view, searching);
        if (!searching && state.view === 'directory') {
            if (drilldownBackbarEl) drilldownBackbarEl.hidden = true;
            renderDrilldownDirectory(dirGroups, {
                container: drilldownDirEl,
                onSelectGroup: (gid) => {
                    drilldownCtrl.enterGroup(gid);
                    try { inst.trigger('query', { term: '' }); } catch { /* ignore */ }
                    refreshResults();
                },
            });
            resultsList.replaceChildren();
            return;
        }
        if (state.view === 'group' && state.groupId) {
            const grp = drilldownCtrl.getGroup(state.groupId);
            if (drilldownBackbarEl) {
                drilldownBackbarEl.hidden = false;
                renderDrilldownBackbar({
                    bar: drilldownBackbarEl,
                    title: grp?.name || state.groupId,
                    count: grp?.count ?? null,
                    showSearchAll: Boolean(searching),
                    searchAllActive: Boolean(state.searchAll),
                    onBack: () => {
                        if (separateSearch && separateSearch.value) {
                            separateSearch.value = '';
                            const nf = liveSearchField();
                            if (nf && nf !== separateSearch) nf.value = '';
                        }
                        drilldownCtrl.backToDirectory();
                        resultsList.replaceChildren();
                        syncGlobalDrilldownUi(false);
                    },
                    onSearchAll: () => {
                        drilldownCtrl.setSearchAll(true);
                        refreshResults();
                    },
                });
            }
        } else if (drilldownBackbarEl) {
            drilldownBackbarEl.hidden = true;
        }
    };
    if (drilldownMode) {
        const initDirGroups = buildGlobalDrilldownGroups();
        drilldownCtrl = createDrilldownController({ scope: 'global', groups: initDirGroups });
        drilldownBackbarEl = document.createElement('div');
        drilldownBackbarEl.className = 'wbo-dd-group-backbar';
        drilldownBackbarEl.hidden = true;
        drilldownDirEl = document.createElement('div');
        drilldownDirEl.className = 'wbo-dd-dir-list';
        resultsWrap.insertBefore(drilldownBackbarEl, resultsList);
        resultsWrap.insertBefore(drilldownDirEl, resultsList);
    }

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
    const layoutGlobalSearchMatches = (rows, mountedNames) => {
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
        const mountedHitRows = [];
        const otherHitRows = [];
        for (const row of rows) {
            const hits = mountedNames.has(rowWorldName(row)) ? mountedHitRows : otherHitRows;
            hits.push(row);
        }
        if (mountedHitRows.length > 0) {
            const globalsHead = document.createElement('li');
            globalsHead.className = 'select2-results__group wbo-dd-group-head wbo-global-group-head';
            globalsHead.setAttribute('role', 'presentation');
            globalsHead.setAttribute('data-wbo-dd-group', ACTIVE_GLOBAL_SECTION_ID);
            globalsHead.setAttribute('data-wbo-group-id', ACTIVE_GLOBAL_SECTION_ID);
            globalsHead.setAttribute('data-wbo-group-label', ACTIVE_GLOBALS_LABEL);
            globalsHead.setAttribute('data-wbo-group-count', String(mountedHitRows.length));
            globalsHead.textContent = `${ACTIVE_GLOBALS_LABEL} (${mountedHitRows.length})`;
            resultsList.insertBefore(globalsHead, resultsList.firstElementChild);
            for (const row of mountedHitRows.reverse()) resultsList.insertBefore(row, globalsHead.nextSibling);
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
    const pinnedGlobalsNote = (mountedNames) => {
        const pinnedFromSettings = new Set(_latestSettings?.pinnedBooks || []);
        const mountedPinnedFromSettings = [...mountedNames].filter((name) => pinnedFromSettings.has(name)).length;
        return Math.max(mountedPinnedCountForNote, mountedPinnedFromSettings);
    };
    let mountedPinnedCountForNote = 0;

    const layoutGlobalGroupRows = (rows, searching) => {
        resultsList.querySelectorAll('li.wbo-global-group-head, li[data-wbo-empty="1"], li[data-wbo-isolated-empty]').forEach((node) => node.remove());
        if (searching) {
            for (const row of rows) delete row.dataset.wboFoldRowGroup;
            layoutGlobalSearchMatches(rows, sessionActiveGlobals);
            return;
        }
        if (_lastGlobalSearchSig !== '') clearGlobalSearchMatches();

        // Same snapshot read by readGroups(): one classification pass per open, no option/mounted
        // derivation, and headings and pills can never disagree about the source.
        const sections = groupSections;
        const { buckets, pinnedRows, mountedRows, mountedPinnedCount } = previousLayout.index;
        const labels = new Map(sections.map(section => [section.id, groupLabel(section.id, section.name)]));
        const orderedIds = [...labels.keys()].filter(id => buckets.has(id));
        for (const gid of buckets.keys()) {
            if (!labels.has(gid)) orderedIds.push(gid);
        }
        const sectionName = (gid) => labels.get(gid)
            || (gid === SPECIAL_GROUPS.UNGROUPED ? '未分组' : gid);
        // Align in place with a single reverse cursor pass so untouched rows stay put
        // with zero DOM churn even when mounted/pinned books float to the top.
        const desired = [];
        const place = node => desired.push(node);
        const finish = () => {
            const floating = _activeGlobalPillId === SPECIAL_GROUPS.ALL
                ? [...mountedRows, ...pinnedRows]
                : mountedRows;
            let headAnchor = resultsList.children[0] || null;
            for (const row of floating) {
                if (row.parentElement === resultsList && row === headAnchor) {
                    headAnchor = headAnchor.nextElementSibling;
                } else {
                    resultsList.insertBefore(row, headAnchor);
                }
            }
            let next = null;
            for (let i = desired.length - 1; i >= 0; i--) {
                const node = desired[i];
                if (node.parentElement !== resultsList || node.nextElementSibling !== next) {
                    resultsList.insertBefore(node, next);
                }
                next = node;
            }
        };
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
            place(head);
            if (groupRows.length === 0 && emptyText && !collapsed) {
                // 248 / ③: 空 body 必须给一行中性文案，绝不留空。
                const empty = document.createElement('li');
                empty.className = 'wbo-dd-empty';
                empty.setAttribute('role', 'presentation');
                empty.setAttribute('data-wbo-empty', '1');
                empty.textContent = emptyText;
                place(empty);
            }
            for (const row of groupRows) {
                if (collapsed) {
                    if (!row.classList.contains('wbo-global-group-collapsed')) row.classList.add('wbo-global-group-collapsed');
                    if (!row.classList.contains('wbo-dd-forced-hidden')) row.classList.add('wbo-dd-forced-hidden');
                } else {
                    if (row.classList.contains('wbo-global-group-collapsed')) row.classList.remove('wbo-global-group-collapsed');
                    if (row.classList.contains('wbo-dd-forced-hidden')) row.classList.remove('wbo-dd-forced-hidden');
                }
                if (row.dataset.wboFoldRowGroup !== gid) row.dataset.wboFoldRowGroup = gid;
                place(row);
            }
        };
        mountedPinnedCountForNote = mountedPinnedCount;
        if (mountedRows.length > 0) appendGroup(ACTIVE_GLOBAL_SECTION_ID, ACTIVE_GLOBALS_LABEL, mountedRows);
        if (_activeGlobalPillId !== SPECIAL_GROUPS.ALL) {
            // Mounted books stay available even while another pill is filtered or folded.
            hasPillRowAttr = true;
            const mountedRowSet = new Set(mountedRows);
            const isolatedCollapsed = isDropdownGroupCollapsed(_activeGlobalPillId, { isolated: true, activePill: _activeGlobalPillId });
            for (const row of rows) {
                if (mountedRowSet.has(row)) {
                    if (row.hasAttribute('data-wbo-pill-row')) row.removeAttribute('data-wbo-pill-row');
                    continue;
                }
                // Marks the entered group's rows: the group title is parked right above them.
                if (row.getAttribute('data-wbo-pill-row') !== '1') row.setAttribute('data-wbo-pill-row', '1');
                if (row.classList.contains('wbo-global-group-collapsed') !== isolatedCollapsed) {
                    row.classList.toggle('wbo-global-group-collapsed', isolatedCollapsed);
                }
                if (row.classList.contains('wbo-dd-forced-hidden') !== isolatedCollapsed) {
                    row.classList.toggle('wbo-dd-forced-hidden', isolatedCollapsed);
                }
                if (row.dataset.wboFoldRowGroup !== _activeGlobalPillId) row.dataset.wboFoldRowGroup = _activeGlobalPillId;
                place(row);
            }
            finish();
            return;
        }
        if (hasPillRowAttr) {
            for (const row of rows) {
                if (row.hasAttribute('data-wbo-pill-row')) row.removeAttribute('data-wbo-pill-row');
            }
            hasPillRowAttr = false;
        }
        // Favorites follow the saved fold state here; the header counts pinned+mounted books too.
        // Recompute the "both pinned and mounted" count from the snapshot and live pins: the classification can
        // lag behind a star click, and then the head lost its 「X 本已全局，位于全局分组」 note.
        const mountedPinnedTotal = pinnedGlobalsNote(sessionActiveGlobals);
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
        finish();
        // 240-groupsource: if the classification snapshot was empty but headings were inserted,
        // the headings are the only truth left. Rebuild the bar from their data-wbo-group-id.
        if (!externalGroupMode && !drilldownMode && (!barEl || barEl.hidden)
            && resultsList.querySelectorAll('li[data-wbo-group-id]').length >= 2) {
            const groups = readGroups();
            if (groups.length >= 2) renderBar(groups);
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

    let hasPillRowAttr = false;
    const isRowHiddenForLazyDecor = (row) => (
        row.classList.contains('wbo-global-group-collapsed')
        || row.classList.contains('wbo-dd-forced-hidden')
        || row.classList.contains('wbo-dd-pin-hidden')
    );
    const addSearchOrigins = batch => {
        for (const row of batch) {
            const right = row.querySelector('.wbo-s2-right');
            if (!(right instanceof HTMLElement)) continue;
            const groupName = bookGroupLabel(_latestClassification?.byName?.get(rowWorldName(row)));
            // The template already prints the group name in some views; never double it.
            const shown = [...right.querySelectorAll('.wbo-s2-badge')].map((badge) => badge.textContent.trim());
            if (!shown.includes(groupName) && !right.querySelector('.is-search-origin')) {
                const origin = document.createElement('span');
                origin.className = 'wbo-s2-badge is-search-origin';
                origin.textContent = groupName;
                right.prepend(origin);
            }
        }
    };
    let visualRows = [];
    const pendingHydration = new Set();
    let hydrateFrame = null;
    let hydrateGen = 0;
    let hydrateScrolled = false;
    let selectionFrames = 0;
    function cancelHydration() {
        hydrateGen += 1;
        if (hydrateFrame !== null) {
            if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(hydrateFrame);
            else clearTimeout(hydrateFrame);
            hydrateFrame = null;
        }
        hydrateScrolled = false;
        selectionFrames = 0;
        pendingHydration.clear();
        visualRows = [];
    }
    const decorateHydratedBatch = (batch, fitting = false) => {
        if (!batch.length) return;
        batch.forEach(row => hydrateGlobalRow(row, sessionActiveGlobals));
        if (_lastGlobalSearchSig) addSearchOrigins(batch);
        ensureSelect2RowsHavePinBtn(resultsList, batch);
        ensureCurrentCharBadges(batch);
        if (!fitting) batch.forEach(capTextBadges);
        fitBookLabels(resultsList, batch);
    };
    const scheduleHydration = () => {
        if (!pendingHydration.size || hydrateFrame !== null || !resultsList.isConnected) return;
        const gen = hydrateGen;
        const raf = typeof globalThis.requestAnimationFrame === 'function';
        const run = () => {
            if (gen !== hydrateGen) return;
            hydrateFrame = null;
            if (!dropdownEl.isConnected || !resultsList.isConnected) return cancelHydration();
            // Let the live selection update paint before any unrelated DOM writes.
            if (selectionFrames) {
                selectionFrames--;
                return scheduleHydration();
            }
            const batch = hydrateScrolled ? viewportBatch(resultsList, visualRows, pendingHydration, GLOBAL_HYDRATE_BATCH) : [];
            hydrateScrolled = false;
            for (const row of pendingHydration) {
                if (batch.length >= GLOBAL_HYDRATE_BATCH) break;
                pendingHydration.delete(row);
                if (row.isConnected && !isRowHiddenForLazyDecor(row)) batch.push(row);
            }
            if (batch.length) {
                ownFoldMutationDepth += 1;
                try {
                    decorateHydratedBatch(batch);
                    observer.takeRecords();
                } finally {
                    ownFoldMutationDepth -= 1;
                }
            }
            scheduleHydration();
        };
        hydrateFrame = raf ? globalThis.requestAnimationFrame(run) : setTimeout(run, 16);
    };
    const onResultsHydrateScroll = () => {
        if (!pendingHydration.size) return;
        hydrateScrolled = true;
        scheduleHydration();
    };
    resultsList.addEventListener('scroll', onResultsHydrateScroll, { passive: true });
    const decorateVisibleRows = (visible, fitting = false) => {
        const immediate = visible.slice(0, GLOBAL_SYNC_DECOR_LIMIT);
        decorateHydratedBatch(immediate, fitting);
        for (let i = immediate.length; i < visible.length; i++) pendingHydration.add(visible[i]);
        scheduleHydration();
        return immediate;
    };

    let syncResultsSeq = 0;
    let previousLayout = null;
    const syncResults = (selection = null) => {
        syncResultsSeq += 1;
        cancelHydration();
        const searching = isGlobalSearching();
        if (drilldownMode && drilldownCtrl) {
            if (!searching) drilldownCtrl.resetSearchScope();
            syncGlobalDrilldownUi(searching);
            const ddState = drilldownCtrl.getState();
            if (!searching && ddState.view === 'directory') {
                groupHeading.hidden = true;
                observer.takeRecords();
                return;
            }
        }
        const rows = selection?.initialRows ?? readRows();
        const names = selection?.names ?? readMountedNames();
        const reuse = selection?.fold && !searching && previousLayout && previousLayout.pill === _activeGlobalPillId
            && previousLayout.classification === _latestClassification && sameGlobalRows(previousLayout, rows, resultsList);
        const ordered = reuse ? previousLayout.rows : rows;
        const index = reuse ? previousLayout.index : indexGlobalRows(ordered, sessionActiveGlobals, rowWorldName, searching);
        previousLayout = { rows: ordered, index, names, pill: _activeGlobalPillId, classification: _latestClassification };
        const isAllPill = _activeGlobalPillId === SPECIAL_GROUPS.ALL;
        for (const row of rows) {
            const name = rowWorldName(row);
            syncRowSelected(row, names.has(name));
            const ddState = drilldownMode ? drilldownCtrl?.getState?.() : null;
            const hideForDrilldown = Boolean(
                drilldownMode && ddState?.view === 'group' && ddState.groupId && (!searching || !ddState.searchAll)
                && !matchesDrilldownGroup(_latestClassification.byName.get(name), name, ddState.groupId, { mountedSet: names })
            );
            const hideForPin = hideForDrilldown || (!drilldownMode && !searching && !isAllPill && !sessionActiveGlobals.has(name)
                && !matchesGlobalDropdownGroup(_latestClassification.byName.get(name), _activeGlobalPillId));
            if (row.classList.contains('wbo-dd-pin-hidden') !== hideForPin) {
                row.classList.toggle('wbo-dd-pin-hidden', hideForPin);
            }
        }
        layoutGlobalGroupRows(ordered, searching);
        const group = _activeGlobalPillId === SPECIAL_GROUPS.PINNED
            ? { id: SPECIAL_GROUPS.PINNED, name: '已收藏' }
            : (_latestClassification.orderedSections || []).find((section) => section.id === _activeGlobalPillId);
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
            if (firstGroupRow) {
                if (slot.nextElementSibling !== firstGroupRow) resultsList.insertBefore(slot, firstGroupRow);
            }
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
        groupHeading.textContent = groupLabel(group?.id, group?.name || '');
        groupHeading.dataset.wboGroupLabel = groupHeading.textContent;
        const activeRows = (!group || searching) ? [] : rows.filter((row) => row.dataset.wboPillRow === '1'
            && !sessionActiveGlobals.has(rowWorldName(row))
            && matchesGlobalDropdownGroup(_latestClassification.byName.get(rowWorldName(row)), _activeGlobalPillId));
        groupHeading.dataset.wboGroupCount = String(activeRows.length);
        if (group) groupHeading.append(' (' + activeRows.length + ')');
        if (group?.id === SPECIAL_GROUPS.PINNED) {
            const noteCount = pinnedGlobalsNote(sessionActiveGlobals);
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
        if (searching || group) {
            for (const row of rows) {
                // 搜索态强制展开（W2）：命中的行永远不带任何折叠/胶囊隐藏类。
                if (searching) {
                    row.classList.remove('wbo-global-group-collapsed');
                    row.classList.remove('wbo-dd-forced-hidden');
                    row.classList.remove('wbo-dd-pin-hidden');
                    row.style.removeProperty('display');
                    continue;
                }
                if (group && !sessionActiveGlobals.has(rowWorldName(row))) {
                    if (row.classList.contains('wbo-global-group-collapsed') !== collapsed) {
                        row.classList.toggle('wbo-global-group-collapsed', collapsed);
                    }
                }
                if (group && !collapsed && row.dataset.wboPillRow === '1' && matchesGlobalDropdownGroup(_latestClassification?.byName?.get(rowWorldName(row)), _activeGlobalPillId)) {
                    row.classList.remove('wbo-dd-forced-hidden');
                    row.classList.remove('wbo-dd-pin-hidden');
                    if (row.style.display) row.style.removeProperty('display');
                }
            }
        }
        enforceSelect2GroupOrder(resultsList);
        // Every head is sticky at top:0; the one that must win is the group the user is scrolling
        // inside. Painting order follows z-index, so later heads get a higher one.
        [...resultsList.querySelectorAll('li.select2-results__group, .wbo-global-heading-slot')]
            .forEach((head, index) => {
                const z = String(10 + index);
                if (head.style.zIndex !== z) head.style.zIndex = z;
            });
        // Remember the geometry now: the report is usually exported after the dropdown closed,
        // and an empty probe is how four previous R-01 reports proved nothing.
        const typography = syncDropdownTypography(resultsList,
            resultsList.querySelector('.wbo-global-group-head') || (!groupHeading.hidden ? groupHeading : null), dropdownEl);
        if (typography) updateDropdownInstance(instance, { typography });
        // WHY: folded lists have no hydration order to resolve. Only read back reordered, visible rows.
        visualRows = rows.length > GLOBAL_SYNC_DECOR_LIMIT && rows.some(row => !isRowHiddenForLazyDecor(row))
            ? readRows().filter(row => !isRowHiddenForLazyDecor(row))
            : rows.length > GLOBAL_SYNC_DECOR_LIMIT ? [] : rows.filter(row => !isRowHiddenForLazyDecor(row));
        const visible = decorateVisibleRows(visualRows, true);
        // Host-rendered search rows already expose their actions. Give them
        // usable pins immediately, leaving deferred templates in the queue.
        if (searching && pendingHydration.size) {
            ensureSelect2RowsHavePinBtn(resultsList, [...pendingHydration].filter(row => !row.firstElementChild?.dataset.wboDeferredWorld));
        }
        applyDesktopResultsFit(resultsList, (units) => scrollOcclusion.refresh(units, { defer: true }), null, visible);
        if (isDiagnosticSnapshotEnabled()) {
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
        }
        observer.takeRecords();
    };
    const foldGroups = () => [
        { id: ACTIVE_GLOBAL_SECTION_ID, label: ACTIVE_GLOBALS_LABEL },
        { id: SPECIAL_GROUPS.PINNED, label: '已收藏' },
        ...groupSections.map((section) => ({ id: section.id, label: groupLabel(section.id, section.name) })),
    ];
    let ownFoldMutationDepth = 0;
    let foldDiagnosticFrame = null;
    const pendingVisible = new Set();
    const scheduleFoldDiagnostics = ({ gid, fold, collapsedNow, refreshFit = false }) => {
        const run = () => {
            foldDiagnosticFrame = null;
            if (!dropdownEl.isConnected) return;
            if (refreshFit) {
                const visible = [...pendingVisible].filter(row => row.isConnected && !isRowHiddenForLazyDecor(row));
                pendingVisible.clear();
                applyDesktopResultsFit(resultsList, units => scrollOcclusion.refresh(units, { defer: true }), null, visible);
            }
            if (!isDiagnosticSnapshotEnabled()) return;
            const newHead = dropdownEl.querySelector(`.wbo-dd-group-head[data-wbo-dd-group="${CSS.escape(gid)}"]:not([hidden])`);
            const diagRows = [...resultsList.querySelectorAll(`[data-wbo-fold-row-group="${CSS.escape(gid)}"]`)];
            const { rowsFullyVisible, ...visibility } = measureFoldRows(resultsList, diagRows);
            const foldResult = { gid, ...visibility };
            const cap = resultsList._wboDesktopFit;
            updateDropdownInstance(instance, {
                fold: { ...fold, hits: fold.hits + 1 },
                foldResult,
                foldStates: trackFoldState(_diag.dropdownInstances?.[instance]?.foldStates, _activeGlobalPillId, gid, collapsedNow,
                    { ...foldResult, rowsFullyVisible, px: cap?.px, pxEffective: cap?.pxEffective }),
                headIcon: newHead ? sampleFoldIcon(newHead) : null,
            });
        };
        if (typeof globalThis.requestAnimationFrame === 'function') {
            if (foldDiagnosticFrame !== null) globalThis.cancelAnimationFrame(foldDiagnosticFrame);
            foldDiagnosticFrame = globalThis.requestAnimationFrame(run);
        } else {
            foldDiagnosticFrame = setTimeout(run, 0);
        }
    };
    const unbindFold = captureSelect2Fold(dropdownEl, foldGroups, ({ head, gid, level }) => {
        const fold = { hits: 0, misses: 0, ..._diag.dropdownInstances?.[instance]?.fold, lastLevel: level, lastGid: gid };
        if (!gid) {
            updateDropdownInstance(instance, { fold: { ...fold, misses: fold.misses + 1 } });
            return;
        }
        if (level === 3 && !head.matches('.wbo-dd-group-head')) head.classList.add('wbo-fold-shadowed');
        const isolatedFold = _activeGlobalPillId !== SPECIAL_GROUPS.ALL;
        const collapsedNow = setDropdownGroupCollapsed(gid, !foldStateFor(gid), { isolated: isolatedFold, user: true });
        const canFastPath = _activeGlobalPillId === SPECIAL_GROUPS.ALL && !isGlobalSearching();
        const targetHead = canFastPath
            ? (head.classList.contains('wbo-dd-group-head') && head.isConnected && resultsList.contains(head)
                ? head
                : resultsList.querySelector(`.wbo-dd-group-head[data-wbo-dd-group="${CSS.escape(gid)}"]:not([hidden])`))
            : null;
        const groupRows = canFastPath && targetHead
            ? [...resultsList.querySelectorAll(`[data-wbo-fold-row-group="${CSS.escape(gid)}"]`)]
            : [];
        const emptyRow = targetHead?.nextElementSibling?.matches?.('li[data-wbo-empty="1"]')
            ? targetHead.nextElementSibling : null;
        const fastPath = Boolean(canFastPath && targetHead
            && (groupRows.length > 0 || gid === SPECIAL_GROUPS.PINNED));
        if (fastPath) {
            ownFoldMutationDepth += 1;
            try {
                resultsList.dataset.wboHeightAction = collapsedNow ? 'collapse' : 'expand';
                syncFoldControl(targetHead, collapsedNow);
                for (const row of groupRows) {
                    if (collapsedNow) pendingHydration.delete(row);
                    row.classList.toggle('wbo-global-group-collapsed', collapsedNow);
                    row.classList.toggle('wbo-dd-forced-hidden', collapsedNow);
                }
                if (!collapsedNow && groupRows.length > 0) {
                    for (const row of decorateVisibleRows(groupRows.filter(row => !isRowHiddenForLazyDecor(row)))) pendingVisible.add(row);
                }
                if (pendingHydration.size) visualRows = readRows().filter(row => !isRowHiddenForLazyDecor(row));
                if (collapsedNow) {
                    emptyRow?.remove();
                } else if (!groupRows.length && gid === SPECIAL_GROUPS.PINNED && !emptyRow) {
                    const empty = document.createElement('li');
                    empty.className = 'wbo-dd-empty';
                    empty.setAttribute('role', 'presentation');
                    empty.setAttribute('data-wbo-empty', '1');
                    empty.textContent = '\u6682\u65e0\u5176\u4ed6\u6536\u85cf\u4e16\u754c\u4e66';
                    targetHead.insertAdjacentElement('afterend', empty);
                }
                delete resultsList.dataset.wboHeightAction;
                observer.takeRecords();
            } finally {
                ownFoldMutationDepth -= 1;
            }
            if (!collapsedNow) dropdownEl._wboRecheckUncheckedControls?.();
            scheduleFoldDiagnostics({ gid, fold, collapsedNow, refreshFit: true });
            return;
        }
        resultsList.dataset.wboHeightAction = collapsedNow ? 'collapse' : 'expand';
        syncResults({ fold: true });
        delete resultsList.dataset.wboHeightAction;
        if (!collapsedNow) dropdownEl._wboRecheckUncheckedControls?.();
        scheduleFoldDiagnostics({ gid, fold, collapsedNow });
    }, isGlobalSearching);

    const refreshResults = () => {
        cancelHydration();
        resetGlobalOptionTemplateQuota();
        const beforeSeq = syncResultsSeq;
        if (searchField) searchField.dispatchEvent(new Event('input', { bubbles: true }));
        else inst.trigger?.('query', { term: '' });
        if (syncResultsSeq === beforeSeq) syncResults();
    };

    let barEl;
    let pillScrollEl;
    let disposeBar;
    let barTapAbort = null;
    const pillScrollRestoreTimers = [];
    const cancelPillScrollRestore = () => {
        for (const timer of pillScrollRestoreTimers.splice(0)) clearTimeout(timer);
    };
    const activateGlobalPill = (button) => {
        if (!button || !barEl?.contains(button)) return;
        cancelHydration();
        cancelPillScrollRestore();
        // Per-pill scroll memory: leaving 文风 at its bottom must not drag 剧情 to the bottom
        // too — save the position of the pill being left, restore the one being entered.
        const rememberScroll = _latestSettings?.rememberDropdownScroll !== false;
        const leavingPill = _activeGlobalPillId;
        const host = findScrollableListEl(resultsList, resultsList.closest('.select2-dropdown') || resultsList.parentElement);
        if (rememberScroll && host && host.clientHeight > 0) {
            _dropdownMemory.scrollTopByGroup['g:' + leavingPill] = host.scrollTop;
        }
        const id = button.getAttribute('data-wbo-pill') || SPECIAL_GROUPS.ALL;
        setActiveGlobalPillId(id === _activeGlobalPillId ? SPECIAL_GROUPS.ALL : id);
        setSessionGlobalPillId(_activeGlobalPillId);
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
        const rememberedTop = rememberScroll ? (_dropdownMemory.scrollTopByGroup['g:' + enteredPill] ?? 0) : 0;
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
    };
    const renderBar = (groups = readGroups()) => {
        if (_activeGlobalPillId === SPECIAL_GROUPS.PINNED && !groups.some((group) => group.id === SPECIAL_GROUPS.PINNED)) {
            groups.unshift({ id: SPECIAL_GROUPS.PINNED, label: '已收藏' });
        }
        if (!groups.some((group) => group.id === _activeGlobalPillId)) setActiveGlobalPillId(SPECIAL_GROUPS.ALL);
        const scrollLeft = pillScrollEl?.scrollLeft ?? readBarScroll();
        barTapAbort?.abort();
        barTapAbort = null;
        disposeBar?.();
        barEl?.remove();
        const built = createDropdownFilterBar(groups, _activeGlobalPillId, 'wbo-global-dd-bar', { namesOnly: true, onToggle: railFit.changed });
        barEl = built.barEl;
        pillScrollEl = built.scrollEl;
        disposeBar = built.dispose;
        // Global selector keeps its own horizontal memory (never shares the editor's field).
        pillScrollEl.addEventListener('scroll', () => {
            if (pillScrollEl && pillScrollEl.clientWidth > 0) {
                writeBarScroll(pillScrollEl.scrollLeft);
                if (isDiagnosticSnapshotEnabled()) scheduleOpenSnapshot(instance, { root: dropdownEl, bar: barEl, list: resultsList });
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
        barTapAbort = new AbortController();
        bindControlTaps(document, barEl, null, activateGlobalPill, barTapAbort.signal, {
            targets: [['pill', '[data-wbo-pill]', 'wboPill']],
            scrollBox: pillScrollEl,
        });
        barEl.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (ev.target instanceof Element && ev.target.closest('[data-wbo-pill]')) ev.preventDefault();
        }, { signal: barTapAbort.signal });
        const insertion = ensureDropdownBar(dropdownEl, barEl, globalSel);
        storeDropdownBarCheck(dropdownEl, insertion, instance);
        dropdownEl.dataset.wboGroupsFallback = usedGroupsFallback ? '1' : '0';
        const scrollBox = pillScrollEl;
        const restoreBarScroll = () => {
            if (scrollBox !== pillScrollEl || !pillScrollEl.isConnected || !pillScrollEl.clientWidth) return;
            const max = Math.max(0, pillScrollEl.scrollWidth - pillScrollEl.clientWidth);
            pillScrollEl.scrollLeft = Math.max(0, Math.min(scrollLeft, max));
        };
        restoreBarScroll();
        pillRestoreTask(scrollBox, barTapAbort.signal)(restoreBarScroll);
    };

    const observer = new MutationObserver(records => {
        if (ownFoldMutationDepth > 0) {
            observer.takeRecords();
            return;
        }
        // A removed option without a replacement is not a new query. Keep the
        // previous node index so the next change can detect and repair the gap.
        if (previousLayout && records?.every(record => !record.addedNodes.length)
            && records.some(record => [...record.removedNodes].some(node => previousLayout.index.nodes.has(node)))) return;
        syncResults();
    });
    observer.observe(resultsList, { childList: true });
    // Selection is live, but only a new open may change the globals bucket.
    // Even during search/IME, leave the rendered rows and scroll position alone.
    const syncSelection = () => {
        const prev = previousLayout;
        if (!prev || dropdownEl.querySelector('.select2-results__options') !== resultsList
            || !sameGlobalRows(prev, readRows(), resultsList)) return false;
        const names = readMountedNames();
        const { byName } = prev.index;
        for (const name of names) if (!prev.names.has(name)) syncRowSelected(byName.get(name), true);
        for (const name of prev.names) if (!names.has(name)) syncRowSelected(byName.get(name), false);
        prev.names = names;
        return true;
    };
    let mountSyncFrame = null;
    const scheduleMountSync = () => {
        // A notified change (including an external clear) is intentional. Only
        // silent losses without a change event qualify for the close safety net.
        mountTouchedByUser = true;
        railFit.runNow();
        if (pendingHydration.size) selectionFrames = 2;
        if (mountSyncFrame !== null) globalThis.cancelAnimationFrame?.(mountSyncFrame);
        mountSyncFrame = requestAnimationFrame(() => {
            mountSyncFrame = null;
            if (activeAtOpen.get(globalSel) !== sessionActiveGlobals || syncSelection()) return;
            try { refreshResults(); } catch { syncResults(); }
        });
    };
    globalSel.addEventListener('change', scheduleMountSync);
    // jQuery.trigger('change') does not dispatch a native change event.
    const $global = $(globalSel);
    $global.on?.('change.select2.wboKeepInPlace', scheduleMountSync);
    const onResultsOptionClick = (ev) => {
        const row = ev.target instanceof Element
            ? ev.target.closest('li.select2-results__option:not(.select2-results__option--group)')
            : null;
        if (row && !ev.target.closest('.wbo-s2-pin-btn')) scheduleMountSync();
    };
    dropdownEl.addEventListener('click', onResultsOptionClick, true);
    const unbindPin = bindSelect2PinHandlers(resultsList, () => {
        if (!externalGroupMode && !drilldownMode) renderBar();
        refreshResults();
    });
    const syncForeignPin = (event) => {
        if (event.detail?.source !== 'foreign') return;
        if (!externalGroupMode && !drilldownMode) renderBar();
        refreshResults();
    };
    window.addEventListener('wbo:pin-changed', syncForeignPin);
    if (!externalGroupMode && !drilldownMode) renderBar(initialGroups);
    // A patched Select2 has already queried and rendered this view on open.
    if (renderedPill === _activeGlobalPillId && !isGlobalSearching()
        && globalSel.dataset.wboS2Ready === '1' && resultsList.querySelector('.wbo-s2-item[data-wbo-world], [data-wbo-deferred-world]')) syncResults({ initialRows, names: sessionActiveGlobals });
    else refreshResults();
    initialRows = null;
    // C1 rebuiltAfterOpen: third-party scripts sometimes replace the dropdown's children right
    // after opening. Re-mount our bar once; never rebuild the host rows.
    let structureRebuilt = false;
    const structureObserver = (externalGroupMode || drilldownMode) ? null : new MutationObserver(() => {
        if (structureRebuilt || !dropdownEl.isConnected) return;
        const currentBar = dropdownEl.querySelector('.wbo-global-dd-bar');
        if (currentBar && currentBar.parentElement?.closest('.select2-dropdown') === dropdownEl) return;
        structureRebuilt = true;
        renderBar();
        recordDropdownSnapshot(globalSel, 'open', { rebuilt: true });
    });
    structureObserver?.observe(dropdownEl, { childList: true, subtree: true });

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
        barTapAbort?.abort();
        barTapAbort = null;
        cancelHydration();
        resultsList.removeEventListener('scroll', onResultsHydrateScroll);
        activeAtOpen.delete(globalSel);
        previousLayout = null;
        globalSel.removeEventListener('change', scheduleMountSync);
        $global.off?.('change.select2.wboKeepInPlace', scheduleMountSync);
        disposeBar?.();
        if (mountSyncFrame !== null) globalThis.cancelAnimationFrame?.(mountSyncFrame);
        mountSyncFrame = null;
        delete dropdownEl._wboRefreshSurface;
        scrollOcclusion.dispose();
        cancelPillScrollRestore();
        releaseSurface();
        dropdownEl.style.removeProperty('--wbo-dropdown-book-size');
        railFit.dispose();
        separateSearch?.removeEventListener('input', onSeparateSearch);
        separateSearch?.removeEventListener('compositionstart', onSeparateCompositionStart);
        separateSearch?.removeEventListener('compositionend', onSeparateCompositionEnd);
        if (separateSearchTimer) {
            clearTimeout(separateSearchTimer);
            separateSearchTimer = 0;
        }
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
        if (foldDiagnosticFrame !== null) {
            if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(foldDiagnosticFrame);
            else clearTimeout(foldDiagnosticFrame);
            foldDiagnosticFrame = null;
        }
        structureObserver?.disconnect();
        unbindPin();
        dropdownEl.removeEventListener('click', onResultsOptionClick, true);
        unbindFold();
        window.removeEventListener('wbo:pin-changed', syncForeignPin);
        dropdownEl.querySelectorAll('.wbo-fold-shadowed').forEach((head) => head.classList.remove('wbo-fold-shadowed'));
        resultsList.querySelectorAll('li.wbo-global-group-head').forEach((head) => head.remove());
        drilldownDirEl?.remove();
        drilldownBackbarEl?.remove();
        clearDrilldownHostClasses(resultsWrap);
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
