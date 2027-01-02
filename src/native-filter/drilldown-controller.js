/**
 * Two-level drilldown controller for worldbook dropdowns (R18 C-2 / C-3, Req 75).
 *
 * The directory stays mounted alongside the leading context and the active group.
 *
 * Per-scope memory (`localStorage` key `wbo-drilldown-view:<scope>`) strictly remembers
 * `{ view: 'directory' | 'group', groupId: string | null }`:
 * - Selecting a book inside a group keeps `{ view: 'group', groupId }`.
 * - Clicking back to directory and closing saves `{ view: 'directory', groupId: null }`;
 *   reopening MUST stay on directory rather than jumping back to the selected book's group.
 * - Invalid, deleted, or empty `groupId` falls back to `{ view: 'directory', groupId: null }`.
 */
import { ACTIVE_GLOBALS_LABEL, groupLabel } from '../worldbook-labels.js';
import { SPECIAL_GROUPS } from '../core.js';

// Mode belongs to the mounted surface, never to the host select or persisted settings.
export function markDropdownMode(root, mode) {
    const value = mode === 'external' || mode === 'drilldown' ? mode : 'pills';
    if (root.dataset.wboDropdownMode !== value) root.dataset.wboDropdownMode = value;
}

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
    hostEl._wboScheduleUnchecked?.();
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
    if (!dirList.classList.contains('wbo-dd-dir-list')) dirList.className = 'wbo-dd-dir-list';
    dirList.setAttribute('role', 'listbox');
    dirList.setAttribute('aria-label', '世界书分组目录');
    // Preserve buttons, focus and directory scroll across navigation and search.
    const signature = JSON.stringify((groups || []).map(({ id, name, count, enabledCount }) => [id, name, count, enabledCount]));
    if (dirList.dataset.wboDirectory === signature) return dirList;
    dirList.dataset.wboDirectory = signature;
    dirList.replaceChildren();

    const visibleGroups = (groups || []).filter((group) => group && Number(group.count || 0) > 0);
    if (visibleGroups.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'wbo-dd-empty';
        empty.textContent = emptyText;
        dirList.appendChild(empty);
        return dirList;
    }

    const SVG_CHEV_R = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>';

    const frag = document.createDocumentFragment();
    for (const group of visibleGroups) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'wbo-dd-dir-row';
        row.setAttribute('role', 'option');
        row.dataset.wboDirGroup = group.id;

        const nameEl = document.createElement('span');
        nameEl.className = 'wbo-dd-dir-name';
        nameEl.textContent = groupLabel(group.id, group.name);
        row.appendChild(nameEl);

        if (!group.isEnabledRow && group.enabledCount > 0) {
            const enabledEl = document.createElement('span');
            enabledEl.className = 'wbo-dd-dir-enabled';
            enabledEl.textContent = `${ACTIVE_GLOBALS_LABEL} ${group.enabledCount}`;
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
const backbars = new WeakMap();

// Keep controls alive through list updates. WKWebView can omit click after touch.
function bindBackbarTap(button, activate) {
    let touch = null;
    let suppressUntil = 0;
    const run = event => { event.preventDefault(); event.stopPropagation(); activate(event); };
    button.addEventListener('pointerdown', event => {
        event.preventDefault();
        event.stopPropagation();
        suppressUntil = 0;
        if (event.pointerType !== 'mouse' && event.isPrimary !== false) {
            touch = { id: event.pointerId, x: event.clientX, y: event.clientY };
        }
    });
    button.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
    button.addEventListener('pointermove', event => {
        if (touch?.id === event.pointerId && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) >= 8) touch.moved = true;
    });
    button.addEventListener('pointercancel', () => { touch = null; suppressUntil = Date.now() + 700; });
    button.addEventListener('pointerup', event => {
        if (!touch || touch.id !== event.pointerId) return;
        const moved = touch.moved || Math.hypot(event.clientX - touch.x, event.clientY - touch.y) >= 8;
        touch = null;
        suppressUntil = Date.now() + 700;
        if (!moved) run(event);
    });
    button.addEventListener('click', event => {
        if (event.detail !== 0 && Date.now() < suppressUntil) {
            event.preventDefault(); event.stopPropagation(); return;
        }
        run(event);
    });
}

