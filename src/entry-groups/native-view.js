import { GROUP_MODES, SPECIAL_GROUP_UNGROUPED, reorderNativeDisplayGroupOrder, resolveNativeGroupVisualConfig } from './core.js';
import {
    detectHostColorScheme, getCachedWorldInfoEntrySummaries, getCurrentEditorWorldName, getNativeGroupingState,
    locateEntryInNativeEditor, showToast,
} from './host.js';
import { findScrollableContent, restoreContentAnchor } from '../content-scroll.js';
import { computeNativeMixLayout } from './entry-reorder.js';
import { clearNativeLayout, ensureNativeTitleHeader, restoreNativeTitleHeader, syncNativeLayout, updateNativeLayout } from './native-view-layout.js';
import { recordDiagnosticCrumb } from '../core/diag-proxy.js';
import { onWorldInfoDrawerActiveChange } from '../core/drawer-lifecycle.js';
import { isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';
import { loadDatabaseAutoGroupModule, peekDatabaseAutoGroupModule } from './database-auto-group-runtime.js';

const BUTTON_ID = 'weg-native-group-manager';
const HEADING_CLASS = 'weg-native-group-heading';
const COLLAPSED_CLASS = 'weg-native-group-collapsed';
const DERIVED_DB_GROUP_PREFIX = 'weg-db-derived:';
const FORCE_AWAKE_ATTR = 'data-weg-force-awake';
const WAKE_SCROLL_SETTLE_MS = 100;
let visibleBook = null;
let decoratedList = null;
let nativeActions = null;
let stickyBar = null;
let stickyFrame = 0;
let nativeThemeObserver = null;
let nativeThemeFrame = 0;
let wakeAuditFrame = 0;
let wakeScrollTimer = 0;
let groupMarkers = [];
const groupHeadings = new Map();
const groupVisibleRows = new Map();
const collapsedGroups = new Set();
/** Explicit user choices for derived database folders; absent means default collapsed. */
const derivedCollapsedGroups = new Map();
let groupDrag = null;
let headingDrag = null;
let suppressNextHeadingClick = false;
let dropIndicator = null;
let rowGroupIds = new WeakMap();
let rowReadOnly = new WeakSet();
let nativeSession = 0;
let drawerActive = true;
let drawerLifecycleUnsub = null;

function markBookSwitchSyncStart() {
    recordDiagnosticCrumb(`native-groups.sync.start:${visibleBook ? 'book' : 'none'}`);
}

function markBookSwitchSyncEnd(rowsCount, groupCount) {
    recordDiagnosticCrumb(`native-groups.sync.end:${rowsCount}:${groupCount}`);
}

/**
 * Unified count formatting for native group headings and sticky bar (R22-22).
 */
export function formatNativeGroupCount({ pageCount = 0, totalCount = 0, enabledCount = 0, isDerived = false, paginated = false } = {}) {
    const safePage = Math.max(0, Number(pageCount) || 0);
    const safeTotal = Math.max(safePage, Number(totalCount) || 0);
    const safeEnabled = Math.max(0, Number(enabledCount) || 0);
    const isCrossPage = Boolean(paginated) || (safeTotal > safePage && safePage > 0);
    if (isDerived) {
        return isCrossPage ? `本页 ${safePage} / 共 ${safeTotal}` : `(${safeTotal})`;
    }
    if (isCrossPage) {
        return `本页 ${safePage} / 共 ${safeTotal}（已开 ${safeEnabled}）`;
    }
    return `已开 ${safeEnabled}/${safeTotal} 条`;
}

function collectNativeDatabaseSummaries(worldName, rows = []) {
    const cached = getCachedWorldInfoEntrySummaries(worldName);
    if (Array.isArray(cached) && cached.length > 0) return cached;
    return (Array.isArray(rows) ? rows : []).map((row) => {
        const uid = String(row.getAttribute?.('uid') ?? '').trim();
        if (!uid) return null;
        const commentEl = row.querySelector?.('textarea[name="comment"], .we-title');
        const rawComment = String(commentEl?.value ?? commentEl?.textContent ?? '');
        const keyEl = row.querySelector?.('textarea[name="key"], input[name="key"]');
        const rawKeys = String(keyEl?.value ?? keyEl?.textContent ?? '');
        return {
            uid,
            title: rawComment.trim() || `条目 #${uid}`,
            rawComment,
            keys: rawKeys.split(',').map((key) => key.trim()).filter(Boolean),
            disabled: row.classList?.contains('disabledWIEntry') || false,
        };
    }).filter(Boolean);
}

/** Lazily derive database sections for the native drawer; no module load when the feature is off. */
function getNativeDatabaseView(worldName, rows, { config, themeSettings }) {
    const empty = { sections: [], readOnlyUids: new Set(), classifiedCount: 0, controlCount: 0 };
    if (!worldName) return empty;
    // Rendering must not normalize all books and chat profiles or schedule a settings save.
    if (!isDatabaseAutoGroupingEnabled(themeSettings, worldName, config)) return empty;
    const module = peekDatabaseAutoGroupModule();
    if (!module) {
        void loadDatabaseAutoGroupModule(() => {
            const live = getNativeGroupingState(worldName);
            return isDatabaseAutoGroupingEnabled(live.themeSettings, worldName, live.config);
        }).then((loaded) => {
            if (!loaded || visibleBook !== worldName) return;
            if (decoratedList?.isConnected) refreshNativeRows();
            else if (typeof document !== 'undefined') syncNativeEntryGroups(nativeActions);
        }).catch(() => { /* classifier unavailable: keep native custom-group rendering */ });
        return empty;
    }
    return { ...module.deriveDatabaseSections(collectNativeDatabaseSummaries(worldName, rows), config?.assignments || {}), resolved: true };
}

function syncNativePinnedEntries(list, worldName, config) {
    let panel = document.getElementById('weg-native-pinned-entries');
    const pinned = config?.pinnedEntryUids || [];
    if (!list || !pinned.length) {
        panel?.remove();
        return;
    }
    if (!panel) {
        panel = document.createElement('details');
        panel.id = 'weg-native-pinned-entries';
        panel.append(document.createElement('summary'), document.createElement('div'));
    }
    if (list.previousElementSibling !== panel) list.before(panel);
    const titles = new Map();
    for (const row of list.querySelectorAll('.world_entry[uid]')) {
        const uid = row.getAttribute('uid');
        const title = row.querySelector('textarea[name="comment"], .we-title');
        titles.set(uid, (title?.value || title?.textContent || '').trim());
    }
    const signature = JSON.stringify([worldName, ...pinned.map((uid) => [uid, titles.get(uid)])]);
    if (panel.dataset.signature === signature) return;
    panel.dataset.signature = signature;
    panel.firstElementChild.textContent = `★ 已置顶条目（${pinned.length}）`;
    const links = pinned.map((uid) => {
        const title = titles.get(uid) || '';
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'menu_button';
        link.textContent = title || `条目 #${uid}`;
        link.addEventListener('click', (event) => {
            event.stopPropagation();
            revealNativeEntryGroup(worldName, uid);
            void locateEntryInNativeEditor(worldName, uid, title);
        });
        return link;
    });
    panel.lastElementChild.replaceChildren(...links);
}

function toggleDisclosureCollapse(groupId) {
    if (groupId.startsWith(DERIVED_DB_GROUP_PREFIX)) {
        const nextCollapsed = !(derivedCollapsedGroups.get(groupId) ?? true);
        derivedCollapsedGroups.set(groupId, nextCollapsed);
        return;
    }
    const collapsed = !collapsedGroups.delete(groupId);
    if (collapsed) collapsedGroups.add(groupId);
}

function syncDisclosureRows(groupId, disclosure) {
    const members = groupVisibleRows.get(groupId);
    if (!members?.length || members.some(row => !row.isConnected)) return refreshNativeRows();
    const collapsed = groupId.startsWith(DERIVED_DB_GROUP_PREFIX)
        ? derivedCollapsedGroups.get(groupId) : collapsedGroups.has(groupId);
    for (const row of members) {
        row.classList.toggle(COLLAPSED_CLASS, collapsed);
        if (collapsed && row.hasAttribute(FORCE_AWAKE_ATTR)) row.removeAttribute(FORCE_AWAKE_ATTR);
    }
    setAttributeIfChanged(disclosure, 'aria-expanded', String(!collapsed));
}

function makeGroupControls(parent, resolveGroup) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'weg-native-group-disclosure';
    const icon = document.createElement('i');
    icon.className = 'weg-native-group-chevron';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon, document.createElement('span'));
    button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (suppressNextHeadingClick) {
            suppressNextHeadingClick = false;
            return;
        }
        const groupId = resolveGroup();
        const heading = groupHeadings.get(groupId);
        if (!heading || !visibleBook) return;
        const disclosure = heading.querySelector('.weg-native-group-disclosure');
        if (disclosure.disabled) return;
        const scroller = findScrollableContent(heading, document.getElementById('WorldInfo')?.parentElement);
        const top = scroller?.getBoundingClientRect().top || 0;
        const offset = Math.max(0, heading.getBoundingClientRect().top - top);
        toggleDisclosureCollapse(groupId);
        syncDisclosureRows(groupId, disclosure);
        restoreContentAnchor(scroller, heading, offset);
        scheduleStickyUpdate();
        scheduleWakeAudit();
    });
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'weg-native-group-switch';
    toggle.dataset.wegNativeGroupToggle = '1';
    toggle.setAttribute('role', 'checkbox');
    const count = document.createElement('span');
    count.className = 'weg-native-group-count';
    toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        const groupId = resolveGroup();
        if (visibleBook && groupId && !toggle.disabled) void toggleNativeGroup(groupId);
    });
    button.append(count);
    parent.append(button, toggle);
}

