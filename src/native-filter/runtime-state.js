/** Shared native select state, host lookups and live editor bindings. */
import { bookGroupLabel, groupLabel } from '../worldbook-labels.js';
import { closeGroupVisibilityPopover } from '../panel-window.js';
import {
    getHostContext,
    getCharLoreEntries,
    getCurrentCharacterAvatar,
    getWorldNames,
    getActiveGlobalWorldSet,
    getCurrentEditorWorldName,
} from '../host.js';
import { SPECIAL_GROUPS, compareZhCn, orderSectionsForExternalDropdown } from '../core.js';
import { isInternalPluginWorldbook } from '../core/entry-favorites.js';
import { isPhoneLike } from '../core/env.js';
import { resolveDropdownNode } from './bar-mount.js';

/** Group id for the "mounted global worldbooks" block; matches the manager's section id. */
const ACTIVE_GLOBAL_SECTION_ID = '__active_globals__';

/** Temporary block holding search hits that live outside the opened group. */
const SEARCH_MATCHES_GROUP_ID = '__search_matches__';

/** @type {WeakMap<HTMLElement, () => void>} */
const _bubbleGuardCleanupMap = new WeakMap();

/**
 * Prevent `mousedown`, `touchstart`, and `click` events inside floating popovers/sheets
 * from bubbling to `document.documentElement` (`<html>`) and collapsing ST `.openDrawer`s.
 * Always bubble phase (`false`).
 * @param {HTMLElement | null} rootEl
 */
function bindDrawerSafeBubbleGuard(rootEl) {
    if (!(rootEl instanceof HTMLElement) || rootEl.dataset.wboBubbleGuarded === '1') return;
    rootEl.dataset.wboBubbleGuarded = '1';
    const stopBubble = (ev) => ev.stopPropagation();
    rootEl.addEventListener('mousedown', stopBubble, false);
    rootEl.addEventListener('touchstart', stopBubble, { capture: false, passive: true });
    rootEl.addEventListener('click', stopBubble, false);
    _bubbleGuardCleanupMap.set(rootEl, () => {
        rootEl.removeEventListener('mousedown', stopBubble, false);
        rootEl.removeEventListener('touchstart', stopBubble, false);
        rootEl.removeEventListener('click', stopBubble, false);
    });
}

/**
 * Cleanly remove the bubble guard from a reused container if it is repurposed
 * for a non-worldbook `<select>` (such as `#world_info_sort_order`).
 * @param {HTMLElement | null} rootEl
 */
function unbindDrawerSafeBubbleGuard(rootEl) {
    if (!(rootEl instanceof HTMLElement)) return;
    const cleanup = _bubbleGuardCleanupMap.get(rootEl);
    if (cleanup) {
        try { cleanup(); } catch { /* ignore */ }
        _bubbleGuardCleanupMap.delete(rootEl);
    }
    delete rootEl.dataset.wboBubbleGuarded;
}

/** @type {{ x: number, y: number, at: number } | null} */
let _pickerDismissTap = null;

/** Remember the tap that closed a backdrop picker so its trailing click doesn't close the host drawer. */
function markPickerDismissTap(ev) {
    _pickerDismissTap = Number.isFinite(ev?.clientX) && Number.isFinite(ev?.clientY)
        ? { x: ev.clientX, y: ev.clientY, at: Date.now() }
        : null;
}

function consumePickerDismissClick(ev) {
    const tap = _pickerDismissTap;
    if (!tap) return false;
    _pickerDismissTap = null;
    if (!ev?.isTrusted || Date.now() - tap.at > 800) return false;
    const t = ev.target instanceof Element ? ev.target : null;
    // A tap on a real control under the old backdrop is its own action, not a stray dismiss click.
    if (t?.closest?.('button, a, input, select, textarea, label, [role="button"], .gr-option, .select2-container')) return false;
    return Math.hypot((ev.clientX ?? tap.x) - tap.x, (ev.clientY ?? tap.y) - tap.y) <= 24;
}

/** @type {Set<() => void>} */
const _openCustomPickerClosers = new Set();

/** @type {(() => void) | null} */
let _closeMobileEditorPicker = null;

/**
 * Close any open SillyTavern / plugin worldbook dropdowns (Select2, mobile picker,
 * popup grouped picker, or external custom popovers) so they never overlap or block
 * another selector when switching focus.
 * @param {{ except?: 'global' | 'editor' | null }} [opts]
 */
function closeAllOpenWorldDropdowns({ except = null } = {}) {
    // Our search panel floats above the popover, so it has to go with it.
    document.querySelectorAll('.wbo-enhanced-search-panel').forEach((el) => el.remove());
    // Release the drawer guards installed by every enhanced popover that was opened.
    document.querySelectorAll('[data-wbo-popover-role]').forEach((el) => {
        el._wboDrawerGuard?.dispose?.();
        el._wboDrawerGuard = null;
    });
    const $ = globalThis.jQuery;
    if ($ && except !== 'editor') {
        try {
            const $ed = $('#world_editor_select');
            if ($ed.data('select2')?.isOpen?.()) {
                $ed.select2('close');
            }
        } catch { /* ignore */ }
    }
    if ($ && except !== 'global') {
        try {
            for (const gl of getGlobalSelectEls()) {
                const $gl = $(gl);
                if ($gl.data('select2')?.isOpen?.()) {
                    $gl.select2('close');
                }
            }
        } catch { /* ignore */ }
    }

    for (const closer of [..._openCustomPickerClosers]) {
        try {
            closer({ except });
        } catch { /* ignore */ }
    }

    if (except !== 'editor') {
        if (_closeMobileEditorPicker) {
            _closeMobileEditorPicker();
        } else {
            document.getElementById(MOBILE_PICKER_OVERLAY_ID)?.remove();
            document.getElementById(MOBILE_TRIGGER_ID)?.classList.remove('is-open');
        }
    }

    if (typeof document !== 'undefined') {
        closeGroupVisibilityPopover();

        document.querySelectorAll(ENHANCED_POPOVER_SELECTORS.containerSelector).forEach((el) => {
            if (!(el instanceof HTMLElement) || !el.isConnected) return;
            // Skip persistent containers that are already closed (`display: none`) so they aren't destroyed before opening.
            if (el.hidden || el.style.display === 'none') {
                el.dataset.wboPersistentPopover = '1';
                return;
            }
            const role = detectEnhancedPopoverRole(el);
            // NEVER close, hide, dispatch Escape, or remove non-worldbook popovers (e.g. `#world_info_sort_order`)!
            if (!role) return;
            if (except === role) return;
            const isPersistent = el.dataset.wboPersistentPopover === '1';
            try {
                el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
            } catch { /* ignore */ }
            if (el.isConnected && !el.hidden && el.style.display !== 'none') {
                el.style.display = 'none';
                if (!isPersistent) {
                    el.remove();
                }
            }
        });
    }
}

/**
 * Fallback injector ensuring every Select2 `<li class="select2-results__option">` has a right-aligned
 * `.wbo-s2-pin-btn` (`☆` / `★`) even if Select2 rendered options before `templateResult` was patched.
 * @param {HTMLElement} resultsList
 */
