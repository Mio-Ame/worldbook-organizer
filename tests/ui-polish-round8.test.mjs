import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Round 8.1: dedup auto-select and homologous bulk checkbox lists use createChunkedDomSync', () => {
    const dedup = read('src/panel-dedup.js');
    assert.match(dedup, /import\s*\{\s*createChunkedDomSync\s*\}\s*from\s*'\.\/chunked-dom-sync\.js'/);
    assert.match(dedup, /const\s+dedupCheckDomSync\s*=\s*createChunkedDomSync\(\{\s*batchSize:\s*90\s*\}\)/);
    assert.match(dedup, /dedupCheckDomSync\.sync\(/);
    assert.match(dedup, /dedupCheckDomSync\.cancel\(\)/);
    assert.match(dedup, /syncDedupDeleteSelectionUi\(\{\s*changedBook:\s*cb\.value\s*\}\)/);

    const entries = read('src/entry-groups/panel-entries.js');
    assert.match(entries, /import\s*\{\s*createChunkedDomSync\s*\}\s*from\s*'\.\.\/chunked-dom-sync\.js'/);
    assert.match(entries, /entrySelectionDomSync\.sync\(/);

    const organize = read('src/panel-organize.js');
    assert.match(organize, /previewProposalDomSync\.sync\(/);
});

test('Round 8.2: dedup topbar is styled as a transparent liquid toolbar, not a solid modal header slab', () => {
    const css = read('styles/95-ui-liquid.css');
    assert.doesNotMatch(css, /\.wbo-modal-header,\s*\.wbo-diffview-topbar,\s*\.wbo-stitch-fs-topbar,\s*[\r\n]+\s*\.wbo-dedup-topbar/);
    assert.doesNotMatch(css, /\.wbo-modal-header,\s*\.wbo-modal-header-top,\s*\.wbo-diffview-topbar,\s*\.wbo-stitch-fs-topbar,\s*\.wbo-dedup-topbar/);
    assert.match(css, /\.wbo-dedup-topbar,\s*\.wbo-dedup-body/);
    assert.match(css, /\.wbo-modal\.wbo-ui-liquid\s+\.wbo-dedup-topbar\s*\{[\s\S]*?border-bottom:\s*1px solid var\(--wbo-liquid-hairline\)\s*!important;/);
    assert.match(css, /background:\s*color-mix\(in srgb,\s*var\(--wbo-liquid-accent\)\s*12%,\s*var\(--wbo-liquid-sticky-base\)\)\s*!important;/);
});
