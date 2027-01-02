import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { MODULE_NAME, setManagerLayoutMode } from '../src/core/settings.js';
import { getSettings } from '../src/host.js';
import { dismissUndoBanner, showUndoBanner } from '../src/panel-window.js';

test('host normalizes v4 in place and the first same-value click survives a settings reload', t => {
    const before = globalThis.SillyTavern;
    const extensionSettings = {};
    globalThis.SillyTavern = { getContext: () => ({ extensionSettings }) };
    t.after(() => { globalThis.SillyTavern = before; });
    for (const [raw, mode, origin] of [
        [null, 'flat', 'default'],
        [{ version: 3, managerLayoutMode: 'classic', managerLayoutModeOrigin: 'default' }, 'flat', 'default'],
        [{ version: 3, managerLayoutMode: 'classic', managerLayoutModeOrigin: 'preserved' }, 'classic', 'preserved'],
        [{ version: 2, managerLayoutMode: 'flat' }, 'flat', 'preserved'],
        [{ version: 2, managerLayoutMode: 'classic' }, 'classic', 'preserved'],
    ]) {
        extensionSettings[MODULE_NAME] = raw;
        const cfg = getSettings();
        assert.equal(getSettings(), cfg);
        assert.equal(cfg.version, 4);
        assert.equal(cfg.managerLayoutMode, mode);
        assert.equal(cfg.managerLayoutModeOrigin, origin);
        assert.equal(setManagerLayoutMode(cfg, mode), true);
        extensionSettings[MODULE_NAME] = JSON.parse(JSON.stringify(cfg));
        assert.equal(getSettings().managerLayoutModeOrigin, 'explicit');
        assert.equal(setManagerLayoutMode(getSettings(), mode), false);
        assert.equal(getSettings().managerLayoutMode, mode);
    }
});

test('single global undo lasts 5000ms and a superseded timer cannot dismiss its successor', t => {
    const dom = installMockNativeFilterDom();
    t.after(() => { dismissUndoBanner(); dom.restore(); });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const first = showUndoBanner({ message: 'one' });
    t.mock.timers.tick(1000);
    const latest = showUndoBanner({ message: 'two' });
    first.dismiss();
    t.mock.timers.tick(4999);
    assert.equal(dom.doc.querySelector('.wbo-undo-banner'), latest);
    t.mock.timers.tick(1);
    assert.equal(dom.doc.querySelector('.wbo-undo-banner'), null);
});

test('stitch banners require a live matching action and never fall back to toolbar undo', () => {
    const src = readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /favUndo|wbo-stitch-fav-undo|data-fav-undo|onUndo:\s*\(\) => performUndo\(side\)/);
    assert.equal(src.match(/showUndoBanner\(/g)?.length, 1);
    assert.match(src, /durationMs: 5000/);
    assert.match(src, /undoId !== lastBannerId/);
    assert.match(src, /load !== paneLoads\[side\]/);
    assert.match(src, /record !== action\.record \|\| record\.targetKey !== targetKey/);
    assert.match(src, /draftRevisions\.get\(session\.drafts\.get\(targetKey\)\) !== afterRevision/);
    assert.match(src, /if \(!restored\) return showToast\('info'/);
    assert.doesNotMatch(src, /已恢复 \$\{removedItems\.length\}/);
});
