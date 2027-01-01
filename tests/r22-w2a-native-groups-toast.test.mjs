import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { normalizeBookConfig, reorderNativeDisplayGroupOrder } from '../src/entry-groups/core.js';
import { formatNativeGroupCount } from '../src/entry-groups/native-view.js';
import {
    showChronoToast,
    dismissChronoToast,
    registerChronoToastHandler,
    setUndoBannerActive,
    isUndoBannerActive,
    __resetChronoToastForTest,
} from '../src/interaction-primitives.js';

const root = resolve(import.meta.dirname, '..');

test('R22-18: normalizeBookConfig preserves nativeDisplayGroupOrder and reorderNativeDisplayGroupOrder is pure presentation', () => {
    const cfg = normalizeBookConfig({
        groups: [{ id: 'g1', name: '组一' }, { id: 'g2', name: '组二' }],
        nativeDisplayGroupOrder: ['weg-db-derived:db-summary', 'g2', 'g2', '', 'g1'],
    });
    assert.deepEqual(cfg.nativeDisplayGroupOrder, ['weg-db-derived:db-summary', 'g2', 'g1']);

    const avail = ['g1', 'g2', 'weg-db-derived:db-summary'];
    const reordered = reorderNativeDisplayGroupOrder(
        avail,
        avail,
        'weg-db-derived:db-summary',
        'g1',
        false,
    );
    assert.deepEqual(reordered, ['weg-db-derived:db-summary', 'g1', 'g2']);

    const afterMove = reorderNativeDisplayGroupOrder(reordered, avail, 'weg-db-derived:db-summary', 'g1', true);
    assert.deepEqual(afterMove, ['g1', 'weg-db-derived:db-summary', 'g2']);
});

test('R22-22: formatNativeGroupCount formats cross-page 本页 X / 共 Y and same-page counts consistently', () => {
    assert.equal(
        formatNativeGroupCount({ pageCount: 3, totalCount: 10, enabledCount: 6, isDerived: false, paginated: true }),
        '本页 3 / 共 10（已开 6）',
    );
    assert.equal(
        formatNativeGroupCount({ pageCount: 4, totalCount: 4, enabledCount: 2, isDerived: false, paginated: false }),
        '已开 2/4 条',
    );
    assert.equal(
        formatNativeGroupCount({ pageCount: 2, totalCount: 8, isDerived: true, paginated: true }),
        '本页 2 / 共 8',
    );
    assert.equal(
        formatNativeGroupCount({ pageCount: 5, totalCount: 5, isDerived: true, paginated: false }),
        '(5)',
    );
});

test('R22-16: Chrono Toast singleton queues behind active undo banner and flushes once undo dismisses', () => {
    __resetChronoToastForTest();
    const events = [];
    registerChronoToastHandler((opts) => {
        events.push({ event: 'show', message: opts.message, type: opts.type });
        return () => events.push({ event: 'dismiss', message: opts.message });
    });

    showChronoToast({ message: '第一条提示', type: 'info', durationMs: 2500 });
    assert.equal(events.length, 1);
    assert.equal(events[0].message, '第一条提示');

    // Undo banner preempts active ordinary toast
    setUndoBannerActive(true);
    assert.equal(isUndoBannerActive(), true);
    assert.equal(events.some((e) => e.event === 'dismiss' && e.message === '第一条提示'), true);

    // Ordinary toast emitted while undo banner is active must wait
    showChronoToast({ message: '延后提示', type: 'success', durationMs: 2000 });
    assert.equal(events.some((e) => e.event === 'show' && e.message === '延后提示'), false);

    // Once undo banner dismisses, queued ordinary toast flushes
    setUndoBannerActive(false);
    assert.equal(isUndoBannerActive(), false);
    assert.equal(events.some((e) => e.event === 'show' && e.message === '延后提示'), true);

    dismissChronoToast();
    __resetChronoToastForTest();
});

