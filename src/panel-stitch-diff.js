import { renderTriggerModeSegmented, wireTriggerModeSegmented } from './interaction-primitives.js';
/**
 * Independent full-width "Entry Compare & Diff" modal (`src/panel-stitch-diff.js`).
 * - Top bar: [ 并排对比 | 行级 Diff ], entry title, 上一条 / 下一条, 覆盖/追加, 保存, × 返回.
 * - Direct inline editing right inside 并排对比 (no separate edit tab needed) with live diff highlight updates.
 * - Full native field editing & write-back to SillyTavern worldbook / preset files:
 *   标题、关键词、顺序、深度、位置/Role、触发策略（常驻/关键词）、正文、启停开关.
 * - 左右各自独立切条；对面无条目时可直接「复制到对面」新建；
 *   选中正文片段可「选区追加到对面」（iOS 原生菜单友好，不弹悬浮条）。
 * - 未保存修改在返回 / 关闭 / 切条时弹出「保存并继续 / 放弃修改 / 取消」三选一。
 */

import {
    closeSubModal,
    createSubModal,
    esc,
    isDesktopAutoFocusAllowed,
    registerOpenPopover,
} from './panel-window.js';
import {
    createWorldbookEntryDirect,
    getSettings,
    saveWorldbookEntryPatch,
    showToast,
} from './host.js';
import {
    createPresetEntryDirect,
    savePresetEntryPatch,
} from './host-preset.js';
import {
    WORLD_ENTRY_POSITIONS,
} from './core.js';
import {
    normalizePresetRole,
    presetRoleToWorldbookRole,
} from './core/stitch.js';
import {
    analyzeEntrySyntax,
    summarizeSyntaxIssues,
} from './core/syntax.js';
import { focusElementPreventScroll } from './scroll-guard.js';
import { createRenderedDiff, renderDiffBackdrop, renderLineDiff } from './stitch-diff-render.js';
import { normalizeTextareaNewlines, selectTextareaRange } from './textarea-selection.js';
import { middleNameHtml } from './middle-name.js';
import { wboIcon } from './icons.js';
import { renderDiffEntryPicker, selectedTextWithin } from './diff-editor-controls.js';
import { loadWorkbenchStyles } from './workbench-styles.js';
import { compareEntryDrafts, createDraftFromEntry } from './stitch-entry-differences.js';
import { renderAdditionalEntryDifferences, renderEntryDifferenceSummary } from './stitch-difference-view.js';
import { createStitchDiffMobileEditor } from './stitch-diff-mobile-editor.js';

await loadWorkbenchStyles();

const LIVE_DIFF_DELAY_MS = 140;

function buildNativePatchFromDraft(draft, { baseline = null, forCreate = false } = {}) {
    if (draft.isPreset) {
        return {
            name: draft.title.trim() || '(无标题)',
            content: draft.content,
            enabled: Boolean(draft.enabled),
            role: normalizePresetRole(draft.role),
            injection_position: Number(draft.position) === 1 ? 1 : 0,
            injection_depth: Number.isFinite(Number(draft.depth)) ? Number(draft.depth) : 4,
            injection_order: Number.isFinite(Number(draft.order)) ? Number(draft.order) : 100,
        };
    }
    const patch = {
        content: draft.content,
        disable: !draft.enabled,
        constant: Boolean(draft.constant),
        position: Number.isFinite(Number(draft.position)) ? Number(draft.position) : 0,
        depth: Number.isFinite(Number(draft.depth)) ? Number(draft.depth) : 4,
        order: Number.isFinite(Number(draft.order)) ? Number(draft.order) : 100,
    };
    if (forCreate) {
        patch.comment = draft.title.trim() || '(无标题)';
        patch.key = String(draft.keysText ?? '').split(/[,，\n]/).map((k) => k.trim()).filter(Boolean);
        patch.keysecondary = Array.isArray(draft.secondaryKeys) ? [...draft.secondaryKeys] : [];
        patch.role = Number.isFinite(Number(draft.role)) ? Number(draft.role) : presetRoleToWorldbookRole(draft.role);
    } else {
        if (!baseline || draft.title.trim() !== baseline.title.trim()) {
            patch.comment = draft.title.trim();
        }
        if (!baseline || String(draft.keysText ?? '') !== String(baseline.keysText ?? '')) {
            patch.key = String(draft.keysText ?? '').split(/[,，\n]/).map((k) => k.trim()).filter(Boolean);
        }
    }
    return patch;
}

async function persistEntryPatch(kind, targetName, uid, draft, baseline = null) {
    if (!targetName || !uid || !draft) return { ok: false, error: '目标不存在' };
    const patch = buildNativePatchFromDraft(draft, { baseline });
    if (kind === 'preset') {
        return savePresetEntryPatch(targetName, uid, patch);
    }
    return saveWorldbookEntryPatch(targetName, uid, patch);
}

/** Create a brand-new native entry on the target side from an existing draft. */
async function createEntryFromDraft(kind, targetName, draft) {
    if (!targetName || !draft) return { ok: false, error: '目标不存在' };
    const patch = buildNativePatchFromDraft(draft, { forCreate: true });
    if (kind === 'preset') {
        const res = await createPresetEntryDirect(targetName, patch);
        if (!res.ok) return res;
        return { ok: true, uid: String(res.identifier ?? res.prompt?.identifier ?? '') };
    }
    const res = await createWorldbookEntryDirect(targetName, patch);
    if (!res.ok) return res;
    return { ok: true, uid: String(res.uid ?? res.entry?.uid ?? '') };
}

function applyDraftToEntryObject(entry, draft) {
    if (!entry || !draft) return;
    const keys = String(draft.keysText ?? '').split(/[,，\n]/).map((k) => k.trim()).filter(Boolean);
    const trimmedTitle = draft.title.trim();
    if (entry.rawComment !== undefined) entry.rawComment = trimmedTitle;
    entry.title = trimmedTitle || keys.slice(0, 2).join(' / ') || '(无标题)';
    entry.content = draft.content;
    entry.disabled = !draft.enabled;
    entry.disable = !draft.enabled;
    entry.constant = Boolean(draft.constant);
    entry.keys = keys;
    entry.role = draft.role;
    entry.position = draft.position;
    entry.depth = draft.depth;
    entry.order = draft.order;
}

function areDraftsEqual(a, b) {
    if (!a || !b) return false;
    return a.title === b.title
        && a.content === b.content
        && Boolean(a.enabled) === Boolean(b.enabled)
        && Boolean(a.constant) === Boolean(b.constant)
        && String(a.keysText ?? '') === String(b.keysText ?? '')
        && String(a.role ?? '') === String(b.role ?? '')
        && Number(a.position) === Number(b.position)
        && Number(a.depth) === Number(b.depth)
        && Number(a.order) === Number(b.order);
}

/**
 * Mount the full-width Entry Compare & Diff view inside any container element
 * (used both inline inside the Stitch workbench and inside the standalone modal).
 */
