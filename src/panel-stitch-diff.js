/**
 * Independent full-width "Entry Compare & Diff" modal (`src/panel-stitch-diff.js`).
 * - Top bar: [ 并排对比 | 行级 Diff ], entry title, 上一条 / 下一条, 左侧覆盖右侧 / 右侧覆盖左侧, 保存, × 返回.
 * - Direct inline editing right inside 并排对比 (no separate edit tab needed) with live diff highlight updates.
 * - Full native field editing & write-back to SillyTavern worldbook / preset files:
 *   标题、关键词、顺序、深度、位置/Role、触发策略（常驻/关键词）、正文、启停开关.
 */

import {
    closeSubModal,
    createSubModal,
    esc,
} from './panel-window.js';
import {
    saveWorldbookEntryPatch,
    showToast,
} from './host.js';
import {
    savePresetEntryPatch,
} from './host-preset.js';
import {
    WORLD_ENTRY_POSITIONS,
    computeLineDiff,
    computeSideBySideDiff,
} from './core.js';

function createDraftFromEntry(entry, kind) {
    if (!entry) return null;
    const isPreset = kind === 'preset' || entry.sourceKind === 'preset';
    const disabled = entry.disabled !== undefined
        ? Boolean(entry.disabled)
        : (entry.disable !== undefined ? Boolean(entry.disable) : false);
    return {
        uid: String(entry.uid ?? ''),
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

function renderLiveDiffRowsHtml(leftText, rightText) {
    const rows = computeSideBySideDiff(leftText, rightText).slice(0, 400);
    return rows.map((r) => `
        <div class="wbo-diffview-sbs-row">
            <div class="wbo-diffview-cell is-${r.left.type}">
                <span class="wbo-diffview-lno">${r.left.lineNo ?? ''}</span>
                <span class="wbo-diffview-text">${esc(r.left.text || ' ')}</span>
            </div>
            <div class="wbo-diffview-cell is-${r.right.type}">
                <span class="wbo-diffview-lno">${r.right.lineNo ?? ''}</span>
                <span class="wbo-diffview-text">${esc(r.right.text || ' ')}</span>
            </div>
        </div>
    `).join('');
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
    onSaved = null,
    onClose = null,
} = {}) {
    if (!root) return null;
    const cleanPairs = Array.isArray(pairs) ? pairs.filter((p) => p && (p.left || p.right)) : [];
    if (cleanPairs.length === 0) {
        showToast('info', '没有可供对比的条目');
        return null;
    }

    const state = {
        index: Math.max(0, Math.min(cleanPairs.length - 1, Number(initialIndex) || 0)),
        viewMode: 'side-by-side', // 'side-by-side' | 'line-diff'
        jumpOpen: false,
        jumpQuery: '',
        jumpFilter: 'all', // 'all' | 'modified' | 'only'
        leftDraft: null,
        rightDraft: null,
        dirtyLeft: false,
        dirtyRight: false,
        saving: false,
    };

    const classifyPairStatus = (pair) => {
        if (!pair.left || !pair.right) return 'only';
        if (pair.left.stitchStatus === 'modified' || pair.right.stitchStatus === 'modified') return 'modified';
        if (String(pair.left.content ?? '').trim() !== String(pair.right.content ?? '').trim()) return 'modified';
        return 'same';
    };

    const initialPairSnapshots = cleanPairs.map((p) => ({
        left: createDraftFromEntry(p.left, leftKind),
        right: createDraftFromEntry(p.right, rightKind),
    }));

    const currentPair = () => cleanPairs[state.index] || { left: null, right: null };

    const syncDraftsFromPair = () => {
        const pair = currentPair();
        state.leftDraft = createDraftFromEntry(pair.left, leftKind);
        state.rightDraft = createDraftFromEntry(pair.right, rightKind);
        state.dirtyLeft = false;
        state.dirtyRight = false;
    };
    syncDraftsFromPair();

    const closeModal = () => {
        if (typeof onClose === 'function') onClose();
    };

    function syncSaveButtonState() {
        const saveBtn = root.querySelector('[data-diff-save]');
        if (saveBtn) {
            saveBtn.disabled = !(state.dirtyLeft || state.dirtyRight) || state.saving;
        }
    }

    function refreshLiveDiffPreview() {
        const previewEl = root.querySelector('[data-diffview-live-rows]');
        if (!previewEl) return;
        const lText = state.leftDraft?.content ?? '';
        const rText = state.rightDraft?.content ?? '';
        previewEl.innerHTML = renderLiveDiffRowsHtml(lText, rText);
    }

    async function handleSave() {
        if (state.saving) return;
        const pair = currentPair();
        const tasks = [];
        if (state.dirtyLeft && pair.left && state.leftDraft && leftName) {
            tasks.push({ side: 'left', kind: leftKind, name: leftName, entry: pair.left, draft: state.leftDraft });
        }
        if (state.dirtyRight && pair.right && state.rightDraft && rightName) {
            tasks.push({ side: 'right', kind: rightKind, name: rightName, entry: pair.right, draft: state.rightDraft });
        }
        if (tasks.length === 0) {
            showToast('info', '当前没有未保存的修改');
            return;
        }
        state.saving = true;
        render();
        let savedCount = 0;
        for (const t of tasks) {
            const res = await persistEntryPatch(t.kind, t.name, t.entry.uid, t.draft);
            if (!res.ok) {
                showToast('error', res.error || `保存${t.side === 'left' ? '左侧' : '右侧'}条目失败`);
            } else {
                applyDraftToEntryObject(t.entry, t.draft);
                if (t.side === 'left') state.dirtyLeft = false;
                else state.dirtyRight = false;
                savedCount += 1;
                if (typeof onSaved === 'function') {
                    try {
                        onSaved({
                            side: t.side,
                            uid: t.entry.uid,
                            content: t.draft.content,
                            draft: { ...t.draft },
                        });
                    } catch { /* ignore */ }
                }
            }
        }
        state.saving = false;
        if (savedCount > 0) {
            showToast('success', `已同步保存 ${savedCount} 侧原生条目数据`);
        }
        render();
    }

    async function handleOverwrite(direction) {
        if (state.saving) return;
        const pair = currentPair();
        if (!pair.left || !pair.right || !state.leftDraft || !state.rightDraft) {
            showToast('info', '另一侧没有对应条目，无法直接覆盖');
            return;
        }
        if (direction === 'left-to-right') {
            state.rightDraft.content = state.leftDraft.content;
            state.dirtyRight = true;
        } else {
            state.leftDraft.content = state.rightDraft.content;
            state.dirtyLeft = true;
        }
        await handleSave();
    }

    function renderSideEditorColHtml(side, label, draft, otherDraft, canPersist) {
        if (!draft) {
            return `
                <div class="wbo-diffview-col is-empty-side">
                    <div class="wbo-diffview-col-head"><span>${esc(label)}</span><span>无对应条目</span></div>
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

        return `
            <div class="wbo-diffview-col" data-diff-col="${side}">
                <div class="wbo-diffview-col-head">
                    <span>${esc(label)} · ${draft.isPreset ? '预设' : '世界书'}</span>
                    <label class="wbo-diffview-inline-switch${diffEnabled ? ' is-meta-diff' : ''}">
                        <span>${draft.enabled ? '已开启' : '已关闭'}</span>
                        <button type="button" class="wbo-stitch-switch" role="switch" aria-checked="${draft.enabled ? 'true' : 'false'}" data-diff-field="${side}:enabled" ${readOnlyAttr}></button>
                    </label>
                </div>
                <div class="wbo-diffview-meta-editor">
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
                            <span>深度：</span>
                            <input type="number" class="wbo-input wbo-stitch-num-input" data-diff-field="${side}:depth" value="${draft.depth}" ${readOnlyAttr}>
                        </label>
                        <label class="wbo-diffview-field is-num${diffOrder ? ' is-meta-diff' : ''}">
                            <span>顺序：</span>
                            <input type="number" class="wbo-input wbo-stitch-num-input" data-diff-field="${side}:order" value="${draft.order}" ${readOnlyAttr}>
                        </label>
                    </div>
                </div>
                <div class="wbo-diffview-content-field">
                    <span class="wbo-diffview-content-label">条目内容</span>
                    <textarea class="wbo-diffview-textarea" data-diff-field="${side}:content" spellcheck="false" ${readOnlyAttr}>${esc(draft.content)}</textarea>
                </div>
            </div>
        `;
    }

    function renderStageHtml() {
        const lText = state.leftDraft?.content ?? '';
        const rText = state.rightDraft?.content ?? '';

        if (state.viewMode === 'line-diff') {
            const diffLines = computeLineDiff(lText, rText).slice(0, 600);
            return `
                <div class="wbo-diffview-unified" data-diffview-unified>
                    <div class="wbo-diffview-col-head">
                        <span>行级 Diff（${esc(leftLabel)} → ${esc(rightLabel)}）</span>
                        <span>共 ${diffLines.length} 行</span>
                    </div>
                    <div class="wbo-diffview-lines">
                        ${diffLines.map((line) => {
                            const sign = line.type === 'add' ? '+' : (line.type === 'del' ? '-' : ' ');
                            return `
                                <div class="wbo-diffview-line is-${line.type}">
                                    <span class="wbo-diffview-lno">${line.lineA ?? ''}</span>
                                    <span class="wbo-diffview-lno">${line.lineB ?? ''}</span>
                                    <span class="wbo-diffview-sign">${sign}</span>
                                    <span class="wbo-diffview-text">${esc(line.text || ' ')}</span>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
        }

        // Side-by-side direct inline editor + live synchronized diff highlight strip
        return `
            <div class="wbo-diffview-sbs" data-diffview-sbs>
                <div class="wbo-diffview-edit-grid">
                    ${renderSideEditorColHtml('left', leftLabel, state.leftDraft, state.rightDraft, Boolean(leftName))}
                    ${renderSideEditorColHtml('right', rightLabel, state.rightDraft, state.leftDraft, Boolean(rightName))}
                </div>
                <div class="wbo-diffview-live-diff">
                    <div class="wbo-diffview-col-head">
                        <span>差异高亮</span>
                        <span>左 ${lText.length} 字 / 右 ${rText.length} 字</span>
                    </div>
                    <div class="wbo-diffview-sbs-rows" data-diffview-live-rows>
                        ${renderLiveDiffRowsHtml(lText, rText)}
                    </div>
                </div>
            </div>
        `;
    }

    function renderJumpPopoverHtml() {
        if (!state.jumpOpen) return '';
        const needle = String(state.jumpQuery ?? '').trim().toLowerCase();
        const filtered = cleanPairs
            .map((p, idx) => ({
                idx,
                title: p.title || p.left?.title || p.right?.title || '(无标题)',
                status: classifyPairStatus(p),
            }))
            .filter((item) => {
                if (state.jumpFilter !== 'all' && item.status !== state.jumpFilter) return false;
                if (!needle) return true;
                return item.title.toLowerCase().includes(needle);
            });

        const badgeFor = (st) => {
            if (st === 'modified') return '<span class="wbo-stitch-badge is-modified">有改动</span>';
            if (st === 'only') return '<span class="wbo-stitch-badge is-only">仅本侧</span>';
            return '<span class="wbo-stitch-badge is-same">完全相同</span>';
        };

        return `
            <div class="wbo-diffview-jump-popover" data-diff-jump-popover>
                <div class="wbo-diffview-jump-head">
                    <input type="search" class="wbo-input wbo-stitch-filter-input" data-diff-jump-search value="${esc(state.jumpQuery)}" placeholder="搜索条目标题快速跳转..." autocomplete="off" spellcheck="false">
                    <div class="wbo-diffview-seg" role="tablist">
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'all' ? ' is-active' : ''}" data-diff-jump-filter="all">全部</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'only' ? ' is-active' : ''}" data-diff-jump-filter="only">仅本侧</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.jumpFilter === 'modified' ? ' is-active' : ''}" data-diff-jump-filter="modified">有改动</button>
                    </div>
                </div>
                <div class="wbo-diffview-jump-list" data-diff-jump-list>
                    ${filtered.length === 0
                        ? '<div class="wbo-empty-state">没有匹配的条目</div>'
                        : filtered.map((item) => `
                            <button type="button" class="wbo-diffview-jump-item${item.idx === state.index ? ' is-current' : ''}" data-diff-jump-idx="${item.idx}">
                                <span class="wbo-diffview-jump-no">#${item.idx + 1}</span>
                                <span class="wbo-diffview-jump-name">${esc(item.title)}</span>
                                ${badgeFor(item.status)}
                            </button>
                        `).join('')}
                </div>
            </div>
        `;
    }

    function render() {
        const pair = currentPair();
        const title = state.leftDraft?.title || state.rightDraft?.title || pair.title || '(无标题)';
        const hasPrev = state.index > 0;
        const hasNext = state.index < cleanPairs.length - 1;
        const canOvL2R = Boolean(pair.left && pair.right && rightName);
        const canOvR2L = Boolean(pair.left && pair.right && leftName);
        const hasDirty = state.dirtyLeft || state.dirtyRight;

        root.innerHTML = `
            <div class="wbo-diffview-topbar" data-wbo-drag-handle title="按住顶栏空白处可拖动窗口">
                <div class="wbo-diffview-top-left">
                    <span class="wbo-diffview-drag-icon" aria-hidden="true" title="按住拖动窗口"><i class="fa-solid fa-grip-vertical"></i></span>
                    <div class="wbo-diffview-seg" role="tablist">
                        <button type="button" class="wbo-stitch-seg-btn${state.viewMode === 'side-by-side' ? ' is-active' : ''}" data-diff-mode="side-by-side">并排对比</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.viewMode === 'line-diff' ? ' is-active' : ''}" data-diff-mode="line-diff">行级 Diff</button>
                    </div>
                    <button type="button" class="wbo-diffview-title-btn${state.jumpOpen ? ' is-open' : ''}" data-diff-jump-toggle aria-expanded="${state.jumpOpen ? 'true' : 'false'}" title="点击快速跳转任意条目">
                        <span class="wbo-diffview-title-text">${esc(title)}</span>
                        <span class="wbo-diffview-counter">${state.index + 1} / ${cleanPairs.length}</span>
                        <span class="wbo-diffview-title-chev" aria-hidden="true">${state.jumpOpen ? '▴' : '▾'}</span>
                    </button>
                </div>
                <div class="wbo-diffview-top-mid">
                    <div class="wbo-diffview-btn-group">
                        <button type="button" class="wbo-stitch-chip-btn" data-diff-prev ${!hasPrev ? 'disabled' : ''}>上一条</button>
                        <button type="button" class="wbo-stitch-chip-btn" data-diff-next ${!hasNext ? 'disabled' : ''}>下一条</button>
                    </div>
                    <div class="wbo-diffview-btn-group">
                        <button type="button" class="wbo-stitch-chip-btn" data-diff-ov="left-to-right" ${!canOvL2R || state.saving ? 'disabled' : ''}>左侧覆盖右侧</button>
                        <button type="button" class="wbo-stitch-chip-btn" data-diff-ov="right-to-left" ${!canOvR2L || state.saving ? 'disabled' : ''}>右侧覆盖左侧</button>
                    </div>
                </div>
                <div class="wbo-diffview-top-right">
                    <button type="button" class="wbo-stitch-chip-btn" data-diff-restore-initial title="恢复当前条目到打开对比时的最初内容">恢复到最初</button>
                    <button type="button" class="wbo-diffview-save-btn" data-diff-save ${!hasDirty || state.saving ? 'disabled' : ''}>${state.saving ? '保存中...' : '保存'}</button>
                    <button type="button" class="wbo-diffview-back-btn" data-diff-close>返回</button>
                </div>
            </div>
            ${renderJumpPopoverHtml()}
            <div class="wbo-diffview-stage">
                ${renderStageHtml()}
            </div>
        `;

        root.querySelector('[data-diff-jump-toggle]')?.addEventListener('click', () => {
            state.jumpOpen = !state.jumpOpen;
            render();
        });
        root.querySelectorAll('[data-diff-jump-filter]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.jumpFilter = btn.getAttribute('data-diff-jump-filter') || 'all';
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
        const bindJumpItemClicks = (container) => {
            container.querySelectorAll('[data-diff-jump-idx]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const idx = Number(btn.getAttribute('data-diff-jump-idx'));
                    if (Number.isInteger(idx) && idx >= 0 && idx < cleanPairs.length) {
                        state.index = idx;
                        state.jumpOpen = false;
                        syncDraftsFromPair();
                        render();
                    }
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

        root.querySelector('[data-diff-prev]')?.addEventListener('click', () => {
            if (state.index <= 0) return;
            state.index -= 1;
            syncDraftsFromPair();
            render();
        });
        root.querySelector('[data-diff-next]')?.addEventListener('click', () => {
            if (state.index >= cleanPairs.length - 1) return;
            state.index += 1;
            syncDraftsFromPair();
            render();
        });
        root.querySelectorAll('[data-diff-ov]').forEach((btn) => {
            btn.addEventListener('click', () => {
                handleOverwrite(btn.getAttribute('data-diff-ov'));
            });
        });
        root.querySelector('[data-diff-restore-initial]')?.addEventListener('click', () => {
            const snap = initialPairSnapshots[state.index];
            if (!snap) return;
            state.leftDraft = snap.left ? { ...snap.left } : null;
            state.rightDraft = snap.right ? { ...snap.right } : null;
            const pairNow = currentPair();
            state.dirtyLeft = Boolean(state.leftDraft && pairNow.left && state.leftDraft.content !== String(pairNow.left.content ?? ''));
            state.dirtyRight = Boolean(state.rightDraft && pairNow.right && state.rightDraft.content !== String(pairNow.right.content ?? ''));
            showToast('info', '已恢复为最初内容（如需写回请点保存）');
            render();
        });
        root.querySelector('[data-diff-save]')?.addEventListener('click', handleSave);
        root.querySelector('[data-diff-close]')?.addEventListener('click', closeModal);

        // Bind direct inline native field editors
        root.querySelectorAll('[data-diff-field]').forEach((el) => {
            const [side, field] = String(el.getAttribute('data-diff-field') || '').split(':');
            const draft = side === 'left' ? state.leftDraft : state.rightDraft;
            if (!draft) return;

            if (field === 'enabled') {
                el.addEventListener('click', () => {
                    draft.enabled = !draft.enabled;
                    el.setAttribute('aria-checked', draft.enabled ? 'true' : 'false');
                    const labelSpan = el.parentElement?.querySelector('span');
                    if (labelSpan) labelSpan.textContent = draft.enabled ? '已开启' : '已关闭';
                    if (side === 'left') state.dirtyLeft = true;
                    else state.dirtyRight = true;
                    syncSaveButtonState();
                });
                return;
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
                    refreshLiveDiffPreview();
                }
            });
        });
    }

    render();

    return {
        close: closeModal,
        render,
    };
}

export function openEntryCompareDiffModal(opts = {}) {
    const cleanPairs = Array.isArray(opts.pairs) ? opts.pairs.filter((p) => p && (p.left || p.right)) : [];
    if (cleanPairs.length === 0) {
        showToast('info', '没有可供对比的条目');
        return null;
    }

    const bodyHtml = `<div class="wbo-diffview-root" data-diffview-root></div>`;
    const created = createSubModal('', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        stack: opts.stack !== undefined ? opts.stack : true,
        floating: true,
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

    mountEntryCompareDiffView(root, {
        ...opts,
        pairs: cleanPairs,
        onClose: closeModal,
    });

    return {
        overlay,
        modal,
        close: closeModal,
    };
}
