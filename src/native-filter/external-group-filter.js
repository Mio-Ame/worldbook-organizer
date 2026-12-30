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
    syncWorldbookPickerFont,
} from './enhanced-theme.js';
import { EDITOR_GLOBALS_GROUP_ID, _dropdownMemory, setDropdownGroupCollapsed } from './fold-state.js';
import { bindControlTaps, createListScrollGuard } from './picker-controls.js';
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

const EXT_FILTER_OUTLINE_SVG = '<svg class="wbo-ext-group-icon is-outline" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.25 3.5h11.5l-4.4 5.1v3.65l-2.7 1.25V8.6L2.25 3.5Z"/></svg>';
const EXT_FILTER_FILLED_SVG = '<svg class="wbo-ext-group-icon is-filled" viewBox="0 0 16 16" width="14" height="14" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.25 3.5h11.5l-4.4 5.1v3.65l-2.7 1.25V8.6L2.25 3.5Z"/></svg>';
const EXT_CHEVRON_SVG = '<svg class="wbo-ext-group-chev" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5"/></svg>';
const EXT_EYE_SVG = '<svg class="wbo-ext-eye-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.25 8s2.5-4.5 6.75-4.5S14.75 8 14.75 8s-2.5 4.5-6.75 4.5S1.25 8 1.25 8Z"/><circle cx="8" cy="8" r="2.2"/></svg>';
const EXT_CHECK_SVG = '<svg class="wbo-ext-group-check" viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.8 7.3 2.7 2.7 5.7-6"/></svg>';
const SAFE_SWATCH_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\([^;{}<>]+\))$/;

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

const groupKey = role => role === 'global' ? 'externalGlobalGroupId' : 'externalEditorGroupId';

// WHY: The legacy reveal-all flag must never re-enable unrelated exclusions in external mode.
export function selectorVisibility(settings, scope) {
    const hidden = new Set(getEffectiveHiddenGroupIds(settings, scope));
    const external = isExternalDropdownGroupMode(settings);
    if (external && settings[groupKey(scope)] === SPECIAL_GROUPS.CHARACTER) hidden.delete(SPECIAL_GROUPS.CHARACTER);
    return { hidden, reveal: !external && shouldRevealAllExcludedGroups(settings, scope) };
}

export function listAvailableExternalGroups(role, classification = _latestClassification, settings = _latestSettings) {
    const excluded = new Set(getEffectiveHiddenGroupIds(settings, role));
    const byName = classification?.byName;
    const valid = name => !byName || byName.has(name);
    const pinned = (settings?.pinnedBooks || []).filter(valid);
    const globals = role === 'editor' ? [...mountedGlobalsForRender()].filter(valid) : [];
    const all = { id: SPECIAL_GROUPS.ALL, label: '全部', count: 0, kind: 'all' };
    const items = [all];
    const sections = orderSectionsForExternalDropdown(classification?.orderedSections || []);
    const rows = new Map();
    for (const sec of sections) {
        if ([SPECIAL_GROUPS.ALL, SPECIAL_GROUPS.PINNED, EDITOR_GLOBALS_GROUP_ID].includes(sec.id)) continue;
        const count = sec.books?.length || 0;
        if (!excluded.has(sec.id)) all.count += count;
        rows.set(sec.id, { ...sec, count });
    }
    const char = SPECIAL_GROUPS.CHARACTER;
    items.push({ id: char, label: '角色书', count: rows.get(char)?.count || 0, kind: 'character', excluded: excluded.has(char) });
    rows.delete(char);
    if (pinned.length) items.push({ id: SPECIAL_GROUPS.PINNED, label: '已收藏', count: pinned.length, kind: 'pinned' });
    if (globals.length >= 3) items.push({ id: EDITOR_GLOBALS_GROUP_ID, label: GLOBALS_LABEL, count: globals.length, kind: 'globals' });
    const groupColors = new Map();
    for (const group of classification?.customGroups || settings?.groups || []) {
        if (typeof group?.color === 'string' && group.color.trim()) groupColors.set(group.id, group.color.trim());
        if (!rows.has(group.id)) rows.set(group.id, { ...group, count: 0 });
    }
    for (const { id, name, count, color } of rows.values()) {
        if (!count && id === SPECIAL_GROUPS.UNGROUPED) continue;
        const rawColor = (typeof color === 'string' && color.trim()) || groupColors.get(id) || '';
        const swatch = SAFE_SWATCH_RE.test(rawColor) ? rawColor : '';
        items.push({ id, label: groupLabel(id, name), count, color: swatch, kind: 'business', excluded: excluded.has(id) });
    }
    return items;
}

