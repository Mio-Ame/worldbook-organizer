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
    computeDetailedLineDiff,
    computeLineDiff,
} from './core/stitch.js';
import {
    analyzeEntrySyntax,
    summarizeSyntaxIssues,
} from './core/syntax.js';
import { focusElementPreventScroll } from './scroll-guard.js';
import { middleNameHtml } from './middle-name.js';
import { wboIcon } from './icons.js';
import { loadWorkbenchStyles } from './workbench-styles.js';

await loadWorkbenchStyles();

function createDraftFromEntry(entry, kind) {
    if (!entry) return null;
    const isPreset = kind === 'preset' || entry.sourceKind === 'preset';
    const disabled = entry.disabled !== undefined
        ? Boolean(entry.disabled)
        : (entry.disable !== undefined ? Boolean(entry.disable) : false);
    return {
        uid: String(entry.uid ?? entry.identifier ?? ''),
        isPreset,
        title: String(entry.title ?? entry.comment ?? entry.name ?? ''),
        content: String(entry.content ?? ''),
        enabled: !disabled,
        constant: entry.constant !== undefined ? Boolean(entry.constant) : true,
        keysText: Array.isArray(entry.keys) ? entry.keys.join(', ') : '',
        role: String(entry.role || 'system').toLowerCase(),
        position: Number.isFinite(Number(entry.position)) ? Number(entry.position) : 0,
        depth: Number.isFinite(Number(entry.depth)) ? Number(entry.depth) : 4,
        order: Number.isFinite(Number(entry.order)) ? Number(entry.order) : 100,
    };
}

function buildNativePatchFromDraft(draft) {
    if (draft.isPreset) {
        return {
            name: draft.title.trim() || '(无标题)',
            content: draft.content,
            enabled: Boolean(draft.enabled),
            role: draft.role,
            injection_position: Number(draft.position) === 1 ? 1 : 0,
            injection_depth: Number.isFinite(Number(draft.depth)) ? Number(draft.depth) : 4,
            injection_order: Number.isFinite(Number(draft.order)) ? Number(draft.order) : 100,
        };
    }
    const keys = String(draft.keysText ?? '')
        .split(/[,，\n]/)
        .map((k) => k.trim())
        .filter(Boolean);
    return {
        comment: draft.title.trim() || '(无标题)',
        content: draft.content,
        disable: !draft.enabled,
        constant: Boolean(draft.constant),
        selective: !draft.constant,
        key: keys,
        position: Number.isFinite(Number(draft.position)) ? Number(draft.position) : 0,
        depth: Number.isFinite(Number(draft.depth)) ? Number(draft.depth) : 4,
        order: Number.isFinite(Number(draft.order)) ? Number(draft.order) : 100,
    };
}

async function persistEntryPatch(kind, targetName, uid, draft) {
    if (!targetName || !uid || !draft) return { ok: false, error: '目标不存在' };
    const patch = buildNativePatchFromDraft(draft);
    if (kind === 'preset') {
        return savePresetEntryPatch(targetName, uid, patch);
    }
    return saveWorldbookEntryPatch(targetName, uid, patch);
}

/** Create a brand-new native entry on the target side from an existing draft. */
async function createEntryFromDraft(kind, targetName, draft) {
    if (!targetName || !draft) return { ok: false, error: '目标不存在' };
    const patch = buildNativePatchFromDraft(draft);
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
    entry.title = draft.title.trim() || '(无标题)';
    entry.content = draft.content;
    entry.disabled = !draft.enabled;
    entry.disable = !draft.enabled;
    entry.constant = Boolean(draft.constant);
    entry.keys = String(draft.keysText ?? '').split(/[,，\n]/).map((k) => k.trim()).filter(Boolean);
    entry.role = draft.role;
    entry.position = draft.position;
    entry.depth = draft.depth;
    entry.order = draft.order;
}

function renderInlineSegmentsHtml(segments = []) {
    return segments.map((seg) => {
        if (seg.type === 'del') return `<mark class="wbo-diff-tok-del">${esc(seg.text)}</mark>`;
        if (seg.type === 'add') return `<mark class="wbo-diff-tok-add">${esc(seg.text)}</mark>`;
        return esc(seg.text);
    }).join('');
}

function renderBackdropHtmlFromOps(side, diff) {
    const lines = [];
    for (const item of diff) {
        // computeDetailedLineDiff emits 'same' for unchanged rows — must be painted too, otherwise
        // line metrics collapse and single-layer diff text would lose unchanged context.
        const isSame = item.type === 'same' || item.type === 'eq';
        if (isSame) lines.push({ text: item.text, cls: 'is-eq', segments: null });
        else if (side === 'left' && item.type === 'del') {
            lines.push({
                text: item.text,
                cls: item.pairedModified ? 'is-mod-line' : 'is-del',
                segments: item.pairedModified ? item.segments : null,
            });
        } else if (side === 'right' && item.type === 'add') {
            lines.push({
                text: item.text,
                cls: item.pairedModified ? 'is-mod-line' : 'is-add',
                segments: item.pairedModified ? item.segments : null,
            });
        }
    }
    if (lines.length === 0) return '';
    const html = lines.map((l, idx) => {
        const suffix = idx < lines.length - 1 ? '\n' : '';
        const bodyHtml = Array.isArray(l.segments) ? renderInlineSegmentsHtml(l.segments) : esc(l.text);
        return `<span class="wbo-diff-hl-line ${l.cls}">${bodyHtml}${suffix}</span>`;
    }).join('');
    // A trailing empty line must still occupy one line box, mirroring the textarea's caret line.
    return lines[lines.length - 1].text === '' ? `${html} ` : html;
}

