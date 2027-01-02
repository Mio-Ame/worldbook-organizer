import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRepoFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function createFakeDom() {
    class FakeEventTarget {
        constructor() {
            this._listeners = new Map();
        }
        addEventListener(type, fn, opts) {
            if (!this._listeners.has(type)) this._listeners.set(type, []);
            this._listeners.get(type).push({ fn, once: Boolean(opts && opts.once) });
        }
        removeEventListener(type, fn) {
            const list = this._listeners.get(type);
            if (!list) return;
            this._listeners.set(type, list.filter((item) => item.fn !== fn));
        }
        dispatchEvent(ev) {
            const list = (this._listeners.get(ev.type) || []).slice();
            for (const item of list) {
                if (item.once) this.removeEventListener(ev.type, item.fn);
                item.fn(ev);
            }
            return true;
        }
    }

    class FakeElement extends FakeEventTarget {
        constructor(tagName = 'div') {
            super();
            this.tagName = String(tagName).toUpperCase();
            this.parentNode = null;
            this.children = [];
            this.dataset = {};
            this.attributes = new Map();
            this.style = {
                setProperty: (k, v) => { this.style[k] = v; },
                removeProperty: (k) => { delete this.style[k]; },
            };
            this._classes = new Set();
            this.classList = {
                add: (...names) => names.forEach((n) => this._classes.add(n)),
                remove: (...names) => names.forEach((n) => this._classes.delete(n)),
                contains: (n) => this._classes.has(n),
            };
            this._rect = { left: 20, top: 40, right: 120, bottom: 72, width: 100, height: 32 };
        }
        get isConnected() {
            let cur = this;
            while (cur) {
                if (cur === doc.body || cur === doc.documentElement) return true;
                cur = cur.parentNode;
            }
            return false;
        }
        appendChild(child) {
            if (child.parentNode) child.remove();
            child.parentNode = this;
            this.children.push(child);
            return child;
        }
        remove() {
            if (!this.parentNode) return;
            this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
            this.parentNode = null;
        }
        contains(target) {
            if (target === this) return true;
            return this.children.some((c) => c.contains(target));
        }
        setAttribute(name, value) {
            this.attributes.set(name, String(value));
        }
        getAttribute(name) {
            return this.attributes.has(name) ? this.attributes.get(name) : null;
        }
        hasAttribute(name) {
            return this.attributes.has(name);
        }
        closest(selector) {
            if (selector === 'dialog[open]') {
                let cur = this;
                while (cur) {
                    if (cur.tagName === 'DIALOG' && cur.hasAttribute('open')) return cur;
                    cur = cur.parentNode;
                }
            }
            return null;
        }
        getBoundingClientRect() {
            return { ...this._rect };
        }
    }

    const doc = new FakeEventTarget();
    doc.documentElement = new FakeElement('html');
    doc.body = new FakeElement('body');
    doc.documentElement.appendChild(doc.body);
    doc.createElement = (tag) => new FakeElement(tag);
    doc.querySelector = () => null;
    doc.querySelectorAll = () => [];

    const win = new FakeEventTarget();
    win.innerWidth = 1024;
    win.innerHeight = 768;
    win.visualViewport = new FakeEventTarget();
    win.visualViewport.width = 1024;
    win.visualViewport.height = 768;
    win.visualViewport.offsetLeft = 0;
    win.visualViewport.offsetTop = 0;
    win.requestAnimationFrame = (cb) => { cb(); return 1; };
    win.cancelAnimationFrame = () => {};
    win.getComputedStyle = () => ({ position: 'static', fontSize: '14px', fontFamily: 'sans-serif' });

    return { FakeElement, doc, win };
}

