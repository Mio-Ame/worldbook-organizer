import { editorLeading, orderDesktopLeading, markDesktopEditing } from './editor-leading.js';
import { beginPickerGesture } from './diagnostics.js';
/**
 * Desktop ordinary Select2 editor worldbook dropdown enhancer
 * (group pill bar, fold controls, scroll anchor restoration, and surface sync).
 *
 * Extracted from src/native-filter.js with behavior preserved.
 */
import { GLOBALS_LABEL, bookGroupLabel } from '../worldbook-labels.js';
import {
    SPECIAL_GROUPS,
    allGroupsExpandLimit,
} from '../core.js';
import {
    getCharLoreEntries,
    getCurrentCharacterAvatar,
    getHostContext,
    getPowerUserSettings,
    saveSettings,
} from '../host.js';
import { pushDiagAction, pushDiagTrace } from './diagnostics.js';
import {
    ensureDropdownSurface,
    readDropdownBackground,
    resolveDropdownNode,
} from './bar-mount.js';
import { captureSelect2Fold } from './fold-control.js';
import { decorateEditorGroupHeads, syncDesktopEditorSectionDividers } from './editor-group-heads.js';
import { installGlobalScrollOcclusion } from './scroll-occlusion.js';
import {
    EDITOR_GLOBALS_GROUP_ID,
    _dropdownMemory,
    isDropdownGroupCollapsed,
    manualFoldSet,
    setDropdownGroupCollapsed,
    toggleDropdownGroupCollapsed,
} from './fold-state.js';
import {
    SEARCH_MATCHES_GROUP_ID,
    _diag,
    _latestClassification,
    _latestSettings,
    _observersActive,
    _openDropdownCleanup,
    _openDropdownResultsObserver,
    _releaseNativeSearchLock,
    bindDrawerSafeBubbleGuard,
    bindSelect2PinHandlers,
    cleanupStaleEnhancedArtifacts,
    ensureSelect2RowsHavePinBtn,
    findMetaByAnyName,
    hashDiagLabel,
    matchKnownWorldName,
    editingWorldForRender,
    mountedGlobalsForRender,
    renderSelect2OptionResult,
    nextDropdownHostSeq,
    setOpenDropdownCleanup,
    setOpenDropdownResultsObserver,
    setReleaseNativeSearchLock,
    updateDropdownInstance,
} from './runtime-state.js';
import { applyDesktopResultsFit } from './picker-height.js';
import {
    cancelScheduledOpenSnapshot,
    collectRowGeometry,
    createDropdownFilterBar,
    desktopGeometrySafe,
    ensureDropdownBar,
    ensureDropdownInstanceId,
    findScrollableListEl,
    isDiagnosticSnapshotEnabled,
    rememberEditorListAnchor,
    restoreEditorListPosition,
    scheduleOpenSnapshot,
    storeDropdownBarCheck,
} from './dropdown-bar.js';
import {
    createHostWorldbookSurfaceReference,
    getOutsideDropdownPalette,
    syncWorldbookPickerFont,
} from './enhanced-theme.js';
import { createEditorRowBatches } from './editor-row-batches.js';
import {
    getLastEditorMatcherScope,
    isExternalDropdownGroupMode,
    resolveExternalGroupId,
} from './external-group-filter.js';
import {
    applyDrilldownHostClasses,
    clearDrilldownHostClasses,
    createDrilldownController,
    isDrilldownDropdownGroupMode,
    matchesDrilldownGroup,
    renderDrilldownBackbar,
    renderDrilldownDirectory,
} from './drilldown-controller.js';

export function cleanupOpenEditorDropdown() {
    if (_openDropdownResultsObserver) {
        _openDropdownResultsObserver.disconnect();
        setOpenDropdownResultsObserver(null);
    }
    if (_openDropdownCleanup) {
        try { _openDropdownCleanup(); } catch { /* ignore */ }
        setOpenDropdownCleanup(null);
    }
    document.querySelectorAll('.wbo-dd-filter-bar, .wbo-ext-sticky-slot').forEach((el) => el.remove());
}

/**
 * Enhance the currently open `#world_editor_select` Select2 dropdown with:
 * 1. Clickable collapsible/expandable group headers (with instant chevron toggle,
 *    auto-expanding whenever the user types a search query).
 * 2. A sleek 1-line in-dropdown group filter pill strip (when 2+ groups exist)
 *    so users can switch or isolate groups right inside the dropdown without
 *    ever leaving it!
 */
function parseCssColorAlpha(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw || raw === 'transparent') return 0;
    const srgb = raw.match(/^color\(\s*srgb\s+[\d.]+\s+[\d.]+\s+[\d.]+(?:\s*\/\s*([\d.]+))?\s*\)$/);
    if (srgb) return srgb[1] === undefined ? 1 : Number(srgb[1]);
    if (/^rgba?\(/.test(raw)) {
        const parts = raw.match(/[\d.]+/g)?.map(Number) || [];
        return parts.length >= 4 ? parts[3] : parts.length >= 3 ? 1 : 0;
    }
    return 1;
}

function parseCssColorChannels(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw || raw === 'transparent') return [0, 0, 0, 0];
    const srgb = raw.match(/^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/);
    if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, srgb[4] === undefined ? 1 : Number(srgb[4])];
    if (/^rgba?\(/.test(raw)) {
        const parts = raw.match(/[\d.]+/g)?.map(Number) || [];
        if (parts.length >= 3) return [parts[0], parts[1], parts[2], parts.length >= 4 ? parts[3] : 1];
    }
    const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)?.[1];
    if (hex) {
        const bytes = hex.length <= 4 ? [...hex].map((char) => char.repeat(2)) : hex.match(/../g);
        return [...bytes.slice(0, 3).map((byte) => parseInt(byte, 16)), bytes[3] ? parseInt(bytes[3], 16) / 255 : 1];
    }
    return [0, 0, 0, 0];
}

function cssLuminance(channels) {
    const weights = [0.2126, 0.7152, 0.0722];
    return weights.reduce((sum, weight, index) => {
        const v = (channels[index] || 0) / 255;
        return sum + weight * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    }, 0);
}

let _materialCacheEpoch = 0;
let _shellMaterialCache = new WeakMap();
let _glassBackdropCache = new WeakMap();
let _lightFrostedCache = new WeakMap();

function clearEditorMaterialCaches() {
    _materialCacheEpoch += 1;
    _shellMaterialCache = new WeakMap();
    _glassBackdropCache = new WeakMap();
    _lightFrostedCache = new WeakMap();
}

function getViewportWidthBand() {
    const w = Number(globalThis.innerWidth) || 0;
    if (w <= 680) return 'phone';
    if (w <= 1024) return 'tablet';
    return 'desktop';
}

function buildRootThemeSig() {
    const doc = globalThis.document;
    const htmlEl = doc?.documentElement;
    const bodyEl = doc?.body;
    const themeName = String(getPowerUserSettings()?.theme || '');
    const palette = String(getOutsideDropdownPalette() || '');
    const sheets = doc?.styleSheets?.length ?? 0;
    const htmlSig = htmlEl ? `${htmlEl.className || ''}|${htmlEl.getAttribute?.('data-theme') || ''}|${htmlEl.getAttribute?.('style') || ''}` : '';
    const bodySig = bodyEl ? `${bodyEl.className || ''}|${bodyEl.getAttribute?.('data-theme') || ''}|${bodyEl.getAttribute?.('style') || ''}` : '';
    return `${_materialCacheEpoch}|${themeName}|${palette}|${getViewportWidthBand()}|${sheets}|${htmlSig}|${bodySig}`;
}

function buildElementMaterialSig(el) {
    if (!el || typeof el !== 'object') return '';
    const cls = String(el.className || '')
        .replace(/\bselect2-dropdown--(?:above|below)\b/g, '')
        .trim();
    const dt = el.getAttribute?.('data-theme') || '';
    const st = el.style;
    const inline = st ? `${st.backgroundColor || ''}|${st.backgroundImage || ''}|${st.backdropFilter || ''}|${st.webkitBackdropFilter || ''}` : '';
    return `${el.id || ''}|${cls}|${dt}|${inline}`;
}

function buildAncestorClassSig(startEl) {
    const parts = [];
    let node = startEl;
    for (let depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
        parts.push(buildElementMaterialSig(node));
    }
    return parts.join('^');
}

function readEditorNativeShellMaterial(dropdownEl) {
    if (!dropdownEl) {
        return { hasBackdrop: false, hasImage: false, opaque: false, bgColor: [0, 0, 0, 0], isDarkFallback: true };
    }
    const key = `${buildRootThemeSig()}::${buildElementMaterialSig(dropdownEl)}`;
    const cached = _shellMaterialCache.get(dropdownEl);
    if (cached && cached.key === key) return cached.value;
    const previousRole = dropdownEl.getAttribute('data-wbo-instance-role');
    if (previousRole !== null) dropdownEl.removeAttribute('data-wbo-instance-role');
    let value;
    try {
        const style = getComputedStyle(dropdownEl);
        const backdrop = String(style.backdropFilter || style.webkitBackdropFilter || 'none').trim();
        const image = String(style.backgroundImage || 'none').trim();
        const bgColor = parseCssColorChannels(style.backgroundColor);
        const isDarkFallback = bgColor[3] === 0 || cssLuminance(bgColor) < 0.2;
        value = {
            hasBackdrop: Boolean(backdrop && backdrop !== 'none'),
            hasImage: Boolean(image && image !== 'none'),
            opaque: bgColor[3] >= 0.999,
            bgColor,
            isDarkFallback,
        };
    } finally {
        if (previousRole !== null) dropdownEl.setAttribute('data-wbo-instance-role', previousRole);
    }
    _shellMaterialCache.set(dropdownEl, { key, value });
    return value;
}

