/**
 * Independent full-width "Entry Compare & Diff" modal (`src/panel-stitch-diff.js`).
 * - Supports [ 并排对比 | 行级 Diff ] mode switch, Prev/Next entry navigation,
 *   Left->Right / Right->Left overwrite, inline direct editing + Save, and Back (× 返回).
 * - Highlights metadata differences (类型、Role/触发方式、深度、顺序、状态)
 *   and content differences in both side-by-side and line-level diff views.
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
    computeLineDiff,
    computeSideBySideDiff,
} from './core.js';

function describeEntryMeta(entry, kind) {
    if (!entry) {
        return {
            exists: false,
            typeLabel: '无对应条目',
            triggerLabel: '—',
            depthLabel: '—',
            orderLabel: '—',
            stateLabel: '—',
        };
    }
    const isPreset = kind === 'preset' || entry.sourceKind === 'preset';
    const typeLabel = isPreset ? '预设条目' : '世界书条目';
    const triggerLabel = isPreset
        ? `Role: ${String(entry.role || 'system').toUpperCase()}`
        : (entry.constant ? '常驻（蓝灯）' : `关键词（${Array.isArray(entry.keys) && entry.keys.length > 0 ? entry.keys.join(', ') : '未设'}）`);
    const depthLabel = String(entry.depth ?? 4);
    const orderLabel = String(entry.order ?? 100);
    const stateLabel = entry.disabled ? '已关闭' : '已开启';
    return {
        exists: true,
        typeLabel,
        triggerLabel,
        depthLabel,
        orderLabel,
        stateLabel,
    };
}

async function persistEntryContent(kind, targetName, uid, content) {
    if (!targetName || !uid) return { ok: false, error: '目标不存在' };
    if (kind === 'preset') {
        return savePresetEntryPatch(targetName, uid, { content });
    }
    return saveWorldbookEntryPatch(targetName, uid, { content });
}

/**
 * Open the standalone full-width Entry Compare & Diff modal.
 *
 * @param {object} options
 * @param {Array<{ left: any, right: any, title?: string }>} options.pairs
 * @param {number} [options.initialIndex=0]
 * @param {string} [options.leftLabel='左侧']
 * @param {string} [options.rightLabel='右侧']
 * @param {'worldbook'|'preset'} [options.leftKind='worldbook']
 * @param {'worldbook'|'preset'} [options.rightKind='worldbook']
 * @param {string} [options.leftName='']
 * @param {string} [options.rightName='']
 * @param {(info: { side: 'left'|'right', uid: string, content: string }) => void} [options.onSaved]
 * @param {boolean} [options.stack=true]
 */
