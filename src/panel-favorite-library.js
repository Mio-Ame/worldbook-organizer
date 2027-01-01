import {
    listFavoriteLibraryEntries,
    syncFavoriteStoreWithSettings,
    writeFavoriteEntriesToWorldbook,
} from './favorite-store.js';
import {
    isInternalPluginWorldbook,
    moveFavoriteEntryToGroup,
    removeFavoriteEntryById,
} from './core/entry-favorites.js';
import { getWorldNames, saveSettings, showToast } from './host.js';
import { _callbacks, closeSubModal, createSubModal, esc } from './panel-window.js';
import { wboIcon } from './icons.js';
import { loadWorkbenchStyles } from './workbench-styles.js';
import {
    createEntryPreviewController,
    renderEntryPreviewCardHtml,
} from './entry-preview-card.js';

export const FAVORITE_LIBRARY_PAGE_SIZE = 30;

async function copyFavoriteText(text) {
    const content = String(text ?? '');
    try {
        if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(content);
            return true;
        }
    } catch { /* fallback below */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = content;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return Boolean(ok);
    } catch {
        return false;
    }
}

export async function openFavoriteLibraryModal({ stack = true } = {}) {
    if (!_callbacks) return;
    await loadWorkbenchStyles();
    if (!_callbacks) return;

    const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
    let previewCtrl = null;
    let searchTimer = 0;

    const worldOptions = getWorldNames()
        .filter((name) => name && !isInternalPluginWorldbook(name));

    const { modal, overlay } = createSubModal('条目收藏库', `
        <div class="wbo-fav-lib-body">
            <div class="wbo-fav-lib-toolbar">
                <input type="search" class="wbo-input" data-fav-lib-search placeholder="搜索标题、关键词或正文…" autocomplete="off" spellcheck="false">
                <button type="button" class="wbo-btn wbo-btn-sm" data-fav-lib-refresh title="刷新收藏库">${wboIcon('refresh-cw', 13)}<span>刷新</span></button>
            </div>
            <div class="wbo-fav-lib-target-bar">
                <label class="wbo-fav-lib-target-label">
                    <span>写入目标书</span>
                    <select class="wbo-select" data-fav-lib-target-book aria-label="选择写入目标世界书">
                        <option value="">请选择目标世界书…</option>
                        ${worldOptions.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}
                    </select>
                </label>
            </div>
            <div class="wbo-fav-lib-groups" data-fav-lib-groups></div>
            <div class="wbo-fav-lib-list" data-fav-lib-list>
                <p class="wbo-subtle-tip">正在读取条目收藏库…</p>
            </div>
        </div>
        <div class="wbo-modal-footer wbo-pinned-footer">
            <button type="button" class="wbo-btn wbo-btn-primary" data-fav-lib-open-stitch>在缝合中打开</button>
        </div>
    `, {
        pinnedLayout: true,
        stack,
        onCleanup: () => {
            if (searchTimer) {
                clearTimeout(searchTimer);
                searchTimer = 0;
            }
            previewCtrl?.dispose();
            abortCtrl?.abort();
        },
    });

    const searchInput = modal.querySelector('[data-fav-lib-search]');
    const refreshBtn = modal.querySelector('[data-fav-lib-refresh]');
    const targetBookSelect = modal.querySelector('[data-fav-lib-target-book]');
    const groupsEl = modal.querySelector('[data-fav-lib-groups]');
    const listEl = modal.querySelector('[data-fav-lib-list]');
    const openStitchBtn = modal.querySelector('[data-fav-lib-open-stitch]');

    let allItems = [];
    let allGroups = [];
    let itemsById = new Map();
    let activeGroupId = '__all__';
    let query = '';
    let visibleLimit = FAVORITE_LIBRARY_PAGE_SIZE;
    let isComposing = false;
    let busy = false;

    const rebuildGroupCounts = () => {
        const countByGroup = new Map();
        for (const item of allItems) {
            const gid = String(item.groupId ?? '');
            countByGroup.set(gid, (countByGroup.get(gid) || 0) + 1);
        }
        allGroups = allGroups.map((g) => ({
            ...g,
            count: countByGroup.get(String(g.id ?? '')) || 0,
        }));
    };

    const getVisibleItems = () => {
        const needle = query.trim().toLowerCase();
        return allItems.filter((item) => {
            if (activeGroupId !== '__all__' && String(item.groupId ?? '') !== activeGroupId) return false;
            if (!needle) return true;
            const hay = `${item.title}\n${(item.keys || []).join(' ')}\n${item.content || ''}`.toLowerCase();
            return hay.includes(needle);
        });
    };

    const renderGroups = () => {
        const pills = [
            `<button type="button" class="wbo-pill wbo-stitch-status-pill${activeGroupId === '__all__' ? ' is-active' : ''}" data-fav-lib-group="__all__">全部 (${allItems.length})</button>`,
            ...allGroups.map((g) => `<button type="button" class="wbo-pill wbo-stitch-status-pill${activeGroupId === g.id ? ' is-active' : ''}" data-fav-lib-group="${esc(g.id)}">${esc(g.name)} (${g.count})</button>`),
        ];
        groupsEl.innerHTML = pills.join('');
    };

    const buildGroupSelectHtml = (item) => {
        if (allGroups.length <= 1) return '';
        const options = allGroups.map((g) => `<option value="${esc(g.id)}"${String(item.groupId ?? '') === String(g.id ?? '') ? ' selected' : ''}>${esc(g.name)}</option>`).join('');
        return `<select class="wbo-select wbo-fav-lib-move-select" data-fav-lib-move-group="${esc(item.id)}" aria-label="移动收藏分组" title="移动收藏分组">${options}</select>`;
    };

    const renderItemCardHtml = (item) => {
        const keysText = Array.isArray(item.keys) && item.keys.length ? item.keys.join('、') : '无关键词';
        const groupName = allGroups.find((g) => String(g.id ?? '') === String(item.groupId ?? ''))?.name || '未分组';
        return renderEntryPreviewCardHtml({
            recordId: item.id,
            title: item.title || '（无标题）',
            subtitle: `关键词：${keysText}`,
            badges: [groupName],
            summary: item.content || '',
            className: 'wbo-fav-lib-item',
            extraControlsHtml: buildGroupSelectHtml(item),
            actions: [
                { id: 'copy', label: '复制正文' },
                { id: 'write', label: '写入目标书', softPrimary: true },
                { id: 'unfavorite', label: '取消收藏', danger: true },
            ],
        });
    };

    const renderList = () => {
        const visible = getVisibleItems();
        if (!visible.length) {
            listEl.innerHTML = `<p class="wbo-subtle-tip">${allItems.length ? '当前筛选条件下没有匹配的收藏条目。' : '还没有收藏条目，可在条目列表点击星标收藏。'}</p>`;
            return;
        }
        const slice = visible.slice(0, visibleLimit);
        const remaining = visible.length - slice.length;
        const moreBtn = remaining > 0
            ? `<div class="wbo-epc-more-wrap"><button type="button" class="wbo-btn wbo-btn-sm" data-fav-lib-load-more>加载更多（还有 ${remaining} 条）</button></div>`
            : '';
        listEl.innerHTML = slice.map(renderItemCardHtml).join('') + moreBtn;
    };

    previewCtrl = createEntryPreviewController({
        container: listEl,
        loadText: async (recordId, signal) => {
            if (signal?.aborted) return '';
            const item = itemsById.get(recordId);
            return item ? String(item.content ?? '') : '';
        },
        onAction: async ({ recordId, actionId, button, loadText }) => {
            const item = itemsById.get(recordId);
            if (!item || !overlay.isConnected) return;

            if (actionId === 'copy') {
                const loaded = await loadText(abortCtrl?.signal);
                if (!overlay.isConnected || loaded.aborted) return;
                const ok = await copyFavoriteText(loaded.text);
                showToast(ok ? 'success' : 'warning', ok ? '已复制收藏条目正文' : '复制失败，请展开后手动复制');
                return;
            }

            if (actionId === 'write') {
                const targetWorldbook = String(targetBookSelect?.value ?? '').trim();
                if (!targetWorldbook) {
                    showToast('warning', '请先在上方选择要写入的目标世界书');
                    targetBookSelect?.focus?.();
                    return;
                }
                if (button) button.disabled = true;
                try {
                    const res = await writeFavoriteEntriesToWorldbook({
                        entries: [item.rawEntry || item],
                        targetWorldbook,
                    });
                    if (!overlay.isConnected) return;
                    if (res?.ok) {
                        showToast('success', `已将「${item.title || '收藏条目'}」写入「${targetWorldbook}」`);
                    } else {
                        showToast('error', res?.error || '写入目标世界书失败');
                    }
                } finally {
                    if (overlay.isConnected && button) button.disabled = false;
                }
                return;
            }

            if (actionId === 'unfavorite') {
                const settings = _callbacks?.getState?.()?.settings;
                if (!settings) return;
                if (button) button.disabled = true;
                const prevSnapshot = Array.isArray(settings.favoriteEntries) ? [...settings.favoriteEntries] : [];
                try {
                    const removed = removeFavoriteEntryById(settings, recordId);
                    if (!removed) return;
                    const syncRes = await syncFavoriteStoreWithSettings(settings, { signal: abortCtrl?.signal });
                    if (!overlay.isConnected) return;
                    if (!syncRes?.ok) {
                        settings.favoriteEntries = prevSnapshot;
                        showToast('error', syncRes?.error || '取消收藏失败，已恢复原状态');
                        return;
                    }
                    allItems = allItems.filter((it) => it.id !== recordId);
                    itemsById.delete(recordId);
                    previewCtrl.resetCache(recordId);
                    rebuildGroupCounts();
                    renderGroups();
                    renderList();
                    showToast('success', `已取消收藏「${item.title || '条目'}」`);
                } finally {
                    if (overlay.isConnected && button) button.disabled = false;
                }
            }
        },
    });

    const loadLibrary = async (force = false) => {
        busy = true;
        refreshBtn.disabled = true;
        try {
            const settings = _callbacks?.getState?.()?.settings || {};
            const res = await listFavoriteLibraryEntries({ settings, force, signal: abortCtrl?.signal });
            if (!overlay.isConnected) return;
            if (!res?.ok) {
                allItems = [];
                allGroups = [];
                itemsById = new Map();
                showToast('error', res?.error || '读取条目收藏库失败，请稍后重试');
            } else {
                allItems = Array.isArray(res.items) ? res.items : [];
                allGroups = Array.isArray(res.groups) ? res.groups : [];
                itemsById = new Map(allItems.map((it) => [it.id, it]));
            }
            previewCtrl.resetCache();
            visibleLimit = FAVORITE_LIBRARY_PAGE_SIZE;
            renderGroups();
            renderList();
        } catch (err) {
            if (!overlay.isConnected) return;
            showToast('error', `读取失败：${String(err?.message || err || '未知错误')}`);
        } finally {
            busy = false;
            if (overlay.isConnected) refreshBtn.disabled = false;
        }
    };

    const applySearch = () => {
        query = searchInput.value || '';
        visibleLimit = FAVORITE_LIBRARY_PAGE_SIZE;
        renderList();
    };

    searchInput.addEventListener('compositionstart', () => {
        isComposing = true;
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = 0;
        }
    });
    searchInput.addEventListener('compositionend', () => {
        isComposing = false;
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = 0;
        }
        applySearch();
    });
    searchInput.addEventListener('input', (ev) => {
        if (isComposing || ev?.isComposing) return;
        if (searchTimer) clearTimeout(searchTimer);
        if (!searchInput.value) {
            searchTimer = 0;
            applySearch();
            return;
        }
        searchTimer = setTimeout(() => {
            searchTimer = 0;
            applySearch();
        }, 120);
    });

    groupsEl.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-fav-lib-group]');
        if (!btn) return;
        activeGroupId = btn.getAttribute('data-fav-lib-group') ?? '__all__';
        visibleLimit = FAVORITE_LIBRARY_PAGE_SIZE;
        renderGroups();
        renderList();
    });

    listEl.addEventListener('click', (ev) => {
        const moreBtn = ev.target.closest('[data-fav-lib-load-more]');
        if (!moreBtn) return;
        visibleLimit += FAVORITE_LIBRARY_PAGE_SIZE;
        renderList();
    });

    listEl.addEventListener('change', (ev) => {
        const sel = ev.target;
        if (!(sel instanceof HTMLSelectElement) || !sel.hasAttribute('data-fav-lib-move-group')) return;
        const recordId = sel.getAttribute('data-fav-lib-move-group') ?? '';
        const nextGroupId = sel.value ?? '';
        const settings = _callbacks?.getState?.()?.settings;
        const item = itemsById.get(recordId);
        if (!settings || !item) return;
        const moved = moveFavoriteEntryToGroup(settings, recordId, nextGroupId);
        if (!moved) return;
        item.groupId = nextGroupId;
        saveSettings();
        rebuildGroupCounts();
        renderGroups();
        renderList();
        const groupName = allGroups.find((g) => String(g.id ?? '') === nextGroupId)?.name || '未分组';
        showToast('success', `已移至「${groupName}」`);
    });

    refreshBtn.addEventListener('click', () => {
        if (!busy) void loadLibrary(true);
    });

    openStitchBtn.addEventListener('click', async () => {
        previewCtrl?.dispose();
        abortCtrl?.abort();
        closeSubModal({ overlay });
        const { openWorldbookStitchModal } = await import('./panel-stitch.js');
        openWorldbookStitchModal({ leftKind: 'favorites', stack: true });
    });

    void loadLibrary(false);
}
