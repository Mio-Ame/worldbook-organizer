import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { WORKBENCH_STYLE_SHEETS, STYLE_ASSET_VERSION } from '../src/style-manifest.js';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('lazy sheets stay before liquid on first load and after detach', async t => {
    const original = globalThis.document;
    t.after(() => { globalThis.document = original; });
    const liquid = { href: '95-ui-liquid.css' }, children = [liquid];
    globalThis.document = {
        head: {
            querySelector(selector) { assert.equal(selector, '[data-wbo-liquid-sheet]'); return liquid; },
            insertBefore(link, before) { children.splice(children.indexOf(before), 0, link); link.isConnected = true; queueMicrotask(link.load); },
        },
        createElement() { return { dataset: {}, addEventListener(type, fn) { this[type] = fn; } }; },
    };
    const source = read('src/workbench-styles.js').replace(/^import\s+\{[^}]+\}\s+from\s+'\.\/style-manifest\.js';\n/, `const STYLE_ASSET_VERSION=${JSON.stringify(STYLE_ASSET_VERSION)}, WORKBENCH_STYLE_SHEETS=${JSON.stringify(WORKBENCH_STYLE_SHEETS)};\n`).replace("from './style-loader.js'", `from ${JSON.stringify(new URL('../src/style-loader.js', import.meta.url).href)}`)
        .replaceAll('import.meta.url', JSON.stringify('https://audit.invalid/src/workbench-styles.js'));
    const { loadWorkbenchStyles } = await import('data:text/javascript,' + encodeURIComponent(source));
    for (let pass = 0; pass < 2; pass++) {
        await loadWorkbenchStyles();
        assert.equal(children.at(-1), liquid);
        assert.deepEqual(children.slice(0, -1).map(l => new URL(l.href).pathname), WORKBENCH_STYLE_SHEETS.map(p => '/' + p));
        if (!pass) { children.slice(0,-1).forEach(l => { l.isConnected = false; }); children.splice(0, children.length - 1); }
    }
});

test('close removes overlay and schedules a scroll-neutral host paint even if either cleanup throws', () => {
    // WHY: Match the LF snippet boundary on Windows without changing the source file.
    const source = read('src/panel-manager.js').replaceAll('\r\n', '\n');
    const close = source.slice(source.indexOf('function wakeHostChatAfterManagerClose'), source.indexOf('/**\n * Open the standalone Group Manager'));
    for (const failing of ['controls', 'pill', null]) {
        let removed = false, pillCalled = false, frame;
        const props = new Map([['transform', ['scale(1)', 'important']]]);
        const chat = { isConnected: true, scrollTop: 217, scrollLeft: 3, offsetHeight: 40, style: {
            getPropertyValue: k => props.get(k)?.[0] || '', getPropertyPriority: k => props.get(k)?.[1] || '',
            setProperty: (k, v, p) => props.set(k, [v, p]), removeProperty: k => props.delete(k),
        } };
        const overlay = { hasAttribute: () => true, remove() { removed = true; }, _wboRestorePillSyncCleanup() { pillCalled = true; if (failing === 'pill') throw Error('pill'); } };
        const context = { document: { getElementById: id => id === 'chat' ? chat : removed ? null : overlay }, navigator: { userAgent: 'iPhone' }, requestAnimationFrame: fn => { frame = fn; },
            window: { removeEventListener() {} }, MANAGER_OVERLAY_ID: 'overlay', ENTRY_GROUPING_STATE_CHANGED: 'change',
            cleanupOverlayWindowControls() { if (failing === 'controls') throw Error('controls'); }, clearTimeout() {},
            _managerRowQueue: { reset() {} }, _batchSelected: new Set(), _renderedGroupBooksMap: new Map(), _previewCache: new Map(), _searchQuery: '', _mgrSearchTimer: null,
        };
        for (const name of ['flushHostScrollGuard','cancelBatchSelectionDomSync','syncPreviewEntryGrouping','syncRestorePill','closeFloatingGroupManager','destroyAllPreviewControllers','closeSubModal','cancelManagerInlineEntrySearch','closeGroupVisibilityPopover']) context[name] = () => {};
        vm.createContext(context);
        vm.runInContext(close, context);
        if (failing) assert.throws(() => context.closeManagerModal(), new RegExp(failing));
        else context.closeManagerModal();
        assert.equal(removed, true); assert.equal(pillCalled, true);
        frame();
        assert.equal(chat.scrollTop, 217); assert.equal(chat.scrollLeft, 3);
        assert.deepEqual(props.get('transform'), ['scale(1)', 'important']);
    }
});
