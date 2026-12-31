/**
 * Shared sticky-head scroll occlusion for Select2 and vendor worldbook dropdowns.
 *
 * Headings and book rows are clipped with CSS variables consumed by dropdown styles:
 * - `--wbo-global-title-clip`: overlap between stacked sticky headings
 * - `--wbo-global-book-clip`: top portion of a row hidden behind the sticky heading band
 *
 * The helper is independent of any particular dropdown DOM. Callers pass selectors (or
 * refresh with explicit visible rows for the primary/cloned global dropdowns) and receive
 * a refresh/dispose pair that also clears every inline clip property on teardown.
 */

export const DEFAULT_SCROLL_OCCLUSION_TITLE_SELECTOR = ':scope > .wbo-global-group-head, :scope > .wbo-global-heading-slot > .wbo-global-group-heading:not([hidden])';
export const DEFAULT_SCROLL_OCCLUSION_ROW_SELECTOR = 'li.select2-results__option:not(.select2-results__option--group, .select2-results__message)';
export const SCROLL_OCCLUSION_TITLE_PROPERTY = '--wbo-global-title-clip';
export const SCROLL_OCCLUSION_TITLE_TOP_PROPERTY = '--wbo-global-title-top-clip';
export const SCROLL_OCCLUSION_BOOK_PROPERTY = '--wbo-global-book-clip';

const HIDDEN_NODE_CLASSES = [
    'wbo-dd-group-hidden',
    'wbo-dd-pin-hidden',
    'wbo-dd-dupe-hidden',
    'wbo-dd-forced-hidden',
    'wbo-global-group-collapsed',
    'wbo-enhanced-search-hidden',
];

function isStructurallyHidden(node) {
    if (!node || node.isConnected === false) return true;
    if (node.hidden || node.style?.display === 'none') return true;
    const cl = node.classList;
    if (cl && typeof cl.contains === 'function') {
        for (let i = 0; i < HIDDEN_NODE_CLASSES.length; i += 1) {
            if (cl.contains(HIDDEN_NODE_CLASSES[i])) return true;
        }
    }
    if (typeof node.closest === 'function') {
        const hiddenAncestor = node.closest('[hidden], .wbo-dd-collapsed, .wbo-dd-group-hidden');
        if (hiddenAncestor && hiddenAncestor !== node) return true;
    }
    return false;
}

