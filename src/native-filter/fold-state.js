/** Per-view collapse memory shared by rendering, gestures and height measurement. */
import { _latestSettings } from './runtime-state.js';
import { saveSettings } from '../host.js';
import { SPECIAL_GROUPS } from '../core.js';

/** Group id for the editor dropdown's mounted-globals block (shown once 3+ globals are mounted). */
const EDITOR_GLOBALS_GROUP_ID = '__globals__';

/**
 * Fold state for every dropdown group / the synthetic 全局世界书 and ★ 已收藏 blocks.
 *
 * Two stores, one semantics per view (v2.35.233):
 * - `settings.dropdownCollapsed`        → 「全部」/ mixed view
 * - `settings.dropdownCollapsedSingle`  → single-group pill view (including globals/pinned)
 *
 * The single store is independent: expanding a group in one view must never expand it in the
 * other. A missing key means expanded. Legacy data (single store absent/empty) is read from the
 * all-view store once, read-only; we never copy values back and forth.
 */

/** Which saved map this view reads. The legacy fallback is read-only and only while single is empty. */
function dropdownCollapsedMap(isolated = false) {
    const settings = _latestSettings;
    if (!settings) return {};
    const single = settings.dropdownCollapsedSingle;
    const singleHasKeys = Boolean(single && typeof single === 'object' && Object.keys(single).length > 0);
    if (isolated) {
        if (singleHasKeys) return single;
        return settings.dropdownCollapsed || {};
    }
    return settings.dropdownCollapsed || {};
}

/** @returns {boolean | undefined} undefined = no saved key (caller may apply a default policy). */
function readDropdownGroupFold(gid, { isolated = false } = {}) {
    const map = dropdownCollapsedMap(isolated);
    return Object.prototype.hasOwnProperty.call(map, gid) ? Boolean(map[gid]) : undefined;
}

/**
 * @param {string} gid
 * @param {{ isolated?: boolean }} [opts]
 * @returns {boolean}
 */
function isDropdownGroupCollapsed(gid, { isolated = false } = {}) {
    return Boolean(readDropdownGroupFold(gid, { isolated }));
}

/**
 * Flip the saved fold state in the store owned by this view.
 * @param {string} gid
 * @param {{ isolated?: boolean }} [opts]
 * @returns {boolean} the new collapsed state
 */
function toggleDropdownGroupCollapsed(gid, { isolated = false, user = true } = {}) {
    const next = !isDropdownGroupCollapsed(gid, { isolated });
    return setDropdownGroupCollapsed(gid, next, { isolated, user });
}

/** W5-③：只有"用户真的点过标题"的键才进 foldKeys。 */
const _foldUserKeys = { all: new Set(), single: new Set() };

/** Write an explicit value; used when the rendered default is collapsed without a saved key. */
function setDropdownGroupCollapsed(gid, next, { isolated = false, user = false, activePill = '' } = {}) {
    if (!_latestSettings) return false;
    const key = isolated ? 'dropdownCollapsedSingle' : 'dropdownCollapsed';
    if (!_latestSettings[key] || typeof _latestSettings[key] !== 'object') {
        _latestSettings[key] = {};
    }
    const value = Boolean(next);
    _latestSettings[key][gid] = value;
    if (user) _foldUserKeys[isolated ? 'single' : 'all'].add(gid);
    saveSettings();
    return value;
}

/** Manual-fold provenance is per view; it never replaces the saved fold store. */
function manualFoldSet(isolated = false) {
    return isolated ? _dropdownMemory.manualFoldSingle : _dropdownMemory.manualFoldAll;
}

/** Top-of-list order in the ordinary picker: current chat book, active globals, then the edited hidden book. */
function bareTopTier(meta) {
    if (meta?.isCurrentChatCharBook) return 0;
    if (meta?.isActiveGlobal) return 1;
    return 2;
}

/**
 * Persistent in-session memory for `#world_editor_select` dropdown (both native Select2
 * and custom dropdown popovers) so reopening restores the exact group tab, horizontal
 * pill scroll offset, and per-group vertical option scroll position instead of jumping!
 */
const _dropdownMemory = {
    activePillGroupId: SPECIAL_GROUPS.ALL,
    /** The global dropdown keeps its own choice (module-level, survives container rebuilds). */
    globalPillGroupId: null,
    globalPillMemorySet: false,
    /** Editor selector (mobile picker + desktop Select2/enhanced): independent pill row memory. */
    pillBarScrollLeft: 0,
    /** Global selector (native global dropdown + mobile global pop): never shared with editor. */
    globalPillBarScrollLeft: 0,
    /** Per-clone global dropdown bar scroll positions (v2.35.233); keyed by instance id. */
    globalPillBarScrollByInstance: {},
    /**
     * Groups the user folded by hand in this session, **per view** (v2.35.233). Provenance only:
     * the saved store still decides the fold. It tells the "enter a pill" rule to respect a manual
     * fold in that view instead of force-expanding it again.
     * @type {Set<string>}
     */
    manualFoldAll: new Set(),
    /** @type {Set<string>} */
    manualFoldSingle: new Set(),
    pillsExpanded: false,
    /** @type {Record<string, number>} */
    scrollTopByGroup: {},
    editorAnchor: null,
};

function mobileGlobalsFoldKey(activePillId) {
    return activePillId
        && activePillId !== SPECIAL_GROUPS.ALL
        && activePillId !== EDITOR_GLOBALS_GROUP_ID
        ? globalsFoldKeyForView(activePillId)
        : EDITOR_GLOBALS_GROUP_ID;
}

function globalsFoldKeyForView(view) {
    return `${EDITOR_GLOBALS_GROUP_ID}@${view}`;
}

export {
    EDITOR_GLOBALS_GROUP_ID,
    _dropdownMemory,
    _foldUserKeys,
    bareTopTier,
    globalsFoldKeyForView,
    isDropdownGroupCollapsed,
    manualFoldSet,
    mobileGlobalsFoldKey,
    readDropdownGroupFold,
    setDropdownGroupCollapsed,
    toggleDropdownGroupCollapsed,
};
