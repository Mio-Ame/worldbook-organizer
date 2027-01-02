import { createSharedThemeObserver } from './core/theme-observer.js';
import { bindPopoverPressToggle } from './panel-window.js';
import { bindForegroundResume } from './native-filter/bar-mount.js';
import { renderManagerBookShell, renderManagerGroupShell, syncManagerLayoutMode } from './panel-manager-flat-shell.js';
import { getManagerRenderRevision, getManagerSelectionRevision } from './core/runtime-handles.js';
import { createListAnchor } from './worldbook-picker-list.js';
/** Manager list, inline previews, selection and floating toolbar layout. */
import { createOutsideClickGuard } from './interaction-primitives.js';
import { ACTIVE_GLOBALS_LABEL, groupLabel } from './worldbook-labels.js';
import { syncChevronIcon } from './group-chevron-icon.js';
import { isLowMemMobile } from './core/env.js';
import { getBookRowShortcutMeta, isBookRowShortcutAction, MANAGER_BOOK_SHORTCUTS } from './core/settings.js';
import { _callbacks, _previewCache, applyThemeClass, esc, MANAGER_OVERLAY_ID, openConfirmDialog } from './panel-window.js';
import {
    getActiveGlobalWorldSet,
    getCharactersInMemory,
    getCurrentCharacterAvatar,
    getCurrentEditorWorldName,
} from './host.js';
import { syncManagerComboStripUi } from './core/runtime-handles.js';
import {
    computeScanPromptState,
    getEffectiveHiddenGroupIds,
    getVisibleSectionMoveBounds,
    matchesSearch,
    SPECIAL_GROUPS,
} from './core.js';
import { mountEntryAccordion } from './entry-accordion.js';
import { recordFoldTraceBranch } from './core/diag-proxy.js';
import { closePanelsThenOpenNative } from './core/native-host-actions.js';
import { syncManagerSearchBarUi } from './panel-search-view.js';
import { getEntryGroupingApi } from './entry-groups/loader.js';
import { syncManagerHeaderToolPlacement } from './manager-header-tools.js';

export function managerPillSections(settings, classification) {
    const sections = classification.orderedSections.filter((sec) => {
        if (sec.kind === 'ungrouped') return classification.customGroups.length > 0 && sec.books.length > 0;
        return sec.kind !== 'character' || settings.showCharBooks;
    });
    if (settings.activeFilterGroupId === SPECIAL_GROUPS.UNGROUPED && !sections.some(sec => sec.kind === 'ungrouped')) {
        settings.activeFilterGroupId = SPECIAL_GROUPS.DEFAULT;
    }
    return sections;
}