export function mountEntryCompareDiffView(root, {
    pairs = [],
    initialIndex = 0,
    leftLabel = '左侧',
    rightLabel = '右侧',
    leftKind = 'worldbook',
    rightKind = 'worldbook',
    leftName = '',
    rightName = '',
    leftReadOnly = false,
    rightReadOnly = false,
    skipIdentical = undefined,
    defaultFilter = undefined,
    notifyWhenAllIdentical = false,
    saveLabel = '保存',
    preserveExplicitSameEntry = false,
    fixedNavigationSet = false,
    emptySideActionLabels = null,
    overwriteActionLabels = null,
    returnToListLabel = '',
    mobileFocusMode = false,
    onSaveDraftPatch = null,
    onCreateDraftEntry = null,
    onSaved = null,
    onCreated = null,
    beforeClose = null,
    onClose = null,
} = {}) {
    if (!root) return null;
    const canPersistLeft = Boolean(leftName) && !leftReadOnly;
    const canPersistRight = Boolean(rightName) && !rightReadOnly;
    const cleanPairs = Array.isArray(pairs) ? pairs.filter((p) => p && (p.left || p.right)) : [];
    if (cleanPairs.length === 0) {
        showToast('info', '没有可供对比的条目');
        return null;
    }

    const resolvedDefaultFilter = (() => {
        if (defaultFilter === 'modified' || defaultFilter === 'skip-identical' || defaultFilter === 'all') {
            return defaultFilter;
        }
        if (typeof skipIdentical === 'boolean') return skipIdentical ? 'skip-identical' : 'all';
        try {
            const pref = getSettings?.()?.stitchCompareDefaultFilter;
            if (pref === 'modified' || pref === 'skip-identical' || pref === 'all') return pref;
        } catch { /* fallback */ }
        return 'smart';
    })();

    const isVerticalStack = () => (globalThis.innerWidth || document.documentElement?.clientWidth || 1024) <= 767;

    const state = {
        index: Math.max(0, Math.min(cleanPairs.length - 1, Number(initialIndex) || 0)),
        viewMode: 'side-by-side', // 'side-by-side' | 'line-diff'
        highlightDiff: true,
        editingSide: null, // 'left' | 'right' | null — null keeps pixel-accurate single-layer diff text
        mobileFocusActive: false,
        mobileFocusViewportBaseline: 0,
        mobileKeyboardObserved: false,
        mobileFocusSelection: null,
        mobileFocusRestoring: false,
        metaOpenLeft: false,
        metaOpenRight: false,
        metaPreference: { left: false, right: false },
        jumpOpen: false,
        jumpQuery: '',
        jumpFilter: 'all', // 'all' | 'modified' | 'only-left' | 'only-right'
        skipIdentical: false,
        diffSplit: 50,
        needAutoScroll: false,
        leftEntry: null,
        rightEntry: null,
        leftDraft: null,
        rightDraft: null,
        dirtyLeft: false,
        dirtyRight: false,
        leftSel: '',
        rightSel: '',
        pendingAction: null, // closure awaiting 保存并继续 / 放弃修改 / 取消
        pendingCreate: null,
        undoByPair: new Map(),
        saving: false,
    };

    const leftEntries = cleanPairs
        .map((p, idx) => ({ entry: p.left, pairIdx: idx }))
        .filter((x) => x.entry);
    const rightEntries = cleanPairs
        .map((p, idx) => ({ entry: p.right, pairIdx: idx }))
        .filter((x) => x.entry);

    const pairStatuses = new WeakMap();
    const classifyPairStatus = (pair) => {
        if (!pair.left || !pair.right) return 'only';
        if (pairStatuses.has(pair)) return pairStatuses.get(pair);
        const { status } = compareEntryDrafts(createDraftFromEntry(pair.left, leftKind), createDraftFromEntry(pair.right, rightKind));
        pairStatuses.set(pair, status);
        return status;
    };

    const syncPairStatus = (pair) => {
        pairStatuses.delete(pair);
        if (!pair?.left || !pair?.right) return;
        const status = classifyPairStatus(pair);
        pair.left.stitchStatus = status;
        pair.right.stitchStatus = status;
    };

    // Per-pair undo snapshot: covers overwrites, append-selection and any inline field edit.
    const undoPairKey = () => `${state.leftEntry?.uid ?? ''}|${state.rightEntry?.uid ?? ''}`;
    const captureUndoSnapshot = () => {
        if (!state.leftDraft && !state.rightDraft) return;
        const key = undoPairKey();
        if (state.undoByPair.has(key)) return;
        state.undoByPair.set(key, {
            left: state.leftDraft ? { ...state.leftDraft } : null,
            right: state.rightDraft ? { ...state.rightDraft } : null,
            pendingCreate: state.pendingCreate
                ? { ...state.pendingCreate, draft: { ...state.pendingCreate.draft } }
                : null,
        });
    };
    const hasUndoSnapshot = () => state.undoByPair.has(undoPairKey());
    const recomputeDirty = () => {
        const curLeftBaseline = state.leftEntry ? createDraftFromEntry(state.leftEntry, leftKind) : null;
        const curRightBaseline = state.rightEntry ? createDraftFromEntry(state.rightEntry, rightKind) : null;
        state.dirtyLeft = Boolean(state.leftDraft && curLeftBaseline && !areDraftsEqual(state.leftDraft, curLeftBaseline));
        state.dirtyRight = Boolean(state.rightDraft && curRightBaseline && !areDraftsEqual(state.rightDraft, curRightBaseline));
    };
    const applyUndoSnapshot = () => {
        const key = undoPairKey();
        const snapshot = state.undoByPair.get(key);
        if (!snapshot) return false;
        state.undoByPair.delete(key);
        if (snapshot.left) state.leftDraft = { ...snapshot.left };
        if (snapshot.right) state.rightDraft = { ...snapshot.right };
        state.pendingCreate = snapshot.pendingCreate
            ? { ...snapshot.pendingCreate, draft: { ...snapshot.pendingCreate.draft } }
            : null;
        state.editingSide = null;
        recomputeDirty();
        render({ preserveScroll: true });
        return true;
    };

    const currentPair = () => cleanPairs[state.index] || { left: null, right: null };
    const isDirty = () => Boolean(state.dirtyLeft || state.dirtyRight || state.pendingCreate);

    /** Prev/next and counter strictly follow the active filter; 全部 mode can also skip identical entries. */
    // Default landing: prioritize differences (body or attribute changes), then unique entries.
    // WHY: An explicitly opened identical entry takes priority over the default navigation group.
    if (!(preserveExplicitSameEntry && classifyPairStatus(cleanPairs[state.index]) === 'same')) {
        if (resolvedDefaultFilter === 'skip-identical' && skipIdentical === true) {
            state.skipIdentical = cleanPairs.some((pair) => classifyPairStatus(pair) !== 'same');
        } else if (resolvedDefaultFilter !== 'all') {
            const hasModified = cleanPairs.some((pair) => classifyPairStatus(pair) === 'modified');
            const hasOnlyLeft = cleanPairs.some((pair) => pair.left && !pair.right);
            const hasOnlyRight = cleanPairs.some((pair) => pair.right && !pair.left);
            if (hasModified) state.jumpFilter = 'modified';
            else if (hasOnlyLeft && hasOnlyRight) state.skipIdentical = true;
            else if (hasOnlyLeft) state.jumpFilter = 'only-left';
            else if (hasOnlyRight) state.jumpFilter = 'only-right';
            else if (notifyWhenAllIdentical) {
                showToast('info', '两本书所有条目完全相同，当前展示全部条目');
            }
        }
    }

    const passesNavFilter = (pair) => {
        if (!pair) return false;
        const st = classifyPairStatus(pair);
        if (state.jumpFilter === 'modified') return st === 'modified';
        if (state.jumpFilter === 'only-left') return Boolean(pair.left) && !pair.right;
        if (state.jumpFilter === 'only-right') return Boolean(pair.right) && !pair.left;
        if (state.skipIdentical && st === 'same') return false;
        return true;
    };
    const getFilteredIndices = () => {
        const list = [];
        for (let i = 0; i < cleanPairs.length; i += 1) {
            if (passesNavFilter(cleanPairs[i])) list.push(i);
        }
        return list;
    };
    const findNextIndex = (from, dir) => {
        const list = getFilteredIndices();
        if (list.length === 0) return -1;
        const pos = list.indexOf(from);
        if (pos >= 0) {
            if (list.length <= 1) return -1;
            const nextPos = (pos + dir + list.length) % list.length;
            return list[nextPos];
        }
        if (dir > 0) {
            const after = list.find((idx) => idx > from);
            return after !== undefined ? after : list[0];
        }
        for (let k = list.length - 1; k >= 0; k -= 1) {
            if (list[k] < from) return list[k];
        }
        return list[list.length - 1];
    };

    const currentDifferences = () => compareEntryDrafts(state.leftDraft, state.rightDraft);
    const syncMetadataFoldForEntry = () => {
        const changed = Object.keys(currentDifferences().fields).length > 0;
        state.metaOpenLeft = changed || state.metaPreference.left;
        state.metaOpenRight = changed || state.metaPreference.right;
    };

    const syncDraftsFromPair = () => {
        const pair = currentPair();
        state.leftEntry = pair.left || null;
        state.rightEntry = pair.right || null;
        state.leftDraft = createDraftFromEntry(pair.left, leftKind);
        state.rightDraft = createDraftFromEntry(pair.right, rightKind);
        syncMetadataFoldForEntry();
        state.editingSide = null;
        state.dirtyLeft = false;
        state.dirtyRight = false;
        state.pendingCreate = null;
        state.leftSel = '';
        state.rightSel = '';
        state.needAutoScroll = true;
    };

    // Default landing: jump to first entry passing active default filter when needed.
    if (!passesNavFilter(cleanPairs[state.index])) {
        const first = cleanPairs.findIndex((p) => passesNavFilter(p));
        if (first >= 0) state.index = first;
    }
    syncDraftsFromPair();

    let unregisterJumpPopover = null;
    let liveDiffTimer = 0;
    let autoScrollTimer = 0;
    let blurExitTimer = 0;
    let jumpSearchTimer = 0;
    let jumpPopoverSearchTimer = 0;
    const clearBlurExitTimer = () => {
        if (blurExitTimer) clearTimeout(blurExitTimer);
        blurExitTimer = 0;
    };
    let suppressSelectionClearUntil = 0;
    let stopSplitDrag = null;
    let diffCache = null;
    let syntaxCache = new Map();
    const paintedBackdrops = new WeakMap();

    const cleanupView = () => {
        stopSplitDrag?.();
        clearTimeout(blurExitTimer);
        clearTimeout(liveDiffTimer);
        clearTimeout(autoScrollTimer);
        clearTimeout(jumpSearchTimer);
        clearTimeout(jumpPopoverSearchTimer);
        blurExitTimer = liveDiffTimer = autoScrollTimer = jumpSearchTimer = jumpPopoverSearchTimer = 0;
        diffCache = null;
        syntaxCache.clear();
        document.removeEventListener('selectionchange', syncActiveSelections);
        mobileEditor.destroy();
        if (typeof unregisterJumpPopover === 'function') {
            try { unregisterJumpPopover(); } catch { /* ignore */ }
            unregisterJumpPopover = null;
        }
    };

    function syncActiveSelections() {
        if (!root.isConnected || state.viewMode !== 'side-by-side') return;
        const activeEl = document.activeElement;
        if (activeEl instanceof HTMLElement && root.contains(activeEl)) {
            const fieldAttr = activeEl.getAttribute('data-diff-field') || '';
            if (fieldAttr.endsWith(':content')) {
                const side = fieldAttr.startsWith('left:') ? 'left' : 'right';
                const ta = /** @type {HTMLTextAreaElement} */ (activeEl);
                const start = Number(ta.selectionStart) || 0;
                const end = Number(ta.selectionEnd) || 0;
                // WHY: Share this existing document listener with mobile caret tracking instead of adding another global subscription.
                if (state.mobileFocusActive && state.editingSide === side && !state.mobileFocusRestoring) {
                    state.mobileFocusSelection = { side, start, end };
                }
                const text = end > start ? String(ta.value || '').slice(start, end) : '';
                if (text.trim()) {
                    state.leftSel = side === 'left' ? text : '';
                    state.rightSel = side === 'right' ? text : '';
                    updateActionButtons();
                    return;
                }
            }
        }
        const sel = globalThis.getSelection?.();
        const leftBack = root.querySelector('[data-diff-backdrop="left"]');
        const rightBack = root.querySelector('[data-diff-backdrop="right"]');
        const lText = leftBack && !leftBack.hidden ? selectedTextWithin(leftBack, sel) : '';
        const rText = rightBack && !rightBack.hidden ? selectedTextWithin(rightBack, sel) : '';
        if (lText.trim()) {
            state.leftSel = lText;
            state.rightSel = '';
            updateActionButtons();
            return;
        }
        if (rText.trim()) {
            state.rightSel = rText;
            state.leftSel = '';
            updateActionButtons();
            return;
        }
        if (Date.now() < suppressSelectionClearUntil) return;
        if (state.leftSel || state.rightSel) {
            state.leftSel = '';
            state.rightSel = '';
            updateActionButtons();
        }
    }
    document.addEventListener('selectionchange', syncActiveSelections);

    const closeModal = () => {
        if (beforeClose?.() === false) return;
        cleanupView();
        if (typeof onClose === 'function') onClose();
    };

    /** Run an action, but ask first when there are unsaved edits. */
    function guardDirty(action) {
        // WHY: A second close request must not replace the action in an active confirmation.
        if (state.pendingAction || state.saving) return;
        if (!isDirty()) {
            action();
            return;
        }
        state.pendingAction = action;
        render({ preserveScroll: true });
    }

    function syncSaveButtonState() {
        // WHY: The focused mobile editor replaces the desktop toolbar's save button with its own control.
        const dirty = isDirty();
        const undoable = hasUndoSnapshot();
        root.querySelectorAll('[data-diff-save], [data-diff-mobile-save]').forEach((saveBtn) => {
            saveBtn.disabled = !dirty || state.saving;
        });
        root.querySelectorAll('[data-diff-undo]').forEach((undoBtn) => {
            undoBtn.disabled = !undoable || state.saving;
            undoBtn.classList.toggle('is-accent', undoable);
        });
    }

    function currentDiff() {
        const left = state.leftDraft?.content ?? '';
        const right = state.rightDraft?.content ?? '';
        if (diffCache?.left === left && diffCache.right === right) return diffCache;
        // WHY: Both editors, the scroll jump and the line view share one calculation per text pair.
        diffCache = createRenderedDiff(left, right);
        return diffCache;
    }

    /** Jump within the comparison to the first differing line, leaving context above. */
    function scrollToFirstDiff() {
        if (state.viewMode === 'line-diff') {
            const first = root.querySelector('[data-diff-first-change]');
            const list = first?.parentElement;
            if (list) list.scrollTop = Math.max(0, first.getBoundingClientRect().top - list.getBoundingClientRect().top - 42);
            return;
        }
        if (!state.leftDraft || !state.rightDraft) return;
        // The operations preceding the first change are shared lines in both editors.
        const { firstChange } = currentDiff();
        if (firstChange < 0) return;
        const apply = (side, line) => {
            const ta = root.querySelector(`[data-diff-field="${side}:content"]`);
            const back = root.querySelector(`[data-diff-backdrop="${side}"]`);
            const scroller = (back && !back.hidden && state.highlightDiff && state.editingSide !== side) ? back : (ta || back);
            if (!scroller) return;
            const cs = getComputedStyle(scroller);
            const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) * 1.6) || 21;
            let top = Math.max(0, line * lh - lh * 2);
            if (back && !back.hidden) {
                const firstChanged = back.querySelector('.wbo-diff-hl-line.is-del, .wbo-diff-hl-line.is-add, .wbo-diff-hl-line.is-mod-line, mark');
                const backRect = back.getBoundingClientRect?.();
                const elRect = firstChanged?.getClientRects?.().length ? firstChanged.getBoundingClientRect() : null;
                if (elRect && backRect && backRect.height > 0) {
                    top = Math.max(0, elRect.top - backRect.top + (back.scrollTop || 0) - lh * 2);
                }
            }
            if (ta) ta.scrollTop = top;
            if (back) back.scrollTop = top;
        };
        apply('left', firstChange);
        apply('right', firstChange);
    }

    function refreshInlineDiffBackdrops() {
        if (!root.isConnected || state.viewMode !== 'side-by-side') return;
        const canHighlight = state.highlightDiff && Boolean(state.leftDraft) && Boolean(state.rightDraft);
        const diff = canHighlight ? currentDiff() : null;
        for (const side of ['left', 'right']) {
            const back = root.querySelector(`[data-diff-backdrop="${side}"]`);
            if (!back) continue;
            const ta = root.querySelector(`[data-diff-field="${side}:content"]`);
            const singleLayer = canHighlight && state.editingSide !== side;
            const wasSingleLayer = back.closest('.wbo-diffview-editor-stage')?.classList.contains('is-single-layer-hl');
            const top = wasSingleLayer ? back.scrollTop : ta.scrollTop;
            const left = wasSingleLayer ? back.scrollLeft : ta.scrollLeft;
            if (paintedBackdrops.get(back) !== diff) {
                back.innerHTML = diff ? renderDiffBackdrop(side, diff) : '';
                paintedBackdrops.set(back, diff);
            }
            back.hidden = !canHighlight;
            setEditorSurface(back, singleLayer);
            if (singleLayer) {
                back.scrollTop = top;
                back.scrollLeft = left;
            } else if (wasSingleLayer) {
                ta.scrollTop = top;
                ta.scrollLeft = left;
            } else if (canHighlight) {
                back.scrollTop = ta.scrollTop;
                back.scrollLeft = ta.scrollLeft;
            }
        }
    }

    function setEditorSurface(back, singleLayer) {
        back.closest('.wbo-diffview-editor-stage')?.classList.toggle('is-single-layer-hl', singleLayer);
        back.setAttribute('aria-hidden', singleLayer ? 'false' : 'true');
        back.title = singleLayer ? '点击正文进入编辑' : '';
    }

    function refreshAfterContentEdit() {
        clearTimeout(liveDiffTimer);
        liveDiffTimer = 0;
        if (!root.isConnected) return;
        refreshInlineDiffBackdrops();
        refreshDifferenceIndicators();
        const slot = root.querySelector('[data-diff-syntax-slot]');
        if (slot) {
            slot.innerHTML = renderSyntaxWarnHtml();
            slot.querySelector('[data-diff-warn]')?.addEventListener('click', jumpToSyntaxIssue);
        }
    }

    async function handleSave() {
        if (state.saving) return false;
        const tasks = [];
        if (state.dirtyLeft && state.leftEntry && state.leftDraft && canPersistLeft) {
            tasks.push({
                side: 'left',
                kind: leftKind,
                name: leftName,
                entry: state.leftEntry,
                draft: state.leftDraft,
                draftSnap: { ...state.leftDraft },
                baseline: createDraftFromEntry(state.leftEntry, leftKind),
            });
        }
        if (state.dirtyRight && state.rightEntry && state.rightDraft && canPersistRight) {
            tasks.push({
                side: 'right',
                kind: rightKind,
                name: rightName,
                entry: state.rightEntry,
                draft: state.rightDraft,
                draftSnap: { ...state.rightDraft },
                baseline: createDraftFromEntry(state.rightEntry, rightKind),
            });
        }
        if (tasks.length === 0 && !state.pendingCreate) {
            return false;
        }
        state.saving = true;
        // WHY: Keep the focused mobile column mounted and selectable while save rerenders its textarea.
        if (!state.mobileFocusActive) state.editingSide = null;
        render({ preserveScroll: true });
        let savedCount = 0;
        const isDraftBacked = typeof onSaveDraftPatch === 'function';
        try {
            for (const t of tasks) {
                const res = isDraftBacked
                    ? await onSaveDraftPatch(t.side, t.entry.uid, buildNativePatchFromDraft(t.draftSnap, { baseline: t.baseline }))
                    : await persistEntryPatch(t.kind, t.name, t.entry.uid, t.draftSnap, t.baseline);
                if (!res?.ok) {
                    showToast('error', res?.error || `保存${t.side === 'left' ? '左侧' : '右侧'}条目失败`);
                } else {
                    applyDraftToEntryObject(t.entry, t.draftSnap);
                    cleanPairs.forEach((p) => {
                        if (p.left === t.entry || p.right === t.entry) syncPairStatus(p);
                    });
                    if (t.side === 'left') {
                        if (state.leftEntry === t.entry && areDraftsEqual(state.leftDraft, t.draftSnap)) {
                            state.dirtyLeft = false;
                        }
                    } else if (state.rightEntry === t.entry && areDraftsEqual(state.rightDraft, t.draftSnap)) {
                        state.dirtyRight = false;
                    }
                    savedCount += 1;
                    if (typeof onSaved === 'function') {
                        try {
                            onSaved({
                                side: t.side,
                                uid: t.entry.uid,
                                content: t.draftSnap.content,
                                draft: { ...t.draftSnap },
                            });
                        } catch { /* ignore */ }
                    }
                }
            }
            if (state.pendingCreate) {
                const { toRight, draft } = state.pendingCreate;
                if (await createCounterpart(toRight, draft)) {
                    state.pendingCreate = null;
                    savedCount += 1;
                }
            }
        } finally {
            state.saving = false;
        }
        if (savedCount > 0) {
            state.undoByPair.clear();
            if (!isDraftBacked) {
                showToast('success', `已同步保存 ${savedCount} 侧原生条目数据`);
            }
        }
        if (root.isConnected) render({ preserveScroll: true });
        return !isDirty();
    }

    /** Copy source body into the opposite side; create the entry when that side has none. */
    async function handleOverwrite(direction) {
        if (state.saving) return;
        const toRight = direction === 'left-to-right';
        const srcDraft = toRight ? state.leftDraft : state.rightDraft;
        const tgtDraft = toRight ? state.rightDraft : state.leftDraft;
        const tgtEntry = toRight ? state.rightEntry : state.leftEntry;
        const tgtName = toRight ? rightName : leftName;
        const tgtCanPersist = toRight ? canPersistRight : canPersistLeft;
        if (!srcDraft) {
            showToast('info', '该侧没有可复制的内容');
            return;
        }
        if (!tgtCanPersist) {
            showToast('info', '对面为只读或未选择目标，无法写入');
            return;
        }

        if (tgtEntry && tgtDraft) {
            captureUndoSnapshot();
            tgtDraft.content = srcDraft.content;
            if (toRight) state.dirtyRight = true;
            else state.dirtyLeft = true;
            state.editingSide = null;
            render({ preserveScroll: true });
            return;
        }

        if (!tgtName) {
            showToast('info', '对面未选择世界书/预设，无法新建条目');
            return;
        }
        if (typeof onCreateDraftEntry !== 'function') {
            // WHY: The standalone view can write native data only through its Save action.
            state.pendingCreate = { toRight, draft: { ...srcDraft } };
            render({ preserveScroll: true });
            return;
        }
        state.saving = true;
        render({ preserveScroll: true });
        try {
            await createCounterpart(toRight, srcDraft);
        } finally {
            state.saving = false;
            if (root.isConnected) render({ preserveScroll: true });
        }
    }

    async function createCounterpart(toRight, sourceDraft) {
        const tgtName = toRight ? rightName : leftName;
        const tgtKind = toRight ? rightKind : leftKind;
        const targetIdx = state.index;
        const pair = currentPair();
        const tgtIsPreset = tgtKind === 'preset';
        const crossType = Boolean(sourceDraft.isPreset) !== tgtIsPreset;
        const draftSnap = {
            ...sourceDraft,
            isPreset: tgtIsPreset,
            ...(crossType && tgtIsPreset ? {
                position: Number(sourceDraft.position) === 4 ? 1 : 0,
                role: normalizePresetRole(sourceDraft.role),
            } : {}),
            ...(crossType && !tgtIsPreset ? {
                position: Number(sourceDraft.position) === 1 ? 4 : 0,
                constant: true,
                role: presetRoleToWorldbookRole(sourceDraft.role),
            } : {}),
        };
        const res = typeof onCreateDraftEntry === 'function'
            ? await onCreateDraftEntry(toRight ? 'right' : 'left', buildNativePatchFromDraft(draftSnap, { forCreate: true }), sourceDraft.uid)
            : await createEntryFromDraft(tgtKind, tgtName, draftSnap);
        if (!res?.ok || !res.uid) {
            showToast('error', res?.error || '在对面新建条目失败');
            return false;
        }
        const entry = {
            uid: res.uid,
            title: draftSnap.title || '(无标题)',
            content: draftSnap.content,
            disabled: !draftSnap.enabled,
            constant: Boolean(draftSnap.constant),
            keys: String(draftSnap.keysText ?? '').split(/[,，\n]/).map((k) => k.trim()).filter(Boolean),
            role: draftSnap.role,
            position: draftSnap.position,
            depth: draftSnap.depth,
            order: draftSnap.order,
        };
        const createdDraft = createDraftFromEntry(entry, tgtKind);
        if (toRight) {
            pair.right = entry;
            rightEntries.push({ entry, pairIdx: targetIdx });
            if (state.index === targetIdx) {
                state.rightEntry = entry;
                state.rightDraft = createdDraft;
                state.dirtyRight = false;
            }
        } else {
            pair.left = entry;
            leftEntries.push({ entry, pairIdx: targetIdx });
            if (state.index === targetIdx) {
                state.leftEntry = entry;
                state.leftDraft = createdDraft;
                state.dirtyLeft = false;
            }
        }
        syncPairStatus(pair);
        if (typeof onCreated === 'function') {
            try { onCreated({ side: toRight ? 'right' : 'left', entry }); } catch { /* ignore */ }
        }
        state.needAutoScroll = true;
        return true;
    }

    /** Append the cached selection of one side to the opposite body (no iOS-hostile popup). */
    function handleAppendSelection(side) {
        const sel = side === 'left' ? state.leftSel : state.rightSel;
        const tgtDraft = side === 'left' ? state.rightDraft : state.leftDraft;
        const tgtCanPersist = side === 'left' ? canPersistRight : canPersistLeft;
        if (!tgtCanPersist) {
            showToast('info', '对面为只读或未选择目标，无法写入');
            return;
        }
        if (!sel) {
            showToast('info', '请先在正文中选中要追加的片段');
            return;
        }
        if (!tgtDraft) {
            showToast('info', '对面没有对应条目，请先使用「复制」');
            return;
        }
        const base = String(tgtDraft.content ?? '');
        captureUndoSnapshot();
        const sep = base.length === 0 ? '' : (base.endsWith('\n') ? '\n' : '\n\n');
        tgtDraft.content = `${base}${sep}${sel}`;
        if (side === 'left') state.dirtyRight = true;
        else state.dirtyLeft = true;
        const tgtSide = side === 'left' ? 'right' : 'left';
        const ta = root.querySelector(`[data-diff-field="${tgtSide}:content"]`);
        if (ta) {
            ta.value = tgtDraft.content;
            ta.scrollTop = ta.scrollHeight;
        }
        refreshAfterContentEdit();
        syncSaveButtonState();
        updateActionButtons();
    }

    /** Top-bar labels flip dynamically for mobile vertical split (上覆盖下 / 下覆盖上) and active selections. */
    function updateActionButtons() {
        const lBtn = root.querySelector('[data-diff-ov="left-to-right"]');
        const rBtn = root.querySelector('[data-diff-ov="right-to-left"]');
        const vert = isVerticalStack();
        const apply = (btn, side) => {
            if (!btn) return;
            const sel = side === 'left' ? state.leftSel : state.rightSel;
            const srcDraft = side === 'left' ? state.leftDraft : state.rightDraft;
            const tgtDraft = side === 'left' ? state.rightDraft : state.leftDraft;
            const tgtCanPersist = side === 'left' ? canPersistRight : canPersistLeft;
            const baseLabel = vert
                ? (side === 'left' ? '上覆盖下' : '下覆盖上')
                : (side === 'left' ? '左覆盖右' : '右覆盖左');
            if (!srcDraft) {
                btn.textContent = baseLabel;
                btn.disabled = true;
                delete btn.dataset.mode;
                return;
            }
            if (!tgtCanPersist) {
                // 对面没有可写入的目标或为只读临时 JSON：任何写入都不可用
                btn.textContent = baseLabel;
                btn.disabled = true;
                btn.title = '对面为只读或未选择可写入的世界书/预设';
                delete btn.dataset.mode;
                return;
            }
            if (sel && tgtDraft) {
                btn.textContent = vert
                    ? (side === 'left' ? '选区追加到下' : '选区追加到上')
                    : (side === 'left' ? '选区追加到右' : '选区追加到左');
                btn.disabled = Boolean(state.saving);
                btn.dataset.mode = 'append';
                btn.title = '把当前选中的正文片段追加到对面末尾';
                return;
            }
            delete btn.dataset.mode;
            if (tgtDraft) {
                btn.textContent = baseLabel;
                btn.disabled = Boolean(state.saving);
                btn.title = vert ? '用本侧正文覆盖对面正文' : '用本侧正文覆盖对面正文';
            } else {
                const emptySideLabel = side === 'left'
                    ? emptySideActionLabels?.leftToRight
                    : emptySideActionLabels?.rightToLeft;
                btn.textContent = emptySideLabel || (vert
                    ? (side === 'left' ? '复制到下方' : '复制到上方')
                    : (side === 'left' ? '复制到右侧' : '复制到左侧'));
                btn.disabled = Boolean(state.saving);
                btn.title = '对面没有对应条目：点击新建并写入本侧内容';
            }
        };
        apply(lBtn, 'left');
        apply(rBtn, 'right');
    }

    const mobileEditor = createStitchDiffMobileEditor(root, state, {
        mobileFocusMode,
        leftLabel,
        rightLabel,
        syncActions: updateActionButtons,
        cancelPendingBlur: clearBlurExitTimer,
        setEditorSurface,
        refreshInlineDiffBackdrops,
        saveDraft: handleSave,
    });

    const resolvePendingCreateDraft = (side) => (
        state.pendingCreate && ((side === 'right') === Boolean(state.pendingCreate.toRight))
            ? state.pendingCreate.draft
            : null
    );

    function refreshDifferenceIndicators() {
        const differences = currentDifferences();
        const summary = root.querySelector('[data-diff-dimensions]');
        if (summary) {
            const next = renderEntryDifferenceSummary(differences, fixedNavigationSet, state.viewMode === 'line-diff');
            if (summary.innerHTML !== next) summary.innerHTML = next;
        }
        const count = Object.keys(differences.fields).length;
        root.querySelectorAll('[data-diff-meta-count]').forEach(el => {
            el.textContent = count ? ' · ' + count + '处差异' : '';
        });
        root.querySelectorAll('[data-diff-field]').forEach(el => {
            const field = el.getAttribute('data-diff-field').split(':')[1];
            if (field === 'content') return;
            el.closest('label')?.classList.toggle('is-meta-diff', Boolean(differences.fields[field]));
        });
    }

    function renderSideEditorColHtml(side, label, draft, canPersist, diff, differences, pairedHeader = false, titleMismatch = false) {
        const sideEntries = side === 'left' ? leftEntries : rightEntries;
        const curUid = String((side === 'left' ? state.leftEntry : state.rightEntry)?.uid ?? '');
        const pickHtml = pairedHeader
            ? ''
            : renderDiffEntryPicker({ side, entries: sideEntries, currentUid: curUid, label }, esc);
        const pairedTitle = pairedHeader && titleMismatch && draft?.title
            ? ` · ${draft.title}`
            : '';
        const pendingDraft = !draft ? resolvePendingCreateDraft(side) : null;

        if (!draft) {
            return `
                <div class="wbo-diffview-col is-empty-side${pendingDraft ? ' has-pending-create' : ''}" data-diff-col="${side}">
                    <div class="wbo-diffview-col-head">
                        <span class="wbo-diffview-col-title" title="${esc(label)}">${middleNameHtml(label, esc)}</span>
                        <div class="wbo-diffview-col-head-right">
                            ${pickHtml}
                            <span class="wbo-diffview-empty-badge">${pendingDraft ? '待新建（保存生效）' : '无对应条目'}</span>
                        </div>
                    </div>
                    ${pendingDraft ? `
                        <div class="wbo-diffview-pending-preview-wrap">
                            <div class="wbo-diffview-pending-title">
                                <span>待新建：${esc(pendingDraft.title || '(无标题)')}</span>
                                <button type="button" class="wbo-stitch-status-pill" data-diff-cancel-pending-create>取消新建</button>
                            </div>
                            <pre class="wbo-diffview-pending-preview">${esc(pendingDraft.content || '')}</pre>
                        </div>
                    ` : '<div class="wbo-empty-state">该侧没有匹配的条目</div>'}
                </div>
            `;
        }
        const readOnlyAttr = canPersist ? '' : 'disabled';
        const { fields } = differences;
        const propertyCount = Object.keys(fields).length;
        const highlight = (field) => fields[field] ? ' is-meta-diff' : '';

        const wbPosOptions = Array.isArray(WORLD_ENTRY_POSITIONS) && WORLD_ENTRY_POSITIONS.length > 0
            ? WORLD_ENTRY_POSITIONS
            : [
                { value: 0, label: '角色定义前' },
                { value: 1, label: '角色定义后' },
                { value: 2, label: '作者注释前' },
                { value: 3, label: '作者注释后' },
                { value: 4, label: '@D 聊天深度' },
            ];

        const metaOpen = side === 'left' ? state.metaOpenLeft : state.metaOpenRight;
        // No counterpart => no comparison => keep the body clean white (never paint the whole text green/red).
        const hasBackdropHighlight = Boolean(diff);
        const isSingleLayerHl = Boolean(hasBackdropHighlight && state.editingSide !== side);
        const highlightHtml = diff ? renderDiffBackdrop(side, diff) : '';

        return `
            <div class="wbo-diffview-col" data-diff-col="${side}">
                <div class="wbo-diffview-col-head">
                    <span class="wbo-diffview-col-title${pairedHeader ? ' is-paired-role' : ''}" title="${esc(label + pairedTitle)}">${middleNameHtml(pairedHeader ? `${label}${pairedTitle}` : label, esc)}</span>
                    <div class="wbo-diffview-col-head-right">
                        ${pickHtml}
                        <button type="button" class="wbo-diffview-meta-toggle${metaOpen ? ' is-open' : ''}" data-diff-meta-toggle="${side}" aria-expanded="${metaOpen ? 'true' : 'false'}">
                            <span>属性设置<span data-diff-meta-count>${propertyCount ? ' · ' + propertyCount + '处差异' : ''}</span></span>
                            <i class="fa-solid ${metaOpen ? 'fa-chevron-up' : 'fa-chevron-down'} wbo-chevron" aria-hidden="true"></i>
                        </button>
                        <label class="wbo-diffview-inline-switch${highlight('enabled')}">
                            <button type="button" class="wbo-stitch-switch" role="switch" aria-label="启用条目" title="启用条目" aria-checked="${draft.enabled ? 'true' : 'false'}" data-diff-field="${side}:enabled" ${readOnlyAttr}></button>
                        </label>
                    </div>
                </div>
                <div class="wbo-diffview-meta-editor" data-diff-meta-body="${side}"${metaOpen ? '' : ' hidden'}>
                    <div class="wbo-diffview-field-row">
                        <label class="wbo-diffview-field is-grow${highlight('title')}">
                            <span>标题</span>
                            <input type="text" class="wbo-input wbo-stitch-filter-input" data-diff-field="${side}:title" value="${esc(draft.title)}" spellcheck="false" ${readOnlyAttr}>
                        </label>
                        ${draft.isPreset ? `
                            <label class="wbo-diffview-field${highlight('role')}">
                                <span>Role</span>
                                <select class="wbo-select wbo-stitch-policy-select" data-diff-field="${side}:role" ${readOnlyAttr}>
                                    <option value="system"${draft.role === 'system' ? ' selected' : ''}>System</option>
                                    <option value="user"${draft.role === 'user' ? ' selected' : ''}>User</option>
                                    <option value="assistant"${draft.role === 'assistant' ? ' selected' : ''}>Assistant</option>
                                </select>
                            </label>
                        ` : `
                            <div class="wbo-diffview-field${highlight('constant')}">
                                <span>触发</span>
                                ${renderTriggerModeSegmented({
                                    value: draft.constant ? '1' : '0',
                                    fieldAttr: `data-diff-field="${side}:constant"`,
                                    disabled: Boolean(readOnlyAttr),
                                    ariaLabel: '触发方式',
                                    values: { constant: '1', selective: '0' },
                                })}
                            </div>
                        `}
                    </div>
                    <div class="wbo-diffview-field-row">
                        ${!draft.isPreset ? `
                            <label class="wbo-diffview-field is-grow${highlight('keysText')}">
                                <span>关键词</span>
                                <input type="text" class="wbo-input wbo-stitch-filter-input" data-diff-field="${side}:keysText" value="${esc(draft.keysText)}" placeholder="逗号分隔..." spellcheck="false" ${readOnlyAttr}>
                            </label>
                        ` : ''}
                        <label class="wbo-diffview-field${highlight('position')}">
                            <span>位置</span>
                            <select class="wbo-select wbo-stitch-policy-select" data-diff-field="${side}:position" ${readOnlyAttr}>
                                ${draft.isPreset ? `
                                    <option value="0"${Number(draft.position) !== 1 ? ' selected' : ''}>相对位置</option>
                                    <option value="1"${Number(draft.position) === 1 ? ' selected' : ''}>聊天内 @D</option>
                                ` : wbPosOptions.map((p) => `<option value="${p.value}"${Number(draft.position) === Number(p.value) ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}
                            </select>
                        </label>
                        <label class="wbo-diffview-field is-num${highlight('depth')}">
                            <span>深度</span>
                            <input type="number" class="wbo-input wbo-stitch-num-input" data-diff-field="${side}:depth" value="${draft.depth}" ${readOnlyAttr}>
                        </label>
                        <label class="wbo-diffview-field is-num${highlight('order')}">
                            <span>顺序</span>
                            <input type="number" class="wbo-input wbo-stitch-num-input" data-diff-field="${side}:order" value="${draft.order}" ${readOnlyAttr}>
                        </label>
                    </div>
                    ${renderAdditionalEntryDifferences(draft, fields)}
                </div>
                <div class="wbo-diffview-editor-stage${isSingleLayerHl ? ' is-single-layer-hl' : ''}">
                    <div class="wbo-diffview-backdrop" data-diff-backdrop="${side}" aria-hidden="${isSingleLayerHl ? 'false' : 'true'}"${hasBackdropHighlight ? '' : ' hidden'} title="${isSingleLayerHl ? '点击正文进入编辑' : ''}">${highlightHtml}</div>
                    <textarea class="wbo-diffview-textarea" data-diff-field="${side}:content" spellcheck="false" ${readOnlyAttr}></textarea>
                </div>
            </div>
        `;
    }

    function renderStageHtml(diff, differences) {
        if (state.viewMode === 'line-diff') return renderLineDiff(diff, leftLabel, rightLabel);

        // Single-body side-by-side inline editor with direct overlay diff highlight (zero duplicate bottom pane)
        const emptyClass = `${state.leftDraft ? '' : ' is-left-empty'}${state.rightDraft ? '' : ' is-right-empty'}`;
        const leftTitle = String(state.leftDraft?.title || '').trim();
        const rightTitle = String(state.rightDraft?.title || '').trim();
        const titleMismatch = Boolean(leftTitle && rightTitle && leftTitle !== rightTitle);
        const pairedHeader = Boolean(state.leftDraft && state.rightDraft && (fixedNavigationSet || !titleMismatch));
        return `
            <div class="wbo-diffview-sbs" data-diffview-sbs>
                <div class="wbo-diffview-edit-grid${emptyClass}" data-diff-grid style="--wbo-diff-top:${state.diffSplit}%">
                    ${renderSideEditorColHtml('left', leftLabel, state.leftDraft, canPersistLeft, diff, differences, pairedHeader, titleMismatch)}
                    <div class="wbo-diffview-mobile-divider" data-diff-split title="拖动调整上下比例" aria-label="调整上下比例">
                        <span class="wbo-diffview-split-bar"></span>
                    </div>
                    ${renderSideEditorColHtml('right', rightLabel, state.rightDraft, canPersistRight, diff, differences, pairedHeader, titleMismatch)}
                </div>
            </div>
        `;
    }

    /** Jump list: split strictly by source (双方同名 / 仅左侧 / 仅右侧). */
    function buildJumpSections() {
        const needle = String(state.jumpQuery ?? '').trim().toLowerCase();
        const matchTitle = (t) => !needle || String(t || '').toLowerCase().includes(needle);
        const both = [];
        const onlyLeft = [];
        const onlyRight = [];
        cleanPairs.forEach((p, idx) => {
            const title = p.title || p.left?.title || p.right?.title || '(无标题)';
            if (!matchTitle(title)) return;
            const item = { idx, title, status: classifyPairStatus(p) };
            if (p.left && p.right) both.push(item);
            else if (p.left) onlyLeft.push(item);
            else if (p.right) onlyRight.push(item);
        });
        const sections = [
            { id: 'both', label: '双方同名（有差异 / 相同）', items: both },
            { id: 'only-left', label: `仅左侧 · ${leftLabel}`, items: onlyLeft },
            { id: 'only-right', label: `仅右侧 · ${rightLabel}`, items: onlyRight },
        ];
        if (state.jumpFilter === 'modified') {
            return sections.map((sec) => ({ ...sec, items: sec.items.filter((i) => i.status === 'modified') }))
                .filter((sec) => sec.items.length > 0);
        }
        if (state.jumpFilter === 'only-left') return sections.filter((sec) => sec.id === 'only-left');
        if (state.jumpFilter === 'only-right') return sections.filter((sec) => sec.id === 'only-right');
        return sections.filter((sec) => sec.items.length > 0);
    }

    function renderJumpListInnerHtml(sections = buildJumpSections()) {
        const badgeFor = (st, secId) => {
            if (st === 'modified') return '<span class="wbo-stitch-badge is-modified">有差异</span>';
            if (secId === 'only-left') return '<span class="wbo-stitch-badge is-only">仅左侧</span>';
            if (secId === 'only-right') return '<span class="wbo-stitch-badge is-only">仅右侧</span>';
            return '<span class="wbo-stitch-badge is-same">相同</span>';
        };
        const total = sections.reduce((n, sec) => n + sec.items.length, 0);
        return total === 0
            ? '<div class="wbo-empty-state">没有匹配的条目</div>'
            : sections.map((sec) => `
                <div class="wbo-diffview-jump-group" data-diff-jump-group="${sec.id}">
                    <div class="wbo-diffview-jump-group-head">
                        <span class="wbo-diffview-jump-group-name">${esc(sec.label)}</span>
                        <span class="wbo-diffview-jump-group-cnt">${sec.items.length}</span>
                    </div>
                    ${sec.items.map((item) => `
                        <button type="button" class="wbo-diffview-jump-item${item.idx === state.index ? ' is-current' : ''}" data-diff-jump-idx="${item.idx}">
                            <span class="wbo-diffview-jump-no">#${item.idx + 1}</span>
                            <span class="wbo-diffview-jump-name">${esc(item.title)}</span>
                            ${badgeFor(item.status, sec.id)}
                        </button>
                    `).join('')}
                </div>
            `).join('');
    }

    function renderJumpPopoverHtml() {
        if (!state.jumpOpen) return '';
        const sections = buildJumpSections();

        return `
            <div class="wbo-diffview-jump-popover" data-diff-jump-popover>
                <div class="wbo-diffview-jump-head">
                    <input type="search" class="wbo-input wbo-stitch-filter-input" data-diff-jump-search value="${esc(state.jumpQuery)}" placeholder="搜索条目标题快速跳转..." autocomplete="off" spellcheck="false">
                    ${fixedNavigationSet ? '' : `<div class="wbo-diffview-seg" role="tablist">
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'all' ? ' is-active' : ''}" data-diff-jump-filter="all">全部</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'modified' ? ' is-active' : ''}" data-diff-jump-filter="modified">有差异</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'only-left' ? ' is-active' : ''}" data-diff-jump-filter="only-left" title="${esc(leftLabel)}">仅左侧</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'only-right' ? ' is-active' : ''}" data-diff-jump-filter="only-right" title="${esc(rightLabel)}">仅右侧</button>
                    </div>
                    `}
                </div>
                <div class="wbo-diffview-jump-list" data-diff-jump-list>
                    ${renderJumpListInnerHtml(sections)}
                </div>
            </div>
        `;
    }

    function renderConfirmHtml() {
        if (!state.pendingAction) return '';
        return `
            <div class="wbo-diffview-confirm" data-diff-confirm role="dialog" aria-modal="true" aria-label="未保存的修改">
                <div class="wbo-diffview-confirm-card">
                    <div class="wbo-diffview-confirm-title">有未保存的修改</div>
                    <div class="wbo-diffview-confirm-text">继续操作前要保存这些改动吗？</div>
                    <div class="wbo-diffview-confirm-actions">
                        <button type="button" class="wbo-btn wbo-diffview-confirm-discard" data-diff-confirm-discard>放弃修改</button>
                        <div class="wbo-diffview-confirm-right">
                            <button type="button" class="wbo-btn" data-diff-confirm-cancel>取消</button>
                            <button type="button" class="wbo-btn wbo-btn-primary" data-diff-confirm-save>保存并继续</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    function currentSyntaxIssues() {
        const issues = [];
        const messages = new Set();
        const nextCache = new Map();
        for (const [side, draft] of [['left', state.leftDraft], ['right', state.rightDraft]]) {
            if (!draft) continue;
            const text = normalizeTextareaNewlines(draft.content);
            const result = nextCache.get(text) ?? syntaxCache.get(text) ?? analyzeEntrySyntax(text);
            nextCache.set(text, result);
            for (const issue of result.issues) {
                if (messages.has(issue.message)) continue;
                messages.add(issue.message);
                issues.push({ ...issue, side });
            }
        }
        syntaxCache = nextCache;
        return issues.sort((a, b) => a.line - b.line);
    }

    function renderSyntaxWarnHtml() {
        const issues = currentSyntaxIssues();
        if (issues.length === 0) return '';
        const tip = summarizeSyntaxIssues(issues);
        const shortMsg = String(issues[0]?.message || '语法警告');
        return `<button type="button" class="wbo-diffview-warn-chip" data-diff-warn title="${esc(tip)}" aria-label="${esc(tip)}">${wboIcon('alert-triangle', 13)}<span>${esc(shortMsg)}${issues.length > 1 ? ` 等 ${issues.length} 处` : ''}</span></button>`;
    }

    function jumpToSyntaxIssue(event) {
        event.stopPropagation();
        const issues = currentSyntaxIssues();
        const first = issues[0];
        if (!first) return;
        clearTimeout(autoScrollTimer);
        clearTimeout(blurExitTimer);
        autoScrollTimer = blurExitTimer = 0;
        const editable = first.side === 'left' ? canPersistLeft : canPersistRight;
        state.editingSide = editable ? first.side : null;
        if (state.viewMode === 'line-diff') {
            state.viewMode = 'side-by-side';
            render();
        } else {
            refreshInlineDiffBackdrops();
        }
        const textarea = root.querySelector(`[data-diff-field="${first.side}:content"]`);
        if (!textarea) return;
        if (editable && isDesktopAutoFocusAllowed()) focusElementPreventScroll(textarea);
        selectTextareaRange(textarea, first);
        const backdrop = root.querySelector(`[data-diff-backdrop="${first.side}"]`);
        if (backdrop) {
            if (!editable || textarea.scrollTop === 0) {
                const totalLines = Math.max(1, String(textarea.value || '').split('\n').length);
                const ratio = Math.max(0, (Math.max(1, first.line || 1) - 2) / totalLines);
                const lineScroll = Math.max(0, Math.round((backdrop.scrollHeight || 0) * ratio));
                if (lineScroll > 0) {
                    backdrop.scrollTop = lineScroll;
                    if (!textarea.hidden) textarea.scrollTop = lineScroll;
                }
            } else {
                backdrop.scrollTop = textarea.scrollTop;
            }
        }
    }

    function render({ preserveScroll = false } = {}) {
        if (!root.isConnected) {
            cleanupView();
            return;
        }
        const captureScroll = (sel) => {
            const el = root.querySelector(sel);
            return el ? { top: el.scrollTop, left: el.scrollLeft } : null;
        };
        const savedScrolls = (preserveScroll || state.mobileFocusActive) ? {
            stage: captureScroll('.wbo-diffview-stage'),
            leftBackdrop: captureScroll('[data-diff-backdrop="left"]'),
            rightBackdrop: captureScroll('[data-diff-backdrop="right"]'),
            leftTextarea: captureScroll('[data-diff-field="left:content"]'),
            rightTextarea: captureScroll('[data-diff-field="right:content"]'),
            linesBody: captureScroll('.wbo-diffview-lines'),
        } : null;
        clearTimeout(liveDiffTimer);
        liveDiffTimer = 0;
        if (typeof unregisterJumpPopover === 'function') {
            try { unregisterJumpPopover(); } catch { /* ignore */ }
            unregisterJumpPopover = null;
        }
        const title = state.leftDraft?.title || state.rightDraft?.title || currentPair().title || '(无标题)';
        const filteredIndices = getFilteredIndices();
        const filteredPos = filteredIndices.indexOf(state.index);
        const counterText = (() => {
            const total = filteredIndices.length;
            const posText = total === 0 ? '0' : String(filteredPos >= 0 ? filteredPos + 1 : 1);
            if (state.jumpFilter === 'modified') return `有差异 ${posText}/${total}`;
            if (state.jumpFilter === 'only-left') return `仅左侧 ${posText}/${total}`;
            if (state.jumpFilter === 'only-right') return `仅右侧 ${posText}/${total}`;
            if (state.skipIdentical && total < cleanPairs.length) return `差异 ${posText}/${total}`;
            return `${state.index + 1}/${cleanPairs.length}`;
        })();
        const hasPrev = findNextIndex(state.index, -1) >= 0;
        const hasNext = findNextIndex(state.index, 1) >= 0;
        const hasDirty = isDirty();
        const differences = currentDifferences();
        const showSideHighlights = state.highlightDiff && Boolean(state.leftDraft) && Boolean(state.rightDraft);
        const stageDiff = state.viewMode === 'line-diff' || showSideHighlights ? currentDiff() : null;

        root.innerHTML = `
            <div class="wbo-diffview-topbar" data-wbo-drag-handle title="按住顶栏空白处可拖动窗口">
                <div class="wbo-diffview-topbar-main">
                    <div class="wbo-diffview-top-left">
                        <button type="button" class="wbo-diffview-back-btn" data-diff-close>${esc(returnToListLabel || '返回')}</button>
                    </div>
                    <div class="wbo-diffview-top-mid">
                        <button type="button" class="wbo-stitch-chip-btn wbo-diffview-nav-arrow" data-diff-prev title="上一条" aria-label="上一条" ${!hasPrev ? 'disabled' : ''}>${wboIcon('chevron-left', 14)}</button>
                        <button type="button" class="wbo-diffview-title-btn${state.jumpOpen ? ' is-open' : ''}" data-diff-jump-toggle aria-expanded="${state.jumpOpen ? 'true' : 'false'}" title="点击快速跳转任意条目">
                            <span class="wbo-diffview-title-text">${esc(title)}</span>
                            <span class="wbo-diffview-counter">${esc(counterText)}</span>
                            <span class="wbo-diffview-title-chev" aria-hidden="true">${wboIcon(state.jumpOpen ? 'chevron-up' : 'chevron-down', 12)}</span>
                        </button>
                        <button type="button" class="wbo-stitch-chip-btn wbo-diffview-nav-arrow" data-diff-next title="下一条" aria-label="下一条" ${!hasNext ? 'disabled' : ''}>${wboIcon('chevron-right', 14)}</button>
                    </div>
                    <div class="wbo-diffview-top-right">
                        <button type="button" class="wbo-diffview-save-btn" data-diff-save ${!hasDirty || state.saving ? 'disabled' : ''}>${state.saving ? '保存中...' : esc(saveLabel)}</button>
                    </div>
                </div>
                <div class="wbo-diffview-dimensions" data-diff-dimensions role="status">${renderEntryDifferenceSummary(differences, fixedNavigationSet, state.viewMode === 'line-diff')}</div>
                <div class="wbo-diffview-topbar-sub">
                    <label class="wbo-stitch-check-label wbo-diffview-hl-toggle">
                        <input type="checkbox" class="wbo-stitch-checkbox" data-diff-highlight-toggle ${state.highlightDiff ? 'checked' : ''}>
                        <span>高亮差异</span>
                    </label>
                    <div class="wbo-diffview-syntax-slot" data-diff-syntax-slot>${renderSyntaxWarnHtml()}</div>
                    <div class="wbo-diffview-sub-actions">
                        <button type="button" class="wbo-stitch-status-pill" data-diff-ov="left-to-right" ${state.saving ? 'disabled' : ''}>${!state.rightEntry && emptySideActionLabels?.leftToRight ? esc(emptySideActionLabels.leftToRight) : esc(overwriteActionLabels?.leftToRight || ((globalThis.innerWidth || document.documentElement?.clientWidth || 1024) <= 767 ? '上覆盖下' : '左覆盖右'))}</button>
                        <button type="button" class="wbo-stitch-status-pill" data-diff-ov="right-to-left" ${state.saving ? 'disabled' : ''}>${!state.leftEntry && emptySideActionLabels?.rightToLeft ? esc(emptySideActionLabels.rightToLeft) : esc(overwriteActionLabels?.rightToLeft || ((globalThis.innerWidth || document.documentElement?.clientWidth || 1024) <= 767 ? '下覆盖上' : '右覆盖左'))}</button>
                        <button type="button" class="wbo-stitch-status-pill${hasUndoSnapshot() ? ' is-accent' : ''}" data-diff-undo title="撤销上一次覆盖或编辑，恢复正文与全部属性" ${hasUndoSnapshot() && !state.saving ? '' : 'disabled'}>${wboIcon('undo-2', 13)}<span>撤销</span></button>
                        <button type="button" class="wbo-stitch-status-pill${state.viewMode === 'line-diff' ? ' is-active' : ''}" data-diff-mode="${state.viewMode === 'line-diff' ? 'side-by-side' : 'line-diff'}">${state.viewMode === 'line-diff' ? '并排编辑' : '行级 Diff'}</button>
                    </div>
                </div>
                <div class="wbo-diffview-mobile-focusbar" data-diff-mobile-focusbar>
                    <span class="wbo-diffview-mobile-focus-title" data-diff-mobile-focus-title></span>
                    <button type="button" class="wbo-diffview-mobile-focus-save" data-diff-mobile-save ${!hasDirty || state.saving ? 'disabled' : ''}>保存草稿</button>
                    <button type="button" class="wbo-diffview-mobile-focus-done" data-diff-mobile-done>完成</button>
                </div>
            </div>
            ${renderJumpPopoverHtml()}
            <div class="wbo-diffview-stage">
                ${renderStageHtml(stageDiff, differences)}
            </div>
            ${renderConfirmHtml()}
        `;
        mobileEditor.syncClasses();
        mobileEditor.bindRenderedControls();

        root.querySelectorAll('[data-diff-backdrop]').forEach((back) => paintedBackdrops.set(back, stageDiff));
        updateActionButtons();

        const toggleBtn = root.querySelector('[data-diff-jump-toggle]');
        const jumpPopEl = root.querySelector('[data-diff-jump-popover]');
        const closeJumpPopoverInPlace = () => {
            if (!state.jumpOpen) return;
            if (jumpPopoverSearchTimer) clearTimeout(jumpPopoverSearchTimer);
            jumpPopoverSearchTimer = 0;
            state.jumpOpen = false;
            if (typeof unregisterJumpPopover === 'function') {
                const prevUnreg = unregisterJumpPopover;
                unregisterJumpPopover = null;
                try { prevUnreg(); } catch { /* ignore */ }
            }
            root.querySelector('[data-diff-jump-popover]')?.remove();
            toggleBtn?.classList.remove('is-open');
            toggleBtn?.setAttribute('aria-expanded', 'false');
            const chevSlot = toggleBtn?.querySelector('.wbo-diffview-title-chev');
            if (chevSlot) chevSlot.innerHTML = wboIcon('chevron-down', 12);
        };
        if (state.jumpOpen && jumpPopEl) {
            unregisterJumpPopover = registerOpenPopover({
                id: 'diff-jump-popover',
                contains: (target) => jumpPopEl.contains(target) || Boolean(toggleBtn && toggleBtn.contains(target)),
                close: closeJumpPopoverInPlace,
            });
        }
        toggleBtn?.addEventListener('click', () => {
            if (state.jumpOpen) {
                closeJumpPopoverInPlace();
                return;
            }
            state.jumpOpen = true;
            mountJumpPopoverLocal();
        });
        root.querySelectorAll('[data-diff-jump-filter]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.jumpFilter = btn.getAttribute('data-diff-jump-filter') || 'all';
                state.skipIdentical = false;
                if (!passesNavFilter(cleanPairs[state.index]) && !isDirty()) {
                    const first = cleanPairs.findIndex((p) => passesNavFilter(p));
                    if (first >= 0) {
                        state.index = first;
                        syncDraftsFromPair();
                    }
                }
                render();
            });
        });
        const jumpSearchInput = root.querySelector('[data-diff-jump-search]');
        if (jumpSearchInput) {
            let jumpSearchComposing = false;
            const applyJumpSearch = () => {
                if (!jumpSearchInput.isConnected) return;
                state.jumpQuery = jumpSearchInput.value;
                const popEl = root.querySelector('[data-diff-jump-popover]');
                const listEl = popEl?.querySelector('[data-diff-jump-list]');
                if (listEl) {
                    listEl.innerHTML = renderJumpListInnerHtml();
                    bindJumpItemClicks(listEl);
                }
            };
            jumpSearchInput.addEventListener('compositionstart', () => {
                jumpSearchComposing = true;
                if (jumpSearchTimer) {
                    clearTimeout(jumpSearchTimer);
                    jumpSearchTimer = 0;
                }
            });
            jumpSearchInput.addEventListener('compositionend', () => {
                jumpSearchComposing = false;
                if (jumpSearchTimer) {
                    clearTimeout(jumpSearchTimer);
                    jumpSearchTimer = 0;
                }
                applyJumpSearch();
            });
            jumpSearchInput.addEventListener('input', (e) => {
                if (jumpSearchComposing || e.isComposing) return;
                if (jumpSearchTimer) clearTimeout(jumpSearchTimer);
                if (!jumpSearchInput.value) {
                    jumpSearchTimer = 0;
                    applyJumpSearch();
                    return;
                }
                jumpSearchTimer = setTimeout(() => {
                    jumpSearchTimer = 0;
                    applyJumpSearch();
                }, 120);
            });
        }
        const jumpTo = (idx) => {
            if (!Number.isInteger(idx) || idx < 0 || idx >= cleanPairs.length) return;
            guardDirty(() => {
                state.index = idx;
                state.jumpOpen = false;
                syncDraftsFromPair();
                render();
            });
        };
        const bindJumpItemClicks = (container) => {
            container.querySelectorAll('[data-diff-jump-idx]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    jumpTo(Number(btn.getAttribute('data-diff-jump-idx')));
                });
            });
        };
        bindJumpItemClicks(root);
        const mountJumpPopoverLocal = () => {
            if (!toggleBtn || !root.isConnected) return;
            const holder = document.createElement('div');
            holder.innerHTML = renderJumpPopoverHtml();
            const pop = holder.querySelector('[data-diff-jump-popover]');
            if (!pop) return;
            const stage = root.querySelector('.wbo-diffview-stage');
            stage ? root.insertBefore(pop, stage) : root.appendChild(pop);
            toggleBtn.classList.add('is-open');
            toggleBtn.setAttribute('aria-expanded', 'true');
            const chev = toggleBtn.querySelector('.wbo-diffview-title-chev');
            if (chev) chev.innerHTML = wboIcon('chevron-up', 12);
            pop.querySelectorAll('[data-diff-jump-filter]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    state.jumpFilter = btn.getAttribute('data-diff-jump-filter') || 'all';
                    state.skipIdentical = false;
                    if (!passesNavFilter(cleanPairs[state.index]) && !isDirty()) {
                        const first = cleanPairs.findIndex((p) => passesNavFilter(p));
                        if (first >= 0) {
                            state.index = first;
                            syncDraftsFromPair();
                        }
                    }
                    render({ preserveScroll: true });
                });
            });
            const input = pop.querySelector('[data-diff-jump-search]');
            if (input) {
                let composing = false;
                const apply = () => {
                    if (!input.isConnected) return;
                    state.jumpQuery = input.value;
                    const list = pop.querySelector('[data-diff-jump-list]');
                    if (list) {
                        list.innerHTML = renderJumpListInnerHtml();
                        bindJumpItemClicks(list);
                    }
                };
                input.addEventListener('compositionstart', () => {
                    composing = true;
                    if (jumpPopoverSearchTimer) clearTimeout(jumpPopoverSearchTimer);
                    jumpPopoverSearchTimer = 0;
                });
                input.addEventListener('compositionend', () => {
                    composing = false;
                    if (jumpPopoverSearchTimer) clearTimeout(jumpPopoverSearchTimer);
                    jumpPopoverSearchTimer = 0;
                    apply();
                });
                input.addEventListener('input', (e) => {
                    if (composing || e.isComposing) return;
                    if (jumpPopoverSearchTimer) clearTimeout(jumpPopoverSearchTimer);
                    jumpPopoverSearchTimer = 0;
                    if (!input.value) {
                        apply();
                        return;
                    }
                    jumpPopoverSearchTimer = setTimeout(() => {
                        jumpPopoverSearchTimer = 0;
                        apply();
                    }, 120);
                });
            }
            bindJumpItemClicks(pop);
            unregisterJumpPopover = registerOpenPopover({
                id: 'diff-jump-popover',
                contains: (target) => pop.contains(target) || Boolean(toggleBtn && toggleBtn.contains(target)),
                close: closeJumpPopoverInPlace,
            });
        };

        root.querySelectorAll('[data-diff-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-diff-mode');
                state.viewMode = mode === 'line-diff' ? 'line-diff' : 'side-by-side';
                state.needAutoScroll = true;
                render();
            });
        });

        root.querySelector('[data-diff-warn]')?.addEventListener('click', jumpToSyntaxIssue);
        root.querySelectorAll('[data-diff-lines-step]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (btn.disabled) return;
                clearTimeout(autoScrollTimer);
                autoScrollTimer = 0;
                const step = Number(btn.getAttribute('data-diff-lines-step'));
                const diff = currentDiff();
                diff.page += step;
                render();
                const selector = (direction) => `[data-diff-lines-step="${direction}"]:not(:disabled)`;
                const nextButton = root.querySelector(selector(step)) || root.querySelector(selector(-step));
                if (nextButton && isDesktopAutoFocusAllowed()) focusElementPreventScroll(nextButton);
            });
        });
        root.querySelector('[data-diff-prev]')?.addEventListener('click', () => {
            const next = findNextIndex(state.index, -1);
            if (next < 0) return;
            guardDirty(() => {
                state.index = next;
                syncDraftsFromPair();
                render();
            });
        });
        root.querySelector('[data-diff-next]')?.addEventListener('click', () => {
            const next = findNextIndex(state.index, 1);
            if (next < 0) return;
            guardDirty(() => {
                state.index = next;
                syncDraftsFromPair();
                render();
            });
        });

        // Per-column independent entry picker
        root.querySelectorAll('[data-diff-pick]').forEach((sel) => {
            sel.addEventListener('click', (ev) => ev.stopPropagation());
            sel.addEventListener('change', () => {
                const side = sel.getAttribute('data-diff-pick');
                const uid = String(sel.value || '');
                const list = side === 'left' ? leftEntries : rightEntries;
                const hit = list.find((x) => String(x.entry.uid) === uid);
                if (!hit) return;
                guardDirty(() => {
                    if (side === 'left') {
                        state.leftEntry = hit.entry;
                        state.leftDraft = createDraftFromEntry(hit.entry, leftKind);
                        state.dirtyLeft = false;
                    } else {
                        state.rightEntry = hit.entry;
                        state.rightDraft = createDraftFromEntry(hit.entry, rightKind);
                        state.dirtyRight = false;
                    }
                    syncMetadataFoldForEntry();
                    state.needAutoScroll = true;
                    render();
                });
            });
        });

        root.querySelectorAll('[data-diff-ov]').forEach((btn) => {
            btn.addEventListener('pointerdown', () => {
                // WHY: Avoid preventDefault on pointerdown so touch taps/clicks never get suppressed on mobile.
                suppressSelectionClearUntil = Date.now() + 500;
            });
            btn.addEventListener('mousedown', (ev) => {
                // WHY: Pressing toolbar append button blurs/retargets active selection on desktop.
                ev.preventDefault();
                suppressSelectionClearUntil = Date.now() + 500;
            });
            btn.addEventListener('click', () => {
                if (btn.dataset.mode === 'append') {
                    handleAppendSelection(btn.getAttribute('data-diff-ov') === 'left-to-right' ? 'left' : 'right');
                    return;
                }
                handleOverwrite(btn.getAttribute('data-diff-ov'));
            });
        });
        root.querySelector('[data-diff-cancel-pending-create]')?.addEventListener('click', () => {
            state.pendingCreate = null;
            render({ preserveScroll: true });
        });
        root.querySelector('[data-diff-undo]')?.addEventListener('click', () => {
            applyUndoSnapshot();
        });
        const hlToggle = root.querySelector('[data-diff-highlight-toggle]');
        hlToggle?.closest('.wbo-diffview-hl-toggle')?.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
        });
        hlToggle?.addEventListener('change', (e) => {
            state.highlightDiff = Boolean(e.target.checked);
            state.editingSide = null;
            refreshInlineDiffBackdrops();
        });
        root.querySelectorAll('[data-diff-meta-toggle]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-diff-meta-toggle');
                if (side === 'left') state.metaOpenLeft = !state.metaOpenLeft;
                else state.metaOpenRight = !state.metaOpenRight;
                const open = side === 'left' ? state.metaOpenLeft : state.metaOpenRight;
                state.metaPreference[side] = open;
                const body = root.querySelector(`[data-diff-meta-body="${side}"]`);
                if (body) body.hidden = !open;
                btn.classList.toggle('is-open', open);
                btn.setAttribute('aria-expanded', open ? 'true' : 'false');
                const chev = btn.querySelector('.wbo-chevron');
                if (chev) {
                    const nextChev = document.createElement('i');
                    nextChev.className = `fa-solid ${open ? 'fa-chevron-up' : 'fa-chevron-down'} wbo-chevron`;
                    nextChev.setAttribute('aria-hidden', 'true');
                    chev.replaceWith(nextChev);
                }
            });
        });

        root.querySelector('[data-diff-save]')?.addEventListener('click', handleSave);
        root.querySelector('[data-diff-close]')?.addEventListener('click', () => {
            guardDirty(() => closeModal());
        });

        // Confirm dialog (三选一)
        root.querySelector('[data-diff-confirm-cancel]')?.addEventListener('click', () => {
            state.pendingAction = null;
            render({ preserveScroll: true });
        });
        root.querySelector('[data-diff-confirm-discard]')?.addEventListener('click', () => {
            const action = state.pendingAction;
            state.pendingAction = null;
            state.pendingCreate = null;
            state.dirtyLeft = false;
            state.dirtyRight = false;
            state.leftDraft = createDraftFromEntry(state.leftEntry, leftKind);
            state.rightDraft = createDraftFromEntry(state.rightEntry, rightKind);
            if (action) action();
            else render({ preserveScroll: true });
        });
        root.querySelector('[data-diff-confirm-save]')?.addEventListener('click', async () => {
            const action = state.pendingAction;
            state.pendingAction = null;
            const clean = await handleSave();
            if (clean && action) action();
            else if (!clean) render({ preserveScroll: true });
        });

        // Bind direct inline native field editors + 1:1 scroll sync for inline diff backdrop
        wireTriggerModeSegmented(root);
        root.querySelectorAll('[data-diff-field]').forEach((el) => {
            const [side, field] = String(el.getAttribute('data-diff-field') || '').split(':');
            const draft = side === 'left' ? state.leftDraft : state.rightDraft;
            if (!draft) return;

            if (field === 'enabled') {
                el.addEventListener('click', () => {
                    captureUndoSnapshot();
                    draft.enabled = !draft.enabled;
                    el.setAttribute('aria-checked', draft.enabled ? 'true' : 'false');
                    if (side === 'left') state.dirtyLeft = true;
                    else state.dirtyRight = true;
                    syncSaveButtonState();
                    refreshDifferenceIndicators();
                });
                return;
            }

            if (field === 'content') {
                el.value = normalizeTextareaNewlines(draft.content);
                el.addEventListener('focus', () => {
                    const keepMobileSelection = state.mobileFocusActive
                        && state.editingSide === side
                        && state.mobileFocusSelection?.side === side;
                    state.editingSide = side;
                    mobileEditor.enter(side);
                    if (!keepMobileSelection && !state.mobileFocusRestoring) {
                        state.mobileFocusSelection = { side, start: el.selectionStart, end: el.selectionEnd };
                    }
                    refreshInlineDiffBackdrops();
                });
                el.addEventListener('scroll', () => {
                    const back = root.querySelector(`[data-diff-backdrop="${side}"]`);
                    if (back) {
                        back.scrollTop = el.scrollTop;
                        back.scrollLeft = el.scrollLeft;
                    }
                }, { passive: true });

                // Cache the active selection without ever popping a floating toolbar (iOS-safe).
                const cacheSel = () => {
                    const start = Number(el.selectionStart) || 0;
                    const end = Number(el.selectionEnd) || 0;
                    const text = end > start ? String(el.value || '').slice(start, end) : '';
                    if (text.trim()) {
                        if (side === 'left') state.leftSel = text;
                        else state.rightSel = text;
                    } else if (side === 'left') {
                        state.leftSel = '';
                    } else {
                        state.rightSel = '';
                    }
                    updateActionButtons();
                };
                ['select', 'keyup', 'mouseup', 'touchend'].forEach((ev) => {
                    el.addEventListener(ev, cacheSel, { passive: true });
                });
                el.addEventListener('blur', () => {
                    // Wait a tick so clicking toolbar actions (e.g. 上覆盖下 / 保存) finishes cleanly before
                    // folding textarea back into single-layer diff highlight.
                    if (blurExitTimer) clearTimeout(blurExitTimer);
                    blurExitTimer = setTimeout(() => {
                        blurExitTimer = 0;
                        if (!root.isConnected || state.editingSide !== side) return;
                        if (document.activeElement === el) return;
                        if (state.mobileFocusActive) mobileEditor.exit();
                        state.editingSide = null;
                        if (liveDiffTimer) refreshAfterContentEdit();
                        else refreshInlineDiffBackdrops();
                    }, 120);
                });
            }

            const evName = (el.tagName === 'SELECT' || el.type === 'hidden') ? 'change' : 'input';
            el.addEventListener(evName, () => {
                captureUndoSnapshot();
                if (field === 'constant') {
                    draft.constant = el.value === '1';
                } else if (field === 'position' || field === 'depth' || field === 'order') {
                    if (String(el.value ?? '').trim() === '') return;
                    const num = Number(el.value);
                    if (Number.isFinite(num)) draft[field] = num;
                } else {
                    draft[field] = el.value;
                }
                if (side === 'left') state.dirtyLeft = true;
                else state.dirtyRight = true;
                syncSaveButtonState();
                if (field === 'content') {
                    // WHY: Typing a burst should update the preview once without stalling each keystroke.
                    clearTimeout(liveDiffTimer);
                    liveDiffTimer = setTimeout(refreshAfterContentEdit, LIVE_DIFF_DELAY_MS);
                } else {
                    refreshDifferenceIndicators();
                }
            });
        });

        // Mobile-only splitter between the two stacked cards (15%..85%)
        const gridEl = root.querySelector('[data-diff-grid]');
        const splitEl = root.querySelector('[data-diff-split]');
        if (gridEl && splitEl) {
            splitEl.addEventListener('pointerdown', (ev) => {
                ev.preventDefault();
                const pointerId = ev.pointerId;
                try { splitEl.setPointerCapture?.(pointerId); } catch { /* ignore */ }
                const onMove = (moveEv) => {
                    if (moveEv.pointerId !== pointerId) return;
                    const rect = gridEl.getBoundingClientRect();
                    if (rect.height <= 0) return;
                    const ratio = ((moveEv.clientY - rect.top) / rect.height) * 100;
                    state.diffSplit = Math.max(15, Math.min(85, Math.round(ratio)));
                    gridEl.style.setProperty('--wbo-diff-top', `${state.diffSplit}%`);
                };
                stopSplitDrag?.();
                // WHY: closing the window during a drag must release its global handlers.
                stopSplitDrag = () => {
                    window.removeEventListener('pointermove', onMove, true);
                    window.removeEventListener('pointerup', onUp, true);
                    window.removeEventListener('pointercancel', onUp, true);
                    stopSplitDrag = null;
                };
                const onUp = (upEv) => {
                    if (upEv.pointerId === pointerId) stopSplitDrag?.();
                };
                window.addEventListener('pointermove', onMove, true);
                window.addEventListener('pointerup', onUp, true);
                window.addEventListener('pointercancel', onUp, true);
            });
        }

        if (savedScrolls) {
            const restoreScroll = (sel, pos) => {
                if (!pos) return;
                const el = root.querySelector(sel);
                if (el) {
                    el.scrollTop = pos.top;
                    el.scrollLeft = pos.left;
                }
            };
            restoreScroll('.wbo-diffview-stage', savedScrolls.stage);
            restoreScroll('[data-diff-backdrop="left"]', savedScrolls.leftBackdrop);
            restoreScroll('[data-diff-backdrop="right"]', savedScrolls.rightBackdrop);
            restoreScroll('[data-diff-field="left:content"]', savedScrolls.leftTextarea);
            restoreScroll('[data-diff-field="right:content"]', savedScrolls.rightTextarea);
            restoreScroll('.wbo-diffview-lines', savedScrolls.linesBody);
        }

        if (state.needAutoScroll) {
            state.needAutoScroll = false;
            clearTimeout(autoScrollTimer);
            autoScrollTimer = setTimeout(() => {
                autoScrollTimer = 0;
                if (root.isConnected) scrollToFirstDiff();
            }, 0);
        }
    }

    render();

    return {
        close: () => guardDirty(() => closeModal()),
        destroy: cleanupView,
        render,
        isDirty,
        isCloseProtected: () => Boolean(isDirty() || state.pendingAction || state.saving),
        guardDirty,
    };
}