function hasHostGlassBackdrop(startEl) {
    if (!startEl) return false;
    const key = `${buildRootThemeSig()}::${buildAncestorClassSig(startEl)}`;
    const cached = _glassBackdropCache.get(startEl);
    if (cached && cached.key === key) return cached.value;
    let node = startEl;
    let value = false;
    for (let depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
        const style = getComputedStyle(node);
        const backdrop = String(style.backdropFilter || style.webkitBackdropFilter || 'none').trim();
        if (backdrop && backdrop !== 'none') {
            value = true;
            break;
        }
    }
    _glassBackdropCache.set(startEl, { key, value });
    return value;
}

function isLightFrostedHostContext(startEl) {
    if (!startEl) return false;
    const key = `${buildRootThemeSig()}::${buildAncestorClassSig(startEl)}`;
    const cached = _lightFrostedCache.get(startEl);
    if (cached && cached.key === key) return cached.value;
    let node = startEl;
    const rootStyle = globalThis.document?.documentElement ? getComputedStyle(document.documentElement) : null;
    const rootBodyColor = parseCssColorChannels(rootStyle?.getPropertyValue?.('--SmartThemeBodyColor') || '');
    let value = false;
    for (let depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
        const style = getComputedStyle(node);
        const backdrop = String(style.backdropFilter || style.webkitBackdropFilter || 'none').trim();
        const bg = parseCssColorChannels(style.backgroundColor);
        const fg = parseCssColorChannels(style.color);
        const localBodyVar = parseCssColorChannels(style.getPropertyValue?.('--SmartThemeBodyColor') || '');
        const ink = localBodyVar[3] > 0 ? localBodyVar : (fg[3] > 0 ? fg : rootBodyColor);
        if (backdrop && backdrop !== 'none' && bg[3] > 0 && cssLuminance(bg) > 0.45 && ink[3] > 0 && cssLuminance(ink) < 0.35) {
            value = true;
            break;
        }
    }
    _lightFrostedCache.set(startEl, { key, value });
    return value;
}

export {
    clearEditorMaterialCaches,
    hasHostGlassBackdrop,
    isLightFrostedHostContext,
    readEditorNativeShellMaterial,
};

