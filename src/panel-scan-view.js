/** Character scan, worldbook coverage and embedded-book import. */

import { openCharacterBindingModal } from './panel-binding.js';
import { findScrollableContent, scrollContentToItem } from './content-scroll.js';
import { createSearchCache } from './panel-search-results.js';
import { createChunkedListRenderer } from './chunked-dom-sync.js';
import { isLowMemMobile } from './core/env.js';
import { sortPairsForCompare } from './stitch-entry-differences.js';

import {
    _callbacks,
    closeSubModal,
    createSubModal,
    esc,
    openConfirmDialog,
    showUndoBanner,
} from './panel-window.js';
import {
    currentChatAvatars,
    deleteCharacterCard,
    fetchCharacterChats,
    refreshCharacterList,
    fetchFullCharacterOnDemand,
    fetchWorldbookEntriesForStitch,
    fetchWorldbookPreviewEntries,
    flushWorldInfoListRefresh,
    getCharLoreEntries,
    getCharactersInMemory,
    getPowerUserSettings,
    getWorldNames,
    importEmbeddedWorldbookForCharacter,
    openCharacterByAvatar,
    saveSettings,
    scanShallowCharactersInBatches,
    showToast,
    unbindExtraWorldbookFromChar,
    restoreUnboundCharacterWorldbook,
    unbindPrimaryWorldbookFromChar,
    unbindWorldbookFromPersona,
} from './host.js';
import {
    buildCharacterBindingIndex,
    charaFileName,
    compareWorldbookEntries,
    extractEmbeddedCharacterBookPreview,
    findCardsWithConflictingEmbeddedBooks,
    findCardsWithUnimportedBooks,
    findUnscannedShallowCharacters,
    formatCharacterImportTime,
    parseCharacterImportTimestamp,
    resolveUniqueWorldbookName,
    summarizeCharacterWorldCoverage,
    summarizePersonaWorldBindings,
    updateCachedCharBindings,
} from './core.js';
import {
    closeManagerModal,
    confirmAndDeleteWorldbooks,
} from './panel-manager-actions.js';
import { openBookEntryBrowserModal } from './panel-search-view.js';
import { openWorldInNativeEditor } from './core/native-host-actions.js';

// A card can share several books. A newer or undated copy protected in any
// group must also stay unchecked everywhere else.
export function planSharedCardCleanup(sharedBooks, characters, counts, current) {
    const byAvatar = new Map(characters.map(ch => [ch?.avatar, ch]));
    const cards = new Map();
    const rowCache = new Map();
    const groups = sharedBooks.map(({ worldName, owners }) => {
        const rows = owners.map((owner) => {
            const { avatar, charName } = owner;
            if (!cards.has(avatar)) {
                const ch = byAvatar.get(avatar);
                const count = counts.get(avatar);
                const disabled = !ch || current.has(avatar);
                cards.set(avatar, {
                    avatar, charName, count, disabled, current: current.has(avatar),
                    timestamp: parseCharacterImportTimestamp(ch),
                    time: formatCharacterImportTime(ch) || '导入时间未知',
                    checked: !disabled && count === 0,
                    sharedBooks: [],
                });
            }
            const card = cards.get(avatar);
            const source = owner.source || 'unknown';
            const primaryWorld = owner.primaryWorld || '';
            card.sharedBooks.push({ worldName, source, primaryWorld });
            let rowsBySource = rowCache.get(avatar);
            if (!rowsBySource) {
                rowsBySource = new Map();
                rowCache.set(avatar, rowsBySource);
            }
            const rowKey = `${source}\u0000${primaryWorld}`;
            if (!rowsBySource.has(rowKey)) {
                const row = { ...card, source, primaryWorld };
                Object.defineProperty(row, 'checked', {
                    enumerable: true,
                    get: () => card.checked,
                    set: (value) => { card.checked = value; },
                });
                rowsBySource.set(rowKey, row);
            }
            return rowsBySource.get(rowKey);
        });
        const sharedName = String(rows[0]?.charName ?? '').trim();
        const sameNamedPrimaryOwners = rows.length > 1
            && Boolean(sharedName)
            && rows.every((row) => row.source === 'primary' && String(row.charName ?? '').trim() === sharedName);
        if (!sameNamedPrimaryOwners) {
            for (const row of rows) {
                const card = cards.get(row.avatar);
                if (card) card.checked = false;
                row.checked = false;
            }
        }
        const newest = Math.max(...rows.map(row => row.timestamp || 0));
        const incomplete = rows.some(row => row.timestamp === null);
        for (const row of rows) {
            if (row.timestamp === null || row.timestamp === newest || (incomplete && row === rows[0])) {
                const card = cards.get(row.avatar);
                if (card) card.checked = false;
                row.checked = false;
            }
        }
        return { worldName, rows, requiresManualReview: !sameNamedPrimaryOwners };
    });
    return { groups, cards };
}

function cleanupBindingSourceLabel(source) {
    if (source === 'primary') return '主绑定';
    if (source === 'extra') return '附加绑定';
    if (source === 'embedded') return '卡内同名';
    return '来源未确认';
}

export async function loadSharedChatCounts(avatars, signal, progress) {
    const counts = new Map();
    const unique = new Set(avatars);
    const queue = unique.values();
    const lowMem = isLowMemMobile();
    async function worker() {
        while (!signal.aborted) {
            const { value: avatar, done } = queue.next();
            if (done) return;
            let count = null;
            try {
                count = (await fetchCharacterChats(avatar, { signal })).length;
            } catch {
                // Unknown counts are never eligible for automatic selection.
            }
            if (signal.aborted) return;
            counts.set(avatar, count);
            progress?.(counts.size, unique.size);
            // Yield between large JSON parses on WKWebView; only the numeric count survives.
            if (lowMem && counts.size < unique.size && !signal.aborted) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(lowMem ? 1 : 3, unique.size) }, worker));
    return counts;
}

/**
 * The reviewed targets are frozen by the caller. Mount detailed rows in
 * bounded batches; the irreversible confirmation is unavailable until shown.
 */
function confirmSharedCardCleanup({ targets, deleteChats, withChats, unknown, parentOverlay, signal }) {
    if (signal.aborted || !parentOverlay?.isConnected) return Promise.resolve(false);
    const renderer = createChunkedListRenderer({ firstBatch: 25, batchSize: 30 });
    return new Promise(resolve => {
        let settled = false;
        let dlgOverlay = null;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            if (dlgOverlay?.isConnected) closeSubModal({ overlay: dlgOverlay });
            resolve(Boolean(value && !signal.aborted));
        };
        const onEsc = event => {
            if (event.key !== 'Escape' || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            finish(false);
        };
        const onAbort = () => finish(false);
        const rows = renderer.chunkHtml(targets, card => {
            const refs = card.sharedBooks.map(binding => {
                const primary = binding.primaryWorld && binding.source !== 'primary' ? `；主绑定「${binding.primaryWorld}」` : '';
                return `「${binding.worldName}」${cleanupBindingSourceLabel(binding.source)}${primary}`;
            });
            return `<li>${esc(card.charName)}（文件 ${esc(card.avatar)}；${esc(refs.join('、'))}）</li>`;
        });
        const created = createSubModal('确认删除角色卡', `
            <div class="wbo-confirm-body">
                <p class="wbo-confirm-msg">将删除 ${targets.length} 张角色卡，此操作无法撤销。<br>
                ${withChats ? `其中 ${withChats} 张有聊天记录。` : '未发现已知聊天记录。'}
                ${unknown ? `${unknown} 张查询失败，可能仍有聊天记录。` : ''}<br>
                ${deleteChats ? '将同时永久删除所选角色卡关联的聊天记录。' : '将保留所有聊天记录文件。'}共用的世界书不会被删除。</p>
                <ul class="wbo-cov-list" data-cleanup-reviewed>${rows}</ul>
                <div class="wbo-modal-footer wbo-footer-pair">
                    <button type="button" class="wbo-btn" data-wbo-confirm-cancel>取消</button>
                    <button type="button" class="wbo-btn wbo-btn-danger-ghost${renderer.pending ? '' : ' is-armed'}" data-wbo-danger-role="confirm-primary" data-wbo-confirm-ok${renderer.pending ? ' disabled' : ''}>${deleteChats ? '确认删除角色卡和聊天记录' : '确认删除角色卡'}</button>
                </div>
            </div>
        `, {
            stack: true, prompt: true, small: true, autoHeight: true,
            windowClass: 'wbo-confirm-modal',
            parentOverlay,
            suspendParentOverlay: parentOverlay,
            onCleanup: () => {
                renderer.cancel();
                document.removeEventListener('keydown', onEsc, true);
                signal.removeEventListener('abort', onAbort);
                if (!settled) { settled = true; resolve(false); }
            },
        });
        dlgOverlay = created?.overlay;
        const dlgModal = created?.modal;
        if (!dlgModal) { finish(false); return; }
        const ok = dlgModal.querySelector('[data-wbo-confirm-ok]');
        document.addEventListener('keydown', onEsc, true);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) { finish(false); return; }
        dlgOverlay.addEventListener('click', event => { if (event.target === dlgOverlay) finish(false); });
        ok.addEventListener('click', () => { if (!ok.disabled && !renderer.pending) finish(true); });
        dlgModal.querySelector('[data-wbo-confirm-cancel]').addEventListener('click', () => finish(false));
        renderer.mount(dlgModal.querySelector('[data-cleanup-reviewed]'), {
            isActive: () => dlgModal.isConnected && !signal.aborted,
            onComplete: () => { if (!settled) { ok.disabled = false; ok.classList.add('is-armed'); } },
        });
    });
}

