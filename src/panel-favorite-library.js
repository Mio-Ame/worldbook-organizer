import { listFavoriteLibraryEntries } from './favorite-store.js';
import { showToast } from './host.js';
import { _callbacks, closeSubModal, createSubModal, esc } from './panel-window.js';
import { wboIcon } from './icons.js';
import { loadWorkbenchStyles } from './workbench-styles.js';

export async function openFavoriteLibraryModal({ stack = true } = {}) {
    if (!_callbacks) return;
    await loadWorkbenchStyles();
    if (!_callbacks) return;
    const { modal, overlay } = createSubModal('条目收藏库', `
        <div class="wbo-fav-lib-body">
            <div class="wbo-fav-lib-toolbar">
                <input type="search" class="wbo-input" data-fav-lib-search placeholder="搜索标题、关键词或正文…" autocomplete="off" spellcheck="false">
                <button type="button" class="wbo-btn wbo-btn-sm" data-fav-lib-refresh title="刷新收藏库">${wboIcon('refresh-cw', 13)}<span>刷新</span></button>
            </div>
            <div class="wbo-fav-lib-groups" data-fav-lib-groups></div>
            <div class="wbo-fav-lib-list" data-fav-lib-list>
                <p class="wbo-subtle-tip">正在读取条目收藏库…</p>
            </div>
        </div>
        <div class="wbo-modal-footer wbo-pinned-footer">
            <button type="button" class="wbo-btn wbo-btn-primary" data-fav-lib-open-stitch>在缝合中打开</button>
        </div>
    `, { pinnedLayout: true, stack });

    const searchInput = modal.querySelector('[data-fav-lib-search]');
    const refreshBtn = modal.querySelector('[data-fav-lib-refresh]');
    const groupsEl = modal.querySelector('[data-fav-lib-groups]');
    const listEl = modal.querySelector('[data-fav-lib-list]');
    const openStitchBtn = modal.querySelector('[data-fav-lib-open-stitch]');

    let allItems = [];
    let allGroups = [];
    let activeGroupId = '__all__';
    let query = '';
    let busy = false;
    const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;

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

    const renderList = () => {
        const visible = getVisibleItems();
        if (!visible.length) {
            listEl.innerHTML = `<p class="wbo-subtle-tip">${allItems.length ? '当前筛选条件下没有匹配的收藏条目。' : '还没有收藏条目，可在条目列表点击星标收藏。'}</p>`;
            return;
        }
        listEl.innerHTML = visible.map((item) => {
            const keysText = Array.isArray(item.keys) && item.keys.length ? item.keys.join('、') : '无关键词';
            const preview = String(item.content || '').replace(/\s+/g, ' ').trim();
            return `
                <div class="wbo-fav-lib-item" data-fav-lib-item="${esc(item.id)}">
                    <div class="wbo-fav-lib-item-main">
                        <div class="wbo-fav-lib-item-head">
                            <span class="wbo-fav-lib-item-title">${esc(item.title)}</span>
                        </div>
                        <span class="wbo-fav-lib-item-keys">关键词：${esc(keysText)}</span>
                        ${preview ? `<span class="wbo-fav-lib-item-preview">${esc(preview)}</span>` : ''}
                    </div>
                </div>
            `;
        }).join('');
    };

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
                showToast('error', res?.error || '读取条目收藏库失败，请稍后重试');
            } else {
                allItems = Array.isArray(res.items) ? res.items : [];
                allGroups = Array.isArray(res.groups) ? res.groups : [];
            }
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

    refreshBtn.addEventListener('click', () => {
        if (!busy) void loadLibrary(true);
    });

    openStitchBtn.addEventListener('click', async () => {
        abortCtrl?.abort();
        closeSubModal({ overlay });
        const { openWorldbookStitchModal } = await import('./panel-stitch.js');
        openWorldbookStitchModal({ leftKind: 'favorites', stack: true });
    });

    void loadLibrary(false);
}
