import { setOriginBadgeText } from './drilldown-controller.js';
import { SPECIAL_GROUPS } from '../core/primitives.js';
import { getEffectiveHiddenGroupIds } from '../core/settings.js';
import { GLOBALS_LABEL, bookGroupLabel } from '../worldbook-labels.js';

// WHY: read identity before materializing either picker. Option indices change on every regroup.
export function editorLeading(select, fallback, byName, view, mounted, settings, avatar) {
    const opt = select.selectedOptions?.[0];
    const name = (opt?.value && (opt.dataset?.wboRealName || opt.textContent)?.trim()) || fallback;
    const meta = byName.get(name);
    const character = book => !!avatar && settings.pinCurrentChatCharBookInEditor !== false
        && book?.charOwners?.some(owner => owner.avatar === avatar);
    const gid = meta?.groupId || SPECIAL_GROUPS.UNGROUPED;
    const same = view === SPECIAL_GROUPS.ALL ? !getEffectiveHiddenGroupIds(settings,'editor').includes(gid)
        : view === SPECIAL_GROUPS.PINNED ? (meta?.isPinned || settings.pinnedBooks?.includes(name)) : view === gid;
    const cross = meta && !same && !mounted.has(name) && !character(meta) ? name : null;
    return { name, cross, character, origin: cross ? bookGroupLabel(meta) : '' };
}

export function orderDesktopLeading(list, rows, byName, plan, globals, block, current) {
    const leading = new Set();
    if (current) leading.add(current);
    if (block) leading.add(block);
    else for (const name of globals) {
        const row = byName.get(name);
        if (row) leading.add(row);
    }
    const editing = byName.get(plan.cross);
    if (editing) leading.add(editing);
    let next = list.firstElementChild;
    for (const row of leading) {
        row.classList.remove('wbo-dd-group-hidden','wbo-dd-pin-hidden','wbo-dd-forced-hidden','wbo-dd-dupe-hidden');
        if (next !== row) list.insertBefore(row, next);
        next = row.nextElementSibling;
    }
    const last = [...leading].at(-1);
    const previous = list.querySelector('[data-wbo-leading-end]');
    if (previous && previous !== last) previous.removeAttribute('data-wbo-leading-end');
    if (last && !last.hasAttribute('data-wbo-leading-end')) last.dataset.wboLeadingEnd = '1';
    const source = byName.get(plan.name);
    if (!source) return;
    for (const row of rows) {
        if (row.dataset.wboMirrorOf !== plan.name) continue;
        if (current === source || plan.cross) row.classList.add('wbo-dd-dupe-hidden');
        else if (!row.closest('.wbo-dd-group-hidden')) source.classList.add('wbo-dd-dupe-hidden');
    }
}

export function markDesktopEditing(row, plan) {
    const right = row.querySelector('.wbo-s2-right');
    if (!right) return;
    if (!right.querySelector('[data-wbo-editing-badge]')) {
        const badge = document.createElement('span');
        badge.className = 'wbo-s2-badge is-editing';
        badge.dataset.wboEditingBadge = badge.dataset.wboUi = '1';
        badge.textContent = '当前编辑';
        right.prepend(badge);
    }
    if (plan.cross && !right.querySelector('.wbo-origin-badge')) {
        const origin = document.createElement('span');
        origin.className = 'wbo-origin-badge';
        setOriginBadgeText(origin, plan.origin);
        right.prepend(origin);
    }
}

// The Select2 matcher returns no rows in the directory. Keep context outside its disposable results.
export function mountEditorLeading({ list, options, plan, mounted, byName, render, select }) {
    const root = document.createElement('div');
    root.className = 'wbo-dd-leading wbo-dd-context-section';
    const names = new Set();
    const globals = [];
    const append = (name, parent = root, current = false) => {
        const option = options.get(name);
        if (!option || names.has(name) || !byName.has(name)) return;
        names.add(name);
        const row = document.createElement('div');
        row.className = 'select2-results__option';
        row.tabIndex = 0;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(option.selected));
        row.innerHTML = render({ id: option.value, text: name }, { showGroupPill: false, showEditingBadge: true },
            { mounted, editing: plan.name, inGlobalSection: parent !== root });
        const right = row.querySelector('.wbo-s2-right');
        if (current && right && right.querySelectorAll('.wbo-s2-badge').length < 2) {
            const badge = document.createElement('span');
            badge.className = 'wbo-s2-badge is-current-char';
            badge.textContent = '当前角色';
            right.prepend(badge);
        }
        const activate = event => {
            if (event.target.closest('.wbo-s2-pin-btn')) return;
            event.preventDefault();
            event.stopPropagation();
            if (option.isConnected && !option.disabled) select(option);
        };
        row.addEventListener('click', activate);
        row.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') activate(e); });
        parent.append(row);
    };
    for (const name of options.keys()) {
        if (plan.character(byName.get(name))) append(name, root, true);
        else if (mounted.has(name)) globals.push(name);
    }
    let block = root;
    if (globals.length >= 3) {
        block = document.createElement('details');
        const head = document.createElement('summary');
        head.className = 'select2-results__group wbo-dd-group-head';
        head.textContent = `${GLOBALS_LABEL} (${globals.length})`;
        block.append(head);
        root.append(block);
    }
    for (const name of globals) append(name, block);
    append(plan.name);
    root.hidden = !names.size;
    list.before(root);
    return { root, names, globals: new Set(globals), block: block === root ? null : block };
}