function guardHeadingSelection(heading) {
    const clearLocal = () => {
        const selection = window.getSelection?.();
        // WHY: a long press can straddle an editor. Only discard a selection owned by this heading.
        if (selection?.anchorNode && selection.focusNode
            && heading.contains(selection.anchorNode) && heading.contains(selection.focusNode)) {
            selection.removeAllRanges();
        }
    };
    heading.addEventListener('selectstart', event => { event.preventDefault(); clearLocal(); });
    heading.addEventListener('touchstart', clearLocal, { passive: true });
    heading.addEventListener('touchend', clearLocal, { passive: true });
}

const protectedEvents = ['beforeinput', 'input', 'change', 'click', 'pointerdown', 'dragstart', 'drop'];
function protectNativeEntry(event) {
    const row = event.target.closest?.('.world_entry[uid]');
    if (!row || !rowReadOnly.has(row)) return;
    // Allow the native disclosure and body text selection, never a write control.
    if (event.type === 'click' || event.type === 'pointerdown') {
        const control = event.target.closest('.killSwitch, [name="entryKillSwitch"], .drag-handle, button, input, select, [role="button"], .menu_button, [data-weg-entry-toggle], [data-weg-entry-menu]');
        if (!control || control.matches('.inline-drawer-toggle, .inline-drawer-icon')) return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
}

function appendDisclosureButton(parent, resolveGroup) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'weg-native-group-disclosure';
    const icon = document.createElement('i');
    icon.className = 'weg-native-group-chevron';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon, document.createElement('span'));
    button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (suppressNextHeadingClick) {
            suppressNextHeadingClick = false;
            return;
        }
        const groupId = resolveGroup();
        const heading = groupHeadings.get(groupId);
        if (!heading || !visibleBook) return;
        const disclosure = heading.querySelector('.weg-native-group-disclosure');
        if (disclosure.disabled) return;
        const scroller = findScrollableContent(heading, document.getElementById('WorldInfo')?.parentElement);
        const top = scroller?.getBoundingClientRect().top || 0;
        const offset = Math.max(0, heading.getBoundingClientRect().top - top);
        toggleDisclosureCollapse(groupId);
        syncDisclosureRows(groupId, disclosure);
        restoreContentAnchor(scroller, heading, offset);
        scheduleStickyUpdate();
        scheduleWakeAudit();
    });
    parent.append(button);
    return button;
}

function makeDerivedGroupControls(parent, resolveGroup) {
    const disclosure = appendDisclosureButton(parent, resolveGroup);
    const count = document.createElement('span');
    count.className = 'weg-native-group-count';
    disclosure.append(count);
    const badge = document.createElement('span');
    badge.className = 'weg-native-db-readonly-badge';
    badge.textContent = '只读';
    badge.title = '数据库自动分组（只读）';
    badge.setAttribute('aria-label', '只读数据库分组');
    parent.append(badge);
}

function updateDerivedGroupControls(parent, name, collapsed, total, sectionId, pageCount = total, paginated = false) {
    parent.dataset.wegDerivedDb = '1';
    parent.dataset.wegDbSection = sectionId || '';
    parent.dataset.wegReadonly = 'true';
    parent.classList.add('is-readonly');
    parent.setAttribute('aria-readonly', 'true');
    parent.dataset.wegGroupState = 'on';
    const disclosure = parent.querySelector('.weg-native-group-disclosure');
    if (disclosure) {
        const title = disclosure.querySelector(':scope > span:not(.weg-native-group-count)');
        if (title && title.textContent !== name) title.textContent = name;
        disclosure.disabled = false;
        setAttributeIfChanged(disclosure, 'aria-expanded', String(!collapsed));
        setAttributeIfChanged(disclosure, 'title', `折叠/展开只读数据库分组「${name}」`);
    }
    const count = parent.querySelector('.weg-native-group-disclosure > .weg-native-group-count');
    const label = formatNativeGroupCount({ pageCount, totalCount: total, isDerived: true, paginated });
    parent.dataset.wegCountText = label;
    if (count && count.textContent !== label) count.textContent = label;
}

async function toggleNativeGroup(groupId) {
    const book = visibleBook;
    if (!book || !groupId || nativeActions?.busy) return;
    try {
        await nativeActions?.toggleGroup?.(book, groupId);
    } catch (error) {
        showToast('error', `切换分组失败：${error?.message || ''}`);
    }
    if (visibleBook !== book || !decoratedList?.isConnected) return;
    refreshNativeRows();
}

function setAttributeIfChanged(element, name, value) {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

function updateGroupControls(parent, name, collapsed, canFold, total, enabled, radio, partial, paused, pageCount = total) {
    const disclosure = parent.querySelector('.weg-native-group-disclosure');
    const toggle = parent.querySelector('.weg-native-group-switch');
    const groupId = parent.dataset.groupId;
    setAttributeIfChanged(parent, 'data-weg-group-state', enabled > 0 ? 'on' : 'off');
    const title = disclosure.querySelector(':scope > span:not(.weg-native-group-count)');
    if (title.textContent !== name) title.textContent = name;
    if (disclosure.disabled === canFold) disclosure.disabled = !canFold;
    if (canFold) setAttributeIfChanged(disclosure, 'aria-expanded', String(!collapsed));
    else disclosure.removeAttribute('aria-expanded');
    const on = total > 0 && (radio ? enabled > 0 : enabled === total);
    const state = partial ? 'mixed' : on ? 'true' : enabled > 0 ? 'mixed' : 'false';
    setAttributeIfChanged(toggle, 'aria-checked', state);
    const action = enabled > 0 ? '关闭整组并记住搭配' : paused ? '恢复上次搭配' : '开启整组条目';
    const label = `${action}：${name}`;
    setAttributeIfChanged(toggle, 'aria-label', label);
    setAttributeIfChanged(toggle, 'title', label);
    const text = enabled > 0 ? '关闭本组' : paused ? '恢复本组' : '开启本组';
    if (toggle.textContent !== text) toggle.textContent = text;
    const count = parent.querySelector('.weg-native-group-count');
    const counts = formatNativeGroupCount({ pageCount, totalCount: total, enabledCount: enabled, isDerived: false, paginated: partial });
    parent.dataset.wegCountText = counts;
    if (count.textContent !== counts) count.textContent = counts;
    const disabled = total === 0 || Boolean(nativeActions?.busy);
    if (toggle.disabled !== disabled) toggle.disabled = disabled;
}

function finishGroupDrag(event) {
    if (headingDrag && (!event || event.pointerId === headingDrag.pointerId)) {
        finishHeadingDrag(event);
    }
    if (!groupDrag || (event && event.pointerId !== groupDrag.pointerId)) return;
    if (event?.type === 'lostpointercapture' && event.target !== groupDrag.handle) return;
    const drag = groupDrag;
    const { source, handle, pointerId, book, entryUid, frame, pendingSync, list } = drag;
    if (frame) {
        cancelAnimationFrame(frame);
        if (event?.type === 'pointerup' && isLiveEntryDrag(drag)) processGroupDrag();
    }
    const drop = drag.drop;
    const mayCommit = event?.type === 'pointerup' && drop && isLiveEntryDrag(drag);
    groupDrag = null;
    list.removeEventListener('touchmove', blockDraggedTouchMove, true);
    list.removeEventListener('touchcancel', cancelDraggedTouch, true);
    list.removeEventListener('touchend', cancelDraggedTouch, true);
    list.removeEventListener('selectstart', blockDragSelection, true);
    list.removeEventListener('contextmenu', blockDragSelection, true);
    source.classList.remove('weg-native-group-dragging');
    clearDropIndicator();
    try { if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId); } catch { /* already released */ }
    if (mayCommit) void commitNativeEntryMove(book, entryUid, drop);
    if (event && pendingSync?.list?.isConnected && getCurrentEditorWorldName() === pendingSync.worldName
        && pendingSync.list === document.getElementById('world_popup_entries_list') && !document.hidden) syncNativeEntryGroups(pendingSync.actions);
    if (!document.hidden) scheduleWakeAudit();
}

async function commitNativeEntryMove(book, uid, drop) {
    const session = nativeSession;
    try {
        const result = await nativeActions?.moveEntry?.(book, uid, drop);
        if (session !== nativeSession || !decoratedList?.isConnected || visibleBook !== book) return;
        if (!result?.ok) return;
        refreshNativeRows();
    } catch (error) {
        showToast('error', `移动条目失败：${error?.message || ''}`);
    }
}

