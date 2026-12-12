import { GROUP_MODES, SPECIAL_GROUP_UNGROUPED } from './core.js';
import { detectHostColorScheme, getCurrentEditorWorldName, getNativeGroupingState, locateEntryInNativeEditor, showToast } from './host.js';
import { findScrollableContent, restoreContentAnchor } from '../content-scroll.js';
import { computeNativeMixLayout } from './entry-reorder.js';
import { clearNativeLayout, ensureNativeTitleHeader, restoreNativeTitleHeader, syncNativeLayout, updateNativeLayout } from './native-view-layout.js';
import { syncGroupPinIcon } from './pin-icon.js';

const BUTTON_ID = 'weg-native-group-manager';
const HEADING_CLASS = 'weg-native-group-heading';
const COLLAPSED_CLASS = 'weg-native-group-collapsed';
const NATIVE_UNDO_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 14-5-5 5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-2"/></svg>';
let visibleBook = null;
let decoratedList = null;
let nativeActions = null;
let stickyBar = null;
let stickyFrame = 0;
let nativeThemeObserver = null;
let groupMarkers = [];
const groupHeadings = new Map();
const collapsedGroups = new Set();
let groupDrag = null;
let dropIndicator = null;
let rowGroupIds = new WeakMap();
let nativeUndoState = null;
let nativeSession = 0;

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

function makeNativeUndoButton(resolveGroup) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'weg-native-group-undo';
    button.innerHTML = NATIVE_UNDO_SVG;
    button.addEventListener('click', (event) => {
        event.stopPropagation();
        const groupId = resolveGroup();
        if (!visibleBook || button.disabled || !hasGroupUndo(groupId)) return;
        nativeUndoState = null;
        void Promise.resolve(nativeActions?.undo?.(visibleBook)).finally(refreshNativeRows);
    });
    button.hidden = true;
    updateNativeUndoButton(button, resolveGroup());
    return button;
}

function hasGroupUndo(groupId) {
    const label = nativeActions?.undoLabel?.(visibleBook) || '';
    const undoToken = nativeActions?.undoToken?.(visibleBook);
    return Boolean(label && undoToken && nativeUndoState?.groupId === groupId && nativeUndoState.undoToken === undoToken);
}

function updateNativeUndoButton(button, groupId) {
    if (!button) return '';
    const label = nativeActions?.undoLabel?.(visibleBook) || '';
    const visible = Boolean(groupId && label && hasGroupUndo(groupId));
    button.hidden = !visible;
    button.disabled = !visible || Boolean(nativeActions?.busy);
    setAttributeIfChanged(button, 'aria-label', label || '撤回上一步分组操作');
    setAttributeIfChanged(button, 'title', label || '暂无可撤回的操作');
    return visible ? label : '';
}

