import { readScanScope, mountScanScopePicker, resolveLiveScanScope, liveScanClassification } from './core/scan-scope.js';
/**
 * Independent Duplicate Worldbook Detection modal (`src/panel-dedup.js`).
 * - Standard title/close chrome above independent category tabs.
 * - Top bar: 3-segment tabs [ 完全一致 | 高度相似 | 同名变体 ] with live counts
 *   with a compact threshold / skip / scan row; thin progress bar below.
 * - `完全一致`: marks 推荐保留 + one-click 勾选全部建议删除项 (never auto-checks global or bound books).
 * - `高度相似 / 同名变体`: shows similarity & shared entry counts + `对比` (full-width diff view)
 *   and `去缝合` (opens dual-pane stitch workbench preloaded with the two books).
 * - Bottom safe batch-delete bar with red warning for 已全局/已绑定, reusing `confirmAndDeleteWorldbooks`.
 */

import {
    bringOverlayToFront,
    closeSubModal,
    createSubModal,
    esc,
} from './panel-window.js';
import { createChunkedDomSync } from './chunked-dom-sync.js';
import { createChunkedListRenderer, createPagedList } from './chunked-dom-sync.js';
import { syncSegmentedTracks } from './interaction-primitives.js';
import { renderDedupIntro, renderDedupToolbar } from './dedup-layout.js';
import { sortPairsForCompare } from './stitch-entry-differences.js';
import {
    fetchWorldbookEntriesForStitch,
    fetchWorldInfoUncached,
    fetchWorldbookDirectoryNames,
    getActiveGlobalWorldSet,
    getCharLoreEntries,
    getCharactersInMemory,
    getPowerUserSettings,
    getSettings,
    getWorldNames,
    getPrimaryWorldbookBindingAvatarsForDedup,
    getPrimaryWorldbookBindingChangeCandidatesForDedup,
    getPrimaryWorldbookBindingSnapshotForDedup,
    currentChatAvatars,
    deleteCharacterCard,
    inspectCharacterWorldbookBinding,
    refreshCharacterList,
    rebindPrimaryWorldbookForDedup,
    saveSettings,
    scanWorldbookFingerprintsStream,
    showToast,
} from './host.js';
import { isLowMemMobile } from './core/env.js';
import {
    buildCharacterBindingIndex,
    buildPersonaBindingIndex,
    compareZhCn,
    formatCharacterImportTime,
    isBookPinned,
    parseCharacterImportTimestamp,
} from './core.js';
import { alignWorldbookEntriesForStitch } from './core/stitch.js';
import {
    buildWorldbookFingerprint,
    chooseRecommendedKeepBook,
    filterDedupComparableEntries,
    scoreDuplicateWorldbooks,
    verifySuggestedDuplicateDelete,
} from './core/stitch-dedup.js';
import { presentSimilarPair } from './core/stitch-dedup-presentation.js';
import { middleNameHtml } from './middle-name.js';
import { confirmAndDeleteWorldbooks } from './panel-manager-actions.js';
import {
    avatarFileLabel,
    buildDedupGroupDisplayInfo,
    collectPrimaryCardCleanupCandidates,
    formatDedupImportDate,
    formatDedupRollbackSummary,
    formatVariantSimilarityText,
    getPrimaryCardCleanupWarnings,
    getPrimaryRebindTargets,
    hasUniqueExactWorldbookName,
    rollbackDedupBookRebindings,
    samePrimaryBindingSet,
    settleDedupBookRebindings,
} from './dedup-card-safety.js';
import { openWorldbookStitchModal } from './workbench-entry.js';
import { loadWorkbenchStyles, workbenchStylesReady } from './workbench-styles.js';
import { wboIcon } from './icons.js';

await loadWorkbenchStyles('dedup');

const SIMILARITY_THRESHOLDS = [0.5, 0.6, 0.75, 0.9];
const DEDUP_SESSION_CACHE_TTL_MS = 10 * 60 * 1000;
let dedupSessionCache = null;
let dedupDatabaseSkipEntryPromise = null;

export function selectDefaultDedupPair(books, recommendedBook = '') {
    const list = [...new Set((Array.isArray(books) ? books : []).map((n) => String(n ?? '').trim()).filter(Boolean))];
    if (list.length < 2) return [];
    const rec = String(recommendedBook ?? '').trim();
    const first = rec && list.includes(rec) ? rec : list[0];
    const second = list.find((name) => name !== first) || '';
    return second ? [first, second] : [];
}

/** Build the visible checkbox index and counters once per render, never per ordinary click. */
export function createDedupSelectionIndex(selected, suggested, metaMap, boxes) {
    const byBook = new Map();
    const isRisky = (name) => {
        const meta = metaMap.get(name);
        return Boolean(meta?.isGlobal || meta?.boundCount > 0);
    };
    let riskyCount = 0;
    let suggestedSelected = 0;
    const recount = () => {
        riskyCount = 0;
        suggestedSelected = 0;
        for (const name of selected) {
            if (isRisky(name)) riskyCount += 1;
            if (suggested.has(name)) suggestedSelected += 1;
        }
    };
    for (const box of boxes) {
        if (!byBook.has(box.value)) byBook.set(box.value, []);
        byBook.get(box.value).push(box);
    }
    recount();
    return {
        set(name, checked) {
            const previous = selected.has(name);
            if (previous !== checked) {
                if (checked) selected.add(name);
                else selected.delete(name);
                const delta = checked ? 1 : -1;
                if (isRisky(name)) riskyCount += delta;
                if (suggested.has(name)) suggestedSelected += delta;
            }
            for (const box of byBook.get(name) || []) {
                if (box.checked !== checked) box.checked = checked;
            }
        },
        recount,
        get riskyCount() { return riskyCount; },
        get allSuggestedSelected() { return suggested.size > 0 && suggestedSelected === suggested.size; },
    };
}

/** Choices live independently of lazy branch DOM, keyed by stable avatar/book names. */
export function createDedupConfirmationChoices(candidates) {
    const selectedCards = new Set(candidates.filter(candidate => !candidate.isCurrent).map(candidate => candidate.avatar));
    const rebindTargets = new Map(candidates.map(candidate => [candidate.avatar, candidate.rebindBooks[0] || '']));
    const selectable = new Set(selectedCards);
    let deleteChats = false;
    return {
        selectedCards, rebindTargets,
        setCard(avatar, checked) {
            if (!selectable.has(avatar)) return;
            if (checked) selectedCards.add(avatar);
            else selectedCards.delete(avatar);
        },
        setRebind(avatar, name) { if (rebindTargets.has(avatar)) rebindTargets.set(avatar, name); },
        setDeleteChats(checked) { deleteChats = Boolean(checked); },
        get deleteChats() { return deleteChats; },
    };
}

function cloneCompactFingerprint(fingerprint) {
    if (!fingerprint || typeof fingerprint !== 'object') return null;
    return {
        worldName: String(fingerprint.worldName || ''),
        normalizedName: String(fingerprint.normalizedName || ''),
        entryCount: Number(fingerprint.entryCount) || 0,
        nonEmptyCount: Number(fingerprint.nonEmptyCount) || 0,
        totalChars: Number(fingerprint.totalChars) || 0,
        bookHash: String(fingerprint.bookHash || ''),
        entryHashes: new Set(fingerprint.entryHashes instanceof Set ? fingerprint.entryHashes : []),
        entryHashCounts: fingerprint.entryHashCounts instanceof Map
            ? new Map(fingerprint.entryHashCounts)
            : null,
    };
}

function getDedupDatabaseSkipEntry() {
    if (!dedupDatabaseSkipEntryPromise) {
        dedupDatabaseSkipEntryPromise = import('./database-entry-detect.js')
            .then(({ classifyDatabaseEntry }) => classifyDatabaseEntry)
            .catch(() => () => false);
    }
    return dedupDatabaseSkipEntryPromise;
}

function formatCharBindingSourceLabel(source) {
    if (source === 'primary') return '主绑定';
    if (source === 'extra') return '附加绑定';
    if (source === 'embedded') return '卡内自带（同名）';
    return '';
}

function formatWordCount(totalChars) {
    const n = Number(totalChars);
    if (!Number.isFinite(n) || n <= 0) return '0字';
    if (n >= 10000) {
        const wan = (n / 10000).toFixed(1).replace(/\.0$/, '');
        return `${wan}万字`;
    }
    if (n >= 1000) {
        const k = (n / 1000).toFixed(1).replace(/\.0$/, '');
        return `${k}k字`;
    }
    return `${Math.round(n)}字`;
}

function formatShortImportDate(ms) {
    return formatDedupImportDate(ms);
}

function getLatestBindingImportDate(meta) {
    const bindings = Array.isArray(meta?.charBindings) ? meta.charBindings : [];
    let latestTs = 0;
    let latestText = '';
    for (const binding of bindings) {
        const ts = Number(binding?.importTimestamp || 0);
        if (ts > latestTs) {
            latestTs = ts;
            latestText = formatShortImportDate(ts);
        }
    }
    if (latestTs > 0) return latestText;
    // Backward compatibility for metadata built by older callers (formatted text only).
    const fallback = bindings
        .map((binding) => String(binding?.importTime || '').trim())
        .filter(Boolean)
        .sort()
        .at(-1) || '';
    return fallback ? fallback.replace(/\s+\d{2}:\d{2}\s+导入$/, ' 导入') : '';
}

function buildBookSafetyMetaMap(worldNames) {
    const settings = getSettings();
    const globalSet = getActiveGlobalWorldSet();
    const characters = getCharactersInMemory();
    const charByAvatar = new Map();
    for (const ch of Array.isArray(characters) ? characters : []) {
        const avatar = String(ch?.avatar ?? '').trim();
        if (avatar) charByAvatar.set(avatar, ch);
    }
    const charIndex = buildCharacterBindingIndex({
        characters,
        charLore: getCharLoreEntries(),
        cachedCharBindings: settings.cachedCharBindings || {},
        worldNamesSet: new Set(worldNames),
    });
    const personaIndex = buildPersonaBindingIndex(getPowerUserSettings());
    const activeChatWorld = String(globalThis.SillyTavern?.getContext?.()?.chatMetadata?.world_info || '').trim();
    const metaMap = new Map();
    for (const name of worldNames) {
        const rawCharBindings = charIndex.get(name) || [];
        const charBindings = rawCharBindings.map((item) => {
            const avatar = String(item?.avatar ?? '').trim();
            const character = charByAvatar.get(avatar);
            const importTime = formatCharacterImportTime(character);
            const importTimestamp = parseCharacterImportTimestamp(character) || 0;
            return importTime ? { ...item, importTime, importTimestamp } : { ...item };
        });
        const personaBindings = personaIndex.get(name) || [];
        const isChatBound = Boolean(activeChatWorld && activeChatWorld === name);
        const latestImportMs = charBindings.reduce((latest, item) => {
            const ts = Number(item?.importTimestamp);
            return Number.isFinite(ts) && ts > latest ? ts : latest;
        }, 0);
        metaMap.set(name, {
            isGlobal: globalSet.has(name),
            isPinned: isBookPinned(settings, name),
            isChatBound,
            charBindings,
            personaBindings,
            boundCount: charBindings.length + personaBindings.length + (isChatBound ? 1 : 0),
            charCount: charBindings.length,
            personaCount: personaBindings.length,
            latestImportMs,
        });
    }
    return metaMap;
}

let _activeDedupHandle = null;