// Only commit an explicitly saved order; ordinary group rendering leaves host DOM order alone.
export function applyNativeEntryOrder(worldName, orderedUids) {
    const list = decoratedList;
    if (visibleBook !== worldName || !list?.isConnected || !Array.isArray(orderedUids)) return;
    const rows = [...list.querySelectorAll(':scope > .world_entry[uid]:not(.ui-sortable-helper):not(.ui-sortable-placeholder)')];
    const byUid = new Map(rows.map((row) => [row.getAttribute('uid'), row]));
    const ordered = [];
    for (const uid of orderedUids) {
        const row = byUid.get(String(uid));
        if (!row) continue;
        ordered.push(row);
        byUid.delete(String(uid));
    }
    ordered.push(...byUid.values());
    if (!ordered.some((row, index) => rows[index] !== row)) return;
    const scroller = findScrollableContent(rows[0], document.getElementById('WorldInfo')?.parentElement);
    const scrollTop = scroller?.scrollTop;
    const fragment = document.createDocumentFragment();
    fragment.append(...ordered);
    list.append(fragment);
    refreshNativeRows();
    if (scroller) scroller.scrollTop = scrollTop;
}

function getDropIndicator() {
    if (!decoratedList) return null;
    if (dropIndicator?.isConnected && dropIndicator.parentElement === decoratedList) return dropIndicator;
    dropIndicator?.remove();
    dropIndicator = document.createElement('div');
    dropIndicator.className = 'weg-native-drop-indicator';
    dropIndicator.hidden = true;
    decoratedList.append(dropIndicator);
    return dropIndicator;
}

function clearDropIndicator() {
    dropIndicator?.remove();
    dropIndicator = null;
    decoratedList?.querySelectorAll('.weg-native-drop-into').forEach((heading) => heading.classList.remove('weg-native-drop-into'));
}

/**
 * R64: cache all visible block rects once per frame so dropping stays cheap and the page never
 * re-renders while a drag is active. Blocks follow the visual (order-property) sequence.
 */