export function resolveExternalGroupId(role, classification = _latestClassification, settings = _latestSettings) {
    const groups = listAvailableExternalGroups(role, classification, settings);
    const validIds = new Set(groups.filter(g => !g.excluded).map(g => g.id));
    const settingKey = groupKey(role);
    const saved = typeof settings?.[settingKey] === 'string' ? settings[settingKey].trim() : '';
    if (saved) return saved === SPECIAL_GROUPS.CHARACTER || validIds.has(saved) ? saved : SPECIAL_GROUPS.ALL;

    const remembered = role === 'global'
        ? (_sessionGlobalPillId || _dropdownMemory.globalPillGroupId || '')
        : ((typeof settings?.editorPillGroupId === 'string' ? settings.editorPillGroupId : '')
            || _dropdownMemory.activePillGroupId || '');
    if (remembered && remembered !== SPECIAL_GROUPS.ALL && validIds.has(remembered)) return remembered;

    const firstBusiness = groups.find((g) => g.kind === 'business' && !g.excluded && g.count > 0
        && g.id !== SPECIAL_GROUPS.CHARACTER && g.id !== SPECIAL_GROUPS.UNGROUPED);
    if (firstBusiness) return firstBusiness.id;
    const firstAny = groups.find((g) => g.id !== SPECIAL_GROUPS.ALL && !g.excluded && g.count > 0);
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
    const isFiltered = gid !== SPECIAL_GROUPS.ALL || getEffectiveHiddenGroupIds(settings, role).includes(SPECIAL_GROUPS.CHARACTER);
    const fullTitle = `${role === 'global' ? '全局世界书分组' : '编辑世界书分组'}：${label}（点击切换前置分组）`;
    const themeCls = detectMobilePickerThemeClass();
    trigger.dataset.wboExtGroupId = gid;
    trigger.classList.toggle('is-filtered', isFiltered);
    trigger.classList.toggle('wbo-theme-dark', themeCls === 'wbo-theme-dark');
    trigger.classList.toggle('wbo-theme-light', themeCls !== 'wbo-theme-dark');
    trigger.title = fullTitle;
    trigger.setAttribute('aria-label', fullTitle);
    const sig = `${isFiltered ? '1' : '0'}:${label}`;
    if (trigger.dataset.wboExtPaintSig !== sig || !trigger.querySelector('.wbo-ext-group-icon')) {
        trigger.dataset.wboExtPaintSig = sig;
        const iconSvg = isFiltered ? EXT_FILTER_FILLED_SVG : EXT_FILTER_OUTLINE_SVG;
        trigger.innerHTML = `${iconSvg}<span class="wbo-ext-group-text">${escHtml(label)}</span>${EXT_CHEVRON_SVG}`;
    }
}

export function closeExternalGroupPopover() {
    _closeExtPopover?.();
}

