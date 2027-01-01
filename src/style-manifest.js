/**
 * Authoritative stylesheet injection order.
 *
 * `style.css` is the manifest entry point (`manifest.json#css`) and merely `@import`s these
 * files in this exact order, so an external loader that links `style.css` still gets the whole
 * cascade. `index.js` links the same files directly (one `<link>` per entry, versioned) so the
 * cache-busting query applies per file.
 *
 * The order here IS the cascade order: all of these selectors have equal specificity in the
 * original single file, so swapping two entries would change the result. Do not sort this list.
 */
export const STYLE_ASSET_VERSION = '2.36.42';
export const WORKBENCH_STYLE = 'styles/90-stitch-dedup.css';
export const WORKBENCH_STYLE_SHEETS = Object.freeze([
    WORKBENCH_STYLE,
    'styles/90b-dedup-workbench.css',
    'styles/90c-stitch-ai.css',
    'styles/91-workbench-contrast.css',
    'styles/92-dedup-layout.css',
    'styles/93-compare-editor.css',
    'styles/94-entry-differences.css',
]);

export const LIQUID_STYLE_SHEETS = Object.freeze(['styles/95-ui-liquid.css', 'styles/96-entry-groups-liquid.css']);

export const STYLE_SHEETS = [
    'styles/10-base-window.css',
    'styles/20-manager-lists.css',
    'styles/30-dropdown-select2.css',
    'styles/31-editor-dropdown.css',
    'styles/40-organize-ai.css',
    'styles/50-entry-browser.css',
    'styles/60-responsive-media.css',
    'styles/70-accordion-editor.css',
    'styles/80-quick-hub-picker.css',
    'styles/81-character-replace.css',
    'styles/82-entry-search-modal.css',
    'styles/82-quick-exclusions.css',
    'styles/83-token-inspector.css',
];

// 40/50/60/70/80 include shared manager/shortcut/picker rules and stay first-frame.
export const OPTIONAL_STYLE_SHEETS = Object.freeze([
    'styles/81-character-replace.css',
    'styles/82-entry-search-modal.css',
    'styles/82-quick-exclusions.css',
    'styles/83-token-inspector.css',
]);
export const FIRST_FRAME_STYLE_SHEETS = Object.freeze(STYLE_SHEETS.filter(path =>
    !OPTIONAL_STYLE_SHEETS.includes(path) && !/^styles\/3[01]-/.test(path)));

// Feature sets are subsets of the original global cascade, never local ranks.
const [shared, dedup, ai, contrast, dedupLayout, compare, differences] = WORKBENCH_STYLE_SHEETS;
export const WORKBENCH_FEATURE_ASSETS = Object.freeze({
    favoritePicker: Object.freeze([shared, contrast]),
    favorites: Object.freeze([shared, contrast]),
    stitch: Object.freeze([shared, contrast]),
    dedup: Object.freeze([shared, dedup, contrast, dedupLayout]),
    compare: Object.freeze([shared, contrast, compare, differences]),
    ai: Object.freeze([shared, ai, contrast]),
});