export function openWorldbookDedupModal({
    stack = true,
} = {}) {
    if (_activeDedupHandle?.modal?.isConnected) {
        bringOverlayToFront(_activeDedupHandle.overlay);
        return _activeDedupHandle;
    }
    if (!workbenchStylesReady('dedup')) {
        void loadWorkbenchStyles('dedup').then(ok => { if (ok) openWorldbookDedupModal(...arguments); });
        return null;
    }
    const allWorldNames = () => [...getWorldNames()].sort(compareZhCn);
    let handle = null;
    const pendingRefreshBooks = new Set();
    let refreshTimer = null;

    const state = {
        activeCategory: 'exact', // 'exact' | 'similar' | 'variant'
        scanning: false,
        signal: null,
        scoreAbort: null,
        progress: { done: 0, total: 0, currentName: '' },
        scanTargetSignature: '',
        scanScope: readScanScope(getSettings(),'dedup'),
        scopeClassification: liveScanClassification(),
        threshold: 0.6,
        skipBoundBooks: false,
        result: null,
        fingerprints: null,
        scoredResults: null,
        selectedDelete: new Set(),
        autoDeleteKeeps: new Map(),
        rejectedSuggestions: new Set(),
        deleteRecheck: null,
        expandedBindingBooks: new Set(),
        bindingAvatarConflictsByBook: new Map(),
        metaMap: new Map(),
        reusedSession: false,
        compareRead: null,
        similarDelta: null,
        deltaTimer: null,
    };

    const cancelScan = () => {
        state.signal?.abort();
        state.signal = null;
        state.scoreAbort?.abort();
        state.scoreAbort = null;
        state.scanning = false;
    };

    const onDedupVisibilityChange = () => {
        if (document.hidden && state.scanning && isLowMemMobile()) dedupSessionCache = null;
        if (!document.hidden || state.scanning) return;
        state.scoredResults = null;
        if (isLowMemMobile()) dedupSessionCache = null;
    };
    document.addEventListener('visibilitychange', onDedupVisibilityChange);

    const dedupCheckDomSync = createChunkedDomSync({ batchSize: 90 });
    const dedupPager = createPagedList({ pageSize: 10 });
    const dedupRowPager = createPagedList({ pageSize: 50 });
    let onSelectionChange = null;
    const cleanupModalState = () => {
        dedupCheckDomSync.cancel();
        onSelectionChange = null;
        _suggestedCacheResult = _suggestedCacheMap = null;
        if (isLowMemMobile()) dedupSessionCache = null;
        document.removeEventListener('visibilitychange', onDedupVisibilityChange);
        if (refreshTimer) {
            clearTimeout(refreshTimer);
            refreshTimer = null;
        }
        pendingRefreshBooks.clear();
        if (state.deltaTimer) {
            clearTimeout(state.deltaTimer);
            state.deltaTimer = null;
        }
        cancelScan();
        state.compareRead?.abort();
        state.compareRead = null;
        state.deleteRecheck?.abort();
        state.deleteRecheck = null;
        state.fingerprints = null;
        state.scanTargetSignature = '';
        state.scoredResults = null;
        state.result = null;
        state.thresholdDirty = false;
        state.similarDelta = null;
        state.progress = { done: 0, total: 0, currentName: '' };
        state.metaMap.clear();
        state.selectedDelete.clear();
        state.autoDeleteKeeps.clear();
        state.rejectedSuggestions.clear();
        state.expandedBindingBooks.clear();
        state.bindingAvatarConflictsByBook.clear();
        if (root) root.innerHTML = '';
        if (_activeDedupHandle === handle) _activeDedupHandle = null;
    };

    const bodyHtml = `<div class="wbo-dedup-root" data-dedup-root></div>`;
    const created = createSubModal('世界书去重', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        stack,
        floating: true,
        windowClass: 'wbo-stitch-modal wbo-dedup-modal',
        desktopWindowId: 'dedup',
        onCleanup: cleanupModalState,
    });
    const overlay = created?.overlay || null;
    const modal = created?.modal || null;
    if (!modal) return null;

    modal.classList.add('wbo-stitch-modal', 'wbo-dedup-modal');
    // WHY: reuse the shared close/cleanup path instead of rendering a second close in the toolbar.
    modal.querySelector('.wbo-modal-close')?.setAttribute('data-dedup-close', '');

    const root = modal.querySelector('[data-dedup-root]');
    dedupPager.bind(root, () => render({ paginationOnly: true }));
    dedupRowPager.bind(root, () => render({ preserveScroll: true, paginationOnly: true }));
    root.addEventListener('change', (event) => onSelectionChange?.(event));

    const getScanTargetNames = (skipBoundBooks, names = allWorldNames(), metaMap = null) => {
        const scoped = resolveLiveScanScope(state.scanScope,names);
        state.scopeClassification = scoped.classification;
        const sourceMeta = metaMap || buildBookSafetyMetaMap(names);
        return skipBoundBooks
            ? scoped.names.filter((name) => (sourceMeta.get(name)?.boundCount || 0) === 0)
            : [...scoped.names];
    };

    const storeSessionCache = (fingerprints, targetNames) => {
        if (isLowMemMobile()) { dedupSessionCache = null; return; }
        if (!Array.isArray(fingerprints)) return;
        dedupSessionCache = {
            fingerprints: fingerprints.map(cloneCompactFingerprint).filter(Boolean),
            targetSignature: JSON.stringify(targetNames),
            skipBoundBooks: Boolean(state.skipBoundBooks),
            activeCategory: state.activeCategory,
            threshold: state.threshold,
            scannedAt: Date.now(),
        };
    };

    const updateSessionCachePreferences = () => {
        if (isLowMemMobile()) { dedupSessionCache = null; return; }
        if (!dedupSessionCache || !state.fingerprints) return;
        dedupSessionCache.activeCategory = state.activeCategory;
        dedupSessionCache.threshold = state.threshold;
    };

    const replaceCachedFingerprint = (fingerprint) => {
        if (isLowMemMobile()) { dedupSessionCache = null; return false; }
        if (!dedupSessionCache || !fingerprint) return false;
        const idx = dedupSessionCache.fingerprints.findIndex((item) => item.worldName === fingerprint.worldName);
        if (idx < 0) return false;
        dedupSessionCache.fingerprints[idx] = cloneCompactFingerprint(fingerprint);
        dedupSessionCache.scannedAt = Date.now();
        return true;
    };

    const closeModal = () => {
        cleanupModalState();
        closeSubModal({ overlay });
    };

    function scheduleRefreshBookFingerprint(bookName) {
        if (!bookName || !modal.isConnected || !state.fingerprints || state.signal) return;
        pendingRefreshBooks.add(bookName);
        if (refreshTimer) return;
        refreshTimer = setTimeout(async () => {
            refreshTimer = null;
            const names = [...pendingRefreshBooks];
            pendingRefreshBooks.clear();
            if (!modal.isConnected || !state.fingerprints || state.signal || names.length === 0) return;
            let updated = false;
            for (const name of names) {
                try {
                    const raw = await fetchWorldInfoUncached(name);
                    if (!modal.isConnected || !state.fingerprints || state.signal) return;
                    if (!raw || typeof raw !== 'object') continue;
                    const skipEntry = await getDedupDatabaseSkipEntry();
                    if (!modal.isConnected || !state.fingerprints || state.signal) return;
                    const fp = buildWorldbookFingerprint(name, raw, { skipEntry });
                    const idx = state.fingerprints.findIndex((item) => item.worldName === name);
                    if (idx >= 0) {
                        state.fingerprints[idx] = fp;
                        if (!replaceCachedFingerprint(fp)) dedupSessionCache = null;
                        updated = true;
                    } else if (dedupSessionCache) {
                        dedupSessionCache = null;
                    }
                    const meta = state.metaMap.get(name) || {};
                    meta.entryCount = fp.entryCount;
                    meta.totalChars = fp.totalChars;
                    state.metaMap.set(name, meta);
                } catch { /* ignore stale or missing book */ }
            }
            if (updated && modal.isConnected && !state.signal) {
                state.scoredResults = null;
                state.result = null;
                await scoreScan({ preserveScroll: true });
            }
        }, 50);
    }

    function openDedupBookPairPicker(books, { mode = 'compare', recommendedBook = '', onConfirm } = {}) {
    const list = [...new Set((Array.isArray(books) ? books : []).map((n) => String(n ?? '').trim()).filter(Boolean))];
    if (list.length < 2) return;
    const [defaultA, defaultB] = selectDefaultDedupPair(list, recommendedBook);
    const title = mode === 'stitch' ? '选择要缝合的两本世界书' : '选择要对比的两本世界书';
    const confirmLabel = mode === 'stitch' ? '开始缝合' : '开始对比';
    const optionHtml = (selected) => list.map((name) => {
        const suffix = recommendedBook && name === recommendedBook ? '（推荐保留）' : '';
        return `<option value="${esc(name)}"${name === selected ? ' selected' : ''}>${esc(name)}${suffix}</option>`;
    }).join('');
    const { overlay, modal } = createSubModal(title, `
        <div class="wbo-dedup-pair-picker">
            <label class="wbo-label">左侧世界书
                <select class="wbo-select" data-dedup-pick-left>${optionHtml(defaultA)}</select>
            </label>
            <label class="wbo-label">右侧世界书
                <select class="wbo-select" data-dedup-pick-right>${optionHtml(defaultB)}</select>
            </label>
            <p class="wbo-subtle-tip wbo-dedup-risk-warn" data-dedup-pick-error hidden>请选择两本不同的世界书。</p>
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" data-dedup-pick-cancel>取消</button>
                <button type="button" class="wbo-btn wbo-btn-primary" data-dedup-pick-confirm>${confirmLabel}</button>
            </div>
        </div>
    `, { small: true, autoHeight: true, stack: true, prompt: true });
    const leftSel = modal.querySelector('[data-dedup-pick-left]');
    const rightSel = modal.querySelector('[data-dedup-pick-right]');
    const errEl = modal.querySelector('[data-dedup-pick-error]');
    const syncError = () => {
        const same = Boolean(leftSel && rightSel && leftSel.value === rightSel.value);
        if (errEl) errEl.hidden = !same;
    };
    leftSel?.addEventListener('change', syncError);
    rightSel?.addEventListener('change', syncError);
    modal.querySelector('[data-dedup-pick-cancel]')?.addEventListener('click', () => closeSubModal({ overlay }));
    modal.querySelector('[data-dedup-pick-confirm]')?.addEventListener('click', () => {
        const bookA = leftSel?.value || '';
        const bookB = rightSel?.value || '';
        if (!bookA || !bookB || bookA === bookB) {
            if (errEl) errEl.hidden = false;
            return;
        }
        closeSubModal({ overlay });
        onConfirm?.(bookA, bookB);
    });
}

