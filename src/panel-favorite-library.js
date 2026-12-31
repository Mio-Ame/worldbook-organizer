import * as favoriteStore from './favorite-store.js';
import { getWorldNames, showToast } from './host.js';
import { _callbacks, closeSubModal, createSubModal, esc } from './panel-window.js';
import { wboIcon } from './icons.js';

function normalizeFallbackItems(settings, lookup) {
    const rawFavs = Array.isArray(settings?.favoriteEntries) ? settings.favoriteEntries : [];
    const rawGroups = Array.isArray(settings?.favoriteEntryGroups) ? settings.favoriteEntryGroups : [];
    const items = rawFavs.map((fav) => {
        const id = String(fav?.id ?? '').trim();
        const storeUid = fav?.storeUid !== undefined && fav?.storeUid !== null ? String(fav.storeUid).trim() : '';
        const body = (storeUid && lookup?.byStoreUid?.get(storeUid))
            || (id && lookup?.byFavId?.get(id))
            || String(fav?.content ?? '');
        const keys = Array.isArray(fav?.keys)
            ? fav.keys.map((k) => String(k ?? '').trim()).filter(Boolean)
            : (Array.isArray(fav?.key) ? fav.key.map((k) => String(k ?? '').trim()).filter(Boolean) : []);
        return {
            id,
            groupId: String(fav?.groupId ?? ''),
            title: String(fav?.title || fav?.comment || '未命名条目'),
            keys,
            content: body,
            rawEntry: fav,
        };
    }).filter((item) => item.id);

    const countByGroup = new Map();
    for (const item of items) {
        countByGroup.set(item.groupId, (countByGroup.get(item.groupId) || 0) + 1);
    }
    const groups = [
        { id: '', name: '未分组', count: countByGroup.get('') || 0 },
        ...rawGroups.map((g) => ({
            id: String(g?.id ?? ''),
            name: String(g?.name || '未命名分组'),
            count: countByGroup.get(String(g?.id ?? '')) || 0,
        })).filter((g) => g.id),
    ];
    return { ok: true, items, groups };
}

async function fetchLibrarySnapshot(settings, { force = false, signal } = {}) {
    if (typeof favoriteStore.listFavoriteLibraryEntries === 'function') {
        return favoriteStore.listFavoriteLibraryEntries({ settings, force, signal });
    }
    const res = await favoriteStore.loadFavoriteStoreOnDemand({ force, signal });
    if (!res?.ok) return { ok: false, items: [], groups: [], error: '读取条目收藏库失败' };
    return normalizeFallbackItems(settings, res.lookup);
}

