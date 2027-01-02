import { createSharedThemeObserver } from '../core/theme-observer.js';
/** Optional diagnostic sampling. Native host guards live outside this module. */

import {
    NATIVE_WB_AREA_SELECTOR,
    PLUGIN_VERSION,
    _diag,
    _dropdownOpenLog,
    _editorDetachedMap,
    _globalDetachedMap,
    _latestClassification,
    _latestSettings,
    describeDiagTarget,
    diagNow,
    elChainText,
    elTagClass,
    getDetachedWorldNames,
    getLiveWorldIndexMap,
    hasCompatibleDropdownScript,
    hashDiagLabel,
} from './runtime-state.js';
import { getHostContext, getPowerUserSettings, isTauriTavern } from '../host.js';
import { _foreignGroupingStats } from './foreign-grouper.js';
import { readCrumbs } from '../core/crumbs.js';
import { getEffectiveHiddenGroupIds } from '../core.js';
import { readBookSwitchTimings, readFoldGestureTraces } from '../diag-trace.js';

import { isDiagnosticCaptureEnabled } from '../core/diag-proxy.js';
import { recordDropdownSnapshot } from './dropdown-bar.js';
import { isOwnUiElement, nativeActionLike } from './live-select-runtime.js';

let pickerSequence = 0;
export function beginPickerGesture(entry, action) {
    if (!isDiagnosticCaptureEnabled()) return;
    const record = { id: ++pickerSequence, entry, action, changes: 0, host: 'unknown', generation: 0, identity: 'pending', path: 'control' };
    const history = _diag.pickerGestures ??= [];
    history.push(record);
    if (history.length > 16) history.shift();
    return record;
}

function diagPathLength(event) {
    try {
        return typeof event?.composedPath === 'function' ? event.composedPath().length : -1;
    } catch { return -1; }
}

/**
 * Last rendered head layout, kept after the dropdown closes.
 * A user typically exports the report AFTER closing the dropdown, and at that moment `groupOrder`
 * / `sticky` are empty — which is exactly how four R-01 reports ended up proving nothing.
 */
const _stickyProbe = { at: '', scrollTop: 0, heads: [], listTop: 0 };

/**
 * 页面级报错环形缓冲。老 WebView / 套壳浏览器里，插件的脚本可能整段起不来，
 * 唯一能留下的证据就是 window 上的 error / unhandledrejection —— 只存前 300 字，不含正文。
 */
export const _errorLog = [];

export function installErrorCapture({ signal = null } = {}) {
    if (typeof globalThis.addEventListener !== 'function' || _errorLog.__installed) return;
    _errorLog.__installed = true;
    const push = (kind, text) => {
        const message = sanitizeDiagText(String(text == null ? '' : text).slice(0, 300));
        if (!message) return;
        _errorLog.push({ kind, message });
        if (_errorLog.length > 20) _errorLog.shift();
    };
    // 走调用方的生命周期（AGENTS §21）：`onDisable` 之后这两个监听必须一起消失。
    const options = signal ? { signal } : undefined;
    globalThis.addEventListener('error', (event) => {
        push('error', event?.message || event?.error?.message || '');
    }, options);
    globalThis.addEventListener('unhandledrejection', (event) => {
        const reason = event?.reason;
        push('rejection', (reason && (reason.message || reason.stack)) || reason || '');
    }, options);
    if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', () => {
            _errorLog.__installed = false;
        }, { once: true });
    }
}

/**
 * @param {string} scope e.g. 'global' | 'editor'
 * @param {Element | null} list the scrollable results list
 */
export function recordStickyProbe(scope, list) {
    try {
        if (!(list instanceof HTMLElement)) return;
        const listTop = Math.round(list.getBoundingClientRect().top);
        _stickyProbe.at = scope;
        _stickyProbe.scrollTop = Math.round(list.scrollTop);
        _stickyProbe.listTop = listTop;
        _stickyProbe.heads = [...list.children]
            .filter((el) => el instanceof HTMLElement
                && el.matches('.select2-results__group, .wbo-global-heading-slot, .wbo-dd-group-head'))
            .filter((el) => el.getClientRects().length > 0)
            .slice(0, 8)
            .map((el) => {
                const id = el.getAttribute('data-wbo-dd-group')
                    || el.querySelector('[data-wbo-dd-group]')?.getAttribute('data-wbo-dd-group')
                    || '?';
                const offset = Math.round(el.getBoundingClientRect().top - listTop);
                return `${id}:${getComputedStyle(el).position}:${offset}`;
            });
    } catch { /* ignore */ }
}

/**
 * `left,top,widthxheight` of an element. Comparing the value taken on pointerdown with the one on
 * pointerup tells whether the layout moved under the finger — on iOS/Tauri that alone cancels the
 * synthesized click, so a "dead" button is really a moved one.
 * @param {Element | null | undefined} el
 * @returns {string}
 */

function rectText(el) {
    try {
        const rect = el?.getBoundingClientRect?.();
        if (!rect) return '';
        return `${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.width)}x${Math.round(rect.height)}`;
    } catch { return ''; }
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number} largest axis delta in px, or -1 when either rect is missing
 */

function rectDelta(a, b) {
    try {
        const parse = (text) => String(text || '').split(',').map((part) => Number(String(part).split('x')[0]));
        const first = parse(a);
        const second = parse(b);
        if (first.length < 2 || second.length < 2 || !Number.isFinite(first[0]) || !Number.isFinite(second[0])) return -1;
        return Math.max(Math.abs(first[0] - second[0]), Math.abs(first[1] - second[1]));
    } catch { return -1; }
}


/**
 * Who receives a pointer at (x, y), and whether that is the button we care about.
 * @param {number} x
 * @param {number} y
 * @param {Element | null} owner
 * @returns {string} `tag.class:own|:self|:foreign|none|n/a|err`
 */

function describeHitAt(x, y, owner) {
    try {
        if (typeof document?.elementFromPoint !== 'function') return 'n/a';
        const hit = document.elementFromPoint(x, y);
        if (!hit) return 'none';
        const owns = owner instanceof Element && (hit === owner || owner.contains(hit));
        return `${elTagClass(hit, 20)}${owns ? ':own' : (isOwnUiElement(hit) ? ':self' : ':foreign')}`;
    } catch { return 'err'; }
}

/**
 * Which entry row a click belongs to. `uid` is a host-side number, never a user text, and the index
 * is what lets a report say "the same row" or "another row".
 * @param {Element | null} el
 * @returns {{ uid: string, index: number } | null}
 */

export function rowRefOf(el) {
    try {
        if (!(el instanceof Element)) return null;
        const row = el.closest('.world_entry, [uid]');
        if (!(row instanceof Element)) return null;
        const list = row.parentElement;
        const siblings = list ? [...list.children] : [];
        return {
            uid: String(row.getAttribute?.('uid') ?? '').slice(0, 8) || '-',
            index: siblings.indexOf(row),
        };
    } catch { return null; }
}

/**
 * Identity of the whole entry set. A row count alone cannot tell "a row was replaced" from "nothing
 * happened"; the uid hash can.
 * @param {Element | null} list
 * @returns {{ count: number, firstUid: string, lastUid: string, hash: string }}
 */

export function rowSetFingerprint(list) {
    const result = { count: 0, firstUid: '-', lastUid: '-', hash: '-' };
    try {
        if (!(list instanceof Element)) return result;
        const uids = [...list.querySelectorAll('.world_entry')]
            .map((row) => String(row.getAttribute?.('uid') ?? ''));
        result.count = uids.length;
        result.firstUid = uids[0] || '-';
        result.lastUid = uids.length > 0 ? (uids[uids.length - 1] || '-') : '-';
        result.hash = hashDiagLabel(uids.join(','));
    } catch { /* ignore */ }
    return result;
}

/**
 * Pager state next to the entry list. SillyTavern paginates the entry list (25/50/100 per page), so
 * "rows stayed 25" can simply mean "the new entry is on page 2" — a report must say which it is.
 * @param {Element | null} list
 * @returns {Record<string, any>}
 */

function describePager(list) {
    const result = { present: false, page: -1, pageSize: -1, pages: -1, nextDisabled: null };
    try {
        if (typeof document === 'undefined') return result;
        const pager = document.querySelector('.paginationjs, .paginationjs-pages, [class*="pagination" i]');
        const sizeSelect = document.querySelector('.paginationjs-size-changer select, [class*="pagination" i] select');
        const active = document.querySelector('.paginationjs-pages .active, .paginationjs .active');
        const pageItems = document.querySelectorAll('.paginationjs-pages li, .paginationjs-pages a');
        const nextBtn = document.querySelector('.paginationjs-next');
        result.present = Boolean(pager);
        if (sizeSelect instanceof HTMLSelectElement) result.pageSize = Number(sizeSelect.value) || -1;
        if (active) result.page = Number(String(active.textContent || '').trim()) || -1;
        result.pages = pageItems.length > 0 ? pageItems.length : -1;
        if (nextBtn) {
            result.nextDisabled = nextBtn.classList.contains('disabled')
                || nextBtn.getAttribute('aria-disabled') === 'true';
        }
        result.rowsOnPage = list instanceof Element ? list.querySelectorAll('.world_entry').length : 0;
        // Right at the page size with a live "next" page = a duplicate may well be on the next page.
        result.atPageBoundary = Boolean(
            result.pageSize > 0 && result.rowsOnPage === result.pageSize && result.nextDisabled === false,
        );
    } catch { /* ignore */ }
    return result;
}

/**
 * Sizes of the two native selects plus the detached-option count. Sampled before and after a click:
 * the actions read their target book from these selects.
 * @returns {{ editor: number, global: number, detached: number }}
 */

function selectSizes() {
    const size = (id) => {
        const el = document.getElementById(id);
        return el instanceof HTMLSelectElement ? el.options.length : -1;
    };
    return { editor: size('world_editor_select'), global: size('world_info'), detached: getDetachedWorldNames().length };
}

/**
 * Entry count of the native list, using the same three-way fallback as everything else.
 * @returns {number}
 */

export function diagRowCount() {
    const list = document.getElementById('world_popup_entries_list');
    if (!list) return -1;
    const uid = list.querySelectorAll('.world_entry[uid]').length;
    return uid || list.querySelectorAll('.world_entry').length || list.querySelectorAll(':scope > div').length;
}

/** Host popup that the native entry actions open (target picker / delete confirm). */

export function dialogOf(el) {
    try {
        return el instanceof Element ? el.closest('dialog.popup, dialog') : null;
    } catch { return null; }
}

/**
 * State of the `<select>`s inside a host dialog at the moment its confirm button is pressed. The
 * move/copy action reads its target book from here, so an empty or out-of-range value explains a
 * silent no-op: the entry lands nowhere. Name-free (hashes only).
 * @param {Element | null} dialogEl
 * @returns {Array<Record<string, any>>}
 */

function dialogSelectsOf(dialogEl) {
    try {
        if (!(dialogEl instanceof Element)) return [];
        const worldCount = Array.isArray(globalThis.world_names) ? globalThis.world_names.length : -1;
        return [...dialogEl.querySelectorAll('select')].slice(0, 4).map((sel) => {
            const value = String(sel.value ?? '');
            const selected = sel.selectedOptions?.[0] || null;
            const numeric = /^\d+$/.test(value);
            return {
                cls: elTagClass(sel, 20),
                options: sel.options?.length ?? 0,
                index: sel.selectedIndex,
                // Hash only: never the book name itself.
                value: value ? hashDiagLabel(value) : '',
                text: selected ? hashDiagLabel(String(selected.textContent || '').trim()) : '',
                numeric,
                inRange: numeric ? (worldCount < 0 || Number(value) < worldCount) : null,
            };
        });
    } catch { return []; }
}

/**
 * Hash of the book currently open in the native editor (no name leaves the page).
 * @returns {string}
 */

function currentEditorBookHash() {
    try {
        const select = document.getElementById('world_editor_select');
        if (!(select instanceof HTMLSelectElement)) return '';
        const opt = select.selectedOptions?.[0];
        const text = String(opt?.textContent || '').trim();
        return text ? hashDiagLabel(text) : '';
    } catch { return ''; }
}

/**
 * The host dialog that is open right now, as the host built it — sampled right after the action
 * click, i.e. BEFORE our own target picker writes anything into it. `trigger > 0` means the plugin
 * enhanced that dialog's select.
 * @returns {Record<string, any> | null}
 */

