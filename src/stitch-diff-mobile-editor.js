import { focusElementPreventScroll } from './scroll-guard.js';
import { selectedTextWithin } from './diff-editor-controls.js';

export function createStitchDiffMobileEditor(root, state, {
    mobileFocusMode = false,
    leftLabel = '左侧',
    rightLabel = '右侧',
    syncActions = () => {},
    cancelPendingBlur = () => {},
    setEditorSurface = () => {},
    refreshInlineDiffBackdrops = () => {},
    saveDraft = async () => false,
    requestBack = action => action(),
} = {}) {
    const visualViewportTarget = globalThis.visualViewport;

    // WHY: The focus editor only exists to dodge the mobile soft keyboard. A narrow desktop
    // window must never enter it, so require both the compact breakpoint and a touch pointer.
    const isCoarsePointer = () => {
        try {
            if (globalThis.matchMedia?.('(pointer: coarse)')?.matches) return true;
            const touchPoints = Number(globalThis.navigator?.maxTouchPoints) || 0;
            return touchPoints > 0 && !globalThis.matchMedia?.('(pointer: fine)')?.matches;
        } catch {
            return false;
        }
    };

    const isMobileFocusViewport = () => mobileFocusMode
        && (globalThis.innerWidth || document.documentElement?.clientWidth || 1024) <= 767
        && isCoarsePointer();

    function syncClasses() {
        const active = Boolean(state.mobileFocusActive && isMobileFocusViewport());
        state.mobileFocusActive = active;
        const side = active ? state.editingSide : null;
        root.classList.toggle('is-mobile-editor-focus', active);
        root.classList.toggle('is-mobile-editor-focus-left', active && side === 'left');
        root.classList.toggle('is-mobile-editor-focus-right', active && side === 'right');
        const modal = root.closest('.wbo-modal');
        modal?.classList.toggle('is-mobile-editor-focus', active);
        if (active) {
            const viewport = globalThis.visualViewport;
            const height = Number(viewport?.height) || Number(globalThis.innerHeight) || 0;
            const offsetTop = Number(viewport?.offsetTop) || 0;
            if (height > 0) modal?.style.setProperty('--wbo-mobile-editor-vvh', `${height}px`);
            modal?.style.setProperty('--wbo-mobile-editor-vvtop', `${offsetTop}px`);
        } else {
            modal?.style.removeProperty('--wbo-mobile-editor-vvh');
            modal?.style.removeProperty('--wbo-mobile-editor-vvtop');
        }
        const toolbar = root.querySelector('.wbo-diffview-topbar');
        const footer = root.querySelector('[data-diff-mobile-focusbar]');
        if (toolbar) toolbar.hidden = active;
        if (footer) footer.hidden = !active;
        const title = root.querySelector('[data-diff-mobile-focus-title]');
        // Keep the live counter mounted when its normal column footer is hidden by focus mode.
        for (const key of ['left', 'right']) {
            const counter = root.querySelector(`[data-diff-stats="${key}"]`);
            const host = key === side ? root.querySelector('[data-diff-focus-stats]') : root.querySelector(`[data-diff-col="${key}"]`);
            if (counter && host && counter.parentNode !== host) host.appendChild(counter);
        }
        if (title && active) {
            const currentTitle = side === 'right' ? state.rightDraft?.title : state.leftDraft?.title;
            title.textContent = `${side === 'right' ? rightLabel : leftLabel} · ${currentTitle || '(无标题)'}`;
        }
    }

    function restoreSelection() {
        if (!state.mobileFocusActive || !state.mobileFocusSelection) return;
        const { side, start, end } = state.mobileFocusSelection;
        const textarea = root.querySelector(`[data-diff-field="${side}:content"]`);
        if (!textarea || document.activeElement !== textarea) return;
        // WHY: iOS may discard the tap-derived selection while the keyboard changes the visual viewport.
        if (textarea.selectionStart !== start || textarea.selectionEnd !== end) {
            try { textarea.setSelectionRange(start, end); } catch { /* ignore */ }
        }
    }

    function exit({ finishEditing = false, blur = false } = {}) {
        const side = state.editingSide;
        state.mobileFocusActive = false;
        state.mobileKeyboardObserved = false;
        state.mobileFocusViewportBaseline = 0;
        if (finishEditing) state.editingSide = null;
        syncClasses();
        if (blur) {
            const target = (side && root.querySelector(`[data-diff-field="${side}:content"]`))
                || (root.contains(globalThis.document?.activeElement) ? globalThis.document.activeElement : null);
            target?.blur?.();
        }
        if (finishEditing && side) {
            const backdrop = root.querySelector(`[data-diff-backdrop="${side}"]`);
            if (backdrop) setEditorSurface(backdrop, true);
            refreshInlineDiffBackdrops();
        }
        syncActions();
    }

    function enter(side) {
        if (!isMobileFocusViewport()) return;
        const alreadyEditingSide = state.mobileFocusActive && state.editingSide === side;
        state.editingSide = side;
        state.mobileFocusActive = true;
        if (!alreadyEditingSide) {
            state.mobileKeyboardObserved = false;
            state.mobileFocusViewportBaseline = Number(globalThis.visualViewport?.height)
                || Number(globalThis.innerHeight) || 0;
        }
        syncClasses();
    }

    function handleViewportChange() {
        if (!root.isConnected) return;
        if (state.mobileFocusActive) {
            const height = Number(globalThis.visualViewport?.height) || 0;
            const baseline = state.mobileFocusViewportBaseline;
            if (!isMobileFocusViewport()) {
                exit();
            } else if (height > 0 && baseline > 0) {
                if (height < baseline - 120) state.mobileKeyboardObserved = true;
                else if (state.mobileKeyboardObserved && height >= baseline - 80) exit();
            }
            // WHY: Keyboard viewport changes may resize the editor, but never reset textarea.scrollTop.
            globalThis.requestAnimationFrame?.(restoreSelection);
            syncClasses();
        }
        syncActions();
    }

    function recordEditorSelection(textarea) {
        if (!state.mobileFocusActive || state.mobileFocusRestoring || document.activeElement !== textarea) return;
        const side = String(textarea.dataset.diffField || '').split(':')[0];
        if (!side || state.editingSide !== side) return;
        state.mobileFocusSelection = {
            side,
            start: textarea.selectionStart,
            end: textarea.selectionEnd,
        };
    }

    globalThis.addEventListener?.('resize', handleViewportChange);
    visualViewportTarget?.addEventListener?.('resize', handleViewportChange, { passive: true });
    visualViewportTarget?.addEventListener?.('scroll', handleViewportChange, { passive: true });

    function mapBackdropPointToOffset(backdrop, x, y, valueLength) {
        let range = null;
        try { range = document.caretRangeFromPoint?.(x, y) || null; } catch { /* browser fallback below */ }
        if (!range) {
            try {
                const position = document.caretPositionFromPoint?.(x, y);
                if (position) {
                    range = document.createRange();
                    range.setStart(position.offsetNode, position.offset);
                    range.collapse(true);
                }
            } catch { /* unsupported point mapping */ }
        }
        if (!range || (range.startContainer !== backdrop && !backdrop.contains(range.startContainer))) return null;
        try {
            const before = document.createRange();
            before.selectNodeContents(backdrop);
            before.setEnd(range.startContainer, range.startOffset);
            return Math.max(0, Math.min(valueLength, before.toString().length));
        } catch { return null; }
    }

    function bindRenderedControls() {
        const caretOffsets = new WeakMap();
        root.querySelectorAll('[data-diff-field$=":content"]').forEach(textarea => {
            ['input', 'select', 'keyup', 'mouseup', 'touchend'].forEach(type => {
                textarea.addEventListener(type, () => recordEditorSelection(textarea), { passive: true });
            });
        });
        root.querySelectorAll('[data-diff-backdrop]').forEach(backdrop => {
            const side = backdrop.getAttribute('data-diff-backdrop');
            if (!side) return;
            backdrop.addEventListener('pointerdown', event => {
                if (event.button !== undefined && event.button !== 0) return;
                const textarea = root.querySelector(`[data-diff-field="${side}:content"]`);
                if (!textarea) return;
                const offset = mapBackdropPointToOffset(backdrop, event.clientX, event.clientY, textarea.value.length);
                if (offset !== null) caretOffsets.set(backdrop, offset);
            }, { passive: true });
            backdrop.addEventListener('click', event => {
                if (!state.highlightDiff || state.editingSide === side) return;
                const selectedText = selectedTextWithin(backdrop, globalThis.getSelection?.());
                if (selectedText.trim()) {
                    if (side === 'left') state.leftSel = selectedText;
                    else state.rightSel = selectedText;
                    syncActions();
                    return;
                }
                if (side === 'left') state.leftSel = '';
                else state.rightSel = '';
                syncActions();
                const textarea = root.querySelector(`[data-diff-field="${side}:content"]`);
                if (!textarea || textarea.disabled || textarea.readOnly) return;
                const clickOffset = caretOffsets.has(backdrop)
                    ? caretOffsets.get(backdrop)
                    : mapBackdropPointToOffset(backdrop, event.clientX, event.clientY, textarea.value.length);
                caretOffsets.delete(backdrop);
                cancelPendingBlur();
                state.editingSide = side;
                const { scrollTop, scrollLeft } = backdrop;
                setEditorSurface(backdrop, false);
                textarea.scrollTop = scrollTop;
                textarea.scrollLeft = scrollLeft;
                focusElementPreventScroll(textarea);
                if (clickOffset !== null && clickOffset !== undefined) {
                    const point = Math.max(0, Math.min(textarea.value.length, Number(clickOffset) || 0));
                    state.mobileFocusSelection = { side, start: point, end: point };
                    try { textarea.setSelectionRange(point, point); } catch { /* ignore */ }
                    globalThis.requestAnimationFrame?.(restoreSelection);
                }
            });
        });

        const footer = root.querySelector('[data-wbo-editor-footer]');
        footer?.querySelector('[data-editor-back]')?.addEventListener('click', () => {
            cancelPendingBlur();
            requestBack(() => {
                exit({ finishEditing: true, blur: true });
                state.mobileFocusSelection = null;
                cancelPendingBlur();
            });
        });
        footer?.querySelector('[data-editor-save]')?.addEventListener('click', async () => {
            const side = state.editingSide;
            const textarea = side ? root.querySelector(`[data-diff-field="${side}:content"]`) : null;
            if (!textarea) return;
            cancelPendingBlur();
            state.mobileFocusSelection = {
                side, start: textarea.selectionStart, end: textarea.selectionEnd,
            };
            await saveDraft();
            if (!root.isConnected || !state.mobileFocusActive || side !== state.editingSide) return;
            const next = root.querySelector(`[data-diff-field="${side}:content"]`);
            if (!next) return;
            state.mobileFocusRestoring = true;
            try {
                focusElementPreventScroll(next);
                restoreSelection();
            } finally {
                state.mobileFocusRestoring = false;
            }
        });
    }

    function destroy() {
        globalThis.removeEventListener?.('resize', handleViewportChange);
        visualViewportTarget?.removeEventListener?.('resize', handleViewportChange);
        visualViewportTarget?.removeEventListener?.('scroll', handleViewportChange);
        const modal = root.closest('.wbo-modal');
        modal?.classList.remove('is-mobile-editor-focus');
        modal?.style.removeProperty('--wbo-mobile-editor-vvh');
        modal?.style.removeProperty('--wbo-mobile-editor-vvtop');
        root.classList.remove('is-mobile-editor-focus', 'is-mobile-editor-focus-left', 'is-mobile-editor-focus-right');
    }

    return {
        bindRenderedControls,
        destroy,
        enter,
        exit,
        restoreSelection,
        syncClasses,
    };
}