export function openEntryCompareDiffModal(opts = {}) {
    void loadWorkbenchStyles();
    const cleanPairs = Array.isArray(opts.pairs) ? opts.pairs.filter((p) => p && (p.left || p.right)) : [];
    if (cleanPairs.length === 0) {
        showToast('info', '没有可供对比的条目');
        return null;
    }

    let view = null;
    const bodyHtml = `<div class="wbo-diffview-root" data-diffview-root></div>`;
    const created = createSubModal('', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        stack: opts.stack !== undefined ? opts.stack : true,
        floating: true,
        windowClass: 'wbo-diffview-modal',
        desktopWindowId: 'compare',
        closeProtection: {
            isProtected: () => Boolean(view?.isCloseProtected()),
            requestClose: () => view ? view.close() : closeSubModal({ overlay }),
        },
        onCleanup: () => view?.destroy?.(),
    });
    const overlay = created?.overlay || null;
    const modal = created?.modal || null;
    if (!modal) return null;

    modal.classList.add('wbo-diffview-modal');
    const defaultHeader = modal.querySelector('.wbo-modal-header');
    if (defaultHeader) defaultHeader.classList.add('wbo-stitch-hidden-header');

    const root = modal.querySelector('[data-diffview-root]');
    const closeModal = () => {
        closeSubModal({ overlay, force: true });
    };

    view = mountEntryCompareDiffView(root, {
        ...opts,
        pairs: cleanPairs,
        onClose: closeModal,
    });

    return {
        overlay,
        modal,
        close: () => (view ? view.close() : closeModal()),
        isDirty: () => (view ? view.isDirty() : false),
    };
}
