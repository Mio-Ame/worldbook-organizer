/** Short-lived release-click suppression, owned by one workbench and one pointer gesture. */
const guards = new WeakMap();
export function clearDragReleaseClickGuard(root) {
    guards.get(root)?.();
}
export function armDragReleaseClickGuard(root, source, pointerId, runtime = globalThis) {
    clearDragReleaseClickGuard(root);
    const doc = root.ownerDocument;
    const retargets = new Set([root]);
    for (let node = source?.parentElement; node && root.contains(node); node = node.parentElement) retargets.add(node);
    let timer;
    const clear = () => {
        doc.removeEventListener('click', onClick, true);
        doc.removeEventListener('pointerdown', clear, true);
        doc.removeEventListener('pointercancel', clear, true);
        doc.removeEventListener('visibilitychange', onVisibility);
        doc.defaultView?.removeEventListener('blur', clear);
        runtime.clearTimeout(timer);
        if (guards.get(root) === clear) guards.delete(root);
    };
    const onVisibility = () => { if (doc.hidden) clear(); };
    const onClick = event => {
        // WHY: a completed drag may swallow only its own release click; unrelated controls and the next tap stay responsive.
        if (event.detail === 0 || (event.pointerId != null && event.pointerId !== pointerId)) return;
        if (event.target !== source && !source?.contains(event.target) && !retargets.has(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        clear();
    };
    guards.set(root, clear);
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('pointerdown', clear, true);
    doc.addEventListener('pointercancel', clear, true);
    doc.addEventListener('visibilitychange', onVisibility);
    doc.defaultView?.addEventListener('blur', clear);
    timer = runtime.setTimeout(clear, 120);
    return clear;
}
