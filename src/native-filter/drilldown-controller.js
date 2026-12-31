/**
 * Two-level drilldown controller for worldbook dropdowns (R18 C-2 / C-3, Req 75).
 *
 * Level 1 (`view: 'directory'`): renders only group directory rows (`.wbo-dd-dir-list > .wbo-dd-dir-row`)
 * with zero worldbook row DOM mounted.
 * Level 2 (`view: 'group', groupId`): renders a sticky opaque `.wbo-dd-group-backbar`
 * (`← 返回分组` + group title) and mounts only the selected group's rows.
 *
 * Per-scope memory (`localStorage` key `wbo-drilldown-view:<scope>`) strictly remembers
 * `{ view: 'directory' | 'group', groupId: string | null }`:
 * - Selecting a book inside a group keeps `{ view: 'group', groupId }`.
 * - Clicking back to directory and closing saves `{ view: 'directory', groupId: null }`;
 *   reopening MUST stay on directory rather than jumping back to the selected book's group.
 * - Invalid, deleted, or empty `groupId` falls back to `{ view: 'directory', groupId: null }`.
 */
import { SPECIAL_GROUPS } from '../core.js';

export const DRILLDOWN_STORAGE_PREFIX = 'wbo-drilldown-view:';
export const DRILLDOWN_ENABLED_GROUP_ID = '__wbo_drilldown_enabled__';

/**
 * @param {object | null | undefined} settings
 * @returns {boolean}
 */
export function isDrilldownDropdownGroupMode(settings) {
    return settings?.dropdownGroupFilterMode === 'drilldown';
}

/**
 * @param {string} scope
 * @returns {string}
 */
export function drilldownStorageKey(scope) {
    const clean = String(scope || 'popup').trim() || 'popup';
    return `${DRILLDOWN_STORAGE_PREFIX}${clean}`;
}

/**
 * @param {string} scope
 * @returns {{ view: 'directory' | 'group', groupId: string | null }}
 */
export function readDrilldownView(scope) {
    const fallback = { view: 'directory', groupId: null };
    try {
        const raw = globalThis.localStorage?.getItem?.(drilldownStorageKey(scope));
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return fallback;
        if (parsed.view === 'group' && typeof parsed.groupId === 'string' && parsed.groupId.trim()) {
            return { view: 'group', groupId: parsed.groupId.trim() };
        }
        return fallback;
    } catch {
        return fallback;
    }
}

/**
 * @param {string} scope
 * @param {{ view?: string, groupId?: string | null }} state
 * @returns {{ view: 'directory' | 'group', groupId: string | null }}
 */
export function writeDrilldownView(scope, state) {
    const normalized = state?.view === 'group' && typeof state?.groupId === 'string' && state.groupId.trim()
        ? { view: 'group', groupId: state.groupId.trim() }
        : { view: 'directory', groupId: null };
    try {
        globalThis.localStorage?.setItem?.(drilldownStorageKey(scope), JSON.stringify(normalized));
    } catch {
        /* ignore storage quota or private-mode errors */
    }
    return normalized;
}

/**
 * Resolve initial drilldown state against live non-empty groups.
 * Never overrides `{ view: 'directory' }` with a selected book's group.
 *
 * @param {string} scope
 * @param {Array<{ id: string, name?: string, count?: number }>} groups
 * @returns {{ view: 'directory' | 'group', groupId: string | null }}
 */
export function resolveInitialDrilldownState(scope, groups = []) {
    const stored = readDrilldownView(scope);
    if (stored.view !== 'group' || !stored.groupId) {
        return { view: 'directory', groupId: null };
    }
    const matched = (groups || []).find(
        (group) => group && group.id === stored.groupId && Number(group.count || 0) > 0,
    );
    if (!matched) {
        return writeDrilldownView(scope, { view: 'directory', groupId: null });
    }
    return stored;
}

/**
 * Create a per-dropdown drilldown state controller.
 *
 * @param {{
 *   scope: string,
 *   groups?: Array<{ id: string, name: string, count: number, enabledCount?: number, isEnabledRow?: boolean }>,
 *   onChange?: (state: { view: 'directory' | 'group', groupId: string | null, searchAll: boolean }) => void,
 * }} opts
 */
