import { createSharedThemeObserver } from './core/theme-observer.js';
/** Shared window controls, overlays and panel utilities. */

import {
    applyTauriSurface,
    getPowerUserSettings,
    showToast,
    topVisibleOpenDialog,
} from './host.js';
import { syncLiquidStyleSheets } from './liquid-styles.js';
import { applyAmbientLiquidVars, clearAmbientLiquidVars, computeAdaptiveLiquidInk, computeContrastAccentFg, deriveAmbientLiquidPalette, getLiquidPaletteSeed, normalizeLiquidBlur, normalizeLiquidCustomAccent, normalizeLiquidOpacity, normalizePanelCornerStyle, resolveLiquidPalette, resolveLiquidPreset } from './liquid-palettes.js';
import { bindNoticeBottomClearance, bindSegmentedTracks, destroySegmentedTracks, CHRONO_TOAST_ID, createChronoToastElement, registerChronoToastHandler, registerUndoBannerHandler, setUndoBannerActive, showChronoToast } from './interaction-primitives.js';
import { isLowMemMobile, isPhoneLike } from './core/env.js';
import { recoverWindowOnReopen, syncWindowFullscreenIcon } from './window-controls-state.js';
import { beginPanelDragDiagnostic, prepareDiagnosticMenu } from './core/diag-proxy.js';
import { colorChannels, composite, ensureDropdownSurface, luminance, opaqueHostPaint } from './native-filter/bar-mount.js';
import { createDesktopMaximizeController } from './desktop-maximize.js';
import { defaultDesktopBox, fitDesktopBox, readDesktopBox, saveDesktopBox } from './desktop-window.js';
import { flushHostScrollGuard } from './scroll-guard.js';

const CHAR_TOGGLE_BTN_ID = 'wbo-hdr-show-char';

const WI_QUICK_ACTIONS_ID = 'wbo-wi-quick-actions';

const WAND_ENTRY_ID = 'wbo-wand-entry';

const MANAGER_OVERLAY_ID = 'wbo-manager-overlay';

// Ownership boundary for native enhancement teardown. Internal panel pickers
// and their host-theme surfaces survive disabling the native integration.
export function isInternalWboPicker(node) {
    return Boolean(node?.closest?.('.wbo-modal-overlay, .weg-modal-backdrop, #wbo-manager-overlay'));
}


const GROUP_MGR_OVERLAY_ID = 'wbo-gm-floating-overlay';

const SUBMODAL_OVERLAY_ID = 'wbo-submodal-overlay';

const PROMPT_OVERLAY_ID = 'wbo-prompt-overlay';

let _callbacks = null;

const _sessionMobileBoxes = new Map();

/** @type {Map<string, { total: number, enabledCount: number, entries: Array<any> }>} */
const _previewCache = new Map();

function placeOverlayAboveOpenPanels(overlay) {
    if (!(overlay instanceof HTMLElement)) return;
    // WHY: Prompts and their children share a stack with the entry groups window.
    const panels = [...document.querySelectorAll('.wbo-modal-overlay, .weg-modal-backdrop')]
        .filter((panel) => (
            panel instanceof HTMLElement
            && (panel === overlay || (!panel.hidden && panel.getClientRects().length > 0))
        ));
    panels.sort((a, b) => {
        if (a === overlay) return 1;
        if (b === overlay) return -1;
        const stackA = _subModalStack.indexOf(a);
        const stackB = _subModalStack.indexOf(b);
        if (stackA >= 0 && stackB >= 0 && stackA !== stackB) return stackA - stackB;
        const za = Number.parseInt(a.style.zIndex || getComputedStyle(a).zIndex, 10) || 10010;
        const zb = Number.parseInt(b.style.zIndex || getComputedStyle(b).zIndex, 10) || 10010;
        return za - zb;
    });
    // WHY: The exposed book list remains interactive underneath its group management window.
    if (overlay.id === MANAGER_OVERLAY_ID) {
        const groupManagerIndex = panels.findIndex((panel) => panel.id === GROUP_MGR_OVERLAY_ID);
        if (groupManagerIndex !== -1) panels.push(...panels.splice(groupManagerIndex, 1));
    }
    // WHY: A panel raises itself on every pointerdown. An already-open blocking dialog (settings / delete confirm)
    // must stay on top of it, otherwise it is buried and the button looks dead ("设置打不开/删除没反应").
    // Non-blocking floating windows (`wbo-floating-overlay`, e.g. settings/stitch/dedup) can swap order freely
    // with the manager, while still keeping blocking dialogs above themselves.
    const isBlockingSubmodal = (panel) => (
        panel.classList.contains('wbo-submodal-overlay')
        && !panel.classList.contains('wbo-floating-overlay')
    );
    if (!isBlockingSubmodal(overlay)) {
        const overlayIsSubmodal = overlay.classList.contains('wbo-submodal-overlay');
        const overlayZ = overlayIsSubmodal ? Number.parseInt(overlay.style.zIndex, 10) : Number.NaN;
        const keepAbove = (panel) => {
            if (!isBlockingSubmodal(panel)) return false;
            if (!overlayIsSubmodal) return true;
            if (!Number.isFinite(overlayZ)) return false;
            const panelZ = Number.parseInt(panel.style.zIndex || getComputedStyle(panel).zIndex, 10) || 10010;
            return panelZ > overlayZ;
        };
        const dialogs = panels.filter(keepAbove);
        if (dialogs.length > 0) {
            panels.splice(0, panels.length,
                ...panels.filter((panel) => !keepAbove(panel)),
                ...dialogs);
        }
    }
    const firstPromptIdx = panels.findIndex((panel) => panel.classList.contains('wbo-prompt-overlay'));
    let minBandZ = 0;
    panels.forEach((panel, idx) => {
        // WHY: Native mobile stylesheets sometimes pin `z-index` on dialogs with !important; an inline
        // important declaration keeps our dialogs above the panel instead of silently opening behind it.
        // Keep blocking prompt overlays (and any child submodal stacked above them) in the 10300+ band
        // so prompts never fall below minimized pills (10100) or body portals (10200..10210) while
        // preserving strict monotonic stacking order.
        const baseZ = (firstPromptIdx >= 0 && idx >= firstPromptIdx)
            ? 10300 + (idx - firstPromptIdx)
            : Math.min(10099, 10010 + idx);
        const panelMinZ = Number.parseInt(panel.dataset?.wboMinZ || '0', 10) || 0;
        let resolvedZ = baseZ;
        if (panelMinZ > 0) {
            resolvedZ = Math.max(baseZ, panelMinZ, minBandZ + 1);
            minBandZ = resolvedZ;
        } else if (minBandZ > 0) {
            // Keep child prompts/confirm dialogs stacked above elevated overlays (still far below 2147483000 toasts).
            resolvedZ = Math.max(baseZ, minBandZ + 1);
            minBandZ = resolvedZ;
        }
        const nextZ = String(resolvedZ);
        if (panel.style.getPropertyValue('z-index') !== nextZ || panel.style.getPropertyPriority('z-index') !== 'important') {
            panel.style.setProperty('z-index', nextZ, 'important');
        }
    });
}

function bringOverlayToFront(overlay) {
    const stackIndex = _subModalStack.indexOf(overlay);
    if (stackIndex >= 0 && stackIndex < _subModalStack.length - 1) {
        _subModalStack.splice(stackIndex, 1);
        _subModalStack.push(overlay);
    }
    placeOverlayAboveOpenPanels(overlay);
}

/** @type {Set<{ id: string, close: () => void, contains?: (target: Node) => boolean }>} */
const _openPopovers = new Set();
const subModalCloseProtection = new WeakMap();
let _popoverGlobalListenersBound = false;
let _popoverOutsideHandler = null;
let _popoverKeyHandler = null;

function ensurePopoverGlobalListeners() {
    if (_popoverGlobalListenersBound || typeof document === 'undefined') return;
    _popoverGlobalListenersBound = true;
    _popoverOutsideHandler = (e) => {
        if (_openPopovers.size === 0) return;
        const target = e.target;
        for (const entry of [..._openPopovers]) {
            if (entry.managedOutsideClose) continue;
            if (typeof entry.contains === 'function' && target && entry.contains(target)) continue;
            _openPopovers.delete(entry);
            try { entry.close(); } catch { /* ignore */ }
        }
        if (_openPopovers.size === 0) unbindPopoverGlobalListeners();
    };
    _popoverKeyHandler = (e) => {
        if (e.key !== 'Escape' || e.isComposing || _openPopovers.size === 0) return;
        dismissAllPopovers();
    };
    document.addEventListener('pointerdown', _popoverOutsideHandler, true);
    document.addEventListener('click', _popoverOutsideHandler, true);
    document.addEventListener('keydown', _popoverKeyHandler, true);
}

function unbindPopoverGlobalListeners() {
    if (_popoverGlobalListenersBound && typeof document !== 'undefined') {
        if (_popoverOutsideHandler) {
            document.removeEventListener('pointerdown', _popoverOutsideHandler, true);
            document.removeEventListener('click', _popoverOutsideHandler, true);
        }
        if (_popoverKeyHandler) {
            document.removeEventListener('keydown', _popoverKeyHandler, true);
        }
    }
    _popoverOutsideHandler = null;
    _popoverKeyHandler = null;
    _popoverGlobalListenersBound = false;
}

function disposePopoverGlobalListeners() {
    dismissAllPopovers();
    unbindPopoverGlobalListeners();
    disposeTapBlockerHealer();
}

/**
 * Dismiss all currently registered floating popovers / menus except an optional `exceptId`.
 * @param {string} [exceptId]
 */
function dismissAllPopovers(exceptId = '') {
    for (const entry of [..._openPopovers]) {
        if (exceptId && entry.id === exceptId) continue;
        _openPopovers.delete(entry);
        try { entry.close(); } catch { /* ignore */ }
    }
    if (_openPopovers.size === 0) unbindPopoverGlobalListeners();
}

/**
 * Register an open floating popover so clicking outside it, clicking any unrelated button,
 * opening another popover, or pressing Escape closes it automatically.
 * @param {{ id: string, close: () => void, contains?: (target: Node) => boolean }} entry
 * @returns {() => void}
 */
function registerOpenPopover(entry) {
    if (!entry || typeof entry.close !== 'function') return () => {};
    if (_openPopovers.has(entry)) return () => {};
    dismissAllPopovers();
    _openPopovers.add(entry);
    ensurePopoverGlobalListeners();
    return () => {
        _openPopovers.delete(entry);
        if (_openPopovers.size === 0) unbindPopoverGlobalListeners();
    };
}

// Close on the second physical press, before a host can remount the trigger.
// Consume only that press's trailing click; keyboard and new pointer gestures
// must still activate normally.
export function bindPopoverPressToggle(trigger, isOpen, close, { captureRoot = trigger } = {}) {
    let releasePress = () => {};
    const doc = trigger.ownerDocument || globalThis.document;
    const down = event => {
        if (captureRoot !== trigger && !trigger.contains(event.target)) return;
        if (event.isPrimary === false || event.button !== 0 || !isOpen()) return;
        releasePress();
        // Capture the trailing click even if host reconciliation replaces the trigger
        // between pointerdown and click. A new pointer or key releases this gesture.
        let timer;
        const reset = () => {
            clearTimeout(timer);
            doc?.removeEventListener('click', click, true);
            doc?.removeEventListener('pointerdown', next, true);
            doc?.removeEventListener('pointercancel', reset, true);
            doc?.removeEventListener('keydown', reset, true);
            releasePress = () => {};
        };
        const next = nextEvent => { if (nextEvent !== event) reset(); };
        const click = clickEvent => {
            reset();
            if (clickEvent.detail === 0 && !clickEvent.pointerType && !clickEvent.sourceCapabilities?.firesTouchEvents) return;
            clickEvent.preventDefault();
            clickEvent.stopImmediatePropagation();
        };
        doc?.addEventListener('click', click, true);
        doc?.addEventListener('pointerdown', next, true);
        doc?.addEventListener('pointercancel', reset, true);
        doc?.addEventListener('keydown', reset, true);
        timer = setTimeout(reset, 350);
        releasePress = reset;
        close();
    };
    captureRoot.addEventListener('pointerdown', down, true);
    // A close-triggered disposal deliberately retains only the one-shot gesture
    // guard until its trailing click, next gesture, or 350 ms safety timeout.
    return () => captureRoot.removeEventListener('pointerdown', down, true);
}

/** Tall touch screens in portrait (e.g. iPad) get taller window caps; phones and desktops keep theirs. */
function isTallTouchPortrait() {
    const vw = globalThis.innerWidth || document.documentElement?.clientWidth || 0;
    const vh = globalThis.innerHeight || document.documentElement?.clientHeight || 0;
    const coarse = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches;
    return coarse && vw > 680 && vh > vw && vh >= 900;
}

/**
 * @param {number} baseVh
 * @param {number} ratio
 * @param {number} cap height cap used on phones and desktops
 */
function stableWindowHeight(baseVh, ratio, cap) {
    const limit = isTallTouchPortrait() ? Math.max(cap, baseVh - 140) : cap;
    return Math.round(Math.min(baseVh * (isTallTouchPortrait() ? 0.88 : ratio), limit));
}

function isDesktopAutoFocusAllowed() {
    const w = globalThis.innerWidth || (typeof document !== 'undefined' ? document.documentElement?.clientWidth : 0) || 0;
    const coarse = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches;
    const ua = String(globalThis.navigator?.userAgent || '');
    const platform = String(globalThis.navigator?.platform || '');
    const ipadTouch = /iPad/i.test(ua) || (/Macintosh|MacIntel/i.test(`${ua} ${platform}`) && (globalThis.navigator?.maxTouchPoints || 0) > 1);
    return w > 680 && !coarse && !ipadTouch && !isPhoneLike();
}

function bindImeSafeEnter(inputEl, onEnter, { preventDefault = true } = {}) {
    if (!(inputEl instanceof HTMLElement) || typeof onEnter !== 'function') return;
    let composing = false;
    inputEl.addEventListener('compositionstart', () => { composing = true; });
    inputEl.addEventListener('compositionend', () => { composing = false; });
    inputEl.addEventListener('keydown', (ev) => {
        if (ev.isComposing || ev.keyCode === 229 || composing) return;
        if (ev.key === 'Enter') {
            if (preventDefault) ev.preventDefault();
            onEnter(ev);
        }
    });
}

const UNDO_SVG = '<svg class="wbo-undo-svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
/** Standard History (clock + counter-clockwise arc) — used by 撤销 / 历史回退, never a reply arrow. */
const HISTORY_SVG = '<svg class="wbo-undo-svg wbo-history-svg" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>';
const CLOSE_SVG = '<svg class="wbo-close-svg" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5"/></svg>';

let _hostThemeCache = null;

function invalidateHostThemeCache() {
    _hostThemeCache = null;
}

function detectHostThemeClass() {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return 'wbo-theme-dark';
    const host = document.getElementById?.('WorldInfo') || document.getElementById?.('world_popup');
    const nodes = [document.documentElement, document.body, host].filter(Boolean);
    // WHY: Computed declarations are live even when an external stylesheet changes without a class or theme change.
    const cache = _hostThemeCache;
    const styles = nodes.map((el, i) => cache?.nodes[i] === el ? cache.styles[i] : getComputedStyle(el));
    const layers = styles.map(s => [s.backgroundColor, s.color, s.getPropertyValue?.('--SmartThemeBlurTintColor'),
        s.getPropertyValue?.('--SmartThemeBodyColor')]);
    const signature = [getPowerUserSettings()?.theme, ...nodes, ...layers.flat()];
    if (cache?.signature.length === signature.length && signature.every((v, i) => v === cache.signature[i])) return cache.value;

    let paint = [0, 0, 0, 0], tint = paint, tokenInk = paint;
    for (const [i, [background, , blur, body]] of layers.entries()) {
        const layer = colorChannels(background || '');
        const token = colorChannels(blur?.trim() || '');
        const text = colorChannels(body?.trim() || '');
        if (token[3]) tint = token;
        if (text[3]) tokenInk = text;
        // Only fall back to --SmartThemeBlurTintColor when the host drawer itself is transparent;
        // an explicit non-transparent host background renders on its own without an unapplied tint backing.
        if (nodes[i] === host && !layer[3]) paint = composite(tint, paint);
        paint = composite(layer, paint);
    }
    if (!host) paint = composite(tint, paint);
    // Prefer the host drawer's actual computed text color over a possibly stale --SmartThemeBodyColor token.
    const hostColor = colorChannels(styles.at(-1)?.color || '');
    const ink = hostColor[3] ? hostColor : tokenInk;
    const value = luminance(opaqueHostPaint(paint, ink)) >= 0.179 ? 'wbo-theme-light' : 'wbo-theme-dark';
    _hostThemeCache = { nodes, styles, signature, value };
    return value;
}

const THEME_PALETTES = Object.freeze([
    { id: 'classic', label: '素雅纸墨', lightBg: '#f6f6f3', darkBg: '#191a1d', accent: '#2b2b2e' },
    { id: 'ink', label: '素纸青岚', lightBg: '#f1f4f6', darkBg: '#20252d', accent: '#2c7a7b' },
    { id: 'warm', label: '暖笺琥珀', lightBg: '#f6f2ea', darkBg: '#221e1b', accent: '#b66634' },
    { id: 'sakura', label: '雾粉紫烟', lightBg: '#f8f4f7', darkBg: '#211d24', accent: '#b85c88' },
    { id: 'mist-blue', label: '冰川雾蓝', lightBg: '#eef4f9', darkBg: '#131922', accent: '#3d6e8f' },
    { id: 'sage-green', label: '鼠尾草绿', lightBg: '#eff5f2', darkBg: '#131c18', accent: '#386e56' },
    { id: 'host', label: '跟随酒馆', lightBg: '#eef1f5', darkBg: '#242730', accent: '#7c8594' },
]);

/**
 * Sync the active palette & light/dark mode onto a modal element.
 * @param {HTMLElement | null} el
 */
const _modalHostSurfaces = new WeakMap();

/**
 * Parse an rgb/rgba string and composite it over an opaque fallback so modal shells never go transparent.
 * @param {string} raw
 * @param {[number, number, number]} fallbackRgb
 * @returns {string}
 */
