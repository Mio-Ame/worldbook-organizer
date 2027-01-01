import { bindPromptViewportHeight, openConfirmDialog } from './panel-window.js';
import { bindEditorStats } from './core/editor-tokenizer.js';
import { createEditorDirty } from './core/editor-dirty.js';

const opposite = side => side === 'left' ? 'right' : 'left';
const identity = ({ kind, targetName, uid }) => JSON.stringify([kind, targetName, String(uid)]);
const editFields = ['content', 'title', 'keys', 'depth', 'order', 'constant', 'role', 'position'];

// WHY: Side is a rendering coordinate. A book, preset and another book may
// all contain the same UID. Only compare explicit edits to the same field.
export function conflictingStitchEdits(edits, side = null) {
    const seen = new Map();
    for (const draft of edits) {
        if (!draft?.dirty) continue;
        const key = identity(draft);
        const previous = seen.get(key);
        if (previous && (!side || previous.side === side || draft.side === side) && editFields.some(field => previous[field] !== undefined
            && draft[field] !== undefined && previous[field] !== draft[field])) return true;
        seen.set(key, draft);
    }
    return false;
}

export function captureStitchPane(state, side, isVirtualSide) {
    const kind = state[side + 'Kind'];
    const targetName = state[side + 'Target'];
    if (!targetName || state[side === 'left' ? 'loadingLeft' : 'loadingRight']) return null;
    const entries = state[side + 'RawEntries'];
    const readOnly = kind === 'favorites' || isVirtualSide(side);
    const selected = state[side + 'Selected'];
    const chosen = selected.size === 1 ? String([...selected][0]) : null;
    const entry = uid => {
        if (uid == null || uid === '') return null;
        const item = entries.find(row => String(row.uid) === String(uid));
        if (!item) return null;
        return { side, kind, targetName, uid: String(uid), readOnly,
            rawTitle: item.title, title: String(item.title ?? '').trim() || '全屏编辑', content: String(item.content ?? '') };
    };
    return { side, targetName, entries, readOnly, entry, selected: entry(chosen) };
}

export function resolveDefaultPeerEntry(origin, peer) {
    if (!peer?.entries.length) return null;
    if (peer.selected) return peer.selected;
    // WHY: Display fallbacks, positions and cross-book UIDs cannot identify a counterpart.
    const title = String(origin.rawTitle ?? '').trim().toLowerCase();
    if (!title) return null;
    let match = null;
    for (const row of peer.entries) {
        if (String(row.title ?? '').trim().toLowerCase() !== title) continue;
        if (match) return null;
        match = row;
    }
    return match ? peer.entry(match.uid) : null;
}

export function splitDraftBuffer(drafts, keyFor, publish, conflict) {
    const touched = new Map();
    const key = (item, side = item.side) => keyFor(side, item.kind, item.targetName, item.uid);
    const pair = item => [key(item), key(item, opposite(item.side))];
    const value = item => (item.readOnly ? item.content :
        drafts.get(key(item))?.content ?? drafts.get(key(item, opposite(item.side)))?.content ?? item.content);
    const blocked = item => conflictingStitchEdits(pair(item).map(k => drafts.get(k)));
    function remember(item) {
        // WHY: closing only keeps inline drafts. Confirm after reopening must collect them too.
        if (item && !item.readOnly && pair(item).some(k => drafts.get(k)?.dirty && drafts.get(k)?.content !== undefined)) {
            touched.set(identity(item), item);
        }
    }
    function update(item, content) {
        if (!item || item.readOnly || value(item) === content) return;
        if (blocked(item)) return conflict();
        const keys = pair(item);
        // Keep existing metadata edits on their owning inline form, including
        // a change made before this target moved to the other display pane.
        const owner = keys.find(k => drafts.get(k)?.content !== undefined) || keys[0];
        const prev = drafts.get(owner);
        const { side, kind, targetName, uid } = item;
        const changed = content !== item.content;
        if (changed) drafts.set(owner, { ...prev, kind, targetName, uid, side: prev?.side ?? side, content, dirty: true });
        for (const k of keys) {
            if ((changed && k === owner) || drafts.get(k)?.content === undefined) continue;
            const other = { ...drafts.get(k) };
            delete other.content;
            if (editFields.some(field => other[field] !== undefined)) drafts.set(k, other);
            else drafts.delete(k);
        }
        // WHY: Undoing the body must not drop an unrelated metadata edit.
        if (changed) touched.set(identity(item), item);
        else touched.delete(identity(item));
        publish(item, content, keys.some(k => drafts.get(k)?.dirty));
    }
    return { value, blocked, update, touched, pair, remember };
}