function readInlineOrder(node) {
    const varRaw = node?.style?.getPropertyValue?.('--wbo-foreign-order');
    if (varRaw !== undefined && varRaw !== null && String(varRaw).trim() !== '') {
        const parsed = Number.parseFloat(varRaw);
        if (Number.isFinite(parsed)) return parsed;
    }
    const orderRaw = node?.style?.order;
    if (orderRaw !== undefined && orderRaw !== null && String(orderRaw).trim() !== '') {
        const parsed = Number.parseFloat(orderRaw);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
}

function probeVisibleIndex(arr, low, high, mid) {
    const tryIndex = (idx) => {
        const node = arr[idx];
        if (!node || node.isConnected === false || typeof node.getBoundingClientRect !== 'function') return null;
        const rect = node.getBoundingClientRect();
        return rect.height > 0 ? { index: idx, rect } : null;
    };
    for (let offset = 1; mid + offset < high || mid - offset >= low; offset += 1) {
        if (mid + offset < high) {
            const found = tryIndex(mid + offset);
            if (found) return found;
        }
        if (mid - offset >= low) {
            const found = tryIndex(mid - offset);
            if (found) return found;
        }
    }
    return null;
}

export function installGlobalScrollOcclusion(list, optionsOrInstance = {}) {
    const options = typeof optionsOrInstance === 'string'
        ? { instance: optionsOrInstance }
        : (optionsOrInstance || {});
    const titleSelector = options.titleSelector || DEFAULT_SCROLL_OCCLUSION_TITLE_SELECTOR;
    const rowSelector = options.rowSelector || DEFAULT_SCROLL_OCCLUSION_ROW_SELECTOR;
    const topBandSelector = options.topBandSelector || '';
    const titleProperty = options.titleProperty || SCROLL_OCCLUSION_TITLE_PROPERTY;
    const titleTopProperty = options.titleTopProperty || SCROLL_OCCLUSION_TITLE_TOP_PROPERTY;
    const bookProperty = options.bookProperty || SCROLL_OCCLUSION_BOOK_PROPERTY;
    const clippedTitles = new Map();
    const clippedTitleTops = new Map();
    const clippedRows = new Map();
    const headingOrderCache = new WeakMap();
    let headings = [];
    let bookRows = [];
    let topBands = [];
    let cachedListPaddingTop = 0;
    let indexDirty = false;
    let pendingVisibleUnits = null;
    let pendingOrdered = false;
    const dropdownRoot = options.externalStickySlot ? list?.closest?.('.select2-dropdown') : null;
    const useExternalSlot = Boolean(dropdownRoot && list?.parentElement && typeof document !== 'undefined');
    let slotEl = null;
    let slotBtn = null;
    let activeHeading = null;
    let activeHeadingSig = '';
    if (useExternalSlot) {
        dropdownRoot.querySelectorAll('.wbo-ext-sticky-slot').forEach((node) => node.remove());
        dropdownRoot.dataset.wboExtSticky = '1';
        slotEl = document.createElement('div');
        slotEl.className = 'wbo-ext-sticky-slot';
        slotEl.hidden = true;
        slotBtn = document.createElement('button');
        slotBtn.type = 'button';
        slotBtn.className = 'wbo-ext-sticky-head';
        slotBtn.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        slotBtn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            if (activeHeading?.isConnected) {
                activeHeading.click();
                sync();
            }
        });
        slotEl.appendChild(slotBtn);
        list.parentElement.insertBefore(slotEl, list);
    }

    const readHeadingOrder = (heading) => {
        const inlineOrder = readInlineOrder(heading);
        if (inlineOrder !== null) return inlineOrder;
        const sig = `${heading.className || ''}|${heading.style?.order || ''}|${heading.style?.getPropertyValue?.('--wbo-foreign-order') || ''}|${heading.getAttribute?.('data-wbo-dd-group') || ''}`;
        const cached = headingOrderCache.get(heading);
        if (cached && cached.sig === sig) return cached.order;
        let order = 0;
        try {
            const parsed = Number.parseFloat(getComputedStyle(heading).order);
            if (Number.isFinite(parsed)) order = parsed;
        } catch { /* keep DOM order fallback */ }
        headingOrderCache.set(heading, { sig, order });
        return order;
    };

    const applyClips = (previous, next, property) => {
        for (const node of previous.keys()) {
            if (!next?.has(node)) {
                node.style.removeProperty(property);
                previous.delete(node);
            }
        }
        if (!next) return;
        for (const [node, amount] of next) {
            if (previous.get(node) !== amount) node.style.setProperty(property, `${amount}px`);
            previous.set(node, amount);
        }
    };
    const clearExternalSlot = () => {
        if (!slotEl) return;
        if (!slotEl.hidden) slotEl.hidden = true;
        activeHeading = null;
        activeHeadingSig = '';
    };
    const ensureSlotPosition = () => {
        if (!slotEl || !list?.parentElement) return;
        if (slotEl.nextElementSibling !== list) {
            list.parentElement.insertBefore(slotEl, list);
        }
    };
    const isHeadingCollapsed = (heading) => Boolean(
        heading?.getAttribute?.('aria-expanded') === 'false'
        || heading?.classList?.contains?.('is-collapsed')
        || heading?.closest?.('li.wbo-dd-collapsed'),
    );
    const syncExternalSlotHeading = (heading) => {
        if (!slotEl || !slotBtn) return;
        if (!heading) {
            clearExternalSlot();
            return;
        }
        if (slotEl.nextElementSibling !== list) ensureSlotPosition();
        const gid = heading.getAttribute?.('data-wbo-dd-group') || '';
        const collapsed = isHeadingCollapsed(heading);
        const isGlobal = Boolean(
            heading.classList?.contains?.('wbo-global-group-head')
            || heading.classList?.contains?.('wbo-global-group-heading'),
        );
        const text = heading.textContent || '';
        const sig = `${gid}\u001f${collapsed ? 1 : 0}\u001f${isGlobal ? 1 : 0}\u001f${text}`;
        activeHeading = heading;
        if (sig !== activeHeadingSig) {
            activeHeadingSig = sig;
            slotBtn.replaceChildren();
            for (const child of [...(heading.childNodes || [])]) {
                if (child.getAttribute?.('data-wbo-fold-icon') !== null
                    && child.getAttribute?.('data-wbo-fold-icon') !== undefined) continue;
                if (child.dataset?.wboFoldIcon || child.classList?.contains?.('wbo-fold-icon-hidden')) continue;
                slotBtn.appendChild(child.cloneNode(true));
            }
            if (!slotBtn.childNodes.length) slotBtn.textContent = text;
            slotBtn.classList.toggle('is-collapsed', collapsed);
            slotBtn.classList.toggle('is-global', isGlobal);
            if (gid) slotBtn.setAttribute('data-wbo-dd-group', gid);
            else slotBtn.removeAttribute('data-wbo-dd-group');
            slotBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        }
        if (slotEl.hidden) slotEl.hidden = false;
    };
    const clear = () => {
        clearExternalSlot();
        applyClips(clippedTitles, null, titleProperty);
        applyClips(clippedTitleTops, null, titleTopProperty);
        applyClips(clippedRows, null, bookProperty);
    };
    const firstBookBelow = (y) => {
        // Rows are in flow order. Skip the offscreen portion without walking every book.
        let start = 0;
        let end = bookRows.length;
        while (start < end) {
            const middle = Math.floor((start + end) / 2);
            const row = bookRows[middle];
            const rect = row && row.isConnected !== false ? row.getBoundingClientRect() : { height: 0, bottom: 0 };
            if (rect.height <= 0) {
                const found = probeVisibleIndex(bookRows, start, end, middle);
                if (!found) return end;
                if (found.rect.bottom <= y) start = found.index + 1;
                else end = found.index;
                continue;
            }
            if (rect.bottom <= y) start = middle + 1;
            else end = middle;
        }
        return start;
    };
    const findActiveExternalHeading = (thresholdY) => {
        // External slot headings follow normal block flow; locate the last scrolled-past head in O(log H).
        let start = 0;
        let end = headings.length;
        let best = null;
        while (start < end) {
            const middle = Math.floor((start + end) / 2);
            const heading = headings[middle];
            const rect = heading && heading.isConnected !== false ? heading.getBoundingClientRect() : { height: 0, bottom: 0 };
            if (rect.height <= 0) {
                const found = probeVisibleIndex(headings, start, end, middle);
                if (!found) break;
                if (found.rect.bottom <= thresholdY) {
                    best = headings[found.index];
                    start = found.index + 1;
                } else {
                    end = found.index;
                }
                continue;
            }
            if (rect.bottom <= thresholdY) {
                best = heading;
                start = middle + 1;
            } else {
                end = middle;
            }
        }
        return best;
    };
    const rebuildIndex = (visibleUnits, ordered = false) => {
        const rawHeadings = [...(list?.querySelectorAll(titleSelector) || [])]
            .filter((heading) => !isStructurallyHidden(heading) && typeof heading.getBoundingClientRect === 'function');
        if (useExternalSlot) {
            // Select2 headings follow normal block flow — zero getBoundingClientRect / getComputedStyle needed.
            headings = rawHeadings;
            topBands = [];
            bookRows = [];
            cachedListPaddingTop = 0;
            return null;
        }
        const measuredHeadings = rawHeadings
            .map((heading) => ({
                heading,
                rect: heading.getBoundingClientRect(),
                order: readHeadingOrder(heading),
            }))
            .filter(({ rect }) => rect.height > 0)
            .sort((a, b) => a.order - b.order || a.rect.top - b.rect.top || a.rect.bottom - b.rect.bottom);
        headings = measuredHeadings.map(({ heading }) => heading);
        const freshHeadingRects = measuredHeadings.map(({ rect }) => rect);
        try {
            cachedListPaddingTop = Number.parseFloat(getComputedStyle(list).paddingTop) || 0;
        } catch {
            cachedListPaddingTop = 0;
        }
        topBands = topBandSelector ? [...(list?.querySelectorAll(topBandSelector) || [])] : [];
        // WHY: The foreign grouper already supplied visible book rows in CSS flow order.
        if (ordered && Array.isArray(visibleUnits)) {
            bookRows = visibleUnits;
            return freshHeadingRects;
        }
        const candidates = Array.isArray(visibleUnits)
            ? visibleUnits.filter((row) => row.parentElement === list && row.matches?.(rowSelector))
            : [...(list?.querySelectorAll(rowSelector) || [])];
        const filteredRows = candidates.filter((row) => !isStructurallyHidden(row) && typeof row.getBoundingClientRect === 'function');
        let hasInlineOrder = false;
        const orders = new Array(filteredRows.length);
        for (let i = 0; i < filteredRows.length; i += 1) {
            const ord = readInlineOrder(filteredRows[i]);
            if (ord !== null) {
                hasInlineOrder = true;
                orders[i] = ord;
            } else {
                orders[i] = 0;
            }
        }
        if (hasInlineOrder) {
            bookRows = filteredRows
                .map((row, idx) => ({ row, ord: orders[idx], idx }))
                .sort((a, b) => a.ord - b.ord || a.idx - b.idx)
                .map(({ row }) => row);
        } else {
            // Preserve flow/DOM order with zero O(N) getBoundingClientRect() reads on 200+ rows.
            bookRows = filteredRows;
        }
        return freshHeadingRects;
    };
    const sync = (premeasuredHeadingRects = null) => {
        if (list.scrollTop <= 0 || !list.isConnected) {
            clear();
            return;
        }
        let headingRects = premeasuredHeadingRects;
        if (indexDirty) {
            indexDirty = false;
            const units = pendingVisibleUnits;
            pendingVisibleUnits = null;
            headingRects = rebuildIndex(units, pendingOrdered);
        }
        // READ PHASE: gather all required geometry before performing any DOM writes.
        const scale = globalThis.devicePixelRatio || 1;
        const roundClip = (px) => Math.ceil(px * scale) / scale;
        const listRect = list.getBoundingClientRect();
        const listTop = listRect.top + list.clientTop;
        if (useExternalSlot) {
            let nextActive = findActiveExternalHeading(listTop + 4);
            if (nextActive && isHeadingCollapsed(nextActive)) nextActive = null;
            // WRITE PHASE
            syncExternalSlotHeading(nextActive);
            list._wboGlobalTitleOcclusion = {
                scrollTop: Math.round(list.scrollTop),
                externalSticky: true,
                activeGroup: nextActive?.getAttribute?.('data-wbo-dd-group') || '',
                clippedTitles: 0, largestCut: 0,
                clippedTitleTops: 0, largestTopCut: 0,
                clippedRows: 0, maxRowClip: 0,
            };
            options.onUpdate?.(list._wboGlobalTitleOcclusion);
            return;
        }
        const topBandRects = topBands
            .filter((node) => node?.isConnected !== false && typeof node.getBoundingClientRect === 'function')
            .map((node) => node.getBoundingClientRect())
            .filter((rect) => rect.height > 0 && rect.bottom > listTop && rect.top < listRect.bottom)
            .sort((a, b) => a.top - b.top || a.bottom - b.bottom);
        let stickyTop = listTop;
        let stickyBandTop = listTop;
        let stickyBandBottom = null;
        if (topBandRects.length) {
            const activeBands = topBandRects
                .filter((rect) => rect.top <= listTop + 1 / scale)
                .sort((a, b) => b.bottom - a.bottom);
            const stickyBand = activeBands[0] || topBandRects[0];
            if (stickyBand) {
                stickyTop = Math.max(listTop, Math.min(listRect.bottom, stickyBand.bottom));
                stickyBandTop = Math.max(listTop, stickyBand.top);
                stickyBandBottom = stickyTop;
            }
        } else {
            stickyTop += Math.max(0, cachedListPaddingTop);
        }
        const geometry = Array.isArray(headingRects) && headingRects.length === headings.length
            ? headingRects
            : headings.map((heading) => heading.getBoundingClientRect());
        const titleClips = new Map();
        const titleTopClips = new Map();
        const rowClips = new Map();
        for (let index = 0; index < headings.length; index++) {
            const rect = geometry[index];
            if (rect.height <= 0) continue;
            if (topBandRects.length && rect.bottom > listTop && rect.top < stickyTop) {
                const topClip = Math.min(rect.height, stickyTop - rect.top);
                if (topClip > 0) titleTopClips.set(headings[index], roundClip(topClip));
            }
            if (index === headings.length - 1) continue;
            const nextRect = geometry[index + 1];
            if (nextRect.height <= 0) continue;
            // Only an actually stuck title hands off to the next heading that scrolls over its bottom.
            if (rect.top > stickyTop + 1 / scale) continue;
            const overlap = Math.min(rect.height, rect.bottom - nextRect.top);
            if (overlap > 0) titleClips.set(headings[index], roundClip(overlap));
        }
        if (bookRows.length && (geometry.length || topBandRects.length)) {
            let bandTop = stickyTop;
            let bandBottom = stickyTop;
            if (topBandRects.length && stickyBandBottom !== null) {
                // Vendor members place a sticky pill/toolbar slot above the group heads.
                // Include it in the same continuous occlusion band and clip rows beneath both.
                bandTop = stickyBandTop;
                bandBottom = stickyBandBottom;
            }
            for (let index = 0; index < geometry.length; index++) {
                const rect = geometry[index];
                if (rect.height <= 0 || rect.bottom <= stickyTop) continue;
                // Consecutive folded headings still in normal flow must not extend the band.
                if (rect.top > stickyTop + 1 / scale) continue;
                bandBottom = Math.max(bandBottom, rect.bottom);
            }
            bandBottom = Math.min(bandBottom, listRect.bottom);
            if (bandBottom > bandTop) {
                for (let index = firstBookBelow(bandTop); index < bookRows.length; index++) {
                    const row = bookRows[index];
                    const rect = row.getBoundingClientRect();
                    if (rect.top >= bandBottom) break;
                    if (rect.height > 0) rowClips.set(row, roundClip(Math.min(rect.height, bandBottom - rect.top)));
                }
            }
        }
        // WRITE PHASE: apply all clip variables together in one pass.
        // Keep the book row, checkbox and star in one paint layer. Clip only the
        // portion behind the title while keeping the theme and book layout intact.
        applyClips(clippedTitles, titleClips, titleProperty);
        applyClips(clippedTitleTops, titleTopClips, titleTopProperty);
        applyClips(clippedRows, rowClips, bookProperty);
        if (titleClips.size || titleTopClips.size || rowClips.size) {
            list._wboGlobalTitleOcclusion = {
                scrollTop: Math.round(list.scrollTop),
                clippedTitles: titleClips.size, largestCut: Math.max(0, ...titleClips.values()),
                clippedTitleTops: titleTopClips.size, largestTopCut: Math.max(0, ...titleTopClips.values()),
                clippedRows: rowClips.size, maxRowClip: Math.max(0, ...rowClips.values()),
            };
            options.onUpdate?.(list._wboGlobalTitleOcclusion);
        }
    };
    let scrollRaf = 0;
    const scheduleScrollSync = () => {
        if (scrollRaf) return;
        if (typeof globalThis.requestAnimationFrame !== 'function') {
            sync();
            return;
        }
        scrollRaf = globalThis.requestAnimationFrame(() => {
            scrollRaf = 0;
            sync();
        });
    };
    list.addEventListener('scroll', scheduleScrollSync, { passive: true });
    return {
        refresh(visibleUnits, { defer = false, ordered = false } = {}) {
            pendingOrdered = ordered;
            ensureSlotPosition();
            // Defer full-list geometry indexing until the list actually scrolls; at scrollTop 0
            // nothing can be occluded behind a sticky heading, so measuring 200+ rows on open is pure waste.
            if (!list || list.scrollTop <= 0 || !list.isConnected) {
                indexDirty = true;
                pendingVisibleUnits = Array.isArray(visibleUnits) ? visibleUnits : null;
                clear();
                return;
            }
            if (defer) {
                indexDirty = true;
                pendingVisibleUnits = Array.isArray(visibleUnits) ? visibleUnits : null;
                scheduleScrollSync();
                return;
            }
            indexDirty = false;
            pendingVisibleUnits = null;
            const freshHeadingRects = rebuildIndex(visibleUnits, ordered);
            sync(freshHeadingRects);
        },
        dispose() {
            indexDirty = false;
            pendingVisibleUnits = null;
            list.removeEventListener('scroll', scheduleScrollSync);
            if (scrollRaf) {
                globalThis.cancelAnimationFrame?.(scrollRaf);
                scrollRaf = 0;
            }
            clear();
            if (slotEl) {
                slotEl.remove();
                slotEl = null;
                slotBtn = null;
            }
            if (dropdownRoot) delete dropdownRoot.dataset.wboExtSticky;
            delete list._wboGlobalTitleOcclusion;
        },
    };
}
