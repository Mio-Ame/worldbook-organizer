/**
 * R12 Wave 2A (C1): External front-mounted dropdown group filter mode
 * with zero `<option>` trimming and Select2 / mobile-picker front-end short-circuiting.
 */
import { GLOBALS_LABEL, groupLabel } from '../worldbook-labels.js';
import {
    SPECIAL_GROUPS,
    getEffectiveHiddenGroupIds,
    orderSectionsForExternalDropdown,
    shouldRevealAllExcludedGroups,
} from '../core.js';
import { getCurrentCharacterAvatar, getPowerUserSettings, saveSettings } from '../host.js';
import { applyThemeClass, clearSubModalHostMarker, markSubModalHostDialog } from '../panel-window.js';
import { ensureDropdownSurface, readDropdownBackground } from './bar-mount.js';
import {
    createHostWorldbookSurfaceReference,
    detectMobilePickerThemeClass,
    getOutsideDropdownPalette,
    mirrorNativeSelectAppearance,
    syncWorldbookPickerFont,
} from './enhanced-theme.js';
import { EDITOR_GLOBALS_GROUP_ID, _dropdownMemory, setDropdownGroupCollapsed } from './fold-state.js';
import { bindControlTaps } from './picker-controls.js';
import {
    _latestClassification,
    _latestSettings,
    _openCustomPickerClosers,
    _sessionGlobalPillId,
    bindDrawerSafeBubbleGuard,
    closeAllOpenWorldDropdowns,
    customSelect2Matcher,
    editingWorldForRender,
    escHtml,
    getGlobalSelectEls,
    getPrimaryGlobalSelectEl,
    mountedGlobalsForRender,
    setActiveGlobalPillId,
    updateDropdownInstance,
} from './runtime-state.js';

const EXT_CHEVRON_SVG = '<svg class="wbo-ext-group-chev" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5"/></svg>';
const EXT_CHECK_SVG = '<svg class="wbo-ext-group-check" viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.8 7.3 2.7 2.7 5.7-6"/></svg>';

let _extMounted = false;
/** @type {Map<HTMLSelectElement, HTMLButtonElement>} */
const _mountedTriggers = new Map();
const triggerClicks = new WeakMap();
/** @type {(() => void) | null} */
let _closeExtPopover = null;
let _lastEditorMatcherScope = SPECIAL_GROUPS.ALL;
let _matcherContextMicro = null;

function invalidateMatcherContextMicro() {
    _matcherContextMicro = null;
}

function getMatcherQueryContext() {
    if (_matcherContextMicro
        && _matcherContextMicro.cls === _latestClassification
        && _matcherContextMicro.settings === _latestSettings) {
        return _matcherContextMicro;
    }
    const external = isExternalDropdownGroupMode(_latestSettings);
    const activeEditorGroupId = resolveEffectiveEditorFilterGroupId(_latestClassification, _latestSettings);
    const activeGlobalGroupId = external
        ? resolveExternalGroupId('global', _latestClassification, _latestSettings)
        : null;
    const editingName = editingWorldForRender() || '';
    const mountedGlobals = mountedGlobalsForRender();
    const currentAvatar = _latestSettings?.pinCurrentChatCharBookInEditor !== false
        ? (getCurrentCharacterAvatar() || '')
        : '';
    const pinnedSet = new Set(Array.isArray(_latestSettings?.pinnedBooks) ? _latestSettings.pinnedBooks : []);
    _matcherContextMicro = {
        cls: _latestClassification,
        settings: _latestSettings,
        external,
        activeEditorGroupId,
        activeGlobalGroupId,
        editingName,
        mountedGlobals,
        currentAvatar,
        pinnedSet,
    };
    const clear = () => { _matcherContextMicro = null; };
    if (typeof queueMicrotask === 'function') queueMicrotask(clear);
    else Promise.resolve().then(clear);
    return _matcherContextMicro;
}

export function resolveFastExternalGlobalGroupId() {
    return getMatcherQueryContext().activeGlobalGroupId
        || resolveExternalGroupId('global', _latestClassification, _latestSettings);
}

