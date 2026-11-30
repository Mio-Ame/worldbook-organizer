import { GROUP_MODES, SPECIAL_GROUP_UNGROUPED } from './core.js';
import { detectHostColorScheme, getCurrentEditorWorldName, getNativeGroupingState, locateEntryInNativeEditor, showToast } from './host.js';
import { findScrollableContent, restoreContentAnchor } from '../content-scroll.js';
import { getNativeGroupOrder } from './entry-reorder.js';

const BUTTON_ID = 'weg-native-group-manager';
const HEADING_CLASS = 'weg-native-group-heading';
const COLLAPSED_CLASS = 'weg-native-group-collapsed';
const NATIVE_UNDO_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 14-5-5 5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-2"/></svg>';
let visibleBook = null;
let decoratedList = null;
let nativeLayout = null;
let nativeActions = null;
let stickyBar = null;
let stickyFrame = 0;
let nativeThemeObserver = null;
let groupMarkers = [];
const groupHeadings = new Map();
const collapsedGroups = new Set();
let groupDrag = null;
let rowGroupIds = new WeakMap();
let nativeBackupLabel = '';
let nativeSession = 0;

const nativeColumnControls = new Map([
    ['Title/Memo', 'textarea[name="comment"]'],
    ['Strategy', '[name="entryStateSelector"]'],
    ['Position', 'select[name="position"]'],
    ['Depth', 'input[name="depth"]'],
    ['Order', 'input[name="order"]'],
    ['Trigger %', 'input[name="probability"]'],
]);

function syncNativeLayout(list, pagination, button) {
    const heading = list?.querySelector('#WIEntryHeaderTitlesPC');
    const row = [...(list?.querySelectorAll('.world_entry:not(.weg-native-group-collapsed)') || [])]
        .find((entry) => entry.querySelector('textarea[name="comment"]'));
    const sizeControl = pagination?.querySelector('select');
    if (nativeLayout?.list === list && nativeLayout?.heading === heading && nativeLayout?.row === row && nativeLayout?.sizeControl === sizeControl && nativeLayout?.button === button) {
        nativeLayout.update();
        return;
    }
    clearNativeLayout();
    if (!list && (!sizeControl || !button)) return;
    const columns = [...(heading?.children || [])].map((label) => [label, row?.querySelector(nativeColumnControls.get(label.getAttribute('data-i18n')) || ':not(*)')]);
    // 只在值真的变了才写：ResizeObserver 回调里"读尺寸 → 写 variable"会自激布局，
    // 加上去重之后同一次尺寸变化最多只产生一轮写入（AGENTS 性能审计：native-view 自激）。
    const setVar = (el, prop, value) => {
        if (!el || el.style.getPropertyValue(prop) === value) return;
        el.style.setProperty(prop, value);
    };
    const update = () => {
        // Contain gestures only when this list actually owns a scroll range.
        list?.classList.toggle('weg-native-scroll-boundary', list.clientHeight > 0
            && list.scrollHeight > list.clientHeight
            && /^(auto|scroll|overlay)$/.test(getComputedStyle(list).overflowY));
        if (heading?.clientWidth && row?.offsetWidth && columns.length) {
            const headerLeft = heading.getBoundingClientRect().left;
            const scale = heading.getBoundingClientRect().width / heading.offsetWidth || 1;
            const geometry = columns.map(([label, control]) => {
                const replacement = control?.matches('select') ? control.nextElementSibling : null;
                const visible = control?.offsetWidth ? control
                    : replacement?.matches('.select2-container, .gr-select2-display') ? replacement : null;
                return [label, visible?.getBoundingClientRect()];
            });
            for (const [label, rect] of geometry) {
                label.toggleAttribute('data-weg-column-hidden', !rect?.width);
                if (!rect?.width) continue;
                const { left, width } = rect;
                setVar(label, '--weg-native-column-center', `${(left + width / 2 - headerLeft) / scale - heading.clientLeft}px`);
                setVar(label, '--weg-native-column-width', `${width / scale}px`);
            }
            heading.classList.add('weg-native-aligned-columns');
        }
        if (button && sizeControl?.offsetHeight) {
            setVar(button, '--weg-native-page-height', `${sizeControl.getBoundingClientRect().height}px`);
            setVar(button, '--weg-native-page-font', getComputedStyle(sizeControl).fontSize);
        }
    };
    // 观察器只负责"排一次帧"，不在回调里直接量/写；同一帧内多次尺寸变化合并成一次 update。
    let frame = 0;
    const schedule = () => {
        if (typeof requestAnimationFrame !== 'function') { update(); return; }
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (nativeLayout?.schedule === schedule) update();
        });
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    if (list) observer?.observe(list);
    if (row) observer?.observe(row);
    for (const [, control] of columns) if (control) observer?.observe(control);
    if (sizeControl) observer?.observe(sizeControl);
    nativeLayout = { list, heading, row, sizeControl, button, observer, styleObserver: null, update, schedule, cancel: () => { if (frame) cancelAnimationFrame(frame); frame = 0; } };
    update();
}

