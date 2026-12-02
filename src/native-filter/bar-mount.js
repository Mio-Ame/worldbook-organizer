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

function colorChannels(value) {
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

function luminance(channels) {
    const weights = [0.2126, 0.7152, 0.0722];
    return weights.reduce((sum, weight, index) => {
        const value = channels[index] / 255;
        return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    }, 0);
}

function composite(front, back) {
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

/** G1: a material with a real blur (5px+) keeps its translucency; solid compositing would kill it. */
function backdropFilterOf(el) {
    const value = getComputedStyle(el).backdropFilter;
    return value && value !== 'none' ? value : '';
}

function hasGlassBlur(el) {
    return /blur\((?:[5-9]|[1-9]\d)(?:\.\d+)?px\)/.test(backdropFilterOf(el));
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

function panelColor(style) {
    for (const property of ['--SmartThemeBlurTintColor', '--SmartThemeChatTintColor']) {
        const color = colorChannels(style.getPropertyValue(property).trim());
        if (color[3] > 0) return [...color.slice(0, 3), 1];
    }
    return luminance(colorChannels(style.color)) > 0.179 ? [25, 28, 34, 1] : [255, 255, 255, 1];
}

const toolbarBackings = new WeakMap();

/** A sticky toolbar must paint over rows even when its opaque panel is behind those rows. */
export function paintDropdownToolbarSurface(root, toolbar) {
    // G1: a genuinely blurred toolbar already masks what's behind it; do not flatten it.
    if (hasGlassBlur(toolbar)) return;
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
    const surface = paint[3] === 1 ? paint : composite(paint, panelColor(style));
    const image = root?._wboDropdownSurfaceImage || surfaceImage(root, toolbar);
    const properties = ['background-color', 'background-image', 'background-size', 'background-repeat', 'background-position']
        .map((property) => [property, toolbar.style.getPropertyValue(property), toolbar.style.getPropertyPriority(property)]);
    toolbarBackings.set(toolbar, { properties });
    toolbar.style.setProperty('background-color', cssRgb(surface), 'important');
    if (image.image !== 'none') {
        toolbar.style.setProperty('background-image', image.image, 'important');
        toolbar.style.setProperty('background-size', image.size, 'important');
        toolbar.style.setProperty('background-repeat', image.repeat, 'important');
        toolbar.style.setProperty('background-position', image.position, 'important');
    }
}

/** The surface a reader actually sees behind the rows (R16/T2 headings follow it, not an ancestor). */
function visiblePaintProbe(list) {
    const ACCENT = '[aria-selected="true"], [aria-current], .is-selected, .is-highlighted, .select2-results__option--highlighted, [class*="selected"], [class*="highlight"]';
    const rows = [...list.querySelectorAll('li[role="option"]:not(.select2-results__option--group), .wbo-foreign-option, [class*="-wi-global-selector-option"]:not([class*="-options"]), .wbo-s2-item, .wbo-mp-row')];
    const visible = rows.filter((row) => row.getClientRects().length && row.clientHeight > 0);
    // T2-G: a selected/hovered/global-highlighted row must never become the shared heading
    // surface. Prefer a normal row; with none, fall back to the list's own theme surface.
    return visible.find((row) => !row.matches(ACCENT) && !row.closest(ACCENT)) || list;
}

/** Copy the theme's own image/texture layer (gradient, dots) onto the sticky heading band. */
function surfaceImage(root, probe) {
    const snapshot = (style) => ({
        image: typeof style.backgroundImage === 'string' ? style.backgroundImage : 'none',
        size: style.backgroundSize || 'auto',
        repeat: style.backgroundRepeat || 'repeat',
        position: style.backgroundPosition || '0% 0%',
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
            source = { image: 'none', size: 'auto', repeat: 'repeat', position: '0% 0%' };
        } else {
            source = snapshot(getComputedStyle(node));
        }
        if (source.image !== 'none') return source;
        if (node === root) break;
    }
    return { image: 'none', size: 'auto', repeat: 'repeat', position: '0% 0%' };
}

/** Preserve theme paint and put a backing color only behind uncovered results. */
export function ensureDropdownSurface(root, list, onChange, { observe = true, reference = null, inkContrastFloor = 3 } = {}) {
    let saved = null;
    const restore = () => {
        if (!saved) return;
        if (list.style.getPropertyValue('background-color') === saved.applied
            && list.style.getPropertyPriority('background-color') === 'important') {
            if (saved.value) list.style.setProperty('background-color', saved.value, saved.priority);
            else list.style.removeProperty('background-color');
        }
        saved = null;
    };
    const refresh = () => {
        restore();
        // A body-mounted picker cannot inherit the host Select2 material through its ancestors.
        // Sample a connected host dropdown when available, otherwise let the caller provide a
        // short-lived, structurally equivalent theme probe. The target still owns all writes.
        let referenceSurface = null;
        try {
            referenceSurface = typeof reference === 'function' ? reference() : reference;
        } catch { /* use the target's own palette if the host probe cannot be created */ }
        const referenceRoot = referenceSurface?.root;
        const referenceList = referenceSurface?.list;
        let sampleRoot = root;
        let sampleList = list;
        let probe = null;
        let image = null;
        let backdrop = '';
        let referenceRootStyle = null;
        let referenceListStyle = null;
        let referenceUsable = false;
        if (referenceRoot && referenceList) {
            const referenceProbe = visiblePaintProbe(referenceList);
            const referencePaint = dropdownPaint(referenceRoot, referenceProbe);
            const referenceImage = surfaceImage(referenceRoot, referenceProbe);
            const referenceBackdrop = backdropFilterOf(referenceProbe) || backdropFilterOf(referenceList) || backdropFilterOf(referenceRoot);
            referenceRootStyle = getComputedStyle(referenceRoot);
            referenceListStyle = getComputedStyle(referenceList);
            // Tiny translucent row fills alone do not constitute a material. A visible image,
            // real panel backing, or actual backdrop filter does.
            referenceUsable = referencePaint.some((color) => color[3] >= 0.9)
                || referenceImage.image !== 'none' || Boolean(referenceBackdrop);
            if (referenceUsable) {
                sampleRoot = referenceRoot;
                sampleList = referenceList;
                probe = referenceProbe;
                image = referenceImage;
                backdrop = referenceBackdrop;
            }
        }
        if (!probe) probe = visiblePaintProbe(sampleList);
        backdrop ||= backdropFilterOf(probe) || backdropFilterOf(sampleList) || backdropFilterOf(sampleRoot);
        // T2: probe an actual book row. A theme may paint the dropdown shell one colour and
        // the rows another; using the shell made the sticky headings look like a grey band
        // (user sample: heading rgb(236,236,234) vs row rgb(246,246,248)).
        try {
            const [paint, ...otherPaint] = dropdownPaint(sampleRoot, probe);
            let surface = paint;
            const glass = hasGlassBlur(probe) || hasGlassBlur(sampleList) || hasGlassBlur(sampleRoot);
            if (paint[3] < 1 && glass) {
                // G1: preserve the theme's translucent blurred material. Only compensate when
                // the resulting foreground is unreadable against that same layer.
                const fg = colorChannels(getComputedStyle(probe).color);
                const levels = [luminance(paint), luminance(fg)];
                const contrast = (Math.max(...levels) + .05) / (Math.min(...levels) + .05);
                if (contrast < 4.5) {
                    surface = composite(paint, panelColor(getComputedStyle(probe)));
                    const applied = cssRgb(surface);
                    saved = { applied, value: list.style.getPropertyValue('background-color'), priority: list.style.getPropertyPriority('background-color') };
                    list.style.setProperty('background-color', applied, 'important');
                }
            } else if (paint[3] < 1 || otherPaint.some((color) => color[3] < 1)) {
                surface = composite(paint, panelColor(getComputedStyle(probe)));
                const applied = cssRgb(surface);
                saved = { applied, value: list.style.getPropertyValue('background-color'), priority: list.style.getPropertyPriority('background-color') };
                list.style.setProperty('background-color', applied, 'important');
            }
            root.style.setProperty('--wbo-dropdown-base', surface[3] < 1 ? cssRgba(surface) : cssRgb(surface));
            if (backdrop) {
                root.style.setProperty('--wbo-dropdown-backdrop', backdrop);
                // G2: search and pill bar need the same material as the list, not a flat alpha layer.
                root.querySelectorAll('.select2-search--dropdown, .wbo-global-search, .wbo-search-wrap, .wbo-dd-filter-bar').forEach((el) => {
                    el.style.setProperty('-webkit-backdrop-filter', backdrop, 'important');
                    el.style.setProperty('backdrop-filter', backdrop, 'important');
                });
            } else root.style.removeProperty('--wbo-dropdown-backdrop');
            image ||= surfaceImage(sampleRoot, probe);
            root._wboDropdownSurfaceImage = { ...image };
            root.style.setProperty('--wbo-dropdown-image', image.image);
            root.style.setProperty('--wbo-dropdown-image-size', image.size);
            root.style.setProperty('--wbo-dropdown-image-repeat', image.repeat);
            root.style.setProperty('--wbo-dropdown-image-position', image.position);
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
            root._wboDropdownPanelSource = sources;
            const foreground = colorChannels(getComputedStyle(probe).color);
            const levels = [luminance(surface), luminance(foreground)];
            const contrast = (Math.max(...levels) + .05) / (Math.min(...levels) + .05);
            root.style.setProperty('--wbo-dropdown-ink', contrast >= inkContrastFloor ? cssRgb(foreground)
                : luminance(surface) > .179 ? 'rgb(34, 34, 34)' : 'rgb(238, 238, 238)');
            root._wboDropdownSurfaceSource = sources.find((source) => source.color !== 'rgba(0, 0, 0, 0)' || source.image !== 'none') || null;
            root._wboDropdownMaterialReference = {
                kind: referenceUsable ? (referenceSurface?.kind || 'host-dropdown') : (referenceSurface ? 'host-unavailable' : 'target'),
                usable: referenceUsable,
                hostContext: referenceSurface?.context || null,
                backgroundColor: referenceRootStyle?.backgroundColor || null,
                backgroundImage: referenceRootStyle?.backgroundImage || 'none',
                listBackgroundColor: referenceListStyle?.backgroundColor || null,
                listBackgroundImage: referenceListStyle?.backgroundImage || 'none',
            };
            onChange?.({ root, list, probe, surface, image, backdrop, referenceRoot: referenceUsable ? referenceRoot : null,
                referenceList: referenceUsable ? referenceList : null, referenceRootStyle, referenceListStyle,
                hasUsableMaterial: referenceUsable, referenceKind: root._wboDropdownMaterialReference.kind });
        } finally {
            referenceSurface?.dispose?.();
        }
    };
    refresh();
    const rootPaintSignature = () => [root.className,
        ...['background-color', 'background-image', 'background-size', 'background-repeat', 'background-position',
            'color', 'opacity', 'backdrop-filter', '-webkit-backdrop-filter']
            .map((property) => `${property}:${root.style.getPropertyValue(property)}!${root.style.getPropertyPriority(property)}`),
    ].join('|');
    let lastRootPaintSignature = rootPaintSignature();
    const observer = observe ? new MutationObserver((records) => {
        const rootPaintChanged = records.some((record) => record.target === root)
            && rootPaintSignature() !== lastRootPaintSignature;
        if (rootPaintChanged) lastRootPaintSignature = rootPaintSignature();
        if (rootPaintChanged || records.some((record) => record.target !== root)) refresh();
    }) : null;
    for (const node of [document.documentElement, document.body]) {
        if (node !== root && node !== list) observer?.observe(node, { attributes: true, attributeFilter: ['class', 'style'] });
    }
    observer?.observe(root, { attributes: true, attributeFilter: ['class', 'style'] });
    const dispose = () => {
        observer?.disconnect();
        restore();
        root.style.removeProperty('--wbo-dropdown-base');
        root.style.removeProperty('--wbo-dropdown-ink');
        root.style.removeProperty('--wbo-dropdown-backdrop');
        root.style.removeProperty('--wbo-dropdown-image');
        root.style.removeProperty('--wbo-dropdown-image-size');
        root.style.removeProperty('--wbo-dropdown-image-repeat');
        root.style.removeProperty('--wbo-dropdown-image-position');
        delete root._wboDropdownPanelSource;
        delete root._wboDropdownSurfaceSource;
        delete root._wboDropdownMaterialReference;
        delete root._wboDropdownSurfaceImage;
    };
    dispose.refresh = refresh;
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
        backdropFilter: backdropFilterOf(list) || backdropFilterOf(root) || null,
        listImage: imageType(listStyle), rootImage: imageType(getComputedStyle(root)) };
}

export function syncDropdownTypography(list, head, scope = list) {
    const title = list.querySelector('.wbo-s2-title')
        || list.querySelector('.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)');
    if (!title || !head) return null;
    const sample = (style) => ({ fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: style.lineHeight });
    const book = sample(getComputedStyle(title));
    if (scope.style.getPropertyValue('--wbo-dropdown-book-size') !== book.fontSize) {
        scope.style.setProperty('--wbo-dropdown-book-size', book.fontSize);
    }
    return { book, heading: sample(getComputedStyle(head)) };
}

export function dropdownGeometryAnchors(dropdown, trigger, icon = null) {
    return {
        trigger, icon,
        search: document.getElementById('world_info_search'),
        dropdownSearch: dropdown.querySelector('input[type="search"], .select2-search__field'),
        replaceRow: document.querySelector('[class$="-wi-search-replace-panel"], [class*="-wi-search-replace-panel "]'),
    };
}
