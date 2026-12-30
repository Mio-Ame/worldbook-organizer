import test from 'node:test';
import assert from 'node:assert/strict';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import {
    ensureDropdownSurface, clearDropdownMaterialCache, getCachedDropdownMaterial,
} from '../src/native-filter/bar-mount.js';

test('ordinary mobile heading is opaque on glass, both cache paths and fallback without leaking to other pickers', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 840 });
    const key = 'r13-ordinary';
    const cover = '--wbo-shared-head-cover';
    function sample({ id = 'wbo-mp-list', marker = true, role = '', cachedSnapshot, fast = false } = {}) {
        const root = dom.doc.createElement('div');
        const list = dom.doc.createElement('div');
        list.id = id;
        root.className = 'wbo-mp-popover';
        root.dataset.wboPalette = 'host';
        if (marker) root.dataset.wboEditorPicker = '1';
        if (role) root.dataset.wboInstanceRole = role;
        list.dataset.wboInstanceRole = 'editor';
        root.appendChild(list);
        dom.doc.body.appendChild(root);
        let sampleInfo;
        let references = 0;
        const dispose = ensureDropdownSurface(root, list, info => { sampleInfo = info; }, {
            observe: false,
            reference: () => {
                references++;
                return { cacheKey: key, cachedSnapshot };
            },
        });
        try {
            assert.equal(references, fast ? 0 : 1);
            assert.equal(sampleInfo.cacheHit, fast || Boolean(cachedSnapshot));
            if (fast || cachedSnapshot) {
                assert.equal(sampleInfo.referenceKind, fast ? 'surface-cache' : 'host-material-cache');
            }
            return root.style.getPropertyValue(cover);
        } finally {
            dispose();
            root.remove();
        }
    }
    const original = globalThis.getComputedStyle;
    try {
        globalThis.getComputedStyle = (el, pseudo) => {
            const style = original(el, pseudo);
            if (el?.className !== 'wbo-mp-popover') return style;
            return { ...style, backgroundColor: 'rgba(18, 21, 30, 0.55)', backdropFilter: 'blur(12px)' };
        };
        clearDropdownMaterialCache();
        const cold = sample();
        const snapshot = getCachedDropdownMaterial(key);
        assert.equal(snapshot.hasHostGlass, true);
        assert.match(cold, /^rgb\(\d+, \d+, \d+\)$/);
        assert.equal(snapshot.ordinaryHeadCover, cold);
        assert.equal(snapshot.sharedHeadCover, null);
        assert.equal(sample({ fast: true }), cold);
        for (const entry of [{ id: 'wbo-pop-list' }, { id: 'desktop', marker: false, role: 'editor' },
            { id: 'extra', marker: false, role: 'character-extra-desktop' }, { marker: false }]) {
            clearDropdownMaterialCache();
            assert.equal(sample({ ...entry, cachedSnapshot: snapshot }), '');
        }
        clearDropdownMaterialCache();
        assert.equal(sample({ cachedSnapshot: snapshot }), cold);
        for (const invalid of [null, 'transparent', 'rgba(1, 2, 3, 0.2)', 'initial']) {
            clearDropdownMaterialCache();
            const cachedSnapshot = { ...snapshot, ordinaryHeadCover: invalid, opaqueBase: 'rgb(71, 82, 93)' };
            assert.equal(sample({ cachedSnapshot }), cachedSnapshot.opaqueBase);
        }
    } finally {
        globalThis.getComputedStyle = original;
        clearDropdownMaterialCache();
        dom.restore();
    }
});
