import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('audit 2.35.486 round 2: entry-group toggle/batch/collapse are local and UID-free', () => {
    const panel = read('src/entry-groups/panel.js') + read('src/entry-groups/panel-entries.js');
    assert.match(panel, /function syncEntryToggleResultInPlace/);
    assert.match(panel, /function syncBatchSelectionUiInPlace/);
    assert.match(panel, /wrap\?\.classList\.toggle\('is-expanded', expanded\)|card\.classList\.toggle\('is-collapsed', collapsed\)/);
    assert.doesNotMatch(panel, /已更新条目分组与显示顺序/);
    assert.match(read('src/entry-groups/style.css'), /\.weg-entry-uid\s*\{\s*display:\s*none !important;/);
});

test('audit 2.35.486 round 2: diff/dedup/organize/save paths keep scroll and avoid whole rebuilds', () => {
    const diff = read('src/panel-stitch-diff.js');
    assert.match(diff, /function render\(\{ preserveScroll = false \}/);
    assert.ok((diff.match(/render\(\{ preserveScroll: true \}\)/g) || []).length >= 6);
    assert.match(diff, /mountJumpPopoverLocal/);
    const dedup = read('src/panel-dedup.js');
    assert.doesNotMatch(dedup, /nextBodyEl\.scrollTop = savedScroll/);
    assert.match(dedup, /renderBindingDetailHtml\(name\)/);
    assert.match(dedup, /class="wbo-dedup-footer"\$\{selectedArr\.length === 0 \? ' hidden' : ''\}/);
    const organize = read('src/panel-organize.js');
    assert.match(organize, /const savedTop = list\.scrollTop;[\s\S]*list\.scrollTop = savedTop;/);
});

test('audit 2.35.486 round 2: core algorithms and guards stay fixed', () => {
    const dedup = read('src/core/stitch-dedup.js');
    assert.match(dedup, /const latestRank =/);
    assert.match(dedup, /\(2\) > \(1\) > base/);
    const diff = read('src/core/stitch-diff.js');
    assert.match(diff, /pushBoundedUnit/);
    assert.match(diff, /const chunkSize = 32/);
    const stitch = read('src/panel-stitch.js');
    assert.doesNotMatch(stitch, /data-pane-load-more|显示更多（还有/);
    assert.doesNotMatch(stitch, /leftRenderLimit|rightRenderLimit/);
    assert.match(stitch, /if \(originIsVirtual \|\| !isOriginActiveOnSide\(\)\) return;/);
    assert.match(stitch, /if \(kind === 'favorites' \|\| isVirtualSide\(side\)\) return;/);
    const scan = read('src/panel-scan-view.js');
    assert.match(scan, /if \(cancelSignal\.cancelled \|\| !modal\.isConnected\) break;/);
    const host = read('src/host.js');
    assert.match(host, /ctx\.chatMetadata\.world_info = cleanOld;/);
});

test('audit 2.35.486 round 2: font/theme/portal/scroll cleanup wiring', () => {
    assert.match(read('src/entry-groups/panel-theme.js'), /applyPanelFontToElement\(modalEl, null, settings\.mainPanelFont/);
    assert.match(read('src/panel-settings.js'), /\.wbo-modal, \.wbo-theme-scope, \.wbo-stitch-portal-popover, \.weg-modal, \.weg-floating-menu/);
    assert.match(read('src/panel-stitch.js'), /wbo-stitch-group-more-menu wbo-stitch-portal-popover/);
    assert.match(read('styles/10-base-window.css'), /\.wbo-modal,\s*\n\.wbo-theme-scope\s*\{[^}]*user-select:\s*none/);
    assert.match(read('src/panel-search-results.js'), /middleNameHtml\(meta\?\.primaryTitle/);
    assert.match(read('src/panel-stitch-ai.js'), /middleNameHtml\(name \|\| '未选择', esc\)/);
    assert.match(read('src/panel-stitch-ai.js'), /prevCandScroll/);
    assert.match(read('styles/20-manager-lists.css'), /\.wbo-modal-footer > \.wbo-btn[\s\S]*?flex: 1 1 auto/);
    assert.equal(JSON.parse(read('package.json')).type, 'module');
    const checklist = read('协作/VERIFY.md');
    for (const scenario of ['最小化', '快捷中心', '缝合', '去重列表', '主题', '字体']) {
        assert.ok(checklist.includes(scenario), '真机清单缺少 ' + scenario);
    }
});

test('stitch multi-select active state and empty footer keep compact single-row hierarchy', () => {
    const css = read('styles/90-stitch-dedup.css');
    assert.match(css, /\.wbo-stitch-chrome-btn\.is-active\s*\{[^}]*color-mix\(in srgb, var\(--wbo-st-active\) 14%, var\(--wbo-st-card-on\)\)/);
    assert.match(css, /\.wbo-stitch-chrome-btn\.is-active\s*\{[^}]*border-color:\s*color-mix\(in srgb, var\(--wbo-st-active\) 48%, var\(--wbo-st-border\)\)/);
    assert.match(css, /\.wbo-stitch-chrome-btn\.is-active\s*\{[^}]*font-weight:\s*600/);
    assert.match(css, /\.wbo-stitch-multi-btn\.is-multi-on,\s*\.wbo-stitch-multi-btn\.is-multi-mixed\s*\{[^}]*color-mix\(in srgb, var\(--wbo-st-active\) 14%, var\(--wbo-st-card-on\)\)/);
    assert.match(css, /\.wbo-stitch-sel-bar:not\(\.is-has-sel\)\s*\{[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap;[^}]*align-items:\s*center;[^}]*justify-content:\s*space-between;[^}]*min-height:\s*32px/);
    assert.match(css, /\.wbo-stitch-sel-bar\.is-has-sel \.wbo-stitch-sel-links:first-child/);
    assert.match(css, /\.wbo-stitch-sel-bar\.is-has-sel \.wbo-stitch-sel-links\.is-right/);
    assert.match(css, /@media \(max-width: 360px\)\s*\{\s*\.wbo-stitch-sel-bar:not\(\.is-has-sel\) \.wbo-stitch-sel-hint\s*\{\s*display:\s*none;/);
});