export function openFavoriteLibraryModal({ stack = true } = {}) {
    if (!_callbacks) return;
    const worldNames = getWorldNames().slice().sort((a, b) => a.localeCompare(b));
    const { modal, overlay } = createSubModal('条目收藏库', `
        <div class="wbo-fav-lib-body">
            <p class="wbo-subtle-tip">收藏的常用条目可跨世界书复用，勾选条目并选择目标世界书即可直接写入。</p>
            <div class="wbo-fav-lib-toolbar">
                <input type="search" class="wbo-input" data-fav-lib-search placeholder="搜索标题、关键词或正文…" autocomplete="off" spellcheck="false">
                <button type="button" class="wbo-btn wbo-btn-sm" data-fav-lib-select-all>全选当前</button>
                <button type="button" class="wbo-btn wbo-btn-sm" data-fav-lib-refresh title="刷新收藏库">${wboIcon('refresh-cw', 13)}<span>刷新</span></button>
            </div>
            <div class="wbo-fav-lib-groups" data-fav-lib-groups></div>
            <div class="wbo-fav-lib-list" data-fav-lib-list>
                <p class="wbo-subtle-tip">正在读取条目收藏库…</p>
            </div>
            <div class="wbo-fav-lib-writebar">
                <select class="wbo-select" data-fav-lib-target aria-label="选择目标世界书">
                    <option value="">${worldNames.length ? '选择要写入的目标世界书' : '当前没有可用世界书'}</option>
                    ${worldNames.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}
                </select>
                <button type="button" class="wbo-btn wbo-btn-primary" data-fav-lib-write disabled>写入目标世界书</button>
            </div>
            <p role="status" class="wbo-subtle-tip" data-fav-lib-status hidden></p>
        </div>
        <div class="wbo-modal-footer wbo-pinned-footer">
            <button type="button" class="wbo-btn" data-fav-lib-close>关闭</button>
        </div>
    `, { pinnedLayout: true, stack });

    const searchInput = modal.querySelector('[data-fav-lib-search]');
    const selectAllBtn = modal.querySelector('[data-fav-lib-select-all]');
    const refreshBtn = modal.querySelector('[data-fav-lib-refresh]');
    const groupsEl = modal.querySelector('[data-fav-lib-groups]');
    const listEl = modal.querySelector('[data-fav-lib-list]');
    const targetSelect = modal.querySelector('[data-fav-lib-target]');
    const writeBtn = modal.querySelector('[data-fav-lib-write]');
    const statusEl = modal.querySelector('[data-fav-lib-status]');
    const closeBtn = modal.querySelector('[data-fav-lib-close]');

    let allItems = [];
    let allGroups = [];
    let activeGroupId = '__all__';
    let query = '';
    let busy = false;
    const selectedIds = new Set();
    const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;

    const showStatus = (msg) => {
        statusEl.textContent = msg;
        statusEl.hidden = !msg;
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

    const syncWriteState = () => {
        const target = String(targetSelect.value || '').trim();
        writeBtn.disabled = busy || selectedIds.size === 0 || !target;
        writeBtn.textContent = selectedIds.size > 0
            ? `写入目标世界书（${selectedIds.size}）`
            : '写入目标世界书';
        const visible = getVisibleItems();
        const allVisibleSelected = visible.length > 0 && visible.every((item) => selectedIds.has(item.id));
        selectAllBtn.textContent = allVisibleSelected ? '取消全选' : '全选当前';
        selectAllBtn.disabled = busy || visible.length === 0;
    };

    const renderGroups = () => {
        const pills = [
            `<button type="button" class="wbo-stitch-status-pill${activeGroupId === '__all__' ? ' is-active' : ''}" data-fav-lib-group="__all__">全部 (${allItems.length})</button>`,
            ...allGroups.map((g) => `<button type="button" class="wbo-stitch-status-pill${activeGroupId === g.id ? ' is-active' : ''}" data-fav-lib-group="${esc(g.id)}">${esc(g.name)} (${g.count})</button>`),
        ];
        groupsEl.innerHTML = pills.join('');
    };

    const renderList = () => {
        const visible = getVisibleItems();
        if (!visible.length) {
            listEl.innerHTML = `<p class="wbo-subtle-tip">${allItems.length ? '当前筛选条件下没有匹配的收藏条目。' : '还没有收藏条目，可在条目列表点击星标收藏。'}</p>`;
            syncWriteState();
            return;
        }
        listEl.innerHTML = visible.map((item) => {
            const checked = selectedIds.has(item.id) ? ' checked' : '';
            const keysText = Array.isArray(item.keys) && item.keys.length ? item.keys.join('、') : '无关键词';
            const preview = String(item.content || '').replace(/\s+/g, ' ').trim();
            return `
                <label class="wbo-fav-lib-item">
                    <input type="checkbox" class="wbo-stitch-checkbox" data-fav-lib-item="${esc(item.id)}"${checked}>
                    <span class="wbo-fav-lib-item-main">
                        <span class="wbo-fav-lib-item-head">
                            <span class="wbo-fav-lib-item-title">${esc(item.title)}</span>
                        </span>
                        <span class="wbo-fav-lib-item-keys">关键词：${esc(keysText)}</span>
                        ${preview ? `<span class="wbo-fav-lib-item-preview">${esc(preview)}</span>` : ''}
                    </span>
                </label>
            `;
        }).join('');
        syncWriteState();
    };

    const loadLibrary = async (force = false) => {
        busy = true;
        syncWriteState();
        showStatus('正在读取条目收藏库…');
        try {
            const settings = _callbacks?.getState?.()?.settings || {};
            const res = await fetchLibrarySnapshot(settings, { force, signal: abortCtrl?.signal });
            if (!overlay.isConnected) return;
            if (!res?.ok) {
                allItems = [];
                allGroups = [];
                showStatus(res?.error || '读取条目收藏库失败，请稍后重试。');
            } else {
                allItems = Array.isArray(res.items) ? res.items : [];
                allGroups = Array.isArray(res.groups) ? res.groups : [];
                const validIds = new Set(allItems.map((item) => item.id));
                for (const id of [...selectedIds]) {
                    if (!validIds.has(id)) selectedIds.delete(id);
                }
                showStatus('');
            }
            renderGroups();
            renderList();
        } catch (err) {
            if (!overlay.isConnected) return;
            showStatus(`读取失败：${String(err?.message || err || '未知错误')}`);
        } finally {
            busy = false;
            if (overlay.isConnected) syncWriteState();
        }
    };

    searchInput.addEventListener('input', () => {
        query = searchInput.value || '';
        renderList();
    });

    groupsEl.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-fav-lib-group]');
        if (!btn) return;
        activeGroupId = btn.getAttribute('data-fav-lib-group') ?? '__all__';
        renderGroups();
        renderList();
    });

    listEl.addEventListener('change', (ev) => {
        const cb = ev.target.closest('[data-fav-lib-item]');
        if (!cb) return;
        const id = cb.getAttribute('data-fav-lib-item') || '';
        if (!id) return;
        if (cb.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        syncWriteState();
    });

    selectAllBtn.addEventListener('click', () => {
        const visible = getVisibleItems();
        if (!visible.length) return;
        const allSelected = visible.every((item) => selectedIds.has(item.id));
        for (const item of visible) {
            if (allSelected) selectedIds.delete(item.id);
            else selectedIds.add(item.id);
        }
        renderList();
    });

    refreshBtn.addEventListener('click', () => {
        if (!busy) void loadLibrary(true);
    });

    targetSelect.addEventListener('change', syncWriteState);

    writeBtn.addEventListener('click', async () => {
        const targetWorldbook = String(targetSelect.value || '').trim();
        const chosen = allItems.filter((item) => selectedIds.has(item.id));
        if (!targetWorldbook || !chosen.length || busy) return;
        if (typeof favoriteStore.writeFavoriteEntriesToWorldbook !== 'function') {
            showToast('warning', '当前版本的写入接口尚未就绪，请更新后重试。');
            return;
        }
        busy = true;
        syncWriteState();
        showStatus(`正在写入 ${chosen.length} 条到「${targetWorldbook}」…`);
        try {
            const settings = _callbacks?.getState?.()?.settings || {};
            const res = await favoriteStore.writeFavoriteEntriesToWorldbook({
                entries: chosen,
                targetWorldbook,
                settings,
            });
            if (!overlay.isConnected) return;
            if (!res?.ok) {
                showStatus(res?.error || '写入目标世界书失败。');
                showToast('error', res?.error || '写入目标世界书失败');
                return;
            }
            const added = Number.isFinite(res.addedCount) ? res.addedCount : chosen.length;
            selectedIds.clear();
            renderList();
            showStatus(`已写入 ${added} 条到「${targetWorldbook}」。`);
            showToast('success', `已将 ${added} 条收藏写入「${targetWorldbook}」`);
        } catch (err) {
            if (overlay.isConnected) showStatus(`写入失败：${String(err?.message || err || '未知错误')}`);
        } finally {
            busy = false;
            if (overlay.isConnected) syncWriteState();
        }
    });

    closeBtn.addEventListener('click', () => {
        abortCtrl?.abort();
        closeSubModal({ overlay });
    });

    void loadLibrary(false);
}