export function describeOpenDialog() {
    try {
        if (typeof document === 'undefined') return null;
        const candidates = [...document.querySelectorAll('dialog.popup, dialog')];
        const dialog = candidates.find((el) => el.hasAttribute('open') || el.getClientRects().length > 0);
        if (!(dialog instanceof Element)) return null;
        return {
            cls: elTagClass(dialog, 20),
            selects: dialogSelectsOf(dialog),
            enhancedTrigger: dialog.querySelectorAll('.wbo-popup-select-trigger, .wbo-mobile-editor-trigger').length,
            buttons: [...dialog.querySelectorAll('button, .menu_button')].slice(0, 6).map((btn) => elTagClass(btn, 22)),
        };
    } catch { return null; }
}

/**
 * The worldbook element hiding under the topmost hit — i.e. what the user thought they clicked
 * when a layer sits on top of it. Uses the full hit stack, not just the first element.
 * @param {number} x
 * @param {number} y
 * @returns {Element | null}
 */

function findBeneathInArea(x, y) {
    try {
        if (typeof document?.elementsFromPoint !== 'function') return null;
        for (const node of document.elementsFromPoint(x, y) || []) {
            if (node instanceof Element && node.closest?.(NATIVE_WB_AREA_SELECTOR)) return node;
        }
        return null;
    } catch { return null; }
}

/**
 * Cheap geometric pre-check (two rect reads) so the hit stack is only queried when a press could
 * plausibly belong to the worldbook UI.
 * @param {number} x
 * @param {number} y
 * @returns {boolean}
 */

function pointInsideWorldbookArea(x, y) {
    try {
        for (const id of ['world_popup', 'WorldInfo']) {
            const el = document.getElementById(id);
            if (!el || el.getClientRects().length === 0) continue;
            const rect = el.getBoundingClientRect();
            if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true;
        }
        return false;
    } catch { return false; }
}


/**
 * Computed style of the element and up to `max - 1` ancestors, up to the list. Covers the three
 * silent blockers: a layer on top (position/z-index), a non-interactive tree (pointer-events /
 * visibility / opacity) and an inert subtree (clicks are not even dispatched).
 * @param {Element | null} el
 * @param {Element | null} [stopAt]
 * @param {number} [max]
 * @returns {string[]}
 */

function styleChainOf(el, stopAt = null, max = 4) {
    const out = [];
    let node = el;
    for (let depth = 0; depth < max && node instanceof Element; depth += 1) {
        let style = null;
        try { style = getComputedStyle(node); } catch { style = null; }
        const inertFlag = node.hasAttribute?.('inert') ? 'inert' : '';
        const ariaHidden = node.getAttribute?.('aria-hidden') === 'true' ? 'aria-hidden' : '';
        out.push([
            elTagClass(node, 18),
            `pe=${style?.pointerEvents ?? '?'}`,
            `vis=${style?.visibility ?? '?'}`,
            `op=${style?.opacity ?? '?'}`,
            `z=${style?.zIndex ?? '?'}`,
            `pos=${style?.position ?? '?'}`,
            `of=${style?.overflowY ?? style?.overflow ?? '?'}`,
        ].join(',') + (inertFlag || ariaHidden ? `,${[inertFlag, ariaHidden].filter(Boolean).join('/')}` : ''));
        if (stopAt && node === stopAt) break;
        node = node.parentElement;
    }
    return out;
}

/**
 * Three hit tests on one button: centre, top-left + 8px and bottom-right − 8px (a scrollbar or a
 * right-hand overlay is exactly what the centre test alone misses).
 * @param {Element | null} el
 * @returns {{ points: string[], obscured: boolean }}
 */

function hitPointsOf(el) {
    const report = { points: [], obscured: false, selfOnly: false };
    if (!(el instanceof Element)) return report;
    let rect = null;
    try { rect = el.getBoundingClientRect(); } catch { rect = null; }
    if (!rect) return report;
    const spots = [
        ['c', rect.left + rect.width / 2, rect.top + rect.height / 2],
        ['tl8', rect.left + 8, rect.top + 8],
        ['br8', rect.right - 8, rect.bottom - 8],
    ];
    let foreign = 0;
    let self = 0;
    for (const [name, x, y] of spots) {
        const hit = describeHitAt(x, y, el);
        report.points.push(`${name}=${hit}`);
        if (hit === 'n/a' || hit.endsWith(':own')) continue;
        report.obscured = true;
        if (hit.endsWith(':self')) self += 1;
        else foreign += 1;
    }
    // Obstructed only by the plugin's own panels? Then it is not a host-side blocker.
    report.selfOnly = report.obscured && foreign === 0 && self > 0;
    return report;
}

/**
 * A short, name-free label of the render path currently in charge of the dropdowns.
 * @returns {string}
 */

function nativeRenderPathHint() {
    try {
        if (typeof document === 'undefined') return 'none';
        if (document.querySelector('[data-wbo-popover-role="global"]')) return 'enhanced:global';
        if (document.querySelector('[data-wbo-popover-role="editor"]')) return 'enhanced:editor';
        if (document.querySelector('.select2-dropdown')) return 'select2';
        if (document.querySelector('#gr-global-dropdown-container, .gr-container-enhanced')) return 'enhanced-shell';
        return _diag.lastRenderPath || 'native';
    } catch { return 'err'; }
}

/**
 * Track the two environmental flips that make bug reports hard to compare: the compatible
 * dropdown script being toggled, and the SillyTavern theme being switched mid-session.
 * @param {{ enhancedActive?: boolean, theme?: string }} state
 */

export function trackDiagEnvironment(state) {
    const seconds = ((globalThis.performance?.now?.() || Date.now()) / 1000).toFixed(1);
    if (typeof state.enhancedActive === 'boolean') {
        if (_diag.lastEnhancedActive !== null && _diag.lastEnhancedActive !== state.enhancedActive) {
            _diag.scriptFlips.push(`+${seconds}s ${state.enhancedActive ? 'on' : 'off'}`);
            if (_diag.scriptFlips.length > 10) _diag.scriptFlips.shift();
        }
        _diag.lastEnhancedActive = state.enhancedActive;
    }
    if (typeof state.theme === 'string' && state.theme) {
        if (_diag.lastTheme && _diag.lastTheme !== state.theme) {
            _diag.themeFlips.push(`+${seconds}s ${hashDiagLabel(state.theme)}`);
            if (_diag.themeFlips.length > 10) _diag.themeFlips.shift();
        }
        _diag.lastTheme = state.theme;
    }
}


export function pushDiagUi(kind, target) {
    try {
        // Timestamp every interaction so a report can be read as a timeline ("what happened in
        // the last 10 seconds").
        const seconds = ((globalThis.performance?.now?.() || Date.now()) / 1000).toFixed(1);
        _diag.ui.push(`+${seconds}s ${kind}:${describeDiagTarget(target)}`);
        if (_diag.ui.length > 40) _diag.ui.shift();
    } catch { /* logging must never break the UI */ }
}

/** @type {any | null} The gesture record currently being filled (read-only bookkeeping). */

export let _gestureActive = null;
/** @type {Element | null} */

let _gestureDownEl = null;
/** @type {Element | null} */

let _gestureDownList = null;

let _gestureTailBound = false;
const gestureWatchdogs = new Set();
/** The event objects whose default we still have to read after the host handlers ran. */

let _gestureDownEvent = null;

let _gestureUpEvent = null;

/**
 * `editor 139→208 / global 138→207 / det 69→0` — reads as "the plugin put 69 options back inside
 * this very click", which is the one thing a host handler can trip over silently.
 * @param {any} record
 * @returns {string}
 */

function gestureSelectText(record) {
    try {
        const before = record?.down?.selects;
        const after = record?.click?.selects || null;
        if (!before) return '-';
        const part = (key) => (after ? `${before[key]}→${after[key]}` : `${before[key]}`);
        return `editor ${part('editor')}/global ${part('global')}/det ${part('detached')}`;
    } catch { return '-' }
}

/**
 * Summarise one gesture for the report. Everything here is structure only: tag/class names,
 * flags and counts.
 * @param {any} record
 * @returns {Record<string, any> | null}
 */

export function gestureSummary(record) {
    if (!record) return null;
    try {
        const sequence = ['down'];
        if (record.up) sequence.push('up');
        if (record.up && record.up.sameAsDown === false) sequence.push('retargeted');
        if (record.click) sequence.push('click');
        if (!record.click && record.miss) sequence.push(record.miss === 'no-click' ? 'NO-CLICK' : 'NO-UP');
        if (record.cancel) sequence.push('cancel');
        return {
            n: record.n,
            at: record.at,
            host: record.host,
            sequence: sequence.join('>'),
            miss: record.miss || '',
            covered: Boolean(record.down?.covers),
            ownOverlay: Boolean(record.down?.ownOverlay),
            // Which entry row (host uid + list index) and whether the select sizes moved under it.
            row: record.row ? `${record.row.uid}@${record.row.index}` : '-',
            clickRow: record.click?.row ? `${record.click.row.uid}@${record.click.row.index}` : '-',
            selects: gestureSelectText(record),
            restores: (record.click?.restores ?? _diag.restoreRuns) - (record.down?.restores ?? 0),
            // Did the two <select>s change size *inside* this gesture? That is the visible flicker
            // of the global list, and on iOS it is also what eats the synthesized click.
            selectsMoved: Boolean(record.down?.selects && record.click?.selects
                && (record.down.selects.editor !== record.click.selects.editor
                    || record.down.selects.global !== record.click.selects.global)),
            // How far the pressed element moved between press and release. A few pixels is enough
            // for iOS/Tauri to drop the synthesized click, which reads as "the button does nothing".
            movedPx: rectDelta(record.down?.rect, record.up?.rect || record.click?.rect),
            dialog: record.down?.dialog || '',
            down: record.down
                ? `${record.down.desc}|hit=${record.down.hit}|conn=${record.down.connected ? 1 : 0}`
                    + `|trusted=${record.down.trusted ? 1 : 0}|path=${record.down.path}`
                    + `|preventedAfter=${record.down.preventedAfter ? 1 : 0}`
                    + (record.down.area === 'by-point' ? '|area=by-point' : '')
                    + (record.down.covers ? `|beneath=${record.down.beneath}` : '')
                : 'none',
            up: record.up
                ? (record.up.error
                    ? `err=${record.up.error}`
                    : `${record.up.desc}|same=${record.up.sameAsDown ? 1 : 0}`
                        + `|downConn=${record.up.downConnected ? 1 : 0}|list=${record.up.listSame}`
                        + `|preventedAfter=${record.up.preventedAfter ? 1 : 0}`)
                : 'none',
            click: record.click
                ? `${record.click.desc}|same=${record.click.sameAsDown ? 1 : 0}`
                    + `|bubble=${record.click.bubble ? 1 : 0}|prevented=${record.click.prevented ? 1 : 0}`
                    + `|trusted=${record.click.trusted ? 1 : 0}|upToClick=${record.click.upToClickMs}`
                : 'none',
            cancel: record.cancel || '',
        };
    } catch { return null; }
}

/**
 * Register the tail of the gesture (pointerup / pointercancel / click). Created lazily on the first
 * pointerdown inside a worldbook container: registering document listeners at boot would shift the
 * host's observer/listener order that the mobile-picker contract depends on.
 */

function ensureGestureTailRecorders() {
    if (_gestureTailBound || typeof document === 'undefined') return;
    _gestureTailBound = true;
    try {
        // Bubble-phase reads: at capture time nobody has run yet, so `defaultPrevented` is always
        // false there. A host that cancels `pointerdown` is exactly what suppresses the click.
        document.addEventListener('pointerdown', recordGestureDownBubble, false);
        document.addEventListener('pointerup', recordGestureUpBubble, false);
        document.addEventListener('pointerup', recordGestureUp, true);
        document.addEventListener('pointercancel', recordGestureCancel, true);
        document.addEventListener('click', recordGestureClick, true);
        // Bubble phase on document is the last stop of the dispatch: only there does
        // `defaultPrevented` already include every handler that ran, and only there does reaching
        // us prove nothing called stopPropagation on the way up.
        document.addEventListener('click', recordGestureClickBubble, false);
    } catch { /* diagnostics must never block the UI */ }
}

