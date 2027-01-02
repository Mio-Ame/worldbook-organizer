// Logical MutationObserver backed by the document's shared theme hub.
import { createSharedThemeObserver } from '../core/theme-observer.js';
const MutationObserver = createSharedThemeObserver;
// WHY: WKWebView restores its viewport during the first visible frame. A timer can
// fire before that frame, and pageshow can supersede an earlier visibilitychange.
export function bindForegroundResume(resume, suspend = () => {}) {
    let epoch = 0, frame = null, disposed = false, paused = Boolean(document.hidden);
    const request = globalThis.requestAnimationFrame?.bind(globalThis) || (fn => setTimeout(fn, 16));
    const cancel = globalThis.cancelAnimationFrame?.bind(globalThis) || clearTimeout;
    function invalidate() {
        ++epoch;
        if (frame !== null) cancel(frame);
        frame = null;
        paused = true;
    }
    function change(event) {
        if (disposed || (event?.type === 'pageshow' && !event.persisted)) return;
        invalidate();
        if (document.hidden || event?.type === 'pagehide') return suspend();
        const ticket = epoch;
        const current = () => !disposed && ticket === epoch && !document.hidden;
        frame = request(() => {
            if (!current()) return;
            frame = request(() => {
                if (!current()) return;
                frame = null;
                paused = false;
                resume();
            });
        });
    }
    document.addEventListener?.('visibilitychange', change);
    globalThis.addEventListener?.('pageshow', change);
    globalThis.addEventListener?.('pagehide', change);
    return {
        get paused() { return paused || document.hidden; },
        dispose() {
            disposed = true;
            invalidate();
            document.removeEventListener?.('visibilitychange', change);
            globalThis.removeEventListener?.('pageshow', change);
            globalThis.removeEventListener?.('pagehide', change);
        },
    };
}

/**
 * 243-nodedrop: the host may put the real dropdown inside `.select2-container` and expose the
 * container as `select2.$dropdown[0]`. Always resolve to the element that owns `.select2-results`.
 */

export function resolveDropdownNode(el) {
    if (!el) return null;
    if (el.classList?.contains('select2-dropdown')) return el;
    return el.querySelector?.('.select2-dropdown') || el;
}

export const BAR_HOST_SELECTOR = '.select2-results, .select2-results__options, #wbo-mp-list';

export function readDropdownToolbar(bar, { includeList = true } = {}) {
    if (!bar) return null;
    const rail = bar.querySelector('.wbo-dd-pill-scroll, .wbo-pills');
    const button = bar.querySelector('.wbo-pill-expand-btn');
    const arrow = button?.querySelector('i');
    const rect = (el) => {
        if (!el) return null;
        const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
        return { left, top, right, bottom, width, height };
    };
    const style = arrow && getComputedStyle(arrow);
    const rows = [];
    for (const pill of bar.querySelectorAll('.wbo-dd-pill, .wbo-pill')) {
        const box = rect(pill);
        if (!box.height) continue;
        let row = rows.find(row => Math.abs(row.top - box.top) <= 1);
        if (!row) rows.push(row = { top: box.top, bottom: box.bottom, count: 0, right: box.right });
        row.count++; row.bottom = Math.max(row.bottom, box.bottom); row.right = Math.max(row.right, box.right);
    }
    const root = bar.closest('.select2-dropdown, [class*="-wi-global-selector-dropdown"], #gr-global-dropdown-container, .gr-container-enhanced, .wbo-mp-popover');
    const search = root && [...root.querySelectorAll('input[type="search"], .select2-search__field, .gr-search-input, .wbo-search-input')].find(el => el.getClientRects().length);
    const searchWrapper = search?.closest('.gr-search-box, [class*="-wi-global-selector-search-box"], .select2-search--dropdown, .wbo-search-wrap, .wbo-mp-search-wrap') || search;
    const scroller = includeList ? root?.querySelector('.select2-results__options, .wbo-foreign-options, .gr-options, #wbo-mp-list') || root : null;
    const paint = el => {
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { rect: rect(el), background: cs.backgroundColor, image: cs.backgroundImage, position: cs.position, top: cs.top, zIndex: cs.zIndex,
            backdropFilter: backdropFilterOf(el), alpha: colorChannels(cs.backgroundColor)[3] };
    };
    const searchBox = rect(search), barBox = rect(bar);
    const all = bar.querySelector('.is-pinned-all, [data-mp-pill="__all__"]');
    const hit = el => {
        const r = rect(el);
        if (!r?.width || !r.height) return null;
        const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { self: target === el || el.contains(target), tag: target?.tagName || null, classes: String(target?.className || '').slice(0, 100) };
    };
    const overlap = (a, b) => !a || !b ? null : Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
        * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    const head = includeList && root && [...root.querySelectorAll('.wbo-dd-group-head')].find(el => el.getClientRects().length);
    const seamHits = [];
    if (root && searchBox?.height && barBox.height) {
        const top = includeList ? rect(root).top + root.clientTop : (rect(searchWrapper)?.top ?? barBox.top);
        for (const y of [top + 1, searchBox.bottom - 2, (searchBox.bottom + barBox.top) / 2, barBox.top + 1, barBox.bottom - 2, barBox.bottom - 1]) {
            for (const x of [barBox.left + 3, (barBox.left + barBox.right) / 2, barBox.right - 3]) {
                const hit = document.elementFromPoint(x, y);
                seamHits.push({ x, y, row: Boolean(hit?.closest('.gr-option, .wbo-foreign-option, li.select2-results__option, .wbo-mp-row')) });
            }
        }
    }
    return {
        expanded: button?.getAttribute('aria-expanded'), buttons: bar.querySelectorAll('.wbo-pill-expand-btn').length,
        scrollLeft: rail?.scrollLeft, scrollTop: rail?.scrollTop, scrollWidth: rail?.scrollWidth, clientWidth: rail?.clientWidth,
        overflowX: rail && getComputedStyle(rail).overflowX, clip: rect(rail), all: rect(all),
        bar: paint(bar), allPaint: paint(all), searchWrapper: paint(searchWrapper),
        parentChain: [bar, bar.parentElement, bar.parentElement?.parentElement].filter(Boolean).map(el => `${el.tagName}.${el.className}`),
        hits: { search: hit(search), button: hit(button), all: hit(all) },
        overlap: { searchAll: overlap(rect(searchWrapper), rect(all)), searchButton: overlap(rect(searchWrapper), rect(button)) },
        heading: head ? { gid: head.dataset.wboDdGroup, fontSize: getComputedStyle(head).fontSize, fontWeight: getComputedStyle(head).fontWeight,
            opacity: getComputedStyle(head).opacity, paint: readDropdownBackground(root, head), fallbackRule: ':where(.wbo-dd-group-head)' } : null,
        arrow: style ? { color: style.borderRightColor, opacity: style.opacity, visibility: style.visibility,
            borderWidth: style.borderRightWidth, rect: rect(arrow) } : null,
        rows: rows.map((row, i) => ({ ...row, gapAbove: i ? row.top - rows[i - 1].bottom : null })),
        buttonRect: rect(button),
        seam: { searchBottom: searchBox?.bottom ?? null, barTop: barBox.top,
            gap: searchBox?.height ? barBox.top - searchBox.bottom : null,
            search: paint(search), searchWrapper: paint(searchWrapper), barWrapper: includeList ? paint(bar.parentElement) : null,
            scroll: scroller ? { rect: rect(scroller), scrollTop: scroller.scrollTop, clientHeight: scroller.clientHeight, scrollHeight: scroller.scrollHeight } : null,
            rowHitCount: seamHits.filter(hit => hit.row).length, hits: seamHits },
    };
}

function readGeometry({ trigger, icon, search, dropdownSearch, replaceRow, page }) {
    const rect = trigger?.getBoundingClientRect();
    return {
        top: rect?.top ?? null,
        width: rect?.width ?? null,
        iconTop: icon?.getBoundingClientRect().top ?? null,
        searchWidth: search?.getBoundingClientRect().width ?? null,
        dropdownSearchWidth: dropdownSearch?.getBoundingClientRect().width ?? null,
        replaceTop: replaceRow?.getBoundingClientRect().top ?? null,
        scrollWidth: page?.scrollWidth ?? null,
        clientWidth: page?.clientWidth ?? null,
    };
}

/** Mount inside this dropdown's results. Compare with the host's current layout for diagnostics. */
export function mountBarIntoDropdown(dropdownEl, barEl, { results, optionsHost, ...anchors } = {}) {
    const dropdown = resolveDropdownNode(dropdownEl);
    const host = results || dropdown?.querySelector('.select2-results') || dropdown?.querySelector('.select2-results__options');
    const valid = dropdown && host && host !== dropdown && (!dropdown.contains || dropdown.contains(optionsHost || host))
        && (!host.matches || host.matches(BAR_HOST_SELECTOR));
    const failed = { ok: false, impossible: true, barAttachReverted: 0 };
    if (!valid || !barEl) {
        barEl?.remove();
        return failed;
    }
    anchors.page = dropdown.ownerDocument?.documentElement || anchors.trigger?.ownerDocument?.documentElement;
    const before = readGeometry(anchors);
    try {
        if (optionsHost) optionsHost.prepend(host);
        host.prepend(barEl);
    } catch {
        barEl.remove();
        if (optionsHost) host.remove();
        return failed;
    }
    const after = readGeometry(anchors);
    const hostGeometry = { before, after };
    const shifted = after.scrollWidth - after.clientWidth > Math.max(0, before.scrollWidth - before.clientWidth);
    if (shifted || barEl.parentElement !== host) {
        barEl.remove();
        if (optionsHost) host.remove();
        return { ...failed, barAttachReverted: Number(shifted), hostGeometry };
    }
    return { ok: true, impossible: false, placement: 'results-first', barAttachReverted: 0, hostGeometry };
}

export function colorChannels(value) {
    const color = value.match(/^(rgba?|color)\((?:srgb )?([\d.,%/ +\-]+)\)$/);
    if (color) {
        const scale = color[1] === 'color' ? 255 : 1;
        const values = color[2].trim().split(/[\s,/]+/);
        const channels = values.slice(0, 3).map((part) => part.endsWith('%') ? parseFloat(part) * 2.55 : Number(part) * scale);
        if (channels.length === 3) return [...channels, values[3]?.endsWith('%') ? parseFloat(values[3]) / 100 : Number(values[3] ?? 1)];
    }
    const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)?.[1];
    if (hex) {
        const bytes = hex.length <= 4 ? [...hex].map((char) => char.repeat(2)) : hex.match(/../g);
        return [...bytes.slice(0, 3).map((byte) => parseInt(byte, 16)), bytes[3] ? parseInt(bytes[3], 16) / 255 : 1];
    }
    return [0, 0, 0, 0];
}

export function luminance(channels) {
    const weights = [0.2126, 0.7152, 0.0722];
    return weights.reduce((sum, weight, index) => {
        const value = channels[index] / 255;
        return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    }, 0);
}

export function composite(front, back) {
    const alpha = front[3] + back[3] * (1 - front[3]);
    if (!alpha) return front;
    return [...front.slice(0, 3).map((value, index) =>
        (value * front[3] + back[index] * back[3] * (1 - front[3])) / alpha), alpha];
}

function cssRgb(channels) {
    return `rgb(${channels.slice(0, 3).map(Math.round).join(', ')})`;
}

function cssRgba(channels) {
    return `rgba(${channels.slice(0, 3).map(Math.round).join(', ')}, ${Number(channels[3] ?? 1).toFixed(3)})`;
}

/** Preserve the host's soft translucent foreground alpha instead of forcing it to opaque black/white. */
function cssInkColor(channels) {
    const alpha = Number(channels[3] ?? 1);
    return Number.isFinite(alpha) && alpha > 0 && alpha < 0.999 ? cssRgba(channels) : cssRgb(channels);
}

/** G1: a material with a real blur (5px+) keeps its translucency; solid compositing would kill it. */
function backdropFilterOf(el) {
    const style = getComputedStyle(el);
    const value = style.backdropFilter && style.backdropFilter !== 'none'
        ? style.backdropFilter
        : (style.webkitBackdropFilter && style.webkitBackdropFilter !== 'none' ? style.webkitBackdropFilter : '');
    return value && value !== 'none' ? value : '';
}

function hasGlassBlur(el, filter = backdropFilterOf(el)) {
    return /blur\((?:[5-9]|[1-9]\d)(?:\.\d+)?px\)/.test(filter);
}

function backgroundColors(style) {
    const color = colorChannels(style.backgroundColor);
    const image = style.backgroundImage;
    // A full-size gradient with opaque stops already paints the whole surface.
    if (/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/.test(image)
        && style.backgroundSize === 'auto' && style.backgroundClip === 'border-box') {
        const stops = [...image.matchAll(/(?:rgba?|color)\([^)]+\)/g)].map(([stop]) => colorChannels(stop));
        if (stops.length >= 2 && stops.every((stop) => stop[3] === 1) && !image.includes('transparent')
            && image.split(/,(?![^()]*\))/).length <= stops.length + 1) return stops;
    }
    return [color];
}

function dropdownPaint(root, list) {
    let colors = [[0, 0, 0, 0]];
    for (let node = list; node; node = node.parentElement) {
        const behind = backgroundColors(getComputedStyle(node));
        colors = colors.flatMap((front) => behind.map((back) => composite(front, back)));
        if (node === root || colors.every((color) => color[3] === 1)) break;
    }
    return colors;
}

// WHY: A normalized translucent RGB triplet has no backing. Use host ink only for the unpainted fraction.
export function opaqueHostPaint(paint, ink) {
    const dark = ink[3] > 0 ? luminance(ink) >= 0.26 : !globalThis.matchMedia?.('(prefers-color-scheme: light)')?.matches;
    return composite(paint, dark ? [25, 28, 34, 1] : [255, 255, 255, 1]);
}

function bodyInk(style) {
    return colorChannels(style?.getPropertyValue?.('--SmartThemeBodyColor')?.trim() || '');
}

function panelColorReference(style) {
    const token = bodyInk(style);
    const computed = colorChannels(style?.color || '');
    const ink = computed[3] ? computed : token;
    for (const property of ['--SmartThemeBlurTintColor', '--SmartThemeChatTintColor']) {
        const cssTint = style?.getPropertyValue?.(property)?.trim() || '';
        const tint = colorChannels(cssTint);
        if (tint[3]) return { color: opaqueHostPaint(tint, ink), cssTint, property, tint, token, ink };
    }
    return { color: opaqueHostPaint([0, 0, 0, 0], ink), cssTint: null, property: null, token, ink };
}

function panelColor(style) {
    return panelColorReference(style).color;
}

