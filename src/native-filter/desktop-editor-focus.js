import { isPhoneLike } from '../core/env.js';

export function installDesktopEditorOpenFocus(signal) {
    let release = () => {};
    signal.addEventListener('abort', () => release(), { once: true });

    document.addEventListener('mousedown', event => {
        if (event.button !== 0 || !(event.target instanceof Element)) return;
        const selection = event.target.closest('.select2-selection');
        if (!selection) return;
        const select = document.getElementById('world_editor_select');
        const inst = select && globalThis.jQuery?.(select)?.data('select2');
        if (!inst?.$container?.[0]?.contains(selection) || inst.isOpen?.() || isPhoneLike()) return;

        release();
        const opening = new AbortController();
        const stop = () => {
            clearTimeout(timer);
            opening.abort();
        };
        release = stop;
        const timer = setTimeout(stop, 180);
        const opts = { capture: true, signal: opening.signal };

        // WHY: Select2 focuses its search on open and again from a timer. Redirect only this
        // mouse-open sequence; the next intentional pointer or keyboard gesture owns focus.
        document.addEventListener('focusin', focusEvent => {
            const field = focusEvent.target;
            if (field instanceof Element && field.matches('.select2-search--dropdown .select2-search__field')
                && inst.$dropdown?.[0]?.contains(field)) {
                selection.focus({ preventScroll: true });
            }
        }, opts);
        document.addEventListener('pointerdown', stop, { ...opts, once: true });
        document.addEventListener('keydown', stop, { ...opts, once: true });
    }, { capture: true, signal });
}