function ensureSelect2RowsHavePinBtn(resultsList, targetRows = null, { includeMirrors = false } = {}) {
    if (!(resultsList instanceof HTMLElement)) return;
    const rows = targetRows || resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)');
    let pinnedSet = null;
    rows.forEach((li) => {
        if (!(li instanceof HTMLElement)) return;
        if (li.classList.contains('select2-results__message')) return;
        if (!includeMirrors && li.classList.contains('wbo-dd-global-mirror')) return;
        if (li.querySelector('.wbo-s2-pin-btn')) return;
        const rawText = (li.querySelector('.wbo-s2-item')?.getAttribute('data-wbo-world') || li.textContent || '').trim();
        if (!rawText || rawText.startsWith('---')) return;
        const meta = _latestClassification?.byName?.get(rawText);
        const worldName = meta?.realName || rawText;
        if (meta?.isPinned === undefined && pinnedSet === null) {
            pinnedSet = new Set(Array.isArray(_latestSettings?.pinnedBooks) ? _latestSettings.pinnedBooks : []);
        }
        const isPinned = Boolean(meta?.isPinned ?? pinnedSet?.has(worldName));
        li.classList.add('wbo-s2-li-flex');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `wbo-s2-pin-btn${isPinned ? ' is-pinned' : ''}`;
        btn.setAttribute('data-pin-world', worldName);
        btn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
        btn.title = isPinned ? '取消收藏' : '收藏世界书';
        btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="${isPinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z"/></svg>`;
        li.appendChild(btn);
    });
}

/** @type {Map<string, HTMLOptionElement>} */
const _globalDetachedMap = new Map();

/** @type {Map<string, HTMLOptionElement>} */
const _editorDetachedMap = new Map();

const ENHANCED_POPOVER_SELECTORS = Object.freeze({
    containerClass: 'gr-container-enhanced',
    globalContainerId: 'gr-global-dropdown-container',
    displaySelector: '#WIMultiSelector .gr-select2-display',
    containerSelector: '#gr-global-dropdown-container, .gr-container-enhanced',
    optionSelector: '.gr-option',
    pinClass: 'gr-option-pin',
    groupLabelClass: 'gr-group-label',
    groupLabelSelector: ':scope > .gr-group-label',
    searchInputSelector: 'input[type="text"], input[type="search"], .gr-search-input',
});

let sharedPopoverOpening = null;

/** @type {Set<() => void>} */
const _activeGlobalSyncDisposers = new Set();

const ENHANCED_STYLE_SELECTOR = 'style[data-gr-dropdown-style]';

/**
 * `TavernHelper.getScriptTrees()` 的短时缓存（AGENTS §26）。
 *
 * 它会把**所有全局脚本的源码字符串**读出来，一次可能几百 KB；而下面三个判定函数
 * （`hasCompatibleDropdownScript` / `detectEnhancedScriptSignals` / `compatScriptEnabledState`）
 * 在"打开一次下拉"的路径上会各调一次。缓存 5 s；设置保存 / 重新开观察器时主动失效，
 * 所以在 TavernHelper 里开关脚本最多 5 s 生效。
 * @type {{ at: number, trees: any[] | null }}
 */
const _scriptTreesCache = { at: 0, trees: null };

const SCRIPT_TREES_TTL_MS = 5000;

/** 让缓存立刻失效（设置保存、脚本被开关、重新安装观察器时调用）。 */
function invalidateScriptTreesCache() {
    _scriptTreesCache.at = 0;
    _scriptTreesCache.trees = null;
}

function readGlobalScriptTrees() {
    const now = Date.now();
    if (_scriptTreesCache.trees && now - _scriptTreesCache.at < SCRIPT_TREES_TTL_MS) return _scriptTreesCache.trees;
    let trees = null;
    try {
        const raw = globalThis.TavernHelper?.getScriptTrees?.({ type: 'global' });
        if (Array.isArray(raw)) trees = raw;
    } catch { trees = null; }
    _scriptTreesCache.trees = trees;
    _scriptTreesCache.at = now;
    return trees;
}

function hasCompatibleDropdownScript() {
    if (typeof document === 'undefined') return false;
    try {
        const scripts = readGlobalScriptTrees();
        if (Array.isArray(scripts)) {
            return scripts.flatMap((item) => item?.type === 'folder' ? (item.scripts || []) : [item]).some((item) => {
                const code = item?.content;
                return typeof code === 'string'
                    && code.includes('gr-global-dropdown-container')
                    && code.includes('gr-select2-display')
                    && code.includes('data-gr-dropdown-style');
            });
        }
    } catch { /* Older hosts can only detect the running script. */ }
    return Boolean(document.querySelector(ENHANCED_STYLE_SELECTOR));
}

/**
 * Which signals actually matched, so the settings page can explain the verdict instead of
 * silently hiding the adaptation card.
 * @returns {{ scriptTree: boolean, styleMarker: boolean, runtimeDom: boolean }}
 */
function detectEnhancedScriptSignals() {
    if (typeof document === 'undefined') return { scriptTree: false, styleMarker: false, runtimeDom: false };
    let scriptTree = false;
    try {
        const scripts = readGlobalScriptTrees();
        if (Array.isArray(scripts)) {
            scriptTree = scripts.flatMap((item) => item?.type === 'folder' ? (item.scripts || []) : [item]).some((item) => {
                const code = item?.content;
                // A disabled script must not count as "in use"; its leftovers get cleaned up.
                return item?.enabled !== false && typeof code === 'string'
                    && code.includes('gr-global-dropdown-container')
                    && code.includes('gr-select2-display');
            });
        }
    } catch { /* ignore */ }
    return {
        scriptTree,
        styleMarker: Boolean(document.querySelector(ENHANCED_STYLE_SELECTOR)),
        runtimeDom: Boolean(document.querySelector('.gr-container-enhanced, #gr-global-dropdown-container, .gr-select2-display')),
    };
}

/**
 * Did the user disable the script in TavernHelper while its injected markup/styles still sit in
 * the page? Disabling does not unload an already-injected script until the page is reloaded.
 * @returns {'enabled' | 'disabled' | 'unknown'}
 */
function compatScriptEnabledState() {
    try {
        const scripts = readGlobalScriptTrees();
        if (!Array.isArray(scripts)) return 'unknown';
        const flat = scripts.flatMap((item) => (item?.type === 'folder' ? (item.scripts || []) : [item]));
        const matching = flat.filter((item) => typeof item?.content === 'string'
            && item.content.includes('gr-global-dropdown-container')
            && item.content.includes('gr-select2-display'));
        if (matching.length === 0) return 'unknown';
        return matching.some((item) => item.enabled !== false) ? 'enabled' : 'disabled';
    } catch {
        return 'unknown';
    }
}

/**
 * Remove the beautify script's leftovers (style tag, dropdown shells, triggers) once it has been
 * disabled, otherwise its rules keep overriding ours until the page is reloaded.
 * @returns {boolean} true when something was cleaned
 */
function cleanupStaleEnhancedArtifacts() {
    if (typeof document === 'undefined') return false;
    // Legacy markers from earlier plugin versions can survive a soft update (no reload): they
    // showed stale group badges / a leftover search head on rows that no longer match.
    document.querySelectorAll('[data-wbo-search-head]').forEach((el) => el.removeAttribute('data-wbo-search-head'));
    document.querySelectorAll('.wbo-enhanced-search-hidden').forEach((el) => el.classList.remove('wbo-enhanced-search-hidden'));
    document.querySelectorAll('.wbo-enhanced-section-hidden').forEach((el) => el.classList.remove('wbo-enhanced-section-hidden'));
    document.querySelectorAll('.wbo-s2-badge.is-enhanced-search').forEach((el) => el.remove());
    if (compatScriptEnabledState() !== 'disabled') return false;
    // Foreign DOM is never touched: a second copy of the script may still be running, and
    // deleting its trigger broke the global worldbook drawer.
    if (document.querySelector('.gr-select2-display, .gr-container-enhanced, #gr-global-dropdown-container')) return false;
    let cleaned = false;
    document.querySelectorAll('style[data-gr-dropdown-style]').forEach((el) => {
        el.remove();
        cleaned = true;
    });
    return cleaned;
}

/**
 * Find the classification entry for a book by real name, known prefix, or display title.
 * Options whose `textContent` was rewritten to the friendly title would otherwise lose their
 * metadata (which is how a bound character book fell back to its file name).
 * @param {string} candidate
 * @returns {any}
 */
function findMetaByAnyName(candidate) {
    const byName = _latestClassification?.byName;
    const text = String(candidate || '').trim();
    if (!byName || !text) return null;
    const direct = byName.get(text);
    if (direct) return direct;
    const prefixed = matchKnownWorldName(text);
    if (prefixed) return byName.get(prefixed) || null;
    for (const meta of byName.values()) {
        if (meta?.primaryTitle === text) return meta;
    }
    return null;
}

/**
 * Resolve the classification entry of an enhanced-popover row even when the host script rebuilt
 * it (its text then carries badges, or only the display title).
 * @param {HTMLElement} row
 * @returns {any}
 */
function resolveEnhancedRowMeta(row) {
    const byName = _latestClassification?.byName;
    if (!byName || !(row instanceof HTMLElement)) return null;
    const candidates = [];
    const stored = row.dataset?.wboEnhancedWorld;
    if (stored) candidates.push(stored);
    const titleEl = row.querySelector('.wbo-gr-world-title');
    if (titleEl instanceof HTMLElement && titleEl.title) candidates.push(titleEl.title);
    const raw = (row.textContent || '').trim();
    if (raw) candidates.push(raw);
    for (const candidate of candidates) {
        const meta = findMetaByAnyName(candidate);
        if (meta) return meta;
    }
    // Last resort: map the row back to its `<option>` through `data-value` / `data-index`. The
    // host script can build rows before any text exists, and those rows carry no name at all.
    const select = document.getElementById('world_editor_select');
    if (select) {
        const value = row.dataset?.value;
        let option = value !== undefined && select.value === value
            ? (select.selectedOptions?.[0] ?? select.options?.[select.selectedIndex]) : null;
        if (!option && value !== undefined) {
            // A dropdown row can represent an unselected option. Preserve
            // full-universe lookup for that case without allocating an array.
            for (const item of select.options || []) { if (item.value === value) { option = item; break; } }
        }
        if (!option) {
            const index = Number(row.dataset?.index);
            if (Number.isInteger(index) && index >= 0) option = select.options[index] || null;
        }
        const name = (option?.dataset?.wboRealName || option?.textContent || '').trim();
        if (name) {
            const meta = findMetaByAnyName(name);
            if (meta) return meta;
        }
    }
    return null;
}

/** Live character name for a book, from the loaded cards and `charLore` extras. */
function liveCharNameForBook(bookName) {
    const characters = Array.isArray(getHostContext?.()?.characters) ? getHostContext().characters : [];
    for (const ch of characters) {
        const name = String(ch?.name || ch?.data?.name || '').trim();
        const world = typeof ch?.data?.extensions?.world === 'string' ? ch.data.extensions.world.trim() : '';
        if (world && world === bookName && name) return name;
    }
    for (const entry of (getCharLoreEntries?.() || [])) {
        if (!Array.isArray(entry?.extraBooks) || !entry.extraBooks.includes(bookName)) continue;
        const key = String(entry.name || '').trim();
        const stem = key.replace(/\.[a-z0-9]+$/i, '');
        const owner = characters.find((ch) => String(ch?.avatar || '') === key || String(ch?.name || '') === key || String(ch?.name || '') === stem);
        const charName = String(owner?.name || stem).trim();
        if (charName) return charName;
    }
    return '';
}

/** Name of the character the chat is currently running as, if any. */
function currentChatCharName() {
    const ctx = getHostContext?.() || null;
    const avatar = getCurrentCharacterAvatar?.();
    const current = (ctx?.characters || []).find((ch) => String(ch?.avatar || '') === avatar);
    return String(current?.name || ctx?.name2 || '').trim();
}

const WORLD_INFO_SORT_OPTION_FALLBACKS = new Set([
    'Search', 'Priority', 'Custom', 'Title A-Z', 'Title Z-A',
    'Tokens ↗', 'Tokens ↘', 'Depth ↗', 'Depth ↘',
    'Order ↗', 'Order ↘', 'UID ↗', 'UID ↘',
    'Trigger% ↗', 'Trigger% ↘', 'Length ↗', 'Length ↘',
]);

function getEnhancedPopoverOptionText(el) {
    if (el.dataset?.wboEnhancedWorld) return el.dataset.wboEnhancedWorld;
    if (el.dataset?.wboOriginalPlaceholder) return el.dataset.wboOriginalPlaceholder;
    let txt = '';
    for (const node of el.childNodes) {
        if (node.nodeType === 3) txt += node.textContent || '';
        else if (
            node instanceof HTMLElement &&
            !node.classList.contains(ENHANCED_POPOVER_SELECTORS.pinClass) &&
            !node.classList.contains('wbo-s2-badge') &&
            !node.classList.contains('wbo-s2-right') &&
            !node.hasAttribute?.('data-wbo-ui')
        ) {
            txt += node.textContent || '';
        }
    }
    return txt.trim() || (el.textContent || '').trim();
}

function getEnhancedOptionNodes(container) {
    return [...container.querySelectorAll(ENHANCED_POPOVER_SELECTORS.optionSelector)].filter((row) =>
        !['gr-theme-toggle', 'gr-filter-toggle', 'gr-create-new-option'].some((cls) => row.classList.contains(cls)),
    );
}

function matchesSharedSelectOptions(selectId, rows) {
    const select = document.getElementById(selectId);
    if (!select?.options.length || rows.length > select.options.length) return false;
    const labels = new Map([...select.options].map((option) => [option.value, option.textContent.trim()]));
    return rows.length > 0 && rows.every((row) => labels.get(row.dataset.value) === getEnhancedPopoverOptionText(row));
}

function detectEnhancedPopoverRole(containerEl) {
    if (!(containerEl instanceof HTMLElement)) return null;
    const usesSharedContainer = containerEl.id === ENHANCED_POPOVER_SELECTORS.globalContainerId
        && Boolean(containerEl.querySelector('.gr-options-container'));
    if (containerEl.closest('#WIMultiSelector') || (containerEl.id === ENHANCED_POPOVER_SELECTORS.globalContainerId && !usesSharedContainer)) return 'global';
    if (usesSharedContainer) {
        if (!containerEl.dataset.wboSourceRole && sharedPopoverOpening && Date.now() - sharedPopoverOpening.at < 750
            && containerEl !== sharedPopoverOpening.previous) {
            containerEl.dataset.wboSourceRole = sharedPopoverOpening.role;
            sharedPopoverOpening = null;
        }
        const source = containerEl.dataset.wboSourceRole;
        if (source) return source === 'editor' || source === 'global' ? source : null;
    }

    const optionNodes = getEnhancedOptionNodes(containerEl);
    if (optionNodes.length === 0) {
        delete containerEl.dataset.wboPopoverRole;
        return null;
    }

    const knownWorldNames = new Set();
    if (_latestClassification?.byName) {
        for (const k of _latestClassification.byName.keys()) knownWorldNames.add(k);
    }
    for (const selId of ['world_editor_select', 'world_info']) {
        const sel = document.getElementById(selId);
        if (sel) {
            sel.querySelectorAll('option').forEach((opt) => {
                const name = (opt.dataset?.wboRealName || opt.textContent || '').trim();
                if (opt.value !== '' && name && !name.startsWith('---')) knownWorldNames.add(name);
            });
        }
    }
    for (const k of _editorDetachedMap.keys()) knownWorldNames.add(k);
    for (const k of _globalDetachedMap.keys()) knownWorldNames.add(k);

    const sortTexts = new Set(WORLD_INFO_SORT_OPTION_FALLBACKS);
    const sortSelect = document.getElementById('world_info_sort_order');
    if (sortSelect) {
        sortSelect.querySelectorAll('option').forEach((opt) => {
            const label = (opt.textContent || '').trim();
            if (label && !label.startsWith('---')) sortTexts.add(label);
        });
    }

    let nonEmptyCount = 0;
    let matchedWorldCount = 0;
    let sortMatchCount = 0;
    for (const optEl of optionNodes) {
        const hasValAttr = optEl.hasAttribute?.('data-value');
        const rawVal = optEl.dataset?.value;
        const text = getEnhancedPopoverOptionText(optEl);
        if ((hasValAttr && (rawVal ?? '') === '') || !text || text.startsWith('---')) continue;
        nonEmptyCount += 1;
        if (knownWorldNames.has(text)) matchedWorldCount += 1;
        if (sortTexts.has(text)) sortMatchCount += 1;
    }
    if (nonEmptyCount === 0) {
        delete containerEl.dataset.wboPopoverRole;
        return null;
    }
    if (sortMatchCount >= 2 && sortMatchCount / nonEmptyCount >= 0.45 && sortMatchCount >= matchedWorldCount) {
        delete containerEl.dataset.wboPopoverRole;
        if (usesSharedContainer) containerEl.dataset.wboSourceRole = 'sort';
        return null;
    }
    if (knownWorldNames.size === 0) {
        delete containerEl.dataset.wboPopoverRole;
        return null;
    }
    const isWorldbookPopover =
        (matchedWorldCount >= 2 && matchedWorldCount / nonEmptyCount >= 0.45) ||
        (matchedWorldCount >= 1 && matchedWorldCount === nonEmptyCount);
    if (!isWorldbookPopover) {
        delete containerEl.dataset.wboPopoverRole;
        return null;
    }
    if (usesSharedContainer) {
        const rows = optionNodes.filter((row) => row.dataset.value !== '' && !getEnhancedPopoverOptionText(row).startsWith('---'));
        const matchesEditor = matchesSharedSelectOptions('world_editor_select', rows);
        const matchesGlobal = matchesSharedSelectOptions('world_info', rows);
        if (matchesGlobal && (!matchesEditor || rows.some((row) => row.querySelector('.gr-option-pin:not(.wbo-gr-pin-btn)')))) {
            containerEl.dataset.wboSourceRole = 'global';
            return 'global';
        }
        if (!matchesEditor) return null;
        // WHY: the shared container keeps its node between opens; when the press record is unusable
        // (reused container/too late), option matching still proves it is the editor picker. Persist
        // that decision so later frames and diagnostics see the same source role.
        containerEl.dataset.wboSourceRole = 'editor';
    }
    return 'editor';
}

function syncEnhancedPinButton(button, pinned) {
    button.classList.toggle('is-pinned', pinned);
    button.setAttribute('aria-pressed', String(pinned));
    button.title = pinned ? '取消收藏' : '收藏世界书';
    button.setAttribute('aria-label', button.title);
    const svg = button.querySelector('svg');
    if (svg) svg.setAttribute('fill', pinned ? 'currentColor' : 'none');
    else button.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="${pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z"/></svg>`;
}

export function dropdownTitleMeta(meta, settings = _latestSettings) {
    const realName = String(meta?.realName || '');
    let primaryTitle = String(meta?.primaryTitle || realName);
    const alias = Boolean(meta?.alias);
    const bound = Boolean(meta?.isCharBound || meta?.isInCharGroup);
    const mode = alias ? (settings?.aliasTitleMode || 'alias_with_sub')
        : bound ? (settings?.charBookTitleMode || 'char_with_sub') : 'unbound';
    // Shallow cards may be explicitly included in character books before their
    // binding index is hydrated. Resolve only that exceptional case from live
    // host data; ordinary/unbound books must never inherit the current persona.
    if (!alias && bound && mode !== 'original' && primaryTitle === realName && meta?.isInCharGroup) {
        primaryTitle = liveCharNameForBook(realName) || currentChatCharName() || realName;
    }
    const title = mode === 'original' ? realName : primaryTitle;
    const subtitle = mode === 'alias_only' || mode === 'char_only' || mode === 'original' || (mode === 'unbound' && primaryTitle === realName)
        ? '' : String(meta?.subtitle || (mode === 'char_with_sub' && title !== realName ? realName : ''));
    return { primaryTitle: title, subtitle: subtitle === title ? '' : subtitle, mode, realName };
}

export function syncSelect2DropdownRowTitle(row, meta) {
    const item = row?.querySelector('.wbo-s2-item');
    const main = item?.querySelector('.wbo-s2-main');
    const title = main?.querySelector('.wbo-s2-title');
    if (!item || !main || !title || !meta) return;
    const { primaryTitle, subtitle, realName } = dropdownTitleMeta(meta);
    if (title.textContent !== primaryTitle) title.textContent = primaryTitle;
    item.classList.toggle('wbo-s2-char-row', Boolean(subtitle));
    const existing = main.querySelector('.wbo-s2-sub');
    if (!subtitle) { existing?.remove(); return; }
    const sub = existing || document.createElement('span');
    if (sub.className !== 'wbo-s2-sub') sub.className = 'wbo-s2-sub';
    if (sub.textContent !== subtitle) sub.textContent = subtitle;
    if (sub.dataset.wboBookLabel !== subtitle) sub.dataset.wboBookLabel = subtitle;
    if (sub.title !== realName) sub.title = realName;
    if (!existing) main.append(sub);
}

function syncEnhancedWorldOptionTitle(row, meta) {
    if (!meta) return;
    if (!meta.isCharBound && !meta.isInCharGroup && meta.primaryTitle === meta.realName) {
        // Back to the plain file name: drop our title and give the original text back.
        row.querySelector(':scope > .wbo-gr-world-title')?.remove();
        const holder = row.querySelector(':scope > .wbo-orig-text');
        if (holder) holder.replaceWith(...holder.childNodes);
        return;
    }
    row.dataset.wboEnhancedWorld = meta.realName;
    const { primaryTitle: displayTitle, subtitle: displaySubtitle } = dropdownTitleMeta(meta);
    let label = row.querySelector(':scope > .wbo-gr-world-title');
    if (!label) {
        // Keep the original text nodes in the DOM (just visually hidden): the host script may
        // search by `row.textContent`, and deleting them made its search return nothing.
        const originalText = [...row.childNodes].filter((node) => node.nodeType === 3 && (node.textContent || '').trim());
        if (originalText.length > 0 && !row.querySelector(':scope > .wbo-orig-text')) {
            const holder = document.createElement('span');
            holder.className = 'wbo-orig-text';
            holder.hidden = true;
            holder.setAttribute('aria-hidden', 'true');
            for (const node of originalText) holder.appendChild(node);
            row.appendChild(holder);
        }
        label = document.createElement('span');
        label.className = 'wbo-gr-world-title';
        row.prepend(label);
    }
    label.textContent = displayTitle;
    label.title = meta.realName;
    if (displaySubtitle) {
        const subtitle = document.createElement('small');
        subtitle.textContent = displaySubtitle;
        label.appendChild(subtitle);
    }
}

let _isApplying = false;

let _latestClassification = null;

let _latestSettings = null;

let _currentlyEditingWorld = null;

let _pendingClearedEditingWorld = false;

/** Per-clone detached options. The host-owned #world_info keeps the original maps. */
const _duplicateGlobalDetached = new Map();

function isSelectElement(el) {
    return typeof HTMLSelectElement !== 'undefined' && el instanceof HTMLSelectElement;
}

/**
 * Every global worldbook multi-select currently in the DOM. Third-party scripts can clone
 * `#world_info`; duplicate ids mean `getElementById` only ever returns the first one, so every
 * global path has to enumerate all of them.
 * @returns {HTMLSelectElement[]}
 */
function getGlobalSelectEls() {
    if (typeof document === 'undefined') return [];
    const found = [
        ...document.querySelectorAll('#world_info, [id^="world_info"]'),
        ...document.querySelectorAll('#WIMultiSelector select'),
        ...document.querySelectorAll('select[multiple]'),
    ];
    const out = [];
    for (const el of found) {
        if (!isGlobalSelectElement(el) || out.includes(el)) continue;
        out.push(el);
    }
    return out;
}

// Keep identity evidence for a clone that passed the strict first-scan check. Native filtering
// can later reduce that same clone to one visible option (or temporarily none), which is not
// enough evidence to claim a new arbitrary control on its own.
const _verifiedGlobalSelectClones = new WeakSet();

/**
 * Third-party clones are not always `#world_info` or inside `#WIMultiSelector`.
 * Fall back to a structural check: a multi-select whose options are live world names.
 */
function looksLikeWorldbookMultiSelect(el) {
    if (!isSelectElement(el) || !el.multiple) return false;
    const id = String(el.id || '');
    if (id === 'world_info_sort_order' || id === 'world_editor_select') return false;
    if (el.closest?.('.character_world')) return false;
    if (el.closest?.('#WIMultiSelector') || id === 'world_info' || id.startsWith('world_info')) return true;

    // A single matching label is not enough to claim an arbitrary multi-select: several host
    // and add-on controls can contain one worldbook among otherwise unrelated choices. A clone
    // outside the native world selector needs both a Select2 source and a wholly worldbook-shaped
    // option list before native filtering is allowed to detach or reorder any option.
    const hasSelect2Source = Boolean(
        el.classList?.contains('select2-hidden-accessible')
        || el.hasAttribute?.('data-select2-id')
        || globalThis.jQuery?.(el)?.data?.('select2'),
    );
    if (!hasSelect2Source) return false;
    const known = new Set(getWorldNames() || []);
    if (known.size === 0) return false;
    const names = [];
    for (const option of el.options) {
        const name = (option.textContent || '').trim();
        if (!name) continue;
        if (!known.has(name)) return false;
        names.push(name);
    }
    if (new Set(names).size !== names.length) return false;
    if (names.length >= 2) {
        _verifiedGlobalSelectClones.add(el);
        return true;
    }
    // The same source may now contain one (or zero) options because our earlier filter detached
    // hidden books. Only keep trusting it if its complete pre-filter list was verified above.
    return _verifiedGlobalSelectClones.has(el);
}

function getPrimaryGlobalSelectEl() {
    return getGlobalSelectEls()[0] || null;
}

function isGlobalSelectElement(el) {
    if (!isSelectElement(el)) return false;
    if (el.matches?.('.character_world .character_extra_world_info_selector')) return false;
    const id = String(el.id || '');
    if (id === 'world_info_sort_order' || id === 'world_editor_select') return false;
    if (el.multiple && (el.closest?.('#WIMultiSelector') || id === 'world_info' || id.startsWith('world_info'))) {
        return true;
    }
    return looksLikeWorldbookMultiSelect(el);
}

/**
 * Detect whether `#world_editor_select` lacks Select2 (e.g. mobile / TauriTavern iOS & Android).
 * @returns {boolean}
 */
/**
 * 平板（iPad / 大屏触控）判定：
 *   - UA 是 iPad / iPadOS 桌面 UA（Macintosh + 触控）；或
 *   - 指针是 coarse 且短边 ≥ 700px（覆盖 768×1024 竖屏与 1024×768 横屏）。
 * 用于「全部」默认展开数：平板按桌面档（7 组），手机 3 组。
 */
function isTabletViewport() {
    const ua = String(globalThis.navigator?.userAgent || '');
    if (/iPad/i.test(ua)) return true;
    if (/Macintosh/i.test(ua) && (globalThis.navigator?.maxTouchPoints || 0) > 1) return true;
    try {
        const coarse = Boolean(globalThis.matchMedia?.('(pointer: coarse)')?.matches);
        const touchy = (globalThis.navigator?.maxTouchPoints || 0) > 0;
        const shortSide = Math.min(globalThis.innerWidth || 0, globalThis.innerHeight || 0);
        return (coarse || touchy) && shortSide >= 700;
    } catch { return false; }
}

function isNativeMobileSelectMode() {
    // 手机（TT/iOS/Android，短边 < 800）即使装了 select2 也走**我们自己的**选择器：
    // 原生 select2 的内联搜索会自动抢焦点、弹软键盘，用户还会以为在原生板块里搜索
    // （2026-11-30 实测：Select2=ready 时被判成桌面路径 → 打开了原生下拉，插件搜索框消失）。
    // 手机口径统一走 `isPhoneLike()`（AGENTS §26）：带缓存，resize/orientationchange 时失效。
    const phoneLike = isPhoneLike();
    if (phoneLike) return true;
    const sel = document.getElementById('world_editor_select');
    if (!sel) return false;
    const $ = globalThis.jQuery;
    const hasSelect2 = Boolean($ && ($(sel).data('select2') || $(sel).hasClass('select2-hidden-accessible')));
    return !hasSelect2;
}

/** @type {MutationObserver | null} */
let _editorSelectObserver = null;

/**
 * 搜索框去抖的定时器登记表（AGENTS §26）：关掉选择器 / popover 时必须清掉，
 * 否则 80 ms 后还会对已经分离的列表跑一次 `renderList()`（白渲染一整页）。
 * @type {Set<any>}
 */
const _pendingSearchTimers = new Set();

/** 清掉所有还没落地的搜索去抖（关闭路径调用）。 */
function clearPendingSearchTimers() {
    for (const timer of _pendingSearchTimers) {
        try { clearTimeout(timer); } catch { /* ignore */ }
    }
    _pendingSearchTimers.clear();
}

/**
 * 同一次**同步渲染**内复用「已挂载全局书集合」与「当前编辑书」（AGENTS §17 / 卡顿 H1）。
 *
 * 根因：`renderSelect2OptionResult` 与 `renderMpRowHtml` 是"每行调一次"的模板，
 * 里面各写了一发 `getActiveGlobalWorldSet()` —— 而它要 `querySelectorAll('option:checked')`
 * 扫完宿主整个 `<select>`。212 本书 = 212 次全量扫描（实测 128~243 次/次打开）。
 * 同一个渲染 pass 里勾选状态**不会变**，所以按"微任务内一次"缓存：
 * 渲染 N 行只取 1 次，任务边界一过就自动失效，不会留下过期状态。
 */
let _mountedGlobalsMicro = null;

function mountedGlobalsForRender() {
    if (_mountedGlobalsMicro) return _mountedGlobalsMicro;
    _mountedGlobalsMicro = getActiveGlobalWorldSet();
    const clear = () => { _mountedGlobalsMicro = null; };
    if (typeof queueMicrotask === 'function') queueMicrotask(clear);
    else Promise.resolve().then(clear);
    return _mountedGlobalsMicro;
}

function editingWorldForRender() {
    // 注意：**不能跨任务缓存**。`openWorldInNativeEditor()` 会在同一个任务里改选中项，
    // 之后紧跟着渲染（mock 宿主与真宿主都这样），跨任务缓存会拿到旧值 → 「当前编辑」徽章丢失。
    return getCurrentEditorWorldName() || _currentlyEditingWorld;
}

/**
 * Escape HTML safely for Select2 template strings.
 * @param {string} str
 * @returns {string}
 */
function escHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getDetachedWorldNames() {
    const names = new Set([..._globalDetachedMap.keys(), ..._editorDetachedMap.keys()]);
    for (const state of _duplicateGlobalDetached.values()) {
        for (const name of state.map.keys()) names.add(name);
    }
    return [...names];
}

/**
 * Build Select2 custom matcher that searches across real name, virtual alias,
 * character owner names, notes, and group name!
 * @param {any} params
 * @param {any} data
 */
function customSelect2Matcher(params, data) {
    const term = String(params?.term ?? '').trim().toLowerCase();
    if (!term) return data;

    // Handle optgroup children recursively
    if (Array.isArray(data.children)) {
        const matchedChildren = [];
        for (const child of data.children) {
            const match = customSelect2Matcher(params, child);
            if (match) matchedChildren.push(match);
        }
        if (matchedChildren.length > 0) {
            return { ...data, children: matchedChildren };
        }
        return null;
    }

    const realName = String(data.text ?? '').trim();
    const meta = _latestClassification?.byName?.get(realName);
    const haystack = meta?.searchableText || realName.toLowerCase();
    const tokens = term.split(/\s+/).filter(Boolean);
    return tokens.every((tok) => haystack.includes(tok)) ? data : null;
}

function matchesGlobalDropdownGroup(meta, groupId) {
    if (groupId === SPECIAL_GROUPS.ALL) return true;
    if (groupId === SPECIAL_GROUPS.PINNED) return Boolean(meta?.isPinned);
    return meta?.groupId === groupId;
}

/**
 * Host-rendered rows can carry a star or badges next to the book name; pick the longest known
 * world name that the row text starts with, so decorations never defeat the lookup.
 * @param {string} raw
 * @returns {string}
 */
function matchKnownWorldName(raw) {
    const byName = _latestClassification?.byName;
    const text = String(raw || '').trim();
    if (!byName || !text) return '';
    if (byName.has(text)) return text;
    let best = '';
    for (const key of byName.keys()) {
        if (key.length > best.length && text.startsWith(key)) best = key;
    }
    return best;
}

/**
 * Tiny in-memory trace used by the diagnostic report. It only ever stores labels, counts and
 * sanitized short messages — never a book, character or group name.
 */
const _diag = {
    /** @type {Array<{ at: number, label: string }>} */
    actions: [],
    /** @type {string[]} */
    errors: [],
    /** Rare, short breadcrumbs of the render pipeline (never user text). @type {string[]} */
    trace: [],
    /** Total breadcrumbs ever pushed, so a truncated `trace` can be told apart from "never ran". */
    traceTotal: 0,
    /**
     * Staged snapshots. The final report is taken after the popover closed, when every count reads
     * zero; these keep the numbers as they were while it was open.
     * @type {Array<Record<string, any>>}
     */
    stages: [],
    /** Run bookkeeping beyond a bare counter: skipped / failed paths are recorded too. */
    runStats: {
        decorate: { ok: 0, skip: 0 },
        searchLayout: { ok: 0, skip: 0 },
        panel: { ok: 0, fail: 0 },
    },
    /** Last UI interactions, sanitized to tag/id/class/role plus a short hash. @type {string[]} */
    ui: [],
    /** Hold and focus signals. */
    ime: { compositionStart: 0, compositionEnd: 0, blur: 0, focus: 0, blurDuringComposition: 0, searchBoxLost: 0 },
    /** Which pin marker the host script actually used (detection evidence, class names only). */
    pinProbe: [],
    /** Key breadcrumbs kept outside the ring buffer (native entry actions, drawer, sync). */
    highlights: [],
    /** Clicks on native entry controls and whether the count changed afterwards. */
    nativeActions: [],
    /**
     * Pointer → click sequences of the native entry rows (read-only). One record per pointerdown
     * inside a worldbook container, so a report can tell "no click was ever dispatched" apart from
     * "the click landed on something else" and from "the host received it and did nothing".
     * @type {any[]}
     */
    nativeGestures: [],
    /** Monotonic id shared with `nativeGestures[].n`, so a trace line can be matched to a record. */
    gestureSeq: 0,
    /**
     * Row clicks the action matcher did NOT recognise. A renamed ST build then shows up as
     * "unrecognised" evidence instead of silently looking like "nothing happened".
     * @type {any[]}
     */
    nativeUnresolved: [],
    /** How many times hidden options were put back (`restoreAllDetachedOptions`). Read-only counter. */
    restoreRuns: 0,
    /**
     * Last write our own target picker made into a host select, as `ok` / `mismatch`. A `mismatch`
     * means the host dialog reads an empty value on confirm and silently does nothing.
     * @type {Record<string, any> | null}
     */
    lastPickerWrite: null,
    /** Snapshots of the native entry list captured WHILE it was open. @type {any[]} */
    nativeSnapshots: [],
    /**
     * R11: the last valid open-frame reading of each dropdown, captured before close.
     * On iOS, diagnostics are opened after the dropdown closes, so the report must still carry
     * search/pill geometry, rail scroll and heading paint from the last open frame.
     * Keyed by role so an editor snapshot can never be reported as a global one.
     * @type {Record<string, any>}
     */
    lastOpenSnapshots: {},
    /** Enable/disable flips of the compatible dropdown script, as `+12.3s on|off`. */
    scriptFlips: [],
    /** Theme switches, as `+12.3s <hash>`. */
    themeFlips: [],
    /** @type {boolean | null} */
    lastEnhancedActive: null,
    /** @type {string} */
    lastTheme: '',
    foreignRowsUpgraded: 0,
    lastRenderPath: '',
    searchLayoutRuns: 0,
    decorateRuns: 0,
};

/** C0: last 20 open/close dropdown snapshots (structure only; no names). */
const _dropdownOpenLog = [];

/** W1/W7：每次打开下拉递增；fit 只在该序号变化时测量视口空间，点击一律复用。 */
let _dropdownHostSeq = 0;

const DROPDOWN_LOG_MAX = 20;

/**
 * Short stable hash so a diagnostic can correlate elements without exposing names.
 * @param {string} text
 * @returns {string}
 */
function hashDiagLabel(text) {
    let h = 5381;
    for (const ch of String(text || '')) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
    return h.toString(16).padStart(8, '0').slice(0, 6);
}

/**
 * Describe an element for the UI log without leaking any book / character name.
 * @param {Element | null} el
 * @returns {string}
 */
function describeDiagTarget(el) {
    if (!(el instanceof Element)) return 'unknown';
    try {
        const tag = el.tagName.toLowerCase();
        const id = el.id ? `#${el.id}` : '';
        let classes = '';
        try {
            classes = [...Array.from(el.classList || [])].slice(0, 3).map((cls) => `.${cls}`).join('');
        } catch { /* mock DOM without iterable classList */ }
        const world = el.closest?.('[data-wbo-world]')?.getAttribute('data-wbo-world');
        const role = el.closest?.('[data-wbo-popover-role]')?.getAttribute('data-wbo-popover-role');
        const insideDrawer = el.closest?.('#WorldInfo') ? ' inDrawer' : '';
        return `${tag}${id}${classes}${world ? ` w=${hashDiagLabel(world)}` : ''}${role ? ` role=${role}` : ''}${insideDrawer}`;
    } catch {
        return 'element';
    }
}

/** Every container the native worldbook entry UI has used across ST layouts. */
const NATIVE_WB_AREA_SELECTOR = '#world_popup, #world_popup_entries_list, #WorldInfo, #world_info';

/** Class fragments of the native row actions (复制 / 转移 / 删除). */
const NATIVE_ACTION_HINT = /(copy|move|transfer|duplicate|trash|delete)/i;

/** Visible labels of the same actions, for builds that only ship text. */
const NATIVE_ACTION_TEXT = /复制|转移|删除|移动/;

/** Monotonic clock for the diagnostics; never used for control flow. */
function diagNow() {
    return Math.round(globalThis.performance?.now?.() || Date.now());
}

/**
 * `tag.class.class` — compressed, class names only, never text.
 * @param {Element | null | undefined} el
 * @param {number} [max]
 * @returns {string}
 */
function elTagClass(el, max = 24) {
    if (!(el instanceof Element)) return 'none';
    // `getAttribute` also works for SVG icons, where `className` is an object.
    const cls = String(el.getAttribute?.('class') ?? el.className ?? '').trim().replace(/\s+/g, '.');
    return cls ? `${el.tagName.toLowerCase()}.${cls.slice(0, max)}` : el.tagName.toLowerCase();
}

/**
 * `tag.class<^tag.class<^…` — the target plus up to `depth - 1` ancestors.
 * @param {Element | null | undefined} el
 * @param {number} [depth]
 * @returns {string}
 */
function elChainText(el, depth = 3) {
    const parts = [];
    let node = el;
    for (let level = 0; level < depth && node instanceof Element; level += 1) {
        parts.push(elTagClass(node, 22));
        node = node.parentElement;
    }
    return parts.join('<') || 'none';
}

/**
 * Build Select2 `templateResult` DOM node showing clean alias/character name,
 * optional muted original author title, group pill, and optional `当前编辑` badge.
 * @param {any} state
 * @param {{ showGroupPill: boolean, showEditingBadge?: boolean }} opts
 */
function renderSelect2OptionResult(state, { showGroupPill, showEditingBadge = false }, snapshot = null) {
    if (!state.id) return state.text; // placeholder or optgroup header
    const realName = String(state.text ?? '').trim();
    const meta = _latestClassification?.byName?.get(realName);
    if (!meta) return state.text;

    const $ = globalThis.jQuery;
    if (!$) return state.text;

    const { primaryTitle, subtitle } = dropdownTitleMeta(meta);
    const hasCustomGroups = (_latestClassification?.customGroups?.length || 0) > 0;
    // Mirror rows never carry the 当前编辑 badge, even if Select2 re-renders them.
    const isMirrorRow = Boolean(state.element?.closest?.('li.wbo-dd-global-mirror'));
    const isEditing = !isMirrorRow && showEditingBadge && realName === (snapshot ? snapshot.editing : editingWorldForRender());
    const editingBadge = isEditing
        ? '<span class="wbo-s2-badge is-editing" data-wbo-ui="1" data-wbo-editing-badge="1">当前编辑</span>'
        : '';
    // The ordinary editor dropdown marks books that are already mounted as globals.
    const globalBadge = showEditingBadge && !snapshot?.inGlobalSection && (snapshot?.mounted || mountedGlobalsForRender()).has(realName)
        ? '<span class="wbo-s2-badge is-global" data-wbo-ui="1" data-wbo-global-badge="1">已全局</span>'
        : '';
    const groupBadge = showGroupPill && (hasCustomGroups || meta.isInCharGroup)
        ? `<span class="wbo-s2-badge${meta.isInCharGroup ? ' is-char' : ''}" title="${escHtml(bookGroupLabel(meta))}">${escHtml(bookGroupLabel(meta))}</span>`
        : '';
        const subHtml = subtitle
        ? `<span class="wbo-s2-sub" data-wbo-book-label="${escHtml(subtitle)}" title="${escHtml(meta.realName)}">${escHtml(subtitle)}</span>`
        : '';
    const isPinned = Boolean(meta.isPinned);
        const pinBtnHtml = `<button type="button" class="wbo-s2-pin-btn${isPinned ? ' is-pinned' : ''}" data-pin-world="${escHtml(meta.realName)}" title="${isPinned ? '取消收藏' : '收藏世界书'}" aria-pressed="${isPinned ? 'true' : 'false'}"><svg width="14" height="14" viewBox="0 0 24 24" fill="${isPinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z"/></svg></button>`;

    const html = `
        <span class="wbo-s2-item${subtitle ? ' wbo-s2-char-row' : ''}" data-wbo-world="${escHtml(meta.realName)}" title="${escHtml(meta.realName)}">
            <span class="wbo-s2-main">
                <span class="wbo-s2-title">${escHtml(primaryTitle)}</span>
                ${subHtml}
            </span>
            <span class="wbo-s2-right">
                ${groupBadge}
                ${editingBadge}
                ${globalBadge}
                ${pinBtnHtml}
            </span>
        </span>
    `;
    return snapshot ? html : $(html);
}

/**
 * Build a map of `worldName -> String(index)` from authoritative SillyTavern
 * `world_names` (never from DOM-only fallback when options may be detached).
 * @returns {Map<string, string>}
 */
function getLiveWorldIndexMap() {
    const ctx = getHostContext();
    let liveList = null;
    if (typeof ctx?.getWorldInfoNames === 'function') {
        const arr = ctx.getWorldInfoNames();
        if (Array.isArray(arr) && arr.length > 0) liveList = arr;
    }
    if (!liveList && Array.isArray(ctx?.world_names) && ctx.world_names.length > 0) {
        liveList = ctx.world_names;
    }
    if (!liveList) {
        const probe = '__wbo_live_probe__';
        const probed = getWorldNames([probe]);
        if (Array.isArray(probed) && probed.length > 0 && !probed.includes(probe)) {
            liveList = probed;
        }
    }
    const map = new Map();
    if (Array.isArray(liveList)) {
        liveList.forEach((name, idx) => {
            const clean = String(name ?? '').trim();
            if (clean && !map.has(clean)) map.set(clean, String(idx));
        });
    }
    return map;
}

/**
 * Re-sync `<option>.value` on attached options and detached map entries against
 * live `world_names` indices and deduplicate stale duplicate `<option>`s.
 * @param {HTMLSelectElement} selectEl
 * @param {Map<string, HTMLOptionElement> | null} [detachedMap=null]
 */
function syncSelectOptionsWithLiveWorldNames(selectEl, detachedMap = null) {
    if (!(selectEl instanceof HTMLSelectElement)) return new Map();
    const liveIndexMap = getLiveWorldIndexMap();
    const byName = new Map();
    const currentSelectedVal = selectEl.value;
    let clearedSelectedStale = false;
    const optionList = selectEl.options ? Array.from(selectEl.options) : Array.from(selectEl.querySelectorAll('option'));
    for (const opt of optionList) {
        if (opt.value === '') continue;
        const name = (opt.textContent || '').trim();
        if (!name) continue;
        const liveVal = liveIndexMap.get(name);
        if (liveIndexMap.size > 0 && liveVal === undefined) {
            if (opt.selected || (currentSelectedVal !== '' && opt.value === currentSelectedVal)) {
                opt.selected = false;
                clearedSelectedStale = true;
                if (selectEl.id === 'world_editor_select' && _currentlyEditingWorld === name) {
                    _currentlyEditingWorld = null;
                    _pendingClearedEditingWorld = true;
                }
            }
            opt.remove();
            continue;
        }
        if (liveVal !== undefined && opt.value !== liveVal) {
            opt.value = liveVal;
        }
        const prev = byName.get(name);
        if (prev) {
            if (opt.selected && !prev.selected) {
                prev.remove();
                byName.set(name, opt);
            } else {
                opt.remove();
            }
        } else {
            byName.set(name, opt);
        }
    }
    if (clearedSelectedStale && !selectEl.multiple) {
        selectEl.value = '';
    }
    if (detachedMap instanceof Map) {
        for (const [name, opt] of [...detachedMap.entries()]) {
            if (byName.has(name)) {
                detachedMap.delete(name);
                continue;
            }
            if (liveIndexMap.size > 0) {
                const liveVal = liveIndexMap.get(name);
                if (liveVal === undefined) {
                    detachedMap.delete(name);
                } else if (opt && opt.value !== liveVal) {
                    opt.value = liveVal;
                }
            }
        }
    }
    return byName;
}

/**
 * Patch an already-initialized Select2 instance's options IN PLACE without ever
 * calling `select2('destroy')`! This preserves native Select2 DOM, theme arrows,
 * and compatibility with other extensions with zero artifacts or flicker.
 * @param {any} $select
 * @param {Record<string, any>} patch
 * @returns {boolean} true if patched in place
 */
const _originalSelect2Options = new WeakMap();

function patchExistingSelect2InPlace($select, patch) {
    try {
        const inst = $select?.data?.('select2');
        const optsObj = inst?.options?.options;
        if (!optsObj || typeof optsObj !== 'object') return false;
        let originals = _originalSelect2Options.get(inst);
        if (!originals) {
            originals = new Map();
            _originalSelect2Options.set(inst, originals);
        }
        for (const [key, value] of Object.entries(patch)) {
            const prior = originals.get(key);
            if (!prior || optsObj[key] !== prior.applied) {
                originals.set(key, { own: Object.hasOwn(optsObj, key), value: optsObj[key], applied: value });
            } else prior.applied = value;
            optsObj[key] = value;
        }
        return true;
    } catch {
        return false;
    }
}

function isCurrentSelect2Patch($select) {
    const instance = $select?.data?.('select2');
    const originals = _originalSelect2Options.get(instance);
    return Boolean(originals?.size && [...originals].every(([key, value]) => instance.options?.options?.[key] === value.applied));
}

function restoreSelect2Options($select) {
    const inst = $select?.data?.('select2');
    const originals = _originalSelect2Options.get(inst);
    const options = inst?.options?.options;
    if (!originals || !options) return;
    for (const [key, original] of originals) {
        if (options[key] !== original.applied) continue;
        if (original.own) options[key] = original.value;
        else delete options[key];
    }
    _originalSelect2Options.delete(inst);
}

const MOBILE_TRIGGER_ID = 'wbo-mobile-editor-trigger';

const MOBILE_PICKER_OVERLAY_ID = 'wbo-mobile-picker-overlay';

/**
 * 统一限高：用户选 3 组，就只显示"顶部固定块 + 3 整行分组 + 一点点露出"。
 * 关键点（2026-11-30 真机）：行高必须**在布局稳定后**量，否则会量到 31 而真实是 45，
 * 结果 208px 里塞了 6 行；另外 `wbo-mp-bare-sec`（当前角色/已全局）要单独计入预算，
 * 否则有挂载时会显得过短、影响选择。
 */
/**
 * 诊断「一点开原生全局框就进入搜索」（用户 2026-11-30 手机端反馈）：
 * 打开后 250ms 记录 activeElement 是谁、是否是搜索输入框、搜索值是否非空。
 * 只记标签/类名/长度，不记任何搜索内容。
 */
/** 让开"自动进入搜索"：把焦点从原生搜索框/我们自己的搜索框上撤下来，避免软键盘自动弹出。 */
/**
 * 我方选择器打开期间，把原生 select2 的搜索框设成 readonly + inputmode=none：
 * 这样即使 ST 自己把焦点塞进去，也不会弹软键盘（用户 2026-11-30 反馈"点进全局就出输入法"）。
 * 返回恢复函数，关闭选择器时调用。
 */
/** @type {null | (() => void)} */
let _releaseNativeSearchLock = null;

function updateDropdownInstance(instance, fields) {
    const snapshots = _diag.dropdownInstances ??= {};
    snapshots[instance] = { ...snapshots[instance], ...fields, at: Date.now() };
}

function syncMobileEditorTriggerLabel() {
    const trigger = document.getElementById(MOBILE_TRIGGER_ID);
    const selectEl = document.getElementById('world_editor_select');
    if (!(trigger instanceof HTMLElement) || !(selectEl instanceof HTMLSelectElement)) return;
    const selectedOpt = selectEl.selectedOptions?.[0];
    const isSelected = Boolean(selectedOpt && selectedOpt.value !== '');
    const realName = isSelected ? (selectedOpt.textContent || '').trim() : '';
    const meta = realName ? _latestClassification?.byName?.get(realName) : null;
    const rawPlaceholder = selectEl.querySelector('option[value=""]')?.textContent?.trim() || '--- 选择以编辑 ---';
    const placeholderText = rawPlaceholder.replace(/^\s*[-—–]+\s*|\s*[-—–]+\s*$/g, '').trim() || rawPlaceholder;
    const label = isSelected ? (meta?.primaryTitle || realName) : placeholderText;

    const textSpan = trigger.querySelector('.wbo-mobile-trigger-text');
    if (textSpan) textSpan.textContent = label;
    trigger.classList.toggle('is-placeholder', !isSelected);
}

/**
 * Check whether a pointer/mouse event's viewport coordinates fall inside a visible element's rect.
 * Used when a full-screen `.wbo-mp-backdrop` intercepts `pointerdown` right over the trigger button.
 * @param {Event | null | undefined} ev
 * @param {Element | null | undefined} el
 */
function isPointInsideElementRect(ev, el) {
    if (!(el instanceof Element)) return false;
    const x = ev?.clientX;
    const y = ev?.clientY;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const rect = el.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0 && rect.height > 0)) return false;
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

