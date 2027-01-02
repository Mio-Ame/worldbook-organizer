import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {renderTriggerModeSegmented} from '../src/interaction-primitives.js';
const read = p => readFileSync(new URL('../'+p,import.meta.url),'utf8');

test('W3b-2 group color selection, primary portal and footer contracts',()=>{
    const acc=read('src/entry-accordion.js'), stitch=read('src/panel-stitch.js');
    const css=read('styles/90-stitch-dedup.css'), liquid=read('styles/95-ui-liquid.css');
    assert.match(acc,/data-acc-delete title="永久删除此条目">\s*\$\{wboIcon\('trash-2', 12\)\} 删除\s*<\/button>/);
    assert.match(acc,/title: '删除条目',\s*message: /);
    assert.match(acc,/wbo-acc-save-status" data-acc-status role="status"/);
    assert.match(acc,/autoPosition: !mobile/);
    assert.match(acc,/viewport\?\.removeEventListener\('resize', syncSheetViewport\)/);
    assert.match(acc,/wbo-stitch-sheet-handle/);
    assert.match(read('src/panel-window.js'),/\.wbo-theme-scope:is\([^)]*\.wbo-acc-fav-popover\)/);
    assert.match(stitch,/wbo-stitch-fav-picker-check/);
    assert.match(acc,/wbo-stitch-fav-picker-check/);
    assert.match(css,/\.wbo-acc-fav-popover\.wbo-stitch-fav-picker \.wbo-stitch-fav-picker-groups \.wbo-stitch-status-pill\.is-active/);
    assert.doesNotMatch(css,/\.wbo-acc-fav-popover \.wbo-stitch-fav-picker /);
    assert.match(css,/\.wbo-stitch-fav-picker-groups \.wbo-stitch-status-pill\s*\{[^}]*border-radius: 999px/);
    assert.match(liquid,/:is\(\.wbo-modal, \.wbo-theme-scope\)\.wbo-ui-liquid :is\(button\.wbo-btn-primary, button\.wbo-stitch-chip-btn\.is-primary\)/);
});
test('W3b-2 one-line controls and slider lifecycle ownership',()=>{
    const base=read('styles/10-base-window.css');
    for (const c of ['wbo-palette-chip','wbo-redo-chip','wbo-cov-tab-bar .wbo-pill','wbo-qhub-tab','wbo-tok-tab','wbo-tok-seg','wbo-tok-badge','wbo-stitch-chip-btn','wbo-stitch-seg-btn'])
        assert.ok(base.includes('.'+c),c);
    assert.match(base,/\.wbo-mp-row-title \{ line-height: 1\.35 !important/);
    assert.match(base,/#wbo-pop-pills > \.wbo-pill\.is-active\s*\{[^}]*58%/);
    assert.match(base,/--wbo-panel-font: system-ui/);
    assert.match(base,/--wbo-panel-font: sans-serif/);
    assert.match(base,/--wbo-panel-font: serif/);
    assert.match(read('src/panel-stitch.js'),/class="wbo-stitch-kind-seg wbo-seg-track"/);
    assert.match(read('src/panel-stitch.js'),/function disposePaneKindTracks\(/);
    assert.match(read('src/panel-stitch.js'),/disposePaneKindTracks\(\);\s*root.innerHTML/);
    assert.match(read('src/panel-token-inspector.js'),/class="wbo-tok-tabs wbo-seg-track"/);
    assert.match(read('src/panel-character-replace.js'),/class="wbo-replace-segment-tabs wbo-seg-track"/);
    assert.match(renderTriggerModeSegmented({extraClass:'wbo-acc-mode-seg'}),/class="[^"]*wbo-seg-track[^"]*wbo-acc-mode-seg/);
    assert.match(read('styles/90-stitch-dedup.css'),/\.wbo-stitch-seg-btn\s*\{[^}]*border: 1px solid transparent !important/);
    assert.match(read('styles/60-responsive-media.css'),/\.wbo-modal \.wbo-acc-save-status:empty\s*\{\s*display: none/);
});