function opaqueHostRgb(raw, fallbackRgb) {
    const match = String(raw || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!match) return `rgb(${fallbackRgb[0]}, ${fallbackRgb[1]}, ${fallbackRgb[2]})`;
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    const a = match[4] !== undefined ? Math.max(0, Math.min(1, Number(match[4]))) : 1;
    if (a >= 0.99) return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
    const cr = Math.round(r * a + fallbackRgb[0] * (1 - a));
    const cg = Math.round(g * a + fallbackRgb[1] * (1 - a));
    const cb = Math.round(b * a + fallbackRgb[2] * (1 - a));
    return `rgb(${cr}, ${cg}, ${cb})`;
}

/**
 * Sample the real host drawer/body background & paper texture onto plugin modals when the user
 * chooses the `host` ("跟随酒馆") palette, and cleanly dispose when switching away.
 * @param {HTMLElement} el
 * @param {string} palette
 */
function syncModalHostSurface(el, palette) {
    if (!el || el.classList.contains('wbo-mp-popover') || el.classList.contains('wbo-qhub-popover')) return;
    // A delayed host-surface callback must not restore paper textures onto glass.
    if (el.classList.contains('wbo-ui-liquid')) palette = 'classic';
    if (el.classList.contains('wbo-theme-scope') && !el.classList.contains('wbo-modal')) {
        if (palette !== 'host') {
            el.style.removeProperty('--wbo-modal-host-bg');
            el.style.removeProperty('--wbo-dropdown-shell-ink');
            return;
        }
        try {
            const modalHost = el.closest('.wbo-modal[data-wbo-palette="host"]') || findActivePanelFontSource();
            const hostBg = modalHost?.style?.getPropertyValue('--wbo-modal-host-bg')?.trim();
            const hostInk = modalHost?.style?.getPropertyValue('--wbo-dropdown-shell-ink')?.trim();
            if (hostBg) {
                el.style.setProperty('--wbo-modal-host-bg', hostBg);
            } else {
                const isLight = el.classList.contains('wbo-theme-light');
                const fallback = isLight ? [250, 248, 244] : [28, 31, 38];
                const blurRaw = globalThis.getComputedStyle?.(document.documentElement)?.getPropertyValue('--SmartThemeBlurTintColor')?.trim() || '';
                el.style.setProperty('--wbo-modal-host-bg', opaqueHostRgb(blurRaw, fallback));
            }
            if (hostInk) el.style.setProperty('--wbo-dropdown-shell-ink', hostInk);
            else el.style.removeProperty('--wbo-dropdown-shell-ink');
        } catch { /* fallback to CSS host tokens */ }
        return;
    }
    const existing = _modalHostSurfaces.get(el);
    if (palette !== 'host') {
        if (typeof existing === 'function') {
            try { existing(); } catch { /* ignore */ }
            _modalHostSurfaces.delete(el);
        }
        el.style.removeProperty('--wbo-modal-host-bg');
        return;
    }
    if (!el.isConnected) {
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
                if (el.isConnected && el.getAttribute('data-wbo-palette') === 'host') {
                    syncModalHostSurface(el, 'host');
                }
            });
        }
        return;
    }
    if (typeof existing === 'function') {
        try { existing(); } catch { /* ignore */ }
        _modalHostSurfaces.delete(el);
    }
    try {
        const listEl = el.querySelector('.wbo-mgr-window-scroll, .wbo-modal-body') || el;
        const parseLum = (str) => {
            const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?/i);
            if (!m) return null;
            const alpha = m[4] !== undefined ? Number(m[4]) : 1;
            if (alpha <= 0.05) return null;
            return 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
        };
        const syncOpaqueBacking = () => {
            const isLight = el.classList.contains('wbo-theme-light');
            const fallback = isLight ? [250, 248, 244] : [28, 31, 38];
            const shellRaw = el.style.getPropertyValue('--wbo-dropdown-shell-base').trim();
            const blurRaw = globalThis.getComputedStyle?.(document.documentElement)?.getPropertyValue('--SmartThemeBlurTintColor')?.trim() || '';
            const pickCompatible = (candidate) => {
                const lum = parseLum(candidate);
                if (lum === null) return '';
                if (isLight && lum < 140) return '';
                if (!isLight && lum >= 180) return '';
                return candidate;
            };
            // Prefer compatible non-transparent shell sample, then SmartThemeBlurTintColor, composited to 100% opaque.
            const source = pickCompatible(shellRaw) || pickCompatible(blurRaw);
            el.style.setProperty('--wbo-modal-host-bg', opaqueHostRgb(source, fallback));
        };
        // WHY: ensureDropdownSurface returns a dispose function (not an object). Use observe:false
        // on full-window modals so an open manager panel never keeps a 180ms setInterval + body
        // MutationObserver alive in TauriTavern/iOS WebView background (prevents resume white-screen).
        const dispose = ensureDropdownSurface(el, listEl, syncOpaqueBacking, {
            observe: false,
            reference: () => {
                const hostRoot = document.getElementById('WorldInfo')
                    || document.querySelector('.drawer-content.openDrawer')
                    || document.querySelector('.drawer-content')
                    || document.body;
                return { root: hostRoot, list: hostRoot, contextSurface: hostRoot };
            },
        });
        syncOpaqueBacking();
        if (typeof dispose === 'function') _modalHostSurfaces.set(el, dispose);
    } catch { /* fallback to CSS host tokens */ }
}

function parseCssColorLuminance(raw) {
    const clean = String(raw ?? '').trim();
    if (!clean) return null;
    let r = 0, g = 0, b = 0;
    const rgbMatch = clean.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
    if (rgbMatch) {
        r = Number(rgbMatch[1]);
        g = Number(rgbMatch[2]);
        b = Number(rgbMatch[3]);
    } else if (/^#[0-9a-f]{3,8}$/i.test(clean)) {
        const hex = clean.slice(1);
        if (hex.length === 3 || hex.length === 4) {
            r = parseInt(hex[0] + hex[0], 16);
            g = parseInt(hex[1] + hex[1], 16);
            b = parseInt(hex[2] + hex[2], 16);
        } else if (hex.length >= 6) {
            r = parseInt(hex.slice(0, 2), 16);
            g = parseInt(hex.slice(2, 4), 16);
            b = parseInt(hex.slice(4, 6), 16);
        }
    } else {
        return null;
    }
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
    const lin = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function readHostThemeVar(el, prop = '--SmartThemeQuoteColor') {
    const read = (node) => {
        if (!node) return '';
        try {
            return globalThis.getComputedStyle?.(node)?.getPropertyValue(prop)?.trim() || '';
        } catch {
            return '';
        }
    };
    if (el?.isConnected) {
        const own = read(el);
        if (own) return own;
    }
    return read(globalThis.document?.body) || read(globalThis.document?.documentElement) || '';
}

function resolveHostAccentFg(el, mode) {
    try {
        const rawAccent = readHostThemeVar(el, '--SmartThemeQuoteColor');
        const lum = parseCssColorLuminance(rawAccent);
        if (lum !== null) {
            // Choose the higher WCAG contrast ratio, including mid-tone host accents.
            const darkContrast = (lum + 0.05) / 0.05;
            const lightContrast = 1.05 / (lum + 0.05);
            const channel = Math.round(255 * Number(lightContrast > darkContrast));
            return `rgb(${channel}, ${channel}, ${channel})`;
        }
    } catch { /* fallback by mode */ }
    return mode === 'dark' ? '#14181d' : '#ffffff';
}

const PANEL_FONT_BY_MODE = Object.freeze({
    system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    sans: 'sans-serif',
    serif: 'serif',
});

function readComputedFontFamily(el) {
    try {
        return el instanceof HTMLElement ? globalThis.getComputedStyle?.(el)?.fontFamily || '' : '';
    } catch {
        return '';
    }
}

function findActivePanelFontSource() {
    try {
        for (let i = _subModalStack.length - 1; i >= 0; i -= 1) {
            const modal = _subModalStack[i]?.querySelector?.('.wbo-modal');
            if (modal instanceof HTMLElement) return modal;
        }
        const fallback = document.querySelector('.wbo-stitch-modal, .wbo-manager-modal, .wbo-settings-font-surface, .wbo-diffview-modal, .wbo-dedup-modal, .wbo-modal');
        return fallback instanceof HTMLElement ? fallback : null;
    } catch {
        return null;
    }
}

/** Give every modal/portal the exact computed panel font, including nested body portals. */
function applyPanelFontToElement(el, sourceEl = null, modeOverride = null) {
    if (!(el instanceof HTMLElement)) return;
    const mode = modeOverride || sourceEl?.closest?.('[data-wbo-main-panel-font]')?.dataset.wboMainPanelFont
        || _callbacks?.getState?.()?.settings?.mainPanelFont || 'system';
    if (
        el.classList.contains('wbo-modal')
        || el.classList.contains('wbo-stitch-portal-popover')
        || el.classList.contains('wbo-theme-scope')
        || el.classList.contains('weg-modal')
        || el.classList.contains('weg-floating-menu')
        || el.classList.contains('wbo-acc-fav-popover')
        || el.classList.contains('wbo-anchored-popover')
        || el.classList.contains('wbo-portal-popover')
    ) {
        el.dataset.wboMainPanelFont = mode;
    }
    let actual = '';
    if (mode === 'system' || mode === 'sans' || mode === 'serif') {
        actual = PANEL_FONT_BY_MODE[mode];
    }
    if (!actual) {
        const source = sourceEl instanceof HTMLElement ? sourceEl : findActivePanelFontSource();
        const sourceMode = source instanceof HTMLElement ? source.dataset?.wboMainPanelFont || '' : '';
        const bodyFont = readComputedFontFamily(document.body);
        const preferHostBody = modeOverride === 'follow' || source === el || (!sourceEl && (!sourceMode || sourceMode === 'follow'));
        actual = preferHostBody && bodyFont && bodyFont !== 'inherit' ? bodyFont : readComputedFontFamily(source);
        if (!actual || actual === 'inherit') actual = bodyFont;
    }
    if (actual && actual !== 'inherit') el.style.setProperty('--wbo-panel-font', actual);
    else el.style.removeProperty('--wbo-panel-font');
}

// Picker roots and their descendants keep their own styling, even when they are WBO modals.
const PANEL_UI_STYLE_ROOTS = [
    '.wbo-modal:not(.wbo-mp-popover, .wbo-qhub-popover)',
    '.wbo-theme-scope:is(.wbo-restore-pill, .wbo-diag-menu, .wbo-stitch-tools-menu, .wbo-stitch-pane-toolbox, .wbo-chrono-toast, .wbo-undo-banner, .wbo-acc-fav-popover)',
    '.weg-modal',
    '.weg-floating-menu',
].join(', ');

function computeLiquidShellAlphaPct(opacity) {
    const clamped = normalizeLiquidOpacity(opacity);
    return Math.round(Math.max(54, Math.min(92, 98 - clamped * 0.52)));
}

function applyLiquidMaterialProps(el, theme, liquid, isWeg = false) {
    if (!(el instanceof HTMLElement)) return;
    el.setAttribute('data-wbo-corner-style', normalizePanelCornerStyle(theme.panelCornerStyle));
    if (liquid) {
        const preset = resolveLiquidPreset(theme.liquidPreset);
        const alphaPct = computeLiquidShellAlphaPct(theme.liquidOpacity);
        const blurPx = normalizeLiquidBlur(theme.liquidBlur);
        el.setAttribute('data-wbo-liquid-preset', preset);
        if (theme.liquidIosBlurOptIn) el.setAttribute('data-wbo-ios-blur', 'on');
        else el.removeAttribute('data-wbo-ios-blur');
        el.style.setProperty('--wbo-liquid-shell-alpha', `${alphaPct}%`);
        el.style.setProperty('--wbo-liquid-blur', `${blurPx}px`);
    } else {
        el.removeAttribute('data-wbo-liquid-preset');
        el.removeAttribute('data-wbo-ios-blur');
        el.style.removeProperty('--wbo-liquid-shell-alpha');
        el.style.removeProperty('--wbo-liquid-blur');
    }
}

function syncOpenPanelUiStyle() {
    const settings = _callbacks?.getState?.()?.settings;
    const liquid = settings?.uiStyle === 'liquid';
    const liquidPalette = resolveLiquidPalette(settings?.liquidPalette);
    const theme = getPanelTheme();
    syncLiquidStyleSheets(liquid);
    let touchedWeg = false;
    for (const root of document.querySelectorAll(PANEL_UI_STYLE_ROOTS)) {
        const isWeg = root.classList.contains('weg-modal') || root.classList.contains('weg-floating-menu');
        root.classList.toggle('wbo-ui-liquid', liquid);
        if (liquid) {
            root.setAttribute('data-wbo-liquid-palette', liquidPalette);
            if (!isWeg) {
                const hostRaw = liquidPalette === 'host'
                    ? readHostThemeVar(root, '--SmartThemeQuoteColor')
                    : '';
                const { seed, neutral, warmPaper } = getLiquidPaletteSeed(liquidPalette, theme.liquidCustomAccent, hostRaw);
                applyAmbientLiquidVars(root, deriveAmbientLiquidPalette(seed, theme.mode, { neutral, warmPaper, preserveAccent: liquidPalette === 'custom' }), 'wbo');
            }
        } else {
            root.removeAttribute('data-wbo-liquid-palette');
            clearAmbientLiquidVars(root, 'wbo');
            if (isWeg) clearAmbientLiquidVars(root, 'weg');
        }
        applyLiquidMaterialProps(root, theme, liquid, isWeg);
        if (isWeg) {
            root.classList.toggle('weg-ui-liquid', liquid);
            if (liquid) root.setAttribute('data-weg-palette', liquidPalette);
            touchedWeg = true;
        }
    }
    if (touchedWeg) {
        globalThis.window?.dispatchEvent?.(new Event('wbo:panel-theme-changed'));
    }
}

function applyThemeClass(el) {
    if (!el) return;
    if (el.id === 'wbo-diag-menu') prepareDiagnosticMenu(el);
    if (el.matches(PANEL_UI_STYLE_ROOTS)) {
        el.classList.toggle('wbo-ui-liquid', _callbacks?.getState?.()?.settings?.uiStyle === 'liquid');
    }
    const theme = getPanelTheme();
    const { mode } = theme;
    const liquid = theme.uiStyle === 'liquid' && el.matches(PANEL_UI_STYLE_ROOTS);
    const palette = liquid ? theme.liquidPalette : theme.palette;
    if (el.matches(PANEL_UI_STYLE_ROOTS)) {
        syncLiquidStyleSheets(theme.uiStyle === 'liquid');
        if (liquid) el.setAttribute('data-wbo-liquid-palette', theme.liquidPalette);
        else el.removeAttribute('data-wbo-liquid-palette');
    }
    el.classList.remove('wbo-theme-light', 'wbo-theme-dark');
    el.classList.add(`wbo-theme-${mode}`);
    el.setAttribute('data-wbo-palette', palette);
    const panelFont = _callbacks?.getState?.()?.settings?.mainPanelFont || 'system';
    if (el.classList.contains('wbo-modal') || el.classList.contains('wbo-stitch-portal-popover')) {
        el.dataset.wboMainPanelFont = panelFont;
    }
    if (!liquid) {
        clearAmbientLiquidVars(el, 'wbo');
    }
    if (palette === 'host' && !liquid) {
        el.style.setProperty('--wbo-accent-fg', resolveHostAccentFg(el, mode));
    } else if (!liquid) {
        el.style.removeProperty('--wbo-accent-fg');
    }
    let hostLiquidRaw = '';
    if (liquid && theme.liquidPalette === 'host') {
        hostLiquidRaw = readHostThemeVar(el, '--SmartThemeQuoteColor');
        const { seed, neutral } = getLiquidPaletteSeed('host', theme.liquidCustomAccent, hostLiquidRaw);
        const hostAmbient = deriveAmbientLiquidPalette(seed, mode, { neutral });
        el.style.setProperty('--wbo-liquid-host-accent', hostAmbient.cta);
        el.style.setProperty('--wbo-liquid-host-accent-fg', hostAmbient.ctaFg);
    } else {
        el.style.removeProperty('--wbo-liquid-host-accent');
        el.style.removeProperty('--wbo-liquid-host-accent-fg');
    }
    if (liquid && theme.liquidPalette === 'custom') {
        const customAccent = normalizeLiquidCustomAccent(theme.liquidCustomAccent);
        const { seed, neutral } = getLiquidPaletteSeed('custom', customAccent);
        const customAmbient = deriveAmbientLiquidPalette(seed, mode, { neutral, preserveAccent: true });
        el.style.setProperty('--wbo-liquid-custom-accent', customAccent);
        el.style.setProperty('--wbo-liquid-custom-accent-fg', computeContrastAccentFg(customAccent));
        el.style.setProperty('--wbo-liquid-custom-ink', customAmbient.accentInk);
    } else {
        el.style.removeProperty('--wbo-liquid-custom-accent');
        el.style.removeProperty('--wbo-liquid-custom-accent-fg');
        el.style.removeProperty('--wbo-liquid-custom-ink');
    }
    if (liquid) {
        const { seed, neutral, warmPaper } = getLiquidPaletteSeed(theme.liquidPalette, theme.liquidCustomAccent, hostLiquidRaw);
        applyAmbientLiquidVars(el, deriveAmbientLiquidPalette(seed, mode, { neutral, warmPaper, preserveAccent: theme.liquidPalette === 'custom' }), 'wbo');
    }
    applyLiquidMaterialProps(el, theme, liquid, false);
    if (el.classList.contains('wbo-manager-modal')) {
        if (_callbacks?.getState?.()?.settings?.mainPanelGlass) el.setAttribute('data-wbo-manager-glass', '');
        else el.removeAttribute('data-wbo-manager-glass');
    }
    syncModalHostSurface(el, liquid ? 'classic' : palette);
    applyPanelFontToElement(el);
}

function getPanelTheme() {
    const settings = _callbacks?.getState?.()?.settings;
    const palette = settings?.themePalette || 'classic';
    const preference = settings?.themeMode;
    const mode = preference === 'light' || preference === 'dark'
        ? preference
        : (detectHostThemeClass() === 'wbo-theme-light' ? 'light' : 'dark');
    const uiStyle = settings?.uiStyle === 'liquid' ? 'liquid' : 'classic';
    return {
        mode,
        palette,
        uiStyle,
        liquidPalette: resolveLiquidPalette(settings?.liquidPalette),
        liquidCustomAccent: normalizeLiquidCustomAccent(settings?.liquidCustomAccent),
        liquidPreset: resolveLiquidPreset(settings?.liquidPreset),
        liquidOpacity: normalizeLiquidOpacity(settings?.liquidOpacity),
        liquidBlur: normalizeLiquidBlur(settings?.liquidBlur),
        liquidIosBlurOptIn: Boolean(settings?.liquidIosBlurOptIn),
        panelCornerStyle: normalizePanelCornerStyle(settings?.panelCornerStyle),
    };
}

/**
 * Sync theme classes onto all currently open plugin modals immediately.
 */
function syncAllOpenModalsTheme() {
    // Host stylesheet replacements can keep the same theme name.
    invalidateHostThemeCache();
    syncOpenPanelUiStyle();
    document.querySelectorAll('.wbo-modal, .wbo-theme-scope, #wbo-restore-pill').forEach((el) => {
        if (!(el instanceof HTMLElement)) return;
        // Outside host-follow pickers own their data-wbo-palette="host" state.
        if (el.matches('.wbo-mp-popover, .wbo-qhub-popover')) return;
        applyThemeClass(el);
    });
    window.dispatchEvent(new Event('wbo:panel-theme-changed'));
}

/**
 * Escape HTML special characters safely.
 * @param {string} str
 * @returns {string}
 */
function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Configure host/controller callbacks used by UI actions.
 * @param {{
 *   getState: () => { settings: any, classification: any, bindingMap: Map<string, any> },
 *   onMutation: (opts?: { save?: boolean, uiOnly?: boolean }) => void | Promise<void>,
 *   onRescan: () => Promise<void>,
 * }} callbacks
 */
function bindPanelCallbacks(callbacks) {
    _callbacks = callbacks;
    ensureTapBlockerHealer();
}

let _tapBlockerHealerHandler = null;

/**
 * WHY: an orphan popover backdrop sits at z-index 10200 with a transparent background and eats every
 * tap — the panel, its entry and every button look dead while the page looks normal. The capture-phase
 * tap still reaches `document`, so heal the blocker on the same tap; the retry then hits the control.
 */
/** A popup is "live" only if it has a real box and can receive taps. */
function isLivePopup(el) {
    if (!(el instanceof HTMLElement) || !el.isConnected) return false;
    // Suspended lower heavy layers are intentionally display:none while a heavier dialog
    // sits above them; they are still live and must survive stale-layer sweeps.
    if (el.hasAttribute('data-wbo-heavy-suspended') || el.closest?.('[data-wbo-heavy-suspended]')) return true;
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 1 && rect.height > 1)) return false;
    const style = globalThis.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.pointerEvents === 'none') return false;
    return Number.parseFloat(style.opacity || '1') > 0;
}