async function openPairCompareDiff(bookA, bookB) {
        if (state.compareRead || !bookA || !bookB) return;
        const read = new AbortController();
        state.compareRead = read;
        let pairs = null;
        let openEntryCompareDiffModal = null;
        try {
            const [resA, resB] = await Promise.all([
                fetchWorldbookEntriesForStitch(bookA, { signal: read.signal }),
                fetchWorldbookEntriesForStitch(bookB, { signal: read.signal }),
            ]);
            if (read.signal.aborted || !modal.isConnected) return;
            if (!resA.ok || !resB.ok) {
                showToast('error', resA.error || resB.error || '读取对比条目失败');
                return;
            }
            const skipEntry = await getDedupDatabaseSkipEntry();
            if (read.signal.aborted || !modal.isConnected) return;
            const aligned = alignWorldbookEntriesForStitch(
                filterDedupComparableEntries(resA.entries, skipEntry),
                filterDedupComparableEntries(resB.entries, skipEntry),
            );
            const rightByUid = new Map(aligned.rightItems.map((e) => [e.uid, e]));
            const matchedRight = new Set();
            pairs = [];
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
            // Evaluate both body and attribute differences and prioritize modified / unique entries first.
            pairs = sortPairsForCompare(pairs, 'worldbook', 'worldbook');
            ({ openEntryCompareDiffModal } = await import('./panel-stitch-diff.js'));
        } catch (error) {
            if (modal.isConnected && !read.signal.aborted) {
                showToast('error', '打开对比失败：' + error.message);
            }
            return;
        } finally {
            if (state.compareRead === read) state.compareRead = null;
        }
        if (read.signal.aborted || !modal.isConnected || !pairs || !openEntryCompareDiffModal) return;
        openEntryCompareDiffModal({
            pairs,
            initialIndex: 0,
            leftLabel: bookA,
            rightLabel: bookB,
            leftKind: 'worldbook',
            rightKind: 'worldbook',
            leftName: bookA,
            rightName: bookB,
            defaultFilter: 'modified',
            notifyWhenAllIdentical: true,
            stack: true,
            onSaved: ({ side }) => scheduleRefreshBookFingerprint(side === 'left' ? bookA : bookB),
            onCreated: ({ side }) => scheduleRefreshBookFingerprint(side === 'left' ? bookA : bookB),
        });
    }

    async function startScan() {
        if (state.scanning) {
            cancelScan();
            state.fingerprints = null;
            state.scanTargetSignature = '';
            render();
            return;
        }
        const names = allWorldNames();
        const metaMap = buildBookSafetyMetaMap(names);
        state.metaMap = metaMap;
        const targets = getScanTargetNames(state.skipBoundBooks, names, metaMap);
        if (targets.length < 2) {
            const snapshot=resolveLiveScanScope(state.scanScope,names);
            state.fingerprints=null; state.result=null; state.selectedDelete.clear(); state.scanTargetSignature='';
            dedupSessionCache=null; render();
            showToast('info', snapshot.valid ? '可扫描的世界书少于 2 本' : snapshot.reason);
            return;
        }

        dedupSessionCache = null;
        dedupPager.reset(); dedupRowPager.reset();
        state.reusedSession = false;

        // WHY: abort the in-flight response as well as preventing the next book from loading.
        const signal = new AbortController();
        state.signal = signal;
        state.scanning = true;
        state.fingerprints = null;
        state.scanTargetSignature = '';
        state.scoredResults = null;
        state.result = null;
        state.selectedDelete.clear();
        state.autoDeleteKeeps.clear();
        state.rejectedSuggestions.clear();
        state.expandedBindingBooks.clear();
        state.progress = { done: 0, total: targets.length, currentName: '' };
        render();

        const lowMem = isLowMemMobile();
        let lastProgressPaintAt = 0;
        let lastProgressPaintDone = 0;
        let scanRes = await scanWorldbookFingerprintsStream({
            worldNames: targets,
            concurrency: lowMem ? 2 : 4,
            signal: signal.signal,
            onProgress: ({ done, total, currentName }) => {
                if (state.signal !== signal || !modal.isConnected) return;
                state.progress = { done, total, currentName };
                const now = Date.now();
                if (done !== total && done - lastProgressPaintDone < 4 && now - lastProgressPaintAt < 80) return;
                lastProgressPaintDone = done;
                lastProgressPaintAt = now;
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
        state.signal = null;
        if (!modal.isConnected) return;

        if (scanRes.cancelled) {
            state.scanning = false;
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
        state.scanTargetSignature = JSON.stringify(targets);
        storeSessionCache(state.fingerprints, targets);
        // Drop the wrapper before scoring so no stale references to the full scan batch survive.
        scanRes = null;
        await scoreScan();
    }

    async function scoreScan({ preserveScroll = false, previousSimCount = null } = {}) {
        if (!state.fingerprints) return;
        // WHY: a threshold change or close must invalidate in-flight scoring before it can
        // replace the current threshold's result. The host reads are shared across thresholds.
        state.scoreAbort?.abort();
        const scoreAbort = new AbortController();
        state.scoreAbort = scoreAbort;
        state.scanning = true;
        render({ preserveScroll: true });
        const lowMem = isLowMemMobile();
        // iOS WebKit jetsam: score only the visible threshold on demand instead of keeping
        // four full result graphs (and pair arrays) alive for every book.
        const thresholds = lowMem ? [state.threshold] : SIMILARITY_THRESHOLDS;
        const scores = await scoreDuplicateWorldbooks(state.fingerprints, {
            thresholds,
            signal: scoreAbort.signal,
        });
        if (state.scoreAbort !== scoreAbort || !modal.isConnected) return;
        state.scoreAbort = null;
        state.scanning = false;
        state.scoredResults = scores;
        state.thresholdDirty = false;
        state.result = scores.get(state.threshold);

        if (previousSimCount !== null && state.result) {
            const nextSimCnt = state.result.similarPairs.length;
            state.similarDelta = {
                from: previousSimCount,
                to: nextSimCnt,
                changed: nextSimCnt !== previousSimCount,
            };
            if (state.deltaTimer) clearTimeout(state.deltaTimer);
            state.deltaTimer = setTimeout(() => {
                state.similarDelta = null;
                state.deltaTimer = null;
                if (!modal.isConnected) return;
                root.querySelectorAll('[data-dedup-delta-badge]').forEach((el) => el.remove());
                root.querySelector('[data-dedup-cat="similar"]')?.classList.remove('is-pulse-changed');
            }, 3200);
        }

        // Auto-select first non-empty tab on initial scan if exact tab has 0 hits
        const res = state.result;
        if (!preserveScroll && state.activeCategory === 'exact' && res.exactGroups.length === 0) {
            if (res.similarPairs.length > 0) state.activeCategory = 'similar';
            else if (res.nameVariantGroups.length > 0) state.activeCategory = 'variant';
        }
        render({ preserveScroll });
    }

    function formatBoundSummaryLabel(meta) {
        const parts = [];
        if (meta.charCount > 0) parts.push(`${meta.charCount} 角色`);
        if (meta.personaCount > 0) parts.push(`${meta.personaCount} 人设`);
        if (meta.isChatBound) parts.push('当前聊天');
        if (parts.length === 0) return '';
        return `已绑 ${parts.join(' · ')}`;
    }

    function buildBindingHoverTitle(meta) {
        const lines = [];
        if (meta.isGlobal) lines.push('全局（当前生效）');
        if (Array.isArray(meta.charBindings) && meta.charBindings.length > 0) {
            const list = meta.charBindings.slice(0, 6).map((c) => {
                const tag = formatCharBindingSourceLabel(c.source);
                return tag ? `${c.charName}（${tag}）` : c.charName;
            }).join('、');
            const extra = meta.charBindings.length > 6 ? ` 等 ${meta.charBindings.length} 张卡` : '';
            lines.push(`角色卡：${list}${extra}`);
        }
        if (Array.isArray(meta.personaBindings) && meta.personaBindings.length > 0) {
            lines.push(`人设：${meta.personaBindings.slice(0, 6).join('、')}`);
        }
        if (meta.isChatBound) lines.push('绑定到当前聊天');
        return lines.length > 0 ? `${lines.join('；')}（点击展开/收起明细）` : '';
    }

    function renderSafetyBadges(bookName, isRecommendedKeep = false, keepLabel = '推荐保留') {
        const meta = state.metaMap.get(bookName) || {};
        const badges = [];
        const hoverTitle = buildBindingHoverTitle(meta);
        const expanded = state.expandedBindingBooks.has(bookName);
        const chevHtml = `<span class="wbo-dedup-badge-chev" aria-hidden="true">${wboIcon('chevron-right', 11)}</span>`;
        if (meta.isGlobal) {
            badges.push(`<button type="button" class="wbo-stitch-badge is-warn is-clickable" data-dedup-bind-detail="${esc(bookName)}" aria-expanded="${expanded ? 'true' : 'false'}" title="${esc(hoverTitle || '点击查看绑定详情')}"><span>已全局</span>${chevHtml}</button>`);
        }
        const boundLabel = formatBoundSummaryLabel(meta);
        if (boundLabel) {
            badges.push(`<button type="button" class="wbo-stitch-badge is-warn is-clickable" data-dedup-bind-detail="${esc(bookName)}" aria-expanded="${expanded ? 'true' : 'false'}" title="${esc(hoverTitle)}"><span>${esc(boundLabel)}</span>${chevHtml}</button>`);
        }
        if (meta.isPinned) badges.push('<span class="wbo-stitch-badge is-neutral">已收藏</span>');
        if (isRecommendedKeep) {
            badges.push(`<span class="wbo-stitch-badge ${keepLabel === '较新版' ? 'is-neutral' : 'is-keep'}">${esc(keepLabel)}</span>`);
        }
        return badges.join('');
    }

    function renderBindingDetailHtml(bookName) {
        if (!state.expandedBindingBooks.has(bookName)) return '';
        const meta = state.metaMap.get(bookName) || {};
        const items = [];
        if (meta.isGlobal) {
            items.push('<li><strong>全局生效</strong>：已在全局启用</li>');
        }
        if (Array.isArray(meta.charBindings) && meta.charBindings.length > 0) {
            const conflictingAvatars = state.bindingAvatarConflictsByBook.get(bookName) || new Set();
            const formatCharEntry = (c) => {
                const parts = [esc(c.charName)];
                const avatar = String(c?.avatar ?? '').trim();
                if (avatar && conflictingAvatars.has(avatar)) {
                    parts.push(`<span class="wbo-dedup-bind-src">文件：${esc(avatarFileLabel(avatar))}</span>`);
                }
                if (c.importTime) parts.push(`<span class="wbo-dedup-bind-time">${esc(c.importTime)}</span>`);
                const tag = formatCharBindingSourceLabel(c.source);
                if (tag) parts.push(`<span class="wbo-dedup-bind-src">${esc(tag)}</span>`);
                if (c.orphan) parts.push('<span class="wbo-dedup-bind-src">已删角色残留</span>');
                return parts.join('<span class="wbo-dedup-bind-sep" aria-hidden="true"> · </span>');
            };
            if (meta.charBindings.length === 1) {
                items.push(`<li><strong>绑定角色</strong>：${formatCharEntry(meta.charBindings[0])}</li>`);
            } else {
                const charItemsHtml = meta.charBindings
                    .map((c) => `<span class="wbo-dedup-bind-char-item">${formatCharEntry(c)}</span>`)
                    .join('');
                items.push(`<li><strong>绑定角色（${meta.charBindings.length}）</strong>：<div class="wbo-dedup-bind-char-list">${charItemsHtml}</div></li>`);
            }
        }
        if (Array.isArray(meta.personaBindings) && meta.personaBindings.length > 0) {
            items.push(`<li><strong>绑定人设（${meta.personaBindings.length}）</strong>：${meta.personaBindings.map((p) => esc(p)).join('、')}</li>`);
        }
        if (meta.isChatBound) {
            items.push('<li><strong>绑定聊天</strong>：当前打开的聊天</li>');
        }
        if (items.length === 0) return '';
        return `<ul class="wbo-dedup-bind-detail" data-dedup-bind-box="${esc(bookName)}">${items.join('')}</ul>`;
    }

    function renderBookRowItemHtml(bookName, isRecommendedKeep = false, variantInfo = null) {
        const meta = state.metaMap.get(bookName) || {};
        const wordCount = variantInfo?.showWordCount && Number.isFinite(Number(meta.totalChars))
            ? ` · ${formatWordCount(meta.totalChars)}`
            : '';
        const countHtml = Number.isFinite(meta.entryCount)
            ? `<span class="wbo-dedup-count-tag">${meta.entryCount} 条${esc(wordCount)}</span>`
            : '';
        const badgesHtml = renderSafetyBadges(bookName, isRecommendedKeep, variantInfo?.keepLabel || '推荐保留');
        const variantSubParts = variantInfo?.showVariant
            ? [variantInfo.importDate, variantInfo.similarityText].filter(Boolean)
            : [];
        const variantSubHtml = variantSubParts.length > 0
            ? `<div class="wbo-dedup-variant-sub">${variantSubParts.map((part) => `<span>${esc(part)}</span>`).join('<span class="wbo-dedup-variant-sep" aria-hidden="true"> · </span>')}</div>`
            : '';
        return `
            <div class="wbo-dedup-book-item">
                <div class="wbo-dedup-book-row">
                    <label class="wbo-dedup-del-hit" title="勾选以加入待删除">
                        <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-del-check value="${esc(bookName)}" ${state.selectedDelete.has(bookName) ? 'checked' : ''}>
                    </label>
                    <div class="wbo-dedup-book-main">
                        <div class="wbo-dedup-book-top">
                            <span class="wbo-dedup-book-name" title="${esc(bookName)}">${middleNameHtml(bookName, esc)}</span>
                            ${countHtml}
                        </div>
                        ${variantSubHtml}
                        ${badgesHtml ? `<div class="wbo-dedup-book-badges">${badgesHtml}</div>` : ''}
                    </div>
                </div>
                ${renderBindingDetailHtml(bookName)}
            </div>
        `;
    }

    function getVariantPairSimilarity(group, bookA, bookB) {
        if (!group || !bookA || !bookB || bookA === bookB) return null;
        const pair = (group.pairSimilarities || []).find((item) =>
            (item.bookA === bookA && item.bookB === bookB)
            || (item.bookA === bookB && item.bookB === bookA));
        if (pair && Number.isFinite(pair.similarity)) return pair.similarity;
        const first = group.books?.[0];
        if (!first) return null;
        const pick = (name) => group.books.find((b) => b.worldName === name);
        if (bookB === first.worldName && Number.isFinite(pick(bookA)?.similarityToFirst)) {
            return pick(bookA).similarityToFirst;
        }
        if (bookA === first.worldName && Number.isFinite(pick(bookB)?.similarityToFirst)) {
            return pick(bookB).similarityToFirst;
        }
        return null;
    }

    let _suggestedCacheResult = null;
    let _suggestedCacheRejectedSize = -1;
    let _suggestedCacheMap = null;

    function getSuggestedSafeDeletes() {
        if (
            _suggestedCacheMap
            && _suggestedCacheResult === state.result
            && _suggestedCacheRejectedSize === state.rejectedSuggestions.size
        ) {
            return _suggestedCacheMap;
        }
        const suggested = new Map();
        for (const g of state.result?.exactGroups || []) {
            const keep = chooseRecommendedKeepBook(g.books, state.metaMap);
            for (const name of g.books) {
                if (name === keep || state.rejectedSuggestions.has(name)) continue;
                const m = state.metaMap.get(name) || {};
                // NEVER auto-check active global or character/persona/chat bound books
                if (m.isGlobal || m.boundCount > 0) continue;
                suggested.set(name, { keep, bookHash: g.bookHash });
            }
        }
        _suggestedCacheResult = state.result;
        _suggestedCacheRejectedSize = state.rejectedSuggestions.size;
        _suggestedCacheMap = suggested;
        return suggested;
    }

    function getCurrentDedupGroups() {
        const res = state.result;
        if (!res) return [];
        return [
            ...(res.exactGroups || []).map((group) => group.books || []),
            ...(res.similarPairs || []).map((pair) => presentSimilarPair(pair).books || []),
            ...(res.nameVariantGroups || []).map((group) => (group.books || []).map((book) => book.worldName)),
        ];
    }

    function buildDedupDeleteBindingWarning(targets) {
        const lines = [];
        for (const name of targets) {
            const meta = state.metaMap.get(name) || {};
            const bindings = (meta.charBindings || []).map((binding) => {
                const source = formatCharBindingSourceLabel(binding.source);
                return `${binding.charName}${source ? `（${source}）` : ''}`;
            });
            const references = [...bindings, ...(meta.personaBindings || []).map((persona) => `人设：${persona}`)];
            if (references.length > 0 || meta.isGlobal) {
                lines.push(`${name}（${[...(meta.isGlobal ? ['当前全局'] : []), ...references].join('、')}）`);
            }
        }
        if (lines.length === 0) return '';
        const visibleLines = lines.slice(0, 4);
        const overflowLabel = lines.length > 4 ? `；…等共 ${lines.length} 本已绑定角色卡` : '';
        return `<div class="wbo-refusal-box"><strong>待删书存在绑定：</strong>${esc(visibleLines.join('；'))}${overflowLabel}</div>`;
    }

    function refreshDedupAfterDelete(deletedBooks) {
        const deleted = new Set(deletedBooks || []);
        for (const name of deleted) {
            state.selectedDelete.delete(name);
            state.autoDeleteKeeps.delete(name);
            state.metaMap.delete(name);
            pendingRefreshBooks.delete(name);
        }
        for (const name of state.autoDeleteKeeps.keys()) {
            if (state.rejectedSuggestions.has(name)) state.selectedDelete.delete(name);
        }
        if (isLowMemMobile()) dedupSessionCache = null;
        if (dedupSessionCache) {
            let cachedTargets = [];
            try { cachedTargets = JSON.parse(dedupSessionCache.targetSignature) || []; } catch { /* discard malformed session data */ }
            const expectedTargets = cachedTargets.filter((name) => !deleted.has(name));
            const names = allWorldNames();
            const currentMeta = buildBookSafetyMetaMap(names);
            const currentTargets = getScanTargetNames(dedupSessionCache.skipBoundBooks, names, currentMeta);
            if (JSON.stringify(currentTargets) !== JSON.stringify(expectedTargets)) dedupSessionCache = null;
            else {
                dedupSessionCache.fingerprints = dedupSessionCache.fingerprints.filter((fp) => !deleted.has(fp.worldName));
                dedupSessionCache.targetSignature = JSON.stringify(currentTargets);
                dedupSessionCache.scannedAt = Date.now();
            }
        }
        if (Array.isArray(state.fingerprints)) {
            state.fingerprints = state.fingerprints.filter((fingerprint) => !deleted.has(fingerprint.worldName));
            const previousMeta = state.metaMap;
            const names = allWorldNames();
            const nextMeta = buildBookSafetyMetaMap(names);
            for (const [name, meta] of nextMeta) {
                const previous = previousMeta.get(name) || {};
                meta.entryCount = previous.entryCount;
                meta.totalChars = previous.totalChars;
            }
            state.metaMap = nextMeta;
            const stateTargets = getScanTargetNames(state.skipBoundBooks, names, nextMeta);
            let previousStateTargets = [];
            try { previousStateTargets = JSON.parse(state.scanTargetSignature) || []; } catch { /* no completed scan to reuse */ }
            const expectedStateTargets = previousStateTargets.filter((name) => !deleted.has(name));
            if (JSON.stringify(stateTargets) === JSON.stringify(expectedStateTargets)) {
                state.scanTargetSignature = JSON.stringify(stateTargets);
                storeSessionCache(state.fingerprints, stateTargets);
            } else if (dedupSessionCache) {
                dedupSessionCache = null;
            }
            state.scoredResults = null;
            state.result = null;
            if (state.fingerprints.length > 0) return scoreScan({ preserveScroll: true });
        }
        state.result = null;
        render({ preserveScroll: true });
        return Promise.resolve();
    }

    function openDedupDeleteConfirmation(targets, suggestions, rejected, recheck) {
        const targetSet = new Set(targets);
        const candidates = collectPrimaryCardCleanupCandidates(targets, state.metaMap);
        const groups = getCurrentDedupGroups();
        const displayInfo = buildDedupGroupDisplayInfo(groups, state.metaMap);
        const currentAvatars = currentChatAvatars();
        const candidatesWithWarnings = candidates.map((candidate) => ({
            ...candidate,
            warnings: getPrimaryCardCleanupWarnings(candidate, targets, groups, state.metaMap),
            rebindBooks: getPrimaryRebindTargets(candidate, targets, groups),
            avatarLabel: displayInfo.avatarConflictsByBook.size > 0
                && candidate.books.some((book) => displayInfo.avatarConflictsByBook.get(book)?.has(candidate.avatar))
                ? avatarFileLabel(candidate.avatar)
                : '',
            isCurrent: currentAvatars.has(candidate.avatar),
        }));
        const choices = createDedupConfirmationChoices(candidatesWithWarnings);
        const candidateByAvatar = new Map(candidatesWithWarnings.map(candidate => [candidate.avatar, candidate]));
        const targetsRenderer = createChunkedListRenderer({ firstBatch: 30, batchSize: 40 });
        const branchRenderer = createChunkedListRenderer({ firstBatch: 20, batchSize: 25 });
        const renderCandidate = (candidate) => `
            <label class="wbo-ai-pick-row${!candidate.isCurrent && choices.selectedCards.has(candidate.avatar) ? ' is-selected' : ''}${candidate.isCurrent ? ' is-disabled' : ''}" data-dedup-card-cleanup-row>
                <input type="checkbox" class="wbo-stitch-checkbox" data-dedup-card-cleanup value="${esc(candidate.avatar)}" ${candidate.isCurrent ? 'disabled' : choices.selectedCards.has(candidate.avatar) ? 'checked' : ''}>
                <span><strong>${esc(candidate.charName)}</strong>${candidate.avatarLabel ? ` <span class="wbo-dedup-bind-src">文件：${esc(candidate.avatarLabel)}</span>` : ''}${candidate.isCurrent ? ' <span class="wbo-dedup-bind-src">当前对话中，不能删除</span>' : ''}<br>
                    ${candidate.importTime ? `<span class="wbo-dedup-bind-time">${esc(candidate.importTime)}</span> · ` : ''}主绑定书：${esc(candidate.books.join('、'))}</span>
            </label>
        `;
        const renderRebind = (candidate) => `
            <label class="wbo-ai-pick-row wbo-dedup-rebind-row">
                <span class="wbo-dedup-rebind-info"><strong>${esc(candidate.charName)}</strong><small>当前主绑定：${esc(candidate.books.join('、'))}</small></span>
                ${candidate.rebindBooks.length > 0
                    ? `<span class="wbo-dedup-rebind-choice"><small>改绑为：</small><select class="wbo-select" data-dedup-rebind-target="${esc(candidate.avatar)}" aria-label="为 ${esc(candidate.charName)} 选择保留书">${candidate.rebindBooks.map((name) => `<option value="${esc(name)}"${choices.rebindTargets.get(candidate.avatar) === name ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select></span>`
                    : '<span class="wbo-dedup-rebind-empty"><small>同组没有保留书，选择改绑时将保留对应原书</small></span>'}
            </label>
        `;
        const hasRebindChoices = candidatesWithWarnings.some((candidate) => candidate.rebindBooks.length > 0);
        const cardOptionsHtml = candidatesWithWarnings.length > 0 ? `
            <div class="wbo-dedup-delete-plan" data-dedup-delete-plan role="radiogroup" aria-label="角色主绑定处理">
                <div class="wbo-fieldset-heading">角色主绑定处理（默认仅删除世界书）</div>
                <label class="wbo-ai-pick-row is-selected"><input type="radio" name="wbo-dedup-delete-plan" value="books" checked><span><strong>仅删除世界书</strong>：保留角色卡，不改动其世界书绑定</span></label>
                ${hasRebindChoices ? '<label class="wbo-ai-pick-row"><input type="radio" name="wbo-dedup-delete-plan" value="rebind"><span><strong>改绑到保留书后删除</strong>：把角色卡改绑到同组未勾选的保留书（支持用未绑定新书顶替），确认生效后再删旧书</span></label>' : ''}
                <label class="wbo-ai-pick-row"><input type="radio" name="wbo-dedup-delete-plan" value="cards"><span><strong>同时清理主绑定角色卡</strong>：一并删除绑定到这些旧书的角色卡（默认保留聊天记录）</span></label>
            </div>
            <div data-dedup-branch></div>
            <div class="wbo-refusal-box" data-dedup-card-cleanup-warning hidden>保留书未绑定角色 / 角色名不同，请确认不是唯一角色卡或不同分支卡。</div>
        ` : '';
        const listItemsHtml = targetsRenderer.chunkHtml(targets, (name) => `<li title="${esc(name)}">${esc(name)}</li>`);
        let deleting = false;
        let confirmOverlay = null;
        const createdConfirm = createSubModal(
            `确认删除 ${targets.length} 本世界书`,
            `
                <div class="wbo-del-confirm-body">
                    <div class="wbo-label">以下 ${targets.length} 本世界书文件将永久删除（无法撤销）：</div>
                    <div class="wbo-card wbo-del-list-card">
                        <ul class="wbo-cov-list wbo-del-book-list">${listItemsHtml}</ul>
                    </div>
                    ${buildDedupDeleteBindingWarning(targets)}
                    ${cardOptionsHtml}
                    <div class="wbo-ai-status wbo-del-status" data-dedup-delete-status></div>
                </div>
                <div class="wbo-modal-footer wbo-footer-pair">
                    <button type="button" class="wbo-btn" data-dedup-cancel-delete>取消</button>
                    <button type="button" class="wbo-btn wbo-btn-danger" data-dedup-confirm-delete>确认删除</button>
                </div>
            `,
            {
                stack: true,
                small: true,
                autoHeight: true,
                windowClass: 'wbo-dedup-delete-confirm-modal',
                parentOverlay: overlay,
                suspendParentOverlay: overlay,
                onCleanup: () => { targetsRenderer.cancel(); branchRenderer.cancel(); recheck.abort(); },
                closeProtection: {
                    isProtected: () => deleting,
                    requestClose: () => {
                        if (!deleting && confirmOverlay.isConnected) closeSubModal({ overlay: confirmOverlay });
                    },
                },
            },
        );
        const confirmModal = createdConfirm?.modal || null;
        confirmOverlay = createdConfirm?.overlay || null;
        if (!confirmModal) return;
        const cancelButton = confirmModal.querySelector('[data-dedup-cancel-delete]');
        cancelButton?.addEventListener('click', () => {
            if (!deleting && confirmOverlay.isConnected) closeSubModal({ overlay: confirmOverlay });
        });
        const getDeletePlan = () => confirmModal.querySelector('input[name="wbo-dedup-delete-plan"]:checked')?.value || 'books';
        const branch = confirmModal.querySelector('[data-dedup-branch]');
        const warningBox = confirmModal.querySelector('[data-dedup-card-cleanup-warning]');
        const confirmButton = confirmModal.querySelector('[data-dedup-confirm-delete]');
        let targetsReady = !targetsRenderer.pending;
        let branchReady = true;
        let renderedPlan = 'books';
        const paintConfirmReady = () => {
            if (confirmButton) confirmButton.disabled = deleting || !targetsReady || !branchReady;
        };
        const paintWarning = () => {
            if (!warningBox) return;
            warningBox.hidden = renderedPlan !== 'cards'
                || ![...choices.selectedCards].some(avatar => candidateByAvatar.get(avatar)?.warnings.length > 0);
        };
        const syncCleanupOptions = () => {
            const plan = getDeletePlan();
            if (deleting || !branch || plan === renderedPlan) return;
            branchRenderer.reset();
            renderedPlan = plan;
            branchReady = false;
            if (plan === 'cards') {
                branch.innerHTML = `
                    <div data-dedup-card-cleanup-options>
                        <div class="wbo-label">逐张核对将删除的角色卡；取消勾选可保留单张角色卡。</div>
                        <div class="wbo-cov-list" data-dedup-card-cleanup-list>${branchRenderer.chunkHtml(candidatesWithWarnings, renderCandidate)}</div>
                        <label class="wbo-ai-pick-row${choices.deleteChats ? ' is-selected' : ''}"><input type="checkbox" class="wbo-stitch-checkbox" id="wbo-dedup-delete-card-chats"><span>同时删除这些角色的聊天记录（默认保留）</span></label>
                    </div>`;
                const deleteChatsInput = branch.querySelector('#wbo-dedup-delete-card-chats');
                if (deleteChatsInput) {
                    deleteChatsInput.checked = choices.deleteChats;
                    deleteChatsInput.closest('.wbo-ai-pick-row')?.classList.toggle('is-selected', Boolean(choices.deleteChats));
                }
            } else if (plan === 'rebind') {
                branch.innerHTML = `<div class="wbo-cov-list wbo-dedup-rebind-list" data-dedup-rebind-options>${branchRenderer.chunkHtml(candidatesWithWarnings, renderRebind)}</div>`;
            } else branch.innerHTML = '';
            branchReady = !branchRenderer.pending;
            paintConfirmReady();
            paintWarning();
            branchRenderer.mount(branch, {
                isActive: () => confirmModal.isConnected && !recheck.signal.aborted && renderedPlan === plan,
                onComplete: () => { branchReady = true; paintConfirmReady(); },
            });
        };
        confirmModal.addEventListener('change', (event) => {
            if (deleting) return;
            const input = event.target;
            if (input?.getAttribute?.('name') === 'wbo-dedup-delete-plan') syncCleanupOptions();
            else if (input?.hasAttribute?.('data-dedup-card-cleanup')) {
                choices.setCard(input.value, input.checked);
                paintWarning();
            } else if (input?.hasAttribute?.('data-dedup-rebind-target')) {
                choices.setRebind(input.getAttribute('data-dedup-rebind-target'), String(input.value || '').trim());
            } else if (input?.id === 'wbo-dedup-delete-card-chats') choices.setDeleteChats(input.checked);
        });
        paintConfirmReady();
        targetsRenderer.mount(confirmModal.querySelector('.wbo-del-book-list'), {
            isActive: () => confirmModal.isConnected && !recheck.signal.aborted,
            onComplete: () => { targetsReady = true; paintConfirmReady(); },
        });

        confirmModal.querySelector('[data-dedup-confirm-delete]')?.addEventListener('click', async (event) => {
            if (!targetsReady || !branchReady || recheck.signal.aborted) return;
            if (deleting) return;
            deleting = true;
            const button = event.currentTarget;
            if (button instanceof HTMLButtonElement) button.disabled = true;
            if (cancelButton instanceof HTMLButtonElement) cancelButton.disabled = true;
            const status = confirmModal.querySelector('[data-dedup-delete-status]');
            const deletePlan = getDeletePlan();
            if (status && confirmModal.isConnected && !recheck.signal.aborted) status.textContent = deletePlan === 'rebind' ? '核对主绑定并改绑；全部验证成功后才删除原书...' : '正在删除世界书...';
            if (deletePlan === 'cards') {
                confirmModal.querySelectorAll('[data-dedup-card-cleanup]').forEach(input => choices.setCard(input.value, input.checked));
            } else if (deletePlan === 'rebind') {
                confirmModal.querySelectorAll('[data-dedup-rebind-target]').forEach(input => choices.setRebind(
                    input.getAttribute('data-dedup-rebind-target'), String(input.value || '').trim(),
                ));
            }
            const selectedCards = deletePlan === 'cards'
                ? [...choices.selectedCards].map(avatar => candidateByAvatar.get(avatar)).filter(Boolean)
                : [];
            const selectedRebindTargets = deletePlan === 'rebind' ? new Map(choices.rebindTargets) : new Map();
            const deleteChats = confirmModal.querySelector('#wbo-dedup-delete-card-chats')?.checked === true;
            // Freeze every choice before the first await. Confirmation grants permission
            // for this reviewed plan, so later UI changes cannot alter its effects.
            const frozenControls = [];
            confirmModal.querySelectorAll('input, select').forEach((input) => {
                if (!input.disabled) {
                    input.disabled = true;
                    frozenControls.push(input);
                }
            });
            const cleanupResult = { deleted: [], failed: [], rebound: [], partialRebound: [], rolledBack: [], rollbackFailed: [], refreshError: '' };
            try {
                let sharedBindingSnapshot = null;
                if (deletePlan === 'rebind' || deletePlan === 'cards') {
                    if (status && confirmModal.isConnected && !recheck.signal.aborted) status.textContent = '正在一次性初筛角色主绑定...';
                    sharedBindingSnapshot = await getPrimaryWorldbookBindingSnapshotForDedup({
                        onProgress: (done, total) => {
                            if (status && confirmModal.isConnected && !recheck.signal.aborted) status.textContent = `正在初筛角色主绑定 ${done}/${total}...`;
                        },
                    });
                }
                if (recheck.signal.aborted || !modal.isConnected) return;
                const deleteBooks = confirmAndDeleteWorldbooks || (await import('./panel-manager.js')).confirmAndDeleteWorldbooks;
                if (recheck.signal.aborted || !modal.isConnected) return;
                await deleteBooks(targets, {
                    stack: true,
                    skipConfirm: true,
                    suppressToast: true,
                    onProgress: ({ done, total, currentName }) => {
                        if (status && confirmModal.isConnected && !recheck.signal.aborted) {
                            status.textContent = currentName
                                ? `正在删除 ${done} / ${total} · ${currentName}`
                                : `正在删除 ${done} / ${total}`;
                        }
                    },
                    beforeDelete: async (name) => {
                        const bookRebound = [];
                        const bookPartialRebound = [];
                        try {
                            if (recheck.signal.aborted || !modal.isConnected) throw new Error('去重确认窗口已关闭');
                            if (suggestions.has(name)) {
                                const suggestion = suggestions.get(name);
                                if (!modal.isConnected) throw new Error('去重窗口已关闭');
                                if (targetSet.has(suggestion.keep)) throw new Error('推荐保留的世界书也在待删除列表中');
                                state.deleteRecheck = recheck;
                                const skipEntry = await getDedupDatabaseSkipEntry();
                                await verifySuggestedDuplicateDelete(name, suggestion, {
                                    load: fetchWorldInfoUncached,
                                    signal: recheck.signal,
                                    skipEntry,
                                    isProtected: () => {
                                        const meta = buildBookSafetyMetaMap([name]).get(name);
                                        return meta.isGlobal || meta.boundCount > 0;
                                    },
                                });
                            }
                            if (deletePlan === 'rebind' || deletePlan === 'cards') {
                                if (recheck.signal.aborted) throw new Error('去重确认窗口已关闭');
                                const planned = candidatesWithWarnings.filter((candidate) => candidate.books.includes(name));
                                const expectedSourceBindings = new Map(planned.map((candidate) => [candidate.avatar, name]));
                                const bindingSnapshot = await getPrimaryWorldbookBindingAvatarsForDedup(name, {
                                    onProgress: (done, total) => {
                                        if (status && confirmModal.isConnected && !recheck.signal.aborted) status.textContent = `正在核对受影响角色绑定 ${done}/${total}...`;
                                    },
                                    expectedBindings: expectedSourceBindings,
                                    snapshot: sharedBindingSnapshot,
                                });
                                if (!bindingSnapshot?.ok) throw new Error(bindingSnapshot?.error || '无法复核角色主绑定，已阻止删除');
                                if (!samePrimaryBindingSet(planned.map((candidate) => candidate.avatar), bindingSnapshot.avatars)) {
                                    throw new Error('受影响角色的主绑定集合已变化，已阻止删除原世界书，请重新扫描');
                                }
                                const rebindTargets = [];
                                const expectedRebindings = new Map();
                                if (deletePlan === 'rebind') {
                                    for (const candidate of planned) {
                                        if (recheck.signal.aborted) throw new Error('去重确认窗口已关闭');
                                        const targetName = selectedRebindTargets.get(candidate.avatar) || '';
                                        if (!targetName || targetSet.has(targetName) || !candidate.rebindBooks.includes(targetName)) {
                                            throw new Error(`${candidate.charName}：没有有效的同组保留书，已阻止删除原世界书`);
                                        }
                                        rebindTargets.push(targetName);
                                        expectedRebindings.set(candidate.avatar, targetName);
                                        if (status && confirmModal.isConnected && !recheck.signal.aborted) status.textContent = `正在改绑 ${candidate.charName} 到「${targetName}」...`;
                                        const moved = await rebindPrimaryWorldbookForDedup(candidate.avatar, targetName, name, getSettings());
                                        if (!moved?.ok) {
                                            if (moved?.changed) bookPartialRebound.push({ candidate, targetName: moved.name || targetName });
                                            throw new Error(`${candidate.charName}：${moved?.error || '改绑失败'}，已阻止删除原世界书`);
                                        }
                                        bookRebound.push({ candidate, targetName });
                                    }
                                }
                                const finalExpectedBindings = deletePlan === 'rebind'
                                    ? expectedRebindings
                                    : expectedSourceBindings;
                                const finalCheckAvatars = new Set([
                                    ...finalExpectedBindings.keys(),
                                    ...getPrimaryWorldbookBindingChangeCandidatesForDedup(sharedBindingSnapshot, name),
                                ]);
                                const finalBindings = finalCheckAvatars.size > 0
                                    ? await getPrimaryWorldbookBindingAvatarsForDedup(name, {
                                        onProgress: (done, total) => {
                                            if (status && confirmModal.isConnected && !recheck.signal.aborted) status.textContent = `删除前最后核对受影响角色 ${done}/${total}...`;
                                        },
                                        expectedBindings: finalExpectedBindings,
                                        avatars: [...finalCheckAvatars],
                                    })
                                    : { ok: true, avatars: [], bindingMismatches: [] };
                                const expectedFinalSet = deletePlan === 'rebind' ? [] : planned.map((candidate) => candidate.avatar);
                                if (!finalBindings?.ok) {
                                    throw new Error(finalBindings?.error || '角色主绑定在删除前发生变化，已阻止删除原世界书');
                                }
                                const changedRebindings = finalBindings.bindingMismatches || [];
                                if (changedRebindings.length > 0) {
                                    for (const mismatch of changedRebindings) {
                                        const movedIndex = bookRebound.findIndex((item) => item.candidate.avatar === mismatch.avatar);
                                        if (movedIndex < 0) continue;
                                        bookRebound[movedIndex] = {
                                            ...bookRebound[movedIndex],
                                            actual: mismatch.actual,
                                            missing: mismatch.missing,
                                            unread: mismatch.unread,
                                        };
                                    }
                                    const changedRebinding = changedRebindings[0];
                                    const candidate = planned.find((item) => item.avatar === changedRebinding.avatar);
                                    const reason = changedRebinding.missing
                                        ? '角色卡已消失'
                                        : changedRebinding.unread
                                            ? '无法重新读取角色卡'
                                            : `主绑定已变为「${changedRebinding.actual || '空'}」`;
                                    throw new Error(`${candidate?.charName || changedRebinding.avatar}：${reason}，已阻止删除原世界书`);
                                }
                                if (!samePrimaryBindingSet(expectedFinalSet, finalBindings.avatars)) {
                                    throw new Error('角色主绑定在删除前发生变化，已阻止删除原世界书');
                                }
                                const directoryNames = await fetchWorldbookDirectoryNames();
                                if (!Array.isArray(directoryNames)) {
                                    throw new Error('无法重新核对世界书目录，已阻止删除原世界书');
                                }
                                if (!hasUniqueExactWorldbookName(directoryNames, name)) {
                                    throw new Error(`原世界书「${name}」标识已变化或存在重名歧义，已阻止删除`);
                                }
                                const invalidTarget = rebindTargets.find((targetName) => !hasUniqueExactWorldbookName(directoryNames, targetName));
                                if (invalidTarget) throw new Error(`保留目标世界书「${invalidTarget}」标识已变化或存在重名歧义，已阻止删除原世界书`);
                                if (recheck.signal.aborted) throw new Error('去重确认窗口已关闭');
                                settleDedupBookRebindings(cleanupResult, bookRebound, { verified: true });
                            }
                            if (recheck.signal.aborted) throw new Error('去重确认窗口已关闭');
                        } catch (error) {
                            let detailMessage = error?.message || '已阻止删除原世界书';
                            if (bookRebound.length > 0 || bookPartialRebound.length > 0) {
                                const rollbackResult = await rollbackDedupBookRebindings(
                                    [...bookRebound, ...bookPartialRebound],
                                    name,
                                    {
                                        rebindFn: rebindPrimaryWorldbookForDedup,
                                        settings: getSettings(),
                                        onProgress: (done, total, item) => {
                                            if (status && confirmModal.isConnected && !recheck.signal.aborted) status.textContent = `正在回滚角色绑定 ${done}/${total}（${item?.candidate?.charName || ''}）...`;
                                        },
                                    },
                                );
                                cleanupResult.rolledBack.push(...rollbackResult.rolledBack);
                                cleanupResult.rollbackFailed.push(...rollbackResult.rollbackFailed);
                                settleDedupBookRebindings(cleanupResult, bookRebound, {
                                    partialRebound: bookPartialRebound,
                                    rolledBack: rollbackResult.rolledBack,
                                });
                                const rollbackNote = formatDedupRollbackSummary(rollbackResult, name);
                                if (rollbackNote) detailMessage = `${detailMessage}（${rollbackNote}）`;
                            }
                            rejected.set(name, detailMessage);
                            throw new Error(detailMessage);
                        }
                    },
                    afterDelete: async (bookResult) => {
                        const deletedBooks = new Set(bookResult.deleted || []);
                        for (const candidate of selectedCards) {
                            if (recheck.signal.aborted) break;
                            const linkedDeletedBook = candidate.books.find((book) => deletedBooks.has(book));
                            if (!linkedDeletedBook) continue;
                            try {
                                const live = await inspectCharacterWorldbookBinding(candidate.avatar);
                                if (!live) throw new Error('无法重新核对角色卡');
                                if (!candidate.books.includes(live.primary) || !deletedBooks.has(live.primary)) {
                                    throw new Error('角色卡主绑定已变化，已跳过删除');
                                }
                                await deleteCharacterCard(candidate.avatar, {
                                    deleteChats,
                                });
                                cleanupResult.deleted.push(candidate);
                                const settings = getSettings();
                                if (settings?.cachedCharBindings) delete settings.cachedCharBindings[candidate.avatar];
                            } catch (error) {
                                cleanupResult.failed.push({ candidate, error: String(error?.message || error) });
                            }
                        }
                        if (cleanupResult.deleted.length > 0) {
                            try {
                                await refreshCharacterList();
                            } catch (error) {
                                cleanupResult.refreshError = String(error?.message || error);
                            }
                            try { saveSettings(); } catch (error) {
                                cleanupResult.refreshError ||= String(error?.message || error);
                            }
                        }
                    },
                    onComplete: async (bookResult) => {
                        if (state.deleteRecheck === recheck) state.deleteRecheck = null;
                        if (confirmOverlay.isConnected) closeSubModal({ overlay: confirmOverlay, force: true });
                        if (rejected.size > 0) {
                            for (const name of rejected.keys()) state.rejectedSuggestions.add(name);
                        }
                        if (modal.isConnected) await refreshDedupAfterDelete(bookResult.deleted || []);
                        if ((cleanupResult.rebound.length > 0 || cleanupResult.partialRebound.length > 0) && cleanupResult.deleted.length === 0) {
                            try { await refreshCharacterList(); } catch (error) {
                                cleanupResult.refreshError ||= String(error?.message || error);
                            }
                        }
                        const failures = (bookResult.failed || []).length + cleanupResult.failed.length + cleanupResult.partialRebound.length + cleanupResult.rollbackFailed.length + (cleanupResult.refreshError ? 1 : 0);
                        const cardFailureText = cleanupResult.failed.slice(0, 2)
                            .map(({ candidate, error }) => `${candidate.charName}：${error}`).join('；');
                        const bookFailureText = (bookResult.failed || []).slice(0, 2)
                            .map(({ name, error }) => `${name}：${error}`).join('；');
                        const rollbackFailureText = cleanupResult.rollbackFailed.slice(0, 2)
                            .map((item) => `${item?.candidate?.charName || item?.candidate?.avatar || '未知角色'}：${item?.error || '回滚失败'}`).join('；');
                        const message = `已删除 ${bookResult.deleted?.length || 0} 本世界书、改绑成功 ${cleanupResult.rebound.length} 张角色卡${cleanupResult.partialRebound.length ? `、改绑状态未确认 ${cleanupResult.partialRebound.length} 张` : ''}${cleanupResult.rolledBack.length ? `、已自动回滚 ${cleanupResult.rolledBack.length} 张角色卡` : ''}、清理 ${cleanupResult.deleted.length} 张角色卡`
                            + `${bookResult.failed?.length ? `；世界书失败 ${bookResult.failed.length} 本${bookFailureText ? `（${bookFailureText}）` : ''}` : ''}`
                            + `${cleanupResult.failed.length ? `；角色卡失败 ${cleanupResult.failed.length} 张${cardFailureText ? `（${cardFailureText}）` : ''}` : ''}`
                            + `${cleanupResult.rollbackFailed.length ? `；回滚失败 ${cleanupResult.rollbackFailed.length} 张${rollbackFailureText ? `（${rollbackFailureText}）` : ''}` : ''}`
                            + `${cleanupResult.refreshError ? `；刷新角色列表失败：${cleanupResult.refreshError}` : ''}`;
                        showToast(failures > 0 ? 'warning' : 'success', message);
                    },
                });
            } catch (error) {
                if (status && confirmModal.isConnected) status.textContent = error?.message || '删除失败';
                showToast('error', error?.message || '删除世界书失败');
                if (confirmModal.isConnected) {
                    deleting = false;
                    if (button instanceof HTMLButtonElement) button.disabled = false;
                    if (cancelButton instanceof HTMLButtonElement) cancelButton.disabled = false;
                    frozenControls.forEach((input) => { input.disabled = false; });
                }
            }
        });
    }

    function shouldUseNewerVariantBadge(group, keep) {
        const books = Array.isArray(group?.books) ? group.books : [];
        if (books.length < 2) return false;
        // Only independently bound character-card books are revision candidates. An unbound
        // copy (or a global/persona-only book) keeps the normal safety wording.
        const allBoundToCharacters = books.every((book) => {
            const meta = state.metaMap.get(book.worldName) || {};
            return Number(meta.charCount || 0) > 0;
        });
        if (!allBoundToCharacters) return false;
        if (keep) {
            const keepMs = Number(state.metaMap.get(keep)?.latestImportMs);
            const others = books.filter((book) => book.worldName !== keep);
            const maxOtherMs = Math.max(...others.map((book) => Number(state.metaMap.get(book.worldName)?.latestImportMs) || 0));
            if (!Number.isFinite(keepMs) || keepMs <= 0 || keepMs <= maxOtherMs) return false;
        }
        const similarities = Array.isArray(group.pairSimilarities) ? group.pairSimilarities : [];
        if (similarities.length === 0) return false;
        const maxSimilarity = Number.isFinite(group.similarityMax)
            ? group.similarityMax
            : Math.max(...similarities.map((pair) => Number(pair.similarity) || 0));
        return maxSimilarity < 85;
    }

    function pageDedupRows(key, books, renderRow) {
        return dedupRowPager.slice(key, books).map(renderRow).join('') + dedupRowPager.render(key);
    }

    function renderActiveCategoryBody() {
        const res = state.result;
        const dedupGroups = getCurrentDedupGroups();
        const displayInfo = buildDedupGroupDisplayInfo(dedupGroups, state.metaMap);
        state.bindingAvatarConflictsByBook = displayInfo.avatarConflictsByBook;
        if (!res && !state.scanning) {
            return renderDedupIntro();

        }
        if (!res) {
            return '<div class="wbo-empty-state">正在扫描世界书...</div>';
        }

        if (state.activeCategory === 'exact') {
            if (res.exactGroups.length === 0) {
                return `<div class="wbo-empty-state">已扫描 ${res.scannedCount} 本，未发现完全一致的世界书。</div>`;
            }
            const suggestedNames = [...getSuggestedSafeDeletes().keys()];
            const allSuggestedSelected = suggestedNames.length > 0 && suggestedNames.every((n) => state.selectedDelete.has(n));
            return `
                <div class="wbo-dedup-sec-bar">
                    <span>共 ${res.exactGroups.length} 组完全相同（自动保护已全局/已绑角色书）</span>
                    <button type="button" class="wbo-stitch-chip-btn${allSuggestedSelected ? ' is-active' : ''}" data-dedup-auto-select aria-pressed="${allSuggestedSelected ? 'true' : 'false'}">${allSuggestedSelected ? '取消全选' : '勾选建议删除项'}</button>
                </div>
                <div class="wbo-dedup-cards">
                    ${dedupPager.slice('dedup-exact', res.exactGroups).map((g) => {
                        const keep = chooseRecommendedKeepBook(g.books, state.metaMap);
                        const groupBooks = keep ? [keep, ...g.books.filter((n) => n !== keep)] : [...g.books];
                        return `
                    <div class="wbo-dedup-card" data-dedup-card="exact:${esc(g.books.join('|'))}">
                                <div class="wbo-dedup-card-head">
                                    <span class="wbo-dedup-card-title"><strong>${g.books.length} 本完全相同</strong> · ${g.entryCount} 条</span>
                                    <div class="wbo-dedup-card-btns">
                                        ${groupBooks.length >= 2 ? `<button type="button" class="wbo-stitch-chip-btn" data-dedup-compare="${esc(JSON.stringify(groupBooks))}">${wboIcon('columns-2', 12)}<span>对比</span></button>` : ''}
                                        ${groupBooks.length >= 2 ? `<button type="button" class="wbo-stitch-chip-btn" data-dedup-stitch="${esc(JSON.stringify(groupBooks))}">${wboIcon('code-compare', 12)}<span>缝合</span></button>` : ''}
                                    </div>
                                </div>
                                <div class="wbo-dedup-book-list">
                                    ${pageDedupRows('exact-rows:' + (g.bookHash || JSON.stringify(g.books)), g.books, name => renderBookRowItemHtml(name, name === keep))}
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
            return `
                <div class="wbo-dedup-cards">
                    ${dedupPager.slice('dedup-similar', res.similarPairs, String(state.threshold)).map((p) => {
                        const { books, relationLabel } = presentSimilarPair(p);
                        const sharedEntries = p.matchedEntryCount ?? p.sharedCount;
                        return `
                    <div class="wbo-dedup-card" data-dedup-card="similar:${esc(books.join('|'))}">
                                <div class="wbo-dedup-card-head">
                                    <span class="wbo-dedup-card-title" title="${esc(relationLabel)} · 共同 ${sharedEntries} 条"><strong>${esc(relationLabel)}</strong> · 共同 ${sharedEntries} 条</span>
                                    <div class="wbo-dedup-card-btns">
                                        <button type="button" class="wbo-stitch-chip-btn" data-dedup-compare="${esc(JSON.stringify(books))}">${wboIcon('columns-2', 12)}<span>对比</span></button>
                                        <button type="button" class="wbo-stitch-chip-btn" data-dedup-stitch="${esc(JSON.stringify(books))}">${wboIcon('code-compare', 12)}<span>缝合</span></button>
                                    </div>
                                </div>
                                ${p.kind === 'similar' && Math.round(p.jaccard * 100) === 100 ? '<div class="wbo-dedup-card-subnote">正文一致，但条目开关、参数、顺序或内嵌元数据有差异（可点「对比」查看）</div>' : ''}
                                <div class="wbo-dedup-book-list">
                                    ${books.map((name) => renderBookRowItemHtml(name, false)).join('')}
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
                ${dedupPager.slice('dedup-variant', res.nameVariantGroups).map((g) => {
                    const names = g.books.map((b) => b.worldName);
    const keep = chooseRecommendedKeepBook(names, state.metaMap, { preferLatest: true });
                    const groupBooks = keep ? [keep, ...names.filter((n) => n !== keep)] : [...names];
    const keepLabel = shouldUseNewerVariantBadge(g, keep) ? '较新版' : '推荐保留';
                    return `
                    <div class="wbo-dedup-card" data-dedup-card="variant:${esc(g.baseName)}">
                            <div class="wbo-dedup-card-head">
                                <span class="wbo-dedup-card-title is-variant" title="基准名：${esc(g.baseName)}（${g.books.length} 本）"><span class="wbo-dedup-card-title-prefix">基准名：</span><strong class="wbo-dedup-card-title-main">${esc(g.baseName)}</strong><span class="wbo-dedup-card-title-suffix">（${g.books.length} 本）</span></span>
                                <div class="wbo-dedup-card-btns">
                                    ${groupBooks.length >= 2 ? `<button type="button" class="wbo-stitch-chip-btn" data-dedup-compare="${esc(JSON.stringify(groupBooks))}">${wboIcon('columns-2', 12)}<span>对比</span></button>` : ''}
                                    ${groupBooks.length >= 2 ? `<button type="button" class="wbo-stitch-chip-btn" data-dedup-stitch="${esc(JSON.stringify(groupBooks))}">${wboIcon('code-compare', 12)}<span>缝合</span></button>` : ''}
                                </div>
                            </div>
                            <div class="wbo-dedup-book-list">
                                ${pageDedupRows('variant-rows:' + g.baseName, g.books, (b) => {
                                    const isKeep = b.worldName === keep;
                                    const similarity = isKeep ? null : getVariantPairSimilarity(g, keep, b.worldName);
                    const similarityText = formatVariantSimilarityText(keepLabel, similarity);
                    const importDate = displayInfo.importDatesByBook.get(b.worldName)
                        || getLatestBindingImportDate(state.metaMap.get(b.worldName) || {});
                                    return renderBookRowItemHtml(b.worldName, isKeep, {
                                        showWordCount: true,
                                        showVariant: true,
                                        similarityText,
                                        importDate,
                                        keepLabel,
                                    });
                                })}
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    function captureDedupCardAnchor(container) {
        if (!container) return null;
        const box = container.getBoundingClientRect();
        let anchor = null;
        for (const card of container.querySelectorAll('.wbo-dedup-card[data-dedup-card]')) {
            const rect = card.getBoundingClientRect();
            if (!(rect.height > 0) || rect.bottom <= box.top + 0.5 || rect.top >= box.bottom - 0.5) continue;
            if (!anchor || rect.top < anchor.top) {
                anchor = {
                    top: rect.top,
                    key: card.getAttribute('data-dedup-card'),
                    offset: rect.top - box.top,
                };
            }
        }
        return anchor ? { key: anchor.key, offset: anchor.offset } : null;
    }

    function restoreDedupCardAnchor(container, savedAnchor, fallbackTop) {
        if (!container) return;
        if (savedAnchor?.key) {
            const card = [...container.querySelectorAll('.wbo-dedup-card[data-dedup-card]')]
                .find((el) => el.getAttribute('data-dedup-card') === savedAnchor.key);
            if (card && card.getClientRects().length > 0) {
                const box = container.getBoundingClientRect();
                const currentOffset = card.getBoundingClientRect().top - box.top;
                const maxScroll = Math.max(0, (container.scrollHeight || 0) - (container.clientHeight || 0));
                container.scrollTop = Math.max(0, Math.min(maxScroll, container.scrollTop + currentOffset - Number(savedAnchor.offset || 0)));
                return;
            }
        }
        const maxScroll = Math.max(0, (container.scrollHeight || 0) - (container.clientHeight || 0));
        container.scrollTop = Math.max(0, Math.min(maxScroll, Number(fallbackTop) || 0));
    }

    function render({ preserveScroll = false, paginationOnly = false } = {}) {
        dedupCheckDomSync.cancel();
        const bodyEl = root.querySelector('.wbo-dedup-body');
        const savedScroll = preserveScroll && bodyEl ? bodyEl.scrollTop : 0;
        const savedAnchor = preserveScroll && bodyEl ? captureDedupCardAnchor(bodyEl) : null;

        const res = state.result;
        const pct = state.progress.total > 0
            ? Math.round((state.progress.done / state.progress.total) * 100)
            : 0;

        const selectedArr = [...state.selectedDelete];
        const riskyCount = selectedArr.filter((name) => {
            const m = state.metaMap.get(name) || {};
            return m.isGlobal || m.boundCount > 0;
        }).length;

        if (!paginationOnly || !bodyEl) {
            root.innerHTML = `${renderDedupToolbar(state, SIMILARITY_THRESHOLDS)}<div data-dedup-scope-picker></div>`;
            paginationOnly = false;
        }
        const dynamic = document.createElement('template');
        dynamic.innerHTML = `
            ${state.reusedSession ? '<div class="wbo-dedup-session-note" data-dedup-session-reuse>已复用上次扫描结果 · 可随时重新扫描</div>' : ''}
            ${state.scanning ? `
                <div class="wbo-dedup-progress-wrap is-active">
                    <div class="wbo-dedup-progress-track"><div class="wbo-dedup-progress-fill" data-dedup-progress-fill style="width:${pct}%"></div></div>
                    <div class="wbo-dedup-progress-text" data-dedup-progress-text>${state.scoreAbort ? '正在计算相似度…' : `已扫描 ${state.progress.done} / ${state.progress.total} 本 · ${esc(state.progress.currentName)}`}</div>
                </div>
            ` : ''}
            <div class="wbo-dedup-body${!res && !state.scanning ? ' is-unscanned' : ''}">${renderActiveCategoryBody()}</div>
            ${res && (state.activeCategory === 'exact' ? res.exactGroups.length : state.activeCategory === 'similar' ? res.similarPairs.length : res.nameVariantGroups.length) ? dedupPager.render('dedup-' + state.activeCategory) : ''}
            <div class="wbo-dedup-footer-slot"${!res || selectedArr.length === 0 ? ' hidden' : ''}>
            <div class="wbo-dedup-footer"${selectedArr.length === 0 ? ' hidden' : ''} aria-hidden="${selectedArr.length === 0}">
                <span class="wbo-dedup-risk-warn" data-dedup-risk-count${riskyCount ? '' : ' hidden'}>${riskyCount > 0 ? `含 ${riskyCount} 本已全局 / 已绑角色书` : ''}</span>
                <div class="wbo-dedup-footer-actions">
                    <button type="button" class="wbo-stitch-chip-btn" data-dedup-clear-del${selectedArr.length ? '' : ' disabled'}>取消选中</button>
                    <button type="button" class="wbo-stitch-chip-btn is-danger" data-dedup-exec-del${selectedArr.length ? '' : ' disabled'}>删除选中 (<strong data-dedup-selected-count>${selectedArr.length}</strong>)</button>
                </div>
            </div>
            </div>
        `;
        const scopeHost = root.querySelector('[data-dedup-scope-picker]');
        while (scopeHost.nextSibling) scopeHost.nextSibling.remove();
        root.append(dynamic.content);
        if (preserveScroll) {
            const nextBody = root.querySelector('.wbo-dedup-body');
            restoreDedupCardAnchor(nextBody, savedAnchor, savedScroll);
        }

        // Bind events
        if (!paginationOnly) root.querySelectorAll('[data-dedup-cat]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const next = btn.getAttribute('data-dedup-cat');
                if (!next || next === state.activeCategory) return;
                state.activeCategory = next;
                updateSessionCachePreferences();
                render();
            });
        });

        root.querySelectorAll('[data-dedup-bind-detail]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const name = btn.getAttribute('data-dedup-bind-detail');
                if (!name) return;
                const item = btn.closest('.wbo-dedup-book-item');
                const existing = item?.querySelector(`[data-dedup-bind-box="${CSS.escape(name)}"]`);
                const expanded = !state.expandedBindingBooks.has(name);
                if (expanded) state.expandedBindingBooks.add(name);
                else state.expandedBindingBooks.delete(name);
                btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
                if (!(item instanceof HTMLElement)) return;
                if (!expanded) {
                    existing?.remove();
                    return;
                }
                if (existing) return;
                const detail = document.createElement('div');
                detail.innerHTML = renderBindingDetailHtml(name);
                const box = detail.querySelector('[data-dedup-bind-box]');
                if (box) item.appendChild(box);
            });
        });

        if (!paginationOnly) syncSegmentedTracks(root);

        if (!paginationOnly) root.querySelectorAll('[data-dedup-threshold-val]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const val = Number(btn.getAttribute('data-dedup-threshold-val'));
                if (!Number.isFinite(val) || Math.abs(val - state.threshold) < 0.001) return;
                const prevSimCnt = state.result ? state.result.similarPairs.length : null;
                state.threshold = val;
                updateSessionCachePreferences();
                const lowMem = isLowMemMobile();
                const paintActiveThreshold = () => {
                    root.querySelectorAll('[data-dedup-threshold-val]').forEach((pill) => {
                        const pv = Number(pill.getAttribute('data-dedup-threshold-val'));
                        const active = Number.isFinite(pv) && Math.abs(pv - state.threshold) < 0.001;
                        pill.classList.toggle('is-active', active);
                        pill.setAttribute('aria-pressed', active ? 'true' : 'false');
                    });
                };
                if (state.scoreAbort && !lowMem) {
                    // WHY: All thresholds are scored in one pass; update active button state in place without restarting.
                    paintActiveThreshold();
                    return;
                }
                const cached = !lowMem ? state.scoredResults?.get(val) : null;
                if (cached) {
                    state.result = cached;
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
                            if (!modal.isConnected) return;
                            root.querySelectorAll('[data-dedup-delta-badge]').forEach((el) => el.remove());
                            root.querySelector('[data-dedup-cat="similar"]')?.classList.remove('is-pulse-changed');
                        }, 3200);
                    }
                } else if (lowMem) {
                    // On-demand threshold scoring: drop the previous graph before recomputing.
                    state.scoredResults = null;
                    state.result = null;
                    state.thresholdDirty = true;
                    paintActiveThreshold();
                    void scoreScan({ preserveScroll: true, previousSimCount: prevSimCnt });
                    return;
                } else {
                    state.thresholdDirty = true;
                    paintActiveThreshold();
                    void scoreScan({ preserveScroll: true, previousSimCount: prevSimCnt });
                    return;
                }
                render({ preserveScroll: true });
            });
        });
        if (!paginationOnly) mountScanScopePicker(root.querySelector('[data-dedup-scope-picker]'),{
            key:'dedup',scope:state.scanScope,classification:state.scopeClassification,disabled:state.scanning,onChange:next=>{
                state.scanScope=next; cancelScan(); state.result=null; state.fingerprints=null; state.scoredResults=null;
                state.selectedDelete.clear(); state.scanTargetSignature=''; dedupSessionCache=null; render();
            },
        });
        if (!paginationOnly) root.querySelector('[data-dedup-skip-bound]')?.addEventListener('change', (e) => {
            const next = Boolean(e.target.checked);
            if (next === state.skipBoundBooks) return;
            state.skipBoundBooks = next;
            if (state.fingerprints) void startScan();
        });
        if (!paginationOnly) root.querySelector('[data-dedup-start]')?.addEventListener('click', startScan);

        const suggested = getSuggestedSafeDeletes();
        const boxes = [...root.querySelectorAll('[data-dedup-del-check]')];
        const selection = createDedupSelectionIndex(state.selectedDelete, suggested, state.metaMap, boxes);
        const autoSelectBtn = root.querySelector('[data-dedup-auto-select]');
        const footer = root.querySelector('.wbo-dedup-footer');
        const count = footer?.querySelector('[data-dedup-selected-count]');
        const risk = footer?.querySelector('[data-dedup-risk-count]');
        const clearBtn = footer?.querySelector('[data-dedup-clear-del]');
        const delBtn = footer?.querySelector('[data-dedup-exec-del]');
        const paintSelection = () => {
            if (autoSelectBtn) {
                const active = selection.allSuggestedSelected;
                autoSelectBtn.classList.toggle('is-active', active);
                autoSelectBtn.setAttribute('aria-pressed', String(active));
                autoSelectBtn.textContent = active ? '取消全选' : '勾选建议删除项';
            }
            if (footer) {
                const selectedCount = state.selectedDelete.size;
                footer.hidden = selectedCount === 0;
                const slot = footer.closest('.wbo-dedup-footer-slot');
                if (slot) slot.hidden = selectedCount === 0;
                footer.setAttribute('aria-hidden', String(selectedCount === 0));
                if (count) count.textContent = String(selectedCount);
                if (risk) { risk.hidden = selection.riskyCount === 0; risk.textContent = selection.riskyCount > 0 ? `含 ${selection.riskyCount} 本已全局 / 已绑角色书` : ''; }
                if (clearBtn) clearBtn.disabled = selectedCount === 0;
                if (delBtn) {
                    delBtn.disabled = selectedCount === 0;
                }
            }
        };
        const syncDedupDeleteSelectionUi = ({ changedBook = null } = {}) => {
            if (changedBook !== null) {
                // The indexed change already synchronized duplicate instances and counters.
                paintSelection();
                return;
            }
            selection.recount();
            paintSelection();
            dedupCheckDomSync.sync(boxes, cb => {
                const checked = state.selectedDelete.has(cb.value);
                if (cb.checked !== checked) cb.checked = checked;
            }, {
                scrollHost: root.querySelector('.wbo-dedup-body'),
                isActive: () => modal.isConnected,
            });
        };

        autoSelectBtn?.addEventListener('click', () => {
            if (suggested.size === 0) {
                showToast('info', '没有可安全自动勾选的冗余副本');
                return;
            }
            if (selection.allSuggestedSelected) {
                for (const name of suggested.keys()) {
                    state.selectedDelete.delete(name);
                    state.autoDeleteKeeps.delete(name);
                }
            } else {
                for (const [name, suggestion] of suggested) {
                    if (state.selectedDelete.has(name)) continue;
                    state.selectedDelete.add(name);
                    state.autoDeleteKeeps.set(name, suggestion);
                }
            }
            syncDedupDeleteSelectionUi();
        });

        onSelectionChange = (event) => {
            const cb = event.target;
            if (!cb?.hasAttribute?.('data-dedup-del-check')) return;
            state.autoDeleteKeeps.delete(cb.value);
            selection.set(cb.value, Boolean(cb.checked));
            syncDedupDeleteSelectionUi({ changedBook: cb.value });
        };

        root.querySelectorAll('[data-dedup-compare]').forEach((btn) => {
            btn.addEventListener('click', () => {
                try {
                    const books = JSON.parse(btn.getAttribute('data-dedup-compare') || '[]');
                    if (!Array.isArray(books) || books.length < 2) return;
                    if (books.length >= 3) {
                        openDedupBookPairPicker(books, {
                            mode: 'compare',
                            recommendedBook: books[0],
                            onConfirm: (bookA, bookB) => openPairCompareDiff(bookA, bookB),
                        });
                    } else {
                        openPairCompareDiff(books[0], books[1]);
                    }
                } catch { /* ignore */ }
            });
        });

        root.querySelectorAll('[data-dedup-stitch]').forEach((btn) => {
            btn.addEventListener('click', () => {
                try {
                    const books = JSON.parse(btn.getAttribute('data-dedup-stitch') || '[]');
                    if (!Array.isArray(books) || books.length < 2) return;
                    const launch = (leftBook, rightBook) => openWorldbookStitchModal({
                        leftKind: 'worldbook',
                        rightKind: 'worldbook',
                        leftBook,
                        rightBook,
                        stack: true,
                    }, { source: modal });
                    if (books.length >= 3) {
                        openDedupBookPairPicker(books, {
                            mode: 'stitch',
                            recommendedBook: books[0],
                            onConfirm: launch,
                        });
                    } else {
                        launch(books[0], books[1]);
                    }
                } catch { /* ignore */ }
            });
        });

        root.querySelector('[data-dedup-clear-del]')?.addEventListener('click', () => {
            state.selectedDelete.clear();
            state.autoDeleteKeeps.clear();
            syncDedupDeleteSelectionUi();
        });

        root.querySelector('[data-dedup-exec-del]')?.addEventListener('click', () => {
            const targets = [...state.selectedDelete];
            if (targets.length === 0) return;
            const suggestions = new Map(state.autoDeleteKeeps);
            const rejected = new Map();
            const read = new AbortController();
            openDedupDeleteConfirmation(targets, suggestions, rejected, read);
        });

    }

    let reuseSession = false;
    let rescanStaleSession = false;
    if (isLowMemMobile()) dedupSessionCache = null;
    if (dedupSessionCache) {
        if (Date.now() - Number(dedupSessionCache.scannedAt || 0) > DEDUP_SESSION_CACHE_TTL_MS) {
            dedupSessionCache = null;
        } else {
            const cachedSkipBoundBooks = Boolean(dedupSessionCache.skipBoundBooks);
            const names = allWorldNames();
            const metaMap = buildBookSafetyMetaMap(names);
            const targets = getScanTargetNames(cachedSkipBoundBooks, names, metaMap);
            if (JSON.stringify(targets) === dedupSessionCache.targetSignature) {
                state.skipBoundBooks = cachedSkipBoundBooks;
                state.metaMap = metaMap;
                state.fingerprints = dedupSessionCache.fingerprints.map(cloneCompactFingerprint).filter(Boolean);
                state.scanTargetSignature = dedupSessionCache.targetSignature;
                state.activeCategory = ['exact', 'similar', 'variant'].includes(dedupSessionCache.activeCategory)
                    ? dedupSessionCache.activeCategory
                    : 'exact';
                const cachedThreshold = Number(dedupSessionCache.threshold);
                state.threshold = SIMILARITY_THRESHOLDS.includes(cachedThreshold) ? cachedThreshold : 0.6;
                for (const fp of state.fingerprints) {
                    const meta = metaMap.get(fp.worldName) || {};
                    meta.entryCount = fp.entryCount;
                    meta.totalChars = fp.totalChars;
                    metaMap.set(fp.worldName, meta);
                }
                state.reusedSession = true;
                reuseSession = true;
            } else {
                // The saved scan belongs to a different target set. Keep this modal's normal option default.
                rescanStaleSession = true;
            }
        }
    }

    render();

    handle = {
        overlay,
        modal,
        close: closeModal,
    };
    _activeDedupHandle = handle;
    if (reuseSession) void scoreScan({ preserveScroll: true });
    else if (rescanStaleSession) void startScan();
    return handle;
}
