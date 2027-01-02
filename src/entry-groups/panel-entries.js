import { renderTriggerModeSegmented, syncTriggerModeSegmented, wireTriggerModeSegmented } from '../interaction-primitives.js';
import { FULLSCREEN_EXPAND_SVG, openFullscreenTextEditor } from '../fullscreen-text-editor.js';
import { bindEditorStats, formatEditorStats } from '../core/editor-tokenizer.js';
import { wboIcon } from '../icons.js';
/** Entry list, navigation, toggle presets and inline editors. */
import { isDesktopAutoFocusAllowed, showUndoBanner, UNDO_SVG } from '../panel-window.js';
const REDO_SVG = '<svg class="wbo-undo-svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg>';
import { syncChevronIcon, syncGroupChevronIcon } from '../group-chevron-icon.js';
import { createChunkedDomSync } from '../chunked-dom-sync.js';
import { createModalFoldQueue, createDeferredGroupFoldStore, createListAnchor, createEntryGroupFoldRenderer } from '../worldbook-picker-list.js';
import { scrollContentToItem } from '../content-scroll.js';
import { recordFoldTraceBranch } from '../core/diag-proxy.js';
import {
    ENTRY_ACTIVATION_MODES,
    GROUP_MODES,
    SPECIAL_GROUP_UNGROUPED,
    VALID_EDITOR_HEIGHTS,
    WORLD_INFO_POSITION,
    applyTextareaTabIndent,
    buildGroupedView,
    collectOrphanedOpenDrafts,
    computeEditDirty,
    countPinnedEntries,
    createGroupId,
    createTextareaHistory,
    findNextMatchInText,
    matchEntries,
    normalizeBookConfig,
    parseEntryKeywordsInput,
    sliceGroupedSectionsForRender,
} from './core.js';
import {
    applyWorldbookTogglePlan,
    copyTextToClipboard,
    getActiveChatBoundProfile,
    getNativeGroupingPreferences,
    getSettings,
    getWorldNames,
    loadWorldbookEntryForEditUncached,
    locateEntryInNativeEditor,
    recordStateIntoActiveChatIfMatching,
    saveWorldbookEntryEdit,
    showToast,
} from './host.js';
import { restoreVersionedListRecord } from '../host.js';
import {
    buildFilteredTogglePresetPlan,
    captureTogglePreset,
    computeToggleBookRevision,
    createSingletonPresetUndoStore,
    TOGGLE_PRESET_MODES,
    upsertTogglePreset,
} from './toggle-presets.js';
import { renderTogglePresetResult, renderTogglePresetsPage } from './toggle-presets-view.js';
import { getDatabaseRuntimeApi, peekDatabaseAutoGroupModule, setDatabaseAutoGroupingDiagnostic } from './database-auto-group-runtime.js';
import { isDatabaseAutoGroupingEnabled, isDatabaseAutoGroupingBookPreferenceEnabled } from './database-auto-group-settings.js';
import { hasAgentWorldbookMeta, stripAgentWorldbookMeta } from '../database-entry-detect.js';

export function validateStage({ base, config, uids, order = uids }, rows, readonly) {
    const ids = new Set(uids);
    if (ids.size !== rows.length || uids.length !== rows.length || rows.some(({ uid }, i) => uid !== uids[i])
        || new Set(order).size !== ids.size || order.some(uid => !ids.has(uid))) {
        throw Error('条目或顺序已变化，请刷新核对');
    }
    const oldPins = new Set(base.pinnedEntryUids), pins = new Set(config.pinnedEntryUids);
    for (const [index, uid] of uids.entries()) {
        if (readonly.has(uid) && (order[index] !== uid || base.assignments[uid] !== config.assignments[uid]
            || oldPins.has(uid) !== pins.has(uid))) throw Error('所选条目已变为只读，未保存');
    }
    for (const uid of [...Object.keys(config.assignments), ...pins]) {
        if (!ids.has(uid) && (config.assignments[uid] !== base.assignments[uid] || !oldPins.has(uid) && pins.has(uid))) {
            throw Error('条目已不存在，未保存');
        }
    }
}