/**
 * Consume a recent `wboDismissedTapAt` marker set by `onGlobalDismiss` when a `pointerdown`
 * on `.wbo-mp-backdrop` over `triggerEl` closed the overlay right before the synthesized `click`.
 * @param {HTMLElement | null | undefined} triggerEl
 * @param {number} [windowMs]
 */
function consumeRecentDismissedTap(triggerEl, windowMs = 600) {
    if (!(triggerEl instanceof HTMLElement)) return false;
    const ts = Number(triggerEl.dataset.wboDismissedTapAt || 0);
    delete triggerEl.dataset.wboDismissedTapAt;
    return ts > 0 && Date.now() - ts < windowMs;
}

const editorBoundShells = new WeakSet();

function getBoundEditorDisplay(selectEl) {
    if (!selectEl) return null;
    const container = globalThis.jQuery?.(selectEl)?.data?.('select2')?.$container?.[0];
    if (!container?.isConnected) return null;
    editorBoundShells.add(container);
    return container;
}

// Measure the actual host display, not a sibling that a filter button can displace.
function getEditorHostLayout(selectEl) {
    const bound = getBoundEditorDisplay(selectEl);
    const display = bound || selectEl;
    const row = display?.parentElement || selectEl?.parentElement;
    const width = display?.getBoundingClientRect?.().width || 0;
    const rowWidth = row?.getBoundingClientRect?.().width || row?.clientWidth || 0;
    const authoredWidth = display?.style?.width || '';
    const wide = (authoredWidth.endsWith('%') && parseFloat(authoredWidth) >= 75)
        || (rowWidth > 0 && width / rowWidth >= .75);
    return { bound, display, row, wide };
}