async function openSharedCardCleanup(sharedBooks, rerenderScanBody, parentOverlay) {
    const controller = new AbortController();
    const { signal } = controller;
    const renderer = createChunkedListRenderer({ firstBatch: 35, batchSize: 45 });
    let deleting = false;
    let confirming = false;
    let mounting = true;
    const close = () => {
        if (!deleting) closeSubModal({ overlay });
    };
    const { modal, overlay } = createSubModal('清理重复旧卡', `
        <div class="wbo-step-scroll">
            <div class="wbo-ai-status" role="status" data-cleanup-status>正在查询聊天记录…</div>
            <div data-cleanup-groups></div>
        </div>
        <div class="wbo-modal-footer wbo-pinned-footer wbo-card-cleanup-footer">
            <div class="wbo-ai-options">
                <label class="wbo-check-line"><input type="checkbox" data-delete-chats>
                    <span>同时删除所选旧卡关联的聊天记录</span>
                </label>
                <span class="wbo-ai-pick-name">仅删除选中的角色卡，不会删除共用的世界书本体</span>
            </div>
            <div class="wbo-footer-pair wbo-card-cleanup-actions">
                <button type="button" class="wbo-btn" data-cleanup-cancel>取消</button>
                <button type="button" class="wbo-btn wbo-btn-danger-ghost" data-wbo-danger-role="footer-primary" data-cleanup-delete disabled>删除所选（0 张）</button>
            </div>
        </div>
    `, {
        stack: true, pinnedLayout: true, windowClass: 'wbo-card-cleanup',
        parentOverlay,
        suspendParentOverlay: parentOverlay,
        onCleanup: () => { controller.abort(); renderer.cancel(); },
        closeProtection: { isProtected: () => deleting, requestClose: close },
    });
    const cancel = modal.querySelector('[data-cleanup-cancel]');
    const remove = modal.querySelector('[data-cleanup-delete]');
    const chatOption = modal.querySelector('[data-delete-chats]');
    const status = modal.querySelector('[data-cleanup-status]');
    const list = modal.querySelector('[data-cleanup-groups]');
    cancel.addEventListener('click', close);
    const avatars = sharedBooks.flatMap(group => group.owners.map(owner => owner.avatar));
    const counts = await loadSharedChatCounts(avatars, signal, (done, total) => {
        if (!signal.aborted && modal.isConnected) status.textContent = `正在查询聊天记录 ${done}/${total}…`;
    });
    if (signal.aborted || !modal.isConnected) return;
    const { groups, cards } = planSharedCardCleanup(sharedBooks, getCharactersInMemory(), counts, currentChatAvatars());
    status.textContent = '仅对同名角色共用的主绑定，预选无聊天记录的较早导入卡；附加、卡内同名及异名角色需手动核对。';
    list.innerHTML = groups.map(({ worldName, rows, requiresManualReview }) => `
        <section class="wbo-card">
            <div class="wbo-ai-section-head">
                <b>${esc(worldName)}</b>
                <span data-cleanup-review ${requiresManualReview ? '' : 'hidden'}>需手动核对</span>
            </div>
            ${renderer.chunkHtml(rows, card => `
                <label class="wbo-ai-pick-row${card.checked ? ' is-selected' : ''} is-disabled">
                    <input type="checkbox" data-cleanup-avatar="${esc(card.avatar)}" disabled${card.checked ? ' checked' : ''}>
                    <span class="wbo-ai-pick-name">
                        <b>${esc(card.charName)}</b> · ${esc(cleanupBindingSourceLabel(card.source))}${card.primaryWorld && card.source !== 'primary' ? `；主绑定：${esc(card.primaryWorld)}` : ''} · ${card.count == null ? '聊天记录查询失败' : card.count + ' 条聊天'}
                        ${card.current ? '<strong>当前对话中</strong>' : card.disabled ? '角色卡已不在列表中' : ''}
                        <br><span class="wbo-cov-owner-meta"><span>${esc(card.time)}</span><span>文件：${esc(card.avatar)}</span></span>
                    </span>
                </label>
            `)}
        </section>
    `).join('');
    const inputsByAvatar = new Map();
    const selectedAvatars = new Set([...cards.values()].filter(card => card.checked && !card.disabled).map(card => card.avatar));
    const selected = () => [...selectedAvatars].map(avatar => cards.get(avatar)).filter(Boolean);
    const paintCount = () => {
        const disabled = deleting || confirming || mounting || selectedAvatars.size === 0;
        remove.disabled = disabled;
        remove.classList.toggle('is-armed', !disabled && selectedAvatars.size > 0);
        remove.textContent = `删除所选（${selectedAvatars.size} 张）`;
    };
    const sync = () => {
        for (const [avatar, inputs] of inputsByAvatar) {
            const card = cards.get(avatar);
            for (const input of inputs) {
                input.checked = card.checked;
                input.disabled = deleting || confirming || mounting || card.disabled;
                const row = input.closest('.wbo-ai-pick-row');
                if (row) {
                    row.classList.toggle('is-selected', Boolean(input.checked));
                    row.classList.toggle('is-disabled', Boolean(input.disabled));
                }
            }
        }
        paintCount();
    };
    renderer.mount(list, {
        isActive: () => modal.isConnected && !signal.aborted,
        onComplete: () => {
            for (const input of list.querySelectorAll('[data-cleanup-avatar]')) {
                const avatar = input.dataset.cleanupAvatar;
                if (!inputsByAvatar.has(avatar)) inputsByAvatar.set(avatar, []);
                inputsByAvatar.get(avatar).push(input);
            }
            mounting = false;
            sync();
        },
    });
    list.addEventListener('change', event => {
        const input = event.target;
        const card = cards.get(input.dataset.cleanupAvatar);
        if (!card || card.disabled || deleting || confirming || mounting) return;
        card.checked = input.checked;
        if (card.checked) selectedAvatars.add(card.avatar);
        else selectedAvatars.delete(card.avatar);
        for (const peer of inputsByAvatar.get(card.avatar) || []) {
            peer.checked = card.checked;
            peer.closest('.wbo-ai-pick-row')?.classList.toggle('is-selected', Boolean(card.checked));
        }
        paintCount();
    });
    paintCount();
    remove.addEventListener('click', async () => {
        if (remove.disabled || deleting || confirming || signal.aborted) return;
        const targets = selected();
        const deleteChats = chatOption.checked;
        const withChats = targets.filter(card => card.count > 0).length;
        const unknown = targets.filter(card => card.count == null).length;
        confirming = true;
        sync();
        const confirmed = await confirmSharedCardCleanup({ targets, deleteChats, withChats, unknown, parentOverlay: overlay, signal });
        confirming = false;
        if (signal.aborted || !modal.isConnected) return;
        if (!confirmed) { sync(); return; }
        deleting = true;
        const removed = [];
        let failed = 0;
        let message = '';
        let refreshFailed = false;
        try {
            cancel.disabled = chatOption.disabled = true;
            sync();
            for (const card of targets) {
                if (signal.aborted) break;
                remove.textContent = `正在删除 ${removed.length + failed + 1}/${targets.length}…`;
                try {
                    const live = getCharactersInMemory().find(ch => ch?.avatar === card.avatar);
                    if (!live || parseCharacterImportTimestamp(live) !== card.timestamp) throw new Error('角色卡已变更');
                    await deleteCharacterCard(card.avatar, { deleteChats });
                    removed.push(card.avatar);
                } catch {
                    failed++;
                }
            }
            message = `已删除 ${removed.length} 张角色卡。`;
            if (failed) message += `${failed} 张未删除，请核对当前对话、角色卡变化或宿主状态。`;
            if (removed.length) {
                try {
                    await refreshCharacterList();
                    const { settings } = _callbacks.getState();
                    for (const avatar of removed) delete settings.cachedCharBindings[avatar];
                    await _callbacks.onRescan();
                } catch {
                    refreshFailed = true;
                    message += '角色列表刷新失败，请刷新页面核对结果。';
                }
            }
        } catch (error) {
            failed++;
            message = `删除流程中断：${String(error?.message || error || '未知错误')}`;
        } finally {
            deleting = false;
            if (modal.isConnected) {
                cancel.disabled = false;
                chatOption.disabled = false;
                sync();
            }
        }
        if (!signal.aborted && modal.isConnected && parentOverlay?.isConnected) {
            close();
            rerenderScanBody('shared', message, failed || refreshFailed ? 'error' : 'success');
        }
    });
}

export function selectDefaultCompareBooks(entriesWithMeta = []) {
    const list = Array.isArray(entriesWithMeta) ? entriesWithMeta.filter((item) => item && item.worldName) : [];
    if (list.length < 2) return [list[0]?.worldName || '', list[1]?.worldName || ''];
    const primary = list.find((item) => item.source === 'primary') || list[0];
    const rest = list.filter((item) => item.worldName !== primary.worldName);
    const nonEmptyExtra = rest.find((item) => item.source === 'extra' && Number(item.entryCount) > 0)
        || rest.find((item) => Number(item.entryCount) > 0)
        || rest.find((item) => item.source === 'extra' && item.entryCount == null)
        || rest[0];
    return [primary.worldName, nonEmptyExtra?.worldName || ''];
}

/** Only chosen names reach this bounded reader. No body fetch occurs while the picker is open. */
export async function readScanComparisonPair(bookA, bookB, {
    fetcher = fetchWorldbookEntriesForStitch, current = () => true, lowMem = isLowMemMobile(),
} = {}) {
    if (!bookA || !bookB || bookA === bookB || !current()) return [];
    const pair = [bookA, bookB];
    const results = new Array(pair.length);
    let next = 0;
    const worker = async () => {
        while (next < pair.length && current()) {
            const index = next++;
            results[index] = await fetcher(pair[index]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(pair.length, lowMem ? 2 : 4) }, worker));
    return current() ? results : [];
}

async function buildAlignedPairsForScanCompare(leftEntries = [], rightEntries = []) {
    const { alignWorldbookEntriesForStitch } = await import('./core/stitch.js');
    const aligned = alignWorldbookEntriesForStitch(leftEntries, rightEntries);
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
    return sortPairsForCompare(pairs, 'worldbook', 'worldbook');
}

function renderModifiedEntriesTable(rows, leftLabel, rightLabel) {
    if (!rows.length) return '';
    return `
        <div class="wbo-diff-mod">
            <div class="wbo-diff-col-head">同名但内容不同（${rows.length} 条）</div>
            <table class="wbo-diff-table">
                <thead><tr><th scope="col">条目名</th><th scope="col">${esc(leftLabel)}</th><th scope="col">${esc(rightLabel)}</th></tr></thead>
                <tbody>${rows.map(({ title, lenA, lenB }) => `
                    <tr><th scope="row">${esc(title)}</th><td>${lenA} 字</td><td>${lenB} 字</td></tr>
                `).join('')}</tbody>
            </table>
        </div>`;
}

function renderWorldbookDiff(drawer, diff, leftLabel, rightLabel) {
    const renderUnique = (label, entries) => `
        <div class="wbo-diff-col">
            <div class="wbo-diff-col-head">${esc(label)}独有（${entries.length} 条）</div>
            <div class="wbo-diff-chips">
                ${entries.length ? entries.map((entry, i) => `<span class="wbo-tag"${i >= 16 ? ' data-diff-extra hidden' : ''}>${esc(entry.title)}</span>`).join('') : '<span class="wbo-subtle-tip">无独有条目</span>'}
                ${entries.length > 16 ? `<button type="button" class="wbo-link-btn wbo-diff-more-btn" data-expand-diff-chips>展开其余 ${entries.length - 16} 条</button>` : ''}
            </div>
        </div>
    `;
    drawer.innerHTML = `
        <div class="wbo-preview-head wbo-cov-drawer-head">
            <b>对比结果</b>
            <button type="button" class="wbo-link-btn" data-close-cov-drawer>收起</button>
        </div>
        <div class="wbo-diff-summary">
            <span>条目相同 ${diff.sameCount} 条</span>
            <span>${esc(leftLabel)}独有 ${diff.onlyA.length} 条</span>
            <span>${esc(rightLabel)}独有 ${diff.onlyB.length} 条</span>
            <span>同名但内容不同 ${diff.modified.length} 条</span>
        </div>
        <div class="wbo-diff-grid">
            ${renderUnique(leftLabel, diff.onlyA)}
            ${renderUnique(rightLabel, diff.onlyB)}
        </div>
        ${renderModifiedEntriesTable(diff.modified, leftLabel, rightLabel)}
    `;
    drawer.querySelectorAll('[data-expand-diff-chips]').forEach((button) => {
        button.addEventListener('click', () => {
            button.closest('.wbo-diff-chips')?.querySelectorAll('[data-diff-extra]').forEach((entry) => { entry.hidden = false; });
            button.remove();
        });
    });
    drawer.querySelector('[data-close-cov-drawer]')?.addEventListener('click', () => {
        drawer.hidden = true;
        drawer.removeAttribute('data-drawer-key');
    });
    requestAnimationFrame(() => scrollContentToItem(findScrollableContent(drawer, drawer.closest('.wbo-modal')), drawer));
}

/**
 * Unified Character Worldbook Scan modal with complete accounting for BOTH
 * fewer books (unbound / missing / shared) AND extra books (multi-book chars / orphan extra books).
 */