function removeStaleSubModalOverlay(overlay) {
    if (!(overlay instanceof HTMLElement)) return;
    if (overlay.classList.contains('wbo-prompt-overlay') || overlay.id === PROMPT_OVERLAY_ID) {
        closeInlinePromptForOverlay(overlay);
        if (!overlay.isConnected) return;
    }
    closeSubModal({ overlay, force: true });
}

function healTapBlockerAt(target) {
    const element = target instanceof Element ? target : null;
    if (!element) return;
    const overlay = element.closest('.wbo-submodal-overlay');
    if (overlay) {
        if (!isLivePopup(overlay.querySelector('.wbo-modal'))) {
            removeStaleSubModalOverlay(overlay);
        }
        return;
    }
    const backdrop = element.closest('.wbo-vis-backdrop, .wbo-mp-backdrop, .weg-modal-backdrop');
    if (!backdrop) return;
    const popover = backdrop.querySelector('.wbo-modal, .wbo-mp-popover, .wbo-vis-popover, .wbo-book-more-popover, .weg-modal');
    if (isLivePopup(popover)) return;
    try { backdrop.dispatchEvent(new Event('wbo:popover-close')); } catch { /* ignore */ }
    backdrop.remove();
}

function ensureTapBlockerHealer() {
    if (_tapBlockerHealerHandler || typeof document === 'undefined') return;
    _tapBlockerHealerHandler = (ev) => healTapBlockerAt(ev.target);
    document.addEventListener('pointerdown', _tapBlockerHealerHandler, true);
}

function disposeTapBlockerHealer() {
    if (!_tapBlockerHealerHandler) return;
    document.removeEventListener('pointerdown', _tapBlockerHealerHandler, true);
    _tapBlockerHealerHandler = null;
}

function closeGroupVisibilityPopover() {
    const visibilityPopover = document.getElementById('wbo-vis-popover-backdrop');
    const quickExcludeBackdrop = document.getElementById('wbo-quick-exclude-backdrop');
    const searchOptsBackdrop = document.getElementById('wbo-search-opts-backdrop');
    try {
        for (const overlay of [visibilityPopover, quickExcludeBackdrop, searchOptsBackdrop]) {
            overlay?.dispatchEvent(new Event('wbo:popover-close'));
        }
    } finally {
        for (const overlay of [visibilityPopover, quickExcludeBackdrop, searchOptsBackdrop]) {
            if (!overlay) continue;
            cleanupOverlayWindowControls(overlay);
            overlay.remove();
        }
    }
}

/** @type {WeakMap<HTMLElement, () => void>} */
const _modalWindowCleanupMap = new WeakMap();

/**
 * Prevent `mousedown`, `touchstart`, and `click` events inside floating roots
 * from bubbling to `document.documentElement` (`<html>`), which SillyTavern uses
 * to auto-collapse unpinned `.openDrawer`s. Always bubble phase (`false`) so
 * child inputs, scrolling, and clicks keep working cleanly.
 * @param {HTMLElement | null} rootEl
 */
function bindDrawerSafeBubbleGuard(rootEl) {
    if (!(rootEl instanceof HTMLElement) || rootEl.dataset.wboBubbleGuarded === '1') return;
    rootEl.dataset.wboBubbleGuarded = '1';
    const stopBubble = (ev) => ev.stopPropagation();
    rootEl.addEventListener('mousedown', stopBubble, false);
    rootEl.addEventListener('touchstart', stopBubble, { capture: false, passive: true });
    rootEl.addEventListener('click', stopBubble, false);
}

/**
 * Enable unified desktop `PointerEvent` header dragging and 8-direction invisible edge/corner
 * resizing with fixed top/left anchoring (zero flex-center rebound!) and session box memory.
 * @param {HTMLElement} modal
 * @param {HTMLElement | null} handleEl
 * @param {{ initialBox?: { left?: number, top?: number, width?: number, height?: number } | null, initialMobileBox?: { width: number, height: number } | Function | null }} [opts]
 * @returns {() => void}
 */
/**
 * 打开弹窗时的**一次读**（AGENTS §23）。
 *
 * 冷启动那 33.4 ms / 12 次布局，几乎全花在"写一点 → 再量一次"的往返上：
 * `pinToFixedPosition` / `clampIntoViewport` / `applyPanelAdaptiveFlags` 各自
 * `getBoundingClientRect()` 一次，中间还夹着 `style.left/top` 的写。
 * 这里把"打开那一刻必须知道的数"一次量完，调用方把它传给这三个函数，
 * 它们就只写不读（写阶段内部不再 `getBoundingClientRect`）。
 *
 * @param {HTMLElement} modal
 * @returns {{ bounds: any, rect: DOMRect | { left: number, top: number, width: number, height: number }, docClientWidth: number }}
 */
export function measureModalGeometry(modal) {
    let rect = { left: 0, top: 0, width: 0, height: 0 };
    let docClientWidth = 0;
    const bounds = getModalViewportBounds(modal.querySelector('[data-wbo-fullscreen-btn]')?.dataset.wboFullscreenBtn);
    try { rect = modal.getBoundingClientRect(); } catch { /* ignore */ }
    try { docClientWidth = globalThis.document?.documentElement?.clientWidth || globalThis.innerWidth || 0; } catch { /* ignore */ }
    return { bounds, rect, docClientWidth };
}

const VIEWPORT_PIN_PROPS = ['left', 'top', 'width', 'height', 'min-height', 'max-height'];

function isBoxVisibleInViewport(rect, vw, vh, vvLeft = 0, vvTop = 0) {
    return rect.width >= 1 && rect.height >= 1
        && rect.right > vvLeft + 1 && rect.bottom > vvTop + 1
        && rect.left < vvLeft + vw - 1 && rect.top < vvTop + vh - 1;
}

function getModalViewportBounds(mobileFloatingOrKey, desktopWindowId = null) {
    const vv = globalThis.visualViewport;
    const layoutWidth = globalThis.innerWidth || document.documentElement?.clientWidth || 1200;
    const rawVvW = Number(vv?.width);
    const vw = Math.max(Math.floor((Number.isFinite(rawVvW) && rawVvW > 0) ? rawVvW : layoutWidth), 280);
    const vvLeft = Number.isFinite(vv?.offsetLeft) ? Math.round(vv.offsetLeft) : 0;
    const vvTop = Number.isFinite(vv?.offsetTop) ? Math.round(vv.offsetTop) : 0;
    // WHY: a vertical host scrollbar reduces visualViewport.width without changing the desktop breakpoint.
    const isNarrow = (desktopWindowId ? layoutWidth : vw) < 768;
    const isMobile = (isNarrow && (Boolean(globalThis.matchMedia?.('(pointer: coarse)')?.matches) || isPhoneLike()))
        || Boolean(mobileFloatingOrKey && globalThis.__TAURITAVERN_HOST__?.kind === 'mobile');
    const desktopFrame = desktopWindowId && !isNarrow && !isMobile;
    const rawVvH = Number(vv?.height);
    const rawVh = (Number.isFinite(rawVvH) && rawVvH > 0)
        ? rawVvH
        : (globalThis.innerHeight || document.documentElement?.clientHeight || 800);
    // Mobile virtual keyboard viewports can legitimately be < 320px; never inflate vh above real visualViewport.
    const vh = Math.max(Math.round(rawVh), (desktopFrame || isMobile) ? 1 : 320);
    const minW = isMobile ? Math.min(310, Math.max(240, vw - 16)) : 340;
    const minH = isMobile ? Math.min(250, Math.max(1, vh - 16)) : 280;
    const maxW = isMobile ? Math.max(minW, Math.round(vw - 16)) : Math.max(minW, vw - 32);
    const maxH = isMobile ? Math.max(minH, Math.round(vh - 16)) : Math.max(minH, vh - 32);
    return { vw, vh, vvLeft, vvTop, isMobile, isNarrow, minW, minH, maxW, maxH };
}

/**
 * 面板自适应标记（用户 2026-11-30 要求）：
 *   - `data-wbo-phone="1"`：触控且短边 < 700（手机）→ 主面板里"可拖动"的手柄图标整块不显示；
 *   - `data-wbo-full="1"`：面板宽度几乎占满视口 → 保留分组上下移动箭头；
 *     没占满（窗口化，哪怕屏幕很宽）→ 箭头不显示，免得把分组名挤成省略号。
 * 两个标记都只是 CSS 开关，不建节点、不加计时器；用 ResizeObserver 跟窗口尺寸变化。
 *
 * @param {HTMLElement} modal
 * @param {{ measured?: { rect: any, docClientWidth: number } | null }} [opts]
 *        `measured` 由 `measureModalGeometry()` 提供时**不再自己量**（打开路径用）。
 */
export function applyPanelAdaptiveFlags(modal, { measured = null } = {}) {
    if (!(modal instanceof HTMLElement)) return () => {};
    const apply = (rect, docClientWidth) => {
        try {
            // 手机口径统一走 `isPhoneLike()`（AGENTS §26）：带缓存，resize/orientationchange 时失效。
            // （TT 的 WebView 经常把 pointer 报成 fine，所以不能只看媒体查询 —— 那段逻辑在 env.js 里。）
            const phone = isPhoneLike();
            const touchManager = modal.classList.contains('wbo-touch-window') && modal.classList.contains('wbo-manager-modal');
            const full = touchManager ? !modal.classList.contains('is-resized') : rect.width >= (docClientWidth || 0) - 8;
            // 只在值真的变了才写（写属性 = 失效样式 = 多一次重算）。
            if (modal.hasAttribute('data-wbo-phone') !== phone) modal.toggleAttribute('data-wbo-phone', phone);
            if (modal.hasAttribute('data-wbo-full') !== full) modal.toggleAttribute('data-wbo-full', full);
        } catch { /* ignore */ }
    };
    if (measured) {
        apply(measured.rect, measured.docClientWidth);
    } else {
        apply(modal.getBoundingClientRect(), globalThis.document?.documentElement?.clientWidth || globalThis.innerWidth || 0);
    }
    // 不用 ResizeObserver：回调里切 data 属性会改样式 → 再触发自己（真机报 ResizeObserver loop）。
    const sync = () => {
        try {
            apply(modal.getBoundingClientRect(), globalThis.document?.documentElement?.clientWidth || globalThis.innerWidth || 0);
        } catch { /* ignore */ }
    };
    globalThis.addEventListener?.('resize', sync, { passive: true });
    globalThis.addEventListener?.('orientationchange', sync, { passive: true });
    return () => {
        globalThis.removeEventListener?.('resize', sync);
        globalThis.removeEventListener?.('orientationchange', sync);
    };
}