test('R22-18/19/20/23/28/30/34 & B02: static source and CSS contracts inside W2a-D lock', async () => {
    const [
        nativeViewJs,
        panelEntriesJs,
        panelSettingsJs,
        panelWindowJs,
        nativeViewCss,
        managerListsCss,
        liquid95Css,
        liquid96Css,
        entryGroupsCss,
        baseWindowCss,
    ] = await Promise.all([
        readFile(resolve(root, 'src/entry-groups/native-view.js'), 'utf8'),
        readFile(resolve(root, 'src/entry-groups/panel-entries.js'), 'utf8'),
        readFile(resolve(root, 'src/panel-settings.js'), 'utf8'),
        readFile(resolve(root, 'src/panel-window.js'), 'utf8'),
        readFile(resolve(root, 'src/entry-groups/native-view.css'), 'utf8'),
        readFile(resolve(root, 'styles/20-manager-lists.css'), 'utf8'),
        readFile(resolve(root, 'styles/95-ui-liquid.css'), 'utf8'),
        readFile(resolve(root, 'styles/96-entry-groups-liquid.css'), 'utf8'),
        readFile(resolve(root, 'src/entry-groups/style.css'), 'utf8'),
        readFile(resolve(root, 'styles/10-base-window.css'), 'utf8'),
    ]);

    // B02: zero static diag-trace.js imports in locked entry-groups files & dynamic diag-upload.js in panel-settings.js
    assert.doesNotMatch(nativeViewJs, /from\s+['"][^'"]*diag-trace\.js['"]/);
    assert.match(nativeViewJs, /from\s+['"]\.\.\/core\/diag-proxy\.js['"]/);
    assert.doesNotMatch(panelEntriesJs, /from\s+['"][^'"]*diag-trace\.js['"]/);
    assert.match(panelEntriesJs, /from\s+['"]\.\.\/core\/diag-proxy\.js['"]/);
    assert.doesNotMatch(panelSettingsJs, /^import\s+.*diag-upload\.js/m);
    assert.match(panelSettingsJs, /import\(\s*['"]\.\/diag-upload\.js['"]\s*\)/);

    // R22-23: drawer-lifecycle integration in native-view.js
    assert.match(nativeViewJs, /onWorldInfoDrawerActiveChange/);
    assert.match(nativeViewJs, /from\s+['"]\.\.\/core\/drawer-lifecycle\.js['"]/);

    // R22-20: .weg-ui-liquid sync in native-view.js
    assert.match(nativeViewJs, /classList\.toggle\(\s*['"]weg-ui-liquid['"]/);

    // R22-30/34: settings UI bindings in correct tabs (autoCollapseLargeGroups in groups, cfmCompatMode in advanced third-party-compatibility)
    assert.match(panelSettingsJs, /autoCollapseLargeGroups/);
    assert.match(panelSettingsJs, /cfmCompatMode/);
    assert.match(panelSettingsJs, /third-party-compatibility/);
    const dropdownPaneMatch = panelSettingsJs.match(/dropdown:\s*\(cur\)\s*=>\s*\{[\s\S]*?(?=\n\s{8}[a-z]+:\s*\(cur\)\s*=>|$)/);
    assert.ok(dropdownPaneMatch, 'dropdown pane builder exists in panel-settings.js');
    assert.doesNotMatch(dropdownPaneMatch[0], /cfmCompatMode/, 'cfmCompatMode must NOT be in dropdown tab');

    // R22-16: panel-window.js registers Chrono Toast handler & undo priority without circular host import
    assert.match(panelWindowJs, /registerChronoToastHandler/);
    assert.match(panelWindowJs, /setUndoBannerActive/);
    assert.match(baseWindowCss, /\.wbo-chrono-toast\b/);

    // R22-28: contain: layout style (never paint) + prefers-reduced-motion + mobile shadow convergence
    assert.match(nativeViewCss, /contain:\s*layout style\s*;/);
    assert.doesNotMatch(nativeViewCss, /contain:[^;]*paint/);
    assert.match(managerListsCss, /contain:\s*layout style\s*;/);
    assert.doesNotMatch(managerListsCss, /contain:[^;]*paint/);
    assert.match(entryGroupsCss, /contain:\s*layout style\s*;/);
    assert.doesNotMatch(entryGroupsCss, /contain:[^;]*paint/);
    assert.match(liquid95Css, /prefers-reduced-motion:\s*reduce/);
    assert.match(liquid96Css, /prefers-reduced-motion:\s*reduce/);
});