export function enhanceOpenEditorDropdown() {
    pushDiagAction('open-editor-dropdown');
    _diag.lastRenderPath = 'select2-editor';
    // Re-check on every open: a script disabled mid-session must not keep overriding our styles.
    cleanupStaleEnhancedArtifacts();
    cleanupOpenEditorDropdown();
    const $ = globalThis.jQuery;
    const selectEl = document.getElementById('world_editor_select');
    if (!$ || !selectEl || !_latestSettings) return;

    const inst = $(selectEl).data('select2');
    const dropdownEl = resolveDropdownNode(inst?.$dropdown?.[0]);
    if (!(dropdownEl instanceof HTMLElement)) return;
    const resultsList = dropdownEl.querySelector('.select2-results__options');
    if (!(resultsList instanceof HTMLElement)) return;
    // Sample host dropdown shell material BEFORE tagging data-wbo-instance-role so we do not
    // force a redundant attribute toggle + full-subtree style recalc on every open.
    const ownEditorShell = readEditorNativeShellMaterial(dropdownEl);
    dropdownEl.dataset.wboInstanceRole = 'editor';
    ensureDropdownInstanceId(dropdownEl);
    bindDrawerSafeBubbleGuard(dropdownEl);
    const surfaceContext = selectEl.closest?.('.drawer-content')
        || selectEl.closest?.('#WorldInfo, .drawer, dialog, [role="dialog"]')
        || document.getElementById('WorldInfo');
    const shouldUseHostReference = getOutsideDropdownPalette() === 'host'
        && !ownEditorShell.hasBackdrop && !ownEditorShell.hasImage
        && ((!ownEditorShell.opaque && hasHostGlassBackdrop(surfaceContext))
            || (ownEditorShell.isDarkFallback && isLightFrostedHostContext(surfaceContext)));
    const releaseSurface = ensureDropdownSurface(dropdownEl, resultsList, (sample) => {
        syncWorldbookPickerFont(dropdownEl, selectEl);
        if (sample?.cacheHit && !isDiagnosticSnapshotEnabled()) return;
        updateDropdownInstance('editor', { background: readDropdownBackground(dropdownEl, resultsList, getPowerUserSettings()?.theme) });
    }, {
        fontSource: selectEl,
        reference: shouldUseHostReference
            ? () => createHostWorldbookSurfaceReference(surfaceContext, { excludeRoot: dropdownEl, targetKind: 'select2' })
            : null,
    });
    dropdownEl._wboRefreshSurface = releaseSurface.refresh;
    const scrollOcclusion = installGlobalScrollOcclusion(resultsList, {
        titleSelector: '.select2-results__group.wbo-dd-group-head, .wbo-global-group-heading',
        rowSelector: 'li.select2-results__option:not(.select2-results__option--group, .select2-results__message)',
        externalStickySlot: true,
        onUpdate: (titleOcclusion) => updateDropdownInstance('editor', { titleOcclusion }),
    });
    resultsList._wboHostSeq = nextDropdownHostSeq();
    resultsList._wboOpenPxHistory = [];
    resultsList._wboRowHCache = 0;
    _diag.dropdownLimit = _diag.dropdownLimit || { mobile: false, raw: _latestSettings?.allGroupsExpandLimit ?? '(默认)', resolved: allGroupsExpandLimit(_latestSettings, { mobile: false, tablet: false }), N: allGroupsExpandLimit(_latestSettings, { mobile: false, tablet: false }), sections: 0, expanded: 0, collapsed: 0, target: 0, actual: 0, rowsVisible: 0, blankRows: 0, listH: 0, scrollH: 0, cap: _diag.dropdownLimitCap || { mobile: false, px: 0, pxEffective: 0, rowsVisible: 0, blankRows: 0 }, heightTrail: Array.isArray(_diag.heightTrail) ? _diag.heightTrail.slice(-6) : [], at: Date.now() };

    const getDropdownOptionWorldName = (li) => {
        if (li._wboWorldName) return li._wboWorldName;
        const deferred = li.firstElementChild?.dataset.wboDeferredWorld;
        if (deferred) return deferred;
        const s2Item = li.querySelector('.wbo-s2-item');
        const fromAttr = s2Item?.getAttribute('data-wbo-world') || li.querySelector('.wbo-s2-pin-btn')?.getAttribute('data-pin-world');
        if (fromAttr) {
            li._wboWorldName = fromAttr;
            return fromAttr;
        }
        // Host-rendered rows: Select2 keeps the source option/data on the row itself.
        const $jq = globalThis.jQuery;
        const data = $jq ? $jq(li).data?.('data') : null;
        const option = data?.element instanceof HTMLOptionElement ? data.element : null;
        const fromOption = (option?.dataset?.wboRealName || option?.textContent || '').trim();
        if (fromOption) return fromOption;
        const fromData = String(data?.text ?? '').trim();
        if (fromData) return fromData;
        const raw = (li.textContent || '').trim();
        return matchKnownWorldName(raw) || raw;
    };

    const optionByName = new Map();
    for (const opt of selectEl.options) {
        if (opt.value === '') continue;
        optionByName.set((opt.dataset.wboRealName || opt.textContent || '').trim(), opt);
    }
    const readEditorPins = () => {
        const pinned = new Set(_latestSettings.pinnedBooks || []);
        return pinned.size ? [...optionByName.keys()].filter(name => pinned.has(name)) : [];
    };
    const initialPinnedCount = readEditorPins().length;
    let showFavorites = initialPinnedCount > 0;

    // Build ordered group descriptors directly from the live `<optgroup>` elements
    const groups = Array.from(selectEl.querySelectorAll('optgroup[data-wbo-group]')).map((og) => {
        const id = og.getAttribute('data-wbo-group') || '';
        const fullLabel = og.label || '';
        const shortName = fullLabel.replace(/\s*\(\d+\)\s*$/, '').trim() || fullLabel;
        return { id, fullLabel, shortName, count: og.querySelectorAll('option').length };
    });

    // Three or more mounted globals get their own foldable block, right below the pinned row.
    const editorGlobalNames = [...mountedGlobalsForRender()].filter((name) => _latestClassification?.byName?.has(name));
    const editorGlobalNameSet = new Set(editorGlobalNames);
    // The Select2 path keeps its ≥3 rule on purpose: with fewer globals it never creates the pill,
    // so there is nothing whose selection could be forgotten.
    const hasEditorGlobalBlock = editorGlobalNames.length >= 3;
    if (hasEditorGlobalBlock) {
        const entry = {
            id: EDITOR_GLOBALS_GROUP_ID,
            fullLabel: GLOBALS_LABEL,
            shortName: GLOBALS_LABEL,
            count: editorGlobalNames.length,
        };
        const charIdx = groups.findIndex((group) => group.id === SPECIAL_GROUPS.CHARACTER);
        groups.splice(charIdx >= 0 ? charIdx : 0, 0, entry);
    }

    const groupByLabel = new Map(groups.map((g) => [g.fullLabel, g]));
    const validGroupIds = new Set(groups.map((g) => g.id));
    if (initialPinnedCount > 0 || _dropdownMemory.activePillGroupId === SPECIAL_GROUPS.PINNED) {
        validGroupIds.add(SPECIAL_GROUPS.PINNED);
    }
    if (!_latestSettings.dropdownCollapsed || typeof _latestSettings.dropdownCollapsed !== 'object') {
        _latestSettings.dropdownCollapsed = {};
    }

    // 246 M5: persist the editor pill by group existence in classification, never by whether
    // the current optgroup happens to contain it. A group can disappear from the current select
    // while it still exists in settings/classification.
    const externalGroupMode = isExternalDropdownGroupMode(_latestSettings);
    const drilldownMode = isDrilldownDropdownGroupMode(_latestSettings);
    const sectionIds = new Set([
        ...((_latestClassification?.orderedSections || []).map((section) => section.id)),
        ...((_latestClassification?.customGroups || []).map((group) => group.id)),
        SPECIAL_GROUPS.PINNED,
        SPECIAL_GROUPS.CHARACTER,
        EDITOR_GLOBALS_GROUP_ID,
    ]);
    const savedPill = typeof _latestSettings.editorPillGroupId === 'string'
        ? _latestSettings.editorPillGroupId
        : _dropdownMemory.activePillGroupId;
    const fromSettings = typeof _latestSettings.editorPillGroupId === 'string';
    let editorPillWhy = 'memory';
    let activePillGroupId;
    if (externalGroupMode) {
        activePillGroupId = resolveExternalGroupId('editor', _latestClassification, _latestSettings);
        editorPillWhy = 'external';
    } else if (savedPill === SPECIAL_GROUPS.ALL || !savedPill) {
        activePillGroupId = SPECIAL_GROUPS.ALL;
        editorPillWhy = 'all';
    } else if (sectionIds.has(savedPill)) {
        activePillGroupId = savedPill;
        editorPillWhy = fromSettings ? 'settings' : 'memory';
    } else {
        activePillGroupId = SPECIAL_GROUPS.ALL;
        editorPillWhy = 'group-missing';
    }
    if (!externalGroupMode) {
        if (_latestSettings.editorPillGroupId !== activePillGroupId) {
            _latestSettings.editorPillGroupId = activePillGroupId;
            try { saveSettings(); } catch { /* ignore */ }
        }
        _dropdownMemory.activePillGroupId = activePillGroupId;
    }
    if (activePillGroupId !== SPECIAL_GROUPS.ALL) {
        setDropdownGroupCollapsed(activePillGroupId, false, { isolated: true });
    }
    _diag.editorPill = {
        saved: savedPill || SPECIAL_GROUPS.ALL,
        fromSettings,
        chosen: activePillGroupId,
        why: editorPillWhy,
        optgroups: dropdownEl.querySelectorAll('optgroup').length,
        sections: _latestClassification?.orderedSections?.length || 0,
    };

    let isRestoringScroll = true;
    const searchInput = dropdownEl.querySelector('.select2-search__field');

    const isSearching = () =>
        searchInput instanceof HTMLInputElement && searchInput.value.trim().length > 0;
    const resultsWrap = resultsList.parentElement;
    let drilldownCtrl = null;
    let drilldownDirEl = null;
    let drilldownBackbarEl = null;
    const buildEditorDrilldownGroups = () => {
        const out = [];
        const pinnedCount = [...(_latestClassification?.byName?.values?.() || [])].filter((m) => m?.isPinned).length;
        const mountedCount = mountedGlobalsForRender().size;
        if (mountedCount >= 3) out.push({ id: EDITOR_GLOBALS_GROUP_ID, name: GLOBALS_LABEL, count: mountedCount });
        if (pinnedCount > 0) out.push({ id: SPECIAL_GROUPS.PINNED, name: '已收藏', count: pinnedCount });
        for (const sec of (_latestClassification?.orderedSections || [])) {
            const count = sec.books?.length || 0;
            if (!count) continue;
            out.push({ id: sec.id, name: sec.name || sec.id, count });
        }
        return out;
    };
    const syncEditorDrilldownUi = (searching) => {
        if (!drilldownMode || !drilldownCtrl || !(resultsWrap instanceof HTMLElement)) return;
        const dirGroups = buildEditorDrilldownGroups();
        const state = drilldownCtrl.syncGroups(dirGroups);
        applyDrilldownHostClasses(resultsWrap, state.view, searching);
        if (!searching && state.view === 'directory') {
            if (drilldownBackbarEl) drilldownBackbarEl.hidden = true;
            renderDrilldownDirectory(dirGroups, {
                container: drilldownDirEl,
                onSelectGroup: (gid) => {
                    drilldownCtrl.enterGroup(gid);
                    try { inst.trigger('query', { term: '' }); } catch { /* ignore */ }
                    decorateGroupItems();
                },
            });
            resultsList.replaceChildren();
            return;
        }
        if (state.view === 'group' && state.groupId) {
            const grp = drilldownCtrl.getGroup(state.groupId);
            if (drilldownBackbarEl) {
                drilldownBackbarEl.hidden = false;
                renderDrilldownBackbar({
                    bar: drilldownBackbarEl,
                    title: grp?.name || state.groupId,
                    count: grp?.count ?? null,
                    showSearchAll: Boolean(searching),
                    searchAllActive: Boolean(state.searchAll),
                    onBack: () => {
                        if (searchInput instanceof HTMLInputElement && searchInput.value) {
                            searchInput.value = '';
                        }
                        drilldownCtrl.backToDirectory();
                        resultsList.replaceChildren();
                        syncEditorDrilldownUi(false);
                    },
                    onSearchAll: () => {
                        drilldownCtrl.setSearchAll(true);
                        decorateGroupItems();
                    },
                });
            }
        } else if (drilldownBackbarEl) {
            drilldownBackbarEl.hidden = true;
        }
    };
    if (drilldownMode && resultsWrap instanceof HTMLElement) {
        drilldownCtrl = createDrilldownController({ scope: 'editor', groups: buildEditorDrilldownGroups() });
        drilldownBackbarEl = document.createElement('div');
        drilldownBackbarEl.className = 'wbo-dd-group-backbar';
        drilldownBackbarEl.hidden = true;
        drilldownDirEl = document.createElement('div');
        drilldownDirEl.className = 'wbo-dd-dir-list';
        resultsWrap.insertBefore(drilldownBackbarEl, resultsList);
        resultsWrap.insertBefore(drilldownDirEl, resultsList);
    }

    /**
     * Build a mirror block (globals / favorites): mirrors select the real option when pressed.
     * The real row of every book that a block lists is parked with `wbo-dd-dupe-hidden`, so a
     * book is never visible twice (U1: 分组块 + 裸行 + 已收藏三遍重复).
     * @param {string} gid
     * @param {string} label
     * @param {string[]} names
     * @param {{ emptyText?: string, note?: string }} opts
     */
    const buildEditorMirrorBlock = (gid, label, names, opts = {}) => {
        const { emptyText = '', note = '' } = opts;
        const existing = resultsList.querySelector(`li[data-wbo-dd-group="${gid}"]`);
        if (names.length === 0 && !emptyText) {
            if (existing) {
                existing.remove();
                return true;
            }
            return false;
        }
        const sig = JSON.stringify([names, note, emptyText]);
        if (existing
            && existing.getAttribute('data-wbo-mirror-sig') === sig
            && existing.querySelectorAll('li.wbo-dd-global-mirror').length === names.length) {
            return false;
        }
        existing?.remove();
        const mirrors = [];
        for (const name of names) {
            const source = rowByName.get(name);
            if (!source) continue;
            const clone = source.cloneNode(true);
            clone.classList.add('wbo-dd-global-mirror');
            if (gid === EDITOR_GLOBALS_GROUP_ID) clone.querySelector('[data-wbo-global-badge]')?.remove();
            clone.setAttribute('data-wbo-mirror-of', name);
            clone.classList.remove('wbo-dd-current-char', 'wbo-dd-pin-hidden', 'wbo-dd-dupe-hidden', 'wbo-dd-forced-hidden');
            // WHY: in external mode the visible mirror may be the only copy of the edited book.
            if (!externalGroupMode) clone.querySelectorAll('[data-wbo-editing-badge]').forEach(el => el.remove());
            mirrors.push(clone);
        }
        if (!mirrors.length && !emptyText) return false;
        const groupLi = document.createElement('li');
        groupLi.className = 'select2-results__option select2-results__option--group';
        groupLi.setAttribute('data-wbo-dd-group', gid);
        groupLi.setAttribute('data-wbo-mirror-sig', sig);
        groupLi.setAttribute('aria-label', label);
        const head = document.createElement('span');
        head.className = 'select2-results__group';
        head.textContent = `${label} (${mirrors.length})`;
        head.dataset.wboGroupCount = String(mirrors.length);
        if (note) {
            const noteEl = document.createElement('span');
            noteEl.className = 'wbo-dd-group-note';
            noteEl.textContent = note;
            head.appendChild(noteEl);
        }
        const nested = document.createElement('ul');
        nested.className = 'select2-results__options select2-results__options--nested';
        for (const mirror of mirrors) nested.appendChild(mirror);
        if (!mirrors.length) {
            const empty = document.createElement('li');
            empty.className = 'wbo-dd-empty';
            empty.textContent = emptyText;
            nested.append(empty);
        }
        groupLi.append(head, nested);
        resultsList.prepend(groupLi);
        return true;
    };

    const layoutEditorGlobalBlock = (pinnedNames) => {
        // While searching, hits are regrouped; mirror blocks would only duplicate them.
        if (searchInput instanceof HTMLInputElement && searchInput.value.trim()) {
            resultsList.querySelectorAll(`li[data-wbo-dd-group="${EDITOR_GLOBALS_GROUP_ID}"], li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"]`).forEach((el) => el.remove());
            return false;
        }
        let rebuilt = buildEditorMirrorBlock(EDITOR_GLOBALS_GROUP_ID, GLOBALS_LABEL, hasEditorGlobalBlock ? editorGlobalNames : []);
        // WHY: The favorites pill needs the same titled, counted, foldable block as the all view (R3/R7).
        if ([SPECIAL_GROUPS.ALL, SPECIAL_GROUPS.PINNED].includes(activePillGroupId) && showFavorites) {
            // A book that is both favorited and mounted belongs to the global area only, so it
            // never shows up twice. The note points to the books shown under globals.
            const favoriteNames = pinnedNames.filter((name) => !editorGlobalNameSet.has(name));
            const mountedPinnedCount = pinnedNames.length - favoriteNames.length;
            let note = '';
            if (mountedPinnedCount > 0) {
                note = hasEditorGlobalBlock
                    ? `${mountedPinnedCount} 本已全局，位于全局分组`
                    : `${mountedPinnedCount} 本已全局，显示在上方`;
            }
            const emptyText = !pinnedNames.length ? '暂无收藏世界书'
                : hasEditorGlobalBlock ? '暂无其他收藏世界书' : '';
            rebuilt = buildEditorMirrorBlock(SPECIAL_GROUPS.PINNED, '已收藏', favoriteNames, {
                emptyText,
                note,
            }) || rebuilt;
        } else {
            resultsList.querySelector(`li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"]`)?.remove();
        }
        // Same order as the global drawer: 全局世界书 first, 已收藏 right below it.
        if (orderEditorBlocks()) rebuilt = true;
        return rebuilt;
    };

    /**
     * Keep 全局世界书 above 已收藏 no matter which block was rebuilt last.
     * @returns {boolean} true when the DOM order had to change
     */
    const orderEditorBlocks = () => {
        const globalsBlock = resultsList.querySelector(`li[data-wbo-dd-group="${EDITOR_GLOBALS_GROUP_ID}"]`);
        const pinnedBlock = resultsList.querySelector(`li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"]`);
        if (!globalsBlock || !pinnedBlock) return false;
        const alreadyOrdered = Boolean(pinnedBlock.compareDocumentPosition(globalsBlock) & Node.DOCUMENT_POSITION_PRECEDING);
        if (alreadyOrdered) return false;
        globalsBlock.after(pinnedBlock);
        return true;
    };

    /**
     * Hide the real row of every book the "全局世界书" block already lists, so a mounted global
     * is visible exactly once (U1). Below the block threshold the globals stay as untitled top
     * rows instead — that is the "当前角色"-style display the user asked for.
     * @param {HTMLElement | null} currentRow
     */
    const syncEditorDupeRows = (currentRow, rows) => {
        const hideDuplicates = !isSearching() && hasEditorGlobalBlock;
        const currentName = currentRow && getDropdownOptionWorldName(currentRow);
        for (const row of rows) {
            const name = getDropdownOptionWorldName(row);
            const mirror = row.classList.contains('wbo-dd-global-mirror');
            row.classList.toggle('wbo-dd-dupe-hidden', hideDuplicates && editorGlobalNameSet.has(name)
                && (mirror ? name === currentName : row !== currentRow));
        }
    };

    /**
     * A favorited book also stays in its own group (v2.35.24); inside that group it now sits
     * on top so the favorite shortcut and the real list agree (user request 2026-11-28).
     * @param {boolean} searching
     */
    const hoistPinnedRowsInsideGroups = (searching, groupedRows) => {
        if (searching) return;
        resultsList.querySelectorAll(':scope > li.select2-results__option--group').forEach((groupLi) => {
            if (!(groupLi instanceof HTMLElement)) return;
            const gid = groupLi.getAttribute('data-wbo-dd-group');
            if (gid === EDITOR_GLOBALS_GROUP_ID || gid === SPECIAL_GROUPS.PINNED || gid === SEARCH_MATCHES_GROUP_ID) return;
            const nested = groupLi.querySelector(':scope > ul.select2-results__options--nested');
            if (!(nested instanceof HTMLElement)) return;
            const rows = groupedRows.get(nested) || [];
            if (rows.length < 2) return;
            const isPinnedRow = (row) => Boolean(_latestClassification?.byName?.get(getDropdownOptionWorldName(row))?.isPinned);
            const pinnedRows = rows.filter((row) => isPinnedRow(row));
            if (pinnedRows.length === 0) return;
            const ordered = [...pinnedRows, ...rows.filter((row) => !isPinnedRow(row))];
            // Only re-append when the order is actually wrong, so repeated decorate passes settle.
            if (ordered.every((row, index) => row === rows[index])) return;
            ordered.forEach((row) => nested.appendChild(row));
        });
    };

    /**
     * Use the same opening snapshot for bare badges, mirrors and favorite exclusions.
     */
    const syncGlobalBadges = (rows) => {
        const mounted = editorGlobalNameSet;
        rows.forEach((row) => {
            if (!(row instanceof HTMLElement)) return;
            const right = row.querySelector('.wbo-s2-right');
            if (!(right instanceof HTMLElement)) return;
            const badge = right.querySelector('[data-wbo-global-badge]');
            // WHY: The 3+ globals heading already identifies its mirrors. Bare and search rows still need status.
            const wanted = mounted.has(getDropdownOptionWorldName(row))
                && !row.closest('[data-wbo-dd-group="' + EDITOR_GLOBALS_GROUP_ID + '"]');
            if (wanted && !badge) {
                const el = document.createElement('span');
                el.className = 'wbo-s2-badge is-global';
                el.setAttribute('data-wbo-ui', '1');
                el.setAttribute('data-wbo-global-badge', '1');
                el.textContent = '已全局';
                // B1: anchor it immediately left of the star (or the row's last control).
                const pin = right.querySelector('.wbo-s2-pin-btn');
                if (pin) pin.before(el); else right.append(el);
            } else if (!wanted && badge) {
                badge.remove();
            }
        });
    };

    /**
     * Below the globals-block threshold the mounted globals are untitled top rows; they must sit
     * right under the current character row and above the favorites block (user request
     * 2026-11-28: 两本全局裸显示在「已收藏」上方).
     * @param {HTMLElement | null} currentRow
     */
    const hoistBareGlobalsAboveFavorites = (currentRow) => {
        if (isSearching() || hasEditorGlobalBlock) return;
        const pinnedBlock = resultsList.querySelector(`li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"]`);
        if (!pinnedBlock) return;
        const rows = [...resultsList.children]
            .filter((row) => row !== currentRow && !row.classList.contains('select2-results__option--group')
                && editorGlobalNameSet.has(getDropdownOptionWorldName(row)));
        for (const row of rows) {
            if (row.nextElementSibling === pinnedBlock) continue;
            resultsList.insertBefore(row, pinnedBlock);
        }
    };

    /**
     * Synchronize collapsible state, chevrons, pinned filter, and active pill filter onto every
     * `<li class="select2-results__option--group">` inside the open dropdown.
     */
    /**
     * Live character-name index: a book that sits in 角色世界书 must always read as its owner's
     * name, even when the classification had no binding for it (stale cache / include_in_char /
     * shallow characters). Built once per dropdown opening.
     * @type {Map<string, string> | null}
     */
    let charNameByBook = null;
    const getCharNameByBook = () => {
        if (charNameByBook) return charNameByBook;
        charNameByBook = new Map();
        const characters = Array.isArray(getHostContext?.()?.characters) ? getHostContext().characters : [];
        for (const ch of characters) {
            const name = String(ch?.name || ch?.data?.name || '').trim();
            const world = typeof ch?.data?.extensions?.world === 'string' ? ch.data.extensions.world.trim() : '';
            if (world && name) charNameByBook.set(world, name);
        }
        for (const entry of (getCharLoreEntries?.() || [])) {
            const key = String(entry?.name || '').trim();
            if (!key) continue;
            const stem = key.replace(/\.[a-z0-9]+$/i, '');
            const owner = characters.find((ch) => {
                const avatar = String(ch?.avatar || '');
                const name = String(ch?.name || '').trim();
                return avatar === key || name === key || name === stem || avatar.replace(/\.[a-z0-9]+$/i, '') === stem;
            });
            const charName = String(owner?.name || stem).trim();
            for (const book of (entry?.extraBooks || [])) {
                const clean = String(book || '').trim();
                if (clean && charName && !charNameByBook.has(clean)) charNameByBook.set(clean, charName);
            }
        }
        return charNameByBook;
    };

    /**
     * Select2 only asks `templateResult` once per row, so a row rendered before the character
     * bindings were classified (or before the title mode changed) keeps the raw file name.
     * Re-read the live metadata and correct the title of every row on each decorate pass.
     */
    const syncRowTitles = (rows) => {
        rows.forEach((row) => {
            if (!(row instanceof HTMLElement)) return;
            const meta = _latestClassification?.byName?.get(getDropdownOptionWorldName(row));
            if (!meta) return;
            // A character-group book must never fall back to its file name.
            const mode = _latestSettings?.charBookTitleMode;
            let wantedTitle = meta.primaryTitle;
            let wantedSubtitle = meta.subtitle;
            if (wantedTitle === meta.realName && mode !== 'original' && meta.groupId === SPECIAL_GROUPS.CHARACTER) {
                let ownerName = getCharNameByBook().get(meta.realName);
                if (!ownerName) {
                    // Forced into 角色世界书 (`include_in_char`) or a shallow card whose binding
                    // is not cached: fall back to the character the chat is running as.
                    const ctx = getHostContext?.();
                    const avatar = getCurrentCharacterAvatar?.();
                    const current = (ctx?.characters || []).find((ch) => String(ch?.avatar || '') === avatar);
                    ownerName = String(current?.name || ctx?.name2 || '').trim();
                }
                if (ownerName) {
                    wantedTitle = ownerName;
                    if (mode === 'char_with_sub') wantedSubtitle = meta.realName;
                }
            }
            const titleEl = row.querySelector('.wbo-s2-title');
            if (titleEl instanceof HTMLElement && wantedTitle && titleEl.textContent !== wantedTitle) {
                titleEl.textContent = wantedTitle;
            }
            const main = row.querySelector('.wbo-s2-main');
            if (main instanceof HTMLElement && titleEl instanceof HTMLElement
                && main.firstElementChild !== titleEl) {
                // 244 F5: nothing may sit before the title inside .wbo-s2-main.
                main.insertBefore(titleEl, main.firstElementChild);
            }
            const subEl = row.querySelector('.wbo-s2-sub');
            if (wantedSubtitle) {
                if (subEl instanceof HTMLElement) {
                    if (subEl.textContent !== wantedSubtitle) subEl.textContent = wantedSubtitle;
                } else if (main instanceof HTMLElement) {
                    const el = document.createElement('span');
                    el.className = 'wbo-s2-sub';
                    el.title = meta.realName;
                    el.textContent = wantedSubtitle;
                    main.appendChild(el);
                }
            } else if (subEl) {
                subEl.remove();
            }
        });
    };

    /**
     * Resolve a result row's world name even when the host rendered the row itself: Select2
     * keeps the source data on the row, so prefer that over scraping `textContent` (which may
     * carry a star, badges or other decorations and then never matches a book).
     * @param {HTMLElement} row
     * @returns {string}
     */
    const resolveRowWorldName = (row) => {
        const $jq = globalThis.jQuery;
        const data = $jq ? $jq(row).data('data') : null;
        const option = data?.element instanceof HTMLOptionElement ? data.element : null;
        const candidates = [];
        if (option) {
            if (option.dataset?.wboRealName) candidates.push(option.dataset.wboRealName);
            if (option.textContent) candidates.push(option.textContent);
        }
        if (data?.text) candidates.push(data.text);
        if (row.textContent) candidates.push(row.textContent);
        for (const candidate of candidates) {
            const meta = findMetaByAnyName(candidate);
            if (meta) return meta.realName;
        }
        const raw = (row.textContent || '').trim();
        return matchKnownWorldName(raw) || raw;
    };

    /**
     * The host (or a compatible style script) can render result rows with its own markup, in
     * which case the raw file name is shown and no title/badge fix has anywhere to land.
     * Upgrade such rows to our own structure so titles, badges and pin stars work (U6).
     */
    const ensureEditorRowMarkup = (rows) => {
        const snapshot = { mounted: editorGlobalNameSet, editing: editingWorldForRender() };
        rows.forEach((row) => {
            const deferred = row.firstElementChild?.dataset.wboDeferredWorld;
            if (deferred && _latestClassification?.byName?.has(deferred)) {
                const mirror = row.classList.contains('wbo-dd-global-mirror');
                row.innerHTML = renderSelect2OptionResult({ id: deferred, text: deferred },
                    { showGroupPill: false, showEditingBadge: true }, mirror ? { ...snapshot,
                        editing: externalGroupMode ? snapshot.editing : null,
                        inGlobalSection: Boolean(row.closest('[data-wbo-dd-group="' + EDITOR_GLOBALS_GROUP_ID + '"]')),
                    } : snapshot);
                return;
            }
            if (!(row instanceof HTMLElement)) return;
            if (row.querySelector('.wbo-s2-item')) return;
            const meta = _latestClassification?.byName?.get(row._wboWorldName || resolveRowWorldName(row));
            if (!meta) return;
            _diag.foreignRowsUpgraded += 1;
            row.textContent = '';
            const item = document.createElement('span');
            item.className = 'wbo-s2-item';
            item.setAttribute('data-wbo-world', meta.realName);
            item.title = meta.realName;
            const main = document.createElement('span');
            main.className = 'wbo-s2-main';
            const title = document.createElement('span');
            title.className = 'wbo-s2-title';
            title.textContent = meta.primaryTitle || meta.realName;
            main.appendChild(title);
            if (meta.subtitle) {
                const sub = document.createElement('span');
                sub.className = 'wbo-s2-sub';
                sub.title = meta.realName;
                sub.textContent = meta.subtitle;
                main.appendChild(sub);
            }
            const right = document.createElement('span');
            right.className = 'wbo-s2-right';
            right.setAttribute('data-wbo-ui', '1');
            item.append(main, right);
            row._wboWorldName = meta.realName;
            row.appendChild(item);
        });
    };

    /**
     * In the two synthetic views (★ 已收藏 / 全局世界书) the origin group is carried by a
     * non-interactive badge on each row, alongside the interactive block heading.
     */
    const syncOriginBadges = (rows, enabled) => {
        rows.forEach((row) => {
            if (!(row instanceof HTMLElement)) return;
            const right = row.querySelector('.wbo-s2-right');
            if (!(right instanceof HTMLElement)) return;
            const existing = right.querySelector('.wbo-origin-badge');
            if (!enabled) {
                existing?.remove();
                return;
            }
            const name = bookGroupLabel(_latestClassification?.byName?.get(getDropdownOptionWorldName(row)));
            if (existing) {
                if (existing.textContent !== name) existing.textContent = name;
                return;
            }
            const badge = document.createElement('span');
            badge.className = 'wbo-origin-badge';
            badge.textContent = name;
            right.prepend(badge);
        });
    };

    let leading;
    const rowByName = new Map();
    const rowSelector = 'li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message):not(.select2-results__option--message)';
    const rowBatches = createEditorRowBatches(resultsList, (visible, synthetic) => {
        const targets = new Set(visible);
        for (const row of visible) {
            const source = rowByName.get(row.dataset.wboMirrorOf);
            if (source) targets.add(source);
        }
        ensureEditorRowMarkup(targets);
        ensureSelect2RowsHavePinBtn(resultsList, targets, { includeMirrors: true });
        syncRowTitles(targets);
        syncOriginBadges(targets, synthetic);
        syncGlobalBadges(targets);
        if (leading?.name) for (const row of visible) {
            if ((row.dataset.wboMirrorOf || getDropdownOptionWorldName(row)) === leading.name) markDesktopEditing(row, leading);
        }
    });
    const decorateVisible = (rows, synthetic) => {
        const visible = rows.filter(row => !row.closest('.wbo-dd-group-hidden, .wbo-dd-collapsed, .wbo-dd-pin-hidden, .wbo-dd-dupe-hidden'));
        rowBatches.render(visible, synthetic, !isSearching());
        return visible;
    };

    const decorateGroupItems = () => {
        _diag.decorateRuns += 1;
        if (drilldownMode && drilldownCtrl) {
            const searchingNow = isSearching();
            if (!searchingNow) drilldownCtrl.resetSearchScope();
            syncEditorDrilldownUi(searchingNow);
            const ddState = drilldownCtrl.getState();
            if (!searchingNow && ddState.view === 'directory') {
                return;
            }
        }
        const pinnedNames = readEditorPins();
        if (pinnedNames.length) showFavorites = true;
        syncPinnedPillBtn(pinnedNames.length);
        rowByName.clear();
        const realRows = [];
        const groupedRows = new Map();
        for (const row of resultsList.querySelectorAll(rowSelector)) {
            if (row.classList.contains('wbo-dd-global-mirror')) continue;
            const name = getDropdownOptionWorldName(row);
            row._wboWorldName = _latestClassification?.byName?.has(name) ? name : resolveRowWorldName(row);
            if (!rowByName.has(row._wboWorldName)) rowByName.set(row._wboWorldName, row);
            const parent = row.parentElement;
            if (!groupedRows.has(parent)) groupedRows.set(parent, []);
            groupedRows.get(parent).push(row);
            realRows.push(row);
        }
        layoutEditorGlobalBlock(pinnedNames);
        const searching = isSearching();
        leading = externalGroupMode && !searching && editorLeading(selectEl, editingWorldForRender(),
            _latestClassification.byName, activePillGroupId, editorGlobalNameSet, _latestSettings, getCurrentCharacterAvatar());
        const isPinFilter = !searching && activePillGroupId === SPECIAL_GROUPS.PINNED;
        const isSyntheticView = !searching
            && (isPinFilter || activePillGroupId === EDITOR_GLOBALS_GROUP_ID);
        const foldIsolated = !searching && activePillGroupId !== SPECIAL_GROUPS.ALL;

        const existingPinEmpty = resultsList.querySelector(':scope > [data-wbo-editor-pin-empty]');
        if (isPinFilter && !pinnedNames.length) {
            if (!existingPinEmpty) {
                const empty = document.createElement('li');
                empty.className = 'wbo-dd-empty';
                empty.dataset.wboEditorPinEmpty = '1';
                empty.textContent = '暂无收藏世界书';
                resultsList.append(empty);
            }
        } else existingPinEmpty?.remove();

        const optionRows = [...realRows];
        for (const gid of [EDITOR_GLOBALS_GROUP_ID, SPECIAL_GROUPS.PINNED]) {
            const block = resultsList.querySelector(`li[data-wbo-dd-group="${gid}"]`);
            if (!block) continue;
            const mirrors = [...block.querySelectorAll('li.wbo-dd-global-mirror')];
            if (mirrors.length) groupedRows.set(mirrors[0].parentElement, mirrors);
            optionRows.push(...mirrors);
        }
        if (isPinFilter) {
            const pinned = new Set(pinnedNames);
            for (const optLi of optionRows) {
                const name = getDropdownOptionWorldName(optLi);
                optLi.classList.toggle('wbo-dd-pin-hidden', !editorGlobalNameSet.has(name) && !pinned.has(name));
            }
        } else if (drilldownMode && drilldownCtrl) {
            const ddState = drilldownCtrl.getState();
            const filterToGroup = ddState.view === 'group' && ddState.groupId && (!searching || !ddState.searchAll);
            for (const optLi of optionRows) {
                if (!filterToGroup) {
                    optLi.classList.remove('wbo-dd-pin-hidden');
                    continue;
                }
                const name = getDropdownOptionWorldName(optLi);
                const meta = _latestClassification?.byName?.get(name);
                const keep = matchesDrilldownGroup(meta, name, ddState.groupId, { mountedSet: editorGlobalNameSet, globalsGroupId: EDITOR_GLOBALS_GROUP_ID });
                optLi.classList.toggle('wbo-dd-pin-hidden', !keep);
            }
        } else {
            for (const optLi of optionRows) {
                if (optLi.classList.contains('wbo-dd-pin-hidden')) optLi.classList.remove('wbo-dd-pin-hidden');
            }
        }

        decorateEditorGroupHeads(resultsList, {
            searching, activePill: activePillGroupId, globalsId: EDITOR_GLOBALS_GROUP_ID, groupByLabel, groupedRows,
            isCollapsed: (gid) => isDropdownGroupCollapsed(gid, { isolated: foldIsolated }),
        });


        // Favorites also sit on top of their own group.
        if (pinnedNames.length) hoistPinnedRowsInsideGroups(searching, groupedRows);
        // The chat character's own worldbook sits above every group, in any pill view.
        for (const row of optionRows) {
            if (row.classList.contains('wbo-dd-current-char')) row.classList.remove('wbo-dd-current-char');
        }
        let currentRow = null;
        if (!searching) {
            const avatar = getCurrentCharacterAvatar();
            if (avatar && (!externalGroupMode || _latestSettings.pinCurrentChatCharBookInEditor !== false)) {
                for (const row of optionRows) {
                    if (row.classList.contains('select2-results__message')) continue;
                    if (!(row instanceof HTMLElement)) continue;
                    // Never pick a mirror row: the real row must keep the 当前角色 spot.
                    if (row.classList.contains('wbo-dd-global-mirror')) continue;
                    const meta = _latestClassification?.byName?.get(getDropdownOptionWorldName(row));
                    if (meta?.charOwners?.some((owner) => owner.avatar === avatar)) {
                        currentRow = row;
                        break;
                    }
                }
            }
            if (currentRow) {
                currentRow.classList.add('wbo-dd-current-char');
                // Keep the friendly title (character name / alias) instead of the raw file name.
                const rowMeta = _latestClassification?.byName?.get(getDropdownOptionWorldName(currentRow));
                const titleEl = currentRow.querySelector('.wbo-s2-title');
                if (rowMeta?.primaryTitle && titleEl && titleEl.textContent !== rowMeta.primaryTitle) {
                    titleEl.textContent = rowMeta.primaryTitle;
                }
                currentRow.classList.remove('wbo-dd-pin-hidden', 'wbo-dd-forced-hidden');
                if (resultsList.firstElementChild !== currentRow) resultsList.prepend(currentRow);
            }
            if (!externalGroupMode && activePillGroupId !== SPECIAL_GROUPS.ALL) {
                const editingName = editingWorldForRender();
                const editingRow = editingName ? rowByName.get(editingName) : null;
                if (editingRow && editingRow !== currentRow && editingRow.closest('.wbo-dd-group-hidden')) {
                    editingRow.classList.remove('wbo-dd-pin-hidden', 'wbo-dd-forced-hidden');
                    if (currentRow) currentRow.after(editingRow);
                    else if (resultsList.firstElementChild !== editingRow) resultsList.prepend(editingRow);
                }
            }
        }
        // Every mirror block owns its books: park the duplicated real rows (U1).
        syncEditorDupeRows(currentRow, optionRows);
        if (leading) {
            const block = resultsList.querySelector('li[data-wbo-dd-group="' + EDITOR_GLOBALS_GROUP_ID + '"]');
            orderDesktopLeading(resultsList, optionRows, rowByName, leading, editorGlobalNameSet, block, currentRow);
        } else hoistBareGlobalsAboveFavorites(currentRow);
        syncDesktopEditorSectionDividers(resultsList, {
            currentRow, searching,
            isBareGlobal: row => !hasEditorGlobalBlock && row.matches('li.select2-results__option:not(.select2-results__option--group)')
                && editorGlobalNameSet.has(getDropdownOptionWorldName(row)),
        });
        const visible = decorateVisible(optionRows, isSyntheticView);
        layoutEditorSearchMatches(realRows);
        // Guarantee the search badges survive Select2 re-renders.
        if (searching) {
            const matchRows = realRows;
            for (const row of matchRows) {
                const right = row.querySelector('.wbo-s2-right');
                if (!right) continue;
                if (!right.querySelector('.is-search-origin')) {
                    const originBadge = document.createElement("span");
                    originBadge.className = "wbo-s2-badge is-search-origin";
                    originBadge.textContent = bookGroupLabel(_latestClassification?.byName?.get(getDropdownOptionWorldName(row)));
                    right.prepend(originBadge);
                }
                if (matchRows.length === 1 && !right.querySelector('.is-search-match')) {
                    const badge = document.createElement("span");
                    badge.className = "wbo-s2-badge is-search-match";
                    badge.setAttribute("data-wbo-search-badge", "1");
                    badge.textContent = "搜索匹配到的世界书";
                    right.prepend(badge);
                }
            }
        }
        _openDropdownResultsObserver?.takeRecords();
        applyDesktopResultsFit(resultsList, null, null, visible);
        scrollOcclusion.refresh(undefined, { defer: true });
    };
    // Keep folding in the current group filter and leave search results visible.
    const unbindEditorFold = captureSelect2Fold(resultsList, () => [
        ...groups.map(({ id, fullLabel }) => ({ id, label: fullLabel })),
        { id: SPECIAL_GROUPS.PINNED, label: '已收藏' },
    ], ({ gid }) => {
        if (!gid) return;
        // Same store as the renderer, for the view the dropdown is currently in.
        const collapsed = toggleDropdownGroupCollapsed(gid, { isolated: activePillGroupId !== SPECIAL_GROUPS.ALL, activePill: activePillGroupId });
        resultsList.dataset.wboHeightAction = collapsed ? 'collapse' : 'expand';
        const group = resultsList.querySelector(`li[data-wbo-dd-group="${CSS.escape(gid)}"]`);
        if (group) {
            decorateEditorGroupHeads(resultsList, {
                searching: false, activePill: activePillGroupId, globalsId: EDITOR_GLOBALS_GROUP_ID, groupByLabel,
                isCollapsed: () => collapsed, groups: [group],
            });
            const synthetic = [SPECIAL_GROUPS.PINNED, EDITOR_GLOBALS_GROUP_ID].includes(activePillGroupId);
            const visible = collapsed ? [] : decorateVisible([...group.querySelectorAll(rowSelector)], synthetic);
            applyDesktopResultsFit(resultsList, null, null, visible);
            scrollOcclusion.refresh(undefined, { defer: true });
        } else decorateGroupItems();
        delete resultsList.dataset.wboHeightAction;
    }, isSearching, { protectRelease: true });

    let desktopTrace;
    const tracePress = e => {
        desktopTrace = beginPickerGesture('desktop', 'select2');
        if (desktopTrace) Object.assign(desktopTrace, { x: e.clientX, y: e.clientY,
            top: resultsList.scrollTop, left: resultsList.scrollLeft });
    };
    const traceRelease = e => {
        const r = desktopTrace;
        if (!r) return;
        const hit = document.elementFromPoint?.(e.clientX, e.clientY);
        Object.assign(r, { up: hit?.closest?.('.select2-results__option') ? 'option' : 'outside',
            dx: e.clientX - r.x, dy: e.clientY - r.y, top: resultsList.scrollTop - r.top, left: resultsList.scrollLeft - r.left });
        delete r.x;
        delete r.y;
    };
    const traceChange = event => {
        if (!desktopTrace) return;
        desktopTrace.path = event.originalEvent ? 'native' : 'jquery';
        desktopTrace.connected = selectEl.isConnected;
        desktopTrace.changes++;
    };
    if (isDiagnosticSnapshotEnabled()) {
        resultsList.addEventListener('pointerdown', tracePress, true);
        resultsList.addEventListener('pointerup', traceRelease, true);
        $(selectEl).on?.('change.wboPickerTrace', traceChange);
    }

    // Mirrored rows in the globals block select the real option.
    const onMirrorMouseDown = (ev) => {
        if (ev.target instanceof Element && ev.target.closest('.wbo-s2-pin-btn')) return;
        const row = ev.target instanceof Element ? ev.target.closest('li.wbo-dd-global-mirror') : null;
        if (!row) return;
        ev.preventDefault();
        ev.stopPropagation();
        const name = row.getAttribute('data-wbo-mirror-of');
        if (!name) return;
        const option = optionByName.get(name);
        if (!option || !selectEl.contains(option) || (option.textContent || '').trim() !== name) return;
        const $jq = globalThis.jQuery;
        if ($jq) {
            $jq(selectEl).val(option.value).trigger('change');
            $jq(selectEl).select2('close');
        } else {
            selectEl.value = option.value;
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
    };
    resultsList.addEventListener('mousedown', onMirrorMouseDown, true);

    // Optional compact 1-line group filter bar inside the dropdown when 2+ groups exist
    let filterBar = null;
    let pillScrollEl = null;
    let disposeFilterBar = null;
    const syncPillButtons = () => {
        if (!filterBar) return;
        filterBar.querySelectorAll('.wbo-dd-pill').forEach((btn) => {
            const gid = btn.getAttribute('data-wbo-pill');
            btn.classList.toggle('is-active', gid === activePillGroupId);
        });
    };

    let cachedScrollHost = null;
    const getScrollHost = () => {
        if (cachedScrollHost?.isConnected && cachedScrollHost.clientHeight > 0) return cachedScrollHost;
        cachedScrollHost = findScrollableListEl(resultsList, dropdownEl);
        return cachedScrollHost;
    };

    /**
     * Searching inside a concrete group must not dump other groups' books into it.
     * One hit becomes a single row with a badge; several hits get their own block above.
     */
    let _lastSearchMatchSig = '';
    const clearEditorSearchMatches = () => {
        resultsList.querySelectorAll('.wbo-s2-badge.is-search-match, .wbo-s2-badge.is-search-origin').forEach((el) => el.remove());
        const group = resultsList.querySelector(`li[data-wbo-dd-group="${SEARCH_MATCHES_GROUP_ID}"]`);
        if (group) {
            [...group.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)')]
                .forEach((row) => resultsList.append(row));
            group.remove();
        }
        resultsList.querySelectorAll('li.wbo-dd-search-row').forEach((row) => row.classList.remove('wbo-dd-search-row'));
        resultsList.querySelectorAll(':scope > li.select2-results__option--group').forEach((group) => {
            if (group instanceof HTMLElement) group.style.display = '';
        });
    };

    const layoutEditorSearchMatches = (rows) => {
        const skip = !isSearching();
        if (skip) {
            if (_lastSearchMatchSig !== '') {
                clearEditorSearchMatches();
                _lastSearchMatchSig = '';
            }
            return;
        }
        _diag.searchLayoutRuns += 1;
        pushDiagTrace(`editor-search:rows=${rows.length},pill=${activePillGroupId},mirror=${resultsList.querySelectorAll('li.wbo-dd-global-mirror').length}`);
        if (rows.length === 0) return;
        const sig = `${activePillGroupId}|${rows.length}|${rows.map(getDropdownOptionWorldName).join('|')}`;
        const alreadyShown = Boolean(
            resultsList.querySelector(`li[data-wbo-dd-group="${SEARCH_MATCHES_GROUP_ID}"]`)
            || resultsList.querySelector('li.wbo-dd-search-row'),
        );
        if (sig === _lastSearchMatchSig && alreadyShown) return;
        clearEditorSearchMatches();
        _lastSearchMatchSig = sig;
        resultsList.querySelectorAll(':scope > li.select2-results__option--group').forEach((group) => {
            if (group.getAttribute('data-wbo-dd-group') !== SEARCH_MATCHES_GROUP_ID) group.style.display = 'none';
        });
        if (rows.length === 1) {
            const row = rows[0];
            row.classList.add('wbo-dd-search-row');
            const right = row.querySelector('.wbo-s2-right');
            if (right) {
                // Idempotent: repeated decorate passes must never stack banners (one pill switch
                // used to add another group badge).
                if (!right.querySelector('.is-search-match')) {
                    const badge = document.createElement('span');
                    badge.className = 'wbo-s2-badge is-search-match';
                    badge.setAttribute('data-wbo-search-badge', '1');
                    badge.textContent = '搜索匹配到的世界书';
                    right.prepend(badge);
                }
                if (!right.querySelector('.is-search-origin')) {
                    const originBadge = document.createElement('span');
                    originBadge.className = 'wbo-s2-badge is-search-origin';
                    originBadge.textContent = bookGroupLabel(_latestClassification?.byName?.get(getDropdownOptionWorldName(row)));
                    right.prepend(originBadge);
                }
            }
            resultsList.prepend(row);
            return;
        }
        const groupLi = document.createElement('li');
        groupLi.className = 'select2-results__option select2-results__option--group';
        groupLi.setAttribute('data-wbo-dd-group', SEARCH_MATCHES_GROUP_ID);
        const head = document.createElement('span');
        head.className = 'select2-results__group wbo-dd-group-head is-isolated';
        head.setAttribute('data-wbo-dd-group', SEARCH_MATCHES_GROUP_ID);
        head.textContent = `搜索匹配到的世界书 (${rows.length})`;
        const nested = document.createElement('ul');
        nested.className = 'select2-results__options select2-results__options--nested';
        for (const row of rows) {
            const right = row.querySelector('.wbo-s2-right');
            if (right && !right.querySelector('.is-search-origin')) {
                const originBadge = document.createElement('span');
                originBadge.className = 'wbo-s2-badge is-search-origin';
                originBadge.textContent = bookGroupLabel(_latestClassification?.byName?.get(getDropdownOptionWorldName(row)));
                right.prepend(originBadge);
            }
            nested.appendChild(row);
        }
        groupLi.append(head, nested);
        resultsList.prepend(groupLi);
    };

    const syncPinnedPillBtn = (cnt) => {
        if (!filterBar) return;
        const scrollWrap = filterBar.querySelector('.wbo-dd-pill-scroll');
        let pinPill = filterBar.querySelector(`[data-wbo-pill="${SPECIAL_GROUPS.PINNED}"]`);
        if (cnt > 0 || activePillGroupId === SPECIAL_GROUPS.PINNED) {
            if (!pinPill && scrollWrap) {
                pinPill = document.createElement('button');
                pinPill.type = 'button';
                pinPill.className = `wbo-dd-pill${activePillGroupId === SPECIAL_GROUPS.PINNED ? ' is-active' : ''}`;
                pinPill.setAttribute('data-wbo-pill', SPECIAL_GROUPS.PINNED);
                scrollWrap.prepend(pinPill);
            }
            const label = '已收藏';
            pinPill?.setAttribute('data-wbo-diagnostic-count', String(cnt));
            if (pinPill && pinPill.textContent !== label) pinPill.textContent = label;
        } else if (pinPill) {
            pinPill.remove();
        }
    };

    const readPinCounts = () => {
        const head = resultsList.querySelector(`li[data-wbo-dd-group="${SPECIAL_GROUPS.PINNED}"] > .wbo-dd-group-head`);
        const pill = filterBar?.querySelector(`[data-wbo-pill="${SPECIAL_GROUPS.PINNED}"]`);
        const bookRows = [...(head?.parentElement.querySelectorAll('.wbo-dd-global-mirror') || [])];
        return {
            settings: _latestSettings.pinnedBooks?.length || 0,
            pill: pill ? Number(pill.dataset.wboDiagnosticCount || 0) : null,
            title: head ? Number(head.dataset.wboGroupCount) : null,
            bookRows: bookRows.length,
            bookRowsVisible: bookRows.filter((row) => row.getClientRects().length).length,
            viewPinnedRows: [...resultsList.querySelectorAll('.wbo-s2-pin-btn.is-pinned')]
                .filter((button) => button.getClientRects().length).length,
            note: head?.querySelector('.wbo-dd-group-note')?.textContent || '',
            empty: Boolean(head?.parentElement.querySelector('.wbo-dd-empty') || resultsList.querySelector('[data-wbo-editor-pin-empty]')),
        };
    };
    let pinFlow;
    if (!externalGroupMode && !drilldownMode && (groups.length >= 2 || initialPinnedCount > 0 || activePillGroupId === SPECIAL_GROUPS.PINNED)) {
        const pillDescriptors = [
            ...(initialPinnedCount > 0 || activePillGroupId === SPECIAL_GROUPS.PINNED
                ? [{ id: SPECIAL_GROUPS.PINNED, label: `★ 已收藏 ${initialPinnedCount}` }]
                : []),
            ...(groups.length >= 2 ? groups.map((g) => ({ id: g.id, label: `${g.shortName} ${g.count}` })) : []),
        ];
        const built = createDropdownFilterBar(
            pillDescriptors,
            activePillGroupId,
            '',
            { namesOnly: true },
        );
        filterBar = built.barEl;
        pillScrollEl = built.scrollEl;
        disposeFilterBar = built.dispose;
        // Keep the horizontal pill position as the user scrolls (not only on close): the pill row is
        // rebuilt on some syncs, and a missing save reset it to the far left on reopen.
        pillScrollEl?.addEventListener('scroll', () => {
            if (!pillScrollEl || pillScrollEl.clientWidth === 0) return;
            _dropdownMemory.pillBarScrollLeft = pillScrollEl.scrollLeft;
        }, { passive: true });
        filterBar.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        filterBar.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const btn = ev.target instanceof Element ? ev.target.closest('.wbo-dd-pill') : null;
            if (!btn) return;
            ev.preventDefault();
            cancelRestore();
            const scrollHost = getScrollHost();
            if (shouldRememberScroll() && !isSearching() && scrollHost.clientHeight > 0) {
                _dropdownMemory.scrollTopByGroup[activePillGroupId] = scrollHost.scrollTop;
            }
            const gid = btn.getAttribute('data-wbo-pill') || SPECIAL_GROUPS.ALL;
            const previousView = activePillGroupId;
            activePillGroupId = (gid === activePillGroupId && gid !== SPECIAL_GROUPS.ALL)
                ? SPECIAL_GROUPS.ALL
                : gid;
            _dropdownMemory.activePillGroupId = activePillGroupId;
            _latestSettings.editorPillGroupId = activePillGroupId;
            try { saveSettings(); } catch { /* ignore */ }
            // Same rule as the mobile picker: entering a group expands that group only, and
            // writes the single-view store (v2.35.236).
            if (activePillGroupId !== SPECIAL_GROUPS.ALL && !manualFoldSet(true).has(activePillGroupId)) {
                setDropdownGroupCollapsed(activePillGroupId, false, { isolated: true });
            }
            syncPillButtons();
            const lastScope = getLastEditorMatcherScope();
            const escGid = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(activePillGroupId) : activePillGroupId;
            const targetInDom = activePillGroupId !== SPECIAL_GROUPS.ALL
                && Boolean(resultsList.querySelector(`li.select2-results__option--group[data-wbo-group="${escGid}"]`));
            if (lastScope !== SPECIAL_GROUPS.ALL && lastScope !== activePillGroupId && !targetInDom) {
                if (searchInput instanceof HTMLInputElement) {
                    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
                } else {
                    inst?.trigger?.('query', { term: '' });
                }
                const targetTop = shouldRememberScroll() ? (_dropdownMemory.scrollTopByGroup[activePillGroupId] ?? 0) : 0;
                scrollHost.scrollTop = targetTop;
                return;
            }
            const returning = previousView !== SPECIAL_GROUPS.ALL && activePillGroupId === SPECIAL_GROUPS.ALL
                && pinFlow?.sourceView === hashDiagLabel(previousView) && !pinFlow.afterReturn;
            if (returning) pinFlow.beforeReturn = readPinCounts();
            decorateGroupItems();
            if (returning) {
                pinFlow.afterReturn = readPinCounts();
                updateDropdownInstance('editor', { pinFlow: { ...pinFlow } });
            }
            const targetTop = shouldRememberScroll() ? (_dropdownMemory.scrollTopByGroup[activePillGroupId] ?? 0) : 0;
            scrollHost.scrollTop = targetTop;
        });

        pillScrollEl.addEventListener('scroll', () => {
            if (!isRestoringScroll && pillScrollEl.clientWidth > 0) {
                _dropdownMemory.pillBarScrollLeft = pillScrollEl.scrollLeft;
                if (isDiagnosticSnapshotEnabled()) scheduleOpenSnapshot('editor', { root: dropdownEl, bar: filterBar, list: resultsList });
            }
        }, { passive: true });

        const resultsWrap = dropdownEl.querySelector('.select2-results');
        if (resultsWrap) storeDropdownBarCheck(dropdownEl, ensureDropdownBar(dropdownEl, filterBar, selectEl), 'editor');
    }

    const unbindPinHandlers = bindSelect2PinHandlers(resultsList, () => {
        const scrollHost = getScrollHost();
        const top = scrollHost.scrollTop;
        decorateGroupItems();
        scrollHost.scrollTop = top;
        pinFlow.afterPin = readPinCounts();
        updateDropdownInstance('editor', { pinFlow: { ...pinFlow } });
    }, (worldName) => {
        cancelRestore();
        pinFlow = { instance: ensureDropdownInstanceId(dropdownEl), sourceView: hashDiagLabel(activePillGroupId),
            book: hashDiagLabel(worldName), beforePin: readPinCounts() };
    });

    // Prevent ANY click inside `.select2-dropdown` (search bar, filter bar, margins) from
    // bubbling to `document` and triggering SillyTavern's unpinned-drawer auto-closer!
    const onDropdownClickStop = (ev) => {
        ev.stopPropagation();
    };
    dropdownEl.addEventListener('click', onDropdownClickStop);

    const scrollHost = getScrollHost();
    // A host can reset a still-connected results list before delivering its close event.
    const shouldRememberScroll = () => _latestSettings?.rememberDropdownScroll !== false;
    let selectionSnapshotCommitted = false;
    const saveCurrentScroll = () => {
        if (selectionSnapshotCommitted) return;
        const host = getScrollHost();
        // CRITICAL: ignore detached/hidden `scrollTop === 0` after Select2 starts closing!
        if (shouldRememberScroll() && !isSearching() && host.isConnected && host.clientHeight > 0) {
            _dropdownMemory.scrollTopByGroup[activePillGroupId] = host.scrollTop;
        }
        if (pillScrollEl && pillScrollEl.isConnected && pillScrollEl.clientWidth > 0) {
            _dropdownMemory.pillBarScrollLeft = pillScrollEl.scrollLeft;
        }
    };

    const restoreTimers = [];
    let restoreFrame = null;
    const cancelRestore = () => {
        isRestoringScroll = false;
        if (restoreFrame !== null) globalThis.cancelAnimationFrame?.(restoreFrame);
        restoreFrame = null;
        while (restoreTimers.length) clearTimeout(restoreTimers.pop());
    };

    const onResultsScroll = () => {
        if (!isRestoringScroll) {
            saveCurrentScroll();
        }
    };
    const onUserScrollInteract = () => {
        selectionSnapshotCommitted = false;
        cancelRestore();
    };
    filterBar?.addEventListener('pointerdown', onUserScrollInteract, true);
    filterBar?.addEventListener('wheel', onUserScrollInteract, { capture: true, passive: true });
    const onOptionPointerDown = (ev) => {
        const t = ev.target instanceof Element ? ev.target : null;
        const row = t?.closest('.select2-results__option:not(.select2-results__option--group)');
        if (row && !t.closest('.wbo-s2-pin-btn')) {
            if (ev.type === 'click' && selectionSnapshotCommitted) return;
            if (ev.type === 'pointerdown' || ev.type === 'mousedown') selectionSnapshotCommitted = false;
            cancelRestore();
            saveCurrentScroll();
            if (shouldRememberScroll()) rememberEditorListAnchor(getDropdownOptionWorldName(row), row, getScrollHost(), activePillGroupId);
            if (ev.type === 'mouseup' || ev.type === 'click') selectionSnapshotCommitted = true;
        }
    };
    scrollHost.addEventListener('scroll', onResultsScroll, { passive: true });
    scrollHost.addEventListener('wheel', onUserScrollInteract, { passive: true });
    scrollHost.addEventListener('touchmove', onUserScrollInteract, { passive: true });
    scrollHost.addEventListener('pointerdown', onUserScrollInteract, true);
    resultsList.addEventListener('pointerdown', onOptionPointerDown, true);
    resultsList.addEventListener('mousedown', onOptionPointerDown, true);
    resultsList.addEventListener('mouseup', onOptionPointerDown, true);
    resultsList.addEventListener('click', onOptionPointerDown, true);

    let searchFrame = null;
    const scheduleDecoration = () => {
        if (searchFrame !== null) return;
        searchFrame = requestAnimationFrame(() => {
            searchFrame = null;
            if (_observersActive && _openDropdownCleanup === cleanup) decorateGroupItems();
        });
    };
    const onSearchInput = () => { rowBatches.cancel(); cancelRestore(); scheduleDecoration(); };
    const onSearchDiag = () => pushDiagAction('search-editor');
    if (searchInput instanceof HTMLInputElement) {
        searchInput.addEventListener('input', onSearchDiag);
        searchInput.addEventListener('input', onSearchInput);
    }

    // Re-decorate whenever Select2 rebuilds result `<li>` nodes during search
    setOpenDropdownResultsObserver(new MutationObserver((records) => {
        if (records.some(({ target, addedNodes, removedNodes }) => target === resultsList
            || [...addedNodes, ...removedNodes].some((node) => node.matches?.('.select2-results__option, .select2-results__group, i[class*="fa-"], svg, [data-wbo-fold-icon]')))) {
            scheduleDecoration();
        }
    }));
    _openDropdownResultsObserver.observe(resultsList, { childList: true, subtree: true });

    // Restore both horizontal pill scroll & per-group vertical list scroll AFTER Select2's
    // internal `ensureHighlightVisible()` runs so reopening stays at the exact spot!
    let restoredPillLeft = pillScrollEl?.scrollLeft || 0;
    const restorePillScroll = () => {
        if (!pillScrollEl?.isConnected || !pillScrollEl.clientWidth
            || Math.abs(pillScrollEl.scrollLeft - restoredPillLeft) > 1) return;
        pillScrollEl.scrollLeft = _dropdownMemory.pillBarScrollLeft;
        restoredPillLeft = pillScrollEl.scrollLeft;
    };
    const applySavedScrollPositions = () => {
        if (!isRestoringScroll) return;
        restorePillScroll();
        if (!shouldRememberScroll()) return;
        restoreEditorListPosition(getScrollHost(), activePillGroupId, (name) =>
            resultsList.querySelector(`[data-wbo-world="${CSS.escape(name)}"]`)?.closest('.select2-results__option'));
    };

    const hasSavedListScroll = shouldRememberScroll() && (
        (_dropdownMemory.scrollTopByGroup[activePillGroupId] ?? 0) > 0
        || Boolean(_dropdownMemory.editorAnchor?.groupId === activePillGroupId && _dropdownMemory.editorAnchor?.name)
    );
    const hasSavedPillScroll = (_dropdownMemory.pillBarScrollLeft ?? 0) > 0;
    if (hasSavedListScroll || hasSavedPillScroll) {
        restoreTimers.push(
            setTimeout(applySavedScrollPositions, 25),
            setTimeout(applySavedScrollPositions, 90),
            setTimeout(() => {
                applySavedScrollPositions();
                isRestoringScroll = false;
            }, 180),
        );
        if (hasSavedPillScroll) {
            // Late pass: Select2 sometimes rebuilds the pill row after the first frames, which would
            // otherwise leave the bar scrolled back to the far left.
            restoreTimers.push(setTimeout(restorePillScroll, 320));
        }
    } else {
        isRestoringScroll = false;
    }

    const cleanup = () => {
        resultsList.removeEventListener('pointerdown', tracePress, true);
        resultsList.removeEventListener('pointerup', traceRelease, true);
        $(selectEl).off?.('change.wboPickerTrace', traceChange);
        delete dropdownEl._wboRefreshSurface;
        scrollOcclusion.dispose();
        releaseSurface();
        try { _releaseNativeSearchLock?.(); } catch { /* ignore */ }
        setReleaseNativeSearchLock(null);
        if (searchFrame !== null) cancelAnimationFrame(searchFrame);
        searchFrame = null;
        cancelRestore();
        // Only snapshot scroll if the list is still visibly laid out (never overwrite with 0 when hidden!)
        const closingScrollHost = getScrollHost();
        if (shouldRememberScroll() && !selectionSnapshotCommitted && !isSearching() && closingScrollHost.isConnected && closingScrollHost.clientHeight > 0) {
            _dropdownMemory.scrollTopByGroup[activePillGroupId] = closingScrollHost.scrollTop;
        }
        if (pillScrollEl && pillScrollEl.isConnected && pillScrollEl.clientWidth > 0) {
            _dropdownMemory.pillBarScrollLeft = pillScrollEl.scrollLeft;
        }
        dropdownEl.removeEventListener('click', onDropdownClickStop);
        scrollHost.removeEventListener('scroll', onResultsScroll);
        scrollHost.removeEventListener('wheel', onUserScrollInteract);
        scrollHost.removeEventListener('touchmove', onUserScrollInteract);
        scrollHost.removeEventListener('pointerdown', onUserScrollInteract, true);
        resultsList.removeEventListener('pointerdown', onOptionPointerDown, true);
        resultsList.removeEventListener('mousedown', onOptionPointerDown, true);
        resultsList.removeEventListener('mouseup', onOptionPointerDown, true);
        resultsList.removeEventListener('click', onOptionPointerDown, true);
        resultsList.removeEventListener('mousedown', onMirrorMouseDown, true);
        rowBatches.cancel();
        unbindEditorFold();
        unbindPinHandlers();
        if (searchInput instanceof HTMLInputElement) {
            searchInput.removeEventListener('input', onSearchDiag);
            searchInput.removeEventListener('input', onSearchInput);
        }
        cancelScheduledOpenSnapshot(filterBar);
        try { disposeFilterBar?.(); } catch { /* ignore */ }
        disposeFilterBar = null;
        filterBar?.remove();
        drilldownDirEl?.remove();
        drilldownBackbarEl?.remove();
        clearDrilldownHostClasses(resultsWrap);
    };
    setOpenDropdownCleanup(cleanup);

    decorateGroupItems();
    if (hasSavedListScroll || hasSavedPillScroll) {
        applySavedScrollPositions();
        restoreFrame = requestAnimationFrame(applySavedScrollPositions);
    } else if (!shouldRememberScroll()) {
        getScrollHost().scrollTop = 0;
    }
}