function openExternalGroupPopover(trigger, role, selectEl, { onEditorLayoutChanged, onVisibilityChanged } = {}) {
    if (!trigger?.isConnected || !_latestClassification || !_latestSettings) return;
    if (_closeExtPopover && trigger.getAttribute('aria-expanded') === 'true') {
        _closeExtPopover();
        return;
    }
    _closeExtPopover?.();
    closeAllOpenWorldDropdowns({ except: 'ext-group' });

    let { gid: activeGid, groups } = getActiveExternalLabel(role, _latestClassification, _latestSettings);
    const followHost = _latestSettings.outsideDropdownFollowHostTheme !== false;
    const popover = document.createElement('div');
    popover.className = `wbo-modal wbo-mp-popover wbo-ext-group-popover ${detectMobilePickerThemeClass()}`;
    if (!followHost) applyThemeClass(popover);
    else popover.setAttribute('data-wbo-palette', getOutsideDropdownPalette());
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', role === 'global' ? '选择全局世界书前置分组' : '选择编辑世界书前置分组');

    const follows = () => role === 'editor' && _latestSettings.editorHiddenGroupsFollowGlobal === true;
    const custom = g => g.kind === 'business' && g.id !== SPECIAL_GROUPS.UNGROUPED;
    const searchable = groups.filter(custom).length > 8;
    popover.innerHTML = `<div class="wbo-ext-group-top"${searchable ? '' : ' hidden'}>
        <input type="search" class="wbo-input wbo-ext-group-search" placeholder="搜分组..." aria-label="搜分组" autocomplete="off" spellcheck="false">
        </div><div class="wbo-mp-list wbo-ext-group-list" data-wbo-ext-list="${escHtml(role)}"></div>
        <div class="wbo-ext-group-footer">
        <button type="button" role="switch" class="wbo-btn wbo-ext-footer-btn wbo-ext-footer-char" data-ext-action="character"><span class="wbo-ext-footer-label">隐藏角色书</span><span class="wbo-mini-switch" aria-hidden="true"></span></button>
        <span class="wbo-ext-footer-actions">
        <button type="button" class="wbo-btn wbo-ext-footer-btn wbo-ext-footer-cancel" data-ext-action="cancel" hidden>取消</button>
        <button type="button" class="wbo-btn wbo-ext-footer-btn wbo-ext-footer-manage" data-ext-action="manage">管理显隐</button></span></div>`;
    const search = popover.querySelector('.wbo-ext-group-search');
    const character = popover.querySelector('[data-ext-action="character"]');
    const manage = popover.querySelector('[data-ext-action="manage"]');
    const cancel = popover.querySelector('[data-ext-action="cancel"]');
    let expanded = false, draft = null, composing = false;
    function render(listOnly = false) {
        const query = search.value.trim().toLowerCase();
        const hidden = groups.filter(g => custom(g) && g.excluded);
        const matches = g => !query || g.label.toLowerCase().includes(query);
        const swatchDot = g => g.color
            ? `<span class="wbo-ext-group-color-dot" style="--wbo-ext-swatch:${escHtml(g.color)}" aria-hidden="true"></span>`
            : '';
        const option = g => {
            const active = g.id === activeGid;
            const muted = g.excluded ? ' is-excluded' : '';
            const btn = `<button type="button" class="wbo-ext-group-opt${active ? ' is-active' : ''}${muted}" role="option" aria-selected="${active}" data-wbo-ext-gid="${escHtml(g.id)}"><span class="wbo-ext-group-opt-check" aria-hidden="true">${active ? EXT_CHECK_SVG : ''}</span>${swatchDot(g)}<span class="wbo-ext-group-opt-name">${escHtml(g.label)}</span><span class="wbo-ext-group-opt-count">${g.count}</span></button>`;
            if (custom(g) && !follows()) {
                return `<div class="wbo-ext-group-row">${btn}<button type="button" class="wbo-ext-quick-hide" data-ext-quick-hide="${escHtml(g.id)}" tabindex="-1" title="隐藏此分组" aria-label="隐藏分组 ${escHtml(g.label)}">${EXT_EYE_SVG}</button></div>`;
            }
            return btn;
        };
        const visibility = g => {
            const isHidden = draft.has(g.id);
            return `<button type="button" class="wbo-ext-group-opt wbo-ext-vis-opt${isHidden ? ' is-excluded' : ''}" role="switch" aria-checked="${!isHidden}" data-ext-visibility="${escHtml(g.id)}">${swatchDot(g)}<span class="wbo-ext-group-opt-name">${escHtml(g.label)}</span><span class="wbo-ext-vis-state"${isHidden ? '' : ' hidden'}>已隐藏</span><span class="wbo-mini-switch${isHidden ? '' : ' is-on'}" aria-hidden="true"></span></button>`;
        };
        const visible = groups.filter(g => matches(g) && (!g.excluded || g.kind === 'character'));
        const system = visible.filter(g => g.kind !== 'business').map(option).join('');
        const business = visible.filter(g => g.kind === 'business').map(option).join('');
        const folded = hidden.length ? `<button type="button" class="wbo-ext-group-opt wbo-ext-group-fold" aria-expanded="${expanded}" data-ext-action="fold"><span class="wbo-ext-group-opt-name">已隐藏 ${hidden.length} 个分组</span><span class="wbo-ext-fold-chev" aria-hidden="true">${expanded ? '⌃' : '⌄'}</span></button>` : '';
        listEl.innerHTML = draft ? groups.filter(g => custom(g) && matches(g)).map(visibility).join('')
            : `<div role="listbox" aria-label="选择分组">${system}${system && business ? '<hr class="wbo-ext-group-divider" role="presentation"><div class="wbo-ext-group-section-title" aria-hidden="true">自定义分组</div>' : ''}${business}</div>${folded}${expanded ? hidden.filter(matches).map(g => `<div class="wbo-ext-group-opt is-excluded">${swatchDot(g)}<span class="wbo-ext-group-opt-name">${escHtml(g.label)}</span><span class="wbo-ext-group-opt-count">${g.count}</span></div>`).join('') : ''}`;
        if (listOnly) return;
        character.disabled = follows() || Boolean(draft);
        const excluded = groups.find(g => g.kind === 'character').excluded;
        character.setAttribute('aria-checked', String(excluded));
        character.classList.toggle('is-active', excluded);
        const charLabel = character.querySelector('.wbo-ext-footer-label');
        if (charLabel) charLabel.textContent = follows() ? '隐藏角色书（跟随全局）' : '隐藏角色书';
        character.querySelector('.wbo-mini-switch')?.classList.toggle('is-on', excluded);
        manage.disabled = follows();
        manage.innerHTML = draft ? '完成' : '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="M1 8Q8 -2 15 8Q8 18 1 8Z"/><circle cx="8" cy="8" r="2.5"/></svg>管理显隐';
        cancel.hidden = !draft;
    }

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
    render();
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
        const key = groupKey(role);
        _latestSettings[key] = nextGid;
        const char = SPECIAL_GROUPS.CHARACTER;
        if ((nextGid === char || activeGid === char) && getEffectiveHiddenGroupIds(_latestSettings, role).includes(char)) {
            onVisibilityChanged?.(_latestClassification, _latestSettings);
        }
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

    const commitHidden = next => {
        if (follows()) return;
        const settings = _latestSettings;
        const previous = new Set(getEffectiveHiddenGroupIds(settings, role));
        if (previous.size === next.size && [...next].every(id => previous.has(id))) return;
        settings[role === 'global' ? 'globalHiddenGroupIds' : 'editorHiddenGroupIds'] = [...next];
        const scopes = role === 'global' && settings.editorHiddenGroupsFollowGlobal ? ['global', 'editor'] : [role];
        for (const scope of scopes) {
            const key = groupKey(scope);
            const id = scope === role ? activeGid : settings[key];
            if (next.has(id) && !previous.has(id)) settings[key] = SPECIAL_GROUPS.ALL;
        }
        invalidateMatcherContextMicro();
        onVisibilityChanged?.(_latestClassification, settings);
        ({ gid: activeGid, groups } = getActiveExternalLabel(role, _latestClassification, settings));
        for (const [sel, btn] of _mountedTriggers.entries()) {
            const btnRole = btn.dataset.wboExtRole === 'global' ? 'global' : 'editor';
            if (scopes.includes(btnRole) && sel.isConnected && btn.isConnected) {
                paintExternalTrigger(btn, btnRole, _latestClassification, settings);
            }
        }
        saveSettings();
    };
    const options = { signal: lifecycle.signal };
    search.addEventListener('compositionstart', () => { composing = true; }, options);
    search.addEventListener('compositionend', () => { composing = false; render(true); }, options);
    search.addEventListener('input', ev => { if (!composing && !ev.isComposing) render(true); }, options);
    // WHY: WKWebView may omit click. Route all controls through one native/fallback dispatcher.
    const listDragged = createListScrollGuard(listEl, lifecycle.signal);
    bindControlTaps(document, null, popover, function activate(button, action) {
        if (closed || button.disabled) return;
        if (action === 'extGroup') return applyGroupSelection(button.dataset.wboExtGid);
        const command = button.dataset.extAction;
        const gid = button.dataset.extVisibility;
        const quickHideId = button.dataset.extQuickHide;
        const toggle = (ids, id) => ids.has(id) ? ids.delete(id) : ids.add(id);
        if (command === 'fold') expanded = !expanded;
        else if (command === 'cancel') draft = null;
        else if (follows()) return;
        else if (action === 'extQuickHide' && quickHideId && !draft) {
            const next = new Set(getEffectiveHiddenGroupIds(_latestSettings, role));
            next.add(quickHideId);
            commitHidden(next);
        } else if (action === 'extVis' && gid && draft) {
            toggle(draft, gid);
            const isHidden = draft.has(gid);
            button.setAttribute('aria-checked', String(!isHidden));
            button.classList.toggle('is-excluded', isHidden);
            const stateEl = button.querySelector('.wbo-ext-vis-state');
            if (stateEl) stateEl.hidden = !isHidden;
            button.querySelector('.wbo-mini-switch')?.classList.toggle('is-on', !isHidden);
            return;
        } else if (command === 'manage') {
            if (draft) { commitHidden(draft); draft = null; }
            else draft = new Set(getEffectiveHiddenGroupIds(_latestSettings, role));
        } else if (command === 'character' && !draft) {
            const next = new Set(getEffectiveHiddenGroupIds(_latestSettings, role));
            toggle(next, SPECIAL_GROUPS.CHARACTER);
            commitHidden(next);
        } else return;
        render();
    }, lifecycle.signal, {
        targets: [
            ['extGroup', '[data-wbo-ext-gid]', 'wboExtGid'],
            ['extAction', '[data-ext-action]', 'extAction'],
            ['extVis', '[data-ext-visibility]', 'extVisibility'],
            ['extQuickHide', '[data-ext-quick-hide]', 'extQuickHide'],
        ],
        scrollBox: listEl,
        dragged: (id, button) => listEl.contains(button) && listDragged(id),
    });
    popover.addEventListener('click', ev => ev.stopPropagation(), options);
    document.addEventListener('pointerdown', (ev) => {
        const t = ev.target instanceof Element ? ev.target : null;
        if (!t || (!popover.contains(t) && !trigger.contains(t))) close();
    }, { capture: true, signal: lifecycle.signal });
    document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && !composing && !ev.isComposing) { ev.stopPropagation(); close(); }
    }, { capture: true, signal: lifecycle.signal });
    globalThis.addEventListener?.('resize', () => {
        if (document.activeElement !== search && !composing && !globalThis.visualViewport) close();
    }, options);
    globalThis.addEventListener?.('orientationchange', close, { signal: lifecycle.signal });
    hostDialog?.addEventListener('close', close, { once: true, signal: lifecycle.signal });
    if (wiDrawer && typeof MutationObserver === 'function') {
        drawerObs = new MutationObserver(() => {
            if (!popover.isConnected || wiDrawer.classList.contains('closedDrawer') || !trigger.isConnected) close();
        });
        drawerObs.observe(wiDrawer, { attributes: true, attributeFilter: ['class', 'style'] });
    }
}