function clearNativeLayout() {
    nativeLayout?.observer?.disconnect();
    nativeLayout?.styleObserver?.disconnect();
    nativeLayout?.cancel?.();
    nativeLayout?.list?.classList.remove('weg-native-scroll-boundary');
    nativeLayout?.heading?.classList.remove('weg-native-aligned-columns');
    for (const label of nativeLayout?.heading?.children || []) {
        label.removeAttribute('data-weg-column-hidden');
        label.style.removeProperty('--weg-native-column-center');
        label.style.removeProperty('--weg-native-column-width');
    }
    nativeLayout?.button?.style.removeProperty('--weg-native-page-height');
    nativeLayout?.button?.style.removeProperty('--weg-native-page-font');
    nativeLayout = null;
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

function makeNativeUndoButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'weg-native-group-undo';
    button.innerHTML = NATIVE_UNDO_SVG;
    button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (visibleBook) void nativeActions?.undo(visibleBook);
    });
    updateNativeUndoButton(button);
    return button;
}

function updateNativeUndoButton(button) {
    const label = nativeActions?.undoLabel(visibleBook) || '';
    button.disabled = !label || Boolean(nativeActions?.busy);
    setAttributeIfChanged(button, 'aria-label', label || '撤回上一步分组操作');
    setAttributeIfChanged(button, 'title', label || '暂无可撤回的操作');
    return label;
}

function makeNativeGroupMenu(resolveGroup, withPin = true) {
    const menu = document.createElement('details');
    menu.className = 'weg-native-group-menu';
    const summary = document.createElement('summary');
    summary.setAttribute('aria-label', '更多分组操作');
    summary.title = '更多分组操作';
    summary.innerHTML = '<i class="fa-solid fa-ellipsis" aria-hidden="true"></i>';
    const items = document.createElement('div');
    items.className = 'weg-native-group-menu-items';
    menu.append(summary, items);
    for (const type of ['mousedown', 'touchstart', 'click']) menu.addEventListener(type, (event) => event.stopPropagation());
    if (withPin) {
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.className = 'weg-native-group-pin';
        pin.innerHTML = '<i class="fa-regular fa-star" aria-hidden="true"></i><span></span>';
        pin.addEventListener('click', () => {
            menu.open = false;
            if (visibleBook) nativeActions?.pinGroup?.(visibleBook, resolveGroup());
        });
        items.append(pin);
    }
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'weg-native-restore-backup';
    restore.addEventListener('click', () => {
        menu.open = false;
        if (visibleBook && nativeBackupLabel && !nativeActions?.busy) nativeActions?.restoreBackup?.(visibleBook);
    });
    items.append(restore);
    updateNativeGroupMenu(menu);
    return menu;
}

function updateNativeGroupMenu(menu) {
    const restore = menu.querySelector('.weg-native-restore-backup');
    const label = nativeBackupLabel || '暂无操作前备份';
    if (restore.textContent !== label) restore.textContent = label;
    setAttributeIfChanged(restore, 'title', label);
    setAttributeIfChanged(restore, 'aria-label', label);
    const disabled = !nativeBackupLabel || Boolean(nativeActions?.busy);
    if (restore.disabled !== disabled) restore.disabled = disabled;
    const hidden = !nativeBackupLabel && !menu.querySelector('.weg-native-group-pin');
    if (menu.hidden !== hidden) menu.hidden = hidden;
}