export function clearNativeDiagnostics() {
    disposeDrawerWatcher();
    disposeGestureTailRecorders();
    _errorLog.length = 0;
    _diag.pickerOpenFocus = null;
    _diag.lastPickerWrite = null;
    for (const name in _diag.ime) _diag.ime[name] = 0;
    for (const role in _diag.lastOpenSnapshots) delete _diag.lastOpenSnapshots[role];
    _diag.traceTotal = 0;
    _dropdownOpenLog.length = 0;
    for (const key of ['ui', 'errors', 'nativeActions', 'nativeGestures', 'nativeUnresolved', 'nativeSnapshots',
        'actions', 'stages', 'pickerGestures', 'trace', 'highlights', 'globalOpenAttempts', 'themeFlips', 'pinProbe']) {
        if (Array.isArray(_diag[key])) _diag[key].length = 0;
    }
}

export function disposeGestureTailRecorders() {
    for (const timer of gestureWatchdogs) clearTimeout(timer);
    gestureWatchdogs.clear();
    _gestureActive = _gestureDownEl = _gestureDownList = _gestureDownEvent = _gestureUpEvent = null;
    if (!_gestureTailBound || typeof document === 'undefined') return;
    _gestureTailBound = false;
    try {
        document.removeEventListener('pointerdown', recordGestureDownBubble, false);
        document.removeEventListener('pointerup', recordGestureUpBubble, false);
        document.removeEventListener('pointerup', recordGestureUp, true);
        document.removeEventListener('pointercancel', recordGestureCancel, true);
        document.removeEventListener('click', recordGestureClick, true);
        document.removeEventListener('click', recordGestureClickBubble, false);
    } catch { /* ignore */ }
}

/**
 * Read `pointerdown.defaultPrevented` after every handler on the path has run.
 * @param {any} event
 */

function recordGestureDownBubble(event) {
    const record = _gestureActive;
    if (!record?.down || _gestureDownEvent !== event) return;
    try { record.down.preventedAfter = event.defaultPrevented === true; } catch { /* ignore */ }
}

/**
 * Same for `pointerup`.
 * @param {any} event
 */

function recordGestureUpBubble(event) {
    const record = _gestureActive;
    if (!record?.up || _gestureUpEvent !== event) return;
    try { record.up.preventedAfter = event.defaultPrevented === true; } catch { /* ignore */ }
}


function recordGestureUp(event) {
    const record = _gestureActive;
    if (!record || record.up) return;
    // The tail recorders are session-wide once armed; a press from minutes ago must not borrow the
    // release of a later, unrelated click.
    if (diagNow() - record.at > 2500) return;
    try {
        _gestureUpEvent = event;
        const target = event?.target instanceof Element ? event.target : null;
        record.up = {
            at: diagNow(),
            desc: elChainText(target, 3),
            rect: rectText(target),
            sameAsDown: Boolean(target && target === _gestureDownEl),
            // The decisive check behind "the button vanished between press and release".
            downConnected: _gestureDownEl ? _gestureDownEl.isConnected !== false : false,
            upConnected: target ? target.isConnected !== false : false,
            listSame: listIdentitySame(),
            prevented: event?.defaultPrevented === true,
            path: diagPathLength(event),
        };
        pushDiagTrace(`native-gesture:up,n=${record.n},same=${record.up.sameAsDown ? 1 : 0},downConn=${record.up.downConnected ? 1 : 0}`);
    } catch (error) {
        record.up = { error: String(error?.message || error).slice(0, 40) };
    }
}


function recordGestureCancel(event) {
    const record = _gestureActive;
    if (!record || record.cancel) return;
    try {
        record.cancel = `pointercancel|${elChainText(event?.target instanceof Element ? event.target : null, 2)}`;
        pushDiagTrace(`native-gesture:cancel,n=${record.n}`);
    } catch { /* ignore */ }
}


function recordGestureClick(event) {
    const record = _gestureActive;
    if (!record) return;
    if (record.click) return;
    if (diagNow() - record.at > 2500) return;
    try {
        const target = event?.target instanceof Element ? event.target : null;
        record.click = {
            at: diagNow(),
            desc: elChainText(target, 3),
            sameAsDown: Boolean(target && target === _gestureDownEl),
            trusted: event?.isTrusted === true,
            path: diagPathLength(event),
            listSame: listIdentitySame(),
            upToClickMs: record.up ? diagNow() - record.up.at : -1,
            bubble: false,
            prevented: false,
            // The two selects the actions read: did the plugin's restore/re-hide cycle move under
            // the host's handler between the press and the click?
            selects: selectSizes(),
            restores: _diag.restoreRuns,
            row: rowRefOf(target),
        };
        record.miss = '';
    } catch { /* ignore */ }
}


function recordGestureClickBubble(event) {
    const record = _gestureActive;
    if (!record?.click) return;
    try {
        record.click.bubble = true;
        record.click.prevented = event?.defaultPrevented === true;
    } catch { /* ignore */ }
}

/**
 * Is the entries list still the same node we pressed on? A host re-render replaces it, and a click
 * on a detached row can never reach the host's delegated handler.
 * @returns {string}
 */

function listIdentitySame() {
    try {
        const list = document.getElementById('world_popup_entries_list');
        if (!list) return 'none';
        return list === _gestureDownList ? 'same' : 'other';
    } catch { return 'err'; }
}

/**
 * Record one pointerdown inside the worldbook area and arm the rest of the sequence.
 * Reads only: no preventDefault, no stopPropagation, no DOM writes.
 *
 * The area is matched twice: by the event target (normal case) and by the hit point (a layer on top
 * of the list makes the target something else entirely — without the point check that click would
 * leave no trace at all, which is exactly the report we have to explain).
 * @param {any} event
 */

export function noteNativeGestureDown(event) {
    try {
        const target = event?.target instanceof Element ? event.target : null;
        if (!target) return;
        const point = (() => {
            const x = Number(event?.clientX);
            const y = Number(event?.clientY);
            return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
        })();
        _gestureDownEvent = event;
        const pressDialog = dialogOf(target);
        const host = target.closest?.(NATIVE_WB_AREA_SELECTOR);
        // A press inside the host's own dialog (target picker / delete confirm) is aimed at the
        // dialog, not at the list behind it: it must not be reported as "covering" the worldbook UI.
        let pointInArea = Boolean(pressDialog);
        let beneathEl = null;
        if (!host && !pressDialog && point) {
            pointInArea = pointInsideWorldbookArea(point.x, point.y);
            if (pointInArea) beneathEl = findBeneathInArea(point.x, point.y);
        }
        if (!host && !pointInArea) return;
        const areaHost = host || (beneathEl ? beneathEl.closest?.(NATIVE_WB_AREA_SELECTOR) : null);
        // Our own panel over the drawer is expected, not an obstruction: keep the two apart so a
        // report never reports "covered" for something the user did to themselves.
        const topEl = point && typeof document?.elementFromPoint === 'function'
            ? (() => { try { return document.elementFromPoint(point.x, point.y); } catch { return null; } })()
            : null;
        const ownOverlay = isOwnUiElement(topEl);
        const record = {
            n: _diag.gestureSeq + 1,
            at: diagNow(),
            host: areaHost?.id || elTagClass(areaHost, 18),
            row: rowRefOf(target),
            down: {
                desc: elChainText(target, 3),
                connected: target.isConnected !== false,
                trusted: event?.isTrusted === true,
                prevented: event?.defaultPrevented === true,
                path: diagPathLength(event),
                point: point ? `${Math.round(point.x)},${Math.round(point.y)}` : '-',
                rect: rectText(target),
                // `hit` is what the browser really delivered the press to; `beneath` is the worldbook
                // element hidden under it (empty when the press landed on the UI itself).
                hit: point ? describeHitAt(point.x, point.y, host ? target : beneathEl) : 'n/a',
                area: host ? 'by-target' : (pressDialog ? 'dialog' : 'by-point'),
                beneath: beneathEl ? elTagClass(beneathEl, 22) : 'none',
                covers: Boolean(!host && beneathEl && !ownOverlay),
                ownOverlay,
                dialog: dialogOf(target) ? elTagClass(dialogOf(target), 20) : '',
                selects: selectSizes(),
                restores: _diag.restoreRuns,
            },
            up: null,
            click: null,
            cancel: '',
            miss: '',
        };
        _diag.gestureSeq = record.n;
        _diag.nativeGestures.push(record);
        while (_diag.nativeGestures.length > 6) _diag.nativeGestures.shift();
        _gestureActive = record;
        _gestureDownEl = target;
        try { _gestureDownList = document.getElementById('world_popup_entries_list'); } catch { _gestureDownList = null; }
        ensureGestureTailRecorders();
        // A click that never comes is itself evidence (preventDefault, inert subtree, detached node,
        // or a layout shift that made the platform drop it). One timer PER record: a shared timer
        // cleared by the next press would leave fast repeated taps with no verdict at all.
        const watchdog = setTimeout(() => {
            gestureWatchdogs.delete(watchdog);
            try {
                if (!record.click) record.miss = record.up ? 'no-click' : 'no-up-no-click';
            } catch { /* ignore */ }
        }, 1200);
        if (typeof watchdog?.unref === 'function') watchdog.unref();
        gestureWatchdogs.add(watchdog);
        pushDiagTrace(`native-gesture:down,n=${record.n},conn=${record.down.connected ? 1 : 0}`
            + `,hit=${record.down.hit},covers=${record.down.covers ? 1 : 0}`
            + (record.down.covers ? `,beneath=${record.down.beneath}` : '')
            + (record.down.ownOverlay ? ',ownOverlay=1' : '')
            + (record.row ? `,row=${record.row.uid}@${record.row.index}` : ''));
    } catch { /* diagnostics only */ }
}

/**
 * A click inside a native entry row that the action matcher could NOT map. Without this, a host
 * build that renames its controls looks identical to "the user did nothing".
 * @param {Element | null} target
 * @param {any} gesture
 */

export function noteUnresolvedRowClick(target, gesture) {
    try {
        if (!(target instanceof Element)) return;
        if (!target.closest('.world_entry')) return;
        // Typing into a field is not a control we could ever map to an action.
        if (target.closest('input, textarea, select, option, label, [contenteditable="true"]')) return;
        if (target.closest('.menu_button, [data-action], [title]')) return;
        // Only small, class-carrying nodes: a click on the row body itself is not a control.
        const tag = target.tagName.toLowerCase();
        const controlish = ['i', 'button', 'span', 'a', 'div', 'svg'].includes(tag)
            && target.childElementCount <= 1
            && Boolean(String(target.getAttribute?.('class') ?? '') || target.getAttribute?.('title'));
        if (!controlish) return;
        const item = {
            at: diagNow(),
            target: elTagClass(target, 24),
            chain: elChainText(target, 3),
            row: gesture?.row?.uid ?? '-',
            gesture: gesture?.n ?? 0,
            covered: Boolean(gesture?.down?.covers),
        };
        _diag.nativeUnresolved.push(item);
        if (_diag.nativeUnresolved.length > 6) _diag.nativeUnresolved.shift();
        pushDiagTrace(`native-entry:rowClick,unresolved=1,cls=${String(target.getAttribute?.('class') ?? '').slice(0, 24)}`);
    } catch { /* diagnostics only */ }
}

/**
 * The native actions finish inside a host `dialog.popup` (target-book picker / delete confirm), and
 * that click is outside the entry area. Sampling it is the only way to answer "确定之后到底删没删".
 * @param {Element | null} dialogEl
 * @param {Element | null} target
 */