export function openEntryCompareDiffModal({
    pairs = [],
    initialIndex = 0,
    leftLabel = '左侧',
    rightLabel = '右侧',
    leftKind = 'worldbook',
    rightKind = 'worldbook',
    leftName = '',
    rightName = '',
    onSaved = null,
    stack = true,
} = {}) {
    const cleanPairs = Array.isArray(pairs) ? pairs.filter((p) => p && (p.left || p.right)) : [];
    if (cleanPairs.length === 0) {
        showToast('info', '没有可供对比的条目');
        return null;
    }

    const state = {
        index: Math.max(0, Math.min(cleanPairs.length - 1, Number(initialIndex) || 0)),
        viewMode: 'side-by-side', // 'side-by-side' | 'line-diff'
        editMode: false,
        leftDraft: '',
        rightDraft: '',
        dirtyLeft: false,
        dirtyRight: false,
        saving: false,
    };

    const currentPair = () => cleanPairs[state.index] || { left: null, right: null };

    const syncDraftsFromPair = () => {
        const pair = currentPair();
        state.leftDraft = String(pair.left?.content ?? '');
        state.rightDraft = String(pair.right?.content ?? '');
        state.dirtyLeft = false;
        state.dirtyRight = false;
    };
    syncDraftsFromPair();

    const bodyHtml = `<div class="wbo-diffview-root" data-diffview-root></div>`;
    const created = createSubModal('', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        stack,
    });
    const overlay = created?.overlay || null;
    const modal = created?.modal || null;
    if (!modal) return null;

    modal.classList.add('wbo-diffview-modal');
    const root = modal.querySelector('[data-diffview-root]');

    // Hide the default modal header since our dedicated full-width top bar holds all controls + "× 返回"
    const defaultHeader = modal.querySelector('.wbo-modal-header');
    if (defaultHeader) defaultHeader.classList.add('wbo-stitch-hidden-header');

    const closeModal = () => {
        closeSubModal({ overlay });
    };

    async function handleSave() {
        if (state.saving) return;
        const pair = currentPair();
        const tasks = [];
        if (state.dirtyLeft && pair.left && leftName) {
            tasks.push({ side: 'left', kind: leftKind, name: leftName, entry: pair.left, content: state.leftDraft });
        }
        if (state.dirtyRight && pair.right && rightName) {
            tasks.push({ side: 'right', kind: rightKind, name: rightName, entry: pair.right, content: state.rightDraft });
        }
        if (tasks.length === 0) {
            showToast('info', '当前没有未保存的修改');
            return;
        }
        state.saving = true;
        render();
        let savedCount = 0;
        for (const t of tasks) {
            const res = await persistEntryContent(t.kind, t.name, t.entry.uid, t.content);
            if (!res.ok) {
                showToast('error', res.error || `保存${t.side === 'left' ? '左侧' : '右侧'}条目失败`);
            } else {
                t.entry.content = t.content;
                if (t.side === 'left') state.dirtyLeft = false;
                else state.dirtyRight = false;
                savedCount += 1;
                if (typeof onSaved === 'function') {
                    try { onSaved({ side: t.side, uid: t.entry.uid, content: t.content }); } catch { /* ignore */ }
                }
            }
        }
        state.saving = false;
        if (savedCount > 0) {
            showToast('success', `已保存 ${savedCount} 侧正文修改`);
        }
        render();
    }

    async function handleOverwrite(direction) {
        if (state.saving) return;
        const pair = currentPair();
        if (direction === 'left-to-right') {
            if (!pair.left || !pair.right) {
                showToast('info', '另一侧没有对应条目，无法直接覆盖');
                return;
            }
            state.rightDraft = state.leftDraft;
            state.dirtyRight = true;
            await handleSave();
        } else {
            if (!pair.left || !pair.right) {
                showToast('info', '另一侧没有对应条目，无法直接覆盖');
                return;
            }
            state.leftDraft = state.rightDraft;
            state.dirtyLeft = true;
            await handleSave();
        }
    }

    function renderMetaBarHtml(pair) {
        const metaL = describeEntryMeta(pair.left, leftKind);
        const metaR = describeEntryMeta(pair.right, rightKind);
        const fields = [
            { label: '类型', l: metaL.typeLabel, r: metaR.typeLabel },
            { label: 'Role / 触发', l: metaL.triggerLabel, r: metaR.triggerLabel },
            { label: '深度', l: metaL.depthLabel, r: metaR.depthLabel },
            { label: '顺序', l: metaL.orderLabel, r: metaR.orderLabel },
            { label: '状态', l: metaL.stateLabel, r: metaR.stateLabel },
        ];
        return `
            <div class="wbo-diffview-meta-bar" data-diffview-meta>
                ${fields.map((f) => {
                    const differs = metaL.exists && metaR.exists && f.l !== f.r;
                    return `
                        <div class="wbo-diffview-meta-chip${differs ? ' is-diff' : ''}">
                            <span class="wbo-diffview-meta-label">${esc(f.label)}</span>
                            <span class="wbo-diffview-meta-val" title="左侧">${esc(f.l)}</span>
                            <span class="wbo-diffview-meta-sep">⇄</span>
                            <span class="wbo-diffview-meta-val" title="右侧">${esc(f.r)}</span>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    function renderBodyHtml(pair) {
        if (state.editMode) {
            return `
                <div class="wbo-diffview-edit-grid">
                    <div class="wbo-diffview-col">
                        <div class="wbo-diffview-col-head">
                            <span>${esc(leftLabel)}${pair.left ? ` · ${esc(pair.left.title || '')}` : '（无对应条目）'}</span>
                            <span>${state.leftDraft.length} 字${state.dirtyLeft ? ' · 未保存' : ''}</span>
                        </div>
                        <textarea class="wbo-diffview-textarea" data-diff-edit="left" spellcheck="false" ${!pair.left ? 'disabled' : ''}>${esc(state.leftDraft)}</textarea>
                    </div>
                    <div class="wbo-diffview-col">
                        <div class="wbo-diffview-col-head">
                            <span>${esc(rightLabel)}${pair.right ? ` · ${esc(pair.right.title || '')}` : '（无对应条目）'}</span>
                            <span>${state.rightDraft.length} 字${state.dirtyRight ? ' · 未保存' : ''}</span>
                        </div>
                        <textarea class="wbo-diffview-textarea" data-diff-edit="right" spellcheck="false" ${!pair.right ? 'disabled' : ''}>${esc(state.rightDraft)}</textarea>
                    </div>
                </div>
            `;
        }

        if (state.viewMode === 'line-diff') {
            const diffLines = computeLineDiff(state.leftDraft, state.rightDraft).slice(0, 600);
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

        // Side-by-side comparison with aligned highlighted rows
        const rows = computeSideBySideDiff(state.leftDraft, state.rightDraft).slice(0, 600);
        return `
            <div class="wbo-diffview-sbs" data-diffview-sbs>
                <div class="wbo-diffview-sbs-heads">
                    <div class="wbo-diffview-col-head">
                        <span>${esc(leftLabel)}${pair.left ? ` · ${esc(pair.left.title || '')}` : '（无对应条目）'}</span>
                        <span>${state.leftDraft.length} 字</span>
                    </div>
                    <div class="wbo-diffview-col-head">
                        <span>${esc(rightLabel)}${pair.right ? ` · ${esc(pair.right.title || '')}` : '（无对应条目）'}</span>
                        <span>${state.rightDraft.length} 字</span>
                    </div>
                </div>
                <div class="wbo-diffview-sbs-rows">
                    ${rows.map((r) => `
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
                    `).join('')}
                </div>
            </div>
        `;
    }

    function render() {
        const pair = currentPair();
        const title = pair.title || pair.left?.title || pair.right?.title || '(无标题)';
        const hasPrev = state.index > 0;
        const hasNext = state.index < cleanPairs.length - 1;
        const canOverwrite = Boolean(pair.left && pair.right);
        const hasDirty = state.dirtyLeft || state.dirtyRight;

        root.innerHTML = `
            <div class="wbo-diffview-topbar">
                <div class="wbo-diffview-seg" role="tablist">
                    <button type="button" class="wbo-stitch-seg-btn${!state.editMode && state.viewMode === 'side-by-side' ? ' is-active' : ''}" data-diff-mode="side-by-side">并排对比</button>
                    <button type="button" class="wbo-stitch-seg-btn${!state.editMode && state.viewMode === 'line-diff' ? ' is-active' : ''}" data-diff-mode="line-diff">行级 Diff</button>
                    <button type="button" class="wbo-stitch-seg-btn${state.editMode ? ' is-active' : ''}" data-diff-mode="edit">编辑正文</button>
                </div>
                <div class="wbo-diffview-title" title="${esc(title)}">
                    <span>${esc(title)}</span>
                    <span class="wbo-diffview-counter">${state.index + 1} / ${cleanPairs.length}</span>
                </div>
                <div class="wbo-diffview-actions">
                    <button type="button" class="wbo-stitch-chip-btn" data-diff-prev ${!hasPrev ? 'disabled' : ''}>上一条</button>
                    <button type="button" class="wbo-stitch-chip-btn" data-diff-next ${!hasNext ? 'disabled' : ''}>下一条</button>
                    <button type="button" class="wbo-stitch-chip-btn" data-diff-ov="left-to-right" ${!canOverwrite || state.saving ? 'disabled' : ''}>左侧覆盖右侧</button>
                    <button type="button" class="wbo-stitch-chip-btn" data-diff-ov="right-to-left" ${!canOverwrite || state.saving ? 'disabled' : ''}>右侧覆盖左侧</button>
                    <button type="button" class="wbo-stitch-chip-btn is-primary" data-diff-save ${!hasDirty || state.saving ? 'disabled' : ''}>${state.saving ? '保存中...' : '保存'}</button>
                    <button type="button" class="wbo-stitch-chip-btn" data-diff-close>× 返回</button>
                </div>
            </div>
            ${renderMetaBarHtml(pair)}
            <div class="wbo-diffview-stage">
                ${renderBodyHtml(pair)}
            </div>
        `;

        root.querySelectorAll('[data-diff-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-diff-mode');
                if (mode === 'edit') {
                    state.editMode = true;
                } else {
                    state.editMode = false;
                    state.viewMode = mode === 'line-diff' ? 'line-diff' : 'side-by-side';
                }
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
        root.querySelector('[data-diff-save]')?.addEventListener('click', handleSave);
        root.querySelector('[data-diff-close]')?.addEventListener('click', closeModal);

        root.querySelectorAll('[data-diff-edit]').forEach((ta) => {
            ta.addEventListener('input', () => {
                const side = ta.getAttribute('data-diff-edit');
                const pairNow = currentPair();
                if (side === 'left') {
                    state.leftDraft = ta.value;
                    state.dirtyLeft = state.leftDraft !== String(pairNow.left?.content ?? '');
                } else {
                    state.rightDraft = ta.value;
                    state.dirtyRight = state.rightDraft !== String(pairNow.right?.content ?? '');
                }
                const saveBtn = root.querySelector('[data-diff-save]');
                if (saveBtn) saveBtn.disabled = !(state.dirtyLeft || state.dirtyRight) || state.saving;
            });
        });
    }

    render();

    return {
        overlay,
        modal,
        close: closeModal,
    };
}
