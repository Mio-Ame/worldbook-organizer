/**
 * Worldbook Stitch & Duplicate Detection Workbench modal.
 * Two cleanly separated views:
 * - Tab 1 ("双栏缝合"): Minimalist dual-pane entry comparison with native pointer drag-and-drop
 *   (single entry & batch multi-select drag, desktop side-by-side & mobile top/bottom split,
 *   live insertion marker, line-level content diff drawer, and batch undo).
 * - Tab 2 ("重复检测"): Low-memory streaming duplicate & similarity scanner with recommended-keep
 *   hints, direct jump to dual-pane stitch, and safe batch deletion.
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
import { confirmAndDeleteWorldbooks } from './panel-manager.js';

function formatEntryBadgeHtml(entry) {
    if (entry.stitchStatus === 'only') return '<span class="wbo-stitch-badge is-only">独有</span>';
    if (entry.stitchStatus === 'modified') return '<span class="wbo-stitch-badge is-modified">差异</span>';
    if (entry.titleDiffers) return '<span class="wbo-stitch-badge is-same">同正文</span>';
    return '';
}

function formatEntryMetaSummary(entry) {
    const parts = [];
    if (entry.disabled) parts.push('停用');
    if (entry.constant) parts.push('常驻');
    if (Array.isArray(entry.keys) && entry.keys.length > 0) {
        const preview = entry.keys.slice(0, 3).join(', ');
        parts.push(`${preview}${entry.keys.length > 3 ? ` +${entry.keys.length - 3}` : ''}`);
    }
    parts.push(`${String(entry.content ?? '').length}字`);
    return parts.join(' · ');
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
        // Stitch workbench state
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
        leftQuery: '',
        rightQuery: '',
        statusFilter: 'all', // 'all' | 'only' | 'modified' | 'same'
        skipIdentical: true,
        conflictMode: 'copy', // 'copy' | 'overwrite'
        diffPair: null, // { leftUid, rightUid }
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
            <div class="wbo-stitch-tabs" role="tablist">
                <button type="button" class="wbo-stitch-tab${state.activeTab === 'stitch' ? ' is-active' : ''}" data-stitch-tab="stitch" role="tab" aria-selected="${state.activeTab === 'stitch' ? 'true' : 'false'}">
                    <i class="fa-solid fa-code-compare" aria-hidden="true"></i>
                    <span>双栏缝合</span>
                </button>
                <button type="button" class="wbo-stitch-tab${state.activeTab === 'dedup' ? ' is-active' : ''}" data-stitch-tab="dedup" role="tab" aria-selected="${state.activeTab === 'dedup' ? 'true' : 'false'}">
                    <i class="fa-solid fa-clone" aria-hidden="true"></i>
                    <span>重复检测</span>
                </button>
            </div>
            <div class="wbo-stitch-stage" data-stitch-stage></div>
        </div>
    `;

    const created = createSubModal('世界书去重与缝合', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        stack,
    });
    const overlay = created?.overlay || null;
    const modal = created?.modal || null;
    if (!modal) return null;

    const root = modal.querySelector('.wbo-stitch-root');
    const stage = modal.querySelector('[data-stitch-stage]');

    // Active drag session cleanup handle (so closing modal never leaks window listeners)
    let activeDragAbort = null;

    const cancelActiveWork = () => {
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
        if (state.diffPair) {
            const hasL = state.diffPair.leftUid && leftValid.has(state.diffPair.leftUid);
            const hasR = state.diffPair.rightUid && rightValid.has(state.diffPair.rightUid);
            if (!hasL && !hasR) state.diffPair = null;
        }
    }

    async function loadSide(side, bookName) {
        const clean = String(bookName ?? '').trim();
        if (side === 'left') {
            state.leftBook = clean;
            state.leftSelected.clear();
            state.loadingLeft = Boolean(clean);
        } else {
            state.rightBook = clean;
            state.rightSelected.clear();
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

    async function performStitch(direction, uids, { insertBeforeUid = null } = {}) {
        if (state.stitchBusy) return;
        const srcBook = direction === 'left-to-right' ? state.leftBook : state.rightBook;
        const dstBook = direction === 'left-to-right' ? state.rightBook : state.leftBook;
        if (!srcBook || !dstBook) {
            showToast('warning', '请先在两侧都选择世界书');
            return;
        }
        if (srcBook === dstBook) {
            showToast('warning', '两侧不能选择同一本世界书');
            return;
        }
        const cleanUids = [...new Set((uids || []).map((u) => String(u)))];
        if (cleanUids.length === 0) return;

        state.stitchBusy = true;
        render();
        const res = await stitchWorldbookEntriesDirect(srcBook, cleanUids, dstBook, {
            skipIdentical: state.skipIdentical,
            conflictMode: state.conflictMode,
            insertBeforeUid,
        });
        state.stitchBusy = false;

        if (!res.ok) {
            showToast('error', res.error || '缝合失败');
            render();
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
        } else {
            const parts = [];
            if (addedCount > 0) parts.push(`新增 ${addedCount} 条`);
            if (overwrittenCount > 0) parts.push(`覆盖 ${overwrittenCount} 条`);
            if (skippedCount > 0) parts.push(`跳过相同 ${skippedCount} 条`);
            showToast('success', `已缝合至「${dstBook}」：${parts.join('，')}`);
            await loadSide(direction === 'left-to-right' ? 'right' : 'left', dstBook);
            return;
        }
        render();
    }

    async function performUndo() {
        if (state.stitchBusy || state.undoStack.length === 0) return;
        const record = state.undoStack[state.undoStack.length - 1];
        state.stitchBusy = true;
        render();
        const res = await undoWorldbookStitchDirect(record);
        state.stitchBusy = false;
        if (!res.ok) {
            showToast('error', res.error || '撤回失败');
            render();
            return;
        }
        state.undoStack.pop();
        showToast('success', `已撤回对「${record.targetWorldName}」的上次缝合`);
        if (state.leftBook === record.targetWorldName) {
            await loadSide('left', state.leftBook);
        } else if (state.rightBook === record.targetWorldName) {
            await loadSide('right', state.rightBook);
        } else {
            render();
        }
    }

    async function handleCreateTargetBook() {
        const name = await openInlineTextPrompt({
            title: '新建空白世界书',
            label: '输入新世界书名称（创建后自动载入右侧作为缝合目标）：',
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
        state.diffPair = null;
        root.dataset.activeTab = 'stitch';
        modal.querySelectorAll('[data-stitch-tab]').forEach((btn) => {
            const isActive = btn.getAttribute('data-stitch-tab') === 'stitch';
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        });
        Promise.all([loadSide('left', bookA), loadSide('right', bookB)]);
    }

    // -------------------------------------------------------------------------
    // Pointer drag-and-drop (single & batch, desktop & mobile touch)
    // -------------------------------------------------------------------------
    function startEntryPointerDrag(ev, sourceSide, anchorUid) {
        if (state.stitchBusy) return;
        const targetSide = sourceSide === 'left' ? 'right' : 'left';
        const srcBook = sourceSide === 'left' ? state.leftBook : state.rightBook;
        const dstBook = targetSide === 'left' ? state.leftBook : state.rightBook;
        if (!srcBook || !dstBook || srcBook === dstBook) {
            showToast('info', '请先在另一栏选择目标世界书，再拖动条目缝合');
            return;
        }

        const srcItems = sourceSide === 'left' ? state.leftItems : state.rightItems;
        const srcSelected = sourceSide === 'left' ? state.leftSelected : state.rightSelected;
        // If dragged item is checked, batch-drag all checked items in their natural list order
        const dragUids = srcSelected.has(anchorUid)
            ? srcItems.filter((item) => srcSelected.has(item.uid)).map((item) => item.uid)
            : [anchorUid];
        if (dragUids.length === 0) return;

        const anchorItem = srcItems.find((i) => i.uid === anchorUid);
        const startX = ev.clientX;
        const startY = ev.clientY;
        const pointerId = ev.pointerId;
        let dragging = false;
        let ghost = null;
        let dropMarker = null;
        let currentDrop = null; // { targetListEl, insertBeforeUid }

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

        const cleanup = () => {
            activeDragAbort = null;
            root.classList.remove('is-dragging');
            clearDropVisuals();
            if (ghost) {
                ghost.remove();
                ghost = null;
            }
            stage.querySelectorAll('.wbo-stitch-row.is-dragging-source').forEach((el) => {
                el.classList.remove('is-dragging-source');
            });
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onCancel, true);
            window.removeEventListener('keydown', onKeyDown, true);
        };
        activeDragAbort = cleanup;

        const computeDropInTarget = (clientX, clientY) => {
            if (!targetPane || !targetList) return null;
            const paneRect = targetPane.getBoundingClientRect();
            const inPane = clientX >= paneRect.left && clientX <= paneRect.right &&
                clientY >= paneRect.top && clientY <= paneRect.bottom;
            if (!inPane) return null;

            const listRect = targetList.getBoundingClientRect();
            // Gentle edge auto-scroll inside target list
            const edge = 28;
            if (clientY < listRect.top + edge) targetList.scrollTop -= 10;
            else if (clientY > listRect.bottom - edge) targetList.scrollTop += 10;

            const rows = [...targetList.querySelectorAll('.wbo-stitch-row[data-entry-uid]')];
            let insertBeforeUid = null;
            let markerTop = 4;

            if (rows.length === 0) {
                markerTop = 8;
            } else {
                let matched = false;
                for (const row of rows) {
                    const r = row.getBoundingClientRect();
                    const mid = r.top + r.height / 2;
                    if (clientY < mid) {
                        insertBeforeUid = row.getAttribute('data-entry-uid');
                        markerTop = Math.max(0, r.top - listRect.top + targetList.scrollTop - 2);
                        matched = true;
                        break;
                    }
                }
                if (!matched) {
                    const lastRect = rows[rows.length - 1].getBoundingClientRect();
                    insertBeforeUid = null;
                    markerTop = Math.max(4, lastRect.bottom - listRect.top + targetList.scrollTop + 2);
                }
            }
            return { insertBeforeUid, markerTop };
        };

        const beginDragVisuals = () => {
            dragging = true;
            root.classList.add('is-dragging');
            const dragSet = new Set(dragUids);
            stage.querySelectorAll(`[data-pane-list="${sourceSide}"] .wbo-stitch-row[data-entry-uid]`).forEach((el) => {
                if (dragSet.has(el.getAttribute('data-entry-uid'))) {
                    el.classList.add('is-dragging-source');
                }
            });
            ghost = document.createElement('div');
            ghost.className = 'wbo-stitch-drag-ghost';
            ghost.textContent = dragUids.length > 1
                ? `批量拖动 ${dragUids.length} 条 → 拖到另一栏松手缝合`
                : `拖动：${anchorItem?.title || '条目'}`;
            document.body.appendChild(ghost);
        };

        const onMove = (moveEv) => {
            if (moveEv.pointerId !== pointerId) return;
            const dx = moveEv.clientX - startX;
            const dy = moveEv.clientY - startY;
            if (!dragging) {
                if (Math.hypot(dx, dy) < 5) return;
                beginDragVisuals();
            }
            moveEv.preventDefault();
            if (ghost) {
                ghost.style.left = `${moveEv.clientX + 12}px`;
                ghost.style.top = `${moveEv.clientY - 18}px`;
            }
            const drop = computeDropInTarget(moveEv.clientX, moveEv.clientY);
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
    // Rendering
    // -------------------------------------------------------------------------
    function renderDiffDrawerHtml() {
        if (!state.diffPair) return '';
        const leftEntry = state.diffPair.leftUid
            ? state.leftItems.find((e) => e.uid === state.diffPair.leftUid) || null
            : null;
        const rightEntry = state.diffPair.rightUid
            ? state.rightItems.find((e) => e.uid === state.diffPair.rightUid) || null
            : null;
        if (!leftEntry && !rightEntry) return '';

        const diffLines = computeLineDiff(leftEntry?.content ?? '', rightEntry?.content ?? '');
        const maxDisplayLines = 240;
        const truncated = diffLines.length > maxDisplayLines;
        const shownLines = truncated ? diffLines.slice(0, maxDisplayLines) : diffLines;

        return `
            <div class="wbo-stitch-diff-drawer">
                <div class="wbo-stitch-diff-head">
                    <div class="wbo-stitch-diff-titles">
                        <strong>正文对照</strong>
                        <span class="wbo-subtle-tip">
                            ${esc(leftEntry ? leftEntry.title : '（左无）')} ⇄ ${esc(rightEntry ? rightEntry.title : '（右无）')}
                        </span>
                    </div>
                    <button type="button" class="wbo-link-btn" data-close-diff-drawer>收起</button>
                </div>
                <div class="wbo-stitch-diff-meta">
                    <div><span class="wbo-stitch-side-tag">左</span> ${esc(leftEntry ? formatEntryMetaSummary(leftEntry) : '无')}</div>
                    <div><span class="wbo-stitch-side-tag">右</span> ${esc(rightEntry ? formatEntryMetaSummary(rightEntry) : '无')}</div>
                </div>
                <div class="wbo-stitch-diff-lines">
                    ${shownLines.map((line) => {
                        const prefix = line.type === 'add' ? '+' : (line.type === 'del' ? '-' : ' ');
                        return `<div class="wbo-diff-line is-${line.type}"><span class="wbo-diff-sign">${prefix}</span><span class="wbo-diff-text">${esc(line.text || ' ')}</span></div>`;
                    }).join('')}
                    ${truncated ? `<div class="wbo-subtle-tip" style="padding:4px 8px;">已截断显示前 ${maxDisplayLines} 行（共 ${diffLines.length} 行）</div>` : ''}
                </div>
            </div>
        `;
    }

    function renderPaneListHtml(side) {
        const isLeft = side === 'left';
        const bookName = isLeft ? state.leftBook : state.rightBook;
        const items = isLeft ? state.leftItems : state.rightItems;
        const loading = isLeft ? state.loadingLeft : state.loadingRight;
        const selected = isLeft ? state.leftSelected : state.rightSelected;
        const query = isLeft ? state.leftQuery : state.rightQuery;
        const visible = filterEntriesForPane(items, query);

        if (loading) return '<div class="wbo-empty-state">正在读取条目...</div>';
        if (!bookName) return `<div class="wbo-empty-state">请选择${isLeft ? '左侧 / 上方' : '右侧 / 下方'}世界书</div>`;
        if (visible.length === 0) return '<div class="wbo-empty-state">当前条件下没有条目（可直接把另一栏条目拖进来）</div>';

        return visible.map((entry) => {
            const checked = selected.has(entry.uid);
            const isActiveDiff = state.diffPair && (
                (isLeft && state.diffPair.leftUid === entry.uid) ||
                (!isLeft && state.diffPair.rightUid === entry.uid)
            );
            return `
                <div class="wbo-stitch-row is-${entry.stitchStatus}${isActiveDiff ? ' is-inspecting' : ''}${entry.disabled ? ' is-off' : ''}" data-entry-uid="${esc(entry.uid)}">
                    <label class="wbo-stitch-row-check">
                        <input type="checkbox" data-entry-check="${side}" value="${esc(entry.uid)}" ${checked ? 'checked' : ''}>
                    </label>
                    <button type="button" class="wbo-stitch-drag-handle" data-drag-handle="${side}" data-uid="${esc(entry.uid)}" title="按住拖动到另一栏缝合（已勾选时整批拖动）" aria-label="拖动条目">
                        <i class="fa-solid fa-grip-vertical" aria-hidden="true"></i>
                    </button>
                    <div class="wbo-stitch-row-main" data-inspect-entry="${side}" data-uid="${esc(entry.uid)}" title="点击查看正文差异">
                        <span class="wbo-stitch-row-title">${esc(entry.title)}</span>
                        ${formatEntryBadgeHtml(entry)}
                    </div>
                </div>
            `;
        }).join('');
    }

    function renderPaneHtml(side, worldList) {
        const isLeft = side === 'left';
        const bookName = isLeft ? state.leftBook : state.rightBook;
        const selected = isLeft ? state.leftSelected : state.rightSelected;
        const query = isLeft ? state.leftQuery : state.rightQuery;
        const count = isLeft ? state.leftItems.length : state.rightItems.length;

        return `
            <section class="wbo-stitch-pane" data-stitch-pane="${side}">
                <div class="wbo-stitch-pane-head">
                    <select class="wbo-select wbo-stitch-book-select" data-book-select="${side}" aria-label="${isLeft ? '选择第一本世界书' : '选择第二本世界书'}">
                        <option value="">-- 选择世界书 --</option>
                        ${worldList.map((n) => `<option value="${esc(n)}"${n === bookName ? ' selected' : ''}>${esc(n)}</option>`).join('')}
                    </select>
                    <input type="search" class="wbo-input wbo-stitch-filter-input" data-pane-search="${side}" value="${esc(query)}" placeholder="筛条目..." autocomplete="off" spellcheck="false">
                </div>
                ${bookName && count > 0 ? `
                    <div class="wbo-stitch-pane-bar">
                        <span class="wbo-subtle-tip">${selected.size > 0 ? `已选 ${selected.size} 条 · 拖 ⋮⋮ 批量缝合` : `${count} 条 · 按住 ⋮⋮ 拖至另一栏缝合`}</span>
                        <div class="wbo-stitch-pane-bar-links">
                            <button type="button" class="wbo-link-btn" data-select-only="${side}">选独有</button>
                            ${selected.size > 0 ? `<button type="button" class="wbo-link-btn" data-select-clear="${side}">清空</button>` : `<button type="button" class="wbo-link-btn" data-select-visible="${side}">全选</button>`}
                        </div>
                    </div>
                ` : ''}
                <div class="wbo-stitch-list" data-pane-list="${side}">
                    ${renderPaneListHtml(side)}
                </div>
            </section>
        `;
    }

    function renderStitchTabHtml() {
        const worldList = allWorldNames();
        const s = state.summary;

        return `
            <div class="wbo-stitch-toolbar">
                <div class="wbo-stitch-toolbar-left">
                    <select class="wbo-select wbo-stitch-policy-select" data-status-filter-select aria-label="条目状态筛选">
                        <option value="all"${state.statusFilter === 'all' ? ' selected' : ''}>全部 (${s.totalLeft}/${s.totalRight})</option>
                        <option value="only"${state.statusFilter === 'only' ? ' selected' : ''}>仅独有 (${s.onlyLeft}/${s.onlyRight})</option>
                        <option value="modified"${state.statusFilter === 'modified' ? ' selected' : ''}>有差异 (${s.modified})</option>
                        <option value="same"${state.statusFilter === 'same' ? ' selected' : ''}>相同 (${s.same})</option>
                    </select>
                    <select class="wbo-select wbo-stitch-policy-select" data-opt-conflict-mode aria-label="同名条目处理策略">
                        <option value="copy"${state.conflictMode === 'copy' ? ' selected' : ''}>同名：新建副本</option>
                        <option value="overwrite"${state.conflictMode === 'overwrite' ? ' selected' : ''}>同名：覆盖目标</option>
                    </select>
                    <label class="wbo-stitch-check-label" title="目标书已有完全相同正文时自动跳过">
                        <input type="checkbox" data-opt-skip-identical ${state.skipIdentical ? 'checked' : ''}>
                        <span>跳过同正文</span>
                    </label>
                </div>
                <div class="wbo-stitch-toolbar-btns">
                    <button type="button" class="wbo-btn wbo-stitch-btn" data-action-swap title="互换两栏世界书">⇄</button>
                    <button type="button" class="wbo-btn wbo-stitch-btn" data-action-new-book title="新建空白世界书并载入第二栏">+ 新建书</button>
                    <button type="button" class="wbo-btn wbo-stitch-btn" data-action-undo ${state.undoStack.length === 0 || state.stitchBusy ? 'disabled' : ''} title="撤回上次缝合">
                        ↩${state.undoStack.length > 0 ? ` ${state.undoStack.length}` : ''}
                    </button>
                </div>
            </div>
            <div class="wbo-stitch-panes">
                ${renderPaneHtml('left', worldList)}
                ${renderPaneHtml('right', worldList)}
            </div>
            ${renderDiffDrawerHtml()}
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
                                                <input type="checkbox" data-dedup-del-check value="${esc(name)}" ${state.dedupSelectedDelete.has(name) ? 'checked' : ''}>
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
                                                <input type="checkbox" data-dedup-del-check value="${esc(name)}" ${state.dedupSelectedDelete.has(name) ? 'checked' : ''}>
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
                                                <input type="checkbox" data-dedup-del-check value="${esc(b.worldName)}" ${state.dedupSelectedDelete.has(b.worldName) ? 'checked' : ''}>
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
                    <input type="checkbox" data-dedup-skip-char ${state.dedupSkipCharBooks ? 'checked' : ''} ${state.dedupScanning ? 'disabled' : ''}>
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

    function bindPaneListRowEvents(container) {
        container.querySelectorAll('[data-entry-check]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const side = cb.getAttribute('data-entry-check');
                const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                if (cb.checked) sel.add(cb.value);
                else sel.delete(cb.value);
                render();
            });
        });
        container.querySelectorAll('[data-drag-handle]').forEach((handle) => {
            handle.addEventListener('pointerdown', (ev) => {
                if (ev.button !== 0 && ev.pointerType === 'mouse') return;
                const side = handle.getAttribute('data-drag-handle');
                const uid = handle.getAttribute('data-uid');
                startEntryPointerDrag(ev, side, uid);
            });
        });
        container.querySelectorAll('[data-inspect-entry]').forEach((el) => {
            el.addEventListener('click', () => {
                const side = el.getAttribute('data-inspect-entry');
                const uid = el.getAttribute('data-uid');
                const items = side === 'left' ? state.leftItems : state.rightItems;
                const entry = items.find((e) => e.uid === uid);
                if (!entry) return;
                state.diffPair = side === 'left'
                    ? { leftUid: entry.uid, rightUid: entry.counterpartUid }
                    : { leftUid: entry.counterpartUid, rightUid: entry.uid };
                render();
            });
        });
    }

    function bindStageEvents() {
        if (state.activeTab === 'stitch') {
            stage.querySelectorAll('[data-book-select]').forEach((sel) => {
                sel.addEventListener('change', () => {
                    loadSide(sel.getAttribute('data-book-select'), sel.value);
                });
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
                render();
            });
            stage.querySelector('[data-opt-skip-identical]')?.addEventListener('change', (e) => {
                state.skipIdentical = Boolean(e.target.checked);
            });
            stage.querySelector('[data-opt-conflict-mode]')?.addEventListener('change', (e) => {
                state.conflictMode = e.target.value === 'overwrite' ? 'overwrite' : 'copy';
            });
            stage.querySelector('[data-action-swap]')?.addEventListener('click', () => {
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
                state.diffPair = null;
                recomputeAlignment();
                render();
            });
            stage.querySelector('[data-action-new-book]')?.addEventListener('click', handleCreateTargetBook);
            stage.querySelector('[data-action-undo]')?.addEventListener('click', performUndo);
            stage.querySelectorAll('[data-select-only]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const side = btn.getAttribute('data-select-only');
                    const items = side === 'left' ? state.leftItems : state.rightItems;
                    const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                    sel.clear();
                    for (const item of items) {
                        if (item.stitchStatus === 'only') sel.add(item.uid);
                    }
                    render();
                });
            });
            stage.querySelectorAll('[data-select-visible]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const side = btn.getAttribute('data-select-visible');
                    const items = side === 'left' ? state.leftItems : state.rightItems;
                    const q = side === 'left' ? state.leftQuery : state.rightQuery;
                    const sel = side === 'left' ? state.leftSelected : state.rightSelected;
                    for (const item of filterEntriesForPane(items, q)) {
                        sel.add(item.uid);
                    }
                    render();
                });
            });
            stage.querySelectorAll('[data-select-clear]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const side = btn.getAttribute('data-select-clear');
                    if (side === 'left') state.leftSelected.clear();
                    else state.rightSelected.clear();
                    render();
                });
            });
            bindPaneListRowEvents(stage);
            stage.querySelector('[data-close-diff-drawer]')?.addEventListener('click', () => {
                state.diffPair = null;
                render();
            });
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
                render();
            });
            stage.querySelectorAll('[data-dedup-del-check]').forEach((cb) => {
                cb.addEventListener('change', () => {
                    if (cb.checked) state.dedupSelectedDelete.add(cb.value);
                    else state.dedupSelectedDelete.delete(cb.value);
                    render();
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
                render();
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
                        render();
                    },
                });
            });
        }
    }

    function render() {
        stage.innerHTML = state.activeTab === 'stitch' ? renderStitchTabHtml() : renderDedupTabHtml();
        bindStageEvents();
    }

    modal.querySelectorAll('[data-stitch-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const next = btn.getAttribute('data-stitch-tab');
            if (!next || next === state.activeTab) return;
            state.activeTab = next;
            root.dataset.activeTab = next;
            modal.querySelectorAll('[data-stitch-tab]').forEach((b) => {
                const isActive = b.getAttribute('data-stitch-tab') === next;
                b.classList.toggle('is-active', isActive);
                b.setAttribute('aria-selected', isActive ? 'true' : 'false');
            });
            render();
        });
    });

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