/**
 * Build per-line / per-token highlight HTML aligned 1:1 with the `<textarea>` lines.
 */
function renderInlineBackdropHtml(side, leftText, rightText) {
    const lStr = String(leftText ?? '');
    const rStr = String(rightText ?? '');
    return renderBackdropHtmlFromOps(side, computeDetailedLineDiff(lStr, rStr));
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
    preserveExplicitSameEntry = false,
    onSaveDraftPatch = null,
    onCreateDraftEntry = null,
    onSaved = null,
    onCreated = null,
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
        metaOpenLeft: false,
        metaOpenRight: false,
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
        saving: false,
    };

    const leftEntries = cleanPairs
        .map((p, idx) => ({ entry: p.left, pairIdx: idx }))
        .filter((x) => x.entry);
    const rightEntries = cleanPairs
        .map((p, idx) => ({ entry: p.right, pairIdx: idx }))
        .filter((x) => x.entry);

    const classifyPairStatus = (pair) => {
        if (!pair.left || !pair.right) return 'only';
        if (pair.left.stitchStatus === 'modified' || pair.right.stitchStatus === 'modified') return 'modified';
        if (String(pair.left.content ?? '').trim() !== String(pair.right.content ?? '').trim()) return 'modified';
        return 'same';
    };

    // Per-entry original drafts so 恢复 still works after independently switching one column.
    const initialDraftByKey = new Map();
    cleanPairs.forEach((p) => {
        const l = createDraftFromEntry(p.left, leftKind);
        const r = createDraftFromEntry(p.right, rightKind);
        if (l) initialDraftByKey.set(`left:${l.uid}`, l);
        if (r) initialDraftByKey.set(`right:${r.uid}`, r);
    });

    const currentPair = () => cleanPairs[state.index] || { left: null, right: null };
    const isDirty = () => Boolean(state.dirtyLeft || state.dirtyRight || state.pendingCreate);

    /** Prev/next and counter strictly follow the active filter; 全部 mode can also skip identical entries. */
    // WHY: An explicitly opened identical entry takes priority over the default navigation group.
    if (!(preserveExplicitSameEntry && classifyPairStatus(cleanPairs[state.index]) === 'same')) {
        if (resolvedDefaultFilter === 'skip-identical' && skipIdentical === true) {
            state.skipIdentical = true;
        } else if (resolvedDefaultFilter !== 'all') {
            if (cleanPairs.some((pair) => classifyPairStatus(pair) === 'modified')) state.jumpFilter = 'modified';
            else if (cleanPairs.some((pair) => pair.left && !pair.right)) state.jumpFilter = 'only-left';
            else if (cleanPairs.some((pair) => pair.right && !pair.left)) state.jumpFilter = 'only-right';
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

    const syncDraftsFromPair = () => {
        const pair = currentPair();
        state.leftEntry = pair.left || null;
        state.rightEntry = pair.right || null;
        state.leftDraft = createDraftFromEntry(pair.left, leftKind);
        state.rightDraft = createDraftFromEntry(pair.right, rightKind);
        state.editingSide = null;
        state.dirtyLeft = false;
        state.dirtyRight = false;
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
    let backdropRaf = 0;
    let blurExitTimer = 0;
    let stopSplitDrag = null;

    const cleanupView = () => {
        stopSplitDrag?.();
        if (blurExitTimer) {
            clearTimeout(blurExitTimer);
            blurExitTimer = 0;
        }
        if (backdropRaf && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(backdropRaf);
            backdropRaf = 0;
        }
        globalThis.removeEventListener?.('resize', handleViewportResize);
        if (typeof unregisterJumpPopover === 'function') {
            try { unregisterJumpPopover(); } catch { /* ignore */ }
            unregisterJumpPopover = null;
        }
    };

    function handleViewportResize() {
        if (root.isConnected) updateActionButtons();
    }
    globalThis.addEventListener?.('resize', handleViewportResize);

    const closeModal = () => {
        cleanupView();
        if (typeof onClose === 'function') onClose();
    };

    /** Run an action, but ask first when there are unsaved edits. */
    function guardDirty(action) {
        if (!isDirty()) {
            action();
            return;
        }
        state.pendingAction = action;
        render();
    }

    function syncSaveButtonState() {
        const saveBtn = root.querySelector('[data-diff-save]');
        if (saveBtn) {
            saveBtn.disabled = !isDirty() || state.saving;
        }
    }

    /** Jump both editors to the first differing line, leaving ~2 lines of context above. */
    function scrollToFirstDiff() {
        if (state.viewMode !== 'side-by-side') return;
        const l = state.leftDraft;
        const r = state.rightDraft;
        if (!l || !r) return;
        const diff = computeLineDiff(String(l.content ?? ''), String(r.content ?? ''));
        let li = 0;
        let ri = 0;
        let first = null;
        for (const item of diff) {
            if (item.type === 'del') {
                if (!first) first = { li, ri };
                li += 1;
            } else if (item.type === 'add') {
                if (!first) first = { li, ri };
                ri += 1;
            } else {
                li += 1;
                ri += 1;
            }
        }
        if (!first) return;
        const apply = (side, line) => {
            const ta = root.querySelector(`[data-diff-field="${side}:content"]`);
            const back = root.querySelector(`[data-diff-backdrop="${side}"]`);
            const scroller = (back && !back.hidden && state.highlightDiff && state.editingSide !== side) ? back : (ta || back);
            if (!scroller) return;
            const cs = getComputedStyle(scroller);
            const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) * 1.6) || 21;
            const top = Math.max(0, line * lh - lh * 2);
            if (ta) ta.scrollTop = top;
            if (back) back.scrollTop = top;
        };
        apply('left', first.li);
        apply('right', first.ri);
    }

    function refreshInlineDiffBackdrops() {
        if (!root.isConnected) return;
        const lText = state.leftDraft?.content ?? '';
        const rText = state.rightDraft?.content ?? '';
        const canHighlight = state.highlightDiff && Boolean(state.leftDraft) && Boolean(state.rightDraft);
        const lBack = root.querySelector('[data-diff-backdrop="left"]');
        const rBack = root.querySelector('[data-diff-backdrop="right"]');
        const syncScroll = (back, side) => {
            const ta = root.querySelector(`[data-diff-field="${side}:content"]`);
            const stage = back?.closest?.('.wbo-diffview-editor-stage');
            const singleLayer = Boolean(canHighlight && state.editingSide !== side);
            if (stage) stage.classList.toggle('is-single-layer-hl', singleLayer);
            if (back && ta && state.editingSide === side) {
                back.scrollTop = ta.scrollTop;
                back.scrollLeft = ta.scrollLeft;
            } else if (back && ta && singleLayer) {
                ta.scrollTop = back.scrollTop;
                ta.scrollLeft = back.scrollLeft;
            }
        };
        const diffOps = canHighlight ? computeDetailedLineDiff(String(lText), String(rText)) : null;
        if (lBack) {
            const prevTop = lBack.scrollTop;
            lBack.hidden = !canHighlight;
            lBack.innerHTML = diffOps ? renderBackdropHtmlFromOps('left', diffOps) : '';
            if (state.editingSide !== 'left') lBack.scrollTop = prevTop;
            syncScroll(lBack, 'left');
        }
        if (rBack) {
            const prevTop = rBack.scrollTop;
            rBack.hidden = !canHighlight;
            rBack.innerHTML = diffOps ? renderBackdropHtmlFromOps('right', diffOps) : '';
            if (state.editingSide !== 'right') rBack.scrollTop = prevTop;
            syncScroll(rBack, 'right');
        }
    }

    function scheduleInlineDiffRefresh() {
        if (backdropRaf) return;
        const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0);
        backdropRaf = raf(() => {
            backdropRaf = 0;
            refreshInlineDiffBackdrops();
        });
    }

    async function handleSave() {
        if (state.saving) return false;
        const tasks = [];
        if (state.dirtyLeft && state.leftEntry && state.leftDraft && canPersistLeft) {
            tasks.push({ side: 'left', kind: leftKind, name: leftName, entry: state.leftEntry, draft: state.leftDraft, draftSnap: { ...state.leftDraft } });
        }
        if (state.dirtyRight && state.rightEntry && state.rightDraft && canPersistRight) {
            tasks.push({ side: 'right', kind: rightKind, name: rightName, entry: state.rightEntry, draft: state.rightDraft, draftSnap: { ...state.rightDraft } });
        }
        if (tasks.length === 0 && !state.pendingCreate) {
            showToast('info', '当前没有可保存的修改');
            return false;
        }
        state.saving = true;
        state.editingSide = null;
        render();
        let savedCount = 0;
        const isDraftBacked = typeof onSaveDraftPatch === 'function';
        try {
            for (const t of tasks) {
                const res = isDraftBacked
                    ? await onSaveDraftPatch(t.side, t.entry.uid, buildNativePatchFromDraft(t.draftSnap))
                    : await persistEntryPatch(t.kind, t.name, t.entry.uid, t.draftSnap);
                if (!res?.ok) {
                    showToast('error', res?.error || `保存${t.side === 'left' ? '左侧' : '右侧'}条目失败`);
                } else {
                    applyDraftToEntryObject(t.entry, t.draftSnap);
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
                if (await createCounterpart(toRight, draft)) state.pendingCreate = null;
            }
        } finally {
            state.saving = false;
        }
        if (savedCount > 0) {
            showToast('success', isDraftBacked
                ? `已写入工作台内存草稿（${savedCount} 侧），点缝合页「保存」生效`
                : `已同步保存 ${savedCount} 侧原生条目数据`);
        }
        if (root.isConnected) render();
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
            tgtDraft.content = srcDraft.content;
            if (toRight) state.dirtyRight = true;
            else state.dirtyLeft = true;
            state.editingSide = null;
            render();
            return;
        }

        if (!tgtName) {
            showToast('info', '对面未选择世界书/预设，无法新建条目');
            return;
        }
        if (typeof onCreateDraftEntry !== 'function') {
            // WHY: The standalone view can write native data only through its Save action.
            state.pendingCreate = { toRight, draft: { ...srcDraft } };
            render();
            return;
        }
        state.saving = true;
        render();
        try {
            await createCounterpart(toRight, srcDraft);
        } finally {
            state.saving = false;
            if (root.isConnected) render();
        }
    }

    async function createCounterpart(toRight, sourceDraft) {
        const tgtName = toRight ? rightName : leftName;
        const tgtKind = toRight ? rightKind : leftKind;
        const targetIdx = state.index;
        const pair = currentPair();
        const draftSnap = { ...sourceDraft, isPreset: tgtKind === 'preset' };
        const res = typeof onCreateDraftEntry === 'function'
            ? await onCreateDraftEntry(toRight ? 'right' : 'left', buildNativePatchFromDraft(draftSnap))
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
            if (createdDraft) initialDraftByKey.set(`right:${createdDraft.uid}`, { ...createdDraft });
            if (state.index === targetIdx) {
                state.rightEntry = entry;
                state.rightDraft = createdDraft;
                state.dirtyRight = false;
            }
        } else {
            pair.left = entry;
            leftEntries.push({ entry, pairIdx: targetIdx });
            if (createdDraft) initialDraftByKey.set(`left:${createdDraft.uid}`, { ...createdDraft });
            if (state.index === targetIdx) {
                state.leftEntry = entry;
                state.leftDraft = createdDraft;
                state.dirtyLeft = false;
            }
        }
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
        if (!sel) {
            showToast('info', '请先在正文中选中要追加的片段');
            return;
        }
        if (!tgtDraft) {
            showToast('info', '对面没有对应条目，请先使用「复制」');
            return;
        }
        const base = String(tgtDraft.content ?? '');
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
        refreshInlineDiffBackdrops();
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
                btn.disabled = false;
                btn.dataset.mode = 'append';
                btn.title = '把当前选中的正文片段追加到对面末尾';
                return;
            }
            delete btn.dataset.mode;
            if (tgtDraft) {
                btn.textContent = baseLabel;
                btn.disabled = false;
                btn.title = vert ? '用本侧正文覆盖对面正文' : '用本侧正文覆盖对面正文';
            } else {
                btn.textContent = vert
                    ? (side === 'left' ? '复制到下方' : '复制到上方')
                    : (side === 'left' ? '复制到右侧' : '复制到左侧');
                btn.disabled = false;
                btn.title = '对面没有对应条目：点击新建并写入本侧内容';
            }
        };
        apply(lBtn, 'left');
        apply(rBtn, 'right');
    }

    function renderSideEditorColHtml(side, label, draft, otherDraft, canPersist) {
        const sideEntries = side === 'left' ? leftEntries : rightEntries;
        const curUid = String((side === 'left' ? state.leftEntry : state.rightEntry)?.uid ?? '');
        const pickOptions = sideEntries.map((item) => {
            const t = String(item.entry.title || '(无标题)');
            return `<option value="${esc(item.entry.uid)}"${String(item.entry.uid) === curUid ? ' selected' : ''}>${esc(t)}</option>`;
        }).join('');
        const pickHtml = sideEntries.length > 1
            ? `<span class="wbo-diffview-col-pick-wrap"><select class="wbo-select wbo-diffview-col-pick" data-diff-pick="${side}" title="${esc(label)} · 切换本侧条目" aria-label="切换本侧对比条目">${pickOptions}</select><span class="wbo-diffview-col-pick-chev" aria-hidden="true">${wboIcon('chevron-down', 12)}</span></span>`
            : '';

        if (!draft) {
            return `
                <div class="wbo-diffview-col is-empty-side" data-diff-col="${side}">
                    <div class="wbo-diffview-col-head">
                        <span class="wbo-diffview-col-title" title="${esc(label)}">${middleNameHtml(label, esc)}</span>
                        <div class="wbo-diffview-col-head-right">
                            ${pickHtml}
                            <span class="wbo-diffview-empty-badge">无对应条目</span>
                        </div>
                    </div>
                    <div class="wbo-empty-state">该侧没有匹配的条目</div>
                </div>
            `;
        }
        const readOnlyAttr = canPersist ? '' : 'disabled';
        const diffTrigger = otherDraft && (
            (draft.isPreset ? draft.role : (draft.constant ? 'constant' : 'selective')) !==
            (otherDraft.isPreset ? otherDraft.role : (otherDraft.constant ? 'constant' : 'selective'))
        );
        const diffDepth = otherDraft && draft.depth !== otherDraft.depth;
        const diffOrder = otherDraft && draft.order !== otherDraft.order;
        const diffEnabled = otherDraft && draft.enabled !== otherDraft.enabled;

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
        const lText = state.leftDraft?.content ?? '';
        const rText = state.rightDraft?.content ?? '';
        // No counterpart => no comparison => keep the body clean white (never paint the whole text green/red).
        const hasBackdropHighlight = Boolean(state.highlightDiff && otherDraft);
        const isSingleLayerHl = Boolean(hasBackdropHighlight && state.editingSide !== side);
        const backdropHtml = hasBackdropHighlight ? renderInlineBackdropHtml(side, lText, rText) : '';

        return `
            <div class="wbo-diffview-col" data-diff-col="${side}">
                <div class="wbo-diffview-col-head">
                    <span class="wbo-diffview-col-title" title="${esc(label)}">${middleNameHtml(label, esc)}</span>
                    <div class="wbo-diffview-col-head-right">
                        ${pickHtml}
                        <button type="button" class="wbo-diffview-meta-toggle${metaOpen ? ' is-open' : ''}" data-diff-meta-toggle="${side}" aria-expanded="${metaOpen ? 'true' : 'false'}">
                            <span>属性设置</span>
                            <i class="fa-solid ${metaOpen ? 'fa-chevron-up' : 'fa-chevron-down'} wbo-chevron" aria-hidden="true"></i>
                        </button>
                        <label class="wbo-diffview-inline-switch${diffEnabled ? ' is-meta-diff' : ''}">
                            <button type="button" class="wbo-stitch-switch" role="switch" aria-label="启用条目" title="启用条目" aria-checked="${draft.enabled ? 'true' : 'false'}" data-diff-field="${side}:enabled" ${readOnlyAttr}></button>
                        </label>
                    </div>
                </div>
                <div class="wbo-diffview-meta-editor" data-diff-meta-body="${side}"${metaOpen ? '' : ' hidden'}>
                    <div class="wbo-diffview-field-row">
                        <label class="wbo-diffview-field is-grow">
                            <span>标题</span>
                            <input type="text" class="wbo-input wbo-stitch-filter-input" data-diff-field="${side}:title" value="${esc(draft.title)}" spellcheck="false" ${readOnlyAttr}>
                        </label>
                        ${draft.isPreset ? `
                            <label class="wbo-diffview-field${diffTrigger ? ' is-meta-diff' : ''}">
                                <span>Role</span>
                                <select class="wbo-select wbo-stitch-policy-select" data-diff-field="${side}:role" ${readOnlyAttr}>
                                    <option value="system"${draft.role === 'system' ? ' selected' : ''}>System</option>
                                    <option value="user"${draft.role === 'user' ? ' selected' : ''}>User</option>
                                    <option value="assistant"${draft.role === 'assistant' ? ' selected' : ''}>Assistant</option>
                                </select>
                            </label>
                        ` : `
                            <label class="wbo-diffview-field${diffTrigger ? ' is-meta-diff' : ''}">
                                <span>触发</span>
                                <select class="wbo-select wbo-stitch-policy-select" data-diff-field="${side}:constant" ${readOnlyAttr}>
                                    <option value="1"${draft.constant ? ' selected' : ''}>常驻</option>
                                    <option value="0"${!draft.constant ? ' selected' : ''}>关键词</option>
                                </select>
                            </label>
                        `}
                    </div>
                    <div class="wbo-diffview-field-row">
                        ${!draft.isPreset ? `
                            <label class="wbo-diffview-field is-grow">
                                <span>关键词</span>
                                <input type="text" class="wbo-input wbo-stitch-filter-input" data-diff-field="${side}:keysText" value="${esc(draft.keysText)}" placeholder="逗号分隔..." spellcheck="false" ${readOnlyAttr}>
                            </label>
                        ` : ''}
                        <label class="wbo-diffview-field">
                            <span>位置</span>
                            <select class="wbo-select wbo-stitch-policy-select" data-diff-field="${side}:position" ${readOnlyAttr}>
                                ${draft.isPreset ? `
                                    <option value="0"${Number(draft.position) !== 1 ? ' selected' : ''}>相对位置</option>
                                    <option value="1"${Number(draft.position) === 1 ? ' selected' : ''}>聊天内 @D</option>
                                ` : wbPosOptions.map((p) => `<option value="${p.value}"${Number(draft.position) === Number(p.value) ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}
                            </select>
                        </label>
                        <label class="wbo-diffview-field is-num${diffDepth ? ' is-meta-diff' : ''}">
                            <span>深度</span>
                            <input type="number" class="wbo-input wbo-stitch-num-input" data-diff-field="${side}:depth" value="${draft.depth}" ${readOnlyAttr}>
                        </label>
                        <label class="wbo-diffview-field is-num${diffOrder ? ' is-meta-diff' : ''}">
                            <span>顺序</span>
                            <input type="number" class="wbo-input wbo-stitch-num-input" data-diff-field="${side}:order" value="${draft.order}" ${readOnlyAttr}>
                        </label>
                    </div>
                </div>
                <div class="wbo-diffview-editor-stage${isSingleLayerHl ? ' is-single-layer-hl' : ''}">
                    <div class="wbo-diffview-backdrop" data-diff-backdrop="${side}" aria-hidden="${isSingleLayerHl ? 'false' : 'true'}"${hasBackdropHighlight ? '' : ' hidden'} title="${isSingleLayerHl ? '点击正文进入编辑' : ''}">${backdropHtml}</div>
                    <textarea class="wbo-diffview-textarea" data-diff-field="${side}:content" spellcheck="false" ${readOnlyAttr}>${esc(String(draft.content ?? '').startsWith('\n') ? `\n${draft.content}` : (draft.content ?? ''))}</textarea>
                </div>
            </div>
        `;
    }

    function renderStageHtml() {
        const lText = state.leftDraft?.content ?? '';
        const rText = state.rightDraft?.content ?? '';

        if (state.viewMode === 'line-diff') {
            const diffLines = computeDetailedLineDiff(lText, rText).slice(0, 600);
            return `
                <div class="wbo-diffview-unified" data-diffview-unified>
                    <div class="wbo-diffview-col-head">
                        <span>行级 Diff（${esc(leftLabel)} → ${esc(rightLabel)}）</span>
                        <span>共 ${diffLines.length} 行</span>
                    </div>
                    <div class="wbo-diffview-lines">
                        ${diffLines.map((line) => {
                            const sign = line.type === 'add' ? '+' : (line.type === 'del' ? '-' : ' ');
                            const cls = line.pairedModified ? 'is-mod-line' : `is-${line.type}`;
                            const body = Array.isArray(line.segments)
                                ? renderInlineSegmentsHtml(line.segments)
                                : esc(line.text || ' ');
                            return `
                                <div class="wbo-diffview-line ${cls}">
                                    <span class="wbo-diffview-lno">${line.lineA ?? ''}</span>
                                    <span class="wbo-diffview-lno">${line.lineB ?? ''}</span>
                                    <span class="wbo-diffview-sign">${sign}</span>
                                    <span class="wbo-diffview-text">${body}</span>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
        }

        // Single-body side-by-side inline editor with direct overlay diff highlight (zero duplicate bottom pane)
        const emptyClass = `${state.leftDraft ? '' : ' is-left-empty'}${state.rightDraft ? '' : ' is-right-empty'}`;
        return `
            <div class="wbo-diffview-sbs" data-diffview-sbs>
                <div class="wbo-diffview-edit-grid${emptyClass}" data-diff-grid style="--wbo-diff-top:${state.diffSplit}%">
                    ${renderSideEditorColHtml('left', leftLabel, state.leftDraft, state.rightDraft, canPersistLeft)}
                    <div class="wbo-diffview-mobile-divider" data-diff-split title="拖动调整上下比例" aria-label="调整上下比例">
                        <span class="wbo-diffview-split-bar"></span>
                    </div>
                    ${renderSideEditorColHtml('right', rightLabel, state.rightDraft, state.leftDraft, canPersistRight)}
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

    function renderJumpPopoverHtml() {
        if (!state.jumpOpen) return '';
        const sections = buildJumpSections();
        const total = sections.reduce((n, sec) => n + sec.items.length, 0);

        const badgeFor = (st, secId) => {
            if (st === 'modified') return '<span class="wbo-stitch-badge is-modified">有差异</span>';
            if (secId === 'only-left') return '<span class="wbo-stitch-badge is-only">仅左侧</span>';
            if (secId === 'only-right') return '<span class="wbo-stitch-badge is-only">仅右侧</span>';
            return '<span class="wbo-stitch-badge is-same">相同</span>';
        };

        return `
            <div class="wbo-diffview-jump-popover" data-diff-jump-popover>
                <div class="wbo-diffview-jump-head">
                    <input type="search" class="wbo-input wbo-stitch-filter-input" data-diff-jump-search value="${esc(state.jumpQuery)}" placeholder="搜索条目标题快速跳转..." autocomplete="off" spellcheck="false">
                    <div class="wbo-diffview-seg" role="tablist">
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'all' ? ' is-active' : ''}" data-diff-jump-filter="all">全部</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'modified' ? ' is-active' : ''}" data-diff-jump-filter="modified">有差异</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'only-left' ? ' is-active' : ''}" data-diff-jump-filter="only-left" title="${esc(leftLabel)}">仅左侧</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'only-right' ? ' is-active' : ''}" data-diff-jump-filter="only-right" title="${esc(rightLabel)}">仅右侧</button>
                    </div>
                </div>
                <div class="wbo-diffview-jump-list" data-diff-jump-list>
                    ${total === 0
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
                        `).join('')}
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

    /** 当前条目的语法体检结果（对比顶部三角警告，带文字提示且点击直达出错行） */
    function currentSyntaxIssues() {
        const pair = currentPair();
        const drafts = [state.leftDraft, state.rightDraft].filter(Boolean);
        const texts = drafts.length > 0
            ? drafts.map((d) => String(d.content ?? ''))
            : [String(pair?.left?.content ?? ''), String(pair?.right?.content ?? '')];
        const issues = [];
        for (const text of texts) {
            const res = analyzeEntrySyntax(text);
            for (const issue of res.issues) {
                if (!issues.some((x) => x.message === issue.message)) issues.push(issue);
            }
        }
        return issues.sort((a, b) => a.line - b.line);
    }

    function renderSyntaxWarnHtml() {
        const issues = currentSyntaxIssues();
        if (issues.length === 0) return '';
        const tip = summarizeSyntaxIssues(issues);
        const shortMsg = String(issues[0]?.message || '语法警告');
        return `<button type="button" class="wbo-diffview-warn-chip" data-diff-warn title="${esc(tip)}" aria-label="${esc(tip)}">${wboIcon('alert-triangle', 13)}<span>${esc(shortMsg)}${issues.length > 1 ? ` 等 ${issues.length} 处` : ''}</span></button>`;
    }

    function render() {
        if (!root.isConnected) {
            cleanupView();
            return;
        }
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

        root.innerHTML = `
            <div class="wbo-diffview-topbar" data-wbo-drag-handle title="按住顶栏空白处可拖动窗口">
                <div class="wbo-diffview-topbar-main">
                    <div class="wbo-diffview-top-left">
                        <button type="button" class="wbo-diffview-back-btn" data-diff-close>返回</button>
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
                        <button type="button" class="wbo-diffview-save-btn" data-diff-save ${!hasDirty || state.saving ? 'disabled' : ''}>${state.saving ? '保存中...' : '保存'}</button>
                    </div>
                </div>
                <div class="wbo-diffview-topbar-sub">
                    <label class="wbo-stitch-check-label wbo-diffview-hl-toggle">
                        <input type="checkbox" class="wbo-stitch-checkbox" data-diff-highlight-toggle ${state.highlightDiff ? 'checked' : ''}>
                        <span>高亮差异</span>
                    </label>
                    ${renderSyntaxWarnHtml()}
                    <div class="wbo-diffview-sub-actions">
                        <button type="button" class="wbo-stitch-status-pill" data-diff-ov="left-to-right" ${state.saving ? 'disabled' : ''}>左覆盖右</button>
                        <button type="button" class="wbo-stitch-status-pill" data-diff-ov="right-to-left" ${state.saving ? 'disabled' : ''}>右覆盖左</button>
                        <button type="button" class="wbo-stitch-status-pill" data-diff-restore-initial title="恢复当前条目到打开对比时的最初内容">恢复</button>
                        <button type="button" class="wbo-stitch-status-pill${state.viewMode === 'line-diff' ? ' is-active' : ''}" data-diff-mode="${state.viewMode === 'line-diff' ? 'side-by-side' : 'line-diff'}">${state.viewMode === 'line-diff' ? '并排编辑' : '行级 Diff'}</button>
                    </div>
                </div>
            </div>
            ${renderJumpPopoverHtml()}
            <div class="wbo-diffview-stage">
                ${renderStageHtml()}
            </div>
            ${renderConfirmHtml()}
        `;

        updateActionButtons();

        const toggleBtn = root.querySelector('[data-diff-jump-toggle]');
        const jumpPopEl = root.querySelector('[data-diff-jump-popover]');
        if (state.jumpOpen && jumpPopEl) {
            unregisterJumpPopover = registerOpenPopover({
                id: 'diff-jump-popover',
                contains: (target) => jumpPopEl.contains(target) || Boolean(toggleBtn && toggleBtn.contains(target)),
                close: () => {
                    if (!state.jumpOpen) return;
                    state.jumpOpen = false;
                    if (root.isConnected) render();
                },
            });
        }
        toggleBtn?.addEventListener('click', () => {
            state.jumpOpen = !state.jumpOpen;
            render();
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
        root.querySelector('[data-diff-jump-search]')?.addEventListener('input', (e) => {
            state.jumpQuery = e.target.value;
            const popEl = root.querySelector('[data-diff-jump-popover]');
            if (popEl) {
                const nextListHtml = (() => {
                    const tmp = document.createElement('div');
                    tmp.innerHTML = renderJumpPopoverHtml();
                    return tmp.querySelector('[data-diff-jump-list]')?.innerHTML || '';
                })();
                const listEl = popEl.querySelector('[data-diff-jump-list]');
                if (listEl) {
                    listEl.innerHTML = nextListHtml;
                    bindJumpItemClicks(listEl);
                }
            }
        });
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

        root.querySelectorAll('[data-diff-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-diff-mode');
                state.viewMode = mode === 'line-diff' ? 'line-diff' : 'side-by-side';
                render();
            });
        });

        root.querySelector('[data-diff-warn]')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const issues = currentSyntaxIssues();
            const first = issues[0];
            if (!first) return;
            // 定位到实际出错的一侧（左先右后），只滚动插件内部容器
            const candidates = [
                { side: 'left', text: String(state.leftDraft?.content ?? '') },
                { side: 'right', text: String(state.rightDraft?.content ?? '') },
            ];
            const target = candidates.find((c) => analyzeEntrySyntax(c.text).issues.some((i) => i.message === first.message))
                || candidates.find((c) => c.text) || null;
            if (target) {
                const ta = root.querySelector(`[data-diff-field="${target.side}:content"]`);
                const back = root.querySelector(`[data-diff-backdrop="${target.side}"]`);
                const stage = ta?.closest('.wbo-diffview-editor-stage');
                if (state.highlightDiff && stage?.classList.contains('is-single-layer-hl')) {
                    state.editingSide = target.side;
                    stage.classList.remove('is-single-layer-hl');
                    if (ta && back) ta.scrollTop = back.scrollTop;
                }
                if (ta) {
                    const lines = String(ta.value ?? '').split('\n');
                    const line = Math.max(1, Math.min(lines.length, Number(first.line) || 1));
                    const cs = globalThis.getComputedStyle?.(ta);
                    const lh = Number.parseFloat(cs?.lineHeight) || 22;
                    ta.scrollTop = Math.max(0, (line - 1) * lh - lh * 2);
                    if (back) back.scrollTop = ta.scrollTop;
                    let offset = 0;
                    for (let i = 0; i < line - 1; i += 1) offset += (lines[i]?.length ?? 0) + 1;
                    try { ta.setSelectionRange(offset, offset + (lines[line - 1]?.length ?? 0)); } catch { /* ignore */ }
                    const vw = globalThis.innerWidth || 0;
                    const coarse = globalThis.matchMedia?.('(pointer: coarse)')?.matches === true;
                    if (vw > 680 && !coarse) ta.focus({ preventScroll: true });
                }
            }
            showToast('warning', summarizeSyntaxIssues(issues));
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
                    state.needAutoScroll = true;
                    render();
                });
            });
        });

        root.querySelectorAll('[data-diff-ov]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (btn.dataset.mode === 'append') {
                    handleAppendSelection(btn.getAttribute('data-diff-ov') === 'left-to-right' ? 'left' : 'right');
                    return;
                }
                handleOverwrite(btn.getAttribute('data-diff-ov'));
            });
        });
        root.querySelector('[data-diff-restore-initial]')?.addEventListener('click', () => {
            state.pendingCreate = null;
            const lSnap = state.leftEntry ? initialDraftByKey.get(`left:${state.leftEntry.uid}`) : null;
            const rSnap = state.rightEntry ? initialDraftByKey.get(`right:${state.rightEntry.uid}`) : null;
            if (lSnap) state.leftDraft = { ...lSnap };
            if (rSnap) state.rightDraft = { ...rSnap };
            const curLeftBaseline = state.leftEntry ? createDraftFromEntry(state.leftEntry, leftKind) : null;
            const curRightBaseline = state.rightEntry ? createDraftFromEntry(state.rightEntry, rightKind) : null;
            state.dirtyLeft = Boolean(state.leftDraft && curLeftBaseline && !areDraftsEqual(state.leftDraft, curLeftBaseline));
            state.dirtyRight = Boolean(state.rightDraft && curRightBaseline && !areDraftsEqual(state.rightDraft, curRightBaseline));
            showToast('info', '已恢复为最初内容（如需写回请点保存）');
            render();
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
                const body = root.querySelector(`[data-diff-meta-body="${side}"]`);
                if (body) body.hidden = !open;
                btn.classList.toggle('is-open', open);
                btn.setAttribute('aria-expanded', open ? 'true' : 'false');
                const chev = btn.querySelector('.wbo-chevron');
                if (chev) {
                    chev.classList.toggle('fa-chevron-up', open);
                    chev.classList.toggle('fa-chevron-down', !open);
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
            render();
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
            else render();
        });
        root.querySelector('[data-diff-confirm-save]')?.addEventListener('click', async () => {
            const action = state.pendingAction;
            state.pendingAction = null;
            const clean = await handleSave();
            if (clean && action) action();
            else if (!clean) render();
        });

        // Bind direct inline native field editors + 1:1 scroll sync for inline diff backdrop
        root.querySelectorAll('[data-diff-field]').forEach((el) => {
            const [side, field] = String(el.getAttribute('data-diff-field') || '').split(':');
            const draft = side === 'left' ? state.leftDraft : state.rightDraft;
            if (!draft) return;

            if (field === 'enabled') {
                el.addEventListener('click', () => {
                    draft.enabled = !draft.enabled;
                    el.setAttribute('aria-checked', draft.enabled ? 'true' : 'false');
                    if (side === 'left') state.dirtyLeft = true;
                    else state.dirtyRight = true;
                    syncSaveButtonState();
                });
                return;
            }

            if (field === 'content') {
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
                        state.editingSide = null;
                        const stage = el.closest('.wbo-diffview-editor-stage');
                        const back = root.querySelector(`[data-diff-backdrop="${side}"]`);
                        const canSingle = Boolean(state.highlightDiff && state.leftDraft && state.rightDraft);
                        if (canSingle && stage && back) {
                            refreshInlineDiffBackdrops();
                            stage.classList.add('is-single-layer-hl');
                            back.scrollTop = el.scrollTop;
                            back.scrollLeft = el.scrollLeft;
                        }
                    }, 120);
                });
            }

            const evName = el.tagName === 'SELECT' ? 'change' : 'input';
            el.addEventListener(evName, () => {
                if (field === 'constant') {
                    draft.constant = el.value === '1';
                } else if (field === 'position' || field === 'depth' || field === 'order') {
                    const num = Number(el.value);
                    if (Number.isFinite(num)) draft[field] = num;
                } else {
                    draft[field] = el.value;
                }
                if (side === 'left') state.dirtyLeft = true;
                else state.dirtyRight = true;
                syncSaveButtonState();
                if (field === 'content') {
                    scheduleInlineDiffRefresh();
                }
            });
        });

        // Single-layer diff highlight: click enters direct textarea editing; dragging text keeps selection for 选区追加
        root.querySelectorAll('[data-diff-backdrop]').forEach((backEl) => {
            const side = backEl.getAttribute('data-diff-backdrop');
            if (!side) return;
            backEl.addEventListener('click', () => {
                if (!state.highlightDiff || state.editingSide === side) return;
                const selText = String(globalThis.getSelection?.()?.toString?.() ?? '');
                if (selText.trim()) {
                    if (side === 'left') state.leftSel = selText;
                    else state.rightSel = selText;
                    updateActionButtons();
                    return;
                }
                const stage = backEl.closest('.wbo-diffview-editor-stage');
                const ta = root.querySelector(`[data-diff-field="${side}:content"]`);
                if (!stage || !ta) return;
                if (blurExitTimer) {
                    clearTimeout(blurExitTimer);
                    blurExitTimer = 0;
                }
                state.editingSide = side;
                stage.classList.remove('is-single-layer-hl');
                ta.scrollTop = backEl.scrollTop;
                ta.scrollLeft = backEl.scrollLeft;
                focusElementPreventScroll(ta);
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

        if (state.needAutoScroll) {
            state.needAutoScroll = false;
            const raf = globalThis.requestAnimationFrame || ((fn) => setTimeout(fn, 0));
            raf(() => scrollToFirstDiff());
        }
    }

    render();

    return {
        close: () => guardDirty(() => closeModal()),
        destroy: cleanupView,
        render,
        isDirty,
        guardDirty,
    };
}

export function openEntryCompareDiffModal(opts = {}) {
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
        closeSubModal({ overlay });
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