export function isExternalDropdownGroupMode(settings = _latestSettings) {
    return settings?.dropdownGroupFilterMode === 'external';
}

export function getLastEditorMatcherScope() {
    return _lastEditorMatcherScope;
}

export function getEditorTemplateScope() {
    return getMatcherQueryContext().activeEditorGroupId;
}

export function listAvailableExternalGroups(role, classification = _latestClassification, settings = _latestSettings) {
    const scope = role === 'global' ? 'global' : 'editor';
    const hiddenSet = new Set(getEffectiveHiddenGroupIds(settings, scope));
    const hideExcluded = !shouldRevealAllExcludedGroups(settings, scope) && hiddenSet.size > 0;
    const orderedSections = orderSectionsForExternalDropdown(classification?.orderedSections || [])
        .filter((sec) => (!hideExcluded || !hiddenSet.has(sec.id)) && (sec.books?.length || 0) > 0);
    const byName = classification?.byName;
    const pinnedNames = Array.isArray(settings?.pinnedBooks)
        ? settings.pinnedBooks.filter((name) => !byName || byName.has(name))
        : [];
    const activeGlobals = role === 'editor'
        ? [...mountedGlobalsForRender()].filter((name) => !byName || byName.has(name))
        : [];
    let totalCount = 0;
    for (const sec of orderedSections) totalCount += sec.books?.length || 0;

    const items = [{ id: SPECIAL_GROUPS.ALL, label: '全部', count: totalCount, kind: 'all' }];
    if (pinnedNames.length > 0) {
        items.push({ id: SPECIAL_GROUPS.PINNED, label: '已收藏', count: pinnedNames.length, kind: 'pinned' });
    }
    if (role === 'editor' && activeGlobals.length >= 3) {
        items.push({ id: EDITOR_GLOBALS_GROUP_ID, label: GLOBALS_LABEL, count: activeGlobals.length, kind: 'globals' });
    }
    for (const sec of orderedSections) {
        items.push({ id: sec.id, label: groupLabel(sec.id, sec.name), count: sec.books?.length || 0, kind: 'business' });
    }
    return items;
}

export function resolveExternalGroupId(role, classification = _latestClassification, settings = _latestSettings) {
    const groups = listAvailableExternalGroups(role, classification, settings);
    const validIds = new Set(groups.map((g) => g.id));
    const settingKey = role === 'global' ? 'externalGlobalGroupId' : 'externalEditorGroupId';
    const saved = typeof settings?.[settingKey] === 'string' ? settings[settingKey].trim() : '';
    if (saved && validIds.has(saved)) return saved;

    const remembered = role === 'global'
        ? (_sessionGlobalPillId || _dropdownMemory.globalPillGroupId || '')
        : ((typeof settings?.editorPillGroupId === 'string' ? settings.editorPillGroupId : '')
            || _dropdownMemory.activePillGroupId || '');
    if (remembered && remembered !== SPECIAL_GROUPS.ALL && validIds.has(remembered)) return remembered;

    const firstBusiness = groups.find((g) => g.kind === 'business' && g.count > 0
        && g.id !== SPECIAL_GROUPS.CHARACTER && g.id !== SPECIAL_GROUPS.UNGROUPED);
    if (firstBusiness) return firstBusiness.id;
    const firstAny = groups.find((g) => g.id !== SPECIAL_GROUPS.ALL && g.count > 0);
    return firstAny ? firstAny.id : SPECIAL_GROUPS.ALL;
}

export function resolveEffectiveEditorFilterGroupId(classification = _latestClassification, settings = _latestSettings) {
    if (isExternalDropdownGroupMode(settings)) {
        return resolveExternalGroupId('editor', classification, settings);
    }
    const savedPill = typeof settings?.editorPillGroupId === 'string'
        ? settings.editorPillGroupId
        : _dropdownMemory.activePillGroupId;
    if (!savedPill || savedPill === SPECIAL_GROUPS.ALL) return SPECIAL_GROUPS.ALL;
    const sectionIds = new Set([
        ...((classification?.orderedSections || []).map((section) => section.id)),
        ...((classification?.customGroups || []).map((group) => group.id)),
        SPECIAL_GROUPS.PINNED,
        SPECIAL_GROUPS.CHARACTER,
        EDITOR_GLOBALS_GROUP_ID,
    ]);
    return sectionIds.has(savedPill) ? savedPill : SPECIAL_GROUPS.ALL;
}

