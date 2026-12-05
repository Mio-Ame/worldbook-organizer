/**
 * Independent Duplicate Worldbook Detection modal (`src/panel-dedup.js`).
 * - Standalone modal with zero cross-module tabs and no bulky title header.
 * - Top bar: 3-segment tabs [ 完全一致 | 高度相似 | 同名变体 ] with live counts
 *   on the left; 阈值 (50%/60%/75%/90%), 跳过已绑, 开始扫描, × on the right; thin progress bar below.
 * - `完全一致`: marks 推荐保留 + one-click 勾选全部建议删除项 (never auto-checks global or bound books).
 * - `高度相似 / 同名变体`: shows similarity & shared entry counts + `对比` (full-width diff view)
 *   and `去缝合` (opens dual-pane stitch workbench preloaded with the two books).
 * - Bottom safe batch-delete bar with red warning for 已全局/已绑定, reusing `confirmAndDeleteWorldbooks`.
 */

import {
    CLOSE_SVG,
    closeSubModal,
    createSubModal,
    esc,
} from './panel-window.js';
import {
    fetchWorldbookEntriesForStitch,
    getActiveGlobalWorldSet,
    getCharLoreEntries,
    getCharactersInMemory,
    getPowerUserSettings,
    getSettings,
    getWorldNames,
    scanWorldbookFingerprintsStream,
    showToast,
} from './host.js';
import {
    alignWorldbookEntriesForStitch,
    buildCharacterBindingIndex,
    buildPersonaBindingIndex,
    chooseRecommendedKeepBook,
    compareZhCn,
    detectDuplicateWorldbooks,
    isBookPinned,
} from './core.js';
import { confirmAndDeleteWorldbooks } from './panel-manager.js';
import { openEntryCompareDiffModal } from './panel-stitch-diff.js';
import { openWorldbookStitchModal } from './panel-stitch.js';