function makeGroupControls(parent, resolveGroup, { withUndo = true } = {}) {
    if (withUndo) {
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'weg-native-group-drag';
        handle.dataset.wegNativeGroupDrag = '1';
        handle.setAttribute('aria-label', '拖动调整分组顺序');
        handle.title = '拖动调整分组顺序';
        handle.innerHTML = '<i class="fa-solid fa-grip-vertical" aria-hidden="true"></i>';
        handle.addEventListener('click', (event) => event.stopPropagation());
        parent.append(handle);
    }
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
        if (restoreContentAnchor(scroller, heading, offset) > 8 && collapsed) {
            showToast('info', `已折叠「${disclosure.textContent}」`);
        }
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
        if (visibleBook && groupId) void nativeActions?.toggleGroup(visibleBook, groupId);
    });
    parent.append(button, count, toggle);
    if (withUndo) {
        parent.append(makeNativeUndoButton(), makeNativeGroupMenu(resolveGroup));
    }
}

function setAttributeIfChanged(element, name, value) {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

function updateGroupControls(parent, name, collapsed, canFold, total, enabled, radio, partial, pinned, paused) {
    const disclosure = parent.querySelector('.weg-native-group-disclosure');
    const toggle = parent.querySelector('.weg-native-group-switch');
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
    updateNativeUndoButton(parent.querySelector('.weg-native-group-undo'));
    const pin = parent.querySelector('.weg-native-group-pin');
    pin.disabled = Boolean(nativeActions?.busy);
    setAttributeIfChanged(pin, 'aria-pressed', String(Boolean(pinned)));
    setAttributeIfChanged(pin, 'aria-label', pinned ? '取消收藏分组' : '收藏分组');
    setAttributeIfChanged(pin, 'title', pinned ? '取消收藏分组' : '收藏分组');
    pin.firstElementChild.className = `${pinned ? 'fa-solid' : 'fa-regular'} fa-star`;
    const pinText = pinned ? '取消收藏分组' : '收藏分组';
    if (pin.lastElementChild.textContent !== pinText) pin.lastElementChild.textContent = pinText;
    updateNativeGroupMenu(parent.querySelector('.weg-native-group-menu'));
    parent.querySelector('.weg-native-group-drag').disabled = !canFold || Boolean(nativeActions?.busy);
}

function finishGroupDrag(event) {
    if (!groupDrag || (event && event.pointerId !== groupDrag.pointerId)) return;
    const { source, target, after, pointerId, book, entryUid, targetGroupId, targetUid } = groupDrag;
    groupDrag = null;
    source.classList.remove('weg-native-group-dragging');
    target?.classList.remove('weg-native-drop-before', 'weg-native-drop-after');
    if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId);
    if (event?.type === 'pointerup' && target?.isConnected && source.isConnected && visibleBook === book && !nativeActions?.busy) {
        if (entryUid !== undefined) void commitNativeEntryMove(decoratedList, book, entryUid, targetGroupId, targetUid, after);
        else nativeActions?.moveGroup(book, source.dataset.groupId, targetGroupId, after);
    }
}