let editorActions;
export function bindExternalEditorActions(actions) {
    editorActions = actions;
}

function clearPlacement(selectEl, trigger) {
    selectEl.classList.remove('wbo-ext-paired-select');
    const row = trigger.parentElement;
    if (row && ![...row.children].some(el => el !== trigger && el.classList.contains('wbo-ext-group-trigger'))) {
        row.classList.remove('wbo-ext-group-host', 'wbo-ext-global-host', 'wbo-ext-editor-host', 'wbo-ext-title-host');
        row.closest('#WIMultiSelector')?.classList.remove('wbo-has-ext-group');
    }
}

function unmountSingleTrigger(selectEl, trigger) {
    if (trigger.getAttribute('aria-expanded') === 'true') closeExternalGroupPopover();
    if (trigger.dataset.wboExtRole === 'editor') editorActions?.release(trigger);
    const handlers = triggerClicks.get(trigger);
    if (handlers) {
        trigger.removeEventListener('click', handlers.open);
        if (handlers.keydown) trigger.removeEventListener('keydown', handlers.keydown);
    }
    triggerClicks.delete(trigger);
    clearPlacement(selectEl, trigger);
    trigger.remove();
}

function placeTrigger(selectEl, trigger, role) {
    const row = selectEl.parentElement;
    const editor = role === 'editor';
    const primary = !editor && selectEl.id === 'world_info'
        && selectEl === (document.getElementById('world_info') || getPrimaryGlobalSelectEl());
    const multi = primary && selectEl.closest('#WIMultiSelector');
    const title = multi && multi.querySelector(':scope > .range-block-title:not(label)');
    const label = multi && !title && (multi.querySelector('label[for="world_info"]') || selectEl.closest('label'));
    const anchor = editor && (document.getElementById('world_import_button') || document.getElementById('wbo-hdr-show-char'));
    const host = editor ? anchor?.parentElement || selectEl.closest('.flex-container') || row
        : title || label?.parentElement || row;
    if (host.closest('label')) return;
    const before = editor ? anchor || null : title ? null : label ? label.nextSibling : selectEl;
    if (trigger.parentElement !== host || (before !== trigger && trigger.nextSibling !== before)) {
        clearPlacement(selectEl, trigger);
        host.insertBefore(trigger, before);
    }
    if (primary) trigger.id = 'wbo-ext-global-group-trigger';
    else if (!editor) trigger.removeAttribute('id');
    if (title || label) {
        trigger.classList.add('is-capsule');
        host.classList.add('wbo-ext-title-host');
        multi.classList.remove('wbo-has-ext-group');
        row.classList.remove('wbo-ext-group-host', 'wbo-ext-global-host');
        selectEl.classList.remove('wbo-ext-paired-select');
    } else {
        trigger.classList.remove('is-capsule');
        host.classList.remove('wbo-ext-title-host');
        host.classList.add('wbo-ext-group-host', editor ? 'wbo-ext-editor-host' : 'wbo-ext-global-host');
        selectEl.classList.add('wbo-ext-paired-select');
        if (multi) multi.classList.add('wbo-has-ext-group');
    }
    if (editor && trigger.isConnected) editorActions?.mount(trigger);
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
    if (hadEditor) {
        if (onEditorLayoutChanged) editorActions?.restore();
        onEditorLayoutChanged?.();
    }
}