export function noteNativeDialogFollowUp(dialogEl, target, signal) {
    try {
        if (!(dialogEl instanceof Element)) return;
        const entries = _diag.nativeActions;
        const dialogCls = elTagClass(dialogEl, 20);
        const recent = (item) => Boolean(item) && !item.dialogArmed && !item.dialog
            && diagNow() - (item.gesture?.at || item.settled?.at || 0) < 30000;
        // Prefer the action that opened THIS dialog (same class, recorded 500ms after the click);
        // otherwise fall back to the newest un-armed action, so a fast confirm still gets sampled.
        const entry = [...entries].reverse().find((item) => recent(item) && item.openDialog?.cls === dialogCls)
            || [...entries].reverse().find(recent);
        if (!entry) return;
        entry.dialogArmed = true;
        const list = document.getElementById('world_popup_entries_list');
        const sample = () => ({
            rows: diagRowCount(),
            uids: rowSetFingerprint(document.getElementById('world_popup_entries_list')),
            selects: selectSizes(),
            // The dialog's own target-book select: empty / out-of-range here is the one field that
            // explains "复制的条目没有出现在目标世界书".
            dialogSelects: dialogSelectsOf(dialogEl),
            currentBook: currentEditorBookHash(),
            toast: document.querySelectorAll('.toast, .toast-body, .toast-title').length,
            errors: _diag.errors.length,
        });
        const start = sample();
        const startAt = diagNow();
        const mutations = { childList: 0, added: 0, removed: 0 };
        let observer = null;
        if (list) {
            try {
                observer = new MutationObserver((records) => {
                    for (const record of records) {
                        mutations.childList += 1;
                        mutations.added += record.addedNodes.length;
                        mutations.removed += record.removedNodes.length;
                    }
                });
                observer.observe(list, { childList: true, subtree: true });
            } catch { observer = null; }
        }
        const button = elTagClass(target, 22);
        // Which button of the dialog was pressed: SillyTavern's move/copy dialog has two custom
        // buttons (Move = 1st, Copy = 2nd), so the index is what tells them apart without text.
        const dialogButtons = [...dialogEl.querySelectorAll('button, .menu_button')];
        const pressed = target?.closest?.('button, .menu_button') || target;
        const buttonIndex = dialogButtons.indexOf(pressed);
        const cancel = () => {
            clearTimeout(early);
            clearTimeout(finalTimer);
            observer?.disconnect();
        };
        const early = setTimeout(() => {
            try { entry.dialogEarly = sample(); } catch { /* ignore */ }
        }, 600);
        const finalTimer = setTimeout(() => {
            try {
                const end = sample();
                entry.dialog = {
                    at: startAt,
                    dialog: dialogCls,
                    button,
                    buttonIndex,
                    buttonCount: dialogButtons.length,
                    customCount: dialogEl.querySelectorAll('.popup-button-custom').length,
                    // `>0` means the plugin's own picker is mounted in this dialog.
                    enhancedTrigger: dialogEl.querySelectorAll('.wbo-popup-select-trigger, .wbo-mobile-editor-trigger').length,
                    start,
                    after600: entry.dialogEarly || null,
                    end,
                    mutations: { ...mutations },
                    rowsChanged: start.rows !== end.rows,
                    rowSetChanged: start.uids.hash !== end.uids.hash,
                    errorsGained: end.errors - start.errors,
                };
                const targetSelect = (start.dialogSelects || [])[0];
                pushDiagTrace(`native-entry:dialog,btn=${button},i=${buttonIndex}/${dialogButtons.length}`
                    + `,rows=${start.rows}->${end.rows}`
                    + `,set=${entry.dialog.rowSetChanged ? 1 : 0},muts=${mutations.childList},err=${entry.dialog.errorsGained}`
                    + `,tgt=${targetSelect ? `${targetSelect.value || 'EMPTY'}@${targetSelect.index}/${targetSelect.options}` : 'none'}`);
            } catch { /* ignore */ } finally {
                try { observer?.disconnect(); } catch { /* ignore */ }
                signal.removeEventListener('abort', cancel);
            }
        }, 1800);
        signal.addEventListener('abort', cancel, { once: true });
        if (typeof early?.unref === 'function') early.unref();
        if (typeof finalTimer?.unref === 'function') finalTimer.unref();
    } catch { /* diagnostics only */ }
}

/**
 * Watch the worldbook drawer for the whole session: record every open/close with a timestamp, and
 * close orphaned plugin popovers when the drawer goes away (they used to stay floating).
 */

/** 抽屉观察器的宿主与实例，供 `disposeDrawerWatcher()` 回收（AGENTS §21）。 */
let _drawerWatcherTarget = null;
let _drawerWatcherTimer = null;

export function installDrawerWatcher() {
    if (typeof document === 'undefined') return;
    const drawer = document.getElementById('WorldInfo');
    if (!drawer || drawer._wboDrawerWatcher) return;
    _diag.lastDrawerOpen = drawer.classList.contains('openDrawer');
    let wasOpen = _diag.lastDrawerOpen;
    const observer = createSharedThemeObserver(() => {
        const open = drawer.classList.contains('openDrawer');
        if (open === wasOpen) return;
        const closedFromOpen = wasOpen && !open;
        wasOpen = open;
        _diag.lastDrawerOpen = open;
        const seconds = ((globalThis.performance?.now?.() || Date.now()) / 1000).toFixed(1);
        pushDiagTrace(`drawer:${open ? 'open' : 'closed'}@+${seconds}s`);
        if (!closedFromOpen) return;
        // Observe only. Closing here killed the popover the user had just opened: the host drops
        // `openDrawer` for a moment on every trigger click.
        clearTimeout(_drawerWatcherTimer);
        _drawerWatcherTimer = setTimeout(() => {
            _drawerWatcherTimer = null;
            if (drawer.classList.contains('openDrawer')) return;
            const orphan = document.querySelector('.gr-container-enhanced.open, #gr-global-dropdown-container.open');
            if (orphan) pushDiagTrace('drawer:popover-orphan=1');
        }, 250);
    });
    observer.observe(drawer, { attributes: true, attributeFilter: ['class'] });
    drawer._wboDrawerWatcher = observer;
    _drawerWatcherTarget = drawer;
}

/**
 * 回收 `installDrawerWatcher()` 创建的观察器（AGENTS §21）。
 * 之前它只被创建、从不 disconnect：`onDisable` 之后仍挂着，且会让下一次 start 直接跳过安装。
 */
export function disposeDrawerWatcher() {
    clearTimeout(_drawerWatcherTimer);
    _drawerWatcherTimer = null;
    const observer = _drawerWatcherTarget?._wboDrawerWatcher;
    if (observer) {
        try { observer.disconnect(); } catch { /* ignore */ }
    }
    if (_drawerWatcherTarget) {
        try { delete _drawerWatcherTarget._wboDrawerWatcher; } catch { /* ignore */ }
    }
    _drawerWatcherTarget = null;
}

/**
 * Record one breadcrumb for the detailed diagnostic (label only, never user text).
 * @param {string} label
 */

export function pushDiagTrace(label) {
    const text = String(label).slice(0, 120);
    _diag.trace.push(text);
    _diag.traceTotal += 1;
    // Key events must survive the ring buffer: a user may click a native action first and only then
    // open the panel to export, and ordinary breadcrumbs would have pushed it out.
    if (/^(native-(?:entry|gesture)|drawer|enh-sync):/.test(text)) {
        _diag.highlights.push(text);
        if (_diag.highlights.length > 18) _diag.highlights.shift();
    }
    // Gesture lines are numerous; the ring has to hold a whole action sequence plus its context.
    if (_diag.trace.length > 40) _diag.trace.shift();
}

/**
 * Keep the last few measurements of the native entry list. The popup is normally closed by the time
 * a report is exported, so a live read would show zeros; these snapshots carry the evidence.
 * @param {string} stage
 */

export function snapshotNativeEntryState(stage) {
    try {
        const snapshot = collectNativeEntryDiagnostics();
        snapshot.stage = stage;
        // The click that is being explained may be older than the report: carry its sequence along.
        snapshot.gesture = gestureSummary(_gestureActive);
        _diag.nativeSnapshots.push(snapshot);
        // Eight slots: a three-action run (click + after, per action) must not evict the first action.
        if (_diag.nativeSnapshots.length > 8) _diag.nativeSnapshots.shift();
    } catch (error) {
        // A collector that throws must still leave proof it ran and why it gave up.
        _diag.nativeSnapshots.push({
            stage,
            collected: false,
            error: String(error?.message || error).slice(0, 60),
        });
        if (_diag.nativeSnapshots.length > 8) _diag.nativeSnapshots.shift();
    }
}

/**
 * Snapshot of the NATIVE worldbook entry list: whether 条目分组 is on, how many rows exist, which
 * buttons each row carries, and — the decisive part — which element actually receives a click at the
 * centre of the first row's action button. If that is not the button, something covers it.
 *
 * Every section is collected on its own so one hostile DOM cannot empty the whole snapshot: the
 * failures land in `errors[]` (see the per-section notes) instead of losing rows, buttons and the
 * hit test together.
 * @returns {Record<string, any>}
 */