export function drilldownEmptyText(group) {
    return group ? `「${group.name}」内无匹配世界书` : '无匹配世界书';
}

export function renderDrilldownBackbar({
    bar = null, title = '', count = null, showSearchAll = false, searchAllActive = false,
    onBack = null, onSearchAll = null,
} = {}) {
    const el = bar instanceof HTMLElement ? bar : document.createElement('div');
    el.className = 'wbo-dd-group-backbar';
    let controls = backbars.get(el);
    if (!controls) {
        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'wbo-dd-back-btn';
        backBtn.innerHTML = '<svg class="wbo-dd-back-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5L5.5 8 10 12.5"/></svg><span>返回</span>';
        const titleEl = document.createElement('span');
        titleEl.className = 'wbo-dd-group-title';
        const countEl = document.createElement('span');
        countEl.className = 'wbo-dd-group-count';
        controls = { backBtn, titleEl, countEl, searchAllBtn: null };
        backbars.set(el, controls);
        bindBackbarTap(backBtn, event => controls.onBack?.(event));
        el.replaceChildren(backBtn, titleEl, countEl);
    }
    controls.onBack = onBack;
    controls.onSearchAll = onSearchAll;
    const caption = searchAllActive ? '全部世界书' : title;
    if (controls.titleEl.textContent !== caption) controls.titleEl.textContent = caption;
    controls.countEl.hidden = count == null;
    const number = count == null ? '' : String(count);
    if (controls.countEl.textContent !== number) controls.countEl.textContent = number;
    if (showSearchAll && !searchAllActive && !controls.searchAllBtn) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'wbo-dd-search-all-btn';
        button.textContent = '在全部世界书中搜索';
        bindBackbarTap(button, event => controls.onSearchAll?.(event));
        controls.searchAllBtn = button;
        el.appendChild(button);
    }
    if (controls.searchAllBtn && (!showSearchAll || searchAllActive)) {
        controls.searchAllBtn.remove();
        controls.searchAllBtn = null;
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

// The outer flex item aligns the badge. Only the inner text should truncate.
export function setOriginBadgeText(badge, label) {
    let text = badge.querySelector(':scope > .wbo-badge-text');
    if (!text) {
        text = document.createElement('span');
        text.className = 'wbo-badge-text';
        badge.textContent = '';
        badge.appendChild(text);
    }
    if (text.textContent !== label) text.textContent = label;
}

export function selectableOption(option) {
    const parent = option?.parentElement;
    return option && option.value !== '' && !option.disabled && !option.hidden
        && !(parent?.tagName === 'OPTGROUP' && (parent.disabled || parent.hidden));
}

// WHY: derive both counts and membership from the options in this instance, never the whole library.
export function indexDrilldownGroups(options, sections, byName, { leading = new Set(), mounted = new Set(),
    globalsId = DRILLDOWN_ENABLED_GROUP_ID, globalsLabel = ACTIVE_GLOBALS_LABEL, globalsMin = 1 } = {}) {
    const groups = [];
    const buckets = new Map();
    const globals = new Set();
    const pinned = new Set();
    for (const [name, option] of options) {
        if (!selectableOption(option)) continue;
        const meta = byName.get(name);
        if (!meta) continue;
        if (mounted.has(name)) globals.add(name);
        if (leading.has(name)) continue;
        if (meta.isPinned && !mounted.has(name)) pinned.add(name);
        const id = meta.groupId || SPECIAL_GROUPS.UNGROUPED;
        if (!buckets.has(id)) buckets.set(id, new Set());
        buckets.get(id).add(name);
    }
    if (globals.size >= globalsMin) {
        buckets.set(globalsId, globals);
        groups.push({ id: globalsId, name: globalsLabel, count: globals.size, isEnabledRow: true });
    }
    if (pinned.size) {
        buckets.set(SPECIAL_GROUPS.PINNED, pinned);
        groups.push({ id: SPECIAL_GROUPS.PINNED, name: '已收藏', count: pinned.size });
    }
    for (const { id, name } of sections) {
        const books = buckets.get(id);
        if (!books?.size || id === globalsId || id === SPECIAL_GROUPS.PINNED) continue;
        groups.push({ id, name: groupLabel(id, name), count: books.size });
    }
    return { groups, buckets };
}

// WHY: a second entry or a search may reuse the same list before the queued cleanup runs.
export function createDrilldownCleanup() {
    let cleanupGen = 0;
    let frame = null;
    const cancel = () => {
        ++cleanupGen;
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
    };
    return {
        cancel,
        defer(clean) {
            cancel();
            const generation = cleanupGen;
            frame = requestAnimationFrame(() => {
                if (generation !== cleanupGen) return;
                frame = null;
                clean();
            });
        },
    };
}

// Session-only, bounded across picker instances. The owner and view key are separate
// from the host's durable directory choice; query text never reaches settings.
const viewScrollPositions = new Map();
export function createViewScrollMemory(owner, enabled = () => true) {
    let epoch = 0;
    let frame = 0;
    let pending = null;
    const keyFor = key => JSON.stringify([owner, String(key || '').slice(0, 256)]);
    function cancel() {
        epoch++;
        if (frame) globalThis.cancelAnimationFrame?.(frame);
        frame = 0;
        pending = null;
    }
    function save(host, key) {
        if (!enabled() || !host?.isConnected || !host.clientHeight) return;
        const id = keyFor(key);
        if (pending?.host === host && pending.key === key && host.scrollTop === pending.last && pending.top > pending.last) return;
        viewScrollPositions.delete(id);
        viewScrollPositions.set(id, Math.max(0, host.scrollTop || 0));
        while (viewScrollPositions.size > 120) viewScrollPositions.delete(viewScrollPositions.keys().next().value);
    }
    function progress() {
        if (!pending || frame) return;
        const task = pending;
        const generation = epoch;
        const later = () => {
            frame = 0;
            if (generation !== epoch || pending !== task || !task.current() || !task.host.isConnected) return;
            if (!task.host.clientHeight) return;
            if (task.host.scrollTop !== task.last) { pending = null; return; }
            task.host.scrollTop = Math.min(task.top, Math.max(0, task.host.scrollHeight - task.host.clientHeight));
            task.last = task.host.scrollTop;
            if (task.last >= task.top) pending = null;
        };
        if (typeof globalThis.requestAnimationFrame !== 'function') { later(); return; }
        frame = requestAnimationFrame(() => {
            if (generation === epoch) frame = requestAnimationFrame(later);
        });
    }
    function restore(host, key, current = () => true) {
        cancel();
        if (!host) return;
        pending = { host, key, current, top: enabled() ? (viewScrollPositions.get(keyFor(key)) || 0) : 0, last: host.scrollTop };
        progress();
    }
    return { save, restore, progress, cancel };
}

export function createSelect2Drilldown({ scope, owner = scope, rememberScroll, list, index, query, clearSearch, cancelRows, clearRows, refresh }) {
    const host = list.parentElement;
    const cleanup = createDrilldownCleanup();
    const controller = createDrilldownController({ scope, groups: index.groups });
    const bar = document.createElement('div');
    const dir = document.createElement('div');
    host.insertBefore(bar, list);
    host.insertBefore(dir, list);
    let lastCount = null;
    let empty = null;
    const memory = createViewScrollMemory('select2:' + owner, rememberScroll);
    let previousView = null;
    // Select2 can scroll either the directory itself or its outer results box.
    const directoryScrollHost = () => dir.scrollHeight > dir.clientHeight + 1 ? dir
        : host.scrollHeight > host.clientHeight + 1 ? host : dir;
    const scrollKey = (state, searching) => JSON.stringify([state.view, state.groupId, searching ? host.closest?.('.select2-dropdown')?.querySelector?.('.select2-search__field')?.value || '' : '', state.searchAll]);
    function remember() {
        if (previousView) memory.save(previousView.host, previousView.key);
        memory.cancel();
    }
    function updateScroll(searching) {
        const state = controller.getState();
        const target = !searching && state.view === 'directory' ? directoryScrollHost() : list;
        const key = scrollKey(state, searching);
        if (previousView?.key === key) return;
        previousView = { host: target, key };
        memory.restore(target, key, () => previousView?.key === key);
    }
    const draw = () => renderDrilldownDirectory(index.groups, { container: dir, onSelectGroup(id) {
        remember();
        cleanup.cancel();
        controller.enterGroup(id);
        query();
        refresh();
    } });
    const onScroll = () => { if (previousView) memory.save(previousView.host, previousView.key); };
    list.addEventListener?.('scroll', onScroll, { passive: true });
    dir.addEventListener?.('scroll', onScroll, { passive: true });
    host.addEventListener?.('scroll', onScroll, { passive: true });
    draw();
    function directory() {
        cancelRows();
        lastCount = null;
        empty?.remove();
        applyDrilldownHostClasses(host, 'directory');
        bar.hidden = true;
        if (list.firstChild) cleanup.defer(clearRows);
        updateScroll(false);
    }
    function sync(searching) {
        cleanup.cancel();
        if (!searching) controller.resetSearchScope();
        const state = controller.getState();
        if (previousView && previousView.key !== scrollKey(state, searching)) remember();
        if (!searching && state.view === 'directory') {
            directory();
            return null;
        }
        applyDrilldownHostClasses(host, state.view, searching);
        const group = controller.getGroup();
        bar.hidden = !group;
        if (group) renderDrilldownBackbar({
            bar, title: group.name, count: searching ? lastCount : group.count, showSearchAll: searching, searchAllActive: state.searchAll,
            onBack() {
                remember();
                clearSearch();
                controller.backToDirectory();
                directory();
            },
            onSearchAll() {
                remember();
                controller.setSearchAll(true);
                query();
                refresh();
            },
        });
        updateScroll(searching);
        return {
            groupId: state.groupId,
            names: state.searchAll ? null : index.buckets.get(state.groupId),
            synthetic: searching || group?.isEnabledRow || state.groupId === SPECIAL_GROUPS.PINNED,
        };
    }
    return {
        sync,
        results(rows, searching) {
            const state = controller.getState();
            const group = state.searchAll ? null : controller.getGroup();
            lastCount = rows.length;
            const count = bar.querySelector('.wbo-dd-group-count');
            if (count && searching) {
                count.hidden = false;
                if (count.textContent !== String(rows.length)) count.textContent = String(rows.length);
            }
            if (rows.length || !searching) {
                empty?.remove();
                return rows;
            }
            for (const message of list.querySelectorAll('.select2-results__message, .select2-results__option--message')) message.remove();
            if (!empty?.isConnected) {
                empty = document.createElement('li');
                empty.className = 'wbo-dd-empty';
                empty.setAttribute('role', 'status');
                list.appendChild(empty);
            }
            const message = drilldownEmptyText(group);
            if (empty.textContent !== message) empty.textContent = message;
            return [empty];
        },
        update(next, searching = false) {
            const previous = controller.getState();
            const old = index.buckets.get(previous.groupId);
            index = next;
            const state = controller.syncGroups(index.groups);
            draw();
            // WHY: invalidating the last enabled book must also switch the visible DOM and cancel queued rows.
            if (previous.groupId && !state.groupId) {
                if (searching) clearSearch();
                sync(false);
                return false;
            }
            const group = controller.getGroup();
            if (!group) return false;
            const count = bar.querySelector('.wbo-dd-group-count');
            if (!searching && count && count.textContent !== String(group.count)) count.textContent = String(group.count);
            // Only aggregate results can change membership when a book is checked.
            if (group.isEnabledRow || group.id === SPECIAL_GROUPS.PINNED) {
                const names = index.buckets.get(group.id);
                return !old || old.size !== names.size || [...old].some(name => !names.has(name));
            }
            return false;
        },
        dispose() {
            remember();
            list.removeEventListener?.('scroll', onScroll);
            dir.removeEventListener?.('scroll', onScroll);
            host.removeEventListener?.('scroll', onScroll);
            cleanup.cancel();
            empty?.remove();
            bar.remove();
            dir.remove();
            clearDrilldownHostClasses(host);
        },
    };
}

// Keep context and directory as siblings of a disposable group body in the same scroll host.
export function createPickerDrilldown({ scope, owner = scope, rememberScroll, list, host, bar, groups, render, cancel, clearSearch, cap }) {
    const ctrl = createDrilldownController({ scope, groups });
    const cleanup = createDrilldownCleanup();
    const dir = document.createElement('div');
    const directorySection = document.createElement('div');
    directorySection.className = 'wbo-mp-sec wbo-mp-bare-sec';
    directorySection.append(dir);
    const body = document.createElement('div');
    const context = document.createElement('div');
    context.className = 'wbo-dd-context-section';
    list.append(context, directorySection, body);
    const memory = createViewScrollMemory('picker:' + owner, rememberScroll);
    let previousKey = '';
    const remember = () => { if (previousKey) memory.save(list, previousKey); memory.cancel(); };
    const draw = next => {
        renderDrilldownDirectory(next, { container: dir, onSelectGroup(id) {
            remember();
            ctrl.enterGroup(id);
            render();
        } });
        // Count directory rows in the same height budget as the leading book sections.
        dir.classList.add('wbo-mp-sec-body');
    };
    function clearHiddenBody() {
        if (!body.hidden || !list.isConnected) return;
        let budget = 32;
        while (budget-- > 0 && body.firstElementChild) {
            const section = body.firstElementChild;
            const rows = section.querySelector('.wbo-mp-sec-body');
            if (rows?.firstElementChild) rows.firstElementChild.remove();
            else section.remove();
        }
        if (body.firstElementChild) cleanup.defer(clearHiddenBody);
    }
    function back() {
        remember();
        cancel();
        clearSearch();
        ctrl.backToDirectory();
        list.dataset.wboCapSig = '';
        applyDrilldownHostClasses(host, 'directory');
        bar.hidden = body.hidden = true;
        directorySection.hidden = false;
        context.hidden = !context.childElementCount;
        render();
    }
    return {
        cancel() { remember(); cleanup.cancel(); },
        save: () => { if (previousKey) memory.save(list, previousKey); }, progress: memory.progress,
        update(next) { draw(next); },
        show(next, query, booksFor, renderLeadingSections, renderBooks, mount) {
            cleanup.cancel();
            if (!query) ctrl.resetSearchScope();
            const state = ctrl.syncGroups(next);
            const id = state.searchAll ? null : state.groupId;
            const directory = !query && !id;
            const key = JSON.stringify([state.view, state.groupId, query, state.searchAll]);
            const changed = previousKey !== key;
            if (changed && previousKey) remember();
            previousKey = key;
            draw(next);
            applyDrilldownHostClasses(host, state.view, Boolean(query));
            if (!query) context.innerHTML = renderLeadingSections(id);
            context.hidden = Boolean(query) || !context.childElementCount;
            directorySection.hidden = !directory;
            body.hidden = directory;
            bar.hidden = !state.groupId;
            if (directory) {
                for (const marker of body.querySelectorAll('template[data-wbo-tail]')) marker.remove();
                if (body.firstElementChild) cleanup.defer(clearHiddenBody);
            } else {
                body.replaceChildren();
                const books = booksFor(id);
                if (state.groupId) renderDrilldownBackbar({
                    bar, title: ctrl.getGroup().name, count: books.length,
                    showSearchAll: Boolean(query), searchAllActive: state.searchAll,
                    onBack: back, onSearchAll() { remember(); ctrl.setSearchAll(true); render(); },
                });
                if (books.length) body.innerHTML = renderBooks(books, id);
                else {
                    const empty = document.createElement('div');
                    empty.className = 'wbo-empty-hint';
                    empty.setAttribute('role', 'status');
                    empty.textContent = drilldownEmptyText(state.searchAll ? null : ctrl.getGroup());
                    body.appendChild(empty);
                }
            }
            mount();
            cap({ isolated: !directory, search: Boolean(query) });
            if (changed) memory.restore(list, key, () => previousKey === key);
        },
    };
}
