// One editor instance. Only restoreViewScroll may issue a receipt, never a
// generic scroll handler. The browser can coalesce writes before delivery.
export function editorScroll(list, signal, cancelPending) {
    const writes = new Map();
    const accepted = new WeakSet();
    let view = {}, frame = null, gesture;
    const clear = () => {
        writes.clear();
        gesture = null;
        if (frame !== null) globalThis.cancelAnimationFrame?.(frame);
        frame = null;
    };
    function reset() {
        clear();
        view = {};
        cancelPending();
    }
    const takeOver = event => {
        cancelPending();
        view.keepPosition = true;
        if (event.type !== 'pointerdown' && event.type !== 'touchstart') clear();
    };
    for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
        list.addEventListener(type, takeOver, { signal, capture: true, passive: true });
    }
    signal.addEventListener('abort', reset, { once: true });

    function write(box, top) {
        const before = box.scrollTop;
        box.scrollTop = top;
        record(box, before);
    }
    function record(box, before) {
        view.keepPosition = true;
        const actual = box.scrollTop;
        if (actual === before) return;
        gesture = null;
        writes.set(box, { top: actual, left: box.scrollLeft, until: Date.now() + 96 });
        if (frame === null && globalThis.requestAnimationFrame) {
            const owner = view;
            frame = requestAnimationFrame(() => {
                if (owner === view) clear();
            });
        }
    }
    const matches = (box, receipt) => receipt && Date.now() < receipt.until
        && receipt.top === box.scrollTop && receipt.left === box.scrollLeft;

    function start(tap) {
        if (!writes.size) return;
        if (gesture || tap?.box !== list) return clear();
        for (const [box, receipt] of writes) {
            if (!matches(box, receipt) || (box !== list && !box.contains(tap.button))) return clear();
        }
        gesture = tap;
    }
    function restored(event) {
        if (accepted.delete(event)) return true;
        const box = event.target;
        const receipt = writes.get(box);
        writes.delete(box);
        if (!gesture) return false;
        if (!matches(box, receipt) || list.scrollTop !== gesture.top || list.scrollLeft !== gesture.left
            || !gesture.button.isConnected || !list.contains(gesture.button)) {
            clear();
            return false;
        }
        if (box === list) accepted.add(event);
        return true;
    }
    function cap(options) {
        const owner = view;
        return { ...options, current: () => owner === view && !signal.aborted, position: () => !owner.keepPosition };
    }
    return { record, write, start, restored, clear, reset, cap };
}
