import { onWorldInfoDrawerActiveChange } from '../core/drawer-lifecycle.js';
import { applyDropdownHeight } from './picker-height.js';

export function railBounds(root, list) {
    const view = globalThis.visualViewport;
    const start = view?.offsetTop || 0;
    const height = view?.height || globalThis.innerHeight;
    const { top, bottom } = root.getBoundingClientRect();
    return { top, bottom, start, height, listHeight: list?.getBoundingClientRect().height,
        above: root.classList.contains('select2-dropdown--above') };
}

export function watchGlobalRail(root, list, selection, dropdown) {
    let frame = null, timer = null;
    let active = null;
    const view = globalThis.visualViewport;
    const fit = box => {
        const excess = Math.max(0, box.start - box.top) + Math.max(0, box.bottom - box.start - box.height);
        if (!(excess > 0 && box.listHeight > 0)) return;
        // WHY: Reuse the opening ceiling. Never rescan rows or grow a collapsed list.
        const budget = (list._wboHostSpaceH || box.height) - (box.bottom - box.top - box.listHeight);
        const target = Math.floor(Math.min(budget, box.listHeight - excess));
        applyDropdownHeight(list, { target, exact: Boolean(list.style.minHeight), view: 'global', gatedBy: 'toolbar' });
    };
    function run() {
        frame = timer = null;
        if (!active || !root.isConnected || !list.isConnected) return;
        const before = railBounds(root, list);
        // Above the control, Select2 computes an absolute top from the final height.
        if (before?.above && selection?.isConnected) {
            const bottom = selection.getBoundingClientRect().top;
            fit({ ...before, bottom, top: bottom - (before.bottom - before.top) });
        }
        try { dropdown?._positionDropdown?.(); } catch { /* Keep the current host anchor. */ }
        fit(railBounds(root, list));
    }
    function changed() {
        if (!active || frame !== null || timer !== null) return;
        if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(run);
        else timer = setTimeout(run, 0);
    }
    function runNow() {
        if (frame !== null) {
            globalThis.cancelAnimationFrame?.(frame);
            frame = null;
        }
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        run();
    }
    let observer;
    if (selection && typeof ResizeObserver === 'function') {
        let height = selection.getBoundingClientRect().height;
        observer = new ResizeObserver(entries => {
            const entry = entries?.at(-1);
            const next = entry?.borderBoxSize?.[0]?.blockSize ?? entry?.borderBoxSize?.blockSize
                ?? selection.getBoundingClientRect().height;
            if (Math.abs(next - height) < 1) return;
            height = next;
            changed();
        });

    }
    const detach = () => {
        observer?.disconnect();
        if (frame !== null) globalThis.cancelAnimationFrame?.(frame);
        if (timer !== null) clearTimeout(timer);
        frame = timer = null;
        view?.removeEventListener?.('resize', changed);
        view?.removeEventListener?.('scroll', changed);
        globalThis.removeEventListener?.('resize', changed);
    };
    const setActive = value => {
        const prior = active;
        if (prior !== null) detach();
        active = value;
        if (!value) return;
        if (selection) observer?.observe(selection);
        view?.addEventListener?.('resize', changed);
        view?.addEventListener?.('scroll', changed, { passive: true });
        globalThis.addEventListener?.('resize', changed);
        if (prior === false) runNow();
    };
    const drawer = globalThis.document?.getElementById('WorldInfo');
    const unsubscribe = drawer?.contains(selection) ? onWorldInfoDrawerActiveChange(setActive) : (setActive(true), null);
    return { changed, runNow, dispose() { active = false; unsubscribe?.(); detach(); } };
}
