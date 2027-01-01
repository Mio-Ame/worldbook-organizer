import { registerBorrowedNode } from './enhanced-observer-utils.js';
/** Host palette, typography, material sampling and enhanced script colors. */
import { _observersActive, _latestSettings, _containerObserverMap, updateDropdownInstance } from './runtime-state.js';
import {
    ensureDropdownSurface,
    readDropdownBackground,
    dropdownMaterialCacheKey,
    getCachedDropdownMaterial,
} from './bar-mount.js';
import { getPowerUserSettings } from '../host.js';
import { detectHostThemeClass } from '../panel-window.js';
import { themeIdentity } from './dropdown-bar.js';

/** @type {WeakMap<HTMLSelectElement, { vw: number, multiple: boolean, metrics: Record<string, string> }>} */
const _nativeAppearanceCache = new WeakMap();

function parseEnhancedColor(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw || raw === 'transparent') return [0, 0, 0, 0];
    const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (hex) {
        const digits = hex[1].length <= 4 ? [...hex[1]].map((char) => char + char) : hex[1].match(/../g);
        return [parseInt(digits[0], 16), parseInt(digits[1], 16), parseInt(digits[2], 16),
            digits[3] ? parseInt(digits[3], 16) / 255 : 1];
    }
    const srgb = raw.match(/^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/);
    if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255,
        srgb[4] === undefined ? 1 : Number(srgb[4])];
    if (!/^rgba?\(/.test(raw)) return null;
    const parts = raw.match(/[\d.]+/g)?.map(Number) || [];
    if (parts.length < 3) return null;
    return [parts[0], parts[1], parts[2], parts.length >= 4 ? parts[3] : 1];
}