function openScanAndImportModal({ initialTab = '' } = {}) {
    if (!_callbacks) return;
    document.getElementById('wbo-mgr-scan-btn')?.blur?.();

    const sourceLabel = (s) => {
        if (s === 'primary') return '当前主绑';
        if (s === 'extra') return '额外附加';
        return '本地同名';
    };

    const matchReasonLabel = (m) => {
        if (m.reason === 'exact_name') return `与角色「${m.charName}」同名，但角色卡未绑定`;
        if (m.reason === 'unscanned_card_name') return `与未扫描角色卡「${m.charName}」同名`;
        return `与角色「${m.charName}」近似同名，但角色卡未绑定`;
    };

    let sharedBooks = [];
    const renderModalBody = () => {
        const { settings, classification } = _callbacks.getState();
        const characters = getCharactersInMemory();
        const worldNamesSet = new Set(getWorldNames([...classification.byName.keys()]));
        const bindingMap = buildCharacterBindingIndex({
            characters,
            charLore: getCharLoreEntries(),
            cachedCharBindings: settings.cachedCharBindings,
            worldNamesSet,
            includeExtraCharBooks: true,
            includeEmbeddedNameMatch: true,
        });
        const unscannedShallow = findUnscannedShallowCharacters(characters, settings.cachedCharBindings);
        const unimported = findCardsWithUnimportedBooks({
            characters,
            worldNamesSet,
            cachedCharBindings: settings.cachedCharBindings,
        });
        const conflictingEmbedded = findCardsWithConflictingEmbeddedBooks({
            characters,
            worldNamesSet,
            cachedCharBindings: settings.cachedCharBindings,
        });
        const charByAvatar = new Map();
        const embeddedMetaByAvatar = new Map();
        for (const ch of characters) {
            const avatar = String(ch?.avatar ?? '').trim();
            if (!avatar) continue;
            charByAvatar.set(avatar, ch);
            const charName = String(ch?.name || ch?.data?.name || avatar).trim() || avatar;
            const cached = settings.cachedCharBindings?.[avatar];
            let embeddedName = '';
            let entryCount = 0;
            if (ch?.shallow) {
                embeddedName = String(cached?.embedded || '').trim();
                entryCount = Number(cached?.embeddedEntryCount || 0);
            } else {
                const book = ch?.data?.character_book;
                if (book && typeof book === 'object') {
                    const entries = book.entries;
                    entryCount = Array.isArray(entries)
                        ? entries.length
                        : (entries && typeof entries === 'object' ? Object.keys(entries).length : 0);
                    embeddedName = String(book.name || `${charName}'s Lorebook`).trim();
                }
            }
            if (embeddedName && entryCount > 0) {
                embeddedMetaByAvatar.set(avatar, {
                    embeddedName,
                    entryCount,
                    suggestedName: resolveUniqueWorldbookName(embeddedName, worldNamesSet),
                });
            }
        }
        const coverage = summarizeCharacterWorldCoverage({
            characters,
            bindingMap: bindingMap || new Map(),
            worldNamesSet,
            cachedCharBindings: settings.cachedCharBindings,
            settings,
        });
        sharedBooks = coverage.sharedBooks;
        const personaSummary = summarizePersonaWorldBindings({
            powerUserSettings: getPowerUserSettings(),
            worldNamesSet,
            bindingMap: bindingMap || new Map(),
        });

        const scanBtnLabel = unscannedShallow.length > 0
            ? `开始扫描角色卡（含 ${unscannedShallow.length} 张未加载）`
            : '重新扫描角色卡';

        const charJumpBtn = (avatar, name) =>
            `<button type="button" class="wbo-jump-link" data-jump-char="${esc(avatar)}" title="跳转到角色卡「${esc(name)}」">${esc(name)}</button>`;
        const worldChipHtml = (worldName, {
            suffix = '',
            unbindExtraKey = '',
            unbindExtraExactKey = '',
            isOrphanExtra = false,
            unbindExtraLabel = '',
            roleText = '',
            unbindKind = '',
            unbindTarget = '',
        } = {}) => `
            <span class="wbo-cov-chip-group">
                <button type="button" class="wbo-jump-link is-world" data-jump-world="${esc(worldName)}" data-cov-role-text="${esc(roleText)}" data-cov-unbind-kind="${esc(unbindKind)}" data-cov-unbind-target="${esc(unbindTarget)}" data-cov-unbind-extra-key="${esc(unbindExtraExactKey)}" data-cov-unbind-require-orphan="${isOrphanExtra ? 'true' : 'false'}" title="点击查看此世界书的操作选项">${esc(worldName)}${suffix ? `<small>${esc(suffix)}</small>` : ''}</button>
                <button type="button" class="wbo-cov-mini-btn" data-cov-preview="${esc(worldName)}" title="原地预览此世界书条目"><i class="fa-regular fa-eye"></i></button>
                ${unbindExtraKey ? `<button type="button" class="wbo-cov-mini-btn is-danger" data-cov-unbind-extra="${esc(unbindExtraKey)}" data-cov-extra-key="${esc(unbindExtraExactKey)}" data-cov-orphan-extra="${isOrphanExtra ? 'true' : 'false'}" data-cov-world="${esc(worldName)}" title="${esc(unbindExtraLabel || '解除此附加世界书绑定')}"><i class="fa-solid fa-xmark"></i></button>` : ''}
            </span>
        `;

        /** @type {Array<{ key: string, label: string, count: number, rowsHtml: string }>} */
        const covTabs = [];

        const renderCovTable = (rowsHtml, subjectColLabel = '角色名') => `
            <div class="wbo-cov-table-head">
                <span>${esc(subjectColLabel)}</span>
                <span>世界书</span>
            </div>
            <div class="wbo-cov-table-body">${rowsHtml}</div>
        `;

        const overrides = settings.charBookOverrides || {};
        const unboundMatches = coverage.unboundNameMatches || [];
        const embeddedMatches = (coverage.embeddedNameMatches || []).filter((m) => {
            const ov = overrides[m?.worldName];
            return ov !== 'include_in_char' && ov !== 'exclude_from_char';
        });
        const unboundChars = coverage.unboundChars.filter((character) => !character.shallow);
        const totalSameNameCount = new Set([...unboundMatches, ...embeddedMatches].map((match) => match.worldName)).size;

        if (totalSameNameCount > 0) {
            const primaryByAvatar = new Map();
            for (const [world, owners] of bindingMap) {
                for (const owner of owners) if (owner.source === 'primary' && !owner.orphan) primaryByAvatar.set(owner.avatar, world);
            }
            const rows = [
                ...unboundMatches.map((match) => ({ ...match, kind: 'unbound' })),
                ...embeddedMatches.map((match) => ({ ...match, kind: 'embedded' })),
            ].sort((a, b) => a.charName.localeCompare(b.charName, 'zh-CN') || a.avatar.localeCompare(b.avatar) || a.worldName.localeCompare(b.worldName, 'zh-CN'));
            const rowsHtml = rows.map((m) => {
                const embedded = m.kind === 'embedded';
                const primary = primaryByAvatar.get(m.avatar);
                const reason = embedded ? '本地同名' : matchReasonLabel(m);
                const compareButton = primary
                    ? `<button type="button" class="wbo-cov-action-pill" data-cov-diff="${esc(JSON.stringify([primary, m.worldName]))}" data-cov-same-compare>对比差异</button>`
                    : embedded
                        ? `<button type="button" class="wbo-cov-action-pill" data-cov-emb-diff="${esc(m.avatar)}" data-cov-emb-world="${esc(m.worldName)}">对比差异</button>`
                        : '';
                return `
                <div class="wbo-cov-row-wrap wbo-cov-match-card">
                    <div class="wbo-cov-row">
                        <div class="wbo-cov-subject">
                            ${charJumpBtn(m.avatar, m.charName)}
                        </div>
                        <div class="wbo-cov-targets">
                            ${worldChipHtml(m.worldName, { roleText: reason })}
                        </div>
                    </div>
                    <div class="wbo-cov-match-actions">
                        <button type="button" class="wbo-cov-action-pill" data-cov-assign-char="${esc(m.worldName)}" data-cov-match-kind="${m.kind}">归入角色书</button>
                        <button type="button" class="wbo-cov-action-pill" data-cov-bind-avatar="${esc(m.avatar)}" data-cov-bind-book="${esc(m.worldName)}">绑定</button>
                        ${compareButton}
                        ${embedded ? `<button type="button" class="wbo-cov-action-pill" data-cov-import-rename="${esc(m.avatar)}" data-cov-import-char="${esc(m.charName)}" title="自动生成「${esc(resolveUniqueWorldbookName(m.worldName, worldNamesSet))}」并仅绑定此卡，不覆盖旧书">另存为新世界书并绑定此卡</button>` : ''}
                        <button type="button" class="wbo-cov-action-pill is-danger" data-cov-delete-book="${esc(m.worldName)}">删除</button>
                    </div>
                    <div class="wbo-cov-drawer" hidden></div>
                </div>
                `;
            }).join('');

            covTabs.push({
                key: 'same_name',
                label: '同名待归类',
                count: totalSameNameCount,
                rowsHtml: `
                    <div class="wbo-cov-same-name-alert">
                        <p>以下 <b>${totalSameNameCount}</b> 本世界书与角色卡绑定的世界书同名或相近，但没有绑定到角色卡。</p>
                        <p>原因可能是角色的旧版本世界书、角色卡未扫描，或需要手动绑定到对应角色。</p>
                        <p>目前暂未自动归入「角色书」，确认属于角色时可一键归类。</p>
                        <div class="wbo-cov-same-name-batch">
                            <button type="button" class="wbo-btn wbo-btn-primary" data-cov-assign-all-char>全部归入角色书（${totalSameNameCount} 本）</button>
                        </div>
                    </div>
                    ${renderCovTable(rowsHtml, '角色名')}
                `,
            });
        }

        if (coverage.multiBookChars.length > 0) {
            covTabs.push({
                key: 'multi',
                label: '多本书角色',
                count: coverage.multiBookChars.length,
                rowsHtml: `
                    <p class="wbo-cov-multi-tip">额外附加可能是扩展/记忆书、通用书，也可能是换卡或重复导入留下的旧版残留，不需要的可点右侧 × 解除绑定。</p>
                    ${renderCovTable(coverage.multiBookChars.map((c) => {
                    const bookNamesJson = JSON.stringify(c.books.map((b) => b.worldName));
                    const bookSourcesJson = JSON.stringify(c.books.map((b) => b.source));
                    const primaryBook = c.books.find((b) => b.source === 'primary')?.worldName || '';
                    return `
                        <div class="wbo-cov-row-wrap">
                            <div class="wbo-cov-row">
                                <div class="wbo-cov-subject">
                                    ${charJumpBtn(c.avatar, c.charName)}
                                    ${c.books.length >= 2 ? `<button type="button" class="wbo-cov-action-pill" data-cov-diff="${esc(bookNamesJson)}" data-cov-diff-sources="${esc(bookSourcesJson)}" data-cov-diff-char="${esc(c.charName)}" title="对比这些世界书的条目差异">对比差异</button>` : ''}
                                </div>
                                <div class="wbo-cov-targets">
                                    ${c.books.map((b) => {
                                        const roleText = b.source === 'primary'
                                            ? `此书为角色「${c.charName}」的当前主绑世界书`
                                            : `此书为角色「${c.charName}」的额外附加绑定${primaryBook ? `（该角色另有主绑书「${primaryBook}」）` : ''}`;
                                        return worldChipHtml(b.worldName, {
                                            suffix: sourceLabel(b.source),
                                            unbindExtraKey: b.source === 'extra' ? c.avatar : '',
                                            unbindExtraExactKey: b.source === 'extra' ? charaFileName(c.avatar) : '',
                                            unbindExtraLabel: `解除「${c.charName}」的附加世界书「${b.worldName}」`,
                                            roleText,
                                            unbindKind: b.source === 'extra' ? 'extra' : '',
                                            unbindTarget: b.source === 'extra' ? c.avatar : '',
                                        });
                                    }).join('')}
                                </div>
                            </div>
                            <div class="wbo-cov-drawer" hidden></div>
                        </div>
                    `;
                }).join(''), '角色名')}
                `,
            });
        }
        if (coverage.sharedBooks.length > 0) {
            const rowsHtml = coverage.sharedBooks.map((s) => {
                const owners = [...(s.owners || [])].sort((a, b) => {
                    const ta = parseCharacterImportTimestamp(charByAvatar.get(a.avatar)) ?? Number.MAX_SAFE_INTEGER;
                    const tb = parseCharacterImportTimestamp(charByAvatar.get(b.avatar)) ?? Number.MAX_SAFE_INTEGER;
                    return ta - tb || String(a.avatar).localeCompare(String(b.avatar));
                });
                const nameCounts = new Map();
                for (const o of owners) {
                    nameCounts.set(o.charName, (nameCounts.get(o.charName) || 0) + 1);
                }
                const ownerRowsHtml = owners.map((o, idx) => {
                    const ch = charByAvatar.get(o.avatar);
                    const emb = embeddedMetaByAvatar.get(o.avatar);
                    const timeText = formatCharacterImportTime(ch);
                    const fileStem = charaFileName(o.avatar);
                    const isDupName = (nameCounts.get(o.charName) || 0) > 1;
                    const metaParts = [];
                    if (timeText) metaParts.push(timeText);
                    if (isDupName && fileStem && (fileStem !== o.charName || !timeText)) {
                        metaParts.push(`文件：${fileStem}`);
                    } else if (isDupName && !timeText && !fileStem) {
                        metaParts.push(`第 ${idx + 1} 张`);
                    }
                    if (emb) metaParts.push(`卡内 ${emb.entryCount} 条`);
                    const metaHtml = metaParts.length > 0
                        ? `<span class="wbo-cov-owner-meta">${metaParts.map((part) => `<span>${esc(part)}</span>`).join('')}</span>`
                        : '';
                    const actionsHtml = emb
                        ? `<div class="wbo-cov-owner-actions">
                            <button type="button" class="wbo-cov-action-pill" data-cov-emb-diff="${esc(o.avatar)}" data-cov-emb-world="${esc(s.worldName)}" title="对比这张卡内嵌世界书与当前共用世界书的条目差异">对比差异</button>
                            <button type="button" class="wbo-cov-action-pill" data-cov-import-rename="${esc(o.avatar)}" data-cov-import-char="${esc(o.charName)}" title="将自动另存为「${esc(emb.suggestedName)}」并仅绑定此卡，不覆盖旧书">独立另存</button>
                        </div>`
                        : '';
                    return `
                        <div class="wbo-cov-shared-owner-row" data-cov-shared-owner="${esc(o.avatar)}">
                            <div class="wbo-cov-shared-owner-top">
                                <div class="wbo-cov-owner-info">
                                    ${charJumpBtn(o.avatar, o.charName)}
                                </div>
                                ${actionsHtml}
                            </div>
                            ${metaHtml}
                        </div>
                    `;
                }).join('');
                return `
                <div class="wbo-cov-row-wrap wbo-cov-shared-card">
                    <div class="wbo-cov-shared-book-head">
                        <span class="wbo-cov-chip-group">
                            <button type="button" class="wbo-jump-link is-world" data-jump-world="${esc(s.worldName)}" data-cov-role-text="${esc(`此书被 ${owners.map((o) => `「${o.charName}」`).join('、')} 共用`)}" data-cov-unbind-kind="" data-cov-unbind-target="" title="点击查看此世界书的操作选项">${esc(s.worldName)}</button>
                            <button type="button" class="wbo-cov-shared-count" data-jump-world="${esc(s.worldName)}" data-cov-role-text="${esc(`此书被 ${owners.map((o) => `「${o.charName}」`).join('、')} 共用`)}" data-cov-unbind-kind="" data-cov-unbind-target="" title="点击查看此世界书的操作选项">${owners.length}卡共用</button>
                            <button type="button" class="wbo-cov-mini-btn" data-cov-preview="${esc(s.worldName)}" title="原地预览此世界书条目"><i class="fa-regular fa-eye"></i></button>
                        </span>
                    </div>
                    <div class="wbo-cov-shared-owners">
                        ${ownerRowsHtml}
                    </div>
                    <div class="wbo-cov-drawer" hidden></div>
                </div>
            `;
            }).join('');
            covTabs.push({
                key: 'shared',
                label: '多卡共用书',
                count: coverage.sharedBooks.length,
                rowsHtml: `
                    <div class="wbo-cov-pane-note wbo-cov-shared-note">
                        <p>多张角色卡共用了同一本世界书。</p>
                        <p class="wbo-cov-shared-reason">原因可能是重复导入了同一张角色卡，或同时保留了新旧版本。</p>
                        <button type="button" class="wbo-btn" data-cleanup-shared>批量清理重复旧卡</button>
                    </div>
                    <div class="wbo-cov-list-card wbo-cov-shared-list">${rowsHtml}</div>
                `,
            });
        }
        if (unboundChars.length > 0) {
            covTabs.push({
                key: 'unbound',
                label: '未绑定世界书的角色',
                count: unboundChars.length,
                rowsHtml: `
                    <table class="wbo-cov-unbound-table">
                        <thead><tr><th scope="col">角色名</th><th scope="col">状态</th></tr></thead>
                        <tbody>${unboundChars.map((character) => `
                            <tr><th scope="row">${charJumpBtn(character.avatar, character.charName)}</th><td>未绑定</td></tr>
                        `).join('')}</tbody>
                    </table>`,
            });
        }
        if (personaSummary.totalBoundCount > 0) {
            covTabs.push({
                key: 'persona',
                label: 'User 人设绑定',
                count: personaSummary.totalBoundCount,
                rowsHtml: `
                    ${personaSummary.anomalyCount > 0 ? `
                        <div class="wbo-cov-orphan-bar">
                            <span>发现 ${personaSummary.missingPersonaBindings.length} 项人设缺失世界书、${personaSummary.personaCharCrossBindings.length} 项与角色卡交叉绑定，请核对是否需要清理。</span>
                        </div>
                    ` : ''}
                    ${renderCovTable(personaSummary.personaBindings.map((pb) => {
                        const charCrossBadge = pb.charOwners.length > 0
                            ? `<span class="wbo-cov-subject-badge is-char">交叉角色：${esc(pb.charOwners.map((o) => o.charName).join('、'))}</span>`
                            : '';
                        const roleText = pb.charOwners.length > 0
                            ? `此书被 User 人设「${pb.personaName}」绑定，同时也被角色卡「${pb.charOwners.map((o) => o.charName).join('、')}」绑定`
                            : `此书为 User 人设「${pb.personaName}」的当前绑定世界书`;
                        return `
                            <div class="wbo-cov-row-wrap">
                                <div class="wbo-cov-row">
                                    <div class="wbo-cov-subject">
                                        <span class="wbo-cov-persona-name">${esc(pb.personaName)}</span>
                                    </div>
                                    <div class="wbo-cov-targets">
                                        ${pb.missing ? `
                                            <span class="wbo-cov-missing">缺失：${esc(pb.worldName)}</span>
                                            <button type="button" class="wbo-cov-action-pill is-danger" data-cov-clear-persona="${esc(pb.pid)}" data-cov-persona-world="${esc(pb.worldName)}" data-cov-persona-name="${esc(pb.personaName)}" title="清除人设上已失效的世界书引用">清除失效绑定</button>
                                        ` : `
                                            ${worldChipHtml(pb.worldName, {
                                                suffix: pb.charOwners.length > 0 ? '人设+角色交叉' : '',
                                                roleText,
                                                unbindKind: 'persona',
                                                unbindTarget: pb.pid,
                                            })}
                                            ${charCrossBadge}
                                        `}
                                    </div>
                                </div>
                                <div class="wbo-cov-drawer" hidden></div>
                            </div>
                        `;
                    }).join(''), '人设名称')}
                `,
            });
        }
        if (coverage.missingFileChars.length > 0) {
            covTabs.push({
                key: 'missing',
                label: '文件缺失',
                count: coverage.missingFileChars.length,
                rowsHtml: renderCovTable(coverage.missingFileChars.map((c) => `
                    <div class="wbo-cov-row">
                        <div class="wbo-cov-subject">
                            ${charJumpBtn(c.avatar, c.charName)}
                        </div>
                        <div class="wbo-cov-targets">
                            <span class="wbo-cov-missing">缺失：${esc(c.missingWorld)}</span>
                            <span class="wbo-cov-reason">请回角色的发布处找，导入后再绑定。</span>
                            <button type="button" class="wbo-cov-action-pill is-danger" data-cov-clear-missing="${esc(c.avatar)}" data-cov-char-name="${esc(c.charName)}" data-cov-missing-world="${esc(c.missingWorld)}" title="清除角色卡上已失效的主世界书引用">清除失效绑定</button>
                        </div>
                    </div>
                `).join(''), '角色名'),
            });
        }
        if (coverage.orphanExtraBooks.length > 0) {
            covTabs.push({
                key: 'orphan',
                label: '残留附加书',
                count: coverage.orphanExtraBooks.length,
                rowsHtml: `
                    <div class="wbo-cov-orphan-bar">
                        <span>这些附加绑定对应的角色卡已删除，可直接解除残留绑定（不会删除世界书本体）。</span>
                        <button type="button" class="wbo-btn" id="wbo-cov-clear-all-orphans">一键清理全部 (${coverage.orphanExtraBooks.length})</button>
                    </div>
                    ${renderCovTable(coverage.orphanExtraBooks.map((o) => `
                        <div class="wbo-cov-row-wrap">
                            <div class="wbo-cov-row">
                                <div class="wbo-cov-subject">
                                    <span class="wbo-cov-missing">${esc(o.charName)}（已删）</span>
                                </div>
                                <div class="wbo-cov-targets">
                                    ${worldChipHtml(o.worldName, {
                                        suffix: '额外附加（旧版残留）',
                                        unbindExtraKey: o.charKey || o.charName,
                                        unbindExtraExactKey: o.charLoreName || o.charKey,
                                        isOrphanExtra: true,
                                        unbindExtraLabel: `清理已删角色「${o.charName}」对「${o.worldName}」的残留绑定`,
                                        roleText: `此书为已删除角色「${o.charName}」的残留附加绑定，可安全解除`,
                                        unbindKind: 'extra',
                                        unbindTarget: o.charKey || o.charName,
                                    })}
                                </div>
                            </div>
                            <div class="wbo-cov-drawer" hidden></div>
                        </div>
                    `).join(''), '角色名')}
                `,
            });
        }
        const totalDiffItems = covTabs.reduce((acc, t) => acc + t.count, 0);
        const firstTabKey = (initialTab && covTabs.some((t) => t.key === initialTab))
            ? initialTab
            : (covTabs[0]?.key || '');
        const overviewSummary = covTabs.length > 0
            ? covTabs.map((t) => `${t.label} ${t.count}`).join(' · ')
            : '所有角色卡与世界书一一对应，未发现异常。';

        const coverageHtml = covTabs.length > 0
            ? `
                <div class="wbo-card wbo-cov-panel">
                    <div class="wbo-ai-section-head">
                        <span>${covTabs.length === 1 ? `${esc(covTabs[0].label)} · 共 ${covTabs[0].count} 项记录` : `对应明细 · 共 ${totalDiffItems} 项记录`}</span>
                        <span class="wbo-subtle-tip">点击世界书查看操作选项</span>
                    </div>
                    ${covTabs.length > 1 ? `
                    <div class="wbo-cov-tab-bar">
                        ${covTabs.map((t) => `
                            <button type="button" class="wbo-pill${t.key === firstTabKey ? ' is-active' : ''}" data-cov-tab="${esc(t.key)}">
                                <span>${esc(t.label)}</span><span class="wbo-pill-count">${t.count}</span>
                            </button>
                        `).join('')}
                    </div>` : ''}
                    <div class="wbo-cov-panes">
                        ${covTabs.map((t) => `
                            <div class="wbo-cov-pane" data-cov-pane="${esc(t.key)}"${t.key === firstTabKey ? '' : ' hidden'}>
                                ${t.rowsHtml}
                            </div>
                        `).join('')}
                    </div>
                </div>
            `
            : `<div class="wbo-cov-overview">${esc(overviewSummary)}</div>`;

        const unimportedSection = unimported.length > 0
            ? `
                <div class="wbo-field">
                    <div class="wbo-ai-section-head">
                        <span>发现 ${unimported.length} 本尚未导入的卡内世界书</span>
                    </div>
                    <div class="wbo-ai-book-list">
                        ${unimported.map((item) => `
                            <label class="wbo-ai-pick-row is-selected">
                                <input type="checkbox" class="wbo-import-book-check" value="${esc(item.avatar)}" checked>
                                <span class="wbo-ai-pick-name">
                                    <b>${esc(item.charName)}</b>
                                    <small>→ ${esc(item.importName)} · ${item.entryCount} 条</small>
                                </span>
                            </label>
                        `).join('')}
                    </div>
                    <div class="wbo-ai-actions-row">
                        <button type="button" class="wbo-btn wbo-btn-primary" id="wbo-import-selected-books-btn">
                            <i class="fa-solid fa-file-import"></i> 导入选中世界书
                        </button>
                    </div>
                </div>
            `
            : '';

        const conflictUnimported = conflictingEmbedded.filter((item) => item.reason !== 'shared');
        const conflictSection = conflictUnimported.length > 0
            ? `
                <div class="wbo-field" data-wbo-conflict-embedded-section>
                    <div class="wbo-ai-section-head">
                        <span>发现 ${conflictUnimported.length} 本与现有世界书同名的卡内书</span>
                        <span class="wbo-subtle-tip">自动顺延 (1) 独立保存并绑定此卡，不覆盖旧书</span>
                    </div>
                    <div class="wbo-ai-book-list">
                        ${conflictUnimported.map((item) => {
                            const importTime = formatCharacterImportTime(charByAvatar.get(item.avatar));
                            return `
                            <div class="wbo-ai-pick-row wbo-cov-conflict-row">
                                <span class="wbo-ai-pick-name">
                                    <b>${esc(item.charName)}</b>
                                    <small>${importTime ? `${esc(importTime)} · ` : ''}同名「${esc(item.importName)}」→ 另存为「${esc(item.suggestedName)}」 · ${item.entryCount} 条</small>
                                </span>
                                <button type="button" class="wbo-cov-action-pill" data-cov-import-rename="${esc(item.avatar)}" data-cov-import-char="${esc(item.charName)}" title="将自动生成「${esc(item.suggestedName)}」并仅绑定此卡，不覆盖旧书">另存为新世界书并绑定此卡</button>
                            </div>
                        `;
                        }).join('')}
                    </div>
                </div>
            `
            : '';

        return `
            <div class="wbo-step-scroll">
            <div class="wbo-scan-summary">
                <div class="wbo-scan-summary-stats">
                    <span>角色卡：<b>${characters.length}</b> 张</span>
                    <span>已识别角色书：<b>${classification.charCount}</b> 本</span>
                    ${unboundChars.length > 0 ? `<button type="button" class="wbo-link-btn" data-cov-open-unbound>未绑定世界书的角色：<b>${unboundChars.length}</b> 张</button>` : ''}
                    <span>User 人设绑定：<b>${personaSummary.totalBoundCount}</b> 项${personaSummary.anomalyCount > 0 ? `（异常 ${personaSummary.anomalyCount}）` : ''}</span>
                    ${unscannedShallow.length > 0 ? `<span>待扫描：<b>${unscannedShallow.length}</b> 张</span>` : ''}
                </div>
                <button type="button" class="wbo-btn wbo-btn-primary wbo-scan-summary-btn" id="wbo-scan-all-btn">
                    <i class="fa-solid fa-magnifying-glass"></i> ${esc(scanBtnLabel)}
                </button>
            </div>
            <div class="wbo-ai-status wbo-scan-top-status" id="wbo-scan-status" hidden></div>

            ${coverageHtml}
            ${unimportedSection}
            ${conflictSection}
            </div>
        `;
    };

    const cancelSignal = { cancelled: false };
    let renderGen = 0;
    const previewCache = createSearchCache();
    let covActionBusy = false;
    const { modal, overlay } = createSubModal('扫描角色书', renderModalBody(), {
        wide: true,
        pinnedLayout: true,
        desktopWindowId: 'scan',
        onCleanup: () => {
            cancelSignal.cancelled = true;
            previewCache.clear();
        },
    });
modal.querySelector('.wbo-modal-close')?.addEventListener('click', () => {
    cancelSignal.cancelled = true;
});

const getScanScroller = () => {
    const body = modal.querySelector('.wbo-modal-body');
    if (!body) return null;
    const step = body.querySelector('.wbo-step-scroll');
    if (!step) return body;
    const style = globalThis.getComputedStyle?.(step);
    const overflowY = style?.overflowY || '';
    return step.scrollHeight > step.clientHeight + 1 || overflowY === 'auto' || overflowY === 'scroll' ? step : body;
};
const scanScrollAnchorSelector = '.wbo-cov-row-wrap, .wbo-ai-pick-row, .wbo-scan-summary, .wbo-cov-overview, .wbo-card';
const scanScrollAnchorKey = (el) => {
    const world = el.querySelector('[data-jump-world]')?.getAttribute('data-jump-world') || '';
    const avatar = el.querySelector('[data-jump-char]')?.getAttribute('data-jump-char') || '';
    const title = String(el.querySelector('.wbo-ai-section-head, .wbo-cov-subject, .wbo-ai-pick-name, strong')?.textContent || el.textContent || '')
        .replace(/\s+/g, ' ').trim().slice(0, 160);
    return `${el.className}|${world}|${avatar}|${title}`;
};
const captureScanScrollForRerender = () => {
    const scroller = getScanScroller();
    if (!scroller) return null;
    const box = scroller.getBoundingClientRect();
    let anchor = null;
    for (const el of scroller.querySelectorAll(scanScrollAnchorSelector)) {
        const rect = el.getBoundingClientRect();
        if (!(rect.height > 0) || rect.bottom <= box.top + 0.5 || rect.top >= box.bottom - 0.5) continue;
        if (!anchor || rect.top < anchor.top) {
            anchor = { top: rect.top, key: scanScrollAnchorKey(el), offset: rect.top - box.top };
        }
    }
    return {
        top: scroller.scrollTop || 0,
        anchor: anchor ? { key: anchor.key, offset: anchor.offset } : null,
    };
};
const restoreScanScrollForRerender = (saved) => {
    if (!saved) return;
    const scroller = getScanScroller();
    if (!scroller) return;
    if (saved.anchor?.key) {
        for (const el of scroller.querySelectorAll(scanScrollAnchorSelector)) {
            if (scanScrollAnchorKey(el) !== saved.anchor.key) continue;
            const box = scroller.getBoundingClientRect();
            const currentOffset = el.getBoundingClientRect().top - box.top;
            const maxScroll = Math.max(0, (scroller.scrollHeight || 0) - (scroller.clientHeight || 0));
            scroller.scrollTop = Math.max(0, Math.min(maxScroll, scroller.scrollTop + currentOffset - saved.anchor.offset));
            return;
        }
    }
    const maxScroll = Math.max(0, (scroller.scrollHeight || 0) - (scroller.clientHeight || 0));
    scroller.scrollTop = Math.min(saved.top || 0, maxScroll);
};

const bindHandlers = () => {
    const gen = ++renderGen;
    const setStatus = (msg, state = false) => {
        const statusEl = modal.querySelector('#wbo-scan-status');
        if (!statusEl) return;
        const kind = state === true ? 'error' : state;
        statusEl.textContent = msg;
        statusEl.classList.toggle('is-error', kind === 'error');
        statusEl.classList.toggle('is-success', kind === 'success');
        statusEl.hidden = !msg;
    };

    const getScanScrollEl = () => {
        const body = modal.querySelector('.wbo-modal-body');
        if (!body) return null;
        const step = body.querySelector('.wbo-step-scroll');
        if (!step) return body;
        const style = globalThis.getComputedStyle?.(step);
        const overflowY = style?.overflowY || '';
        return step.scrollHeight > step.clientHeight + 1 || overflowY === 'auto' || overflowY === 'scroll' ? step : body;
    };
    const scanAnchorSelector = '.wbo-cov-row-wrap, .wbo-ai-pick-row, .wbo-scan-summary, .wbo-cov-overview, .wbo-card';
    const scanAnchorKey = (el) => {
        const world = el.querySelector('[data-jump-world]')?.getAttribute('data-jump-world') || '';
        const avatar = el.querySelector('[data-jump-char]')?.getAttribute('data-jump-char') || '';
        const title = String(el.querySelector('.wbo-ai-section-head, .wbo-cov-subject, .wbo-ai-pick-name, strong')?.textContent || el.textContent || '')
            .replace(/\s+/g, ' ').trim().slice(0, 160);
        return `${el.className}|${world}|${avatar}|${title}`;
    };
    const captureScanScroll = () => {
        const scroller = getScanScrollEl();
        if (!scroller) return null;
        const top = scroller.scrollTop || 0;
        const box = scroller.getBoundingClientRect();
        let anchor = null;
        for (const el of scroller.querySelectorAll(scanAnchorSelector)) {
            const rect = el.getBoundingClientRect();
            if (!(rect.height > 0) || rect.bottom <= box.top + 0.5 || rect.top >= box.bottom - 0.5) continue;
            if (!anchor || rect.top < anchor.top) {
                anchor = { top: rect.top, key: scanAnchorKey(el), offset: rect.top - box.top };
            }
        }
        return { top, anchor: anchor ? { key: anchor.key, offset: anchor.offset } : null };
    };
    const restoreScanScroll = (saved) => {
        if (!saved) return;
        const scroller = getScanScrollEl();
        if (!scroller) return;
        if (saved.anchor?.key) {
            for (const el of scroller.querySelectorAll(scanAnchorSelector)) {
                if (scanAnchorKey(el) !== saved.anchor.key) continue;
                const box = scroller.getBoundingClientRect();
                const currentOffset = el.getBoundingClientRect().top - box.top;
                const maxScroll = Math.max(0, (scroller.scrollHeight || 0) - (scroller.clientHeight || 0));
                scroller.scrollTop = Math.max(0, Math.min(maxScroll, scroller.scrollTop + currentOffset - saved.anchor.offset));
                return;
            }
        }
        const maxScroll = Math.max(0, (scroller.scrollHeight || 0) - (scroller.clientHeight || 0));
        scroller.scrollTop = Math.min(saved.top || 0, maxScroll);
    };

    const rerenderScanBody = (activeTabKey = '', statusMsg = '', statusKind = 'success') => {
        if (!modal.isConnected) return;
        const body = modal.querySelector('.wbo-modal-body');
        if (!body) return;
        const savedScroll = captureScanScroll();
        body.innerHTML = renderModalBody();
        bindHandlers();
        const tab = activeTabKey && modal.querySelector(`[data-cov-tab="${CSS.escape(activeTabKey)}"]`);
        if (tab) tab.click();
        if (statusMsg) setStatus(statusMsg, statusKind);
        if (activeTabKey === 'shared' && !tab && statusMsg) {
            // The old list anchor disappeared. Keep the completion message in view.
            getScanScrollEl().scrollTop = 0;
            return;
        }
        restoreScanScroll(savedScroll);
    };

        modal.querySelector('[data-cleanup-shared]')?.addEventListener('click', () => {
            void openSharedCardCleanup(sharedBooks, rerenderScanBody, overlay);
        });

        const getActiveCovTabKey = () =>
            modal.querySelector('[data-cov-tab].is-active')?.getAttribute('data-cov-tab') || '';

        modal.querySelector('[data-cov-open-unbound]')?.addEventListener('click', () => {
            const tab = modal.querySelector('[data-cov-tab="unbound"]');
            if (!tab) return;
            tab.click();
            const rail = tab.parentElement;
            const chip = tab.getBoundingClientRect();
            const railRect = rail.getBoundingClientRect();
            if (chip.left < railRect.left) rail.scrollLeft += chip.left - railRect.left;
            else if (chip.right > railRect.right) rail.scrollLeft += chip.right - railRect.right;
        });

        modal.querySelector('#wbo-scan-close-btn')?.addEventListener('click', () => {
            cancelSignal.cancelled = true;
            closeSubModal({ overlay });
        });

        modal.querySelectorAll('[data-cov-tab]').forEach((tabBtn) => {
            tabBtn.addEventListener('click', () => {
                const key = tabBtn.getAttribute('data-cov-tab');
                if (!key) return;
                modal.querySelectorAll('[data-cov-tab]').forEach((b) => {
                    b.classList.toggle('is-active', b.getAttribute('data-cov-tab') === key);
                });
                modal.querySelectorAll('[data-cov-pane]').forEach((pane) => {
                    if (pane instanceof HTMLElement) {
                        pane.hidden = pane.getAttribute('data-cov-pane') !== key;
                    }
                });
            });
        });

        // On-demand inline entry preview inside Scan coverage rows
        modal.querySelectorAll('[data-cov-preview]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const worldName = btn.getAttribute('data-cov-preview');
                const wrap = btn.closest('.wbo-cov-row-wrap');
                const drawer = wrap?.querySelector('.wbo-cov-drawer');
                if (!worldName || !(drawer instanceof HTMLElement)) return;
                const key = `preview:${worldName}`;
                if (!drawer.hidden && drawer.getAttribute('data-drawer-key') === key) {
                    drawer.hidden = true;
                    drawer.removeAttribute('data-drawer-key');
                    return;
                }
                drawer.setAttribute('data-drawer-key', key);
                drawer.hidden = false;
                drawer.innerHTML = `<div class="wbo-preview-loading">正在读取「${esc(worldName)}」条目...</div>`;
                try {
                    const cached = previewCache.get(worldName);
                    const data = cached ?? await fetchWorldbookPreviewEntries(worldName);
                    if (cancelSignal.cancelled || !modal.isConnected || !drawer.isConnected) return;
                    if (!cached) previewCache.set(worldName, data);
                    if (drawer.getAttribute('data-drawer-key') !== key) return;
                    const shown = (data?.entries || []).slice(0, 20);
                    const itemsHtml = shown.length > 0
                        ? shown.map((e) => `
                            <details class="wbo-preview-entry${e.disabled ? ' is-disabled' : ''}">
                                <summary class="wbo-preview-entry-head">
                                    <i class="fa-solid fa-chevron-right wbo-details-chev"></i>
                                    <span class="wbo-preview-entry-title">${esc(e.title)}</span>
                                    <span class="wbo-preview-entry-badges">${e.constant ? '<span class="wbo-entry-badge is-const">常驻</span>' : ''}${e.disabled ? '<span class="wbo-entry-badge is-off">禁用</span>' : ''}</span>
                                </summary>
                                <div class="wbo-preview-entry-content${e.content ? '' : ' is-empty'}">${esc(e.content || '正文为空')}</div>
                            </details>
                        `).join('')
                        : '<div class="wbo-preview-loading">该世界书暂无条目</div>';
                    drawer.innerHTML = `
                        <div class="wbo-preview-head">
                            <span><b>${esc(worldName)}</b> · 共 ${data?.total || 0} 条（启用 ${data?.enabledCount || 0} 条）</span>
                            <button type="button" class="wbo-link-btn" data-close-cov-drawer>收起</button>
                        </div>
                        <div class="wbo-preview-list">${itemsHtml}</div>
                        ${(data?.total || 0) > shown.length ? `<div class="wbo-preview-more">仅展示前 ${shown.length} 条，点书名可在编辑器查看全部</div>` : ''}
                    `;
                    drawer.querySelector('[data-close-cov-drawer]')?.addEventListener('click', () => {
                        drawer.hidden = true;
                        drawer.removeAttribute('data-drawer-key');
                    });
                } catch (err) {
                    if (cancelSignal.cancelled || !modal.isConnected || !drawer.isConnected) return;
                    if (drawer.getAttribute('data-drawer-key') !== key) return;
                    drawer.innerHTML = `<div class="wbo-preview-loading">读取失败：${esc(err?.message || err)}</div>`;
                }
            });
        });

        // On-demand 2-book entry diff -> opens unified full-width Entry Compare & Diff modal.
        // For characters bound to 3+ books, prompt a lightweight picker instead of silently slicing the first two.
        let openingDiffModal = false;
        const launchPairCompare = async (bookA, bookB, entriesA, entriesB, sameNameComparison = false) => {
            const pairs = await buildAlignedPairsForScanCompare(entriesA, entriesB);
            if (!modal.isConnected || cancelSignal.cancelled || gen !== renderGen) return;
            if (pairs.length === 0) {
                showToast('info', `「${bookA}」与「${bookB}」均为空书，暂无条目可对比`);
                return;
            }
            const { openEntryCompareDiffModal } = await import('./panel-stitch-diff.js');
            if (!modal.isConnected || cancelSignal.cancelled || gen !== renderGen) return;
            openEntryCompareDiffModal({
                pairs,
                initialIndex: 0,
                leftLabel: sameNameComparison ? `角色卡绑定 · ${bookA}` : bookA,
                rightLabel: sameNameComparison ? `同名未绑定 · ${bookB}` : bookB,
                leftKind: 'worldbook',
                rightKind: 'worldbook',
                leftName: bookA,
                rightName: bookB,
                defaultFilter: 'modified',
                notifyWhenAllIdentical: true,
                stack: true,
            });
        };
        const readAndComparePair = async (bookA, bookB, same) => {
            // The picker resolves two names first; no other books are materialized.
            const current = () => modal.isConnected && !cancelSignal.cancelled && gen === renderGen;
            const results = await readScanComparisonPair(bookA, bookB, { current });
            if (!current() || results.length !== 2) return;
            const failed = results.find(result => !result?.ok);
            if (failed || results.some(result => !result?.ok)) {
                showToast('error', failed?.error || '读取对比世界书失败');
                return;
            }
            await launchPairCompare(bookA, bookB, results[0].entries, results[1].entries, same);
        };
        const openMultiBookComparePicker = (charName, booksWithMeta) => {
            const [defaultA, defaultB] = selectDefaultCompareBooks(booksWithMeta);
            const optionHtml = (selectedName) => booksWithMeta.map((item) => {
                const roleLabel = sourceLabel(item.source);
                const selectedAttr = item.worldName === selectedName ? ' selected' : '';
                return `<option value="${esc(item.worldName)}"${selectedAttr}>${esc(item.worldName)}（${esc(roleLabel)}）</option>`;
            }).join('');
            const created = createSubModal('选择要对比的两本世界书', `
                <div class="wbo-cov-picker-body">
                    <label class="wbo-field">
                        <span class="wbo-label">左侧世界书</span>
                        <select class="wbo-select" data-cov-pick-left>${optionHtml(defaultA)}</select>
                    </label>
                    <label class="wbo-field">
                        <span class="wbo-label">右侧世界书</span>
                        <select class="wbo-select" data-cov-pick-right>${optionHtml(defaultB)}</select>
                    </label>
                    <p class="wbo-subtle-tip" data-cov-pick-warn hidden>请选择两本不同的世界书</p>
                </div>
                <div class="wbo-modal-footer wbo-footer-pair">
                    <button type="button" class="wbo-btn" data-cov-pick-cancel>取消</button>
                    <button type="button" class="wbo-btn wbo-btn-primary" data-cov-pick-ok>开始对比</button>
                </div>
            `, { small: true, autoHeight: true, stack: true });
            const pickOverlay = created?.overlay;
            const pickModal = created?.modal;
            if (!pickModal) return;
            const leftSel = pickModal.querySelector('[data-cov-pick-left]');
            const rightSel = pickModal.querySelector('[data-cov-pick-right]');
            const warnEl = pickModal.querySelector('[data-cov-pick-warn]');
            const okBtn = pickModal.querySelector('[data-cov-pick-ok]');
            const cancelBtn = pickModal.querySelector('[data-cov-pick-cancel]');
            const syncSameGuard = () => {
                const same = Boolean(leftSel?.value && leftSel.value === rightSel?.value);
                if (warnEl) warnEl.hidden = !same;
                if (okBtn) okBtn.disabled = same;
            };
            leftSel?.addEventListener('change', syncSameGuard);
            rightSel?.addEventListener('change', syncSameGuard);
            syncSameGuard();
            cancelBtn?.addEventListener('click', () => {
                if (pickOverlay?.isConnected) closeSubModal({ overlay: pickOverlay, force: true });
            });
            okBtn?.addEventListener('click', async () => {
                const bookA = leftSel?.value || '';
                const bookB = rightSel?.value || '';
                if (!bookA || !bookB || bookA === bookB) return;
                if (openingDiffModal) return;
                if (pickOverlay?.isConnected) closeSubModal({ overlay: pickOverlay, force: true });
                openingDiffModal = true;
                try {
                    await readAndComparePair(bookA, bookB, false);
                } catch (err) {
                    if (modal.isConnected && !cancelSignal.cancelled && gen === renderGen) showToast('error', `对比失败：${err?.message || err}`);
                } finally { openingDiffModal = false; }
            });
        };
        modal.querySelectorAll('[data-cov-diff]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                if (openingDiffModal) return;
                const rawJson = btn.getAttribute('data-cov-diff');
                if (!rawJson) return;
                let names = [];
                let sources = [];
                try { names = JSON.parse(rawJson); } catch { return; }
                try {
                    const rawSources = btn.getAttribute('data-cov-diff-sources');
                    if (rawSources) sources = JSON.parse(rawSources);
                } catch { sources = []; }
                if (!Array.isArray(names) || names.length < 2) return;
                const charName = btn.getAttribute('data-cov-diff-char') || '';
                const sameNameComparison = btn.hasAttribute('data-cov-same-compare');
                openingDiffModal = true;
                try {
                    if (names.length >= 3) {
                        const booksWithMeta = names.map((worldName, idx) => ({
                            worldName,
                            source: Array.isArray(sources) ? (sources[idx] || 'extra') : 'extra',
                        }));
                        openMultiBookComparePicker(charName, booksWithMeta);
                        return;
                    }
                    await readAndComparePair(names[0], names[1], sameNameComparison);
                } catch (err) {
                    if (!modal.isConnected || cancelSignal.cancelled || gen !== renderGen) return;
                    showToast('error', `对比失败：${err?.message || err}`);
                } finally {
                    openingDiffModal = false;
                }
            });
        });

        // On-demand embedded character_book vs local worldbook diff -> unified Entry Compare & Diff modal
        modal.querySelectorAll('[data-cov-emb-diff]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                if (openingDiffModal) return;
                const avatar = btn.getAttribute('data-cov-emb-diff') || '';
                const embWorld = btn.getAttribute('data-cov-emb-world') || '';
                if (!avatar || !embWorld) return;
                openingDiffModal = true;
                try {
                    const [charObj, localRes] = await Promise.all([
                        fetchFullCharacterOnDemand(avatar, { allowUnshallow: false }),
                        fetchWorldbookEntriesForStitch(embWorld),
                    ]);
                    if (!modal.isConnected || cancelSignal.cancelled || gen !== renderGen) return;
                    const embPreview = extractEmbeddedCharacterBookPreview(charObj, Infinity);
                    if (!embPreview || !Array.isArray(embPreview.entries)) {
                        showToast('warning', '未能读取该角色卡的内嵌世界书条目');
                        return;
                    }
                    if (!localRes.ok) {
                        showToast('error', localRes.error || `无法读取本地世界书「${embWorld}」`);
                        return;
                    }
                    const pairs = await buildAlignedPairsForScanCompare(embPreview.entries, localRes.entries);
                    if (!modal.isConnected || cancelSignal.cancelled || gen !== renderGen) return;
                    if (pairs.length === 0) {
                        showToast('info', `内嵌世界书与「${embWorld}」均为空书，暂无条目可对比`);
                        return;
                    }
                    const { openEntryCompareDiffModal } = await import('./panel-stitch-diff.js');
                    if (!modal.isConnected || cancelSignal.cancelled || gen !== renderGen) return;
                    openEntryCompareDiffModal({
                        pairs,
                        initialIndex: 0,
                        leftLabel: '角色卡内嵌世界书',
                        rightLabel: `本地世界书 · ${embWorld}`,
                        leftKind: 'worldbook',
                        rightKind: 'worldbook',
                        leftName: '',
                        rightName: embWorld,
                        defaultFilter: 'modified',
                        notifyWhenAllIdentical: true,
                        stack: true,
                    });
                } catch (err) {
                    if (!modal.isConnected || cancelSignal.cancelled || gen !== renderGen) return;
                    showToast('error', `对比失败：${err?.message || err}`);
                } finally {
                    openingDiffModal = false;
                }
            });
        });

        // Direct 1-click clear broken User Persona worldbook reference (missing file)
        modal.querySelectorAll('[data-cov-clear-persona]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const pid = btn.getAttribute('data-cov-clear-persona') || '';
                const worldName = btn.getAttribute('data-cov-persona-world') || '';
                const personaName = btn.getAttribute('data-cov-persona-name') || pid;
                if (!pid) return;
                if (!(await openConfirmDialog({
                    title: '清除失效绑定',
                    message: `确认清除 User 人设「${personaName}」对已缺失世界书「${worldName}」的绑定？`,
                    confirmText: '确认清除',
                    danger: true,
                }))) return;
                const tabKey = getActiveCovTabKey();
                const res = await unbindWorldbookFromPersona(pid, worldName);
                if (!res.ok) {
                    setStatus(`清除失败：${res.error || '未知错误'}`, 'error');
                    return;
                }
                await _callbacks.onRescan();
                showToast('success', `已清除 User 人设「${personaName}」的失效世界书绑定`);
                rerenderScanBody(tabKey, `已清除 User 人设「${personaName}」的失效世界书绑定`, 'success');
            });
        });

        // Only a live, exact avatar/book pair may use direct unbind. Orphan,
        // missing-book and persona cleanups keep their explicit confirmation.
        const unbindCoverageExtra = async ({ charKey, worldName, exactCharLoreName, requireOrphan, tabKey }) => {
            if (covActionBusy || !charKey || !worldName) return;
            covActionBusy = true;
            const callbacks = _callbacks;
            try {
                const live = !requireOrphan && getWorldNames().includes(worldName)
                    && getCharactersInMemory().some(card => card?.avatar === charKey && charaFileName(card.avatar) === (exactCharLoreName || charaFileName(charKey)));
                if (!live && !(await openConfirmDialog({
                    title: '解除附加世界书绑定',
                    message: `确认解除附加世界书「${worldName}」的绑定？\n（仅解除绑定，世界书文件不会被删除）`,
                    confirmText: '解除绑定', danger: true,
                }))) return;
                const res = await unbindExtraWorldbookFromChar(charKey, worldName, {
                    exactCharLoreName, requireOrphan, captureUndo: live, requireUndo: live,
                });
                if (!res.ok) { setStatus(`解除失败：${res.error || '未知错误'}`, 'error'); return; }
                await callbacks.onRescan();
                const message = `已解除附加世界书「${worldName}」的绑定`;
                if (modal.isConnected) rerenderScanBody(tabKey, message, 'success');
                if (res.undoBinding) showUndoBanner({ message, durationMs: 5000, onUndo: async () => {
                    if (_callbacks !== callbacks) return;
                    const undone = await restoreUnboundCharacterWorldbook(res.undoBinding, callbacks.getState().settings);
                    if (!undone?.ok) { showToast('warning', undone?.error || '绑定已变化，未覆盖新改动'); return; }
                    await callbacks.onRescan();
                    if (modal.isConnected) rerenderScanBody(tabKey);
                    showToast('success', '已恢复附加世界书绑定');
                } });
                else showToast(live ? 'warning' : 'success', live ? `${message}，未核对到可恢复版本` : message);
            } finally { covActionBusy = false; }
        };

        // Direct 1-click unbind extra worldbook (works for both Multi-book chars AND Orphan extras!)
        modal.querySelectorAll('[data-cov-unbind-extra]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const charKey = btn.getAttribute('data-cov-unbind-extra') || '';
                const exactCharLoreName = btn.getAttribute('data-cov-extra-key') || '';
                const requireOrphan = btn.getAttribute('data-cov-orphan-extra') === 'true';
                const worldName = btn.getAttribute('data-cov-world') || '';
                if (!charKey || !worldName) return;
                await unbindCoverageExtra({ charKey, worldName, exactCharLoreName, requireOrphan, tabKey: getActiveCovTabKey() });
            });
        });

        // Batch clear all orphan extra bindings
        modal.querySelector('#wbo-cov-clear-all-orphans')?.addEventListener('click', async () => {
            if (covActionBusy) return;
            const buttons = Array.from(modal.querySelectorAll('[data-cov-pane="orphan"] [data-cov-unbind-extra]'));
            if (buttons.length === 0) return;
            if (!(await openConfirmDialog({
                title: '清理残留附加绑定',
                message: `确认清理全部 ${buttons.length} 条已删角色的残留附加绑定？\n（仅解除绑定，世界书文件不会被删除）`,
                confirmText: '全部清理',
                danger: true,
            }))) return;
            covActionBusy = true;
            try {
                let cleared = 0;
                for (const b of buttons) {
                    if (!modal.isConnected) return;
                    const charKey = b.getAttribute('data-cov-unbind-extra') || '';
                    const exactCharLoreName = b.getAttribute('data-cov-extra-key') || '';
                    const worldName = b.getAttribute('data-cov-world') || '';
                    const res = await unbindExtraWorldbookFromChar(charKey, worldName, {
                        deferSave: true,
                        exactCharLoreName,
                        requireOrphan: true,
                    });
                    if (res.ok) cleared += 1;
                }
                if (!modal.isConnected) return;
                if (cleared > 0) {
                    saveSettings();
                }
                await _callbacks.onRescan();
                if (!modal.isConnected) return;
                showToast('success', `已清理 ${cleared} 条残留附加绑定`);
                rerenderScanBody('orphan', `已清理 ${cleared} 条残留附加绑定`, 'success');
            } finally {
                covActionBusy = false;
            }
        });

        // Direct 1-click clear broken primary worldbook reference (missing file)
        modal.querySelectorAll('[data-cov-clear-missing]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const avatar = btn.getAttribute('data-cov-clear-missing') || '';
                const charName = btn.getAttribute('data-cov-char-name') || avatar;
                const expectedPrimary = btn.getAttribute('data-cov-missing-world') || '';
                if (!avatar) return;
                if (!(await openConfirmDialog({
                    title: '清除失效绑定',
                    message: `确认清除角色「${charName}」上已失效的主世界书引用？`,
                    confirmText: '确认清除',
                    danger: true,
                }))) return;
                const tabKey = getActiveCovTabKey();
                const { settings } = _callbacks.getState();
                const res = await unbindPrimaryWorldbookFromChar(avatar, settings, {
                    expectedPrimary,
                    requireMissingWorldbook: true,
                });
                if (!res.ok) {
                    setStatus(`清除失败：${res.error || '未知错误'}`, 'error');
                    return;
                }
                await _callbacks.onRescan();
                showToast('success', `已清除「${charName}」的失效世界书绑定`);
                rerenderScanBody(tabKey, `已清除「${charName}」的失效世界书绑定`, 'success');
            });
        });

        modal.querySelectorAll('[data-cov-bind-avatar]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const worldName = btn.getAttribute('data-cov-bind-book');
                if (!worldName) return;
                const tabKey = getActiveCovTabKey();
                openCharacterBindingModal(worldName, {
                    suggestedAvatar: btn.getAttribute('data-cov-bind-avatar'),
                    onBound: () => { if (modal.isConnected) rerenderScanBody(tabKey); },
                    stack: true,
                });
            });
        });

        modal.querySelectorAll('[data-cov-delete-book]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const worldName = btn.getAttribute('data-cov-delete-book');
                if (!worldName) return;
                const tabKey = getActiveCovTabKey();
                void confirmAndDeleteWorldbooks([worldName], {
                    stack: true,
                    onComplete: ({ deleted }) => {
                        if (modal.isConnected && deleted.includes(worldName)) rerenderScanBody(tabKey, `已删除「${worldName}」`);
                    },
                });
            });
        });

        modal.querySelector('[data-cov-assign-all-char]')?.addEventListener('click', async () => {
            if (covActionBusy || !_callbacks) return;
            covActionBusy = true;
            try {
                const tabKey = getActiveCovTabKey();
                const { settings: curSettings, classification: curCls } = _callbacks.getState();
                const seenBooks = new Set();
                let moved = 0;
                curSettings.charBookOverrides ||= {};
                modal.querySelectorAll('[data-cov-assign-char]').forEach((itemBtn) => {
                    const worldName = itemBtn.getAttribute('data-cov-assign-char') || '';
                    if (!worldName || seenBooks.has(worldName) || ['__proto__', 'constructor', 'prototype'].includes(worldName)) return;
                    seenBooks.add(worldName);
                    const matchKind = itemBtn.getAttribute('data-cov-match-kind') || '';
                    const meta = curCls.byName.get(worldName);
                    const hasRealBinding = Boolean(
                        (meta?.charOwners || []).some((o) => o && o.source !== 'embedded'),
                    );
                    if (matchKind !== 'embedded' && hasRealBinding) {
                        delete curSettings.charBookOverrides[worldName];
                    } else {
                        curSettings.charBookOverrides[worldName] = 'include_in_char';
                    }
                    delete curSettings.assignments[worldName];
                    moved += 1;
                });
                if (moved === 0) return;
                await _callbacks.onMutation({ save: true });
                if (!modal.isConnected) return;
                showToast('success', `已将 ${moved} 本归入「角色书」`);
                rerenderScanBody(tabKey, `已将 ${moved} 本归入「角色书」`, 'success');
            } finally {
                covActionBusy = false;
            }
        });

        modal.querySelectorAll('[data-cov-assign-char]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const worldName = btn.getAttribute('data-cov-assign-char') || '';
                if (!worldName || ['__proto__', 'constructor', 'prototype'].includes(worldName) || !_callbacks) return;
                const matchKind = btn.getAttribute('data-cov-match-kind') || '';
                const tabKey = getActiveCovTabKey();
                const { settings: curSettings, classification: curCls } = _callbacks.getState();
                const meta = curCls.byName.get(worldName);
                const hasRealBinding = Boolean(
                    (meta?.charOwners || []).some((o) => o && o.source !== 'embedded'),
                );
                curSettings.charBookOverrides ||= {};
                if (matchKind !== 'embedded' && hasRealBinding) {
                    delete curSettings.charBookOverrides[worldName];
                } else {
                    curSettings.charBookOverrides[worldName] = 'include_in_char';
                }
                delete curSettings.assignments[worldName];
                await _callbacks.onMutation({ save: true });
                showToast('success', `已将「${worldName}」归入「角色书」`);
                rerenderScanBody(tabKey, `已将「${worldName}」归入「角色书」`, 'success');
            });
        });

        modal.querySelectorAll('[data-cov-import-rename]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const avatar = btn.getAttribute('data-cov-import-rename') || '';
                const charName = btn.getAttribute('data-cov-import-char') || avatar;
                if (!avatar || !_callbacks) return;
                const tabKey = getActiveCovTabKey();
                if (btn instanceof HTMLButtonElement) btn.disabled = true;
                setStatus(`正在为「${charName}」另存卡内世界书...`);
                try {
                    const { settings: curSettings } = _callbacks.getState();
                    const res = await importEmbeddedWorldbookForCharacter(avatar, {
                        renameOnConflict: true,
                        settings: curSettings,
                    });
                    if (res.status !== 'imported' || !res.name) {
                        const errMsg = res.status === 'nobook'
                            ? `角色「${charName}」没有可导入的卡内世界书`
                            : (res.error || '另存世界书失败');
                        setStatus(errMsg, 'error');
                        showToast('error', errMsg);
                        return;
                    }
                    await _callbacks.onRescan();
                    const msg = `已另存为「${res.name}」并绑定到当前角色`;
                    showToast('success', msg);
                    rerenderScanBody(tabKey, `${msg}（${charName}）`, 'success');
                } catch (err) {
                    const errMsg = `另存失败：${err?.message || err}`;
                    setStatus(errMsg, 'error');
                    showToast('error', errMsg);
                } finally {
                    if (btn instanceof HTMLButtonElement && btn.isConnected) btn.disabled = false;
                }
            });
        });

        modal.querySelectorAll('[data-jump-char]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const avatar = btn.getAttribute('data-jump-char');
                if (!avatar) return;
                cancelSignal.cancelled = true;
                closeSubModal({ all: true });
                closeManagerModal();
                const ok = await openCharacterByAvatar(avatar);
                if (!ok) showToast('warning', '未能定位该角色卡');
            });
        });

        modal.querySelectorAll('[data-jump-world]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const worldName = btn.getAttribute('data-jump-world');
                if (!worldName) return;
                const wrap = btn.closest('.wbo-cov-row-wrap');
                const drawer = wrap?.querySelector('.wbo-cov-drawer');
                if (!(drawer instanceof HTMLElement)) {
                    previewCache.delete(worldName);
                    openBookEntryBrowserModal(worldName, { stack: true });
                    return;
                }
                const key = `actions:${worldName}`;
                if (!drawer.hidden && drawer.getAttribute('data-drawer-key') === key) {
                    drawer.hidden = true;
                    drawer.removeAttribute('data-drawer-key');
                    return;
                }
                const roleText = btn.getAttribute('data-cov-role-text') || `世界书「${worldName}」`;
                const unbindKind = btn.getAttribute('data-cov-unbind-kind') || '';
                const unbindTarget = btn.getAttribute('data-cov-unbind-target') || '';
                const canUnbind = (unbindKind === 'extra' || unbindKind === 'persona') && unbindTarget;

                drawer.setAttribute('data-drawer-key', key);
                drawer.hidden = false;
                drawer.innerHTML = `
                    <div class="wbo-cov-action-strip">
                        <div class="wbo-cov-action-head">
                            <span class="wbo-cov-role-note">${esc(roleText)}</span>
                            <button type="button" class="wbo-link-btn" data-close-cov-drawer>收起</button>
                        </div>
                        <div class="wbo-cov-action-btns">
                            <button type="button" class="wbo-btn wbo-btn-soft-primary" data-cov-inplugin-edit="${esc(worldName)}">
                                <i class="fa-regular fa-pen-to-square"></i> 插件内查看/编辑条目
                            </button>
                            <button type="button" class="wbo-btn" data-cov-native-edit="${esc(worldName)}">
                                <i class="fa-solid fa-arrow-up-right-from-square"></i> 原生编辑器打开
                            </button>
                            ${canUnbind ? `
                                <button type="button" class="wbo-btn wbo-btn-danger-ghost" data-wbo-danger-role="inline-trigger" data-cov-strip-unbind="${esc(unbindKind)}" data-cov-strip-target="${esc(unbindTarget)}" data-cov-strip-extra-key="${esc(btn.getAttribute('data-cov-unbind-extra-key') || '')}" data-cov-strip-require-orphan="${btn.getAttribute('data-cov-unbind-require-orphan') === 'true' ? 'true' : 'false'}" data-cov-world="${esc(worldName)}">
                                    <i class="fa-solid fa-link-slash"></i> 直接解除此绑定
                                </button>
                            ` : ''}
                        </div>
                    </div>
                `;

                drawer.querySelector('[data-close-cov-drawer]')?.addEventListener('click', () => {
                    drawer.hidden = true;
                    drawer.removeAttribute('data-drawer-key');
                });
                drawer.querySelector('[data-cov-inplugin-edit]')?.addEventListener('click', () => {
                    const meta = _callbacks?.getState?.()?.classification?.byName?.get(worldName)
                        || { realName: worldName, primaryTitle: worldName };
                    previewCache.delete(worldName);
                    openBookEntryBrowserModal(meta, { stack: true });
                });
                drawer.querySelector('[data-cov-native-edit]')?.addEventListener('click', () => {
                    cancelSignal.cancelled = true;
                    closeSubModal({ all: true });
                    closeManagerModal();
                    if (!openWorldInNativeEditor(worldName)) {
                        showToast('warning', `未能打开世界书「${worldName}」`);
                    }
                });
                drawer.querySelector('[data-cov-strip-unbind]')?.addEventListener('click', async (ev) => {
                    const stripBtn = ev.currentTarget;
                    const kind = stripBtn?.getAttribute?.('data-cov-strip-unbind') || '';
                    const targetKey = stripBtn?.getAttribute?.('data-cov-strip-target') || '';
                    const exactCharLoreName = stripBtn?.getAttribute?.('data-cov-strip-extra-key') || '';
                    const requireOrphan = stripBtn?.getAttribute?.('data-cov-strip-require-orphan') === 'true';
                    if (!kind || !targetKey) return;
                    if (kind === 'extra') {
                        await unbindCoverageExtra({ charKey: targetKey, worldName, exactCharLoreName, requireOrphan, tabKey: getActiveCovTabKey() });
                        return;
                    }
                    if (kind !== 'persona') return;
                    const label = kind === 'persona' ? 'User 人设世界书绑定' : '附加世界书绑定';
                    if (!(await openConfirmDialog({
                        title: `解除${label}`,
                        message: `确认直接解除「${worldName}」的${label}？\n（仅解除绑定，世界书文件不会被删除）`,
                        confirmText: '解除绑定',
                        danger: true,
                    }))) return;
                    const tabKey = getActiveCovTabKey();
                    const res = await unbindWorldbookFromPersona(targetKey, worldName);
                    if (!res.ok) {
                        setStatus(`解除失败：${res.error || '未知错误'}`, 'error');
                        return;
                    }
                    await _callbacks.onRescan();
                    showToast('success', `已解除「${worldName}」的${label}`);
                    rerenderScanBody(tabKey, `已解除「${worldName}」的${label}`, 'success');
                });
            });
        });

        modal.querySelector('#wbo-scan-all-btn')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            const originalButtonHtml = btn instanceof HTMLButtonElement ? btn.innerHTML : '';
            let scanFailed = false;
            if (btn instanceof HTMLButtonElement) {
                btn.disabled = true;
                btn.innerHTML = '<i class="fa-solid fa-arrows-rotate fa-spin"></i> <span>正在扫描...</span>';
            }
            try {
            cancelSignal.cancelled = false;

            const prevState = _callbacks.getState();
            const prevChars = getCharactersInMemory();
            const prevWorldSet = new Set(getWorldNames([...prevState.classification.byName.keys()]));
            const prevCov = summarizeCharacterWorldCoverage({
                characters: prevChars,
                bindingMap: prevState.bindingMap || new Map(),
                worldNamesSet: prevWorldSet,
                cachedCharBindings: prevState.settings.cachedCharBindings,
                settings: prevState.settings,
            });
            const prevUnimported = findCardsWithUnimportedBooks({
                characters: prevChars,
                worldNamesSet: prevWorldSet,
                cachedCharBindings: prevState.settings.cachedCharBindings,
            });
            const prevSig = JSON.stringify([
                prevChars.length,
                prevState.classification.charCount,
                prevUnimported.length,
                prevCov.multiBookChars.length,
                prevCov.missingFileChars.length,
                prevCov.orphanExtraBooks.length,
                prevCov.sharedBooks.length,
                prevCov.embeddedNameMatches.length,
                (prevCov.unboundNameMatches || []).length,
                prevCov.unboundChars.length,
            ]);

            const { settings } = prevState;
            let scannedNewCount = 0;
            await _callbacks.withManualScan(async () => {
                if (cancelSignal.cancelled || !modal.isConnected) return;
                const targets = findUnscannedShallowCharacters(getCharactersInMemory(), settings.cachedCharBindings);
                if (!targets.length) {
                    setStatus('正在刷新角色绑定与附加世界书...');
                    return;
                }
                setStatus(`正在扫描 ${targets.length} 张未加载角色卡...`);
                const res = await scanShallowCharactersInBatches(targets, {
                    signal: cancelSignal,
                    onProgress: (done, total, currentName) => {
                        setStatus(`正在扫描 (${done}/${total})：${currentName}`);
                    },
                    onChunk(cards) {
                        settings.cachedCharBindings = updateCachedCharBindings(settings.cachedCharBindings, cards, { pruneDeleted: false }).cached;
                        saveSettings();
                    },
                });
                scannedNewCount = res.scanned.length;
            });

            if (cancelSignal.cancelled || !modal.isConnected) return;
            await _callbacks.onRescan();
            if (cancelSignal.cancelled || !modal.isConnected) return;
const body = modal.querySelector('.wbo-modal-body');
if (body && !cancelSignal.cancelled) {
    const savedScanScroll = captureScanScrollForRerender();
    const activeScanTab = modal.querySelector('[data-cov-tab].is-active')?.getAttribute('data-cov-tab') || '';
    body.innerHTML = renderModalBody();
    bindHandlers();
    if (activeScanTab) modal.querySelector(`[data-cov-tab="${CSS.escape(activeScanTab)}"]`)?.click();
                const latest = _callbacks.getState();
                const latestChars = getCharactersInMemory();
                const latestWorldSet = new Set(getWorldNames([...latest.classification.byName.keys()]));
                const latestCov = summarizeCharacterWorldCoverage({
                    characters: latestChars,
                    bindingMap: latest.bindingMap || new Map(),
                    worldNamesSet: latestWorldSet,
                    cachedCharBindings: latest.settings.cachedCharBindings,
                    settings: latest.settings,
                });
                const latestPersona = summarizePersonaWorldBindings({
                    powerUserSettings: getPowerUserSettings(),
                    worldNamesSet: latestWorldSet,
                    bindingMap: latest.bindingMap || new Map(),
                });
                const latestUnimported = findCardsWithUnimportedBooks({
                    characters: latestChars,
                    worldNamesSet: latestWorldSet,
                    cachedCharBindings: latest.settings.cachedCharBindings,
                });
                const nextSig = JSON.stringify([
                    latestChars.length,
                    latest.classification.charCount,
                    latestUnimported.length,
                    latestCov.multiBookChars.length,
                    latestCov.missingFileChars.length,
                    latestCov.orphanExtraBooks.length,
                    latestCov.sharedBooks.length,
                    latestCov.embeddedNameMatches.length,
                    (latestCov.unboundNameMatches || []).length,
                    latestCov.unboundChars.length,
                ]);
                const hasChanges = scannedNewCount > 0 || prevSig !== nextSig;
                const personaCount = Object.keys(getPowerUserSettings()?.personas || {}).length;
                const anomalyCount = latestCov.multiBookChars.length
                    + latestCov.missingFileChars.length
                    + latestCov.orphanExtraBooks.length
                    + latestCov.sharedBooks.length
                    + latestPersona.anomalyCount;
                const now = new Date();
                const hhmmss = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
                const summaryMsg = hasChanges
                    ? `${hhmmss} 扫描完成：共 ${latestChars.length} 张角色卡、${latest.classification.charCount} 本绑定书（待处理 ${anomalyCount} 项）`
                    : `${hhmmss} 已重新扫描，暂无新增变动（共 ${latestChars.length} 张角色卡、${latest.classification.charCount} 本绑定书）`;

                const nextStatus = modal.querySelector('#wbo-scan-status');
                const nextScanBtn = modal.querySelector('#wbo-scan-all-btn');
                if (nextStatus instanceof HTMLElement) {
                    nextStatus.textContent = summaryMsg;
                    nextStatus.className = 'wbo-ai-status is-success wbo-scan-top-status';
                    nextStatus.hidden = false;
                }
                if (nextScanBtn instanceof HTMLButtonElement) {
                    const restoreLabel = nextScanBtn.textContent || '重新扫描角色卡';
                    nextScanBtn.textContent = hasChanges ? '✓ 扫描完成' : '✓ 无新增变动';
                    setTimeout(() => {
                        if (nextScanBtn.isConnected) {
                            nextScanBtn.textContent = restoreLabel;
                        }
                    }, 2200);
                }
showToast(
    'success',
                    hasChanges
                        ? `扫描完成：已更新 ${latestChars.length} 张角色卡绑定状态`
    : '✓ 已重新扫描，未发现新增变动',
);
    restoreScanScrollForRerender(savedScanScroll);
}
            } catch (error) {
                scanFailed = true;
                if (modal.isConnected) {
                    setStatus(`扫描失败：${error?.message || error}`, 'error');
                    showToast('error', `扫描失败：${error?.message || error}`);
                }
            } finally {
                if (modal.isConnected) {
                    const currentButton = modal.querySelector('#wbo-scan-all-btn');
                    if (currentButton instanceof HTMLButtonElement) {
                        currentButton.disabled = false;
                        if (scanFailed) currentButton.innerHTML = originalButtonHtml;
                    }
                }
            }
        });

        modal.querySelector('#wbo-import-selected-books-btn')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            if (btn instanceof HTMLButtonElement) btn.disabled = true;

            const avatars = Array.from(modal.querySelectorAll('.wbo-import-book-check:checked')).map((el) => el.value);
            if (avatars.length === 0) {
                setStatus('请先勾选要导入的世界书', true);
                if (btn instanceof HTMLButtonElement) btn.disabled = false;
                return;
            }

            let imported = 0;
            let savedWithoutBinding = 0;
            let skipped = 0;
            let failed = 0;
            const knownNames = new Set(getWorldNames());

            for (let i = 0; i < avatars.length; i += 1) {
                if (cancelSignal.cancelled || !modal.isConnected) break;
                setStatus(`正在导入 (${i + 1}/${avatars.length})...`);
                const res = await importEmbeddedWorldbookForCharacter(avatars[i], {
                    worldNamesSet: knownNames,
                    deferRefresh: true,
                });
                if (res.status === 'imported') {
                    imported += 1;
                    if (res.name) knownNames.add(res.name);
                } else if (res.saved) {
                    savedWithoutBinding += 1;
                    if (res.name) knownNames.add(res.name);
                } else if (res.status === 'exists' || res.status === 'nobook') {
                    skipped += 1;
                } else {
                    failed += 1;
                }
            }
            if (imported > 0 || savedWithoutBinding > 0) {
                await flushWorldInfoListRefresh();
            }
            if (cancelSignal.cancelled || !modal.isConnected) return;
            await _callbacks.onRescan();
            if (cancelSignal.cancelled || !modal.isConnected) return;
const body = modal.querySelector('.wbo-modal-body');
if (body) {
    const savedScanScroll = captureScanScrollForRerender();
    const activeScanTab = modal.querySelector('[data-cov-tab].is-active')?.getAttribute('data-cov-tab') || '';
    body.innerHTML = renderModalBody();
    bindHandlers();
    if (activeScanTab) modal.querySelector(`[data-cov-tab="${CSS.escape(activeScanTab)}"]`)?.click();
                const nextStatus = modal.querySelector('#wbo-scan-status');
                if (nextStatus) {
        nextStatus.textContent = `导入完成：成功 ${imported} 本，跳过 ${skipped} 本${savedWithoutBinding ? `，已保存但未确认绑定 ${savedWithoutBinding} 本` : ''}${failed > 0 ? `，失败 ${failed} 本` : ''}。`;
    }
    restoreScanScrollForRerender(savedScanScroll);
}
            if (savedWithoutBinding > 0) {
                showToast('warning', `${savedWithoutBinding} 本世界书已保存，但未能确认角色绑定，请检查当前绑定。`);
            } else if (imported > 0) {
                showToast('success', `已导入 ${imported} 本角色书`);
            }
        });
    };

    bindHandlers();
}

export { openScanAndImportModal };
