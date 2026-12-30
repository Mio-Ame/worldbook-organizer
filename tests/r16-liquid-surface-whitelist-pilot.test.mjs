import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('R16 D-4b: all self-owned button.wbo-tool-btn nodes carry data-wbo-surface="mgr-tool-btn"', () => {
    const files = ['src/panel-manager.js', 'src/panel-settings.js'];
    let total = 0;
    for (const rel of files) {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const matches = [...src.matchAll(/<button\b[^>]*class="[^"]*\bwbo-tool-btn\b[^"]*"[^>]*>/g)];
        assert.ok(matches.length > 0, `${rel} should render button.wbo-tool-btn`);
        for (const m of matches) {
            assert.match(
                m[0],
                /\bdata-wbo-surface="mgr-tool-btn"/,
                `Missing data-wbo-surface="mgr-tool-btn" on button in ${rel}: ${m[0]}`,
            );
            total++;
        }
    }
    assert.equal(total, 18, 'Expected 15 manager + 3 settings button.wbo-tool-btn nodes');
});

test('R16 D-4b: styles/95-ui-liquid.css gates button.wbo-tool-btn via zero-specificity :where([data-wbo-surface="mgr-tool-btn"]) and preserves exclusions', () => {
    const css = fs.readFileSync(path.join(ROOT, 'styles/95-ui-liquid.css'), 'utf8');
    const gatedMatches = css.match(/button\.wbo-tool-btn:where\(\[data-wbo-surface="mgr-tool-btn"\]\),/g) || [];
    assert.equal(gatedMatches.length, 3, 'Expected 3 Layer-3 liquid rules gated by :where([data-wbo-surface="mgr-tool-btn"])');

    // Must never use bare [data-wbo-surface=...] outside :where() which would raise specificity
    assert.doesNotMatch(css, /button\.wbo-tool-btn\[data-wbo-surface=/, 'Must wrap attribute selector in :where() for 0 extra specificity');

    // Original exclusions remain intact
    assert.match(css, /\.wbo-mgr-tools-menu-items\s*>\s*\.wbo-tool-btn/);
    assert.match(css, /\.wbo-import-suffix-mode-group\s*>\s*\.wbo-import-suffix-mode-btn:is\(\.is-active,\s*\[aria-pressed="true"\]\)/);
});
