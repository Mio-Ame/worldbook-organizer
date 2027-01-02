import { createWorldbookHTMLListRenderer, createWorldbookListQueue, createListAnchor } from './worldbook-picker-list.js';
/**
 * On-demand Worldbook Token Inspector modal.
 *
 * Performance & memory guarantees:
 * - Zero startup preload, zero polling, zero persistent caching of entry bodies.
 * - Reads only currently mounted worldbooks (or last-activated `{ bookName, uid }` refs)
 *   via `fetchWorldInfoUncached` when opened or explicitly refreshed.
 * - Counts tokens in abortable, main-thread-yielding batches and immediately drops
 *   raw `content` strings so payloads become eligible for GC.
 * - Entry body previews load on demand when a user clicks an entry row, stay in a bounded
 *   per-modal LRU map (max 30 entries), and are released immediately when the modal closes.
 * - Closing or refreshing aborts every in-flight fetch/count and clears all temporary state.
 */

import {
    _callbacks,
    _previewCache,
    bringOverlayToFront,
    closeSubModal,
    createSubModal,
    esc,
    showUndoBanner,
} from './panel-window.js';
import { syncEmbeddedPanelIndicators } from './panel-manager-actions.js';
import {
    batchSetWorldbookEntriesDisabled,
    restoreWorldbookEntryToggle,
    restoreUnboundCharacterWorldbook,
    currentChatAvatars,
    ensureTokenizersModule,
    fetchWorldInfoUncached,
    getActiveGlobalWorldSet,
    getCharLoreEntries,
    getCharactersInMemory,
    getCurrentCharacterAvatar,
    getHostContext,
    getPowerUserSettings,
    getWorldNames,
    saveWorldbookEntryPatch,
    showToast,
    unbindExtraWorldbookFromChar,
} from './host.js';
import { closeAllOpenWorldDropdowns } from './native-filter/runtime-state.js';
import { openWorldInNativeEditor, setGlobalWorldActive } from './core/native-host-actions.js';
import * as tokenRuntime from './core/token-inspector.js';
import { registerTokenInspector, loadOptionalStyles } from './core/runtime-handles.js';
import { charaFileName } from './core/settings.js';
import { isLowMemMobile } from './core/env.js';
import {
    buildPreviewBreakdown,
    buildTokenContextKey,
    collectMountedWorldbooks,
    countActivePresetTokens,
    countCharacterAndPersonaTokens,
    countEntriesTokensBatched,
    estimateChatHistoryTokens,
    extractRawEntriesForTokenCount,
    filterAndSortInspectorBooks,
    formatTokenizerStatusTitle,
    getLastActivatedWorldInfoSnapshot,
    getLastPromptBreakdownSnapshot,
    getLastReplyTokenSnapshot,
    hasPendingLastTurnSnapshots,
    materializePendingLastTurnSnapshots,
    resolveTokenCounter,
    summarizeAllBooks,
    summarizeBookEntries,
} from './core/token-inspector.js';
import { wboIcon } from './icons.js';

const MAX_ENTRY_PREVIEW_CACHE = 30;

/** @type {{ overlay: HTMLElement, refresh: () => void, close: () => void } | null} */
let _activeInspector = null;

function formatTokenNum(num, isEstimated = false) {
    const safe = Math.max(0, Math.round(Number(num) || 0));
    const formatted = safe.toLocaleString('zh-CN');
    return isEstimated && safe > 0 ? `约 ${formatted}` : formatted;
}

function pct(part, total) {
    if (!total || total <= 0 || !part || part <= 0) return 0;
    return Math.min(100, Math.max(0, (part / total) * 100));
}

function entryKey(bookName, uid) {
    return `${bookName}\0${uid}`;
}

function createEmptyPreviewContext() {
    return {
        preset: 0,
        character: 0,
        persona: 0,
        history: 0,
        presetEstimated: false,
        characterEstimated: false,
        historyEstimated: false,
    };
}

function readActivePresetFromHost(ctx) {
    try {
        if (Array.isArray(ctx?.chatCompletionSettings?.prompts)) {
            return ctx.chatCompletionSettings;
        }
        const pm = typeof ctx?.getPresetManager === 'function' ? ctx.getPresetManager('openai') : null;
        if (pm) {
            const name = typeof pm.getSelectedPresetName === 'function'
                ? String(pm.getSelectedPresetName() ?? '').trim()
                : String(ctx?.chatCompletionSettings?.preset_settings_openai ?? '').trim();
            if (name) {
                if (typeof pm.getCompletionPresetByName === 'function') {
                    const raw = pm.getCompletionPresetByName(name);
                    if (Array.isArray(raw?.prompts)) return raw;
                }
                if (typeof pm.getPresetSettings === 'function') {
                    const raw = pm.getPresetSettings(name);
                    if (Array.isArray(raw?.prompts)) return raw;
                }
            }
        }
        if (Array.isArray(globalThis.oai_settings?.prompts)) {
            return globalThis.oai_settings;
        }
    } catch { /* ignore */ }
    return null;
}

/**
 * Close the Token Inspector modal if currently open and release all temporary data.
 */
export function isTokenInspectorOpen() {
    return Boolean(_activeInspector && _activeInspector.overlay?.isConnected);
}

export function closeTokenInspectorModal() {
    if (!_activeInspector) return;
    const handle = _activeInspector;
    _activeInspector = null;
    handle.close();
}

const TOKEN_INSPECTOR_OVERLAY_MIN_Z = 100200;
const BG_DROPDOWN_FOCUS_SCOPE = '.select2-container--open, .select2-dropdown, [data-wbo-popover-role], [role="listbox"]';
const BG_DROPDOWN_FOCUS_TARGET = '.select2-search__field';

function dispatchLocalEscape(target) {
    if (!target || typeof target.dispatchEvent !== 'function') return;
    try {
        const EvCtor = typeof KeyboardEvent === 'function' ? KeyboardEvent : Event;
        const ev = EvCtor === KeyboardEvent
            ? new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: false, cancelable: true })
            : new Event('keydown', { bubbles: false, cancelable: true });
        target.dispatchEvent(ev);
    } catch { /* ignore */ }
}

function dismissBackgroundWorldDropdowns() {
    try {
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        if (active && typeof active === 'object' && !active.closest?.('.wbo-tok-modal')) {
            const dropdownHost = active.closest?.(BG_DROPDOWN_FOCUS_SCOPE) || null;
            const isSearchField = Boolean(active.matches?.(BG_DROPDOWN_FOCUS_TARGET));
            if (dropdownHost || isSearchField) {
                active.blur?.();
                // Non-bubbling local Escape only on an actual floating dropdown outside #WorldInfo.
                if (dropdownHost && !dropdownHost.closest?.('#WorldInfo')) {
                    dispatchLocalEscape(dropdownHost);
                }
            }
        }
    } catch { /* ignore */ }
    try { closeAllOpenWorldDropdowns(); } catch { /* ignore */ }
}

/**
 * Open (or focus + refresh) the on-demand Worldbook Token Inspector modal.
 * @param {{ stack?: boolean }} [opts={}]
 */