test('R22-5: resolvePortalHost & mountAnchoredPortal full lifecycle contract', async () => {
    const { FakeElement, doc, win } = createFakeDom();
    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    const prevElement = globalThis.Element;
    const prevHTMLElement = globalThis.HTMLElement;
    const prevRAF = globalThis.requestAnimationFrame;
    const prevCAF = globalThis.cancelAnimationFrame;
    const prevAdd = globalThis.addEventListener;
    const prevRemove = globalThis.removeEventListener;

    globalThis.document = doc;
    globalThis.window = win;
    globalThis.Element = FakeElement;
    globalThis.HTMLElement = FakeElement;
    globalThis.requestAnimationFrame = win.requestAnimationFrame;
    globalThis.cancelAnimationFrame = win.cancelAnimationFrame;
    globalThis.addEventListener = win.addEventListener.bind(win);
    globalThis.removeEventListener = win.removeEventListener.bind(win);

    try {
        const mod = await import('../src/anchored-popover.js');

        // 1. resolvePortalHost prefers explicitHost -> dialog[open] -> document.body
        const explicitHost = doc.createElement('div');
        doc.body.appendChild(explicitHost);
        const dialog = doc.createElement('dialog');
        dialog.setAttribute('open', '');
        doc.body.appendChild(dialog);
        const anchorInDialog = doc.createElement('button');
        dialog.appendChild(anchorInDialog);
        const anchorInBody = doc.createElement('button');
        doc.body.appendChild(anchorInBody);

        assert.equal(mod.resolvePortalHost(anchorInDialog, explicitHost), explicitHost);
        assert.equal(mod.resolvePortalHost(anchorInDialog), dialog);
        assert.equal(mod.resolvePortalHost(anchorInBody), doc.body);

        // 2. mountAnchoredPortal lifecycle: class, dataset, aria-expanded, Escape, onDispose, idempotent close
        const portal = doc.createElement('div');
        let dismissed = 0;
        let disposed = 0;
        const handle = mod.mountAnchoredPortal({
            id: 'test-portal-lifecycle',
            portal,
            anchor: anchorInDialog,
            manageAriaExpanded: true,
            onDismiss: () => { dismissed += 1; },
            onDispose: () => { disposed += 1; },
        });

        assert.equal(handle.host, dialog);
        assert.equal(portal.parentNode, dialog);
        assert.equal(portal.classList.contains('wbo-anchored-portal'), true);
        assert.equal(portal.dataset.wboPortalId, 'test-portal-lifecycle');
        assert.equal(anchorInDialog.getAttribute('aria-expanded'), 'true');
        assert.equal(handle.isClosed(), false);

        // Trigger Escape dismiss
        doc.dispatchEvent({ type: 'keydown', key: 'Escape', stopPropagation() {} });
        assert.equal(dismissed, 1);
        assert.equal(disposed, 1);
        assert.equal(handle.isClosed(), true);
        assert.equal(portal.isConnected, false);
        assert.equal(anchorInDialog.getAttribute('aria-expanded'), 'false');

        // Idempotent second close
        handle.close();
        assert.equal(disposed, 1);

        // 3. wbo:popover-close event triggers close cleanly
        const portal2 = doc.createElement('div');
        let disposed2 = 0;
        const handle2 = mod.mountAnchoredPortal({
            id: 'test-portal-event',
            portal: portal2,
            anchor: anchorInBody,
            onDispose: () => { disposed2 += 1; },
        });
        assert.equal(portal2.parentNode, doc.body);
        portal2.dispatchEvent({ type: 'wbo:popover-close' });
        assert.equal(handle2.isClosed(), true);
        assert.equal(disposed2, 1);
        assert.equal(portal2.isConnected, false);
    } finally {
        globalThis.document = prevDocument;
        globalThis.window = prevWindow;
        globalThis.Element = prevElement;
        globalThis.HTMLElement = prevHTMLElement;
        globalThis.requestAnimationFrame = prevRAF;
        globalThis.cancelAnimationFrame = prevCAF;
        globalThis.addEventListener = prevAdd;
        globalThis.removeEventListener = prevRemove;
    }
});

