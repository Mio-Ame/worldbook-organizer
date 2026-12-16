import { reorderEntryUids } from '../core.js';
import {
    buildGroupedView,
    extractWorldbookEntrySummaries,
    normalizeBookConfig,
    SPECIAL_GROUP_UNGROUPED,
} from './core.js';

const GROUP_TOKEN = 'g:';
const ENTRY_TOKEN = 'e:';
const groupToken = (id) => GROUP_TOKEN + id;
const entryToken = (uid) => ENTRY_TOKEN + String(uid);

function readToken(token) {
    if (typeof token !== 'string') return null;
    if (token.startsWith(GROUP_TOKEN) && token.length > GROUP_TOKEN.length) {
        return { type: 'group', id: token.slice(GROUP_TOKEN.length) };
    }
    if (token.startsWith(ENTRY_TOKEN) && token.length > ENTRY_TOKEN.length) {
        return { type: 'entry', uid: token.slice(ENTRY_TOKEN.length) };
    }
    return null;
}

function serializeTokens(tokens) {
    return tokens.map((token) => (token.type === 'group' ? groupToken(token.id) : entryToken(token.uid)));
}

export function getNativeGroupOrder(config) {
    const available = new Set([...(config?.groups || []).map(({ id }) => id), SPECIAL_GROUP_UNGROUPED]);
    const ordered = [...new Set([...(config?.nativeGroupOrder || []), ...available])].filter((id) => available.has(id));
    const pinned = new Set(config?.pinnedGroupIds || []);
    return [...ordered.filter((id) => pinned.has(id)), ...ordered.filter((id) => !pinned.has(id))];
}

export function planNativeGroupMove(config, from, to, after) {
    const order = getNativeGroupOrder(config);
    const pinned = new Set(config?.pinnedGroupIds || []);
    if (pinned.has(from) !== pinned.has(to)) return [];
    const result = reorderEntryUids(order, from, to, after);
    return result.changed ? result.orderedUids : [];
}

export function planEntryGroupOrder(entries, config, draggedUid, targetUid, after) {
    const summaries = extractWorldbookEntrySummaries({ entries });
    const group = buildGroupedView(summaries, config, { sortPinned: false })
        .sections.find((section) => section.entries.some(({ uid }) => uid === draggedUid));
    const members = group?.entries.map(({ uid }) => uid) || [];
    const reordered = reorderEntryUids(members, draggedUid, targetUid, after);
    if (!reordered.changed) return [];
    const memberSet = new Set(members);
    let index = 0;
    return summaries.map(({ uid }) => memberSet.has(uid) ? reordered.orderedUids[index++] : uid);
}

/**
 * R64: the native drawer renders an ordered mix of top-level entries and custom group folders.
 * `nativeMixOrder` stores `g:<groupId>` / `e:<uid>` tokens; entries assigned to a group are
 * painted inside that folder while their token order defines the in-group order.
 * Rendering never writes the worldbook: it only needs the current row uids.
 */