export function createEntryView(panel, {
    INCREMENTAL_RENDER_STEP,
    MODAL_BACKDROP_ID,
    _databaseExpandedSections,
    _filteredCollapsed,
    _mountedEditorEls,
    _openEditors,
    _selectedUids,
    _undoStacks,
    adoptGroupToggleSummaries,
    closeEntryGroupsModal,
    closeFloatingMenu,
    cssEsc,
    entryDisplayLabel,
    esc,
    flushPendingDatabaseRefresh,
    getBookConfigMutable: readBookConfigMutable,
    getDatabaseActionableSummaries,
    getDatabaseGroupingView,
    getDirtyEditorUids,
    getUndoCount,
    getUndoLabel,
    isNarrowViewport,
    makeSafeDomId,
    notifySettingsChanged,
    openFloatingMenu,
    pushUndoAction,
    renderSubmodalHost,
    persistBookConfig,
    rememberCollapse,
    setGroupToggleBusy,
    syncAllNativeEntryPoints,
    syncDatabaseTableUpdateBinding,
    undoWorldbookGroupChange,
    loadEntryForEdit = loadWorldbookEntryForEditUncached,
    mountAccordionForm = null,
}) {
    const foldQueue = createModalFoldQueue({ batchSize: 48 });
    const presetUndoStore = createSingletonPresetUndoStore();
    let databaseDisplay = { total: 0, shown: 0 };
    const { read: getBookConfigMutable, enqueue: deferFoldSave } = createDeferredGroupFoldStore({
        readSettings: getSettings, readConfig: readBookConfigMutable, writeConfig: rememberCollapse,
        getOwner: () => panel.callbacks, ungroupedId: SPECIAL_GROUP_UNGROUPED,
        onError: error => showToast('warning', error?.message || '折叠状态保存失败'),
    });
    const { capture: captureFoldAnchor, restore: restoreFoldAnchor } = createListAnchor({
        rowAttribute: 'data-weg-entry-item', headerAttribute: 'data-weg-group-header', escapeId: cssEsc,
    });
    const { updateFoldLoadMore, discardFoldBody, expandFoldBody } = createEntryGroupFoldRenderer({
        panel, getSections: () => panel.navigationSections, getDatabaseDisplay: () => databaseDisplay, step: INCREMENTAL_RENDER_STEP,
        foldQueue, openEditors: _openEditors, mountedEditorEls: _mountedEditorEls, renderEntryItemHtml,
        restoreMountedEditors, captureFoldAnchor, restoreFoldAnchor,
    });
    function applyFoldCard(card, section, collapsed, config, requested, immediate) {
        const heading = card?.querySelector('[data-weg-group-header]');
        if (!card || !heading) return false;
        section.effectiveCollapsed = collapsed;
        heading.setAttribute('aria-expanded', String(!collapsed));
        card.classList.toggle('is-collapsed', collapsed);
        if (collapsed) discardFoldBody(card, section);
        else expandFoldBody(card, section, config, requested, immediate);
        const chev = heading.querySelector('.weg-chevron');
        if (chev instanceof HTMLElement) chev.className = `fa-solid fa-chevron-${collapsed ? 'right' : 'down'} weg-chevron`;
        return true;
    }
    function measureGroupNavigation() {
        if (!panel.isOpen) return;
        const nav = document.getElementById('weg-group-navigation');
        if (!nav || nav.hidden || nav.clientWidth === 0) return;
        const list = nav.querySelector('#weg-group-nav-list');
        const button = nav.querySelector('#weg-group-nav-expand');
        const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
        const items = [...list.children];
        const singleRowWidth = items.reduce((width, item) => width + item.getBoundingClientRect().width, 0)
            + Math.max(0, items.length - 1) * gap;
        const style = getComputedStyle(nav);
        const prefixWidth = nav.querySelector('.weg-group-nav-prefix')?.getBoundingClientRect().width || 0;
        const available = nav.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (prefixWidth > 0 ? prefixWidth + (parseFloat(style.columnGap) || 0) : 0);
        const overflowing = singleRowWidth > available + 1;
        button.hidden = !overflowing;
        if (!overflowing) nav.classList.remove('is-expanded');
        const expanded = nav.classList.contains('is-expanded');
        button.setAttribute('aria-expanded', String(expanded));
        button.setAttribute('aria-label', expanded ? '收起分组导航' : '展开所有分组');
        button.title = expanded ? '收起分组导航' : '展开所有分组';
        syncChevronIcon(button, expanded ? 'up' : 'down', '');
    }
    function renderGroupNavigation(sections) {
        panel.navigationSections = sections;
        const visibleNavigation = sections.filter(section => section.visibleEntries.length > 0);
        const nav = document.getElementById('weg-group-navigation');
        if (!nav) return;
        nav.hidden = visibleNavigation.length < 2;
        if (!visibleNavigation.some(({ id }) => id === panel.navigationGroupId)) panel.navigationGroupId = '';
        const list = nav.querySelector('#weg-group-nav-list');
        const scrollLeft = list.scrollLeft;
        list.innerHTML = visibleNavigation.map(({ id, name }) => `<button type="button" class="weg-group-nav-pill" data-weg-group-nav="${esc(id)}" aria-controls="weg-body" ${id === panel.navigationGroupId ? 'aria-current="true"' : ''} title="${esc(name)}">${esc(name)}</button>`).join('');
        list.scrollLeft = scrollLeft;
        measureGroupNavigation();
        const current = list.querySelector('[aria-current="true"]');
        if (!nav.hidden && current && !nav.classList.contains('is-expanded')) {
            const itemBox = current.getBoundingClientRect();
            const listBox = list.getBoundingClientRect();
            const delta = itemBox.left < listBox.left ? itemBox.left - listBox.left : Math.max(0, itemBox.right - listBox.right);
            if (delta) list.scrollLeft += delta;
        }
    }
    function navigateToGroup(groupId) {
        const target = panel.navigationSections.find(({ id }) => id === groupId);
        if (!target || !panel.currentBook) return;
        const settings = getSettings();
        const bookCfg = getBookConfigMutable(settings, panel.currentBook);
        const filtering = Boolean(panel.searchQuery.trim()) || panel.statusFilter !== 'all';
        if (filtering) _filteredCollapsed.delete(groupId);
        else {
            if (groupId === SPECIAL_GROUP_UNGROUPED) bookCfg.ungroupedCollapsed = false;
            else {
                const group = bookCfg.groups.find(({ id }) => id === groupId);
                if (!group) return;
                group.collapsed = false;
            }
            if (target.effectiveCollapsed) deferFoldSave(panel.currentBook, [[groupId, false]]);
        }
        // Include only the destination's first batch, not every preceding group.
        panel.navigationGroupId = groupId;
        document.getElementById('weg-group-navigation')?.classList.remove('is-expanded');
        renderBodyAndFooterOnly();
        const body = document.getElementById('weg-body');
        const card = body?.querySelector(`[data-weg-group-card="${cssEsc(groupId)}"]`);
        if (body && card) scrollContentToItem(body, card, { align: 'start', margin: parseFloat(getComputedStyle(body).paddingTop) || 0 });
    }
    function restoreMountedEditors(bodyEl, partial = false) {
        // Re-attach live accordion editor DOM nodes or rehydrate dirty drafts for re-expanded groups & deleted-entry cards
        for (const [uid, state] of [..._openEditors.entries()]) {
            const slot = bodyEl.querySelector(`[data-weg-acc-slot="${cssEsc(uid)}"]`);
            const row = bodyEl.querySelector(`[data-weg-entry-row="${cssEsc(uid)}"]`);
            if (slot instanceof HTMLElement) {
                if (row instanceof HTMLElement) row.classList.add('is-expanded');
                if (_mountedEditorEls.has(uid)) {
                    const existingPanel = _mountedEditorEls.get(uid);
                    if (existingPanel.parentElement !== slot) slot.appendChild(existingPanel);
                    syncAccordionPanelPreferences(existingPanel);
                    updateAccordionPanelChrome(existingPanel, state);
                } else {
                    const panelEl = createAccordionPanelShell(uid);
                    _mountedEditorEls.set(uid, panelEl);
                    slot.appendChild(panelEl);
                    if (state.loading) {
                        renderAccordionLoadingState(panelEl, uid);
                    } else if (state.error) {
                        renderAccordionErrorState(panelEl, uid, state.error);
                    } else {
                        const entryLoadSeq = state.loadSeq;
                        try {
                            const mountFn = typeof mountAccordionForm === 'function' ? mountAccordionForm : mountAccordionFormIntoPanel;
                            mountFn(panelEl, state, { hydrateFromDraft: true });
                        } catch (err) {
                            applyAccordionErrorIfCurrent(
                                uid,
                                state,
                                entryLoadSeq,
                                err?.message ? `渲染条目编辑器失败：${err.message}` : '渲染条目编辑器失败',
                                panelEl,
                            );
                        }
                    }
                }
            } else if (!partial) {
                const detachedPanel = _mountedEditorEls.get(uid);
                if (detachedPanel) {
                    state.stats?.dispose();
                    detachedPanel.remove();
                    _mountedEditorEls.delete(uid);
                }
                if (!state.dirty && !state.externalDeleted) {
                    _openEditors.delete(uid);
                }
            }
        }
    }
    function syncCollapseAll(backdrop, collapseTargets) {
        const collapseAllBtn = backdrop.querySelector('#weg-collapse-all');
        if (collapseAllBtn instanceof HTMLButtonElement) {
            const allCollapsed = collapseTargets.every((section) => section.effectiveCollapsed);
            collapseAllBtn.hidden = collapseTargets.length === 0;
            collapseAllBtn.querySelector('span').textContent = allCollapsed ? '全部展开' : '全部折叠';
            syncGroupChevronIcon(collapseAllBtn, !allCollapsed);
            collapseAllBtn.onclick = () => toggleCollapseAllGroups(collapseTargets.map(({ id }) => id), !allCollapsed);
        }
    }
    function toggleGroupCollapse(groupId, heading) {
        const stateBefore = heading?.getAttribute?.('aria-expanded') === 'false' ? 'collapsed' : 'expanded';
        if (!panel.currentBook) return recordFoldTraceBranch('entry-groups', { kind: 'group-collapse', branch: 'short-circuit:no-book', targetEl: heading, stateBefore });
        const settings = getSettings();
        const bookCfg = getBookConfigMutable(settings, panel.currentBook);
        const filtering = Boolean(panel.searchQuery.trim()) || panel.statusFilter !== 'all';
        let collapsed;
        if (filtering) {
            collapsed = !_filteredCollapsed.has(groupId);
            if (collapsed) _filteredCollapsed.add(groupId); else _filteredCollapsed.delete(groupId);
        } else if (groupId === SPECIAL_GROUP_UNGROUPED) {
            if (!bookCfg.groups.length) return recordFoldTraceBranch('entry-groups', { kind: 'group-collapse', branch: 'short-circuit:no-groups', targetEl: heading, stateBefore });
            collapsed = bookCfg.ungroupedCollapsed = !bookCfg.ungroupedCollapsed;
        } else {
            const group = bookCfg.groups.find(g => g.id === groupId);
            if (!group) return recordFoldTraceBranch('entry-groups', { kind: 'group-collapse', branch: 'short-circuit:group-missing', targetEl: heading, stateBefore });
            collapsed = group.collapsed = !group.collapsed;
        }
        const card = heading?.closest('.weg-group-card');
        const section = panel.navigationSections.find(sec => sec.id === groupId);
        const body = card?.closest('#weg-body');
        const anchor = captureFoldAnchor(body, heading);
        if (section && card instanceof HTMLElement) {
            applyFoldCard(card, section, collapsed, bookCfg);
            if (!filtering) deferFoldSave(panel.currentBook, [[groupId, collapsed]]);
            // Only a missing/unavailable card may use the historical fallback.
            const bodies = card.querySelectorAll('.weg-entry-list, .weg-group-empty');
            if (!collapsed && bodies.length === 0) {
                panel.navigationGroupId = groupId;
                renderBodyAndFooterOnly();
                return;
            }
            restoreFoldAnchor(body, anchor);
            updateFoldLoadMore(body);
            const backdrop = document.getElementById(MODAL_BACKDROP_ID);
            if (backdrop) syncCollapseAll(backdrop, panel.navigationSections.filter(sec => sec.canCollapse));
        } else {
            // An external/full refresh may have removed this card.
            if (!filtering) deferFoldSave(panel.currentBook, [[groupId, collapsed]]);
            renderBodyAndFooterOnly();
            return;
        }
        recordFoldTraceBranch('entry-groups', { kind: 'group-collapse', branch: collapsed ? 'applied:collapse' : 'applied:expand', targetEl: heading, stateBefore });
    }
    function toggleCollapseAllGroups(groupIds, collapsed) {
        if (!panel.currentBook || !groupIds.length) return;
        const settings = getSettings();
        const bookCfg = getBookConfigMutable(settings, panel.currentBook);
        const filtering = Boolean(panel.searchQuery.trim()) || panel.statusFilter !== 'all';
        const targets = new Set(groupIds);
        const body = document.getElementById('weg-body');
        const anchor = captureFoldAnchor(body);
        if (filtering) {
            for (const id of groupIds) {
                if (collapsed) _filteredCollapsed.add(id); else _filteredCollapsed.delete(id);
            }
        } else {
            for (const group of bookCfg.groups) if (targets.has(group.id)) group.collapsed = collapsed;
            if (targets.has(SPECIAL_GROUP_UNGROUPED)) bookCfg.ungroupedCollapsed = collapsed;
        }
        // Reuse every existing header. Expanding all respects the existing
        // page budget; forced dirty editors stay mounted even beyond that budget.
        for (const sec of panel.navigationSections) if (targets.has(sec.id)) sec.effectiveCollapsed = collapsed;
        const sliced = sliceGroupedSectionsForRender(panel.navigationSections, {
            limit: panel.visibleRenderLimit,
            alwaysIncludeUids: new Set(_openEditors.keys()), isFiltering: filtering,
        });
        const byId = new Map(sliced.sections.map(sec => [sec.id, sec.renderedEntries]));
        let immediate = 24;
        for (const sec of panel.navigationSections) {
            if (!targets.has(sec.id)) continue;
            const card = body?.querySelector(`[data-weg-group-card="${cssEsc(sec.id)}"]`);
            const requested = byId.get(sec.id) || [];
            applyFoldCard(card, sec, collapsed, bookCfg, requested, immediate);
            immediate = Math.max(0, immediate - requested.length);
        }
        restoreFoldAnchor(body, anchor);
        updateFoldLoadMore(body);
        const backdrop = document.getElementById(MODAL_BACKDROP_ID);
        if (backdrop) syncCollapseAll(backdrop, panel.navigationSections.filter(sec => sec.canCollapse));
        if (!filtering) deferFoldSave(panel.currentBook, groupIds.map(id => [id, collapsed]));
    }
    function toggleSelectAllVisibleEntries() {
        const settings = getSettings();
        const bookCfg = panel.currentBook ? getBookConfigMutable(settings, panel.currentBook) : normalizeBookConfig(null);
        toggleSelectedEntries([...getFilteredVisibleEntryUidSet(bookCfg)]);
    }

    function getFilteredVisibleEntryUidSet(bookCfg) {
        const settings = getSettings();
        const config = bookCfg || normalizeBookConfig(null);
        const actionable = getDatabaseActionableSummaries(panel.loadedSummaries, config);
        return matchEntries(actionable, panel.searchQuery, {
            multiTerm: Boolean(settings.searchMultiTerm),
            statusFilter: panel.statusFilter,
            greetingByUid: panel.greetingIndex?.byUid || null,
            pinnedEntrySet: new Set(config.pinnedEntryUids || []),
            pinnedGroupSet: new Set(config.pinnedGroupIds || []),
            assignments: config.assignments || {},
        });
    }

    function pruneSelectedUidsToVisible() {
        if (!panel.batchMode || _selectedUids.size === 0 || !panel.currentBook) return 0;
        const bookCfg = getBookConfigMutable(getSettings(), panel.currentBook);
        const visibleUidSet = getFilteredVisibleEntryUidSet(bookCfg);
        let removed = 0;
        for (const uid of [..._selectedUids]) {
            if (!visibleUidSet.has(uid)) {
                _selectedUids.delete(uid);
                removed += 1;
            }
        }
        return removed;
    }

    function getGroupEntryUids(bookCfg, groupId) {
        return getDatabaseActionableSummaries(panel.loadedSummaries, bookCfg)
            .filter((entry) => (bookCfg.assignments[entry.uid] || SPECIAL_GROUP_UNGROUPED) === groupId)
            .map((entry) => entry.uid);
    }

    const entrySelectionDomSync = createChunkedDomSync({ batchSize: 90 });
    function syncBatchSelectionUiInPlace(backdrop, uids = []) {
        if (!backdrop) return;
        const changed = new Set(uids.map(String));
        const settings = getSettings();
        const bookCfg = panel.currentBook ? getBookConfigMutable(settings, panel.currentBook) : normalizeBookConfig(null);
        const counts = new Map();
        for (const uid of getFilteredVisibleEntryUidSet(bookCfg)) {
            const gid = bookCfg.assignments[uid] || SPECIAL_GROUP_UNGROUPED;
            if (!counts.has(gid)) counts.set(gid, { total: 0, selected: 0 });
            const group = counts.get(gid);
            group.total++;
            if (_selectedUids.has(uid)) group.selected++;
        }
        const isFiltering = Boolean(panel.searchQuery.trim()) || panel.statusFilter !== 'all';
        const applyEntryRow = (row) => {
            if (!(row instanceof HTMLElement)) return;
            const uid = row.getAttribute('data-weg-entry-row') || '';
            if (changed.size > 0 && !changed.has(String(uid))) return;
            const selected = _selectedUids.has(String(uid));
            row.classList.toggle('is-batch-selected', selected);
        };
        const rows = backdrop.querySelectorAll('.weg-entry-row[data-weg-entry-row]');
        if (changed.size > 0) {
            rows.forEach(applyEntryRow);
        } else {
            entrySelectionDomSync.sync(rows, applyEntryRow, {
                scrollHost: backdrop.querySelector('.weg-modal-body'),
                isActive: () => backdrop.isConnected,
            });
        }
        backdrop.querySelectorAll('.weg-group-card[data-weg-group-card]').forEach((card) => {
            if (!(card instanceof HTMLElement)) return;
            const gid = card.getAttribute('data-weg-group-card') || '';
            const count = counts.get(gid);
            const allSelected = Boolean(count && count.selected === count.total);
            const mixed = Boolean(count?.selected && !allSelected);
            const batchCheck = card.querySelector('[data-weg-group-batch]');
            if (batchCheck instanceof HTMLInputElement) {
                batchCheck.checked = allSelected;
                batchCheck.indeterminate = mixed;
                if (mixed) batchCheck.setAttribute('data-weg-group-mixed', '');
                else batchCheck.removeAttribute('data-weg-group-mixed');
                batchCheck.setAttribute('aria-label', `${allSelected ? '取消全选' : '全选'} ${card.querySelector('.weg-group-name')?.textContent || ''}的${isFiltering ? '可见' : '全部'}条目`);
            }
        });
        // WHY: Batch updates must reach the live footer just like single-row selection.
        const footerEl = backdrop.querySelector('[data-weg-stage-bar]');
        const countEl = footerEl?.querySelector('.weg-footer-status strong');
        if (countEl) countEl.textContent = String(_selectedUids.size);
        const moveBtn = footerEl?.querySelector('[data-weg-footer-action="batch-move"]');
        if (moveBtn instanceof HTMLButtonElement) moveBtn.disabled = _selectedUids.size === 0;
    }

    function toggleSelectedEntries(uids) {
        if (!uids.length) return;
        const wasBatchMode = panel.batchMode;
        panel.batchMode = true;
        const allSelected = uids.every((uid) => _selectedUids.has(uid));
        for (const uid of uids) {
            if (allSelected) _selectedUids.delete(uid);
            else _selectedUids.add(uid);
        }
        const backdrop = typeof document !== 'undefined' ? document.getElementById(MODAL_BACKDROP_ID) : null;
        if (!wasBatchMode && backdrop) syncBatchMode(backdrop);
        syncBatchSelectionUiInPlace(backdrop, uids);
    }

    function updateQuickFilterBar(backdrop, bookCfg) {
        if (!backdrop) return;
        const pinnedCount = countPinnedEntries(panel.loadedSummaries, bookCfg);
        const pinnedCountEl = backdrop.querySelector('#weg-filter-pinned-count');
        if (pinnedCountEl instanceof HTMLElement) {
            pinnedCountEl.textContent = `(${pinnedCount})`;
        }
        backdrop.querySelectorAll('#weg-quick-filters [data-weg-filter]').forEach((btn) => {
            if (!(btn instanceof HTMLElement)) return;
            const active = btn.getAttribute('data-weg-filter') === panel.statusFilter;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
    }

    function updateUndoButtonInPlace(backdrop) {
        const footer = backdrop?.querySelector('[data-weg-stage-bar]');
        if (footer) renderBatchFooter(backdrop, backdrop.querySelector('#weg-body'), footer,
            panel.batchMode ? getFilteredVisibleEntryUidSet(getBookConfigMutable(getSettings(), panel.currentBook)).size : 0,
            Boolean(panel.searchQuery.trim()) || panel.statusFilter !== 'all');
    }

    function updatePinButtonElement(btn, isPinned, itemKind) {
        if (!(btn instanceof HTMLElement)) return;
        const label = itemKind === 'group'
            ? (isPinned ? '取消置顶分组' : '置顶分组')
            : (isPinned ? '取消置顶条目' : '置顶条目');
        btn.classList.toggle('is-pinned', isPinned);
        btn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
        btn.setAttribute('aria-label', label);
        btn.setAttribute('title', label);
        const icon = btn.querySelector('i, svg');
        if (icon) {
            const nextIcon = document.createElement('i');
            nextIcon.className = `fa-${isPinned ? 'solid' : 'regular'} fa-star`;
            nextIcon.setAttribute('aria-hidden', 'true');
            icon.replaceWith(nextIcon);
        }
    }

    function syncEntryPage(modal) {
        const presets = panel.activePage === 'presets';
        modal.querySelectorAll('[data-weg-page]').forEach((button) => {
            const active = button.dataset.wegPage === panel.activePage;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-selected', String(active));
        });
        for (const selector of ['.weg-filter-bar', '.weg-list-tools', '#weg-body']) {
            const element = modal.querySelector(selector);
            if (element) element.hidden = presets;
        }
        const nav = modal.querySelector('#weg-group-navigation');
        if (nav) nav.hidden = presets || panel.navigationSections.filter(sec => sec.visibleEntries.length > 0).length < 2;
        modal.querySelector('#weg-save-bar').hidden = !presets;
        const footer = modal.querySelector('[data-weg-stage-bar]');
        if (footer) footer.hidden = presets || !(panel.stageCount || panel.batchMode);
        if (!presets) measureGroupNavigation();
    }

    function makePresetDatabaseFilter(worldName, config) {
        if (!isDatabaseAutoGroupingEnabled(getSettings(), worldName, config)) return null;
        return (plan, summaries) => {
            const module = peekDatabaseAutoGroupModule();
            return module?.filterDatabaseTogglePlan(plan, summaries, config.assignments, { enabled: true }) || new Map();
        };
    }

    function renderSaveBindingBar(saveBarEl) {
        if (!(saveBarEl instanceof HTMLElement)) return;
        const nameDraft = saveBarEl.querySelector('#weg-preset-name')?.value || '';
        const expanded = saveBarEl.querySelector('#weg-preset-result details')?.open === true;
        const { saveCtx, profile } = getActiveChatBoundProfile(panel.currentBook);
        const chatAvailable = Boolean(saveCtx && saveCtx.primaryWorldName === panel.currentBook);
        const chatHint = !saveCtx ? '进入角色聊天后可保存聊天快照。'
            : !chatAvailable ? '选择当前聊天的主世界书后可保存聊天快照。' : '';
        const settings = getSettings();
        const bookConfig = normalizeBookConfig(settings.books?.[panel.currentBook]);
        const ready = Boolean(panel.currentBook && panel.loadedSummaries.length && !panel.loadError);
        const currentRevision = ready ? computeToggleBookRevision(panel.loadedSummaries) : '';
        const singletonCheck = ready
            ? presetUndoStore.canUndo({ target: panel.currentBook, revision: currentRevision })
            : { ok: false };
        const action = _undoStacks.get(panel.currentBook)?.at(-1);
        const canShowFallbackUndo = !singletonCheck.ok && Boolean(action && !action.presetSwitch && getUndoCount(panel.currentBook));
        const undoHtml = singletonCheck.ok
            ? `<button type="button" class="weg-btn weg-btn-subtle weg-preset-undo" data-weg-preset-action="undo" ${panel.writingToggle ? 'disabled' : ''}>${UNDO_SVG}<span>撤回切换</span></button>`
            : (canShowFallbackUndo
                ? `<button type="button" class="weg-btn weg-btn-subtle weg-preset-undo" data-weg-preset-action="undo" ${panel.writingToggle ? 'disabled' : ''}>${UNDO_SVG}<span>撤回上一步</span></button>`
                : '');
        const filterPlan = ready ? makePresetDatabaseFilter(panel.currentBook, bookConfig) : null;
        const presetPreviews = new Map();
        if (ready) {
            for (const item of bookConfig.togglePresets) {
                presetPreviews.set(item.id, buildFilteredTogglePresetPlan(panel.loadedSummaries, item, { filterPlan }));
            }
        }
        const modeDraft = panel.presetModeDraft === TOGGLE_PRESET_MODES.PARTIAL
            ? TOGGLE_PRESET_MODES.PARTIAL
            : TOGGLE_PRESET_MODES.FULL;
        const actionable = ready ? getDatabaseActionableSummaries(panel.loadedSummaries, bookConfig, panel.currentBook) : [];
        const partialEntries = modeDraft === TOGGLE_PRESET_MODES.PARTIAL
            ? actionable.map((entry) => ({
                uid: entry.uid,
                disabled: Boolean(entry.disabled),
                label: entryDisplayLabel(entry),
            }))
            : [];
        const partialSelectedUids = _selectedUids.size > 0 ? new Set(_selectedUids) : null;
        saveBarEl.innerHTML = renderTogglePresetsPage({
            presets: bookConfig.togglePresets,
            presetPreviews,
            greetings: panel.greetingIndex?.presetGreetings || [], chatHint, profile, chatAvailable,
            busy: panel.writingToggle || panel.loadingBook,
            ready,
            nameDraft,
            modeDraft,
            partialEntries,
            partialSelectedUids,
            editingId: panel.editingPresetId,
            undoHtml,
            backup: bookConfig.toggleBackup,
            resultHtml: renderTogglePresetResult(panel.presetResult, { undoHtml, expanded, filter: panel.presetChangeFilter, limit: panel.presetChangeLimit }),
        });
    }

    function rememberPresetSwitch(worldName, result, name, extra = {}) {
        ensureOperationBackup(worldName, result);
        if (result.changedCount > 0 || result.savedToChat) {
            const reversePlan = new Map(result.appliedChanges.map(({ uid, disabled }) => [uid, !disabled]));
            if (result.changedCount > 0) {
                presetUndoStore.set({
                    target: worldName,
                    revision: computeToggleBookRevision(result.summaries),
                    presetId: extra.presetId || '',
                    presetName: name,
                    reversePlan,
                });
            }
            pushUndoAction(worldName, {
                togglePlan: reversePlan,
                presetSwitch: true, label: '撤回切换', ...extra,
            });
        }
        if (panel.currentBook === worldName && panel.isOpen) {
            const byUid = new Map(result.summaries.map((entry) => [entry.uid, entry]));
            panel.presetResult = {
                name,
                filteredOutCount: Number(extra.filteredOutCount || 0),
                missingCount: Number(extra.missingCount || 0),
                changes: result.appliedChanges.map(({ uid, disabled }) => ({
                    uid,
                    disabled,
                    title: byUid.get(uid)?.rawComment || byUid.get(uid)?.keys?.[0] || `条目 #${uid}`,
                })),
            };
            panel.presetChangeFilter = result.appliedChanges.some(({ disabled }) => !disabled) ? 'enabled' : 'disabled';
            panel.presetChangeLimit = 60;
            const page = document.getElementById('weg-save-bar');
            if (page) page.scrollTop = 0;
        }
        adoptGroupToggleSummaries(worldName, result.summaries);
        syncAllNativeEntryPoints();
    }

    async function undoSingletonPresetSwitch(worldName) {
        const snapshot = presetUndoStore.get();
        if (!snapshot) return false;
        if (snapshot.target !== worldName) {
            showToast('warning', '只能撤回原世界书的最近一次方案切换');
            return true;
        }
        const callbacks = panel.callbacks;
        let rejectionReason = '';
        try {
            setGroupToggleBusy(true);
            const result = await applyWorldbookTogglePlan(worldName, (summaries) => {
                if (panel.callbacks !== callbacks) return new Map();
                const liveRevision = computeToggleBookRevision(summaries);
                const check = presetUndoStore.canUndo({ target: worldName, revision: liveRevision });
                if (!check.ok) {
                    rejectionReason = check.reason;
                    return new Map();
                }
                const config = normalizeBookConfig(getSettings().books?.[worldName]);
                const filterPlan = makePresetDatabaseFilter(worldName, config);
                return filterPlan ? filterPlan(check.record.reversePlan, summaries) : check.record.reversePlan;
            }, { preserveNativePosition: true });
            if (panel.callbacks !== callbacks) return true;
            if (rejectionReason) {
                presetUndoStore.clear(worldName);
                renderSaveBindingBar(document.getElementById('weg-save-bar'));
                showToast('warning', '世界书条目状态已变化，已取消旧切换撤回');
                return true;
            }
            if (!result.ok) {
                showToast('error', result.error || '撤回切换失败');
                return true;
            }
            presetUndoStore.clear();
            const stack = _undoStacks.get(worldName);
            if (Array.isArray(stack)) {
                for (let i = stack.length - 1; i >= 0; i -= 1) {
                    if (stack[i]?.presetSwitch) { stack.splice(i, 1); break; }
                }
            }
            if (panel.currentBook === worldName && panel.isOpen) {
                const byUid = new Map(result.summaries.map((entry) => [entry.uid, entry]));
                panel.presetResult = {
                    name: snapshot.presetName,
                    undone: true,
                    changes: result.appliedChanges.map(({ uid, disabled }) => ({
                        uid,
                        disabled,
                        title: byUid.get(uid)?.rawComment || byUid.get(uid)?.keys?.[0] || `条目 #${uid}`,
                    })),
                };
                panel.presetChangeFilter = result.appliedChanges.some(({ disabled }) => !disabled) ? 'enabled' : 'disabled';
                panel.presetChangeLimit = 60;
            }
            adoptGroupToggleSummaries(worldName, result.summaries);
            syncAllNativeEntryPoints();
            return true;
        } catch (error) {
            showToast('error', `撤回切换失败：${error?.message || ''}`);
            return true;
        } finally {
            if (panel.callbacks === callbacks) setGroupToggleBusy(false, worldName);
        }
    }

    function ensureOperationBackup(worldName, result) {
        if (!result.changedCount) return;
        const settings = getSettings();
        const config = normalizeBookConfig(settings.books?.[worldName]);
        if (config.toggleBackup) return;
        const changes = new Map(result.appliedChanges.map(({ uid, disabled }) => [uid, !disabled]));
        const snapshot = captureTogglePreset('backup', '操作前', getDatabaseActionableSummaries(result.summaries,
            normalizeBookConfig(getSettings().books?.[worldName]), worldName).map((entry) =>
            changes.has(entry.uid) ? { ...entry, disabled: changes.get(entry.uid) } : entry));
        config.toggleBackup = { createdAt: Date.now(), states: snapshot.states };
        persistBookConfig(settings, worldName, config);
    }

    function presetVersionRecord(config, preset, after) {
        const index = config.togglePresets.findIndex(item => item.id === preset.id);
        if (index < 0 || JSON.stringify(config.togglePresets[index]) !== JSON.stringify(preset)) return null;
        return { before: JSON.parse(JSON.stringify(preset)), after, index,
            previousId: config.togglePresets[index - 1]?.id, nextId: config.togglePresets[index + 1]?.id };
    }

    function showPresetConfigUndo(worldName, message, apply, refresh) {
        showUndoBanner({ message, durationMs: 5000, onUndo: () => {
            if (!getWorldNames().includes(worldName)) { showToast('warning', '世界书已失效，未恢复方案'); return; }
            const settings = getSettings();
            const current = normalizeBookConfig(settings.books?.[worldName]);
            if (!apply(current)) { showToast('warning', '方案或备份已变化，未覆盖新改动'); return; }
            persistBookConfig(settings, worldName, current);
            if (panel.currentBook === worldName && document.getElementById('weg-save-bar')?.isConnected) refresh();
            showToast('success', '已恢复方案或备份');
        } });
    }

    async function handlePresetAction(button) {
        if (!panel.currentBook || panel.writingToggle || panel.loadingBook) return;
        const action = button.dataset.wegPresetAction;
        const worldName = panel.currentBook;
        const settings = getSettings();
        const config = normalizeBookConfig(settings.books?.[worldName]);
        const preset = config.togglePresets.find((item) => item.id === button.dataset.presetId);
        const input = document.getElementById('weg-preset-name');
        const refresh = () => renderSaveBindingBar(document.getElementById('weg-save-bar'));
        if (action === 'undo') {
            if (presetUndoStore.get()?.target === worldName) return undoSingletonPresetSwitch(worldName);
            return undoWorldbookGroupChange(worldName);
        }
        if (action === 'set-mode') {
            panel.presetModeDraft = button.dataset.presetMode === TOGGLE_PRESET_MODES.PARTIAL
                ? TOGGLE_PRESET_MODES.PARTIAL
                : TOGGLE_PRESET_MODES.FULL;
            refresh();
            return;
        }
        if (action === 'more-changes') { panel.presetChangeLimit += 60; refresh(); return; }
        if (action === 'cancel-rename') { panel.editingPresetId = ''; if (input) input.value = ''; refresh(); return; }
        if (action === 'save-new') {
            const name = input?.value.trim();
            if (!name) { showToast('warning', '请填写方案名称'); return; }
            if (!panel.editingPresetId && config.togglePresets.length >= 50) { showToast('warning', '本书最多保存 50 套方案，请先删除不需要的方案'); return; }
            const existing = config.togglePresets.find((item) => item.id === panel.editingPresetId);
            let saved = null;
            if (existing) {
                saved = { ...existing, name };
            } else {
                const actionable = getDatabaseActionableSummaries(panel.loadedSummaries, config, worldName);
                const mode = panel.presetModeDraft === TOGGLE_PRESET_MODES.PARTIAL
                    ? TOGGLE_PRESET_MODES.PARTIAL
                    : TOGGLE_PRESET_MODES.FULL;
                let includeUids = null;
                if (mode === TOGGLE_PRESET_MODES.PARTIAL) {
                    const saveBarEl = document.getElementById('weg-save-bar');
                    const checked = [...(saveBarEl?.querySelectorAll('[data-weg-partial-uid]:checked') || [])]
                        .map((el) => el.getAttribute('data-weg-partial-uid'))
                        .filter(Boolean);
                    if (!checked.length) { showToast('warning', '请至少勾选 1 个条目'); return; }
                    includeUids = checked;
                }
                saved = captureTogglePreset(createGroupId('preset'), name, actionable, { mode, includeUids });
            }
            config.togglePresets = upsertTogglePreset(config.togglePresets, saved);
            persistBookConfig(settings, worldName, config);
            panel.editingPresetId = '';
            panel.presetModeDraft = TOGGLE_PRESET_MODES.FULL;
            if (input) input.value = '';
            refresh();
            showToast('success', '已保存方案');
            return;
        }
        if (action === 'restore-backup') {
            if (!config.toggleBackup) return;
            return applyUserTogglePreset(worldName, { id: 'backup', name: '操作前备份', mode: TOGGLE_PRESET_MODES.FULL, states: config.toggleBackup.states });
        }
        if (action === 'replace-backup') {
            const before = config.toggleBackup ? JSON.parse(JSON.stringify(config.toggleBackup)) : null;
            config.toggleBackup = { createdAt: Date.now(), states: captureTogglePreset('backup', '操作前',
                getDatabaseActionableSummaries(panel.loadedSummaries, config, worldName)).states };
            persistBookConfig(settings, worldName, config); refresh();
            const actualBackup = normalizeBookConfig(getSettings().books?.[worldName]).toggleBackup;
            const after = actualBackup ? JSON.parse(JSON.stringify(actualBackup)) : null;
            if (JSON.stringify(after) === JSON.stringify(config.toggleBackup) && JSON.stringify(before) !== JSON.stringify(after)) {
                showPresetConfigUndo(worldName, '已替换操作前备份', current => {
                    if (JSON.stringify(current.toggleBackup) !== JSON.stringify(after)) return false;
                    current.toggleBackup = before;
                    return true;
                }, refresh);
            }
            return;
        }
        if (!preset) return;
        if (action === 'menu') {
            openFloatingMenu(button, [
                { label: '用当前开关更新方案', icon: 'fa-floppy-disk', onClick: async () => {
                    if (panel.currentBook !== worldName) return;
                    const liveSettings = getSettings();
                    const current = normalizeBookConfig(liveSettings.books?.[worldName]);
                    const actionable = getDatabaseActionableSummaries(panel.loadedSummaries, current, worldName);
                    const isPartial = preset.mode === TOGGLE_PRESET_MODES.PARTIAL;
                    const next = captureTogglePreset(preset.id, preset.name, actionable, {
                        mode: isPartial ? TOGGLE_PRESET_MODES.PARTIAL : TOGGLE_PRESET_MODES.FULL,
                        includeUids: isPartial ? Object.keys(preset.states || {}) : null,
                    });
                    const record = presetVersionRecord(current, preset, next);
                    if (!record) { showToast('warning', '方案已变化，请重新选择'); return; }
                    if (JSON.stringify(record.before) === JSON.stringify(record.after)) return;
                    current.togglePresets = upsertTogglePreset(current.togglePresets, next);
                    persistBookConfig(liveSettings, worldName, current); refresh();
                    const after = normalizeBookConfig(getSettings().books?.[worldName]).togglePresets.find(item => item.id === preset.id);
                    if (JSON.stringify(after) === JSON.stringify(next)) showPresetConfigUndo(worldName, '已更新方案', cfg => {
                        const restored = restoreVersionedListRecord(cfg.togglePresets, { ...record, maxItems: 50 });
                        if (!restored) return false;
                        cfg.togglePresets = restored; return true;
                    }, refresh);
                } },
                { label: '重命名', icon: 'fa-pen', onClick: () => {
                    panel.editingPresetId = preset.id;
                    const field = document.getElementById('weg-preset-name');
                    if (field) field.value = preset.name;
                    refresh();
                    document.getElementById('weg-save-bar').scrollTop = 0;
                } },
                { label: '删除方案', icon: 'fa-trash', onClick: async () => {
                    const liveSettings = getSettings();
                    const current = normalizeBookConfig(liveSettings.books?.[worldName]);
                    const record = presetVersionRecord(current, preset, null);
                    if (!record) { showToast('warning', '方案已变化，请重新选择'); return; }
                    current.togglePresets = current.togglePresets.filter((item) => item.id !== preset.id);
                    persistBookConfig(liveSettings, worldName, current);
                    if (panel.currentBook === worldName) refresh();
                    const after = normalizeBookConfig(getSettings().books?.[worldName]).togglePresets;
                    if (!after.some(item => item.id === preset.id)) showPresetConfigUndo(worldName, '已删除方案', cfg => {
                        const restored = restoreVersionedListRecord(cfg.togglePresets, { ...record, maxItems: 50 });
                        if (!restored) return false;
                        cfg.togglePresets = restored; return true;
                    }, refresh);
                } },
            ]);
            return;
        }
        if (action !== 'apply') return;
        return applyUserTogglePreset(worldName, preset);
    }

    async function applyUserTogglePreset(worldName, preset) {
        const callbacks = panel.callbacks;
        let evaluation = null;
        try {
            setGroupToggleBusy(true);
            const result = await applyWorldbookTogglePlan(worldName, (summaries) => {
                if (panel.callbacks !== callbacks) return new Map();
                const config = normalizeBookConfig(getSettings().books?.[worldName]);
                const filterPlan = makePresetDatabaseFilter(worldName, config);
                evaluation = buildFilteredTogglePresetPlan(summaries, preset, { filterPlan });
                return evaluation.ok ? evaluation.plan : new Map();
            }, { preserveNativePosition: true });
            if (panel.callbacks !== callbacks) return;
            if (evaluation && !evaluation.ok) {
                if (panel.currentBook === worldName && panel.isOpen) {
                    panel.presetResult = { name: preset.name, error: evaluation.error, changes: [] };
                    renderSaveBindingBar(document.getElementById('weg-save-bar'));
                }
                showToast('warning', evaluation.error || '条目 UID 不匹配，已拒绝写入');
                return;
            }
            if (!result.ok) { showToast('error', result.error || '切换失败'); return; }
            rememberPresetSwitch(worldName, result, preset.name, {
                presetId: preset.id,
                mode: preset.mode,
                filteredOutCount: evaluation?.filteredOutCount || 0,
                missingCount: evaluation?.missingUids?.length || 0,
            });
        } catch (error) { showToast('error', `切换失败：${error?.message || ''}`); }
        finally { if (panel.callbacks === callbacks) setGroupToggleBusy(false, worldName); }
    }

    function applySessionOrderToGroupedView(grouped) {
        if (!grouped || !Array.isArray(grouped.sections)) return grouped;
        const groupOrderMap = new Map(panel.sessionGroupOrder.map((id, idx) => [id, idx]));

        const orderedSections = [...grouped.sections].sort((a, b) => {
            const ia = groupOrderMap.has(a.id) ? groupOrderMap.get(a.id) : Number.MAX_SAFE_INTEGER;
            const ib = groupOrderMap.has(b.id) ? groupOrderMap.get(b.id) : Number.MAX_SAFE_INTEGER;
            return ia - ib;
        });

        return { ...grouped, sections: orderedSections };
    }

    function renderBodyAndFooterOnly() {
        closeFloatingMenu();
        if (!panel.isOpen || typeof document === 'undefined') return;
        const backdrop = document.getElementById(MODAL_BACKDROP_ID);
        if (!backdrop) return;

        const statsEl = backdrop.querySelector('#weg-header-stats');
        const saveBarEl = backdrop.querySelector('#weg-save-bar');
        const bodyEl = backdrop.querySelector('#weg-body');
        const footerEl = backdrop.querySelector('[data-weg-stage-bar]') || backdrop.querySelector('#weg-footer');
        if (!(bodyEl instanceof HTMLElement) || !(footerEl instanceof HTMLElement)) return;
        foldQueue.cancelAll();
        panel.navigationSections = [];
        databaseDisplay = { total: 0, shown: 0 };
        const prevScrollTop = bodyEl.scrollTop;
        const collapseTargets = [];
        let navigationSections = [];
        let visibleSelectableCount = 0;
        let hasActiveFilter = false;
        const settings = getSettings();
        const bookCfg = panel.currentBook ? getBookConfigMutable(settings, panel.currentBook) : normalizeBookConfig(null);
        const databaseAutoToggle = backdrop.querySelector('#weg-auto-database-grouping');
        const databaseAutoStatus = backdrop.querySelector('#weg-database-auto-status');
        if (!getDatabaseRuntimeApi()) {
            backdrop.querySelector('#weg-database-auto-control')?.remove();
            backdrop.querySelector('#weg-set-database-auto-global')?.closest('.weg-setting-row')?.remove();
        }
        const databaseEnabled = Boolean(panel.currentBook && isDatabaseAutoGroupingEnabled(settings, panel.currentBook, bookCfg));
        const databaseRefreshMode = syncDatabaseTableUpdateBinding(bookCfg);
        const databaseView = databaseEnabled && !panel.loadingBook
            ? getDatabaseGroupingView(panel.loadedSummaries, bookCfg)
            : { sections: [], readOnlyUids: new Set(), classifiedCount: 0, controlCount: 0 };
        // WHY: Rows that become database-derived are no longer selectable; drop stale batch selections before rendering counts.
        for (const uid of databaseView.readOnlyUids) _selectedUids.delete(uid);
        setDatabaseAutoGroupingDiagnostic({
            enabled: databaseEnabled,
            recognizedCount: databaseView.classifiedCount,
            refreshState: databaseEnabled ? panel.databaseRefreshState : 'off',
        });
        const databaseStatusLabel = {
            off: '已关闭',
            ready: '可手动刷新',
            manual: '可手动刷新',
            refreshing: '正在刷新',
            error: '刷新失败，请手动重试',
        }[panel.databaseRefreshState] || '可手动刷新';
        const databaseRecognizedCount = databaseView.classifiedCount;
        const databaseStatusText = databaseRefreshMode === 'callback' && panel.databaseRefreshState === 'ready'
            ? `已识别 ${databaseRecognizedCount} 条 · 自动同步中`
            : ['refreshing', 'error'].includes(panel.databaseRefreshState)
                ? `已识别 ${databaseRecognizedCount} 条 · ${databaseStatusLabel}`
                : `已识别 ${databaseRecognizedCount} 条数据库条目`;
        if (databaseAutoToggle instanceof HTMLInputElement) {
            databaseAutoToggle.checked = isDatabaseAutoGroupingBookPreferenceEnabled(bookCfg);
            databaseAutoToggle.disabled = !panel.currentBook || panel.loadingBook || !settings.databaseAutoGroupingEnabled;
        }
        if (databaseAutoStatus instanceof HTMLElement) {
            databaseAutoStatus.hidden = !databaseEnabled;
            databaseAutoStatus.textContent = !panel.currentBook
                ? '选择世界书后继承默认设置'
                : databaseEnabled
                    ? databaseStatusText
                    : settings.databaseAutoGroupingEnabled === false ? '总开关已关闭；本书设置会保留' : '本书已关闭';
            const control = backdrop.querySelector('#weg-database-auto-control');
            if (control instanceof HTMLElement) {
                control.dataset.enabled = String(databaseEnabled);
                control.dataset.classified = String(databaseView.classifiedCount);
                control.dataset.refreshMode = databaseRefreshMode;
                control.dataset.refreshState = panel.databaseRefreshState;
            }
        }

        // Detach live mounted accordion panels before rebuilding list HTML so cursor/undo/focus stay intact
        for (const [uid, panelEl] of [..._mountedEditorEls.entries()]) {
            panelEl.remove();
            if (!_openEditors.has(uid)) {
                _mountedEditorEls.delete(uid);
            }
        }

        const actionableSummaries = databaseView.readOnlyUids.size
            ? panel.loadedSummaries.filter((entry) => !databaseView.readOnlyUids.has(String(entry.uid)))
            : panel.loadedSummaries;
        const statsGrouped = buildGroupedView(panel.loadedSummaries, bookCfg, { sortPinned: !panel.freezePinnedOrder, sortPinnedEntries: false });
        let grouped = buildGroupedView(actionableSummaries, bookCfg, { sortPinned: !panel.freezePinnedOrder, sortPinnedEntries: false });
        if (panel.freezePinnedOrder) {
            grouped = applySessionOrderToGroupedView(grouped);
        } else {
            panel.sessionGroupOrder = grouped.sections.map((s) => s.id);
        }

        updateQuickFilterBar(backdrop, bookCfg);
        renderSaveBindingBar(saveBarEl);

        if (statsEl instanceof HTMLElement) {
            if (!panel.currentBook) {
                statsEl.textContent = '';
            } else if (panel.loadingBook) {
                statsEl.textContent = '正在读取…';
            } else {
                statsEl.textContent = `已开 ${statsGrouped.totalEnabled} / ${statsGrouped.totalEntries} 条`;
            }
        }

        const orphanedDrafts = (panel.currentBook && !panel.loadingBook && !panel.loadError)
            ? collectOrphanedOpenDrafts(_openEditors, panel.loadedSummaries, panel.currentBook)
            : [];
        for (const item of orphanedDrafts) {
            const st = _openEditors.get(item.uid);
            if (st) {
                st.externalDeleted = true;
                st.externalStale = true;
            }
        }
        const deletedDraftsHtml = orphanedDrafts.length > 0 ? `
        <div class="weg-deleted-drafts-wrap" id="weg-deleted-drafts-wrap">
            ${orphanedDrafts.map((item) => {
                    const titleSuffix = item.title ? `（${item.title}）` : '';
                    return `
                    <section class="weg-deleted-draft-card" data-weg-deleted-uid="${esc(item.uid)}">
                        <div class="weg-deleted-draft-head">
                            <div class="weg-deleted-draft-msg">
                                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                                <span>${esc(item.title || `条目 #${item.uid}`)} 已被其他操作删除，已保留你的未保存草稿</span>
                            </div>
                            <div class="weg-deleted-draft-actions">
                                <button type="button" class="weg-mini-btn" data-weg-deleted-action="copy" data-weg-deleted-uid="${esc(item.uid)}">复制草稿</button>
                                <button type="button" class="weg-mini-btn is-danger" data-weg-deleted-action="discard" data-weg-deleted-uid="${esc(item.uid)}">放弃此草稿</button>
                            </div>
                        </div>
                        <div class="weg-acc-slot" data-weg-acc-slot="${esc(item.uid)}"></div>
                    </section>
                `;
                }).join('')}
        </div>
    ` : '';

        if (!panel.currentBook) {
            bodyEl.innerHTML = `
            <div class="weg-empty-state">
                <p class="weg-empty-title">当前还没有可管理的世界书</p>
                <p class="weg-empty-desc">先在酒馆导入或创建世界书后，即可在这里按分组、IF 线或情境管理条目开关。</p>
            </div>
        `;
        } else if (panel.loadingBook) {
            bodyEl.innerHTML = `
            <div class="weg-empty-state">
                <p class="weg-empty-title">正在读取「${esc(panel.currentBook)}」…</p>
                <p class="weg-empty-desc">采用不占宿主缓存的轻量直读方式，仅加载条目摘要。</p>
            </div>
        `;
        } else if (panel.loadError) {
            bodyEl.innerHTML = `
            <div class="weg-empty-state">
                <p class="weg-empty-title">${esc(panel.loadError)}</p>
                <p class="weg-empty-desc">请点击上方刷新按钮重试，或检查该世界书文件是否仍存在。</p>
            </div>
        `;
        } else {
            if (panel.loadedSummaries.length === 0) {
                bodyEl.innerHTML = `${deletedDraftsHtml}
                <div class="weg-empty-state">
                    <p class="weg-empty-title">「${esc(panel.currentBook)}」里还没有条目</p>
                    <p class="weg-empty-desc">在酒馆原生世界书编辑器新建条目后，点击上方刷新即可开始分组。</p>
                </div>
            `;
            } else {
                const pinnedEntrySet = new Set(grouped.pinnedEntryUids || []);
                const pinnedGroupSet = new Set(grouped.pinnedGroupIds || []);
                const allMatchedUidSet = matchEntries(panel.loadedSummaries, panel.searchQuery, {
                    multiTerm: Boolean(settings.searchMultiTerm),
                    statusFilter: panel.statusFilter,
                    greetingByUid: panel.greetingIndex?.byUid || null,
                    pinnedEntrySet,
                    pinnedGroupSet,
                    assignments: bookCfg.assignments,
                });
                const matchedUidSet = new Set([...allMatchedUidSet].filter((uid) => !databaseView.readOnlyUids.has(uid)));
                const isFiltering = Boolean(panel.searchQuery.trim()) || panel.statusFilter !== 'all';
                hasActiveFilter = isFiltering;
                visibleSelectableCount = matchedUidSet.size;

                const conflictNoticeHtml = grouped.ifLineSummary.hasConflict ? `
                <div class="weg-inline-notice">
                    <span>当前有 ${grouped.ifLineSummary.activeGroupNames.length} 条 IF 线同时存在开启条目（${esc(grouped.ifLineSummary.activeGroupNames.join('、'))}）。开启任意一条 IF 线组将自动收起其余线。</span>
                </div>
            ` : '';

                const candidateSections = [];
                for (const sec of grouped.sections) {
                    if (sec.isUngrouped && sec.totalCount === 0
                        && (grouped.sections.length > 1 || databaseView.sections.length > 0)) {
                        continue;
                    }
                    const visibleEntries = isFiltering
                        ? sec.entries.filter((e) => matchedUidSet.has(e.uid))
                        : sec.entries;
                    if (isFiltering && visibleEntries.length === 0) {
                        continue;
                    }
                    const canCollapse = !sec.isUngrouped || bookCfg.groups.length > 0;
                    const candidate = {
                        ...sec,
                        visibleEntries,
                        canCollapse,
                        effectiveCollapsed: canCollapse && (isFiltering ? _filteredCollapsed.has(sec.id) : sec.collapsed),
                    };
                    candidateSections.push(candidate);
                    if (canCollapse) collapseTargets.push(candidate);
                }
                navigationSections = candidateSections;
                panel.navigationSections = candidateSections;

                const sliced = sliceGroupedSectionsForRender(candidateSections, {
                    limit: panel.visibleRenderLimit,
                    alwaysIncludeUids: new Set([
                        ..._openEditors.keys(),
                        ...(candidateSections.find(({ id }) => id === panel.navigationGroupId)?.visibleEntries || [])
                            .slice(0, INCREMENTAL_RENDER_STEP).map(({ uid }) => uid),
                    ]),
                    isFiltering,
                });

                const sectionsHtml = [];
                for (const sec of sliced.sections) {
                    const liveSection = panel.navigationSections.find(candidate => candidate.id === sec.id);
                    if (liveSection) liveSection.mountedCount = sec.renderedEntries.length;

                    let modeBadge = '';
                    if (sec.mode === GROUP_MODES.IF_LINE) {
                        modeBadge = '<span class="weg-badge weg-badge-if" title="同组条目可以一起开启。开启本组会关闭本书其他 IF 线组。">IF 线 · 组间互斥</span>';
                    } else if (sec.mode === GROUP_MODES.SCENE) {
                        const sceneAutoOn = settings.enableSceneAutoToggle !== false;
                        modeBadge = `<span class="weg-badge weg-badge-scene" title="${sceneAutoOn ? '日常自动关闭，最近对话出现触发词时当轮自动开启' : '情境自动开关已在设置中关闭，当前仅手动控制'}">情境按需</span>`;
                    } else if (sec.mode === GROUP_MODES.RADIO) {
                        modeBadge = '<span class="weg-badge weg-badge-radio" title="开启本组任意一条时，自动关闭本组其余条目">组内单选</span>';
                    }

                    const hasCollapsedDirty = sec.effectiveCollapsed
                        && sec.entries.some((e) => Boolean(_openEditors.get(e.uid)?.dirty));
                    const dirtyBadgeHtml = hasCollapsedDirty
                        ? '<span class="weg-badge weg-badge-dirty" title="该折叠分组内存在未保存的内联编辑草稿">未保存</span>'
                        : '';

                    const switchOn = sec.mode === GROUP_MODES.RADIO ? sec.enabledCount > 0 : sec.allEnabled;
                    const switchPartial = !switchOn && sec.someEnabled;
                    const hasEnabled = sec.allEnabled || sec.someEnabled;
                    const toggleLabel = hasEnabled ? '关闭整组并记住搭配' : bookCfg.pausedGroupStates[sec.id] ? '恢复上次搭配' : '开启整组条目';

                    let rowsHtml = '';
                    if (!sec.effectiveCollapsed) {
                        if (sec.visibleEntries.length === 0) {
                            rowsHtml = `<div class="weg-group-empty">暂无条目，可通过「批量」或条目菜单移入</div>`;
                        } else {
                            rowsHtml = `<div class="weg-entry-list">${sec.renderedEntries.map((entry) => renderEntryItemHtml(entry, pinnedEntrySet.has(entry.uid))).join('')}</div>`;
                        }
                    }

                    const pinGroupBtnHtml = `<button
                        type="button"
                        class="weg-pin-btn${sec.pinned ? ' is-pinned' : ''}"
                        data-weg-pin-group="${esc(sec.id)}"
                        aria-pressed="${sec.pinned ? 'true' : 'false'}"
                        aria-label="${sec.pinned ? '取消置顶分组' : '置顶分组'}"
                        title="${sec.pinned ? '取消置顶分组' : '置顶分组'}"
                    ><i class="fa-${sec.pinned ? 'solid' : 'regular'} fa-star" aria-hidden="true"></i></button>`;

                    const batchScopeEntries = isFiltering ? sec.visibleEntries : sec.entries;
                    const batchScopeCount = batchScopeEntries.length;
                    const selectedCount = panel.batchMode ? batchScopeEntries.filter((entry) => _selectedUids.has(entry.uid)).length : 0;
                    const allSelected = selectedCount > 0 && selectedCount === batchScopeCount;
                    const batchCheckHtml = `<input type="checkbox" class="weg-group-batch-check"${panel.batchMode ? '' : ' hidden'}
                    data-weg-group-batch="${esc(sec.id)}" aria-label="${allSelected ? '取消全选' : '全选'} ${esc(sec.name)}的${isFiltering ? '可见' : '全部'}条目"
                    ${allSelected ? 'checked' : ''} ${selectedCount && !allSelected ? 'data-weg-group-mixed' : ''} ${batchScopeCount === 0 ? 'disabled' : ''}>`;
                    sectionsHtml.push(`
                    <section class="weg-group-card${sec.mode === GROUP_MODES.IF_LINE && sec.enabledCount > 0 ? ' is-active-if' : ''}${sec.pinned ? ' is-pinned' : ''}${sec.effectiveCollapsed ? ' is-collapsed' : ''}" data-weg-group-card="${esc(sec.id)}">
                        <div class="weg-group-header"${sec.canCollapse ? ` data-weg-group-header="${esc(sec.id)}" aria-expanded="${!sec.effectiveCollapsed}"` : ''}>
                            <div class="weg-group-header-main">
                                ${batchCheckHtml}
                                <i class="fa-solid ${sec.canCollapse ? `fa-chevron-${sec.effectiveCollapsed ? 'right' : 'down'}` : 'fa-list-ul'} weg-chevron" aria-hidden="true"></i>
                                <span class="weg-group-name">${esc(sec.name)}</span>
                                ${modeBadge}
                                ${dirtyBadgeHtml}
                                <span class="weg-group-count">${sec.enabledCount}/${sec.totalCount}</span>
                            </div>
                            <div class="weg-row-controls">
                                ${pinGroupBtnHtml}
                                <button
                                    type="button"
                                    class="weg-switch${switchOn ? ' is-on' : ''}${switchPartial ? ' is-partial' : ''}"
                                    role="switch"
                                    aria-checked="${switchOn ? 'true' : 'false'}"
                                    aria-label="${toggleLabel}：${esc(sec.name)}"
                                    title="${toggleLabel}"
                                    data-weg-group-toggle="${esc(sec.id)}"
                                    ${sec.totalCount === 0 || panel.writingToggle ? 'disabled' : ''}
                                >
                                    <span class="weg-switch-thumb"></span>
                                </button>
                                <button
                                    type="button"
                                    class="weg-more-btn"
                                    aria-label="分组操作菜单"
                                    aria-expanded="false"
                                    data-weg-group-menu="${esc(sec.id)}"
                                ><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
                            </div>
                        </div>
                        ${rowsHtml}
                    </section>
                `);
                }

                const databaseSections = databaseView.sections.map((section) => ({
                    ...section,
                    entries: isFiltering ? section.entries.filter((entry) => allMatchedUidSet.has(entry.uid)) : section.entries,
                })).filter((section) => section.entries.length > 0);
                let databaseShownCount = 0;
                const databaseTotalCount = databaseSections.reduce((count, section) => count + section.entries.length, 0);
                for (const section of databaseSections) {
                    const collapsed = !_databaseExpandedSections.has(section.id);
                    databaseShownCount += Math.min(section.entries.length, panel.visibleRenderLimit);
                    sectionsHtml.push(peekDatabaseAutoGroupModule()?.renderDatabaseSectionHtml(section, {
                        collapsed,
                        entries: section.entries,
                        limit: panel.visibleRenderLimit,
                    }) || '');
                }

                databaseDisplay = { total: databaseTotalCount, shown: databaseShownCount };
                const allHiddenCount = sliced.hiddenCount + Math.max(0, databaseTotalCount - databaseShownCount);
                const allShownCount = sliced.shownCount + databaseShownCount;
                const allTotalCount = sliced.totalCount + databaseTotalCount;
                const loadMoreHtml = allHiddenCount > 0 ? `
                <div class="weg-load-more-bar" id="weg-load-more-bar">
                    <span class="weg-load-more-info">已显示 ${allShownCount} / ${allTotalCount} 条（还有 ${allHiddenCount} 条未展开）</span>
                    <div class="weg-load-more-actions">
                        <button type="button" class="weg-btn weg-btn-subtle" id="weg-btn-load-more-60">继续加载 ${Math.min(INCREMENTAL_RENDER_STEP, allHiddenCount)} 条</button>
                        <button type="button" class="weg-btn weg-btn-subtle" id="weg-btn-load-all"${allHiddenCount <= INCREMENTAL_RENDER_STEP ? ' hidden' : ''}>展开全部（剩余 ${allHiddenCount} 条）</button>
                    </div>
                </div>
            ` : '';

                if (sectionsHtml.length === 0) {
                    const emptyDesc = panel.statusFilter === 'pinned'
                        ? '点击分组或条目右侧的星标按钮即可置顶常用项。'
                        : '尝试清空搜索词或切回「全部」筛选。';
                    bodyEl.innerHTML = `${conflictNoticeHtml}${deletedDraftsHtml}
                    <div class="weg-empty-state">
                        <p class="weg-empty-title">没有匹配的条目</p>
                        <p class="weg-empty-desc">${esc(emptyDesc)}</p>
                    </div>
                `;
                } else {
                    bodyEl.innerHTML = `${conflictNoticeHtml}${deletedDraftsHtml}${sectionsHtml.join('')}${loadMoreHtml}`;
                }
            }

            restoreMountedEditors(bodyEl);
        }

        for (const check of bodyEl.querySelectorAll('[data-weg-group-mixed]')) check.indeterminate = true;
        renderGroupNavigation(navigationSections);
        bodyEl.scrollTop = prevScrollTop;

        syncCollapseAll(backdrop, collapseTargets);
        renderBatchFooter(backdrop, bodyEl, footerEl, visibleSelectableCount, hasActiveFilter);
        syncEntryPage(backdrop.querySelector('.weg-modal'));
    }

    function syncBatchMode(backdrop) {
        const bodyEl = backdrop.querySelector('#weg-body');
        const footerEl = backdrop.querySelector('[data-weg-stage-bar]');
        if (!bodyEl || !footerEl) return;
        // WHY: Switching mode must preserve mounted editors, drafts and scroll position.
        if (!panel.batchMode) {
            bodyEl.querySelectorAll('.is-batch-selected').forEach(row => row.classList.remove('is-batch-selected'));
        }
        for (const check of bodyEl.querySelectorAll('[data-weg-group-batch]')) {
            check.hidden = !panel.batchMode;
            check.checked = check.indeterminate = false;
            check.removeAttribute('data-weg-group-mixed');
            if (!panel.batchMode) check.setAttribute('aria-label', check.getAttribute('aria-label').replace(/^取消全选/, '全选'));
        }
        const cfg = panel.currentBook ? getBookConfigMutable(getSettings(), panel.currentBook) : normalizeBookConfig(null);
        renderBatchFooter(backdrop, bodyEl, footerEl, panel.batchMode ? getFilteredVisibleEntryUidSet(cfg).size : 0,
            Boolean(panel.searchQuery.trim()) || panel.statusFilter !== 'all');
    }

    function renderBatchFooter(backdrop, bodyEl, footerEl, visibleSelectableCount, hasActiveFilter) {
        bodyEl.classList.toggle('is-batch-mode', panel.batchMode);
        const modal = footerEl.closest('.weg-modal');
        const count = panel.stageCount || 0;
        const busy = panel.writingToggle || panel.loadingBook;
        modal.classList.toggle('has-staged-changes', count > 0);
        modal.dataset.wegStageCount = String(count);
        modal.dataset.wegSaving = String(Boolean(panel.stageSaving));
        modal.dataset.wegStageError = panel.stageError || '';
        modal.classList.toggle('is-batch-mode', panel.batchMode);
        footerEl.dataset.wegSaving = modal.dataset.wegSaving;
        footerEl.hidden = panel.activePage === 'presets' || !(count || panel.batchMode);
        const button = (action, label, disabled = false, primary = false) =>
            `<button type="button" class="weg-btn ${primary ? 'weg-btn-primary' : 'weg-btn-subtle'}" data-weg-footer-action="${action}" ${busy || disabled ? 'disabled' : ''}>${label}</button>`;
        const undoCount = count || getUndoCount(panel.currentBook);
        const label = count ? '撤回分组改动' : getUndoLabel(panel.currentBook);
        const inline = !count && !panel.batchMode;
        const undo = undoCount ? `<button type="button" class="${inline ? 'weg-icon-btn wbo-icon-btn' : 'weg-btn weg-undo-btn'}" data-weg-footer-action="undo" data-undo-count="${undoCount}" title="${label}" aria-label="${label}" ${busy ? 'disabled' : ''}>${UNDO_SVG}${inline ? '' : `<span>${label}</span>`}</button>` : '';
        const tools = modal.querySelector('[data-weg-immediate-undo]');
        if (tools) {
            tools.hidden = !inline || !undo || panel.activePage === 'presets';
            tools.innerHTML = inline ? undo : '';
        }
        modal.inert = Boolean(panel.stageSaving);
        const batchToggle = backdrop.querySelector('.weg-batch-toggle');
        if (batchToggle) {
            batchToggle.disabled = panel.loadedSummaries.length === 0 || panel.loadingBook;
            batchToggle.setAttribute('aria-pressed', String(panel.batchMode));
            batchToggle.classList.toggle('is-active', panel.batchMode);
            const label = panel.batchMode ? '退出批量' : '批量';
            let text = batchToggle.querySelector('[data-weg-batch-label]');
            if (!text) {
                for (const node of [...batchToggle.childNodes]) if (node.nodeType === 3) node.remove();
                text = document.createElement('span');
                text.setAttribute('data-weg-batch-label', '');
                batchToggle.appendChild(text);
            }
            if (text.textContent !== label) text.textContent = label;
        }
        const status = panel.batchMode ? `已选 <strong>${_selectedUids.size}</strong> 条` : `待保存 ${count} 项`;
        const multi = panel.batchMode ? [
            button('select-visible', `${hasActiveFilter ? '全选筛选' : '全选列表'} (${visibleSelectableCount})`),
            button('batch-move', '移入分组…', !_selectedUids.size, !count),
            button('exit-batch', '退出批量'),
        ].join('') : '';
        footerEl.innerHTML = count || panel.batchMode ? `
            <div class="weg-footer-status-wrap"><div class="weg-footer-status" data-weg-stage-count="${count}">${status}</div>${undo}</div>
            ${panel.stageError ? `<span role="alert" data-weg-stage-error>${esc(panel.stageError)}</span>` : ''}
            <div class="weg-footer-buttons">${multi}${count ? button('cancel', '取消') + button('save', panel.stageSaving ? '保存中…' : '保存', false, true) : ''}</div>` : button('save', '保存', true);
    }

    function buildEntryRowInnerHtml(entry, isPinned = false) {
        const isEnabled = !entry.disabled;
        const hasAgentMeta = hasAgentWorldbookMeta(entry);
        const displayTitle = hasAgentMeta
            ? (stripAgentWorldbookMeta(entry.title) || entry.title)
            : entry.title;
        const agentTakeoverBadgeHtml = hasAgentMeta
            ? '<span class="weg-agent-takeover-badge" title="Agent 接管条目（只读）：保留原分组与原始标题" aria-label="Agent 接管（只读）">Agent 接管</span>'
            : '';

        let dotClass = 'is-normal';
        let dotTitle = '绿灯 · 关键词';
        if (entry.constant) {
            dotClass = 'is-constant';
            dotTitle = '蓝灯 · 常驻';
        } else if (entry.vectorized) {
            dotClass = 'is-vector';
            dotTitle = '紫灯 · 向量';
        }

        let greetingBadgeHtml = '';
        const greetMeta = panel.greetingIndex?.byUid?.get?.(entry.uid);
        if (greetMeta) {
            const incList = greetMeta.includeGreetings;
            const excList = greetMeta.excludeGreetings;
            if (incList.length > 0) {
                const first = incList[0];
                const shortText = incList.length === 1
                    ? `被${first.label}引用`
                    : `被 ${incList.length} 条开场白引用`;
                const fullTip = `被以下开场白引用：${incList.map((g) => (g.title ? `${g.label} · ${g.title}` : g.label)).join('、')}。套用对应开场方案时开启此条目。`;
                greetingBadgeHtml = `<span class="weg-greet-tag" title="${esc(fullTip)}">${esc(shortText)}</span>`;
            } else if (excList.length > 0) {
                const fullTip = `套用${excList.map((g) => (g.title ? `${g.label} · ${g.title}` : g.label)).join('、')}的方案时关闭此条目。`;
                greetingBadgeHtml = `<span class="weg-greet-tag is-exclude" title="${esc(fullTip)}">指定开场方案中关闭</span>`;
            }
        }

        const keysPreview = entry.keys.length > 0 ? `触发词：${entry.keys.join('、')}` : '无触发词';
        const rowTooltip = `[#${entry.uid}] ${displayTitle}\n${keysPreview}`;

        return `
        <div class="weg-entry-main" title="${esc(rowTooltip)}">
            <span class="weg-strategy-dot ${dotClass}" title="${esc(dotTitle)}"></span>
            <span class="weg-entry-uid" title="#${esc(entry.uid)}" hidden aria-hidden="true">#${esc(entry.uid)}</span>
            <span class="weg-entry-title">${esc(displayTitle)}</span>
            ${agentTakeoverBadgeHtml}
            ${greetingBadgeHtml}
        </div>
        <div class="weg-row-controls">
            <button
                type="button"
                class="weg-pin-btn${isPinned ? ' is-pinned' : ''}"
                data-weg-pin-entry="${esc(entry.uid)}"
                aria-pressed="${isPinned ? 'true' : 'false'}"
                aria-label="${isPinned ? '取消置顶条目' : '置顶条目'}"
                title="${isPinned ? '取消置顶条目' : '置顶条目'}"
            ><i class="fa-${isPinned ? 'solid' : 'regular'} fa-star" aria-hidden="true"></i></button>
            <button
                type="button"
                class="weg-switch weg-switch-sm${isEnabled ? ' is-on' : ''}"
                role="switch"
                aria-checked="${isEnabled ? 'true' : 'false'}"
                aria-label="切换条目 ${esc(displayTitle)}"
                data-weg-entry-toggle="${esc(entry.uid)}"
                data-weg-next-enabled="${isEnabled ? '0' : '1'}"
                ${panel.writingToggle ? 'disabled' : ''}
            >
                <span class="weg-switch-thumb"></span>
            </button>
            <button
                type="button"
                class="weg-more-btn"
                aria-label="条目操作菜单"
                aria-expanded="false"
                data-weg-entry-menu="${esc(entry.uid)}"
            ><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
        </div>
    `;
    }

    function renderEntryItemHtml(entry, isPinned = false) {
        const isEnabled = !entry.disabled;
        const isSelected = _selectedUids.has(entry.uid);
        const isExpanded = _openEditors.has(entry.uid);

        return `
        <div class="weg-entry-item" data-weg-entry-item="${esc(entry.uid)}">
            <div class="weg-entry-row${isEnabled ? '' : ' is-disabled'}${isPinned ? ' is-pinned' : ''}${isExpanded ? ' is-expanded' : ''}${panel.batchMode && isSelected ? ' is-batch-selected' : ''}" data-weg-entry-row="${esc(entry.uid)}">
                ${buildEntryRowInnerHtml(entry, isPinned)}
            </div>
            <div class="weg-acc-slot" data-weg-acc-slot="${esc(entry.uid)}"></div>
        </div>
    `;
    }

    // ============================================================================
    // Multi-Open Inline Accordion Editor (Lazy Mount + Immediate Clean Unmount)
    // ============================================================================
    function createAccordionPanelShell(uid) {
        const panel = document.createElement('div');
        panel.className = 'weg-acc-panel';
        panel.setAttribute('data-weg-acc-uid', String(uid));
        return panel;
    }

    function renderAccordionLoadingState(panelEl, uid) {
        panelEl.innerHTML = `
        <div class="weg-acc-state-box">
            <span>正在读取条目 #${esc(uid)}…</span>
        </div>
    `;
        panelEl.querySelector('[data-weg-acc-action="collapse"]')?.addEventListener('click', () => {
            requestCollapseAccordionEditor(uid);
        });
    }

    function renderAccordionErrorState(panelEl, uid, errorMsg) {
        panelEl.innerHTML = `
        <div class="weg-acc-state-box is-error">
            <span>${esc(errorMsg || '读取条目失败')}</span>
        </div>
    `;
        panelEl.querySelector('[data-weg-acc-action="collapse"]')?.addEventListener('click', () => {
            requestCollapseAccordionEditor(uid);
        });
    }

    function syncAccordionPanelPreferences(panelEl) {
        if (!(panelEl instanceof HTMLElement)) return;
        const settings = getSettings();
        const isMono = Boolean(settings.editorMonospace);
        const heightSize = VALID_EDITOR_HEIGHTS.includes(settings.editorHeightSize) ? settings.editorHeightSize : 'M';

        panelEl.setAttribute('data-weg-height', heightSize);
        const textarea = panelEl.querySelector('[data-weg-acc-field="content"]');
        if (textarea instanceof HTMLTextAreaElement) {
            textarea.classList.toggle('is-monospace', isMono);
            textarea.classList.remove('is-size-s', 'is-size-m', 'is-size-l');
            textarea.classList.add(`is-size-${heightSize.toLowerCase()}`);
        }
        const monoBtn = panelEl.querySelector('[data-weg-acc-action="toggle-monospace"]');
        if (monoBtn instanceof HTMLElement) {
            monoBtn.classList.toggle('is-active', isMono);
            monoBtn.setAttribute('aria-pressed', isMono ? 'true' : 'false');
        }
        panelEl.querySelectorAll('[data-weg-acc-height]').forEach((btn) => {
            if (!(btn instanceof HTMLElement)) return;
            const active = btn.getAttribute('data-weg-acc-height') === heightSize;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    }

    function syncAllMountedAccordionPreferences() {
        for (const panelEl of _mountedEditorEls.values()) {
            syncAccordionPanelPreferences(panelEl);
        }
    }

    function formatAdvancedSummaryMeta(data) {
        if (!data) return '';
        const modeMap = {
            [ENTRY_ACTIVATION_MODES.CONSTANT]: '常驻',
            [ENTRY_ACTIVATION_MODES.SELECTIVE]: '关键词',
            [ENTRY_ACTIVATION_MODES.VECTORIZED]: '向量',
        };
        const posMap = {
            [WORLD_INFO_POSITION.BEFORE]: '角色定义前',
            [WORLD_INFO_POSITION.AFTER]: '角色定义后',
            [WORLD_INFO_POSITION.AN_TOP]: '作者注释前',
            [WORLD_INFO_POSITION.AN_BOTTOM]: '作者注释后',
            [WORLD_INFO_POSITION.AT_DEPTH]: `@D${data.depth ?? 4}`,
            [WORLD_INFO_POSITION.EM_TOP]: '示范对话前',
            [WORLD_INFO_POSITION.EM_BOTTOM]: '示范对话后',
            [WORLD_INFO_POSITION.OUTLET]: '输出槽',
        };
        const modeText = modeMap[data.mode] || '关键词';
        const posText = posMap[data.position] || '角色定义前';
        const orderVal = Number.isFinite(Number(data.order)) ? `#${Math.round(Number(data.order))}` : '';
        return [modeText, posText, orderVal].filter(Boolean).join(' · ');
    }

    function updateAccordionPanelChrome(panelEl, state) {
        if (!(panelEl instanceof HTMLElement) || !state) return;

        const statusEl = panelEl.querySelector('[data-weg-acc-field="status"]');
        const advMetaEl = panelEl.querySelector('[data-weg-acc-field="advanced-meta"]');
        const saveBtn = panelEl.querySelector('[data-weg-acc-action="save"]');
        const collapseBtn = panelEl.querySelector('[data-weg-acc-action="collapse"]');
        const locateBtn = panelEl.querySelector('[data-weg-acc-action="locate"]');
        const staleBanner = panelEl.querySelector('[data-weg-acc-field="stale-banner"]');
        const staleMsgEl = panelEl.querySelector('[data-weg-acc-field="stale-msg"]');
        const reloadLatestBtn = panelEl.querySelector('[data-weg-acc-action="reload-latest"]');
        const undoBtn = panelEl.querySelector('[data-weg-acc-action="undo"]');
        const redoBtn = panelEl.querySelector('[data-weg-acc-action="redo"]');

        if (advMetaEl instanceof HTMLElement) {
            advMetaEl.textContent = formatAdvancedSummaryMeta(state.draft || state.initialSnapshot);
        }

        if (undoBtn instanceof HTMLButtonElement) {
            undoBtn.disabled = !state.history?.canUndo?.() || Boolean(state.saving);
        }
        if (redoBtn instanceof HTMLButtonElement) {
            redoBtn.disabled = !state.history?.canRedo?.() || Boolean(state.saving);
        }

        if (staleBanner instanceof HTMLElement) {
            staleBanner.hidden = !state.externalStale;
            if (staleMsgEl instanceof HTMLElement) {
                staleMsgEl.textContent = state.externalDeleted
                    ? '该条目已被其他操作删除（已保留你的未保存草稿）'
                    : '该条目已被外部更新（已保留你的未保存草稿）';
            }
            if (reloadLatestBtn instanceof HTMLElement) {
                reloadLatestBtn.hidden = Boolean(state.externalDeleted);
            }
        }

        let statusText = '';
        if (statusEl instanceof HTMLElement) {
            statusEl.classList.toggle('is-dirty', Boolean(state.dirty || state.externalDeleted));
            if (state.saving) {
                statusText = '正在保存…';
            } else if (state.error) {
                statusText = state.error;
            } else if (state.externalDeleted) {
                statusText = '条目已在外部删除，可复制草稿或放弃';
            } else if (state.dirty) {
                statusText = '有未保存的修改';
            }
            statusEl.textContent = statusText;
            statusEl.hidden = !statusText;
        }

        const isSaving = Boolean(state.saving);
        const isExtDeleted = Boolean(state.externalDeleted);
        const disableSave = state.loading || isSaving || Boolean(state.error) || isExtDeleted;
        const actionsEl = panelEl.querySelector('.weg-acc-actions');
        if (saveBtn instanceof HTMLButtonElement) {
            saveBtn.disabled = disableSave;
            saveBtn.hidden = !(state.dirty || isSaving);
        }
        if (actionsEl instanceof HTMLElement) {
            actionsEl.classList.toggle('is-dirty', Boolean(state.dirty || isSaving));
            actionsEl.hidden = !(Boolean(statusText) || Boolean(state.dirty || isSaving));
        }
        if (collapseBtn instanceof HTMLButtonElement) collapseBtn.disabled = isSaving;
        if (locateBtn instanceof HTMLButtonElement) locateBtn.disabled = isSaving || Boolean(state.loading) || isExtDeleted;
    }

    function applySnapshotToMountedForm(panelEl, state) {
        if (!(panelEl instanceof HTMLElement) || !state?.draft) return;
        const data = state.draft;

        const commentInput = panelEl.querySelector('[data-weg-acc-field="comment"]');
        wireTriggerModeSegmented(panelEl);
        const enabledSwitch = panelEl.querySelector('[data-weg-acc-field="enabled"]');
        const modeSelect = panelEl.querySelector('[data-weg-acc-field="mode"]');
        const posSelect = panelEl.querySelector('[data-weg-acc-field="position"]');
        const depthInput = panelEl.querySelector('[data-weg-acc-field="depth"]');
        const orderInput = panelEl.querySelector('[data-weg-acc-field="order"]');
        const keysInput = panelEl.querySelector('[data-weg-acc-field="key"]');
        const keys2Input = panelEl.querySelector('[data-weg-acc-field="keysecondary"]');
        const contentArea = panelEl.querySelector('[data-weg-acc-field="content"]');

        if (commentInput instanceof HTMLInputElement) commentInput.value = String(data.comment ?? '');
        if (enabledSwitch instanceof HTMLElement) {
            const on = Boolean(data.enabled);
            enabledSwitch.setAttribute('aria-checked', on ? 'true' : 'false');
            enabledSwitch.classList.toggle('is-on', on);
        }
        const modeVal = String(data.mode ?? ENTRY_ACTIVATION_MODES.SELECTIVE);
        if (modeSelect instanceof HTMLSelectElement || modeSelect instanceof HTMLInputElement) modeSelect.value = modeVal;
        const modeSeg = panelEl.querySelector('[data-wbo-trigger-seg]');
        if (modeSeg instanceof HTMLElement) syncTriggerModeSegmented(modeSeg, modeVal);
        if (posSelect instanceof HTMLSelectElement) posSelect.value = String(data.position ?? WORLD_INFO_POSITION.BEFORE);
        const depthWrap = panelEl.querySelector('[data-weg-acc-depth-wrap]');
        const isAtDepthNow = Number(data.position) === WORLD_INFO_POSITION.AT_DEPTH;
        if (depthWrap instanceof HTMLElement) {
            depthWrap.hidden = !isAtDepthNow;
            depthWrap.closest('.weg-acc-meta-grid')?.classList.toggle('is-no-depth', !isAtDepthNow);
        }
        if (depthInput instanceof HTMLInputElement) {
            depthInput.value = String(data.depth ?? 4);
            depthInput.disabled = !isAtDepthNow;
        }
        if (orderInput instanceof HTMLInputElement) orderInput.value = String(data.order ?? 100);
        if (keysInput instanceof HTMLInputElement) keysInput.value = Array.isArray(data.key) ? data.key.join(', ') : '';
        if (keys2Input instanceof HTMLInputElement) keys2Input.value = Array.isArray(data.keysecondary) ? data.keysecondary.join(', ') : '';
        if (contentArea instanceof HTMLTextAreaElement) contentArea.value = String(data.content ?? '');
        if (state.history && !state.dirty) {
            state.history.reset(String(data.content ?? ''), 0, 0);
        }
        state.stats?.refresh();
    }

    function mountAccordionFormIntoPanel(panelEl, state, { hydrateFromDraft = false } = {}) {
        state.stats?.dispose();
        const uid = state.uid;
        const entry = hydrateFromDraft && state.draft ? state.draft : state.initialSnapshot;
        if (!entry) return;

        const safeId = makeSafeDomId(uid);
        const showVectorOption = entry.mode === ENTRY_ACTIVATION_MODES.VECTORIZED;
        const isAtDepth = entry.position === WORLD_INFO_POSITION.AT_DEPTH;
        const settings = getSettings();
        const isMono = Boolean(settings.editorMonospace);
        const heightSize = VALID_EDITOR_HEIGHTS.includes(settings.editorHeightSize) ? settings.editorHeightSize : 'M';
        const contentText = String(entry.content ?? '');
        if (!state.history) {
            state.history = createTextareaHistory(contentText, 0, 0);
        }

        panelEl.setAttribute('data-weg-height', heightSize);
        panelEl.innerHTML = `
        <div class="weg-acc-stale-banner" data-weg-acc-field="stale-banner" ${state.externalStale ? '' : 'hidden'}>
            <span class="weg-acc-stale-msg" data-weg-acc-field="stale-msg"></span>
            <button type="button" class="weg-mini-btn" data-weg-acc-action="reload-latest" ${state.externalDeleted ? 'hidden' : ''}>载入最新</button>
        </div>

        <div class="weg-acc-form">
            <div class="weg-acc-top-row">
                <div class="weg-acc-title-col">
                    <div class="weg-acc-title-head">
                        <label class="weg-field-label" for="weg-acc-comment-${safeId}">条目标题</label>
                        <span class="weg-acc-counter" data-weg-acc-field="counter">${formatEditorStats(contentText)}</span>
                    </div>
                    <div class="weg-input-with-clear">
                        <input type="text" class="weg-input" id="weg-acc-comment-${safeId}" data-weg-acc-field="comment" placeholder="填写条目标题或备注…" autocomplete="off" spellcheck="false" />
                        <button type="button" class="weg-clear-input-btn" data-weg-acc-clear="comment">清空</button>
                    </div>
                </div>
                <div class="weg-acc-enable-col">
                    <span class="weg-field-label">启用</span>
                    <button
                        type="button"
                        class="weg-switch${entry.enabled ? ' is-on' : ''}"
                        id="weg-acc-enabled-${safeId}"
                        data-weg-acc-field="enabled"
                        role="switch"
                        aria-checked="${entry.enabled ? 'true' : 'false'}"
                        aria-label="切换条目启用状态"
                    >
                        <span class="weg-switch-thumb"></span>
                    </button>
                </div>
            </div>

            <details class="weg-acc-advanced" ${state.advancedOpen ? 'open' : ''}>
                <summary class="weg-acc-advanced-summary">
                    <span class="weg-acc-advanced-title">触发与插入设置</span>
                    <span class="weg-acc-advanced-meta" data-weg-acc-field="advanced-meta">${esc(formatAdvancedSummaryMeta(entry))}</span>
                    <i class="fa-solid fa-chevron-down weg-details-chev" aria-hidden="true"></i>
                </summary>
                <div class="weg-acc-advanced-fields">
            <div class="weg-acc-meta-grid${isAtDepth ? '' : ' is-no-depth'}">
                <div class="weg-acc-field weg-acc-mode-field">
                    <span class="weg-field-label">触发方式</span>
                    ${renderTriggerModeSegmented({
                        value: entry.mode ?? ENTRY_ACTIVATION_MODES.SELECTIVE,
                        includeVector: Boolean(showVectorOption),
                        fieldAttr: `id="weg-acc-mode-${safeId}" data-weg-acc-field="mode"`,
                        ariaLabel: '触发方式',
                        values: {
                            constant: ENTRY_ACTIVATION_MODES.CONSTANT,
                            selective: ENTRY_ACTIVATION_MODES.SELECTIVE,
                            vectorized: ENTRY_ACTIVATION_MODES.VECTORIZED,
                        },
                    })}
                </div>
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-position-${safeId}">插入位置</label>
                    <select class="weg-select" id="weg-acc-position-${safeId}" data-weg-acc-field="position">
                        <option value="${WORLD_INFO_POSITION.BEFORE}">角色定义前</option>
                        <option value="${WORLD_INFO_POSITION.AFTER}">角色定义后</option>
                        <option value="${WORLD_INFO_POSITION.AN_TOP}">作者注释前</option>
                        <option value="${WORLD_INFO_POSITION.AN_BOTTOM}">作者注释后</option>
                        <option value="${WORLD_INFO_POSITION.AT_DEPTH}">指定深度 (@D)</option>
                        <option value="${WORLD_INFO_POSITION.EM_TOP}">示范对话前</option>
                        <option value="${WORLD_INFO_POSITION.EM_BOTTOM}">示范对话后</option>
                        <option value="${WORLD_INFO_POSITION.OUTLET}">输出槽 (Outlet)</option>
                    </select>
                </div>
                <div class="weg-acc-field weg-acc-depth-field" data-weg-acc-depth-wrap ${isAtDepth ? '' : 'hidden'}>
                    <label class="weg-field-label" for="weg-acc-depth-${safeId}">深度</label>
                    <input type="number" class="weg-input weg-acc-depth-input" id="weg-acc-depth-${safeId}" data-weg-acc-field="depth" min="0" max="999" step="1" ${isAtDepth ? '' : 'disabled'} />
                </div>
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-order-${safeId}">顺序</label>
                    <input type="number" class="weg-input" id="weg-acc-order-${safeId}" data-weg-acc-field="order" min="0" max="9999" step="1" />
                </div>
            </div>

            <div class="weg-acc-keys-grid">
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-keys-${safeId}">主触发词 <span class="weg-field-hint">(逗号分隔，支持正则)</span></label>
                    <div class="weg-input-with-clear">
                        <input type="text" class="weg-input" id="weg-acc-keys-${safeId}" data-weg-acc-field="key" placeholder="例如：王都, 皇城" autocomplete="off" spellcheck="false" />
                        <button type="button" class="weg-clear-input-btn" data-weg-acc-clear="key">清空</button>
                    </div>
                </div>
                <div class="weg-acc-field">
                    <label class="weg-field-label" for="weg-acc-keys2-${safeId}">次触发词 <span class="weg-field-hint">(常驻模式可留空)</span></label>
                    <div class="weg-input-with-clear">
                        <input type="text" class="weg-input" id="weg-acc-keys2-${safeId}" data-weg-acc-field="keysecondary" placeholder="可选过滤词…" autocomplete="off" spellcheck="false" />
                        <button type="button" class="weg-clear-input-btn" data-weg-acc-clear="keysecondary">清空</button>
                    </div>
                </div>
            </div>
                </div>
            </details>

            <div class="weg-acc-content-wrap">
                <div class="weg-acc-content-head">
                    <div class="weg-acc-editor-tools">
                        <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="undo" title="撤回正文改动 (Ctrl+Z)" disabled>${UNDO_SVG}<span>撤回</span></button>
                        <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="redo" title="重做 / 取消撤回 (Ctrl+Y / Ctrl+Shift+Z)" disabled>${REDO_SVG}<span>重做</span></button>
                        <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="copy-content" data-weg-copy-content title="复制完整条目正文">${wboIcon('copy', 12)}<span>复制正文</span></button>
                        <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="toggle-find" aria-pressed="false" title="在正文中查找关键词">${wboIcon('search', 12)}<span>查找</span></button>
                        <button type="button" class="weg-editor-tool-btn${isMono ? ' is-active' : ''}" data-weg-acc-action="toggle-monospace" aria-pressed="${isMono}" title="切换等宽代码字体 / 常规字体">${wboIcon('code', 12)}<span>等宽</span></button>
                        <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="locate" title="在酒馆原生编辑器中定位此条目">${wboIcon('external-link', 12)} 原生定位</button>
                        <div class="weg-size-seg" role="group" aria-label="编辑框高度">
                            ${Object.entries({ S: '紧凑高度', M: '标准高度', L: '加高视图' }).map(([size, title]) =>
                                `<button type="button" class="weg-size-seg-btn${heightSize === size ? ' is-active' : ''}" data-weg-acc-height="${size}" aria-pressed="${heightSize === size}" title="${title}">${size}</button>`).join('')}
                        </div>
                        <button type="button" class="weg-editor-tool-btn weg-acc-expand-btn" data-weg-acc-action="fullscreen" title="全屏编辑" aria-label="全屏编辑">${FULLSCREEN_EXPAND_SVG}</button>
                    </div>
                </div>
                <div class="weg-acc-find-row" data-weg-acc-find-row hidden>
                    <input
                        type="text"
                        class="weg-input weg-acc-find-input"
                        id="weg-acc-find-${safeId}"
                        data-weg-acc-field="find-query"
                        placeholder="框内查找正文关键词…"
                        autocomplete="off"
                        spellcheck="false"
                    />
                    <span class="weg-acc-find-count" data-weg-acc-field="find-count"></span>
                    <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="find-prev" title="定位上一个匹配">上一个</button>
                    <button type="button" class="weg-editor-tool-btn" data-weg-acc-action="find-next" title="定位下一个匹配">下一个</button>
                </div>
                <textarea
                    class="weg-textarea weg-acc-textarea${isMono ? ' is-monospace' : ''} is-size-${heightSize.toLowerCase()}"
                    id="weg-acc-content-${safeId}"
                    data-weg-acc-field="content"
                    spellcheck="false"
                    placeholder="填写该条目触发后注入的正文内容…（支持 Tab / Shift+Tab 缩进与 Ctrl+Z 撤回）"
                ></textarea>
            </div>

            <div class="weg-acc-actions" hidden>
                <span class="weg-acc-status" data-weg-acc-field="status" hidden></span>
                <div class="weg-acc-action-btns">
                    <button type="button" class="weg-btn weg-btn-primary" data-weg-acc-action="save" hidden>保存</button>
                </div>
            </div>
        </div>
    `;

        applySnapshotToMountedForm(panelEl, state);
        const advanced = panelEl.querySelector('.weg-acc-advanced');
        advanced.addEventListener('toggle', () => { state.advancedOpen = advanced.open; });

        const commentInput = panelEl.querySelector('[data-weg-acc-field="comment"]');
        const enabledSwitch = panelEl.querySelector('[data-weg-acc-field="enabled"]');
        const modeSelect = panelEl.querySelector('[data-weg-acc-field="mode"]');
        const posSelect = panelEl.querySelector('[data-weg-acc-field="position"]');
        const depthInput = panelEl.querySelector('[data-weg-acc-field="depth"]');
        const orderInput = panelEl.querySelector('[data-weg-acc-field="order"]');
        const keysInput = panelEl.querySelector('[data-weg-acc-field="key"]');
        const keys2Input = panelEl.querySelector('[data-weg-acc-field="keysecondary"]');
        const contentArea = panelEl.querySelector('[data-weg-acc-field="content"]');
        const counterEl = panelEl.querySelector('[data-weg-acc-field="counter"]');
        const findInput = panelEl.querySelector('[data-weg-acc-field="find-query"]');
        const findCountEl = panelEl.querySelector('[data-weg-acc-field="find-count"]');

        state.stats = bindEditorStats(contentArea, counterEl);
        const syncDraftFromDom = () => {
            if (!_openEditors.has(uid) || !state.initialSnapshot) return;
            const init = state.initialSnapshot;
            const posVal = posSelect instanceof HTMLSelectElement
                ? Number.parseInt(posSelect.value, 10)
                : init.position;
            const parsedDepth = depthInput instanceof HTMLInputElement
                ? Number.parseInt(depthInput.value, 10)
                : init.depth;
            const parsedOrder = orderInput instanceof HTMLInputElement
                ? Number(orderInput.value)
                : init.order;

            const nextPos = Number.isInteger(posVal) ? posVal : init.position;
            const nextDepth = Number.isInteger(parsedDepth)
                ? Math.max(0, Math.min(1000, parsedDepth))
                : init.depth;
            const nextOrder = Number.isFinite(parsedOrder) ? Math.round(parsedOrder) : init.order;
            const nextContent = contentArea instanceof HTMLTextAreaElement ? contentArea.value : init.content;

            const depthWrap = panelEl.querySelector('[data-weg-acc-depth-wrap]');
            const nextAtDepth = nextPos === WORLD_INFO_POSITION.AT_DEPTH;
            if (depthWrap instanceof HTMLElement) {
                depthWrap.hidden = !nextAtDepth;
                depthWrap.closest('.weg-acc-meta-grid')?.classList.toggle('is-no-depth', !nextAtDepth);
            }
            if (depthInput instanceof HTMLInputElement) {
                depthInput.disabled = !nextAtDepth;
            }

            state.draft = {
                uid: init.uid,
                comment: commentInput instanceof HTMLInputElement ? commentInput.value : init.comment,
                enabled: enabledSwitch instanceof HTMLElement
                    ? enabledSwitch.getAttribute('aria-checked') === 'true'
                    : init.enabled,
                mode: (modeSelect instanceof HTMLSelectElement || modeSelect instanceof HTMLInputElement) ? modeSelect.value : init.mode,
                position: nextPos,
                depth: nextDepth,
                order: nextOrder,
                key: keysInput instanceof HTMLInputElement ? parseEntryKeywordsInput(keysInput.value) : init.key,
                keysecondary: keys2Input instanceof HTMLInputElement ? parseEntryKeywordsInput(keys2Input.value) : init.keysecondary,
                content: nextContent,
            };
            state.dirty = computeEditDirty(init, state.draft);
            updateAccordionPanelChrome(panelEl, state);
        };

        state.syncDraftFromDom = syncDraftFromDom;

        const applyHistorySnap = (snap) => {
            if (!snap || !(contentArea instanceof HTMLTextAreaElement)) return;
            contentArea.value = snap.value;
            if (isDesktopAutoFocusAllowed()) contentArea.focus({ preventScroll: true });
            contentArea.setSelectionRange(snap.selectionStart, snap.selectionEnd);
            state.stats?.refresh();
            syncDraftFromDom();
        };

        const performUndo = () => {
            const snap = state.history?.undo?.();
            if (snap) applyHistorySnap(snap);
        };

        const performRedo = () => {
            const snap = state.history?.redo?.();
            if (snap) applyHistorySnap(snap);
        };

        const performFind = (direction) => {
            if (!(contentArea instanceof HTMLTextAreaElement) || !(findInput instanceof HTMLInputElement)) return;
            const query = findInput.value;
            if (!query) {
                if (findCountEl instanceof HTMLElement) findCountEl.textContent = '';
                return;
            }
            const fromIdx = direction === 'prev' ? contentArea.selectionStart : contentArea.selectionEnd;
            const res = findNextMatchInText(contentArea.value, query, fromIdx, { direction });
            if (findCountEl instanceof HTMLElement) {
                findCountEl.textContent = res.found ? `${res.matchIndex + 1}/${res.totalMatches}` : '0/0';
            }
            if (!res.found) {
                showToast('info', '未找到匹配内容');
                return;
            }
            if (isDesktopAutoFocusAllowed()) contentArea.focus({ preventScroll: true });
            contentArea.setSelectionRange(res.start, res.end);
        };

        const formEl = panelEl.querySelector('.weg-acc-form');
        if (formEl instanceof HTMLElement) {
            formEl.addEventListener('compositionstart', () => {
                state.composing = true;
            });
            formEl.addEventListener('compositionend', (ev) => {
                state.composing = false;
                if (ev.target === contentArea && contentArea instanceof HTMLTextAreaElement) {
                    state.history?.push?.(contentArea.value, contentArea.selectionStart, contentArea.selectionEnd);
                }
                syncDraftFromDom();
            });
            formEl.addEventListener('input', (ev) => {
                if (state.composing) return;
                if (ev.target === findInput) {
                    if (findCountEl instanceof HTMLElement) {
                        const q = findInput.value;
                        if (!q) {
                            findCountEl.textContent = '';
                        } else if (contentArea instanceof HTMLTextAreaElement) {
                            const probe = findNextMatchInText(contentArea.value, q, 0, { direction: 'next' });
                            findCountEl.textContent = probe.found ? `${probe.totalMatches} 处` : '0/0';
                        }
                    }
                    return;
                }
                if (ev.target === contentArea && contentArea instanceof HTMLTextAreaElement) {
                    state.history?.push?.(contentArea.value, contentArea.selectionStart, contentArea.selectionEnd);
                }
                syncDraftFromDom();
            });
            formEl.addEventListener('change', (ev) => {
                if (ev.target === findInput) return;
                syncDraftFromDom();
            });
        }

        if (findInput instanceof HTMLInputElement) {
            findInput.addEventListener('keydown', (ev) => {
                if (ev.isComposing || state.composing || ev.keyCode === 229) return;
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    performFind(ev.shiftKey ? 'prev' : 'next');
                }
            });
        }

        if (contentArea instanceof HTMLTextAreaElement) {
            contentArea.addEventListener('keydown', (ev) => {
                if (ev.isComposing || state.composing || ev.keyCode === 229) return;
                if (ev.key === 'Tab') {
                    ev.preventDefault();
                    const res = applyTextareaTabIndent(
                        contentArea.value,
                        contentArea.selectionStart,
                        contentArea.selectionEnd,
                        { shiftKey: ev.shiftKey, indentStr: '  ' },
                    );
                    contentArea.value = res.value;
                    contentArea.selectionStart = res.selectionStart;
                    contentArea.selectionEnd = res.selectionEnd;
                    state.history?.push?.(res.value, res.selectionStart, res.selectionEnd);
                    syncDraftFromDom();
                    return;
                }
                if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
                    const lower = ev.key.toLowerCase();
                    if (lower === 'z' && !ev.shiftKey) {
                        ev.preventDefault();
                        performUndo();
                    } else if ((lower === 'y' && !ev.shiftKey) || (lower === 'z' && ev.shiftKey)) {
                        ev.preventDefault();
                        performRedo();
                    }
                }
            });
        }

        panelEl.querySelector('[data-weg-acc-action="undo"]')?.addEventListener('click', performUndo);
        panelEl.querySelector('[data-weg-acc-action="redo"]')?.addEventListener('click', performRedo);
        panelEl.querySelector('[data-weg-acc-action="find-prev"]')?.addEventListener('click', () => performFind('prev'));
        panelEl.querySelector('[data-weg-acc-action="find-next"]')?.addEventListener('click', () => performFind('next'));
        panelEl.querySelector('[data-weg-acc-action="copy-content"]')?.addEventListener('click', async () => {
            if (!(contentArea instanceof HTMLTextAreaElement)) return;
            if (!contentArea.value) {
                showToast('info', '条目正文为空');
                return;
            }
            const ok = await copyTextToClipboard(contentArea.value);
            showToast(ok ? 'success' : 'warning', ok ? '已复制条目正文' : '复制失败，请手动全选复制');
        });
        panelEl.querySelector('[data-weg-acc-action="fullscreen"]')?.addEventListener('click', () => {
            const applyFsPayload = (nextVal, meta) => {
                if (meta) {
                    if (commentInput instanceof HTMLInputElement) commentInput.value = meta.comment;
                    if (enabledSwitch instanceof HTMLElement) {
                        const on = Boolean(meta.enabled);
                        enabledSwitch.setAttribute('aria-checked', on ? 'true' : 'false');
                        enabledSwitch.classList.toggle('is-on', on);
                    }
                    if (modeSelect instanceof HTMLInputElement || modeSelect instanceof HTMLSelectElement) {
                        modeSelect.value = meta.mode;
                        modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    if (posSelect instanceof HTMLSelectElement && meta.position !== '') posSelect.value = meta.position;
                    if (depthInput instanceof HTMLInputElement) depthInput.value = meta.depth;
                    if (orderInput instanceof HTMLInputElement) orderInput.value = meta.order;
                    if (keysInput instanceof HTMLInputElement) keysInput.value = meta.key;
                    syncDraftFromDom();
                }
                if (contentArea) {
                    contentArea.value = nextVal;
                    contentArea.dispatchEvent(new Event('input', { bubbles: true }));
                }
            };
            openFullscreenTextEditor({
                title: (commentInput?.value || '全屏编辑').trim() || '全屏编辑',
                value: contentArea?.value ?? '',
                mono: Boolean(contentArea?.classList.contains('is-monospace')),
                applyText: '仅应用',
                entryMeta: {
                    comment: commentInput?.value ?? '',
                    enabled: enabledSwitch?.getAttribute('aria-checked') !== 'false',
                    mode: modeSelect?.value || ENTRY_ACTIVATION_MODES.SELECTIVE,
                    modeOptions: [
                        { value: ENTRY_ACTIVATION_MODES.CONSTANT, label: '蓝灯 · 常驻' },
                        { value: ENTRY_ACTIVATION_MODES.SELECTIVE, label: '绿灯 · 关键词' },
                        { value: ENTRY_ACTIVATION_MODES.VECTORIZED, label: '紫灯 · 向量' },
                    ],
                    position: posSelect?.value ?? '',
                    positionOptions: Array.from(posSelect?.options || []).map((o) => ({ value: o.value, label: o.textContent || o.value })),
                    depth: depthInput?.value ?? '',
                    order: orderInput?.value ?? '',
                    key: keysInput?.value ?? '',
                },
                onApply: (nextVal, { meta } = {}) => {
                    applyFsPayload(nextVal, meta);
                },
                onSave: async (nextVal, { meta } = {}) => {
                    applyFsPayload(nextVal, meta);
                    return await handleSaveAccordionEntry(uid);
                },
            });
        });

        enabledSwitch?.addEventListener('click', () => {
            if (!(enabledSwitch instanceof HTMLElement)) return;
            const nextOn = enabledSwitch.getAttribute('aria-checked') !== 'true';
            enabledSwitch.setAttribute('aria-checked', nextOn ? 'true' : 'false');
            enabledSwitch.classList.toggle('is-on', nextOn);
            syncDraftFromDom();
        });

        panelEl.querySelectorAll('[data-weg-acc-clear]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const field = btn.getAttribute('data-weg-acc-clear');
                const inp = field ? panelEl.querySelector(`[data-weg-acc-field="${field}"]`) : null;
                if (inp instanceof HTMLInputElement) {
                    inp.value = '';
                    syncDraftFromDom();
                    if (isDesktopAutoFocusAllowed()) inp.focus({ preventScroll: true });
                }
            });
        });

        panelEl.querySelector('[data-weg-acc-action="toggle-find"]')?.addEventListener('click', (ev) => {
            const btn = ev.currentTarget;
            const row = panelEl.querySelector('[data-weg-acc-find-row]');
            if (!(row instanceof HTMLElement)) return;
            const opening = row.hidden;
            row.hidden = !opening;
            if (btn instanceof HTMLElement) {
                btn.classList.toggle('is-active', opening);
                btn.setAttribute('aria-pressed', opening ? 'true' : 'false');
            }
            if (opening && isDesktopAutoFocusAllowed()) {
                row.querySelector('[data-weg-acc-field="find-query"]')?.focus?.();
            }
        });

        panelEl.querySelector('[data-weg-acc-action="toggle-monospace"]')?.addEventListener('click', () => {
            const cur = getSettings();
            cur.editorMonospace = !cur.editorMonospace;
            notifySettingsChanged();
            syncAllMountedAccordionPreferences();
        });

        panelEl.querySelectorAll('[data-weg-acc-height]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const size = btn.getAttribute('data-weg-acc-height');
                if (!size || !VALID_EDITOR_HEIGHTS.includes(size)) return;
                const cur = getSettings();
                cur.editorHeightSize = size;
                notifySettingsChanged();
                syncAllMountedAccordionPreferences();
            });
        });

        panelEl.querySelector('[data-weg-acc-action="save"]')?.addEventListener('click', () => {
            void handleSaveAccordionEntry(uid);
        });

        panelEl.querySelector('[data-weg-acc-action="collapse"]')?.addEventListener('click', () => {
            requestCollapseAccordionEditor(uid);
        });

        panelEl.querySelector('[data-weg-acc-action="locate"]')?.addEventListener('click', () => {
            requestLocateFromAccordion(uid);
        });

        panelEl.querySelector('[data-weg-acc-action="reload-latest"]')?.addEventListener('click', () => {
            if (state.externalDeleted || !state.initialSnapshot) {
                showToast('warning', '该条目已在外部删除');
                return;
            }
            state.draft = {
                ...state.initialSnapshot,
                key: [...state.initialSnapshot.key],
                keysecondary: [...state.initialSnapshot.keysecondary],
            };
            state.dirty = false;
            state.externalStale = false;
            state.externalDeleted = false;
            applySnapshotToMountedForm(panelEl, state);
            updateAccordionPanelChrome(panelEl, state);
        });

        updateAccordionPanelChrome(panelEl, state);
    }

    async function toggleAccordionEditor(uid) {
        const targetUid = String(uid ?? '').trim();
        if (!targetUid) return;
        if (_openEditors.has(targetUid)) {
            requestCollapseAccordionEditor(targetUid);
            return;
        }
        await openAccordionEditor(targetUid);
    }

    function isAccordionStateCurrent(uid, state, loadSeq) {
        return Boolean(
            state
            && _openEditors.get(uid) === state
            && state.loadSeq === loadSeq
            && panel.isOpen
            && state.worldName === panel.currentBook
        );
    }

    function applyAccordionErrorIfCurrent(uid, state, loadSeq, errorMsg, panelEl = _mountedEditorEls.get(uid)) {
        if (!isAccordionStateCurrent(uid, state, loadSeq)) return false;
        state.loading = false;
        state.error = errorMsg || '读取条目失败';
        if (panelEl) {
            renderAccordionErrorState(panelEl, uid, state.error);
        }
        return true;
    }

    async function openAccordionEditor(uid) {
        if (typeof document === 'undefined' || !panel.isOpen || !panel.currentBook) return;
        const targetUid = String(uid ?? '').trim();
        const targetBook = panel.currentBook;
        if (!targetUid) return;
        if (_openEditors.has(targetUid)) return;

        const loadSeq = ++panel.editorLoadCounter;
        const state = {
            uid: targetUid,
            worldName: targetBook,
            loadSeq,
            loading: true,
            saving: false,
            dirty: false,
            error: '',
            externalStale: false,
            externalDeleted: false,
            composing: false,
            initialSnapshot: null,
            draft: null,
            syncDraftFromDom: null,
        };
        _openEditors.set(targetUid, state);

        const backdrop = document.getElementById(MODAL_BACKDROP_ID);
        const slot = backdrop?.querySelector(`[data-weg-acc-slot="${cssEsc(targetUid)}"]`);
        const row = backdrop?.querySelector(`[data-weg-entry-row="${cssEsc(targetUid)}"]`);
        if (row instanceof HTMLElement) row.classList.add('is-expanded');

        let panelEl = _mountedEditorEls.get(targetUid);
        if (!panelEl) {
            panelEl = createAccordionPanelShell(targetUid);
            _mountedEditorEls.set(targetUid, panelEl);
        }
        const slotConnected = Boolean(slot instanceof HTMLElement && slot.isConnected);
        if (slot instanceof HTMLElement) {
            slot.appendChild(panelEl);
            renderAccordionLoadingState(panelEl, targetUid);
        }
        recordFoldTraceBranch('entry-groups', {
            kind: 'entry-accordion',
            branch: slotConnected ? 'applied:expand' : 'short-circuit:slot-disconnected',
            slotConnected,
            loadSeq,
            targetEl: row instanceof HTMLElement ? row : null,
            stateBefore: 'collapsed',
        });

        let res;
        try {
            res = await loadEntryForEdit(targetBook, targetUid);
        } catch (err) {
            applyAccordionErrorIfCurrent(
                targetUid,
                state,
                loadSeq,
                err?.message ? `读取条目失败：${err.message}` : '读取条目失败',
            );
            return;
        }
        const liveState = _openEditors.get(targetUid);
        if (!liveState || liveState !== state || liveState.loadSeq !== loadSeq || !panel.isOpen) {
            return;
        }
        if (liveState.worldName !== panel.currentBook) {
            if (!res?.ok) {
                try {
                    res = await loadEntryForEdit(liveState.worldName, targetUid);
                } catch (err) {
                    applyAccordionErrorIfCurrent(
                        targetUid,
                        liveState,
                        loadSeq,
                        err?.message ? `读取条目失败：${err.message}` : '读取条目失败',
                    );
                    return;
                }
                const afterRetry = _openEditors.get(targetUid);
                if (!afterRetry || afterRetry !== liveState || afterRetry.loadSeq !== loadSeq || !panel.isOpen) {
                    return;
                }
            }
            if (liveState.worldName !== panel.currentBook) {
                collapseAccordionEditorImmediate(targetUid);
                return;
            }
        }

        const activePanel = _mountedEditorEls.get(targetUid);
        if (!res?.ok || !res.entry) {
            applyAccordionErrorIfCurrent(targetUid, liveState, loadSeq, res?.error || '读取条目失败', activePanel);
            return;
        }

        liveState.loading = false;
        liveState.error = '';
        liveState.initialSnapshot = res.entry;
        liveState.draft = {
            ...res.entry,
            key: [...(Array.isArray(res.entry.key) ? res.entry.key : [])],
            keysecondary: [...(Array.isArray(res.entry.keysecondary) ? res.entry.keysecondary : [])],
        };

        if (activePanel) {
            try {
                const mountFn = typeof mountAccordionForm === 'function' ? mountAccordionForm : mountAccordionFormIntoPanel;
                mountFn(activePanel, liveState, { hydrateFromDraft: false });
            } catch (err) {
                applyAccordionErrorIfCurrent(
                    targetUid,
                    liveState,
                    loadSeq,
                    err?.message ? `渲染条目编辑器失败：${err.message}` : '渲染条目编辑器失败',
                    activePanel,
                );
            }
        }
    }

    function collapseAccordionEditorImmediate(uid) {
        const targetUid = String(uid ?? '').trim();
        if (!targetUid) return;
        const state = _openEditors.get(targetUid);
        if (state) {
            state.loadSeq = -1;
            state.stats?.dispose();
        }
        _openEditors.delete(targetUid);

        const panelEl = _mountedEditorEls.get(targetUid);
        if (panelEl) {
            panelEl.remove();
            _mountedEditorEls.delete(targetUid);
        }

        if (typeof document !== 'undefined') {
            const backdrop = document.getElementById(MODAL_BACKDROP_ID);
            const row = backdrop?.querySelector(`[data-weg-entry-row="${cssEsc(targetUid)}"]`);
            if (row instanceof HTMLElement) row.classList.remove('is-expanded');
            const deletedCard = backdrop?.querySelector(`.weg-deleted-draft-card[data-weg-deleted-uid="${cssEsc(targetUid)}"]`);
            if (deletedCard instanceof HTMLElement) {
                const wrap = deletedCard.parentElement;
                deletedCard.remove();
                if (wrap instanceof HTMLElement && !wrap.children.length) wrap.remove();
            }
        }
    }

    function requestCollapseAccordionEditor(uid) {
        const targetUid = String(uid ?? '').trim();
        const state = _openEditors.get(targetUid);
        const row = typeof document !== 'undefined'
            ? document.getElementById(MODAL_BACKDROP_ID)?.querySelector(`[data-weg-entry-row="${cssEsc(targetUid)}"]`)
            : null;
        if (!state) {
            recordFoldTraceBranch('entry-groups', {
                kind: 'entry-accordion',
                branch: 'short-circuit:no-state',
                targetEl: row,
                stateBefore: 'expanded',
            });
            return;
        }
        if (state.saving) {
            recordFoldTraceBranch('entry-groups', {
                kind: 'entry-accordion',
                branch: 'short-circuit:saving',
                loadSeq: state.loadSeq,
                targetEl: row,
                stateBefore: 'expanded',
            });
            return;
        }
        if (state.dirty) {
            panel.submodal = {
                type: 'confirm-discard',
                scope: 'accordion',
                uid: targetUid,
                nextAction: 'collapse',
            };
            renderSubmodalHost();
            recordFoldTraceBranch('entry-groups', {
                kind: 'entry-accordion',
                branch: 'short-circuit:dirty-confirm',
                loadSeq: state.loadSeq,
                dirtyConfirm: 'prompted',
                targetEl: row,
                stateBefore: 'expanded',
            });
            return;
        }
        collapseAccordionEditorImmediate(targetUid);
        recordFoldTraceBranch('entry-groups', {
            kind: 'entry-accordion',
            branch: 'applied:collapse',
            loadSeq: state.loadSeq,
            dirtyConfirm: 'clean',
            targetEl: row,
            stateBefore: 'expanded',
        });
    }

    function requestLocateFromAccordion(uid) {
        const targetUid = String(uid ?? '').trim();
        const state = _openEditors.get(targetUid);
        if (!state || state.loading || state.saving) return;
        if (state.dirty) {
            panel.submodal = {
                type: 'confirm-discard',
                scope: 'accordion',
                uid: targetUid,
                nextAction: 'locate',
            };
            renderSubmodalHost();
            return;
        }
        executeLocateForEntry(
            state.worldName || panel.currentBook,
            targetUid,
            state.draft?.comment || state.initialSnapshot?.comment || state.draft?.key?.[0] || '',
        );
    }

    function executeLocateForEntry(worldName, uid, hint) {
        if (!worldName || !uid) return;
        const narrow = isNarrowViewport();
        const shouldClose = narrow || getSettings().closeOnLocate !== false;
        if (shouldClose) {
            const dirtyCount = getDirtyEditorUids().length;
            if (dirtyCount > 0 || panel.stageCount) {
                panel.submodal = { type: 'confirm-discard', scope: 'modal', nextAction: 'locate', targetBook: worldName, uid, hint, dirtyCount };
                renderSubmodalHost();
                return;
            }
            closeEntryGroupsModal();
        }
        if (narrow) panel.callbacks?.onRevealNativeEditor?.();
        if (getNativeGroupingPreferences().active) panel.nativeView?.revealNativeEntryGroup(worldName, uid);
        void locateEntryInNativeEditor(worldName, uid, hint).then((ok) => {
            if (!ok) showToast('info', `未能定位「${worldName}」的「${entryDisplayLabel(uid)}」`);
        });
    }

    function refreshEntryRowAndStatsInPlace(uid, disabledChanged) {
        if (typeof document === 'undefined') return;
        const backdrop = document.getElementById(MODAL_BACKDROP_ID);
        if (!backdrop) return;
        const settings = getSettings();
        const bookCfg = panel.currentBook ? getBookConfigMutable(settings, panel.currentBook) : normalizeBookConfig(null);
        const entry = panel.loadedSummaries.find((e) => e.uid === uid);

        if (entry) {
            const row = backdrop.querySelector(`.weg-entry-row[data-weg-entry-row="${cssEsc(uid)}"]`);
            if (row instanceof HTMLElement) {
                const isPinned = Array.isArray(bookCfg.pinnedEntryUids) && bookCfg.pinnedEntryUids.includes(uid);
                row.classList.toggle('is-disabled', Boolean(entry.disabled));
                row.classList.toggle('is-pinned', isPinned);
                row.classList.toggle('is-expanded', _openEditors.has(uid));
                row.innerHTML = buildEntryRowInnerHtml(entry, isPinned);
            }
        }

        if (disabledChanged) {
            const grouped = buildGroupedView(panel.loadedSummaries, bookCfg, { sortPinned: false });
            const statsEl = backdrop.querySelector('#weg-header-stats');
            if (statsEl instanceof HTMLElement) {
                statsEl.textContent = `已开 ${grouped.totalEnabled} / ${grouped.totalEntries} 条`;
            }
            for (const sec of grouped.sections) {
                const card = backdrop.querySelector(`.weg-group-card[data-weg-group-card="${cssEsc(sec.id)}"]`);
                if (!(card instanceof HTMLElement)) continue;
                const countEl = card.querySelector('.weg-group-count');
                if (countEl instanceof HTMLElement) {
                    countEl.textContent = `${sec.enabledCount}/${sec.totalCount}`;
                }
                const sw = card.querySelector(`[data-weg-group-toggle="${cssEsc(sec.id)}"]`);
                if (sw instanceof HTMLElement) {
                    const switchOn = sec.mode === GROUP_MODES.RADIO ? sec.enabledCount > 0 : sec.allEnabled;
                    const switchPartial = !switchOn && sec.someEnabled;
                    sw.classList.toggle('is-on', switchOn);
                    sw.classList.toggle('is-partial', switchPartial);
                    sw.setAttribute('aria-checked', switchOn ? 'true' : 'false');
                    const hasEnabled = sec.allEnabled || sec.someEnabled;
                    const label = hasEnabled ? '关闭整组并记住搭配' : bookCfg.pausedGroupStates[sec.id] ? '恢复上次搭配' : '开启整组条目';
                    sw.setAttribute('title', label);
                    sw.setAttribute('aria-label', `${label}：${sec.name}`);
                }
            }
            renderSaveBindingBar(backdrop.querySelector('#weg-save-bar'));
        }
    }

    async function handleSaveAccordionEntry(uid) {
        const targetUid = String(uid ?? '').trim();
        const state = _openEditors.get(targetUid);
        if (!state || state.loading || state.saving || panel.writingToggle || state.error) {
            return false;
        }

        state.syncDraftFromDom?.();
        const draft = state.draft;
        if (!draft) return false;

        const targetBook = state.worldName;
        state.saving = true;
        panel.writingToggle = true;

        const panelEl = _mountedEditorEls.get(targetUid);
        if (panelEl) updateAccordionPanelChrome(panelEl, state);

        let res;
        try {
            res = await saveWorldbookEntryEdit(targetBook, targetUid, {
                comment: draft.comment,
                enabled: draft.enabled,
                mode: draft.mode,
                key: draft.key,
                keysecondary: draft.keysecondary,
                position: draft.position,
                depth: draft.depth,
                order: draft.order,
                content: draft.content,
            });
        } finally {
            panel.writingToggle = false;
            flushPendingDatabaseRefresh();
        }

        if (!panel.isOpen || _openEditors.get(targetUid) !== state || state.worldName !== targetBook || panel.currentBook !== targetBook) {
            if (_openEditors.get(targetUid) === state) {
                state.saving = false;
                const activePanel = _mountedEditorEls.get(targetUid);
                if (activePanel) updateAccordionPanelChrome(activePanel, state);
                if (panel.isOpen && !res?.ok) {
                    showToast('error', res?.error || '世界书已切换或改名，请重新保存');
                }
            }
            return false;
        }

        state.saving = false;
        if (!res?.ok) {
            const activePanel = _mountedEditorEls.get(targetUid);
            if (activePanel) updateAccordionPanelChrome(activePanel, state);
            showToast('error', res?.error || '保存条目失败');
            return false;
        }

        panel.loadedSummaries = res.summaries;
        if (res.disabledChanged) {
            recordStateIntoActiveChatIfMatching(targetBook, panel.loadedSummaries, {
                greetingIndex: panel.greetingIndex,
            });
        }
        syncAllNativeEntryPoints();

        state.initialSnapshot = res.entry;
        state.draft = {
            ...res.entry,
            key: [...res.entry.key],
            keysecondary: [...res.entry.keysecondary],
        };
        state.dirty = false;
        state.externalStale = false;
        state.externalDeleted = false;

        const activePanel = _mountedEditorEls.get(targetUid);
        if (activePanel) {
            applySnapshotToMountedForm(activePanel, state);
            updateAccordionPanelChrome(activePanel, state);
        }
        refreshEntryRowAndStatsInPlace(targetUid, res.disabledChanged);
        showToast('success', `「${entryDisplayLabel(targetUid)}」已保存`);
        return true;
    }

    return {
        applySnapshotToMountedForm,
        applyUserTogglePreset,
        collapseAccordionEditorImmediate,
        ensureOperationBackup,
        executeLocateForEntry,
        getFilteredVisibleEntryUidSet,
        getGroupEntryUids,
        handlePresetAction,
        handleSaveAccordionEntry,
        measureGroupNavigation,
        navigateToGroup,
        pruneSelectedUidsToVisible,
        rememberPresetSwitch,
        renderBodyAndFooterOnly,
        renderSaveBindingBar,
        requestCollapseAccordionEditor,
        requestLocateFromAccordion,
        syncEntryPage,
        syncBatchMode,
        toggleAccordionEditor,
        toggleGroupCollapse,
        toggleSelectAllVisibleEntries,
        toggleSelectedEntries,
        updateAccordionPanelChrome,
        updatePinButtonElement,
        updateQuickFilterBar,
        updateUndoButtonInPlace,
    };
}