function makeGroupControls(parent, resolveGroup, { withUndo = true, withPin = true } = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'weg-native-group-disclosure';
    const icon = document.createElement('i');
    icon.className = 'weg-native-group-chevron';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon, document.createElement('span'));
    button.addEventListener('click', (event) => {
        event.stopPropagation();
        const groupId = resolveGroup();
        const heading = groupHeadings.get(groupId);
        if (!heading || !visibleBook) return;
        const disclosure = heading.querySelector('.weg-native-group-disclosure');
        if (disclosure.disabled) return;
        const scroller = findScrollableContent(heading, document.getElementById('WorldInfo')?.parentElement);
        const top = scroller?.getBoundingClientRect().top || 0;
        const offset = Math.max(0, heading.getBoundingClientRect().top - top);
        const collapsed = !collapsedGroups.delete(groupId);
        if (collapsed) collapsedGroups.add(groupId);
        refreshNativeRows();
        restoreContentAnchor(scroller, heading, offset);
        scheduleStickyUpdate();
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
    parent.append(button);
    if (withPin) {
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.className = 'weg-native-group-pin';
        pin.innerHTML = '<i class="fa-regular fa-star" aria-hidden="true"></i><span class="weg-native-group-pin-label"></span>';
        pin.addEventListener('click', (event) => {
            event.stopPropagation();
            const groupId = resolveGroup();
            if (!visibleBook || groupId === SPECIAL_GROUP_UNGROUPED || nativeActions?.busy) return;
            nativeUndoState = null;
            void Promise.resolve(nativeActions?.pinGroup?.(visibleBook, groupId)).finally(refreshNativeRows);
        });
        parent.append(pin);
    }
    parent.append(count, toggle);
    if (withUndo) parent.append(makeNativeUndoButton(resolveGroup));
}

async function toggleNativeGroup(groupId) {
    const book = visibleBook;
    if (!book || !groupId || nativeActions?.busy) return;
    const undoTokenBefore = nativeActions?.undoToken?.(book) || null;
    nativeUndoState = null;
    try {
        await nativeActions?.toggleGroup?.(book, groupId);
    } catch (error) {
        showToast('error', `切换分组失败：${error?.message || ''}`);
    }
    if (visibleBook !== book || !decoratedList?.isConnected) return;
    const undoToken = nativeActions?.undoToken?.(book) || null;
    const label = nativeActions?.undoLabel?.(book) || '';
    nativeUndoState = undoToken && undoToken !== undoTokenBefore && label
        ? { groupId, undoToken }
        : null;
    refreshNativeRows();
}

function setAttributeIfChanged(element, name, value) {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

function updateGroupControls(parent, name, collapsed, canFold, total, enabled, radio, partial, pinned, paused) {
    const disclosure = parent.querySelector('.weg-native-group-disclosure');
    const toggle = parent.querySelector('.weg-native-group-switch');
    const groupId = parent.dataset.groupId;
    setAttributeIfChanged(parent, 'data-weg-group-state', enabled > 0 ? 'on' : 'off');
    if (disclosure.lastElementChild.textContent !== name) disclosure.lastElementChild.textContent = name;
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
    const counts = `已开 ${enabled}/${total} 条`;
    if (count.textContent !== counts) count.textContent = counts;
    const disabled = total === 0 || Boolean(nativeActions?.busy);
    if (toggle.disabled !== disabled) toggle.disabled = disabled;
    updateNativeUndoButton(parent.querySelector('.weg-native-group-undo'), groupId);
    const pin = parent.querySelector('.weg-native-group-pin');
    if (pin) {
        pin.hidden = groupId === SPECIAL_GROUP_UNGROUPED;
        pin.disabled = Boolean(nativeActions?.busy) || groupId === SPECIAL_GROUP_UNGROUPED;
        setAttributeIfChanged(pin, 'aria-pressed', String(Boolean(pinned)));
        setAttributeIfChanged(pin, 'aria-label', pinned ? '取消收藏分组' : '收藏分组');
        setAttributeIfChanged(pin, 'title', pinned ? '取消收藏分组' : '收藏分组');
        syncGroupPinIcon(pin, pinned);
        const pinText = pinned ? '取消收藏分组' : '收藏分组';
        if (pin.lastElementChild.textContent !== pinText) pin.lastElementChild.textContent = pinText;
    }
}

function finishGroupDrag(event) {
    if (!groupDrag || (event && event.pointerId !== groupDrag.pointerId)) return;
    const { source, pointerId, book, entryUid, drop, frame } = groupDrag;
    if (frame) cancelAnimationFrame(frame);
    groupDrag = null;
    source.classList.remove('weg-native-group-dragging');
    clearDropIndicator();
    if (source.hasPointerCapture?.(pointerId)) source.releasePointerCapture(pointerId);
    if (event?.type === 'pointerup' && drop && source.isConnected && visibleBook === book && !nativeActions?.busy) {
        void commitNativeEntryMove(book, entryUid, drop);
    }
}

async function commitNativeEntryMove(book, uid, drop) {
    const session = nativeSession;
    try {
        const result = await nativeActions?.moveEntry?.(book, uid, drop);
        if (session !== nativeSession || !decoratedList?.isConnected || visibleBook !== book) return;
        if (!result?.ok) return;
        if (result.undoToken) nativeUndoState = { groupId: result.groupId, undoToken: result.undoToken };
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
            blocks.push({ type: 'group', groupId: element.dataset.groupId, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
        } else if (element.classList.contains('world_entry') && element.hasAttribute('uid')) {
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

function startGroupDrag(event) {
    const handle = event.target.closest?.('.drag-handle');
    if (!handle || handle.disabled || event.button !== 0 || !event.isPrimary) return;
    const source = handle.closest('.world_entry[uid]');
    if (!source || !decoratedList?.contains(source) || nativeActions?.busy || !rowGroupIds.has(source)) return;
    finishGroupDrag();
    event.preventDefault();
    event.stopPropagation();
    nativeUndoState = null;
    groupDrag = {
        source, book: visibleBook, pointerId: event.pointerId, entryUid: source.getAttribute('uid'),
        drop: null, frame: 0, geometry: null, lastY: event.clientY, indicator: null,
    };
    groupDrag.indicator = getDropIndicator();
    source.classList.add('weg-native-group-dragging');
    source.setPointerCapture(event.pointerId);
    buildDragGeometry();
}

function blockHostDrag(event) {
    // The grouped list uses CSS order, while the host sortable writes DOM order.
    // Keep the original row in flow instead of creating an order:0 placeholder.
    if (!groupDrag || !event.target.closest?.('.drag-handle')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
}

function moveGroupDrag(event) {
    if (groupDrag?.pointerId !== event.pointerId) return;
    groupDrag.lastY = event.clientY;
    if (!groupDrag.frame) groupDrag.frame = requestAnimationFrame(processGroupDrag);
}

function handleNativeScroll(event) {
    if (event.target === document || event.target.contains?.(decoratedList)) scheduleStickyUpdate();
    if (groupDrag) {
        groupDrag.geometry = null;
        if (!groupDrag.frame) groupDrag.frame = requestAnimationFrame(processGroupDrag);
    }
}

function scheduleStickyUpdate() {
    if (stickyBar && !stickyFrame) stickyFrame = requestAnimationFrame(updateStickyGroup);
}

function updateStickyGroup() {
    stickyFrame = 0;
    if (!stickyBar?.isConnected) return;
    const controls = stickyBar.querySelector('.weg-native-sticky-group');
    if (!controls?.querySelector('.weg-native-group-disclosure > span')
        || !controls.querySelector('[data-weg-native-group-toggle]') || !controls.querySelector('.weg-native-group-count')
        || !controls.querySelector('.weg-native-group-pin > span') || !controls.querySelector('.weg-native-group-undo > svg')) {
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
    const show = Boolean(heading && !collapsedGroups.has(id));
    controls.hidden = !show;
    if (!show) return;
    if (controls.dataset.groupId !== id) controls.dataset.groupId = id;
    setAttributeIfChanged(controls, 'data-weg-group-state', heading.dataset.wegGroupState);
    const sourceDisclosure = heading.querySelector('.weg-native-group-disclosure');
    const sourceToggle = heading.querySelector('.weg-native-group-switch');
    const disclosure = controls.querySelector('.weg-native-group-disclosure');
    const toggle = controls.querySelector('.weg-native-group-switch');
    const name = sourceDisclosure.lastElementChild.textContent;
    if (disclosure.lastElementChild.textContent !== name) disclosure.lastElementChild.textContent = name;
    disclosure.disabled = sourceDisclosure.disabled;
    if (sourceDisclosure.disabled) disclosure.removeAttribute('aria-expanded');
    else setAttributeIfChanged(disclosure, 'aria-expanded', 'true');
    toggle.disabled = sourceToggle.disabled;
    for (const name of ['aria-checked', 'aria-label', 'title']) {
        setAttributeIfChanged(toggle, name, sourceToggle.getAttribute(name));
    }
    if (toggle.textContent !== sourceToggle.textContent) toggle.textContent = sourceToggle.textContent;
    const count = controls.querySelector('.weg-native-group-count');
    const sourceCount = heading.querySelector('.weg-native-group-count').textContent;
    if (count.textContent !== sourceCount) count.textContent = sourceCount;
    const sourcePin = heading.querySelector('.weg-native-group-pin');
    const pin = controls.querySelector('.weg-native-group-pin');
    pin.hidden = !sourcePin || sourcePin.hidden;
    if (sourcePin) {
        pin.disabled = sourcePin.disabled;
        for (const name of ['aria-pressed', 'aria-label', 'title']) setAttributeIfChanged(pin, name, sourcePin.getAttribute(name));
        syncGroupPinIcon(pin, sourcePin.getAttribute('aria-pressed') === 'true');
        if (pin.lastElementChild.textContent !== sourcePin.lastElementChild.textContent) {
            pin.lastElementChild.textContent = sourcePin.lastElementChild.textContent;
        }
    }
    updateNativeUndoButton(controls.querySelector('.weg-native-group-undo'), id);
}

function syncStickyBar(list) {
    if (!list?.isConnected) return;
    const columns = ensureNativeTitleHeader(list);
    if (!stickyBar?.isConnected || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-disclosure > span')
        || !stickyBar.querySelector('.weg-native-sticky-group > [data-weg-native-group-toggle]')
        || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-count')
        || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-undo > svg')
        || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-pin > span')) {
        stickyBar?.remove();
        stickyBar = document.createElement('div');
        stickyBar.className = 'weg-native-list-sticky';
        const bar = document.createElement('div');
        const controls = document.createElement('div');
        controls.className = 'weg-native-sticky-group';
        controls.hidden = true;
        makeGroupControls(controls, () => controls.dataset.groupId);
        bar.append(controls);
        stickyBar.append(bar);
        document.addEventListener('scroll', handleNativeScroll, { capture: true, passive: true });
        window.addEventListener('resize', scheduleStickyUpdate, { passive: true });
    }
    if (columns && columns.nextElementSibling !== stickyBar) columns.after(stickyBar);
    else if (!columns && list.firstElementChild !== stickyBar) list.prepend(stickyBar);
    updateNativeUndoButton(stickyBar.querySelector('.weg-native-group-undo'), stickyBar.querySelector('.weg-native-sticky-group')?.dataset.groupId);
    scheduleStickyUpdate();
}

function refreshNativeRows() {
    if (decoratedList && visibleBook) syncGroupRows(decoratedList, getNativeGroupingState(visibleBook));
}

function handleNativeEntryToggle(event) {
    if (event.target.closest?.('.killSwitch, [name="entryKillSwitch"]')) refreshNativeRows();
}

export function syncNativeEntryGroupsTheme(settings = null) {
    if (!decoratedList || !nativeActions) return;
    const themeSettings = settings || getNativeGroupingState(visibleBook).themeSettings;
    const { palette, mode } = themeSettings?.followNativeTheme === false
        ? nativeActions.getTheme(themeSettings)
        : { palette: 'host', mode: detectHostColorScheme() };
    decoratedList.classList.add('weg-native-themed');
    decoratedList.classList.toggle('weg-theme-light', mode === 'light');
    decoratedList.classList.toggle('weg-theme-dark', mode !== 'light');
    setAttributeIfChanged(decoratedList, 'data-weg-palette', palette);
    updateNativeLayout();
}

function syncGroupRows(list, { config, disabledByUid, banners, themeSettings }) {
    if (!config?.groups?.length) {
        clearNativeGroupRows();
        return;
    }
    const rows = [...(list?.querySelectorAll('.world_entry[uid]:not(.ui-sortable-helper):not(.ui-sortable-placeholder)') || [])];
    if (!visibleBook || !rows?.length) {
        clearNativeGroupRows();
        return;
    }
    if (decoratedList !== list) {
        clearNativeGroupRows();
        decoratedList = list;
        list.addEventListener('click', handleNativeEntryToggle);
        list.addEventListener('pointerdown', startGroupDrag, true);
        list.addEventListener('mousedown', blockHostDrag, true);
        list.addEventListener('touchstart', blockHostDrag, { capture: true, passive: false });
        list.addEventListener('pointermove', moveGroupDrag);
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) list.addEventListener(type, finishGroupDrag);
        if (typeof MutationObserver === 'function') {
            nativeThemeObserver = new MutationObserver(() => syncNativeEntryGroupsTheme());
            nativeThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
        }
    }
    syncNativeEntryGroupsTheme(themeSettings || {});
    const groups = new Map((config?.groups || []).map((group) => [group.id, group]));
    const getGroupId = (uid) => {
        const assigned = config?.assignments?.[uid];
        return groups.has(assigned) ? assigned : SPECIAL_GROUP_UNGROUPED;
    };
    const layout = computeNativeMixLayout(config, rows.map((row) => row.getAttribute('uid')));
    rowGroupIds = new WeakMap();
    list.classList.toggle('weg-native-sorted-groups', true);
    for (const row of rows) {
        const uid = row.getAttribute('uid');
        const groupId = getGroupId(uid);
        rowGroupIds.set(row, groupId);
        const isMember = groupId !== SPECIAL_GROUP_UNGROUPED;
        // R64: ungrouped rows stay as plain top-level entries instead of a synthetic "未分组" block.
        row.classList.toggle('weg-native-group-member', isMember);
        row.style.setProperty('--weg-native-order', String(layout.rowOrder.get(uid) ?? 0));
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
    ensureNativeTitleHeader(list);
    const rowsByUid = new Map(rows.map((row) => [row.getAttribute('uid'), row]));
    const firstVisibleByGroup = new Map();
    for (const [groupId, members] of layout.groupMembers) {
        const first = members.find((uid) => rowsByUid.has(uid));
        if (first) firstVisibleByGroup.set(groupId, first);
    }
    const existingHeadings = new Map([...list.querySelectorAll(`.${HEADING_CLASS}[data-group-id]`)]
        .map((heading) => [heading.dataset.groupId, heading]));
    const usedHeadings = new Set();
    for (const row of rows) {
        const uid = row.getAttribute('uid');
        const groupId = getGroupId(uid);
        const isMember = groupId !== SPECIAL_GROUP_UNGROUPED;
        const collapsed = isMember && collapsedGroups.has(groupId);
        const firstRun = isMember && firstVisibleByGroup.get(groupId) === uid;
        row.classList.toggle('weg-native-group-start', firstRun);
        row.classList.toggle(COLLAPSED_CLASS, collapsed);
        if (!firstRun) continue;

        let heading = existingHeadings.get(groupId);
        const group = groups.get(groupId);
        const name = group?.name || '未分组';
        if (!heading) {
            heading = document.createElement('div');
            heading.className = HEADING_CLASS;
        }
        if (heading.dataset.groupId !== groupId) heading.dataset.groupId = groupId;
        if (!heading.querySelector(':scope > .weg-native-group-disclosure > span')
            || !heading.querySelector(':scope > [data-weg-native-group-toggle]')
            || !heading.querySelector(':scope > .weg-native-group-count')
            || !heading.querySelector(':scope > .weg-native-group-undo > svg')
            || !heading.querySelector(':scope > .weg-native-group-pin > span')) {
            heading.replaceChildren();
            makeGroupControls(heading, () => heading.dataset.groupId, { withPin: true });
        }
        heading.style.setProperty('--weg-native-order', String(layout.groupOrder.get(groupId) ?? 0));
        if (row.previousElementSibling !== heading) row.before(heading);
        usedHeadings.add(heading);
        const { total, enabled } = groupCounts.get(groupId) || { total: 0, enabled: 0 };
        updateGroupControls(heading, name, collapsed, groups.size > 0, total, enabled, group?.mode === GROUP_MODES.RADIO, partial,
            config?.pinnedGroupIds?.includes(groupId), Boolean(config?.pausedGroupStates?.[groupId]));
        groupHeadings.set(groupId, heading);
    }
    for (const heading of list.querySelectorAll(`.${HEADING_CLASS}`)) if (!usedHeadings.has(heading)) heading.remove();
    groupMarkers = [...groupHeadings.entries()]
        .sort((a, b) => (layout.groupOrder.get(a[0]) ?? 0) - (layout.groupOrder.get(b[0]) ?? 0))
        .map(([, heading]) => heading);
    syncStickyBar(list);
}

export function syncNativeEntryGroups(actions) {
    if (typeof document === 'undefined') return;
    nativeActions = actions;
    const pagination = document.getElementById('world_info_pagination');
    const list = document.getElementById('world_popup_entries_list');
    const worldName = getCurrentEditorWorldName();
    // Compute once per explicit sync, never normalize all settings on scroll.
    const state = getNativeGroupingState(worldName);
    if (visibleBook !== worldName) {
        clearNativeGroupRows();
        visibleBook = worldName;
        collapsedGroups.clear();
    }

    const button = document.getElementById(BUTTON_ID);
    syncGroupRows(list, state);
    syncNativeLayout(list, pagination, button);
    syncNativePinnedEntries(list, worldName, state.config);
}

export function revealNativeEntryGroup(worldName, uid) {
    if (visibleBook !== worldName) return;
    const { config } = getNativeGroupingState(worldName);
    const groupId = config?.assignments?.[uid] || SPECIAL_GROUP_UNGROUPED;
    if (collapsedGroups.delete(groupId)) refreshNativeRows();
}

function clearNativeGroupRows() {
    nativeSession++;
    if (!decoratedList) return;
    finishGroupDrag();
    nativeThemeObserver?.disconnect();
    nativeThemeObserver = null;
    decoratedList.classList.remove('weg-native-themed', 'weg-theme-light', 'weg-theme-dark');
    decoratedList.removeAttribute('data-weg-palette');
    decoratedList.removeEventListener('click', handleNativeEntryToggle);
    decoratedList.removeEventListener('pointerdown', startGroupDrag, true);
    decoratedList.removeEventListener('mousedown', blockHostDrag, true);
    decoratedList.removeEventListener('touchstart', blockHostDrag, true);
    decoratedList.removeEventListener('pointermove', moveGroupDrag);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) decoratedList.removeEventListener(type, finishGroupDrag);
    decoratedList.classList.remove('weg-native-sorted-groups');
    for (const row of decoratedList.querySelectorAll('.world_entry[uid]')) row.style.removeProperty('--weg-native-order');
    clearDropIndicator();
    document.removeEventListener('scroll', handleNativeScroll, true);
    window.removeEventListener('resize', scheduleStickyUpdate);
    if (stickyFrame) cancelAnimationFrame(stickyFrame);
    stickyFrame = 0;
    stickyBar?.remove();
    stickyBar = null;
    groupMarkers = [];
    groupHeadings.clear();
    rowGroupIds = new WeakMap();
    decoratedList.querySelectorAll(`.${HEADING_CLASS}`).forEach((heading) => heading.remove());
    decoratedList.querySelectorAll(`.${COLLAPSED_CLASS}, .weg-native-group-start, .weg-native-group-member`).forEach((row) => {
        row.classList.remove(COLLAPSED_CLASS, 'weg-native-group-start', 'weg-native-group-member');
    });
    nativeUndoState = null;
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
    nativeUndoState = null;
    collapsedGroups.clear();
}