export async function openStitchSplit({ state, side, uid, title, initial, keyFor, isVirtualSide,
    createEditor, publish, apply, warn, disposers }) {
    for (const close of [...disposers]) {
        if (close.requestClose) {
            if (!await close.requestClose()) return;
        } else close();
    }
    const origin = captureStitchPane(state, side, isVirtualSide)?.entry(uid);
    if (!origin) return;
    const peer = captureStitchPane(state, opposite(side), isVirtualSide);
    const hasPeer = Boolean(peer?.entries.length);
    const conflict = () => warn('同一条目有两份不同的修改，已保留双方。请先核对两侧草稿。');
    const buffer = splitDraftBuffer(state.draftEdits, keyFor, publish, conflict);
    if (buffer.blocked(origin)) return conflict();
    origin.title = title || origin.title;
    buffer.remember(origin);
    const primaryValue = buffer.touched.size ? buffer.value(origin) : initial ?? origin.content;
    let closed = false, applying = false, composing = false, peerItem = null;
    let switching = false, peerBaseline, peerCounter;
    let release, closeHandle, comparison, lastPrimary = primaryValue, lastPeer;
    const same = () => peerItem && identity(origin) === identity(peerItem);
    const input = val => {
        if (closed || origin.readOnly) return;
        lastPrimary = val;
        buffer.update(origin, val);
        if (same() && !peerItem.readOnly && comparison && !buffer.blocked(origin)) {
            comparison.value = val;
            peerCounter.refresh();
        }
    };
    const collect = val => {
        if (val !== lastPrimary) input(val);
        if (peerItem && !comparison.readOnly && comparison.value !== lastPeer) buffer.update(peerItem, comparison.value);
    };
    const options = {
        title: hasPeer ? '全屏编辑' : origin.title,
        value: primaryValue,
        floating: true, desktopWindowId: 'expanded-editor',
        extraWindowClass: 'wbo-stitch-fs-modal',
        readOnly: origin.readOnly, readOnlyTitle: '临时载入的 JSON 只读',
        applyText: '应用到草稿',
        leaveGuard: {
            isDirty: () => buffer.touched.size > 0 || applying || composing || switching,
            dialog: {
                title: '仍有未确认的修改',
                message: '返回后会保留已编辑的条目，尚未写入原文件。',
                confirmText: '保留并返回', cancelText: '继续编辑',
            },
        },
        onInput: input,
        onClose(val) {
            // Only input events dirty inline fields. Preserve a caller-set value on close.
            if (!closed && !applying && val !== lastPrimary && !origin.readOnly) publish(origin, val, false);
            closed = true;
            peerCounter?.dispose();
            release?.();
            disposers.delete(closeHandle);
        },
        async onApply(val) {
            if (closed || applying || composing || switching) return false;
            collect(val);
            applying = true;
            const locked = comparison?.readOnly;
            primary.readOnly = true;
            if (comparison) comparison.readOnly = true;
            try {
                return Boolean(await apply(buffer));
            } catch (error) {
                warn(error.message || '确认失败，已保留编辑内容。');
                return false;
            } finally {
                applying = false;
                primary.readOnly = origin.readOnly;
                if (comparison) comparison.readOnly = locked;
            }
        },
    };
    const created = createEditor(options);
    closeHandle = Object.assign(() => created.close(), { requestClose: created.requestClose });
    disposers.add(closeHandle);
    const { modal, overlay } = created;
    const primary = modal.querySelector('[data-fse-textarea]');
    release = bindPromptViewportHeight(overlay);
    modal.classList.add('wbo-split-editor');
    modal.addEventListener('compositionstart', () => { composing = true; }, true);
    modal.addEventListener('compositionend', () => { composing = false; }, true);
    if (origin.readOnly) primary.disabled = false;
    if (!hasPeer) return;
    if (origin.readOnly && !peer.readOnly) {
        // The common editor disables apply for its own read-only textarea.
        const button = modal.querySelector('[data-editor-save]') ?? modal.querySelector('[data-fse-apply]');
        if (button) {
            button.disabled = false;
            button.title = '确认对侧修改';
            button.addEventListener('click', async () => {
                if (await options.onApply(primary.value)) closeHandle();
            });
        }
    }
    const first = modal.querySelector('.wbo-fse-body');
    const stack = document.createElement('div');
    stack.className = 'wbo-split-panes';
    first.parentElement.insertBefore(stack, first);
    stack.appendChild(first);
    const second = document.createElement('section');
    second.className = 'wbo-fse-body';
    stack.appendChild(second);
    const label = (pane, name) => {
        const el = document.createElement('span');
        el.textContent = name;
        el.title = name;
        pane.appendChild(el);
    };
    function toolbar(pane, position, title) {
        pane.dataset.splitSide = position;
        const bar = document.createElement('div');
        bar.className = 'wbo-split-head';
        pane.insertBefore(bar, pane.firstChild);
        label(bar, title);
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'wbo-btn';
        toggle.textContent = '单侧全屏';
        toggle.setAttribute('aria-pressed', 'false');
        toggle.addEventListener('click', () => {
            if (closed || composing || applying || !peerItem) return;
            const other = pane === first ? second : first;
            other.hidden = !other.hidden;
            toggle.textContent = other.hidden ? '恢复分屏' : '单侧全屏';
            toggle.setAttribute('aria-pressed', String(other.hidden));
        });
        bar.appendChild(toggle);
        return bar;
    }
    const mainHeader = toolbar(first, side, origin.targetName + ' · ' + origin.title);
    primary.setAttribute('aria-label', origin.title);
    const header = toolbar(second, peer.side, peer.targetName);
    const select = document.createElement('select');
    const mainToggle = mainHeader.lastElementChild;
    const peerToggle = header.lastElementChild;
    select.className = 'wbo-select wbo-split-peer-select';
    select.setAttribute('aria-label', '选择对侧条目');
    function option(value, text) {
        const el = document.createElement('option');
        el.value = value;
        el.textContent = text;
        select.appendChild(el);
        return el;
    }
    const placeholder = option('', '对比…');
    for (const row of peer.entries) option(String(row.uid), row.title || '全屏编辑');
    select.value = resolveDefaultPeerEntry(origin, peer)?.uid ?? '';
    comparison = document.createElement('textarea');
    comparison.className = 'wbo-textarea wbo-fse-textarea';
    comparison.setAttribute('data-split-textarea', '');
    comparison.setAttribute('aria-label', '对侧正文');
    comparison.spellcheck = false;
    second.appendChild(comparison);
    const peerStats = document.createElement('span');
    peerStats.className = 'wbo-fse-stats';
    second.appendChild(peerStats);
    const scroll = new Map();
    async function choose() {
        const next = select.value;
        const previous = peerItem?.uid ?? '';
        if (closed || composing || applying || switching) { select.value = previous; return; }
        if (peerItem && previous === next) return;
        if (peerItem && !comparison.readOnly && peerBaseline.isDirty(comparison.value)) {
            switching = true;
            select.value = previous;
            const ok = await openConfirmDialog({
                title: '对侧有未确认的修改',
                message: '切换后会保留当前条目的编辑内容，尚未写入原文件。',
                confirmText: '保留并切换', cancelText: '继续编辑',
            });
            switching = false;
            if (!ok || closed) return;
            select.value = next;
        }
        if (peerItem) scroll.set(peerItem.uid, comparison.scrollTop);
        peerItem = peer.entry(select.value);
        // WHY: Move only the picker. Clearing even from peer-only view must restore the original editor.
        second.hidden = comparison.hidden = !peerItem;
        if (!peerItem) {
            first.hidden = false;
            peerToggle.textContent = '单侧全屏';
            peerToggle.setAttribute('aria-pressed', 'false');
            placeholder.textContent = '对比…';
            mainToggle.replaceWith(select);
        } else if (select.parentElement !== header) {
            placeholder.textContent = '结束对比';
            select.replaceWith(mainToggle);
            header.insertBefore(select, peerToggle);
        }
        const locked = peerItem && buffer.blocked(peerItem);
        if (locked) conflict();
        else buffer.remember(peerItem);
        comparison.readOnly = Boolean(!peerItem || peer.readOnly || same() || locked);
        comparison.value = peerItem ? buffer.value(peerItem) : '';
        comparison.scrollTop = scroll.get(peerItem?.uid) || 0;
        lastPeer = comparison.value;
        peerBaseline = createEditorDirty(lastPeer);
        if (peerCounter) peerCounter.refresh();
        else peerCounter = bindEditorStats(comparison, peerStats, { prefix: () => comparison.readOnly ? '只读 · ' : '' });
    }
    select.addEventListener('change', choose);
    comparison.addEventListener('input', () => {
        if (!comparison.readOnly && !closed) buffer.update(peerItem, comparison.value);
        lastPeer = comparison.value;
    });
    choose();
}
