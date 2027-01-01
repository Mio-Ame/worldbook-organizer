import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migratePrimaryWorldbookBindings } from '../src/host-worldbook-rename.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('primary binding migrations share the caller-provided per-avatar write lock', async (t) => {
    const previousFetch = globalThis.fetch;
    let activeWrites = 0;
    let maximumConcurrentWrites = 0;
    t.after(() => { globalThis.fetch = previousFetch; });
    globalThis.fetch = async () => {
        activeWrites += 1;
        maximumConcurrentWrites = Math.max(maximumConcurrentWrites, activeWrites);
        await new Promise((resolve) => setTimeout(resolve, 12));
        activeWrites -= 1;
        return { ok: true };
    };

    const locks = new Map();
    const withAvatarLock = (avatar, task) => {
        const previous = locks.get(avatar) || Promise.resolve();
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const tail = previous.catch(() => {}).then(() => gate);
        locks.set(avatar, tail);
        return previous.catch(() => {}).then(async () => {
            try { return await task(); }
            finally {
                release();
                if (locks.get(avatar) === tail) locks.delete(avatar);
            }
        });
    };
    const character = (book) => [{ avatar: 'same-avatar.png', data: { extensions: { world: book } } }];
    const first = migratePrimaryWorldbookBindings(character('OldA'), {}, 'OldA', 'NewA', () => ({}), null, withAvatarLock);
    const second = migratePrimaryWorldbookBindings(character('OldB'), {}, 'OldB', 'NewB', () => ({}), null, withAvatarLock);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.count, 1);
    assert.equal(b.count, 1);
    assert.equal(maximumConcurrentWrites, 1);
    const host = read('src/host.js');
    assert.match(host, /\(avatar, migrate\) => withCharacterWorldbookBindingLock\(avatar, migrate\)/);
    assert.match(host, /deleteWorldInfoCacheEntry\(ctx\?\.worldInfoCache, cleanOld\)/);
    assert.match(host, /const bindingLockKey = String\(avatar \?\? ''\)\.trim\(\)/);
});