function attachModalWindowControls(modal, handleEl, {
    initialBox = null,
    initialMobileBox = null,
    measured = null,
    desktopWindowId = null,
    ensureVisibleOnMount = false,
    mobileFloatingGeometry = undefined,
    persistKey: explicitPersistKey = undefined,
} = {}) {
    if (!modal || !handleEl) return () => {};

    const isManager = modal.classList.contains('wbo-manager-modal');
    const isPromptModal = modal.classList.contains('wbo-prompt-modal');
    const isAutoHeightModal = modal.classList.contains('is-auto-height');
    const isEntrySearchModal = modal.classList.contains('wbo-es-window');
    const fullScreen = modal.querySelector('[data-wbo-fullscreen-btn]');
    const hasFullscreenBtn = Boolean(fullScreen);
    const rawPersistKey = explicitPersistKey !== undefined ? explicitPersistKey : fullScreen?.dataset.wboFullscreenBtn;
    const persistKey = (typeof rawPersistKey === 'string' && rawPersistKey.trim() && rawPersistKey.trim() !== 'undefined')
        ? rawPersistKey.trim()
        : null;
    const storageKey = persistKey ? `wbo-window-size:${persistKey}` : null;
    const hasMobileFloatingGeometry = typeof mobileFloatingGeometry === 'boolean'
        ? mobileFloatingGeometry
        : Boolean(
            !isPromptModal
            && !isAutoHeightModal
            && !isEntrySearchModal
            && (hasFullscreenBtn || initialMobileBox || modal.classList.contains('wbo-gm-floating-panel') || modal.parentElement?.classList?.contains('wbo-floating-overlay'))
        );
    const stableHeight = modal.style.getPropertyValue('--wbo-stable-h');
    let posLeft = 0;
    let posTop = 0;
    let hasFixedPos = false;
    let viewportPinActive = false;
    let dragging = false;
    let resizing = false;
    let resizeDir = '';
    let startX = 0;
    let startY = 0;
    let baseLeft = 0;
    let baseTop = 0;
    let dragW = 0;
    let dragH = 0;
    let startRect = null;
    let mobileResizeArea = null;
    let appliedDesktopBox = null;
    let instanceMobileBox = null;
    let keyboardActive = false;
    let keyboardSavedBox = null;
    let imeComposing = false;
    let keyboardAdjustedScrollEl = null;
    let keyboardSavedScrollMaxH = '';

    const getBounds = () => getModalViewportBounds(hasMobileFloatingGeometry, desktopWindowId);

    const isMobileFloating = () => Boolean(hasMobileFloatingGeometry && modal.classList.contains('is-resized'));

    const getSessionMobileBox = () => (persistKey ? _sessionMobileBoxes.get(persistKey) : instanceMobileBox);
    const setSessionMobileBox = (box) => {
        if (!box) return;
        instanceMobileBox = { ...box };
        if (persistKey) _sessionMobileBoxes.set(persistKey, { ...box });
    };

    const getFullscreenButton = () => (
        fullScreen && fullScreen.isConnected !== false
            ? fullScreen
            : modal.querySelector('[data-wbo-fullscreen-btn]')
    );

    const updateFullscreenButton = () => {
        if (!hasFullscreenBtn) return;
        const btn = getFullscreenButton();
        if (!btn) return;
        const floating = isMobileFloating();
        const label = floating ? '最大化' : '还原窗口';
        btn.setAttribute('aria-label', label);
        btn.title = floating ? '最大化' : '还原窗口后可移动和调整大小';
        syncWindowFullscreenIcon(btn, floating);
        if (isManager && modal.classList.contains('wbo-touch-window')) modal.toggleAttribute('data-wbo-full', !floating);
    };

    const getMobileArea = ({ vw, vh, vvLeft = 0, vvTop = 0 }) => {
        const overlayCss = modal.parentElement ? globalThis.getComputedStyle(modal.parentElement) : null;
        const modalCss = globalThis.getComputedStyle(modal);
        // Single-counted safe area: take max of overlay/modal computed padding instead of summing both.
        const inset = (edge) => Math.max(
            8,
            Math.ceil(parseFloat(overlayCss?.[edge]) || 0),
            Math.ceil(parseFloat(modalCss?.[edge]) || 0),
        );
        const leftInset = inset('paddingLeft');
        const topInset = inset('paddingTop');
        const rightInset = inset('paddingRight');
        const bottomInset = inset('paddingBottom');
        const left = vvLeft + leftInset;
        const top = vvTop + topInset;
        const right = Math.max(left + 1, vvLeft + vw - rightInset);
        const bottom = Math.max(top + 1, vvTop + vh - bottomInset);
        return {
            viewportWidth: vw,
            viewportHeight: vh,
            vvLeft,
            vvTop,
            left,
            top,
            right,
            bottom,
        };
    };

    const clearViewportPin = ({ clearTransform = false } = {}) => {
        if (!viewportPinActive) return;
        viewportPinActive = false;
        hasFixedPos = false;
        modal.classList.remove('is-positioned');
        for (const property of VIEWPORT_PIN_PROPS) modal.style.removeProperty(property);
        if (clearTransform) modal.style.removeProperty('transform');
    };

    const pinVisibleViewportBox = ({ inset = 8, minBox = 80 } = {}) => {
        const hostOverlay = modal.parentElement;
        if (!modal.isConnected || !hostOverlay || hostOverlay.hidden) return true;
        if (typeof modal.getBoundingClientRect !== 'function') return true;
        const vv = globalThis.visualViewport;
        const vw = vv?.width || globalThis.innerWidth || 0;
        const vh = vv?.height || globalThis.innerHeight || 0;
        const vvLeft = Number.isFinite(vv?.offsetLeft) ? Math.round(vv.offsetLeft) : 0;
        const vvTop = Number.isFinite(vv?.offsetTop) ? Math.round(vv.offsetTop) : 0;
        if (vw <= 0 || vh <= 0) return true;
        const rect = modal.getBoundingClientRect();
        if (isBoxVisibleInViewport(rect, vw, vh, vvLeft, vvTop)) return true;
        const overlayCss = globalThis.getComputedStyle?.(hostOverlay);
        const topInset = Math.max(inset, Math.ceil(parseFloat(overlayCss?.paddingTop) || 0));
        const rightInset = Math.max(inset, Math.ceil(parseFloat(overlayCss?.paddingRight) || 0));
        const bottomInset = Math.max(inset, Math.ceil(parseFloat(overlayCss?.paddingBottom) || 0));
        const leftInset = Math.max(inset, Math.ceil(parseFloat(overlayCss?.paddingLeft) || 0));
        const pinnedWidth = Math.round(vw - leftInset - rightInset);
        const pinnedHeight = Math.round(vh - topInset - bottomInset);
        if (pinnedWidth > minBox && pinnedHeight > minBox) {
            posLeft = Math.round(vvLeft + leftInset);
            posTop = Math.round(vvTop + topInset);
            hasFixedPos = true;
            viewportPinActive = true;
            for (const [property, value] of [
                ['left', posLeft], ['top', posTop],
                ['width', pinnedWidth], ['height', pinnedHeight], ['min-height', 0], ['max-height', pinnedHeight],
            ]) modal.style.setProperty(property, `${value}px`, 'important');
            modal.classList.add('is-positioned');
            const pinned = modal.getBoundingClientRect();
            if (isBoxVisibleInViewport(pinned, vw, vh, vvLeft, vvTop)) return true;
            clearViewportPin();
        }
        return false;
    };

    const applyFixedPosition = (left, top) => {
        posLeft = Math.round(left);
        posTop = Math.round(top);
        hasFixedPos = true;
        modal.classList.add('is-positioned');
        modal.style.left = `${posLeft}px`;
        modal.style.top = `${posTop}px`;
        modal.style.transform = 'none';
    };

    const applyDesktopBox = (box) => {
        clearViewportPin();
        appliedDesktopBox = box;
        modal.dataset.wboDesktopWindow = desktopWindowId;
        modal.style.setProperty('--wbo-desktop-width', `${box.width}px`);
        modal.style.setProperty('--wbo-desktop-height', `${box.height}px`);
        applyFixedPosition(box.left, box.top);
    };

    const desktopMaximize = desktopWindowId ? createDesktopMaximizeController({
        modal, button: fullScreen, getBox: () => appliedDesktopBox, applyBox: applyDesktopBox,
    }) : null;

    const restoreDesktopWindow = (bounds) => {
        if (desktopMaximize?.resize(bounds)) return;
        const saved = readDesktopBox(desktopWindowId);
        if (saved) {
            // WHY: a temporary small viewport must not replace the user's preferred box.
            applyDesktopBox(fitDesktopBox(saved, bounds));
            return;
        }
        applyDesktopBox(defaultDesktopBox(desktopWindowId, bounds));
    };

    const pinToFixedPosition = (rectOverride = null) => {
        const { vw, vh, isMobile, isNarrow } = getBounds();
        if (hasFixedPos || isMobile || isNarrow) return;
        // WHY: content-sized dialogs are centered by the overlay's flexbox. Latching a fixed box here
        // freezes the *pre-content* height (min-height 180), so a 292px dialog ended up bottom-heavy.
        // Leaving them in flow lets the box stay centered while it grows.
        if (modal.classList.contains('is-auto-height')) return;
        // 打开路径会把**已经量好的** rect 传进来，避免"写完 style 再量一次"（AGENTS §23）。
        const rect = rectOverride || modal.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const clampedLeft = Math.max(16, Math.min(Math.round((vw - rect.width) / 2), Math.max(16, vw - rect.width - 16)));
        const clampedTop = Math.max(16, Math.min(Math.round((vh - rect.height) / 2), Math.max(16, vh - rect.height - 16)));
        const useLeft = (rect.left >= 16 && rect.left + rect.width <= vw - 16) ? rect.left : clampedLeft;
        const useTop = (rect.top >= 16 && rect.top + rect.height <= vh - 16) ? rect.top : clampedTop;
        applyFixedPosition(useLeft, useTop);
    };

    const fitMobileBox = (box, area = getMobileArea(getBounds()), { recordInstance = true } = {}) => {
        const maxW = Math.max(1, area.right - area.left);
        const maxH = Math.max(1, area.bottom - area.top);
        const minW = Math.min(isManager ? 280 : 310, maxW);
        const minH = maxH < 250 ? Math.min(80, maxH) : Math.min(250, maxH);
        const rawW = Number.isFinite(box?.width) && box.width > 0 ? box.width : maxW * 0.9;
        const rawH = Number.isFinite(box?.height) && box.height > 0 ? box.height : maxH * 0.68;
        const width = Math.round(Math.max(minW, Math.min(maxW, rawW)));
        const height = Math.round(Math.max(minH, Math.min(maxH, rawH)));
        viewportPinActive = false;
        modal.classList.add('is-resized');
        applyTauriSurface(modal, 'free-window');
        // Clear any maximize fallback that was pinned with !important, else these writes lose.
        for (const property of VIEWPORT_PIN_PROPS) modal.style.removeProperty(property);
        modal.style.width = `${width}px`;
        modal.style.height = `${height}px`;
        modal.style.maxHeight = `${height}px`;
        // Tiny keyboard viewports (< 250px) must unlock CSS min-height: 250px so the modal fits.
        modal.style.minHeight = (height < 250 || maxH < 250) ? '0px' : '';
        modal.style.setProperty('--wbo-stable-h', `${height}px`);
        applyFixedPosition(
            Math.max(area.left, Math.min(area.right - width, box?.left ?? area.left + (maxW - width) / 2)),
            Math.max(area.top, Math.min(area.bottom - height, box?.top ?? area.top + (maxH - height) / 2)),
        );
        if (recordInstance) {
            instanceMobileBox = { left: posLeft, top: posTop, width, height };
        }
        updateFullscreenButton();
    };

    const readStoredMobileWindowState = () => {
        if (!storageKey) return null;
        try {
            const parsed = JSON.parse(globalThis.localStorage?.getItem(storageKey) || 'null');
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch {
            return null;
        }
    };

    const writeStoredMobileWindowState = (mode, sizeOverride = null) => {
        if (!storageKey) return;
        try {
            const prev = readStoredMobileWindowState();
            const width = Number.isFinite(sizeOverride?.width) && sizeOverride.width > 0
                ? Math.round(sizeOverride.width)
                : (Number.isFinite(prev?.width) && prev.width > 0 ? Math.round(prev.width) : undefined);
            const height = Number.isFinite(sizeOverride?.height) && sizeOverride.height > 0
                ? Math.round(sizeOverride.height)
                : (Number.isFinite(prev?.height) && prev.height > 0 ? Math.round(prev.height) : undefined);
            const payload = { mode: mode === 'floating' ? 'floating' : 'fullscreen' };
            if (width) payload.width = width;
            if (height) payload.height = height;
            const serialized = JSON.stringify(payload);
            if (globalThis.localStorage?.getItem(storageKey) !== serialized) {
                globalThis.localStorage?.setItem(storageKey, serialized);
            }
        } catch { /* Session geometry still works without browser storage. */ }
    };

    const saveWindowBox = ({ rememberSize = false } = {}) => {
        const { isMobile } = getBounds();
        if (!isMobile || !isMobileFloating() || keyboardActive) return;
        const r = modal.getBoundingClientRect();
        const box = {
            left: hasFixedPos ? posLeft : Math.round(r.left),
            top: hasFixedPos ? posTop : Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
        };
        setSessionMobileBox(box);
        if (rememberSize && persistKey) {
            writeStoredMobileWindowState('floating', box);
        }
    };

    const restoreMobileWindow = ({ persistMode = false } = {}) => {
        const area = getMobileArea(getBounds());
        let box = getSessionMobileBox();
        if (!box) {
            const saved = readStoredMobileWindowState();
            if (Number.isFinite(saved?.width) && saved.width > 0 && Number.isFinite(saved?.height) && saved.height > 0) {
                box = { width: saved.width, height: saved.height };
            }
        }
        if (!box) {
            const initial = typeof initialMobileBox === 'function' ? initialMobileBox(area) : initialMobileBox;
            box = initial || { width: (area.right - area.left) * 0.9, height: (area.bottom - area.top) * 0.68 };
        }
        fitMobileBox(box, area);
        if (persistMode && persistKey) {
            writeStoredMobileWindowState('floating', box);
        }
    };

    const clampIntoViewport = (preferredMobileBox = null, rectOverride = null) => {
        const { vw, vh, isMobile, isNarrow, minW, minH, maxW, maxH } = getBounds();
        if (isMobile) {
            if (isMobileFloating()) fitMobileBox(preferredMobileBox || rectOverride || modal.getBoundingClientRect());
            return;
        }
        if (isNarrow) return;
        if (modal.classList.contains('is-auto-height')) return;

        if (modal.classList.contains('is-resized') && !rectOverride) {
            const curRect = modal.getBoundingClientRect();
            const clampedW = Math.max(minW, Math.min(maxW, Math.round(curRect.width || minW)));
            const clampedH = Math.max(minH, Math.min(maxH, Math.round(curRect.height || minH)));
            modal.style.width = `${clampedW}px`;
            modal.style.height = `${clampedH}px`;
            modal.style.maxHeight = `${clampedH}px`;
            modal.style.setProperty('--wbo-stable-h', `${clampedH}px`);
        }

        // 只有"上面真的改过尺寸"时才需要重新量一次（这里必须读一次：高度变了才谈得上越界）。
        const rect = rectOverride || modal.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        let nextLeft = hasFixedPos ? posLeft : Math.round(rect.left);
        let nextTop = hasFixedPos ? posTop : Math.round(rect.top);
        let changed = false;

        if (!dragging && !resizing) {
            const maxRightLeft = Math.max(16, vw - rect.width - 16);
            if (nextLeft < 16) {
                nextLeft = 16;
                changed = true;
            } else if (nextLeft > maxRightLeft) {
                nextLeft = maxRightLeft;
                changed = true;
            }
            const maxBottomTop = Math.max(16, vh - rect.height - 16);
            if (nextTop < 16) {
                nextTop = 16;
                changed = true;
            } else if (nextTop + rect.height > vh - 16) {
                nextTop = maxBottomTop;
                changed = true;
            }
        } else {
            const visibleHeaderMin = Math.min(100, Math.max(56, Math.round(rect.width * 0.35)));
            if (nextLeft + rect.width < visibleHeaderMin) {
                nextLeft = visibleHeaderMin - rect.width;
                changed = true;
            } else if (nextLeft > vw - visibleHeaderMin) {
                nextLeft = vw - visibleHeaderMin;
                changed = true;
            }
            if (nextTop < 0) {
                nextTop = 0;
                changed = true;
            } else if (nextTop > vh - 48) {
                nextTop = Math.max(0, vh - 48);
                changed = true;
            }
        }
        if (changed && hasFixedPos) {
            applyFixedPosition(nextLeft, nextTop);
        } else if (changed && !hasFixedPos) {
            applyFixedPosition(nextLeft, nextTop);
        }
    };

    // Initialize desktop fixed anchoring & optional initial/saved box
    // 打开路径：`measured` 由调用方用 `measureModalGeometry(modal)` 量好（一次读），
    // 这里只做写；拿不到就用老办法自己量（子弹窗 / 设置面板等旧调用点）。
    const initBounds = desktopWindowId ? getBounds() : (measured?.bounds || getBounds());
    const initRect = measured?.rect || null;
    let lastStableVw = initBounds.vw;
    let lastStableVh = initBounds.vh;
    modal.classList.toggle('wbo-touch-window', Boolean(hasFullscreenBtn && initBounds.isMobile));
    updateFullscreenButton();
    const savedMobileState = initBounds.isMobile && persistKey ? readStoredMobileWindowState() : null;
    if (initBounds.isMobile && hasMobileFloatingGeometry && (
        savedMobileState?.mode === 'floating'
        || (initialMobileBox && savedMobileState?.mode !== 'fullscreen')
        || (!hasFullscreenBtn && modal.classList.contains('wbo-gm-floating-panel'))
    )) {
        restoreMobileWindow();
    }
    if (!initBounds.isMobile && !initBounds.isNarrow) {
        const desktopBox = initialBox;
        if (desktopWindowId) {
            restoreDesktopWindow(initBounds);
        } else if (Number.isFinite(desktopBox?.width) && Number.isFinite(desktopBox?.height)) {
            const w = Math.max(initBounds.minW, Math.min(initBounds.maxW, Math.round(desktopBox.width)));
            const h = Math.max(initBounds.minH, Math.min(initBounds.maxH, Math.round(desktopBox.height)));
            modal.classList.add('is-resized');
            modal.style.width = `${w}px`;
            modal.style.height = `${h}px`;
            modal.style.maxHeight = `${h}px`;
            modal.style.setProperty('--wbo-stable-h', `${h}px`);
            if (Number.isFinite(desktopBox.left) && Number.isFinite(desktopBox.top)) {
                applyFixedPosition(desktopBox.left, desktopBox.top);
            } else {
                pinToFixedPosition(initRect);
            }
            clampIntoViewport(null, { left: posLeft, top: posTop, width: w, height: h });
        } else {
            pinToFixedPosition(initRect);
        }
    }
    if (ensureVisibleOnMount && !isEntrySearchModal) {
        if (!pinVisibleViewportBox() && initBounds.isMobile && hasMobileFloatingGeometry) {
            restoreMobileWindow();
        }
    }

    const maximizeMobileWindow = ({ persistMode = false } = {}) => {
        if (!getBounds().isMobile || !hasFullscreenBtn) return;
        if (persistMode) writeStoredMobileWindowState('fullscreen');
        viewportPinActive = false;
        hasFixedPos = false;
        modal.classList.remove('is-positioned', 'is-resized');
        applyTauriSurface(modal, 'fullscreen-window');
        for (const property of [...VIEWPORT_PIN_PROPS, 'transform']) {
            modal.style.removeProperty(property);
        }
        modal.style.setProperty('--wbo-stable-h', stableHeight);
        updateFullscreenButton();
        // WHY: fullscreen sizing comes only from `.wbo-touch-window:not(.is-resized)`. If a host rule
        // overrides it (or the engine lacks dvh), pin an explicit visual-viewport box first — inset so
        // the host top bar / composer stay reachable — and only then fall back to the saved window.
        // Skip only when the panel is really detached or its overlay is hidden; a host rule that zeroes
        // the fullscreen box must still reach the pin / fallback below.
        if (pinVisibleViewportBox()) return;
        restoreMobileWindow();
    };
    const runFullscreenToggle = () => {
        if (desktopMaximize?.toggle(getBounds())) return;
        if (!getBounds().isMobile) return;
        if (isMobileFloating()) maximizeMobileWindow({ persistMode: true });
        else restoreMobileWindow({ persistMode: true });
    };
    // WHY: delegate on the modal instead of the button: a host/theme that rebuilds the button's inner
    // markup (or swaps its icon for an <svg>) can no longer orphan the control and leave it dead.
    let fsTouchTap = null;
    let fsLastTouchToggleAt = 0;
    const onFullscreenTouchDown = (ev) => {
        if (ev.pointerType !== 'touch' || ev.isPrimary === false) return;
        const target = ev.target instanceof Element ? ev.target.closest('[data-wbo-fullscreen-btn]') : null;
        if (!target || !modal.contains(target)) return;
        fsTouchTap = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, start: Date.now() };
    };
    const onFullscreenTouchUp = (ev) => {
        if (!fsTouchTap || ev.pointerId !== fsTouchTap.id) return;
        const tap = fsTouchTap;
        fsTouchTap = null;
        if (Math.hypot(ev.clientX - tap.x, ev.clientY - tap.y) > 14 || Date.now() - tap.start > 500) return;
        ev.preventDefault();
        ev.stopPropagation();
        fsLastTouchToggleAt = Date.now();
        runFullscreenToggle();
    };
    const onFullscreenTouchCancel = () => { fsTouchTap = null; };
    const onFullscreenDelegatedClick = (ev) => {
        const target = ev.target instanceof Element ? ev.target.closest('[data-wbo-fullscreen-btn]') : null;
        if (!target || !modal.contains(target)) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (Date.now() - fsLastTouchToggleAt < 450) return;
        runFullscreenToggle();
    };
    if (fullScreen) {
        modal.addEventListener('pointerdown', onFullscreenTouchDown, { capture: true, passive: true });
        modal.addEventListener('pointerup', onFullscreenTouchUp, { capture: true });
        modal.addEventListener('pointercancel', onFullscreenTouchCancel, { capture: true, passive: true });
        modal.addEventListener('click', onFullscreenDelegatedClick);
    }
    const onWindowRecovery = () => {
        const bounds = getBounds();
        recoverWindowOnReopen(modal, bounds, () => {
            if (bounds.isMobile && hasMobileFloatingGeometry) {
                if (isMobileFloating() || !hasFullscreenBtn) restoreMobileWindow();
                else maximizeMobileWindow();
            } else if (desktopWindowId && !bounds.isNarrow) restoreDesktopWindow(bounds);
            else clampIntoViewport();
        });
    };
    const onWindowReopened = () => {
        const bounds = getBounds();
        if (!bounds.isMobile || !hasMobileFloatingGeometry) return;
        const saved = readStoredMobileWindowState();
        if (!hasFullscreenBtn || saved?.mode === 'floating' || (initialMobileBox && saved?.mode !== 'fullscreen') || isMobileFloating()) {
            restoreMobileWindow();
        } else {
            maximizeMobileWindow();
        }
    };
    modal.addEventListener('wbo:window-reopened', onWindowReopened);
    modal.addEventListener('wbo:window-recover', onWindowRecovery);

    let dragCaptureEl = null;
    let recordDragPhase = null;
    try { handleEl.style.touchAction = 'none'; } catch { /* ignore */ }
    const blockDragTouchScroll = (touchEv) => {
        if (dragging || resizing) {
            try { touchEv.preventDefault(); } catch { /* ignore */ }
        }
    };

    const beginDrag = (ev, captureTarget) => {
        if (desktopMaximize?.active) return;
        if (ev.isPrimary === false || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (target?.closest('button, input, select, textarea, a, label, .wbo-resize-edge')) return;
        const { isMobile } = getBounds();
        if (isMobile && !isMobileFloating()) return;

        if (isMobile && isManager) {
            recordDragPhase = beginPanelDragDiagnostic(modal);
        }
        pinToFixedPosition();
        dragging = true;
        dragCaptureEl = captureTarget;
        startX = ev.clientX;
        startY = ev.clientY;
        baseLeft = posLeft;
        baseTop = posTop;
        const rect = modal.getBoundingClientRect();
        dragW = rect.width || 360;
        dragH = rect.height;
        modal.classList.add('is-dragging-modal');
        if (ev.pointerType === 'touch') {
            globalThis.addEventListener('touchmove', blockDragTouchScroll, { capture: true, passive: false });
        }
        try { captureTarget.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
        ev.preventDefault();
    };

    const moveDrag = (ev) => {
        if (!dragging) return;
        const bounds = getBounds();
        if (bounds.isMobile) {
            if (!isMobileFloating()) return;
            const area = getMobileArea(bounds);
            applyFixedPosition(
                Math.max(area.left, Math.min(area.right - dragW, baseLeft + ev.clientX - startX)),
                Math.max(area.top, Math.min(area.bottom - dragH, baseTop + ev.clientY - startY)),
            );
            if (ev.clientX !== startX || ev.clientY !== startY) recordDragPhase?.('during');
            return;
        }
        if (appliedDesktopBox) {
            applyDesktopBox(fitDesktopBox({
                ...appliedDesktopBox,
                left: baseLeft + ev.clientX - startX,
                top: baseTop + ev.clientY - startY,
            }, bounds));
            return;
        }
        const { vw, vh } = bounds;
        const visibleHeaderMin = Math.min(100, Math.max(56, Math.round(dragW * 0.35)));
        const minLeft = -(dragW - visibleHeaderMin);
        const maxLeft = vw - visibleHeaderMin;
        const maxTop = Math.max(0, vh - 48);

        const nextLeft = Math.max(minLeft, Math.min(maxLeft, baseLeft + (ev.clientX - startX)));
        const nextTop = Math.max(0, Math.min(maxTop, baseTop + (ev.clientY - startY)));
        applyFixedPosition(nextLeft, nextTop);
    };

    const endDrag = (ev) => {
        if (!dragging) return;
        dragging = false;
        modal.classList.remove('is-dragging-modal');
        globalThis.removeEventListener('touchmove', blockDragTouchScroll, { capture: true });
        try { dragCaptureEl?.releasePointerCapture?.(ev.pointerId); } catch { /* ignore */ }
        dragCaptureEl = null;
        recordDragPhase?.(ev.type === 'pointercancel' ? 'cancelled' : 'after');
        recordDragPhase = null;
        if (appliedDesktopBox && (posLeft !== baseLeft || posTop !== baseTop)) {
            saveDesktopBox(desktopWindowId, appliedDesktopBox);
        }
        saveWindowBox();
    };

    handleEl.addEventListener('pointerdown', (ev) => beginDrag(ev, handleEl));
    handleEl.addEventListener('pointermove', moveDrag);
    handleEl.addEventListener('pointerup', endDrag);
    handleEl.addEventListener('pointercancel', endDrag);

    // Delegated drag handles inside custom-chrome modals (e.g. Stitch & Compare/Diff)
    modal.addEventListener('pointerdown', (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target || handleEl.contains(target)) return;
        if (!target.closest('[data-wbo-drag-handle]')) return;
        beginDrag(ev, modal);
    });
    modal.addEventListener('pointermove', (ev) => {
        if (dragCaptureEl === modal) moveDrag(ev);
    });
    modal.addEventListener('pointerup', (ev) => {
        if (dragCaptureEl === modal) endDrag(ev);
    });
    modal.addEventListener('pointercancel', (ev) => {
        if (dragCaptureEl === modal) endDrag(ev);
    });

    // Eight desktop resize edges, with the bottom-right edge also used by the touch grip.
    const resizeDirs = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];
    if (!modal.classList.contains('wbo-prompt-modal')) {
        for (const dir of resizeDirs) {
            if (modal.querySelector(`.wbo-resize-edge[data-resize-dir="${dir}"]`)) continue;
            const edge = document.createElement('div');
            edge.className = `wbo-resize-edge wbo-resize-${dir}`;
            edge.setAttribute('data-resize-dir', dir);
            if (hasFullscreenBtn && dir === 'se') edge.title = '拖动调整窗口大小';
            modal.appendChild(edge);

            edge.addEventListener('pointerdown', (ev) => {
                if (desktopMaximize?.active) return;
                if (ev.isPrimary === false || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
                const bounds = getBounds();
                if (bounds.isMobile && (!hasFullscreenBtn || dir !== 'se')) return;
                if (bounds.isMobile && hasFullscreenBtn) {
                    const fsBtn = getFullscreenButton();
                    const hiddenHeader = Boolean(fsBtn?.closest?.('.wbo-stitch-hidden-header'));
                    if (hiddenHeader || !fsBtn || !isLivePopup(fsBtn)) return;
                }
                ev.stopPropagation();
                ev.preventDefault();
                pinToFixedPosition();
                const rect = modal.getBoundingClientRect();
                // WHY: measuring the safe area after each resize write forces layout during the gesture.
                mobileResizeArea = bounds.isMobile ? getMobileArea(bounds) : null;
                resizing = true;
                resizeDir = dir;
                startX = ev.clientX;
                startY = ev.clientY;
                startRect = {
                    left: hasFixedPos ? posLeft : Math.round(rect.left),
                    top: hasFixedPos ? posTop : Math.round(rect.top),
                    right: Math.round((hasFixedPos ? posLeft : rect.left) + rect.width),
                    bottom: Math.round((hasFixedPos ? posTop : rect.top) + rect.height),
                    width: Math.round(rect.width),
                    height: Math.round(rect.height),
                    wasMobileFloating: isMobileFloating(),
                };
                modal.classList.add('is-resizing-modal');
                if (ev.pointerType === 'touch') {
                    globalThis.addEventListener('touchmove', blockDragTouchScroll, { capture: true, passive: false });
                }
                try { edge.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
            });

            edge.addEventListener('pointermove', (ev) => {
                if (!resizing || resizeDir !== dir || !startRect) return;
                const dxPtr = ev.clientX - startX;
                const dyPtr = ev.clientY - startY;
                if (mobileResizeArea) {
                    if (!isMobileFloating() && Math.abs(dxPtr) < 3 && Math.abs(dyPtr) < 3) return;
                    const area = mobileResizeArea;
                    const left = Math.max(area.left, startRect.left);
                    const top = Math.max(area.top, startRect.top);
                    fitMobileBox({
                        left,
                        top,
                        width: Math.min(area.right - left, startRect.width + dxPtr),
                        height: Math.min(area.bottom - top, startRect.height + dyPtr),
                    }, area);
                    return;
                }
                const bounds = getBounds();
                const { vw, vh, maxW, maxH } = bounds;
                const edgeInset = appliedDesktopBox ? 16 : 0;

                let nextLeft = startRect.left;
                let nextTop = startRect.top;
                let nextW = startRect.width;
                let nextH = startRect.height;

                if (dir.includes('e')) {
                    const availW = startRect.left >= 0 ? Math.min(maxW, vw - startRect.left - edgeInset) : maxW;
                    const minW = Math.min(bounds.minW, startRect.width, availW);
                    nextW = Math.round(Math.max(minW, Math.min(Math.max(minW, availW), startRect.width + dxPtr)));
                } else if (dir.includes('w')) {
                    const availW = Math.min(maxW, startRect.right - edgeInset);
                    const minW = Math.min(bounds.minW, startRect.width, availW);
                    nextW = Math.round(Math.max(minW, Math.min(Math.max(minW, availW), startRect.width - dxPtr)));
                    nextLeft = startRect.right - nextW;
                }

                if (dir.includes('s')) {
                    const availH = Math.min(maxH, vh - startRect.top - edgeInset);
                    const minH = Math.min(bounds.minH, startRect.height, availH);
                    nextH = Math.round(Math.max(minH, Math.min(Math.max(minH, availH), startRect.height + dyPtr)));
                } else if (dir.includes('n')) {
                    const availH = Math.min(maxH, startRect.bottom - edgeInset);
                    const minH = Math.min(bounds.minH, startRect.height, availH);
                    nextH = Math.round(Math.max(minH, Math.min(Math.max(minH, availH), startRect.height - dyPtr)));
                    nextTop = startRect.bottom - nextH;
                }

                if (appliedDesktopBox) {
                    applyDesktopBox(fitDesktopBox({ left: nextLeft, top: nextTop, width: nextW, height: nextH }, bounds));
                    return;
                }
                modal.classList.add('is-resized');
                modal.style.width = `${nextW}px`;
                modal.style.height = `${nextH}px`;
                modal.style.maxHeight = `${nextH}px`;
                modal.style.setProperty('--wbo-stable-h', `${nextH}px`);
                if (dir.includes('w') || dir.includes('n')) {
                    applyFixedPosition(nextLeft, nextTop);
                }
            });

            const endResize = (ev) => {
                if (!resizing || resizeDir !== dir) return;
                resizing = false;
                resizeDir = '';
                const before = startRect;
                const managerTouchResize = isManager && mobileResizeArea;
                startRect = null;
                mobileResizeArea = null;
                modal.classList.remove('is-resizing-modal');
                globalThis.removeEventListener('touchmove', blockDragTouchScroll, { capture: true });
                try { edge.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
                // WHY: An interrupted touch must not make its temporary size the manager's saved window size.
                if (managerTouchResize && ev.type !== 'pointerup') {
                    if (before.wasMobileFloating) fitMobileBox(before);
                    else maximizeMobileWindow();
                    return;
                }
                if (appliedDesktopBox) {
                    if (Object.keys(appliedDesktopBox).some((key) => appliedDesktopBox[key] !== before[key])) {
                        saveDesktopBox(desktopWindowId, appliedDesktopBox);
                    }
                    return;
                }
                clampIntoViewport();
                saveWindowBox({ rememberSize: true });
            };
            edge.addEventListener('pointerup', endResize);
            edge.addEventListener('pointercancel', endResize);
            edge.addEventListener('lostpointercapture', endResize);
        }
    }

    const blockHandleTouchMove = (touchEv) => {
        const t = touchEv.target instanceof Element ? touchEv.target : null;
        if (t?.closest('button, input, select, textarea, a, label, .wbo-resize-edge')) return;
        if (dragging || t?.closest?.('[data-wbo-drag-handle]') || handleEl.contains(t)) {
            try { touchEv.preventDefault(); } catch { /* ignore */ }
        }
    };
    handleEl.addEventListener('touchmove', blockHandleTouchMove, { passive: false });

    const isEditableElement = (el) => (
        el instanceof HTMLElement
        && el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="range"]):not([type="color"]), textarea, [contenteditable="true"], [contenteditable=""]')
    );
    const hasActiveEditableFocus = () => {
        const active = document.activeElement;
        return Boolean(active instanceof HTMLElement && modal.contains(active) && isEditableElement(active));
    };
    const captureCurrentFloatingBox = () => {
        if (instanceMobileBox) return { ...instanceMobileBox };
        const rect = modal.getBoundingClientRect();
        return {
            left: hasFixedPos ? posLeft : Math.round(rect.left),
            top: hasFixedPos ? posTop : Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
        };
    };
    const clearKeyboardScrollCap = () => {
        if (keyboardAdjustedScrollEl) {
            if (keyboardSavedScrollMaxH) keyboardAdjustedScrollEl.style.maxHeight = keyboardSavedScrollMaxH;
            else keyboardAdjustedScrollEl.style.removeProperty('max-height');
            keyboardAdjustedScrollEl = null;
            keyboardSavedScrollMaxH = '';
        }
    };
    const applyKeyboardScrollFit = (bounds) => {
        if (!keyboardSavedBox) {
            keyboardSavedBox = captureCurrentFloatingBox();
        }
        const area = getMobileArea(bounds);
        const availH = Math.max(80, area.bottom - area.top);
        const targetBox = {
            left: keyboardSavedBox.left,
            top: Math.max(area.top, Math.min(keyboardSavedBox.top, area.bottom - Math.min(keyboardSavedBox.height, availH))),
            width: keyboardSavedBox.width,
            height: Math.min(keyboardSavedBox.height, availH),
        };
        // Temporarily fit within live visualViewport without overwriting saved/session geometry.
        fitMobileBox(targetBox, area, { recordInstance: false });
        const scrollHost = modal.querySelector('.wbo-step-scroll')
            || modal.querySelector('.wbo-groups-list')
            || modal.querySelector('.wbo-mgr-window-scroll')
            || modal.querySelector('.wbo-modal-body');
        // WHY: The editor footer is inside this flex column. Capping it subtracts the footer twice.
        if (scrollHost instanceof HTMLElement && !modal.classList.contains('wbo-fullscreen-editor-modal')) {
            if (keyboardAdjustedScrollEl !== scrollHost) {
                clearKeyboardScrollCap();
                keyboardAdjustedScrollEl = scrollHost;
                keyboardSavedScrollMaxH = scrollHost.style.maxHeight || '';
            }
            const headerH = modal.querySelector('.wbo-modal-header')?.getBoundingClientRect?.().height || 0;
            const pinnedTopH = modal.querySelector('.wbo-pinned-top')?.getBoundingClientRect?.().height || 0;
            const footerH = modal.querySelector('.wbo-pinned-footer, .wbo-modal-footer')?.getBoundingClientRect?.().height || 0;
            const innerAvail = Math.max(48, Math.floor(Math.min(keyboardSavedBox.height, availH) - headerH - pinnedTopH - footerH - 8));
            scrollHost.style.maxHeight = `${innerAvail}px`;
        }
        const active = document.activeElement;
        if (active instanceof HTMLElement && modal.contains(active)) {
            try { active.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch { /* ignore */ }
        }
    };
    const restoreAfterKeyboard = (bounds) => {
        const saved = keyboardSavedBox;
        keyboardActive = false;
        keyboardSavedBox = null;
        clearKeyboardScrollCap();
        if (saved && bounds.isMobile && isMobileFloating()) {
            fitMobileBox(saved, getMobileArea(bounds));
        }
    };

    const onModalFocusIn = (ev) => {
        if (!hasMobileFloatingGeometry || !isEditableElement(ev.target)) return;
        const bounds = getBounds();
        if (!bounds.isMobile || !isMobileFloating()) return;
        if (!keyboardSavedBox) {
            keyboardSavedBox = captureCurrentFloatingBox();
        }
    };
    const onModalCompositionStart = () => {
        imeComposing = true;
        if (!hasMobileFloatingGeometry) return;
        const bounds = getBounds();
        if (!bounds.isMobile || !isMobileFloating()) return;
        if (!keyboardSavedBox) {
            keyboardSavedBox = captureCurrentFloatingBox();
        }
    };
    const onModalCompositionEnd = () => {
        imeComposing = false;
    };
    const onModalFocusOut = () => {
        if (!keyboardActive && !keyboardSavedBox) return;
        globalThis.requestAnimationFrame?.(() => {
            if (!modal.isConnected || hasActiveEditableFocus() || imeComposing) return;
            const bounds = getBounds();
            if (keyboardActive && bounds.vh >= lastStableVh - 40) {
                restoreAfterKeyboard(bounds);
            } else if (!keyboardActive) {
                keyboardSavedBox = null;
            }
        });
    };
    if (hasMobileFloatingGeometry) {
        modal.addEventListener('focusin', onModalFocusIn);
        modal.addEventListener('focusout', onModalFocusOut);
        modal.addEventListener('compositionstart', onModalCompositionStart);
        modal.addEventListener('compositionend', onModalCompositionEnd);
    }

    const onViewportChange = () => {
        if (!modal.isConnected) return;
        const bounds = getBounds();
        const { isMobile, isNarrow } = bounds;
        modal.classList.toggle('wbo-touch-window', Boolean(hasFullscreenBtn && isMobile));
        if (!isMobile && !isNarrow) clearViewportPin({ clearTransform: true });
        if (desktopWindowId && !isMobile && !isNarrow) {
            clearKeyboardScrollCap();
            keyboardActive = false;
            keyboardSavedBox = null;
            if (!dragging && !resizing) restoreDesktopWindow(bounds);
            return;
        }
        desktopMaximize?.reset();
        updateFullscreenButton();
        if (appliedDesktopBox) {
            appliedDesktopBox = null;
            delete modal.dataset.wboDesktopWindow;
            if (isMobile && hasMobileFloatingGeometry && (initialMobileBox || isMobileFloating())) {
                restoreMobileWindow();
                return;
            }
        }
        if ((isMobile || isNarrow) && !isMobileFloating()) {
            const wasPinned = viewportPinActive;
            viewportPinActive = false;
            hasFixedPos = false;
            modal.classList.remove('is-positioned');
            for (const property of [...VIEWPORT_PIN_PROPS, 'transform']) {
                modal.style.removeProperty(property);
            }
            if (wasPinned || ensureVisibleOnMount) {
                if (isMobile && hasFullscreenBtn) maximizeMobileWindow();
                else if (isMobile && hasMobileFloatingGeometry) restoreMobileWindow();
                else if (ensureVisibleOnMount && !isEntrySearchModal) pinVisibleViewportBox();
            }
            return;
        }
        if (isMobile && hasMobileFloatingGeometry && isMobileFloating() && !dragging && !resizing) {
            const widthChanged = Math.abs(bounds.vw - lastStableVw) > 24;
            if (widthChanged) {
                // Orientation change or layout width change: exit keyboard mode and clamp cleanly.
                clearKeyboardScrollCap();
                keyboardActive = false;
                keyboardSavedBox = null;
                lastStableVw = bounds.vw;
                lastStableVh = bounds.vh;
                clampIntoViewport(getSessionMobileBox());
                return;
            }
            const editingNow = hasActiveEditableFocus() || imeComposing;
            const keyboardShrunk = bounds.vh < lastStableVh - 60;
            if ((editingNow || keyboardActive) && keyboardShrunk) {
                keyboardActive = true;
                applyKeyboardScrollFit(bounds);
                return;
            }
            if (keyboardActive && bounds.vh >= lastStableVh - 40) {
                lastStableVh = Math.max(lastStableVh, bounds.vh);
                restoreAfterKeyboard(bounds);
                return;
            }
            if (editingNow) {
                // Focus/IME active without shrink: keep box stable without re-clamping.
                return;
            }
            lastStableVw = bounds.vw;
            lastStableVh = bounds.vh;
            if (initialMobileBox && !getSessionMobileBox()) {
                restoreMobileWindow();
                return;
            }
            clampIntoViewport(getSessionMobileBox());
            return;
        }
        if (isMobile && hasMobileFloatingGeometry && initialMobileBox && !dragging && !resizing) {
            lastStableVw = bounds.vw;
            lastStableVh = bounds.vh;
            restoreMobileWindow();
            return;
        }
        pinToFixedPosition();
        clampIntoViewport(isMobile && !dragging && !resizing ? getSessionMobileBox() : null);
    };
    globalThis.addEventListener('resize', onViewportChange);
    globalThis.addEventListener('orientationchange', onViewportChange);
    const visualVp = globalThis.visualViewport;
    if (hasMobileFloatingGeometry && visualVp) {
        visualVp.addEventListener?.('resize', onViewportChange, { passive: true });
        visualVp.addEventListener?.('scroll', onViewportChange, { passive: true });
    }

    let boxResizeObserver = null;
    let resizeClampRaf = 0;
    if (typeof globalThis.ResizeObserver === 'function') {
        boxResizeObserver = new globalThis.ResizeObserver(() => {
            if (!modal.isConnected || dragging || resizing || appliedDesktopBox) return;
            const { isMobile, isNarrow } = getBounds();
            if (isMobile || isNarrow) return;
            if (resizeClampRaf) return;
            const runClamp = () => {
                resizeClampRaf = 0;
                if (!modal.isConnected || dragging || resizing || appliedDesktopBox) return;
                clampIntoViewport();
            };
            if (typeof globalThis.requestAnimationFrame === 'function') {
                resizeClampRaf = globalThis.requestAnimationFrame(runClamp);
            } else {
                runClamp();
            }
        });
        try { boxResizeObserver.observe(modal); } catch { /* ignore */ }
    }

    return () => {
        clearKeyboardScrollCap();
        keyboardActive = false;
        keyboardSavedBox = null;
        globalThis.removeEventListener('resize', onViewportChange);
        globalThis.removeEventListener('orientationchange', onViewportChange);
        if (hasMobileFloatingGeometry && visualVp) {
            visualVp.removeEventListener?.('resize', onViewportChange);
            visualVp.removeEventListener?.('scroll', onViewportChange);
        }
        if (hasMobileFloatingGeometry) {
            modal.removeEventListener('focusin', onModalFocusIn);
            modal.removeEventListener('focusout', onModalFocusOut);
            modal.removeEventListener('compositionstart', onModalCompositionStart);
            modal.removeEventListener('compositionend', onModalCompositionEnd);
        }
        globalThis.removeEventListener('touchmove', blockDragTouchScroll, { capture: true });
        handleEl.removeEventListener('touchmove', blockHandleTouchMove);
        modal.removeEventListener('wbo:window-reopened', onWindowReopened);
        modal.removeEventListener('wbo:window-recover', onWindowRecovery);
        if (fullScreen) {
            modal.removeEventListener('pointerdown', onFullscreenTouchDown, { capture: true });
            modal.removeEventListener('pointerup', onFullscreenTouchUp, { capture: true });
            modal.removeEventListener('pointercancel', onFullscreenTouchCancel, { capture: true });
            modal.removeEventListener('click', onFullscreenDelegatedClick);
        }
        if (resizeClampRaf && typeof globalThis.cancelAnimationFrame === 'function') {
            globalThis.cancelAnimationFrame(resizeClampRaf);
            resizeClampRaf = 0;
        }
        try { boxResizeObserver?.disconnect(); } catch { /* ignore */ }
        boxResizeObserver = null;
    };
}

// ==================== Sub-Modals (stack above Manager Modal) ====================

/** @type {HTMLElement[]} */
const _subModalStack = [];
const _subModalParents = new WeakMap();
const _subModalChildren = new WeakMap();

function linkSubModalParent(parentOverlay, childOverlay) {
    if (!(parentOverlay instanceof HTMLElement) || !(childOverlay instanceof HTMLElement) || parentOverlay === childOverlay) return;
    _subModalParents.set(childOverlay, parentOverlay);
    let children = _subModalChildren.get(parentOverlay);
    if (!children) {
        children = new Set();
        _subModalChildren.set(parentOverlay, children);
    }
    children.add(childOverlay);
}

function isOverlayWithin(overlay, ancestor) {
    let current = overlay;
    const seen = new Set();
    while (current instanceof HTMLElement && !seen.has(current)) {
        if (current === ancestor) return true;
        seen.add(current);
        current = _subModalParents.get(current);
    }
    return false;
}

function subModalDepth(overlay) {
    let depth = 0;
    let current = overlay;
    const seen = new Set();
    while ((current = _subModalParents.get(current)) && !seen.has(current)) {
        seen.add(current);
        depth += 1;
    }
    return depth;
}

function unlinkSubModal(overlay) {
    const parent = _subModalParents.get(overlay);
    if (parent instanceof HTMLElement) {
        const children = _subModalChildren.get(parent);
        children?.delete(overlay);
        if (children?.size === 0) _subModalChildren.delete(parent);
    }
    _subModalParents.delete(overlay);
    const children = _subModalChildren.get(overlay);
    if (children) {
        for (const child of children) _subModalParents.delete(child);
        _subModalChildren.delete(overlay);
    }
}

const _subModalHostDialogState = new WeakMap();
const HOST_DIALOG_POS_PROPS = ['left', 'top', 'right', 'bottom', 'margin'];

function isActiveTransformValue(value) {
    return Boolean(value && value !== 'none');
}

function markSubModalHostDialog(dialog) {
    if (!(dialog instanceof HTMLElement) || dialog.tagName !== 'DIALOG' || !dialog.isConnected) return;
    if (_subModalHostDialogState.has(dialog)) {
        dialog.classList.add('wbo-submodal-host');
        return;
    }
    const cs = globalThis.getComputedStyle?.(dialog);
    const hasTransform = Boolean(cs && (
        isActiveTransformValue(cs.transform)
        || isActiveTransformValue(cs.translate)
        || isActiveTransformValue(cs.scale)
        || isActiveTransformValue(cs.rotate)
    ));
    const saved = {};
    for (const prop of HOST_DIALOG_POS_PROPS) {
        saved[prop] = [
            dialog.style.getPropertyValue(prop),
            dialog.style.getPropertyPriority(prop),
        ];
    }
    let rect = null;
    if (hasTransform) {
        try { rect = dialog.getBoundingClientRect(); } catch { rect = null; }
    }
    _subModalHostDialogState.set(dialog, { saved, pinned: Boolean(rect && rect.width > 0 && rect.height > 0) });
    if (rect && rect.width > 0 && rect.height > 0) {
        dialog.style.setProperty('left', `${Math.round(rect.left)}px`, 'important');
        dialog.style.setProperty('top', `${Math.round(rect.top)}px`, 'important');
        dialog.style.setProperty('right', 'auto', 'important');
        dialog.style.setProperty('bottom', 'auto', 'important');
        dialog.style.setProperty('margin', '0', 'important');
    }
    dialog.classList.add('wbo-submodal-host');
}

function clearSubModalHostMarker(dialog) {
    if (!(dialog instanceof HTMLElement) || dialog.tagName !== 'DIALOG' || !dialog.classList.contains('wbo-submodal-host')) return;
    if ([...dialog.children].some((child) => child.classList?.contains('wbo-submodal-overlay') || child.classList?.contains('wbo-mp-backdrop'))) return;
    dialog.classList.remove('wbo-submodal-host');
    const state = _subModalHostDialogState.get(dialog);
    if (!state) return;
    _subModalHostDialogState.delete(dialog);
    if (!state.pinned) return;
    for (const prop of HOST_DIALOG_POS_PROPS) {
        const [value, priority] = state.saved[prop] || ['', ''];
        if (value) dialog.style.setProperty(prop, value, priority);
        else dialog.style.removeProperty(prop);
    }
}

function wakeHostChatAfterLastOverlayClose(overlay) {
    if (typeof destroySegmentedTracks === 'function') destroySegmentedTracks(overlay);
    const nav = globalThis.navigator;
    const ios = /iPhone|iPad|iPod/i.test(nav?.userAgent || '')
        || (/Mac/i.test(nav?.platform || '') && nav?.maxTouchPoints > 1);
    if (!ios && !globalThis.__TAURITAVERN_HOST__
        && !overlay?.hasAttribute?.('data-tt-mobile-surface')) return;
    globalThis.requestAnimationFrame?.(() => {
        if (document.getElementById(MANAGER_OVERLAY_ID) || _subModalStack.length > 0) return;
        const wegBackdrop = document.getElementById('weg-modal-backdrop');
        if (wegBackdrop && !wegBackdrop.hidden) return;
        const chat = document.getElementById('chat') || document.getElementById('sheld');
        if (!chat?.isConnected) return;
        const value = chat.style.getPropertyValue('transform');
        const priority = chat.style.getPropertyPriority('transform');
        const top = chat.scrollTop;
        const left = chat.scrollLeft;
        chat.style.setProperty('transform', `${value && value !== 'none' ? value : ''} translateZ(0)`, 'important');
        void chat.offsetHeight;
        if (value) chat.style.setProperty('transform', value, priority);
        else chat.style.removeProperty('transform');
        if (chat.scrollTop !== top) chat.scrollTop = top;
        if (chat.scrollLeft !== left) chat.scrollLeft = left;
    });
}

function removeSubModalOverlay(overlay) {
    if (!(overlay instanceof HTMLElement)) return;
    const hostDialog = overlay.closest?.('dialog') || null;
    const index = _subModalStack.indexOf(overlay);
    if (index >= 0) _subModalStack.splice(index, 1);
    try {
        cleanupOverlayWindowControls(overlay);
    } finally {
        try {
            unlinkSubModal(overlay);
        } finally {
            try {
                overlay.remove();
            } finally {
                _parentSuspendSavedState.delete(overlay);
                _heavyLayerSavedStyles.delete(overlay);
                releaseParentOverlaySuspension(overlay);
                clearSubModalHostMarker(hostDialog);
                if (!document.getElementById(MANAGER_OVERLAY_ID) && _subModalStack.length === 0) {
                    wakeHostChatAfterLastOverlayClose(overlay);
                }
            }
        }
    }
}

function bindPromptViewportHeight(overlay) {
    const viewport = globalThis.visualViewport;
    const syncHeight = () => {
        const height = Number(viewport?.height) || Number(globalThis.innerHeight) || 0;
        const top = Number(viewport?.offsetTop) || 0;
        overlay.style.setProperty('--wbo-prompt-viewport-height', `${height}px`);
        overlay.style.setProperty('--wbo-prompt-viewport-top', `${top}px`);
    };
    syncHeight();
    viewport?.addEventListener?.('resize', syncHeight, { passive: true });
    viewport?.addEventListener?.('scroll', syncHeight, { passive: true });
    globalThis.addEventListener?.('resize', syncHeight, { passive: true });
    return () => {
        viewport?.removeEventListener?.('resize', syncHeight);
        viewport?.removeEventListener?.('scroll', syncHeight);
        globalThis.removeEventListener?.('resize', syncHeight);
    };
}

/** Resolve the best mounted surface for a modal, preserving nested and native top-layer dialogs. */
function resolveModalMountRoot(explicitMountRoot) {
    const isConnectedElement = (element) => (
        typeof HTMLElement === 'function'
        && element instanceof HTMLElement
        && element.isConnected
    );
    if (isConnectedElement(explicitMountRoot)) return explicitMountRoot;

    const parentOverlay = _subModalStack.at(-1);
    const parentRoot = parentOverlay?.parentElement;
    if (isConnectedElement(parentOverlay) && isConnectedElement(parentRoot)) {
        const inOpenDialog = Boolean(parentRoot.closest?.('dialog[open]'));
        if (inOpenDialog || parentRoot !== document.body) return parentRoot;
    }

    const openDialogs = [...document.querySelectorAll('dialog[open]')].filter((dialog) => {
        const style = globalThis.getComputedStyle?.(dialog);
        if (style?.display === 'none') return false;
        const rect = dialog.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    });
    return openDialogs.at(-1) || document.body;
}

function prunePreviewCacheAfterSubModal() {
    const expandedBooks = new Set();
    document.querySelectorAll(`#${MANAGER_OVERLAY_ID} .wbo-book-item[data-book]`).forEach((item) => {
        const preview = item.querySelector('.wbo-book-preview');
        const name = item.getAttribute('data-book');
        if (name && preview instanceof HTMLElement && !preview.hidden) {
            expandedBooks.add(name);
        }
    });
    for (const key of [..._previewCache.keys()]) {
        if (!expandedBooks.has(key)) {
            _previewCache.delete(key);
        }
    }
}

function cleanupOverlayWindowControls(overlayEl) {
    if (!(overlayEl instanceof HTMLElement)) return;
    if (typeof destroySegmentedTracks === 'function') destroySegmentedTracks(overlayEl);
    const m = overlayEl.querySelector('.wbo-modal');
    if (m instanceof HTMLElement) {
        const disposeHostSurface = typeof _modalHostSurfaces !== 'undefined' ? _modalHostSurfaces.get(m) : null;
        if (typeof disposeHostSurface === 'function') {
            try { disposeHostSurface(); } catch { /* ignore */ }
            _modalHostSurfaces.delete(m);
        }
        const fn = _modalWindowCleanupMap.get(m);
        if (typeof fn === 'function') {
            try { fn(); } finally { _modalWindowCleanupMap.delete(m); }
        }
    }
}

const _heavyLayerSavedStyles = new Map();
const _suspendedParentOfChild = new WeakMap();
const _parentSuspendSavedState = new WeakMap();
const PARENT_SUSPEND_SCROLL_SELECTOR = [
    '.wbo-step-scroll',
    '.wbo-modal-body',
    '.wbo-groups-list',
    '.wbo-gm-list',
    '.wbo-dedup-list',
    '.wbo-dedup-body',
    '.wbo-scan-list',
    '.wbo-mgr-window-scroll',
    '.wbo-move-list',
    '.wbo-es-results',
    '.wbo-picker-list',
    '[data-wbo-scroll-host]',
].join(', ');

function setHeavyLayerHidden(el, hidden) {
    if (!(el instanceof HTMLElement)) return;
    const saved = _heavyLayerSavedStyles.get(el);
    if (hidden) {
        if (!saved) _heavyLayerSavedStyles.set(el, { display: el.style.display });
        el.setAttribute('data-wbo-heavy-suspended', '1');
        el.style.display = 'none';
    } else if (saved) {
        el.style.display = saved.display;
        el.removeAttribute('data-wbo-heavy-suspended');
        _heavyLayerSavedStyles.delete(el);
    }
}

function resolveOverlayRef(ref) {
    if (!ref) return null;
    if (ref instanceof HTMLElement) return ref.isConnected ? ref : null;
    if (typeof ref === 'string' && ref.trim()) {
        const el = document.getElementById(ref.trim());
        return el instanceof HTMLElement && el.isConnected ? el : null;
    }
    return null;
}

function pruneSuspendedByOverlays(parentOverlay) {
    const set = parentOverlay?._suspendedByOverlays;
    if (!(set instanceof Set)) return 0;
    for (const child of [...set]) {
        if (!child?.isConnected) set.delete(child);
    }
    return set.size;
}

function isOverlaySuspendedByChildren(overlay) {
    return pruneSuspendedByOverlays(overlay) > 0;
}

function snapshotOverlayScrollPositions(parentOverlay) {
    const snaps = [];
    const seen = new Set();
    const record = (el) => {
        if (!(el instanceof HTMLElement) || seen.has(el)) return;
        seen.add(el);
        if (el.scrollTop > 0 || el.scrollLeft > 0) {
            snaps.push({ el, top: el.scrollTop, left: el.scrollLeft });
        }
    };
    record(parentOverlay);
    parentOverlay.querySelectorAll(PARENT_SUSPEND_SCROLL_SELECTOR).forEach(record);
    return snaps;
}

function restoreParentOverlayIfIdle(parentOverlay) {
    if (!(parentOverlay instanceof HTMLElement)) return;
    const remaining = pruneSuspendedByOverlays(parentOverlay);
    if (remaining > 0) return;
    const saved = _parentSuspendSavedState.get(parentOverlay);
    _parentSuspendSavedState.delete(parentOverlay);
    if (!parentOverlay.isConnected) {
        _heavyLayerSavedStyles.delete(parentOverlay);
        return;
    }
    if (saved) {
        if (saved.prevAriaHidden === null || saved.prevAriaHidden === undefined) {
            parentOverlay.removeAttribute('aria-hidden');
        } else {
            parentOverlay.setAttribute('aria-hidden', saved.prevAriaHidden);
        }
    }
    setHeavyLayerHidden(parentOverlay, false);
    if (saved?.scrollSnapshots?.length) {
        for (const snap of saved.scrollSnapshots) {
            if (!snap.el?.isConnected) continue;
            if (snap.el.scrollTop !== snap.top) snap.el.scrollTop = snap.top;
            if (snap.el.scrollLeft !== snap.left) snap.el.scrollLeft = snap.left;
        }
    }
}

function suspendParentOverlayForChild(parentOverlay, childOverlay) {
    if (!(parentOverlay instanceof HTMLElement) || !(childOverlay instanceof HTMLElement)) return;
    if (!parentOverlay.isConnected || parentOverlay === childOverlay) return;
    if (!(parentOverlay._suspendedByOverlays instanceof Set)) {
        parentOverlay._suspendedByOverlays = new Set();
    }
    const set = parentOverlay._suspendedByOverlays;
    pruneSuspendedByOverlays(parentOverlay);
    const wasEmpty = set.size === 0;
    set.add(childOverlay);
    _suspendedParentOfChild.set(childOverlay, parentOverlay);
    if (wasEmpty) {
        _parentSuspendSavedState.set(parentOverlay, {
            prevAriaHidden: parentOverlay.getAttribute('aria-hidden'),
            scrollSnapshots: snapshotOverlayScrollPositions(parentOverlay),
        });
        setHeavyLayerHidden(parentOverlay, true);
        parentOverlay.setAttribute('aria-hidden', 'true');
    }
}

function releaseParentOverlaySuspension(childOverlay) {
    if (!(childOverlay instanceof HTMLElement)) return;
    const parentOverlay = _suspendedParentOfChild.get(childOverlay);
    if (!parentOverlay) return;
    _suspendedParentOfChild.delete(childOverlay);
    const set = parentOverlay._suspendedByOverlays;
    if (set instanceof Set) {
        set.delete(childOverlay);
    }
    restoreParentOverlayIfIdle(parentOverlay);
}

function isHeavyWorkbenchOverlay(overlay) {
    const modal = overlay?.querySelector?.('.wbo-modal');
    if (!(modal instanceof HTMLElement)) return false;
    if (modal.classList.contains('wbo-stitch-modal')
        || modal.classList.contains('wbo-dedup-modal')
        || modal.classList.contains('wbo-diffview-modal')
        || modal.classList.contains('wbo-es-window')) return true;
    return modal.getAttribute('data-wbo-desktop-window') === 'scan';
}

function syncHeavyModalLayers() {
    for (const el of [..._heavyLayerSavedStyles.keys()]) {
        if (!el.isConnected) {
            _heavyLayerSavedStyles.delete(el);
            _parentSuspendSavedState.delete(el);
        } else if (el._suspendedByOverlays instanceof Set && pruneSuspendedByOverlays(el) === 0 && _parentSuspendSavedState.has(el)) {
            restoreParentOverlayIfIdle(el);
        }
    }
    const heavyOverlays = _subModalStack.filter((el) => el?.isConnected && isHeavyWorkbenchOverlay(el));
    const topHeavy = heavyOverlays.at(-1) || null;
    for (const overlay of heavyOverlays) {
        setHeavyLayerHidden(overlay, overlay !== topHeavy || isOverlaySuspendedByChildren(overlay));
    }
    // Mobile WebViews: while a full-screen workbench submodal is open, keep the manager's
    // list body out of layout/paint (but preserve its DOM and scroll position for restore).
    const lowMem = typeof isLowMemMobile === 'function' ? isLowMemMobile() : false;
    const hideManagerBody = Boolean(topHeavy) && lowMem;
    document.querySelectorAll('.wbo-manager-modal .wbo-modal-body, .wbo-manager-modal .wbo-groups-list').forEach((body) => {
        setHeavyLayerHidden(body, hideManagerBody);
    });
}

let _finishInlinePrompt = null;
let _inlinePromptOverlay = null;
let _inlinePromptOwnerOverlay = null;

function closeInlinePrompt() {
    if (_finishInlinePrompt) {
        _finishInlinePrompt(null);
        return;
    }
    const promptOverlay = document.getElementById(PROMPT_OVERLAY_ID);
    if (promptOverlay) {
        const hostDialog = promptOverlay.closest?.('dialog') || null;
        try {
            cleanupOverlayWindowControls(promptOverlay);
        } finally {
            promptOverlay.remove();
            clearSubModalHostMarker(hostDialog);
        }
    }
    _inlinePromptOverlay = null;
    _inlinePromptOwnerOverlay = null;
}

function closeInlinePromptForOverlay(overlay) {
    if (!_inlinePromptOverlay) return;
    if (_inlinePromptOverlay === overlay || (_inlinePromptOwnerOverlay && isOverlayWithin(_inlinePromptOwnerOverlay, overlay))) {
        closeInlinePrompt();
    }
}

function collectSubModalDescendants(overlay, result = [], seen = new Set()) {
    if (!(overlay instanceof HTMLElement) || seen.has(overlay)) return result;
    seen.add(overlay);
    for (const child of _subModalChildren.get(overlay) || []) {
        collectSubModalDescendants(child, result, seen);
        result.push(child);
    }
    return result;
}

function closeSubModal(opts = null) {
    flushHostScrollGuard();
    const closeAll = opts === 'all' || Boolean(opts && opts.all === true);
    if (closeAll) {
        const candidates = new Set([..._subModalStack, ...document.querySelectorAll('.wbo-submodal-overlay')]);
        // WHY: Replacing tools or closing the manager must never destroy an unanswered draft decision.
        const protectedOverlays = opts.force ? [] : [...candidates].filter((el) => subModalCloseProtection.get(el)?.isProtected());
        const retained = new Set(protectedOverlays);
        for (const protectedOverlay of protectedOverlays) {
            let parent = _subModalParents.get(protectedOverlay);
            while (parent instanceof HTMLElement && !retained.has(parent)) {
                retained.add(parent);
                parent = _subModalParents.get(parent);
            }
        }
        const promptOwnerRetained = _inlinePromptOwnerOverlay
            && [...retained].some((ancestor) => isOverlayWithin(_inlinePromptOwnerOverlay, ancestor));
        if (!promptOwnerRetained) closeInlinePrompt();
        const removalOrder = [...candidates].sort((a, b) => (
            subModalDepth(b) - subModalDepth(a)
            || _subModalStack.indexOf(b) - _subModalStack.indexOf(a)
        ));
        const retainedPromptOverlay = promptOwnerRetained ? _inlinePromptOverlay : null;
        for (const overlay of removalOrder) {
            if (retained.has(overlay) || overlay === retainedPromptOverlay) continue;
            removeSubModalOverlay(overlay);
        }
        prunePreviewCacheAfterSubModal();
        if (opts.requestProtected) subModalCloseProtection.get(protectedOverlays.at(-1))?.requestClose();
        syncHeavyModalLayers();
        return;
    }

    const specific = opts?.overlay instanceof HTMLElement ? opts.overlay : null;
    if (!specific) {
        const protection = subModalCloseProtection.get(_subModalStack.at(-1));
        if (protection?.isProtected()) {
            protection.requestClose();
            return;
        }
    }
    if (specific) {
        const ownProtection = subModalCloseProtection.get(specific);
        if (ownProtection?.isProtected() && !opts?.force) {
            ownProtection.requestClose();
            return;
        }
        const descendants = collectSubModalDescendants(specific);
        if (!opts?.force) {
            const protectedChild = descendants.find((child) => subModalCloseProtection.get(child)?.isProtected());
            if (protectedChild) {
                subModalCloseProtection.get(protectedChild)?.requestClose();
                return;
            }
        }
        closeInlinePromptForOverlay(specific);
        for (const child of descendants) removeSubModalOverlay(child);
        removeSubModalOverlay(specific);
    } else if (_subModalStack.length > 0) {
        const top = _subModalStack.pop();
        if (top) {
            const descendants = collectSubModalDescendants(top);
            if (!opts?.force) {
                const protectedChild = descendants.find((child) => subModalCloseProtection.get(child)?.isProtected());
                if (protectedChild) {
                    subModalCloseProtection.get(protectedChild)?.requestClose();
                    _subModalStack.push(top);
                    return;
                }
            }
            closeInlinePromptForOverlay(top);
            for (const child of descendants) removeSubModalOverlay(child);
            removeSubModalOverlay(top);
        }
    } else {
        closeInlinePrompt();
        const el = document.getElementById(SUBMODAL_OVERLAY_ID);
        if (el) removeSubModalOverlay(el);
    }
    if (_subModalStack.length === 0) {
        prunePreviewCacheAfterSubModal();
    }
    syncHeavyModalLayers();
    document.getElementById('wbo-mgr-scan-btn')?.blur?.();
}

/**
 * Remove full-screen layers that can no longer be dismissed but still eat every tap on phones.
 *
 * WHY: an orphan popover backdrop or a zero-size dialog stays above the panel with transparent
 * background; taps then never reach 设置 / 全屏 / …菜单项 and the panel looks dead. Only layers
 * with no interactive child (or no visible box) are touched, so open dialogs are never closed.
 */
function sweepStaleTapLayers() {
    for (const overlay of [..._subModalStack].reverse()) {
        if (!overlay?.isConnected) closeSubModal({ overlay, force: true });
    }
    for (const backdrop of document.querySelectorAll('.wbo-vis-backdrop, .wbo-mp-backdrop, .weg-modal-backdrop')) {
        const popover = backdrop.querySelector('.wbo-modal, .wbo-mp-popover, .wbo-vis-popover, .wbo-book-more-popover, .weg-modal');
        if (isLivePopup(popover)) continue;
        try { backdrop.dispatchEvent(new Event('wbo:popover-close')); } catch { /* ignore */ }
        backdrop.remove();
    }
    for (const overlay of document.querySelectorAll('.wbo-submodal-overlay')) {
        if (isLivePopup(overlay.querySelector('.wbo-modal'))) continue;
        removeStaleSubModalOverlay(overlay);
    }
}

/**
 * Lightweight in-plugin text prompt submodal (safe replacement for `window.prompt()`
 * in iOS WKWebView / TauriTavern).
 * @param {{ title?: string, label?: string, initialValue?: string, placeholder?: string, confirmText?: string, cancelText?: string, mountRoot?: HTMLElement }} [opts]
 * @returns {Promise<string | null>}
 */
function openInlineTextPrompt({
    title = '输入内容',
    label = '',
    initialValue = '',
    placeholder = '请输入...',
    confirmText = '确定',
    cancelText = '取消',
    mountRoot,
} = {}) {
    closeInlinePrompt();
    return new Promise((resolve) => {
        let settled = false;
        const promptLifecycle = new AbortController();
        const finish = (val) => {
            if (settled) return;
            settled = true;
            _finishInlinePrompt = null;
            _inlinePromptOverlay = null;
            _inlinePromptOwnerOverlay = null;
            promptLifecycle.abort();
            document.removeEventListener('keydown', onEsc, true);
            const hostDialog = overlay.closest?.('dialog') || null;
            try {
                cleanupOverlayWindowControls(overlay);
            } finally {
                overlay.remove();
                clearSubModalHostMarker(hostDialog);
            }
            resolve(val);
        };

        const overlay = document.createElement('div');
        overlay.id = PROMPT_OVERLAY_ID;
        overlay.className = 'wbo-modal-overlay wbo-submodal-overlay wbo-prompt-overlay';
        applyTauriSurface(overlay, 'backdrop');

        const modal = document.createElement('div');
        modal.className = 'wbo-modal wbo-prompt-modal';
        applyThemeClass(modal);
        applyTauriSurface(modal, 'free-window');

        modal.innerHTML = `
            <div class="wbo-modal-header wbo-draggable-header">
                <div class="wbo-modal-header-top">
                    <span class="wbo-modal-title">${esc(title)}</span>
                    <button type="button" class="wbo-icon-btn wbo-modal-close" aria-label="关闭">
                        <svg class="wbo-close-svg" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5"/></svg>
                    </button>
                </div>
            </div>
            <div class="wbo-modal-body">
                <div class="wbo-field">
                    ${label ? `<label class="wbo-label">${esc(label)}</label>` : ''}
                    <div class="wbo-input-clear-row">
                        <input type="text" class="wbo-input" id="wbo-inline-prompt-input" value="${esc(initialValue)}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false">
                        <button type="button" class="wbo-btn wbo-input-clear-btn" id="wbo-inline-prompt-clear" title="清空输入框">清空</button>
                    </div>
                </div>
                <div class="wbo-modal-footer wbo-footer-pair">
                    <button type="button" class="wbo-btn wbo-btn-primary" id="wbo-inline-prompt-ok">${esc(confirmText)}</button>
                    <button type="button" class="wbo-btn" id="wbo-inline-prompt-cancel">${esc(cancelText)}</button>
                </div>
            </div>
        `;

        overlay.appendChild(modal);
        const resolvedMountRoot = resolveModalMountRoot(mountRoot);
        const currentParent = _subModalStack.at(-1);
        _inlinePromptOwnerOverlay = currentParent?.isConnected && currentParent.parentElement === resolvedMountRoot
            ? currentParent
            : null;
        _inlinePromptOverlay = overlay;
        resolvedMountRoot.appendChild(overlay);
        const hostDialog = overlay.closest?.('dialog') || null;
        if (hostDialog) markSubModalHostDialog(hostDialog);
        placeOverlayAboveOpenPanels(overlay);

        bindDrawerSafeBubbleGuard(overlay);
        bindDrawerSafeBubbleGuard(modal);
        const promptWinCleanup = attachModalWindowControls(modal, modal.querySelector('.wbo-modal-header'), { ensureVisibleOnMount: true });
        const cleanupPromptViewport = bindPromptViewportHeight(overlay);
        _modalWindowCleanupMap.set(modal, () => {
            cleanupPromptViewport?.();
            promptWinCleanup?.();
        });

        const input = modal.querySelector('#wbo-inline-prompt-input');
        const clearBtn = modal.querySelector('#wbo-inline-prompt-clear');
        const okBtn = modal.querySelector('#wbo-inline-prompt-ok');
        const cancelBtn = modal.querySelector('#wbo-inline-prompt-cancel');
        const closeBtn = modal.querySelector('.wbo-modal-close');

        const confirm = () => {
            const val = input instanceof HTMLInputElement ? input.value.trim() : '';
            if (!val) {
                showToast('warning', '请输入内容');
                if (input instanceof HTMLInputElement && isDesktopAutoFocusAllowed()) {
                    input.focus({ preventScroll: true });
                }
                return;
            }
            finish(val);
        };

        const onEsc = (ev) => {
            if (ev.key === 'Escape') {
                ev.preventDefault();
                ev.stopPropagation();
                finish(null);
            }
        };
        _finishInlinePrompt = finish;
        const promptHostDialog = resolvedMountRoot === document.body ? null : overlay.closest?.('dialog');
        promptHostDialog?.addEventListener('close', () => {
            if (overlay.isConnected) closeSubModal({ overlay, force: true });
            else finish(null);
        }, { once: true, signal: promptLifecycle.signal });
        document.addEventListener('keydown', onEsc, true);

        closeBtn?.addEventListener('click', () => finish(null));
        cancelBtn?.addEventListener('click', () => finish(null));
        okBtn?.addEventListener('click', confirm);
        clearBtn?.addEventListener('click', () => {
            if (input instanceof HTMLInputElement) {
                input.value = '';
                if (isDesktopAutoFocusAllowed()) input.focus({ preventScroll: true });
            }
        });
        if (input instanceof HTMLInputElement) {
            bindImeSafeEnter(input, confirm);
            if (isDesktopAutoFocusAllowed()) {
                input.focus({ preventScroll: true });
                input.select();
            }
        }
    });
}

/**
 * Shared themed asynchronous confirmation dialog (safe replacement for `window.confirm()`
 * in iOS WKWebView / TauriTavern, compatible with all 5 themes light/dark and ESC/backdrop dismiss).
 * @param {{ title?: string, message?: string, confirmText?: string, cancelText?: string, danger?: boolean, dismissValue?: any, mountRoot?: HTMLElement }} [opts]
 * @returns {Promise<boolean>}
 */
function openConfirmDialog({
    title = '请确认',
    message = '',
    confirmText = '确定',
    cancelText = '取消',
    danger = false,
    dismissValue = false,
    mountRoot,
} = {}) {
    if (typeof document === 'undefined') return Promise.resolve(dismissValue);
    return new Promise((resolve) => {
        let settled = false;
        let dlgOverlay = null;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', onEsc, true);
            if (dlgOverlay) closeSubModal({ overlay: dlgOverlay });
            resolve(val);
        };
        const onEsc = (ev) => {
            if (ev.key === 'Escape') {
                ev.preventDefault();
                ev.stopPropagation();
                finish(dismissValue);
            }
        };
        const dlg = createSubModal(title, `
            <div class="wbo-confirm-body">
                <p class="wbo-confirm-msg">${esc(message)}</p>
                <div class="wbo-modal-footer wbo-footer-pair">
                    <button type="button" class="wbo-btn ${danger ? 'wbo-btn-danger-ghost is-armed' : 'wbo-btn-primary'}"${danger ? ' data-wbo-danger-role="confirm-primary"' : ''} data-wbo-confirm-ok>${esc(confirmText)}</button>
                    <button type="button" class="wbo-btn" data-wbo-confirm-cancel>${esc(cancelText)}</button>
                </div>
            </div>
        `, {
            stack: true,
            prompt: true,
            small: true,
            autoHeight: true,
            windowClass: 'wbo-confirm-modal',
            mountRoot,
            onCleanup: () => {
                document.removeEventListener('keydown', onEsc, true);
                if (!settled) {
                    settled = true;
                    resolve(dismissValue);
                }
            },
        });
        dlgOverlay = dlg?.overlay || null;
        const dlgModal = dlg?.modal || null;
        if (!dlgModal) {
            settled = true;
            resolve(dismissValue);
            return;
        }
        document.addEventListener('keydown', onEsc, true);
        dlgOverlay?.addEventListener('click', (ev) => {
            if (ev.target === dlgOverlay) finish(dismissValue);
        });
        dlgModal.querySelector('[data-wbo-confirm-ok]')?.addEventListener('click', () => finish(true));
        dlgModal.querySelector('[data-wbo-confirm-cancel]')?.addEventListener('click', () => finish(false));
    });
}

const SELECTABLE_ROW_SELECTOR = '.wbo-scope-card, .wbo-ai-pick-row, .wbo-stitch-rename-mode, .wbo-batch-export-option, .wbo-del-group-books-opt';

/**
 * Sync `.is-selected` / `.is-disabled` classes onto selectable radio/checkbox rows
 * so CSS never relies on `:has(input:checked)` (iOS WebKit perf redline R21-8).
 */
function syncSelectableRowStates(root, selector = SELECTABLE_ROW_SELECTOR) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const rows = root.querySelectorAll(selector);
    for (const row of rows) {
        const input = row.querySelector('input[type="checkbox"], input[type="radio"]');
        if (!input) continue;
        row.classList.toggle('is-selected', Boolean(input.checked));
        row.classList.toggle('is-disabled', Boolean(input.disabled));
    }
}