export function collectNativeEntryDiagnostics() {
    const result = { available: false, errors: [] };
    const noteError = (key, error) => {
        if (result.errors.length < 8) {
            result.errors.push(`${key}:${String(error?.message || error || 'error').slice(0, 40)}`);
        }
    };
    const section = (key, fn) => {
        try { fn(); } catch (error) { noteError(key, error); }
    };
    const settings = _latestSettings || {};

    section('clock', () => { result.at = diagNow(); });
    section('groups', () => {
        result.entryGroupsEnabled = settings.entryGroupsEnabled === true;
    });
    section('popup', () => {
        const popup = document.getElementById('world_popup');
        result.popupVisible = Boolean(popup && getComputedStyle(popup).display !== 'none');
        if (!popup) return;
        const rect = popup.getBoundingClientRect();
        result.popupRect = [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)].join(',');
        result.popupDisplay = getComputedStyle(popup).display;
    });
    // Rendering path: which pipeline drew the list, and whether both native selects coexist — the
    // 复制 / 转移 actions read their target list from them.
    section('render', () => {
        result.renderPath = nativeRenderPathHint();
        result.compatDropdownScript = Boolean(hasCompatibleDropdownScript?.());
        result.surfaces = {
            popup: Boolean(document.getElementById('world_popup')),
            entriesList: Boolean(document.getElementById('world_popup_entries_list')),
            worldInfo: Boolean(document.getElementById('WorldInfo')),
            globalSelect: Boolean(document.getElementById('world_info')),
            editorSelect: Boolean(document.getElementById('world_editor_select')),
            bothSelects: Boolean(document.getElementById('world_info') && document.getElementById('world_editor_select')),
            popupAndWorldInfo: Boolean(document.getElementById('world_popup') && document.getElementById('WorldInfo')),
        };
    });
    section('list', () => {
        const list = document.getElementById('world_popup_entries_list');
        result.listPresent = Boolean(list);
        if (!list) return;
        result.listClass = String(list.className || '').slice(0, 64);
        result.decoratedByGroups = /weg-/.test(String(list.className || ''));
        result.stickyHeadings = list.querySelectorAll('.weg-native-list-sticky, .weg-native-sticky-group').length;
        // Row detection must not assume one ST layout: some rows carry `uid`, some are plain
        // `.world_entry`, older builds use direct children of the list.
        const rowCandidates = [
            ...list.querySelectorAll('.world_entry[uid]'),
            ...list.querySelectorAll('.world_entry'),
            ...list.querySelectorAll(':scope > div'),
        ];
        const rows = [...new Set(rowCandidates)].filter((row) => row instanceof HTMLElement);
        result.rowDetection = {
            withUid: list.querySelectorAll('.world_entry[uid]').length,
            worldEntry: list.querySelectorAll('.world_entry').length,
            directChildren: list.querySelectorAll(':scope > div').length,
            listChildTags: [...list.children].slice(0, 6)
                .map((child) => `${child.tagName.toLowerCase()}.${String(child.className || '').slice(0, 24)}`),
        };
        result.rows = rows.length;
        result.visibleRows = rows.filter((row) => row.getClientRects().length > 0).length;
        // Whether any row is expanded right now (the user may or may not have opened an entry).
        result.expandedRows = rows.filter((row) => row.querySelector('textarea, input[type="text"], select')).length;
        result.drawerOpen = Boolean(document.getElementById('WorldInfo')?.classList.contains('openDrawer'));
        const buttonSel = 'button, .menu_button, [data-action], [class*="copy" i], [class*="move" i], [class*="transfer" i], [class*="duplicate" i], i.fa-solid, i.fa-regular, [title]';
        // Structural dump (tag/class only, never text) so an unknown ST version is still readable.
        result.rowShape = rows.slice(0, 2).map((row) => ({
            cls: String(row.className || '').slice(0, 48),
            children: [...row.children].slice(0, 8)
                .map((child) => `${child.tagName.toLowerCase()}.${String(child.className || '').slice(0, 26)}`),
            buttons: [...row.querySelectorAll(buttonSel)].slice(0, 10)
                .map((btn) => `${btn.tagName.toLowerCase()}.${String(btn.className || '').slice(0, 26)}${btn.getAttribute('title') ? '[t]' : ''}`),
        }));
        result.rowButtons = rows.slice(0, 3).map((row) => [...row.querySelectorAll(buttonSel)]
            .map((btn) => `${String(btn.className || btn.tagName).slice(0, 28)}|${String(btn.getAttribute('title') || '').trim().slice(0, 8)}`));
        const allButtons = rows.map((row) => [...row.querySelectorAll(buttonSel)]).flat();
        // Cover all three actions, not "whatever button happens to be first": the probe must be the
        // control the bug report is about (复制 / 转移 / 删除).
        const actionButtons = allButtons.filter((btn) => nativeActionLike(btn));
        const actionVisible = actionButtons.filter((btn) => btn.getClientRects().length > 0);
        result.actionButtons = {
            total: actionButtons.length,
            visible: actionVisible.length,
            hidden: actionButtons.length - actionVisible.length,
            classes: actionButtons.slice(0, 6).map((btn) => elTagClass(btn, 24)),
        };
        const probeBtn = actionVisible[0] || allButtons.find((btn) => btn.getClientRects().length > 0);
        result.probeKind = actionVisible.length > 0 ? 'action' : (probeBtn ? 'any' : 'none');
        if (probeBtn) {
            const rect = probeBtn.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            result.probeButton = String(probeBtn.className || '').slice(0, 32);
            result.probeRect = [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)].join(',');
            result.hitTag = hit ? hit.tagName.toLowerCase() : 'none';
            result.hitClass = String(hit?.className || '').slice(0, 48);
            result.hitOwnsButton = Boolean(hit && (hit === probeBtn || probeBtn.contains(hit)));
            result.probePointerEvents = getComputedStyle(probeBtn).pointerEvents;
            result.probeDisabled = Boolean(probeBtn).valueOf() && (probeBtn.disabled === true || probeBtn.getAttribute('aria-disabled') === 'true');
            const chain = [];
            let node = hit;
            for (let depth = 0; depth < 3 && node instanceof Element; depth += 1) {
                chain.push(`${node.tagName.toLowerCase()}.${String(node.className || '').slice(0, 24)}`);
                node = node.parentElement;
            }
            result.hitChain = chain;
            // Read-only interaction audit of the button and its tree (never mutates anything).
            result.probeStyleChain = styleChainOf(probeBtn, list, 4);
            const hits = hitPointsOf(probeBtn);
            result.probeHitPoints = hits.points;
            result.probeObscured = hits.obscured;
            // `self` means the plugin's own panel is in the way — not a host-side obstruction.
            result.probeObscuredBy = hits.obscured ? (hits.selfOnly ? 'self' : 'foreign') : 'none';
            result.probeInert = Boolean(probeBtn.closest?.('[inert]'));
            result.probeRowUid = rowRefOf(probeBtn)?.uid ?? '-';
        }
        // Identity of the entry set: a bare row count cannot tell "one row replaced" from "no change".
        result.rowIds = rowSetFingerprint(list);
        // …and the pager explains "rows stayed at 25" without inventing a bug.
        result.pager = describePager(list);
        // Layout context: a sticky header or a zero-height scroller explains a blocked hit too.
        result.listScrollTop = Math.round(list.scrollTop || 0);
        result.listClientHeight = Math.round(list.clientHeight || 0);
        result.listScrollHeight = Math.round(list.scrollHeight || 0);
        const sticky = list.querySelector('.weg-native-list-sticky, .weg-native-sticky-group');
        if (sticky instanceof HTMLElement) {
            result.stickyPointerEvents = getComputedStyle(sticky).pointerEvents;
            result.stickyZIndex = getComputedStyle(sticky).zIndex;
        }
        const rowHit = (() => {
            const row = rows.find((item) => item.getClientRects().length > 0);
            if (!row) return null;
            const r = row.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + Math.min(24, r.width / 2), r.top + r.height / 2);
            return hit ? `${hit.tagName.toLowerCase()}.${String(hit.className || '').slice(0, 20)}${row.contains(hit) ? ':row' : ':foreign'}` : 'none';
        })();
        result.rowCenterHit = rowHit;
    });
    // The native actions build their target list from the <select>s. Recorded, never changed.
    section('selects', () => {
        const editorSel = document.getElementById('world_editor_select');
        const globalSel = document.getElementById('world_info');
        result.editorOptions = editorSel instanceof HTMLSelectElement ? editorSel.options.length : -1;
        result.globalOptions = globalSel instanceof HTMLSelectElement ? globalSel.options.length : -1;
        result.detachedOptions = getDetachedWorldNames().length;
        result.detachedGlobal = _globalDetachedMap.size;
        result.detachedEditor = _editorDetachedMap.size;
    });
    section('ctx', () => {
        // ST 1.19 no longer exposes `world_names` on the context; a `-1` here used to be silently
        // meaningless. Fall back to the module-level list and record where the number came from.
        const ctx = getHostContext?.() || {};
        let names = Array.isArray(ctx.world_names) ? ctx.world_names : null;
        let source = 'ctx.world_names';
        if (!names && Array.isArray(globalThis.world_names)) {
            names = globalThis.world_names;
            source = 'global.world_names';
        }
        if (!names) {
            const live = getLiveWorldIndexMap();
            if (live.size > 0) {
                names = [...live.keys()];
                source = 'getWorldInfoNames';
            }
        }
        result.ctxWorlds = names ? names.length : -1;
        result.ctxWorldsSource = names ? source : 'none';
    });
    section('actions', () => { result.recentActions = _diag.nativeActions; });
    section('gestures', () => {
        result.gestures = _diag.nativeGestures.slice(-3).map((record) => gestureSummary(record));
        result.lastGesture = gestureSummary(_diag.nativeGestures[_diag.nativeGestures.length - 1]);
    });
    section('unresolved', () => {
        // Row clicks we could not map to an action: a renamed host build shows up here.
        result.unresolved = _diag.nativeUnresolved.slice(-4);
    });
    // Rendered order of every dropdown head, with whether it lives inside the scrollable results
    // list or outside it. This is what pinpoints 「文风 → 已开启的全局世界书」 style complaints.
    section('order', () => {
        const dropdown = document.querySelector('.select2-dropdown, .wbo-mp-popover, .gr-container-enhanced.open, #gr-global-dropdown-container.open');
        if (!(dropdown instanceof Element)) {
            result.groupOrder = [];
            return;
        }
        result.groupOrder = [...dropdown.querySelectorAll('.select2-results__group, .wbo-dd-group-head, .wbo-pop-section')]
            // Hidden heads (e.g. the outside active-group title we now suppress) are not on screen.
            .filter((el) => el instanceof HTMLElement && el.getClientRects().length > 0)
            .slice(0, 18)
            .map((el) => {
                const section = el.classList.contains('wbo-pop-section') ? el : null;
                const id = el.getAttribute('data-wbo-dd-group')
                    || section?.getAttribute('data-wbo-dd-group')
                    || el.querySelector('[data-wbo-dd-group]')?.getAttribute('data-wbo-dd-group')
                    || '?';
                const label = String(el.textContent || '').replace(/\s+/g, '').slice(0, 10);
                const insideList = Boolean(el.closest('.select2-results__options, .gr-options-container, .wbo-mp-list'));
                return `${id}:${label}${insideList ? '' : ':outside'}`;
            });
    });
    section('picker', () => {
        result.lastPickerWrite = _diag.lastPickerWrite;
        result.pickerGestures = _diag.pickerGestures || [];
        result.foldGestures = readFoldGestureTraces();
        result.bookSwitchTimings = readBookSwitchTimings();
    });
    // 第三方世界书优化会把全局下拉整个接管（自有 DOM，不再走 Select2）。分组不显示就是从那来的。
    // 这里只记录**结构**（标签、类名、行数、行文本长度），不记录任何书名，够写适配器用。
    section('foreignWorldbook', () => {
        result.foreignGrouping = { ..._foreignGroupingStats };
        const roots = [...document.querySelectorAll('[class*="-wi-global-selection"], [class*="-wi-global-selector"], [id*="-wi-global-selection"]')]
            .filter((el) => el instanceof HTMLElement && el.getClientRects().length > 0)
            .slice(0, 3);
        result.foreignWorldbook = roots.map((root) => {
            const scroller = [...root.querySelectorAll('*')].find((el) => {
                if (!(el instanceof HTMLElement)) return false;
                const style = getComputedStyle(el);
                return /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 4;
            }) || null;
            const list = scroller || root;
            const children = [...list.children].filter((el) => el instanceof HTMLElement).slice(0, 6);
            return {
                root: elTagClass(root),
                scroller: scroller ? elTagClass(scroller) : '',
                children: list.children.length,
                rows: children.map((el) => ({
                    t: el.tagName.toLowerCase(),
                    c: String(el.className || '').split(/\s+/).filter(Boolean).slice(0, 3).join('.'),
                    d: el.dataset ? Object.keys(el.dataset).length : 0,
                    len: String(el.textContent || '').trim().length,
                })),
            };
        });
    });
    // The last layout we rendered, kept after the dropdown closes: a user usually exports the
    // report AFTER closing the dropdown, and an empty `groupOrder`/`sticky` proves nothing then.
    section('lastSticky', () => { result.lastSticky = _stickyProbe; });
    // Where the heads actually SIT, not just the order they appear in. R-01 was reported four times
    // because every report proved DOM order while the title had already scrolled away, so the
    // compact payload now carries `id:position:offsetFromListTop` plus the current scrollTop.
    section('sticky', () => {
        const dropdown = document.querySelector('.select2-dropdown, .wbo-mp-popover, .gr-container-enhanced.open, #gr-global-dropdown-container.open');
        const list = dropdown?.querySelector('.select2-results__options, .gr-options-container, .wbo-mp-list');
        if (!(list instanceof HTMLElement)) return;
        const listTop = Math.round(list.getBoundingClientRect().top);
        result.stickyScrollTop = Math.round(list.scrollTop);
        result.sticky = [...list.children]
            .filter((el) => el instanceof HTMLElement
                && el.matches('.select2-results__group, .wbo-global-heading-slot, .wbo-dd-group-head'))
            .filter((el) => el.getClientRects().length > 0)
            .slice(0, 6)
            .map((el) => {
                const id = el.getAttribute('data-wbo-dd-group')
                    || el.querySelector('[data-wbo-dd-group]')?.getAttribute('data-wbo-dd-group')
                    || '?';
                const offset = Math.round(el.getBoundingClientRect().top - listTop);
                return `${id}:${getComputedStyle(el).position}:${offset}`;
            });
    });
    // Read-only row geometry for the last-open picker: 244 F5 uses titleLeft, not padding.
    section('rowGeometry', () => { result.rowGeometry = collectRowGeometry(); });
    result.partial = result.errors.length > 0;
    result.available = true;
    return result;
}