export function editorSelect2Matcher(params, data) {
    const term = String(params?.term ?? '').trim();
    if (term) return customSelect2Matcher(params, data);

    const ctx = getMatcherQueryContext();
    const activeGroupId = ctx.activeEditorGroupId;
    _lastEditorMatcherScope = activeGroupId;
    if (!activeGroupId || activeGroupId === SPECIAL_GROUPS.ALL) return data;

    const { editingName, mountedGlobals, currentAvatar, pinnedSet } = ctx;
    const byName = _latestClassification?.byName;

    const isHoisted = (realName, optEl) => {
        if (!realName) return false;
        if (editingName && realName === editingName) return true;
        if (optEl?.selected && optEl?.value !== '') return true;
        if (mountedGlobals.has(realName)) return true;
        if (currentAvatar) {
            const meta = byName?.get(realName);
            if (meta?.charOwners?.some((o) => o.avatar === currentAvatar)) return true;
        }
        return false;
    };
    const matchesTargetGroup = (realName, groupAttr) => {
        if (!realName) return false;
        if (activeGroupId === EDITOR_GLOBALS_GROUP_ID) return mountedGlobals.has(realName);
        if (activeGroupId === SPECIAL_GROUPS.PINNED) {
            const meta = byName?.get(realName);
            return Boolean(meta?.isPinned || pinnedSet.has(realName));
        }
        if (groupAttr) return groupAttr === activeGroupId;
        const meta = byName?.get(realName);
        return (meta?.groupId || SPECIAL_GROUPS.UNGROUPED) === activeGroupId;
    };

    if (Array.isArray(data.children)) {
        const groupEl = data.element || data.children[0]?.element?.parentElement || null;
        const groupAttr = groupEl?.getAttribute?.('data-wbo-group') || '';
        if (groupAttr && groupAttr === activeGroupId) return data;
        // WHY: a foreign optgroup may still contain selected or hoisted books.
        const matchedChildren = [];
        for (const child of data.children) {
            const childName = String(child?.text ?? '').trim();
            if (isHoisted(childName, child?.element) || matchesTargetGroup(childName, groupAttr)) {
                matchedChildren.push(child);
            }
        }
        return matchedChildren.length > 0 ? { ...data, children: matchedChildren } : null;
    }

    if (!data.id && (!data.element || data.element.value === '')) return data;
    const realName = String(data.text ?? '').trim();
    return (isHoisted(realName, data.element) || matchesTargetGroup(realName, '')) ? data : null;
}

function getActiveExternalLabel(role, classification, settings) {
    const groups = listAvailableExternalGroups(role, classification, settings);
    const gid = resolveExternalGroupId(role, classification, settings);
    const found = groups.find((g) => g.id === gid);
    return { gid, label: found?.label || '全部', groups };
}

function paintExternalTrigger(trigger, role, classification, settings) {
    const { gid, label } = getActiveExternalLabel(role, classification, settings);
    const fullTitle = `${role === 'global' ? '全局世界书分组' : '编辑世界书分组'}：${label}（点击切换前置分组）`;
    trigger.dataset.wboExtGroupId = gid;
    trigger.title = fullTitle;
    trigger.setAttribute('aria-label', fullTitle);
    const labelEl = trigger.querySelector('.wbo-ext-group-label');
    if (labelEl) {
        if (labelEl.textContent !== label) labelEl.textContent = label;
    } else {
        trigger.innerHTML = `<span class="wbo-ext-group-label">${escHtml(label)}</span>${EXT_CHEVRON_SVG}`;
    }
}

