import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Round 12 #1: stitch kind switch updates browse controls in place without wiping loaded pane DOM', () => {
    const js = read('src/panel-stitch.js');
    assert.match(js, /function syncSideBrowseControlsInPlace\(side\)/, 'defines syncSideBrowseControlsInPlace helper');
    assert.match(js, /if \(keepLoadedContent\)[\s\S]*?syncSideBrowseControlsInPlace\(side\);[\s\S]*?return;/, 'switchSideKind avoids full refreshPaneDom when loaded content is unchanged');
});

test('Round 12 #2: touch resized liquid glass sticky header-top uses opaque canvas base with matching specificity', () => {
    const css = read('styles/95-ui-liquid.css');
    const blocks = css.split('}');
    const translucentHeaderBlock = blocks.find((b) => b.includes('background: var(--wbo-liquid-header-bg) var(--wbo-liquid-shell-bg) !important;'));
    assert.ok(translucentHeaderBlock, 'desktop liquid header block still exists');
    assert.ok(
        !translucentHeaderBlock.includes('.wbo-touch-window.is-resized .wbo-mgr-window-scroll .wbo-modal-header-top'),
        'touch resized sticky header-top must NOT sit in the 88% translucent rule',
    );
    assert.match(
        css,
        /\.wbo-modal\.wbo-ui-liquid\.wbo-touch-window\.is-resized \.wbo-mgr-window-scroll \.wbo-modal-header-top,[\s\S]{0,220}background:\s*var\(--wbo-liquid-header-bg\)\s+var\(--wbo-liquid-canvas-base\)\s*!important;/,
        'touch resized sticky header-top is explicitly 100% opaque in liquid glass mode',
    );
    assert.match(
        css,
        /@supports \(-webkit-touch-callout: none\)[\s\S]*?\.wbo-modal\.wbo-ui-liquid\.wbo-touch-window\.is-resized \.wbo-mgr-window-scroll \.wbo-modal-header-top[\s\S]*?background:\s*var\(--wbo-liquid-header-bg\)\s+var\(--wbo-liquid-canvas-base\)\s*!important;/,
        'iOS touch-callout block also enforces opaque sticky header-top with equal specificity',
    );
});