/** Read-only first-row geometry for the three user-facing row surfaces (244 F5). */
function collectRowGeometry() {
    const empty = { globals: null, favorites: null, normal: null };
    const measure = (row, titleSelector, textSelector) => {
        if (!(row instanceof HTMLElement)) return null;
        const title = row.querySelector(titleSelector);
        const text = row.querySelector(textSelector);
        if (!(title instanceof HTMLElement)) return null;
        const rowRect = row.getBoundingClientRect();
        const titleRect = title.getBoundingClientRect();
        const rowStyle = getComputedStyle(row);
        const textStyle = text ? getComputedStyle(text) : null;
        return {
            titleLeft: Math.round(titleRect.left),
            rowPadLeft: Math.round(parseFloat(rowStyle.paddingLeft) || 0),
            textPadLeft: Math.round(parseFloat(textStyle?.paddingLeft) || 0),
            rowH: Math.round(rowRect.height),
        };
    };
    const firstSectionRow = (section, titleSelector, textSelector) => {
        if (!(section instanceof HTMLElement)) return null;
        const row = section.querySelector('.wbo-mp-row');
        return row ? measure(row, titleSelector, textSelector) : null;
    };
    const findFirstRowAfterHead = (dropdown, gid) => {
    const head = dropdown.querySelector(`li[data-wbo-dd-group="${CSS.escape(String(gid))}"]`);
        if (!head) return null;
        const nested = head.querySelector('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)');
        if (nested) return nested;
        let node = head.nextElementSibling;
        while (node) {
            if (node.matches('li[data-wbo-dd-group], li.select2-results__option--group')) break;
            if (node.matches('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)')) return node;
            node = node.nextElementSibling;
        }
        return null;
    };
    try {
        const lists = [...document.querySelectorAll('#wbo-mp-list, #wbo-pop-list')]
            .filter((el) => el instanceof HTMLElement && el.getClientRects().length > 0);
        const list = lists[lists.length - 1];
        if (list) {
            const sections = [...list.querySelectorAll('.wbo-mp-sec')];
            const globals = firstSectionRow(list.querySelector('[data-mp-globals-sec]'), '.wbo-mp-row-title', '.wbo-mp-row-text');
            const pinnedSection = list.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec') || null;
            const favorites = firstSectionRow(pinnedSection, '.wbo-mp-row-title', '.wbo-mp-row-text');
            const normalSections = sections.filter((section) => section.matches('.wbo-mp-sec:not(.wbo-mp-bare-sec):not([data-mp-globals-sec])')
                && !section.querySelector('[data-mp-toggle="__pinned__"]'));
            const normal = firstSectionRow(normalSections[0], '.wbo-mp-row-title', '.wbo-mp-row-text');
            return { ...empty, globals, favorites, normal };
        }
        const dropdowns = [...document.querySelectorAll('.select2-container--open .select2-dropdown, .select2-dropdown')];
        const dropdown = dropdowns[dropdowns.length - 1];
        if (!dropdown) return empty;
        const globals = measure(
            findFirstRowAfterHead(dropdown, '__active_globals__') || findFirstRowAfterHead(dropdown, '__globals__'),
            '.wbo-s2-title', '.wbo-s2-main',
        );
        const favorites = measure(findFirstRowAfterHead(dropdown, '__pinned__'), '.wbo-s2-title', '.wbo-s2-main');
        const normalHead = [...dropdown.querySelectorAll('li[data-wbo-dd-group]')]
            .find((head) => !['__active_globals__', '__globals__', '__pinned__', '__search_matches__'].includes(head.getAttribute('data-wbo-dd-group')));
        const normal = normalHead
            ? measure(findFirstRowAfterHead(dropdown, normalHead.getAttribute('data-wbo-dd-group')), '.wbo-s2-title', '.wbo-s2-main')
            : null;
        return { globals, favorites, normal };
    } catch {
        return empty;
    }
}

/**
 * Cross-check the numbers a bug report usually disagrees with: pinned vs mounted, books vs rows,
 * groups vs rendered sections, remembered folds vs actual folds.
 * @param {any} cls
 * @param {any} settings
 * @returns {Record<string, any>}
 */

export function diagConsistencyCheck(cls, settings) {
    const result = { mismatches: [] };
    try {
        const byName = cls?.byName;
        const pinned = (settings?.pinnedBooks || []).length;
        let pinnedMounted = 0;
        for (const meta of byName?.values?.() || []) {
            if (meta?.isPinned && meta?.isMounted) pinnedMounted += 1;
        }
        result.pinned = pinned;
        result.pinnedMounted = pinnedMounted;
        const rows = document.querySelectorAll('.gr-option').length;
        result.books = byName?.size || 0;
        result.rows = rows;
        const sections = document.querySelectorAll('.wbo-pop-section').length;
        result.groups = (settings?.groups || []).length;
        result.sections = sections;
        const remembered = Object.keys(settings?.dropdownCollapsed || {}).filter((key) => settings.dropdownCollapsed[key]).length;
        const collapsedNow = document.querySelectorAll('.wbo-pop-section.wbo-dd-collapsed').length;
        result.collapsedMemory = remembered;
        result.collapsedNow = collapsedNow;
        if (rows > 0 && result.books > 0 && rows < result.books) result.mismatches.push('rows<books');
        if (sections > 0 && result.groups > 0 && sections < result.groups) result.mismatches.push('sections<groups');
        if (pinned > 0 && pinnedMounted > pinned) result.mismatches.push('pinnedMounted>pinned');
        // The report is usually exported after the popover closed, when the DOM reads 0. Fall back to
        // the last open-stage snapshot so the numbers are not silently meaningless.
        if (rows === 0 && _diag.stages.length > 0) {
            const lastStage = _diag.stages[_diag.stages.length - 1];
            result.sampledFrom = 'stage:' + lastStage.stage;
            result.rows = lastStage.rows;
            result.sections = lastStage.sections;
            result.collapsedNow = lastStage.collapsedRows;
        } else {
            result.sampledFrom = 'live';
        }
        // A mismatch must carry the numbers, otherwise it is not actionable.
        result.mismatchDetail = {
            pinned,
            pinnedMounted,
            books: result.books,
            rows: result.rows,
            groups: result.groups,
            sections: result.sections,
            collapsedMemory: remembered,
            collapsedNow: result.collapsedNow,
        };
    } catch { /* diagnostics must never throw */ }
    return result;
}

/**
 * Record a snapshot of the live dropdown metrics at a named stage (open / rendered / search /
 * cleared). Cheap, and the only way to see values that vanish once the popover closes.
 * @param {string} stage
 * @param {Element | null} host
 * @param {string} [reason]
 */

export function snapshotDiagStage(stage, host, reason = '') {
    try {
        const listHost = host || document.querySelector('.gr-options, .gr-options-container');
        const rows = listHost ? [...listHost.querySelectorAll('.gr-option')] : [];
        const visibleRows = rows.filter((row) => row.getClientRects().length > 0).length;
        const popover = document.querySelector('[data-wbo-popover-role]');
        const panel = document.querySelector('.wbo-enhanced-search-panel');
        const hiddenCount = (cls) => rows.filter((row) => row.classList.contains(cls)).length;
        _diag.stages.push({
            stage,
            reason,
            at: Math.round(globalThis.performance?.now?.() || 0),
            role: popover?.getAttribute('data-wbo-popover-role') || '',
            rows: rows.length,
            visibleRows,
            hiddenRows: rows.length - visibleRows,
            hiddenBySearch: hiddenCount('wbo-enhanced-search-hidden') + hiddenCount('wbo-pop-search-hidden'),
            hiddenByPin: hiddenCount('wbo-dd-pin-hidden'),
            hiddenByDupe: hiddenCount('wbo-dd-dupe-hidden'),
            collapsedRows: rows.filter((row) => row.closest('.wbo-dd-collapsed')).length,
            popoverH: Math.round(popover?.getBoundingClientRect?.().height || 0),
            listHostH: Math.round(listHost?.getBoundingClientRect?.().height || 0),
            panelH: Math.round(panel?.getBoundingClientRect?.().height || 0),
            scrollTop: Math.round(listHost?.scrollTop || 0),
            pageScroll: Math.round(document.scrollingElement?.scrollTop || 0),
            sections: document.querySelectorAll('.wbo-pop-section').length,
            drawerOpen: Boolean(document.getElementById('WorldInfo')?.classList.contains('openDrawer')),
        });
        if (_diag.stages.length > 8) _diag.stages.shift();
    } catch { /* a snapshot must never break rendering */ }
}

/**
 * Record one user-visible action for the diagnostic report (label only).
 * @param {string} label
 */

export function pushDiagAction(label) {
    _diag.actions.push({ at: Date.now(), label });
    if (_diag.actions.length > 12) _diag.actions.shift();
}

/**
 * Replace every known book / character / group name inside a free-form string.
 * @param {string} text
 * @returns {string}
 */