async function commitNativeEntryMove(list, book, uid, groupId, targetUid, after) {
    const session = nativeSession;
    try {
        const result = await nativeActions?.moveEntry?.(book, uid, groupId, targetUid, after);
        if (session === nativeSession && list === decoratedList && list?.isConnected && visibleBook === book && Array.isArray(result?.orderedUids)) {
            applyNativeEntryOrder(book, result.orderedUids);
        }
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

function startGroupDrag(event) {
    const handle = event.target.closest?.('[data-weg-native-group-drag], .drag-handle');
    if (!handle || handle.disabled || event.button !== 0 || !event.isPrimary) return;
    const entry = handle.matches('.drag-handle') ? handle.closest('.world_entry[uid]') : null;
    const source = entry || handle.closest(`.${HEADING_CLASS}`);
    if (!source || !decoratedList?.contains(source) || nativeActions?.busy || (entry && !rowGroupIds.has(entry))) return;
    finishGroupDrag();
    event.preventDefault();
    event.stopPropagation();
    groupDrag = { source, book: visibleBook, pointerId: event.pointerId,
        entryUid: entry?.getAttribute('uid'),
        pinned: new Set(getNativeGroupingState(visibleBook).config?.pinnedGroupIds || []) };
    source.classList.add('weg-native-group-dragging');
    source.setPointerCapture(event.pointerId);
}

function blockHostDrag(event) {
    // The grouped list uses CSS order, while the host sortable writes DOM order.
    // Keep the original row in flow instead of creating an order:0 placeholder.
    if (!groupDrag || !event.target.closest?.('.drag-handle, [data-weg-native-group-drag]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
}

function moveGroupDrag(event) {
    if (groupDrag?.pointerId !== event.pointerId) return;
    const { source } = groupDrag;
    groupDrag.target?.classList.remove('weg-native-drop-before', 'weg-native-drop-after');
    groupDrag.target = null;
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const heading = hit?.closest(`.${HEADING_CLASS}, .weg-native-sticky-group`);
    const row = hit?.closest('.world_entry[uid]');
    const id = heading?.dataset.groupId ?? rowGroupIds.get(row);
    const target = heading || row;
    if (!target || target === source || !decoratedList.contains(target) || !groupHeadings.has(id)) return;
    if (groupDrag.entryUid !== undefined) {
        if (row === source && !heading) return;
        groupDrag.target = target;
        groupDrag.targetGroupId = id;
        groupDrag.targetUid = heading ? null : row.getAttribute('uid');
        groupDrag.after = Boolean(heading) || event.clientY > row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2;
        target.classList.add(groupDrag.after ? 'weg-native-drop-after' : 'weg-native-drop-before');
        return;
    }
    if (id === source.dataset.groupId) return;
    const { pinned } = groupDrag;
    if (pinned.has(source.dataset.groupId) !== pinned.has(id)) return;
    const rect = target.getBoundingClientRect();
    groupDrag.target = target;
    groupDrag.targetGroupId = id;
    groupDrag.after = heading ? event.clientY > rect.top + rect.height / 2
        : groupMarkers.indexOf(source) < groupMarkers.indexOf(groupHeadings.get(id));
    target.classList.add(groupDrag.after ? 'weg-native-drop-after' : 'weg-native-drop-before');
}

function handleNativeScroll(event) {
    if (event.target === document || event.target.contains?.(decoratedList)) scheduleStickyUpdate();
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
        || !controls.querySelector('.weg-native-group-undo > svg') || !controls.querySelector('.weg-native-restore-backup')) {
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
    updateNativeUndoButton(controls.querySelector('.weg-native-group-undo'));
    updateNativeGroupMenu(controls.querySelector('.weg-native-group-menu'));
    if (!show) return;
    if (controls.dataset.groupId !== id) controls.dataset.groupId = id;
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
}

function syncStickyBar(list) {
    if (!list?.isConnected) return;
    if (!stickyBar?.isConnected || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-disclosure > span')
        || !stickyBar.querySelector('.weg-native-sticky-group > [data-weg-native-group-toggle]')
        || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-count')
        || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-undo > svg')
        || !stickyBar.querySelector('.weg-native-sticky-group > .weg-native-group-menu .weg-native-restore-backup')) {
        stickyBar?.remove();
        stickyBar = document.createElement('div');
        stickyBar.className = 'weg-native-list-sticky';
        const bar = document.createElement('div');
        const controls = document.createElement('div');
        controls.className = 'weg-native-sticky-group';
        controls.hidden = true;
        makeGroupControls(controls, () => controls.dataset.groupId, { withUndo: false });
        controls.append(makeNativeUndoButton(), makeNativeGroupMenu(() => controls.dataset.groupId, false));
        bar.append(controls);
        stickyBar.append(bar);
        document.addEventListener('scroll', handleNativeScroll, { capture: true, passive: true });
        window.addEventListener('resize', scheduleStickyUpdate, { passive: true });
    }
    const columns = list.querySelector(':scope > #WIEntryHeaderTitlesPC');
    if (columns && columns.nextElementSibling !== stickyBar) columns.after(stickyBar);
    else if (!columns && list.firstElementChild !== stickyBar) list.prepend(stickyBar);
    updateNativeUndoButton(stickyBar.querySelector('.weg-native-group-undo'));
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
    nativeLayout?.update();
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
    const sortGroups = groups.size > 0 || Boolean(config?.nativeGroupOrder?.length || config?.pinnedGroupIds?.length);
    const ranks = new Map(getNativeGroupOrder(config).map((id, index) => [id, index]));
    rowGroupIds = new WeakMap();
    list.classList.toggle('weg-native-sorted-groups', sortGroups);
    for (const row of rows) {
        rowGroupIds.set(row, getGroupId(row.getAttribute('uid')));
        if (sortGroups) row.style.setProperty('--weg-native-group-rank', ranks.get(getGroupId(row.getAttribute('uid'))));
        else row.style.removeProperty('--weg-native-group-rank');
    }
    if (sortGroups) rows.sort((a, b) => ranks.get(getGroupId(a.getAttribute('uid'))) - ranks.get(getGroupId(b.getAttribute('uid'))));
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
    const seen = new Set();
    for (const row of rows) {
        const groupId = getGroupId(row.getAttribute('uid'));
        const collapsed = collapsedGroups.has(groupId);
        const firstRun = !seen.has(groupId);
        seen.add(groupId);
        row.classList.toggle('weg-native-group-start', firstRun);
        row.classList.toggle(COLLAPSED_CLASS, collapsed);

        let heading = row.querySelector(`:scope > .${HEADING_CLASS}`);
        const group = groups.get(groupId);
        const name = group?.name || '未分组';
        if (!firstRun) {
            heading?.remove();
            continue;
        }
        if (!heading) {
            heading = document.createElement('div');
            heading.className = HEADING_CLASS;
            row.prepend(heading);
        }
        if (!heading.querySelector(':scope > .weg-native-group-disclosure > span')
            || !heading.querySelector(':scope > [data-weg-native-group-toggle]')
            || !heading.querySelector(':scope > .weg-native-group-count')
            || !heading.querySelector(':scope > .weg-native-group-undo > svg')
            || !heading.querySelector(':scope > .weg-native-group-menu .weg-native-group-pin > span')
            || !heading.querySelector(':scope > .weg-native-group-menu .weg-native-restore-backup')) {
            heading.replaceChildren();
            makeGroupControls(heading, () => heading.dataset.groupId);
        }
        if (heading.dataset.groupId !== groupId) heading.dataset.groupId = groupId;
        const { total, enabled } = groupCounts.get(groupId) || { total: 0, enabled: 0 };
        updateGroupControls(heading, name, collapsed, groups.size > 0, total, enabled, group?.mode === GROUP_MODES.RADIO, partial,
            config?.pinnedGroupIds?.includes(groupId), Boolean(config?.pausedGroupStates?.[groupId]));
        groupHeadings.set(groupId, heading);
        groupMarkers.push(heading);
    }
    syncStickyBar(list);
}

export function syncNativeEntryGroups(actions) {
    if (typeof document === 'undefined') return;
    nativeActions = actions;
    const pagination = document.getElementById('world_info_pagination');
    const list = document.getElementById('world_popup_entries_list');
    const worldName = getCurrentEditorWorldName();
    // Compute once per explicit sync, never normalize all settings on scroll.
    nativeBackupLabel = actions.backupLabel?.(worldName) || '';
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
    for (const row of decoratedList.querySelectorAll('.world_entry[uid]')) row.style.removeProperty('--weg-native-group-rank');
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
    decoratedList.querySelectorAll(`.${COLLAPSED_CLASS}, .weg-native-group-start`).forEach((row) => {
        row.classList.remove(COLLAPSED_CLASS, 'weg-native-group-start');
    });
    decoratedList = null;
}

export function removeNativeEntryGroups() {
    if (typeof document === 'undefined') return;
    document.getElementById('weg-native-pinned-entries')?.remove();
    clearNativeLayout();
    clearNativeGroupRows();
    visibleBook = null;
    nativeActions = null;
    nativeBackupLabel = '';
    collapsedGroups.clear();
}