/**
 * Keep `.wbo-footer-pair` single-action full-width state in sync without `:has()`.
 * Automatically invoked on mount and button visibility mutations for every `createSubModal` consumer
 * (including out-of-lock modals such as `panel-import-rules.js`, `panel-db-cleanup.js`, and `character-replace-dialog.js`).
 */
function syncFooterPairSingleAction(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const footers = [];
    if (typeof root.matches === 'function' && root.matches('.wbo-footer-pair')) {
        footers.push(root);
    }
    for (const el of root.querySelectorAll('.wbo-footer-pair')) {
        footers.push(el);
    }
    for (const footer of footers) {
        const children = Array.from(footer.children || []);
        const visibleButtons = children.filter((child) => {
            if (!child || !child.classList?.contains?.('wbo-btn')) return false;
            if (child.hidden) return false;
            if (typeof child.hasAttribute === 'function' && child.hasAttribute('hidden')) return false;
            if (child.style?.display === 'none') return false;
            return true;
        });
        footer.classList.toggle('is-single-action', visibleButtons.length === 1);
    }
}

function bindFooterPairSingleActionObserver(modal) {
    syncFooterPairSingleAction(modal);
    if (typeof MutationObserver !== 'function' || !modal) return null;
    const observer = createSharedThemeObserver(() => {
        syncFooterPairSingleAction(modal);
    });
    try {
        observer.observe(modal, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ['hidden', 'class', 'style'],
        });
    } catch {
        return null;
    }
    return () => {
        try { observer.disconnect(); } catch { /* ignore */ }
    };
}