export function createDrilldownController({ scope, groups = [], onChange = null } = {}) {
    let validGroups = Array.isArray(groups) ? groups : [];
    let persisted = resolveInitialDrilldownState(scope, validGroups);
    let searchAll = false;

    const snapshot = () => ({
        view: persisted.view,
        groupId: persisted.groupId,
        searchAll,
    });

    const notify = () => {
        try { onChange?.(snapshot()); } catch { /* ignore */ }
    };

    return {
        scope,
        getState: snapshot,
        getGroup(groupId = persisted.groupId) {
            if (!groupId) return null;
            return validGroups.find((group) => group.id === groupId) || null;
        },
        syncGroups(nextGroups = []) {
            validGroups = Array.isArray(nextGroups) ? nextGroups : [];
            if (persisted.view === 'group' && persisted.groupId) {
                const matched = validGroups.find(
                    (group) => group && group.id === persisted.groupId && Number(group.count || 0) > 0,
                );
                if (!matched) {
                    persisted = writeDrilldownView(scope, { view: 'directory', groupId: null });
                    searchAll = false;
                }
            }
            return snapshot();
        },
        enterGroup(groupId) {
            const clean = typeof groupId === 'string' ? groupId.trim() : '';
            if (!clean) return snapshot();
            persisted = writeDrilldownView(scope, { view: 'group', groupId: clean });
            searchAll = false;
            notify();
            return snapshot();
        },
        backToDirectory() {
            persisted = writeDrilldownView(scope, { view: 'directory', groupId: null });
            searchAll = false;
            notify();
            return snapshot();
        },
        setSearchAll(flag) {
            const next = Boolean(flag);
            if (searchAll === next) return snapshot();
            searchAll = next;
            notify();
            return snapshot();
        },
        resetSearchScope() {
            searchAll = false;
            return snapshot();
        },
    };
}

/**
 * Apply D-1 drilldown host classes cleanly without inline style overrides.
 *
 * @param {HTMLElement | null | undefined} hostEl
 * @param {'directory' | 'group'} view
 * @param {boolean} [searching]
 */
export function applyDrilldownHostClasses(hostEl, view, searching = false) {
    if (!(hostEl instanceof HTMLElement)) return;
    hostEl.classList.add('wbo-dd-drilldown');
    const showDirectory = !searching && view === 'directory';
    hostEl.classList.toggle('is-drilldown-dir', showDirectory);
    hostEl.classList.toggle('is-drilldown-group', !showDirectory);
}

/**
 * Remove D-1 drilldown host classes on close or mode exit.
 *
 * @param {HTMLElement | null | undefined} hostEl
 */
export function clearDrilldownHostClasses(hostEl) {
    if (!(hostEl instanceof HTMLElement)) return;
    hostEl.classList.remove('wbo-dd-drilldown', 'is-drilldown-dir', 'is-drilldown-group');
}

/**
 * Build or update the Level-1 `.wbo-dd-dir-list` directory container.
 * Renders only group directory rows (zero worldbook rows).
 *
 * @param {Array<{ id: string, name: string, count: number, enabledCount?: number, isEnabledRow?: boolean }>} groups
 * @param {{
 *   container?: HTMLElement | null,
 *   onSelectGroup?: (groupId: string, event: Event) => void,
 *   emptyText?: string,
 * }} [opts]
 * @returns {HTMLElement}
 */
export function renderDrilldownDirectory(groups = [], {
    container = null,
    onSelectGroup = null,
    emptyText = '暂无可用分组',
} = {}) {
    const dirList = container instanceof HTMLElement ? container : document.createElement('div');
    dirList.className = 'wbo-dd-dir-list';
    dirList.setAttribute('role', 'listbox');
    dirList.setAttribute('aria-label', '世界书分组目录');
    dirList.replaceChildren();

    const visibleGroups = (groups || []).filter((group) => group && Number(group.count || 0) > 0);
    if (visibleGroups.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'wbo-dd-empty';
        empty.textContent = emptyText;
        dirList.appendChild(empty);
        return dirList;
    }

    const SVG_STAR = '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M8 1.6l1.95 3.95 4.36.63-3.15 3.07.74 4.34L8 11.54l-3.9 2.05.74-4.34L1.69 6.18l4.36-.63L8 1.6z"/></svg>';
    const SVG_BOLT = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4l3.1 3.1L12.8 5"/></svg>';
    const SVG_USER = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="5.2" r="2.6"/><path d="M3 13.4c.7-2.4 2.6-3.6 5-3.6s4.3 1.2 5 3.6"/></svg>';
    const SVG_FOLDER = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 4.2h4l1.3 1.5h6.3v6.8a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.2z"/></svg>';
    const SVG_CHEV_R = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>';

    const frag = document.createDocumentFragment();
    for (const group of visibleGroups) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'wbo-dd-dir-row';
        row.setAttribute('role', 'option');
        row.dataset.wboDirGroup = group.id;

        const leadEl = document.createElement('span');
        leadEl.className = 'wbo-dd-dir-lead';
        leadEl.setAttribute('aria-hidden', 'true');
        if (group.isEnabledRow) {
            leadEl.classList.add('is-special', 'is-enabled');
            leadEl.innerHTML = SVG_BOLT;
        } else if (group.id === SPECIAL_GROUPS.PINNED) {
            leadEl.classList.add('is-special', 'is-pinned');
            leadEl.innerHTML = SVG_STAR;
        } else if (group.id === SPECIAL_GROUPS.CHARACTER) {
            leadEl.classList.add('is-special', 'is-char');
            leadEl.innerHTML = SVG_USER;
        } else if (group.id === SPECIAL_GROUPS.ALL || group.id === SPECIAL_GROUPS.UNGROUPED || group.id === SPECIAL_GROUPS.DEFAULT) {
            leadEl.classList.add('is-special');
            leadEl.innerHTML = SVG_FOLDER;
        } else {
            const dot = document.createElement('span');
            dot.className = 'wbo-dd-dir-dot';
            if (group.color) dot.style.setProperty('--wbo-dd-dot-color', String(group.color));
            leadEl.appendChild(dot);
        }
        row.appendChild(leadEl);

        const nameEl = document.createElement('span');
        nameEl.className = 'wbo-dd-dir-name';
        nameEl.textContent = group.name;
        row.appendChild(nameEl);

        if (group.isEnabledRow) {
            const enabledEl = document.createElement('span');
            enabledEl.className = 'wbo-dd-dir-enabled';
            enabledEl.textContent = `已启用 ${group.count}`;
            row.appendChild(enabledEl);
        } else if (Number(group.enabledCount || 0) > 0) {
            const enabledEl = document.createElement('span');
            enabledEl.className = 'wbo-dd-dir-enabled';
            enabledEl.textContent = `已启用 ${group.enabledCount}`;
            row.appendChild(enabledEl);
        }

        const countEl = document.createElement('span');
        countEl.className = 'wbo-dd-dir-count';
        countEl.textContent = String(group.count);
        row.appendChild(countEl);

        const chevEl = document.createElement('span');
        chevEl.className = 'wbo-dd-dir-chev';
        chevEl.setAttribute('aria-hidden', 'true');
        chevEl.innerHTML = SVG_CHEV_R;
        row.appendChild(chevEl);

        if (typeof onSelectGroup === 'function') {
            row.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                onSelectGroup(group.id, event);
            });
        }
        frag.appendChild(row);
    }
    dirList.appendChild(frag);
    return dirList;
}