export function openTokenInspectorModal(opts = {}) {
    void loadOptionalStyles(['styles/83-token-inspector.css']);
    dismissBackgroundWorldDropdowns();
    if (_activeInspector && _activeInspector.overlay?.isConnected) {
        bringOverlayToFront(_activeInspector.overlay);
        _activeInspector.refresh();
        return;
    }

    let disposed = false;
    let searchTimer = null;
    let composing = false;
    /** @type {AbortController | null} */
    let activeAbort = null;
    /** @type {Map<string, AbortController>} */
    const previewAborts = new Map();
    /** @type {Array<{ event: string, handler: Function }>} */
    const boundHostEvents = [];
    let boundEventSource = null;
    let autoRefreshTimer = null;
    /** @type {'chat' | 'worldinfo' | null} */
    let pendingRefreshReason = null;
    let suppressSelfWorldInfoUntil = 0;
    /** @type {{ preview: any | null, 'last-hit': any | null }} */
    const cacheByMode = { preview: null, 'last-hit': null };
    const suspendRecords = new Map();

    const state = {
        mode: 'preview', // 'preview' | 'last-hit'
        query: '',
        lightFilter: 'all', // 'all' | 'blue' | 'green'
        sortBy: 'tokens-desc', // 'tokens-desc' | 'original'
        showDisabled: false,
        loading: false,
        isEstimated: false,
        tokenizerMode: 'estimate',
        tokenizerFallbackReason: '',
        loadSeq: 0,
        books: [],
        expandedBooks: new Set(),
        expandedEntries: new Set(),
        /** @type {Map<string, { content: string, keys: string[] }>} */
        entryContentCache: new Map(),
        entryContentLoading: new Set(),
        /** @type {Map<string, string>} */
        entryContentErrors: new Map(),
        keptDisabledKeys: new Set(),
        pendingKeys: new Set(),
        lastHitEmptyReason: '', // '' | 'no-record' | 'no-hits'
        lastHitAt: 0,
        promptSnapshot: null,
        replySnapshot: null,
        previewContext: createEmptyPreviewContext(),
    };

    const abortInFlight = () => {
        if (activeAbort) {
            try { activeAbort.abort(); } catch { /* ignore */ }
            activeAbort = null;
        }
    };

    const abortAllPreviews = () => {
        for (const controller of previewAborts.values()) {
            try { controller.abort(); } catch { /* ignore */ }
        }
        previewAborts.clear();
    };

    const invalidateModeCache = (target = 'all') => {
        if (target === 'all' || target === 'preview') cacheByMode.preview = null;
        if (target === 'all' || target === 'last-hit') cacheByMode['last-hit'] = null;
    };

    const saveModeCache = (mode) => {
        if (mode !== 'preview' && mode !== 'last-hit') return;
        cacheByMode[mode] = {
            books: state.books,
            isEstimated: state.isEstimated,
            tokenizerMode: state.tokenizerMode,
            tokenizerFallbackReason: state.tokenizerFallbackReason,
            lastHitEmptyReason: state.lastHitEmptyReason,
            lastHitAt: state.lastHitAt,
            promptSnapshot: state.promptSnapshot,
            replySnapshot: state.replySnapshot,
            previewContext: { ...state.previewContext },
            expandedBooks: new Set(state.expandedBooks),
            keptDisabledKeys: new Set(state.keptDisabledKeys),
            scrollTop: scrollEl ? scrollEl.scrollTop : 0,
        };
    };

    const bodyHtml = `
        <div class="wbo-pinned-top wbo-tok-top">
            <div class="wbo-tok-mode-row">
                <div class="wbo-tok-tabs wbo-seg-track" role="tablist" aria-label="Token 统计视图">
                    <button type="button" class="wbo-tok-tab is-active" role="tab" aria-selected="true" data-tok-mode="preview">当前生效预览</button>
                    <button type="button" class="wbo-tok-tab" role="tab" aria-selected="false" data-tok-mode="last-hit">上轮实际命中</button>
                </div>
                <button type="button" class="wbo-btn wbo-tok-refresh-btn" data-tok-refresh title="重新读取并计算 Token">
                    ${wboIcon('refresh', 13)}<span>刷新</span>
                </button>
            </div>
            <div class="wbo-tok-summary" data-tok-summary></div>
            <div class="wbo-tok-controls">
                <div class="wbo-tok-search-wrap">
                    ${wboIcon('search', 13, { className: 'wbo-tok-search-icon' })}
                    <input type="search" class="wbo-input wbo-tok-search" data-tok-search placeholder="搜索世界书或条目名..." autocomplete="off" spellcheck="false">
                </div>
                <div class="wbo-tok-filter-group wbo-seg-track" role="group" aria-label="触发类型筛选">
                    <button type="button" class="wbo-tok-seg is-active" data-tok-light="all">全部</button>
                    <button type="button" class="wbo-tok-seg is-blue" data-tok-light="blue">常驻</button>
                    <button type="button" class="wbo-tok-seg is-green" data-tok-light="green">关键词</button>
                </div>
                <button type="button" class="wbo-btn wbo-tok-sort-btn" data-tok-sort title="按 Token 从高到低排列（点击切换为默认顺序）">
                    ${wboIcon('move-vertical', 12)}<span data-tok-sort-label>Token 降序</span>
                </button>
                <div class="wbo-tok-subrow">
                    <label class="wbo-check-line wbo-switch-line wbo-tok-disabled-toggle">
                        <input type="checkbox" class="wbo-switch-input" data-tok-show-disabled>
                        <span>显示已禁用条目</span>
                    </label>
                    <button type="button" class="wbo-btn wbo-tok-expand-all-btn" data-tok-expand-all>全部展开</button>
                </div>
            </div>
            <div class="wbo-tok-progress" data-tok-progress hidden>
                <div class="wbo-tok-progress-track"><div class="wbo-tok-progress-fill" data-tok-progress-fill></div></div>
                <span class="wbo-tok-progress-text" data-tok-progress-text></span>
            </div>
        </div>
        <div class="wbo-step-scroll wbo-tok-scroll" data-tok-scroll>
            <div class="wbo-tok-list" data-tok-list></div>
        </div>
    `;

    const tokenBookRenderer = createWorldbookHTMLListRenderer({ firstBatch: 32, batchSize: 48 });
    const tokenRowQueue = createWorldbookListQueue({ batchSize: 48 });
    const visibleEntryRows = new Map();
    const tokenAnchor = createListAnchor({ rowAttribute: 'data-tok-book-card', headerAttribute: 'data-tok-book-card', escapeId: value => globalThis.CSS?.escape ? globalThis.CSS.escape(String(value)) : String(value).replaceAll('\\','\\\\').replaceAll('"','\\"') });
    const cleanup = () => {
        disposed = true;
        tokenBookRenderer.cancel();
        tokenRowQueue.cancelAll();
        visibleEntryRows.clear();
        state.loadSeq += 1;
        abortInFlight();
        abortAllPreviews();
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = null;
        }
        if (autoRefreshTimer) {
            clearTimeout(autoRefreshTimer);
            autoRefreshTimer = null;
        }
        pendingRefreshReason = null;
        if (boundEventSource && boundHostEvents.length > 0) {
            const off = typeof boundEventSource.removeListener === 'function'
                ? boundEventSource.removeListener
                : (typeof boundEventSource.off === 'function' ? boundEventSource.off : null);
            if (off) {
                for (const { event, handler } of boundHostEvents) {
                    try { off.call(boundEventSource, event, handler); } catch { /* ignore */ }
                }
            }
        }
        boundHostEvents.length = 0;
        boundEventSource = null;
        state.books = [];
        state.expandedBooks.clear();
        state.expandedEntries.clear();
        state.entryContentCache.clear();
        state.entryContentLoading.clear();
        state.entryContentErrors.clear();
        state.keptDisabledKeys.clear();
        state.pendingKeys.clear();
        state.promptSnapshot = null;
        state.replySnapshot = null;
        state.tokenizerFallbackReason = '';
        state.previewContext = createEmptyPreviewContext();
        invalidateModeCache('all');
        if (_activeInspector && _activeInspector.overlay === overlay) {
            _activeInspector = null;
        }
    };

    const { overlay, modal } = createSubModal('世界书 Token 占用', bodyHtml, {
        wide: true,
        pinnedLayout: true,
        floating: true,
        stack: Boolean(opts.stack),
        desktopWindowId: 'token-inspector',
        initialMobileBox: (area) => ({ width: (area.right - area.left) * 0.9, height: (area.bottom - area.top) * 0.76 }),
        windowClass: 'wbo-tok-modal',
        overlayClass: 'wbo-tok-overlay',
        minZIndex: TOKEN_INSPECTOR_OVERLAY_MIN_Z,
        onCleanup: cleanup,
    });

    const summaryEl = modal.querySelector('[data-tok-summary]');
    const listEl = modal.querySelector('[data-tok-list]');
    const scrollEl = modal.querySelector('[data-tok-scroll]');
    const progressEl = modal.querySelector('[data-tok-progress]');
    const progressFillEl = modal.querySelector('[data-tok-progress-fill]');
    const progressTextEl = modal.querySelector('[data-tok-progress-text]');
    const expandAllBtn = modal.querySelector('[data-tok-expand-all]');
    const sortBtn = modal.querySelector('[data-tok-sort]');
    const sortLabelEl = modal.querySelector('[data-tok-sort-label]');
    const searchInput = modal.querySelector('[data-tok-search]');

    const isAlive = (seq, signal, expectedContextKey = '') => {
        if (disposed || seq !== state.loadSeq || signal?.aborted || !modal.isConnected) return false;
        if (expectedContextKey) {
            const liveContextKey = buildTokenContextKey(getHostContext(), getPowerUserSettings());
            if (liveContextKey !== expectedContextKey) return false;
        }
        return true;
    };

    const setProgress = (visible, ratio = 0, text = '') => {
        if (!(progressEl instanceof HTMLElement)) return;
        progressEl.hidden = !visible;
        if (progressFillEl instanceof HTMLElement) {
            progressFillEl.style.width = `${Math.round(Math.max(0, Math.min(100, ratio)))}%`;
        }
        if (progressTextEl) progressTextEl.textContent = text;
    };

    const cacheEntryContent = (key, data) => {
        if (state.entryContentCache.has(key)) {
            state.entryContentCache.delete(key);
        }
        state.entryContentCache.set(key, data);
        while (state.entryContentCache.size > MAX_ENTRY_PREVIEW_CACHE) {
            const oldestKey = state.entryContentCache.keys().next().value;
            if (oldestKey === undefined) break;
            state.entryContentCache.delete(oldestKey);
        }
    };

    const resolveCachedEntryContent = (bookName, uid) => {
        const key = entryKey(bookName, uid);
        if (state.entryContentCache.has(key)) {
            const hit = state.entryContentCache.get(key);
            // Refresh LRU order.
            cacheEntryContent(key, hit);
            return hit;
        }
        const hostPreview = _previewCache.get(bookName);
        if (hostPreview && Array.isArray(hostPreview.entries)) {
            const match = hostPreview.entries.find((e) => String(e?.uid) === String(uid));
            if (match && match.content !== undefined) {
                const record = {
                    content: String(match.content ?? ''),
                    keys: Array.isArray(match.keys) ? match.keys.map((k) => String(k ?? '').trim()).filter(Boolean) : [],
                };
                cacheEntryContent(key, record);
                return record;
            }
        }
        return null;
    };

    const renderEntryPreviewInnerHtml = (bookName, uid) => {
        const key = entryKey(bookName, uid);
        if (state.entryContentLoading.has(key)) {
            return `<div class="wbo-tok-entry-preview-hint">${wboIcon('refresh', 12, { className: 'wbo-tok-spin' })}<span>正在读取正文…</span></div>`;
        }
        const err = state.entryContentErrors.get(key);
        if (err) {
            return `<div class="wbo-tok-entry-preview-hint is-error">${esc(err)}</div>`;
        }
        const cached = resolveCachedEntryContent(bookName, uid);
        if (!cached) {
            return '<div class="wbo-tok-entry-preview-hint">展开后按需读取正文</div>';
        }
        const keysText = cached.keys.length > 0
            ? `关键词：${cached.keys.join('、')}`
            : '正文预览';
        const metaBarHtml = `
            <div class="wbo-tok-entry-preview-bar">
                <span class="wbo-tok-entry-preview-keys">${esc(keysText)}</span>
                <button type="button" class="wbo-tok-entry-edit-link" data-tok-open-entry-editor="${esc(bookName)}" data-tok-uid="${esc(uid)}" title="在原生编辑器中定位并编辑此条目">
                    ${wboIcon('external-link', 11)}<span>原生定位</span>
                </button>
            </div>
        `;
        const bodyText = cached.content.trim()
            ? `<pre class="wbo-tok-entry-preview-text">${esc(cached.content)}</pre>`
            : '<div class="wbo-tok-entry-preview-hint">（此条目正文为空）</div>';
        return `${metaBarHtml}${bodyText}`;
    };

    const findEntryRowEl = (bookName, uid) => {
        if (!listEl) return null;
        return [...listEl.querySelectorAll('[data-tok-entry-row]')].find(
            (el) => el.getAttribute('data-tok-entry-row') === bookName && el.getAttribute('data-tok-uid') === uid,
        ) || null;
    };

    const updateEntryPreviewInPlace = (bookName, uid) => {
        const row = findEntryRowEl(bookName, uid);
        if (!row) return;
        let previewEl = row.querySelector('[data-tok-entry-preview]');
        const expanded = state.expandedEntries.has(entryKey(bookName, uid));
        if (!expanded) previewEl?.remove();
        else if (!previewEl) {
            previewEl = (row.ownerDocument || document).createElement('div');
            previewEl.className = 'wbo-tok-entry-preview';
            previewEl.dataset.tokEntryPreview = bookName;
            previewEl.dataset.tokUid = uid;
            row.appendChild(previewEl);
        }
        row.classList.toggle('is-preview-open', expanded);
        const trigger = row.querySelector('[data-tok-entry-expand]');
        if (trigger) trigger.setAttribute('aria-expanded', String(expanded));
        const chev = row.querySelector('.wbo-tok-entry-chev');
        if (chev) chev.innerHTML = wboIcon(expanded ? 'chevron-down' : 'chevron-right', 12);
        if (expanded) {
            previewEl.innerHTML = renderEntryPreviewInnerHtml(bookName, uid);
        }
    };

    const loadEntryPreviewOnDemand = async (bookName, uid) => {
        const key = entryKey(bookName, uid);
        if (resolveCachedEntryContent(bookName, uid)) {
            updateEntryPreviewInPlace(bookName, uid);
            return;
        }
        const prevAbort = previewAborts.get(key);
        if (prevAbort) {
            try { prevAbort.abort(); } catch { /* ignore */ }
            previewAborts.delete(key);
        }

        const controller = new AbortController();
        previewAborts.set(key, controller);
        const { signal } = controller;
        const seq = state.loadSeq;
        state.entryContentErrors.delete(key);
        state.entryContentLoading.add(key);
        updateEntryPreviewInPlace(bookName, uid);

        try {
            let payload = await fetchWorldInfoUncached(bookName, { signal, bypassInFlight: true });
            if (!isAlive(seq, signal)) return;

            const entriesObj = payload?.entries;
            let matched = null;
            if (entriesObj && typeof entriesObj === 'object') {
                for (const [k, raw] of Object.entries(entriesObj)) {
                    if (raw && typeof raw === 'object' && String(raw.uid ?? k).trim() === String(uid)) {
                        matched = raw;
                        break;
                    }
                }
            }
            const record = matched
                ? {
                    content: String(matched.content ?? ''),
                    keys: Array.isArray(matched.key) ? matched.key.map((x) => String(x ?? '').trim()).filter(Boolean) : [],
                }
                : null;
            payload = null; // Release full book payload immediately for GC.

            if (record) {
                cacheEntryContent(key, record);
            } else {
                state.entryContentErrors.set(key, '未找到对应条目正文（可能已被删除）');
            }
        } catch {
            if (!isAlive(seq, signal)) return;
            state.entryContentErrors.set(key, '读取条目正文失败');
        } finally {
            if (previewAborts.get(key) === controller) previewAborts.delete(key);
            state.entryContentLoading.delete(key);
            if (!disposed && seq === state.loadSeq && !signal.aborted && modal.isConnected) {
                const savedScroll = scrollEl ? scrollEl.scrollTop : 0;
                updateEntryPreviewInPlace(bookName, uid);
                if (scrollEl) scrollEl.scrollTop = savedScroll;
            }
        }
    };

    const renderSummary = () => {
        if (!summaryEl) return;

        if (state.mode === 'last-hit' && state.lastHitEmptyReason === 'no-record' && !state.promptSnapshot) {
            if (summaryEl instanceof HTMLElement) summaryEl.hidden = true;
            summaryEl.innerHTML = '';
            return;
        }
        if (summaryEl instanceof HTMLElement) summaryEl.hidden = false;

        const agg = summarizeAllBooks(state.books, { mode: state.mode });
        const replySnap = state.mode === 'last-hit' ? state.replySnapshot : null;
        const replyHtml = replySnap
            ? `<span class="wbo-tok-reply-num">· 回复 ${esc(formatTokenNum(replySnap.tokens, replySnap.isEstimated))}</span>`
            : '';

        if (state.mode === 'last-hit' && state.promptSnapshot) {
            const promptSnap = state.promptSnapshot;
            const cats = {
                worldbook: 0,
                preset: 0,
                character: 0,
                persona: 0,
                history: 0,
                other: 0,
                ...(promptSnap.categories || {}),
            };
            const est = Boolean(promptSnap.isEstimated || agg.isEstimated || state.isEstimated);
            const total = Math.max(0, Number(promptSnap.total) || 0);
            const safeTotal = Math.max(1, total);
            const showChar = Boolean(promptSnap.hasCharacterSplit || cats.character > 0);
            const showPersona = Boolean(promptSnap.hasPersonaSplit || cats.persona > 0);
            const hasAnyCharSplit = showChar || showPersona;
            const legendDefs = [
                { key: 'worldbook', label: '世界书', tokens: cats.worldbook, always: true },
                { key: 'preset', label: hasAnyCharSplit ? '预设' : '预设（含角色/人设）', tokens: cats.preset, always: true },
                { key: 'character', label: '角色卡', tokens: cats.character, always: showChar },
                { key: 'persona', label: 'User 人设', tokens: cats.persona, always: showPersona },
                { key: 'history', label: '聊天历史', tokens: cats.history, always: true },
                { key: 'other', label: '其他注入', tokens: cats.other, always: cats.other > 0 },
            ].filter((item) => item.always || item.tokens > 0);

            const hitMetaBase = state.lastHitEmptyReason === 'no-hits'
                ? '未命中世界书'
                : `世界书命中 ${agg.activeBookCount} 本 / ${agg.enabledEntryCount} 条`;
            const hitMeta = est ? `${hitMetaBase} · 估算` : hitMetaBase;
            const tokenizerTitle = formatTokenizerStatusTitle({
                mode: state.tokenizerMode,
                fallbackReason: state.tokenizerFallbackReason || (est && state.tokenizerMode !== 'estimate' ? 'call-failed' : ''),
            });

            summaryEl.innerHTML = `
                <div class="wbo-tok-summary-main">
                    <div class="wbo-tok-total-block">
                        <span class="wbo-tok-total-label">本轮发送</span>
                        <strong class="wbo-tok-total-num">${esc(formatTokenNum(total, est))}</strong>
                        <span class="wbo-tok-total-unit">Tokens</span>
                        ${replyHtml}
                    </div>
                    <span class="wbo-tok-mounted-meta" title="${esc(tokenizerTitle)}">${esc(hitMeta)}</span>
                </div>
                <div class="wbo-tok-stack-bar" aria-hidden="true">
                    ${legendDefs.map((item) => `<span class="wbo-tok-stack-seg is-cat-${item.key}" style="width:${pct(item.tokens, safeTotal).toFixed(2)}%"></span>`).join('')}
                </div>
                <div class="wbo-tok-cat-legend" aria-label="本轮提示词分类构成">
                    ${legendDefs.map((item) => {
                        const share = total > 0 ? Math.round((item.tokens / total) * 100) : 0;
                        return `
                            <span class="wbo-tok-cat-item">
                                <span class="wbo-tok-dot is-cat-${item.key}" aria-hidden="true"></span>
                                <span>${esc(item.label)}</span>
                                <strong>${esc(formatTokenNum(item.tokens, est))}</strong>
                                <small>${share}%</small>
                            </span>
                        `;
                    }).join('')}
                </div>
            `;
            return;
        }

        const est = agg.isEstimated || state.isEstimated;
        const tokenizerTitle = formatTokenizerStatusTitle({
            mode: state.tokenizerMode,
            fallbackReason: state.tokenizerFallbackReason || (est && state.tokenizerMode !== 'estimate' ? 'call-failed' : ''),
        });
        const bluePct = pct(agg.blueTokens, agg.totalTokens);
        const greenPct = pct(agg.greenTokens, agg.totalTokens);

        if (state.mode === 'preview') {
            const previewBreakdown = buildPreviewBreakdown({
                worldbookTokens: agg.totalTokens,
                presetTokens: state.previewContext.preset,
                characterTokens: state.previewContext.character,
                personaTokens: state.previewContext.persona,
                historyTokens: state.previewContext.history,
                isEstimated: true,
            });
            const total = previewBreakdown.total;
            const safeTotal = Math.max(1, total);
            const previewCats = [
                { key: 'worldbook', label: '世界书', tokens: previewBreakdown.categories.worldbook, estimated: est },
                { key: 'preset', label: '预设', tokens: previewBreakdown.categories.preset, estimated: est || state.previewContext.presetEstimated },
                { key: 'character', label: '角色卡', tokens: previewBreakdown.categories.character, estimated: est || state.previewContext.characterEstimated },
                { key: 'persona', label: 'User 人设', tokens: previewBreakdown.categories.persona, estimated: est || state.previewContext.characterEstimated },
                { key: 'history', label: '聊天历史', tokens: previewBreakdown.categories.history, estimated: state.previewContext.historyEstimated },
            ];
            const bookLabel = `已挂载 ${agg.activeBookCount} 本 / 已启用 ${agg.enabledEntryCount} 条`;

            summaryEl.innerHTML = `
                <div class="wbo-tok-summary-main">
                    <div class="wbo-tok-total-block">
                        <span class="wbo-tok-total-label">当前预估总计</span>
                        <strong class="wbo-tok-total-num">${esc(formatTokenNum(total, est))}</strong>
                        <span class="wbo-tok-total-unit">Tokens</span>
                        <span class="wbo-tok-est-tag" title="${esc(tokenizerTitle)}">估算</span>
                    </div>
                    <span class="wbo-tok-mounted-meta">${esc(bookLabel)}</span>
                </div>
                <div class="wbo-tok-stack-bar" aria-hidden="true">
                    ${previewCats.map((item) => `<span class="wbo-tok-stack-seg is-cat-${item.key}" style="width:${pct(item.tokens, safeTotal).toFixed(2)}%"></span>`).join('')}
                </div>
                <div class="wbo-tok-cat-legend" aria-label="当前预估 Token 构成">
                    ${previewCats.map((item) => {
                        const share = total > 0 ? Math.round((item.tokens / total) * 100) : 0;
                        return `
                            <span class="wbo-tok-cat-item">
                                <span class="wbo-tok-dot is-cat-${item.key}" aria-hidden="true"></span>
                                <span>${esc(item.label)}</span>
                                <strong>${esc(formatTokenNum(item.tokens, item.estimated))}</strong>
                                <small>${share}%</small>
                            </span>
                        `;
                    }).join('')}
                </div>
                <div class="wbo-tok-breakdown">
                    <span class="wbo-tok-pill is-blue">
                        <span class="wbo-tok-dot is-blue" aria-hidden="true"></span>
                        <span>常驻 ${esc(formatTokenNum(agg.blueTokens, est))}</span>
                        <small>${agg.blueCount} 条</small>
                    </span>
                    <span class="wbo-tok-pill is-green">
                        <span class="wbo-tok-dot is-green" aria-hidden="true"></span>
                        <span>关键词 ${esc(formatTokenNum(agg.greenTokens, est))}</span>
                        <small>${agg.greenCount} 条</small>
                    </span>
                </div>
            `;
            return;
        }

        const baseLabel = `命中 ${agg.activeBookCount} 本 / ${agg.enabledEntryCount} 条`;
        const bookLabel = est ? `${baseLabel} · 估算` : baseLabel;

        summaryEl.innerHTML = `
            <div class="wbo-tok-summary-main">
                <div class="wbo-tok-total-block">
                    <span class="wbo-tok-total-label">上轮命中总计</span>
                    <strong class="wbo-tok-total-num">${esc(formatTokenNum(agg.totalTokens, est))}</strong>
                    <span class="wbo-tok-total-unit">Tokens</span>
                    ${replyHtml}
                </div>
                <span class="wbo-tok-mounted-meta" title="${esc(tokenizerTitle)}">${esc(bookLabel)}</span>
            </div>
            <div class="wbo-tok-breakdown">
                <span class="wbo-tok-pill is-blue">
                    <span class="wbo-tok-dot is-blue" aria-hidden="true"></span>
                    <span>常驻 ${esc(formatTokenNum(agg.blueTokens, est))}</span>
                    <small>${agg.blueCount} 条</small>
                </span>
                <span class="wbo-tok-pill is-green">
                    <span class="wbo-tok-dot is-green" aria-hidden="true"></span>
                    <span>关键词 ${esc(formatTokenNum(agg.greenTokens, est))}</span>
                    <small>${agg.greenCount} 条</small>
                </span>
            </div>
            <div class="wbo-tok-stack-bar" aria-hidden="true">
                <span class="wbo-tok-stack-seg is-blue" style="width:${bluePct.toFixed(2)}%"></span>
                <span class="wbo-tok-stack-seg is-green" style="width:${greenPct.toFixed(2)}%"></span>
            </div>
        `;
    };

    const syncExpandAllBtn = () => {
        if (!(expandAllBtn instanceof HTMLButtonElement)) return;
        const visibleBooks = state.books.filter((b) => Boolean(b));
        if (visibleBooks.length === 0) {
            expandAllBtn.disabled = true;
            expandAllBtn.textContent = '全部展开';
            return;
        }
        expandAllBtn.disabled = false;
        const allOpen = visibleBooks.every((b) => state.expandedBooks.has(b.name));
        expandAllBtn.textContent = allOpen ? '全部收起' : '全部展开';
    };

    const renderBookBadgesHtml = (book) => {
        const badges = [];
        if (book.isGlobal) {
            badges.push(`<span class="wbo-tok-badge${book.globalActive ? ' is-global' : ' is-off'}">${book.globalActive ? '全局' : '已取消全局'}</span>`);
        }
        if (book.isCharPrimary) {
            badges.push('<span class="wbo-tok-badge is-primary">角色主绑</span>');
        }
        if (book.isCharExtra) {
            badges.push('<span class="wbo-tok-badge is-extra">角色附加</span>');
        } else if (book.wasCharExtra) {
            badges.push('<span class="wbo-tok-badge is-off">已解绑</span>');
        }
        if (book.isPersona) {
            badges.push('<span class="wbo-tok-badge is-persona">人设</span>');
        }
        if (book.isChat) {
            badges.push('<span class="wbo-tok-badge is-chat">当前聊天</span>');
        }
        if (state.mode === 'last-hit') {
            badges.push('<span class="wbo-tok-badge is-hit">命中</span>');
        }
        return badges.join('');
    };

    const renderBookActionsHtml = (book) => {
        const openEditorBtnHtml = `
                <button type="button" class="wbo-icon-btn wbo-tok-open-editor" data-tok-open-editor="${esc(book.name)}" title="在原生编辑器中打开" aria-label="在原生编辑器中打开">
                    ${wboIcon('external-link', 13)}
                </button>`;
        if (state.mode === 'last-hit') {
            return openEditorBtnHtml;
        }
        const pending = state.pendingKeys.has(`book:${book.name}`);
        if (book.isGlobal) {
            const globalTitle = book.globalActive
                ? ((book.isCharPrimary || book.isCharExtra || book.isPersona || book.isChat) ? '取消全局激活（不影响其他来源绑定）' : '取消全局激活')
                : '重新设为全局激活';
            return `
                <label class="wbo-tool-switch wbo-tok-switch" title="${globalTitle}">
                    <input type="checkbox" class="wbo-acc-toggle-enable" data-tok-book-global="${esc(book.name)}"${book.globalActive ? ' checked' : ''}${pending ? ' disabled' : ''}>
                    <span class="wbo-switch-track" aria-hidden="true"></span>
                </label>${openEditorBtnHtml}
            `;
        }
        if (book.isCharPrimary) {
            const hasSavedSuspend = Array.isArray(book.suspendedUids) && book.suspendedUids.length > 0;
            const enabledCount = book.summary?.enabledCount || 0;
            const isOn = enabledCount > 0 && !hasSavedSuspend;
            const switchDisabled = pending || (!hasSavedSuspend && enabledCount === 0);
            const switchTitle = isOn
                ? '临时关闭本册已启用条目（保留角色绑定）'
                : '恢复本册此前关闭的条目';
            return `
                <label class="wbo-tool-switch wbo-tok-switch" title="${switchTitle}">
                    <input type="checkbox" class="wbo-acc-toggle-enable" data-tok-book-primary-toggle="${esc(book.name)}"${isOn ? ' checked' : ''}${switchDisabled ? ' disabled' : ''}>
                    <span class="wbo-switch-track" aria-hidden="true"></span>
                </label>${openEditorBtnHtml}
            `;
        }
        if (book.isCharExtra) {
            return `
                <button type="button" class="wbo-btn wbo-tok-book-btn is-danger" data-tok-book-unbind="${esc(book.name)}"${pending ? ' disabled' : ''} title="解除此附加世界书与当前角色的绑定">
                    解绑
                </button>${openEditorBtnHtml}
            `;
        }
        return openEditorBtnHtml;
    };

    const renderEntryRowHtml = (book, entry, bookTotalTokens) => {
        const key = entryKey(book.name, entry.uid);
        const pending = state.pendingKeys.has(`entry:${key}`);
        const expanded = state.expandedEntries.has(key);
        const ratio = entry.disabled ? 0 : pct(entry.tokens, Math.max(bookTotalTokens, 1));
        const lightClass = entry.constant ? 'is-blue' : 'is-green';
        const lightTitle = entry.constant ? '蓝灯 · 常驻' : '绿灯 · 关键词';
        return `
            <div class="wbo-tok-entry-row${entry.disabled ? ' is-disabled' : ''}${expanded ? ' is-preview-open' : ''}" data-tok-entry-row="${esc(book.name)}" data-tok-uid="${esc(entry.uid)}">
                <div class="wbo-tok-entry-head">
                    <button type="button" class="wbo-tok-entry-trigger" data-tok-entry-expand="${esc(book.name)}" data-tok-uid="${esc(entry.uid)}" aria-expanded="${expanded}" title="点击查看或收起正文">
                        <span class="wbo-tok-entry-chev" aria-hidden="true">${wboIcon(expanded ? 'chevron-down' : 'chevron-right', 12)}</span>
                        <span class="wbo-tok-light ${lightClass}" title="${lightTitle}" aria-label="${lightTitle}"></span>
                        <div class="wbo-tok-entry-main">
                            <div class="wbo-tok-entry-top">
                                <span class="wbo-tok-entry-title" title="${esc(entry.title)}">${esc(entry.title)}</span>
                                <span class="wbo-tok-entry-num">${esc(formatTokenNum(entry.tokens, book.isEstimated || state.isEstimated))}</span>
                            </div>
                            <div class="wbo-tok-bar-track" aria-hidden="true">
                                <div class="wbo-tok-bar-fill" style="width:${ratio.toFixed(2)}%"></div>
                            </div>
                        </div>
                    </button>
                    <label class="wbo-tool-switch wbo-tok-switch" title="${entry.disabled ? '启用该条目' : '禁用该条目'}">
                        <input type="checkbox" class="wbo-acc-toggle-enable" data-tok-entry-toggle="${esc(book.name)}" data-tok-uid="${esc(entry.uid)}"${entry.disabled ? '' : ' checked'}${pending ? ' disabled' : ''}>
                        <span class="wbo-switch-track" aria-hidden="true"></span>
                    </label>
                </div>
                ${expanded ? `<div class="wbo-tok-entry-preview" data-tok-entry-preview="${esc(book.name)}" data-tok-uid="${esc(entry.uid)}">${renderEntryPreviewInnerHtml(book.name, entry.uid)}</div>` : ''}
            </div>
        `;
    };

    const renderBookCardMetaHtml = (book, summary) => {
        const est = book.isEstimated || state.isEstimated;
        const inactive = state.mode !== 'last-hit' && book.mountedActive === false;
        const label = inactive ? '未生效' : formatTokenNum(summary.enabledTokens, est);
        const subParts = [];
        if (summary.blueTokens > 0 || summary.blueCount > 0) subParts.push(`蓝 ${formatTokenNum(summary.blueTokens, est)}`);
        if (summary.greenTokens > 0 || summary.greenCount > 0) subParts.push(`绿 ${formatTokenNum(summary.greenTokens, est)}`);
        subParts.push(`${summary.enabledCount}/${summary.totalEntries} 条`);
        return `
            <span class="wbo-tok-book-total">${esc(label)}</span>
            <span class="wbo-tok-book-sub">${esc(subParts.join(' · '))}</span>
        `;
    };

    const mountTokenBookRows = (card, initial = 24) => {
        const bookName = card?.getAttribute('data-tok-book-card');
        const data = visibleEntryRows.get(bookName);
        const body = card?.querySelector('.wbo-tok-book-body');
        if (!body || !data || !state.expandedBooks.has(bookName) || body.dataset.tokRowsMounted === '1') return;
        const { book, summary, entries } = data;
        body.dataset.tokRowsMounted = '1';
        if (!entries.length) {
            body.innerHTML = `<div class="wbo-tok-book-empty">${book.error ? esc(book.error) : (state.showDisabled ? '本册暂无符合条件的条目' : '本册暂无已启用条目')}</div>`;
            return;
        }
        const rowHtml = entry => renderEntryRowHtml(book, entry, summary.enabledTokens);
        const start = Math.min(initial, entries.length);
        body.innerHTML = entries.slice(0, start).map(rowHtml).join('');
        tokenRowQueue.enqueue(body, entries.slice(start), {
            isActive: () => !disposed && body.isConnected && !body.hidden && visibleEntryRows.get(bookName) === data,
            append(rows) {
                const anchor = tokenAnchor.capture(scrollEl);
                body.insertAdjacentHTML('beforeend', rows.map(rowHtml).join(''));
                tokenAnchor.restore(scrollEl, anchor);
            },
        });
    };

    const renderList = ({ preserveScroll = true } = {}) => {
        if (!listEl) return;
        tokenBookRenderer.reset();
        tokenRowQueue.cancelAll();
        visibleEntryRows.clear();
        const anchor = preserveScroll ? tokenAnchor.capture(scrollEl) : null;
        const savedScroll = preserveScroll && scrollEl ? scrollEl.scrollTop : 0;

        if (state.loading && state.books.length === 0) {
            listEl.innerHTML = `<div class="wbo-tok-empty">${wboIcon('refresh', 18, { className: 'wbo-tok-spin' })}<span>正在按需读取并统计 Token…</span></div>`;
            syncExpandAllBtn();
            return;
        }

        if (state.mode === 'last-hit' && state.lastHitEmptyReason) {
            const msg = state.lastHitEmptyReason === 'no-record'
                ? '发送一轮对话后，这里会显示本轮完整 Token 构成与世界书实际命中明细。'
                : '上一轮对话未命中任何世界书条目';
            listEl.innerHTML = `<div class="wbo-tok-empty">${wboIcon('bar-chart-3', 20)}<span>${msg}</span></div>`;
            syncExpandAllBtn();
            return;
        }

        if (state.books.length === 0) {
            listEl.innerHTML = `<div class="wbo-tok-empty">${wboIcon('book-open', 20)}<span>当前没有已挂载的全局或角色书</span></div>`;
            syncExpandAllBtn();
            return;
        }

        const filtered = filterAndSortInspectorBooks(state.books, {
            query: state.query,
            lightFilter: state.lightFilter,
            sortBy: state.sortBy,
            showDisabled: state.showDisabled,
            keepVisibleKeys: state.keptDisabledKeys,
            mode: state.mode,
        });

        if (filtered.length === 0) {
            listEl.innerHTML = `<div class="wbo-tok-empty">${wboIcon('search', 18)}<span>没有符合当前筛选条件的条目</span></div>`;
            syncExpandAllBtn();
            return;
        }

        const globalTotal = Math.max(1, summarizeAllBooks(state.books, { mode: state.mode }).totalTokens);

        for (const item of filtered) visibleEntryRows.set(item.book.name, item);
        listEl.innerHTML = tokenBookRenderer.chunkHtml(filtered, ({ book, summary, entries }) => {
            const expanded = state.expandedBooks.has(book.name);
            const inactive = state.mode !== 'last-hit' && book.mountedActive === false;
            const sharePct = inactive ? 0 : pct(summary.enabledTokens, globalTotal);
            const displayTitle = book.displayTitle || book.name;

            return `
                <section class="wbo-tok-book-card${expanded ? ' is-expanded' : ''}${inactive ? ' is-inactive' : ''}" data-tok-book-card="${esc(book.name)}">
                    <div class="wbo-tok-book-head">
                        <button type="button" class="wbo-tok-book-toggle" data-tok-expand="${esc(book.name)}" aria-expanded="${expanded}">
                            <span class="wbo-tok-chev" aria-hidden="true">${wboIcon(expanded ? 'chevron-down' : 'chevron-right', 14)}</span>
                            <div class="wbo-tok-book-info">
                                <div class="wbo-tok-book-title-line">
                                    <span class="wbo-tok-book-title" title="${esc(book.name)}">${esc(displayTitle)}</span>
                                    ${renderBookBadgesHtml(book)}
                                </div>
                                <div class="wbo-tok-book-meta" data-tok-book-meta="${esc(book.name)}">
                                    ${renderBookCardMetaHtml(book, summary)}
                                </div>
                            </div>
                        </button>
                        <div class="wbo-tok-book-actions" data-tok-book-actions="${esc(book.name)}">
                            ${renderBookActionsHtml(book)}
                        </div>
                    </div>
                    <div class="wbo-tok-book-share" aria-hidden="true">
                        <div class="wbo-tok-book-share-fill" data-tok-book-share="${esc(book.name)}" style="width:${sharePct.toFixed(2)}%"></div>
                    </div>
                    <div class="wbo-tok-book-body"${expanded ? '' : ' hidden'}>
                    </div>
                </section>
            `;
        });
        let firstBudget = 32;
        const mountVisible = () => {
            for (const card of listEl.querySelectorAll('[data-tok-book-card].is-expanded')) {
                const body = card.querySelector('.wbo-tok-book-body');
                if (body?.dataset.tokRowsMounted === '1') continue;
                const initial = Math.min(24, firstBudget);
                const count = visibleEntryRows.get(card.getAttribute('data-tok-book-card'))?.entries?.length || 0;
                mountTokenBookRows(card, initial);
                firstBudget = Math.max(0, firstBudget - count);
            }
        };
        mountVisible();
        tokenBookRenderer.mount(listEl, {
            isActive: () => !disposed && listEl.isConnected,
            onBatch: mountVisible,
        });
        syncExpandAllBtn();
        if (preserveScroll && scrollEl) {
            scrollEl.scrollTop = savedScroll;
            tokenAnchor.restore(scrollEl, anchor);
        }
    };

    const findBook = (name) => state.books.find((b) => b.name === name) || null;

    const updateBookCardInPlace = (book) => {
        if (!listEl || !book) return;
        const card = [...listEl.querySelectorAll('[data-tok-book-card]')].find(
            (el) => el.getAttribute('data-tok-book-card') === book.name,
        );
        if (card) {
            const inactive = state.mode !== 'last-hit' && book.mountedActive === false;
            card.classList.toggle('is-inactive', inactive);
            const badgesLine = card.querySelector('.wbo-tok-book-title-line');
            if (badgesLine) {
                const displayTitle = book.displayTitle || book.name;
                badgesLine.innerHTML = `
                    <span class="wbo-tok-book-title" title="${esc(book.name)}">${esc(displayTitle)}</span>
                    ${renderBookBadgesHtml(book)}
                `;
            }
            const metaEl = card.querySelector('[data-tok-book-meta]');
            if (metaEl) metaEl.innerHTML = renderBookCardMetaHtml(book, book.summary);
            const actsEl = card.querySelector('[data-tok-book-actions]');
            if (actsEl) actsEl.innerHTML = renderBookActionsHtml(book);

            const bookTotal = Math.max(1, book.summary.enabledTokens);
            card.querySelectorAll('[data-tok-entry-row]').forEach((row) => {
                const uid = row.getAttribute('data-tok-uid') || '';
                const entry = book.entries.find((e) => e.uid === uid);
                if (!entry) return;
                row.classList.toggle('is-disabled', Boolean(entry.disabled));
                const cb = row.querySelector('[data-tok-entry-toggle]');
                if (cb instanceof HTMLInputElement) {
                    cb.checked = !entry.disabled;
                    cb.disabled = state.pendingKeys.has(`entry:${entryKey(book.name, entry.uid)}`);
                }
                const fill = row.querySelector('.wbo-tok-bar-fill');
                if (fill instanceof HTMLElement) {
                    const ratio = entry.disabled ? 0 : pct(entry.tokens, bookTotal);
                    fill.style.width = `${ratio.toFixed(2)}%`;
                }
                const isPreviewOpen = state.expandedEntries.has(entryKey(book.name, entry.uid));
                row.classList.toggle('is-preview-open', isPreviewOpen);
                const trigger = row.querySelector('[data-tok-entry-expand]');
                if (trigger) trigger.setAttribute('aria-expanded', String(isPreviewOpen));
                const chev = row.querySelector('.wbo-tok-entry-chev');
                if (chev) chev.innerHTML = wboIcon(isPreviewOpen ? 'chevron-down' : 'chevron-right', 12);
                if (!isPreviewOpen) row.querySelector('[data-tok-entry-preview]')?.remove();
                else if (!row.querySelector('[data-tok-entry-preview]')) updateEntryPreviewInPlace(book.name, entry.uid);
            });
        }

        const globalTotal = Math.max(1, summarizeAllBooks(state.books, { mode: state.mode }).totalTokens);
        listEl.querySelectorAll('[data-tok-book-share]').forEach((fill) => {
            if (!(fill instanceof HTMLElement)) return;
            const bName = fill.getAttribute('data-tok-book-share') || '';
            const b = findBook(bName);
            if (!b) return;
            const inactive = state.mode !== 'last-hit' && b.mountedActive === false;
            const sharePct = inactive ? 0 : pct(b.summary.enabledTokens, globalTotal);
            fill.style.width = `${sharePct.toFixed(2)}%`;
        });
    };

    const restoreModeFromCache = (mode) => {
        const cached = mode === 'preview' || mode === 'last-hit' ? cacheByMode[mode] : null;
        if (!cached) return false;
        abortInFlight();
        state.loadSeq += 1;
        state.loading = false;
        setProgress(false);
        state.books = cached.books;
        state.isEstimated = cached.isEstimated;
        state.tokenizerMode = cached.tokenizerMode;
        state.tokenizerFallbackReason = cached.tokenizerFallbackReason || '';
        state.lastHitEmptyReason = cached.lastHitEmptyReason;
        state.lastHitAt = cached.lastHitAt;
        state.promptSnapshot = cached.promptSnapshot;
        state.replySnapshot = cached.replySnapshot;
        state.previewContext = { ...cached.previewContext };
        state.expandedBooks = new Set(cached.expandedBooks);
        state.keptDisabledKeys = new Set(cached.keptDisabledKeys);
        renderSummary();
        renderList({ preserveScroll: false });
        if (scrollEl) scrollEl.scrollTop = cached.scrollTop || 0;
        return true;
    };

    const loadData = async ({ silent = false, preserveScroll = false, resetExpansion = false } = {}) => {
        abortInFlight();
        const runMode = state.mode;
        const seq = ++state.loadSeq;
        const controller = new AbortController();
        activeAbort = controller;
        const { signal } = controller;

        state.loading = true;
        state.isEstimated = false;
        state.lastHitEmptyReason = '';
        state.keptDisabledKeys.clear();
        if (resetExpansion || !silent) {
            abortAllPreviews();
            state.entryContentCache.clear();
            state.entryContentLoading.clear();
            state.entryContentErrors.clear();
            state.expandedEntries.clear();
        }
        if (resetExpansion) {
            state.expandedBooks.clear();
        }
        state.promptSnapshot = state.mode === 'last-hit' ? getLastPromptBreakdownSnapshot() : null;
        state.replySnapshot = state.mode === 'last-hit' ? getLastReplyTokenSnapshot() : null;
        if (resetExpansion || !silent) {
            state.previewContext = createEmptyPreviewContext();
        }
        if (!silent) {
            state.books = [];
            renderSummary();
            renderList({ preserveScroll: false });
        }

        const ctx = getHostContext();
        const powerUserSettings = getPowerUserSettings();
        const chatMetadata = ctx?.chatMetadata || ctx?.chat_metadata || null;
        const userAvatar = String(ctx?.userAvatar ?? '');
        const startContextKey = buildTokenContextKey(ctx, powerUserSettings);
        let counter = resolveTokenCounter(ctx);
        if (counter.mode === 'estimate') {
            const tokMod = await ensureTokenizersModule();
            if (!isAlive(seq, signal, startContextKey)) return;
            counter = resolveTokenCounter(ctx, { tokenizersModule: tokMod });
        }
        state.tokenizerMode = counter.mode;
        state.tokenizerFallbackReason = counter.mode === 'estimate' ? 'missing-tokenizer' : '';
        if (counter.mode === 'estimate') state.isEstimated = true;

        const batchSize = isLowMemMobile() ? 10 : 20;
        const cbState = _callbacks?.getState?.() || {};
        const clsByName = cbState.classification?.byName || null;
        const settings = cbState.settings || {};
        const bindingMap = cbState.bindingMap || null;

        const characters = getCharactersInMemory();
        const avatarSet = currentChatAvatars();
        if (avatarSet.size === 0) {
            const curAvatar = getCurrentCharacterAvatar();
            if (curAvatar) avatarSet.add(curAvatar);
        }
        const avatarSetLower = new Set([...avatarSet].map((a) => String(a ?? '').trim().toLowerCase()).filter(Boolean));
        const currentCharacters = avatarSetLower.size > 0
            ? characters.filter((ch) => avatarSetLower.has(String(ch?.avatar ?? '').trim().toLowerCase()))
            : [];
        const worldNames = getWorldNames();
        const mountedTargets = collectMountedWorldbooks({
            globalBooks: getActiveGlobalWorldSet(),
            currentCharacters,
            charLore: getCharLoreEntries(),
            cachedCharBindings: settings.cachedCharBindings || {},
            bindingMap,
            worldNamesSet: worldNames.length > 0 ? new Set(worldNames) : null,
            powerUserSettings,
            userAvatar,
            chatMetadata,
        });

        let targets = [];
        /** @type {Map<string, Set<string>> | null} */
        let hitUidMap = null;
        /** @type {Promise<void> | null} */
        let previewContextPromise = null;

        if (state.mode === 'last-hit') {
            if (hasPendingLastTurnSnapshots()) {
                await materializePendingLastTurnSnapshots({ ctx });
                if (!isAlive(seq, signal, startContextKey)) return;
                state.promptSnapshot = getLastPromptBreakdownSnapshot();
                state.replySnapshot = getLastReplyTokenSnapshot();
            }
            const snap = getLastActivatedWorldInfoSnapshot();
            const promptSnap = state.promptSnapshot;
            if (!snap && !promptSnap) {
                state.loading = false;
                activeAbort = null;
                state.books = [];
                state.lastHitEmptyReason = 'no-record';
                if (resetExpansion) state.expandedBooks.clear();
                setProgress(false);
                if (state.mode === runMode) saveModeCache(runMode);
                renderSummary();
                renderList({ preserveScroll: false });
                return;
            }
            if (!snap || snap.items.length === 0) {
                state.loading = false;
                activeAbort = null;
                state.books = [];
                state.lastHitEmptyReason = 'no-hits';
                if (resetExpansion) state.expandedBooks.clear();
                setProgress(false);
                if (state.mode === runMode) saveModeCache(runMode);
                renderSummary();
                renderList({ preserveScroll: false });
                return;
            }
            state.lastHitAt = snap.recordedAt;
            hitUidMap = new Map();
            for (const ref of snap.items) {
                let set = hitUidMap.get(ref.bookName);
                if (!set) {
                    set = new Set();
                    hitUidMap.set(ref.bookName, set);
                }
                set.add(ref.uid);
            }
            const mountedByLower = new Map(mountedTargets.map((m) => [m.name.toLowerCase(), m]));
            targets = [...hitUidMap.keys()].map((name, idx) => {
                const matched = mountedByLower.get(name.toLowerCase());
                return matched
                    ? { ...matched, name, originalIndex: idx }
                    : {
                        name,
                        isGlobal: false,
                        isCharPrimary: false,
                        isCharExtra: false,
                        isPersona: false,
                        isChat: false,
                        charName: '',
                        charAvatar: '',
                        globalActive: false,
                        mountedActive: true,
                        originalIndex: idx,
                    };
            });
        } else {
            targets = mountedTargets;
            const histRes = estimateChatHistoryTokens(ctx?.chat);
            const presetData = readActivePresetFromHost(ctx);
            state.previewContext = {
                ...state.previewContext,
                history: histRes.tokens,
                historyEstimated: Boolean(histRes.isEstimated),
            };
            previewContextPromise = (async () => {
                const presetRes = await countActivePresetTokens(presetData, {
                    counter,
                    signal,
                    batchSize,
                });
                if (presetRes.aborted || !isAlive(seq, signal, startContextKey)) return;
                if (presetRes.fallbackReason === 'call-failed') {
                    state.tokenizerFallbackReason = 'call-failed';
                    state.isEstimated = true;
                }

                const charRes = await countCharacterAndPersonaTokens({
                    currentCharacters,
                    powerUserSettings,
                    userAvatar,
                }, {
                    counter,
                    signal,
                });
                if (charRes.aborted || !isAlive(seq, signal, startContextKey)) return;
                if (charRes.fallbackReason === 'call-failed') {
                    state.tokenizerFallbackReason = 'call-failed';
                    state.isEstimated = true;
                }

                state.previewContext = {
                    preset: presetRes.tokens,
                    character: charRes.charTokens,
                    persona: charRes.personaTokens,
                    history: histRes.tokens,
                    presetEstimated: Boolean(presetRes.isEstimated),
                    characterEstimated: Boolean(charRes.isEstimated),
                    historyEstimated: Boolean(histRes.isEstimated),
                };
                if (!silent) renderSummary();
            })();
        }

        if (targets.length === 0) {
            if (previewContextPromise) await previewContextPromise;
            if (!isAlive(seq, signal, startContextKey)) return;
            state.loading = false;
            activeAbort = null;
            state.books = [];
            state.expandedBooks.clear();
            setProgress(false);
            if (state.mode === runMode) saveModeCache(runMode);
            renderSummary();
            renderList({ preserveScroll: false });
            return;
        }

        const prevSuspendedByBook = new Map([...suspendRecords].map(([name, item]) => [name, item.record.entries.map(entry => entry.uid)]));

        const loadedBooks = [];
        for (let i = 0; i < targets.length; i += 1) {
            if (!isAlive(seq, signal, startContextKey)) return;
            const meta = targets[i];
            if (!silent) {
                setProgress(true, (i / targets.length) * 100, `正在统计 ${i + 1}/${targets.length}：${meta.name}`);
            }

            let payload = await fetchWorldInfoUncached(meta.name, { signal, bypassInFlight: true });
            if (!isAlive(seq, signal, startContextKey)) return;

            const displayTitle = clsByName?.get(meta.name)?.primaryTitle || meta.name;
            if (!payload || typeof payload !== 'object') {
                loadedBooks.push({
                    ...meta,
                    displayTitle,
                    entries: [],
                    summary: summarizeBookEntries([]),
                    isEstimated: state.isEstimated,
                    suspendedUids: [],
                    error: '无法读取此世界书',
                });
                continue;
            }

            let rawEntries = extractRawEntriesForTokenCount(payload);
            payload = null; // Drop raw payload immediately for GC.

            const hitUids = hitUidMap?.get(meta.name) || null;
            if (hitUids) {
                rawEntries = rawEntries.filter((e) => hitUids.has(e.uid));
            }

            const counted = await countEntriesTokensBatched(rawEntries, {
                counter,
                signal,
                batchSize,
            });
            rawEntries = null; // Drop entry content array immediately for GC.
            if (counted.aborted || !isAlive(seq, signal, startContextKey)) return;

            if (counted.isEstimated) state.isEstimated = true;
            if (counted.fallbackReason === 'call-failed') {
                state.tokenizerFallbackReason = 'call-failed';
            }
            const bookRecord = {
                ...meta,
                displayTitle,
                entries: counted.entries,
                summary: summarizeBookEntries(counted.entries, hitUids ? { hitUids } : undefined),
                isEstimated: counted.isEstimated,
                suspendedUids: (prevSuspendedByBook.has(meta.name)
                    && counted.entries.length > 0
                    && counted.entries.every((e) => e.disabled))
                    ? [...prevSuspendedByBook.get(meta.name)]
                    : [],
                error: '',
            };
            loadedBooks.push(bookRecord);
            if (!silent) {
                state.books = [...loadedBooks];
                renderSummary();
                renderList({ preserveScroll: true });
            }
        }

        if (previewContextPromise) await previewContextPromise;
        if (!isAlive(seq, signal, startContextKey)) return;
        const nextBookNames = new Set(loadedBooks.map((b) => b.name));
        for (const openName of [...state.expandedBooks]) {
            if (!nextBookNames.has(openName)) state.expandedBooks.delete(openName);
        }
        state.books = loadedBooks;
        state.loading = false;
        activeAbort = null;
        setProgress(false);
        renderSummary();
        renderList({ preserveScroll: preserveScroll || silent });
        if (state.mode === runMode) saveModeCache(runMode);
    };

    const handleEntryToggle = async (bookName, uid, checked) => {
        const book = findBook(bookName);
        if (!book) return;
        const entry = book.entries.find((e) => e.uid === uid);
        if (!entry) return;
        const key = entryKey(bookName, uid);
        const lockKey = `entry:${key}`;
        if (state.pendingKeys.has(lockKey)) return;

        const nextDisabled = !checked;
        state.pendingKeys.add(lockKey);
        updateBookCardInPlace(book);

        suppressSelfWorldInfoUntil = Date.now() + 1500;
        const res = await saveWorldbookEntryPatch(bookName, uid, { disable: nextDisabled });
        if (disposed || !modal.isConnected) return;
        state.pendingKeys.delete(lockKey);

        if (!res?.ok) {
            showToast('error', res?.error || '切换条目状态失败');
            updateBookCardInPlace(book);
            return;
        }

        entry.disabled = nextDisabled;
        if (nextDisabled && !state.showDisabled) {
            state.keptDisabledKeys.add(key);
        } else if (!nextDisabled) {
            state.keptDisabledKeys.delete(key);
        }
        const pendingRestore = suspendRecords.get(bookName);
        if (pendingRestore) {
            pendingRestore.record.entries = pendingRestore.record.entries.filter(item => item.uid !== uid);
            if (!pendingRestore.record.entries.length) { suspendRecords.delete(bookName); pendingRestore.banner?.dismiss?.(); }
        }
        if (Array.isArray(book.suspendedUids) && book.suspendedUids.length > 0 && !nextDisabled) {
            book.suspendedUids = book.suspendedUids.filter((id) => id !== uid);
        }
        book.summary = summarizeBookEntries(book.entries);
        _previewCache.delete(bookName);
        saveModeCache(state.mode);
        invalidateModeCache(state.mode === 'preview' ? 'last-hit' : 'preview');
        renderSummary();
        updateBookCardInPlace(book);
    };

    const handleGlobalBookToggle = (bookName, checked) => {
        const book = findBook(bookName);
        if (!book) return;
        suppressSelfWorldInfoUntil = Date.now() + 1500;
        const ok = setGlobalWorldActive(bookName, checked);
        if (!ok) {
            showToast('warning', '当前无法切换全局书状态');
            updateBookCardInPlace(book);
            return;
        }
        book.globalActive = Boolean(checked);
        book.mountedActive = book.globalActive || book.isCharPrimary || book.isCharExtra || book.isPersona || book.isChat;
        syncEmbeddedPanelIndicators();
        saveModeCache(state.mode);
        invalidateModeCache(state.mode === 'preview' ? 'last-hit' : 'preview');
        renderSummary();
        updateBookCardInPlace(book);
    };

    const refreshAfterTokenUndo = (worldName) => {
        _previewCache.delete(worldName);
        invalidateModeCache('all');
        if (!disposed && modal.isConnected) void loadData({ silent: true, preserveScroll: true });
    };

    const restoreSuspendedBook = async (item, lockKey) => {
        if (!item?.record.entries.length || state.pendingKeys.has(lockKey)) return;
        state.pendingKeys.add(lockKey);
        try {
            const res = await restoreWorldbookEntryToggle(item.record);
            if (!res?.ok) { showToast('warning', res?.error || '无法恢复条目'); return; }
            if (suspendRecords.get(item.record.worldName) === item) suspendRecords.delete(item.record.worldName);
            item.banner?.dismiss?.();
            refreshAfterTokenUndo(item.record.worldName);
            showToast(res.skipped ? 'warning' : 'success', `已恢复 ${res.updatedUids.length} 条条目${res.skipped ? `，${res.skipped} 条已变化，未覆盖` : ''}`);
        } finally { state.pendingKeys.delete(lockKey); }
    };

    const handlePrimaryBookToggle = async (bookName, nextChecked) => {
        const book = findBook(bookName);
        if (!book) return;
        const lockKey = `book:${bookName}`;
        if (state.pendingKeys.has(lockKey)) return;
        if (nextChecked) {
            const item = suspendRecords.get(bookName);
            if (item) await restoreSuspendedBook(item, lockKey);
            else updateBookCardInPlace(book);
            return;
        }
        const targetUids = book.entries.filter(e => !e.disabled).map(e => e.uid);
        if (!targetUids.length) { updateBookCardInPlace(book); return; }
        state.pendingKeys.add(lockKey);
        updateBookCardInPlace(book);
        try {
            suppressSelfWorldInfoUntil = Date.now() + 1500;
            const res = await batchSetWorldbookEntriesDisabled(bookName, targetUids, true, { captureUndo: true });
            if (!res?.ok) { showToast('error', res?.error || '批量更新条目失败'); return; }
            const updatedSet = new Set(res.updatedUids || []);
            if (res.undoRecord) {
                const item = { record: res.undoRecord, banner: null };
                suspendRecords.set(bookName, item);
                item.banner = showUndoBanner({ message: `已停用 ${updatedSet.size} 条条目`, durationMs: 5000,
                    onUndo: () => restoreSuspendedBook(item, lockKey) });
            }
            if (res.unverifiedCount) {
                showToast('warning', `${res.unverifiedCount} 条状态未核实，未纳入撤销，请刷新`);
            }
            if (!disposed && modal.isConnected) {
                for (const entry of book.entries) if (updatedSet.has(entry.uid)) {
                    entry.disabled = true;
                    if (!state.showDisabled) state.keptDisabledKeys.add(entryKey(book.name, entry.uid));
                }
                book.suspendedUids = [...updatedSet];
                book.summary = summarizeBookEntries(book.entries);
                _previewCache.delete(bookName);
                saveModeCache(state.mode);
                invalidateModeCache(state.mode === 'preview' ? 'last-hit' : 'preview');
                renderSummary();
            }
        } finally {
            state.pendingKeys.delete(lockKey);
            if (!disposed && modal.isConnected) updateBookCardInPlace(book);
        }
    };

    const handleUnbindExtraBook = async (bookName) => {
        const book = findBook(bookName);
        if (!book || !book.charAvatar) return;
        const lockKey = `book:${bookName}`;
        if (state.pendingKeys.has(lockKey)) return;
        state.pendingKeys.add(lockKey);
        updateBookCardInPlace(book);
        const callbacks = _callbacks;
        try {
            suppressSelfWorldInfoUntil = Date.now() + 1500;
            const res = await unbindExtraWorldbookFromChar(book.charAvatar, book.name, {
                exactCharLoreName: charaFileName(book.charAvatar), captureUndo: true, requireUndo: true,
            });
            if (!res?.ok) { showToast('error', res?.error || '解绑附加世界书失败'); return; }
            if (_callbacks === callbacks) await callbacks?.onMutation?.({ save: true });
            if (res.undoBinding) showUndoBanner({ message: `已解绑附加世界书「${book.name}」`, durationMs: 5000, onUndo: async () => {
                if (_callbacks !== callbacks) return;
                const result = await restoreUnboundCharacterWorldbook(res.undoBinding, callbacks?.getState?.()?.settings);
                if (!result?.ok) { showToast('warning', result?.error || '绑定已变化，未覆盖新改动'); return; }
                await callbacks?.onMutation?.({ save: true });
                refreshAfterTokenUndo(bookName);
                showToast('success', '已恢复附加世界书绑定');
            } });
            else showToast('warning', '已解绑，但无法核对恢复版本，请刷新');
            if (!disposed && modal.isConnected) {
                book.isCharExtra = false;
                book.wasCharExtra = true;
                book.mountedActive = book.globalActive || book.isCharPrimary || book.isPersona || book.isChat;
                saveModeCache(state.mode);
                invalidateModeCache(state.mode === 'preview' ? 'last-hit' : 'preview');
                renderSummary();
            }
        } finally {
            state.pendingKeys.delete(lockKey);
            if (!disposed && modal.isConnected) updateBookCardInPlace(book);
        }
    };

    modal.addEventListener('click', (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;

        if (target.closest('[data-tok-refresh]')) {
            invalidateModeCache('all');
            void loadData();
            return;
        }

        const modeBtn = target.closest('[data-tok-mode]');
        if (modeBtn) {
            const nextMode = modeBtn.getAttribute('data-tok-mode') === 'last-hit' ? 'last-hit' : 'preview';
            if (nextMode !== state.mode) {
                if (!state.loading && cacheByMode[state.mode]) {
                    saveModeCache(state.mode);
                }
                state.mode = nextMode;
                modal.querySelectorAll('[data-tok-mode]').forEach((b) => {
                    const active = b.getAttribute('data-tok-mode') === nextMode;
                    b.classList.toggle('is-active', active);
                    b.setAttribute('aria-selected', String(active));
                });
                if (!restoreModeFromCache(nextMode)) {
                    void loadData();
                }
            }
            return;
        }

        const lightBtn = target.closest('[data-tok-light]');
        if (lightBtn) {
            const nextLight = lightBtn.getAttribute('data-tok-light') || 'all';
            if (nextLight !== state.lightFilter) {
                state.lightFilter = nextLight;
                state.keptDisabledKeys.clear();
                modal.querySelectorAll('[data-tok-light]').forEach((b) => {
                    b.classList.toggle('is-active', b.getAttribute('data-tok-light') === nextLight);
                });
                renderList({ preserveScroll: false });
            }
            return;
        }

        if (target.closest('[data-tok-sort]')) {
            state.sortBy = state.sortBy === 'tokens-desc' ? 'original' : 'tokens-desc';
            const isDesc = state.sortBy === 'tokens-desc';
            if (sortLabelEl) sortLabelEl.textContent = isDesc ? 'Token 降序' : '默认顺序';
            if (sortBtn) {
                sortBtn.title = isDesc
                    ? '按 Token 从高到低排列（点击切换为默认顺序）'
                    : '按世界书挂载顺序与条目原始顺序排列';
            }
            renderList({ preserveScroll: true });
            return;
        }

        if (target.closest('[data-tok-expand-all]')) {
            const allOpen = state.books.length > 0 && state.books.every((b) => state.expandedBooks.has(b.name));
            if (allOpen) {
                state.expandedBooks.clear();
            } else {
                for (const b of state.books) state.expandedBooks.add(b.name);
            }
            renderList({ preserveScroll: true });
            return;
        }

        const entryExpandBtn = target.closest('[data-tok-entry-expand]');
        if (entryExpandBtn) {
            const bookName = entryExpandBtn.getAttribute('data-tok-entry-expand') || '';
            const uid = entryExpandBtn.getAttribute('data-tok-uid') || '';
            if (!bookName || !uid) return;
            const key = entryKey(bookName, uid);
            const willExpand = !state.expandedEntries.has(key);
            if (willExpand) {
                state.expandedEntries.add(key);
                const savedScroll = scrollEl ? scrollEl.scrollTop : 0;
                updateEntryPreviewInPlace(bookName, uid);
                if (scrollEl) scrollEl.scrollTop = savedScroll;
                if (!resolveCachedEntryContent(bookName, uid)) {
                    void loadEntryPreviewOnDemand(bookName, uid);
                }
            } else {
                state.expandedEntries.delete(key);
                const abort = previewAborts.get(key);
                if (abort) {
                    try { abort.abort(); } catch { /* ignore */ }
                    previewAborts.delete(key);
                }
                const savedScroll = scrollEl ? scrollEl.scrollTop : 0;
                updateEntryPreviewInPlace(bookName, uid);
                if (scrollEl) scrollEl.scrollTop = savedScroll;
            }
            return;
        }

        const expandBtn = target.closest('[data-tok-expand]');
        if (expandBtn) {
            const bookName = expandBtn.getAttribute('data-tok-expand') || '';
            if (!bookName) return;
            const willExpand = !state.expandedBooks.has(bookName);
            if (willExpand) state.expandedBooks.add(bookName);
            else state.expandedBooks.delete(bookName);

            const card = expandBtn.closest('[data-tok-book-card]');
            const body = card?.querySelector('.wbo-tok-book-body');
            const chev = expandBtn.querySelector('.wbo-tok-chev');
            if (card) card.classList.toggle('is-expanded', willExpand);
            if (body instanceof HTMLElement) {
                body.hidden = !willExpand;
                if (willExpand) mountTokenBookRows(card);
                else {
                    tokenRowQueue.cancel(body);
                    body.replaceChildren();
                    delete body.dataset.tokRowsMounted;
                }
            }
            expandBtn.setAttribute('aria-expanded', String(willExpand));
            if (chev) chev.innerHTML = wboIcon(willExpand ? 'chevron-down' : 'chevron-right', 14);
            syncExpandAllBtn();
            return;
        }

        const openEntryEditorBtn = target.closest('[data-tok-open-entry-editor]');
        if (openEntryEditorBtn) {
            const bookName = openEntryEditorBtn.getAttribute('data-tok-open-entry-editor') || '';
            const uid = openEntryEditorBtn.getAttribute('data-tok-uid') || '';
            if (!bookName) return;
            openWorldInNativeEditor(bookName, { focusUid: uid || null });
            closeSubModal({ overlay });
            return;
        }

        const openEditorBtn = target.closest('[data-tok-open-editor]');
        if (openEditorBtn) {
            const bookName = openEditorBtn.getAttribute('data-tok-open-editor') || '';
            if (!bookName) return;
            openWorldInNativeEditor(bookName);
            closeSubModal({ overlay });
            return;
        }

        const unbindBtn = target.closest('[data-tok-book-unbind]');
        if (unbindBtn) {
            const bookName = unbindBtn.getAttribute('data-tok-book-unbind') || '';
            if (bookName) void handleUnbindExtraBook(bookName);
        }
    });

    modal.addEventListener('change', (ev) => {
        const el = ev.target;
        if (!(el instanceof HTMLInputElement)) return;

        if (el.hasAttribute('data-tok-show-disabled')) {
            state.showDisabled = el.checked;
            state.keptDisabledKeys.clear();
            renderList({ preserveScroll: true });
            return;
        }

        if (el.hasAttribute('data-tok-entry-toggle')) {
            const bookName = el.getAttribute('data-tok-entry-toggle') || '';
            const uid = el.getAttribute('data-tok-uid') || '';
            if (bookName && uid) void handleEntryToggle(bookName, uid, el.checked);
            return;
        }

        if (el.hasAttribute('data-tok-book-global')) {
            const bookName = el.getAttribute('data-tok-book-global') || '';
            if (bookName) handleGlobalBookToggle(bookName, el.checked);
            return;
        }

        if (el.hasAttribute('data-tok-book-primary-toggle')) {
            const bookName = el.getAttribute('data-tok-book-primary-toggle') || '';
            if (bookName) void handlePrimaryBookToggle(bookName, el.checked);
        }
    });

    if (searchInput instanceof HTMLInputElement) {
        const applySearch = () => {
            if (searchTimer) {
                clearTimeout(searchTimer);
                searchTimer = null;
            }
            state.query = searchInput.value;
            state.keptDisabledKeys.clear();
            renderList({ preserveScroll: false });
        };
        searchInput.addEventListener('compositionstart', () => {
            composing = true;
            if (searchTimer) {
                clearTimeout(searchTimer);
                searchTimer = null;
            }
        });
        searchInput.addEventListener('compositionend', () => {
            composing = false;
            applySearch();
        });
        searchInput.addEventListener('input', () => {
            if (composing) return;
            if (!searchInput.value.trim()) {
                applySearch();
                return;
            }
            if (searchTimer) clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                searchTimer = null;
                applySearch();
            }, 100);
        });
    }

    const scheduleAutoRefresh = (reason, delayMs = 200) => {
        if (disposed || !modal.isConnected) return;
        if (pendingRefreshReason !== 'chat') {
            pendingRefreshReason = reason;
        }
        if (autoRefreshTimer) clearTimeout(autoRefreshTimer);
        autoRefreshTimer = setTimeout(() => {
            autoRefreshTimer = null;
            if (disposed || !modal.isConnected) return;
            const runReason = pendingRefreshReason || 'worldinfo';
            pendingRefreshReason = null;
            if (runReason === 'chat') {
                void loadData({ silent: false, preserveScroll: false, resetExpansion: true });
            } else {
                void loadData({ silent: true, preserveScroll: true, resetExpansion: false });
            }
        }, delayMs);
    };

    const bindHostAutoRefresh = () => {
        const ctx = getHostContext();
        const eventSource = ctx?.eventSource;
        const et = ctx?.eventTypes || ctx?.event_types || {};
        if (!eventSource || typeof eventSource.on !== 'function') return;
        boundEventSource = eventSource;
        const subscribe = (eventName, handler) => {
            if (!eventName) return;
            eventSource.on(eventName, handler);
            boundHostEvents.push({ event: eventName, handler });
        };
        subscribe(et.WORLDINFO_SETTINGS_UPDATED, () => {
            if (Date.now() < suppressSelfWorldInfoUntil) return;
            invalidateModeCache('preview');
            if (state.mode === 'preview') {
                scheduleAutoRefresh('worldinfo', 200);
            }
        });
        subscribe(et.CHAT_CHANGED, () => {
            abortInFlight();
            state.loadSeq += 1;
            invalidateModeCache('all');
            scheduleAutoRefresh('chat', 180);
        });
        subscribe(et.GROUP_UPDATED, () => {
            invalidateModeCache('preview');
            if (state.mode === 'preview') {
                scheduleAutoRefresh('chat', 200);
            }
        });
        subscribe(et.CHARACTER_EDITED, () => {
            if (Date.now() < suppressSelfWorldInfoUntil) return;
            invalidateModeCache('preview');
            if (state.mode === 'preview') {
                scheduleAutoRefresh('worldinfo', 220);
            }
        });
        const invalidateLastHit = () => {
            invalidateModeCache('last-hit');
        };
        subscribe(et.WORLD_INFO_ACTIVATED, invalidateLastHit);
        subscribe(et.CHAT_COMPLETION_PROMPT_READY, invalidateLastHit);
        subscribe(et.MESSAGE_RECEIVED, invalidateLastHit);
    };

    bindHostAutoRefresh();

    _activeInspector = {
        overlay,
        refresh: () => {
            invalidateModeCache('all');
            void loadData();
        },
        close: () => {
            if (overlay.isConnected) closeSubModal({ overlay, force: true });
        },
    };

    void loadData();
}

registerTokenInspector(tokenRuntime, { open: openTokenInspectorModal, close: closeTokenInspectorModal, isOpen: isTokenInspectorOpen });