/**
 * Create a sub-modal stacked above the Group Manager modal without closing `#WorldInfo`.
 */
function createSubModal(title, bodyHtml, { wide = false, pinnedLayout = false, stack = false, floating = false, prompt = false, initialBox = null, initialMobileBox = null, small = false, autoHeight = false, windowClass = '', overlayClass = '', minZIndex = 0, onCleanup = null, desktopWindowId = null, closeProtection = null, mountRoot, parentOverlay = null, suspendParentOverlay = null } = {}) {
    if (typeof document === 'undefined') return { overlay: null, modal: null };
    const resolvedMountRoot = resolveModalMountRoot(mountRoot);
    if (!resolvedMountRoot) return { overlay: null, modal: null };
    const stackParent = _subModalStack.at(-1);
    const resolvedParent = parentOverlay instanceof HTMLElement && parentOverlay.isConnected
        ? parentOverlay
        : (stack && stackParent?.isConnected && stackParent.parentElement === resolvedMountRoot ? stackParent : null);
    if (!stack && !resolvedParent) {
        closeSubModal({ all: true });
    }
    sweepStaleTapLayers();
    const stackIdx = _subModalStack.length;
    const overlay = document.createElement('div');
    overlay.id = stackIdx === 0 ? SUBMODAL_OVERLAY_ID : `${SUBMODAL_OVERLAY_ID}-${stackIdx}`;
    overlay.className = `wbo-modal-overlay wbo-submodal-overlay${floating ? ' wbo-floating-overlay' : ''}${prompt ? ' wbo-prompt-overlay' : ''}${overlayClass ? ` ${overlayClass}` : ''}`;
    const safeMinZ = Number(minZIndex);
    if (Number.isFinite(safeMinZ) && safeMinZ > 0) {
        overlay.dataset.wboMinZ = String(Math.round(safeMinZ));
    }
    applyTauriSurface(overlay, 'backdrop');

    const modal = document.createElement('div');
    modal.className = `wbo-modal${wide ? ' is-wide' : ''}${pinnedLayout ? ' is-pinned-layout' : ''}${autoHeight ? ' is-auto-height' : ''}${prompt ? ' wbo-prompt-modal' : ''}${windowClass ? ` ${windowClass}` : ''}`;
    applyThemeClass(modal);
    applyPanelFontToElement(modal);
    if (!prompt) applyTauriSurface(modal, 'fullscreen-window');
    const isDedupWin = String(windowClass || '').includes('wbo-dedup-modal');
    if ((wide || pinnedLayout || isDedupWin) && !autoHeight) {
        // Lock a steady window height so switching tabs/views NEVER jumps the modal vertically!
        const baseVh = Math.max(globalThis.innerHeight || 0, document.documentElement?.clientHeight || 0, 560);
        const stableH = (wide || isDedupWin)
            ? stableWindowHeight(baseVh, 0.82, 680)
            : stableWindowHeight(baseVh, 0.82, 680);
        modal.style.setProperty('--wbo-stable-h', `${stableH}px`);
    }

    const titleText = String(title || '');
    const titleIcon = /分组/.test(titleText) ? 'fa-layer-group'
        : /设置|选项/.test(titleText) ? 'fa-sliders'
            : /搜索|查找/.test(titleText) ? 'fa-magnifying-glass'
                : /删除|清理/.test(titleText) ? 'fa-trash-can'
                    : /角色|卡片/.test(titleText) ? 'fa-user'
                        : /导入|导出/.test(titleText) ? 'fa-arrow-right-arrow-left'
                            : 'fa-book-open';

    modal.innerHTML = `
        <div class="wbo-modal-header wbo-draggable-header">
            <div class="wbo-modal-header-top">
                <span class="wbo-modal-title"><i class="fa-solid ${titleIcon} wbo-modal-title-icon" aria-hidden="true"></i>${esc(title)}</span>
                <div class="wbo-modal-header-actions">
                    ${floating && !prompt ? `<button type="button" class="wbo-icon-btn wbo-modal-fullscreen-btn" data-wbo-fullscreen-btn="submodal:${esc(title || desktopWindowId || 'dialog')}" aria-label="还原窗口" title="还原窗口后可移动和调整大小">
                        <i class="fa-solid fa-compress" aria-hidden="true"></i>
                    </button>` : ''}
                    <button type="button" class="wbo-icon-btn wbo-modal-close" aria-label="关闭">
                        ${CLOSE_SVG}
                    </button>
                </div>
            </div>
        </div>
        <div class="wbo-modal-body${pinnedLayout ? ' wbo-pinned-body' : ''}">${bodyHtml}</div>
    `;

    overlay.appendChild(modal);
    let idSuffix = stackIdx;
    while (document.getElementById(overlay.id)) overlay.id = SUBMODAL_OVERLAY_ID + '-' + (++idSuffix);
    resolvedMountRoot.appendChild(overlay);
    const hostDialog = overlay.closest?.('dialog') || null;
    if (hostDialog) markSubModalHostDialog(hostDialog);
    placeOverlayAboveOpenPanels(overlay);
    _subModalStack.push(overlay);
    if (resolvedParent) linkSubModalParent(resolvedParent, overlay);
    const normalizedCloseProtection = normalizeCloseProtection(closeProtection);
    if (normalizedCloseProtection) subModalCloseProtection.set(overlay, normalizedCloseProtection);

    // Isolate events from SillyTavern and close ONLY via the `×` / action buttons (never backdrop click!)
    if (!floating) {
        bindDrawerSafeBubbleGuard(overlay);
    }
    bindDrawerSafeBubbleGuard(modal);
    // Click anywhere on a floating modal raises it above sibling open plugin windows
    if (floating) {
        modal.addEventListener('pointerdown', () => bringOverlayToFront(overlay), true);
    }
    const suspendTarget = resolveOverlayRef(suspendParentOverlay);
    if (suspendTarget) {
        suspendParentOverlayForChild(suspendTarget, overlay);
    }
    const cleanupPromptViewport = prompt || modal.classList.contains('wbo-fullscreen-editor-modal') ? bindPromptViewportHeight(overlay) : null;
    const subWinCleanup = attachModalWindowControls(modal, modal.querySelector('.wbo-modal-header'), { initialBox, initialMobileBox, desktopWindowId, ensureVisibleOnMount: true });
    const cleanupSegmentedTracks = bindSegmentedTracks(modal);
    const cleanupFooterPairObserver = bindFooterPairSingleActionObserver(modal);
    syncHeavyModalLayers();
    const modalLifecycle = new AbortController();
    const promptHostDialog = resolvedMountRoot === document.body ? null : hostDialog;
    promptHostDialog?.addEventListener('close', () => closeSubModal({ overlay, force: true }), { once: true, signal: modalLifecycle.signal });
    let cleaned = false;
    const fullCleanup = () => {
        if (cleaned) return;
        cleaned = true;
        modalLifecycle.abort();
        cleanupPromptViewport?.();
        try { cleanupFooterPairObserver?.(); } catch { /* ignore */ }
        try { cleanupSegmentedTracks?.destroy?.(); } catch { /* ignore */ }
        try { subWinCleanup?.(); } catch { /* ignore */ }
        releaseParentOverlaySuspension(overlay);
        if (typeof onCleanup === 'function') {
            try { onCleanup(); } catch { /* ignore */ }
        }
    };
    _modalWindowCleanupMap.set(modal, fullCleanup);
    modal.querySelector('.wbo-modal-close')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (normalizedCloseProtection?.isProtected?.()) normalizedCloseProtection.requestClose();
        else closeSubModal({ overlay });
    });

    syncSelectableRowStates(modal);
    modal.addEventListener('change', (ev) => {
        const target = ev.target;
        if (!target || (target.type !== 'checkbox' && target.type !== 'radio')) return;
        const row = typeof target.closest === 'function' ? target.closest(SELECTABLE_ROW_SELECTOR) : null;
        if (!row) return;
        if (target.type === 'radio') {
            syncSelectableRowStates(modal);
        } else {
            row.classList.toggle('is-selected', Boolean(target.checked));
            row.classList.toggle('is-disabled', Boolean(target.disabled));
        }
    }, { signal: modalLifecycle.signal });

    return { overlay, modal };
}