function buildBookSafetyMetaMap(worldNames) {
    const settings = getSettings();
    const globalSet = getActiveGlobalWorldSet();
    const charIndex = buildCharacterBindingIndex({
        characters: getCharactersInMemory(),
        charLore: getCharLoreEntries(),
        cachedCharBindings: settings.cachedCharBindings || {},
        worldNamesSet: new Set(worldNames),
    });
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

export function openWorldbookDedupModal({
    stack = true,
} = {}) {
    const allWorldNames = () => [...getWorldNames()].sort(compareZhCn);

    const state = {
        activeCategory: 'exact', // 'exact' | 'similar' | 'variant'
        scanning: false,
        signal: null,
        progress: { done: 0, total: 0, currentName: '' },
        threshold: 0.6,
        skipBoundBooks: false,
        result: null,
        selectedDelete: new Set(),
        metaMap: new Map(),
        openingCompare: false,
        similarDelta: null,
        deltaTimer: null,
    };

    const cancelScan = () => {
        if (state.signal) {
            state.signal.cancelled = true;
            state.signal = null;
        }
        state.scanning = false;
    };

    const cleanupModalState = () => {
        if (state.deltaTimer) {
            clearTimeout(state.deltaTimer);
            state.deltaTimer = null;
        }
        cancelScan();
        state.fingerprints = null;
        state.result = null;
    };

    const bodyHtml = `<div class="wbo-dedup-root" data-dedup-root></div>`;
    const created = createSubModal('', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        autoHeight: true,
        stack,
        floating: true,
        windowClass: 'wbo-stitch-modal wbo-dedup-modal',
        onCleanup: cleanupModalState,
    });
    const overlay = created?.overlay || null;
    const modal = created?.modal || null;
    if (!modal) return null;

    modal.classList.add('wbo-stitch-modal', 'wbo-dedup-modal');
    const defaultHeader = modal.querySelector('.wbo-modal-header');
    if (defaultHeader) defaultHeader.classList.add('wbo-stitch-hidden-header');

    const root = modal.querySelector('[data-dedup-root]');

    const closeModal = () => {
        cleanupModalState();
        closeSubModal({ overlay });
    };

    async function openPairCompareDiff(bookA, bookB) {
        if (state.openingCompare || !bookA || !bookB) return;
        state.openingCompare = true;
        showToast('info', `正在读取「${bookA}」与「${bookB}」...`);
        const [resA, resB] = await Promise.all([
            fetchWorldbookEntriesForStitch(bookA),
            fetchWorldbookEntriesForStitch(bookB),
        ]);
        state.openingCompare = false;
        if (!modal.isConnected) return;
        if (!resA.ok || !resB.ok) {
            showToast('error', resA.error || resB.error || '读取对比条目失败');
            return;
        }
        const aligned = alignWorldbookEntriesForStitch(resA.entries, resB.entries);
        const rightByUid = new Map(aligned.rightItems.map((e) => [e.uid, e]));
        const matchedRight = new Set();
        const pairs = [];
        for (const l of aligned.leftItems) {
            const r = l.counterpartUid ? (rightByUid.get(l.counterpartUid) || null) : null;
            if (r) matchedRight.add(r.uid);
            pairs.push({ left: l, right: r, title: l.title || r?.title || '(无标题)' });
        }
        for (const r of aligned.rightItems) {
            if (!matchedRight.has(r.uid)) {
                pairs.push({ left: null, right: r, title: r.title || '(无标题)' });
            }
        }
        // Prioritize modified / only entries first so user lands immediately on differences
        pairs.sort((a, b) => {
            const score = (p) => {
                if (p.left && p.right && p.left.stitchStatus === 'modified') return 0;
                if (!p.left || !p.right) return 1;
                return 2;
            };
            return score(a) - score(b);
        });
        openEntryCompareDiffModal({
            pairs,
            initialIndex: 0,
            leftLabel: bookA,
            rightLabel: bookB,
            leftKind: 'worldbook',
            rightKind: 'worldbook',
            leftName: bookA,
            rightName: bookB,
            skipIdentical: true,
            stack: true,
        });
    }

    async function startScan() {
        if (state.scanning) {
            cancelScan();
            render();
            return;
        }
        const names = allWorldNames();
        const metaMap = buildBookSafetyMetaMap(names);
        state.metaMap = metaMap;
        const targets = state.skipBoundBooks
            ? names.filter((n) => (metaMap.get(n)?.boundCount || 0) === 0)
            : names;
        if (targets.length < 2) {
            showToast('info', '可扫描的世界书少于 2 本');
            return;
        }

        const signal = { cancelled: false };
        state.signal = signal;
        state.scanning = true;
        state.selectedDelete.clear();
        state.progress = { done: 0, total: targets.length, currentName: '' };
        render();

        const scanRes = await scanWorldbookFingerprintsStream({
            worldNames: targets,
            concurrency: 2,
            yieldMs: 12,
            signal,
            onProgress: ({ done, total, currentName }) => {
                if (state.signal !== signal || !modal.isConnected) return;
                state.progress = { done, total, currentName };
                const fill = root.querySelector('[data-dedup-progress-fill]');
                const txt = root.querySelector('[data-dedup-progress-text]');
                if (fill) {
                    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
                    fill.style.width = `${pct}%`;
                }
                if (txt) {
                    txt.textContent = `已扫描 ${done} / ${total} 本 · ${currentName}`;
                }
            },
        });

        if (state.signal !== signal) return;
        state.scanning = false;
        state.signal = null;
        if (!modal.isConnected) return;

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

        state.fingerprints = scanRes.fingerprints;
        state.thresholdDirty = false;
        state.result = detectDuplicateWorldbooks(scanRes.fingerprints, {
            similarityThreshold: state.threshold,
        });

        // Auto-select first non-empty tab if current tab has 0 hits
        const res = state.result;
        if (state.activeCategory === 'exact' && res.exactGroups.length === 0) {
            if (res.similarPairs.length > 0) state.activeCategory = 'similar';
            else if (res.nameVariantGroups.length > 0) state.activeCategory = 'variant';
        }
        render();
    }

    function renderSafetyBadges(bookName, isRecommendedKeep = false) {
        const meta = state.metaMap.get(bookName) || {};
        const badges = [];
        if (isRecommendedKeep) badges.push('<span class="wbo-stitch-badge is-keep">推荐保留</span>');
        if (meta.isGlobal) badges.push('<span class="wbo-stitch-badge is-warn">已全局</span>');
        if (meta.boundCount > 0) badges.push(`<span class="wbo-stitch-badge is-warn">已绑定 ${meta.boundCount}</span>`);
        if (meta.isPinned) badges.push('<span class="wbo-stitch-badge is-neutral">已收藏</span>');
        if (Number.isFinite(meta.entryCount)) badges.push(`<span class="wbo-dedup-count-tag">${meta.entryCount} 条</span>`);
        return badges.join(' ');
    }

    function getSuggestedSafeDeleteNames() {
        if (!state.result || !Array.isArray(state.result.exactGroups)) return [];
        const names = [];
        const seen = new Set();
        for (const g of state.result.exactGroups) {
            const keep = chooseRecommendedKeepBook(g.books, state.metaMap);
            for (const name of g.books) {
                if (name === keep || seen.has(name)) continue;
                const m = state.metaMap.get(name) || {};
                // NEVER auto-check active global or character/persona bound books
                if (m.isGlobal || m.boundCount > 0) continue;
                seen.add(name);
                names.push(name);
            }
        }
        return names;
    }

    function renderActiveCategoryBody() {
        const res = state.result;
        if (!res && !state.scanning) {
            return `
                <div class="wbo-empty-state wbo-dedup-intro">
                    <p>扫描本地世界书，按类别查找重复与相似副本：</p>
                    <ul>
                        <li><strong>完全一致</strong>：正文 100% 相同，标出推荐保留并支持一键勾选冗余副本；</li>
                        <li><strong>高度相似</strong>：新版旧版、包含关系，支持全幅条目对比或直接跳双栏缝合；</li>
                        <li><strong>同名变体</strong>：去除 <code>(1)</code> / <code>副本</code> / <code>v2</code> 后同名的多版本世界书。</li>
                    </ul>
                </div>
            `;
        }
        if (!res) {
            return '<div class="wbo-empty-state">正在扫描世界书...</div>';
        }

        if (state.activeCategory === 'exact') {
            if (res.exactGroups.length === 0) {
                return `<div class="wbo-empty-state">已扫描 ${res.scannedCount} 本，未发现完全一致的世界书。</div>`;
            }
            const suggestedNames = getSuggestedSafeDeleteNames();
            const allSuggestedSelected = suggestedNames.length > 0 && suggestedNames.every((n) => state.selectedDelete.has(n));
            return `
                <div class="wbo-dedup-sec-bar">
                    <span>共 ${res.exactGroups.length} 组完全一致（自动勾选始终跳过已全局与已绑定项）</span>
                    <button type="button" class="wbo-stitch-chip-btn ${allSuggestedSelected ? 'is-active' : 'is-primary'}" data-dedup-auto-select aria-pressed="${allSuggestedSelected ? 'true' : 'false'}">${allSuggestedSelected ? '取消全选' : '勾选全部建议删除项'}</button>
                </div>
                <div class="wbo-dedup-cards">
                    ${res.exactGroups.map((g) => {
                        const keep = chooseRecommendedKeepBook(g.books, state.metaMap);
                        const pairA = keep;
                        const pairB = g.books.find((n) => n !== keep) || g.books[1] || '';
                        return `
                            <div class="wbo-dedup-card">
                                <div class="wbo-dedup-card-head">
                                    <span><strong>${g.books.length} 本完全相同</strong> · ${g.entryCount} 条</span>
                                    <div class="wbo-dedup-card-btns">
                                        ${pairA && pairB ? `<button type="button" class="wbo-stitch-chip-btn" data-dedup-compare="${esc(JSON.stringify([pairA, pairB]))}">对比</button>` : ''}
                                        ${pairA && pairB ? `<button type="button" class="wbo-stitch-chip-btn" data-dedup-stitch="${esc(JSON.stringify([pairA, pairB]))}">去缝合</button>` : ''}
                                    </div>
                                </div>
                                <div class="wbo-dedup-book-list">
                                    ${g.books.map((name) => `
                                        <div class="wbo-dedup-book-row">
                                            <label class="wbo-dedup-del-hit" title="勾选以加入待删除">
                                                <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-del-check value="${esc(name)}" ${state.selectedDelete.has(name) ? 'checked' : ''}>
                                            </label>
                                            <span class="wbo-dedup-book-name">${esc(name)}</span>
                                            <span class="wbo-dedup-book-badges">${renderSafetyBadges(name, name === keep)}</span>
                                        </div>
                                    `).join('')}
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
        }

        if (state.activeCategory === 'similar') {
            if (res.similarPairs.length === 0) {
                return `<div class="wbo-empty-state">已扫描 ${res.scannedCount} 本，当前相似度（≥${Math.round(state.threshold * 100)}%）下未发现高度相似世界书。</div>`;
            }
            const sortedPairs = [...res.similarPairs].sort((a, b) => {
                const simA = Number.isFinite(a.similarity)
                    ? a.similarity
                    : ((a.kind === 'contains-a' || a.kind === 'contains-b') ? a.containment : a.jaccard);
                const simB = Number.isFinite(b.similarity)
                    ? b.similarity
                    : ((b.kind === 'contains-a' || b.kind === 'contains-b') ? b.containment : b.jaccard);
                return simB - simA || (b.sharedCount || 0) - (a.sharedCount || 0);
            });
            return `
                <div class="wbo-dedup-cards">
                    ${sortedPairs.map((p) => {
                        const simPct = Math.round(p.jaccard * 100);
                        const containPct = Math.round(p.containment * 100);
                        const relationLabel = p.kind === 'contains-b'
                            ? `前者包含后者 (${containPct}%)`
                            : (p.kind === 'contains-a' ? `后者包含前者 (${containPct}%)` : `相似度 ${simPct}%`);
                        return `
                            <div class="wbo-dedup-card">
                                <div class="wbo-dedup-card-head">
                                    <span><strong>${esc(relationLabel)}</strong> · 共同 ${p.sharedCount} 条</span>
                                    <div class="wbo-dedup-card-btns">
                                        <button type="button" class="wbo-stitch-chip-btn" data-dedup-compare="${esc(JSON.stringify([p.bookA, p.bookB]))}">对比</button>
                                        <button type="button" class="wbo-stitch-chip-btn is-primary" data-dedup-stitch="${esc(JSON.stringify([p.bookA, p.bookB]))}">去缝合</button>
                                    </div>
                                </div>
                                <div class="wbo-dedup-book-list">
                                    ${[p.bookA, p.bookB].map((name) => `
                                        <div class="wbo-dedup-book-row">
                                            <label class="wbo-dedup-del-hit" title="勾选以加入待删除">
                                                <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-del-check value="${esc(name)}" ${state.selectedDelete.has(name) ? 'checked' : ''}>
                                            </label>
                                            <span class="wbo-dedup-book-name">${esc(name)}</span>
                                            <span class="wbo-dedup-book-badges">${renderSafetyBadges(name, false)}</span>
                                        </div>
                                    `).join('')}
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
        }

        // 'variant'
        if (res.nameVariantGroups.length === 0) {
            return `<div class="wbo-empty-state">已扫描 ${res.scannedCount} 本，未发现疑似同名变体。</div>`;
        }
        return `
            <div class="wbo-dedup-cards">
                ${res.nameVariantGroups.map((g) => {
                    const names = g.books.map((b) => b.worldName);
                    const keep = chooseRecommendedKeepBook(names, state.metaMap);
                    const pairB = names.find((n) => n !== keep) || names[1] || '';
                    return `
                        <div class="wbo-dedup-card">
                            <div class="wbo-dedup-card-head">
                                <span>基准名：<strong>${esc(g.baseName)}</strong>（${g.books.length} 本）</span>
                                <div class="wbo-dedup-card-btns">
                                    ${keep && pairB ? `<button type="button" class="wbo-stitch-chip-btn" data-dedup-compare="${esc(JSON.stringify([keep, pairB]))}">对比</button>` : ''}
                                    ${keep && pairB ? `<button type="button" class="wbo-stitch-chip-btn is-primary" data-dedup-stitch="${esc(JSON.stringify([keep, pairB]))}">去缝合</button>` : ''}
                                </div>
                            </div>
                            <div class="wbo-dedup-book-list">
                                ${g.books.map((b) => `
                                    <div class="wbo-dedup-book-row">
                                        <label class="wbo-dedup-del-hit" title="勾选以加入待删除">
                                            <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-del-check value="${esc(b.worldName)}" ${state.selectedDelete.has(b.worldName) ? 'checked' : ''}>
                                        </label>
                                        <span class="wbo-dedup-book-name">${esc(b.worldName)}</span>
                                        <span class="wbo-dedup-book-badges">${renderSafetyBadges(b.worldName, b.worldName === keep)}</span>
                                    </div>
                                `).join('')}
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    function render({ preserveScroll = false } = {}) {
        const bodyEl = root.querySelector('.wbo-dedup-body');
        const savedScroll = preserveScroll && bodyEl ? bodyEl.scrollTop : 0;

        const res = state.result;
        const exactCnt = res ? res.exactGroups.length : 0;
        const simCnt = res ? res.similarPairs.length : 0;
        const varCnt = res ? res.nameVariantGroups.length : 0;
        const pct = state.progress.total > 0
            ? Math.round((state.progress.done / state.progress.total) * 100)
            : 0;

        const selectedArr = [...state.selectedDelete];
        const riskyCount = selectedArr.filter((name) => {
            const m = state.metaMap.get(name) || {};
            return m.isGlobal || m.boundCount > 0;
        }).length;

        root.innerHTML = `
            <div class="wbo-dedup-topbar" data-wbo-drag-handle title="按住顶栏空白处拖动窗口">
                <div class="wbo-dedup-topbar-left">
                    <div class="wbo-dedup-seg" role="tablist">
                        <button type="button" class="wbo-stitch-seg-btn${state.activeCategory === 'exact' ? ' is-active' : ''}" data-dedup-cat="exact" role="tab" aria-selected="${state.activeCategory === 'exact' ? 'true' : 'false'}">完全一致${res ? ` (${exactCnt})` : ''}</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.activeCategory === 'similar' ? ' is-active' : ''}${state.similarDelta ? ' is-pulse-changed' : ''}" data-dedup-cat="similar" role="tab" aria-selected="${state.activeCategory === 'similar' ? 'true' : 'false'}"><span>高度相似${res ? ` (${simCnt})` : ''}</span>${state.similarDelta && state.similarDelta.changed ? `<span class="wbo-dedup-delta-badge" data-dedup-delta-badge>${state.similarDelta.from} → ${state.similarDelta.to}</span>` : (state.similarDelta ? '<span class="wbo-dedup-delta-dot" data-dedup-delta-badge aria-hidden="true"></span>' : '')}</button>
                        <button type="button" class="wbo-stitch-seg-btn${state.activeCategory === 'variant' ? ' is-active' : ''}" data-dedup-cat="variant" role="tab" aria-selected="${state.activeCategory === 'variant' ? 'true' : 'false'}">同名变体${res ? ` (${varCnt})` : ''}</button>
                    </div>
                    <div class="wbo-dedup-top-actions">
                        <div class="wbo-dedup-threshold-group" data-dedup-threshold role="group" aria-label="相似度阈值">
                            <span class="wbo-dedup-threshold-label">相似度 ≥</span>
                            <div class="wbo-dedup-threshold-pills">
                                ${[0.5, 0.6, 0.75, 0.9].map((val) => {
                                    const pctLabel = `${Math.round(val * 100)}%`;
                                    const active = Math.abs(state.threshold - val) < 0.001;
                                    return `<button type="button" class="wbo-dedup-threshold-btn${active ? ' is-active' : ''}" data-dedup-threshold-val="${val}" aria-pressed="${active ? 'true' : 'false'}" ${state.scanning ? 'disabled' : ''}>${pctLabel}</button>`;
                                }).join('')}
                            </div>
                        </div>
                        <label class="wbo-stitch-check-label">
                            <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-skip-bound ${state.skipBoundBooks ? 'checked' : ''} ${state.scanning ? 'disabled' : ''}>
                            <span>跳过已绑</span>
                        </label>
                        <button type="button" class="wbo-stitch-chip-btn ${state.scanning ? 'is-danger' : 'is-primary'}" data-dedup-start>
                            ${state.scanning ? '停止扫描' : (state.thresholdDirty || res ? '重新扫描' : '开始扫描')}
                        </button>
                    </div>
                </div>
                <button type="button" class="wbo-stitch-win-close" data-dedup-close title="关闭" aria-label="关闭">${CLOSE_SVG}</button>
            </div>
            ${state.scanning ? `
                <div class="wbo-dedup-progress-wrap is-active">
                    <div class="wbo-dedup-progress-track"><div class="wbo-dedup-progress-fill" data-dedup-progress-fill style="width:${pct}%"></div></div>
                    <div class="wbo-dedup-progress-text" data-dedup-progress-text>已扫描 ${state.progress.done} / ${state.progress.total} 本 · ${esc(state.progress.currentName)}</div>
                </div>
            ` : ''}
            <div class="wbo-dedup-body">${renderActiveCategoryBody()}</div>
            ${selectedArr.length > 0 ? `
                <div class="wbo-dedup-footer">
                    <span>已选 <strong>${selectedArr.length}</strong> 本${riskyCount > 0 ? `（<span class="wbo-dedup-risk-warn">含 ${riskyCount} 本已全局 / 已绑定</span>）` : ''}</span>
                    <div class="wbo-dedup-footer-actions">
                        <button type="button" class="wbo-stitch-chip-btn" data-dedup-clear-del>清空</button>
                        <button type="button" class="wbo-stitch-chip-btn is-danger" data-dedup-exec-del>删除选中 (${selectedArr.length})</button>
                    </div>
                </div>
            ` : ''}
        `;

        // Bind events
        root.querySelectorAll('[data-dedup-cat]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const next = btn.getAttribute('data-dedup-cat');
                if (!next || next === state.activeCategory) return;
                state.activeCategory = next;
                render();
            });
        });

        root.querySelectorAll('[data-dedup-threshold-val]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (state.scanning) return;
                const val = Number(btn.getAttribute('data-dedup-threshold-val'));
                if (!Number.isFinite(val) || Math.abs(val - state.threshold) < 0.001) return;
                const prevSimCnt = state.result ? state.result.similarPairs.length : null;
                state.threshold = val;
                if (Array.isArray(state.fingerprints) && state.fingerprints.length > 0) {
                    state.result = detectDuplicateWorldbooks(state.fingerprints, {
                        similarityThreshold: state.threshold,
                    });
                    state.thresholdDirty = false;
                    const nextSimCnt = state.result.similarPairs.length;
                    if (prevSimCnt !== null) {
                        state.similarDelta = {
                            from: prevSimCnt,
                            to: nextSimCnt,
                            changed: nextSimCnt !== prevSimCnt,
                        };
                        if (state.deltaTimer) clearTimeout(state.deltaTimer);
                        state.deltaTimer = setTimeout(() => {
                            state.similarDelta = null;
                            state.deltaTimer = null;
                            if (modal.isConnected) render({ preserveScroll: true });
                        }, 3200);
                    }
                } else {
                    state.thresholdDirty = true;
                }
                render({ preserveScroll: true });
            });
        });
        root.querySelector('[data-dedup-skip-bound]')?.addEventListener('change', (e) => {
            state.skipBoundBooks = Boolean(e.target.checked);
        });
        root.querySelector('[data-dedup-start]')?.addEventListener('click', startScan);
        root.querySelector('[data-dedup-close]')?.addEventListener('click', closeModal);

        root.querySelector('[data-dedup-auto-select]')?.addEventListener('click', () => {
            const suggested = getSuggestedSafeDeleteNames();
            if (suggested.length === 0) {
                showToast('info', '没有可安全自动勾选的冗余副本');
                return;
            }
            const allSelected = suggested.every((n) => state.selectedDelete.has(n));
            if (allSelected) {
                for (const name of suggested) state.selectedDelete.delete(name);
                showToast('info', '已取消全选建议删除项');
            } else {
                for (const name of suggested) state.selectedDelete.add(name);
                showToast('info', `已勾选 ${suggested.length} 本安全冗余副本`);
            }
            render({ preserveScroll: true });
        });

        root.querySelectorAll('[data-dedup-del-check]').forEach((cb) => {
            cb.addEventListener('change', () => {
                if (cb.checked) state.selectedDelete.add(cb.value);
                else state.selectedDelete.delete(cb.value);
                render({ preserveScroll: true });
            });
        });

        root.querySelectorAll('[data-dedup-compare]').forEach((btn) => {
            btn.addEventListener('click', () => {
                try {
                    const pair = JSON.parse(btn.getAttribute('data-dedup-compare') || '[]');
                    if (Array.isArray(pair) && pair.length >= 2) {
                        openPairCompareDiff(pair[0], pair[1]);
                    }
                } catch { /* ignore */ }
            });
        });

        root.querySelectorAll('[data-dedup-stitch]').forEach((btn) => {
            btn.addEventListener('click', () => {
                try {
                    const pair = JSON.parse(btn.getAttribute('data-dedup-stitch') || '[]');
                    if (Array.isArray(pair) && pair.length >= 2) {
                        openWorldbookStitchModal({
                            leftKind: 'worldbook',
                            rightKind: 'worldbook',
                            leftBook: pair[0],
                            rightBook: pair[1],
                            stack: true,
                        });
                    }
                } catch { /* ignore */ }
            });
        });

        root.querySelector('[data-dedup-clear-del]')?.addEventListener('click', () => {
            state.selectedDelete.clear();
            render({ preserveScroll: true });
        });

        root.querySelector('[data-dedup-exec-del]')?.addEventListener('click', () => {
            const targets = [...state.selectedDelete];
            if (targets.length === 0) return;
            confirmAndDeleteWorldbooks(targets, {
                stack: true,
                onComplete: (res) => {
                    const deletedList = Array.isArray(res) ? res : (Array.isArray(res?.deleted) ? res.deleted : []);
                    const deletedSet = new Set(deletedList);
                    for (const n of deletedSet) state.selectedDelete.delete(n);
                    if (Array.isArray(state.fingerprints) && deletedSet.size > 0) {
                        state.fingerprints = state.fingerprints.filter((fp) => !deletedSet.has(fp.worldName));
                    }
                    if (state.result && deletedSet.size > 0) {
                        state.result.exactGroups = state.result.exactGroups
                            .map((g) => ({ ...g, books: g.books.filter((n) => !deletedSet.has(n)) }))
                            .filter((g) => g.books.length >= 2);
                        state.result.similarPairs = state.result.similarPairs
                            .filter((p) => !deletedSet.has(p.bookA) && !deletedSet.has(p.bookB));
                        state.result.nameVariantGroups = state.result.nameVariantGroups
                            .map((g) => ({ ...g, books: g.books.filter((b) => !deletedSet.has(b.worldName)) }))
                            .filter((g) => g.books.length >= 2);
                    }
                    if (modal.isConnected) render({ preserveScroll: true });
                },
            });
        });

        const nextBodyEl = root.querySelector('.wbo-dedup-body');
        if (preserveScroll && nextBodyEl && savedScroll > 0) {
            nextBodyEl.scrollTop = savedScroll;
        }
    }

    render();

    return {
        overlay,
        modal,
        close: closeModal,
    };
}