function mountOrUpdateTrigger(selectEl, role, classification, settings, callbacks) {
    if (!(selectEl instanceof HTMLSelectElement) || !selectEl.parentElement) return null;
    let trigger = _mountedTriggers.get(selectEl);
    if (!trigger || !trigger.isConnected) {
        if (trigger) unmountSingleTrigger(selectEl, trigger);
        const isEditor = role === 'editor';
        if (isEditor) {
            trigger = document.createElement('div');
            trigger.id = 'wbo-ext-editor-group-trigger';
            trigger.setAttribute('role', 'button');
            trigger.tabIndex = 0;
            trigger.className = 'menu_button wbo-native-toolbar-btn wbo-ext-group-trigger is-editor';
        } else {
            trigger = document.createElement('button');
            trigger.type = 'button';
            trigger.className = 'menu_button menu_button_icon wbo-ext-group-trigger is-global';
        }
        trigger.dataset.wboExtRole = role;
        trigger.setAttribute('aria-haspopup', 'dialog');
        trigger.setAttribute('aria-expanded', 'false');
        const open = (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            openExternalGroupPopover(trigger, role, selectEl, callbacks);
        };
        const keydown = isEditor ? (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') open(ev);
        } : null;
        triggerClicks.set(trigger, { open, keydown });
        trigger.addEventListener('click', open);
        if (keydown) trigger.addEventListener('keydown', keydown);
        _mountedTriggers.set(selectEl, trigger);
    }
    placeTrigger(selectEl, trigger, role);
    paintExternalTrigger(trigger, role, classification, settings);
    return trigger;
}

export function syncExternalGroupFilters(
    classification = _latestClassification,
    settings = _latestSettings,
    { onEditorLayoutChanged, onVisibilityChanged } = {},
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
        mountOrUpdateTrigger(globalSel, 'global', classification, settings, { onEditorLayoutChanged, onVisibilityChanged });
    }
    if (editorSelect instanceof HTMLSelectElement) {
        mountOrUpdateTrigger(editorSelect, 'editor', classification, settings, { onEditorLayoutChanged, onVisibilityChanged });
        onEditorLayoutChanged?.();
    }
    return true;
}