/**
 * Exclusion chips read "checked = shown, struck through = excluded"; settings still store hidden ids.
 * @param {{ name: string, color?: string }} sec
 * @param {boolean} hidden
 */
function excludeChipInnerHtml(sec, hidden) {
    return `<span class="wbo-exclude-chip-name">${esc(sec.name)}</span>`;
}

/**
 * @param {HTMLElement} btn
 * @param {{ name: string, color?: string }} sec
 * @param {boolean} hidden
 */
/** Class and ARIA attributes for an exclusion chip button, matching {@link syncExcludeChip}. */
function excludeChipAttrs(sec, hidden) {
    const label = `${sec.name}：${hidden ? '已排除，点击恢复显示' : '显示中，点击排除'}`;
    return `class="wbo-local-cat-btn wbo-exclude-chip ${hidden ? 'is-excluded' : 'is-selected'}" aria-pressed="${hidden ? 'false' : 'true'}" aria-label="${esc(label)}"`;
}

function excludeCountText(hiddenCount, total) {
    return `显示 ${total - hiddenCount} 组 · 排除 ${hiddenCount} 组`;
}

function syncExcludeChip(btn, sec, hidden) {
    btn.classList.toggle('is-selected', !hidden);
    btn.classList.toggle('is-excluded', hidden);
    btn.setAttribute('aria-pressed', hidden ? 'false' : 'true');
    btn.setAttribute('aria-label', `${sec.name}：${hidden ? '已排除，点击恢复显示' : '显示中，点击排除'}`);
    btn.innerHTML = excludeChipInnerHtml(sec, hidden);
}