function getEditorSelect2Copies(selectEl, bound, scope) {
    const labelId = bound?.querySelector('.select2-selection__rendered')?.id;
    const expected = `select2-${selectEl.id}`;
    return [...(scope?.querySelectorAll('.select2-container') || [])].filter((shell) => {
        if (shell === bound) return false;
        if (editorBoundShells.has(shell)) return true;
        const label = shell.querySelector('.select2-selection__rendered')?.id;
        return Boolean(label && (label === labelId || label === expected + '-container'))
            || [...shell.querySelectorAll('[aria-controls], [aria-owns]')].some((node) =>
                node.getAttribute('aria-controls') === expected + '-results' || node.getAttribute('aria-owns') === expected + '-results');
    });
}

const editorEntrypointIds = new WeakMap();

let editorEntrypointSequence = 0;

function readEditorEntrypoints() {
    const select = document.getElementById('world_editor_select');
    if (!select) return null;
    const bound = getBoundEditorDisplay(select);
    const identity = (node) => {
        if (!editorEntrypointIds.has(node)) editorEntrypointIds.set(node, ++editorEntrypointSequence);
        return editorEntrypointIds.get(node);
    };
    const describe = (el) => {
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        const hit = rect.width > 0 && rect.height > 0
            ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
        const parents = [];
        for (let node = el.parentElement; node && parents.length < 6; node = node.parentElement) {
            parents.push({ identity: identity(node), node: node.id ? '#' + node.id : node.tagName.toLowerCase(),
                classes: node.classList.length ? hashDiagLabel([...node.classList].join(' ')) : null });
        }
        const label = el.querySelector('.select2-selection__rendered')?.id;
        return {
            identity: identity(el), tag: el.tagName.toLowerCase(), id: el.id || null, parents,
            bindingLabel: label ? hashDiagLabel(label) : null, role: el.getAttribute('role'),
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            visible: !el.matches('.select2-hidden-accessible') && getComputedStyle(el).visibility === 'visible'
                && rect.width > 0 && rect.height > 0,
            clickable: Boolean(hit && el.contains(hit)),
            hit: hit ? { identity: identity(hit), tag: hit.tagName.toLowerCase(), role: hit.getAttribute('role') } : null,
        };
    };
    const scope = select.closest('#world_popup');
    const copies = getEditorSelect2Copies(select, bound, scope);
    const trigger = document.getElementById(MOBILE_TRIGGER_ID);
    const seen = new Set([select, bound, trigger, ...copies]);
    const candidates = [...(scope?.querySelectorAll('select, .select2-container, [role="combobox"]') || [])]
        .filter((node) => !seen.has(node) && !node.parentElement.closest('.select2-container, .world_entry, #world_popup_entries_list, .select2-dropdown'))
        .slice(0, 20);
    return {
        native: describe(select), boundSelect2: describe(bound), sameSelect: Boolean(bound),
        wbo: describe(trigger), otherSelect2: copies.map(describe), candidates: candidates.map(describe),
    };
}

