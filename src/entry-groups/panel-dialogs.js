import { mountScanScopePicker } from '../scan-scope-picker.js';
import { readScanScope, resolveLiveScanScope, liveScanClassification } from '../core/scan-scope.js';
import { getSettings as getWboSettings } from '../host.js';
/** Entry and group menus, confirmations and batch operations. */
import { wboIcon } from '../icons.js';
import { closeSubModal, createSubModal, isDesktopAutoFocusAllowed, openConfirmDialog } from '../panel-window.js';
import { openAnchoredPopover } from '../anchored-popover.js';
import {
    GROUP_MODES,
    SPECIAL_GROUP_UNGROUPED,
    applyAutoGroupProposals,
    createGroupId,
    detectAutoGroups,
    formatGreetingCommentTag,
    normalizeAutoGroupSchemes,
    normalizeBookConfig,
    normalizeKeywordList,
    removeGroupFromBookConfig,
} from './core.js';
import {
    copyTextToClipboard,
    getActiveChatBoundProfile,
    getSettings,
    getWorldNames,
    loadWorldbookSummariesUncached,
    resolveGreetingCoordinationForBook,
    showToast,
} from './host.js';
import { loadDatabaseAutoGroupModule, peekDatabaseAutoGroupModule } from './database-auto-group-runtime.js';
import { isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';
import { loadDatabaseAutoGroupBeforeFreshRead } from './database-auto-group-fresh-read.js';
import { hasAgentWorldbookMeta } from '../database-entry-detect.js';
import { applyModalThemeAttributes } from './panel-theme.js';
import { createSettingsView } from './panel-settings-view.js';

export function createPanelDialogs(panel, {
    MODAL_BACKDROP_ID,
    _openEditors,
    _selectedUids,
    clearAllEditors,
    closeEntryGroupsModal,
    collapseAccordionEditorImmediate,
    entryDisplayLabel,
    esc,
    executeLocateForEntry,
    filterDatabaseMovableForCurrentRuntime,
    getBookConfigMutable,
    getDatabaseActionableSummaries,
    getDirtyEditorUids,
    getFilteredVisibleEntryUidSet,
    getGroupEntryUids,
    handleGroupToggle,
    handleSaveAccordionEntry,
    isNarrowViewport,
    loadBookIntoModal,
    notifySettingsChanged,
    refreshDatabaseAutoGroupingForPreference,
    renderBodyAndFooterOnly,
    renderModalContents,
    requestLocateFromAccordion,
    stageBook,
    setNativeEntryButtonVisible,
    stopStDrawerCollapsePropagation,
    toggleAccordionEditor,
    togglePinEntry,
    togglePinGroup,
    toggleSelectedEntries,
}) {
    const { renderSettingsView } = createSettingsView(panel, {
        closeSubmodal,
        esc,
        notifySettingsChanged,
        refreshDatabaseAutoGroupingForPreference,
        renderBodyAndFooterOnly,
        renderModalContents,
        renderSubmodalHost,
        setNativeEntryButtonVisible,
        wireCommonSubmodalClose,
    });

    const FLOATING_MENU_ID = 'weg-floating-menu';

    let _floatingMenuCleanup = null, scopePicker = null, scopeOwner = null, scopeBook = null;

    function confirmNativeEntryUse(onUse) {
        if (!panel.callbacks) return;
        if (getSettings().nativeEntryChoiceSeen) return onUse();
        if (panel.nativeEntryChoiceOverlay?.isConnected) return;
        const callbacks = panel.callbacks;
        const { overlay, modal } = createSubModal('条目分组', `
        <p>是否使用条目分组功能？</p>
        <p class="wbo-subtle-tip">可在「插件面板 → 设置 → 外观与入口 → 条目分组」开启或隐藏入口。</p>
        <div class="wbo-native-entry-choice-actions">
            <button type="button" class="wbo-btn wbo-btn-primary" data-weg-native-entry-choice="use">确定使用</button>
            <button type="button" class="wbo-btn" data-weg-native-entry-choice="hide">不需要，隐藏入口</button>
        </div>
    `, { stack: true, prompt: true, small: true, autoHeight: true });
        modal.classList.add('wbo-native-entry-choice');
        panel.nativeEntryChoiceOverlay = overlay;
        modal.querySelector('.wbo-modal-close')?.addEventListener('click', () => {
            if (panel.nativeEntryChoiceOverlay === overlay) panel.nativeEntryChoiceOverlay = null;
        });
        modal.querySelectorAll('[data-weg-native-entry-choice]').forEach((button) => {
            button.addEventListener('click', () => {
                if (panel.callbacks !== callbacks || panel.nativeEntryChoiceOverlay !== overlay || !overlay.isConnected) return;
                panel.nativeEntryChoiceOverlay = null;
                closeSubModal({ overlay });
                const hide = button.dataset.wegNativeEntryChoice === 'hide';
                const settings = getSettings();
                settings.nativeEntryChoiceSeen = true;
                if (hide) {
                    setNativeEntryButtonVisible(false);
                    showToast('info', '已隐藏入口。重新开启：插件面板 → 设置 → 外观与入口 → 条目分组。');
                } else {
                    setNativeEntryButtonVisible(true);
                    if (panel.callbacks === callbacks) onUse();
                }
            });
        });
    }

    const FLOATING_MENU_BACKDROP_ID = `${FLOATING_MENU_ID}-backdrop`;

    function closeFloatingMenu() {
        if (typeof _floatingMenuCleanup === 'function') {
            const fn = _floatingMenuCleanup;
            _floatingMenuCleanup = null;
            fn();
        }
        if (typeof document !== 'undefined') {
            document.getElementById(FLOATING_MENU_BACKDROP_ID)?.remove();
            document.getElementById(FLOATING_MENU_ID)?.remove();
        }
    }

    function openFloatingMenu(anchorEl, items) {
        if (!anchorEl || typeof document === 'undefined') return;
        const wasOpen = anchorEl.getAttribute('aria-expanded') === 'true';
        closeFloatingMenu();
        if (wasOpen) return;

        const validItems = (items || []).filter(Boolean);
        const toggleKey = anchorEl.dataset?.wegGroupMenu
            ? `weg-group:${anchorEl.dataset.wegGroupMenu}`
            : (anchorEl.dataset?.wegEntryMenu ? `weg-entry:${anchorEl.dataset.wegEntryMenu}` : FLOATING_MENU_ID);

        const modalBody = anchorEl.closest?.('.weg-modal-body') || null;
        const onModalScroll = () => closeFloatingMenu();

        const handle = openAnchoredPopover({
            anchor: anchorEl,
            id: FLOATING_MENU_BACKDROP_ID,
            popoverKey: FLOATING_MENU_ID,
            toggleKey,
            className: 'weg-floating-menu',
            width: 196,
            margin: 8,
            gap: 4,
            applyTheme: false,
            itemSelector: '.weg-floating-menu-item',
            render(pop) {
                pop.id = FLOATING_MENU_ID;
                pop.setAttribute('role', 'menu');
                applyModalThemeAttributes(pop);
                stopStDrawerCollapsePropagation(pop);
                validItems.forEach((item, idx) => {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = `weg-floating-menu-item${item.danger ? ' is-danger' : ''}`;
                    btn.disabled = Boolean(item.disabled);
                    btn.setAttribute('role', 'menuitem');
                    btn.dataset.wegMenuIdx = String(idx);
                    btn.innerHTML = `${item.icon ? `<i class="fa-solid ${esc(item.icon)} weg-menu-icon" aria-hidden="true"></i>` : ''}<span>${esc(item.label)}</span>`;
                    pop.appendChild(btn);
                });
            },
            onItemClick(itemEl, _ev, popHandle) {
                const idx = Number(itemEl.getAttribute('data-weg-menu-idx'));
                const item = validItems[idx];
                if (!item || item.disabled) return;
                popHandle.close(false);
                item.onClick();
            },
            onClose() {
                modalBody?.removeEventListener('scroll', onModalScroll);
                _floatingMenuCleanup = null;
            },
        });

        if (!handle) return;
        modalBody?.addEventListener('scroll', onModalScroll, { passive: true, once: true });
        _floatingMenuCleanup = () => {
            modalBody?.removeEventListener('scroll', onModalScroll);
            handle.close(false);
        };
    }

    function openGroupActionsMenu(anchorEl, groupId) {
        if (!panel.currentBook) return;
        const settings = getSettings();
        const bookCfg = getBookConfigMutable(settings, panel.currentBook);
        const visibleUidSet = getFilteredVisibleEntryUidSet(bookCfg);

        if (groupId === SPECIAL_GROUP_UNGROUPED) {
            const ungroupedUids = getGroupEntryUids(bookCfg, groupId);
            const selectableUngroupedUids = ungroupedUids.filter((uid) => visibleUidSet.has(uid));
            const pinned = bookCfg.pinnedGroupIds.includes(groupId);

            openFloatingMenu(anchorEl, [
                {
                    label: '自动分组未分组条目',
                    icon: 'fa-wand-magic-sparkles',
                    disabled: ungroupedUids.length === 0,
                    onClick: () => {
                        void openAutoDetectSubmodal();
                    },
                },
            ]);
            return;
        }

        const idx = bookCfg.groups.findIndex((g) => g.id === groupId);
        const grp = idx >= 0 ? bookCfg.groups[idx] : null;
        if (!grp) return;

        const groupUids = getGroupEntryUids(bookCfg, groupId);
        const selectableGroupUids = groupUids.filter((uid) => visibleUidSet.has(uid));

        const isGroupPinned = Array.isArray(bookCfg.pinnedGroupIds) && bookCfg.pinnedGroupIds.includes(groupId);
        const { saveCtx } = getActiveChatBoundProfile(panel.currentBook);
        const isCurrentChatBook = Boolean(saveCtx && saveCtx.primaryWorldName === panel.currentBook);

        openFloatingMenu(anchorEl, [
            ...(isCurrentChatBook && grp.mode !== GROUP_MODES.SCENE ? [{
                label: '设为本档当前线',
                icon: 'fa-bookmark',
                disabled: groupUids.length === 0,
                onClick: () => {
                    if (grp.mode === GROUP_MODES.NORMAL) {
                        grp.mode = GROUP_MODES.IF_LINE;
                        stageBook(settings, panel.currentBook, bookCfg);
                    }
                    void handleGroupToggle(groupId, true, { forceBindChat: true });
                },
            }] : []),
            {
                label: '编辑分组设置',
                icon: 'fa-pen',
                onClick: () => openGroupFormSubmodal(grp),
            },
            {
                label: grp.mode === GROUP_MODES.IF_LINE ? '改回普通组' : '设为 IF 线互斥组',
                icon: 'fa-code-branch',
                onClick: () => {
                    grp.mode = grp.mode === GROUP_MODES.IF_LINE ? GROUP_MODES.NORMAL : GROUP_MODES.IF_LINE;
                    stageBook(settings, panel.currentBook, bookCfg);
                    renderModalContents();
                },
            },
            {
                label: grp.mode === GROUP_MODES.SCENE ? '改回普通组' : '设为情境按需组',
                icon: 'fa-bolt',
                onClick: () => {
                    grp.mode = grp.mode === GROUP_MODES.SCENE ? GROUP_MODES.NORMAL : GROUP_MODES.SCENE;
                    stageBook(settings, panel.currentBook, bookCfg);
                    renderModalContents();
                },
            },
            {
                label: '复制开场白标记',
                icon: 'fa-copy',
                disabled: groupUids.length === 0,
                onClick: async () => {
                    const tag = formatGreetingCommentTag(groupUids, 'lore');
                    if (!tag) {
                        showToast('warning', '本组没有可复制标记的条目');
                        return;
                    }
                    const ok = await copyTextToClipboard(tag);
                    showToast(ok ? 'success' : 'warning', ok
                        ? `已复制：${tag}`
                        : `请手动复制：${tag}`);
                },
            },
            ...[-1, 1].map(step => ({
                label: step < 0 ? '上移分组' : '下移分组',
                icon: step < 0 ? 'fa-arrow-up' : 'fa-arrow-down',
                disabled: !bookCfg.groups[idx + step],
                onClick: () => {
                    const [item] = bookCfg.groups.splice(idx, 1);
                    bookCfg.groups.splice(idx + step, 0, item);
                    stageBook(settings, panel.currentBook, bookCfg);
                    renderBodyAndFooterOnly();
                },
            })),
            {
                label: '解散分组',
                icon: 'fa-folder-minus',
                danger: true,
                onClick: () => {
                    removeGroupFromBookConfig(bookCfg, groupId);
                    stageBook(settings, panel.currentBook, bookCfg);
                    renderModalContents();
                    showToast('info', `已解散分组「${grp.name}」，可随时点底部撤销恢复`);
                },
            },
        ]);
    }

    function openEntryActionsMenu(anchorEl, uid) {
        if (!panel.currentBook) return;
        const entry = panel.loadedSummaries.find((e) => e.uid === uid);
        if (!entry) return;

        const settings = getSettings();
        const bookCfg = getBookConfigMutable(settings, panel.currentBook);
        const currentGroupId = bookCfg.assignments[uid] || SPECIAL_GROUP_UNGROUPED;
        const isEntryPinned = Array.isArray(bookCfg.pinnedEntryUids) && bookCfg.pinnedEntryUids.includes(uid);

        const isExpanded = _openEditors.has(uid);

        openFloatingMenu(anchorEl, [
            {
                label: isExpanded ? '收起编辑框' : '编辑条目',
                icon: 'fa-pen-to-square',
                onClick: () => {
                    void toggleAccordionEditor(uid);
                },
            },
            {
                label: '在原生编辑器定位',
                icon: 'fa-location-crosshairs',
                onClick: () => {
                    if (_openEditors.get(uid)?.dirty) requestLocateFromAccordion(uid);
                    else executeLocateForEntry(panel.currentBook, entry.uid, entry.rawComment || entry.keys?.[0] || '');
                },
            },
            {
                label: '移入其他分组…',
                icon: 'fa-folder-tree',
                onClick: () => openBatchMoveSubmodal([uid]),
            },
            ...(currentGroupId !== SPECIAL_GROUP_UNGROUPED ? [{
                label: '移回未分组',
                icon: 'fa-rotate-left',
                onClick: () => {
                    delete bookCfg.assignments[uid];
                    stageBook(settings, panel.currentBook, bookCfg);
                    renderBodyAndFooterOnly();
                },
            }] : []),
            {
                label: '复制开场白标记',
                icon: 'fa-copy',
                onClick: async () => {
                    const tag = formatGreetingCommentTag([uid], 'lore');
                    if (!tag) return;
                    const ok = await copyTextToClipboard(tag);
                    showToast(ok ? 'success' : 'warning', ok ? `已复制：${tag}` : `复制失败，请手动复制：${tag}`);
                },
            },
        ]);
    }

    function closeSubmodal() {
        panel.submodal?.bulk?.controller.abort();
        panel.submodal = null;
        renderSubmodalHost();
    }

    function openGroupFormSubmodal(existingGroup = null) {
        panel.submodal = {
            type: 'group-form',
            groupId: existingGroup?.id || null,
            initialName: existingGroup?.name || '',
            mode: existingGroup?.mode || GROUP_MODES.NORMAL,
            sceneKeywordsText: (existingGroup?.sceneKeywords || []).join(', '),
            cooldownTurns: existingGroup?.cooldownTurns || 2,
        };
        renderSubmodalHost();
    }

    function openBatchMoveSubmodal(uids) {
        panel.submodal = {
            type: 'batch-move',
            uids: [...new Set(uids)],
        };
        renderSubmodalHost();
    }

    async function openAutoDetectSubmodal() {
        const targetBook = panel.currentBook;

        if (!panel.greetingIndex && targetBook) {
            const res = await resolveGreetingCoordinationForBook(targetBook, { allowFetchShallow: true });
            if (!panel.isOpen || panel.currentBook !== targetBook) return;
            if (res.greetingIndex) {
                panel.greetingCharName = res.characterName || '';
                panel.greetingIndex = res.greetingIndex;
            }
        }

        panel.submodal = {
            type: 'auto-detect',
            strategy: 'smart',
            onlyUngrouped: true,
        };
        refreshAutoGroupPreview(panel.submodal);
        renderSubmodalHost();
    }

    function getAutoGroupRules(settings, strategy) {
        return settings.autoGroupSchemes.find((scheme) => `custom:${scheme.id}` === strategy)?.rules;
    }

    function selectedProposalCount(state) {
        const lists = state.bulk ? state.bulk.plans.values() : [state.proposals];
        let count = 0;
        for (const proposals of lists) count += proposals.filter((proposal) => proposal.checked).length;
        return count;
    }

    async function runAutoGroupScan(state, host, { continuing = false } = {}) {
        if (panel.submodal !== state || state.bulk?.phase === 'scanning') return;
        state.bulk?.controller.abort();
        const previous = state.bulk;
        const snapshot = continuing && previous?.scopeSnapshot
            ? previous.scopeSnapshot : resolveLiveScanScope(state.scanScope || readScanScope(getWboSettings(),'bulkGrouping'), getWorldNames());
        const worldNames = snapshot.names;
        if (!snapshot.valid || !worldNames.length) {
            state.bulk = null; renderSubmodalHost(); showToast('info', snapshot.reason || '当前范围没有可扫描的世界书。'); return;
        }
        const bulk = continuing ? previous : {
            phase: 'scanning',
            plans: new Map(),
            strategy: previous?.strategy ?? state.strategy,
            onlyUngrouped: previous?.onlyUngrouped ?? state.onlyUngrouped,
            worldNames, scopeSnapshot: snapshot,
            total: worldNames.length,
            done: 0,
            failed: [],
        };
        if (!bulk) return;
        bulk.controller = new AbortController();
        bulk.phase = 'scanning';
        const settings = getSettings();
        state.bulk = bulk;
        const { signal } = bulk.controller;
        const { scanWorldbooksForEntryGroups } = await import('./bulk-auto-group.js');
        if (panel.submodal !== state || state.bulk !== bulk || signal.aborted) return;
        renderSubmodalHost();
        do {
            const result = await scanWorldbooksForEntryGroups(worldNames, {
                scopeSnapshot: snapshot,
                bookConfigs: settings.books,
                databaseAutoGroupingEnabled: settings.databaseAutoGroupingEnabled,
                strategy: bulk.strategy,
                customRules: getAutoGroupRules(settings, bulk.strategy),
                onlyUngrouped: bulk.onlyUngrouped,
                startIndex: bulk.done,
                batchSize: settings.autoGroupBatchSize ?? 20,
                signal,
                onProgress(done) {
                    if (panel.submodal !== state || state.bulk !== bulk || bulk.controller.signal !== signal) return;
                    bulk.done = done;
                    const meter = host.querySelector('#weg-detect-progress');
                    if (meter) meter.textContent = `正在扫描 ${done} / ${bulk.total} 本世界书`;
                },
            });
            if (panel.submodal !== state || state.bulk !== bulk || bulk.controller.signal !== signal) return;
            for (const [world, plans] of result.plans) bulk.plans.set(world, plans);
            bulk.failed.push(...result.failed);
            bulk.done = result.nextIndex;
            const meter = host.querySelector('#weg-detect-progress');
            if (meter) meter.textContent = `正在扫描 ${bulk.done} / ${bulk.total} 本世界书`;
            if (signal.aborted || settings.autoGroupAutoContinue === false || bulk.done >= bulk.total) break;
        } while (bulk.done < bulk.total);
        bulk.phase = 'ready';
        bulk.activeBook = bulk.plans.has(bulk.activeBook) ? bulk.activeBook
            : bulk.plans.has(panel.currentBook) ? panel.currentBook : bulk.plans.keys().next().value;
        renderSubmodalHost();
        const body = host.querySelector('.weg-submodal-body');
        if (body) body.scrollTop = 0;
    }

    function selectedAutoGroups(proposals, assignments, onlyUngrouped) {
        const chosen = proposals.filter((proposal) => proposal.checked);
        return onlyUngrouped ? chosen.map((proposal) => ({
            ...proposal,
            uids: proposal.uids.filter((uid) => !assignments[uid]),
        })).filter((proposal) => proposal.uids.length) : chosen;
    }

    async function applyBulkAutoGroups(state) {
        const bulk = state?.bulk;
        if (!bulk || state.applying) return;
        state.applying = true;
        bulk.phase = 'applying';
        renderSubmodalHost();

        let skippedBooks = 0;
        let booksChanged = 0;
        let groupsApplied = 0;
        const finishInterruptedApply = () => {
            if (!booksChanged) return;
            showToast('info', `全库应用已中止，已暂存 ${booksChanged} 本，可在各书撤销`);
            if (panel.isOpen) renderModalContents();
        };
        try {
            const available = new Set(getWorldNames());
            for (const [worldName, proposals] of bulk.plans) {
                if (panel.submodal !== state || state.bulk !== bulk || bulk.controller.signal.aborted) {
                    finishInterruptedApply();
                    return;
                }
                if (!available.has(worldName)) continue;
                const prepared = await loadDatabaseAutoGroupBeforeFreshRead({
                    worldName,
                    getSettings,
                    normalizeBookConfig,
                    isCurrent: () => panel.submodal === state && state.bulk === bulk && !bulk.controller.signal.aborted,
                    peekModule: peekDatabaseAutoGroupModule,
                    loadModule: loadDatabaseAutoGroupModule,
                    // WHY: Preview UIDs can stale during lazy import; read each book only after protection is ready.
                    readFresh: () => loadWorldbookSummariesUncached(worldName, { signal: bulk.controller.signal }),
                });
                if (panel.submodal !== state || state.bulk !== bulk || bulk.controller.signal.aborted || prepared.status === 'stale') {
                    finishInterruptedApply();
                    return;
                }
                if (prepared.status === 'error' || prepared.status === 'unavailable' || !prepared.fresh?.ok) {
                    skippedBooks += 1;
                    continue;
                }
                const fresh = prepared.fresh;

                // WHY: Re-read settings after the last await so a closed window or changed readonly set cannot apply stale proposals.
                const settings = getSettings();
                const oldCfg = getBookConfigMutable(settings, worldName);
                const dbEnabled = isDatabaseAutoGroupingEnabled(settings, worldName, oldCfg);
                const dbModule = dbEnabled ? prepared.module || peekDatabaseAutoGroupModule() : null;
                if (dbEnabled && !dbModule) {
                    skippedBooks += 1;
                    continue;
                }
                const safeProposals = dbEnabled
                    ? dbModule.filterDatabaseGroupProposals(proposals, fresh.summaries, oldCfg.assignments, {
                        enabled: true,
                        onlyUngrouped: bulk.onlyUngrouped,
                    })
                    : proposals.map((proposal) => ({
                        ...proposal,
                        uids: proposal.uids.filter((uid) => fresh.summaries.some((entry) => String(entry.uid) === String(uid))),
                    })).filter((proposal) => proposal.uids.length > 0);
                const chosen = selectedAutoGroups(safeProposals, oldCfg.assignments, bulk.onlyUngrouped);
                if (!chosen.length) continue;
                const nextCfg = applyAutoGroupProposals(oldCfg, chosen);
                if (JSON.stringify(oldCfg) === JSON.stringify(nextCfg)) continue;
                if (panel.submodal !== state || state.bulk !== bulk || bulk.controller.signal.aborted) {
                    finishInterruptedApply();
                    return;
                }
                stageBook(settings, worldName, nextCfg, fresh.summaries);
                booksChanged++;
                groupsApplied += chosen.length;
            }
            closeSubmodal();
            renderModalContents();
            const skippedLabel = skippedBooks ? `；${skippedBooks} 本无法复核，已跳过` : '';
            showToast(booksChanged ? 'success' : 'info', booksChanged
                ? `已为 ${booksChanged} 本世界书暂存 ${groupsApplied} 个分组${skippedLabel}，点击保存后生效。设置中可用「解散全部」将所有世界书的条目恢复为未分组。`
                : skippedBooks ? `有 ${skippedBooks} 本世界书无法复核，未应用这些书的分组建议。` : '所选条目分组没有变化。');
        } catch {
            showToast('error', booksChanged
                ? `全库复核中断，已暂存 ${booksChanged} 本，可在各书撤销。`
                : '复核全库分组建议失败，未应用未复核的书目。');
        } finally {
            state.applying = false;
            if (panel.submodal === state && state.bulk === bulk) {
                bulk.phase = 'ready';
                renderSubmodalHost();
            }
        }
    }

    function invalidateBulkPreview(bulk, strategy, onlyUngrouped) {
        Object.assign(bulk, { phase: 'idle', strategy, onlyUngrouped, plans: new Map(), failed: [], activeBook: '', worldNames: null, done: 0, total: 0 });
    }

    function openSettingsSubmodal() {
        panel.submodal = { type: 'settings' };
        renderSubmodalHost();
    }

    function refreshAutoGroupPreview(state) {
        const settings = getSettings();
        const rules = getAutoGroupRules(settings, state.strategy);
        const config = getBookConfigMutable(settings, panel.currentBook);
        const actionable = getDatabaseActionableSummaries(panel.loadedSummaries, config);
        const agentMetaUids = new Set(actionable.filter((entry) => hasAgentWorldbookMeta(entry))
            .map((entry) => String(entry?.uid ?? '')));
        const proposals = detectAutoGroups(actionable, {
            strategy: state.strategy,
            onlyUngrouped: state.onlyUngrouped,
            existingAssignments: config.assignments,
            greetingIndex: panel.greetingIndex,
            customRules: rules,
        }).map((item) => ({ ...item, uids: item.uids.filter((uid) => !agentMetaUids.has(String(uid))) }))
            .filter((item) => item.uids.length > 0);
        state.proposals = proposals.map((item) => ({ ...item, checked: true, mode: item.suggestedMode }));
    }

    function renderAutoGroupSchemeEditor(host, state) {
        const { id, name, rules } = state.schemeDraft;
        const settings = getSettings();
        host.innerHTML = `
        <div class="weg-submodal-card weg-submodal-wide" role="dialog" aria-label="自定义分组方案">
            <div class="weg-submodal-header">
                <span class="weg-submodal-title">自定义分组方案</span>
                <button type="button" class="weg-icon-btn" data-weg-scheme-back aria-label="返回"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="weg-submodal-body weg-scheme-editor">
                <label>编辑方案
                    <select class="weg-select" id="weg-scheme-select">
                        <option value="">新建方案</option>
                        ${settings.autoGroupSchemes.map((scheme) => `<option value="${esc(scheme.id)}" ${id === scheme.id ? 'selected' : ''}>${esc(scheme.name)}</option>`).join('')}
                    </select>
                </label>
                <label>方案名称
                    <input class="weg-input" type="text" spellcheck="false" autocomplete="off" id="weg-scheme-name" value="${esc(name)}" />
                </label>
                <p class="weg-detect-status">按顺序检查条目标题。多个关键词用逗号隔开，命中任一词即归入这一组。</p>
                <div class="weg-scheme-rules">
                    ${rules.map((rule, index) => `
                        <div class="weg-scheme-rule" data-weg-scheme-rule>
                            <label>标题关键词<input class="weg-input" type="text" spellcheck="false" autocomplete="off" data-weg-scheme-keywords value="${esc(rule.keywords)}" /></label>
                            <label>归入分组<input class="weg-input" type="text" spellcheck="false" autocomplete="off" data-weg-scheme-group value="${esc(rule.group)}" /></label>
                            <button type="button" class="weg-icon-btn" data-weg-scheme-remove="${index}" aria-label="删除这条规则" ${rules.length === 1 ? 'disabled' : ''}><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                        </div>
                    `).join('')}
                </div>
                <button type="button" class="weg-btn" id="weg-scheme-add"><i class="fa-solid fa-plus" aria-hidden="true"></i> 添加规则</button>
            </div>
            <div class="weg-submodal-footer">
                <button type="button" class="weg-btn" data-weg-scheme-back>取消</button>
                <button type="button" class="weg-btn weg-btn-primary" id="weg-scheme-save">保存方案</button>
            </div>
        </div>
    `;
        const readDraft = () => ({
            id,
            name: host.querySelector('#weg-scheme-name').value.trim(),
            rules: [...host.querySelectorAll('[data-weg-scheme-rule]')].map((row) => ({
                keywords: row.querySelector('[data-weg-scheme-keywords]').value,
                group: row.querySelector('[data-weg-scheme-group]').value,
            })),
        });
        host.querySelectorAll('[data-weg-scheme-back]').forEach((button) => button.addEventListener('click', () => {
            delete state.schemeDraft;
            renderSubmodalHost();
        }));
        host.querySelector('#weg-scheme-select').addEventListener('change', (event) => {
            openAutoGroupSchemeDraft(state, event.target.value);
        });
        host.querySelector('#weg-scheme-add').addEventListener('click', () => {
            state.schemeDraft = readDraft();
            state.schemeDraft.rules.push({ keywords: '', group: '' });
            renderSubmodalHost();
        });
        host.querySelectorAll('[data-weg-scheme-remove]').forEach((button) => button.addEventListener('click', () => {
            state.schemeDraft = readDraft();
            state.schemeDraft.rules.splice(Number(button.dataset.wegSchemeRemove), 1);
            renderSubmodalHost();
        }));
        host.querySelector('#weg-scheme-save').addEventListener('click', () => {
            const draft = readDraft();
            const [scheme] = normalizeAutoGroupSchemes([{ ...draft, id: draft.id || createGroupId('scheme') }]);
            if (!scheme || scheme.rules.length !== draft.rules.length) {
                showToast('info', '请填写方案名称和每条规则的关键词、分组名称。');
                return;
            }
            const latest = getSettings();
            if (latest.autoGroupSchemes.some((item) => item.id !== scheme.id && item.name === scheme.name)) {
                showToast('info', '已有同名方案，请换个名称。');
                return;
            }
            const index = latest.autoGroupSchemes.findIndex((item) => item.id === scheme.id);
            if (index === -1) latest.autoGroupSchemes.push(scheme);
            else latest.autoGroupSchemes[index] = scheme;
            notifySettingsChanged();
            const strategy = `custom:${scheme.id}`;
            if (state.bulk) invalidateBulkPreview(state.bulk, strategy, state.bulk.onlyUngrouped);
            else {
                state.strategy = strategy;
                refreshAutoGroupPreview(state);
            }
            delete state.schemeDraft;
            renderSubmodalHost();
        });
    }

    function openAutoGroupSchemeDraft(state, id) {
        const scheme = getSettings().autoGroupSchemes.find((item) => item.id === id);
        state.schemeDraft = scheme ? {
            ...scheme,
            rules: scheme.rules.map(({ group, keywords }) => ({ group, keywords: keywords.join('，') })),
        } : { id: '', name: '', rules: [{ group: '', keywords: '' }] };
        renderSubmodalHost();
    }

    function renderSubmodalHost() {
        if (typeof document === 'undefined') return;
        const host = document.querySelector(`#${MODAL_BACKDROP_ID} #weg-submodal-host`);
        const keepScope = host instanceof HTMLElement && panel.submodal === scopeOwner && panel.currentBook === scopeBook && !panel.submodal?.schemeDraft;
        const retainedScope = keepScope ? host.querySelector('[data-weg-scan-scope]') : null;
        if(!retainedScope){scopePicker?.dispose();scopePicker=null;scopeOwner=null;}
        if (!(host instanceof HTMLElement)) return;

        if (!panel.submodal) {
            host.hidden = true;
            host.innerHTML = '';
            return;
        }

        host.hidden = false;

        if (panel.submodal.type === 'confirm-discard') {
            const scope = panel.submodal.scope || 'accordion';
            const nextAction = panel.submodal.nextAction || 'collapse';
            if (scope === 'modal') {
                const dirtyCount = panel.submodal.dirtyCount ?? getDirtyEditorUids().length;
                const changes = [panel.stageCount && `${panel.stageCount} 项分组或顺序改动`, dirtyCount && `${dirtyCount} 条正文草稿`].filter(Boolean);
                const targetBook = panel.submodal.targetBook || '';
                const { uid, hint } = panel.submodal;
                host.innerHTML = `
                <div class="weg-submodal-card weg-submodal-compact" role="dialog" aria-label="放弃未保存的修改">
                    <div class="weg-submodal-header">
                        <span class="weg-submodal-title">有未保存的修改</span>
                        <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                    <div class="weg-submodal-body">
                        <p class="weg-empty-desc">${changes.join('、')}尚未保存。确定放弃这些改动吗？</p>
                    </div>
                    <div class="weg-submodal-footer weg-discard-footer">
                        <button type="button" class="weg-btn weg-btn-danger" id="weg-discard-drop-btn">放弃全部修改</button>
                        <button type="button" class="weg-btn weg-btn-subtle" id="weg-discard-stay-btn">继续编辑</button>
                    </div>
                </div>
            `;
                wireCommonSubmodalClose(host);
                host.querySelector('#weg-discard-stay-btn')?.addEventListener('click', () => closeSubmodal());
                host.querySelector('#weg-discard-drop-btn')?.addEventListener('click', () => {
                    closeSubmodal();
                    if (panel.stageCount) panel.restoreStage();
                    if (nextAction === 'cancel') return;
                    clearAllEditors();
                    if (nextAction === 'switch-book') {
                        panel.batchMode = false;
                        _selectedUids.clear();
                        void loadBookIntoModal(targetBook, { silent: false, preserveSelection: false });
                    } else if (nextAction === 'locate') {
                        executeLocateForEntry(targetBook, uid, hint);
                    } else {
                        closeEntryGroupsModal();
                    }
                });
                return;
            }

            const uid = panel.submodal.uid || '';
            const targetState = _openEditors.get(uid);
            const isExtDeleted = Boolean(targetState?.externalDeleted);
            const saveLabel = nextAction === 'locate' ? '保存并定位' : '保存并收起';
            const promptBody = isExtDeleted
                ? `「${esc(entryDisplayLabel(uid))}」已被其他操作删除，但还保留着未保存草稿，放弃后这些改动将会丢失。`
                : `「${esc(entryDisplayLabel(uid))}」还有尚未保存的修改，收起或离开后这些改动将会丢失。`;
            host.innerHTML = `
            <div class="weg-submodal-card weg-submodal-compact" role="dialog" aria-label="放弃未保存的修改">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">有未保存的修改</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-submodal-body">
                    <p class="weg-empty-desc">${promptBody}</p>
                </div>
                <div class="weg-submodal-footer weg-discard-footer">
                    ${isExtDeleted ? '' : `<button type="button" class="weg-btn weg-btn-primary" id="weg-discard-save-btn">${saveLabel}</button>`}
                    <button type="button" class="weg-btn weg-btn-danger" id="weg-discard-drop-btn">放弃修改</button>
                    <button type="button" class="weg-btn weg-btn-subtle" id="weg-discard-stay-btn">继续编辑</button>
                </div>
            </div>
        `;
            wireCommonSubmodalClose(host);
            host.querySelector('#weg-discard-stay-btn')?.addEventListener('click', () => closeSubmodal());
            host.querySelector('#weg-discard-drop-btn')?.addEventListener('click', () => {
                const state = _openEditors.get(uid);
                const snapWorld = state?.worldName || panel.currentBook;
                const snapHint = state?.draft?.comment || state?.initialSnapshot?.comment || state?.draft?.key?.[0] || '';
                closeSubmodal();
                collapseAccordionEditorImmediate(uid);
                if (nextAction === 'locate') {
                    executeLocateForEntry(snapWorld, uid, snapHint);
                }
            });
            host.querySelector('#weg-discard-save-btn')?.addEventListener('click', async () => {
                const state = _openEditors.get(uid);
                const snapWorld = state?.worldName || panel.currentBook;
                const snapHint = state?.draft?.comment || state?.initialSnapshot?.comment || state?.draft?.key?.[0] || '';
                closeSubmodal();
                const ok = await handleSaveAccordionEntry(uid);
                if (!ok) return;
                if (nextAction === 'locate') {
                    executeLocateForEntry(snapWorld, uid, snapHint);
                } else {
                    collapseAccordionEditorImmediate(uid);
                }
            });
            return;
        }

        if (panel.submodal.type === 'group-form') {
            const isEdit = Boolean(panel.submodal.groupId);
            const showSceneOpts = panel.submodal.mode === GROUP_MODES.SCENE;
            host.innerHTML = `
            <div class="weg-submodal-card" role="dialog" aria-label="${isEdit ? '编辑分组' : '新建分组'}">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">${isEdit ? '编辑分组' : '新建分组'}</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-submodal-body">
                    <label class="weg-field-label" for="weg-group-name-input">分组名称</label>
                    <div class="weg-input-with-clear">
                        <input type="text" class="weg-input" id="weg-group-name-input" value="${esc(panel.submodal.initialName)}" placeholder="例如：支线 A / 场景组" maxlength="40" autocomplete="off" spellcheck="false" />
                        <button type="button" class="weg-clear-input-btn" id="weg-group-name-clear">清空</button>
                    </div>

                    <div class="weg-field-label weg-field-label--spaced">开关联动模式</div>
                    <div class="weg-mode-options" id="weg-group-mode-list">
                        ${renderModeOptionHtml(GROUP_MODES.NORMAL, panel.submodal.mode, '普通组', '整组一键全开或全关，与其他分组互不影响')}
                        ${renderModeOptionHtml(GROUP_MODES.IF_LINE, panel.submodal.mode, 'IF 线（组间互斥）', '同组条目可以一起开启。开启本组会关闭本书其他 IF 线组。')}
                        ${renderModeOptionHtml(GROUP_MODES.SCENE, panel.submodal.mode, '情境按需组（如 NSFW）', '日常对话保持关闭；最近消息出现触发词时当轮自动开启，脱离剧情后自动关回')}
                        ${renderModeOptionHtml(GROUP_MODES.RADIO, panel.submodal.mode, '组内单选组', '开启本组内任意一条时，自动关闭本组其余条目')}
                    </div>

                    <div class="weg-scene-extra" id="weg-scene-extra" ${showSceneOpts ? '' : 'hidden'}>
                    <label class="weg-field-label weg-field-label--spaced" for="weg-scene-kw-input">自定义情境触发词（留空则使用内置亲密剧情词库）</label>
                        <div class="weg-input-with-clear">
                            <input type="text" class="weg-input" id="weg-scene-kw-input" value="${esc(panel.submodal.sceneKeywordsText)}" placeholder="多个词用逗号分隔" autocomplete="off" spellcheck="false" />
                            <button type="button" class="weg-clear-input-btn" id="weg-scene-kw-clear">清空</button>
                        </div>
                        <div class="weg-scene-cooldown-row">
                            <span>脱离触发词后继续保持开启轮数</span>
                            <input type="number" class="weg-input weg-cooldown-input" id="weg-scene-cooldown-input" min="1" max="10" value="${Number(panel.submodal.cooldownTurns) || 2}" />
                        </div>
                    </div>
                </div>
                <div class="weg-submodal-footer">
                    <button type="button" class="weg-btn weg-btn-subtle" data-weg-sub-close="1">取消</button>
                    <button type="button" class="weg-btn weg-btn-primary" id="weg-group-save-btn">${isEdit ? '保存' : '新建分组'}</button>
                </div>
            </div>
        `;
            wireGroupFormSubmodal(host);
            return;
        }

        if (panel.submodal.type === 'batch-move') {
            const settings = getSettings();
            const bookCfg = getBookConfigMutable(settings, panel.currentBook);
            const count = panel.submodal.uids.length;

            const modeNameMap = {
                [GROUP_MODES.NORMAL]: '普通组',
                [GROUP_MODES.IF_LINE]: 'IF 线 · 组间互斥',
                [GROUP_MODES.SCENE]: '情境按需',
                [GROUP_MODES.RADIO]: '组内单选',
            };

            const groupItemsHtml = bookCfg.groups.map((g) => `
            <button type="button" class="weg-move-target-btn" data-weg-move-target="${esc(g.id)}">
                <span class="weg-move-target-name">${esc(g.name)}</span>
                <span class="weg-move-target-meta">${esc(modeNameMap[g.mode] || '普通组')}</span>
            </button>
        `).join('');

            host.innerHTML = `
            <div class="weg-submodal-card weg-move-card" role="dialog" aria-label="移动条目到分组">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">移动已选的 ${count} 个条目</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-submodal-body">
                    <div class="weg-field-label">选择已有分组</div>
                    <div class="weg-move-target-list">
                        ${groupItemsHtml || '<div class="weg-group-empty">当前还没有自定义分组，可在下方直接新建并移入</div>'}
                        <button type="button" class="weg-move-target-btn is-muted" data-weg-move-target="${SPECIAL_GROUP_UNGROUPED}">
                            <span class="weg-move-target-name">移回「未分组」</span>
                            <span class="weg-move-target-meta">解除分组归属</span>
                        </button>
                    </div>

                    <div class="weg-field-label weg-field-label--spaced">或直接新建分组并移入</div>
                    <div class="weg-inline-new-group">
                        <div class="weg-input-with-clear">
                            <input type="text" class="weg-input" id="weg-quick-new-group-input" placeholder="输入新分组名称…" maxlength="40" autocomplete="off" spellcheck="false" />
                            <button type="button" class="weg-clear-input-btn" id="weg-quick-new-clear">清空</button>
                        </div>
                        <button type="button" class="weg-btn weg-btn-primary" id="weg-quick-new-move-btn">新建并移入</button>
                    </div>
                </div>
                <div class="weg-submodal-footer">
                    <button type="button" class="weg-btn weg-btn-subtle" data-weg-sub-close="1">取消</button>
                </div>
            </div>
        `;
            wireBatchMoveSubmodal(host);
            return;
        }

        if (panel.submodal.type === 'auto-detect') {
            const state = panel.submodal;
            if (state.schemeDraft) {
                renderAutoGroupSchemeEditor(host, state);
                return;
            }
            const { bulk } = state;
            const active = bulk || state;
            const scanning = bulk?.phase === 'scanning';
            const applying = Boolean(state.applying || bulk?.phase === 'applying');
            const scanReady = bulk?.phase === 'ready';
            const settings = getSettings();
            const proposals = bulk ? (bulk.plans.get(bulk.activeBook) || []) : state.proposals;
            const checkedCount = selectedProposalCount(state);
            const titles = new Map(panel.loadedSummaries.map(({ uid, title }) => [uid, title]));
            const sourceLabelMap = {
                scene: '情境识别',
                greeting: '开场白标签',
                divider: '分隔条区间',
                prefix: '标题前缀',
                custom: '标题关键词',
            };

            // WHY: A missing suggestion does not mean the book could not be read.
            const readCount = scanReady ? bulk.done - bulk.failed.length : 0;
            let emptyTitle = scanReady ? '已读取的世界书没有分组建议' : '当前世界书没有分组建议';
            let emptyHint = active.onlyUngrouped
                ? '这次只检查了未分组条目。取消勾选「仅识别未分组条目」可检查全部条目。'
                : '可以换一种识别方案再试。';
            if (scanReady && readCount === 0) {
                emptyTitle = bulk.total ? '本次还没有成功读取世界书' : '书库中没有可扫描的世界书';
                emptyHint = bulk.failed.length ? '展开上方的失败清单查看书名。' : '请确认要扫描的书已保存到书库。';
            }
            const listHtml = proposals.length === 0
                ? `<div class="weg-empty-state weg-empty-compact">
                <p class="weg-empty-title">${esc(emptyTitle)}</p>
                <p class="weg-empty-desc">${esc(emptyHint)}</p>
               </div>`
                : proposals.map((p, idx) => {
                    const examples = p.examples || p.uids.slice(0, 3).map((uid) => ({ uid, title: titles.get(uid) || `条目 #${uid}` }));
                    return `
                <div class="weg-detect-row">
                    <label class="weg-detect-check-label">
                        <input type="checkbox" data-weg-detect-idx="${idx}" ${p.checked ? 'checked' : ''} />
                        <span class="weg-detect-name">${esc(p.name)}</span>
                        <span class="weg-badge">${esc(sourceLabelMap[p.source] || '自动')}</span>
                        <span class="weg-group-count">${p.uids.length} 条</span>
                    </label>
                    <select class="weg-select weg-detect-mode-select" data-weg-detect-mode="${idx}" aria-label="分组模式">
                        <option value="${GROUP_MODES.NORMAL}" ${p.mode === GROUP_MODES.NORMAL ? 'selected' : ''}>普通组</option>
                        <option value="${GROUP_MODES.IF_LINE}" ${p.mode === GROUP_MODES.IF_LINE ? 'selected' : ''}>IF 线（组间互斥）</option>
                        <option value="${GROUP_MODES.SCENE}" ${p.mode === GROUP_MODES.SCENE ? 'selected' : ''}>情境按需</option>
                        <option value="${GROUP_MODES.RADIO}" ${p.mode === GROUP_MODES.RADIO ? 'selected' : ''}>组内单选</option>
                    </select>
                    <div class="weg-detect-examples"><span>条目示例${p.uids.length > examples.length ? `（前 ${examples.length} 条）` : ''}</span><ul>${examples.map(({ title }) => `<li>${esc(title)}</li>`).join('')}</ul></div>
                </div>
            `;
                }).join('');

            const title = bulk ? '所有世界书 · 自动分组' : '自动分组预览';
            const customOptions = getSettings().autoGroupSchemes.map(({ id, name }) => {
                const value = `custom:${id}`;
                return `<option value="${esc(value)}" ${active.strategy === value ? 'selected' : ''}>${esc(name)}</option>`;
            }).join('');
            const proposalCount = bulk ? [...bulk.plans.values()].reduce((count, items) => count + items.length, 0) : proposals.length;
            const resultsHeader = scanReady ? `<section class="weg-detect-results">
            <p role="status" class="weg-detect-status">已处理 ${bulk.done} / ${bulk.total} 本 · 有分组建议 ${bulk.plans.size} 本（${proposalCount} 组） · 已读取但无建议 ${readCount - bulk.plans.size} 本 · ${bulk.failed.length} 本读取失败</p>
            ${bulk.failed.length ? `<details class="weg-detect-status"><summary class="weg-details-summary"><span>查看读取失败的世界书</span><i class="fa-solid fa-chevron-down weg-details-chev" aria-hidden="true"></i></summary><ul>${bulk.failed.map((name) => `<li>${esc(name)}</li>`).join('')}</ul></details>` : ''}
            ${bulk.plans.size ? `<label class="weg-detect-book-result">
                <span>查看哪本书的分组建议${bulk.plans.size > 1 ? `（共 ${bulk.plans.size} 本，点击切换）` : ''}</span>
                <select id="weg-detect-preview-book" class="weg-select">${[...bulk.plans].map(([world, items]) =>
                        `<option value="${esc(world)}" ${bulk.activeBook === world ? 'selected' : ''}>${esc(world)}（${items.filter((item) => item.checked).length}/${items.length} 组）</option>`
                    ).join('')}</select>
            </label>` : ''}
            <p class="weg-detect-preview-note">以下仅为预览，点击「应用所选分组」后才生效。</p>
            <h3 class="weg-detect-result-heading">${bulk.activeBook ? `「${esc(bulk.activeBook)}」的分组建议` : '分组建议'}</h3>
            </section>
        ` : '';

            host.innerHTML = `
            <div class="weg-submodal-card weg-submodal-wide" role="dialog" aria-label="${esc(title)}">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">${esc(title)}</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-submodal-body">
                    ${scanReady ? '<details class="weg-detect-options"><summary class="weg-details-summary"><span>调整扫描设置</span><i class="fa-solid fa-chevron-down weg-details-chev" aria-hidden="true"></i></summary>' : ''}
                    <div class="weg-detect-controls">
                        <div class="weg-detect-strategy-field">
                            <div class="weg-detect-strategy-caption"><label for="weg-detect-strategy">识别方案</label><span aria-hidden="true">·</span><small id="weg-detect-strategy-hint">点击切换</small></div>
                            <select class="weg-select" id="weg-detect-strategy" aria-describedby="weg-detect-strategy-hint" ${scanning || applying ? 'disabled' : ''}>
                            <option value="smart" ${active.strategy === 'smart' ? 'selected' : ''}>智能综合识别（含 NSFW / 前缀 / 分隔条）</option>
                            <option value="scene" ${active.strategy === 'scene' ? 'selected' : ''}>仅识别亲密剧情 (NSFW) 条目</option>
                            <option value="prefix" ${active.strategy === 'prefix' ? 'selected' : ''}>仅按标题前缀（如【世界观】/ 18岁线-）</option>
                            <option value="divider" ${active.strategy === 'divider' ? 'selected' : ''}>仅按分隔条区间（如 === 设定 ===）</option>
                            <option value="greeting" ${active.strategy === 'greeting' ? 'selected' : ''}>仅按作者在开场白中标记的条目</option>
                            ${customOptions}
                            </select>
                        </div>
                        <label class="weg-inline-check">
                            <input type="checkbox" id="weg-detect-only-ungrouped" ${active.onlyUngrouped ? 'checked' : ''} ${scanning || applying ? 'disabled' : ''} />
                            <span>仅识别未分组条目</span>
                        </label>
                    </div>
                    <div data-weg-scan-scope></div>
                    <div class="weg-detect-batch-controls">
                        <label for="weg-detect-batch-size">每批扫描 <select class="weg-select" id="weg-detect-batch-size" ${scanning || applying ? 'disabled' : ''}>${[5, 10, 20, 50].map((size) => `<option value="${size}" ${(settings.autoGroupBatchSize ?? 20) === size ? 'selected' : ''}>${size} 本</option>`).join('')}</select></label>
                        <label class="weg-inline-check"><input type="checkbox" id="weg-detect-auto-continue" ${settings.autoGroupAutoContinue !== false ? 'checked' : ''} ${scanning || applying ? 'disabled' : ''}>分批自动继续</label>
                    </div>
                    ${scanReady ? '</details>' : ''}
                    <div class="weg-detect-actions">
                        <button type="button" class="weg-btn" id="weg-detect-scan-all" aria-describedby="weg-detect-scan-scope" ${scanning || applying ? 'disabled' : ''}>${wboIcon('layers', 12)} ${bulk?.phase === 'ready' ? '重新扫描书库' : '扫描书库'}</button>
                        ${scanReady && bulk.done < bulk.total ? `<button type="button" class="weg-btn weg-btn-primary" id="weg-detect-continue">${wboIcon('arrow-right', 12)} 继续扫描下一批</button>` : ''}
                        ${scanning ? `<button type="button" class="weg-btn" id="weg-detect-stop">${wboIcon('stop', 12)} 停止扫描</button>` : ''}
                        <button type="button" class="weg-btn" id="weg-detect-manage-schemes" ${scanning || applying ? 'disabled' : ''}>${wboIcon('sliders-horizontal', 12)} 管理自定义方案</button>
                    </div>
                    <p class="weg-detect-status" id="weg-detect-scan-scope">只扫描书库中已保存的世界书。仅内嵌在角色卡里的书需先导入书库。</p>
                    ${scanning ? `<p id="weg-detect-progress" class="weg-detect-status" role="status">正在扫描 ${bulk.done} / ${bulk.total} 本世界书</p>`
                            : applying ? '<p class="weg-detect-status" role="status">正在重新读取所选书目并移除已变化的条目…</p>' : resultsHeader}
                    ${bulk?.phase === 'idle' ? '<p class="weg-detect-status">方案已更新，点击扫描取得新建议。</p>' : ''}
                    ${!active.onlyUngrouped ? '<p class="weg-detect-status">应用时，选中的建议可移动已有分组里的条目。</p>' : ''}
                    ${!bulk || bulk.phase === 'ready' ? `<div class="weg-detect-list">${listHtml}</div>` : ''}
                </div>
                <div class="weg-submodal-footer">
                    ${bulk ? `<button type="button" class="weg-btn" id="weg-detect-back" ${applying ? 'disabled' : ''}>${scanning ? '取消扫描' : '返回当前书'}</button>`
                        : '<button type="button" class="weg-btn weg-btn-subtle" data-weg-sub-close="1">取消</button>'}
                    <button type="button" class="weg-btn weg-btn-primary" id="weg-detect-apply-btn" ${scanning || applying || checkedCount === 0 ? 'disabled' : ''}>${applying ? '正在复核…' : `应用所选分组 (${checkedCount})`}</button>
                </div>
            </div>
        `;
            if(retainedScope){
                host.querySelector('[data-weg-scan-scope]')?.replaceWith(retainedScope);
                const details=retainedScope.closest('details');
                if(details && retainedScope.querySelector('[aria-expanded="true"]'))details.open=true;
            }
            wireAutoDetectSubmodal(host);
            return;
        }

        if (panel.submodal.type !== 'settings') return;
        renderSettingsView(host);
        // WHY: These legacy settings actions otherwise write through to all books before Save.
        for (const id of ['weg-set-clear-book', 'weg-dissolve-all-books']) {
            const button = host.querySelector('#' + id);
            if (!button) continue;
            const all = id === 'weg-dissolve-all-books';
            const settings = getSettings();
            const books = (all ? getWorldNames() : [panel.currentBook]).filter(name => {
                const cfg = getBookConfigMutable(settings, name);
                return cfg.groups.length || (!all && (cfg.pinnedEntryUids.length || cfg.pinnedGroupIds.length));
            });
            button.disabled = !books.length;
            button.addEventListener('click', async event => {
                event.stopImmediatePropagation();
                const state = panel.submodal;
                if (all && !await openConfirmDialog({
                    title: '解散条目分组', message: `解散 ${books.length} 本世界书的条目分组？保存前可撤回。`,
                    confirmText: '确认解散', danger: true,
                })) return;
                for (const book of books) {
                    if (panel.submodal !== state) return;
                    const fresh = all ? await loadWorldbookSummariesUncached(book) : null;
                    if (panel.submodal !== state) return;
                    if (all && !fresh?.ok) { showToast('error', '有世界书无法读取，已跳过'); continue; }
                    const cfg = getBookConfigMutable(settings, book);
                    stageBook(settings, book, all ? { ...cfg, groups: [], pinnedGroupIds: cfg.pinnedGroupIds.filter(x => x === SPECIAL_GROUP_UNGROUPED),
                        ungroupedCollapsed: false } : {}, fresh?.summaries);
                }
                closeSubmodal();
                renderModalContents();
            }, true);
        }
    }

    function renderModeOptionHtml(modeValue, selectedMode, title, desc) {
        const active = modeValue === selectedMode;
        return `
        <label class="weg-mode-card${active ? ' is-active' : ''}">
            <input type="radio" name="weg_group_mode" value="${esc(modeValue)}" ${active ? 'checked' : ''} />
            <div class="weg-mode-card-body">
                <div class="weg-mode-card-title">${esc(title)}</div>
                <div class="weg-mode-card-desc">${esc(desc)}</div>
            </div>
        </label>
    `;
    }

    function wireCommonSubmodalClose(host) {
        host.querySelectorAll('[data-weg-sub-close]').forEach((btn) => {
            btn.addEventListener('click', () => closeSubmodal());
        });
    }

    function wireGroupFormSubmodal(host) {
        wireCommonSubmodalClose(host);
        const nameInput = host.querySelector('#weg-group-name-input');
        const clearBtn = host.querySelector('#weg-group-name-clear');
        const sceneExtra = host.querySelector('#weg-scene-extra');
        const sceneKwInput = host.querySelector('#weg-scene-kw-input');
        const sceneKwClear = host.querySelector('#weg-scene-kw-clear');
        const cooldownInput = host.querySelector('#weg-scene-cooldown-input');
        const saveBtn = host.querySelector('#weg-group-save-btn');
        const modeRadios = host.querySelectorAll('input[name="weg_group_mode"]');

        if (nameInput instanceof HTMLInputElement && !isNarrowViewport()) {
            requestAnimationFrame(() => {
                if (!nameInput.isConnected || !isDesktopAutoFocusAllowed()) return;
                nameInput.focus({ preventScroll: true });
                nameInput.select();
            });
        }

        clearBtn?.addEventListener('click', () => {
            if (nameInput instanceof HTMLInputElement) {
                nameInput.value = '';
                if (isDesktopAutoFocusAllowed()) nameInput.focus({ preventScroll: true });
            }
        });

        sceneKwClear?.addEventListener('click', () => {
            if (sceneKwInput instanceof HTMLInputElement) {
                sceneKwInput.value = '';
                if (isDesktopAutoFocusAllowed()) sceneKwInput.focus({ preventScroll: true });
            }
        });

        modeRadios.forEach((radio) => {
            radio.addEventListener('change', () => {
                if (!panel.submodal) return;
                panel.submodal.mode = radio.value;
                if (sceneExtra instanceof HTMLElement) {
                    sceneExtra.hidden = radio.value !== GROUP_MODES.SCENE;
                }
                host.querySelectorAll('.weg-mode-card').forEach((card) => {
                    const inp = card.querySelector('input[name="weg_group_mode"]');
                    card.classList.toggle('is-active', Boolean(inp?.checked));
                });
            });
        });

        const submit = () => {
            if (!panel.submodal || !panel.currentBook) return;
            const rawName = nameInput instanceof HTMLInputElement ? nameInput.value.trim() : '';
            if (!rawName) {
                showToast('warning', '请填写分组名称');
                return;
            }

            const settings = getSettings();
            const bookCfg = getBookConfigMutable(settings, panel.currentBook);
            const duplicate = bookCfg.groups.find((g) => g.name === rawName && g.id !== panel.submodal.groupId);
            if (duplicate) {
                showToast('warning', `已存在同名分组「${rawName}」`);
                return;
            }

            const fields = { name: rawName, mode: Object.values(GROUP_MODES).includes(panel.submodal.mode) ? panel.submodal.mode : GROUP_MODES.NORMAL,
                sceneKeywords: normalizeKeywordList(sceneKwInput?.value || ''), cooldownTurns: cooldownInput?.value ?? 2 };
            if (panel.submodal.groupId) {
                const target = bookCfg.groups.find(g => g.id === panel.submodal.groupId);
                if (!target) return;
                Object.assign(target, fields);
            } else bookCfg.groups.push({ id: createGroupId('grp'), ...fields });
            stageBook(settings, panel.currentBook, bookCfg);
            closeSubmodal();
            renderModalContents();
        };

        saveBtn?.addEventListener('click', submit);
        let nameComposing = false;
        nameInput?.addEventListener('compositionstart', () => {
            nameComposing = true;
        });
        nameInput?.addEventListener('compositionend', () => {
            nameComposing = false;
        });
        nameInput?.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' && !ev.isComposing && !nameComposing && !panel.isComposing && ev.keyCode !== 229) {
                ev.preventDefault();
                submit();
            }
        });
    }

    function wireBatchMoveSubmodal(host) {
        wireCommonSubmodalClose(host);
        const uids = panel.submodal?.uids || [];
        let moveInFlight = false;
        const quickInput = host.querySelector('#weg-quick-new-group-input');
        const quickClear = host.querySelector('#weg-quick-new-clear');
        const quickMoveBtn = host.querySelector('#weg-quick-new-move-btn');

        const resolveMoveSelection = async () => {
            if (!panel.currentBook || uids.length === 0 || moveInFlight) return null;
            const worldName = panel.currentBook;
            const submodal = panel.submodal;
            const bookLoadGeneration = panel.bookLoadGeneration;
            const chatGeneration = panel.chatGeneration;
            moveInFlight = true;
            try {
                const isCurrent = () => panel.isOpen && panel.currentBook === worldName && panel.submodal === submodal
                    && bookLoadGeneration === panel.bookLoadGeneration && chatGeneration === panel.chatGeneration;
                const prepared = await loadDatabaseAutoGroupBeforeFreshRead({
                    worldName,
                    getSettings,
                    normalizeBookConfig,
                    isCurrent,
                    peekModule: peekDatabaseAutoGroupModule,
                    loadModule: loadDatabaseAutoGroupModule,
                    // WHY: Recheck selected UIDs only after any first-time classifier load has completed.
                    readFresh: () => loadWorldbookSummariesUncached(worldName),
                });
                if (!isCurrent() || prepared.status === 'stale') return null;
                if (prepared.status === 'error' || !prepared.fresh?.ok) {
                    showToast('error', '无法重新读取所选条目，未移动分组。');
                    return null;
                }
                if (prepared.status === 'unavailable') {
                    showToast('error', '数据库条目保护尚未准备好，未移动分组。');
                    return null;
                }
                const fresh = prepared.fresh;
                const settings = getSettings();
                const bookConfig = getBookConfigMutable(settings, worldName);
                const databaseEnabled = isDatabaseAutoGroupingEnabled(settings, worldName, bookConfig);
                const dbModule = databaseEnabled ? prepared.module || peekDatabaseAutoGroupModule() : null;
                if (databaseEnabled && !dbModule) {
                    showToast('error', '数据库条目保护尚未准备好，未移动分组。');
                    return null;
                }
                const eligible = filterDatabaseMovableForCurrentRuntime(uids, fresh.summaries, bookConfig.assignments, databaseEnabled);
                return { worldName, submodal, settings, bookConfig, eligible, skipped: uids.length - eligible.length };
            } catch {
                if (panel.isOpen && panel.currentBook === worldName && panel.submodal === submodal) {
                    showToast('error', '无法重新读取所选条目，未移动分组。');
                }
                return null;
            } finally {
                moveInFlight = false;
            }
        };

        const commitMove = (resolved, targetGroupId, targetLabel, newGroupName = '') => {
            const { worldName, bookConfig: bookCfg, settings, eligible, skipped } = resolved;
            const changed = eligible.filter((uid) => (bookCfg.assignments[uid] || SPECIAL_GROUP_UNGROUPED) !== targetGroupId);
            if (!changed.length) {
                closeSubmodal();
                showToast('info', skipped
                    ? `所选条目已变化、只读或已在「${targetLabel}」，未移动。`
                    : `所选条目已在「${targetLabel}」`);
                return;
            }
            if (newGroupName) bookCfg.groups.push({ id: targetGroupId, name: newGroupName });
            for (const uid of changed) {
                if (targetGroupId === SPECIAL_GROUP_UNGROUPED) delete bookCfg.assignments[uid];
                else bookCfg.assignments[uid] = targetGroupId;
            }

            stageBook(settings, worldName, bookCfg);
            for (const uid of uids) _selectedUids.delete(uid);
            closeSubmodal();
            renderModalContents();
            showToast('success', `已将 ${changed.length} 个条目移入「${targetLabel}」${skipped ? `，跳过 ${skipped} 个已变化或只读条目` : ''}`);
        };

        const applyMoveToGroupId = async (targetGroupId, targetLabel) => {
            const resolved = await resolveMoveSelection();
            if (!resolved || panel.submodal !== resolved.submodal || panel.currentBook !== resolved.worldName) return;
            commitMove(resolved, targetGroupId, targetLabel);
        };

        host.querySelectorAll('[data-weg-move-target]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const gid = btn.getAttribute('data-weg-move-target') || SPECIAL_GROUP_UNGROUPED;
                const settings = getSettings();
                const bookCfg = getBookConfigMutable(settings, panel.currentBook);
                const label = gid === SPECIAL_GROUP_UNGROUPED
                    ? '未分组'
                    : (bookCfg.groups.find((g) => g.id === gid)?.name || '目标分组');
                void applyMoveToGroupId(gid, label);
            });
        });

        quickClear?.addEventListener('click', () => {
            if (quickInput instanceof HTMLInputElement) {
                quickInput.value = '';
                if (isDesktopAutoFocusAllowed()) quickInput.focus({ preventScroll: true });
            }
        });

        const createAndMove = async () => {
            const name = quickInput instanceof HTMLInputElement ? quickInput.value.trim() : '';
            if (!name) {
                showToast('warning', '请先输入新分组名称');
                return;
            }
            const resolved = await resolveMoveSelection();
            if (!resolved || panel.submodal !== resolved.submodal || panel.currentBook !== resolved.worldName) return;
            const existing = resolved.bookConfig.groups.find((g) => g.name === name);
            if (existing) {
                commitMove(resolved, existing.id, existing.name);
                return;
            }
            commitMove(resolved, createGroupId('grp'), name, name);
        };

        quickMoveBtn?.addEventListener('click', createAndMove);
        let quickComposing = false;
        quickInput?.addEventListener('compositionstart', () => {
            quickComposing = true;
        });
        quickInput?.addEventListener('compositionend', () => {
            quickComposing = false;
        });
        quickInput?.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' && !ev.isComposing && !quickComposing && !panel.isComposing && ev.keyCode !== 229) {
                ev.preventDefault();
                createAndMove();
            }
        });
    }

    function wireAutoDetectSubmodal(host) {
        wireCommonSubmodalClose(host);
        const state = panel.submodal;
        const bulk = state.bulk;
        state.scanScope ??= readScanScope(getWboSettings(),'bulkGrouping');
        const book = panel.currentBook;
        if(scopePicker) scopePicker.setDisabled(Boolean(state.applying||bulk?.phase==='applying'));
        else { scopeOwner=state; scopeBook=book; scopePicker = mountScanScopePicker(host.querySelector('[data-weg-scan-scope]'),{
            key:'bulkGrouping',scope:state.scanScope,classification:()=>liveScanClassification(),
            ownerIsCurrent:()=>panel.isOpen && panel.currentBook===book && panel.submodal===state,
            disabled:Boolean(state.applying||bulk?.phase==='applying'),
            onChange:next=>{
                state.scanScope=next;
                const bulk=state.bulk;
                if(!bulk)return; // Local-book preview is independent of the library scan scope.
                bulk.controller?.abort(); bulk.controller=new AbortController();
                invalidateBulkPreview(bulk,bulk.strategy,bulk.onlyUngrouped);bulk.scopeSnapshot=null;
                host.querySelectorAll('.weg-detect-results,.weg-detect-list,#weg-detect-progress,#weg-detect-stop,#weg-detect-continue').forEach(el=>el.remove());
                host.querySelectorAll('#weg-detect-strategy,#weg-detect-only-ungrouped,#weg-detect-batch-size,#weg-detect-auto-continue,#weg-detect-scan-all,#weg-detect-manage-schemes').forEach(el=>el.disabled=false);
                const apply=host.querySelector('#weg-detect-apply-btn'); if(apply){apply.disabled=true;apply.textContent='应用所选分组 (0)';}
                const status=host.querySelector('#weg-detect-scan-scope');if(status)status.textContent='范围已更改，请重新扫描';
            },
        }); }
        const strategySelect = host.querySelector('#weg-detect-strategy');
        const onlyUngroupedCheck = host.querySelector('#weg-detect-only-ungrouped');
        const applyBtn = host.querySelector('#weg-detect-apply-btn');
        const previewSelect = host.querySelector('#weg-detect-preview-book');
        const proposals = bulk ? (bulk.plans.get(bulk.activeBook) || []) : state.proposals;

        const recomputeProposals = () => {
            if (bulk) invalidateBulkPreview(bulk, strategySelect.value, onlyUngroupedCheck.checked);
            else {
                state.strategy = strategySelect.value;
                state.onlyUngrouped = onlyUngroupedCheck.checked;
                refreshAutoGroupPreview(state);
            }
            renderSubmodalHost();
        };

        strategySelect?.addEventListener('change', recomputeProposals);
        onlyUngroupedCheck?.addEventListener('change', recomputeProposals);
        host.querySelector('#weg-detect-scan-all')?.addEventListener('click', () => { void runAutoGroupScan(state, host); });
        host.querySelector('#weg-detect-continue')?.addEventListener('click', () => { void runAutoGroupScan(state, host, { continuing: true }); });
        host.querySelector('#weg-detect-stop')?.addEventListener('click', () => { bulk.controller.abort(); });
        host.querySelector('#weg-detect-batch-size')?.addEventListener('change', (event) => {
            const size = Number(event.target.value);
            if (![5, 10, 20, 50].includes(size)) return;
            getSettings().autoGroupBatchSize = size;
            notifySettingsChanged();
        });
        host.querySelector('#weg-detect-auto-continue')?.addEventListener('change', (event) => {
            getSettings().autoGroupAutoContinue = event.target.checked;
            notifySettingsChanged();
        });
        host.querySelector('#weg-detect-back')?.addEventListener('click', () => {
            bulk.controller.abort();
            delete state.bulk;
            renderSubmodalHost();
        });
        host.querySelector('#weg-detect-manage-schemes')?.addEventListener('click', () => {
            const strategy = (bulk || state).strategy;
            openAutoGroupSchemeDraft(state, strategy.startsWith('custom:') ? strategy.slice(7) : '');
        });
        previewSelect?.addEventListener('change', () => {
            scopePicker?.dispose();scopePicker=null;scopeOwner=null;
            bulk.activeBook = previewSelect.value;
            renderSubmodalHost();
        });

        host.querySelectorAll('[data-weg-detect-idx]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const idx = Number(cb.getAttribute('data-weg-detect-idx'));
                if (proposals[idx]) proposals[idx].checked = cb.checked;
                if (previewSelect?.selectedOptions[0]) {
                    previewSelect.selectedOptions[0].textContent = `${bulk.activeBook}（${proposals.filter((p) => p.checked).length}/${proposals.length} 组）`;
                }
                const checkedCount = selectedProposalCount(state);
                if (applyBtn instanceof HTMLButtonElement) {
                    applyBtn.disabled = checkedCount === 0;
                    applyBtn.textContent = `应用所选分组 (${checkedCount})`;
                }
            });
        });

        host.querySelectorAll('[data-weg-detect-mode]').forEach((sel) => {
            sel.addEventListener('change', () => {
                const idx = Number(sel.getAttribute('data-weg-detect-mode'));
                if (proposals[idx]) proposals[idx].mode = sel.value;
            });
        });

        applyBtn?.addEventListener('click', () => {
            if (panel.submodal !== state || !panel.currentBook) return;
            if (bulk) {
                void applyBulkAutoGroups(state);
                return;
            }
            const settings = getSettings();
            const bookCfg = getBookConfigMutable(settings, panel.currentBook);
            const chosen = selectedAutoGroups(proposals, bookCfg.assignments, state.onlyUngrouped);
            if (!chosen.length) {
                refreshAutoGroupPreview(state);
                renderSubmodalHost();
                showToast('info', '所选条目已有分组。');
                return;
            }

            const nextCfg = applyAutoGroupProposals(bookCfg, chosen);
            stageBook(settings, panel.currentBook, nextCfg);
            closeSubmodal();
            renderModalContents();
                showToast('success', `已暂存 ${chosen.length} 个分组。设置中可用「解散全部」将所有世界书的条目恢复为未分组。`);
        });
    }

    return {
        closeFloatingMenu,
        closeSubmodal,
        confirmNativeEntryUse,
        openAutoDetectSubmodal,
        openBatchMoveSubmodal,
        openEntryActionsMenu,
        openFloatingMenu,
        openGroupActionsMenu,
        openGroupFormSubmodal,
        openSettingsSubmodal,
        renderSubmodalHost,
        wireCommonSubmodalClose,
    };
}