export function opaqueShellPaint(paint, style) {
    const color = Array.isArray(paint) && paint.length >= 3 ? paint : [0, 0, 0, 0];
    if (!Number.isFinite(color[3]) || color[3] >= 1) return [color[0], color[1], color[2], 1];
    const { color: panel, token, tint, ink } = panelColorReference(style);
    if (color[3] <= 0 || tint?.every((c, k) => c === color[k])) return panel;
    const dark = luminance(color) < 0.179;
    const panelDark = luminance(panel) < 0.179;
    // Legacy drawers without a body token can use a material opposite to the global tint.
    if (!token[3] && tint?.[3] === 1 && dark !== panelDark) {
        return composite(color, dark ? [28, 31, 38, 1] : [250, 248, 244, 1]);
    }
    // Explicit translucent surfaces whose computed foreground disagrees with an unapplied global tint
    // composite over their ink-implied backing rather than inheriting the unused tint.
    if (ink[3] > 0 && (luminance(ink) >= 0.26) !== panelDark) {
        return opaqueHostPaint(color, ink);
    }
    return composite(color, panel);
}

function contrastRatioFor(foreground, background) {
    const paintedForeground = composite(foreground, background);
    const levels = [luminance(paintedForeground), luminance(background)];
    return (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
}

function resolveHighContrastInk(candidates, bgSurface, floor = 3) {
    const bgLight = luminance(bgSurface) > 0.45;
    for (const candidate of candidates) {
        if (!candidate || candidate[3] <= 0) continue;
        if (bgLight && luminance(candidate) > 0.45) continue;
        if (contrastRatioFor(candidate, bgSurface) >= floor) return cssInkColor(candidate);
    }
    return luminance(bgSurface) > 0.179 ? 'rgb(34, 34, 34)' : 'rgb(238, 238, 238)';
}

function splitBackgroundImageColors(image) {
    if (!image || image === 'none') return [];
    if (image.length > 4096 || !image.includes('gradient(') || (image.match(/gradient\(/g) || []).length !== 1
        || /url\(|color-mix\(|color\(|var\(|hsl\(|lab\(|oklab\(/i.test(image)
        || /\b(?:white|black|red|blue|green|yellow|orange|purple|gray|grey|currentcolor|canvas)\b/i.test(image)) return null;
    const supportedIdentifiers = new Set(['linear', 'radial', 'conic', 'repeating', 'gradient', 'to', 'left', 'right', 'top', 'bottom',
        'deg', 'grad', 'rad', 'turn', 'rgb', 'rgba', 'transparent']);
    const identifiers = image.match(/[a-z][a-z-]*/gi) || [];
    if (identifiers.some((identifier) => !supportedIdentifiers.has(identifier.toLowerCase()))) return null;
    const values = [...image.matchAll(/rgba?\([^)]+\)|#[0-9a-f]{3,8}\b|transparent/gi)].map(([value]) => value);
    if (values.length < 2 || values.length > 12) return null;
    const stops = values.map((value) => value.toLowerCase() === 'transparent' ? [0, 0, 0, 0] : colorChannels(value));
    if (stops.length < 2 || stops.some((color) => color.some((channel) => !Number.isFinite(channel)))) return null;
    const samples = [...stops];
    for (let index = 1; index < stops.length; index++) {
        const before = stops[index - 1];
        const after = stops[index];
        samples.push(before.map((value, channel) => (value + after[channel]) / 2));
    }
    return samples;
}

function compositedSurfaceCandidates(layers) {
    const extremes = [[0, 0, 0, 1], [255, 255, 255, 1]];
    const maximumCandidates = 24;
    const keyOf = (surface) => surface.map((value) => Number(value.toFixed(2))).join(',');
    let surfaces = [[0, 0, 0, 1], [255, 255, 255, 1]];
    let estimated = false;
    let bounded = false;
    for (const layer of layers) {
        const color = layer.color || [0, 0, 0, 0];
        if (color[3] > 0) surfaces = surfaces.map((surface) => composite(color, surface));
        if (!layer.image || layer.image === 'none') continue;
        estimated = true;
        const imageColors = splitBackgroundImageColors(layer.image);
        if (!imageColors) {
            // An external texture is unknown at runtime; bound its visible result by both extremes.
            surfaces = extremes;
            bounded = true;
        } else {
            const candidates = new Map();
            let exceededBudget = false;
            candidateLoop: for (const surface of surfaces) {
                for (const imageColor of imageColors) {
                    const candidate = composite(imageColor, surface);
                    candidates.set(keyOf(candidate), candidate);
                    if (candidates.size > maximumCandidates) {
                        exceededBudget = true;
                        break candidateLoop;
                    }
                }
            }
            if (exceededBudget) {
                // Never truncate a color range: a full black/white bound remains conservative.
                surfaces = extremes;
                bounded = true;
            } else surfaces = [...candidates.values()];
        }
    }
    return { surfaces, estimated, bounded };
}

function glassContrastBacking(foreground, floor = 4.5, layers = []) {
    const { surfaces, estimated, bounded } = compositedSurfaceCandidates(layers);
    const minimumFor = (color, alpha) => {
        const backing = [...color, alpha];
        return Math.min(...surfaces.flatMap((background) => {
            const rowSurface = composite(backing, background);
            const selectedSurface = composite([...foreground.slice(0, 3), 0.15], rowSurface);
            return [contrastRatioFor(foreground, rowSurface), contrastRatioFor(foreground, selectedSurface)];
        }));
    };
    const minimumWithoutBacking = Math.min(...surfaces.flatMap((background) => {
        const selectedSurface = composite([...foreground.slice(0, 3), 0.15], background);
        return [contrastRatioFor(foreground, background), contrastRatioFor(foreground, selectedSurface)];
    }));
    if (minimumWithoutBacking >= floor) return { color: null, alpha: 0, minimumContrast: minimumWithoutBacking, estimated, bounded };

    const solve = (color) => {
        let low = 0;
        let high = 1;
        if (minimumFor(color, high) < floor) return null;
        for (let index = 0; index < 20; index++) {
            const middle = (low + high) / 2;
            if (minimumFor(color, middle) >= floor) high = middle;
            else low = middle;
        }
        const alpha = Math.min(1, high + 0.005);
        return { color: [...color, alpha], alpha, minimumContrast: minimumFor(color, alpha), estimated, bounded };
    };
    const candidates = [[0, 0, 0], [255, 255, 255]].map(solve).filter(Boolean);
    candidates.sort((a, b) => a.alpha - b.alpha);
    let selected = candidates[0];
    if (selected?.color[0] === 0) {
        // Keep dark glass away from pure black when a translucent graphite tint
        // still meets the same text contrast bound over every sampled backdrop.
        const gray = solve([48, 48, 48]);
        if (gray && gray.alpha <= .85) selected = gray;
    }
    return selected
        ? { ...selected, color: cssRgba(selected.color) }
        : { color: null, alpha: 0, minimumContrast: minimumWithoutBacking, estimated, bounded, satisfiable: false };
}

const toolbarBackings = new WeakMap();

/** A sticky toolbar must paint over rows even when its opaque panel is behind those rows. */
export function paintDropdownToolbarSurface(root, toolbar) {
    // G1: a genuinely blurred toolbar already masks what's behind it; do not flatten it.
    if (hasGlassBlur(toolbar)) return;
    // WHY: Sampling a restored background during its transition freezes the previous theme color.
    const transition = [toolbar.style.getPropertyValue('transition'), toolbar.style.getPropertyPriority('transition')];
    toolbar.style.setProperty('transition', 'none', 'important');
    const saved = toolbarBackings.get(toolbar);
    if (saved) {
        for (const [property, value, priority] of saved.properties) {
            if (value) toolbar.style.setProperty(property, value, priority);
            else toolbar.style.removeProperty(property);
        }
        toolbarBackings.delete(toolbar);
    }
    const style = getComputedStyle(toolbar);
    // Keep the current paint across late stylesheet loading as well as theme refreshes.
    // Otherwise an initially opaque fallback can become transparent after this check.
    const [paint] = dropdownPaint(root, toolbar);
    const image = (root?.matches?.('.wbo-mp-popover') ? root?._wboDropdownShellImage : null) || root?._wboDropdownSurfaceImage || surfaceImage(root, toolbar);
    const mobileAllPill = root?.matches?.('.wbo-mp-popover[data-wbo-palette="host"]')
        && toolbar?.matches?.('.wbo-pill[data-mp-pill="__all__"]')
        && toolbar.closest?.('#wbo-mp-pills')?.contains(toolbar);
    const fixedTexture = mobileAllPill && image.image !== 'none'
        && String(image.attachment || '').split(',').some(value => value.trim() === 'fixed');
    const surface = fixedTexture ? paint : paint[3] === 1 ? paint : composite(paint, panelColor(style));
    const properties = ['background-color', 'background-image', 'background-size', 'background-repeat', 'background-position', 'background-attachment']
        .map((property) => [property, toolbar.style.getPropertyValue(property), toolbar.style.getPropertyPriority(property)]);
    toolbarBackings.set(toolbar, { properties });
    toolbar.style.setProperty('background-color', surface[3] < 1 ? cssRgba(surface) : cssRgb(surface), 'important');
    if (image.image !== 'none') {
        toolbar.style.setProperty('background-image', image.image, 'important');
        toolbar.style.setProperty('background-size', image.size, 'important');
        toolbar.style.setProperty('background-repeat', image.repeat, 'important');
        toolbar.style.setProperty('background-position', image.position, 'important');
        toolbar.style.setProperty('background-attachment', image.attachment || 'scroll', 'important');
    }
    // Commit the new backing before re-enabling the host's transition.
    getComputedStyle(toolbar).backgroundColor;
    if (transition[0]) toolbar.style.setProperty('transition', ...transition);
    else toolbar.style.removeProperty('transition');
}

/** The surface a reader actually sees behind the rows (R16/T2 headings follow it, not an ancestor). */
function visiblePaintProbe(list) {
    const ACCENT = '[aria-selected="true"], [aria-current], .is-selected, .is-highlighted, .select2-results__option--highlighted, [class*="selected"], [class*="highlight"]';
    const rows = list.querySelectorAll('li[role="option"]:not(.select2-results__option--group), .wbo-foreign-option, [class*="-wi-global-selector-option"]:not([class*="-options"]), .wbo-s2-item, .wbo-mp-row');
    // T2-G: a selected/hovered/global-highlighted row must never become the shared heading
    // surface. Return the first visible normal row without scanning all 200+ rows.
    for (const row of rows) {
        if (row.matches(ACCENT) || row.closest(ACCENT)) continue;
        if (row.getClientRects().length && row.clientHeight > 0) return row;
    }
    return list;
}

/** Copy the theme's own image/texture layer (gradient, dots) onto the sticky heading band. */
function surfaceImage(root, probe) {
    const snapshot = (style) => ({
        image: typeof style.backgroundImage === 'string' ? style.backgroundImage : 'none',
        size: style.backgroundSize || 'auto',
        repeat: style.backgroundRepeat || 'repeat',
        position: style.backgroundPosition || '0% 0%',
        attachment: style.backgroundAttachment || 'scroll',
    });
    for (let node = probe; node; node = node.parentElement) {
        let source = null;
        if (node.matches?.('.select2-results__options') && root?.hasAttribute?.('data-wbo-instance-role')) {
            // The role-scoped rule paints the results list from --wbo-dropdown-image. Read the
            // host's underlying list style without that WBO-only selector. Snapshot every paint
            // property before restoring the role: ComputedStyle declarations are live in Chromium.
            const role = root.getAttribute('data-wbo-instance-role');
            root.removeAttribute('data-wbo-instance-role');
            try {
                source = snapshot(getComputedStyle(node));
            } finally {
                root.setAttribute('data-wbo-instance-role', role);
            }
        } else if (node.matches?.('.wbo-global-dd-bar, .wbo-dd-group-head, .wbo-mp-top, .wbo-mp-pills-row, #wbo-mp-list, .wbo-mp-sec-head')
            || (node === root && node.matches?.('.wbo-mp-popover[data-wbo-palette="host"]'))) {
            // These surfaces consume our custom property; they are outputs, never theme sources.
            source = { image: 'none', size: 'auto', repeat: 'repeat', position: '0% 0%', attachment: 'scroll' };
        } else {
            source = snapshot(getComputedStyle(node));
        }
        if (source.image !== 'none') return source;
        if (node === root) break;
    }
    return { image: 'none', size: 'auto', repeat: 'repeat', position: '0% 0%', attachment: 'scroll' };
}

function contrastRatio(foreground, background) {
    const opaqueBackground = [background[0], background[1], background[2], 1];
    const painted = composite(foreground, opaqueBackground);
    const foregroundLuminance = luminance(painted);
    const backgroundLuminance = luminance(opaqueBackground);
    return (Math.max(foregroundLuminance, backgroundLuminance) + .05)
        / (Math.min(foregroundLuminance, backgroundLuminance) + .05);
}

/** Pick the smallest dark/light adjustment that makes a weak control edge visible. */
function readableControlOutline(foreground, background, minimumContrast = 3) {
    if (contrastRatio(foreground, background) >= minimumContrast) return null;
    const start = composite(foreground, [background[0], background[1], background[2], 1]);
    const targets = [[0, 0, 0, 1], [255, 255, 255, 1]]
        .sort((a, b) => contrastRatio(b, background) - contrastRatio(a, background));
    const target = targets[0];
    let low = 0, high = 1;
    for (let step = 0; step < 18; step++) {
        const amount = (low + high) / 2;
        const candidate = [...start.slice(0, 3).map((value, index) => value * (1 - amount) + target[index] * amount), 1];
        if (contrastRatio(candidate.map(Math.round), background) >= minimumContrast) high = amount;
        else low = amount;
    }
    return cssRgb([...start.slice(0, 3).map((value, index) => value * (1 - high) + target[index] * high), 1]);
}

/** Detect only visible, square unchecked controls with a genuinely low-contrast edge. */
function uncheckedControlMaterial(list, probe, surface) {
    const row = probe !== list ? probe : visiblePaintProbe(list);
    const result = { before: false, after: false, control: false, color: null, detected: false };
    if (!row || row === list || !row.getClientRects().length) return result;
    const rowStyle = getComputedStyle(row);
    const base = surface[3] < 1 ? composite(surface, panelColor(rowStyle)) : surface;
    const background = composite(colorChannels(rowStyle.backgroundColor || ''), base);
    const isSquare = (width, height) => Number.isFinite(width) && Number.isFinite(height)
        && width >= 8 && width <= 28 && height >= 8 && height <= 28
        && Math.abs(width - height) <= Math.max(2, Math.max(width, height) * .25);
    const weakBorder = (style, backing = background) => {
        if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return null;
        result.detected = true;
        // WHY: borderless themes draw the entire unchecked box with a translucent fill.
        const borderless = !(parseFloat(style.borderTopWidth) >= .5) || ['none', 'hidden'].includes(style.borderTopStyle);
        const color = colorChannels((borderless ? style.backgroundColor : style.borderTopColor) || '');
        return readableControlOutline(color, backing);
    };
    for (const pseudoName of ['::before', '::after']) {
        const style = getComputedStyle(row, pseudoName);
        const width = parseFloat(style.width), height = parseFloat(style.height);
        if (style.display === 'none' || style.content === 'none' || style.content === 'normal' || !isSquare(width, height)) continue;
        const outline = weakBorder(style);
        if (!outline) continue;
        result[pseudoName === '::before' ? 'before' : 'after'] = true;
        result.color ||= outline;
    }
    // WHY: the normal paint sample can differ from the row containing native checkbox controls.
    const controls = list.querySelectorAll('input[type="checkbox"]:not(:checked), [role="checkbox"][aria-checked="false"]');
    for (const control of controls) {
        if (!control.getClientRects().length) continue;
        const rect = control.getBoundingClientRect();
        if (!isSquare(rect.width, rect.height)) continue;
        const owner = control.closest?.('[role="option"]');
        const backing = owner && owner !== row ? composite(colorChannels(getComputedStyle(owner).backgroundColor), base) : background;
        const outline = weakBorder(getComputedStyle(control), backing);
        if (!outline) continue;
        result.control = true;
        result.color ||= outline;
    }
    return result;
}
/** A result row styled with the same color as its own text is not a usable panel sample. */
function readablePaintProbe(root, list) {
    const probe = visiblePaintProbe(list);
    const paint = dropdownPaint(root, probe);
    if (probe === list) return { probe: list, paint };
    const foreground = colorChannels(getComputedStyle(probe).color);
    const opaquePaint = paint.filter(color => color[3] >= 0.99);
    if (!opaquePaint.length) return { probe, paint };
    const foregroundLuminance = luminance(foreground);
    const minimumContrast = Math.min(...opaquePaint.map(color => {
        const backgroundLuminance = luminance(color);
        return (Math.max(foregroundLuminance, backgroundLuminance) + 0.05)
            / (Math.min(foregroundLuminance, backgroundLuminance) + 0.05);
    }));
    return minimumContrast < 1.15 ? { probe: list, paint: dropdownPaint(root, list) } : { probe, paint };
}

const activeDropdownSurfaces = new Set();
const dropdownSurfaceDisposers = new WeakMap();
const typographyCache = new WeakMap();
const CSSOM_RELEVANT_SELECTOR = /select2|world|html|body|:root|smarttheme/i;

function fnv1aHash(hash, text) {
    let h = hash >>> 0;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
}

let _cssomDirtyEpoch = 0;
let _cssomCachedEpoch = -1;
let _cssomCachedSheetLen = -1;
let _cssomCachedSheets = null;
let _cssomCachedRuleLens = null;
let _cssomCachedSheetsHash = 0;

function markCssomSignatureDirty() {
    _cssomDirtyEpoch += 1;
}

/** Lightweight zero-DOM fingerprint for inline CSSOM rule edits and root paint shifts. */
function cssomSheetSignature({ includeComputedRoot = true, forceRescan = false } = {}) {
    let hash = 2166136261;
    const doc = globalThis.document;
    if (!doc) return '';
    if (includeComputedRoot) {
        for (const el of [doc.documentElement, doc.body]) {
            if (!el) continue;
            const style = getComputedStyle(el);
            hash = fnv1aHash(hash, `${style.filter}|${style.backgroundColor}|${style.color}|`);
        }
    }
    const sheets = doc.styleSheets;
    if (sheets) {
        const sheetLen = sheets.length;
        let cacheHit = !forceRescan
            && _cssomCachedEpoch === _cssomDirtyEpoch
            && _cssomCachedSheetLen === sheetLen
            && Array.isArray(_cssomCachedSheets)
            && Array.isArray(_cssomCachedRuleLens);
        if (cacheHit) {
            for (let i = 0; i < sheetLen; i++) {
                if (sheets[i] !== _cssomCachedSheets[i]) { cacheHit = false; break; }
                let rlen = -1;
                try { rlen = sheets[i]?.cssRules?.length ?? -1; } catch { rlen = -2; }
                if (rlen !== _cssomCachedRuleLens[i]) { cacheHit = false; break; }
            }
        }
        if (cacheHit) {
            hash = fnv1aHash(hash, `c:${_cssomCachedSheetsHash}|`);
        } else {
            let sheetsHash = 2166136261;
            sheetsHash = fnv1aHash(sheetsHash, `s:${sheetLen}|`);
            const nextSheets = new Array(sheetLen);
            const nextRuleLens = new Array(sheetLen);
            for (let i = 0; i < sheetLen; i++) {
                const sheet = sheets[i];
                nextSheets[i] = sheet;
                let rules;
                try {
                    rules = sheet.cssRules;
                } catch {
                    nextRuleLens[i] = -2;
                    sheetsHash = fnv1aHash(sheetsHash, `x:${i}|`);
                    continue;
                }
                if (!rules) {
                    nextRuleLens[i] = -1;
                    continue;
                }
                const len = rules.length;
                nextRuleLens[i] = len;
                sheetsHash = fnv1aHash(sheetsHash, `l:${len}|`);
                if (sheet.ownerNode?.tagName !== 'STYLE') continue;
                const filterRelevant = len > 200;
                for (let j = 0; j < len; j++) {
                    const rule = rules[j];
                    if (filterRelevant && rule.selectorText && !CSSOM_RELEVANT_SELECTOR.test(rule.selectorText)) continue;
                    sheetsHash = fnv1aHash(sheetsHash, rule.cssText || '');
                }
            }
            _cssomCachedEpoch = _cssomDirtyEpoch;
            _cssomCachedSheetLen = sheetLen;
            _cssomCachedSheets = nextSheets;
            _cssomCachedRuleLens = nextRuleLens;
            _cssomCachedSheetsHash = sheetsHash >>> 0;
            hash = fnv1aHash(hash, `c:${_cssomCachedSheetsHash}|`);
        }
    }
    return String(hash >>> 0);
}

const dropdownMaterialCache = new Map();
const DROPDOWN_MATERIAL_CACHE_LIMIT = 24;
const DROPDOWN_MATERIAL_STYLE_PROPS = [
    '--wbo-dropdown-control-outline', '--wbo-dropdown-base', '--wbo-dropdown-shell-base',
    '--wbo-dropdown-list-layer', '--wbo-dropdown-list-image', '--wbo-dropdown-list-image-size',
    '--wbo-dropdown-list-image-repeat', '--wbo-dropdown-list-image-position', '--wbo-dropdown-list-image-attachment',
    '--wbo-dropdown-row-base', '--wbo-dropdown-row-image', '--wbo-dropdown-row-image-size',
    '--wbo-dropdown-row-image-repeat', '--wbo-dropdown-row-image-position', '--wbo-dropdown-row-image-attachment',
    '--wbo-dropdown-head-base', '--wbo-dropdown-head-image', '--wbo-dropdown-head-image-size',
    '--wbo-dropdown-head-image-repeat', '--wbo-dropdown-head-image-position', '--wbo-dropdown-head-image-attachment',
    '--wbo-dropdown-head-backdrop', '--wbo-dropdown-shell-ink', '--wbo-dropdown-shell-backdrop',
    '--wbo-dropdown-list-backdrop', '--wbo-dropdown-backdrop', '--wbo-dropdown-shell-image',
    '--wbo-dropdown-shell-image-size', '--wbo-dropdown-shell-image-repeat', '--wbo-dropdown-shell-image-position',
    '--wbo-dropdown-shell-image-attachment', '--wbo-dropdown-image', '--wbo-dropdown-image-size',
    '--wbo-dropdown-image-repeat', '--wbo-dropdown-image-position', '--wbo-dropdown-image-attachment',
    '--wbo-dropdown-contrast-backing', '--wbo-dropdown-ink',
];
const DROPDOWN_MATERIAL_ATTRS = [
    'data-wbo-sampled-tone', 'data-wbo-unchecked-before', 'data-wbo-unchecked-after', 'data-wbo-unchecked-control',
    'data-wbo-fixed-host-texture', 'data-wbo-artwork-star', 'data-wbo-contrast-backing',
];

/** Theme-level key: host theme name + key html/body/#WorldInfo styles + CSSOM signature. */
export function dropdownMaterialCacheKey(themeName = '', context = '') {
    let hostStyle = '';
    try {
        const worldInfo = document.getElementById('WorldInfo');
        const drawer = worldInfo?.matches?.('.drawer-content')
            ? worldInfo
            : worldInfo?.closest?.('.drawer-content') || worldInfo?.querySelector?.('.drawer-content') || null;
        const nodes = [document.documentElement, document.body, worldInfo, drawer !== worldInfo ? drawer : null].filter(Boolean);
        hostStyle = nodes
            .map((node) => {
                const style = getComputedStyle(node);
                return [
                    style.color, style.backgroundColor, style.backgroundImage, style.fontFamily,
                    style.filter, style.opacity, style.backdropFilter, style.webkitBackdropFilter,
                    style.getPropertyValue?.('--SmartThemeBlurTintColor') || '',
                    style.getPropertyValue?.('--SmartThemeBodyColor') || '',
                    style.getPropertyValue?.('--SmartThemeBorderColor') || '',
                ].join('!');
            }).join('||');
    } catch { /* use theme name + CSSOM only */ }
    return `${themeName}|${context}|${hostStyle}|${cssomSheetSignature()}`;
}

export function getCachedDropdownMaterial(cacheKey) {
    return cacheKey ? dropdownMaterialCache.get(cacheKey) || null : null;
}

export function cacheDropdownMaterial(cacheKey, snapshot) {
    if (!cacheKey || !snapshot) return;
    if (dropdownMaterialCache.has(cacheKey)) dropdownMaterialCache.delete(cacheKey);
    dropdownMaterialCache.set(cacheKey, snapshot);
    while (dropdownMaterialCache.size > DROPDOWN_MATERIAL_CACHE_LIMIT) {
        dropdownMaterialCache.delete(dropdownMaterialCache.keys().next().value);
    }
}

const surfaceRefreshCaches = new WeakMap();
const SURFACE_REFRESH_CACHE_LIMIT = 24;
let _surfaceCacheEpoch = 0;

const ROOT_INLINE_PAINT_PROPS = [
    'background-color', 'background-image', 'background-size', 'background-repeat',
    'background-position', 'background-attachment', 'color', 'opacity',
    'backdrop-filter', '-webkit-backdrop-filter', 'filter',
];

const LIST_INLINE_PAINT_PROPS = [
    'color', 'background-image', 'backdrop-filter', '-webkit-backdrop-filter',
];

const DOC_INLINE_FALLBACK_PROPS = [
    ...ROOT_INLINE_PAINT_PROPS,
    '--SmartThemeBlurTintColor', '--SmartThemeBodyColor', '--SmartThemeBorderColor',
    '--SmartThemeChatTintColor',
];

function getSurfaceRefreshCacheMap() {
    const doc = globalThis.document;
    if (!doc || typeof doc !== 'object') return null;
    let map = surfaceRefreshCaches.get(doc);
    if (!map) {
        map = new Map();
        surfaceRefreshCaches.set(doc, map);
    }
    return map;
}

function getCachedSurfaceRefresh(cacheKey) {
    if (!cacheKey) return null;
    const map = getSurfaceRefreshCacheMap();
    if (!map) return null;
    return map.get(cacheKey) || null;
}

function cacheSurfaceRefresh(cacheKey, snapshot) {
    if (!cacheKey || !snapshot) return;
    const map = getSurfaceRefreshCacheMap();
    if (!map) return;
    if (map.has(cacheKey)) map.delete(cacheKey);
    map.set(cacheKey, snapshot);
    while (map.size > SURFACE_REFRESH_CACHE_LIMIT) {
        map.delete(map.keys().next().value);
    }
}

function readInlineStyleSig(el, props = null) {
    const s = el?.style;
    if (!s) return '';
    if (!props && typeof s.cssText === 'string' && s.cssText) return s.cssText;
    const list = props || DOC_INLINE_FALLBACK_PROPS;
    if (typeof s.getPropertyValue !== 'function') return '';
    let out = '';
    for (const p of list) {
        const v = s.getPropertyValue(p);
        if (v) out += `${p}:${v};`;
    }
    return out;
}

function readHostThemeName() {
    try {
        const raw = globalThis.SillyTavern?.getContext?.()?.powerUserSettings?.theme
            ?? globalThis.power_user?.theme
            ?? '';
        return typeof raw === 'string' ? raw : String(raw?.name || '');
    } catch {
        return '';
    }
}

function stripTransientDropdownClasses(className) {
    return String(className || '')
        .replace(/\bselect2-dropdown--(?:above|below)\b/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function readNodeThemeAttr(el) {
    if (!el) return '';
    return el.getAttribute?.('data-theme') || el.dataset?.theme || '';
}

function buildSurfaceRefreshCacheKey({
    root,
    list,
    fontSource,
    hasReference,
    inkContrastFloor,
    opaqueShellBase,
    cssomSig,
    savedListApplied = '',
}) {
    const doc = globalThis.document;
    const docEl = doc?.documentElement;
    const body = doc?.body;
    const wi = doc?.getElementById?.('WorldInfo') || null;
    const listBgInline = list?.style?.getPropertyValue?.('background-color') || '';
    const listBgKey = listBgInline && listBgInline !== savedListApplied ? listBgInline : '';
    const fontKey = fontSource?.isConnected
        ? [
            fontSource.tagName || '',
            fontSource.id || '',
            fontSource.className || '',
            fontSource.style?.fontFamily || '',
            fontSource.parentElement?.style?.fontFamily || '',
        ].join('^')
        : '';
    return [
        _surfaceCacheEpoch,
        readHostThemeName(),
        docEl?.className || '',
        readNodeThemeAttr(docEl),
        readInlineStyleSig(docEl),
        body?.className || '',
        readNodeThemeAttr(body),
        readInlineStyleSig(body),
        wi?.className || '',
        readNodeThemeAttr(wi),
        readInlineStyleSig(wi, ROOT_INLINE_PAINT_PROPS),
        root?.tagName || '',
        root?.dataset?.wboInstanceRole || '',
        root?.dataset?.wboPalette || '',
        root?.dataset?.wboTheme || '',
        stripTransientDropdownClasses(root?.className),
        readInlineStyleSig(root, ROOT_INLINE_PAINT_PROPS),
        list?.id || '',
        String(list?.className || ''),
        listBgKey,
        readInlineStyleSig(list, LIST_INLINE_PAINT_PROPS),
        fontKey,
        hasReference ? '1' : '0',
        opaqueShellBase ? '1' : '0',
        String(inkContrastFloor),
        cssomSig,
    ].join('|');
}

export function clearDropdownMaterialCache() {
    dropdownMaterialCache.clear();
    const map = getSurfaceRefreshCacheMap();
    if (map) map.clear();
    _surfaceCacheEpoch += 1;
}

function captureDropdownMaterialSnapshot(root, extra = {}) {
    const styles = {};
    const priorities = {};
    for (const property of DROPDOWN_MATERIAL_STYLE_PROPS) {
        const value = root.style.getPropertyValue(property);
        if (!value) continue;
        styles[property] = value;
        priorities[property] = root.style.getPropertyPriority?.(property) || '';
    }
    const attributes = {};
    for (const attribute of DROPDOWN_MATERIAL_ATTRS) {
        if (root.hasAttribute?.(attribute)) attributes[attribute] = root.getAttribute(attribute) || '';
    }
    if (root.dataset?.wboSampledTone && !Object.prototype.hasOwnProperty.call(attributes, 'data-wbo-sampled-tone')) {
        attributes['data-wbo-sampled-tone'] = root.dataset.wboSampledTone;
    }
    return { styles, priorities, attributes, ...extra };
}

function setStyleIfChanged(el, property, value, priority = '') {
    if (!el?.style) return false;
    const current = el.style.getPropertyValue(property) || '';
    const currentPriority = el.style.getPropertyPriority?.(property) || '';
    if (current === value && currentPriority === priority) return false;
    el.style.setProperty(property, value, priority);
    return true;
}

function removeStyleIfPresent(el, property) {
    if (!el?.style) return false;
    if (!(el.style.getPropertyValue(property) || '')) return false;
    el.style.removeProperty(property);
    return true;
}

function applyInnerBackdropEls(root, innerBackdrop) {
    let changed = false;
    const backdropEls = root.querySelectorAll?.('.select2-search--dropdown, .wbo-global-search, .wbo-search-wrap, .wbo-dd-filter-bar');
    if (!backdropEls) return false;
    const apply = Boolean(innerBackdrop?.apply && innerBackdrop?.value);
    backdropEls.forEach((el) => {
        if (apply) {
            if (setStyleIfChanged(el, '-webkit-backdrop-filter', innerBackdrop.value, 'important')) changed = true;
            if (setStyleIfChanged(el, 'backdrop-filter', innerBackdrop.value, 'important')) changed = true;
        } else {
            if (removeStyleIfPresent(el, '-webkit-backdrop-filter')) changed = true;
            if (removeStyleIfPresent(el, 'backdrop-filter')) changed = true;
        }
    });
    return changed;
}

// WHY: the editor role is on the list here. Other pickers can reuse the same host snapshot.
function isOrdinaryMobileEditorPicker(root, list) {
    return root?.dataset?.wboEditorPicker === '1' && list?.id === 'wbo-mp-list';
}

function ordinarySnapshotCover(snapshot) {
    for (const paint of [snapshot?.ordinaryHeadCover, snapshot?.opaqueBase]) {
        if (typeof paint !== 'string') continue;
        const channels = colorChannels(paint.trim());
        if (channels[3] === 1 && channels.every(Number.isFinite)) return cssRgb(channels);
    }
    return null;
}

function applyDropdownMaterialSnapshot(root, list, snapshot, { opaqueShellBase = false } = {}) {
    let changed = false;
    const styles = snapshot?.styles || {};
    const priorities = snapshot?.priorities || {};
    const uncheckedDetected = snapshot?.uncheckedDetected !== false;
    for (const property of DROPDOWN_MATERIAL_STYLE_PROPS) {
        if (!uncheckedDetected && property === '--wbo-dropdown-control-outline') continue;
        const value = property === '--wbo-dropdown-shell-backdrop'
            ? capDropdownBackdrop(styles[property]) : styles[property];
        if (value) {
            if (setStyleIfChanged(root, property, value, priorities[property] || '')) changed = true;
        } else if (removeStyleIfPresent(root, property)) {
            changed = true;
        }
    }
    if (opaqueShellBase && snapshot?.opaqueBase) {
        if (setStyleIfChanged(root, '--wbo-dropdown-shell-opaque-base', snapshot.opaqueBase)) changed = true;
    } else if (removeStyleIfPresent(root, '--wbo-dropdown-shell-opaque-base')) {
        changed = true;
    }
    const needsSharedCover = list?.id === 'wbo-pop-list'
        || ['editor', 'character-extra-desktop'].includes(root.dataset?.wboInstanceRole);
    if (isOrdinaryMobileEditorPicker(root, list)) {
        const cover = ordinarySnapshotCover(snapshot);
        if (cover ? setStyleIfChanged(root, '--wbo-shared-head-cover', cover)
            : removeStyleIfPresent(root, '--wbo-shared-head-cover')) changed = true;
    } else if (needsSharedCover && !snapshot?.hasHostGlass && snapshot?.sharedHeadCover) {
        if (setStyleIfChanged(root, '--wbo-shared-head-cover', snapshot.sharedHeadCover)) changed = true;
    } else if (removeStyleIfPresent(root, '--wbo-shared-head-cover')) {
        changed = true;
    }
    const attributes = snapshot?.attributes || {};
    for (const attribute of DROPDOWN_MATERIAL_ATTRS) {
        if (!uncheckedDetected && attribute.startsWith('data-wbo-unchecked-')) continue;
        const current = root.getAttribute?.(attribute);
        if (Object.prototype.hasOwnProperty.call(attributes, attribute)) {
            if (current !== attributes[attribute]) {
                root.setAttribute(attribute, attributes[attribute]);
                changed = true;
            }
        } else if (current !== null && current !== undefined) {
            root.removeAttribute(attribute);
            changed = true;
        }
    }
    if (root.dataset) {
        if (Object.prototype.hasOwnProperty.call(attributes, 'data-wbo-sampled-tone')) {
            if (root.dataset.wboSampledTone !== attributes['data-wbo-sampled-tone']) {
                root.dataset.wboSampledTone = attributes['data-wbo-sampled-tone'];
                changed = true;
            }
        } else if (Object.prototype.hasOwnProperty.call(root.dataset, 'wboSampledTone')) {
            delete root.dataset.wboSampledTone;
            changed = true;
        }
    }
    if (list && snapshot?.listBackground?.value) {
        if (setStyleIfChanged(list, 'background-color', snapshot.listBackground.value, snapshot.listBackground.priority || 'important')) {
            changed = true;
        }
    }
    if (snapshot?.innerBackdrop !== undefined) {
        if (applyInnerBackdropEls(root, snapshot.innerBackdrop)) changed = true;
    }
    if (snapshot?.surfaceImage) root._wboDropdownSurfaceImage = { ...snapshot.surfaceImage };
    if (snapshot?.shellImage) root._wboDropdownShellImage = { ...snapshot.shellImage };
    if (Object.prototype.hasOwnProperty.call(snapshot || {}, 'panelSource')) root._wboDropdownPanelSource = snapshot.panelSource;
    if (Object.prototype.hasOwnProperty.call(snapshot || {}, 'contrastReference')) root._wboDropdownContrastReference = snapshot.contrastReference;
    if (Object.prototype.hasOwnProperty.call(snapshot || {}, 'surfaceSource')) root._wboDropdownSurfaceSource = snapshot.surfaceSource;
    if (uncheckedDetected) root._wboUncheckedDetected = true;
    else if (!root._wboUncheckedDetected) root._wboUncheckedDetected = false;
    return changed;
}

/** Cap only the expensive shell blur radius on iOS/coarse-pointer devices; keep other filter functions. */
export function capDropdownBackdrop(filter, mobile = Boolean(
    globalThis.CSS?.supports?.('-webkit-touch-callout', 'none')
    || globalThis.matchMedia?.('(pointer: coarse)')?.matches,
)) {
    const value = String(filter || 'none');
    if (!mobile || !value || value === 'none') return value || 'none';
    return value.replace(/blur\(\s*([0-9]*\.?[0-9]+)px\s*\)/gi,
        (match, radius) => Number(radius) > 16 ? 'blur(14px)' : match);
}

/** Pure read-only measurement for the Select2 shell background lock height. */
export function measureDropdownBackgroundLockHeight(root) {
    if (!root?.matches?.('.select2-dropdown')) return '';
    let height = 420;
    try {
        const rect = root.getBoundingClientRect?.();
        const viewportHeight = Number(globalThis.innerHeight || document?.documentElement?.clientHeight || 0);
        if (rect && viewportHeight > 0 && rect.height > 0) {
            const below = viewportHeight - Number(rect.top || 0) - 8;
            const above = Number(rect.bottom || 0) - 8;
            const available = Math.max(below, above);
            if (Number.isFinite(available) && available > 0) height = Math.max(120, Math.floor(available));
        }
    } catch { /* fall back to 420px */ }
    return `${Math.round(height)}px`;
}

/** Lock the non-fixed shell background to the viewport space available when the Select2 opens. */
export function syncDropdownBackgroundLockHeight(root) {
    const value = measureDropdownBackgroundLockHeight(root);
    if (!value) return '';
    setStyleIfChanged(root, '--wbo-dropdown-bg-lock-h', value);
    return value;
}

/** Dispose every tracked dropdown surface (safety net on extension disable). */
export function disposeAllDropdownSurfaces() {
    for (const dispose of [...activeDropdownSurfaces]) {
        try { dispose(); } catch { /* ignore */ }
    }
    activeDropdownSurfaces.clear();
}

/** Preserve theme paint and put a backing color only behind uncovered results. */
export function ensureDropdownSurface(root, list, onChange, { observe = true, reference = null, inkContrastFloor = 3, fontSource = null, deferInitialRefresh = false, opaqueShellBase: requestedOpaqueBase = true } = {}) {
    // WHY: every host now needs the backbar base. Keep legacy popover guarantees for explicit opt-outs.
    const opaqueShellBase = requestedOpaqueBase || root?.matches?.('.wbo-ext-group-popover, .wbo-mp-popover')
        || root?.matches?.('.select2-dropdown, .wbo-foreign-dropdown');
    if (root && typeof root === 'object') {
        const previousDispose = dropdownSurfaceDisposers.get(root);
        if (typeof previousDispose === 'function') {
            try { previousDispose(); } catch { /* ignore */ }
        }
    }
    let saved = null;
    let lastExternalPaintSignature = '';
    let lastCssomSignature = '';
    let lastMaterialCacheKey = '', lastRefreshKey = '';
    let lastMaterialExtra = null;
    let lastUncheckedSurface = null;
    const externalFontSignature = () => fontSource?.isConnected
        ? [fontSource, fontSource.parentElement || document.body].map((el) => getComputedStyle(el).fontFamily).join('|') : '';
    let lastExternalFontSignature = '';
    const watchedPaintProperties = ['background-color', 'background-image', 'background-size', 'background-repeat', 'background-position', 'background-attachment', 'color', 'opacity', 'backdrop-filter', '-webkit-backdrop-filter', 'filter'];
    const externalPaintSignature = (surface, probe = null) => {
        if (!surface?.root || !surface?.list) return '';
        const nodes = [...new Set([
            document.documentElement,
            surface.contextSurface,
            surface.root,
            surface.list,
            probe || visiblePaintProbe(surface.list),
        ].filter(Boolean))];
        const paint = nodes.map((node) => {
            const style = getComputedStyle(node);
            return watchedPaintProperties.map((property) => {
                if (typeof style.getPropertyValue === 'function') return style.getPropertyValue(property);
                const camel = property.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
                return style[camel] ?? '';
            }).join('!');
        }).join('|');
        return paint;
    };
    const restore = () => {
        if (!saved) return;
        if (list.style.getPropertyValue('background-color') === saved.applied
            && list.style.getPropertyPriority('background-color') === 'important') {
            if (saved.value) list.style.setProperty('background-color', saved.value, saved.priority);
            else list.style.removeProperty('background-color');
        }
        saved = null;
    };
    let lastLockViewportHeight = 0;
    const refresh = ({ force = false } = {}) => {
        const cssomSig = cssomSheetSignature({ includeComputedRoot: false });
        const fastKey = lastRefreshKey = buildSurfaceRefreshCacheKey({
            root,
            list,
            fontSource,
            hasReference: Boolean(reference),
            inkContrastFloor,
            opaqueShellBase,
            cssomSig,
            savedListApplied: saved?.applied || '',
        });
        const cachedFast = !force ? getCachedSurfaceRefresh(fastKey) : null;
        if (cachedFast) {
            lastMaterialCacheKey = cachedFast.materialCacheKey || lastMaterialCacheKey;
            lastMaterialExtra = {
                opaqueBase: cachedFast.opaqueBase,
                sharedHeadCover: cachedFast.sharedHeadCover,
                ordinaryHeadCover: cachedFast.ordinaryHeadCover,
                hasHostGlass: cachedFast.hasHostGlass,
                listBackground: cachedFast.listBackground,
                uncheckedSurface: cachedFast.uncheckedSurface,
            };
            lastUncheckedSurface = cachedFast.uncheckedSurface || null;
            lastExternalFontSignature = cachedFast.externalFontSignature ?? lastExternalFontSignature;
            lastExternalPaintSignature = cachedFast.externalPaintSignature ?? lastExternalPaintSignature;
            lastCssomSignature = cachedFast.cssomFullSignature ?? lastCssomSignature;
            if (cachedFast.listBackground?.value && !saved) {
                const curBg = list.style.getPropertyValue('background-color') || '';
                const curPrio = list.style.getPropertyPriority?.('background-color') || '';
                if (curBg !== cachedFast.listBackground.value || curPrio !== (cachedFast.listBackground.priority || 'important')) {
                    saved = {
                        applied: cachedFast.listBackground.value,
                        value: curBg,
                        priority: curPrio,
                    };
                }
            }
            const changed = applyDropdownMaterialSnapshot(root, list, cachedFast, { opaqueShellBase });
            let lockChanged = false;
            if (root.matches?.('.select2-dropdown')) {
                const vpH = Number(globalThis.innerHeight || document?.documentElement?.clientHeight || 0);
                const curLock = root.style.getPropertyValue('--wbo-dropdown-bg-lock-h') || '';
                if (!curLock || (vpH > 0 && vpH !== lastLockViewportHeight)) {
                    const nextLock = measureDropdownBackgroundLockHeight(root);
                    if (nextLock && setStyleIfChanged(root, '--wbo-dropdown-bg-lock-h', nextLock)) {
                        lockChanged = true;
                    }
                    lastLockViewportHeight = vpH;
                }
            }
            root._wboDropdownMaterialReference = cachedFast.materialReference
                ? { ...cachedFast.materialReference, cacheHit: true }
                : { kind: 'surface-cache', usable: true, cacheHit: true };
            if (changed || !root._wboTypographyEpoch) {
                root._wboTypographyEpoch = (root._wboTypographyEpoch || 0) + 1;
                if (list && list !== root) list._wboTypographyEpoch = (list._wboTypographyEpoch || 0) + 1;
            }
            onChange?.({
                root, list, probe: list, surface: null, image: null, shellPaint: null, shellImage: null,
                shellBackdrop: '', listBackdrop: '', shellInk: root.style.getPropertyValue('--wbo-dropdown-shell-ink'),
                backdrop: '', referenceRoot: null, referenceList: null, referenceRootStyle: null, referenceListStyle: null,
                hasUsableMaterial: Boolean(cachedFast.hasUsableMaterial), referenceKind: 'surface-cache', cacheHit: true,
            });
            if (changed || lockChanged) root._wboRefreshToolbarSurface?.();
            return;
        }
        restore();
        lastExternalFontSignature = externalFontSignature();
        // READ PHASE: measure lock height and all computed styles before mutating DOM styles.
        const measuredLockHeight = root.matches?.('.select2-dropdown') ? measureDropdownBackgroundLockHeight(root) : '';
        const measuredViewportHeight = Number(globalThis.innerHeight || document?.documentElement?.clientHeight || 0);
        // A body-mounted picker cannot inherit the host Select2 material through its ancestors.
        // Sample a connected host dropdown when available, otherwise let the caller provide a
        // short-lived, structurally equivalent theme probe. The target still owns all writes.
        let referenceSurface = null;
        try {
            referenceSurface = typeof reference === 'function' ? reference() : reference;
        } catch { /* use the target's own palette if the host probe cannot be created */ }
        const referenceRoot = referenceSurface?.root;
        const referenceList = referenceSurface?.list;
        if (referenceRoot && referenceList) lastExternalPaintSignature = externalPaintSignature(referenceSurface);
        let sampleRoot = root;
        let sampleList = list;
        let probe = null;
        let sampledPaint = null;
        let image = null;
        let backdrop = '';
        let referenceRootStyle = null;
        let referenceListStyle = null;
        let referenceContextStyle = null;
        let referenceContextImage = null;
        let referenceContextBackdrop = '';
        let referenceContextPaint = [0, 0, 0, 0];
        let referenceUsable = false;
        if (referenceRoot && referenceList) {
            const { probe: referenceProbe, paint: referencePaint } = readablePaintProbe(referenceRoot, referenceList);
            const referenceImage = surfaceImage(referenceRoot, referenceProbe);
            // Keep a descendant's own filter distinct from the shell's filter. Copying the
            // shell blur onto nested search/toolbars/heads applies the same blur twice.
            const referenceBackdrop = backdropFilterOf(referenceProbe) || backdropFilterOf(referenceList);
            const referenceRootBackdrop = backdropFilterOf(referenceRoot);
            referenceRootStyle = getComputedStyle(referenceRoot);
            referenceListStyle = getComputedStyle(referenceList);
            const referenceContext = referenceSurface?.contextSurface;
            if (referenceContext?.isConnected) {
                referenceContextStyle = getComputedStyle(referenceContext);
                referenceContextPaint = colorChannels(referenceContextStyle.backgroundColor);
                referenceContextImage = surfaceImage(referenceContext, referenceContext);
                referenceContextBackdrop = backdropFilterOf(referenceContext);
            }
            // Tiny translucent row fills alone do not constitute a material. A visible image,
            // real panel backing, or actual backdrop filter does. When the Select2 surface is
            // intentionally transparent, its actual containing drawer/dialog is still material.
            referenceUsable = referencePaint.some((color) => color[3] >= 0.9)
                || referenceImage.image !== 'none' || Boolean(referenceBackdrop)
                || Boolean(referenceRootBackdrop)
                || Boolean(referenceContextBackdrop)
                || referenceContextPaint[3] >= 0.9 || Boolean(referenceContextImage && referenceContextImage.image !== 'none');
            if (referenceUsable) {
                sampleRoot = referenceRoot;
                sampleList = referenceList;
                probe = referenceProbe;
                sampledPaint = referencePaint;
                image = referenceImage.image !== 'none' ? referenceImage : referenceContextImage;
                // The containing drawer's blur belongs to the picker shell. Do not copy it
                // onto nested search/toolbars; only a filter on the sampled results layer is local.
                backdrop = referenceBackdrop;
            }
        }
        if (!probe) {
            const sampled = readablePaintProbe(sampleRoot, sampleList);
            probe = sampled.probe;
            sampledPaint = sampled.paint;
        }
        backdrop ||= backdropFilterOf(probe) || backdropFilterOf(sampleList);
        // T2: probe an actual book row. A theme may paint the dropdown shell one colour and
        // the rows another; using the shell made the sticky headings look like a grey band
        // (user sample: heading rgb(236,236,234) vs row rgb(246,246,248)).
        try {
            if (referenceSurface?.cachedSnapshot) {
                lastMaterialCacheKey = referenceSurface.cacheKey || '';
                const cachedSnapshot = referenceSurface.cachedSnapshot;
                lastMaterialExtra = {
                    opaqueBase: cachedSnapshot.opaqueBase,
                    sharedHeadCover: cachedSnapshot.sharedHeadCover,
                    ordinaryHeadCover: cachedSnapshot.ordinaryHeadCover,
                    hasHostGlass: cachedSnapshot.hasHostGlass,
                    listBackground: cachedSnapshot.listBackground,
                    uncheckedSurface: cachedSnapshot.uncheckedSurface,
                };
                lastUncheckedSurface = cachedSnapshot.uncheckedSurface || null;
                if (cachedSnapshot.listBackground?.value) {
                    saved = {
                        applied: cachedSnapshot.listBackground.value,
                        value: list.style.getPropertyValue('background-color'),
                        priority: list.style.getPropertyPriority('background-color'),
                    };
                }
                applyDropdownMaterialSnapshot(root, list, cachedSnapshot, { opaqueShellBase });
                if (measuredLockHeight) {
                    setStyleIfChanged(root, '--wbo-dropdown-bg-lock-h', measuredLockHeight);
                    lastLockViewportHeight = measuredViewportHeight;
                }
                const materialReference = {
                    // WHY: warm reads need the same host paint evidence as the cold measurement.
                    ...cachedSnapshot.materialReference,
                    kind: 'host-material-cache', usable: true, cacheHit: true,
                    context: referenceSurface.context || null,
                };
                root._wboDropdownMaterialReference = materialReference;
                root._wboTypographyEpoch = (root._wboTypographyEpoch || 0) + 1;
                if (list && list !== root) list._wboTypographyEpoch = (list._wboTypographyEpoch || 0) + 1;
                const cssomFullSignature = cssomSheetSignature();
                lastCssomSignature = cssomFullSignature;
                cacheSurfaceRefresh(fastKey, {
                    ...cachedSnapshot,
                    materialCacheKey: lastMaterialCacheKey,
                    materialReference,
                    hasUsableMaterial: true,
                    externalFontSignature: lastExternalFontSignature,
                    externalPaintSignature: lastExternalPaintSignature,
                    cssomFullSignature,
                });
                onChange?.({ root, list, probe: list, surface: null, image: null, shellPaint: null, shellImage: null,
                    shellBackdrop: '', listBackdrop: '', shellInk: root.style.getPropertyValue('--wbo-dropdown-shell-ink'),
                    backdrop: '', referenceRoot: null, referenceList: null, referenceRootStyle: null, referenceListStyle: null,
                    hasUsableMaterial: true, referenceKind: 'host-material-cache', cacheHit: true });
                root._wboRefreshToolbarSurface?.();
                return;
            }
            const [paint, ...otherPaint] = sampledPaint || dropdownPaint(sampleRoot, probe);
            let nativeEditorShell = null;
            if (sampleRoot === root && root.dataset?.wboInstanceRole === 'editor') {
                // The scoped stylesheet is an output. Read the host shell before it can
                // turn a theme's real backdrop filter into our own fallback value.
                root.removeAttribute('data-wbo-instance-role');
                try {
                    nativeEditorShell = { paint: dropdownPaint(root, root)[0], image: surfaceImage(root, root), backdrop: backdropFilterOf(root) };
                } finally { root.setAttribute('data-wbo-instance-role', 'editor'); }
            }
            const sampledShellPaint = nativeEditorShell?.paint || dropdownPaint(sampleRoot, sampleRoot)[0] || [0, 0, 0, 0];
            let shellPaint = sampledShellPaint[3] > 0 ? sampledShellPaint : referenceContextPaint;
            const shellStyle = getComputedStyle(sampleRoot);
            const listStyle = getComputedStyle(sampleList);
            const listLayer = colorChannels(listStyle.backgroundColor);
            const listImage = surfaceImage(sampleList, probe);
            const rowStyle = probe !== sampleList ? getComputedStyle(probe) : null;
            const rowLayer = rowStyle ? colorChannels(rowStyle.backgroundColor) : [0, 0, 0, 0];
            const rowBgImage = rowStyle ? (rowStyle.backgroundImage || 'none') : 'none';
            const rowImage = rowStyle ? {
                image: rowBgImage,
                size: rowStyle.backgroundSize || 'auto',
                repeat: rowStyle.backgroundRepeat || 'repeat',
                position: rowStyle.backgroundPosition || '0% 0%',
                attachment: rowStyle.backgroundAttachment || 'scroll',
            } : { image: 'none', size: 'auto', repeat: 'repeat', position: '0% 0%', attachment: 'scroll' };
            image ||= surfaceImage(sampleRoot, probe);
            let shellImage = nativeEditorShell?.image || surfaceImage(sampleRoot, sampleRoot);
            let shellImageFromContext = false;
            if (shellImage.image === 'none' && referenceContextImage && referenceContextImage.image !== 'none') {
                shellImage = referenceContextImage;
                shellImageFromContext = true;
            }
            if (shellImageFromContext && referenceContextPaint[3] > 0) shellPaint = referenceContextPaint;
            let shellBackdrop = (nativeEditorShell ? nativeEditorShell.backdrop : backdropFilterOf(sampleRoot)) || referenceContextBackdrop;
            let listBackdrop = backdropFilterOf(sampleList);
            // A host reference without blur must not erase the target dropdown's own sampled glass.
            const targetRootBackdrop = backdropFilterOf(root);
            const targetListBackdrop = backdropFilterOf(list);
            if (!shellBackdrop && targetRootBackdrop) shellBackdrop = targetRootBackdrop;
            if (!listBackdrop && targetListBackdrop) listBackdrop = targetListBackdrop;
            if (!backdrop && (targetRootBackdrop || targetListBackdrop)) backdrop = targetRootBackdrop || targetListBackdrop;
            const headLayer = listLayer[3] > 0 ? listLayer : rowLayer[3] > 0 ? rowLayer : [0, 0, 0, 0];
            const headImage = listImage.image !== 'none' ? listImage : rowImage.image !== 'none' ? rowImage : shellImage;
            const rootBodyToken = bodyInk(referenceContextStyle);
            const docBodyToken = bodyInk(globalThis.document?.documentElement && getComputedStyle(document.documentElement));
            const contextColorChannels = colorChannels(referenceContextStyle?.color || '');
            const hostInk = [rootBodyToken, bodyInk(shellStyle), docBodyToken, contextColorChannels].find(c => c[3]);
            const hostDarkBodyInk = hostInk && luminance(hostInk) < 0.35 ? hostInk : null;
            const ownBackdropOnSample = Boolean((nativeEditorShell ? nativeEditorShell.backdrop : backdropFilterOf(sampleRoot)) || targetRootBackdrop);
            const ownImageOnSample = Boolean((nativeEditorShell ? nativeEditorShell.image?.image : surfaceImage(sampleRoot, sampleRoot).image) !== 'none');
            const daytimeFrostedOverride = Boolean(
                referenceContextStyle
                && referenceContextBackdrop
                && referenceContextPaint[3] > 0
                && luminance(referenceContextPaint) > 0.45
                && hostDarkBodyInk
                && !ownBackdropOnSample
                && !ownImageOnSample
                && (sampledShellPaint[3] === 0 || luminance(sampledShellPaint) < 0.2),
            );
            let surface = paint;
            let readableSurface = surface;
            if (daytimeFrostedOverride) {
                shellPaint = referenceContextPaint;
                shellBackdrop = referenceContextBackdrop;
                surface = referenceContextPaint;
                readableSurface = opaqueShellPaint(referenceContextPaint, referenceContextStyle);
                if (!backdrop) backdrop = referenceContextBackdrop;
            }
            const shellForeground = daytimeFrostedOverride
                ? hostDarkBodyInk
                : colorChannels(shellImageFromContext && referenceContextStyle
                    ? referenceContextStyle.color : shellStyle.color);
            const probeStyle = getComputedStyle(probe);
            const glass = hasGlassBlur(probe) || hasGlassBlur(sampleList) || hasGlassBlur(sampleRoot, shellBackdrop);
            let pendingListBg = null;
            if (referenceUsable) {
                // Keep host shell, list, and row layers distinct. Use a composite only for ink
                // contrast; never bake that composite back into a transparent host results list.
                if (shellImageFromContext && referenceContextPaint[3] > 0
                    && listLayer[3] === 0 && rowLayer[3] === 0) {
                    // A drawer-owned texture paints the open shell beneath transparent rows.
                    // Pair its own base color and foreground for contrast instead of the
                    // unrelated default .select2-dropdown color underneath the image.
                    surface = shellPaint;
                    readableSurface = shellPaint;
                } else if (surface[3] < 1) readableSurface = opaqueShellPaint(surface, probeStyle);
            } else if (paint[3] < 1 && glass) {
                // G1: preserve the theme's translucent blurred material. Only compensate when
                // the resulting foreground is unreadable against that same layer.
                const fg = colorChannels(probeStyle.color);
                // Transparent list paint is not black: place it over the same opaque host shell
                // backing used for readability compensation before measuring contrast.
                const effectivePaint = opaqueShellPaint(
                    paint[3] > 0 ? composite(paint, opaqueShellPaint(shellPaint, shellStyle)) : opaqueShellPaint(shellPaint, shellStyle),
                    probeStyle,
                );
                const effectiveForeground = composite(fg, effectivePaint);
                const levels = [luminance(effectivePaint), luminance(effectiveForeground)];
                const contrast = (Math.max(...levels) + .05) / (Math.min(...levels) + .05);
                if (contrast < 4.5) {
                    surface = opaqueShellPaint(paint, probeStyle);
                    readableSurface = surface;
                    pendingListBg = cssRgb(surface);
                }
            } else if (paint[3] < 1 || otherPaint.some((color) => color[3] < 1)) {
                surface = opaqueShellPaint(paint, probeStyle);
                readableSurface = surface;
                pendingListBg = cssRgb(surface);
            }
            // A desktop editor theme can paint only the results, leaving its controls over the
            // underlying host toolbar. Use the existing results color behind that bare shell.
            const sampledHostShellPaint = shellPaint;
            if (root.dataset?.wboInstanceRole === 'editor' && shellPaint[3] === 0 && (pendingListBg || headLayer[3] > 0)
                && !shellBackdrop && !glass && shellImage.image === 'none' && surface[3] === 1) shellPaint = surface;
            const translucentSharedHeadHost = ['editor', 'character-extra-desktop'].includes(root.dataset?.wboInstanceRole)
                && (glass || Boolean(shellBackdrop || listBackdrop || backdrop)
                    || (sampledHostShellPaint[3] < 1 && listLayer[3] < 1 && rowLayer[3] < 1));
            const shellEffectivePaint = opaqueShellPaint(shellPaint, shellStyle);
            const shellLevels = [luminance(shellEffectivePaint), luminance(shellForeground)];
            const shellContrast = (Math.max(...shellLevels) + .05) / (Math.min(...shellLevels) + .05);
            // WHY: borrowed theme probes provide paint, but the live dropdown owns the actual controls.
            const uncheckedMaterial = uncheckedControlMaterial(list, sampleList === list ? probe : visiblePaintProbe(list), surface);
            lastUncheckedSurface = Array.isArray(surface) ? [...surface] : lastUncheckedSurface;
            const bodyNoBlur = Boolean(globalThis.document?.body?.classList?.contains('no-blur'));
            const targetHasMeasuredBlur = [root, probe, list]
                .some((node) => node && /blur\(/.test(backdropFilterOf(node)));
            const hasEffectiveGlassBlur = glass && (!bodyNoBlur || targetHasMeasuredBlur);
            const allowGlass = (!bodyNoBlur || targetHasMeasuredBlur)
                && !globalThis.matchMedia?.('(prefers-reduced-transparency: reduce)')?.matches
                && !globalThis.CSS?.supports?.('-webkit-touch-callout', 'none');
            // WHY: A gradient can be transparent at every stop. Only proven opaque artwork replaces the backing.
            const stops = splitBackgroundImageColors(shellImage.image);
            const hasOpaqueShellImage = Boolean(stops?.length && stops.every(stop => stop[3] >= 1));
            const isDropdown = !root.matches?.('.wbo-modal:not(.wbo-mp-popover)');
            if (isDropdown && allowGlass && !hasOpaqueShellImage && shellPaint[3] < 1) {
                const dark = luminance(shellEffectivePaint) < 0.179;
                const alpha = Math.max(dark ? 0.82 : 0.86, Math.min(dark ? 0.88 : 0.92, shellPaint[3]));
                // WHY: Raising the opacity of a white glint over dark glass would turn it into a light shell.
                const rgb = shellPaint[3] > 0 && (luminance(shellPaint) < 0.179) === dark ? shellPaint : shellEffectivePaint;
                shellPaint = [...rgb.slice(0, 3), alpha];
            }
            const sampledShellPaintForCallback = shellPaint;
            if (!hasEffectiveGlassBlur && shellPaint[3] < 0.55 && !hasOpaqueShellImage) {
                shellPaint = opaqueShellPaint(shellPaint, shellStyle);
                if (surface[3] < 0.55) surface = opaqueShellPaint(surface, probeStyle);
            }
            const finalShellEffectivePaint = opaqueShellPaint(shellPaint, shellStyle);
            const finalSampledTone = luminance(finalShellEffectivePaint) < 0.179 ? 'dark' : 'light';
            const finalVisibleSurface = surface[3] >= 0.99
                ? surface
                : surface[3] > 0
                    ? composite(surface, finalShellEffectivePaint)
                    : finalShellEffectivePaint;
            if (daytimeFrostedOverride || !referenceUsable) {
                readableSurface = finalVisibleSurface;
            }
            const finalShellInk = resolveHighContrastInk(
                daytimeFrostedOverride ? [hostDarkBodyInk, shellForeground, docBodyToken] : [shellForeground],
                finalShellEffectivePaint,
                Math.max(3, inkContrastFloor),
            );
            const headBaseLayer = translucentSharedHeadHost
                ? (listLayer[3] > 0 && listLayer[3] < 0.9 ? listLayer : [0, 0, 0, 0])
                : headLayer;
            const hasHostGlass = Boolean(shellBackdrop || listBackdrop || backdrop);
            const blocksOpaqueHeadCover = hasHostGlass || translucentSharedHeadHost;
            const ordinaryHeadCover = isOrdinaryMobileEditorPicker(root, list)
                ? cssRgb(composite(headLayer, finalShellEffectivePaint)) : null;
            const sharedHeadCover = blocksOpaqueHeadCover ? null : cssRgb(composite(headLayer, shellEffectivePaint));
            const rowBackdrop = probe !== sampleList ? backdropFilterOf(probe) : '';
            const cappedShellBackdrop = capDropdownBackdrop(shellBackdrop) || 'none';
            const innerBackdrop = {
                value: backdrop || '',
                apply: Boolean(backdrop && !capDropdownBackdrop(shellBackdrop)),
            };
            const sources = [];
            for (let node = probe; node; node = node.parentElement) {
                const style = getComputedStyle(node);
                const sourceImage = typeof style.backgroundImage === 'string' ? style.backgroundImage : 'none';
                if (colorChannels(style.backgroundColor)[3] || sourceImage !== 'none') {
                    sources.push({ node: `${node.tagName}.${node.className}`, color: style.backgroundColor,
                        image: sourceImage === 'none' ? 'none' : sourceImage.includes('gradient(') ? 'gradient' : 'image' });
                }
                if (node === sampleRoot || backgroundColors(style).every(color => color[3] === 1)) break;
            }
            const foregroundStyle = getComputedStyle(probe);
            const textFill = foregroundStyle.webkitTextFillColor
                || (typeof foregroundStyle.getPropertyValue === 'function' ? foregroundStyle.getPropertyValue('-webkit-text-fill-color') : '');
            const textFillChannels = colorChannels(textFill || '');
            const foreground = textFillChannels[3] > 0 ? textFillChannels : colorChannels(foregroundStyle.color);
            const foregroundSource = textFillChannels[3] > 0 ? '-webkit-text-fill-color' : 'color';
            const levels = [luminance(readableSurface), luminance(foreground)];
            const contrast = (Math.max(...levels) + .05) / (Math.min(...levels) + .05);
            const tintReference = panelColorReference(foregroundStyle);
            const needsGlassBacking = Boolean(root.matches?.('.wbo-mp-popover') && referenceUsable && glass && shellPaint[3] < 1);
            const contrastLayers = [
                // The picker is rendered under body, so the reference drawer is not an
                // ancestor layer. Mirror the one shell paint actually drawn by the picker;
                // when the host shell is transparent, shellPaint already falls back to its
                // context's paint. Its image fallback is likewise captured by shellImage.
                { color: shellPaint, image: shellImage.image },
                { color: listLayer, image: listImage.image },
                ...(rowStyle ? [{ color: rowLayer, image: rowBgImage }] : []),
            ];
            const backingPlan = needsGlassBacking ? glassContrastBacking(foreground, inkContrastFloor, contrastLayers) : null;
            const canApplyGlassBacking = Boolean(backingPlan?.color && root.matches?.('.wbo-mp-popover'));
            const backingContrast = backingPlan?.minimumContrast ?? contrast;
            const finalInkCandidates = daytimeFrostedOverride
                ? [hostDarkBodyInk, foreground, contextColorChannels, docBodyToken]
                : [foreground];
            const ink = canApplyGlassBacking || (backingPlan && backingPlan.minimumContrast >= inkContrastFloor)
                ? cssInkColor(foreground)
                : resolveHighContrastInk(finalInkCandidates, daytimeFrostedOverride ? finalVisibleSurface : readableSurface, inkContrastFloor);
            const comparisonBaseEstimated = surface[3] < 1 || Boolean(backdrop) || image?.image !== 'none';
            const contrastReference = {
                comparisonBase: readableSurface[3] < 1 ? cssRgba(readableSurface) : cssRgb(readableSurface),
                comparisonBaseEstimated,
                cssTint: tintReference.cssTint,
                cssTintProperty: tintReference.property,
                foreground: cssRgba(foreground), foregroundSource,
                estimated: comparisonBaseEstimated || Boolean(backingPlan?.estimated || backingPlan?.bounded),
                actualBackdropSampled: false,
                candidateBounded: Boolean(backingPlan?.bounded),
                backing: canApplyGlassBacking ? { color: backingPlan.color, alpha: Number(backingPlan.alpha.toFixed(3)) } : null,
                minimumContrastEstimate: Number(backingContrast.toFixed(2)),
            };
            const surfaceSource = sources.find((source) => source.color !== 'rgba(0, 0, 0, 0)' || source.image !== 'none') || null;
            const materialReference = {
                kind: referenceUsable ? (referenceSurface?.kind || 'host-dropdown') : (referenceSurface ? 'host-unavailable' : 'target'),
                usable: referenceUsable,
                hostContext: referenceSurface?.context || null,
                backgroundColor: referenceRootStyle?.backgroundColor || null,
                backgroundImage: referenceRootStyle?.backgroundImage || 'none',
                backgroundAttachment: referenceRootStyle?.backgroundAttachment || 'scroll',
                listBackgroundColor: referenceListStyle?.backgroundColor || null,
                listBackgroundImage: referenceListStyle?.backgroundImage || 'none',
                listBackgroundAttachment: referenceListStyle?.backgroundAttachment || 'scroll',
                shellBackdrop: referenceRootStyle?.backdropFilter || 'none',
                rowBackdrop: referenceListStyle?.backdropFilter || 'none',
                contrastReference,
            };
            const isMpPopover = Boolean(root.matches?.('.wbo-mp-popover'));
            const hasArtwork = isMpPopover && [shellImage, listImage, rowImage, image].some((layer) => layer?.image && layer.image !== 'none');
            const fixedHostTexture = [image, shellImage, listImage, rowImage, headImage]
                .some(layer => layer?.image !== 'none' && String(layer?.attachment || '').split(',').some(value => value.trim() === 'fixed'));
            const cssomFullSignature = cssomSheetSignature();

            // WRITE PHASE: single batched pass of DOM mutations with zero interleaved layout reads.
            if (pendingListBg) {
                saved = { applied: pendingListBg, value: list.style.getPropertyValue('background-color'), priority: list.style.getPropertyPriority('background-color') };
                list.style.setProperty('background-color', pendingListBg, 'important');
            }
            if (measuredLockHeight) {
                setStyleIfChanged(root, '--wbo-dropdown-bg-lock-h', measuredLockHeight);
                lastLockViewportHeight = measuredViewportHeight;
            }
            if (uncheckedMaterial.detected || !root._wboUncheckedDetected) applyUnchecked(uncheckedMaterial);
            root.dataset.wboSampledTone = finalSampledTone;
            setStyleIfChanged(root, '--wbo-dropdown-base', surface[3] < 1 ? cssRgba(surface) : cssRgb(surface));
            setStyleIfChanged(root, '--wbo-dropdown-shell-base', shellPaint[3] < 1 ? cssRgba(shellPaint) : cssRgb(shellPaint));
            // Exclusion editors can request the sampled shell composited to an opaque RGB paint.
            // The original sampled texture and alpha variables remain untouched for other popover modes.
            if (opaqueShellBase) setStyleIfChanged(root, '--wbo-dropdown-shell-opaque-base', cssRgb(shellEffectivePaint));
            else removeStyleIfPresent(root, '--wbo-dropdown-shell-opaque-base');
            setStyleIfChanged(root, '--wbo-dropdown-list-layer', listLayer[3] < 1 ? cssRgba(listLayer) : cssRgb(listLayer));
            setStyleIfChanged(root, '--wbo-dropdown-list-image', listImage.image);
            setStyleIfChanged(root, '--wbo-dropdown-list-image-size', listImage.size);
            setStyleIfChanged(root, '--wbo-dropdown-list-image-repeat', listImage.repeat);
            setStyleIfChanged(root, '--wbo-dropdown-list-image-position', listImage.position);
            setStyleIfChanged(root, '--wbo-dropdown-list-image-attachment', listImage.attachment);
            setStyleIfChanged(root, '--wbo-dropdown-row-base', rowLayer[3] < 1 ? cssRgba(rowLayer) : cssRgb(rowLayer));
            setStyleIfChanged(root, '--wbo-dropdown-row-image', rowImage.image);
            setStyleIfChanged(root, '--wbo-dropdown-row-image-size', rowImage.size);
            setStyleIfChanged(root, '--wbo-dropdown-row-image-repeat', rowImage.repeat);
            setStyleIfChanged(root, '--wbo-dropdown-row-image-position', rowImage.position);
            setStyleIfChanged(root, '--wbo-dropdown-row-image-attachment', rowImage.attachment);
            setStyleIfChanged(root, '--wbo-dropdown-head-base', headBaseLayer[3] < 1 ? cssRgba(headBaseLayer) : cssRgb(headBaseLayer));
            if (ordinaryHeadCover) {
                setStyleIfChanged(root, '--wbo-shared-head-cover', ordinaryHeadCover);
            } else if (!blocksOpaqueHeadCover && (list.id === 'wbo-pop-list' || ['editor', 'character-extra-desktop'].includes(root.dataset?.wboInstanceRole))) {
                // WHY: Sticky group headers in extra-worldbook and shared pickers must paint an
                // opaque cover so scrolling row titles never bleed through behind the group title bar.
                setStyleIfChanged(root, '--wbo-shared-head-cover', sharedHeadCover);
            } else removeStyleIfPresent(root, '--wbo-shared-head-cover');
            if (headImage?.image && headImage.image !== 'none') setStyleIfChanged(root, '--wbo-dropdown-head-image', headImage.image);
            else root.style.removeProperty('--wbo-dropdown-head-image');
            setStyleIfChanged(root, '--wbo-dropdown-head-image-size', headImage?.size || 'auto');
            setStyleIfChanged(root, '--wbo-dropdown-head-image-repeat', headImage?.repeat || 'repeat');
            setStyleIfChanged(root, '--wbo-dropdown-head-image-position', headImage?.position || '0% 0%');
            setStyleIfChanged(root, '--wbo-dropdown-head-image-attachment', headImage?.attachment || 'scroll');
            setStyleIfChanged(root, '--wbo-dropdown-head-backdrop', listBackdrop || rowBackdrop || 'none');
            setStyleIfChanged(root, '--wbo-dropdown-shell-ink', finalShellInk);
            setStyleIfChanged(root, '--wbo-dropdown-shell-backdrop', cappedShellBackdrop);
            setStyleIfChanged(root, '--wbo-dropdown-list-backdrop', listBackdrop || 'none');
            if (backdrop) setStyleIfChanged(root, '--wbo-dropdown-backdrop', backdrop);
            else removeStyleIfPresent(root, '--wbo-dropdown-backdrop');
            // Keep frosted glass single-layer: when the outer dropdown shell already carries a
            // backdrop-filter, do not stack a second nested blur pass on inner search/filter bars.
            applyInnerBackdropEls(root, innerBackdrop);
            root._wboDropdownSurfaceImage = { ...image };
            root._wboDropdownShellImage = { ...shellImage };
            setStyleIfChanged(root, '--wbo-dropdown-shell-image', shellImage.image);
            setStyleIfChanged(root, '--wbo-dropdown-shell-image-size', shellImage.size);
            setStyleIfChanged(root, '--wbo-dropdown-shell-image-repeat', shellImage.repeat);
            setStyleIfChanged(root, '--wbo-dropdown-shell-image-position', shellImage.position);
            setStyleIfChanged(root, '--wbo-dropdown-shell-image-attachment', shellImage.attachment);
            setStyleIfChanged(root, '--wbo-dropdown-image', image.image);
            setStyleIfChanged(root, '--wbo-dropdown-image-size', image.size);
            setStyleIfChanged(root, '--wbo-dropdown-image-repeat', image.repeat);
            setStyleIfChanged(root, '--wbo-dropdown-image-position', image.position);
            setStyleIfChanged(root, '--wbo-dropdown-image-attachment', image.attachment);
            if (isMpPopover) {
                if (hasArtwork) root.setAttribute('data-wbo-artwork-star', '');
                else root.removeAttribute('data-wbo-artwork-star');
            }
            if (fixedHostTexture) root.setAttribute('data-wbo-fixed-host-texture', '');
            else root.removeAttribute('data-wbo-fixed-host-texture');
            root._wboDropdownPanelSource = sources;
            if (canApplyGlassBacking) {
                root.setAttribute('data-wbo-contrast-backing', '');
                setStyleIfChanged(root, '--wbo-dropdown-contrast-backing', backingPlan.color);
            } else {
                root.removeAttribute('data-wbo-contrast-backing');
                removeStyleIfPresent(root, '--wbo-dropdown-contrast-backing');
            }
            setStyleIfChanged(root, '--wbo-dropdown-ink', ink);
            root._wboDropdownContrastReference = contrastReference;
            root._wboDropdownSurfaceSource = surfaceSource;
            root._wboDropdownMaterialReference = materialReference;
            root._wboTypographyEpoch = (root._wboTypographyEpoch || 0) + 1;
            if (list && list !== root) list._wboTypographyEpoch = (list._wboTypographyEpoch || 0) + 1;
            lastCssomSignature = cssomFullSignature;
            const listBackground = saved ? {
                value: list.style.getPropertyValue('background-color'),
                priority: list.style.getPropertyPriority('background-color') || 'important',
            } : null;
            const snapshotExtra = {
                opaqueBase: cssRgb(shellEffectivePaint),
                sharedHeadCover,
                ordinaryHeadCover,
                hasHostGlass: blocksOpaqueHeadCover,
                uncheckedSurface: lastUncheckedSurface,
                listBackground,
                innerBackdrop,
                surfaceImage: { ...image },
                shellImage: { ...shellImage },
                panelSource: sources,
                contrastReference,
                surfaceSource,
                materialReference,
                hasUsableMaterial: referenceUsable,
                externalFontSignature: lastExternalFontSignature,
                externalPaintSignature: lastExternalPaintSignature,
                cssomFullSignature,
                materialCacheKey: referenceSurface?.cacheKey || '',
            };
            const fullSnapshot = captureDropdownMaterialSnapshot(root, {
                ...snapshotExtra,
                uncheckedDetected: root._wboUncheckedDetected === true,
            });
            if (referenceSurface?.cacheKey) {
                lastMaterialCacheKey = referenceSurface.cacheKey;
                lastMaterialExtra = {
                    opaqueBase: snapshotExtra.opaqueBase,
                    sharedHeadCover,
                    ordinaryHeadCover,
                    hasHostGlass: blocksOpaqueHeadCover,
                    uncheckedSurface: lastUncheckedSurface,
                    listBackground,
                };
                cacheDropdownMaterial(referenceSurface.cacheKey, fullSnapshot);
            }
            cacheSurfaceRefresh(fastKey, fullSnapshot);
            onChange?.({ root, list, probe, surface, image, shellPaint, sampledShellPaint: sampledShellPaintForCallback, shellImage, shellBackdrop, listBackdrop, shellInk: finalShellInk, backdrop, referenceRoot: referenceUsable ? referenceRoot : null,
                referenceList: referenceUsable ? referenceList : null, referenceRootStyle, referenceListStyle,
                hasUsableMaterial: referenceUsable, referenceKind: materialReference.kind, cacheHit: false });
            root._wboRefreshToolbarSurface?.();
        } finally {
            referenceSurface?.dispose?.();
        }
    };
    const checked = new Set();
    const applyUnchecked = material => {
        for (const name of ['before', 'after', 'control']) {
            const attribute = 'data-wbo-unchecked-' + name;
            if (material[name] && !root.hasAttribute(attribute)) root.setAttribute(attribute, '');
            else if (!material[name] && root.hasAttribute(attribute)) root.removeAttribute(attribute);
        }
        const prop = '--wbo-dropdown-control-outline';
        if (material.color) setStyleIfChanged(root, prop, material.color);
        else removeStyleIfPresent(root, prop);
        // Protected CSS targets both states. Keep its outline transparent on checked rows only.
        const selected = material.color && root.matches?.('.select2-dropdown')
            ? new Set(list.querySelectorAll('[aria-selected="true"], input[type="checkbox"]:checked, [role="checkbox"][aria-checked="true"]')) : new Set();
        for (const el of checked) if (!selected.has(el)) { el.style.removeProperty(prop); checked.delete(el); }
        for (const el of selected) if (!checked.has(el) && !el.style.getPropertyValue(prop)) {
            el.style.setProperty(prop, 'transparent');
            checked.add(el);
        }
        root._wboUncheckedDetected = material.detected;
    };
    const recheckUncheckedControls = () => {
        if (!root.isConnected || disposed) return false;
        const material = uncheckedControlMaterial(list, visiblePaintProbe(list), lastUncheckedSurface || [0, 0, 0, 0]);
        applyUnchecked(material);
        getSurfaceRefreshCacheMap()?.delete(lastRefreshKey);
        if (lastMaterialCacheKey) cacheDropdownMaterial(lastMaterialCacheKey, captureDropdownMaterialSnapshot(root, {
                materialReference: root._wboDropdownMaterialReference,
                contrastReference: root._wboDropdownContrastReference,
                ...(lastMaterialExtra || {}),
                uncheckedDetected: material.detected,
                uncheckedSurface: lastUncheckedSurface,
        }));
        return material.detected;
    };
    let uncheckedFrame = null, disposed = false;
    root._wboRecheckUncheckedControls = recheckUncheckedControls;
    const scheduleUnchecked = root._wboScheduleUnchecked = () => {
        if (disposed || uncheckedFrame !== null) return;
        root._wboUncheckedDetected = false;
        getSurfaceRefreshCacheMap()?.delete(lastRefreshKey);
        if (lastMaterialCacheKey) dropdownMaterialCache.delete(lastMaterialCacheKey);
        uncheckedFrame = requestAnimationFrame(() => { uncheckedFrame = null; recheckUncheckedControls(); });
    };
    list.addEventListener?.('change', scheduleUnchecked);
    if (!deferInitialRefresh) refresh();
    const rootPaintSignature = () => {
        let attributes = [];
        if (typeof root.getAttributeNames === 'function') {
            attributes = root.getAttributeNames().map(name => [name, root.getAttribute(name)]);
        } else if (root.attributes && typeof root.attributes[Symbol.iterator] === 'function') {
            attributes = [...root.attributes].map(attribute => [attribute.name, attribute.value]);
        } else if (root._attrs instanceof Map) {
            attributes = [...root._attrs.entries()];
        }
        const identity = attributes.filter(([name]) => name === 'class' || name.startsWith('data-'))
            .map(([name, value]) => `${name}:${value}`).join('|');
        return [identity,
            ...['background-color', 'background-image', 'background-size', 'background-repeat', 'background-position', 'background-attachment',
                'color', 'opacity', 'backdrop-filter', '-webkit-backdrop-filter']
                .map((property) => `${property}:${root.style.getPropertyValue(property)}!${root.style.getPropertyPriority(property)}`),
        ].join('|');
    };
    let lastRootPaintSignature = rootPaintSignature();
    let refreshFrame = null;
    let pendingForceRefresh = false, foreground;
    const scheduleRefresh = (opts) => {
        if (opts?.force) pendingForceRefresh = true;
        if (refreshFrame !== null || foreground?.paused) return;
        refreshFrame = globalThis.requestAnimationFrame(() => {
            if (foreground?.paused) { refreshFrame = null; return; }
            const forceNow = pendingForceRefresh;
            pendingForceRefresh = false;
            refreshFrame = null;
            if (disposed || !root.isConnected) {
                dispose();
                return;
            }
            refresh({ force: forceNow });
            if (forceNow && root.matches?.('.select2-dropdown')) recheckUncheckedControls();
            // Theme changes can resize sticky heads without changing list children.
            list?._wboScheduleScrollAffordance?.();
        });
    };
    const mutationTouchesStyleOrLink = (record) => {
        const isStyleOrLink = (node) => {
            const element = node?.nodeType === 1 ? node : node?.parentElement;
            if (!element) return false;
            const tag = String(element.tagName || '').toUpperCase();
            if (tag === 'STYLE' || tag === 'LINK') return true;
            try { return Boolean(element.querySelector?.('style, link')); } catch { return false; }
        };
        if (isStyleOrLink(record.target)) return true;
        if (record.type !== 'childList') return false;
        return [...(record.addedNodes || []), ...(record.removedNodes || [])].some(isStyleOrLink);
    };
    const headContains = (node) => {
        const head = document.head;
        if (!head || !node) return false;
        return node === head || Boolean(head.contains?.(node));
    };
    const observer = observe ? new MutationObserver((records) => {
        if (disposed || !root.isConnected) {
            dispose();
            return;
        }
        const rootPaintChanged = records.some((record) => record.target === root)
            && rootPaintSignature() !== lastRootPaintSignature;
        if (rootPaintChanged) lastRootPaintSignature = rootPaintSignature();
        const headPaintChanged = records.some((record) => headContains(record.target) && mutationTouchesStyleOrLink(record));
        const externalPaintChanged = records.some((record) => record.type === 'attributes' && record.target !== root && !headContains(record.target));
        if (headPaintChanged) {
            markCssomSignatureDirty();
            clearDropdownMaterialCache();
        }
        if (rootPaintChanged || headPaintChanged || externalPaintChanged) scheduleRefresh({ force: true });
        if (headPaintChanged || externalPaintChanged) armExternalPaintProbe();
    }) : null;
    for (const node of [document.documentElement, document.body]) {
        if (node !== root && node !== list) observer?.observe(node, { attributes: true, attributeFilter: ['class', 'style'] });
    }
    const surfaceParent = root.parentElement;
    if (surfaceParent && surfaceParent !== root && surfaceParent !== document.head) {
        if (surfaceParent === document.body || surfaceParent === document.documentElement) observer?.observe(surfaceParent, { attributes: true, attributeFilter: ['class', 'style'], childList: true });
        else observer?.observe(surfaceParent, { childList: true });
    }
    observer?.observe(root, { attributes: true });
    if (document.head) observer?.observe(document.head, { childList: true, attributes: true, attributeFilter: ['href', 'disabled', 'media'], subtree: true });
    const externalProbeEnabled = observe && typeof reference === 'function';
    let externalProbeTimer = null, externalProbeGeneration = 0;
    const externalProbeDelays = [0, 350, 1500, 5000];
    const stopExternalProbe = () => {
        externalProbeGeneration++;
        if (externalProbeTimer !== null) globalThis.clearTimeout(externalProbeTimer);
        externalProbeTimer = null;
    };
    const canProbe = () => !foreground?.paused && !disposed && root.isConnected && !document.hidden
        && (!document.visibilityState || document.visibilityState === 'visible')
        && !root.hidden && root.style?.display !== 'none'
        && (!root.dataset?.wboPalette || root.dataset.wboPalette === 'host');
    const checkExternalPaint = () => {
        if (disposed || !root.isConnected) {
            dispose();
            return;
        }
        if (globalThis.document?.hidden) return;
        if (globalThis.document?.visibilityState && globalThis.document.visibilityState !== 'visible') return;
        if (root.hidden || root.style?.display === 'none') return;
        if (root.dataset?.wboPalette && root.dataset.wboPalette !== 'host') return;
        const fontChanged = fontSource ? externalFontSignature() !== lastExternalFontSignature : false;
        if (fontChanged) scheduleRefresh({ force: true });
        const nextCssom = cssomSheetSignature({ forceRescan: true });
        if (!fontChanged && nextCssom === lastCssomSignature) return;
        lastCssomSignature = nextCssom;
        let surface = null;
        try { surface = reference(); } catch { /* a missing host reference is not fatal */ }
        if (!surface?.root || !surface?.list) { surface?.dispose?.(); return; }
        let next = '';
        try { next = externalPaintSignature(surface); } catch { /* retain the last good signature */ }
        try { surface.dispose?.(); } catch { /* ignore */ }
        if (next && next !== lastExternalPaintSignature) {
            lastExternalPaintSignature = next;
            scheduleRefresh({ force: true });
        }
    };
    // CSSOM edits can bypass DOM mutation records. Sample a bounded number
    // of times after real paint/focus/open events; never poll indefinitely.
    function armExternalPaintProbe() {
        if (!externalProbeEnabled) return;
        stopExternalProbe();
        if (!root.isConnected) { dispose(); return; }
        if (!canProbe()) return;
        const generation = externalProbeGeneration;
        let index = 0;
        const next = () => {
            if (generation !== externalProbeGeneration || !canProbe()) return;
            if (index >= externalProbeDelays.length) return;
            externalProbeTimer = globalThis.setTimeout(() => {
                externalProbeTimer = null;
                if (generation !== externalProbeGeneration) return;
                if (!root.isConnected) { dispose(); return; }
                if (!canProbe()) return;
                checkExternalPaint();
                next();
            }, externalProbeDelays[index++]);
        };
        next();
    }
    if (observe) foreground = bindForegroundResume(() => {
        if (pendingForceRefresh) scheduleRefresh();
        armExternalPaintProbe();
    }, stopExternalProbe);
    if (externalProbeEnabled) {
        document.addEventListener?.('focusin', armExternalPaintProbe, { passive: true });
        globalThis.addEventListener?.('focus', armExternalPaintProbe, { passive: true });
        document.head?.addEventListener?.('load', armExternalPaintProbe, true);
    }
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        activeDropdownSurfaces.delete(dispose);
        if (root && typeof root === 'object' && dropdownSurfaceDisposers.get(root) === dispose) {
            dropdownSurfaceDisposers.delete(root);
        }
        observer?.disconnect();
        foreground?.dispose();
        stopExternalProbe();
        if (externalProbeEnabled) {
            document.removeEventListener?.('focusin', armExternalPaintProbe);
            globalThis.removeEventListener?.('focus', armExternalPaintProbe);
            document.head?.removeEventListener?.('load', armExternalPaintProbe, true);
        }
        if (refreshFrame !== null) globalThis.cancelAnimationFrame(refreshFrame);
        typographyCache.delete(root);
        if (list) typographyCache.delete(list);
        delete root._wboTypographyEpoch;
        if (list && list !== root) delete list._wboTypographyEpoch;
        restore();
        root.style.removeProperty('--wbo-dropdown-base');
        root.style.removeProperty('--wbo-picker-font');
        root.removeAttribute('data-wbo-picker-font-follow');
        root.style.removeProperty('--wbo-dropdown-control-outline');
        if (uncheckedFrame !== null) globalThis.cancelAnimationFrame?.(uncheckedFrame);
        list.removeEventListener?.('change', scheduleUnchecked);
        for (const el of checked) el.style.removeProperty('--wbo-dropdown-control-outline');
        checked.clear();
        delete root._wboScheduleUnchecked;
        delete root._wboRecheckUncheckedControls;
        delete root._wboUncheckedDetected;
        root.removeAttribute('data-wbo-unchecked-before');
        root.removeAttribute('data-wbo-unchecked-after');
        root.removeAttribute('data-wbo-unchecked-control');
        root.style.removeProperty('--wbo-dropdown-shell-base');
        root.style.removeProperty('--wbo-dropdown-shell-opaque-base');
        root.style.removeProperty('--wbo-dropdown-bg-lock-h');
        root.style.removeProperty('--wbo-dropdown-list-layer');
        root.style.removeProperty('--wbo-dropdown-list-image');
        root.style.removeProperty('--wbo-dropdown-list-image-size');
        root.style.removeProperty('--wbo-dropdown-list-image-repeat');
        root.style.removeProperty('--wbo-dropdown-list-image-position');
        root.style.removeProperty('--wbo-dropdown-list-image-attachment');
        root.style.removeProperty('--wbo-dropdown-row-base');
        root.style.removeProperty('--wbo-dropdown-row-image');
        root.style.removeProperty('--wbo-dropdown-row-image-size');
        root.style.removeProperty('--wbo-dropdown-row-image-repeat');
        root.style.removeProperty('--wbo-dropdown-row-image-position');
        root.style.removeProperty('--wbo-dropdown-row-image-attachment');
        root.style.removeProperty('--wbo-dropdown-head-base');
        root.style.removeProperty('--wbo-shared-head-cover');
        root.style.removeProperty('--wbo-dropdown-head-image');
        root.style.removeProperty('--wbo-dropdown-head-image-size');
        root.style.removeProperty('--wbo-dropdown-head-image-repeat');
        root.style.removeProperty('--wbo-dropdown-head-image-position');
        root.style.removeProperty('--wbo-dropdown-head-image-attachment');
        root.style.removeProperty('--wbo-dropdown-head-backdrop');
        root.style.removeProperty('--wbo-dropdown-shell-ink');
        root.style.removeProperty('--wbo-dropdown-shell-backdrop');
        root.style.removeProperty('--wbo-dropdown-list-backdrop');
        root.style.removeProperty('--wbo-dropdown-shell-image');
        root.style.removeProperty('--wbo-dropdown-shell-image-size');
        root.style.removeProperty('--wbo-dropdown-shell-image-repeat');
        root.style.removeProperty('--wbo-dropdown-shell-image-position');
        root.style.removeProperty('--wbo-dropdown-shell-image-attachment');
        root.removeAttribute('data-wbo-fixed-host-texture');
        root.removeAttribute('data-wbo-artwork-star');
        root.style.removeProperty('--wbo-dropdown-ink');
        root.style.removeProperty('--wbo-dropdown-contrast-backing');
        root.removeAttribute('data-wbo-contrast-backing');
        delete root._wboDropdownContrastReference;
        root.style.removeProperty('--wbo-dropdown-backdrop');
        root.style.removeProperty('--wbo-dropdown-image');
        root.style.removeProperty('--wbo-dropdown-image-size');
        root.style.removeProperty('--wbo-dropdown-image-repeat');
        root.style.removeProperty('--wbo-dropdown-image-position');
        root.style.removeProperty('--wbo-dropdown-image-attachment');
        delete root._wboDropdownPanelSource;
        delete root._wboDropdownSurfaceSource;
        delete root._wboDropdownMaterialReference;
        delete root._wboDropdownSurfaceImage;
        delete root._wboDropdownShellImage;
        delete root.dataset.wboSampledTone;
    };
    dispose.refresh = (opts) => { refresh(opts); armExternalPaintProbe(); };
    if (externalProbeEnabled) armExternalPaintProbe();
    // WHY: observe:false surfaces (quick hub, host-backed modals) have no observer/timer to
    // self-clean; tracking their DOM closures here would retain detached trees until teardown.
    if (observe) activeDropdownSurfaces.add(dispose);
    if (observe && root && typeof root === 'object') dropdownSurfaceDisposers.set(root, dispose);
    return dispose;
}

export function readDropdownBackground(root, list, theme) {
    const listStyle = getComputedStyle(list);
    const background = listStyle.backgroundColor;
    const base = getComputedStyle(root).backgroundColor;
    const foreground = listStyle.color;
    const paint = dropdownPaint(root, list);
    const opaque = paint.every((color) => color[3] === 1);
    const textLuminance = luminance(colorChannels(foreground));
    const contrast = opaque ? Number(Math.min(...paint.map((color) => {
        const level = luminance(color);
        return (Math.max(level, textLuminance) + 0.05) / (Math.min(level, textLuminance) + 0.05);
    })).toFixed(2)) : null;
    const imageType = (style) => {
        const image = typeof style.backgroundImage === 'string' ? style.backgroundImage : 'none';
        return image === 'none' ? 'none' : image.includes('gradient(') ? 'gradient' : 'image';
    };
    return { theme: theme || null, list: background, root: base, foreground, opaque, contrast, panelSource: root._wboDropdownPanelSource || null,
        surfaceSource: root._wboDropdownSurfaceSource || null, listAlpha: colorChannels(background)[3], rootAlpha: colorChannels(base)[3],
        contrastReference: root._wboDropdownContrastReference || null,
        backdropFilter: backdropFilterOf(list) || backdropFilterOf(root) || null,
        listImage: imageType(listStyle), rootImage: imageType(getComputedStyle(root)) };
}

export function syncDropdownTypography(list, head, scope = list) {
    if (!list || !head) return null;
    const doc = globalThis.document;
    const cacheKey = [
        scope._wboTypographyEpoch || 0,
        list._wboTypographyEpoch || 0,
        globalThis.innerWidth || 0,
        globalThis.innerHeight || 0,
        scope.style?.getPropertyValue?.('--wbo-picker-font') || '',
        scope.getAttribute?.('data-wbo-picker-font-follow') ?? '',
        scope.style?.fontSize || '',
        head.tagName || '',
        head.className || '',
        head.style?.fontSize || '',
        doc?.documentElement?.className || '',
        doc?.documentElement?.dataset?.theme || '',
        doc?.body?.className || '',
    ].join('|');
    const cached = typographyCache.get(scope);
    if (cached && cached.key === cacheKey && cached.list === list && list.childElementCount > 0) {
        if (scope.style.getPropertyValue('--wbo-dropdown-book-size') !== cached.book.fontSize) {
            scope.style.setProperty('--wbo-dropdown-book-size', cached.book.fontSize);
        }
        return { book: { ...cached.book }, heading: { ...cached.heading } };
    }
    const title = list.querySelector('.wbo-s2-title')
        || list.querySelector('.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)');
    if (!title) return null;
    const sample = (style) => ({ fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: style.lineHeight });
    const book = sample(getComputedStyle(title));
    if (scope.style.getPropertyValue('--wbo-dropdown-book-size') !== book.fontSize) {
        scope.style.setProperty('--wbo-dropdown-book-size', book.fontSize);
    }
    const heading = sample(getComputedStyle(head));
    typographyCache.set(scope, { key: cacheKey, list, book, heading });
    return { book: { ...book }, heading: { ...heading } };
}

export function dropdownGeometryAnchors(dropdown, trigger, icon = null) {
    return {
        trigger, icon,
        search: document.getElementById('world_info_search'),
        dropdownSearch: dropdown.querySelector('input[type="search"], .select2-search__field'),
        replaceRow: document.querySelector('[class$="-wi-search-replace-panel"], [class*="-wi-search-replace-panel "]'),
    };
}

function hasVisibleShadow(shadowValue) {
    const raw = String(shadowValue || '').trim();
    if (!raw || raw === 'none') return false;
    const colorMatches = raw.match(/(?:rgba?|color)\([^)]+\)|#[0-9a-f]{3,8}\b/gi);
    if (!colorMatches || colorMatches.length === 0) return true;
    return colorMatches.some((token) => colorChannels(token)[3] > 0.04);
}

function readVisibleSideBorder(style, side) {
    if (!style) return null;
    const width = parseFloat(style[`border${side}Width`] || '0');
    const borderStyle = String(style[`border${side}Style`] || '').trim().toLowerCase();
    const color = String(style[`border${side}Color`] || '').trim();
    if (!Number.isFinite(width) || width < 0.5) return null;
    if (!borderStyle || borderStyle === 'none' || borderStyle === 'hidden') return null;
    if (colorChannels(color)[3] <= 0.04) return null;
    return { width, style: borderStyle, color };
}

/**
 * Pure evaluator for R24-16 frameless `.menu_button` host themes.
 * Framed buttons (visible host border, outline, or box-shadow) return `{ frameless: false }`
 * for strictly zero intrusion. Frameless buttons sample the paired `<select>` border/radius
 * (and background only when the button itself is transparent).
 *
 * @param {CSSStyleDeclaration | Record<string, string> | null} buttonStyle
 * @param {CSSStyleDeclaration | Record<string, string> | null} selectStyle
 */
export function evaluateFramelessMenuButton(buttonStyle, selectStyle) {
    if (!buttonStyle || !selectStyle) return { frameless: false };
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    const buttonHasBorder = sides.some((side) => Boolean(readVisibleSideBorder(buttonStyle, side)));
    const outlineWidth = parseFloat(buttonStyle.outlineWidth || '0');
    const outlineStyle = String(buttonStyle.outlineStyle || '').trim().toLowerCase();
    const buttonHasOutline = Number.isFinite(outlineWidth) && outlineWidth >= 0.5
        && outlineStyle && outlineStyle !== 'none'
        && colorChannels(String(buttonStyle.outlineColor || ''))[3] > 0.04;
    if (buttonHasBorder || buttonHasOutline || hasVisibleShadow(buttonStyle.boxShadow)) {
        return { frameless: false };
    }

    const selectBorder = readVisibleSideBorder(selectStyle, 'Top')
        || readVisibleSideBorder(selectStyle, 'Bottom')
        || readVisibleSideBorder(selectStyle, 'Left')
        || readVisibleSideBorder(selectStyle, 'Right');
    if (!selectBorder) return { frameless: false };

    const clampedWidth = Math.max(1, Math.min(2, Math.round(selectBorder.width * 2) / 2));
    const border = `${clampedWidth}px ${selectBorder.style} ${selectBorder.color}`;
    const rawRadius = String(selectStyle.borderTopLeftRadius || selectStyle.borderRadius || '').trim();
    const borderRadius = rawRadius && parseFloat(rawRadius) > 0 ? rawRadius : '';
    const btnBgAlpha = colorChannels(String(buttonStyle.backgroundColor || ''))[3];
    const selBg = String(selectStyle.backgroundColor || '').trim();
    const selBgAlpha = colorChannels(selBg)[3];
    const backgroundColor = btnBgAlpha <= 0.02 && selBgAlpha > 0.02 ? selBg : '';

    return {
        frameless: true,
        border,
        borderWidth: `${clampedWidth}px`,
        borderStyle: selectBorder.style,
        borderColor: selectBorder.color,
        borderRadius,
        backgroundColor,
    };
}

export function clearFramelessNativeButton(btn) {
    if (!(btn instanceof HTMLElement)) return;
    if (btn.hasAttribute('data-wbo-frameless-align')) btn.removeAttribute('data-wbo-frameless-align');
    if (btn.hasAttribute('data-wbo-frameless-bg')) btn.removeAttribute('data-wbo-frameless-bg');
    btn.style.removeProperty('--wbo-frameless-border');
    btn.style.removeProperty('--wbo-frameless-radius');
    btn.style.removeProperty('--wbo-frameless-bg');
}

/**
 * Auto-align frameless host `.menu_button` controls to a same-row `<select>`'s border material.
 * Framed themes (e.g. default / bordered themes) are left completely untouched.
 *
 * @param {Iterable<HTMLElement | null | undefined>} buttons
 * @param {HTMLElement | null | undefined} selectRef
 * @returns {boolean}
 */
export function syncFramelessNativeButtons(buttons, selectRef) {
    const list = Array.from(buttons || []).filter((el) => el instanceof HTMLElement && el.isConnected);
    if (!list.length) return false;
    if (!(selectRef instanceof HTMLElement) || !selectRef.isConnected || typeof globalThis.getComputedStyle !== 'function') {
        for (const btn of list) clearFramelessNativeButton(btn);
        return false;
    }
    const selectStyle = globalThis.getComputedStyle(selectRef);
    let anyAligned = false;
    for (const btn of list) {
        const hadAlign = btn.hasAttribute('data-wbo-frameless-align');
        const hadBg = btn.hasAttribute('data-wbo-frameless-bg');
        if (hadAlign) btn.removeAttribute('data-wbo-frameless-align');
        if (hadBg) btn.removeAttribute('data-wbo-frameless-bg');
        const buttonStyle = globalThis.getComputedStyle(btn);
        const result = evaluateFramelessMenuButton(buttonStyle, selectStyle);
        if (!result.frameless) {
            btn.style.removeProperty('--wbo-frameless-border');
            btn.style.removeProperty('--wbo-frameless-radius');
            btn.style.removeProperty('--wbo-frameless-bg');
            continue;
        }
        anyAligned = true;
        btn.setAttribute('data-wbo-frameless-align', '1');
        btn.style.setProperty('--wbo-frameless-border', result.border);
        if (result.borderRadius) btn.style.setProperty('--wbo-frameless-radius', result.borderRadius);
        else btn.style.removeProperty('--wbo-frameless-radius');
        if (result.backgroundColor) {
            btn.setAttribute('data-wbo-frameless-bg', '1');
            btn.style.setProperty('--wbo-frameless-bg', result.backgroundColor);
        } else {
            btn.style.removeProperty('--wbo-frameless-bg');
        }
    }
    return anyAligned;
}