export function computeNativeMixLayout(rawConfig, uids = []) {
    const config = normalizeBookConfig(rawConfig);
    const groups = new Map(config.groups.map((group) => [group.id, group]));
    const groupOrderIds = getNativeGroupOrder(config).filter((id) => id !== SPECIAL_GROUP_UNGROUPED && groups.has(id));
    const groupOf = (uid) => (groups.has(config.assignments[uid]) ? config.assignments[uid] : SPECIAL_GROUP_UNGROUPED);

    const seenGroups = new Set();
    const seenEntries = new Set();
    const tokens = [];
    for (const raw of config.nativeMixOrder) {
        const token = readToken(raw);
        if (!token) continue;
        if (token.type === 'group') {
            if (!groups.has(token.id) || seenGroups.has(token.id)) continue;
            seenGroups.add(token.id);
            tokens.push(token);
        } else {
            if (seenEntries.has(token.uid)) continue;
            seenEntries.add(token.uid);
            tokens.push(token);
        }
    }
    for (const id of groupOrderIds) {
        if (seenGroups.has(id)) continue;
        seenGroups.add(id);
        tokens.push({ type: 'group', id });
    }
    for (const rawUid of uids) {
        const uid = String(rawUid ?? '');
        if (!uid || seenEntries.has(uid)) continue;
        seenEntries.add(uid);
        tokens.push({ type: 'entry', uid });
    }

    // Slots keep the free mixing between folders and top-level entries, while the folder sequence
    // itself stays owned by the manager (native order + pinned first).
    const groupSlots = [];
    tokens.forEach((token, index) => { if (token.type === 'group') groupSlots.push(index); });
    const orderedGroups = groupOrderIds.filter((id) => seenGroups.has(id));
    groupSlots.forEach((slot, index) => {
        if (orderedGroups[index]) tokens[slot] = { type: 'group', id: orderedGroups[index] };
    });

    const entryTokensByGroup = new Map();
    for (const token of tokens) {
        if (token.type !== 'entry') continue;
        const groupId = groupOf(token.uid);
        if (groupId === SPECIAL_GROUP_UNGROUPED) continue;
        if (!entryTokensByGroup.has(groupId)) entryTokensByGroup.set(groupId, []);
        entryTokensByGroup.get(groupId).push(token.uid);
    }

    let cursor = 0;
    const groupOrder = new Map();
    const rowOrder = new Map();
    const groupMembers = new Map();
    const orderedRowUids = [];
    for (const token of tokens) {
        if (token.type === 'group') {
            if (groupOrder.has(token.id)) continue;
            groupOrder.set(token.id, cursor++);
            const members = entryTokensByGroup.get(token.id) || [];
            groupMembers.set(token.id, members);
            for (const uid of members) {
                rowOrder.set(uid, cursor++);
                orderedRowUids.push(uid);
            }
            continue;
        }
        if (rowOrder.has(token.uid) || groupOf(token.uid) !== SPECIAL_GROUP_UNGROUPED) continue;
        rowOrder.set(token.uid, cursor++);
        orderedRowUids.push(token.uid);
    }

    return {
        tokens,
        tokenStrings: serializeTokens(tokens),
        groupOrder,
        rowOrder,
        groupMembers,
        orderedRowUids,
        groupIds: orderedGroups,
    };
}

/** Flat visual uid order, used by the manager list so both views share one source of truth. */
export function nativeMixUidOrder(rawConfig, uids = []) {
    return computeNativeMixLayout(rawConfig, uids).orderedRowUids;
}

/**
 * Pure move planner for the native drawer. Drops never touch host worldbook data:
 * the returned token list + group assignment are written to plugin settings only.
 */
export function planNativeMixMove(rawConfig, uids, draggedUid, drop) {
    const config = normalizeBookConfig(rawConfig);
    const dragUid = String(draggedUid ?? '');
    if (!dragUid || !drop) return null;
    const groups = new Map(config.groups.map((group) => [group.id, group]));
    const groupOf = (uid) => (groups.has(config.assignments[uid]) ? config.assignments[uid] : SPECIAL_GROUP_UNGROUPED);
    const layout = computeNativeMixLayout(config, uids);
    const tokens = layout.tokens.filter((token) => !(token.type === 'entry' && token.uid === dragUid));
    const findEntryIndex = (uid) => tokens.findIndex((token) => token.type === 'entry' && token.uid === String(uid));
    const findGroupIndex = (id) => tokens.findIndex((token) => token.type === 'group' && token.id === id);
    let targetGroupId = SPECIAL_GROUP_UNGROUPED;
    let insertAt = tokens.length;

    if (drop.kind === 'group') {
        if (!groups.has(drop.groupId)) return null;
        targetGroupId = drop.groupId;
        const groupIndex = findGroupIndex(drop.groupId);
        if (groupIndex < 0) return null;
        insertAt = groupIndex + 1;
        for (let index = groupIndex + 1; index < tokens.length; index += 1) {
            const token = tokens[index];
            if (token.type === 'group') break;
            if (token.type === 'entry' && groupOf(token.uid) === targetGroupId) insertAt = index + 1;
        }
    } else if (drop.kind === 'member') {
        const memberGroup = groupOf(drop.targetUid);
        if (memberGroup === SPECIAL_GROUP_UNGROUPED) return null;
        targetGroupId = memberGroup;
        const targetIndex = findEntryIndex(drop.targetUid);
        if (targetIndex < 0) return null;
        insertAt = drop.after ? targetIndex + 1 : targetIndex;
    } else if (drop.kind === 'top') {
        targetGroupId = SPECIAL_GROUP_UNGROUPED;
        if (drop.targetUid !== undefined && drop.targetUid !== null) {
            const targetIndex = findEntryIndex(drop.targetUid);
            if (targetIndex < 0) return null;
            insertAt = drop.after ? targetIndex + 1 : targetIndex;
        } else if (drop.beforeGroupId) {
            const groupIndex = findGroupIndex(drop.beforeGroupId);
            if (groupIndex < 0) return null;
            insertAt = groupIndex;
        } else {
            insertAt = tokens.length;
        }
    } else {
        return null;
    }

    tokens.splice(insertAt, 0, { type: 'entry', uid: dragUid });
    const tokenStrings = serializeTokens(tokens);
    const changed = groupOf(dragUid) !== targetGroupId
        || tokenStrings.join('|') !== layout.tokenStrings.join('|');
    return { tokens: tokenStrings, groupId: targetGroupId, changed };
}

