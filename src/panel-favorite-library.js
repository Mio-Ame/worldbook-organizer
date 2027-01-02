import {
    listFavoriteLibraryEntries,
    syncFavoriteStoreWithSettings,
    prepareFavoriteEntriesWrite,
    writeFavoriteEntriesToWorldbook,
    undoFavoriteEntriesWrite,
} from './favorite-store.js';
import {
    isInternalPluginWorldbook,
    moveFavoriteEntryToGroup,
    removeFavoriteEntryById,
} from './core/entry-favorites.js';
import { copyTextToClipboard, getWorldNames, saveSettings, showToast } from './host.js';
import { _callbacks, closeSubModal, createSubModal, esc, openConfirmDialog, showUndoBanner } from './panel-window.js';
import { createPagedList } from './chunked-dom-sync.js';
import { wboIcon } from './icons.js';
import { loadWorkbenchStyles } from './workbench-styles.js';
import {
    createEntryPreviewController,
    renderEntryPreviewCardHtml,
} from './entry-preview-card.js';

export const FAVORITE_LIBRARY_PAGE_SIZE = 30;

export async function openFavoriteLibraryModal({ stack = true } = {}) {
    if (!_callbacks) return;
    if (!await loadWorkbenchStyles('favorites')) return;
    if (!_callbacks) return;

    const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
    let previewCtrl = null;
    let searchTimer = 0;
    let detachTargetPicker = null;
    const pager = createPagedList({ pageSize: 25 });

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
                    <span class="wbo-tag">目标书</span>
                    <select class="wbo-select" data-fav-lib-target-book aria-label="选择写入目标世界书">
                        <option value="">请选择目标世界书…</option>
                        ${worldOptions.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}
                    </select>
                </label>
            </div>
            <div class="wbo-fav-lib-groups" data-fav-lib-groups></div>
            <div class="wbo-fav-lib-list" data-fav-lib-list>
                <p class="wbo-empty-state">正在读取条目收藏库…</p>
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
            detachTargetPicker?.();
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
    // Reuse the same search/group picker as the stitch worldbook selector;
    // ordinary native selection remains usable when enhancement is unavailable.
    const installNativeTargetSearch = () => {
        if (!overlay.isConnected || !targetBookSelect || targetBookSelect.dataset.wboGroupedControl === '1') return;
        const input = document.createElement('input');
        input.type = 'search'; input.className = 'wbo-input'; input.placeholder = '搜索目标书或分组';
        input.setAttribute('aria-label', input.placeholder);
        targetBookSelect.parentElement.parentElement.after(input);
        const classification = _callbacks?.getState?.()?.classification;
        const rebuildNativeOptions = () => {
            const q = input.value.trim().toLowerCase(), selected = targetBookSelect.value;
            const groups = new Map();
            for (const name of worldOptions) {
                const meta = classification?.byName?.get(name);
                const label = meta?.groupName || '未分组';
                if (name !== selected && ![name, label, meta?.primaryTitle].join(' ').toLowerCase().includes(q)) continue;
                if (!groups.has(label)) groups.set(label, []);
                groups.get(label).push(name);
            }
            const fragment = document.createDocumentFragment();
            fragment.append(new Option('选择目标世界书', ''));
            for (const [label, names] of groups) {
                const group = document.createElement('optgroup'); group.label = label;
                for (const name of names) group.append(new Option(name, name));
                fragment.append(group);
            }
            targetBookSelect.replaceChildren(fragment);
            targetBookSelect.value = selected;
        };
        input.addEventListener('input', rebuildNativeOptions);
        rebuildNativeOptions();
    };
    void import('./native-filter/grouped-select-control.js').then(({ attachGroupedSelectControl, detachGroupedSelectControl }) => {
        if (!overlay.isConnected || !targetBookSelect) return;
        attachGroupedSelectControl(targetBookSelect, { placeholder: '选择目标世界书', collapseCharByDefault: false });
        detachTargetPicker = () => detachGroupedSelectControl(targetBookSelect);
        installNativeTargetSearch();
    }).catch(installNativeTargetSearch);

    let allItems = [];
    let allGroups = [];
    let itemsById = new Map();
    let activeGroupId = '__all__';
    let query = '';
    let writeBusy = false;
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
        previewCtrl?.resetCache();
        const visible = getVisibleItems();
        if (!visible.length) {
            listEl.innerHTML = `<p class="wbo-empty-state">${allItems.length ? '当前筛选条件下没有匹配的收藏条目。' : '还没有收藏条目，可在条目列表点击星标收藏。'}</p>`;
            return;
        }
        const slice = pager.slice('favorite-library', visible, JSON.stringify([activeGroupId, query]));
        listEl.innerHTML = slice.map(renderItemCardHtml).join('') + pager.render('favorite-library');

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
                if (!loaded.ok) { showToast('error', loaded.error || '读取正文失败'); return; }
                const ok = await copyTextToClipboard(loaded.text);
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
                if (writeBusy) return;
                writeBusy = true;
                if (button) button.disabled = true;
                const entries = [item.rawEntry || item];
                try {
                    const prepared = await prepareFavoriteEntriesWrite({ entries, targetWorldbook, signal: abortCtrl?.signal });
                    if (!overlay.isConnected) return;
                    if (!prepared.ok) { showToast('error', prepared.error); return; }
                    if (!prepared.addedCount) { showToast('info', '目标书已有相同正文，本次没有写入'); return; }
                    const message = '目标世界书：' + targetWorldbook + '。新增 ' + prepared.addedCount + ' 条。'
                        + (prepared.sameNames.length ? '存在同名条目：' + prepared.sameNames.join('、') + '，仅新增副本，不覆盖原条目。' : '不覆盖原条目。')
                        + (prepared.similarNames.length ? '疑似高度相似：' + prepared.similarNames.join('、') + '，保留副本。' : '')
                        + (prepared.duplicates.length ? '跳过重复正文 ' + prepared.duplicates.length + ' 条。' : '');
                    const confirmed = await openConfirmDialog({ title: '确认写入收藏条目', message, confirmText: '确认新增', dismissValue: false });
                    if (!confirmed || !overlay.isConnected) return;
                    if (targetBookSelect.value !== targetWorldbook || itemsById.get(recordId) !== item) {
                        showToast('warning', '目标或收藏已变化，请重新确认'); return;
                    }
                    const res = await writeFavoriteEntriesToWorldbook({ entries, targetWorldbook, prepared,
                        allowSameName: true, signal: abortCtrl?.signal });
                    if (res?.ok && res.addedCount > 0) {
                        showUndoBanner({ message: '已向《' + targetWorldbook + '》新增 ' + res.addedCount + ' 条',
                            onUndo: async () => {
                                const undone = await undoFavoriteEntriesWrite(res.undo);
                                showToast(undone.ok ? 'success' : 'warning', undone.ok ? '已撤销 ' + undone.removedCount + ' 条' : undone.error);
                            } });
                    } else if (overlay.isConnected) {
                        showToast(res?.ok ? 'info' : 'error', res?.ok ? '没有新增条目' : res?.error || '写入目标世界书失败');
                    }
                } finally {
                    writeBusy = false;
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
            pager.reset('favorite-library');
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
        pager.reset('favorite-library');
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
        pager.reset('favorite-library');
        renderGroups();
        renderList();
    });

    pager.bind(listEl, () => { renderList(); listEl.scrollTop = 0; });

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
