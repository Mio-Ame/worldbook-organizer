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
export const SCROLL_OCCLUSION_BOOK_PROPERTY = '--wbo-global-book-clip';

export function installGlobalScrollOcclusion(list, optionsOrInstance = {}) {
    const options = typeof optionsOrInstance === 'string'
        ? { instance: optionsOrInstance }
        : (optionsOrInstance || {});
    const titleSelector = options.titleSelector || DEFAULT_SCROLL_OCCLUSION_TITLE_SELECTOR;
    const rowSelector = options.rowSelector || DEFAULT_SCROLL_OCCLUSION_ROW_SELECTOR;
    const topBandSelector = options.topBandSelector || '';
    const titleProperty = options.titleProperty || SCROLL_OCCLUSION_TITLE_PROPERTY;
    const bookProperty = options.bookProperty || SCROLL_OCCLUSION_BOOK_PROPERTY;
    const clippedTitles = new Map();
    const clippedRows = new Map();
    let headings = [];
    let bookRows = [];
    let topBands = [];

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
    const clear = () => {
        applyClips(clippedTitles, null, titleProperty);
        applyClips(clippedRows, null, bookProperty);
    };
    const firstBookBelow = (y) => {
        // Rows are in flow order. Skip the offscreen portion without walking every book.
        let start = 0;
        let end = bookRows.length;
        while (start < end) {
            const middle = Math.floor((start + end) / 2);
            if (bookRows[middle].getBoundingClientRect().bottom <= y) start = middle + 1;
            else end = middle;
        }
        return start;
    };
    const sync = () => {
        if (list.scrollTop <= 0 || !list.isConnected) {
            clear();
            return;
        }
        const scale = globalThis.devicePixelRatio || 1;
        const roundClip = (px) => Math.ceil(px * scale) / scale;
        const geometry = headings.map((heading) => heading.getBoundingClientRect());
        const titleClips = new Map();
        const rowClips = new Map();
        let frontTop = Infinity;
        for (let index = headings.length - 1; index >= 0; index--) {
            const rect = geometry[index];
            if (rect.height <= 0) continue;
            const overlap = Math.min(rect.height, rect.bottom - frontTop);
            if (overlap > 0) titleClips.set(headings[index], roundClip(overlap));
            frontTop = Math.min(frontTop, rect.top);
        }
        if (bookRows.length && (geometry.length || topBands.length)) {
            const listRect = list.getBoundingClientRect();
            const listTop = listRect.top + list.clientTop;
            let bandTop = listRect.bottom;
            let bandBottom = listRect.bottom;
            if (topBands.length) {
                // Vendor members place a sticky pill/toolbar slot above the group heads.
                // Include it in the same continuous occlusion band and clip rows beneath both.
                const candidates = [...topBands, ...headings]
                    .map((node) => node.getBoundingClientRect())
                    .filter((rect) => rect.height > 0 && rect.bottom > listTop && rect.top < listRect.bottom)
                    .sort((a, b) => a.top - b.top);
                if (candidates.length) {
                    const first = candidates.find((rect) => rect.top <= listTop + 1 / scale) || candidates[0];
                    bandTop = Math.max(listTop, first.top);
                    bandBottom = first.bottom;
                    for (const rect of candidates) {
                        if (rect.top > bandBottom + 1 / scale) break;
                        bandBottom = Math.max(bandBottom, rect.bottom);
                    }
                }
            } else {
                const firstHeading = geometry.findIndex((rect) => rect.height > 0
                    && rect.bottom > listTop && rect.top < listRect.bottom);
                // At a title handoff the overlapping headings form one continuous band.
                bandTop = firstHeading >= 0 ? Math.max(listTop, geometry[firstHeading].top) : listRect.bottom;
                bandBottom = bandTop;
                for (let index = firstHeading; index >= 0 && index < geometry.length; index++) {
                    const rect = geometry[index];
                    if (rect.top > bandBottom + 1 / scale) break;
                    if (rect.height > 0) bandBottom = Math.max(bandBottom, rect.bottom);
                }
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
        // Keep the book row, checkbox and star in one paint layer. Clip only the
        // portion behind the title while keeping the theme and book layout intact.
        applyClips(clippedTitles, titleClips, titleProperty);
        applyClips(clippedRows, rowClips, bookProperty);
        if (titleClips.size || rowClips.size) {
            list._wboGlobalTitleOcclusion = {
                scrollTop: Math.round(list.scrollTop),
                clippedTitles: titleClips.size, largestCut: Math.max(0, ...titleClips.values()),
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
        refresh(visibleUnits) {
            headings = [...(list?.querySelectorAll(titleSelector) || [])];
            topBands = topBandSelector ? [...(list?.querySelectorAll(topBandSelector) || [])] : [];
            const candidates = Array.isArray(visibleUnits)
                ? visibleUnits.filter((row) => row.parentElement === list && row.matches?.(rowSelector))
                : [...(list?.querySelectorAll(rowSelector) || [])];
            bookRows = candidates
                .filter((row) => row?.isConnected !== false && typeof row.getBoundingClientRect === 'function')
                .map((row) => ({ row, rect: row.getBoundingClientRect() }))
                .filter(({ rect }) => rect.height > 0)
                .sort((a, b) => a.rect.top - b.rect.top || a.rect.bottom - b.rect.bottom)
                .map(({ row }) => row);
            sync();
        },
        dispose() {
            list.removeEventListener('scroll', scheduleScrollSync);
            if (scrollRaf) {
                globalThis.cancelAnimationFrame?.(scrollRaf);
                scrollRaf = 0;
            }
            clear();
            delete list._wboGlobalTitleOcclusion;
        },
    };
}