export function createManagerList(panel, {
    ACTIVE_GLOBAL_SECTION_ID,
    CURRENT_CHAR_BOOK_SECTION_ID,
    _activePreviewControllers,
    _batchSelected,
    _batchSelectedEmptyGroups = new Set(),
    _managerRowQueue,
    _renderedGroupBooksMap,
    closeManagerModal,
    getManagerScrollHost,
    syncEmbeddedPanelIndicators,
}) {
    let batchSelectionSyncGen = 0;
    let batchSelectionSyncFrame = 0;
    const groupRows = new Map();
    const searchCollapsed = new Set();
    const minimizedGroups = new Map();
    let foldSignature;
    function foldKey(settings) {
        return JSON.stringify([settings.charGroupCollapsed, settings.currentCharGroupCollapsed,
            settings.activeGlobalGroupCollapsed, settings.ungroupedCollapsed, settings.pinnedGroupCollapsed,
            settings.groups.map(g => [g.id, Boolean(g.collapsed)])]);
    }
    function clearGroupRows() {
        groupRows.clear();
        searchCollapsed.clear();
        minimizedGroups.clear();
        foldSignature = undefined;
        cachedEmbeddedMatches = null;
    }
    const _renderedEmptyCustomGroupIds = new Set();

    function cancelBatchSelectionDomSync() {
        batchSelectionSyncGen += 1;
        if (batchSelectionSyncFrame) {
            globalThis.cancelAnimationFrame?.(batchSelectionSyncFrame);
            batchSelectionSyncFrame = 0;
        }
    }

    /** 条目分组是否真的可用：模块没加载（功能关着）就一律 false，按钮不出现。 */
    function isEntryGroupingAvailable() {
        return Boolean(getEntryGroupingApi()?.lifecycle?.isEntryGroupingAvailable?.());
    }

    function syncPreviewEntryGrouping() {
        const available = isEntryGroupingAvailable();
        for (const [bookName, controller] of _activePreviewControllers) {
            controller.setEntryGroupingAction?.(available ? () => openEntryGroupsForBook(bookName) : null);
        }
        if (!available) document.querySelector('.wbo-book-more-popover [data-more-act="entry-groups"]')?.remove();
        const settings = _callbacks?.getState?.()?.settings;
        const shortcuts = settings?.managerBookShortcuts?.length ? settings.managerBookShortcuts : [settings?.managerBookShortcut];
        const showShortcut = available && shortcuts.includes('entry-groups');
        const list = document.getElementById('wbo-mgr-groups-list');
        // Availability can change after the unchanged manager revision has rendered.
        // Patch just this button; don't rebuild list DOM or disturb a dirty preview.
        for (const actions of list?.querySelectorAll('.wbo-book-actions') || []) {
            const existing = actions.querySelector('[data-book-shortcut="entry-groups"]');
            if (!showShortcut) { existing?.remove(); continue; }
            if (existing) continue;
            const { label, icon } = MANAGER_BOOK_SHORTCUTS['entry-groups'];
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'wbo-icon-btn wbo-book-shortcut';
            button.dataset.action = 'book-shortcut';
            button.dataset.bookShortcut = 'entry-groups';
            button.title = label;
            button.setAttribute('aria-label', label);
            button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
            const index = shortcuts.indexOf('entry-groups');
            const next = [...actions.querySelectorAll('[data-book-shortcut]')].find(item => shortcuts.indexOf(item.dataset.bookShortcut) > index);
            actions.insertBefore(button, next || actions.querySelector('[data-action="delete-single-book"]'));
        }
    }

    let _dirtyPreviewConfirmPromise = null;

    const MAX_PREVIEW_CACHE_BOOKS = 8;

    const MAX_PREVIEW_CACHE_BOOKS_MOBILE = 3;

    function hasAnyDirtyPreviewEditor() {
        for (const ctrl of _activePreviewControllers.values()) {
            if (ctrl?.hasDirtyEditors?.()) return true;
        }
        return false;
    }

    function confirmDiscardDirtyPreviewEditors(actionLabel = '继续操作') {
        if (!hasAnyDirtyPreviewEditor()) return Promise.resolve(true);
        if (_dirtyPreviewConfirmPromise) return _dirtyPreviewConfirmPromise;
        _dirtyPreviewConfirmPromise = openConfirmDialog({
            title: '有未保存的修改',
            message: `展开的世界书预览中有未保存的条目修改，确定放弃修改并${actionLabel}吗？`,
            confirmText: `放弃并${actionLabel}`,
            cancelText: '继续编辑',
            danger: true,
        }).finally(() => {
            _dirtyPreviewConfirmPromise = null;
        });
        return _dirtyPreviewConfirmPromise;
    }

    function destroyAllPreviewControllers() {
        for (const ctrl of _activePreviewControllers.values()) {
            try { ctrl?.destroy?.(); } catch { /* ignore */ }
        }
        _activePreviewControllers.clear();
    }

    function getPreviewCacheLimit() {
        const w = globalThis.innerWidth || (typeof document !== 'undefined' ? document.documentElement?.clientWidth : 0) || 1200;
        return (isLowMemMobile() || w <= 680) ? MAX_PREVIEW_CACHE_BOOKS_MOBILE : MAX_PREVIEW_CACHE_BOOKS;
    }

    function setPreviewCache(bookName, data) {
        if (!bookName) return;
        if (_previewCache.has(bookName)) _previewCache.delete(bookName);
        _previewCache.set(bookName, data);
        const limit = getPreviewCacheLimit();
        while (_previewCache.size > limit) {
            const oldest = _previewCache.keys().next().value;
            if (oldest === undefined) break;
            _previewCache.delete(oldest);
        }
    }

    /**
     * Invalidate cached entry preview(s) (e.g. after `weg:entries-toggled`) and
     * refresh any currently expanded inline preview for that book.
     * @param {string | null} [worldName=null]
     */
    function invalidatePreviewCache(worldName = null) {
        const clean = typeof worldName === 'string' ? worldName.trim() : '';
        if (clean) {
            _previewCache.delete(clean);
        } else {
            _previewCache.clear();
        }
        if (typeof document === 'undefined' || !clean) return;
        const activeCtrl = _activePreviewControllers.get(clean);
        if (activeCtrl && typeof activeCtrl.refresh === 'function') {
            void activeCtrl.refresh();
        }
    }

    function openEntryGroupsForBook(worldName) {
        try {
            if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
                window.dispatchEvent(new CustomEvent('weg:open-panel', { detail: { worldName } }));
                return true;
            }
        } catch {
            // Ignore
        }
        return false;
    }

    // ==================== Standalone Group Manager Modal ====================

    /**
     * Render one worldbook row inside the Group Manager modal:
     * - Character worldbooks have NO global activation toggle (prevents accidental global enabling!)
     * - Non-character worldbooks use an explicit right-side `全局 / 已全局` button instead of a misclick-prone left checkbox
     */
    function renderBookRowHtml(book, activeGlobals, currentEditor, embeddedMatchSet = null, shortcutAction = '') {
        const isActive = activeGlobals.has(book.realName);
        const isEditing = currentEditor === book.realName;
        const isExtraChar = book.isInCharGroup && book.charOwners?.every((o) => o.source === 'extra');

        const extraTag = isExtraChar ? '<span class="wbo-tag">附加</span>' : '';
        const localSameNameTag = embeddedMatchSet?.has(book.realName)
            ? '<span class="wbo-tag is-warn" title="本地同名文件，未绑定到当前角色卡，多为旧版残留">本地同名</span>'
            : '';
        const ownerHint = book.isCharBound && !book.isInCharGroup
            ? `<span class="wbo-tag" title="绑定角色：${esc(book.charOwners.map((o) => o.charName).join('、'))}">${esc(book.charOwners[0]?.charName || '')}</span>`
            : '';
        const personaHint = book.personaOwners?.length
            ? `<span class="wbo-tag" title="绑定人设：${esc(book.personaOwners.join('、'))}">人设</span>`
            : '';
        const subHtml = book.subtitle
            ? `<span class="wbo-book-sub" title="${esc(book.realName)}">${esc(book.subtitle)}</span>`
            : '';
        const editingBadgeHtml = isEditing
            ? '<span class="wbo-s2-badge is-editing" data-wbo-ui="1">当前编辑</span>'
            : '';
        const noteHtml = book.note
            ? `<div class="wbo-book-note">${esc(book.note)}</div>`
            : '';

        // Never offer global-enable button on character-group books
        const globalBtnHtml = book.isInCharGroup
            ? ''
            : `
            <button type="button"
                class="wbo-global-pill${isActive ? ' is-on' : ''}"
                data-action="toggle-global"
                title="${isActive ? '点击取消全局激活' : '点击设为全局激活'}">
                ${isActive ? '<i class="fa-solid fa-check"></i><span>已全局</span>' : '<span>全局</span>'}
            </button>
        `;

        const batchChecked = _batchSelected.has(book.realName);
        const shortcutList = Array.isArray(shortcutAction)
            ? shortcutAction.filter((id) => isBookRowShortcutAction(id)).slice(0, 3)
            : (shortcutAction && isBookRowShortcutAction(shortcutAction) ? [shortcutAction] : []);
        const globalShortcut = shortcutList.includes('toggle-global');
        const shortcutHtml = shortcutList.map((act) => {
            const meta = getBookRowShortcutMeta(act);
            if (!meta) return '';
            const isGlob = act === 'toggle-global';
            const isDanger = Boolean(meta.danger);
            if ((isGlob && book.isInCharGroup) || (act === 'entry-groups' && !isEntryGroupingAvailable())) return '';
            const lbl = isGlob ? (isActive ? '取消全局激活' : '设为全局激活') : meta.label;
            const pressed = isGlob ? ` aria-pressed="${isActive}"` : '';
            const cls = isGlob
                ? `wbo-global-pill${isActive ? ' is-on' : ''}`
                : `wbo-icon-btn${isDanger ? ' wbo-icon-danger' : ''}`;
            const iconStyle = act === 'delete-single-book' ? 'fa-regular' : 'fa-solid';
            const content = isGlob ? (isActive ? '已全局' : '全局') : `<i class="${iconStyle} ${meta.icon}" aria-hidden="true"></i>`;
            return `<button type="button" class="${cls} wbo-book-shortcut" data-action="book-shortcut" data-book-shortcut="${act}" title="${esc(lbl)}" aria-label="${esc(lbl)}"${pressed}>${content}</button>`;
        }).join('');

        return renderManagerBookShell({ book: esc(book.realName),
            rowClasses: `${isActive && !book.isInCharGroup ? ' is-active' : ''}${isEditing ? ' is-editing' : ''}${panel.batchMode && batchChecked ? ' is-batch-selected' : ''}`,
            content: `
                <span class="wbo-drag-handle" title="拖动调序或移动已勾选项"><i class="fa-solid fa-grip-vertical"></i></span>
                <div role="button" tabindex="0" class="wbo-book-main" data-action="toggle-book-preview" title="点击展开条目列表，多选时勾选或取消勾选">
                    <i class="fa-solid fa-chevron-right wbo-book-chev"></i>
                    ${!noteHtml && !subHtml && !editingBadgeHtml && !localSameNameTag && !extraTag && !ownerHint && !personaHint
                        ? `<span class="wbo-book-text-col wbo-book-title-line" style="flex-direction:row"><span class="wbo-book-title">${esc(book.primaryTitle)}</span></span>`
                        : `<span class="wbo-book-text-col">
                            <span class="wbo-book-title-line">
                                <span class="wbo-book-title">${esc(book.primaryTitle)}</span>
                                ${subHtml}${editingBadgeHtml}${localSameNameTag}${extraTag}${ownerHint}${personaHint}
                            </span>${noteHtml}
                        </span>`}
                </div>
                <div class="wbo-book-actions">
                    ${globalShortcut && shortcutHtml ? '' : globalBtnHtml}
                    ${shortcutHtml}
                    <button type="button" class="wbo-icon-btn wbo-book-more-btn" data-action="book-more-menu" title="更多操作" aria-label="更多操作" aria-expanded="false">
                        <i class="fa-solid fa-ellipsis" aria-hidden="true"></i>
                    </button>
                    <button type="button"
                        class="wbo-icon-btn wbo-star-btn${book.isPinned ? ' is-pinned' : ''}"
                        data-action="toggle-pin-book"
                        title="${book.isPinned ? '取消收藏' : '收藏此世界书'}"
                        aria-pressed="${book.isPinned ? 'true' : 'false'}">
                        <i class="${book.isPinned ? 'fa-solid' : 'fa-regular'} fa-star"></i>
                    </button>
                </div>` });
    }

    /**
     * Toggle inline on-demand entry accordion directly below a worldbook row inside the Group Manager modal.
     * @param {HTMLElement} itemEl
     * @param {string} bookName
     */
    async function toggleInlineBookPreview(itemEl, bookName) {
        let previewEl = itemEl.querySelector('.wbo-book-preview');
        const rowEl = itemEl.querySelector('.wbo-book-row');
        const readPreviewState = () => ({
            expanded: previewEl instanceof HTMLElement ? !previewEl.hidden : false,
            collapsed: previewEl instanceof HTMLElement ? previewEl.hidden : true,
            bodyMounted: Boolean(previewEl?.childElementCount),
            connected: Boolean(previewEl?.isConnected),
        });
        if (!itemEl.isConnected) return;
        const willOpen = !(previewEl instanceof HTMLElement) || previewEl.hidden;
        if (!willOpen) {
            const existingCtrl = _activePreviewControllers.get(bookName);
            const hasDirty = Boolean(existingCtrl?.hasDirtyEditors?.());
            if (hasDirty && !(await openConfirmDialog({
                title: '有未保存的修改',
                message: '该世界书内有未保存的条目修改，确定放弃修改并收起吗？',
                confirmText: '放弃并收起',
                cancelText: '继续编辑',
                danger: true,
            }))) {
                recordFoldTraceBranch('manager', { kind: 'accordion', branch: 'short-circuit:dirty-cancel', slotConnected: previewEl.isConnected, dirtyConfirm: 'cancelled', targetEl: itemEl, readDomState: readPreviewState });
                return;
            }
            existingCtrl?.destroy?.();
            _activePreviewControllers.delete(bookName);
            previewEl.remove();
            rowEl?.classList.remove('is-preview-open');
            recordFoldTraceBranch('manager', { kind: 'accordion', branch: 'applied', slotConnected: previewEl.isConnected, dirtyConfirm: hasDirty ? 'confirmed' : 'none', targetEl: itemEl, readDomState: readPreviewState });
            if (_activePreviewControllers.size === 0 && panel.hasPendingDeferredListRender) {
                panel.hasPendingDeferredListRender = false;
                renderManagerGroupsListOnly();
            }
            return;
        }

        const staleCtrl = _activePreviewControllers.get(bookName);
        if (staleCtrl) {
            staleCtrl.destroy?.();
            _activePreviewControllers.delete(bookName);
        }

        if (!previewEl) {
            previewEl = (itemEl.ownerDocument || document).createElement('div');
            previewEl.className = 'wbo-book-preview';
            itemEl.appendChild(previewEl);
        }
        previewEl.hidden = false;
        rowEl?.classList.add('is-preview-open');
        recordFoldTraceBranch('manager', { kind: 'accordion', branch: 'applied', slotConnected: previewEl.isConnected, dirtyConfirm: 'none', targetEl: itemEl, readDomState: readPreviewState });

        const ctrl = mountEntryAccordion(previewEl, {
            worldName: bookName,
            pageSize: 60,
            showToolbar: true,
            onOpenEntryGroups: isEntryGroupingAvailable() ? () => openEntryGroupsForBook(bookName) : null,
            getMonoFont: () => Boolean(_callbacks?.getState?.()?.settings?.entryEditorMonoFont),
            onToggleMonoFont: (nextMono) => {
                const curSettings = _callbacks?.getState?.()?.settings;
                if (!curSettings) return;
                curSettings.entryEditorMonoFont = Boolean(nextMono);
                void _callbacks.onMutation({ save: true, uiOnly: true });
            },
            getTallMode: () => Boolean(_callbacks?.getState?.()?.settings?.entryEditorTall),
            onToggleTallMode: (nextTall) => {
                const curSettings = _callbacks?.getState?.()?.settings;
                if (!curSettings) return;
                curSettings.entryEditorTall = Boolean(nextTall);
                void _callbacks.onMutation({ save: true, uiOnly: true });
            },
            getSyncOrder: () => Boolean(_callbacks?.getState?.()?.settings?.syncEntryOrderOnDrag),
            onEntryMutated: ({ worldName: mutatedWorld }) => {
                _previewCache.delete(mutatedWorld);
            },
            onOpenNative: (uid) => {
                if (hasAnyDirtyPreviewEditor()) {
                    void confirmDiscardDirtyPreviewEditors('打开原生编辑器').then((ok) => {
                        if (!ok) return;
                        closePanelsThenOpenNative(bookName, { focusUid: uid || null, closeManagerModalFn: closeManagerModal });
                    });
                    return;
                }
                closePanelsThenOpenNative(bookName, { focusUid: uid || null, closeManagerModalFn: closeManagerModal });
            },
        });
        const { destroy, refresh, setEntryGroupingAction } = ctrl;
        const bind = () => getEntryGroupingApi()?.lifecycle?.bindPreviewGroups?.(previewEl, bookName);
        let grouping = isEntryGroupingAvailable() ? bind() : null;
        ctrl.setEntryGroupingAction = action => {
            setEntryGroupingAction(action);
            if (!action) { grouping?.dispose(); grouping = null; }
            else grouping ??= bind();
        };
        ctrl.refresh = () => Promise.all([refresh(), grouping?.refresh()]);
        ctrl.destroy = () => { grouping?.dispose(); destroy(); };
        _activePreviewControllers.set(bookName, ctrl);
    }

    /**
     * Short display label for the inline character-worldbook title mode pill.
     * @param {string} mode
     * @returns {string}
     */
    function getCharTitleModeShortLabel(mode) {
        if (mode === 'char_only') return '仅角色名';
        if (mode === 'original') return '原标题';
        return '角色+原名';
    }

    /**
     * Render one collapsible group section with sticky header and drag-reorder support.
     */
    function renderGroupSectionHtml({
        id,
        name,
        color,
        collapsed,
        isCustom,
        isSingleView = false,
        hideOrderActions = false,
        charBookTitleMode = 'char_with_sub',
        hiddenInGlobal = false,
        hiddenInEditor = false,
        canMoveUp,
        canMoveDown,
        books,
        totalBookCount = books.length,
        activeGlobals,
        currentEditor,
        embeddedMatchSet = null,
        shortcutAction = '',
        deferRows = false, keepRows = 0,
    }) {
        const activeCount = books.filter((b) => activeGlobals.has(b.realName)).length;
        const countLabel = activeCount > 0 ? `${activeCount}/${books.length}` : `${books.length}`;
        const charTitlePill = id === SPECIAL_GROUPS.CHARACTER
            ? `
            <button type="button" class="wbo-char-mode-pill" data-action="cycle-char-title-mode" title="切换角色书标题显示：角色+原名 / 仅角色名 / 原标题">
                <i class="fa-solid fa-font"></i>
                <span>${esc(getCharTitleModeShortLabel(charBookTitleMode))}</span>
            </button>
        `
            : '';
        const visHiddenAny = hiddenInGlobal || hiddenInEditor;
        const visLabel = hiddenInGlobal && hiddenInEditor
            ? '双隐'
            : hiddenInGlobal
                ? '全局隐'
                : hiddenInEditor
                    ? '编辑隐'
                    : '';
        const visTitle = hiddenInGlobal && hiddenInEditor
            ? '已在全局框和编辑框默认隐藏，点击修改'
            : hiddenInGlobal
                ? '已在全局激活框默认隐藏，点击修改'
                : hiddenInEditor
                    ? '已在编辑下拉框默认隐藏，点击修改'
                    : '设置该分组在全局框 / 编辑框中的默认显隐';
        const visActionBtn = id === SPECIAL_GROUPS.PINNED || id === ACTIVE_GLOBAL_SECTION_ID || id === CURRENT_CHAR_BOOK_SECTION_ID
            ? ''
            : visHiddenAny
                ? `
                <button type="button" class="wbo-group-vis-pill" data-action="open-group-visibility" data-group-id="${esc(id)}" data-group-name="${esc(name)}" title="${esc(visTitle)}">
                    <i class="fa-solid fa-eye-slash"></i>
                    <span>${esc(visLabel)}</span>
                </button>
            `
                : `
                <button type="button" class="wbo-icon-btn wbo-group-vis-btn" data-action="open-group-visibility" data-group-id="${esc(id)}" data-group-name="${esc(name)}" title="${esc(visTitle)}">
                    <i class="fa-solid fa-eye"></i>
                </button>
            `;
        const disableReorder = isSingleView || hideOrderActions;
        const orderActions = disableReorder
            ? ''
            : `
            <button type="button" class="wbo-icon-btn" data-action="move-section-up" data-group-id="${esc(id)}" ${canMoveUp ? '' : 'disabled'} title="上移">
                <i class="fa-solid fa-arrow-up"></i>
            </button>
            <button type="button" class="wbo-icon-btn" data-action="move-section-down" data-group-id="${esc(id)}" ${canMoveDown ? '' : 'disabled'} title="下移">
                <i class="fa-solid fa-arrow-down"></i>
            </button>
        `;
        const customActions = isCustom
            ? `
            <button type="button" class="wbo-icon-btn" data-action="rename-group" data-group-id="${esc(id)}" title="编辑分组与世界书">
                <i class="fa-solid fa-pen"></i>
            </button>
            <button type="button" class="wbo-icon-btn" data-action="delete-group" data-group-id="${esc(id)}" title="删除分组">
                <i class="fa-solid fa-trash-can"></i>
            </button>
        `
            : '';

        groupRows.set(id, { books, embeddedMatchSet });
        const visibleBooks = collapsed ? [] : _managerRowQueue.partition(
            id, books, embeddedMatchSet, deferRows, keepRows);
        const pendingRows = _managerRowQueue.has(id);
        const rowsHtml = collapsed ? '' : books.length > 0
            ? `<div class="wbo-group-body${pendingRows ? ' wbo-group-body-deferred' : ''}"${pendingRows ? ` data-wbo-defer-group="${esc(id)}"` : ''}>${visibleBooks.map((book) => renderBookRowHtml(book, activeGlobals, currentEditor, embeddedMatchSet, shortcutAction)).join('')}</div>`
            : '<div class="wbo-group-body wbo-empty-hint">暂无世界书，可直接拖动世界书到此处</div>';

        const isEmptyCustomGroup = Boolean(isCustom && totalBookCount === 0);
        if (isEmptyCustomGroup) _renderedEmptyCustomGroupIds.add(id);
        const groupSelectedCount = panel.batchMode
            ? books.reduce((acc, b) => acc + (_batchSelected.has(b.realName) ? 1 : 0), 0)
            : 0;
        const groupAllSelected = isEmptyCustomGroup
            ? _batchSelectedEmptyGroups.has(id)
            : (books.length > 0 && groupSelectedCount === books.length);
        const groupPartialSelected = !isEmptyCustomGroup && groupSelectedCount > 0 && groupSelectedCount < books.length;
        const groupCheckDisabled = !isEmptyCustomGroup && books.length === 0;
        const groupCheckTitle = isEmptyCustomGroup
            ? '勾选或取消勾选此空分组（可批量解散）'
            : (groupCheckDisabled ? '当前分组暂无世界书' : '全选或取消全选本组世界书');
        const batchGroupCheckHtml = `<input type="checkbox" class="wbo-batch-check wbo-batch-group-check"${panel.batchMode ? '' : ' hidden'} data-action="toggle-batch-group" data-group-id="${esc(id)}"${isEmptyCustomGroup ? ' data-empty-custom-group="1"' : ''} title="${esc(groupCheckTitle)}"${groupCheckDisabled ? ' disabled' : ''}${groupAllSelected ? ' checked' : ''}${groupPartialSelected ? ' data-batch-indeterminate="1"' : ''}>`;

        const showTitleDot = id !== SPECIAL_GROUPS.PINNED && !String(name || '').trim().startsWith('★');
        const titleDotHtml = showTitleDot ? '<span class="wbo-group-title-dot" aria-hidden="true"></span>' : '';
        const titleNode = isSingleView
            ? `
            ${batchGroupCheckHtml}
            <div class="wbo-group-toggle is-static">
                ${titleDotHtml}
                <span class="wbo-group-name">${esc(name)}</span>
                <span class="wbo-group-count">${esc(countLabel)}</span>
            </div>
        `
            : `
            ${disableReorder ? '' : '<span class="wbo-group-drag-handle" title="拖动调整分组顺序"><i class="fa-solid fa-grip-vertical"></i></span>'}
            ${batchGroupCheckHtml}
            <button type="button" class="wbo-group-toggle" data-action="toggle-group-collapse" data-group-id="${esc(id)}" aria-expanded="${!collapsed}">
                <i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i>
                ${titleDotHtml}
                <span class="wbo-group-name">${esc(name)}</span>
                <span class="wbo-group-count">${esc(countLabel)}</span>
            </button>
        `;

        _renderedGroupBooksMap.set(id, books.map((b) => b.realName));
        return renderManagerGroupShell({ id: esc(id), color: esc(color), count: books.length,
            collapsed, disableReorder, title: titleNode, rows: rowsHtml,
            actions: `${charTitlePill}${visActionBtn}${orderActions}${customActions}` });
    }

    function bindFloatingManagerTools(modal) {
        const toggle = modal.querySelector('#wbo-mgr-floating-tools-btn');
        const flyout = modal.querySelector('#wbo-mgr-floating-tools');
        const scrollHost = modal.querySelector('.wbo-mgr-window-scroll');
        const tools = ['.wbo-mgr-header-tools', '.wbo-mgr-subbar'].map((selector) => modal.querySelector(selector));
        const overlay = modal.parentElement;
        const title = modal.querySelector('.wbo-modal-header-top');
        let locations = [];
        let frame = 0;
        let observing = false;
        let disposed = false;

        const close = () => {
            if (flyout.hidden) return;
            modal._wboManagerHeaderMenuController?.close();
            const top = scrollHost.scrollTop;
            for (const [placeholder, controls] of locations) placeholder.replaceWith(controls);
            locations = [];
            flyout.hidden = true;
            toggle.setAttribute('aria-expanded', 'false');
            scrollHost.scrollTop = top;
        };

        // While portalled, measure the original slots rather than the visible flyout.
        const isAvailable = (controls, sharedBounds, sharedTitleRect) => {
            const slot = locations.find(([, el]) => el === controls)?.[0] || controls;
            const rect = slot.getBoundingClientRect();
            const viewport = window.visualViewport;
            const bounds = sharedBounds || modal.getBoundingClientRect();
            let left = Math.max(bounds.left, viewport?.offsetLeft || 0);
            let top = Math.max(bounds.top, viewport?.offsetTop || 0);
            let right = Math.min(bounds.right, (viewport?.offsetLeft || 0) + (viewport?.width || window.innerWidth));
            let bottom = Math.min(bounds.bottom, (viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight));
            const fixed = getComputedStyle(slot).position === 'fixed';
            for (let parent = slot.parentElement; parent && parent !== modal; parent = parent.parentElement) {
                const style = getComputedStyle(parent);
                if (fixed || style.display === 'contents') continue;
                const clip = parent.getBoundingClientRect();
                if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
                    left = Math.max(left, clip.left + parent.clientLeft);
                    right = Math.min(right, clip.left + parent.clientLeft + parent.clientWidth);
                }
                if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
                    top = Math.max(top, clip.top + parent.clientTop);
                    bottom = Math.min(bottom, clip.top + parent.clientTop + parent.clientHeight);
                }
            }
            const titleRect = sharedTitleRect !== undefined ? sharedTitleRect : title?.getBoundingClientRect();
            if (titleRect && titleRect.right > rect.left && titleRect.left < rect.right) {
                top = Math.max(top, Math.min(titleRect.bottom, bottom));
            }
            return rect.width > 0 && rect.height > 0 && rect.left >= left - 1 && rect.right <= right + 1
                && rect.top >= top - 1 && rect.bottom <= bottom + 1;
        };

        // WHY: Only collapse top tools into the toolbox by default on truly cramped windows:
        // - touch/mobile windows: normal portrait phones stay expanded at top (scroll triggers toolbox);
        //   only very narrow (<= 320px) or short (<= 460px) resized windows auto-collapse.
        // - desktop windows: only narrow (<= 420px) or short (<= 460px) windows auto-collapse.
        const isCompactWindow = (rect) => {
            if (!rect || rect.width <= 0 || rect.height <= 0) return false;
            const maxWidth = modal.matches('.wbo-touch-window') ? 320 : 420;
            return rect.width <= maxWidth || rect.height <= 460;
        };

        const sync = () => {
            if (frame && typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(frame);
            frame = 0;
            if (!observing || disposed || foreground.paused) return;
            const modalBounds = modal.getBoundingClientRect();
            const compact = isCompactWindow(modalBounds);
            if (modal.classList.contains('is-compact-tools') !== compact) {
                modal.classList.toggle('is-compact-tools', compact);
            }
            const isTouch = !compact && modal.matches('.wbo-touch-window');
            const sharedTitleRect = isTouch ? title?.getBoundingClientRect() : null;
            const needed = compact
                || (isTouch && tools.some((controls) => !isAvailable(controls, modalBounds, sharedTitleRect)));
            if (!needed) close();
            toggle.hidden = !needed;
        };
        const schedule = () => {
            if (!observing || frame || disposed) return;
            if (typeof globalThis.requestAnimationFrame === 'function') {
                frame = globalThis.requestAnimationFrame(sync);
            } else {
                sync();
            }
        };
        const resizeObserver = typeof globalThis.ResizeObserver === 'function'
            ? new globalThis.ResizeObserver(schedule) : null;
        const scrollOptions = { passive: true, capture: true };
        const refresh = () => {
            const active = !disposed && !foreground.paused && modal.isConnected && !overlay.hidden
                && overlay.style.display !== 'none' && modal.getClientRects().length > 0;
            if (active !== observing) {
                observing = active;
                if (active) {
                    scrollHost.addEventListener('scroll', schedule, scrollOptions);
                    window.addEventListener('resize', schedule);
                    window.addEventListener('scroll', schedule, { passive: true });
                    window.visualViewport?.addEventListener('resize', schedule);
                    window.visualViewport?.addEventListener('scroll', schedule, { passive: true });
                    for (const el of [modal, scrollHost, ...tools]) resizeObserver?.observe(el);
                } else {
                    scrollHost.removeEventListener('scroll', schedule, scrollOptions);
                    window.removeEventListener('resize', schedule);
                    window.removeEventListener('scroll', schedule);
                    window.visualViewport?.removeEventListener('resize', schedule);
                    window.visualViewport?.removeEventListener('scroll', schedule);
                    resizeObserver?.disconnect();
                    if (frame && typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(frame);
                    frame = 0;
                    close();
                }
            }
            if (active) schedule();
            else {
                // WHY: Never mutate modal classes while document.hidden is true; doing so during iOS
                // app suspension re-triggers lifecycleObserver and contributes to resume white-screen.
                if (!foreground.paused && modal.classList.contains('is-compact-tools')) modal.classList.remove('is-compact-tools');
                if (!toggle.hidden) toggle.hidden = true;
            }
        };

        const onToggle = () => {
            if (!flyout.hidden) {
                close();
                return;
            }
            refresh();
            if (!observing) return;
            sync();
            if (toggle.hidden) return;
            const top = scrollHost.scrollTop;
            const compact = modal.classList.contains('is-compact-tools');
            locations = tools.map((controls) => {
                const placeholder = document.createElement('div');
                placeholder.style.height = compact ? '0px' : `${controls.getBoundingClientRect().height}px`;
                placeholder.style.flexShrink = '0';
                placeholder.setAttribute('aria-hidden', 'true');
                return [placeholder, controls];
            });
            for (const [placeholder, controls] of locations) {
                controls.replaceWith(placeholder);
                flyout.append(controls);
            }
            flyout.scrollTop = 0;
            flyout.hidden = false;
            toggle.setAttribute('aria-expanded', 'true');
            scrollHost.scrollTop = top;
        };

        const outsideClickGuard = createOutsideClickGuard();
        const onPointerDown = (event) => {
            if (flyout.hidden) return;
            const target = event.target instanceof Element ? event.target : null;
            if (!target || flyout.contains(target) || toggle.contains(target)) return;
            // R21-11: Treat portalled toolbox submenus as belonging to the open flyout so clicking a menu
            // item never closes the flyout on pointerdown and leaks click to underlying rows.
            if (target.closest('#wbo-mgr-tools-menu, .wbo-mgr-tools-menu.is-floating-portal')) return;
            // WHY: Allow users to grab a book row / drag handle and drag it straight into a group pill
            // inside the open toolbox flyout instead of closing the toolbox on pointerdown.
            if (target.closest('.wbo-drag-handle, .wbo-book-row[data-book]')) return;
            close();
            if (event.pointerType === 'touch' || event.pointerType === 'pen') {
                outsideClickGuard.arm(event);
            }
        };
        const onKeyDown = (event) => {
            if (event.key === 'Escape' && !event.isComposing && !panel.isComposing && !flyout.hidden) {
                event.stopPropagation();
                outsideClickGuard.clear();
                close();
            }
        };
        const disposePressToggle = bindPopoverPressToggle(toggle, () => !flyout.hidden, close);
        toggle.addEventListener('click', onToggle);
        modal.addEventListener('pointerdown', onPointerDown);
        modal.addEventListener('keydown', onKeyDown);
        // Only these two roots are watched for lifecycle changes, never list rows.
        const lifecycleObserver = typeof globalThis.MutationObserver === 'function'
            ? createSharedThemeObserver(refresh) : null;
        for (const el of [overlay, modal]) {
            lifecycleObserver?.observe(el, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
        }
        const foreground = bindForegroundResume(refresh, refresh);
        close.dispose = () => {
            disposed = true;
            outsideClickGuard.clear();
            foreground.dispose();
            refresh();
            lifecycleObserver?.disconnect();
            disposePressToggle();
            toggle.removeEventListener('click', onToggle);
            modal.removeEventListener('pointerdown', onPointerDown);
            modal.removeEventListener('keydown', onKeyDown);
        };
        toggle.hidden = true;
        // 首次 `refresh()` 会读 `modal.getClientRects()`（强制布局）。打开路径上已经有一次必要的测量，
        // 这一次只是决定"浮动工具按钮要不要显示"，完全可以等到下一帧（AGENTS §20 / §23.5）。
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(refresh);
        else refresh();
        return close;
    }

    /**
     * Read the list of book realNames belonging to a rendered `.wbo-group` element (works even when collapsed!).
     * @param {Element} groupEl
     * @returns {string[]}
     */
    function getRenderedGroupBookNames(groupEl) {
        const gid = groupEl?.getAttribute?.('data-group-id');
        if (!gid) return [];
        return _renderedGroupBooksMap.get(gid) || [];
    }

    function isRenderedEmptyCustomGroup(gid) {
        return Boolean(gid && _renderedEmptyCustomGroupIds.has(gid));
    }

    function pruneBatchSelectionToVisible() {
        const visible = new Set();
        for (const names of _renderedGroupBooksMap.values()) {
            for (const name of names || []) visible.add(name);
        }
        let removed = 0;
        for (const name of [..._batchSelected]) {
            if (!visible.has(name)) {
                _batchSelected.delete(name);
                removed += 1;
            }
        }
        for (const gid of [..._batchSelectedEmptyGroups]) {
            if (!_renderedEmptyCustomGroupIds.has(gid)) {
                _batchSelectedEmptyGroups.delete(gid);
                removed += 1;
            }
        }
        return removed;
    }

    function getVisibleBatchSelectedNames() {
        if (pruneBatchSelectionToVisible() > 0) syncBatchBarUi();
        return [..._batchSelected];
    }

    function getVisibleBatchSelectedEmptyGroupIds() {
        if (pruneBatchSelectionToVisible() > 0) syncBatchBarUi();
        return [..._batchSelectedEmptyGroups];
    }

    /**
     * Sync batch selection toolbar state & per-group checkboxes inside the Group Manager modal
     * without rebuilding the list.
     */
    function syncBatchBarUi() {
        const overlay = document.getElementById(MANAGER_OVERLAY_ID);
        if (!overlay) return;
        const batchBtn = overlay.querySelector('#wbo-mgr-batch-btn');
        const batchBar = overlay.querySelector('#wbo-batch-bar');
        const countEl = overlay.querySelector('#wbo-batch-count');
        const toggleAllBtn = overlay.querySelector('#wbo-batch-toggle-all');
        const moveBtn = overlay.querySelector('#wbo-batch-move-btn');
        const stitchPairBtn = overlay.querySelector('#wbo-batch-stitch-pair-btn');
        const comparePairBtn = overlay.querySelector('#wbo-batch-compare-pair-btn');
        const ungroupBtn = overlay.querySelector('#wbo-batch-ungroup-btn');
        const exportBtn = overlay.querySelector('#wbo-batch-export-btn');
        const delBtn = overlay.querySelector('#wbo-batch-del-btn');
        const list = overlay.querySelector('#wbo-mgr-groups-list');
        if (list && list.classList.contains('is-batch-mode') !== panel.batchMode) {
            list.classList.toggle('is-batch-mode', panel.batchMode);
            if (!panel.batchMode) {
                list.querySelectorAll('.is-batch-selected').forEach(row => row.classList.remove('is-batch-selected'));
            }
        }
        if (batchBtn) batchBtn.classList.toggle('is-active', panel.batchMode);
        if (batchBar instanceof HTMLElement) batchBar.hidden = !panel.batchMode;
        const count = _batchSelected.size;
        const emptyGroupCount = _batchSelectedEmptyGroups.size;
        const onlyEmptyGroupsSelected = count === 0 && emptyGroupCount > 0;
        if (countEl) {
            if (count > 0 && emptyGroupCount > 0) {
                countEl.textContent = `已选 ${count} 本 · ${emptyGroupCount} 个空分组`;
            } else if (onlyEmptyGroupsSelected) {
                countEl.textContent = `已选 ${emptyGroupCount} 个空分组`;
            } else {
                countEl.textContent = `已选 ${count} 本`;
            }
        }
        if (stitchPairBtn instanceof HTMLElement) stitchPairBtn.hidden = count !== 2;
        if (comparePairBtn instanceof HTMLElement) comparePairBtn.hidden = count !== 2;
        if (batchBar instanceof HTMLElement) batchBar.classList.toggle('has-pair-actions', panel.batchMode && count === 2);

        const allVisibleNames = new Set();
        overlay.querySelectorAll('#wbo-mgr-groups-list .wbo-group[data-group-id]').forEach((groupEl) => {
            const gid = groupEl.getAttribute('data-group-id') || '';
            const names = getRenderedGroupBookNames(groupEl);
            for (const n of names) allVisibleNames.add(n);
            const grpCheck = groupEl.querySelector('.wbo-batch-group-check');
            if (grpCheck instanceof HTMLInputElement) {
                grpCheck.hidden = !panel.batchMode;
                if (_renderedEmptyCustomGroupIds.has(gid)) {
                    grpCheck.disabled = false;
                    grpCheck.checked = _batchSelectedEmptyGroups.has(gid);
                    grpCheck.indeterminate = false;
                    grpCheck.removeAttribute('data-batch-indeterminate');
                } else if (names.length === 0) {
                    grpCheck.disabled = true;
                    grpCheck.checked = false;
                    grpCheck.indeterminate = false;
                    grpCheck.removeAttribute('data-batch-indeterminate');
                } else {
                    const selectedInGroup = names.filter((n) => _batchSelected.has(n)).length;
                    const isAll = selectedInGroup === names.length;
                    const isPartial = selectedInGroup > 0 && selectedInGroup < names.length;
                    grpCheck.disabled = false;
                    grpCheck.checked = isAll;
                    grpCheck.indeterminate = isPartial;
                    if (isPartial) grpCheck.setAttribute('data-batch-indeterminate', '1'); else grpCheck.removeAttribute('data-batch-indeterminate');
                }
            }
        });

        if (toggleAllBtn) {
            const allVisibleSelected =
                allVisibleNames.size > 0 &&
                [...allVisibleNames].every((n) => _batchSelected.has(n));
            const { settings } = _callbacks?.getState?.() || {};
            const isFiltered = Boolean(panel.searchQuery.trim())
                || (settings?.activeFilterGroupId || SPECIAL_GROUPS.DEFAULT) !== SPECIAL_GROUPS.DEFAULT;
            toggleAllBtn.textContent = allVisibleSelected
                ? '取消全选'
                : `全选 (${allVisibleNames.size})`;
            toggleAllBtn.title = isFiltered ? '全选当前筛选结果' : '全选当前列表';
        }
        if (moveBtn instanceof HTMLButtonElement) moveBtn.disabled = count === 0;
        if (ungroupBtn instanceof HTMLButtonElement) {
            ungroupBtn.disabled = count === 0 && emptyGroupCount === 0;
            ungroupBtn.textContent = onlyEmptyGroupsSelected ? '解散空分组' : '解除分组';
            ungroupBtn.title = onlyEmptyGroupsSelected
                ? '批量解散选中的空分组（不含世界书，支持撤销）'
                : '解除选中世界书的自定义分组，恢复到未分组';
        }
        if (delBtn instanceof HTMLButtonElement) delBtn.disabled = count === 0 && emptyGroupCount === 0;
        if (exportBtn instanceof HTMLButtonElement) {
            exportBtn.hidden = !panel.batchMode;
            exportBtn.disabled = count === 0;
            exportBtn.classList.remove('wbo-btn-primary');
        }
    }

    /** Update the visible rows now, then yield between bounded off-screen batches. */
    function syncBatchSelectionDom(bookNames) {
        const pending = Boolean(batchSelectionSyncFrame);
        cancelBatchSelectionDomSync();
        const gen = batchSelectionSyncGen;
        syncBatchBarUi();
        const listEl = document.getElementById('wbo-mgr-groups-list');
        if (!listEl || !panel.batchMode) return;
        const targets = new Set(bookNames || []);
        if (targets.size === 0) return;
        const scrollHost = getManagerScrollHost(listEl);
        const hostRect = scrollHost?.getBoundingClientRect?.();
        const hostTop = hostRect
            ? hostRect.top + (scrollHost.clientTop || 0)
            : 0;
        const hostBottom = hostRect
            ? hostTop + (scrollHost.clientHeight || hostRect.height)
            : (globalThis.innerHeight || document.documentElement?.clientHeight || Infinity);
        const visibleTop = Math.max(0, hostTop);
        const visibleBottom = Math.min(
            hostBottom,
            globalThis.innerHeight || document.documentElement?.clientHeight || hostBottom,
        );
        const visibleRows = [];
        const offscreenRows = [];
        const matchedRows = [];
        listEl.querySelectorAll('.wbo-book-row[data-book]').forEach((row) => {
            if (pending || targets.has(row.getAttribute('data-book') || '')) matchedRows.push(row);
        });
        const useBinarySearch = matchedRows.length > 24
            && matchedRows[0].getBoundingClientRect().top < matchedRows[matchedRows.length - 1].getBoundingClientRect().top;
        if (useBinarySearch) {
            let lo = 0;
            let hi = matchedRows.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (matchedRows[mid].getBoundingClientRect().bottom <= visibleTop) lo = mid + 1;
                else hi = mid;
            }
            const startIdx = lo;
            lo = startIdx;
            hi = matchedRows.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (matchedRows[mid].getBoundingClientRect().top < visibleBottom) lo = mid + 1;
                else hi = mid;
            }
            const endIdx = lo;
            for (let i = 0; i < matchedRows.length; i += 1) {
                (i >= startIdx && i < endIdx ? visibleRows : offscreenRows).push(matchedRows[i]);
            }
        } else {
            for (const row of matchedRows) {
                const rect = row.getBoundingClientRect();
                (rect.bottom > visibleTop && rect.top < visibleBottom ? visibleRows : offscreenRows).push(row);
            }
        }
        const applyRow = (row) => {
            const name = row.getAttribute('data-book') || '';
            const checked = _batchSelected.has(name);
            row.classList.toggle('is-batch-selected', checked);
        };
        visibleRows.forEach(applyRow);
        if (offscreenRows.length === 0 || typeof globalThis.requestAnimationFrame !== 'function') {
            offscreenRows.forEach(applyRow);
            return;
        }
        let cursor = 0;
        const flush = () => {
            batchSelectionSyncFrame = 0;
            if (gen !== batchSelectionSyncGen || !panel.batchMode || !listEl.isConnected) return;
            const end = Math.min(cursor + 90, offscreenRows.length);
            for (; cursor < end; cursor += 1) applyRow(offscreenRows[cursor]);
            if (cursor < offscreenRows.length) batchSelectionSyncFrame = globalThis.requestAnimationFrame(flush);
        };
        batchSelectionSyncFrame = globalThis.requestAnimationFrame(flush);
    }

    function syncManagerPillsExpansion(overlay, preferExpanded) {
        const subbar = overlay.querySelector('.wbo-mgr-subbar');
        const pills = overlay.querySelector('#wbo-mgr-pills');
        const toggle = overlay.querySelector('#wbo-mgr-pills-expand');
        if (overlay.hidden || !subbar || !pills || !toggle) return;
        // WHY: compact tools use display:none; zero width must not erase saved pill expansion.
        if (pills.clientWidth === 0) return;

        const { scrollLeft, scrollTop } = pills;
        const scrollHost = getManagerScrollHost(overlay.querySelector('#wbo-mgr-groups-list'));
        const hostScrollTop = scrollHost?.scrollTop;

        // 单行态测量会写 3 处（subbar/pills 的 class + toggle 的 inline position），
        // 写完立刻读 scrollWidth → 一次强制布局。所以按"签名"只测一次：
        // 子节点数 / 胶囊宽度 / 展开态都没变时，整段跳过，一个字节都不写（AGENTS §19 / §23）。
        const wasExpanded = pills.classList.contains('is-expanded');
        // WHY: showing the overflow button shrinks pills, not its rail; caching pills width retriggers layout on its own resize echo.
        const sig = `${pills.children.length}|${pills.parentElement.clientWidth}|${subbar.clientWidth}|${wasExpanded ? 1 : 0}|${preferExpanded ? 1 : 0}`;
        if (subbar.dataset.wboPillsSig === sig) return;
        subbar.dataset.wboPillsSig = sig;

        // Compare against the single row's full width before reserving room for the toggle.
        subbar.classList.remove('is-pills-expanded');
        pills.classList.remove('is-expanded');
        // WHY: A hidden toggle occupies no width; temporary positioning only adds style invalidations.
        const measureToggle = !toggle.hidden;
        if (measureToggle) toggle.style.position = 'absolute';
        const canExpand = pills.children.length > 1 && pills.clientWidth > 0 && pills.scrollWidth > pills.clientWidth;
        if (measureToggle) toggle.style.removeProperty('position');
        const expanded = canExpand && Boolean(preferExpanded);

        const nextHidden = !canExpand;
        const nextTitle = expanded ? '收起为单行' : '展开查看全部分组';
        const nextAria = String(expanded);
        // 幂等：值没变就一个属性都不碰（写属性 = 失效样式 = 多一次重算）。
        if (toggle.hidden !== nextHidden) toggle.hidden = nextHidden;
        if (toggle.title !== nextTitle) toggle.title = nextTitle;
        if (toggle.getAttribute('aria-expanded') !== nextAria) toggle.setAttribute('aria-expanded', nextAria);
        syncChevronIcon(toggle.querySelector('i, svg'), expanded ? 'up' : 'down', '');
        if (subbar.classList.contains('is-pills-expanded') !== expanded) subbar.classList.toggle('is-pills-expanded', expanded);
        if (pills.classList.contains('is-expanded') !== expanded) pills.classList.toggle('is-expanded', expanded);
        // WHY: Zero scroll cannot be clamped by measuring; avoid a cold-open layout after the writes above.
        if (expanded && scrollTop > 0 && pills.scrollTop !== scrollTop) pills.scrollTop = scrollTop;
        else if (!expanded && scrollLeft > 0 && pills.scrollLeft !== scrollLeft) pills.scrollLeft = scrollLeft;
        // The temporary single-row measurement can clamp the small window's outer scroll.
        if (scrollHost && hostScrollTop > 0 && scrollHost.scrollTop !== hostScrollTop) scrollHost.scrollTop = hostScrollTop;
    }

    /**
     * Refresh the Group Manager modal header indicators, filter pills, and list.
     */
    function refreshManagerModalContent({ backgroundCatchUp = false } = {}) {
        const overlay = document.getElementById(MANAGER_OVERLAY_ID);
        if (!overlay || !_callbacks) return;

        const { settings, classification, bindingMap, autoScanProgress } = _callbacks.getState();
        const hasCustomGroups = classification.customGroups.length > 0;
        const pillSections = managerPillSections(settings, classification);

        syncManagerHeaderToolPlacement(overlay.querySelector('.wbo-modal'), settings, hasCustomGroups);

        const cb = overlay.querySelector('#wbo-mgr-show-char');
        const lbl = overlay.querySelector('#wbo-mgr-char-label');
        if (cb instanceof HTMLInputElement) cb.checked = Boolean(settings.showCharBooks);
        if (lbl) lbl.textContent = `角色书 ${classification.charCount}`;

        const modalEl = overlay.querySelector('.wbo-modal');
        if (modalEl instanceof HTMLElement) {
            applyThemeClass(modalEl);
            syncManagerLayoutMode(modalEl, settings);
        }

        const characters = getCharactersInMemory();
        const scanPrompt = computeScanPromptState({
            worldNames: [...classification.byName.keys()],
            characters,
            bindingMap: bindingMap || new Map(),
            settings,
        });

        const scanBtn = overlay.querySelector('#wbo-mgr-scan-btn');
        const scanLbl = overlay.querySelector('#wbo-mgr-scan-label');
        const scanBadge = overlay.querySelector('#wbo-mgr-scan-badge');
        if (scanBtn) scanBtn.classList.remove('is-active');
        if (scanLbl) scanLbl.textContent = '扫描';
        if (scanBadge) {
            if (scanPrompt.badgeCount > 0) {
                scanBadge.textContent = String(scanPrompt.badgeCount);
                scanBadge.hidden = false;
                scanBtn?.setAttribute('aria-label', `扫描（${scanPrompt.badgeCount} 项待处理）`);
            } else {
                scanBadge.hidden = true;
                scanBtn?.removeAttribute('aria-label');
            }
        }

        const promptEl = overlay.querySelector('#wbo-mgr-scan-prompt');
        if (promptEl instanceof HTMLElement) {
            if (autoScanProgress) {
                promptEl.hidden = false;
                promptEl.textContent = `正在后台识别角色书 ${autoScanProgress.done}/${autoScanProgress.total}…`;
            } else if (scanPrompt.shouldShowPrompt) {
                const actionLabel = scanPrompt.promptKind === 'manual_scan' ? '立即扫描' : '查看处理';
                const targetTab = scanPrompt.sameNameNeedConfirmCount > 0 ? 'same_name' : '';
                promptEl.hidden = false;
                promptEl.innerHTML = `
                <span class="wbo-mgr-scan-prompt-text">${esc(scanPrompt.promptMessage)}</span>
                <button type="button" class="wbo-link-btn wbo-mgr-scan-prompt-btn" data-action="open-scan-prompt-action" data-scan-tab="${esc(targetTab)}">${esc(actionLabel)}</button>
            `;
            } else {
                promptEl.hidden = true;
                promptEl.innerHTML = '';
            }
        }

        const pills = [
            {
                id: SPECIAL_GROUPS.DEFAULT,
                label: settings.showCharBooks ? '全部' : '非角色书',
                count: settings.showCharBooks ? classification.totalCount : classification.nonCharCount,
            },
            ...(classification.pinnedCount > 0 || settings.activeFilterGroupId === SPECIAL_GROUPS.PINNED
                ? [{
                    id: SPECIAL_GROUPS.PINNED,
                    label: '★ 已收藏',
                    count: classification.pinnedCount || 0,
                }]
                : []),
            ...pillSections
                .map((sec) => ({
                    id: sec.id,
                    label: groupLabel(sec.id, sec.name),
                    color: sec.kind === 'custom' ? sec.color : undefined,
                    count: sec.books.length,
                })),
        ];

        const groupBarEl = overlay.querySelector('#wbo-mgr-groupbar');
        if (groupBarEl instanceof HTMLElement) groupBarEl.hidden = false;

        // WHY: Keep create/manage controls on the group row even before the first custom group exists.
        const groupActions = overlay.querySelector('.wbo-mgr-group-actions');
        if (groupActions instanceof HTMLElement) groupActions.hidden = false;

        const pillsEl = overlay.querySelector('#wbo-mgr-pills');
        if (pillsEl) {
            pillsEl.innerHTML = pills
                .map((p) => {
                    const active = settings.activeFilterGroupId === p.id;
                    const dot = p.color ? `<span class="wbo-pill-dot" style="background:${esc(p.color)}"></span>` : '';
                    return `
                        <button type="button"
                            class="wbo-pill${active ? ' is-active' : ''}"
                            data-action="select-filter"
                            data-group-id="${esc(p.id)}">
                            ${dot}<span>${esc(p.label)}</span><span class="wbo-pill-count">${p.count}</span>
                        </button>
                    `;
                })
                .join('');
        }

        syncManagerComboStripUi();
        syncManagerSearchBarUi();
        if (backgroundCatchUp && _activePreviewControllers.size > 0) {
            panel.hasPendingDeferredListRender = true;
        } else {
            panel.hasPendingDeferredListRender = false;
            renderManagerGroupsListOnly();
        }
        // WHY: render reads the existing scroll anchor; measuring pills before it forced a second layout.
        syncManagerPillsExpansion(overlay, settings.groupPanelExpanded);
        panel.syncFloatingGroupManager?.();
    }

    function createRowSnapshot() {
        const curSettings = _callbacks?.getState?.()?.settings;
        const shortcutAction = Array.isArray(curSettings?.managerBookShortcuts) && curSettings.managerBookShortcuts.length
            ? curSettings.managerBookShortcuts : curSettings?.managerBookShortcut;
        return { activeGlobals: getActiveGlobalWorldSet(), currentEditor: getCurrentEditorWorldName(), shortcutAction };
    }
    function createRowSnapshotProvider() {
        let snapshot, revision, selection, primary, editor;
        return () => {
            const nextRevision = getManagerRenderRevision();
            const nextSelection = getManagerSelectionRevision();
            const nextPrimary = document.getElementById('world_info');
            const nextEditor = document.getElementById('world_editor_select');
            if (!snapshot || revision !== nextRevision || selection !== nextSelection || primary !== nextPrimary || editor !== nextEditor) {
                snapshot = createRowSnapshot();
                revision = nextRevision; selection = nextSelection; primary = nextPrimary; editor = nextEditor;
            }
            return snapshot;
        };
    }
    function renderLiveRows(books, embeddedMatchSet, snapshot = createRowSnapshot()) {
        const { activeGlobals, currentEditor, shortcutAction } = snapshot;
        return books.map(book => renderBookRowHtml(book, activeGlobals, currentEditor, embeddedMatchSet, shortcutAction)).join('');
    }

    function queueOptions(listEl) {
        return { scrollHost: getManagerScrollHost(listEl), complete: Boolean(panel.searchQuery.trim()), snapshot: createRowSnapshotProvider() };
    }

    function scheduleDeferredGroupMaterialization(listEl) {
        _managerRowQueue.schedule(listEl, renderLiveRows, undefined, queueOptions(listEl));
    }

    function foldGroup(group, id, collapse, settings, searching) {
        const rows = groupRows.get(id);
        if (!rows || !group.isConnected) {
            return { applied: false, cacheHit: Boolean(rows), connected: Boolean(group?.isConnected) };
        }
        if (searching) {
            if (collapse) searchCollapsed.add(id);
            else searchCollapsed.delete(id);
        }
        foldSignature = foldKey(settings);
        _managerRowQueue.cancelGroup(id);
        group.classList.toggle('is-collapsed', collapse);
        if (collapse) {
            for (const book of rows.books) {
                const controller = _activePreviewControllers.get(book.realName);
                if (!controller) continue;
                controller.destroy?.();
                _activePreviewControllers.delete(book.realName);
            }
            _managerRowQueue.discardBody(id, group.querySelector('.wbo-group-body'));
            return { applied: true, cacheHit: true, connected: group.isConnected };
        }
        const body = document.createElement('div');
        body.className = 'wbo-group-body';
        if (!rows.books.length) {
            body.classList.add('wbo-empty-hint');
            body.textContent = '暂无世界书，可直接拖动世界书到此处';
            group.appendChild(body);
        } else {
            _managerRowQueue.expandGroup(id, rows.books, body, rows.embeddedMatchSet, renderLiveRows,
                { ...queueOptions(group.closest('#wbo-mgr-groups-list')), parent: group });
        }
        return { applied: true, cacheHit: true, connected: group.isConnected };
    }

    function syncFoldChrome(group, collapse) {
        const toggle = group.querySelector('[data-action="toggle-group-collapse"]');
        toggle?.setAttribute('aria-expanded', String(!collapse));
        const icon = toggle?.querySelector('.wbo-chevron');
        if (icon) syncChevronIcon(icon, collapse ? 'right' : 'down', 'wbo-chevron');
    }

    function rememberGroupFold(settings, id, collapse) {
        const field = new Map([
            [SPECIAL_GROUPS.CHARACTER, 'charGroupCollapsed'],
            [SPECIAL_GROUPS.UNGROUPED, 'ungroupedCollapsed'],
            [SPECIAL_GROUPS.PINNED, 'pinnedGroupCollapsed'],
            [CURRENT_CHAR_BOOK_SECTION_ID, 'currentCharGroupCollapsed'],
            [ACTIVE_GLOBAL_SECTION_ID, 'activeGlobalGroupCollapsed'],
        ]).get(id);
        if (field) settings[field] = collapse;
        else {
            const group = settings.groups.find(item => item.id === id);
            if (!group) return false;
            group.collapsed = collapse;
        }
        return true;
    }

    function collapseOtherLargeGroups(group, settings, searching) {
        if (settings.autoCollapseLargeGroups === false || Number(group.dataset.bookCount) <= 200) return;
        const list = group.closest('#wbo-mgr-groups-list');
        if (!list) return;
        const host = getManagerScrollHost(list);
        const anchor = createListAnchor({ rowAttribute: 'data-book', headerAttribute: 'data-group-id', escapeId: value => globalThis.CSS?.escape?.(value) || value });
        const snap = anchor.capture(host, group);
        for (const other of list.querySelectorAll('.wbo-group:not(.is-collapsed)')) {
            if (other === group || Number(other.dataset.bookCount) <= 200) continue;
            const id = other.dataset.groupId;
            if (!searching && !rememberGroupFold(settings, id, true)) continue;
            if (foldGroup(other, id, true, settings, searching).applied) syncFoldChrome(other, true);
        }
        anchor.restore(host, snap);
    }

    function suspendLargeGroups(list) {
        minimizedGroups.clear();
        if (!list) return;
        for (const group of list.querySelectorAll('.wbo-group:not(.is-collapsed)')) {
            const id = group.dataset.groupId;
            const rows = groupRows.get(id);
            if (!rows || rows.books.length <= 200) continue;
            // Never destroy live preview/editor controllers (including pending loads) on minimize.
            if (rows.books.some(book => _activePreviewControllers.has(book.realName))) continue;
            const body = group.querySelector('.wbo-group-body');
            if (!body) continue;
            minimizedGroups.set(id, { group, count: body.childElementCount });
            _managerRowQueue.cancelGroup(id);
            // Detach immediately; no hidden large subtree remains in the manager.
            body.remove();
            body.replaceChildren();
        }
    }

    function resumeLargeGroups(list) {
        if (!list) { minimizedGroups.clear(); return; }
        for (const [id, spec] of minimizedGroups) {
            const rows = groupRows.get(id);
            if (!rows || !spec.group.isConnected || spec.group.classList.contains('is-collapsed') ||
                spec.group.querySelector('.wbo-group-body')) continue;
            const body = document.createElement('div');
            body.className = 'wbo-group-body';
            // Restore the previous materialized prefix before the saved scroll position is applied.
            const keep = Math.max(8, spec.count);
            const books = _managerRowQueue.partition(id, rows.books, rows.embeddedMatchSet, true, keep);
            body.innerHTML = renderLiveRows(books, rows.embeddedMatchSet, createRowSnapshot());
            if (_managerRowQueue.has(id)) {
                body.classList.add('wbo-group-body-deferred');
                body.setAttribute('data-wbo-defer-group', id);
            }
            spec.group.appendChild(body);
        }
        minimizedGroups.clear();
        scheduleDeferredGroupMaterialization(list);
    }

    /**
     * Re-render ONLY `#wbo-mgr-groups-list` while preserving scroll position and search input!
     * @param {{ skipIndicatorSync?: boolean }} [options]
     * @returns {boolean} true if the list DOM was rebuilt, false if skipped
     */
    let cachedEmbeddedMatches = null;
    function renderManagerGroupsListOnly({ skipIndicatorSync = false } = {}) {
        if (!_callbacks) return false;
        const listEl = document.getElementById('wbo-mgr-groups-list');
        if (!listEl) return false;
        if (minimizedGroups.size && listEl.closest('#' + MANAGER_OVERLAY_ID)?.hidden) { panel.hasPendingDeferredListRender = true; return false; }

        const { settings, classification, bindingMap, managerRenderRevision } = _callbacks.getState();
        syncManagerLayoutMode(listEl.closest('.wbo-manager-modal'), settings);
        const cachedMatch = managerRenderRevision != null && cachedEmbeddedMatches?.revision === managerRenderRevision && cachedEmbeddedMatches.map === bindingMap;
        const embeddedMatchSet = cachedMatch ? cachedEmbeddedMatches.names : new Set();
        if (!cachedMatch && bindingMap instanceof Map) {
            const realBoundAvatars = new Set();
            for (const owners of bindingMap.values()) {
                for (const o of owners || []) {
                    if (o && !o.orphan && o.source !== 'embedded' && o.avatar) {
                        realBoundAvatars.add(o.avatar);
                    }
                }
            }
            for (const [worldName, owners] of bindingMap.entries()) {
                for (const o of owners || []) {
                    if (o && !o.orphan && o.source === 'embedded' && realBoundAvatars.has(o.avatar)) {
                        embeddedMatchSet.add(worldName);
                    }
                }
            }
        }
        if (!cachedMatch && managerRenderRevision != null) cachedEmbeddedMatches = { revision: managerRenderRevision, map: bindingMap, names: embeddedMatchSet };
        const q = panel.searchQuery.trim();
        const orderedSections = classification.orderedSections || [];
        const liveGroupById = new Map((settings.groups || []).map((g) => [g.id, g]));

        const globalHiddenSet = new Set(getEffectiveHiddenGroupIds(settings, 'global'));
        const editorHiddenSet = new Set(getEffectiveHiddenGroupIds(settings, 'editor'));
        const searchOpts = {
            searchBookName: settings.mgrSearchInBookName !== false,
            searchCharName: settings.mgrSearchInCharName !== false,
            splitSpaces: Boolean(settings.mgrSearchSplitSpaces),
        };

        const currentEditor = getCurrentEditorWorldName();
        const activeGlobals = getActiveGlobalWorldSet();
        const filterId = settings.activeFilterGroupId;
        const isAllView = filterId === SPECIAL_GROUPS.ALL || (filterId === SPECIAL_GROUPS.DEFAULT && settings.showCharBooks);
        // Overview views (all / default) always surface the pinned blocks, even when character books are hidden.
        const isOverviewView = filterId === SPECIAL_GROUPS.ALL || filterId === SPECIAL_GROUPS.DEFAULT;
        const activeGlobalKey = isOverviewView ? JSON.stringify([...activeGlobals]) : '';
        // Read LIVE collapse & hidden-group state from `settings` (never stale cached `classification`!)
        const structSig = JSON.stringify([
            q,
            currentEditor || '',
            activeGlobalKey,
            getCurrentCharacterAvatar() || '',
            settings.activeFilterGroupId,
            settings.charBookTitleMode,
            settings.aliasTitleMode,
            (Array.isArray(settings.managerBookShortcuts) && settings.managerBookShortcuts.length ? settings.managerBookShortcuts : settings.managerBookShortcut),
            Boolean(settings.showCharBooks),
            searchOpts.searchBookName,
            searchOpts.searchCharName,
            Boolean(settings.mgrSearchInEntries),
            searchOpts.splitSpaces,
            [...globalHiddenSet].sort().join(','),
            [...editorHiddenSet].sort().join(','),
            managerRenderRevision ?? [...embeddedMatchSet].sort().join(','),
            managerRenderRevision ?? orderedSections.map((sec) => [
                sec.id,
                sec.name,
                sec.color,
                sec.books.map((b) => `${b.realName}|${b.primaryTitle}|${b.subtitle}|${b.note}|${b.isPinned ? 1 : 0}`).join(','),
            ]),
        ]);
        if (!q) searchCollapsed.clear();
        const folds = foldKey(settings);
        if (folds === foldSignature && structSig === panel.lastModalListSig && listEl.childElementCount > 0) {
            if (!skipIndicatorSync) {
                syncEmbeddedPanelIndicators();
            }
            return false;
        }
        cancelBatchSelectionDomSync();
        panel.hasPendingDeferredListRender = false;
        foldSignature = folds;
        groupRows.clear();
        panel.lastModalListSig = structSig;
        listEl.dataset.wboActiveGlobals = activeGlobalKey;

        const scrollHost = getManagerScrollHost(listEl);
        // WHY: a new empty list has no scroll anchor; reading scrollTop here forced header layout before row insertion.
        const prevScroll = listEl.childElementCount > 0 ? scrollHost.scrollTop : 0;
        const managerAnchor = createListAnchor({ rowAttribute: 'data-book', headerAttribute: 'data-group-id', escapeId: value => globalThis.CSS?.escape ? globalThis.CSS.escape(String(value)) : String(value).replaceAll('"', '\\"') });
        const savedAnchor = prevScroll > 0 ? managerAnchor.capture(scrollHost) : null;
        _renderedGroupBooksMap.clear();
        _renderedEmptyCustomGroupIds.clear();
        // 旧一轮的占位/队列全部作废（H3）：新 DOM 只能由本轮重新登记。
        _managerRowQueue.reset();
        const hasCustomGroups = classification.customGroups.length > 0;
        const includeCharExplicitly = filterId === SPECIAL_GROUPS.CHARACTER || isAllView;
        const currentChatAvatar = getCurrentCharacterAvatar();
        // WHY: character sorting also applies in the single view, only the extra block belongs to overview.
        const currentCharBooks = currentChatAvatar
            ? [...(classification.byName?.values?.() || [])].filter((book) =>
                book?.charOwners?.some((owner) => owner.avatar === currentChatAvatar)
                && (!q || matchesSearch(book, q, searchOpts)))
            : [];
        const currentCharBookNames = new Set(currentCharBooks.map((book) => book.realName));
        const activeGlobalBooks = isOverviewView
            ? [...activeGlobals].map((name) => classification.byName.get(name)).filter((book) =>
                book && !book.isInCharGroup && !currentCharBookNames.has(book.realName)
                && (!q || matchesSearch(book, q, searchOpts)))
            : [];
        const activeGlobalNames = new Set(activeGlobalBooks.map((book) => book.realName));

        /** @type {Array<{ type: 'raw', html: string, isMovable?: boolean } | { type: 'section', id: string, name: string, color: string, collapsed: boolean, isCustom: boolean, isSingleView: boolean, isMovable: boolean, charBookTitleMode?: string, hiddenInGlobal?: boolean, hiddenInEditor?: boolean, books: Array<any> }>} */
        const renderSpecs = [];

        const pushSectionSpec = (sec, { isSingleView = false, isMovable = true, forceOpen = false } = {}) => {
            if (sec.kind === 'custom') {
                const books = sec.books.filter((b) => !activeGlobalNames.has(b.realName) && (!q || matchesSearch(b, q, searchOpts)));
                if (q && books.length === 0) return;
                const liveCollapsed = Boolean(liveGroupById.get(sec.id)?.collapsed);
                renderSpecs.push({
                    type: 'section',
                    id: sec.id,
                    name: sec.name,
                    color: sec.color,
                    collapsed: (Boolean(q) || isSingleView || forceOpen) ? false : liveCollapsed,
                    isCustom: true,
                    isSingleView,
                    isMovable: isMovable && !isSingleView,
                    hiddenInGlobal: globalHiddenSet.has(sec.id),
                    hiddenInEditor: editorHiddenSet.has(sec.id),
                    books,
                    totalBookCount: sec.books.length,
                });
                return;
            }
            if (sec.kind === 'ungrouped') {
                const books = sec.books.filter((b) => !activeGlobalNames.has(b.realName) && (!q || matchesSearch(b, q, searchOpts)));
                if ((q || !isSingleView) && books.length === 0) return;
                renderSpecs.push({
                    type: 'section',
                    id: SPECIAL_GROUPS.UNGROUPED,
                    name: hasCustomGroups ? '未分组' : '非角色书',
                    color: '#8c99a6',
                    collapsed: (Boolean(q) || isSingleView || forceOpen) ? false : Boolean(settings.ungroupedCollapsed),
                    isCustom: false,
                    isSingleView,
                    isMovable: isMovable && !isSingleView,
                    hiddenInGlobal: globalHiddenSet.has(SPECIAL_GROUPS.UNGROUPED),
                    hiddenInEditor: editorHiddenSet.has(SPECIAL_GROUPS.UNGROUPED),
                    books,
                });
                return;
            }
            if (sec.kind === 'character' && classification.charCount > 0) {
                // The chat character's own books lead the character group; the pinned block above
                // repeats them on purpose.
                const baseCharBooks = [...sec.books].sort((a, b) =>
                    Number(currentCharBookNames.has(b.realName)) - Number(currentCharBookNames.has(a.realName)));
                const matchedCharBooks = q ? baseCharBooks.filter((b) => matchesSearch(b, q, searchOpts)) : baseCharBooks;
                if (q && matchedCharBooks.length === 0) return;
                renderSpecs.push({
                    type: 'section',
                    id: SPECIAL_GROUPS.CHARACTER,
                    name: '角色书',
                    color: '#7c8594',
                    collapsed: (Boolean(q) || isSingleView || forceOpen) ? false : Boolean(settings.charGroupCollapsed),
                    isCustom: false,
                    isSingleView,
                    isMovable: isMovable && !isSingleView,
                    charBookTitleMode: settings.charBookTitleMode,
                    hiddenInGlobal: globalHiddenSet.has(SPECIAL_GROUPS.CHARACTER),
                    hiddenInEditor: editorHiddenSet.has(SPECIAL_GROUPS.CHARACTER),
                    books: matchedCharBooks,
                });
            }
        };

        /** Pinned overview blocks: current chat character's books, then the mounted globals. */
        const pushOverviewPinnedSections = () => {
            if (currentCharBooks.length > 0) {
                renderSpecs.push({
                    type: 'section',
                    id: CURRENT_CHAR_BOOK_SECTION_ID,
                    name: '当前角色',
                    color: '#b98cd6',
                    // Foldable like every other group, expanded by default.
                    collapsed: Boolean(settings.currentCharGroupCollapsed),
                    isCustom: false,
                    isSingleView: false,
                    isMovable: false,
                    books: currentCharBooks,
                });
            }
            if (activeGlobalBooks.length > 0) {
                renderSpecs.push({
                    type: 'section',
                    id: ACTIVE_GLOBAL_SECTION_ID,
                    name: ACTIVE_GLOBALS_LABEL,
                    color: '#6b8d85',
                    collapsed: Boolean(settings.activeGlobalGroupCollapsed),
                    isCustom: false,
                    isSingleView: false,
                    isMovable: false,
                    books: activeGlobalBooks,
                });
            }
        };

        if (filterId === SPECIAL_GROUPS.PINNED) {
            const pinnedList = q
                ? (classification.pinnedBooks || []).filter((b) => matchesSearch(b, q, searchOpts))
                : (classification.pinnedBooks || []);
            if (pinnedList.length > 0) {
                renderSpecs.push({
                    type: 'section',
                    id: SPECIAL_GROUPS.PINNED,
                    name: '★ 已收藏',
                    color: '#e09f3e',
                    collapsed: false,
                    isCustom: false,
                    isSingleView: true,
                    isMovable: false,
                    books: pinnedList,
                });
            } else {
                renderSpecs.push({
                    type: 'raw',
                    html: `<div class="wbo-empty-hint">${q ? '已收藏中无匹配世界书' : '暂无已收藏的世界书，点击书行右侧 ★ 即可收藏'}</div>`,
                });
            }
        } else if (isAllView) {
            pushOverviewPinnedSections();
            const charSec = orderedSections.find((section) => section.kind === 'character');
            if (charSec) pushSectionSpec(charSec, { isMovable: false });
            const pinnedList = (classification.pinnedBooks || []).filter((book) =>
                !activeGlobalNames.has(book.realName) && (!q || matchesSearch(book, q, searchOpts)));
            if (pinnedList.length > 0) {
                renderSpecs.push({
                    type: 'section',
                    id: SPECIAL_GROUPS.PINNED,
                    name: '★ 已收藏',
                    color: '#e09f3e',
                    collapsed: Boolean(q) ? false : Boolean(settings.pinnedGroupCollapsed),
                    isCustom: false,
                    isSingleView: false,
                    isMovable: false,
                    books: pinnedList,
                });
            }
            orderedSections.forEach((section) => {
                if (section.kind !== 'character') pushSectionSpec(section);
            });
        } else {
            if (isOverviewView) pushOverviewPinnedSections();
            if (filterId === SPECIAL_GROUPS.DEFAULT && !settings.showCharBooks && currentEditor) {
                const editingMeta = classification.byName.get(currentEditor);
                if (editingMeta?.isInCharGroup && (!q || matchesSearch(editingMeta, q, searchOpts))) {
                    renderSpecs.push({
                        type: 'raw',
                        html: `<div class="wbo-mgr-bare-editing">${renderBookRowHtml(editingMeta, activeGlobals, currentEditor, embeddedMatchSet, Array.isArray(settings.managerBookShortcuts) && settings.managerBookShortcuts.length ? settings.managerBookShortcuts : settings.managerBookShortcut)}</div>`,
                    });
                }
            }
            orderedSections.forEach((sec) => {
                if (sec.kind === 'custom') {
                    if (filterId !== SPECIAL_GROUPS.DEFAULT && filterId !== sec.id) return;
                    pushSectionSpec(sec, { isSingleView: filterId === sec.id, isMovable: filterId !== sec.id });
                    return;
                }
                if (sec.kind === 'ungrouped') {
                    if (filterId !== SPECIAL_GROUPS.DEFAULT && filterId !== SPECIAL_GROUPS.UNGROUPED) return;
                    pushSectionSpec(sec, { isSingleView: filterId === SPECIAL_GROUPS.UNGROUPED, isMovable: filterId !== SPECIAL_GROUPS.UNGROUPED });
                    return;
                }
                if (sec.kind === 'character' && classification.charCount > 0) {
                    if (includeCharExplicitly) {
                        pushSectionSpec(sec, { isSingleView: filterId === SPECIAL_GROUPS.CHARACTER, isMovable: false });
                    } else if (filterId === SPECIAL_GROUPS.DEFAULT && q) {
                        const matchedCharBooks = sec.books.filter((b) => matchesSearch(b, q, searchOpts));
                        if (matchedCharBooks.length > 0) {
                            renderSpecs.push({
                                type: 'raw',
                                html: `
                                <div class="wbo-char-match-bar">
                                    <span>已隐藏的角色书中有 ${matchedCharBooks.length} 项匹配</span>
                                    <button type="button" class="wbo-link-btn" data-action="reveal-char-books">查看</button>
                                </div>
                            `,
                            });
                        }
                    }
                }
            });
        }

        const visibleMovableIds = renderSpecs
            .filter((s) => s.type === 'section' && s.isMovable)
            .map((s) => s.id);
        panel.renderedMovableSectionIds = visibleMovableIds;
        const boundsMap = getVisibleSectionMoveBounds(visibleMovableIds);

        // WHY: Truncating a scrolled list clamps scrollTop before deferred rows can restore its height.
        const keepRows = new Map();
        if (prevScroll > 0) {
            for (const body of listEl.querySelectorAll('.wbo-group-body')) {
                keepRows.set(body.parentElement.dataset.groupId, body.childElementCount);
            }
        }
        const deferAllowed = !q && prevScroll === 0;
        const sections = renderSpecs.map((spec) => {
            if (spec.type === 'raw') return spec.html;
            const bnd = spec.isMovable ? boundsMap.get(spec.id) : null;
            if (q && !spec.isSingleView) spec.collapsed = searchCollapsed.has(spec.id);
            const deferRows = !spec.collapsed && (spec.books.length > 120 || (deferAllowed && !spec.isSingleView));
            return renderGroupSectionHtml({
                shortcutAction: (Array.isArray(settings.managerBookShortcuts) && settings.managerBookShortcuts.length ? settings.managerBookShortcuts : settings.managerBookShortcut),
                id: spec.id,
                name: spec.name,
                color: spec.color,
                collapsed: spec.collapsed,
                isCustom: spec.isCustom,
                isSingleView: spec.isSingleView,
                hideOrderActions: !spec.isMovable,
                charBookTitleMode: spec.charBookTitleMode,
                hiddenInGlobal: spec.hiddenInGlobal,
                hiddenInEditor: spec.hiddenInEditor,
                canMoveUp: Boolean(bnd?.canMoveUp),
                canMoveDown: Boolean(bnd?.canMoveDown),
                books: spec.books,
                totalBookCount: spec.totalBookCount ?? spec.books.length,
                activeGlobals,
                currentEditor,
                embeddedMatchSet,
                deferRows, keepRows: keepRows.get(spec.id),
            });
        });
        // Drop batch selections that fell outside the active search/filter before counts or actions use them.
        pruneBatchSelectionToVisible();

        if (q && !settings.mgrSearchInEntries) {
            sections.push(`
            <div class="wbo-entry-search-hint-bar">
                <span>想在条目正文中找「${esc(q)}」？</span>
                <button type="button" class="wbo-btn wbo-entry-search-hint-btn" data-action="enable-and-run-entry-search">
                    <i class="fa-solid fa-magnifying-glass"></i> 搜条目内容
                </button>
            </div>
        `);
        }

        panel.lastRenderedSearchQuery = panel.searchQuery;
        destroyAllPreviewControllers();
        listEl.innerHTML = sections.length > 0
            ? sections.join('')
            : (q && settings.mgrSearchInEntries
                ? '<div class="wbo-empty-hint">按回车或点上方「搜索」开始检索条目内容</div>'
                : '<div class="wbo-empty-hint">无匹配世界书</div>');

        // First paint contains a bounded set of rows; append remaining rows after that paint.
        scheduleDeferredGroupMaterialization(listEl);

        // WHY: Setting even scrollTop=0 forces layout before the remaining UI writes on a cold open.
        if (prevScroll > 0) { scrollHost.scrollTop = prevScroll; managerAnchor.restore(scrollHost, savedAnchor); }
        syncBatchBarUi();
        return true;
    }

    return {
        bindFloatingManagerTools,
        clearGroupRows, foldGroup, getCharTitleModeShortLabel,
        collapseOtherLargeGroups, suspendLargeGroups, resumeLargeGroups,
        confirmDiscardDirtyPreviewEditors,
        destroyAllPreviewControllers,
        getRenderedGroupBookNames,
        getVisibleBatchSelectedNames,
        getVisibleBatchSelectedEmptyGroupIds,
        isRenderedEmptyCustomGroup,
        cancelBatchSelectionDomSync,
        hasAnyDirtyPreviewEditor,
        invalidatePreviewCache,
        isEntryGroupingAvailable,
        openEntryGroupsForBook,
        refreshManagerModalContent,
        renderManagerGroupsListOnly,
        setPreviewCache,
        syncBatchBarUi,
        syncBatchSelectionDom,
        syncManagerPillsExpansion,
        syncPreviewEntryGrouping,
        toggleInlineBookPreview,
    };
}
