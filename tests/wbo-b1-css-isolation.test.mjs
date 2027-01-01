import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

function listAllCssFiles() {
    const out = [];
    const walk = (dir) => {
        for (const entry of readdirSync(resolve(root, dir))) {
            const rel = join(dir, entry);
            const full = resolve(root, rel);
            const st = statSync(full);
            if (st.isDirectory()) walk(rel);
            else if (entry.endsWith('.css')) out.push(rel.replace(/\\/g, '/'));
        }
    };
    walk('styles');
    walk('src');
    return out.sort();
}

test('WB-01.1: :root has zero dark switch token leaks and all 4 semantic --wbo-sw-* tokens live on theme roots', () => {
    const baseCss = read('styles/10-base-window.css');
    const rootBlocks = [...baseCss.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => m[1]);
    assert.ok(rootBlocks.length >= 1, ':root block must exist in 10-base-window.css');
    for (const body of rootBlocks) {
        assert.doesNotMatch(body, /--wbo-track-on|--wbo-switch-thumb-on|--wbo-switch-on-bg|--wbo-switch-off-bg|--wbo-switch-thumb\s*:/);
    }
    assert.doesNotMatch(baseCss, /:root,\s*\.wbo-theme-dark\s*\{/);

    for (const token of ['--wbo-sw-track-off', '--wbo-sw-track-on', '--wbo-sw-thumb-off', '--wbo-sw-thumb-on']) {
        assert.ok(baseCss.includes(token), `10-base-window.css must define ${token}`);
        assert.ok(read('styles/95-ui-liquid.css').includes(token), `95-ui-liquid.css must define ${token}`);
        assert.ok(read('styles/96-entry-groups-liquid.css').includes(token), `96-entry-groups-liquid.css must define ${token}`);
        assert.ok(read('src/entry-groups/style.css').includes(token), `src/entry-groups/style.css must define ${token}`);
    }

    // Host ::before ghost cleanup on .wbo-switch-input without touching ::after thumb
    assert.match(baseCss, /\.wbo-switch-input:not\(\[hidden\]\)::before\s*\{[^}]*content:\s*none\s*!important;/);
    assert.match(baseCss, /\.wbo-switch-input:not\(\[hidden\]\)::after\s*\{[^}]*background:\s*var\(--wbo-sw-thumb-off,\s*#ffffff\)\s*!important;/);
});

test('WB-01.2: #weg-btn-new-group stays neutral liquid pill and is excluded from primary solid accent fill', () => {
    const wegLiquid = read('styles/96-entry-groups-liquid.css');
    assert.match(wegLiquid, /\.weg-btn\.weg-btn-primary:not\(#weg-btn-new-group\)/);
    assert.match(wegLiquid, /\.weg-btn#weg-btn-new-group/);
});

test('WB-01.3: zero data-wbo-ios-blur exceptions in 95/96 and zero outside-@supports backdrop-filter/blur( literals across all CSS', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');
    assert.doesNotMatch(css95, /data-wbo-ios-blur/);
    assert.doesNotMatch(css96, /data-wbo-ios-blur/);
    assert.match(css96, /@supports\s*\(-webkit-touch-callout:\s*none\)\s*\{[\s\S]*?\.weg-ui-liquid,[\s\S]*?backdrop-filter:\s*none\s*!important;/);

    const allCss = listAllCssFiles();
    const outsideHits = [];
    for (const rel of allCss) {
        const lines = read(rel).split(/\r?\n/);
        let depth = 0;
        const supportsDepths = [];
        for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i];
            if (/@supports\b/.test(line)) supportsDepths.push(depth);
            if (/backdrop-filter|blur\(/.test(line) && supportsDepths.length === 0) {
                outsideHits.push(`${rel}:${i + 1}: ${line.trim()}`);
            }
            for (const ch of line) {
                if (ch === '{') depth += 1;
                else if (ch === '}') {
                    depth = Math.max(0, depth - 1);
                    while (supportsDepths.length && depth <= supportsDepths[supportsDepths.length - 1]) {
                        supportsDepths.pop();
                    }
                }
            }
        }
    }
    assert.deepEqual(outsideHits, [], `Found backdrop-filter/blur( outside @supports:\n${outsideHits.join('\n')}`);
});

test('WB-01.4 & Redline Ratchet: non-protected CSS :has( <= 41 raw / <= 39 stripped and dropdown modes isolated', () => {
    const protectedCss = new Set(['styles/30-dropdown-select2.css', 'styles/31-editor-dropdown.css']);
    let rawCount = 0;
    let strippedCount = 0;
    for (const rel of listAllCssFiles()) {
        if (protectedCss.has(rel)) continue;
        const txt = read(rel);
        const stripped = txt.replace(/\/\*[\s\S]*?\*\//g, '');
        rawCount += (txt.match(/:has\(/g) || []).length;
        strippedCount += (stripped.match(/:has\(/g) || []).length;
    }
    assert.ok(rawCount <= 41, `Expected raw non-protected :has( <= 41, got ${rawCount}`);
    assert.ok(strippedCount <= 39, `Expected comment-stripped non-protected :has( <= 39, got ${strippedCount}`);

    const baseCss = read('styles/10-base-window.css');
    assert.match(baseCss, /\[data-wbo-dropdown-mode="pills"\]/);
    assert.match(baseCss, /\[data-wbo-dropdown-mode="external"\]/);
    assert.match(baseCss, /\[data-wbo-dropdown-mode="drilldown"\]/);
    assert.match(read('styles/60-responsive-media.css'), /\[data-wbo-dropdown-mode="pills"\]/);
    assert.match(read('styles/80-quick-hub-picker.css'), /\[data-wbo-dropdown-mode="external"\]/);
});

test('WB-03/04/06 companion contracts: stage bar, unified editor footer, syntax pulse, diffview dimensions bar', () => {
    const wegCss = read('src/entry-groups/style.css');
    assert.match(wegCss, /\[data-weg-stage-bar\]/);
    assert.match(wegCss, /\[data-weg-resize-handle\]/);
    // Never add overflow: hidden on .weg-group-card
    const cardBlocks = [...wegCss.matchAll(/\.weg-group-card\s*\{([^}]*)\}/g)].map((m) => m[1]);
    for (const body of cardBlocks) {
        assert.doesNotMatch(body, /overflow(?:-[xy])?\s*:\s*hidden/i);
    }

    const accCss = read('styles/70-accordion-editor.css');
    assert.match(accCss, /\[data-wbo-editor-footer\]/);
    assert.match(accCss, /\.is-wbo-syntax-pulse/);
    assert.match(accCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

    const stitchCss = read('styles/90-stitch-dedup.css');
    assert.match(stitchCss, /\.wbo-diffview-dimensions-bar/);
    assert.match(stitchCss, /\[data-diff-syntax-slot\][\s\S]*?flex-shrink:\s*0;/);

    const cmpCss = read('styles/93-compare-editor.css');
    assert.match(cmpCss, /\.wbo-split-editor\s+\[data-wbo-editor-footer\]/);
});
