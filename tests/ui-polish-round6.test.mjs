import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pickerControls = fs.readFileSync(new URL('../src/native-filter/picker-controls.js', import.meta.url), 'utf8');
const groupedSelect = fs.readFileSync(new URL('../src/native-filter/grouped-select-control.js', import.meta.url), 'utf8');
const panelManager = fs.readFileSync(new URL('../src/panel-manager.js', import.meta.url), 'utf8');
const panelStitch = fs.readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');
const iconsJs = fs.readFileSync(new URL('../src/icons.js', import.meta.url), 'utf8');
const panelWindow = fs.readFileSync(new URL('../src/panel-window.js', import.meta.url), 'utf8');
const baseCss = fs.readFileSync(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
const managerCss = fs.readFileSync(new URL('../styles/20-manager-lists.css', import.meta.url), 'utf8');

test('Round 6 #1: in-panel grouped-select syncs native bindControlTaps, in-place pill renderer, and rendered collapsed-state toggle', () => {
    assert.match(pickerControls, /\[data-mp-pill\],\s*\[data-pop-pill\]/);
    for (const prefix of ['mp', 'pop']) {
        for (const action of ['pill', 'toggle', 'val', 'pin']) {
            assert.ok(pickerControls.includes(`[data-${prefix}-${action}]`));
        }
    }
    assert.match(groupedSelect, /import\s*\{\s*bindControlTaps,\s*createListScrollGuard,\s*createPillRenderer,\s*groupedPickerTargets\s*\}\s*from\s*'\.\/picker-controls\.js'/);
    assert.match(groupedSelect, /bindControlTaps\(document, pillsEl, listEl, activateControl, signal, \{ targets: groupedPickerTargets, dragged \}\)/);
    assert.match(groupedSelect, /secEl\.classList\.contains\('is-collapsed'\)/);
    assert.doesNotMatch(groupedSelect, /const willCollapse = !localCollapsed\[gid\];/);
    assert.doesNotMatch(groupedSelect, /if \(panelRoot && activePillId === gid/);
});

test('Round 6 #2: manager & stitch 工具 buttons use leading wrench icon without chevron-down arrow and stay distinct from topbar fa-toolbox', () => {
    assert.match(panelManager, /class="wbo-tool-btn wbo-mgr-tools-menu-trigger"[\s\S]*?<i class="fa-solid fa-wrench" aria-hidden="true"><\/i>\s*<span>工具<\/span>\s*<\/button>/);
    const mgrToolsBtn = panelManager.match(/<button[^>]*wbo-mgr-tools-menu-trigger[\s\S]*?<\/button>/)?.[0] || '';
    assert.doesNotMatch(mgrToolsBtn, /fa-chevron-down/);
    assert.match(iconsJs, /wrench:\s*'<path/);
    assert.match(panelStitch, /data-stitch-tools-toggle[\s\S]*?\$\{wboIcon\('wrench',\s*13\)\}<span class="wbo-stitch-tools-label">工具<\/span>/);
    const stitchToolsBtn = panelStitch.match(/<button[^>]*data-stitch-tools-toggle[\s\S]*?<\/button>/)?.[0] || '';
    assert.doesNotMatch(stitchToolsBtn, /wboIcon\('chevron-down'/);
});

test('Round 6 #3: panel fullscreen toggle & resize handles have reliable touch tap fallback, higher z-index & wider hit areas', () => {
    assert.match(panelWindow, /onFullscreenTouchDown/);
    assert.match(panelWindow, /onFullscreenTouchUp/);
    assert.match(panelWindow, /Math\.abs\(dxPtr\)\s*<\s*3\s*&&\s*Math\.abs\(dyPtr\)\s*<\s*3/);
    assert.match(baseCss, /\.wbo-resize-edge\s*\{[\s\S]*?z-index:\s*(?:var\(--wbo-z-floating,\s*40\)|42);/);
    assert.match(managerCss, /\.wbo-touch-window\s*>\s*\.wbo-resize-se\s*\{[\s\S]*?z-index:\s*45;[\s\S]*?width:\s*52px;[\s\S]*?height:\s*52px;/);
});
