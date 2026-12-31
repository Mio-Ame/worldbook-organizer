import { isDesktopAutoFocusAllowed } from '../panel-window.js';
import { matchesSearchTerms } from '../core/search-match.js';

export const DEFAULT_PICKER_SEARCH_PLACEHOLDER = '搜索世界书（空格多词）...';

export function matchesPickerSearch(text, query) {
    return matchesSearchTerms(text, query);
}

export function pickerSearchHtml(id, placeholder = DEFAULT_PICKER_SEARCH_PLACEHOLDER, label = '搜索世界书') {
    const ph = placeholder || DEFAULT_PICKER_SEARCH_PLACEHOLDER;
    return `
        <div class="wbo-search-wrap wbo-mp-search-wrap wbo-picker-search">
            <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
            <input type="search" class="wbo-search-input" id="${id}" aria-label="${label}" placeholder="${ph}" autocomplete="off" spellcheck="false">
    <button type="button" class="wbo-mp-search-clear" aria-label="清空搜索词" hidden><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
        </div>
    `;
}
export function bindPickerSearch(input, update) {
    const clear = input.parentElement.querySelector('.wbo-mp-search-clear');
    let composing = false;
    let committed = null;
    const sync = (immediate) => {
        clear.hidden = input.value === '';
        update(input.value, immediate);
    };
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => {
        composing = false;
        committed = input.value;
        sync(true);
    });
    input.addEventListener('input', event => {
        if (composing || event.isComposing) return;
        const duplicate = input.value === committed;
        committed = null;
        if (!duplicate) sync(false);
    });
    clear.addEventListener('pointerdown', (event) => event.preventDefault());
    clear.addEventListener('click', () => {
        if (composing) return;
        committed = null;
        input.value = '';
        sync(true);
        if (isDesktopAutoFocusAllowed()) input.focus({ preventScroll: true });
    });
}