function enhancedColorLuminance(color) {
    return color.slice(0, 3).map((value) => {
        const channel = Math.max(0, Math.min(255, value)) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
}

function enhancedContrastRatio(first, second) {
    const a = enhancedColorLuminance(first);
    const b = enhancedColorLuminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function enhancedColorCss(color) {
    const alpha = Math.max(0, Math.min(1, Number.isFinite(color[3]) ? color[3] : 1));
    const channels = color.slice(0, 3).map((value) => Math.round(value)).join(', ');
    return alpha < 0.999 ? `rgba(${channels}, ${Number(alpha.toFixed(3))})` : `rgb(${channels})`;
}

function syncEnhancedHostTheme(element, eligible = true) {
    if (!element) return;
    registerBorrowedNode(element);
    const enabled = eligible && _latestSettings?.overrideEnhancedDropdownStyle === true;
    if (enabled) {
        if (!element.hasAttribute('data-wbo-enhanced-host-theme')) element.setAttribute('data-wbo-enhanced-host-theme', '');
    } else element.removeAttribute('data-wbo-enhanced-host-theme');
    if (enabled) {
        const foreground = parseEnhancedColor(getComputedStyle(document.getElementById('WorldInfo') || document.body).color);
        const light = foreground && 0.299 * foreground[0] + 0.587 * foreground[1] + 0.114 * foreground[2] < 140;
        const tone = light ? 'light' : 'dark';
        if (element.dataset.wboEnhancedHostTone !== tone) element.dataset.wboEnhancedHostTone = tone;
        const base = tone === 'light' ? [250, 250, 250, 1] : [32, 35, 40, 1];
        const safeFallback = tone === 'light' ? '#1f2329' : '#e2e8f0';
        let chosen = safeFallback;
        if (foreground) {
            const effective = foreground[3] < 1
                ? foreground.slice(0, 3).map((value, index) => value * foreground[3] + base[index] * (1 - foreground[3])).concat(1)
                : foreground;
            if (enhancedContrastRatio(effective, base) >= 4.5) chosen = enhancedColorCss(effective);
        }
        if (element.style.getPropertyValue('--wbo-enhanced-fg') !== chosen) {
            element.style.setProperty('--wbo-enhanced-fg', chosen);
        }
    } else {
        element.removeAttribute('data-wbo-enhanced-host-tone');
        if (element.style.getPropertyValue('--wbo-enhanced-fg')) element.style.removeProperty('--wbo-enhanced-fg');
    }
    if (eligible && !enabled) syncEnhancedScriptTheme(element);
}

const SCRIPT_THEME_PROPERTIES = ['bg', 'fg', 'heading', 'heading-size', 'active-bg', 'active-fg'];

function syncEnhancedScriptTheme(container) {
    if (!container.hasAttribute('data-wbo-enhanced-style')) return;
    const surface = container.querySelector('.gr-options') || container;
    // Sample one inert row, not every worldbook; never use the host theme as this surface's palette.
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.setProperty('display', 'none', 'important');
    surface.appendChild(probe);
    try {
        let background = getComputedStyle(surface).backgroundColor;
        for (let node = surface.parentElement; background === 'rgba(0, 0, 0, 0)' && node; node = node === container ? null : node.parentElement) {
            background = getComputedStyle(node).backgroundColor;
        }
        const colors = { bg: background };
        probe.className = 'gr-option';
        colors.fg = getComputedStyle(probe).color;
        probe.className = 'gr-option selected';
        const selected = getComputedStyle(probe);
        colors['active-bg'] = selected.backgroundColor;
        colors['active-fg'] = selected.color;
        probe.className = 'gr-group-label';
        const heading = getComputedStyle(probe);
        colors.heading = heading.color;
        colors['heading-size'] = heading.fontSize;
        for (const [key, value] of Object.entries(colors)) {
            const name = `--wbo-script-${key}`;
            if (container.style.getPropertyValue(name) !== value) container.style.setProperty(name, value);
        }
    } finally {
        probe.remove();
        _containerObserverMap.get(container)?.takeRecords();
    }
}

function hasPaintedDropdownBox(element) {
    if (!(element instanceof HTMLElement) || !element.isConnected || element.hidden) return false;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0
        && rect.left < (globalThis.innerWidth || Infinity) && rect.top < (globalThis.innerHeight || Infinity);
}

/**
 * Mirror the exact live visual geometry & theme tokens of a native `<select>` onto our
 * custom trigger button so swapping `<select>` <-> trigger never turns thicker or squarer!
 * @param {HTMLSelectElement} selectEl
 * @param {HTMLElement} triggerEl
 */
const _controlFontCache = new WeakMap();
let _controlFontCacheEpoch = 0;

function clearControlFontCache() {
    _controlFontCacheEpoch += 1;
}

function readControlFontCacheKey(selectEl) {
    const doc = globalThis.document;
    const docEl = doc?.documentElement;
    const body = doc?.body;
    const parent = selectEl?.parentElement;
    const themeRaw = getPowerUserSettings()?.theme;
    const themeName = typeof themeRaw === 'string' ? themeRaw : String(themeRaw?.name || '');
    return [
        _controlFontCacheEpoch, globalThis.innerWidth, globalThis.innerHeight,
        themeName,
        docEl?.className || '',
        docEl?.getAttribute?.('data-theme') || docEl?.dataset?.theme || '',
        docEl?.style?.fontFamily || '',
        body?.className || '',
        body?.getAttribute?.('data-theme') || body?.dataset?.theme || '',
        body?.style?.fontFamily || '',
        selectEl?.className || '',
        selectEl?.multiple ? '1' : '0',
        selectEl?.style?.fontFamily || '',
        parent?.className || '',
        parent?.style?.fontFamily || '',
        doc?.styleSheets?.length || 0,
    ].join('|');
}

function readWorldbookControlFont(selectEl) {
    if (!selectEl) return '';
    const cacheKey = readControlFontCacheKey(selectEl);
    const cached = _controlFontCache.get(selectEl);
    if (cached && cached.key === cacheKey) return cached.font;
    const nativeFont = getComputedStyle(selectEl).fontFamily;
    const parent = selectEl.parentElement;
    if (!parent) {
        _controlFontCache.set(selectEl, { key: cacheKey, font: nativeFont });
        return nativeFont;
    }
    const themeFont = getComputedStyle(parent).fontFamily;
    if (!nativeFont || !themeFont || nativeFont === themeFont) {
        const font = nativeFont || themeFont;
        _controlFontCache.set(selectEl, { key: cacheKey, font });
        return font;
    }

    // A generic host control rule can keep a stock font even when drawer text has a theme font.
    // Keep a select-specific theme override when it differs from a generic select in the same scope.
    const neutral = document.createElement('select');
    neutral.multiple = selectEl.multiple;
    neutral.setAttribute('aria-hidden', 'true');
    neutral.style.setProperty('display', 'none', 'important');
    parent.append(neutral);
    let font = nativeFont;
    try {
        if (getComputedStyle(neutral).fontFamily !== nativeFont) font = nativeFont;
        // An unstyled document may use the browser's default serif. Keep the host
        // control font in that case so plain themes retain their existing row metrics.
        else if (themeFont !== getComputedStyle(document.documentElement).fontFamily) font = themeFont;
        else {
            neutral.style.setProperty('font-family', 'initial', 'important');
            font = getComputedStyle(neutral).fontFamily === themeFont ? nativeFont : themeFont;
        }
    } finally { neutral.remove(); }
    _controlFontCache.set(selectEl, { key: cacheKey, font });
    return font;
}

function syncWorldbookPickerFont(root, selectEl) {
    const font = getOutsideDropdownPalette() === 'host' && readWorldbookControlFont(selectEl);
    syncPickerFontFollow(root, Boolean(font));
    const current = root.style.getPropertyValue('--wbo-picker-font') || '';
    if (font) {
        if (current !== font) root.style.setProperty('--wbo-picker-font', font);
    } else if (current) {
        root.style.removeProperty('--wbo-picker-font');
    }
    return font;
}

function syncPickerFontFollow(root, followsHost = getOutsideDropdownPalette() === 'host') {
    const attribute = 'data-wbo-picker-font-follow';
    if (root.hasAttribute(attribute) === followsHost) return;
    if (followsHost) root.setAttribute(attribute, '');
    else root.removeAttribute(attribute);
}

function mountDesktopBindingTheme(root, list, selectEl, role) {
    const context = selectEl.closest('dialog, [role="dialog"]') || selectEl.closest('.character_world');
    root.dataset.wboInstanceRole = role;
    const dispose = ensureDropdownSurface(root, list, () => {
        syncWorldbookPickerFont(root, selectEl);
        updateDropdownInstance(role, { background: readDropdownBackground(root, list, getPowerUserSettings()?.theme) });
    }, {
        reference: getOutsideDropdownPalette() === 'host'
            ? () => createHostWorldbookSurfaceReference(context, { excludeRoot: root, targetKind: 'binding' }) : null,
        fontSource: selectEl,
        inkContrastFloor: 4.5,
    });
    return () => {
        dispose();
        delete root.dataset.wboInstanceRole;
    };
}

const mirroredProperties = new WeakMap();

export function clearMirroredAppearance(selectEl, triggerEl) {
    _nativeAppearanceCache.delete(selectEl);
    for (const key of mirroredProperties.get(triggerEl) || []) triggerEl.style.removeProperty(key);
    mirroredProperties.delete(triggerEl);
}

function applyMirroredAppearance(triggerEl, entries) {
    if (!triggerEl?.style) return;
    triggerEl.style.removeProperty?.('border');
    mirroredProperties.set(triggerEl, entries.map(([key]) => key));
    for (const [property, value, priority] of entries) {
        const text = value == null ? '' : String(value);
        if (!text) {
            triggerEl.style.removeProperty?.(property);
            continue;
        }
        if (priority === 'important') triggerEl.style.setProperty(property, text, 'important');
        else triggerEl.style.setProperty(property, text, '');
    }
}

function sanitizeMirroredSelectBackground(selectEl, cs) {
    const raw = String(cs?.backgroundImage || '').trim();
    if (!raw || raw === 'none') return 'none';
    const inEntryGroups = selectEl?.id === 'weg-book-select' || Boolean(selectEl?.closest?.('.weg-modal-backdrop'));
    const layers = [];
    const repeats = (cs.backgroundRepeat || '').split(/,\s*/);
    const positions = (cs.backgroundPosition || '').split(/,\s*/);
    const sizes = (cs.backgroundSize || '').split(/,\s*/);
    let layer = 0;
    const keep = part => {
        const repeat = repeats[layer % repeats.length];
        const position = positions[layer % positions.length];
        const size = sizes[layer++ % sizes.length];
        if (!part || (/^url\(/i.test(part) && (inEntryGroups || /data:image\/svg\+xml/i.test(part)))) return;
        // WHY: Native arrows may be two small gradient layers over a full-size texture.
        const atEnd = /^(?:right|100%|calc\(100%\s*-)/i.test(position.trim());
        const arrow = /^(?:url|linear-gradient|conic-gradient)\(/i.test(part) && /no-repeat/.test(repeat)
            && atEnd && !/^(?:cover|100% 100%)/.test(size);
        if (!arrow) layers.push(part);
    };
    let buf = '';
    let depth = 0;
    let quote = '';
    for (let i = 0; i < raw.length; i += 1) {
        const ch = raw[i];
        if (quote) {
            buf += ch;
            if (ch === '\\' && i + 1 < raw.length) {
                buf += raw[i + 1];
                i += 1;
            } else if (ch === quote) {
                quote = '';
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            buf += ch;
        } else if (ch === '(') {
            depth += 1;
            buf += ch;
        } else if (ch === ')') {
            depth = Math.max(0, depth - 1);
            buf += ch;
        } else if (ch === ',' && depth === 0) {
            const part = buf.trim();
            keep(part);
            buf = '';
        } else {
            buf += ch;
        }
    }
    keep(buf.trim());
    return layers.length > 0 ? layers.join(', ') : 'none';
}

function mirrorNativeSelectAppearance(selectEl, triggerEl) {
    if (!selectEl || !triggerEl) return;
    // WHY: an inline important mirror would obscure the host's own selection beneath the tap target.
    if (triggerEl.classList?.contains('wbo-mobile-trigger-overlay')) return clearMirroredAppearance(selectEl, triggerEl);
    const vw = globalThis.innerWidth || 0;
    const wasHidden = selectEl.classList.contains('wbo-mobile-select-hidden');
    if (wasHidden) selectEl.classList.remove('wbo-mobile-select-hidden');
    try {
        // Use the sibling single-row control for multiple selects.
        const styleSource = (selectEl.multiple && selectEl.closest('.character_world')?.querySelector('.character_world_info_selector'))
            || selectEl;
        const srcWasHidden = styleSource !== selectEl && styleSource.classList.contains('wbo-mobile-select-hidden');
        if (srcWasHidden) styleSource.classList.remove('wbo-mobile-select-hidden');
        try {
            const cs = globalThis.getComputedStyle(styleSource);
            const selfCs = styleSource === selectEl ? cs : globalThis.getComputedStyle(selectEl);
            const fontFamily = getOutsideDropdownPalette() === 'host' ? readWorldbookControlFont(styleSource) : cs.fontFamily;
            const webkitBackdrop = cs.webkitBackdropFilter
                || cs.getPropertyValue?.('-webkit-backdrop-filter')
                || cs.backdropFilter
                || 'none';
            const backdrop = cs.backdropFilter && cs.backdropFilter !== 'none'
                ? cs.backdropFilter
                : (webkitBackdrop || 'none');
            const safeBackgroundImage = sanitizeMirroredSelectBackground(selectEl, cs);
            // T3: the cache must follow the active theme, not only viewport width. A closed trigger
            // kept the previous theme's paint because the cached metrics were reused verbatim.
            const signature = [
                globalThis.innerHeight, globalThis.visualViewport?.width, globalThis.visualViewport?.height,
                cs.height, cs.minHeight, cs.maxHeight, cs.paddingLeft, cs.lineHeight,
                selfCs.marginTop, selfCs.marginRight, selfCs.marginBottom, selfCs.marginLeft,
                cs.backgroundColor, safeBackgroundImage, cs.backgroundSize, cs.backgroundRepeat,
                cs.backgroundPosition, cs.backgroundAttachment,
                cs.borderTopColor, cs.borderTopWidth, cs.borderTopStyle,
                cs.borderRightColor, cs.borderRightWidth, cs.borderRightStyle,
                cs.borderBottomColor, cs.borderBottomWidth, cs.borderBottomStyle,
                cs.borderLeftColor, cs.borderLeftWidth, cs.borderLeftStyle,
                cs.borderRadius, cs.boxShadow, cs.color, cs.fontSize, fontFamily, cs.fontWeight,
                backdrop, webkitBackdrop,
            ].join('|');
            const cached = _nativeAppearanceCache.get(selectEl);
            if (cached && cached.vw === vw && cached.multiple === Boolean(selectEl.multiple) && cached.signature === signature) {
                applyMirroredAppearance(triggerEl, cached.entries);
                return;
            }
            const rect = styleSource.getBoundingClientRect();
            const rawH = rect.height > 14 ? Math.round(rect.height) : parseFloat(cs.height);
            const finalH = Number.isFinite(rawH) && rawH > 14
                ? Math.min(selectEl.multiple ? 38 : 48, Math.max(selectEl.multiple ? 28 : 22, Math.round(rawH)))
                : 32;
            const padLeft = parseFloat(cs.paddingLeft) || 10;
            const borderOf = (side) => `${cs[`border${side}Width`] || '0px'} ${cs[`border${side}Style`] || 'none'} ${cs[`border${side}Color`] || 'transparent'}`;
            const entries = [
                ['height', `${finalH}px`, 'important'],
                ['min-height', `${finalH}px`, 'important'],
                ['max-height', `${finalH}px`, 'important'],
                ['line-height', '1.35', 'important'],
                ['border-top', borderOf('Top'), 'important'],
                ['border-right', borderOf('Right'), 'important'],
                ['border-bottom', borderOf('Bottom'), 'important'],
                ['border-left', borderOf('Left'), 'important'],
                ['border-radius', cs.borderRadius || '0', 'important'],
                ['background-color', cs.backgroundColor || 'transparent', 'important'],
                ['background-image', safeBackgroundImage, 'important'],
                ['background-size', cs.backgroundSize || 'auto', 'important'],
                ['background-repeat', cs.backgroundRepeat || 'repeat', 'important'],
                ['background-position', cs.backgroundPosition || '0% 0%', 'important'],
                ['background-attachment', cs.backgroundAttachment || 'scroll', 'important'],
                ['backdrop-filter', backdrop, 'important'],
                ['-webkit-backdrop-filter', webkitBackdrop, 'important'],
                ['appearance', 'none', 'important'],
                ['-webkit-appearance', 'none', 'important'],
                ['color', cs.color || 'inherit', 'important'],
                ['box-shadow', cs.boxShadow || 'none', 'important'],
                ['font-size', cs.fontSize || '', 'important'],
                ['font-family', fontFamily || '', 'important'],
                ['font-weight', cs.fontWeight || '', 'important'],
                ['padding', `0 ${Math.min(8, Math.max(6, Math.round(padLeft)))}px`, 'important'],
                ['margin-top', selfCs.marginTop || '0', 'important'],
                ['margin-right', selfCs.marginRight || '0', 'important'],
                ['margin-bottom', selfCs.marginBottom || '0', 'important'],
                ['margin-left', selfCs.marginLeft || '0', 'important'],
                ['align-self', selfCs.alignSelf && selfCs.alignSelf !== 'auto' ? selfCs.alignSelf : '', ''],
                ['vertical-align', selfCs.verticalAlign || '', ''],
            ];
            applyMirroredAppearance(triggerEl, entries);
            if (rect.height > 14) {
                _nativeAppearanceCache.set(selectEl, { vw, multiple: Boolean(selectEl.multiple), signature, entries });
            }
        } finally {
            if (srcWasHidden) styleSource.classList.add('wbo-mobile-select-hidden');
        }
    } catch {
        // Fallback to theme defaults
    } finally {
        if (wasHidden) selectEl.classList.add('wbo-mobile-select-hidden');
    }
}

/**
 * Resolve palette for in-host dropdown popovers outside the Group Manager modal:
 * defaults to `'host'` (follows active SillyTavern theme seamlessly) unless user explicitly opts out.
 */
function getOutsideDropdownPalette() {
    if (_latestSettings?.outsideDropdownFollowHostTheme !== false) {
        return 'host';
    }
    return _latestSettings?.themePalette || 'classic';
}

/**
 * Resolve light/dark class for in-host dropdown popovers (always matches host when following host theme).
 */
function detectMobilePickerThemeClass() {
    if (_latestSettings?.outsideDropdownFollowHostTheme === false) {
        const mode = _latestSettings?.themeMode || 'auto';
        if (mode === 'light') return 'wbo-theme-light';
        if (mode === 'dark') return 'wbo-theme-dark';
    }
    return detectHostThemeClass();
}

/** Resolve the host's worldbook dropdown material without depending on theme names or tokens. */
function createHostWorldbookSurfaceReference(contextRoot = null, { excludeRoot = null, forceRefresh = false, targetKind = '' } = {}) {
    const requestedContext = contextRoot?.isConnected ? contextRoot : null;
    const hostPanel = document.getElementById('WorldInfo');
    const contextSurface = (requestedContext
        ? (requestedContext.matches?.('.drawer-content') ? requestedContext : requestedContext.closest?.('.drawer-content') || requestedContext.querySelector?.('.drawer-content') || requestedContext)
        : hostPanel?.isConnected
            ? (hostPanel.matches?.('.drawer-content') ? hostPanel : hostPanel.querySelector?.('.drawer-content') || hostPanel)
            : null);
    const identifyContext = (node) => node instanceof HTMLDialogElement
        ? 'dialog#' + (node.id || '(anonymous)')
        : node?.id ? '#' + node.id : node?.tagName?.toLowerCase() || null;
    const context = requestedContext ? identifyContext(requestedContext)
        : hostPanel?.isConnected ? '#WorldInfo' : 'body';
    const cacheKey = dropdownMaterialCacheKey(themeIdentity(getPowerUserSettings()?.theme || null),
        `${context}|${targetKind}`);
    if (!forceRefresh) {
        const cachedSnapshot = getCachedDropdownMaterial(cacheKey);
        if (cachedSnapshot) {
            return { cachedSnapshot, cacheKey, kind: 'host-material-cache', context, contextSurface, dispose() {} };
        }
    }
    const selectors = [
        '.select2-dropdown[data-wbo-instance-role="primaryGlobal"]',
        '.select2-dropdown[data-wbo-instance-role="editor"]',
        '.select2-dropdown[data-wbo-instance-role="foreignGlobal"]',
    ];
    for (const selector of selectors) {
        const candidates = requestedContext
            ? [...(requestedContext.matches?.(selector) ? [requestedContext] : []), ...requestedContext.querySelectorAll(selector)]
            : [...document.querySelectorAll(selector)];
        const root = candidates.find((node) => node !== excludeRoot && node.isConnected && node.getClientRects().length);
        const list = root?.querySelector('.select2-results__options');
        if (root && list) return { root, list, kind: 'connected-worldbook-dropdown',
            context: identifyContext(requestedContext || root.closest?.('#WorldInfo, dialog, .drawer, [role="dialog"]') || hostPanel),
            contextSurface, cacheKey };
    }

    // The mobile picker replaces the native editor select, so there may be no live Select2
    // dropdown to sample. Build a hidden real-shaped Select2 surface so host selectors still
    // resolve against the current theme. It is short-lived and never receives plugin paint.
    const shell = document.createElement('span');
    shell.className = 'select2-container select2-container--default select2-container--open';
    shell.dataset.wboSurfaceProbe = 'true';
    shell.setAttribute('aria-hidden', 'true');
    shell.style.cssText = 'position:fixed!important;left:-10000px!important;top:-10000px!important;width:320px!important;height:160px!important;display:block!important;visibility:hidden!important;pointer-events:none!important;z-index:-1!important;contain:layout style paint!important;';
    shell.innerHTML = '<span class="select2-dropdown select2-dropdown--below"><span class="select2-results"><ul class="select2-results__options" role="listbox"><li class="select2-results__option select2-results__option--selectable" role="option" aria-selected="false"></li></ul></span></span>';
    const root = shell.querySelector('.select2-dropdown');
    const list = shell.querySelector('.select2-results__options');
    const row = shell.querySelector('.select2-results__option');
    root.style.cssText = 'display:block!important;width:320px!important;height:160px!important;';
    list.style.cssText = 'display:block!important;width:320px!important;min-height:120px!important;max-height:120px!important;';
    row.style.cssText = 'display:block!important;width:280px!important;min-height:28px!important;';
    const mount = contextSurface || requestedContext || (hostPanel?.isConnected ? hostPanel : document.body);
    mount.append(shell);
    return { root, list, kind: requestedContext ? 'entry-context-theme-probe' : hostPanel?.isConnected ? 'host-panel-theme-probe' : 'host-theme-probe',
        context, contextSurface, cacheKey, dispose: () => shell.remove() };
}

/** rAF coalescing for theme-driven dropdown surface refreshes (R11/T2; never per-mutation). */
let _surfaceRefreshFrame = null;

export function cancelPendingSurfaceRefresh() {
    if (_surfaceRefreshFrame === null) return;
    try {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_surfaceRefreshFrame);
    } catch { /* ignore */ }
    _surfaceRefreshFrame = null;
}

export function scheduleSurfaceRefresh() {
    if (_surfaceRefreshFrame === null) {
        _surfaceRefreshFrame = requestAnimationFrame(() => {
            _surfaceRefreshFrame = null;
            if (!_observersActive || document.hidden) return;
            document.querySelectorAll('.select2-dropdown[data-wbo-instance-role], [data-wbo-popover-role], [class*="-wi-global-selector-dropdown"], .gr-container-enhanced')
                .forEach((element) => element._wboRefreshSurface?.());
        });
    }
}

export {
    SCRIPT_THEME_PROPERTIES,
    clearControlFontCache,
    createHostWorldbookSurfaceReference,
    detectMobilePickerThemeClass,
    getOutsideDropdownPalette,
    hasPaintedDropdownBox,
    mirrorNativeSelectAppearance,
    mountDesktopBindingTheme,
    sanitizeMirroredSelectBackground,
    syncEnhancedHostTheme,
    syncPickerFontFollow,
    syncWorldbookPickerFont,
};
