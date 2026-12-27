/**
 * Keep large checkbox lists responsive by updating the current viewport first
 * and then yielding between bounded batches of off-screen elements.
 */
export function createChunkedDomSync({ batchSize = 90 } = {}) {
    let frameId = 0;
    let generation = 0;

    const cancel = () => {
        generation += 1;
        if (frameId) {
            globalThis.cancelAnimationFrame?.(frameId);
            frameId = 0;
        }
    };

    const sync = (items, applyItem, {
        scrollHost = null,
        isActive = () => true,
        onComplete = null,
    } = {}) => {
        cancel();
        const gen = generation;
        const rect = scrollHost?.getBoundingClientRect?.();
        const top = rect ? rect.top + (scrollHost.clientTop || 0) : 0;
        const bottom = rect
            ? top + (scrollHost.clientHeight || rect.height)
            : (globalThis.innerHeight || globalThis.document?.documentElement?.clientHeight || Infinity);
        const visibleTop = Math.max(0, top);
        const visibleBottom = Math.min(
            bottom,
            globalThis.innerHeight || globalThis.document?.documentElement?.clientHeight || bottom,
        );
        const visible = [];
        const offscreen = [];
        const validItems = [];
        for (const item of items || []) {
            if (item?.getBoundingClientRect) validItems.push(item);
        }
        const useBinarySearch = validItems.length > 24
            && validItems[0].getBoundingClientRect().top < validItems[validItems.length - 1].getBoundingClientRect().top;
        if (useBinarySearch) {
            let lo = 0;
            let hi = validItems.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (validItems[mid].getBoundingClientRect().bottom <= visibleTop) lo = mid + 1;
                else hi = mid;
            }
            const startIdx = lo;
            lo = startIdx;
            hi = validItems.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (validItems[mid].getBoundingClientRect().top < visibleBottom) lo = mid + 1;
                else hi = mid;
            }
            const endIdx = lo;
            for (let i = 0; i < validItems.length; i += 1) {
                (i >= startIdx && i < endIdx ? visible : offscreen).push(validItems[i]);
            }
        } else {
            for (const item of validItems) {
                const itemRect = item.getBoundingClientRect();
                (itemRect.bottom > visibleTop && itemRect.top < visibleBottom ? visible : offscreen).push(item);
            }
        }
        for (const item of visible) applyItem(item);

        const complete = () => {
            if (gen !== generation) return;
            onComplete?.();
        };
        if (offscreen.length === 0 || typeof globalThis.requestAnimationFrame !== 'function') {
            for (const item of offscreen) applyItem(item);
            complete();
            return;
        }

        let cursor = 0;
        const flush = () => {
            frameId = 0;
            if (gen !== generation || !isActive()) return;
            const end = Math.min(cursor + Math.max(1, batchSize), offscreen.length);
            for (; cursor < end; cursor += 1) applyItem(offscreen[cursor]);
            if (cursor < offscreen.length) frameId = globalThis.requestAnimationFrame(flush);
            else complete();
        };
        frameId = globalThis.requestAnimationFrame(flush);
    };

    return { sync, cancel };
}