// Mobile editor picker sheet extracted to ./native-filter/mobile-editor-picker.js
function setCloseMobileEditorPicker(fn) { _closeMobileEditorPicker = fn; }

function setIsApplying(value) { _isApplying = value; }

function setPendingClearedEditingWorld(value) { _pendingClearedEditingWorld = value; }

/**
 * Build grouped section metadata for any `<select>` popup based on its live `<option>`s.
 * Optionally pins currently selected options (`已选附加书`) and hoists the current character's
 * own books bare at the top (without a `当前角色` wrapper).
 *
 * @param {HTMLSelectElement} selectEl
 * @param {{ currentAvatar?: string | null, prioritizeCharGroup?: boolean, pinSelectedSection?: boolean, preserveNames?: Set<string> }} [opts]
 */
const _popupGroupedCache = new WeakMap();

function buildPopupGroupedSections(
    selectEl,
    { currentAvatar = null, prioritizeCharGroup = false, pinSelectedSection = false, nameFromValue = false, preserveNames = null, candidateSource = null } = {},
) {
    const directory = candidateSource?.();
    const opts = directory || selectEl.options || selectEl.querySelectorAll('option');
    const selectedValue = selectEl.value;
    const optLen = opts.length;
    const firstOpt = optLen > 0 ? opts[0] : null;
    const lastOpt = optLen > 0 ? opts[optLen - 1] : null;
    const cacheable = !pinSelectedSection && !preserveNames;
    const cacheKey = cacheable
        ? `${optLen}|${selectEl.value || ''}|${firstOpt?.value || ''}|${lastOpt?.value || ''}|${currentAvatar || ''}|${prioritizeCharGroup ? 1 : 0}|${nameFromValue ? 1 : 0}|${_latestSettings?.showCharBooks ? 1 : 0}`
        : '';
    if (cacheable) {
        const cached = _popupGroupedCache.get(selectEl);
        if (cached && cached.cls === _latestClassification && cached.directory === directory && cached.key === cacheKey) {
            return cached.result;
        }
    }

    const optByRealName = new Map();
    const byName = _latestClassification?.byName;
    const showChar = Boolean(_latestSettings?.showCharBooks);
    for (let i = 0; i < optLen; i++) {
        const opt = directory ? { value: opts[i], textContent: opts[i], selected: opts[i] === selectedValue } : opts[i];
        if (!opt || opt.value === '') continue;
        // WHY: Current-role and active-global workbench books must survive this filter before promotion.
        const hiddenOrdinaryChar = !opt.selected && !showChar
            && byName?.get(opt.value)?.isInCharGroup
            && !preserveNames?.has(opt.value);
        if (nameFromValue && (opt.disabled || hiddenOrdinaryChar)) continue;
        const realName = nameFromValue
            ? opt.value
            : (opt.getAttribute?.('data-wbo-real-name') || opt.dataset?.wboRealName || opt.textContent || '').trim();
        if (isInternalPluginWorldbook(realName) && !opt.selected) continue;
        if (realName && !optByRealName.has(realName)) {
            optByRealName.set(realName, opt);
        }
    }

    /** @type {Array<{ realName: string, primaryTitle: string, subtitle: string, searchableText: string, value: string, selected: boolean, isPinned?: boolean }>} */
    const bareBooks = [];
    /** @type {Array<{ id: string, name: string, color: string, books: Array<{ realName: string, primaryTitle: string, subtitle: string, searchableText: string, value: string, selected: boolean, isPinned?: boolean }> }>} */
    const sections = [];
    const placed = new Set();

    // For multi-select (e.g. Extra Worldbooks), pin already-selected books right at the very top!
    if (pinSelectedSection) {
        const selectedBooks = [];
        for (const [realName, opt] of optByRealName.entries()) {
            if (!opt.selected) continue;
            const meta = _latestClassification?.byName?.get(realName);
            placed.add(realName);
            selectedBooks.push({
                realName,
                primaryTitle: meta?.primaryTitle || realName,
                subtitle: meta?.subtitle || '',
                searchableText: meta?.searchableText || realName.toLowerCase(),
                value: opt.value,
                selected: true,
                isPinned: Boolean(meta?.isPinned),
            });
        }
        if (selectedBooks.length > 0) {
            selectedBooks.sort((a, b) => {
                const pa = _latestClassification?.byName?.get(a.realName)?.isPinned ? 1 : 0;
                const pb = _latestClassification?.byName?.get(b.realName)?.isPinned ? 1 : 0;
                if (pa !== pb) return pb - pa;
                return compareZhCn(a.primaryTitle, b.primaryTitle);
            });
            sections.push({
                id: '__selected_extras__',
                name: '已选附加书',
                color: '#4c6ef5',
                books: selectedBooks,
            });
        }
    }

    if (currentAvatar) {
        for (const [realName, opt] of optByRealName.entries()) {
            if (placed.has(realName)) continue;
            const meta = _latestClassification?.byName?.get(realName);
            const belongsToCurrent = Boolean(
                meta?.charOwners?.some((o) => o.avatar === currentAvatar),
            );
            if (belongsToCurrent) {
                placed.add(realName);
                bareBooks.push({
                    realName,
                    primaryTitle: meta?.primaryTitle || realName,
                    subtitle: meta?.subtitle || '',
                    searchableText: meta?.searchableText || realName.toLowerCase(),
                    value: opt.value,
                    selected: opt.selected,
                    isPinned: Boolean(meta?.isPinned),
                });
            }
        }
        if (bareBooks.length > 1) {
            bareBooks.sort((a, b) => {
                const pa = _latestClassification?.byName?.get(a.realName)?.isPinned ? 1 : 0;
                const pb = _latestClassification?.byName?.get(b.realName)?.isPinned ? 1 : 0;
                if (pa !== pb) return pb - pa;
                return compareZhCn(a.primaryTitle, b.primaryTitle);
            });
        }
    }

    let baseOrdered = orderSectionsForExternalDropdown(_latestClassification?.orderedSections || []);
    if (prioritizeCharGroup) {
        // For Primary worldbook binding: place `角色世界书` at top while keeping `未分组` last
        baseOrdered = orderSectionsForExternalDropdown(
            [...baseOrdered].sort((a, b) => {
                if (a.id === SPECIAL_GROUPS.CHARACTER && b.id !== SPECIAL_GROUPS.CHARACTER) return -1;
                if (b.id === SPECIAL_GROUPS.CHARACTER && a.id !== SPECIAL_GROUPS.CHARACTER) return 1;
                return 0;
            }),
        );
    }

    for (const sec of baseOrdered) {
        const books = [];
        for (const b of sec.books || []) {
            if (placed.has(b.realName)) continue;
            const opt = optByRealName.get(b.realName);
            if (!opt) continue;
            placed.add(b.realName);
            books.push({
                realName: b.realName,
                primaryTitle: b.primaryTitle || b.realName,
                subtitle: b.subtitle || '',
                searchableText: b.searchableText || b.realName.toLowerCase(),
                value: opt.value,
                selected: opt.selected,
                isPinned: Boolean(b.isPinned),
            });
        }
        if (books.length > 0) {
            books.sort((a, b) => {
                const pa = _latestClassification?.byName?.get(a.realName)?.isPinned ? 1 : 0;
                const pb = _latestClassification?.byName?.get(b.realName)?.isPinned ? 1 : 0;
                if (pa !== pb) return pb - pa;
                return 0;
            });
            sections.push({
                id: sec.id,
                name: groupLabel(sec.id, sec.name),
                color: sec.color || '#8c99a6',
                books,
            });
        }
    }

    // Any remaining options not in classification
    const leftovers = [];
    for (const [realName, opt] of optByRealName.entries()) {
        if (placed.has(realName)) continue;
        leftovers.push({
            realName,
            primaryTitle: realName,
            subtitle: '',
            searchableText: realName.toLowerCase(),
            value: opt.value,
            selected: opt.selected,
        });
    }
    if (leftovers.length > 0) {
        sections.push({
            id: '__other__',
            name: '其他',
            color: '#8c99a6',
            books: leftovers,
        });
    }

    const result = { bareBooks, sections, optByRealName };
    if (cacheable) {
        _popupGroupedCache.set(selectEl, { cls: _latestClassification, key: cacheKey, directory, result });
    }
    return result;
}

