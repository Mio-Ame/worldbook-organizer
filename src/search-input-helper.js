/** One search commit per settled input, including WebKit's compositionend/input pair.
 * Consumers own their render/query and pass the surface's AbortSignal.
 */
export function bindDebouncedImeSearch(input, onCommit, {
    delay = 80, signal, capture = false, intercept = false, onPending, onRevert, onRawInput,
} = {}) {
    let generation = 0;
    let timer = null;
    let composing = false;
    let disposed = false;
    let pending = false;
    let lastCommitted = String(input.value ?? '');
    const options = { capture };
    function cancel() {
        generation++;
        if (timer !== null) clearTimeout(timer);
        timer = null;
    }
    function commit(value) {
        if (disposed || signal?.aborted || value === lastCommitted) return;
        pending = false;
        lastCommitted = value;
        onCommit(value);
    }
    function queue() {
        cancel();
        const value = String(input.value ?? '');
        if (value === lastCommitted) {
            if (pending) { pending = false; onRevert?.(); }
            return;
        }
        if (!pending) { pending = true; onPending?.(); }
        const gen = generation;
        timer = setTimeout(() => {
            if (gen !== generation || composing || disposed || signal?.aborted) return;
            timer = null;
            const settled = String(input.value ?? '');
            if (settled === lastCommitted && pending) { pending = false; onRevert?.(); }
            else commit(settled);
        }, delay);
    }
    function start() {
        composing = true;
        cancel();
    }
    function end() {
        composing = false;
        // Do not render immediately: iOS may temporarily report an empty value,
        // then emit the finalized input event in the same composition sequence.
        queue();
    }
    function changed(event) {
        if (intercept) event.stopImmediatePropagation();
        onRawInput?.();
        if (composing || event.isComposing) return;
        queue();
    }
    const handlers = [['compositionstart', start], ['compositionend', end], ['input', changed]];
    for (const [type, handler] of handlers) input.addEventListener(type, handler, options);
    function dispose() {
        if (disposed) return;
        disposed = true;
        cancel();
        for (const [type, handler] of handlers) input.removeEventListener(type, handler, options);
        signal?.removeEventListener('abort', dispose);
    }
    if (signal?.aborted) dispose();
    else signal?.addEventListener('abort', dispose, { once: true });
    return {
        get composing() { return composing; },
        get value() { return lastCommitted; },
        cancel,
        // Navigation resets the input and baseline without dispatching a synthetic query.
        reset(value = '') {
            cancel();
            composing = false;
            pending = false;
            input.value = lastCommitted = String(value);
        },
        clear() {
            if (disposed || composing) return;
            cancel();
            input.value = '';
            if (lastCommitted === '' && pending) { pending = false; onRevert?.(); }
            else commit('');
        },
        dispose,
    };
}

/** Adapter for WBO's own search field with explicit clear button. */
export function bindPickerImeSearch(input, onCommit, options = {}) {
    const clear = input.parentElement.querySelector('.wbo-mp-search-clear');
    const sync = () => { if (clear) clear.hidden = input.value === ''; };
    const binding = bindDebouncedImeSearch(input, value => {
        sync();
        onCommit(value);
    }, { ...options, onRawInput: sync, onPending: () => { sync(); options.onPending?.(); }, onRevert: () => { sync(); options.onRevert?.(); } });
    sync();
    const down = event => event.preventDefault();
    const click = () => {
        if (binding.composing) return;
        binding.clear();
        sync();
        options.onClear?.();
    };
    clear?.addEventListener('pointerdown', down, { signal: options.signal });
    clear?.addEventListener('click', click, { signal: options.signal });
    const reset = binding.reset;
    binding.reset = value => { reset(value); sync(); };
    return binding;
}