/**
 * Build or update the Level-2 sticky `.wbo-dd-group-backbar`.
 *
 * @param {{
 *   bar?: HTMLElement | null,
 *   title: string,
 *   count?: number | null,
 *   showSearchAll?: boolean,
 *   searchAllActive?: boolean,
 *   onBack?: (event: Event) => void,
 *   onSearchAll?: (event: Event) => void,
 * }} opts
 * @returns {HTMLElement}
 */
export function renderDrilldownBackbar({
    bar = null,
    title = '',
    count = null,
    showSearchAll = false,
    searchAllActive = false,
    onBack = null,
    onSearchAll = null,
} = {}) {
    const el = bar instanceof HTMLElement ? bar : document.createElement('div');
    el.className = 'wbo-dd-group-backbar';
    el.replaceChildren();

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'wbo-dd-back-btn';
    backBtn.innerHTML = '<svg class="wbo-dd-back-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5L5.5 8 10 12.5"/></svg><span>返回</span>';
    if (typeof onBack === 'function') {
        backBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            onBack(event);
        });
    }
    el.appendChild(backBtn);

    const titleEl = document.createElement('span');
    titleEl.className = 'wbo-dd-group-title';
    titleEl.textContent = title;
    el.appendChild(titleEl);

    if (count !== null && count !== undefined) {
        const countEl = document.createElement('span');
        countEl.className = 'wbo-dd-group-count';
        countEl.textContent = String(count);
        el.appendChild(countEl);
    }

    if (showSearchAll && !searchAllActive) {
        const searchAllBtn = document.createElement('button');
        searchAllBtn.type = 'button';
        searchAllBtn.className = 'wbo-dd-search-all-btn';
        searchAllBtn.textContent = '在全部世界书中搜索';
        if (typeof onSearchAll === 'function') {
            searchAllBtn.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                onSearchAll(event);
            });
        }
        el.appendChild(searchAllBtn);
    }

    return el;
}

/**
 * Helper to check whether a worldbook metadata record belongs to a drilldown group ID.
 *
 * @param {object | null | undefined} meta
 * @param {string} realName
 * @param {string | null} groupId
 * @param {{ mountedSet?: Set<string> | null, globalsGroupId?: string | null }} [opts]
 * @returns {boolean}
 */
export function matchesDrilldownGroup(meta, realName, groupId, { mountedSet = null, globalsGroupId = null } = {}) {
    if (!groupId || groupId === SPECIAL_GROUPS.ALL) return true;
    if (groupId === DRILLDOWN_ENABLED_GROUP_ID) {
        return Boolean(mountedSet?.has?.(realName));
    }
    if (globalsGroupId && groupId === globalsGroupId) {
        return Boolean(mountedSet?.has?.(realName));
    }
    if (groupId === SPECIAL_GROUPS.PINNED) {
        return Boolean(meta?.isPinned);
    }
    const gid = meta?.groupId || SPECIAL_GROUPS.UNGROUPED;
    return gid === groupId;
}