/** @type {MutationObserver | null} */
let _openDropdownResultsObserver = null;

/** @type {(() => void) | null} */
let _openDropdownCleanup = null;

/**
 * Clean up any temporary interactive controls attached to an open `#world_editor_select`
 * Select2 dropdown (zero DOM left behind once closed!).
 */
// Desktop ordinary Select2 editor dropdown enhancer extracted to ./native-filter/editor-dropdown.js
function setOpenDropdownResultsObserver(value) { _openDropdownResultsObserver = value; }

function setOpenDropdownCleanup(value) { _openDropdownCleanup = value; }

function setReleaseNativeSearchLock(value) { _releaseNativeSearchLock = value; }

/** @type {Map<HTMLSelectElement, () => void>} */
/** Global dropdown cleanup, keyed by dropdownEl (239-barhome); cleanup carries selectEl for close lookup. */
const _openGlobalDropdownCleanups = new Map();

/** Stable per-instance id for clone bar scroll memory. */
let _globalSelectInstanceSeq = 0;

/** @type {string} */
let _activeGlobalPillId = SPECIAL_GROUPS.ALL;

/** Pill the user last picked in this page session; the dropdown reopens there. */
let _sessionGlobalPillId = null;

function cleanupOpenGlobalDropdown(selectEl = null) {
    if (selectEl) {
        const dropdownEl = resolveDropdownNode(globalThis.jQuery?.(selectEl)?.data('select2')?.$dropdown?.[0] || null);
        let key = dropdownEl;
        let cleanup = key ? _openGlobalDropdownCleanups.get(key) : null;
        if (!cleanup) {
            for (const [candidateKey, candidate] of _openGlobalDropdownCleanups) {
                if (candidate?.selectEl === selectEl) {
                    key = candidateKey;
                    cleanup = candidate;
                    break;
                }
            }
        }
        if (cleanup) {
            try { cleanup(); } catch { /* ignore */ }
            _openGlobalDropdownCleanups.delete(key);
        }
        return;
    }
    for (const [key, cleanup] of [..._openGlobalDropdownCleanups]) {
        try { cleanup(); } catch { /* ignore */ }
        _openGlobalDropdownCleanups.delete(key);
    }
    // Orphan bars from an interrupted open have no owner left; remove them only in the "all" path.
    document.querySelectorAll('.wbo-global-dd-bar').forEach((el) => el.remove());
}