export function sanitizeDiagText(text) {
    let out = String(text ?? '');
    const byName = _latestClassification?.byName;
    for (const [name, meta] of (byName || [])) {
        if (name) out = out.split(name).join('<book>');
        for (const owner of meta?.charOwners || []) {
            if (owner?.charName) out = out.split(owner.charName).join('<char>');
        }
    }
    for (const section of (_latestClassification?.orderedSections || [])) {
        if (section?.name) out = out.split(section.name).join('<group>');
    }
    out = out
        .replace(/https?:\/\/[^\s'")]+/gi, '<url>')
        .replace(/file:\/\/[^\s'")]+/gi, '<path>')
        .replace(/[A-Za-z]:\\[^\s'")]+/g, '<path>')
        .replace(/\/(?:Users|home|var|tmp|private|etc|sdcard|storage)\/[^\s'")]+/g, '<path>');
    return out.length > 240 ? `${out.slice(0, 240)}…` : out;
}

/**
 * Report the runtime facts that decide which rendering path the plugin takes. Deliberately
 * name-free so a user can paste it anywhere.
 * @returns {Record<string, any>}
 */

export function detectDiagnosticEnv() {
    const ua = String(globalThis.navigator?.userAgent || '');
    // 浏览器判定（用户 2026-11-30 要求：Edge / Firefox / Chrome / 套壳 WebView 都要能区分）。
    // 注意：TauriTavern 与安卓套壳浏览器的 UA 里同样带 Chrome/Edg，所以先判"外壳"再判内核。
    const isWebViewShell = /; wv\)/.test(ua) || /Tauri/i.test(ua) || Boolean(globalThis.__TAURITAVERN__ || globalThis.__TAURI_RUNNING__);
    const browser = /FxiOS\//i.test(ua) ? 'Firefox(iOS)'
        : /CriOS\//i.test(ua) ? 'Chrome(iOS)'
            : /Firefox\//.test(ua) ? 'Firefox'
                : /Edg\//.test(ua) ? (isWebViewShell ? 'WebView2(Edge内核)' : 'Edge')
                    : /Quark\//i.test(ua) ? 'Quark'
                        : /Chrome\//.test(ua) ? (isWebViewShell ? 'WebView(Chrome内核)' : 'Chrome')
                            : /Safari\//.test(ua) ? 'Safari'
                                : 'unknown';
    const os = /Windows NT/.test(ua) ? 'Windows'
        : /Android/.test(ua) ? 'Android'
            : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
                : /Mac OS X/.test(ua) ? 'macOS'
                    : /Linux/.test(ua) ? 'Linux'
                        : 'unknown';
    const width = Math.round(globalThis.innerWidth || 0);
    const height = Math.round(globalThis.innerHeight || 0);
    const ctx = getHostContext?.() || null;
    return {
        pluginVersion: PLUGIN_VERSION,
        host: isTauriTavern?.() ? 'TauriTavern' : 'SillyTavern',
        // SillyTavern often leaves `ctx.version` empty; fall back to the visible badge and DOM hints.
        stVersion: String(
            ctx?.version
            || ctx?.versionName
            || globalThis.SillyTavern?.version
            || document.querySelector('#version_display, #versionDisplay')?.textContent?.trim()
            || document.querySelector('.versionDisplay')?.textContent?.trim()
            || 'unknown',
        ),
        tauriVersion: String(globalThis.__TAURITAVERN__?.version || globalThis.__TAURITAVERN_VERSION__ || ''),
        browser,
        os,
        viewport: `${width}×${height}@${globalThis.devicePixelRatio || 1}x`,
        mobileViewport: Boolean(width <= 680),
        renderPath: (() => {
            if (typeof document === 'undefined') return _diag.lastRenderPath || 'none';
            if (document.querySelector('[data-wbo-popover-role="global"]')) return 'enhanced-script:global';
            if (document.querySelector('[data-wbo-popover-role="editor"]')) return 'enhanced-script:editor';
            if (document.querySelector('.select2-dropdown')) return 'select2';
            if (document.querySelector('#gr-global-dropdown-container, .gr-container-enhanced')) return 'enhanced-shell-idle';
            return _diag.lastRenderPath || 'none-open';
        })(),
        compatDropdownScript: Boolean(hasCompatibleDropdownScript?.()),
        // 能力探针：老 WebView（某些套壳浏览器 / 定制 APK）可能不支持这些特性，
        // 而我们的分组标题、粘滞、渐变色都依赖它们。写进报告里，避免再靠猜。
        caps: (() => {
            // WHY: selector conditions use the one-argument overload; forwarding undefined as a second argument reports false.
            const supports = (...args) => {
                try { return Boolean(globalThis.CSS?.supports?.(...args)); } catch { return false; }
            };
            return {
                colorMix: supports('color', 'color-mix(in srgb, red, blue)'),
                has: supports('selector(:has(*))'),
                contentVisibility: supports('content-visibility', 'auto'),
                optionalChaining: (() => {
                    try { return typeof (new Function('return ({}).a?.b')) === 'function' ? true : true; } catch { return false; }
                })(),
            };
        })(),
        /** 页面级报错环形缓冲（不含正文、URL、本地路径与书名），老 WebView 里的脚本错误只能靠它浮出来。 */
        jsErrors: _errorLog.slice(-6).map((item) => ({ ...item, message: sanitizeDiagText(item?.message || '') })),
        theme: (() => {
            const theme = String(getPowerUserSettings?.()?.theme || '');
            trackDiagEnvironment({ theme });
            return theme ? hashDiagLabel(theme) : '';
        })(),
        extensionSettingsKeys: Object.keys(ctx?.extensionSettings || {}).length,
    };
}

// ==================== 第三方「世界书优化」脚本的接管检测 ====================

/**
 * 判断第三方世界书优化脚本有没有**接管渲染** —— 看效果，不看它的开关。
 *
 * 为什么不读它的设置：我们拿不到它的键名（还会随版本改名），跨扩展读别人的私有设置很脆；
 * 而它的接管一定会在 DOM 上留下稳定指纹。这样也就不用再让用户回答「你那个开关开没开」。
 *
 * 与三个问题的对应：
 *   1) 「世界书新布局」开/关   → `entryList`: vue / native
 *   2) 「原版世界书优化」开/关 → `select2`: deferred|ready + `offscreen.contentVisibility`
 *   3) 手机专属还是桌面也有    → 报告自带 `viewport` + `pointer`；**本字段只代表当前这台设备**
 */

const _TAKEOVER_SAMPLE = { at: 0, data: null };

function _elementRows(list) {
    if (!list) return [];
    return Array.from(list.children).filter((el) => el instanceof Element);
}

function _looksVueRendered(el) {
    try {
        if (el.__vueParentComponent || el.__vnode || el.__vue__) return true;
        for (const attr of el.attributes || []) {
            if (/^data-v-/.test(attr.name)) return true;
        }
    } catch { /* ignore */ }
    return false;
}

/** 现场探一次（便宜：几个 getElementById + 属性扫描，不读任何正文）。 */
export function collectRenderTakeoverDiagnostics() {
    const out = {
        fresh: true,
        at: Date.now(),
        entryList: 'unavailable',   // vue | native | foreign | empty | unavailable
        rows: 0,
        vueRows: 0,
        uidRows: 0,
        select2: 'absent',          // ready | deferred | absent
        offscreen: null,            // { total, hidden, contentVisibility }
        pointer: 'unknown',         // coarse | fine
        extensionNamespaces: { count: 0, hashes: [] },
    };
    try {
        if (typeof matchMedia === 'function') {
            out.pointer = matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine';
        }
        const list = document.getElementById('world_popup_entries_list');
        if (list) {
            const rows = _elementRows(list);
            out.rows = rows.length;
            out.vueRows = rows.filter(_looksVueRendered).length;
            out.uidRows = rows.filter((el) => el.hasAttribute('uid')).length;
            if (rows.length === 0) out.entryList = 'empty';
            else if (out.vueRows > 0) out.entryList = 'vue';
            else if (out.uidRows > 0) out.entryList = 'native';
            else out.entryList = 'foreign';
            const hidden = rows.filter((el) => el.getClientRects().length === 0).length;
            const cvis = rows.filter((el) => {
                try { return getComputedStyle(el).contentVisibility === 'auto'; } catch { return false; }
            }).length;
            out.offscreen = { total: rows.length, hidden, contentVisibility: cvis };
        }
        const editorSel = document.getElementById('world_editor_select');
        const globalSel = document.getElementById('world_info');
        if (document.querySelector('.select2-container')) out.select2 = 'ready';
        else if (editorSel || globalSel) out.select2 = 'deferred';
        else out.select2 = 'absent';
        // 「谁在场」：只输出**脱敏哈希**，不写第三方名字（AGENTS §8 禁名约定）。
        const keys = Object.keys(getHostContext()?.extensionSettings || {});
        out.extensionNamespaces = { count: keys.length, hashes: keys.slice(0, 12).map((k) => hashDiagLabel(k)) };
    } catch { /* ignore */ }
    return out;
}

/** 每次按下顺手记一份样本（只在条目列表真的挂出来时才探，500ms 节流）。 */
export function noteRenderTakeoverSample() {
    try {
        if (Date.now() - _TAKEOVER_SAMPLE.at < 500) return;
        if (!document.getElementById('world_popup_entries_list')) return;
        _TAKEOVER_SAMPLE.at = Date.now();
        _TAKEOVER_SAMPLE.data = collectRenderTakeoverDiagnostics();
    } catch { /* ignore */ }
}

/** 报告用：优先现场探；现场拿不到条目列表就回落到最近一次按压的样本，并标 `stale`。 */
export function readRenderTakeover() {
    const fresh = collectRenderTakeoverDiagnostics();
    if (fresh.entryList !== 'unavailable' && fresh.entryList !== 'empty') {
        _TAKEOVER_SAMPLE.at = fresh.at;
        _TAKEOVER_SAMPLE.data = fresh;
        return fresh;
    }
    if (_TAKEOVER_SAMPLE.data) {
        const staleSeconds = Math.round((Date.now() - _TAKEOVER_SAMPLE.at) / 1000);
        return { ..._TAKEOVER_SAMPLE.data, fresh: false, staleSeconds };
    }
    return fresh;
}

/** 一行结论：直接回答「它那两个开关开没开」+「这是哪台设备」。 */
export function describeRenderTakeover(d, env = null) {
    if (!d) return '接管 unknown';
    const layout = d.entryList === 'vue' ? 'Vue接管(新布局=开)'
        : d.entryList === 'native' ? '原生(新布局=关)'
            : d.entryList === 'foreign' ? '第三方结构(不认识)'
                : d.entryList === 'empty' ? '空列表'
                    : '未取到';
    const cvis = d.offscreen?.contentVisibility || 0;
    const optimize = cvis > 0 ? `开(cvis ${cvis}/${d.offscreen?.total || 0})`
        : d.select2 === 'deferred' ? '疑似开(Select2延迟)'
            : d.select2 === 'ready' ? '关/未开'
                : '未取到';
    const parts = [
        `接管 条目列表=${layout}`,
        `原优化=${optimize}`,
        `Select2=${d.select2}`,
        `离屏=${d.offscreen ? `${d.offscreen.hidden}/${d.offscreen.total}` : '-'}`,
        `指针=${d.pointer}`,
        `命名空间=${d.extensionNamespaces?.count ?? '-'}`,
    ];
    if (typeof document !== 'undefined') {
        // Duplicate ids are exactly the third-party clone symptom; these are structure-only.
        parts.push(`全局框=${document.querySelectorAll('#world_info').length}`);
        parts.push(`选择器容器=${document.querySelectorAll('#WIMultiSelector .select2-container').length}`);
        parts.push(`已接管=${document.querySelectorAll('[data-wbo-global-decorated]').length}`);
    }
    if (env?.viewport) parts.push(`视口=${env.viewport}`);
    if (d.fresh === false) parts.push(`(样本 ${d.staleSeconds ?? '?'}s 前)`);
    return parts.join(' ');
}

/**
 * Read-only consistency audit (v2.35.234). Returns four categories of counts + at most five
 * redacted samples each. It never writes settings/DOM, and it never emits a real book/group name:
 * samples use `#1`, `#2`, … in discovery order.
 *
 * @param {{
 *   settings?: Record<string, any>,
 *   classification?: { byName?: Map<string, any> },
 *   activeGlobals?: Iterable<string>,
 *   manualFoldAll?: Iterable<string>,
 *   manualFoldSingle?: Iterable<string>,
 *   doc?: Document | null,
 *   openGlobalDropdownCount?: number,
 *   cleanupMapSize?: number,
 *   observerCount?: number,
 *   lifecycleActive?: boolean,
 *   barScrollMemoryKeys?: number,
 *   globalInstanceIds?: number,
 *   listenerCount?: number | null,
 * }} [input]
 */
export function buildConsistencyAudit(input = {}) {
    const settings = input.settings && typeof input.settings === 'object' ? input.settings : {};
    const doc = input.doc || (typeof document !== 'undefined' ? document : null);
    const multipleIdentities = [];
    const stateConflicts = [];
    const instanceConflicts = [];
    const duplicateRegistrations = [];
    const crossViewDifferences = [];
    const active = new Set(input.activeGlobals || []);
    const pinned = new Set(Array.isArray(settings.pinnedBooks) ? settings.pinnedBooks : []);
    const excludedGroups = new Set([
        ...getEffectiveHiddenGroupIds(settings, 'editor'),
        ...getEffectiveHiddenGroupIds(settings, 'global'),
    ]);
    let bookSeq = 0;

    // 1) Multiple identities: one book shown in more than one block.
    const byName = input.classification?.byName;
    if (byName && typeof byName.values === 'function') {
        for (const meta of byName.values()) {
            const name = String(meta?.realName || meta?.primaryTitle || '').trim();
            if (!name) continue;
            const ids = [];
            if (meta?.isCurrentChatCharBook) ids.push('current-char');
            if (active.has(name)) ids.push('active-global');
            if (pinned.has(name) || meta?.isPinned) ids.push('pinned');
            const gid = String(meta?.groupId || '');
            if (gid === '__char__') {
                if (!meta?.isCurrentChatCharBook) ids.push('char-group');
            } else if (gid === '__ungrouped__') {
                ids.push('ungrouped');
            } else if (gid) {
                ids.push('group');
            }
            if (gid && excludedGroups.has(gid)) ids.push('excluded');
            const unique = [...new Set(ids)];
            if (unique.length > 1) {
                bookSeq += 1;
                multipleIdentities.push({ book: `#${bookSeq}`, identities: unique });
            }
        }
    }

    // 2) Two stores for the same semantic disagree.
    const foldAll = settings.dropdownCollapsed && typeof settings.dropdownCollapsed === 'object' ? settings.dropdownCollapsed : {};
    const foldSingle = settings.dropdownCollapsedSingle && typeof settings.dropdownCollapsedSingle === 'object' ? settings.dropdownCollapsedSingle : {};
    for (const gid of (input.manualFoldAll || [])) {
        if (foldAll[gid] !== true) stateConflicts.push({ key: 'manualFoldAll', detail: 'manual fold has no collapsed=true in dropdownCollapsed' });
    }
    for (const gid of (input.manualFoldSingle || [])) {
        if (foldSingle[gid] !== true) stateConflicts.push({ key: 'manualFoldSingle', detail: 'manual fold has no collapsed=true in dropdownCollapsedSingle' });
    }
    for (const gid of new Set([...Object.keys(foldAll), ...Object.keys(foldSingle)])) {
        if (Object.prototype.hasOwnProperty.call(foldAll, gid)
            && Object.prototype.hasOwnProperty.call(foldSingle, gid)
            && Boolean(foldAll[gid]) !== Boolean(foldSingle[gid])) {
            // Expected by design (view-level isolation); reported for the audit table only.
            crossViewDifferences.push({ key: 'fold', detail: 'all/single stores differ for one gid' });
        }
    }
    const charExcluded = excludedGroups.has('__char__');
    if (Boolean(settings.showCharBooks) !== !charExcluded) {
        stateConflicts.push({ key: 'showCharBooks', detail: 'derived value differs from exclusion lists' });
    }
    if (doc?.getElementById) {
        const hostReady = Boolean(doc.getElementById('WorldInfo') || doc.getElementById('WI_panel_pin_div'));
        if (hostReady) {
            const mode = settings.nativeQuickActionsMode || 'split';
            const expected = mode === 'off' ? [] : mode === 'merged' ? ['wbo-wi-merged-btn'] : [
                ...(settings.showNativeComboBtn !== false ? ['wbo-wi-combo-btn'] : []),
                ...(settings.showNativeExcludeBtn !== false ? ['wbo-wi-exclude-btn'] : []),
                ...(settings.showNativeEntrySearchBtn !== false ? ['wbo-wi-entry-search-btn'] : []),
            ].sort();
            const box = doc.getElementById('wbo-wi-quick-actions');
            const actual = box ? [...box.querySelectorAll('[id^="wbo-wi-"]')].map((el) => el.id).sort() : [];
            if (expected.join('|') !== actual.join('|')) {
                stateConflicts.push({ key: 'nativeQuickActionsMode', detail: `expected ${expected.length} buttons, found ${actual.length}` });
            }
        }
    }

    // 3) Two owners for one DOM surface.
    if (doc?.querySelectorAll) {
        const bars = doc.querySelectorAll('.wbo-global-dd-bar').length;
        const openDropdowns = Number(input.openGlobalDropdownCount) || 0;
        if (openDropdowns <= 1 && bars > 1) {
            instanceConflicts.push({ key: 'global-dd-bar', detail: `${bars} bars while ${openDropdowns} dropdown(s) open` });
        }
        const pills = doc.querySelectorAll('#wbo-restore-pill').length;
        if (pills > 1) instanceConflicts.push({ key: 'restore-pill', detail: `${pills} pills` });
        const containers = [
            doc.getElementById('wbo-mp-list'),
            ...doc.querySelectorAll('#WIMultiSelector .select2-container'),
        ].filter(Boolean);
        for (const container of containers) {
            const seen = new Set();
            for (const row of container.querySelectorAll('[data-wbo-pill-row]')) {
                const name = row.getAttribute('data-wbo-world') || row.textContent?.trim() || '';
                if (!name) continue;
                if (seen.has(name)) {
                    instanceConflicts.push({ key: 'pill-row', detail: 'duplicate pill-marked row in one container' });
                    break;
                }
                seen.add(name);
            }
        }
        const memoryKeys = Number(input.barScrollMemoryKeys) || 0;
        const instanceIds = Number(input.globalInstanceIds) || 0;
        if (memoryKeys > instanceIds) {
            instanceConflicts.push({ key: 'bar-scroll-memory', detail: `${memoryKeys} keys for ${instanceIds} instance(s)` });
        }
    }

    // 4) Duplicate registration / cleanup imbalance.
    const cleanupSize = Number(input.cleanupMapSize) || 0;
    const openDropdowns = Number(input.openGlobalDropdownCount) || 0;
    if (cleanupSize > openDropdowns) {
        duplicateRegistrations.push({ key: 'global-cleanup', detail: `${cleanupSize} cleanup entries for ${openDropdowns} open dropdown(s)` });
    }
    const observerCount = Number(input.observerCount) || 0;
    if (observerCount > 0 && input.lifecycleActive === false) {
        duplicateRegistrations.push({ key: 'observers', detail: `${observerCount} observer(s) without an active lifecycle` });
    }

    const cap = (list) => list.slice(0, 5);
    return {
        version: PLUGIN_VERSION,
        at: new Date().toISOString(),
        multipleIdentities: { count: multipleIdentities.length, samples: cap(multipleIdentities) },
        stateConflicts: { count: stateConflicts.length, samples: cap(stateConflicts) },
        instanceConflicts: { count: instanceConflicts.length, samples: cap(instanceConflicts) },
        duplicateRegistrations: {
            count: duplicateRegistrations.length,
            samples: cap(duplicateRegistrations),
            details: {
                lifecycleActive: input.lifecycleActive !== false,
                observers: observerCount,
                cleanupEntries: cleanupSize,
                openGlobalDropdowns: openDropdowns,
                listeners: Number.isFinite(input.listenerCount) ? input.listenerCount : null,
            },
        },
        crossViewDifferences: { count: crossViewDifferences.length, samples: cap(crossViewDifferences) },
    };
}


// ==================== 残留探测：我们的节点挂在"不该出现"的地方 ====================

/**
 * 只读扫描：世界书面板里是否出现**本该只在下拉里**的节点，或者原生多选被暴露出来。
 *
 * 起因（用户 2026-11-30 截图）：全局世界书面板本体里多出一块"按分组列出的已挂载书"，
 * 退出下拉也不消失，挤占界面。能产生这种块的只有三处（分组标题 optgroup / 注入的下拉分组头 /
 * 编辑器镜像块），光看截图分不清是哪一处 —— 所以让报告直接报出**节点的 class 链**。
 *
 * @returns {string[]} 形如 `.select2-dropdown@div#WorldInfo>div.select2-container`，最多 6 条
 */
export function collectStrayWboNodes() {
    const strays = [];
    try {
        const scope = document.getElementById('WorldInfo') || document.body;
        const chain = (el) => {
            const parts = [];
            let node = el;
            for (let depth = 0; node && depth < 3; depth += 1) {
                const id = node.id ? `#${node.id}` : '';
                const cls = typeof node.className === 'string' && node.className
                    ? '.' + node.className.trim().split(/\s+/).filter((c) => /^wbo-|^select2|^gr-/.test(c)).slice(0, 2).join('.')
                    : '';
                parts.unshift(`${(node.tagName || 'node').toLowerCase()}${id}${cls}`);
                node = node.parentElement;
            }
            return parts.join('>');
        };
        // 报告面板里可见的插件弹层、增强弹层和宿主下拉。
        const selectors = [
            '.select2-dropdown', '.select2-container--open',
            '.wbo-mp-sec', '.wbo-gs-display', '.wbo-gs-pop', '.wbo-dd-pill-scroll',
            '#wbo-mobile-picker-overlay', '#wbo-mobile-editor-trigger',
            '.wbo-pop-sections', '[data-wbo-enhanced-world]', '.wbo-foreign-head', '[data-wbo-foreign-head]',
        ];
        for (const selector of selectors) {
            for (const el of scope.querySelectorAll(selector)) {
                if (!(el instanceof Element)) continue;
                if (el.closest('#wbo-mobile-picker-overlay') && selector !== '#wbo-mobile-picker-overlay') continue;
                if (el.getClientRects().length === 0) continue;
                const pos = (() => { try { return getComputedStyle(el).position; } catch { return '?'; } })();
                strays.push(`${selector}@${chain(el)}${pos === 'static' ? '!inline' : ''}`);
                if (strays.length >= 6) break;
            }
            if (strays.length >= 6) break;
        }
        // 原生多选被暴露（select2 本该用 select2-hidden-accessible 把它藏起来）
        for (const id of ['world_info', 'world_editor_select']) {
            const sel = document.getElementById(id);
            if (!(sel instanceof HTMLSelectElement)) continue;
            if (sel.classList.contains('select2-hidden-accessible')) continue;
            if (sel.getClientRects().length === 0) continue;
            strays.push(`select-visible:${id}:${sel.options.length}opt/${sel.querySelectorAll('optgroup').length}grp`);
        }
    } catch { /* ignore */ }
    return strays.slice(0, 6);
}

// ==================== 面板几何：多出来的线 / 空白带（只报数字） ====================

/**
 * 量「胶囊行 → 当前角色块 → 下一个分组」之间的几何：像素间隙、每条边框宽度、是否叠加了阴影线。
 *
 * 起因（用户 2026-11-30）：手机上「当前角色」那块上下各多一条线、还夹一小段空白，和分组胶囊不贴合。
 * 光看截图分不清是哪条 border / padding / box-shadow 贡献的，所以让报告直接把数字带出来。
 * 只读几何，**不读任何文本**（书名/条目/角色名一概不碰）。
 */
export function collectPickerBoxStats() {
    try {
        const list = document.getElementById('wbo-mp-list') || document.getElementById('wbo-pop-list');
        if (!(list instanceof HTMLElement) || list.getClientRects().length === 0) return null;
        const num = (v) => Math.round(parseFloat(v) || 0);
        const box = (el) => {
            const c = getComputedStyle(el);
            const head = el.querySelector('.wbo-mp-sec-head');
            return {
                h: Math.round(el.getBoundingClientRect().height),
                pt: num(c.paddingTop),
                pb: num(c.paddingBottom),
                bt: num(c.borderTopWidth),
                bb: num(c.borderBottomWidth),
                mt: num(c.marginTop),
                mb: num(c.marginBottom),
                sh: head && getComputedStyle(head).boxShadow !== 'none' ? 1 : 0,
                k: el.className.replace(/\bwbo-/g, '').split(/\s+/).slice(0, 3).join('.'),
            };
        };
        const kids = [...list.children].slice(0, 4);
        const pills = document.querySelector('.wbo-mp-pills-row');
        const first = kids[0];
        const sheet = list.closest('.wbo-mp-popover');
        const gapPills = (pills && first)
            ? Math.round(first.getBoundingClientRect().top - pills.getBoundingClientRect().bottom)
            : null;
        // 相邻两块之间的"线数" = 上块的 border-bottom + 下块的 border-top + 下块分组头的阴影线
        const linesBetween = kids.slice(0, -1).map((el, i) => {
            const a = box(el);
            const next = kids[i + 1];
            const b = box(next);
            // 只有「折叠的分组」那一行头，阴影才落在块边界上；展开组的阴影在它头下方，不该计入边界。
            const shadowAtBoundary = next.classList.contains('is-collapsed') ? b.sh : 0;
            return a.bb + b.bt + shadowAtBoundary;
        });
        return {
            vp: `${globalThis.innerWidth || 0}x${globalThis.innerHeight || 0}`,
            sheetH: sheet ? Math.round(sheet.getBoundingClientRect().height) : null,
            sheetMaxH: sheet ? getComputedStyle(sheet).maxHeight : null,
            listH: list.clientHeight,
            scrollH: list.scrollHeight,
            gapPills,
            linesBetween,
            blocks: kids.map(box),
        };
    } catch { return null; }
}

/** 一行结论：直接看出哪一段多线、多空白。 */
export function describePickerBoxStats(stat) {
    if (!stat) return '面板 未打开';
    const blocks = (stat.blocks || []).map((b) => `${b.k}[${b.h}px pad${b.pt}/${b.pb} bT${b.bt} bB${b.bb} sh${b.sh}]`);
    return [
        `面板 ${stat.sheetH ?? '-'}(上限${stat.sheetMaxH ?? '-'}) 列表${stat.listH}/${stat.scrollH}`,
        `胶囊后间隙 ${stat.gapPills ?? '-'}px`
        , `块间线数 ${(stat.linesBetween || []).join(',') || '-'}`
        , `视口 ${stat.vp}`
        , blocks.join(' ')
    ].join(' | ');
}

export function recordOpen(select, signal, capture) {
    recordDropdownSnapshot(select, 'open');
    const cancel = () => clearTimeout(timer);
    const timer = setTimeout(() => {
        signal.removeEventListener('abort', cancel);
        if (!signal.aborted) capture(select);
    }, 120);
    signal.addEventListener('abort', cancel, { once: true });
}

export function startNativeDiagnostics(signal) {
    signal.addEventListener('abort', clearNativeDiagnostics, { once: true });
    installDrawerWatcher();
    installErrorCapture({ signal });
    // IME / search-box lifecycle: the "typing closes the search box but the keyboard stays"
    // report can only be proven with composition + blur counters.
    let composing = false;
    document.addEventListener('compositionstart', (event) => {
        composing = true;
        _diag.ime.compositionStart += 1;
        pushDiagUi('ime-start', event.target instanceof Element ? event.target : null);
    }, { capture: true, signal });
    document.addEventListener('compositionend', (event) => {
        composing = false;
        _diag.ime.compositionEnd += 1;
        pushDiagUi('ime-end', event.target instanceof Element ? event.target : null);
    }, { capture: true, signal });
    document.addEventListener('focusin', (event) => {
        const target = event.target;
        if (target instanceof Element && target.closest('.gr-search-input, .gr-search-box, .wbo-enhanced-search-panel')) {
            _diag.ime.focus += 1;
        }
    }, { capture: true, signal });
    document.addEventListener('focusout', (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (!target.closest('.gr-search-input, .gr-search-box')) return;
        _diag.ime.blur += 1;
        if (composing) _diag.ime.blurDuringComposition += 1;
        pushDiagUi('search-blur', target);
    }, { capture: true, signal });
    globalThis.window.addEventListener?.('error', (event) => {
        const message = String(event?.message || event?.error?.message || 'error');
        _diag.errors.push(sanitizeDiagText(message));
        if (_diag.errors.length > 6) _diag.errors.shift();
    }, { signal });
    // A rejected promise used to be invisible: `errors: []` then wrongly read as "nothing failed".
    globalThis.window.addEventListener?.('unhandledrejection', (event) => {
        const reason = event?.reason;
        const message = String(reason?.message || reason || 'unhandled-rejection');
        _diag.errors.push('promise: ' + sanitizeDiagText(message));
        if (_diag.errors.length > 6) _diag.errors.shift();
    }, { signal });
}

export function attachEditorTrace(resultsList, selectEl, $, signal) {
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
    const dispose = () => {
        signal.removeEventListener('abort', dispose);
        desktopTrace = null;
        resultsList.removeEventListener('pointerdown', tracePress, true);
        resultsList.removeEventListener('pointerup', traceRelease, true);
        $(selectEl).off?.('change.wboPickerTrace', traceChange);
    };
    signal.addEventListener('abort', dispose, { once: true });
    resultsList.addEventListener('pointerdown', tracePress, true);
    resultsList.addEventListener('pointerup', traceRelease, true);
    $(selectEl).on?.('change.wboPickerTrace', traceChange);
    return dispose;
}
