import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
    clearDropdownMaterialCache,
    ensureDropdownSurface,
    getCachedDropdownMaterial,
} from '../src/native-filter/bar-mount.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function createStyle(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        backgroundColor: initial.backgroundColor || 'rgba(0, 0, 0, 0)',
        backgroundImage: initial.backgroundImage || 'none',
        backgroundSize: initial.backgroundSize || 'auto',
        backgroundRepeat: initial.backgroundRepeat || 'repeat',
        backgroundPosition: initial.backgroundPosition || '0% 0%',
        backgroundAttachment: initial.backgroundAttachment || 'scroll',
        backgroundClip: initial.backgroundClip || 'border-box',
        color: initial.color || 'rgb(34, 34, 34)',
        opacity: initial.opacity || '1',
        backdropFilter: initial.backdropFilter || 'none',
        webkitBackdropFilter: initial.webkitBackdropFilter || 'none',
        filter: initial.filter || 'none',
        getPropertyValue(property) { return map.get(property) ?? ''; },
        getPropertyPriority() { return ''; },
        setProperty(property, value) { map.set(property, String(value)); },
        removeProperty(property) { map.delete(property); },
    };
}

function createEl(tagName, { className = '' } = {}) {
    const attrs = new Map();
    return {
        tagName,
        className,
        id: '',
        isConnected: true,
        dataset: {},
        style: createStyle(),
        children: [],
        parentElement: null,
        getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
        setAttribute(name, value) { attrs.set(name, String(value)); },
        removeAttribute(name) { attrs.delete(name); },
        hasAttribute(name) { return attrs.has(name); },
        getAttributeNames() { return [...attrs.keys()]; },
        getClientRects() { return []; },
        getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; },
        matches() { return false; },
        closest() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
    };
}

test('unchecked outline detection is deferred while all groups are collapsed and completes once rows appear', () => {
    const prevDoc = globalThis.document;
    const prevGcs = globalThis.getComputedStyle;
    const docEl = createEl('HTML');
    const body = createEl('BODY');
    globalThis.document = { documentElement: docEl, body, styleSheets: [], getElementById: () => null };
    clearDropdownMaterialCache();
    try {
        const refRoot = createEl('DIV');
        const refList = createEl('UL');
        for (const node of [refRoot, refList]) {
            node.style.backgroundColor = 'rgb(250, 250, 250)';
            node.style.color = 'rgb(34, 34, 34)';
        }
        const root = createEl('DIV');
        const list = createEl('UL');
        for (const node of [root, list]) {
            node.style.backgroundColor = 'rgb(250, 250, 250)';
            node.style.color = 'rgb(34, 34, 34)';
        }
        globalThis.getComputedStyle = (el, pseudo) => {
            if (el?.pseudo && pseudo) return el.pseudo[pseudo] || { display: 'none', content: 'none' };
            return el?.style || createStyle();
        };
        let rows = [];
        list.querySelectorAll = (selector) => selector.includes('input[type="checkbox"]') ? [] : rows;
        const cacheKey = 'unchecked-collapsed-key';
        const release = ensureDropdownSurface(root, list, null, {
            observe: false,
            reference: () => ({ root: refRoot, list: refList, cacheKey, dispose() {} }),
        });
        assert.equal(root._wboUncheckedDetected, false);
        assert.equal(root.hasAttribute('data-wbo-unchecked-before'), false);
        assert.equal(getCachedDropdownMaterial(cacheKey)?.uncheckedDetected, false,
            'a collapsed list must not freeze unchecked=false as valid detection');

        const row = createEl('LI');
        row.clientHeight = 30;
        row.getClientRects = () => [{}];
        row.matches = () => false;
        row.closest = () => null;
        row.style.color = 'rgb(34, 34, 34)';
        row.style.backgroundColor = 'rgba(0, 0, 0, 0)';
        row.pseudo = {
            '::before': {
                display: 'block', content: '""', width: '14px', height: '14px',
                borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'rgb(230, 230, 230)',
            },
            '::after': { display: 'none', content: 'none' },
        };
        rows = [row];
        assert.equal(root._wboRecheckUncheckedControls(), true);
        assert.equal(root._wboUncheckedDetected, true);
        assert.equal(root.hasAttribute('data-wbo-unchecked-before'), true);
        assert.ok(root.style.getPropertyValue('--wbo-dropdown-control-outline'));
        assert.equal(getCachedDropdownMaterial(cacheKey)?.uncheckedDetected, true);
        assert.equal(getCachedDropdownMaterial(cacheKey)?.attributes['data-wbo-unchecked-before'], '');

        rows = [];
        release.refresh();
        assert.equal(root.hasAttribute('data-wbo-unchecked-before'), true,
            'a later collapsed refresh must not overwrite the completed detection');
        assert.ok(root.style.getPropertyValue('--wbo-dropdown-control-outline'));
        release();
    } finally {
        clearDropdownMaterialCache();
        globalThis.document = prevDoc;
        globalThis.getComputedStyle = prevGcs;
    }
});