// Primary & cloned global Select2 dropdown enhancer extracted to ./native-filter/global-dropdown.js
function nextDropdownHostSeq() { return ++_dropdownHostSeq; }

function nextGlobalSelectInstanceId() { return ++_globalSelectInstanceSeq; }

function setActiveGlobalPillId(value) { _activeGlobalPillId = value; }

function setSessionGlobalPillId(value) { _sessionGlobalPillId = value; }

/** @type {WeakMap<HTMLElement, MutationObserver>} */
let _observersActive = false;

let _enhancedSearchKeyboardIntent = false;

const _containerObserverMap = new WeakMap();

const _activeEnhancedObservers = new Set();

function setLatestSettings(value) {
    _latestSettings = value;
    // Keep the raw classification untouched for the main panel. Only the rare
    // manually included/shallow character records need live-title projection.
    // This also makes debug reports and desktop extras consume the same metadata.
    const cls = _latestClassification;
    if (!value || !cls?.characterBooks?.length || value.charBookTitleMode === 'original') return;
    const replacements = new Map();
    for (const meta of cls.characterBooks) {
        if (meta.alias || meta.primaryTitle !== meta.realName || !meta.isInCharGroup) continue;
        const title = dropdownTitleMeta(meta, value);
        if (title.primaryTitle === meta.primaryTitle && title.subtitle === meta.subtitle) continue;
        replacements.set(meta.realName, { ...meta, primaryTitle: title.primaryTitle, subtitle: title.subtitle });
    }
    if (!replacements.size) return;
    const replace = book => replacements.get(book.realName) || book;
    const byName = new Map(cls.byName);
    for (const [name, meta] of replacements) byName.set(name, meta);
    _latestClassification = {
        ...cls, byName,
        characterBooks: cls.characterBooks.map(replace),
        pinnedBooks: cls.pinnedBooks?.map(replace) || [],
        customGroups: cls.customGroups,
        orderedSections: cls.orderedSections?.map(sec => sec.id === SPECIAL_GROUPS.CHARACTER
            ? { ...sec, books: sec.books.map(replace) } : sec) || [],
    };
}
function setLatestClassification(value) { _latestClassification = value; }
function setEditingWorldValue(value) { _currentlyEditingWorld = value; }
// Route keyboard clear through the existing single-pass native clear click
// handler. Select2 4.0.x otherwise emits one change per selected chip.
function onGlobalKeyboardClear(event) {
    if (!_observersActive || event.isComposing || event.repeat || event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const selection = target.closest('#WIMultiSelector .select2-selection--multiple');
    if (!selection) return;
    const clear = selection.querySelector('.select2-selection__clear');
    if (!clear) return;
    const sel = getGlobalSelectEls().find(el => globalThis.jQuery?.(el).data('select2')?.$selection?.[0] === selection);
    const inst = sel && globalThis.jQuery(sel).data('select2');
    if (!inst || sel.disabled || inst.isOpen?.() || !selection.getClientRects().length) return;
    const onClear = clear.contains(target);
    const onSearch = target.matches('input,textarea,[contenteditable="true"]');
    // Backspace in the inline search retains Select2's single-chip deletion.
    const activate = onClear && ['Enter', ' ', 'Delete', 'Backspace'].includes(event.key)
        || event.key === 'Delete' && (!onSearch || !target.value)
        || event.key === 'Backspace' && !onSearch;
    if (!activate) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clear.click();
}
function setObserversActive(value) {
    if (_observersActive === value) return;
    _observersActive = value;
    if (typeof document === 'undefined') return;
    if (value) document.addEventListener?.('keydown', onGlobalKeyboardClear, true);
    else document.removeEventListener?.('keydown', onGlobalKeyboardClear, true);
}
function setEnhancedSearchKeyboardIntent(value) { _enhancedSearchKeyboardIntent = value; }
function setEditorSelectObserver(value) { _editorSelectObserver = value; }
function setSharedPopoverOpening(value) { sharedPopoverOpening = value; }

// The entry supplies commands that need the full observer and editor lifecycle.
// Live bindings keep submodules independent of the entry and preserve callback identity.
let PLUGIN_VERSION;
let bindSelect2PinHandlers;
let enhanceCustomDropdownPopover;
let ensureEditorOptionAttached;
let flushPinDirtyOnClose;
let isEnhancedScriptActive;
let notePickerOpenFocus;
let releaseGlobalSearchFocusOnce;
let releaseSearchFocusOnOpen;
let rememberDropdownPill;
let setCurrentlyEditingWorld;
let syncEditorBeforeOpen;
let syncSplitGlobalSearch;
let toggleWorldPinFromNative;

function bindNativeFilterActions(actions) {
    ({
        PLUGIN_VERSION,
        bindSelect2PinHandlers,
        enhanceCustomDropdownPopover,
        ensureEditorOptionAttached,
        flushPinDirtyOnClose,
        isEnhancedScriptActive,
        notePickerOpenFocus,
        releaseGlobalSearchFocusOnce,
        releaseSearchFocusOnOpen,
        rememberDropdownPill,
        setCurrentlyEditingWorld,
        syncEditorBeforeOpen,
        syncSplitGlobalSearch,
        toggleWorldPinFromNative,
    } = actions);
}

export {
    ACTIVE_GLOBAL_SECTION_ID,
    DROPDOWN_LOG_MAX,
    ENHANCED_POPOVER_SELECTORS,
    ENHANCED_STYLE_SELECTOR,
    MOBILE_PICKER_OVERLAY_ID,
    MOBILE_TRIGGER_ID,
    NATIVE_ACTION_HINT,
    NATIVE_ACTION_TEXT,
    NATIVE_WB_AREA_SELECTOR,
    PLUGIN_VERSION,
    SEARCH_MATCHES_GROUP_ID,
    _activeEnhancedObservers,
    _activeGlobalPillId,
    _activeGlobalSyncDisposers,
    _closeMobileEditorPicker,
    _containerObserverMap,
    _currentlyEditingWorld,
    _diag,
    _dropdownOpenLog,
    _duplicateGlobalDetached,
    _editorDetachedMap,
    _editorSelectObserver,
    _enhancedSearchKeyboardIntent,
    _globalDetachedMap,
    _isApplying,
    _latestClassification,
    _latestSettings,
    _observersActive,
    _openCustomPickerClosers,
    _openDropdownCleanup,
    _openDropdownResultsObserver,
    _openGlobalDropdownCleanups,
    _pendingClearedEditingWorld,
    _pendingSearchTimers,
    _releaseNativeSearchLock,
    _sessionGlobalPillId,
    bindDrawerSafeBubbleGuard,
    bindNativeFilterActions,
    bindSelect2PinHandlers,
    buildPopupGroupedSections,
    cleanupOpenGlobalDropdown,
    cleanupStaleEnhancedArtifacts,
    clearPendingSearchTimers,
    closeAllOpenWorldDropdowns,
    consumePickerDismissClick,
    consumeRecentDismissedTap,
    currentChatCharName,
    customSelect2Matcher,
    describeDiagTarget,
    detectEnhancedPopoverRole,
    detectEnhancedScriptSignals,
    diagNow,
    editingWorldForRender,
    elChainText,
    elTagClass,
    enhanceCustomDropdownPopover,
    ensureEditorOptionAttached,
    ensureSelect2RowsHavePinBtn,
    escHtml,
    findMetaByAnyName,
    flushPinDirtyOnClose,
    getBoundEditorDisplay,
    getEditorHostLayout,
    getDetachedWorldNames,
    getEditorSelect2Copies,
    getEnhancedOptionNodes,
    getEnhancedPopoverOptionText,
    getGlobalSelectEls,
    getLiveWorldIndexMap,
    getPrimaryGlobalSelectEl,
    hasCompatibleDropdownScript,
    hashDiagLabel,
    invalidateScriptTreesCache,
    isEnhancedScriptActive,
    isGlobalSelectElement,
    isNativeMobileSelectMode,
    isPointInsideElementRect,
    isSelectElement,
    isTabletViewport,
    markPickerDismissTap,
    matchKnownWorldName,
    matchesGlobalDropdownGroup,
    mountedGlobalsForRender,
    nextDropdownHostSeq,
    nextGlobalSelectInstanceId,
    notePickerOpenFocus,
    patchExistingSelect2InPlace,
    readEditorEntrypoints,
    releaseGlobalSearchFocusOnce,
    releaseSearchFocusOnOpen,
    rememberDropdownPill,
    renderSelect2OptionResult,
    resolveEnhancedRowMeta,
    restoreSelect2Options,
    isCurrentSelect2Patch,
    setActiveGlobalPillId,
    setCloseMobileEditorPicker,
    setCurrentlyEditingWorld,
    setEditingWorldValue,
    setEditorSelectObserver,
    setEnhancedSearchKeyboardIntent,
    setIsApplying,
    setLatestClassification,
    setLatestSettings,
    setObserversActive,
    setOpenDropdownCleanup,
    setOpenDropdownResultsObserver,
    setPendingClearedEditingWorld,
    setReleaseNativeSearchLock,
    setSessionGlobalPillId,
    setSharedPopoverOpening,
    syncEditorBeforeOpen,
    syncEnhancedPinButton,
    syncEnhancedWorldOptionTitle,
    syncMobileEditorTriggerLabel,
    syncSelectOptionsWithLiveWorldNames,
    syncSplitGlobalSearch,
    toggleWorldPinFromNative,
    unbindDrawerSafeBubbleGuard,
    updateDropdownInstance,
};