export function closeExternalGroupPopover() {
    _closeExtPopover?.();
}

function openExternalGroupPopover(trigger, role, selectEl, { onEditorLayoutChanged } = {}) {
    if (!trigger?.isConnected || !_latestClassification || !_latestSettings) return;
    if (_closeExtPopover && trigger.getAttribute('aria-expanded') === 'true') {
        _closeExtPopover();
        return;
    }
    _closeExtPopover?.();
    closeAllOpenWorldDropdowns({ except: 'ext-group' });

    const { gid: activeGid, groups } = getActiveExternalLabel(role, _latestClassification, _latestSettings);
    const followHost = _latestSettings.outsideDropdownFollowHostTheme !== false;
    const popover = document.createElement('div');
    popover.className = `wbo-modal wbo-mp-popover wbo-ext-group-popover ${detectMobilePickerThemeClass()}`;
    if (!followHost) applyThemeClass(popover);
    else popover.setAttribute('data-wbo-palette', getOutsideDropdownPalette());
    popover.setAttribute('role', 'listbox');
    popover.setAttribute('aria-label', role === 'global' ? '选择全局世界书前置分组' : '选择编辑世界书前置分组');

    popover.innerHTML = `<div class="wbo-mp-list wbo-ext-group-list" data-wbo-ext-list="${escHtml(role)}">${
        groups.map((g) => {
            const active = g.id === activeGid;
            return `<button type="button" class="wbo-ext-group-opt${active ? ' is-active' : ''}" role="option" aria-selected="${active ? 'true' : 'false'}" data-wbo-ext-gid="${escHtml(g.id)}"><span class="wbo-ext-group-opt-check" aria-hidden="true">${active ? EXT_CHECK_SVG : ''}</span><span class="wbo-ext-group-opt-name">${escHtml(g.label)}</span><span class="wbo-ext-group-opt-count">${g.count}</span></button>`;
        }).join('')
    }</div>`;

    const hostDialog = trigger.closest('dialog[open]') || selectEl?.closest?.('dialog[open]') || null;
    if (hostDialog instanceof HTMLElement) {
        markSubModalHostDialog(hostDialog);
        hostDialog.appendChild(popover);
    } else {
        document.body.appendChild(popover);
    }
    trigger.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');

    const listEl = popover.querySelector('.wbo-ext-group-list');
    const releaseSurface = followHost && listEl instanceof HTMLElement
        ? ensureDropdownSurface(popover, listEl, () => {
            syncWorldbookPickerFont(popover, selectEl || trigger);
            if (getOutsideDropdownPalette() === 'host' && popover.dataset.wboSampledTone) {
                const isDark = popover.dataset.wboSampledTone === 'dark';
                popover.classList.toggle('wbo-theme-dark', isDark);
                popover.classList.toggle('wbo-theme-light', !isDark);
            }
            updateDropdownInstance(role === 'global' ? 'primaryGlobal' : 'editor', {
                background: readDropdownBackground(popover, listEl, getPowerUserSettings()?.theme),
            });
        }, {
            inkContrastFloor: 4.5,
            fontSource: selectEl || trigger,
            reference: getOutsideDropdownPalette() === 'host'
                ? () => createHostWorldbookSurfaceReference(null, { targetKind: 'mobile-popover' })
                : null,
        })
        : () => {};



    let closed = false;
    const lifecycle = new AbortController();
    const wiDrawer = document.getElementById('WorldInfo');
    let drawerObs = null;
    const close = () => {
        if (closed) return;
        closed = true;
        try {
            lifecycle.abort();
            drawerObs?.disconnect();
            drawerObs = null;
            _openCustomPickerClosers.delete(closerEntry);
            if (_closeExtPopover === close) _closeExtPopover = null;
            releaseSurface();
        } finally {
            popover.remove();
            if (hostDialog instanceof HTMLElement) clearSubModalHostMarker(hostDialog);
            trigger.classList.remove('is-open');
            trigger.setAttribute('aria-expanded', 'false');
        }
    };
    const closerEntry = ({ except } = {}) => { if (except !== 'ext-group') close(); };
    _closeExtPopover = close;
    _openCustomPickerClosers.add(closerEntry);
    bindDrawerSafeBubbleGuard(popover);

    const applyGroupSelection = (nextGid) => {
        if (!_latestSettings || !_latestClassification) { close(); return; }
        invalidateMatcherContextMicro();
        const key = role === 'global' ? 'externalGlobalGroupId' : 'externalEditorGroupId';
        _latestSettings[key] = nextGid;
        if (nextGid !== SPECIAL_GROUPS.ALL) setDropdownGroupCollapsed(nextGid, false, { isolated: true });
        if (role === 'global') setActiveGlobalPillId(nextGid);
        for (const [sel, btn] of _mountedTriggers.entries()) {
            const btnRole = btn.dataset.wboExtRole === 'global' ? 'global' : 'editor';
            if (btnRole === role && sel.isConnected && btn.isConnected) {
                paintExternalTrigger(btn, btnRole, _latestClassification, _latestSettings);
            }
        }
        if (role === 'editor') onEditorLayoutChanged?.();
        try { saveSettings(); } catch { /* ignore */ }
        close();
    };

    bindControlTaps(document, null, listEl, (btn) => {
        const gid = btn.getAttribute('data-wbo-ext-gid');
        if (gid) applyGroupSelection(gid);
    }, lifecycle.signal, {
        targets: [['extGroup', '[data-wbo-ext-gid]', 'wboExtGid']],
        scrollBox: listEl,
    });
    popover.addEventListener('click', (ev) => ev.stopPropagation(), { signal: lifecycle.signal });
    document.addEventListener('pointerdown', (ev) => {
        const t = ev.target instanceof Element ? ev.target : null;
        if (!t || (!popover.contains(t) && !trigger.contains(t))) close();
    }, { capture: true, signal: lifecycle.signal });
    document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') { ev.stopPropagation(); close(); }
    }, { capture: true, signal: lifecycle.signal });
    globalThis.addEventListener?.('resize', close, { signal: lifecycle.signal });
    globalThis.addEventListener?.('orientationchange', close, { signal: lifecycle.signal });
    hostDialog?.addEventListener('close', close, { once: true, signal: lifecycle.signal });
    if (wiDrawer && typeof MutationObserver === 'function') {
        drawerObs = new MutationObserver(() => {
            if (!popover.isConnected || wiDrawer.classList.contains('closedDrawer') || !trigger.isConnected) close();
        });
        drawerObs.observe(wiDrawer, { attributes: true, attributeFilter: ['class', 'style'] });
    }
}

