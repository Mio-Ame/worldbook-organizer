/**
 * Worldbook Stitch & Duplicate Detection Workbench modal.
 * - Single compact modal header: [双栏缝合 | 重复检测] on the left, unobtrusive corner icon
 *   controls (settings popover, swap, new target book, undo) + close button on the right.
 *   Zero bulky toolbar rows hogging vertical space.
 * - Entry cards follow the clean card/inline-accordion pattern:
 *   - Enabled = crisp elevated card; Disabled = dashed outline & dimmed body while keeping
 *     the real pill toggle switch clear and clickable (saves directly via `saveWorldbookEntryPatch`).
 *   - Clicking an entry expands its content & optional diff/edit inline right underneath it.
 *   - Checking boxes, toggling switches, or expanding entries NEVER resets list scrollTop.
 * - Grouped worldbook selection via `attachGroupedSelectControl`.
 * - Direct row drag-and-drop without drag handles (mouse drag >6px, iOS-safe 260ms long-press).
 */

import {
    _callbacks,
    closeSubModal,
    createSubModal,
    esc,
    openInlineTextPrompt,
} from './panel-window.js';
import {
    createEmptyWorldbookDirect,
    fetchWorldbookEntriesForStitch,
    getActiveGlobalWorldSet,
    getCharLoreEntries,
    getCharactersInMemory,
    getPowerUserSettings,
    getSettings,
    getWorldNames,
    saveWorldbookEntryPatch,
    scanWorldbookFingerprintsStream,
    showToast,
    stitchWorldbookEntriesDirect,
    undoWorldbookStitchDirect,
} from './host.js';
import {
    alignWorldbookEntriesForStitch,
    buildCharacterBindingIndex,
    buildPersonaBindingIndex,
    chooseRecommendedKeepBook,
    compareZhCn,
    computeLineDiff,
    detectDuplicateWorldbooks,
    isBookPinned,
} from './core.js';
import {
    attachGroupedSelectControl,
    closeGroupedSelectControl,
} from './native-filter.js';
import { confirmAndDeleteWorldbooks } from './panel-manager.js';

function formatEntryStatusBadgeHtml(entry) {
    if (entry.stitchStatus === 'only') return '<span class="wbo-stitch-badge is-only">独有</span>';
    if (entry.stitchStatus === 'modified') return '<span class="wbo-stitch-badge is-modified">差异</span>';
    if (entry.titleDiffers) return '<span class="wbo-stitch-badge is-same">同正文</span>';
    return '';
}

function buildBookSafetyMetaMap(worldNames) {
    const settings = getSettings();
    const globalSet = getActiveGlobalWorldSet();
    const charIndex = buildCharacterBindingIndex(
        getCharactersInMemory(),
        getCharLoreEntries(),
        settings.cachedCharBindings || {},
    );
    const personaIndex = buildPersonaBindingIndex(getPowerUserSettings());
    const metaMap = new Map();
    for (const name of worldNames) {
        const charBindings = charIndex.get(name) || [];
        const personaBindings = personaIndex.get(name) || [];
        metaMap.set(name, {
            isGlobal: globalSet.has(name),
            isPinned: isBookPinned(settings, name),
            boundCount: charBindings.length + personaBindings.length,
            charCount: charBindings.length,
            personaCount: personaBindings.length,
        });
    }
    return metaMap;
}