test('R22-5: all 6 portal consumers migrated to anchored-popover base & CSS guards present', () => {
    const anchoredJs = readRepoFile('src/anchored-popover.js');
    assert.match(anchoredJs, /export function resolvePortalHost\(/);
    assert.match(anchoredJs, /export function positionAnchoredPortal\(/);
    assert.match(anchoredJs, /export function mountAnchoredPortal\(/);
    assert.match(anchoredJs, /pop\.classList\.add\('wbo-anchored-portal'\)/);

    // 1. panel-stitch.js: all 9 portals via mountStitchPortal -> mountAnchoredPortal, 0 raw body.appendChild in mountActiveBodyPortals
    const stitchJs = readRepoFile('src/panel-stitch.js');
    assert.match(stitchJs, /import\s*\{[^}]*mountAnchoredPortal[^}]*\}\s*from\s*'\.\/anchored-popover\.js'/);
    const mountFnStart = stitchJs.indexOf('function mountActiveBodyPortals(');
    assert.notEqual(mountFnStart, -1, 'mountActiveBodyPortals should exist');
    const mountFnEnd = stitchJs.indexOf('\nfunction ', mountFnStart + 40);
    const mountFnSlice = mountFnEnd > mountFnStart ? stitchJs.slice(mountFnStart, mountFnEnd) : stitchJs.slice(mountFnStart);
    assert.equal(/document\.body\.appendChild\(/.test(mountFnSlice), false, 'mountActiveBodyPortals must not use raw document.body.appendChild');
    for (const portalId of [
        'stitch-tools-menu',
        'stitch-compact-fav',
        'stitch-row-menu',
        'stitch-pane-toolbox',
        'stitch-preset-group-menu',
        'stitch-replace',
        'stitch-create-menu',
        'stitch-preset-picker',
        'stitch-syntax-popover',
    ]) {
        assert.ok(mountFnSlice.includes(`'${portalId}'`), `panel-stitch.js should mount ${portalId} via mountStitchPortal`);
    }

    // 2. entry-accordion.js:2163 migrated
    const accJs = readRepoFile('src/entry-accordion.js');
    assert.match(accJs, /import\s*\{[^}]*mountAnchoredPortal[^}]*\}\s*from\s*'\.\/anchored-popover\.js'/);
    assert.match(accJs, /id:\s*'acc-fav-picker'/);

    // 3. panel-settings.js:2364 migrated (and preserves wbo-diag-menu wbo-theme-scope)
    const settingsJs = readRepoFile('src/panel-settings.js');
    assert.match(settingsJs, /import\s*\{[^}]*mountAnchoredPortal[^}]*\}\s*from\s*'\.\/anchored-popover\.js'/);
    assert.match(settingsJs, /id:\s*'settings-diag-menu'/);
    assert.match(settingsJs, /menu\.className\s*=\s*'wbo-diag-menu wbo-theme-scope'/);

    // 4. external-group-filter.js:330,402 migrated
    const extFilterJs = readRepoFile('src/native-filter/external-group-filter.js');
    assert.match(extFilterJs, /import\s*\{[^}]*mountAnchoredPortal[^}]*\}\s*from\s*'\.\.\/anchored-popover\.js'/);
    assert.match(extFilterJs, /id:\s*`ext-group-\$\{role\}`/);

    // 5. panel-search-view.js:178 passes wbo-anchored-portal
    const searchViewJs = readRepoFile('src/panel-search-view.js');
    assert.match(searchViewJs, /wbo-search-opts-popover wbo-anchored-portal/);

    // 6. styles/10-base-window.css: body.no-blur + iOS @supports fallback
    const baseCss = readRepoFile('styles/10-base-window.css');
    assert.match(baseCss, /body\.no-blur\s+:is\([\s\S]*?\.wbo-anchored-portal[\s\S]*?\.wbo-diag-menu/);
    assert.match(baseCss, /@supports\s*\(-webkit-touch-callout:\s*none\)\s*\{[\s\S]*?\.wbo-anchored-portal\s*\{[\s\S]*?-webkit-backdrop-filter:\s*none;\s*backdrop-filter:\s*none;/);
});

test('R22-11 B-group: silent peer switch & verified-write showUndoBanner in stitch', () => {
    // 1. stitch-fullscreen-split.js:266 silent switch preserving draft/IME/conflict guards
    const splitJs = readRepoFile('src/stitch-fullscreen-split.js');
    assert.equal(splitJs.includes('openConfirmDialog'), false, 'stitch-fullscreen-split.js should not block peer switch with openConfirmDialog');
    assert.match(splitJs, /if\s*\(closed\s*\|\|\s*composing\s*\|\|\s*applying\s*\|\|\s*switching\)/);
    assert.match(splitJs, /buffer\.blocked\(peerItem\)/);
    assert.match(splitJs, /buffer\.update\(peerItem,\s*comparison\.value\)/);

    // 2. panel-stitch.js:3949, 4403, 4434 verified writes + showUndoBanner
    const stitchJs = readRepoFile('src/panel-stitch.js');
    assert.match(stitchJs, /import\s*\{[^}]*showUndoBanner[^}]*\}\s*from\s*'\.\/panel-window\.js'/);

    const body = (name, end) => {
        const start = stitchJs.indexOf('function ' + name + '(');
        const stop = stitchJs.indexOf(end, start);
        assert.ok(start >= 0 && stop > start, name);
        return stitchJs.slice(start, stop);
    };
    for (const [name, end] of [
        ['handleDeleteEntries', 'let _favJumpSeq'],
        ['handleDissolvePresetGroup', 'function handleDeletePresetGroupWithEntries('],
        ['handleDeletePresetGroupWithEntries', 'function openRenameTargetDialog('],
    ]) {
        const block = body(name, end);
        assert.doesNotMatch(block, /openConfirmDialog/);
        assert.match(block, /await applyTargetDraftMutation\([\s\S]+?if \(!res\.ok\) \{[^}]*return;[\s\S]+?showDraftUndo\(side, res,/);
        if (name === 'handleDeleteEntries') {
            assert.match(block, /if \(removedItems\.length > 0\)[\s\S]+?showFavoriteUndo\(side, settings, removedItems,/);
            assert.match(block, /actualDeleted = Number\(res\.deletedCount\);\s*if \(actualDeleted > 0\) \{\s*showDraftUndo/);
        }
    }
    assert.match(body('showDraftUndo', 'function performUndo('), /showStitchUndo\(side, message, \(\) => performUndo\(side, action\)/);
    assert.match(body('showFavoriteUndo', 'function handleToggleEntryStar('), /showStitchUndo\(/);
    assert.match(body('showStitchUndo', 'function showFavoriteUndo('), /showUndoBanner\(/);
});