function unmountSingleTrigger(selectEl, trigger) {
    const parent = trigger?.parentElement || selectEl?.parentElement;
    if (trigger) {
        trigger.removeEventListener('click', triggerClicks.get(trigger));
        triggerClicks.delete(trigger);
    }
    trigger?.remove();
    selectEl?.classList?.remove('wbo-ext-paired-select');
    if (parent && !parent.querySelector(':scope > .wbo-ext-group-trigger')) {
        parent.classList.remove('wbo-ext-group-host', 'wbo-ext-global-host', 'wbo-ext-editor-host');
    }
    const wiMulti = selectEl?.closest?.('#WIMultiSelector') || document.getElementById('WIMultiSelector');
    if (wiMulti && !wiMulti.querySelector('.wbo-ext-group-trigger')) {
        wiMulti.classList.remove('wbo-has-ext-group');
    }
}

export function teardownExternalGroupFilters({ onEditorLayoutChanged } = {}) {
    invalidateMatcherContextMicro();
    if (!_extMounted) return;
    closeExternalGroupPopover();
    let hadEditor = false;
    for (const [selectEl, trigger] of [..._mountedTriggers.entries()]) {
        if (trigger?.dataset?.wboExtRole === 'editor') hadEditor = true;
        unmountSingleTrigger(selectEl, trigger);
    }
    _mountedTriggers.clear();
    if (typeof document !== 'undefined') {
        document.querySelectorAll('.wbo-ext-group-trigger').forEach((el) => el.remove());
        document.querySelectorAll('.wbo-ext-group-host, .wbo-ext-global-host, .wbo-ext-editor-host, .wbo-has-ext-group, .wbo-ext-paired-select')
            .forEach((el) => el.classList.remove('wbo-ext-group-host', 'wbo-ext-global-host', 'wbo-ext-editor-host', 'wbo-has-ext-group', 'wbo-ext-paired-select'));
    }
    _extMounted = false;
    setActiveGlobalPillId(_sessionGlobalPillId || SPECIAL_GROUPS.ALL);
    if (hadEditor) onEditorLayoutChanged?.();
}

