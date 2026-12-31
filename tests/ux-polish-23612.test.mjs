import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sanitizeMirroredSelectBackground } from '../src/native-filter/enhanced-theme.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('scan view multi-book tab shows explanation tip while keeping concise extra label', () => {
    const scanSrc = read('src/panel-scan-view.js');
    assert.match(scanSrc, /if \(s === 'extra'\) return '额外附加';/);
    assert.match(
        scanSrc,
        /key:\s*'multi'[\s\S]*?<p class="wbo-cov-multi-tip">额外附加可能是扩展\/记忆书、通用书，也可能是换卡或重复导入留下的旧版残留，不需要的可点右侧 × 解除绑定。<\/p>[\s\S]*?renderCovTable\(/,
    );

    const organizeCss = read('styles/40-organize-ai.css');
    assert.match(organizeCss, /\.wbo-cov-multi-tip\s*\{[\s\S]*?border:\s*1px solid var\(--wbo-border\);[\s\S]*?background:\s*var\(--wbo-bg-elevated\);[\s\S]*?color:\s*var\(--wbo-fg-muted\);/);
});

test('desktop accordion preview tightens left indent to 14px while preserving mobile overrides', () => {
    const accCss = read('styles/70-accordion-editor.css');
    const desktopBlock = accCss.match(/@media\s*\(min-width:\s*681px\)\s*\{\s*\.wbo-modal:not\(\[data-wbo-phone\]\)\s+\.wbo-book-preview\s*\{([\s\S]*?)\}\s*\}/);
    assert.ok(desktopBlock, 'desktop .wbo-book-preview indent rule must exist');
    assert.match(desktopBlock[1], /margin:\s*0 6px 6px 6px;/);
    assert.match(desktopBlock[1], /padding:\s*8px 10px 10px 8px;/);
    assert.match(desktopBlock[1], /border-left:\s*2px solid var\(--wbo-border-strong\);/);

    const respCss = read('styles/60-responsive-media.css');
    assert.match(respCss, /\.wbo-book-preview\s*\{\s*margin:\s*0 4px 6px 8px;\s*padding:\s*8px 8px 10px 10px;\s*\}/);
});

test('entry-groups book select removes duplicate arrows and search input resets nested borders', () => {
    const wegCss = read('src/entry-groups/style.css');
    assert.match(wegCss, /\.weg-modal #weg-book-select,\s*\.weg-modal \.weg-book-select\s*\{[\s\S]*?appearance:\s*none !important;[\s\S]*?background-image:\s*linear-gradient\(var\(--weg-surface\), var\(--weg-surface\)\) !important;/);
    assert.match(wegCss, /\.weg-modal #weg-book-select \+ \.wbo-popup-select-trigger\s*\{[\s\S]*?appearance:\s*none !important;[\s\S]*?background-image:\s*none !important;/);
    assert.match(wegCss, /\.weg-modal #weg-book-select \+ \.wbo-popup-select-trigger::after\s*\{[\s\S]*?content:\s*none !important;[\s\S]*?display:\s*none !important;/);

    const searchReset = wegCss.match(/\.weg-modal \.weg-filter-bar \.weg-search-wrap > input\[type="search"\]\.weg-search-input,[\s\S]*?\.weg-modal \.weg-search-wrap > \.weg-search-input\s*\{([\s\S]*?)\}/);
    assert.ok(searchReset, 'high-specificity search input reset must exist');
    for (const pattern of [
        /border:\s*0 !important;/,
        /border-radius:\s*0 !important;/,
        /background:\s*transparent !important;/,
        /box-shadow:\s*none !important;/,
        /outline:\s*none !important;/,
        /appearance:\s*none !important;/,
    ]) {
        assert.match(searchReset[1], pattern);
    }
});

test('sanitizeMirroredSelectBackground strips SVG arrow icons and entry-groups URLs while preserving host textures', () => {
    for (const layer of ['linear-gradient(red, blue)', 'conic-gradient(red, blue)', 'url("arrow.png")']) {
        assert.equal(sanitizeMirroredSelectBackground({}, {
            backgroundImage: layer + ', url("paper.png")',
            backgroundRepeat: 'no-repeat, repeat', backgroundPosition: 'calc(100% - 8px) 50%, center',
        }), 'url("paper.png")');
    }
    const wegSelect = { id: 'weg-book-select', closest: () => ({}) };
    assert.equal(sanitizeMirroredSelectBackground(wegSelect, { backgroundImage: 'url("data:image/svg+xml,<svg/>")' }), 'none');
    assert.equal(sanitizeMirroredSelectBackground(wegSelect, { backgroundImage: 'url("theme-arrow.png")' }), 'none');
    assert.equal(
        sanitizeMirroredSelectBackground(wegSelect, { backgroundImage: 'linear-gradient(var(--weg-surface), var(--weg-surface))' }),
        'linear-gradient(var(--weg-surface), var(--weg-surface))',
    );

    const hostSelect = { id: 'world_info', closest: () => null };
    assert.equal(
        sanitizeMirroredSelectBackground(hostSelect, { backgroundImage: 'url("theme-a.png")' }),
        'url("theme-a.png")',
    );
    assert.equal(
        sanitizeMirroredSelectBackground(hostSelect, { backgroundImage: 'url("data:image/svg+xml,%3Csvg%20viewBox%3D%220%200%2010%2010%22%3E%3C/svg%3E")' }),
        'none',
    );
    assert.equal(
        sanitizeMirroredSelectBackground(hostSelect, {
            backgroundImage: 'url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'/>"), linear-gradient(currentColor, currentColor)',
        }),
        'linear-gradient(currentColor, currentColor)',
    );
});

test('grouped-select pill rail reserves expand-button clearance in collapsed and expanded states and syncs rail class', () => {
    const baseCss = read('styles/10-base-window.css');
    assert.match(baseCss, /\.wbo-mp-pills-row \.wbo-pills-rail:not\(\.is-expanded\):has\(> \.wbo-pill-expand-btn:not\(\[hidden\]\)\) > #wbo-pop-pills\s*\{[\s\S]*?padding-inline-end:\s*14px;[\s\S]*?mask-image:\s*linear-gradient\(to right, currentColor 0, currentColor calc\(100% - 14px\), transparent 100%\);/);
    assert.match(baseCss, /\.wbo-pills-rail:not\(\.is-expanded\) \.wbo-pills-gutter\s*\{\s*display:\s*none;\s*\}/);

    const mgrCss = read('styles/20-manager-lists.css');
    assert.match(mgrCss, /\.wbo-pills-rail\.is-expanded \.wbo-pills-gutter\s*\{\s*float:\s*right;\s*width:\s*36px;\s*height:\s*28px;\s*\}/);
    assert.match(mgrCss, /\.wbo-pills-rail\.is-expanded \.wbo-pill\s*\{[\s\S]*?margin:\s*0 6px 6px 0 !important;/);

    const barJs = read('src/native-filter/dropdown-bar.js');
    assert.match(barJs, /const railEl = button\.closest\?\.\('\.wbo-pills-rail'\);\s*if \(railEl && railEl !== expandedEl && railEl\.classList\.contains\('is-expanded'\) !== expanded\)/);
});