/** Legacy plan kept for the group manager's own list reorder checks. */
export function planNativeEntryMove(entries, config, draggedUid, targetGroupId, targetUid, after) {
    if (targetGroupId !== SPECIAL_GROUP_UNGROUPED && !config.groups.some(({ id }) => id === targetGroupId)) return [];
    const summaries = extractWorldbookEntrySummaries({ entries });
    const uids = summaries.map(({ uid }) => uid);
    if (!uids.includes(draggedUid)) return [];
    const groupOf = (uid) => config.assignments[uid] || SPECIAL_GROUP_UNGROUPED;
    if (targetUid && (targetUid === draggedUid || !uids.includes(targetUid) || groupOf(targetUid) !== targetGroupId)) return [];
    const members = uids.filter((uid) => uid !== draggedUid && groupOf(uid) === targetGroupId);
    const anchor = targetUid || members.at(-1);
    if (!anchor) return groupOf(draggedUid) === targetGroupId ? [] : [...uids.filter((uid) => uid !== draggedUid), draggedUid];
    const result = reorderEntryUids(uids, draggedUid, anchor, targetUid ? after : true);
    return result.changed || groupOf(draggedUid) !== targetGroupId ? result.orderedUids : [];
}

export function bindEntryGroupReordering(list, { isAllowed, onMove }) {
    let drag = null;
    let moveRaf = 0;
    let lastMoveEvent = null;
    const raf = (fn) => (typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame(fn) : setTimeout(fn, 16));
    const cancelRaf = (id) => (typeof globalThis.cancelAnimationFrame === 'function'
        ? globalThis.cancelAnimationFrame(id) : clearTimeout(id));

    const clearTarget = () => {
        drag?.target?.classList.remove('weg-entry-drop-before', 'weg-entry-drop-after');
    };
    list.addEventListener('pointerdown', (event) => {
        const handle = event.target.closest?.('[data-weg-entry-drag]');
        if (!handle || !isAllowed() || event.button !== 0 || !event.isPrimary) return;
        const row = handle.closest('[data-weg-entry-row]');
        const group = row.closest('[data-weg-group-card]');
        event.preventDefault();
        drag = { row, group, pointerId: event.pointerId };
        row.classList.add('weg-entry-dragging');
        list.setPointerCapture(event.pointerId);
    });
    const applyMove = () => {
        moveRaf = 0;
        const event = lastMoveEvent;
        lastMoveEvent = null;
        if (!drag || !event) return;
        const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-weg-entry-row]');
        const valid = row && row !== drag.row && row.closest('[data-weg-group-card]') === drag.group ? row : null;
        if (!valid) {
            if (drag.target) clearTarget();
            drag.target = null;
            return;
        }
        const bounds = valid.getBoundingClientRect();
        const after = event.clientY > bounds.top + bounds.height / 2;
        if (drag.target === valid && drag.after === after) return;
        clearTarget();
        drag.target = valid;
        drag.after = after;
        valid.classList.add(after ? 'weg-entry-drop-after' : 'weg-entry-drop-before');
    };
    list.addEventListener('pointermove', (event) => {
        if (drag?.pointerId !== event.pointerId) return;
        lastMoveEvent = event;
        if (!moveRaf) moveRaf = raf(applyMove);
    });
    const finish = (event) => {
        if (drag?.pointerId !== event.pointerId) return;
        if (moveRaf) {
            cancelRaf(moveRaf);
            moveRaf = 0;
        }
        if (lastMoveEvent) applyMove();
        const { row, target, after } = drag;
        clearTarget();
        row.classList.remove('weg-entry-dragging');
        drag = null;
        if (event.type === 'pointerup' && target && isAllowed()) {
            void onMove(row.dataset.wegEntryRow, target.dataset.wegEntryRow, after);
        }
    };
    list.addEventListener('pointerup', finish);
    list.addEventListener('pointercancel', finish);
    list.addEventListener('lostpointercapture', finish);
}