function mountOrUpdateTrigger(selectEl, role, classification, settings, { onEditorLayoutChanged } = {}) {
    if (!(selectEl instanceof HTMLSelectElement) || !selectEl.parentElement) return null;
    const hostRow = selectEl.parentElement;
    hostRow.classList.add('wbo-ext-group-host', role === 'global' ? 'wbo-ext-global-host' : 'wbo-ext-editor-host');
    selectEl.classList.add('wbo-ext-paired-select');
    const wiMulti = role === 'global' ? selectEl.closest('#WIMultiSelector') : null;
    if (wiMulti) wiMulti.classList.add('wbo-has-ext-group');

    let trigger = _mountedTriggers.get(selectEl);
    if (!trigger || !trigger.isConnected) {
        trigger?.remove();
        trigger = document.createElement('button');
        trigger.type = 'button';
        if (role === 'editor') trigger.id = 'wbo-ext-editor-group-trigger';
        else if (selectEl === getPrimaryGlobalSelectEl()) trigger.id = 'wbo-ext-global-group-trigger';
        trigger.className = `wbo-ext-group-trigger is-${role}`;
        trigger.dataset.wboExtRole = role;
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        const open = (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            openExternalGroupPopover(trigger, role, selectEl, { onEditorLayoutChanged });
        };
        triggerClicks.set(trigger, open);
        trigger.addEventListener('click', open);
        _mountedTriggers.set(selectEl, trigger);
    }
    if (selectEl.previousElementSibling !== trigger) hostRow.insertBefore(trigger, selectEl);
    if (settings?.outsideDropdownFollowHostTheme !== false) mirrorNativeSelectAppearance(selectEl, trigger);
    paintExternalTrigger(trigger, role, classification, settings);
    return trigger;
}

export function syncExternalGroupFilters(
    classification = _latestClassification,
    settings = _latestSettings,
    { onEditorLayoutChanged } = {},
) {
    invalidateMatcherContextMicro();
    if (!isExternalDropdownGroupMode(settings) || !classification) {
        if (_extMounted) {
            closeAllOpenWorldDropdowns();
            teardownExternalGroupFilters({ onEditorLayoutChanged });
        }
        return false;
    }
    const wasMounted = _extMounted;
    _extMounted = true;
    if (!wasMounted) closeAllOpenWorldDropdowns();

    const globalSelects = getGlobalSelectEls();
    const editorSelect = typeof document !== 'undefined' ? document.getElementById('world_editor_select') : null;
    const activeSelects = new Set([
        ...globalSelects,
        ...(editorSelect instanceof HTMLSelectElement ? [editorSelect] : []),
    ]);
    for (const [sel, trigger] of [..._mountedTriggers.entries()]) {
        if (!activeSelects.has(sel) || !sel.isConnected) {
            unmountSingleTrigger(sel, trigger);
            _mountedTriggers.delete(sel);
        }
    }
    setActiveGlobalPillId(resolveExternalGroupId('global', classification, settings));
    for (const globalSel of globalSelects) {
        mountOrUpdateTrigger(globalSel, 'global', classification, settings, { onEditorLayoutChanged });
    }
    if (editorSelect instanceof HTMLSelectElement) {
        mountOrUpdateTrigger(editorSelect, 'editor', classification, settings, { onEditorLayoutChanged });
        onEditorLayoutChanged?.();
    }
    return true;
}