function buildDragGeometry() {
    if (!groupDrag || !decoratedList?.isConnected) return;
    const list = decoratedList;
    const listRect = list.getBoundingClientRect();
    const blocks = [];
    for (const element of list.children) {
        if (element === groupDrag.indicator || element.id === 'WIEntryHeaderTitlesPC'
            || element.classList.contains('weg-native-list-sticky') || !element.getClientRects().length) continue;
        const rect = element.getBoundingClientRect();
        if (rect.height <= 0) continue;
        if (element.classList.contains(HEADING_CLASS)) {
            if (element.dataset.wegDerivedDb === '1') continue;
            blocks.push({ type: 'group', groupId: element.dataset.groupId, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
        } else if (element.classList.contains('world_entry') && element.hasAttribute('uid')) {
            if (element.dataset.wegNativeDerivedMember === '1') continue;
            const groupId = rowGroupIds.get(element) || SPECIAL_GROUP_UNGROUPED;
            blocks.push({
                type: groupId === SPECIAL_GROUP_UNGROUPED ? 'top' : 'member',
                uid: element.getAttribute('uid'), groupId,
                top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right,
            });
        }
    }
    blocks.sort((a, b) => a.top - b.top);
    groupDrag.geometry = { blocks, listRect, scrollTop: list.scrollTop };
}

/** Hovering a folder body means "move into it"; hovering a real gap means "back to top level". */
function computeDragDrop(y) {
    const geometry = groupDrag?.geometry;
    if (!geometry?.blocks.length) return null;
    const blocks = geometry.blocks;
    const inside = blocks.find((block) => y >= block.top && y <= block.bottom);
    if (inside) {
        const middle = inside.top + (inside.bottom - inside.top) / 2;
        if (inside.type === 'group') {
            // The thin strip on a folder's upper edge means "between folders", the body means "into it".
            if (y < inside.top + 6) return { kind: 'top', beforeGroupId: inside.groupId };
            return { kind: 'group', groupId: inside.groupId };
        }
        if (inside.type === 'member') return { kind: 'member', groupId: inside.groupId, targetUid: inside.uid, after: y > middle };
        return { kind: 'top', targetUid: inside.uid, after: y > middle };
    }
    let above = null;
    let below = null;
    for (const block of blocks) {
        if (block.bottom <= y) above = block;
        else if (!below && block.top >= y) below = block;
    }
    if (above && below && below.type === 'member' && above.type !== 'top' && above.groupId === below.groupId) {
        return { kind: 'member', groupId: below.groupId, targetUid: below.uid, after: false };
    }
    if (below?.type === 'group') return { kind: 'top', beforeGroupId: below.groupId };
    if (below?.type === 'top') return { kind: 'top', targetUid: below.uid, after: false };
    if (above?.type === 'member') return { kind: 'top', afterGroupId: above.groupId };
    return { kind: 'top', after: true };
}

function sameDrop(a, b) {
    if (!a || !b) return a === b;
    return a.kind === b.kind && a.groupId === b.groupId && a.targetUid === b.targetUid
        && a.beforeGroupId === b.beforeGroupId && a.afterGroupId === b.afterGroupId
        && Boolean(a.after) === Boolean(b.after);
}

function dropLineRect(drop) {
    const geometry = groupDrag?.geometry;
    if (!geometry) return null;
    const blocks = geometry.blocks;
    if (drop.kind === 'member' || (drop.kind === 'top' && drop.targetUid)) {
        const block = blocks.find((item) => item.uid === String(drop.targetUid));
        return block ? { top: drop.after ? block.bottom : block.top, left: block.left, width: block.right - block.left } : null;
    }
    if (drop.beforeGroupId) {
        const block = blocks.find((item) => item.type === 'group' && item.groupId === drop.beforeGroupId);
        return block ? { top: block.top, left: block.left, width: block.right - block.left } : null;
    }
    if (drop.afterGroupId) {
        const groupBlocks = blocks.filter((item) => item.groupId === drop.afterGroupId);
        if (!groupBlocks.length) return null;
        return { top: Math.max(...groupBlocks.map((item) => item.bottom)), left: blocks[0].left, width: blocks[0].right - blocks[0].left };
    }
    return { top: Math.max(...blocks.map((item) => item.bottom)), left: blocks[0].left, width: blocks[0].right - blocks[0].left };
}

function showDragDrop(drop) {
    const geometry = groupDrag?.geometry;
    const indicator = groupDrag?.indicator;
    if (!geometry || !indicator) return;
    decoratedList.querySelectorAll('.weg-native-drop-into').forEach((element) => element.classList.remove('weg-native-drop-into'));
    indicator.hidden = true;
    if (!drop) return;
    if (drop.kind === 'group') {
        groupHeadings.get(drop.groupId)?.classList.add('weg-native-drop-into');
        return;
    }
    const line = dropLineRect(drop);
    if (!line) return;
    const { listRect, scrollTop } = geometry;
    indicator.hidden = false;
    indicator.classList.toggle('is-top', drop.kind === 'top');
    indicator.classList.toggle('is-member', drop.kind === 'member');
    indicator.style.top = `${Math.round(line.top - listRect.top + scrollTop)}px`;
    indicator.style.left = `${Math.round(line.left - listRect.left + (drop.kind === 'member' ? 18 : 0))}px`;
    indicator.style.width = `${Math.max(0, Math.round(line.width - (drop.kind === 'member' ? 18 : 0)))}px`;
}

function processGroupDrag() {
    if (!groupDrag) return;
    groupDrag.frame = 0;
    if (!groupDrag.geometry) buildDragGeometry();
    const drop = computeDragDrop(groupDrag.lastY);
    if (sameDrop(drop, groupDrag.drop)) return;
    groupDrag.drop = drop;
    showDragDrop(drop);
}

function finishHeadingDrag(event) {
    if (!headingDrag || (event && event.pointerId !== headingDrag.pointerId)) return;
    const { sourceHeading, groupId, book, pointerId, active, targetGroupId, placement } = headingDrag;
    headingDrag = null;
    sourceHeading?.classList?.remove('weg-native-group-heading-dragging');
    for (const h of groupHeadings.values()) {
        h.classList.remove('weg-native-heading-drop-before', 'weg-native-heading-drop-after');
    }
    if (sourceHeading?.hasPointerCapture?.(pointerId)) sourceHeading.releasePointerCapture(pointerId);
    if (active) {
        suppressNextHeadingClick = true;
        setTimeout(() => { suppressNextHeadingClick = false; }, 0);
        if (event?.type === 'pointerup' && targetGroupId && targetGroupId !== groupId && visibleBook === book && !nativeActions?.busy) {
            const currentIds = groupMarkers.map((h) => h.dataset.groupId).filter(Boolean);
            const state = getNativeGroupingState(book);
            const nextOrder = reorderNativeDisplayGroupOrder(
                state?.config?.nativeDisplayGroupOrder,
                currentIds,
                groupId,
                targetGroupId,
                placement === 'after',
            );
            if (state?.config) state.config.nativeDisplayGroupOrder = nextOrder;
            if (typeof nativeActions?.reorderNativeDisplayGroups === 'function') {
                void Promise.resolve(nativeActions.reorderNativeDisplayGroups(book, nextOrder)).finally(() => {
                    if (visibleBook === book && decoratedList?.isConnected) refreshNativeRows();
                });
            } else {
                refreshNativeRows();
            }
        }
    }
}

function moveHeadingDrag(event) {
    if (!headingDrag || headingDrag.pointerId !== event.pointerId) return;
    headingDrag.lastY = event.clientY;
    if (!headingDrag.active) {
        if (Math.abs(event.clientY - headingDrag.startY) < 6) return;
        headingDrag.active = true;
        headingDrag.sourceHeading.classList.add('weg-native-group-heading-dragging');
        headingDrag.sourceHeading.setPointerCapture?.(event.pointerId);
    }
    for (const h of groupHeadings.values()) {
        h.classList.remove('weg-native-heading-drop-before', 'weg-native-heading-drop-after');
    }
    let bestTarget = null;
    let bestPlacement = 'before';
    let bestDist = Infinity;
    for (const marker of groupMarkers) {
        const gid = marker.dataset.groupId;
        if (!gid || gid === headingDrag.groupId) continue;
        const rect = marker.getBoundingClientRect?.();
        if (!rect) continue;
        const mid = rect.top + rect.height / 2;
        const dist = Math.abs(event.clientY - mid);
        if (dist < bestDist) {
            bestDist = dist;
            bestTarget = marker;
            bestPlacement = event.clientY < mid ? 'before' : 'after';
        }
    }
    if (bestTarget) {
        headingDrag.targetGroupId = bestTarget.dataset.groupId;
        headingDrag.placement = bestPlacement;
        bestTarget.classList.add(bestPlacement === 'before' ? 'weg-native-heading-drop-before' : 'weg-native-heading-drop-after');
    } else {
        headingDrag.targetGroupId = null;
    }
}

function startHeadingDrag(event) {
    if (event.button !== 0 || !event.isPrimary) return;
    if (event.target.closest?.('.weg-native-group-switch, [data-weg-native-group-toggle]')) return;
    const heading = event.target.closest?.(`.${HEADING_CLASS}[data-group-id]`);
    if (!heading || !decoratedList?.contains(heading) || nativeActions?.busy || groupMarkers.length < 2) return;
    const groupId = heading.dataset.groupId;
    if (!groupId || heading.dataset.wegReadonly === 'true') return;
    finishHeadingDrag();
    headingDrag = {
        sourceHeading: heading,
        groupId,
        book: visibleBook,
        pointerId: event.pointerId,
        startY: event.clientY,
        lastY: event.clientY,
        active: false,
        targetGroupId: null,
        placement: 'before',
    };
}

function isReadOnlyHandle(source, handle) {
    return rowReadOnly.has(source) || source.dataset.wegReadonly === 'true'
        || source.dataset.wegDbReadonly === '1' || handle.dataset.wegDbReadonly === '1';
}

function isLiveEntryDrag(drag) {
    return Boolean(drag && drag.list === decoratedList && drag.list.isConnected
        && drag.list.contains(drag.source) && drag.source.contains(drag.handle)
        && drag.source.getAttribute('uid') === drag.entryUid && rowGroupIds.has(drag.source)
        && visibleBook === drag.book && getCurrentEditorWorldName() === drag.book
        && !document.hidden && !nativeActions?.busy && !drag.handle.disabled
        && drag.handle.getAttribute('aria-disabled') !== 'true' && !isReadOnlyHandle(drag.source, drag.handle));
}

function isDragHandleEvent(event, drag = groupDrag) {
    return Boolean(drag && event.target.closest?.('.drag-handle') === drag.handle);
}

function blockDraggedTouchMove(event) {
    // The touch target stays on the original handle, even when the finger moves outside it.
    // Never suppress another finger's interaction or a scroll starting in the entry body.
    if (!isDragHandleEvent(event)) return;
    if (!isLiveEntryDrag(groupDrag)) { finishGroupDrag(); return; }
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
}

function cancelDraggedTouch(event) {
    // Pointerup normally occurs before touchend. A touch ending without pointerup is a cancel.
    if (isDragHandleEvent(event)) finishGroupDrag();
}

function blockDragSelection(event) {
    if (!isDragHandleEvent(event) || !isLiveEntryDrag(groupDrag)) return;
    if (event.cancelable) event.preventDefault();
    const selection = window.getSelection?.();
    const handle = groupDrag.handle;
    if (selection?.anchorNode && selection.focusNode
        && handle.contains(selection.anchorNode) && handle.contains(selection.focusNode)) selection.removeAllRanges();
}

function cancelHiddenDrag() {
    if (document.hidden) finishGroupDrag();
}

function startGroupDrag(event) {
    const handle = event.target.closest?.('.drag-handle');
    if (!handle) {
        startHeadingDrag(event);
        return;
    }
    if (handle.disabled || handle.getAttribute('aria-disabled') === 'true' || event.button !== 0 || !event.isPrimary) return;
    const source = handle.closest('.world_entry[uid]');
    if (!source || !decoratedList?.contains(source) || nativeActions?.busy || !rowGroupIds.has(source) || document.hidden) return;
    if (isReadOnlyHandle(source, handle)) return;
    finishGroupDrag();
    // Keep capture on the handle itself: iOS touch pointers may already have implicit
    // capture there. Moving it to the row can fire lostpointercapture mid-gesture.
    try { handle.setPointerCapture(event.pointerId); } catch { return; }
    event.preventDefault();
    event.stopPropagation();
    const list = decoratedList;
    groupDrag = {
        source, handle, list, book: visibleBook, pointerId: event.pointerId, entryUid: source.getAttribute('uid'),
        drop: null, frame: 0, geometry: null, lastY: event.clientY, indicator: null,
    };
    if (event.pointerType === 'touch') {
        list.addEventListener('touchmove', blockDraggedTouchMove, { capture: true, passive: false });
        list.addEventListener('touchcancel', cancelDraggedTouch, true);
        list.addEventListener('touchend', cancelDraggedTouch, true);
    }
    list.addEventListener('selectstart', blockDragSelection, true);
    list.addEventListener('contextmenu', blockDragSelection, true);
    groupDrag.indicator = getDropIndicator();
    source.classList.add('weg-native-group-dragging');
    buildDragGeometry();
}

function blockHostDrag(event) {
    // The grouped list uses CSS order, while the host sortable writes DOM order.
    // Keep the original row in flow instead of creating an order:0 placeholder.
    const handle = event.target.closest?.('.drag-handle');
    if (!handle) return;
    const source = handle.closest?.('.world_entry[uid]');
    if (!source || !decoratedList?.contains(source)) return;
    const isReadonlyRow = isReadOnlyHandle(source, handle);
    if (!isReadonlyRow && !(isDragHandleEvent(event) && isLiveEntryDrag(groupDrag))) return;
    // touchstart stays passive: touch-action on the handle excludes the native pan;
    // capture stops Touch Punch from starting a second, conflicting sortable gesture.
    if (event.type !== 'touchstart' && event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
}

function moveGroupDrag(event) {
    if (headingDrag?.pointerId === event.pointerId) {
        moveHeadingDrag(event);
        return;
    }
    if (groupDrag?.pointerId !== event.pointerId) return;
    if (!isLiveEntryDrag(groupDrag)) { finishGroupDrag(); return; }
    groupDrag.lastY = event.clientY;
    if (!groupDrag.frame) groupDrag.frame = requestAnimationFrame(processGroupDrag);
}

function handleDormantClassMutations(mutations) {
    for (const mutation of mutations) {
        const target = mutation.target;
        if (target?.nodeType === 1 && target.hasAttribute(FORCE_AWAKE_ATTR) && !target.classList.contains('dormant')) {
            target.removeAttribute(FORCE_AWAKE_ATTR);
        }
    }
}

function reconcileVisibleDormantRows(session, targetList, isFollowUp = false) {
    wakeAuditFrame = 0;
    if (session !== nativeSession || !decoratedList?.isConnected || decoratedList !== targetList || groupDrag) return;
    const rows = [...targetList.querySelectorAll(':scope > .world_entry[uid]')];
    if (!rows.length) return;
    let visTop = 0;
    let visBottom = typeof window !== 'undefined' ? (window.visualViewport?.height ?? window.innerHeight ?? 0) : 0;
    const drawer = typeof document !== 'undefined' ? document.getElementById('WorldInfo') : null;
    if (drawer?.isConnected) {
        const drawerRect = drawer.getBoundingClientRect();
        visTop = Math.max(visTop, drawerRect.top);
        visBottom = Math.min(visBottom, drawerRect.bottom);
    }
    const listStyle = typeof getComputedStyle === 'function' ? getComputedStyle(targetList) : null;
    if (listStyle && (listStyle.overflowY === 'auto' || listStyle.overflowY === 'scroll'
        || listStyle.overflowY === 'hidden' || listStyle.overflowY === 'clip')) {
        const listRect = targetList.getBoundingClientRect();
        visTop = Math.max(visTop, listRect.top);
        visBottom = Math.min(visBottom, listRect.bottom);
    }
    const span = Math.max(0, visBottom - visTop);
    if (span <= 0) {
        for (const row of rows) {
            if (row.hasAttribute(FORCE_AWAKE_ATTR)) row.removeAttribute(FORCE_AWAKE_ATTR);
        }
        return;
    }
    const buffer = Math.round(span * 0.5);
    const bandTop = visTop - buffer;
    const bandBottom = visBottom + buffer;
    let wokeCount = 0;
    for (const row of rows) {
        if (row.hidden || row.classList.contains(COLLAPSED_CLASS)) {
            if (row.hasAttribute(FORCE_AWAKE_ATTR)) row.removeAttribute(FORCE_AWAKE_ATTR);
            continue;
        }
        const isDormant = row.classList.contains('dormant');
        const hasForceAwake = row.hasAttribute(FORCE_AWAKE_ATTR);
        if (!isDormant && !hasForceAwake) continue;
        const rect = row.getBoundingClientRect();
        const inBand = rect.height > 0 && rect.bottom > bandTop && rect.top < bandBottom;
        if (!inBand) {
            if (row.hasAttribute(FORCE_AWAKE_ATTR)) row.removeAttribute(FORCE_AWAKE_ATTR);
            continue;
        }
        if (row.classList.contains('dormant')) {
            if (row.getAttribute(FORCE_AWAKE_ATTR) !== '1') {
                row.setAttribute(FORCE_AWAKE_ATTR, '1');
                wokeCount++;
            }
            continue;
        }
        if (row.hasAttribute(FORCE_AWAKE_ATTR)) row.removeAttribute(FORCE_AWAKE_ATTR);
        if (typeof getComputedStyle === 'function' && getComputedStyle(row).contentVisibility === 'hidden') {
            row.setAttribute(FORCE_AWAKE_ATTR, '1');
            wokeCount++;
        }
    }
    if (wokeCount > 0 && !isFollowUp && typeof requestAnimationFrame === 'function') {
        wakeAuditFrame = requestAnimationFrame(() => reconcileVisibleDormantRows(session, targetList, true));
    }
}

function scheduleWakeAudit() {
    if (!drawerActive || !decoratedList?.isConnected || groupDrag) return;
    if (wakeAuditFrame) return;
    const session = nativeSession;
    const targetList = decoratedList;
    if (typeof requestAnimationFrame === 'function') {
        wakeAuditFrame = requestAnimationFrame(() => reconcileVisibleDormantRows(session, targetList));
        return;
    }
    reconcileVisibleDormantRows(session, targetList);
}

function scheduleWakeAuditAfterScroll() {
    if (!drawerActive || !decoratedList?.isConnected || groupDrag) return;
    if (wakeScrollTimer) clearTimeout(wakeScrollTimer);
    const session = nativeSession;
    const targetList = decoratedList;
    wakeScrollTimer = setTimeout(() => {
        wakeScrollTimer = 0;
        if (session !== nativeSession || decoratedList !== targetList || !targetList?.isConnected || groupDrag) return;
        scheduleWakeAudit();
    }, WAKE_SCROLL_SETTLE_MS);
}

function handleNativeScroll(event) {
    if (!drawerActive) return;
    if (event.target === document || event.target === decoratedList || event.target.contains?.(decoratedList)) {
        scheduleStickyUpdate();
        scheduleWakeAuditAfterScroll();
    }
    if (groupDrag) {
        groupDrag.geometry = null;
        if (!groupDrag.frame) groupDrag.frame = requestAnimationFrame(processGroupDrag);
    }
}

function getLastVisibleGroupRowBottom(groupId) {
    const memberRows = groupVisibleRows.get(groupId);
    if (!Array.isArray(memberRows) || memberRows.length === 0) return -Infinity;
    for (let i = memberRows.length - 1; i >= 0; i -= 1) {
        const row = memberRows[i];
        if (!row?.isConnected || row.hidden || row.classList.contains(COLLAPSED_CLASS)) continue;
        const rect = row.getBoundingClientRect?.();
        if (!rect) continue;
        if (rect.height === 0 && rect.top === 0 && rect.bottom === 0) continue;
        return Number.isFinite(rect.bottom) ? rect.bottom : -Infinity;
    }
    return -Infinity;
}

function scheduleStickyUpdate() {
    if (!drawerActive) return;
    if (stickyBar && !stickyFrame) stickyFrame = requestAnimationFrame(updateStickyGroup);
}

function updateStickyGroup() {
    stickyFrame = 0;
    if (!stickyBar?.isConnected) return;
    const controls = stickyBar.querySelector('.weg-native-sticky-group');
    if (!controls?.querySelector('.weg-native-group-disclosure > span:not(.weg-native-group-count)')
        || !controls.querySelector('[data-weg-native-group-toggle]') || !controls.querySelector('.weg-native-group-count')) {
        syncStickyBar(decoratedList);
        return;
    }
    const top = stickyBar.getBoundingClientRect().top;
    let low = 0;
    let high = groupMarkers.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (groupMarkers[middle].getBoundingClientRect().top < top - 1) low = middle + 1;
        else high = middle;
    }
    const id = groupMarkers[low - 1]?.dataset.groupId;
    const heading = groupHeadings.get(id);
    const show = Boolean(
        heading
        && !collapsedGroups.has(id)
        && getLastVisibleGroupRowBottom(id) > top + 1,
    );
    const derived = heading?.dataset?.wegDerivedDb === '1';
    if (stickyBar.hidden !== Boolean(show && derived)) stickyBar.hidden = Boolean(show && derived);
    if (derived) {
        controls.hidden = true;
        return;
    }
    if (controls.hidden !== !show) controls.hidden = !show;
    if (!show) return;
    if (controls.dataset.groupId !== id) controls.dataset.groupId = id;
    setAttributeIfChanged(controls, 'data-weg-group-state', heading.dataset.wegGroupState);
    const sourceDisclosure = heading.querySelector('.weg-native-group-disclosure');
    const sourceToggle = heading.querySelector('.weg-native-group-switch');
    const disclosure = controls.querySelector('.weg-native-group-disclosure');
    const toggle = controls.querySelector('.weg-native-group-switch');
    const name = sourceDisclosure.querySelector(':scope > span:not(.weg-native-group-count)').textContent;
    const title = disclosure.querySelector(':scope > span:not(.weg-native-group-count)');
    if (title.textContent !== name) title.textContent = name;
    disclosure.disabled = sourceDisclosure.disabled;
    if (sourceDisclosure.disabled) disclosure.removeAttribute('aria-expanded');
    else setAttributeIfChanged(disclosure, 'aria-expanded', 'true');
    toggle.disabled = sourceToggle.disabled;
    for (const name of ['aria-checked', 'aria-label', 'title']) {
        setAttributeIfChanged(toggle, name, sourceToggle.getAttribute(name));
    }
    if (toggle.textContent !== sourceToggle.textContent) toggle.textContent = sourceToggle.textContent;
    const count = controls.querySelector('.weg-native-group-count');
    const sourceCount = heading.dataset.wegCountText || heading.querySelector('.weg-native-group-count').textContent;
    if (count.textContent !== sourceCount) count.textContent = sourceCount;
}

function syncStickyBar(list) {
    if (!list?.isConnected) return;
    const columns = ensureNativeTitleHeader(list);
    if (!stickyBar?.isConnected || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-disclosure > span:not(.weg-native-group-count)')
        || !stickyBar.querySelector('.weg-native-sticky-group > [data-weg-native-group-toggle]')
        || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-disclosure > .weg-native-group-count')) {
        stickyBar?.remove();
        stickyBar = document.createElement('div');
        stickyBar.className = 'weg-native-list-sticky';
        stickyBar.hidden = false;
        const bar = document.createElement('div');
        const controls = document.createElement('div');
        controls.className = 'weg-native-sticky-group';
        guardHeadingSelection(controls);
        controls.hidden = true;
        makeGroupControls(controls, () => controls.dataset.groupId);
        bar.append(controls);
        stickyBar.append(bar);
        document.addEventListener('scroll', handleNativeScroll, { capture: true, passive: true });
        window.addEventListener('resize', scheduleStickyUpdate, { passive: true });
    }
    if (columns && columns.nextElementSibling !== stickyBar) columns.after(stickyBar);
    else if (!columns && list.firstElementChild !== stickyBar) list.prepend(stickyBar);
    scheduleStickyUpdate();
}

function refreshNativeRows() {
    if (!decoratedList || !visibleBook || groupDrag) return;
    const anchorTarget = groupMarkers.find((h) => h.isConnected) || decoratedList.querySelector('.world_entry[uid]');
    const scroller = anchorTarget ? findScrollableContent(anchorTarget, document.getElementById('WorldInfo')?.parentElement) : null;
    const scrollerTop = scroller?.getBoundingClientRect?.().top || 0;
    const anchorOffset = anchorTarget && scroller ? Math.max(0, (anchorTarget.getBoundingClientRect?.().top || 0) - scrollerTop) : null;
    syncGroupRows(decoratedList, getNativeGroupingState(visibleBook));
    updateNativeLayout();
    if (scroller && anchorTarget?.isConnected && anchorOffset !== null) {
        restoreContentAnchor(scroller, anchorTarget, anchorOffset);
    }
}

function handleNativeEntryToggle(event) {
    if (event.target.closest?.('.killSwitch, [name="entryKillSwitch"]')) refreshNativeRows();
}

function scheduleNativeThemeSync() {
    if (!drawerActive) return;
    if (nativeThemeFrame) return;
    if (typeof requestAnimationFrame === 'function') {
        nativeThemeFrame = requestAnimationFrame(() => {
            nativeThemeFrame = 0;
            syncNativeEntryGroupsTheme();
        });
        return;
    }
    syncNativeEntryGroupsTheme();
}

function parseRgbColor(raw) {
    const m = String(raw ?? '').trim().match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (!m) return null;
    const r = Math.max(0, Math.min(255, Math.round(Number(m[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(m[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(m[3]))));
    const a = m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])));
    return [r, g, b, a];
}

function compositeOverRgb(fg, bg) {
    const a = fg[3];
    return [
        Math.round(fg[0] * a + bg[0] * (1 - a)),
        Math.round(fg[1] * a + bg[1] * (1 - a)),
        Math.round(fg[2] * a + bg[2] * (1 - a)),
    ];
}

const HOST_OPTICAL_PROPS = [
    '--weg-host-head-bg',
    '--weg-host-head-border',
    '--weg-host-head-color',
    '--weg-native-sticky-bg',
    '--weg-native-sticky-opaque-bg',
];

/**
 * Sample bounded optical color values (background, border, text) from a live host drawer header
 * without ever attaching `.inline-drawer-header` or any host interactive class to WBO nodes (R24-5/32).
 * Always composites translucent backgrounds over an opaque backing for 100% opaque sticky headers.
 */
export function sampleHostHeaderOpticalVars(list, mode = 'dark') {
    const fallbackBacking = mode === 'light' ? [246, 247, 251] : [31, 35, 43];
    if (!list || typeof globalThis.getComputedStyle !== 'function') {
        const opaque = `rgb(${fallbackBacking[0]}, ${fallbackBacking[1]}, ${fallbackBacking[2]})`;
        return { bg: '', border: '', color: '', stickyOpaque: opaque };
    }
    const probe = list.querySelector?.('.world_entry .inline-drawer-header')
        || globalThis.document?.querySelector?.('#WorldInfo .inline-drawer-header')
        || globalThis.document?.getElementById?.('WorldInfo')
        || list;
    let backing = fallbackBacking;
    for (const hostEl of [globalThis.document?.getElementById?.('WorldInfo'), globalThis.document?.body]) {
        if (!hostEl) continue;
        try {
            const parsed = parseRgbColor(globalThis.getComputedStyle(hostEl)?.backgroundColor);
            if (parsed && parsed[3] > 0.05) {
                backing = parsed[3] >= 0.99 ? parsed.slice(0, 3) : compositeOverRgb(parsed, fallbackBacking);
                break;
            }
        } catch { /* ignore */ }
    }
    try {
        const cs = globalThis.getComputedStyle(probe);
        const bgRgba = parseRgbColor(cs?.backgroundColor);
        const borderRgba = parseRgbColor(cs?.borderTopColor || cs?.borderColor);
        const colorRgba = parseRgbColor(cs?.color);
        const bg = bgRgba && bgRgba[3] > 0.01 ? cs.backgroundColor.trim() : '';
        const border = borderRgba && borderRgba[3] > 0.01 ? (cs.borderTopColor || cs.borderColor).trim() : '';
        const color = colorRgba && colorRgba[3] > 0.05 ? cs.color.trim() : '';
        const opaqueRgb = bgRgba && bgRgba[3] > 0.01
            ? (bgRgba[3] >= 0.99 ? bgRgba.slice(0, 3) : compositeOverRgb(bgRgba, backing))
            : backing;
        return {
            bg,
            border,
            color,
            stickyOpaque: `rgb(${opaqueRgb[0]}, ${opaqueRgb[1]}, ${opaqueRgb[2]})`,
        };
    } catch {
        const opaque = `rgb(${fallbackBacking[0]}, ${fallbackBacking[1]}, ${fallbackBacking[2]})`;
        return { bg: '', border: '', color: '', stickyOpaque: opaque };
    }
}

function clearHostOpticalVars(list) {
    if (!list?.style) return;
    for (const prop of HOST_OPTICAL_PROPS) {
        list.style.removeProperty(prop);
    }
}

export function syncNativeEntryGroupsTheme(settings = null, { updateLayout = true } = {}) {
    if (!decoratedList || !nativeActions) return;
    const themeSettings = settings || getNativeGroupingState(visibleBook).themeSettings;
    const { visualShell, shape, hostHeaderSkin, followNativeTheme } = resolveNativeGroupVisualConfig(themeSettings);
    const { palette, mode } = followNativeTheme === false
        ? nativeActions.getTheme(themeSettings)
        : { palette: 'host', mode: detectHostColorScheme() };
    const isClassicShell = visualShell === 'classic';
    const isLiquid = !isClassicShell && (
        themeSettings?.uiStyle === 'liquid'
        || Boolean(document?.documentElement?.classList?.contains?.('weg-ui-liquid'))
    );
    decoratedList.classList.toggle('weg-native-themed', true);
    decoratedList.classList.toggle('weg-theme-light', mode === 'light');
    decoratedList.classList.toggle('weg-theme-dark', mode !== 'light');
    decoratedList.classList.toggle('weg-ui-liquid', isLiquid);
    setAttributeIfChanged(decoratedList, 'data-weg-palette', palette);
    setAttributeIfChanged(decoratedList, 'data-weg-native-shell', visualShell);
    if (isClassicShell) {
        decoratedList.removeAttribute('data-weg-native-shape');
        decoratedList.removeAttribute('data-weg-native-host-skin');
        clearHostOpticalVars(decoratedList);
    } else {
        setAttributeIfChanged(decoratedList, 'data-weg-native-shape', shape);
        if (hostHeaderSkin) {
            const sampled = sampleHostHeaderOpticalVars(decoratedList, mode);
            setAttributeIfChanged(decoratedList, 'data-weg-native-host-skin', 'on');
            if (sampled.bg) decoratedList.style.setProperty('--weg-host-head-bg', sampled.bg);
            else decoratedList.style.removeProperty('--weg-host-head-bg');
            if (sampled.border) decoratedList.style.setProperty('--weg-host-head-border', sampled.border);
            else decoratedList.style.removeProperty('--weg-host-head-border');
            if (sampled.color) decoratedList.style.setProperty('--weg-host-head-color', sampled.color);
            else decoratedList.style.removeProperty('--weg-host-head-color');
            decoratedList.style.setProperty('--weg-native-sticky-bg', sampled.stickyOpaque);
            decoratedList.style.setProperty('--weg-native-sticky-opaque-bg', sampled.stickyOpaque);
        } else {
            decoratedList.removeAttribute('data-weg-native-host-skin');
            clearHostOpticalVars(decoratedList);
        }
    }
    if (updateLayout) updateNativeLayout();
}

function syncGroupRows(list, { config, disabledByUid, banners, themeSettings }) {
    markBookSwitchSyncStart();
    const rows = [...(list?.querySelectorAll('.world_entry[uid]:not(.ui-sortable-helper):not(.ui-sortable-placeholder)') || [])];
    if (!visibleBook || !rows?.length) {
        clearNativeGroupRows();
        markBookSwitchSyncEnd(0, 0);
        return;
    }
    const databaseView = getNativeDatabaseView(visibleBook, rows, { config, themeSettings });
    if (!config?.groups?.length && !databaseView.sections.length) {
        clearNativeGroupRows();
        markBookSwitchSyncEnd(rows.length, 0);
        return;
    }
    if (decoratedList !== list) {
        clearNativeGroupRows();
        decoratedList = list;
        for (const type of protectedEvents) list.addEventListener(type, protectNativeEntry, true);
        list.addEventListener('click', handleNativeEntryToggle);
        list.addEventListener('pointerdown', startGroupDrag, true);
        list.addEventListener('mousedown', blockHostDrag, true);
        list.addEventListener('touchstart', blockHostDrag, { capture: true, passive: true });
        document.addEventListener('visibilitychange', cancelHiddenDrag);
        list.addEventListener('pointermove', moveGroupDrag);
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) list.addEventListener(type, finishGroupDrag);
        if (typeof MutationObserver === 'function') {
            nativeThemeObserver = new MutationObserver(records => {
                if (records.some(record => record.target === document.documentElement)) scheduleNativeThemeSync();
                handleDormantClassMutations(records.filter(record => record.target !== document.documentElement));
            });
        }
        drawerLifecycleUnsub?.();
        drawerLifecycleUnsub = onWorldInfoDrawerActiveChange((active) => {
            drawerActive = Boolean(active) || !document?.getElementById?.('WorldInfo');
            if (!drawerActive) {
                finishGroupDrag();
                if (stickyFrame) { cancelAnimationFrame(stickyFrame); stickyFrame = 0; }
                if (nativeThemeFrame) { cancelAnimationFrame(nativeThemeFrame); nativeThemeFrame = 0; }
                if (wakeAuditFrame) { cancelAnimationFrame(wakeAuditFrame); wakeAuditFrame = 0; }
                if (wakeScrollTimer) { clearTimeout(wakeScrollTimer); wakeScrollTimer = 0; }
                return;
            }
            if (decoratedList?.isConnected) {
                scheduleNativeThemeSync();
                scheduleStickyUpdate();
                scheduleWakeAudit();
            }
        });
    }
    if (nativeThemeObserver) {
        nativeThemeObserver.disconnect();
        nativeThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
        for (const row of rows) nativeThemeObserver.observe(row, { attributes: true, attributeFilter: ['class'] });
    }
    // Measure columns after row order and visibility settle, once per sync.
    syncNativeEntryGroupsTheme(themeSettings || {}, { updateLayout: false });
    const groups = new Map((config?.groups || []).map((group) => [group.id, group]));
    const rowsByUid = new Map(rows.map((row) => [String(row.getAttribute('uid')), row]));
    const derivedGroups = new Map();
    const derivedByUid = new Map();
    for (const section of databaseView.sections || []) {
        const groupId = `${DERIVED_DB_GROUP_PREFIX}${section.id}`;
        const members = (section.entries || []).map((entry) => String(entry?.uid ?? ''))
            .filter((uid) => uid && rowsByUid.has(uid) && !config?.assignments?.[uid]);
        if (members.length === 0) continue;
        derivedGroups.set(groupId, { section, groupId, name: section.name || section.id, members });
        for (const uid of members) if (!derivedByUid.has(uid)) derivedByUid.set(uid, groupId);
    }
    const getGroupId = (uid) => {
        const derived = derivedByUid.get(String(uid));
        if (derived) return derived;
        const assigned = config?.assignments?.[uid];
        return groups.has(assigned) ? assigned : SPECIAL_GROUP_UNGROUPED;
    };
    const layout = computeNativeMixLayout(config, rows.map((row) => row.getAttribute('uid')).filter((uid) => !derivedByUid.has(String(uid))));
    let derivedOrder = 0;
    for (const value of layout.groupOrder.values()) derivedOrder = Math.max(derivedOrder, value + 1);
    for (const value of layout.rowOrder.values()) derivedOrder = Math.max(derivedOrder, value + 1);
    // WHY: database-derived folders sit below custom groups and ordinary top-level entries by default.
    for (const [groupId, derived] of derivedGroups) {
        layout.groupOrder.set(groupId, derivedOrder++);
        layout.groupMembers.set(groupId, derived.members);
        for (const uid of derived.members) layout.rowOrder.set(uid, derivedOrder++);
    }
    // R22-18: Apply per-book presentation-only display group order when explicitly configured.
    const displayOrder = Array.isArray(config?.nativeDisplayGroupOrder) ? config.nativeDisplayGroupOrder : [];
    if (displayOrder.length > 0) {
        const presentGroupIds = [...layout.groupOrder.keys()];
        const rankMap = new Map(displayOrder.map((id, idx) => [String(id), idx]));
        const orderedGroups = [...presentGroupIds].sort((a, b) => {
            const ra = rankMap.has(a) ? rankMap.get(a) : Number.MAX_SAFE_INTEGER;
            const rb = rankMap.has(b) ? rankMap.get(b) : Number.MAX_SAFE_INTEGER;
            if (ra !== rb) return ra - rb;
            return (layout.groupOrder.get(a) ?? 0) - (layout.groupOrder.get(b) ?? 0);
        });
        let cursor = 0;
        const groupedUids = new Set();
        for (const gid of orderedGroups) {
            layout.groupOrder.set(gid, cursor++);
            const members = layout.groupMembers.get(gid) || [];
            for (const uid of members) {
                layout.rowOrder.set(uid, cursor++);
                groupedUids.add(String(uid));
            }
        }
        for (const row of rows) {
            const uid = String(row.getAttribute('uid'));
            if (!groupedUids.has(uid)) {
                layout.rowOrder.set(uid, cursor++);
            }
        }
    }
    const readOnlyUids = new Set(nativeActions?.getReadOnlyUids?.(visibleBook, rows, databaseView) || []);
    for (const uid of databaseView.readOnlyUids || []) readOnlyUids.add(String(uid));
    rowGroupIds = new WeakMap();
    rowReadOnly = new WeakSet();
    list.classList.toggle('weg-native-sorted-groups', true);
    for (const row of rows) {
        const uid = row.getAttribute('uid');
        const groupId = getGroupId(uid);
        rowGroupIds.set(row, groupId);
        const isDerivedMember = derivedByUid.has(String(uid));
        const isReadOnly = readOnlyUids.has(String(uid ?? ''));
        if (isReadOnly) {
            rowReadOnly.add(row);
            setAttributeIfChanged(row, 'data-weg-readonly', 'true');
        } else row.removeAttribute('data-weg-readonly');
        row.classList.toggle('weg-native-db-readonly', isReadOnly);
        if (isReadOnly) setAttributeIfChanged(row, 'data-weg-db-readonly', '1');
        else row.removeAttribute('data-weg-db-readonly');
        row.classList.toggle('weg-native-db-derived-member', isDerivedMember);
        if (isDerivedMember) setAttributeIfChanged(row, 'data-weg-native-derived-member', '1');
        else row.removeAttribute('data-weg-native-derived-member');
        const handle = row.querySelector?.('.drag-handle');
        if (handle) {
            if (isReadOnly) {
                if (handle.draggable !== false || handle.getAttribute('draggable') !== 'false') handle.draggable = false;
                setAttributeIfChanged(handle, 'aria-disabled', 'true');
                setAttributeIfChanged(handle, 'data-weg-db-readonly', '1');
            } else {
                handle.removeAttribute('aria-disabled');
                handle.removeAttribute('data-weg-db-readonly');
            }
        }
        const isMember = groupId !== SPECIAL_GROUP_UNGROUPED;
        // R64: ungrouped rows stay as plain top-level entries instead of a synthetic "未分组" block.
        row.classList.toggle('weg-native-group-member', isMember);
        const rowOrder = String(layout.rowOrder.get(uid) ?? 0);
        if (row.style.getPropertyValue('--weg-native-order') !== rowOrder) row.style.setProperty('--weg-native-order', rowOrder);
    }
    const knownStates = new Map(disabledByUid);
    for (const row of rows) {
        const uid = row.getAttribute('uid');
        const disabled = row.classList.contains('disabledWIEntry');
        if (disabled || !knownStates.has(uid) || row.querySelector('.killSwitch, [name="entryKillSwitch"]')) {
            knownStates.set(uid, disabled);
        }
    }
    const partial = !disabledByUid && Boolean(document.getElementById('world_info_search')?.value
        || document.getElementById('world_info_pagination')?.querySelector('.paginationjs-next:not(.disabled), .paginationjs-prev:not(.disabled)'));
    const groupCounts = new Map();
    for (const [uid, disabled] of knownStates) {
        if (banners?.has(uid)) continue;
        const groupId = getGroupId(uid);
        const counts = groupCounts.get(groupId) || { total: 0, enabled: 0 };
        counts.total++;
        if (!disabled) counts.enabled++;
        groupCounts.set(groupId, counts);
    }
    groupMarkers = [];
    groupHeadings.clear();
    groupVisibleRows.clear();
    ensureNativeTitleHeader(list);
    const firstVisibleByGroup = new Map();
    for (const [groupId, members] of layout.groupMembers) {
        const memberRows = members.map((uid) => rowsByUid.get(uid)).filter(Boolean);
        if (memberRows.length > 0) {
            firstVisibleByGroup.set(groupId, memberRows[0].getAttribute('uid'));
            groupVisibleRows.set(groupId, memberRows);
        }
    }
    const existingHeadings = new Map([...list.querySelectorAll(`.${HEADING_CLASS}[data-group-id]`)]
        .map((heading) => [heading.dataset.groupId, heading]));
    const usedHeadings = new Set();
    for (const row of rows) {
        const uid = row.getAttribute('uid');
        const groupId = getGroupId(uid);
        const isMember = groupId !== SPECIAL_GROUP_UNGROUPED;
        const collapsed = isMember && (groupId.startsWith(DERIVED_DB_GROUP_PREFIX)
            ? (derivedCollapsedGroups.get(groupId) ?? true)
            : collapsedGroups.has(groupId));
        const firstRun = isMember && firstVisibleByGroup.get(groupId) === uid;
        row.classList.toggle('weg-native-group-start', firstRun);
        row.classList.toggle(COLLAPSED_CLASS, collapsed);
        if (collapsed && row.hasAttribute(FORCE_AWAKE_ATTR)) row.removeAttribute(FORCE_AWAKE_ATTR);
        if (!firstRun) continue;

        let heading = existingHeadings.get(groupId);
        const group = groups.get(groupId);
        const derived = derivedGroups.get(groupId);
        const name = group?.name || derived?.name || '未分组';
        if (!heading) {
            heading = document.createElement('div');
            heading.className = HEADING_CLASS;
            guardHeadingSelection(heading);
        }
        if (heading.dataset.groupId !== groupId) heading.dataset.groupId = groupId;
        if (derived) {
            heading.classList.add('weg-native-db-derived');
            if (!heading.querySelector(':scope > .weg-native-group-disclosure > span:not(.weg-native-group-count)')
                || !heading.querySelector(':scope > .weg-native-db-readonly-badge')
                || !heading.querySelector('.weg-native-group-disclosure > .weg-native-group-count')
                || heading.querySelector(':scope > .weg-native-group-switch')) {
                heading.replaceChildren();
                makeDerivedGroupControls(heading, () => heading.dataset.groupId);
            }
        } else if (!heading.querySelector(':scope > .weg-native-group-disclosure > span:not(.weg-native-group-count)')
            || !heading.querySelector(':scope > [data-weg-native-group-toggle]')
            || !heading.querySelector('.weg-native-group-disclosure > .weg-native-group-count')) {
            heading.classList.remove('weg-native-db-derived');
            heading.classList.remove('is-readonly');
            delete heading.dataset.wegDerivedDb;
            delete heading.dataset.wegDbSection;
            delete heading.dataset.wegReadonly;
            heading.removeAttribute('aria-readonly');
            heading.replaceChildren();
            makeGroupControls(heading, () => heading.dataset.groupId);
        }
        const headingOrder = String(layout.groupOrder.get(groupId) ?? 0);
        if (heading.style.getPropertyValue('--weg-native-order') !== headingOrder) heading.style.setProperty('--weg-native-order', headingOrder);
        if (row.previousElementSibling !== heading) row.before(heading);
        usedHeadings.add(heading);
        const pageCount = groupVisibleRows.get(groupId)?.length || 0;
        const rawCounts = groupCounts.get(groupId) || { total: pageCount, enabled: 0 };
        const total = derived
            ? Math.max(pageCount, derived.section?.entries?.length || rawCounts.total || 0)
            : Math.max(pageCount, rawCounts.total || 0);
        const enabled = rawCounts.enabled || 0;
        const isPaginated = partial || total > pageCount;
        if (derived) updateDerivedGroupControls(heading, name, collapsed, total, derived.section.id, pageCount, isPaginated);
        else updateGroupControls(heading, name, collapsed, groups.size > 0, total, enabled, group?.mode === GROUP_MODES.RADIO, isPaginated,
            Boolean(config?.pausedGroupStates?.[groupId]), pageCount);
        groupHeadings.set(groupId, heading);
    }
    for (const heading of list.querySelectorAll(`.${HEADING_CLASS}`)) if (!usedHeadings.has(heading)) heading.remove();
    groupMarkers = [...groupHeadings.entries()]
        .sort((a, b) => (layout.groupOrder.get(a[0]) ?? 0) - (layout.groupOrder.get(b[0]) ?? 0))
        .map(([, heading]) => heading);
    // R22-19: When config has groups but current page has zero grouped members, cleanly hide sticky bar without dropping visibleBook.
    if (groupHeadings.size === 0) {
        if (stickyBar) {
            stickyBar.hidden = true;
            const controls = stickyBar.querySelector('.weg-native-sticky-group');
            if (controls) controls.hidden = true;
        }
    } else {
        syncStickyBar(list);
    }
    scheduleWakeAudit();
    markBookSwitchSyncEnd(rows.length, groupHeadings.size);
}

export function syncNativeEntryGroups(actions) {
    if (typeof document === 'undefined') return;
    const list = document.getElementById('world_popup_entries_list'), worldName = getCurrentEditorWorldName();
    // Defer updates only for the same live drag. Switching books or rebuilding the
    // native list cancels it before old actions/UIDs can be applied to the new book.
    if (groupDrag) {
        if (list === groupDrag.list && worldName === groupDrag.book && !actions?.busy && isLiveEntryDrag(groupDrag)) {
            groupDrag.pendingSync = { actions, list, worldName };
            return;
        }
        finishGroupDrag();
    }
    nativeActions = actions;
    if (visibleBook !== worldName) {
        clearNativeGroupRows();
        visibleBook = worldName;
        collapsedGroups.clear();
        derivedCollapsedGroups.clear();
    }
    const state = getNativeGroupingState(worldName);
    syncGroupRows(list, state);
    syncNativeLayout(list, document.getElementById('world_info_pagination'), document.getElementById(BUTTON_ID));
    syncNativePinnedEntries(list, worldName, state.config);
}

export function revealNativeEntryGroup(worldName, uid) {
    if (visibleBook !== worldName) return;
    const state = getNativeGroupingState(worldName);
    let groupId = state.config?.assignments?.[uid] || SPECIAL_GROUP_UNGROUPED;
    if (groupId === SPECIAL_GROUP_UNGROUPED && decoratedList) {
        const rows = [...decoratedList.querySelectorAll('.world_entry[uid]')];
        const databaseView = getNativeDatabaseView(worldName, rows, state);
        for (const section of databaseView.sections || []) {
            if ((section.entries || []).some((entry) => String(entry?.uid ?? '') === String(uid))) {
                groupId = `${DERIVED_DB_GROUP_PREFIX}${section.id}`;
                break;
            }
        }
    }
    if (groupId.startsWith(DERIVED_DB_GROUP_PREFIX)) {
        if (derivedCollapsedGroups.get(groupId) !== false) {
            derivedCollapsedGroups.set(groupId, false);
            refreshNativeRows();
        }
    } else if (collapsedGroups.delete(groupId)) {
        refreshNativeRows();
    }
}

function clearNativeGroupRows() {
    nativeSession++;
    if (!decoratedList) return;
    finishHeadingDrag();
    finishGroupDrag();
    drawerLifecycleUnsub?.();
    drawerLifecycleUnsub = null;
    drawerActive = true;
    if (nativeThemeFrame) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(nativeThemeFrame);
        nativeThemeFrame = 0;
    }
    nativeThemeObserver?.disconnect();
    nativeThemeObserver = null;
    if (wakeAuditFrame) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(wakeAuditFrame);
        wakeAuditFrame = 0;
    }
    if (wakeScrollTimer) {
        clearTimeout(wakeScrollTimer);
        wakeScrollTimer = 0;
    }
    for (const row of decoratedList.querySelectorAll(`.world_entry[${FORCE_AWAKE_ATTR}]`)) {
        row.removeAttribute(FORCE_AWAKE_ATTR);
    }
    decoratedList.classList.remove('weg-native-themed', 'weg-theme-light', 'weg-theme-dark', 'weg-ui-liquid');
    decoratedList.removeAttribute('data-weg-palette');
    decoratedList.removeAttribute('data-weg-native-shell');
    decoratedList.removeAttribute('data-weg-native-shape');
    decoratedList.removeAttribute('data-weg-native-host-skin');
    clearHostOpticalVars(decoratedList);
    for (const type of protectedEvents) decoratedList.removeEventListener(type, protectNativeEntry, true);
    decoratedList.removeEventListener('click', handleNativeEntryToggle);
    decoratedList.removeEventListener('pointerdown', startGroupDrag, true);
    decoratedList.removeEventListener('mousedown', blockHostDrag, true);
    decoratedList.removeEventListener('touchstart', blockHostDrag, true);
    document.removeEventListener('visibilitychange', cancelHiddenDrag);
    decoratedList.removeEventListener('pointermove', moveGroupDrag);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) decoratedList.removeEventListener(type, finishGroupDrag);
    decoratedList.classList.remove('weg-native-sorted-groups');
    for (const row of decoratedList.querySelectorAll('.world_entry[uid]')) row.style.removeProperty('--weg-native-order');
    clearDropIndicator();
    document.removeEventListener('scroll', handleNativeScroll, true);
    window.removeEventListener('resize', scheduleStickyUpdate);
    if (stickyFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(stickyFrame);
    stickyFrame = 0;
    stickyBar?.remove();
    stickyBar = null;
    groupMarkers = [];
    groupHeadings.clear();
    groupVisibleRows.clear();
    rowGroupIds = new WeakMap();
    rowReadOnly = new WeakSet();
    decoratedList.querySelectorAll(`.${HEADING_CLASS}`).forEach((heading) => heading.remove());
    decoratedList.querySelectorAll(`.${COLLAPSED_CLASS}, .weg-native-group-start, .weg-native-group-member, .weg-native-db-readonly, .weg-native-db-derived-member`).forEach((row) => {
        row.classList.remove(COLLAPSED_CLASS, 'weg-native-group-start', 'weg-native-group-member', 'weg-native-db-readonly', 'weg-native-db-derived-member');
        row.removeAttribute('data-weg-db-readonly');
        row.removeAttribute('data-weg-readonly');
        row.removeAttribute('data-weg-native-derived-member');
        const handle = row.querySelector?.('.drag-handle');
        if (handle) {
            handle.removeAttribute('aria-disabled');
            handle.removeAttribute('data-weg-db-readonly');
        }
    });
    decoratedList = null;
}

export function removeNativeEntryGroups() {
    if (typeof document === 'undefined') return;
    document.getElementById('weg-native-pinned-entries')?.remove();
    clearNativeLayout();
    clearNativeGroupRows();
    restoreNativeTitleHeader();
    visibleBook = null;
    nativeActions = null;
    collapsedGroups.clear();
    derivedCollapsedGroups.clear();
}