test('global dropdown fold uses in-place DOM fast path and defers diagnostic measurement', () => {
    const global = read('src/native-filter/global-dropdown.js');
    assert.match(global, /const fastPath = Boolean\(canFastPath && targetHead/);
    assert.match(global, /syncFoldControl\(targetHead, collapsedNow\);/);
    assert.match(global, /row\.classList\.toggle\('wbo-global-group-collapsed', collapsedNow\);/);
    assert.match(global, /row\.classList\.toggle\('wbo-dd-forced-hidden', collapsedNow\);/);
    assert.match(global, /let ownFoldMutationDepth = 0;/);
    assert.match(global, /if \(ownFoldMutationDepth > 0\) \{\s*observer\.takeRecords\(\);/);
    assert.match(global, /scheduleFoldDiagnostics\(\{ gid, fold, collapsedNow, refreshFit: true \}\);/);
    const diagStart = global.indexOf('const scheduleFoldDiagnostics =');
    const diagEnd = global.indexOf('const unbindFold =', diagStart);
    const diag = global.slice(diagStart, diagEnd);
    assert.match(diag, /requestAnimationFrame\(run\)/);
    assert.match(diag, /measureFoldRows\(resultsList, diagRows\)/);
    assert.match(global, /dropdownEl\._wboRecheckUncheckedControls\?\.\(\);/);
});

test('pill expansion does not remeasure expanded rail or rerun resize work during its guard', () => {
    const native = read('src/native-filter/dropdown-bar.js');
    const start = native.indexOf('function bindDropdownPillsExpansion(');
    const end = native.indexOf('function bindDropdownPillsExpansion(', start + 10);
    const fn = native.slice(start, end > start ? end : start + 9000);
    assert.match(fn, /if \(expandedEl\.classList\.contains\('is-expanded'\)\) return true;/);
    assert.doesNotMatch(fn, /const wasExpanded = expandedEl\.classList\.contains\('is-expanded'\);/);
    assert.doesNotMatch(fn, /if \(wasExpanded\) expandedEl\.classList\.remove\('is-expanded'\);/);
    assert.match(fn, /if \(pillsState\.guardUntil\(\) > Date\.now\(\)\) return;\s*if \(pills\.isConnected\) pillsState\.schedule\(sync\);/);
    assert.match(fn, /preferExpanded = !expandedEl\.classList\.contains\('is-expanded'\);/);
});

test('material event-driven finite probes, visibility gate and html/body attribute filter are narrowed', () => {
    const barMount = read('src/native-filter/bar-mount.js');
    assert.doesNotMatch(barMount, /globalThis\.setInterval\(/);
    assert.match(barMount, /externalProbeDelays = \[0, 350, 1500, 5000\]/);
    assert.match(barMount, /visibilityState (?:===|!==) 'visible'/);
    assert.match(barMount, /root\.hidden \|\| root\.style\?\.display === 'none'/);
    assert.match(barMount, /root\.dataset\?\.wboPalette && root\.dataset\.wboPalette !== 'host'\) return;/);
    assert.match(barMount, /observer\?\.observe\(node, \{ attributes: true, attributeFilter: \['class', 'style'\] \}\);/);
    assert.match(barMount, /uncheckedMaterial\.detected/);
    assert.match(barMount, /_wboRecheckUncheckedControls = recheckUncheckedControls;/);
});

test('mobile favorite click updates duplicate stars locally when favorites are collapsed', () => {
    const mobile = read('src/native-filter/mobile-editor-picker.js');
    assert.match(mobile, /const favoritesExpanded = Boolean\(favoritesSec && !favoritesSec\.classList\.contains\('is-collapsed'\)/);
    assert.match(mobile, /if \(activePillId !== SPECIAL_GROUPS\.PINNED && !favoritesExpanded\) \{/);
    assert.match(mobile, /for \(const btn of listEl\.querySelectorAll\('\[data-mp-pin\]'\)\)/);
    assert.match(mobile, /btn\.querySelector\('svg'\)\?\.setAttribute\('fill', nextPinned \? 'currentColor' : 'none'\);/);
    assert.match(mobile, /countEl\.textContent = String\(pinnedCount\);/);
    assert.match(mobile, /renderPills\(\{ refreshSurface: false \}\);\s*restorePillBarNextFrame\(\);\s*return;/);
});

test('collapsing one global group in the all view keeps all other group heads as the same DOM nodes', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevJQ = globalThis.jQuery;
    let nativeMod;
    try {
        nativeMod = await import('../src/native-filter.js');
        const { enhanceOpenGlobalDropdown } = await import('../src/native-filter/global-dropdown.js');
        const { normalizeSettings, classifyWorldbooks } = await import('./core-prelude.mjs');
        const drawer = dom.doc.createElement('div');
        drawer.id = 'WorldInfo';
        const multi = dom.doc.createElement('div');
        multi.id = 'WIMultiSelector';
        const globalSel = dom.doc.createElement('select');
        globalSel.id = 'world_info';
        globalSel.multiple = true;
        for (const name of ['BookA', 'BookB', 'BookC']) {
            const opt = dom.doc.createElement('option');
            opt.value = name;
            opt.textContent = name;
            globalSel.appendChild(opt);
        }
        multi.appendChild(globalSel);
        drawer.appendChild(multi);
        dom.doc.body.appendChild(drawer);
        const dropdownEl = dom.doc.createElement('div');
        dropdownEl.className = 'select2-dropdown';
        const resultsWrap = dom.doc.createElement('span');
        resultsWrap.className = 'select2-results';
        const resultsList = dom.doc.createElement('div');
        resultsList.className = 'select2-results__options';
        for (const name of ['BookA', 'BookB', 'BookC']) {
            const li = dom.doc.createElement('li');
            li.className = 'select2-results__option select2-results__option--selectable';
            li.innerHTML = `<span class="wbo-s2-item" data-wbo-world="${name}">${name}</span>`;
            resultsList.appendChild(li);
        }
        resultsWrap.appendChild(resultsList);
        dropdownEl.appendChild(resultsWrap);
        dom.doc.body.appendChild(dropdownEl);
        const settings = normalizeSettings({
            groups: [
                { id: 'g1', name: 'Group 1', color: '#5b8def', collapsed: false },
                { id: 'g2', name: 'Group 2', color: '#5b8def', collapsed: false },
            ],
            assignments: { BookA: 'g1', BookB: 'g1', BookC: 'g2' },
            outsideDropdownFollowHostTheme: false,
        });
        const cls = classifyWorldbooks({
            worldNames: ['BookA', 'BookB', 'BookC'],
            bindingMap: new Map(),
            settings,
        });
        delete globalThis.jQuery;
        nativeMod.applyAllNativeWorldFilters(cls, settings, { force: true });
        nativeMod.setActiveGlobalPillId('__all__');
        nativeMod.setSessionGlobalPillId('__all__');
        const select2Instance = { $dropdown: [dropdownEl], trigger: () => {} };
        globalThis.jQuery = (target) => ({
            data: (key) => (key === 'select2' && target === globalSel ? select2Instance : null),
            hasClass: () => false,
            trigger: () => {},
            on: () => {},
            off: () => {},
            val: () => undefined,
        });
        enhanceOpenGlobalDropdown(globalSel);
        const heads = [...resultsList.querySelectorAll('li.wbo-global-group-head')];
        const head1 = heads.find((h) => h.textContent.includes('Group 1'));
        const head2 = heads.find((h) => h.textContent.includes('Group 2'));
        assert.ok(head1 && head2);
        const head2Text = head2.textContent;
        const otherRow = resultsList.querySelector('li[data-wbo-fold-row-group="g2"]');
        assert.ok(otherRow);
        head1.click();
        assert.equal(head1.classList.contains('is-collapsed'), true);
        assert.equal(head2.isConnected, true);
        assert.equal([...resultsList.querySelectorAll('li.wbo-global-group-head')].includes(head2), true);
        assert.equal(head2.textContent, head2Text);
        assert.equal(resultsList.querySelector('li[data-wbo-fold-row-group="g2"]'), otherRow);
        assert.equal(otherRow.classList.contains('wbo-dd-forced-hidden'), false);
        assert.equal(resultsList.querySelector('li[data-wbo-fold-row-group="g1"]').classList.contains('wbo-dd-forced-hidden'), true);
    } finally {
        nativeMod?.teardownNativeFilters?.();
        if (prevJQ === undefined) delete globalThis.jQuery;
        else globalThis.jQuery = prevJQ;
        dom.restore();
    }
});