export function openWorldbookStitchModal({
    initialTab = 'stitch',
    leftBook = '',
    rightBook = '',
    stack = true,
} = {}) {
    const allWorldNames = () => [...getWorldNames()].sort(compareZhCn);
    const initialList = allWorldNames();
    const defaultLeft = leftBook && initialList.includes(leftBook) ? leftBook : '';
    const defaultRight = rightBook && initialList.includes(rightBook) ? rightBook : '';

    const state = {
        activeTab: initialTab === 'dedup' ? 'dedup' : 'stitch',
        leftBook: defaultLeft,
        rightBook: defaultRight,
        leftRawEntries: [],
        rightRawEntries: [],
        leftItems: [],
        rightItems: [],
        summary: { totalLeft: 0, totalRight: 0, same: 0, modified: 0, onlyLeft: 0, onlyRight: 0 },
        loadingLeft: false,
        loadingRight: false,
        stitchBusy: false,
        leftSelected: new Set(),
        rightSelected: new Set(),
        leftExpanded: new Set(),
        rightExpanded: new Set(),
        diffModeKeys: new Set(), // `${side}:${uid}` showing diff instead of plain content
        editingKeys: new Set(), // `${side}:${uid}` in inline edit mode
        leftQuery: '',
        rightQuery: '',
        statusFilter: 'all',
        skipIdentical: true,
        conflictMode: 'copy',
        optionsOpen: false,
        undoStack: [],
        // Dedup scan state
        dedupScanning: false,
        dedupSignal: null,
        dedupProgress: { done: 0, total: 0, currentName: '' },
        dedupThreshold: 0.6,
        dedupSkipCharBooks: false,
        dedupResult: null,
        dedupSelectedDelete: new Set(),
        dedupMetaMap: new Map(),
    };

    const bodyHtml = `
        <div class="wbo-stitch-root" data-active-tab="${esc(state.activeTab)}">
            <div class="wbo-stitch-stage" data-stitch-stage></div>
        </div>
    `;

    const created = createSubModal('', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        stack,
    });
    const overlay = created?.overlay || null;
    const modal = created?.modal || null;
    if (!modal) return null;

    modal.classList.add('wbo-stitch-modal');

    // Integrate tabs on the left of the header and compact corner controls next to the close button
    const headerTitle = modal.querySelector('.wbo-modal-title');
    if (headerTitle) {
        headerTitle.classList.add('wbo-stitch-header-tabs-slot');
        headerTitle.innerHTML = `
            <div class="wbo-stitch-tabs" role="tablist">
                <button type="button" class="wbo-stitch-tab${state.activeTab === 'stitch' ? ' is-active' : ''}" data-stitch-tab="stitch" role="tab" aria-selected="${state.activeTab === 'stitch' ? 'true' : 'false'}">
                    <span>双栏缝合</span>
                </button>
                <button type="button" class="wbo-stitch-tab${state.activeTab === 'dedup' ? ' is-active' : ''}" data-stitch-tab="dedup" role="tab" aria-selected="${state.activeTab === 'dedup' ? 'true' : 'false'}">
                    <span>重复检测</span>
                </button>
            </div>
        `;
    }

    const headerActions = modal.querySelector('.wbo-modal-header-actions');
    const closeBtn = headerActions?.querySelector('.wbo-modal-close') || null;
    const cornerTools = document.createElement('div');
    cornerTools.className = 'wbo-stitch-corner-tools';
    cornerTools.innerHTML = `
        <button type="button" class="wbo-icon-btn wbo-stitch-corner-btn" data-action-toggle-opts title="筛选与缝合规则设置" aria-label="设置">
            <i class="fa-solid fa-sliders" aria-hidden="true"></i>
        </button>
        <button type="button" class="wbo-icon-btn wbo-stitch-corner-btn" data-action-swap title="互换两栏世界书" aria-label="互换">
            <i class="fa-solid fa-right-left" aria-hidden="true"></i>
        </button>
        <button type="button" class="wbo-icon-btn wbo-stitch-corner-btn" data-action-new-book title="新建空白目标世界书" aria-label="新建目标书">
            <i class="fa-solid fa-file-circle-plus" aria-hidden="true"></i>
        </button>
        <button type="button" class="wbo-icon-btn wbo-stitch-corner-btn" data-action-undo title="撤回上次缝合" aria-label="撤回" disabled>
            <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
        </button>
    `;
    if (headerActions) {
        headerActions.insertBefore(cornerTools, closeBtn);
    }

    const root = modal.querySelector('.wbo-stitch-root');
    const stage = modal.querySelector('[data-stitch-stage]');

    let activeDragAbort = null;
    const attachedSelects = new Set();

    const detachAllGroupedSelects = () => {
        for (const sel of attachedSelects) {
            try { closeGroupedSelectControl(sel); } catch { /* ignore */ }
        }
        attachedSelects.clear();
    };

    const cancelActiveWork = () => {
        detachAllGroupedSelects();
        if (activeDragAbort) {
            activeDragAbort();
            activeDragAbort = null;
        }
        if (state.dedupSignal) {
            state.dedupSignal.cancelled = true;
            state.dedupSignal = null;
        }
        state.dedupScanning = false;
    };

    modal.querySelectorAll('.wbo-modal-close').forEach((btn) => {
        btn.addEventListener('click', cancelActiveWork);
    });

    function syncCornerToolsState() {
        const isStitch = state.activeTab === 'stitch';
        cornerTools.hidden = !isStitch;
        const undoBtn = cornerTools.querySelector('[data-action-undo]');
        if (undoBtn) {
            undoBtn.disabled = state.undoStack.length === 0 || state.stitchBusy;
            undoBtn.title = state.undoStack.length > 0
                ? `撤回上次缝合（可撤回 ${state.undoStack.length} 次）`
                : '暂无可撤回的缝合';
        }
        const optBtn = cornerTools.querySelector('[data-action-toggle-opts]');
        if (optBtn) {
            optBtn.classList.toggle('is-active', state.optionsOpen || state.statusFilter !== 'all');
        }
    }

    function captureScrollPositions() {
        const leftList = stage.querySelector('[data-pane-list="left"]');
        const rightList = stage.querySelector('[data-pane-list="right"]');
        const dedupBody = stage.querySelector('.wbo-dedup-body');
        return {
            leftTop: leftList ? leftList.scrollTop : 0,
            rightTop: rightList ? rightList.scrollTop : 0,
            dedupTop: dedupBody ? dedupBody.scrollTop : 0,
        };
    }

    function restoreScrollPositions(saved) {
        if (!saved) return;
        const leftList = stage.querySelector('[data-pane-list="left"]');
        const rightList = stage.querySelector('[data-pane-list="right"]');
        const dedupBody = stage.querySelector('.wbo-dedup-body');
        if (leftList && saved.leftTop > 0) leftList.scrollTop = saved.leftTop;
        if (rightList && saved.rightTop > 0) rightList.scrollTop = saved.rightTop;
        if (dedupBody && saved.dedupTop > 0) dedupBody.scrollTop = saved.dedupTop;
    }

    function recomputeAlignment() {
        const aligned = alignWorldbookEntriesForStitch(state.leftRawEntries, state.rightRawEntries);
        state.leftItems = aligned.leftItems;
        state.rightItems = aligned.rightItems;
        state.summary = aligned.summary;
        const leftValid = new Set(state.leftItems.map((e) => e.uid));
        const rightValid = new Set(state.rightItems.map((e) => e.uid));
        for (const uid of [...state.leftSelected]) {
            if (!leftValid.has(uid)) state.leftSelected.delete(uid);
        }
        for (const uid of [...state.rightSelected]) {
            if (!rightValid.has(uid)) state.rightSelected.delete(uid);
        }
        for (const uid of [...state.leftExpanded]) {
            if (!leftValid.has(uid)) state.leftExpanded.delete(uid);
        }
        for (const uid of [...state.rightExpanded]) {
            if (!rightValid.has(uid)) state.rightExpanded.delete(uid);
        }
    }

    async function loadSide(side, bookName) {
        const clean = String(bookName ?? '').trim();
        if (side === 'left') {
            state.leftBook = clean;
            state.leftSelected.clear();
            state.leftExpanded.clear();
            state.loadingLeft = Boolean(clean);
        } else {
            state.rightBook = clean;
            state.rightSelected.clear();
            state.rightExpanded.clear();
            state.loadingRight = Boolean(clean);
        }
        render();

        if (!clean) {
            if (side === 'left') {
                state.leftRawEntries = [];
                state.loadingLeft = false;
            } else {
                state.rightRawEntries = [];
                state.loadingRight = false;
            }
            recomputeAlignment();
            render();
            return;
        }

        const res = await fetchWorldbookEntriesForStitch(clean);
        if ((side === 'left' && state.leftBook !== clean) || (side === 'right' && state.rightBook !== clean)) {
            return;
        }
        if (side === 'left') {
            state.loadingLeft = false;
            state.leftRawEntries = res.ok ? res.entries : [];
        } else {
            state.loadingRight = false;
            state.rightRawEntries = res.ok ? res.entries : [];
        }
        if (!res.ok) {
            showToast('error', res.error || `读取「${clean}」失败`);
        }
        recomputeAlignment();
        render();
    }

    function filterEntriesForPane(items, query) {
        const needle = String(query ?? '').trim().toLowerCase();
        return items.filter((item) => {
            if (state.statusFilter !== 'all' && item.stitchStatus !== state.statusFilter) return false;
            if (!needle) return true;
            const title = String(item.title || '').toLowerCase();
            const keys = Array.isArray(item.keys) ? item.keys.join(' ').toLowerCase() : '';
            const content = String(item.content || '').toLowerCase();
            return title.includes(needle) || keys.includes(needle) || content.includes(needle);
        });
    }

    async function toggleEntryEnabledInPlace(side, uid, switchBtn) {
        const bookName = side === 'left' ? state.leftBook : state.rightBook;
        const rawList = side === 'left' ? state.leftRawEntries : state.rightRawEntries;
        const items = side === 'left' ? state.leftItems : state.rightItems;
        const entry = items.find((e) => e.uid === uid);
        const rawEntry = rawList.find((e) => String(e.uid) === uid);
        if (!bookName || !entry) return;

        const nextDisabled = !entry.disabled;
        const nextEnabled = !nextDisabled;
        if (switchBtn) switchBtn.disabled = true;

        const res = await saveWorldbookEntryPatch(bookName, uid, { disable: nextDisabled });
        if (switchBtn) switchBtn.disabled = false;
        if (!res.ok) {
            showToast('error', res.error || '切换条目开关失败');
            return;
        }

        entry.disabled = nextDisabled;
        if (rawEntry) rawEntry.disabled = nextDisabled;

        // Update DOM in place so scroll position NEVER jumps
        const row = switchBtn?.closest('.wbo-stitch-entry-row');
        if (row) {
            row.classList.toggle('is-on', nextEnabled);
            row.classList.toggle('is-off', nextDisabled);
        }
        if (switchBtn) {
            switchBtn.setAttribute('aria-checked', nextEnabled ? 'true' : 'false');
        }
    }

    async function saveInlineEdit(side, uid, contentValue) {
        const bookName = side === 'left' ? state.leftBook : state.rightBook;
        const rawList = side === 'left' ? state.leftRawEntries : state.rightRawEntries;
        const rawEntry = rawList.find((e) => String(e.uid) === uid);
        if (!bookName || !rawEntry) return;
        const res = await saveWorldbookEntryPatch(bookName, uid, { content: contentValue });
        if (!res.ok) {
            showToast('error', res.error || '保存正文失败');
            return;
        }
        rawEntry.content = contentValue;
        state.editingKeys.delete(`${side}:${uid}`);
        recomputeAlignment();
        showToast('success', '已保存条目正文');
        render({ preserveScroll: true });
    }

    async function performStitch(direction, uids, { insertBeforeUid = null } = {}) {
        if (state.stitchBusy) return;
        const srcBook = direction === 'left-to-right' ? state.leftBook : state.rightBook;
        const dstBook = direction === 'left-to-right' ? state.rightBook : state.leftBook;
        if (!srcBook || !dstBook) {
            showToast('warning', '请先在两栏都选择世界书');
            return;
        }
        if (srcBook === dstBook) {
            showToast('warning', '两栏不能选择同一本世界书');
            return;
        }
        const cleanUids = [...new Set((uids || []).map((u) => String(u)))];
        if (cleanUids.length === 0) return;

        state.stitchBusy = true;
        syncCornerToolsState();
        const res = await stitchWorldbookEntriesDirect(srcBook, cleanUids, dstBook, {
            skipIdentical: state.skipIdentical,
            conflictMode: state.conflictMode,
            insertBeforeUid,
        });
        state.stitchBusy = false;

        if (!res.ok) {
            showToast('error', res.error || '缝合失败');
            syncCornerToolsState();
            return;
        }

        const { addedCount, overwrittenCount, skippedCount, changedCount } = res.summary || {};
        if (res.undoRecord && changedCount > 0) {
            state.undoStack.push(res.undoRecord);
            if (state.undoStack.length > 20) state.undoStack.shift();
        }
        if (direction === 'left-to-right') state.leftSelected.clear();
        else state.rightSelected.clear();

        if (changedCount === 0) {
            showToast('info', `未写入新条目（跳过 ${skippedCount || 0} 条相同正文）`);
            render({ preserveScroll: true });
        } else {
            const parts = [];
            if (addedCount > 0) parts.push(`新增 ${addedCount} 条`);
            if (overwrittenCount > 0) parts.push(`覆盖 ${overwrittenCount} 条`);
            if (skippedCount > 0) parts.push(`跳过相同 ${skippedCount} 条`);
            showToast('success', `已缝合至「${dstBook}」：${parts.join('，')}`);
            const targetSide = direction === 'left-to-right' ? 'right' : 'left';
            const scrollSaved = captureScrollPositions();
            const reload = await fetchWorldbookEntriesForStitch(dstBook);
            if (reload.ok) {
                if (targetSide === 'left') state.leftRawEntries = reload.entries;
                else state.rightRawEntries = reload.entries;
                recomputeAlignment();
            }
            render({ preserveScroll: false });
            restoreScrollPositions(scrollSaved);
        }
    }

    async function performUndo() {
        if (state.stitchBusy || state.undoStack.length === 0) return;
        const record = state.undoStack[state.undoStack.length - 1];
        state.stitchBusy = true;
        syncCornerToolsState();
        const res = await undoWorldbookStitchDirect(record);
        state.stitchBusy = false;
        if (!res.ok) {
            showToast('error', res.error || '撤回失败');
            syncCornerToolsState();
            return;
        }
        state.undoStack.pop();
        showToast('success', `已撤回对「${record.targetWorldName}」的上次缝合`);
        const scrollSaved = captureScrollPositions();
        if (state.leftBook === record.targetWorldName) {
            const r = await fetchWorldbookEntriesForStitch(state.leftBook);
            if (r.ok) state.leftRawEntries = r.entries;
        } else if (state.rightBook === record.targetWorldName) {
            const r = await fetchWorldbookEntriesForStitch(state.rightBook);
            if (r.ok) state.rightRawEntries = r.entries;
        }
        recomputeAlignment();
        render({ preserveScroll: false });
        restoreScrollPositions(scrollSaved);
    }

    async function handleCreateTargetBook() {
        const name = await openInlineTextPrompt({
            title: '新建空白世界书',
            label: '输入新世界书名称（创建后自动载入第二栏作为缝合目标）：',
            placeholder: '例如：我的缝合汇总书',
            confirmText: '创建并载入',
        });
        if (!name || !String(name).trim()) return;
        const res = await createEmptyWorldbookDirect(name);
        if (!res.ok) {
            showToast('error', res.error || '新建世界书失败');
            return;
        }
        showToast('success', `已创建空白世界书「${res.worldName}」`);
        if (typeof _callbacks.onRefresh === 'function') _callbacks.onRefresh();
        await loadSide('right', res.worldName);
    }

    async function startDedupScan() {
        if (state.dedupScanning) {
            cancelActiveWork();
            render();
            return;
        }
        const names = allWorldNames();
        const metaMap = buildBookSafetyMetaMap(names);
        state.dedupMetaMap = metaMap;
        const targets = state.dedupSkipCharBooks
            ? names.filter((n) => (metaMap.get(n)?.charCount || 0) === 0)
            : names;
        if (targets.length < 2) {
            showToast('info', '可扫描的世界书少于 2 本');
            return;
        }

        const signal = { cancelled: false };
        state.dedupSignal = signal;
        state.dedupScanning = true;
        state.dedupSelectedDelete.clear();
        state.dedupProgress = { done: 0, total: targets.length, currentName: '' };
        render();

        const scanRes = await scanWorldbookFingerprintsStream({
            worldNames: targets,
            concurrency: 2,
            yieldMs: 12,
            signal,
            onProgress: ({ done, total, currentName }) => {
                state.dedupProgress = { done, total, currentName };
                const barFill = stage.querySelector('[data-dedup-progress-fill]');
                const barText = stage.querySelector('[data-dedup-progress-text]');
                if (barFill) {
                    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
                    barFill.style.width = `${pct}%`;
                }
                if (barText) {
                    barText.textContent = `已扫描 ${done} / ${total} 本 · ${currentName}`;
                }
            },
        });

        state.dedupScanning = false;
        state.dedupSignal = null;

        if (scanRes.cancelled) {
            showToast('info', '已停止扫描');
            render();
            return;
        }

        for (const fp of scanRes.fingerprints) {
            const meta = metaMap.get(fp.worldName) || {};
            meta.entryCount = fp.entryCount;
            meta.totalChars = fp.totalChars;
            metaMap.set(fp.worldName, meta);
        }

        state.dedupResult = detectDuplicateWorldbooks(scanRes.fingerprints, {
            similarityThreshold: state.dedupThreshold,
        });
        render();
    }

    function openPairInStitchTab(bookA, bookB) {
        state.activeTab = 'stitch';
        root.dataset.activeTab = 'stitch';
        modal.querySelectorAll('[data-stitch-tab]').forEach((btn) => {
            const isActive = btn.getAttribute('data-stitch-tab') === 'stitch';
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        });
        syncCornerToolsState();
        Promise.all([loadSide('left', bookA), loadSide('right', bookB)]);
    }

    // -------------------------------------------------------------------------
    // Direct row drag-and-drop (desktop >6px mouse drag; iOS 260ms long-press)
    // -------------------------------------------------------------------------
    function startRowPointerDrag(ev, rowEl, sourceSide, anchorUid) {
        if (state.stitchBusy) return;
        const targetSide = sourceSide === 'left' ? 'right' : 'left';
        const srcBook = sourceSide === 'left' ? state.leftBook : state.rightBook;
        const dstBook = targetSide === 'left' ? state.leftBook : state.rightBook;

        const isTouch = ev.pointerType === 'touch' || ev.pointerType === 'pen';
        const srcItems = sourceSide === 'left' ? state.leftItems : state.rightItems;
        const srcSelected = sourceSide === 'left' ? state.leftSelected : state.rightSelected;
        const dragUids = srcSelected.has(anchorUid)
            ? srcItems.filter((item) => srcSelected.has(item.uid)).map((item) => item.uid)
            : [anchorUid];
        if (dragUids.length === 0) return;

        const anchorItem = srcItems.find((i) => i.uid === anchorUid);
        const startX = ev.clientX;
        const startY = ev.clientY;
        const pointerId = ev.pointerId;
        let lastX = startX;
        let lastY = startY;
        let dragging = false;
        let holdTimer = 0;
        let ghost = null;
        let dropMarker = null;
        let currentDrop = null;

        const targetPane = stage.querySelector(`[data-stitch-pane="${targetSide}"]`);
        const targetList = stage.querySelector(`[data-pane-list="${targetSide}"]`);

        const clearDropVisuals = () => {
            if (targetPane) targetPane.classList.remove('is-drop-target');
            if (dropMarker) {
                dropMarker.remove();
                dropMarker = null;
            }
            currentDrop = null;
        };

        const swallowNextClick = () => {
            const onClick = (clickEv) => {
                try {
                    clickEv.preventDefault();
                    clickEv.stopPropagation();
                } catch { /* ignore */ }
                document.removeEventListener('click', onClick, true);
            };
            document.addEventListener('click', onClick, true);
            setTimeout(() => document.removeEventListener('click', onClick, true), 500);
        };

        const blockTouchScroll = (touchEv) => {
            if (dragging) {
                try { touchEv.preventDefault(); } catch { /* ignore */ }
            }
        };

        const cleanup = () => {
            if (holdTimer) {
                clearTimeout(holdTimer);
                holdTimer = 0;
            }
            activeDragAbort = null;
            root.classList.remove('is-dragging');
            document.body?.classList?.remove('wbo-stitch-dragging-lock');
            clearDropVisuals();
            if (ghost) {
                ghost.remove();
                ghost = null;
            }
            stage.querySelectorAll('.wbo-stitch-entry-row.is-dragging-source').forEach((el) => {
                el.classList.remove('is-dragging-source');
            });
            try {
                if (rowEl.hasPointerCapture?.(pointerId)) rowEl.releasePointerCapture(pointerId);
            } catch { /* ignore */ }
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onCancel, true);
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('touchmove', blockTouchScroll, { capture: true });
        };
        activeDragAbort = cleanup;

        const computeDropInTarget = (clientX, clientY) => {
            if (!targetPane || !targetList) return null;
            const paneRect = targetPane.getBoundingClientRect();
            const inPane = clientX >= paneRect.left && clientX <= paneRect.right &&
                clientY >= paneRect.top && clientY <= paneRect.bottom;
            if (!inPane) return null;

            const listRect = targetList.getBoundingClientRect();
            const edge = 28;
            if (clientY < listRect.top + edge) targetList.scrollTop -= 10;
            else if (clientY > listRect.bottom - edge) targetList.scrollTop += 10;

            const wraps = [...targetList.querySelectorAll('.wbo-stitch-entry-wrap[data-entry-uid]')];
            let insertBeforeUid = null;
            let markerTop = 4;

            if (wraps.length === 0) {
                markerTop = 8;
            } else {
                let matched = false;
                for (const wrap of wraps) {
                    const r = wrap.getBoundingClientRect();
                    const mid = r.top + r.height / 2;
                    if (clientY < mid) {
                        insertBeforeUid = wrap.getAttribute('data-entry-uid');
                        markerTop = Math.max(0, r.top - listRect.top + targetList.scrollTop - 2);
                        matched = true;
                        break;
                    }
                }
                if (!matched) {
                    const lastRect = wraps[wraps.length - 1].getBoundingClientRect();
                    insertBeforeUid = null;
                    markerTop = Math.max(4, lastRect.bottom - listRect.top + targetList.scrollTop + 2);
                }
            }
            return { insertBeforeUid, markerTop };
        };

        const armDrag = () => {
            holdTimer = 0;
            if (dragging) return;
            if (!srcBook || !dstBook || srcBook === dstBook) {
                cleanup();
                showToast('info', '请先在另一栏选择目标世界书，再拖动条目缝合');
                return;
            }
            dragging = true;
            swallowNextClick();
            root.classList.add('is-dragging');
            document.body?.classList?.add('wbo-stitch-dragging-lock');
            try { window.getSelection?.()?.removeAllRanges?.(); } catch { /* ignore */ }
            try { rowEl.setPointerCapture?.(pointerId); } catch { /* ignore */ }
            if (isTouch) {
                window.addEventListener('touchmove', blockTouchScroll, { capture: true, passive: false });
            }

            const dragSet = new Set(dragUids);
            stage.querySelectorAll(`[data-pane-list="${sourceSide}"] .wbo-stitch-entry-wrap[data-entry-uid]`).forEach((wrap) => {
                if (dragSet.has(wrap.getAttribute('data-entry-uid'))) {
                    wrap.querySelector('.wbo-stitch-entry-row')?.classList.add('is-dragging-source');
                }
            });
            ghost = document.createElement('div');
            ghost.className = 'wbo-stitch-drag-ghost';
            ghost.textContent = dragUids.length > 1
                ? `拖动 ${dragUids.length} 条 → 松手缝合到另一栏`
                : `拖动：${anchorItem?.title || '条目'}`;
            ghost.style.left = `${lastX + 12}px`;
            ghost.style.top = `${lastY - 20}px`;
            document.body.appendChild(ghost);
        };

        if (isTouch) {
            holdTimer = setTimeout(armDrag, 260);
        }

        const onMove = (moveEv) => {
            if (moveEv.pointerId !== pointerId) return;
            lastX = moveEv.clientX;
            lastY = moveEv.clientY;
            const dist = Math.hypot(lastX - startX, lastY - startY);
            if (!dragging) {
                if (isTouch) {
                    if (dist > 8) cleanup();
                    return;
                }
                if (dist < 6) return;
                armDrag();
                if (!dragging) return;
            }
            if (!isTouch) moveEv.preventDefault();
            if (ghost) {
                ghost.style.left = `${lastX + 12}px`;
                ghost.style.top = `${lastY - 20}px`;
            }
            const drop = computeDropInTarget(lastX, lastY);
            if (!drop) {
                clearDropVisuals();
                return;
            }
            if (targetPane) targetPane.classList.add('is-drop-target');
            if (!dropMarker && targetList) {
                dropMarker = document.createElement('div');
                dropMarker.className = 'wbo-stitch-drop-marker';
                targetList.appendChild(dropMarker);
            }
            if (dropMarker) {
                dropMarker.style.top = `${drop.markerTop}px`;
            }
            currentDrop = { insertBeforeUid: drop.insertBeforeUid };
        };

        const onUp = (upEv) => {
            if (upEv.pointerId !== pointerId) return;
            const drop = dragging ? currentDrop : null;
            cleanup();
            if (drop) {
                const dir = sourceSide === 'left' ? 'left-to-right' : 'right-to-left';
                performStitch(dir, dragUids, { insertBeforeUid: drop.insertBeforeUid });
            }
        };

        const onCancel = (cancelEv) => {
            if (cancelEv.pointerId !== pointerId) return;
            cleanup();
        };

        const onKeyDown = (keyEv) => {
            if (keyEv.key === 'Escape') cleanup();
        };

        window.addEventListener('pointermove', onMove, { capture: true, passive: false });
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
        window.addEventListener('keydown', onKeyDown, true);
    }

    // -------------------------------------------------------------------------
    // Inline accordion entry card rendering (ported from user-persona-picker)
    // -------------------------------------------------------------------------
    function renderInlinePanelHtml(side, entry) {
        const key = `${side}:${entry.uid}`;
        const otherItems = side === 'left' ? state.rightItems : state.leftItems;
        const counterpart = entry.counterpartUid
            ? otherItems.find((e) => e.uid === entry.counterpartUid) || null
            : null;
        const canDiff = Boolean(counterpart && entry.stitchStatus === 'modified');
        const showDiff = canDiff && state.diffModeKeys.has(key);
        const isEditing = state.editingKeys.has(key);

        const keysText = Array.isArray(entry.keys) && entry.keys.length > 0
            ? entry.keys.join(', ')
            : (entry.constant ? '常驻（无关键词）' : '无关键词');

        let bodyContentHtml = '';
        if (isEditing) {
            bodyContentHtml = `
                <textarea class="wbo-stitch-inline-textarea" spellcheck="false" data-inline-textarea="${esc(key)}">${esc(entry.content || '')}</textarea>
                <div class="wbo-stitch-inline-foot">
                    <button type="button" class="wbo-btn wbo-stitch-btn" data-inline-edit-cancel="${esc(key)}">取消</button>
                    <button type="button" class="wbo-btn wbo-stitch-btn wbo-btn-primary" data-inline-edit-save="${esc(side)}" data-uid="${esc(entry.uid)}">保存正文</button>
                </div>
            `;
        } else if (showDiff) {
            const leftText = side === 'left' ? entry.content : counterpart.content;
            const rightText = side === 'left' ? counterpart.content : entry.content;
            const diffLines = computeLineDiff(leftText, rightText).slice(0, 200);
            bodyContentHtml = `
                <div class="wbo-stitch-inline-diff">
                    ${diffLines.map((line) => {
                        const sign = line.type === 'add' ? '+' : (line.type === 'del' ? '-' : ' ');
                        return `<div class="wbo-diff-line is-${line.type}"><span class="wbo-diff-sign">${sign}</span><span class="wbo-diff-text">${esc(line.text || ' ')}</span></div>`;
                    }).join('')}
                </div>
            `;
        } else {
            bodyContentHtml = `<pre class="wbo-stitch-inline-pre">${esc(entry.content || '（空正文）')}</pre>`;
        }

        return `
            <div class="wbo-stitch-inline-panel" data-inline-panel="${esc(key)}">
                <div class="wbo-stitch-inline-meta">
                    <span>关键词：${esc(keysText)} · 顺序 ${entry.order ?? 100} · ${String(entry.content || '').length} 字</span>
                    <div class="wbo-stitch-inline-tools">
                        ${canDiff && !isEditing ? `<button type="button" class="wbo-link-btn" data-inline-toggle-diff="${esc(key)}">${showDiff ? '看原文' : '看差异'}</button>` : ''}
                        ${!isEditing ? `<button type="button" class="wbo-link-btn" data-inline-edit-open="${esc(key)}">编辑</button>` : ''}
                    </div>
                </div>
                ${bodyContentHtml}
            </div>
        `;
    }

    function renderPaneListHtml(side) {
        const isLeft = side === 'left';
        const bookName = isLeft ? state.leftBook : state.rightBook;
        const items = isLeft ? state.leftItems : state.rightItems;
        const loading = isLeft ? state.loadingLeft : state.loadingRight;
        const selected = isLeft ? state.leftSelected : state.rightSelected;
        const expanded = isLeft ? state.leftExpanded : state.rightExpanded;
        const query = isLeft ? state.leftQuery : state.rightQuery;
        const visible = filterEntriesForPane(items, query);

        if (loading) return '<div class="wbo-empty-state">正在读取条目...</div>';
        if (!bookName) return `<div class="wbo-empty-state">选择${isLeft ? '第一本' : '第二本'}世界书（支持分组选书）</div>`;
        if (visible.length === 0) return '<div class="wbo-empty-state">没有条目（可直接把另一栏条目拖进来）</div>';

        return visible.map((entry) => {
            const checked = selected.has(entry.uid);
            const isExpanded = expanded.has(entry.uid);
            const enabled = !entry.disabled;
            const dotClass = entry.constant ? 'constant' : 'selective';
            const snippet = String(entry.content || '').replace(/\s+/g, ' ').trim().slice(0, 64);

            return `
                <div class="wbo-stitch-entry-wrap${isExpanded ? ' is-expanded' : ''}" data-entry-wrap="${side}" data-entry-uid="${esc(entry.uid)}">
                    <div class="wbo-stitch-entry-row ${enabled ? 'is-on' : 'is-off'}${checked ? ' is-checked' : ''}" data-stitch-row="${side}" data-entry-uid="${esc(entry.uid)}">
                        <label class="wbo-stitch-row-check" title="勾选以批量拖动">
                            <input type="checkbox" class="wbo-stitch-checkbox" data-entry-check="${side}" value="${esc(entry.uid)}" ${checked ? 'checked' : ''}>
                        </label>
                        <button type="button" class="wbo-stitch-entry-main" data-toggle-expand="${side}" data-uid="${esc(entry.uid)}">
                            <span class="wbo-stitch-chev" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>
                            <span class="wbo-stitch-dot ${dotClass}" title="${entry.constant ? '蓝灯常驻' : '绿灯触发'}"></span>
                            <div class="wbo-stitch-entry-text">
                                <div class="wbo-stitch-entry-title-row">
                                    <span class="wbo-stitch-entry-name">${esc(entry.title)}</span>
                                    ${formatEntryStatusBadgeHtml(entry)}
                                </div>
                                <div class="wbo-stitch-entry-preview">${esc(snippet || '空正文')}</div>
                            </div>
                        </button>
                        <button type="button" class="wbo-stitch-switch" role="switch" aria-checked="${enabled ? 'true' : 'false'}" data-entry-switch="${side}" data-uid="${esc(entry.uid)}" title="${enabled ? '点击关闭此条目' : '点击开启此条目'}"></button>
                    </div>
                    ${isExpanded ? renderInlinePanelHtml(side, entry) : ''}
                </div>
            `;
        }).join('');
    }

    function renderPaneSelectionBarHtml(side) {
        const selected = side === 'left' ? state.leftSelected : state.rightSelected;
        if (selected.size === 0) return '';
        return `
            <div class="wbo-stitch-sel-bar" data-pane-sel-bar="${side}">
                <span>已选 <strong>${selected.size}</strong> 条 · 按住任意一条拖到另一栏批量缝合</span>
                <div class="wbo-stitch-sel-links">
                    <button type="button" class="wbo-link-btn" data-select-only="${side}">选独有</button>
                    <button type="button" class="wbo-link-btn" data-select-clear="${side}">清空</button>
                </div>
            </div>
        `;
    }

    function renderPaneHtml(side, worldList) {
        const isLeft = side === 'left';
        const bookName = isLeft ? state.leftBook : state.rightBook;
        const query = isLeft ? state.leftQuery : state.rightQuery;

        return `
            <section class="wbo-stitch-pane" data-stitch-pane="${side}">
                <div class="wbo-stitch-pane-head">
                    <div class="wbo-stitch-book-wrap">
                        <select class="wbo-select wbo-stitch-book-select" data-book-select="${side}" aria-label="${isLeft ? '选择第一本世界书' : '选择第二本世界书'}">
                            <option value="">选择世界书</option>
                            ${worldList.map((n) => `<option value="${esc(n)}"${n === bookName ? ' selected' : ''}>${esc(n)}</option>`).join('')}
                        </select>
                    </div>
                    <input type="search" class="wbo-input wbo-stitch-filter-input" data-pane-search="${side}" value="${esc(query)}" placeholder="搜条目..." autocomplete="off" spellcheck="false">
                </div>
                <div class="wbo-stitch-list" data-pane-list="${side}">
                    ${renderPaneListHtml(side)}
                </div>
                <div class="wbo-stitch-sel-slot" data-pane-sel-slot="${side}">
                    ${renderPaneSelectionBarHtml(side)}
                </div>
            </section>
        `;
    }

    function renderOptionsPopoverHtml() {
        if (!state.optionsOpen) return '';
        const s = state.summary;
        return `
            <div class="wbo-stitch-opts-popover" data-stitch-opts-popover>
                <div class="wbo-stitch-opt-item">
                    <span>条目筛选</span>
                    <select class="wbo-select wbo-stitch-policy-select" data-status-filter-select>
                        <option value="all"${state.statusFilter === 'all' ? ' selected' : ''}>全部 (${s.totalLeft}/${s.totalRight})</option>
                        <option value="only"${state.statusFilter === 'only' ? ' selected' : ''}>仅独有 (${s.onlyLeft}/${s.onlyRight})</option>
                        <option value="modified"${state.statusFilter === 'modified' ? ' selected' : ''}>有差异 (${s.modified})</option>
                        <option value="same"${state.statusFilter === 'same' ? ' selected' : ''}>相同 (${s.same})</option>
                    </select>
                </div>
                <div class="wbo-stitch-opt-item">
                    <span>同名处理</span>
                    <select class="wbo-select wbo-stitch-policy-select" data-opt-conflict-mode>
                        <option value="copy"${state.conflictMode === 'copy' ? ' selected' : ''}>新建编号副本</option>
                        <option value="overwrite"${state.conflictMode === 'overwrite' ? ' selected' : ''}>覆盖目标条目</option>
                    </select>
                </div>
                <label class="wbo-stitch-opt-check">
                    <input type="checkbox" class="wbo-stitch-checkbox" data-opt-skip-identical ${state.skipIdentical ? 'checked' : ''}>
                    <span>拖入时跳过完全相同的正文</span>
                </label>
            </div>
        `;
    }

    function renderStitchTabHtml() {
        const worldList = allWorldNames();
        return `
            ${renderOptionsPopoverHtml()}
            <div class="wbo-stitch-panes">
                ${renderPaneHtml('left', worldList)}
                ${renderPaneHtml('right', worldList)}
            </div>
        `;
    }

    function renderBookSafetyBadges(bookName, isRecommendedKeep = false) {
        const meta = state.dedupMetaMap.get(bookName) || {};
        const badges = [];
        if (isRecommendedKeep) badges.push('<span class="wbo-stitch-badge is-keep">推荐保留</span>');
        if (meta.isGlobal) badges.push('<span class="wbo-stitch-badge is-warn">已全局</span>');
        if (meta.boundCount > 0) badges.push(`<span class="wbo-stitch-badge is-warn">绑定 ${meta.boundCount}</span>`);
        if (meta.isPinned) badges.push('<span class="wbo-stitch-badge is-same">已收藏</span>');
        if (Number.isFinite(meta.entryCount)) badges.push(`<span class="wbo-subtle-tip">${meta.entryCount} 条</span>`);
        return badges.join(' ');
    }

    function renderDedupTabHtml() {
        const res = state.dedupResult;
        const pct = state.dedupProgress.total > 0
            ? Math.round((state.dedupProgress.done / state.dedupProgress.total) * 100)
            : 0;
        const selectedArr = [...state.dedupSelectedDelete];
        const riskySelectedCount = selectedArr.filter((name) => {
            const m = state.dedupMetaMap.get(name) || {};
            return m.isGlobal || m.boundCount > 0;
        }).length;

        let contentHtml = '';
        if (!res && !state.dedupScanning) {
            contentHtml = `
                <div class="wbo-empty-state wbo-dedup-intro">
                    <p>流式扫描本地世界书，快速找出冗余副本与相似扩展包：</p>
                    <ul>
                        <li><strong>完全一致</strong>：正文 100% 相同，一键勾选安全冗余副本批量删除；</li>
                        <li><strong>高度相似 / 包含关系</strong>：新版旧版、大合集包含小包，一键载入双栏缝合；</li>
                        <li><strong>疑似同名变体</strong>：去 <code>(1)</code> / <code>副本</code> / <code>v2</code> 后同名的多版本世界书。</li>
                    </ul>
                </div>
            `;
        } else if (res) {
            const totalFindings = res.exactGroups.length + res.similarPairs.length + res.nameVariantGroups.length;
            if (totalFindings === 0) {
                contentHtml = `<div class="wbo-empty-state">已扫描 ${res.scannedCount} 本世界书，未发现重复或高度相似的世界书。</div>`;
            } else {
                const exactHtml = res.exactGroups.length === 0 ? '' : `
                    <div class="wbo-dedup-section">
                        <div class="wbo-dedup-sec-head">
                            <strong>完全一致（${res.exactGroups.length} 组）</strong>
                            <button type="button" class="wbo-btn wbo-stitch-btn" data-dedup-auto-select>勾选全部建议删除项</button>
                        </div>
                        ${res.exactGroups.map((g) => {
                            const keep = chooseRecommendedKeepBook(g.books, state.dedupMetaMap);
                            const pairA = keep;
                            const pairB = g.books.find((n) => n !== keep) || g.books[1] || '';
                            return `
                                <div class="wbo-dedup-card">
                                    <div class="wbo-dedup-card-head">
                                        <span>${g.books.length} 本完全相同 · ${g.entryCount} 条</span>
                                        ${pairA && pairB ? `<button type="button" class="wbo-link-btn" data-open-stitch-pair="${esc(JSON.stringify([pairA, pairB]))}">双栏对比</button>` : ''}
                                    </div>
                                    <div class="wbo-dedup-book-list">
                                        ${g.books.map((name) => `
                                            <label class="wbo-dedup-book-row">
                                                <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-del-check value="${esc(name)}" ${state.dedupSelectedDelete.has(name) ? 'checked' : ''}>
                                                <span class="wbo-dedup-book-name">${esc(name)}</span>
                                                <span class="wbo-dedup-book-badges">${renderBookSafetyBadges(name, name === keep)}</span>
                                            </label>
                                        `).join('')}
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                `;

                const similarHtml = res.similarPairs.length === 0 ? '' : `
                    <div class="wbo-dedup-section">
                        <div class="wbo-dedup-sec-head">
                            <strong>高度相似 / 包含关系（${res.similarPairs.length} 对）</strong>
                        </div>
                        ${res.similarPairs.map((p) => {
                            const simPct = Math.round(p.jaccard * 100);
                            const containPct = Math.round(p.containment * 100);
                            const relationLabel = p.kind === 'contains-b'
                                ? `前者包含后者 (${containPct}%)`
                                : (p.kind === 'contains-a' ? `后者包含前者 (${containPct}%)` : `相似度 ${simPct}%`);
                            return `
                                <div class="wbo-dedup-card">
                                    <div class="wbo-dedup-card-head">
                                        <span>${esc(relationLabel)} · 共同 ${p.sharedCount} 条</span>
                                        <button type="button" class="wbo-btn wbo-stitch-btn wbo-btn-primary" data-open-stitch-pair="${esc(JSON.stringify([p.bookA, p.bookB]))}">去缝合</button>
                                    </div>
                                    <div class="wbo-dedup-book-list">
                                        ${[p.bookA, p.bookB].map((name) => `
                                            <label class="wbo-dedup-book-row">
                                                <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-del-check value="${esc(name)}" ${state.dedupSelectedDelete.has(name) ? 'checked' : ''}>
                                                <span class="wbo-dedup-book-name">${esc(name)}</span>
                                                <span class="wbo-dedup-book-badges">${renderBookSafetyBadges(name, false)}</span>
                                            </label>
                                        `).join('')}
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                `;

                const variantHtml = res.nameVariantGroups.length === 0 ? '' : `
                    <div class="wbo-dedup-section">
                        <div class="wbo-dedup-sec-head">
                            <strong>疑似同名变体（${res.nameVariantGroups.length} 组）</strong>
                        </div>
                        ${res.nameVariantGroups.map((g) => {
                            const names = g.books.map((b) => b.worldName);
                            const keep = chooseRecommendedKeepBook(names, state.dedupMetaMap);
                            return `
                                <div class="wbo-dedup-card">
                                    <div class="wbo-dedup-card-head">
                                        <span>基准名：${esc(g.baseName)}（${g.books.length} 本）</span>
                                        ${names.length >= 2 ? `<button type="button" class="wbo-link-btn" data-open-stitch-pair="${esc(JSON.stringify([names[0], names[1]]))}">对比前两本</button>` : ''}
                                    </div>
                                    <div class="wbo-dedup-book-list">
                                        ${g.books.map((b) => `
                                            <label class="wbo-dedup-book-row">
                                                <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-del-check value="${esc(b.worldName)}" ${state.dedupSelectedDelete.has(b.worldName) ? 'checked' : ''}>
                                                <span class="wbo-dedup-book-name">${esc(b.worldName)}</span>
                                                <span class="wbo-dedup-book-badges">${renderBookSafetyBadges(b.worldName, b.worldName === keep)}</span>
                                            </label>
                                        `).join('')}
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                `;

                contentHtml = `
                    <div class="wbo-dedup-summary-bar">
                        已扫描 ${res.scannedCount} 本 · 完全一致 ${res.exactGroups.length} 组 · 高度相似 ${res.similarPairs.length} 对 · 同名变体 ${res.nameVariantGroups.length} 组
                    </div>
                    ${exactHtml}
                    ${similarHtml}
                    ${variantHtml}
                `;
            }
        }

        return `
            <div class="wbo-dedup-toolbar">
                <select class="wbo-select wbo-stitch-policy-select" data-dedup-threshold aria-label="相似度阈值" ${state.dedupScanning ? 'disabled' : ''}>
                    <option value="0.5"${state.dedupThreshold === 0.5 ? ' selected' : ''}>相似 ≥ 50%</option>
                    <option value="0.6"${state.dedupThreshold === 0.6 ? ' selected' : ''}>相似 ≥ 60%</option>
                    <option value="0.75"${state.dedupThreshold === 0.75 ? ' selected' : ''}>相似 ≥ 75%</option>
                    <option value="0.9"${state.dedupThreshold === 0.9 ? ' selected' : ''}>相似 ≥ 90%</option>
                </select>
                <label class="wbo-stitch-check-label">
                    <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-skip-char ${state.dedupSkipCharBooks ? 'checked' : ''} ${state.dedupScanning ? 'disabled' : ''}>
                    <span>跳过角色书</span>
                </label>
                <button type="button" class="wbo-btn wbo-stitch-btn ${state.dedupScanning ? 'wbo-btn-danger' : 'wbo-btn-primary'}" data-dedup-start>
                    ${state.dedupScanning ? '停止扫描' : '开始扫描'}
                </button>
            </div>
            ${state.dedupScanning ? `
                <div class="wbo-dedup-progress">
                    <div class="wbo-dedup-progress-track"><div class="wbo-dedup-progress-fill" data-dedup-progress-fill style="width:${pct}%"></div></div>
                    <div class="wbo-subtle-tip" data-dedup-progress-text>已扫描 ${state.dedupProgress.done} / ${state.dedupProgress.total} 本 · ${esc(state.dedupProgress.currentName)}</div>
                </div>
            ` : ''}
            <div class="wbo-dedup-body">${contentHtml}</div>
            ${selectedArr.length > 0 ? `
                <div class="wbo-dedup-footer">
                    <span>已选 <strong>${selectedArr.length}</strong> 本${riskySelectedCount > 0 ? `（<span class="wbo-text-warn">含 ${riskySelectedCount} 本已全局/绑定</span>）` : ''}</span>
                    <div class="wbo-dedup-footer-actions">
                        <button type="button" class="wbo-link-btn" data-dedup-clear-del>清空</button>
                        <button type="button" class="wbo-btn wbo-stitch-btn wbo-btn-danger" data-dedup-exec-del>删除选中 (${selectedArr.length})</button>
                    </div>
                </div>
            ` : ''}
        `;
    }

    function updatePaneSelectionSlot(side) {
        const slot = stage.querySelector(`[data-pane-sel-slot="${side}"]`);
        if (!slot) return;
        slot.innerHTML = renderPaneSelectionBarHtml(side);
        bindPaneSelectionBarEvents(slot);
    }

    function bindPaneSelectionBarEvents(container) {
        container.querySelectorAll('[data-select-only]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-select-only');
                const items = side === 'left' ? state.leftItems : state.rightItems;
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                sel.clear();
                for (const item of items) {
                    if (item.stitchStatus === 'only') sel.add(item.uid);
                }
                const listEl = stage.querySelector(`[data-pane-list="${side}"]`);
                if (listEl) {
                    listEl.querySelectorAll('[data-entry-check]').forEach((cb) => {
                        const on = sel.has(cb.value);
                        cb.checked = on;
                        cb.closest('.wbo-stitch-entry-row')?.classList.toggle('is-checked', on);
                    });
                }
                updatePaneSelectionSlot(side);
            });
        });
        container.querySelectorAll('[data-select-clear]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-select-clear');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                sel.clear();
                const listEl = stage.querySelector(`[data-pane-list="${side}"]`);
                if (listEl) {
                    listEl.querySelectorAll('[data-entry-check]').forEach((cb) => {
                        cb.checked = false;
                        cb.closest('.wbo-stitch-entry-row')?.classList.remove('is-checked');
                    });
                }
                updatePaneSelectionSlot(side);
            });
        });
    }

    function bindInlinePanelEvents(container) {
        container.querySelectorAll('[data-inline-toggle-diff]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-inline-toggle-diff');
                if (state.diffModeKeys.has(key)) state.diffModeKeys.delete(key);
                else state.diffModeKeys.add(key);
                render({ preserveScroll: true });
            });
        });
        container.querySelectorAll('[data-inline-edit-open]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-inline-edit-open');
                state.editingKeys.add(key);
                render({ preserveScroll: true });
            });
        });
        container.querySelectorAll('[data-inline-edit-cancel]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-inline-edit-cancel');
                state.editingKeys.delete(key);
                render({ preserveScroll: true });
            });
        });
        container.querySelectorAll('[data-inline-edit-save]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-inline-edit-save');
                const uid = btn.getAttribute('data-uid');
                const ta = container.querySelector(`[data-inline-textarea="${side}:${uid}"]`);
                if (!ta) return;
                saveInlineEdit(side, uid, ta.value);
            });
        });
    }

    function bindPaneListRowEvents(container) {
        // Checkbox toggles in place -> ZERO scroll jump!
        container.querySelectorAll('[data-entry-check]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const side = cb.getAttribute('data-entry-check');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (cb.checked) sel.add(cb.value);
                else sel.delete(cb.value);
                cb.closest('.wbo-stitch-entry-row')?.classList.toggle('is-checked', cb.checked);
                updatePaneSelectionSlot(side);
            });
        });
        // Real enable/disable toggle switch -> saves to host & updates row class in place!
        container.querySelectorAll('[data-entry-switch]').forEach((sw) => {
            sw.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const side = sw.getAttribute('data-entry-switch');
                const uid = sw.getAttribute('data-uid');
                toggleEntryEnabledInPlace(side, uid, sw);
            });
        });
        // Direct row drag (mouse >6px, iOS 260ms long-press)
        container.querySelectorAll('[data-stitch-row]').forEach((row) => {
            row.addEventListener('pointerdown', (ev) => {
                if (ev.button !== 0 && ev.pointerType === 'mouse') return;
                if (ev.target?.closest?.('.wbo-stitch-row-check, .wbo-stitch-switch, input, textarea')) return;
                const side = row.getAttribute('data-stitch-row');
                const uid = row.getAttribute('data-entry-uid');
                startRowPointerDrag(ev, row, side, uid);
            });
        });
        // Inline accordion expand right beneath the entry -> preserves scroll!
        container.querySelectorAll('[data-toggle-expand]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-toggle-expand');
                const uid = btn.getAttribute('data-uid');
                const expSet = side === 'left' ? state.leftExpanded : state.rightExpanded;
                const wrap = btn.closest('.wbo-stitch-entry-wrap');
                const items = side === 'left' ? state.leftItems : state.rightItems;
                const entry = items.find((e) => e.uid === uid);
                if (!wrap || !entry) return;

                if (expSet.has(uid)) {
                    expSet.delete(uid);
                    wrap.classList.remove('is-expanded');
                    wrap.querySelector('.wbo-stitch-inline-panel')?.remove();
                } else {
                    expSet.add(uid);
                    wrap.classList.add('is-expanded');
                    wrap.insertAdjacentHTML('beforeend', renderInlinePanelHtml(side, entry));
                    const panel = wrap.querySelector('.wbo-stitch-inline-panel');
                    if (panel) bindInlinePanelEvents(panel);
                }
            });
        });
        bindInlinePanelEvents(container);
    }

    function bindStageEvents() {
        if (state.activeTab === 'stitch') {
            stage.querySelectorAll('[data-book-select]').forEach((sel) => {
                sel.addEventListener('change', () => {
                    loadSide(sel.getAttribute('data-book-select'), sel.value);
                });
                try {
                    attachGroupedSelectControl(sel, {
                        placeholder: '选择世界书',
                        collapseCharByDefault: false,
                        diagnosticRole: 'stitch-picker',
                    });
                    attachedSelects.add(sel);
                } catch { /* fall back to native select */ }
            });
            stage.querySelectorAll('[data-pane-search]').forEach((inp) => {
                inp.addEventListener('input', () => {
                    const side = inp.getAttribute('data-pane-search');
                    if (side === 'left') state.leftQuery = inp.value;
                    else state.rightQuery = inp.value;
                    const listEl = stage.querySelector(`[data-pane-list="${side}"]`);
                    if (listEl) {
                        listEl.innerHTML = renderPaneListHtml(side);
                        bindPaneListRowEvents(listEl);
                    }
                });
            });
            stage.querySelector('[data-status-filter-select]')?.addEventListener('change', (e) => {
                state.statusFilter = e.target.value || 'all';
                render({ preserveScroll: true });
            });
            stage.querySelector('[data-opt-skip-identical]')?.addEventListener('change', (e) => {
                state.skipIdentical = Boolean(e.target.checked);
            });
            stage.querySelector('[data-opt-conflict-mode]')?.addEventListener('change', (e) => {
                state.conflictMode = e.target.value === 'overwrite' ? 'overwrite' : 'copy';
            });
            bindPaneListRowEvents(stage);
            bindPaneSelectionBarEvents(stage);
        } else {
            stage.querySelector('[data-dedup-threshold]')?.addEventListener('change', (e) => {
                state.dedupThreshold = Number(e.target.value) || 0.6;
            });
            stage.querySelector('[data-dedup-skip-char]')?.addEventListener('change', (e) => {
                state.dedupSkipCharBooks = Boolean(e.target.checked);
            });
            stage.querySelector('[data-dedup-start]')?.addEventListener('click', startDedupScan);
            stage.querySelector('[data-dedup-auto-select]')?.addEventListener('click', () => {
                if (!state.dedupResult) return;
                let added = 0;
                for (const g of state.dedupResult.exactGroups) {
                    const keep = chooseRecommendedKeepBook(g.books, state.dedupMetaMap);
                    for (const name of g.books) {
                        if (name === keep) continue;
                        const m = state.dedupMetaMap.get(name) || {};
                        if (m.isGlobal || m.boundCount > 0) continue;
                        state.dedupSelectedDelete.add(name);
                        added += 1;
                    }
                }
                showToast('info', added > 0 ? `已勾选 ${added} 本安全冗余副本（已自动跳过已全局/绑定书）` : '没有可安全自动勾选的冗余副本');
                render({ preserveScroll: true });
            });
            stage.querySelectorAll('[data-dedup-del-check]').forEach((cb) => {
                cb.addEventListener('change', () => {
                    if (cb.checked) state.dedupSelectedDelete.add(cb.value);
                    else state.dedupSelectedDelete.delete(cb.value);
                    render({ preserveScroll: true });
                });
            });
            stage.querySelectorAll('[data-open-stitch-pair]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    try {
                        const pair = JSON.parse(btn.getAttribute('data-open-stitch-pair') || '[]');
                        if (Array.isArray(pair) && pair.length >= 2) {
                            openPairInStitchTab(pair[0], pair[1]);
                        }
                    } catch { /* ignore */ }
                });
            });
            stage.querySelector('[data-dedup-clear-del]')?.addEventListener('click', () => {
                state.dedupSelectedDelete.clear();
                render({ preserveScroll: true });
            });
            stage.querySelector('[data-dedup-exec-del]')?.addEventListener('click', () => {
                const targets = [...state.dedupSelectedDelete];
                if (targets.length === 0) return;
                confirmAndDeleteWorldbooks(targets, {
                    stack: true,
                    onComplete: (deleted) => {
                        const deletedSet = new Set(deleted || []);
                        for (const n of deletedSet) state.dedupSelectedDelete.delete(n);
                        if (deletedSet.has(state.leftBook)) state.leftBook = '';
                        if (deletedSet.has(state.rightBook)) state.rightBook = '';
                        if (state.dedupResult && deletedSet.size > 0) {
                            state.dedupResult.exactGroups = state.dedupResult.exactGroups
                                .map((g) => ({ ...g, books: g.books.filter((n) => !deletedSet.has(n)) }))
                                .filter((g) => g.books.length >= 2);
                            state.dedupResult.similarPairs = state.dedupResult.similarPairs
                                .filter((p) => !deletedSet.has(p.bookA) && !deletedSet.has(p.bookB));
                            state.dedupResult.nameVariantGroups = state.dedupResult.nameVariantGroups
                                .map((g) => ({ ...g, books: g.books.filter((b) => !deletedSet.has(b.worldName)) }))
                                .filter((g) => g.books.length >= 2);
                        }
                        render({ preserveScroll: true });
                    },
                });
            });
        }
    }

    function render({ preserveScroll = false } = {}) {
        const saved = preserveScroll ? captureScrollPositions() : null;
        detachAllGroupedSelects();
        stage.innerHTML = state.activeTab === 'stitch' ? renderStitchTabHtml() : renderDedupTabHtml();
        bindStageEvents();
        syncCornerToolsState();
        if (saved) restoreScrollPositions(saved);
    }

    // Bind header tabs & corner controls once
    modal.querySelectorAll('[data-stitch-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const next = btn.getAttribute('data-stitch-tab');
            if (!next || next === state.activeTab) return;
            state.activeTab = next;
            state.optionsOpen = false;
            root.dataset.activeTab = next;
            modal.querySelectorAll('[data-stitch-tab]').forEach((b) => {
                const isActive = b.getAttribute('data-stitch-tab') === next;
                b.classList.toggle('is-active', isActive);
                b.setAttribute('aria-selected', isActive ? 'true' : 'false');
            });
            render();
        });
    });

    cornerTools.querySelector('[data-action-toggle-opts]')?.addEventListener('click', () => {
        state.optionsOpen = !state.optionsOpen;
        render({ preserveScroll: true });
    });
    cornerTools.querySelector('[data-action-swap]')?.addEventListener('click', () => {
        const prevLeft = state.leftBook;
        const prevRight = state.rightBook;
        const prevLeftRaw = state.leftRawEntries;
        const prevRightRaw = state.rightRawEntries;
        state.leftBook = prevRight;
        state.rightBook = prevLeft;
        state.leftRawEntries = prevRightRaw;
        state.rightRawEntries = prevLeftRaw;
        state.leftSelected.clear();
        state.rightSelected.clear();
        state.leftExpanded.clear();
        state.rightExpanded.clear();
        recomputeAlignment();
        render();
    });
    cornerTools.querySelector('[data-action-new-book]')?.addEventListener('click', handleCreateTargetBook);
    cornerTools.querySelector('[data-action-undo]')?.addEventListener('click', performUndo);

    render();
    if (state.activeTab === 'stitch') {
        if (state.leftBook) loadSide('left', state.leftBook);
        if (state.rightBook) loadSide('right', state.rightBook);
    }

    return {
        overlay,
        modal,
        close: () => {
            cancelActiveWork();
            closeSubModal({ overlay });
        },
    };
}