const UNDO_BANNER_ID = 'wbo-undo-banner';
/**
 * Normalize/create a unified `closeProtection` descriptor (R21-31/36) so submodals
 * reuse the single `subModalCloseProtection` channel instead of parallel `onBeforeClose` hooks.
 * @param {null | undefined | { isProtected?: () => boolean, isDirty?: () => boolean, requestClose?: () => void, onBeforeClose?: () => void }} config
 */
function normalizeCloseProtection(config) {
    if (!config || typeof config !== 'object') return null;
    const isProtected = typeof config.isProtected === 'function'
        ? config.isProtected
        : (typeof config.isDirty === 'function' ? () => Boolean(config.isDirty()) : () => true);
    const requestClose = typeof config.requestClose === 'function'
        ? config.requestClose
        : (typeof config.onBeforeClose === 'function' ? config.onBeforeClose : null);
    if (!requestClose) return null;
    return { isProtected, requestClose };
}

let _activeUndoBanner = null;
let _undoBannerTimer = null;

// Only live notices subscribe to the visual viewport; delegate to shared on-demand clearance helper (R24-2).
function bindNoticeViewport(notice) {
    return bindNoticeBottomClearance(notice);
}
let _undoNoticeViewportCleanup = null;
let _chronoNoticeViewportCleanup = null;

/**
 * Dismiss the active undo banner. When `targetBanner` is passed, a stale banner's
 * timer or dismiss callback never clears a newer banner or its timer (R21-31/36).
 */
function dismissUndoBanner(targetBanner = null, replacing = false) {
    if (targetBanner && _activeUndoBanner !== targetBanner) {
        targetBanner.remove?.();
        return;
    }
    if (_undoBannerTimer) {
        clearTimeout(_undoBannerTimer);
        _undoBannerTimer = null;
    }
    _undoNoticeViewportCleanup?.();
    _undoNoticeViewportCleanup = null;
    const prev = _activeUndoBanner;
    _activeUndoBanner = null;
    prev?.remove?.();
    if (typeof document !== 'undefined') {
        document.getElementById(UNDO_BANNER_ID)?.remove();
    }
    if (!replacing) setUndoBannerActive(false);
}

/**
 * Show the single global floating undo banner with a one-click undo action (R21-31/36).
 * @param {{ message: string, undoLabel?: string, durationMs?: number, onUndo?: () => (void|Promise<void>) }} opts
 */
function showUndoBanner({ message, undoLabel = '撤销', durationMs = 5000, onUndo = null } = {}) {
    if (typeof document === 'undefined' || !message) return null;
    dismissUndoBanner(null, true);
    const banner = document.createElement('div');
    banner.id = UNDO_BANNER_ID;
    banner.className = 'wbo-undo-banner wbo-theme-scope';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    applyThemeClass(banner);

    const dismissSelf = () => dismissUndoBanner(banner);
    banner.dismiss = dismissSelf;

    const msgEl = document.createElement('span');
    msgEl.className = 'wbo-undo-banner-msg';
    msgEl.textContent = String(message);
    banner.appendChild(msgEl);

    if (typeof onUndo === 'function') {
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'wbo-undo-banner-btn';
        undoBtn.textContent = String(undoLabel || '撤销');
        let running = false;
        undoBtn.addEventListener('click', async () => {
            if (running) return;
            running = true;
            undoBtn.disabled = true;
            dismissSelf();
            try {
                await onUndo();
            } catch (err) {
                console.error('[WBO] Undo action failed:', err);
            }
        });
        banner.appendChild(undoBtn);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'wbo-undo-banner-close';
    closeBtn.setAttribute('aria-label', '关闭提示');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', dismissSelf);
    banner.appendChild(closeBtn);

    const mountHost = topVisibleOpenDialog() || document.body;
    mountHost.appendChild(banner);
    _undoNoticeViewportCleanup = bindNoticeViewport(banner);
    _activeUndoBanner = banner;
    setUndoBannerActive(true);
    if (durationMs > 0) {
        const timer = setTimeout(() => {
            if (_activeUndoBanner === banner) {
                dismissUndoBanner(banner);
            }
        }, durationMs);
        timer?.unref?.();
        _undoBannerTimer = timer;
    }
    return banner;
}

registerUndoBannerHandler((opts) => {
    const banner = showUndoBanner(opts);
    return () => dismissUndoBanner(banner);
});

let _activeChronoToast = null;
let _chronoToastTimer = null;

function dismissPanelChronoToast(target = null) {
    if (target && _activeChronoToast !== target) {
        target.remove?.();
        return;
    }
    if (_chronoToastTimer) {
        clearTimeout(_chronoToastTimer);
        _chronoToastTimer = null;
    }
    _chronoNoticeViewportCleanup?.();
    _chronoNoticeViewportCleanup = null;
    const prev = _activeChronoToast;
    _activeChronoToast = null;
    prev?.remove?.();
    if (typeof document !== 'undefined') {
        document.getElementById(CHRONO_TOAST_ID)?.remove();
    }
}

registerChronoToastHandler(({ message, type = 'info', durationMs = 2600, host = null } = {}) => {
    if (typeof document === 'undefined' || !message) return null;
    dismissPanelChronoToast();
    const toast = createChronoToastElement(document, { type, message });
    applyThemeClass(toast);

    // A queued notice can outlive its original dialog; resolve the visible layer again.
    const mountHost = topVisibleOpenDialog() || (host === document.body ? host : document.body);
    mountHost.appendChild(toast);
    _chronoNoticeViewportCleanup = bindNoticeViewport(toast);
    _activeChronoToast = toast;

    const dismissSelf = () => dismissPanelChronoToast(toast);
    if (durationMs > 0) {
        const timer = setTimeout(() => {
            if (_activeChronoToast === toast) dismissPanelChronoToast(toast);
        }, durationMs);
        timer?.unref?.();
        _chronoToastTimer = timer;
    }
    return dismissSelf;
});

export {
    bindPromptViewportHeight,
    markSubModalHostDialog,
    clearSubModalHostMarker,
    resolveModalMountRoot,
    stableWindowHeight,
    excludeChipAttrs,
    excludeChipInnerHtml,
    excludeCountText,
    syncExcludeChip,
    _callbacks,
    _modalWindowCleanupMap,
    _previewCache,
    applyThemeClass,
    applyPanelFontToElement,
    attachModalWindowControls,
    bindDrawerSafeBubbleGuard,
    bindImeSafeEnter,
    bindPanelCallbacks,
    bringOverlayToFront,
    sweepStaleTapLayers,
    CHAR_TOGGLE_BTN_ID,
    cleanupOverlayWindowControls,
    CLOSE_SVG,
    SELECTABLE_ROW_SELECTOR,
    closeGroupVisibilityPopover,
    closeSubModal,
    createSubModal,
    syncFooterPairSingleAction,
    syncSelectableRowStates,
    detectHostThemeClass,
    disposePopoverGlobalListeners,
    esc,
    getPanelTheme,
    GROUP_MGR_OVERLAY_ID,
    HISTORY_SVG,
    isDesktopAutoFocusAllowed,
    MANAGER_OVERLAY_ID,
    openConfirmDialog,
    openInlineTextPrompt,
    PROMPT_OVERLAY_ID,
    readHostThemeVar,
    normalizeCloseProtection,
    dismissUndoBanner,
    registerOpenPopover,
    showUndoBanner,
    syncAllOpenModalsTheme,
    syncOpenPanelUiStyle,
    THEME_PALETTES,
    UNDO_SVG,
    wakeHostChatAfterLastOverlayClose,
    WAND_ENTRY_ID,
    WI_QUICK_ACTIONS_ID,
};