test('scan modal recovers its scan button and rejects stale diff completions', () => {
    const scan = read('src/panel-scan-view.js');
    const buttonHandler = scan.slice(scan.indexOf("modal.querySelector('#wbo-scan-all-btn')"), scan.indexOf("modal.querySelector('#wbo-import-selected-books-btn')"));
    assert.match(buttonHandler, /try\s*\{/);
    assert.match(buttonHandler, /catch\s*\(error\)/);
    assert.match(buttonHandler, /finally\s*\{/);
    assert.match(buttonHandler, /currentButton\.disabled = false/);
    assert.match(buttonHandler, /if \(scanFailed\) currentButton\.innerHTML = originalButtonHtml/);

    const diffStart = scan.indexOf('const launchPairCompare =');
    const embeddedStart = scan.indexOf("modal.querySelectorAll('[data-cov-emb-diff]')", diffStart);
    const personaStart = scan.indexOf("modal.querySelectorAll('[data-cov-clear-persona]')", embeddedStart);
    const diffHandler = scan.slice(diffStart, embeddedStart);
    const embeddedHandler = scan.slice(embeddedStart, personaStart);
    const staleGuard = /if \(!modal\.isConnected \|\| cancelSignal\.cancelled \|\| gen !== renderGen\) return;/g;
    assert.ok((diffHandler.match(staleGuard) || []).length >= 3, 'pair construction, import and error path are guarded');
    assert.match(diffHandler, /const current = \(\) => modal\.isConnected && !cancelSignal\.cancelled && gen === renderGen/);
    assert.match(diffHandler, /await readScanComparisonPair\(bookA, bookB, \{ current \}\)/);
    assert.match(diffHandler, /if \(!current\(\) \|\| results\.length !== 2\) return;/);
    assert.equal((embeddedHandler.match(staleGuard) || []).length, 4, 'character fetch, pair construction, import and error path are guarded');
    assert.match(scan, /const bindHandlers = \(\) => \{\s*const gen = \+\+renderGen/);
});

test('host scroll guard flushes a visual-viewport offset when a modal closes', async (t) => {
    const { installMockNativeFilterDom } = await import('./core-prelude.mjs');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const previousVisualViewport = globalThis.window.visualViewport;
    const previousScrollY = globalThis.window.scrollY;
    const previousScrollTo = globalThis.window.scrollTo;
    const { flushHostScrollGuard, installHostScrollGuard } = await import('../src/scroll-guard.js');
    let calls = 0;
    let dispose = null;
    try {
        globalThis.window.visualViewport = { offsetTop: 14 };
        globalThis.window.scrollY = 0;
        globalThis.window.scrollTo = () => { calls += 1; globalThis.window.scrollY = 0; };
        dispose = installHostScrollGuard();
        assert.equal(flushHostScrollGuard(), true);
        await new Promise((resolve) => setTimeout(resolve, 65));
        assert.equal(calls, 1);
        assert.equal(globalThis.window.scrollY, 0);
    } finally {
        if (typeof dispose === 'function') dispose();
        if (previousVisualViewport === undefined) delete globalThis.window.visualViewport;
        else globalThis.window.visualViewport = previousVisualViewport;
        if (previousScrollY === undefined) delete globalThis.window.scrollY;
        else globalThis.window.scrollY = previousScrollY;
        if (previousScrollTo === undefined) delete globalThis.window.scrollTo;
        else globalThis.window.scrollTo = previousScrollTo;
        dom.restore();
    }
});

test('browser source avoids ES2023 array methods unsupported by older iOS WebKit', () => {
    const walk = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        return entry.isDirectory() ? walk(path) : (/\.js$/.test(entry.name) ? [path] : []);
    });
    const browserSources = [...walk(fileURLToPath(new URL('../src/', import.meta.url))), fileURLToPath(new URL('../index.js', import.meta.url))];
    for (const path of browserSources) {
        const source = readFileSync(path, 'utf8');
        assert.doesNotMatch(source, /\.(?:findLast|toSorted|toReversed)\s*\(/, `${path} uses an unsupported array method`);
    }
});

test('slash command exits immediately while disabled and head observer filters non-style changes', () => {
    const index = read('index.js');
    assert.match(index, /callback: async \(_namedArgs, unnamedArgs\) => \{\s*if \(_disabled\) return '';/);
    const mount = read('src/native-filter/bar-mount.js');
    const observer = mount.slice(mount.indexOf('const observer = observe ? new MutationObserver'), mount.indexOf('for (const node of [document.documentElement'));
    assert.match(observer, /mutationTouchesStyleOrLink/);
    assert.match(observer, /headPaintChanged/);
    assert.match(observer, /externalPaintChanged/);
});

test('close paths flush host scroll and lightweight styles use theme-derived sizing and borders', () => {
    const windowSource = read('src/panel-window.js');
    const manager = read('src/panel-manager.js');
    const groups = read('src/entry-groups/panel.js');
    assert.match(windowSource, /import \{ flushHostScrollGuard \} from '\.\/scroll-guard\.js'/);
    assert.match(windowSource.slice(windowSource.indexOf('function closeSubModal'), windowSource.indexOf('function closeSubModal') + 120), /flushHostScrollGuard\(\)/);
    assert.match(manager.slice(manager.indexOf('function closeManagerModal'), manager.indexOf('function closeManagerModal') + 100), /flushHostScrollGuard\(\)/);
    assert.match(groups.slice(groups.indexOf('function closeEntryGroupsModal'), groups.indexOf('function closeEntryGroupsModal') + 110), /flushHostScrollGuard\(\)/);

    assert.match(read('styles/20-manager-lists.css'), /\.wbo-bind-help-btn\s*\{[^}]*font-size:\s*13px/s);
    assert.match(read('styles/10-base-window.css'), /\.wbo-up-tile\s*\{[^}]*border:\s*1px dashed var\(--wbo-border-strong, color-mix\(in srgb, currentColor 28%, transparent\)\)/s);
});

