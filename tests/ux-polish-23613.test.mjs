import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import {
    cacheDropdownMaterial,
    clearDropdownMaterialCache,
    dropdownMaterialCacheKey,
    ensureDropdownSurface,
    getCachedDropdownMaterial,
} from '../src/native-filter/bar-mount.js';
import { mountQuickExcludeEditor } from '../src/panel-quick-exclusions.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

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

function createEl(tagName, { className = '', style = {} } = {}) {
    const attrs = new Map();
    return {
        tagName,
        className,
        isConnected: true,
        dataset: {},
        style: createStyle(style),
        children: [],
        parentElement: null,
        getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
        setAttribute(name, value) { attrs.set(name, String(value)); },
        removeAttribute(name) { attrs.delete(name); },
        hasAttribute(name) { return attrs.has(name); },
        getAttributeNames() { return [...attrs.keys()]; },
        getClientRects() { return []; },
        getBoundingClientRect() { return { width: 0, height: 0 }; },
        matches() { return false; },
        closest() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
    };
}

test('DB cleanup modal uses plain-language copy, bounded footer layout, aligned preview and breathing room', () => {
    const src = read('src/panel-db-cleanup.js');
    assert.match(src, /默认只删除数据库插件自动生成的条目，角色原有条目与外部导入资料都会保留。/);
    assert.match(src, /待删 \$\{def\.length\} 条/);
    assert.match(src, /保留导入 \$\{imported\.length\} 条/);
    assert.match(src, /保留注释 \$\{meta\.length\} 条/);
    assert.match(src, /查看待清理的 \$\{def\.length\} 条/);
    assert.match(src, /查看外部导入的 \$\{imported\.length\} 条/);
    assert.match(src, /连同外部导入资料一起清理（\$\{imported\.length\} 条）/);
    assert.match(src, /wbo-modal-footer wbo-pinned-footer wbo-db-cleanup-footer/);
    assert.match(src, /wbo-db-cleanup-footer-actions/);
    assert.match(src, /另存纯净新书/);
    assert.match(src, /直接清理原书/);

    const css = read('styles/10-base-window.css');
    assert.match(css, /\.wbo-modal\.wbo-db-cleanup-modal \.wbo-modal-footer\.wbo-db-cleanup-footer\s*\{[\s\S]*?box-sizing:\s*border-box !important;[\s\S]*?width:\s*100% !important;[\s\S]*?justify-content:\s*space-between !important;/);
    assert.match(css, /\.wbo-db-cleanup-preview\s*\{[\s\S]*?padding:\s*6px 6px 10px;[\s\S]*?scroll-padding-bottom:\s*10px;/);
    assert.match(css, /\.wbo-db-cleanup-preview > li\s*\{\s*display:\s*flex;\s*flex:\s*0 0 auto;/);
    assert.match(css, /\.wbo-db-preview > summary\s*\{[\s\S]*?padding:\s*6px 6px 6px 3px;/);
    assert.match(css, /\.wbo-db-subcheck\s*\{[\s\S]*?margin-top:\s*10px !important;[\s\S]*?padding-block-start:\s*10px;/);
});

test('daytime frosted theme keeps light glass surface and dark readable ink on first and second opens', () => {
    const prevDoc = globalThis.document;
    const prevGcs = globalThis.getComputedStyle;
    const docEl = createEl('HTML', { style: { color: 'rgb(28, 30, 34)' } });
    docEl.style.setProperty('--SmartThemeBodyColor', 'rgb(28, 30, 34)');
    const body = createEl('BODY');
    body.classList = { contains: () => false };
    const drawer = createEl('DIV', {
        className: 'drawer-content',
        style: {
            backgroundColor: 'rgba(255, 255, 255, 0.4)',
            backdropFilter: 'blur(10px)',
            color: 'rgb(28, 30, 34)',
        },
    });
    drawer.style.setProperty('--SmartThemeBodyColor', 'rgb(28, 30, 34)');
    drawer.matches = (sel) => sel === '.drawer-content';
    const worldInfo = createEl('DIV');
    worldInfo.matches = () => false;
    worldInfo.closest = (sel) => sel === '.drawer-content' ? drawer : null;
    globalThis.document = {
        documentElement: docEl,
        body,
        styleSheets: [],
        getElementById: (id) => id === 'WorldInfo' ? worldInfo : null,
    };
    globalThis.getComputedStyle = (el) => el?.style || createStyle();
    clearDropdownMaterialCache();
    try {
        const key = dropdownMaterialCacheKey('iOS_frosted_day', '#WorldInfo|select2');
        const probeRoot = createEl('DIV', {
            className: 'select2-dropdown',
            style: { backgroundColor: 'rgb(23, 23, 23)', color: 'rgb(255, 255, 255)', backdropFilter: 'none' },
        });
        const probeList = createEl('UL', {
            className: 'select2-results__options',
            style: { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(255, 255, 255)' },
        });
        probeList.parentElement = probeRoot;

        const firstRoot = createEl('DIV', { className: 'select2-dropdown' });
        firstRoot.dataset.wboInstanceRole = 'editor';
        const firstList = createEl('UL', { className: 'select2-results__options' });
        firstList.parentElement = firstRoot;

        const dispose1 = ensureDropdownSurface(firstRoot, firstList, null, {
            observe: false,
            inkContrastFloor: 4.5,
            reference: () => ({
                root: probeRoot,
                list: probeList,
                contextSurface: drawer,
                cacheKey: key,
                dispose() {},
            }),
        });
        assert.equal(firstRoot.style.getPropertyValue('--wbo-dropdown-shell-base'), 'rgba(255, 255, 255, 0.860)');
        assert.equal(firstRoot.style.getPropertyValue('--wbo-dropdown-base'), 'rgba(255, 255, 255, 0.400)');
        assert.match(firstRoot.style.getPropertyValue('--wbo-dropdown-shell-backdrop'), /blur\(10px\)/);
        assert.equal(firstRoot.dataset.wboSampledTone, 'light');
        assert.equal(firstRoot.style.getPropertyValue('--wbo-dropdown-ink'), 'rgb(28, 30, 34)');
        assert.equal(firstRoot.style.getPropertyValue('--wbo-dropdown-shell-ink'), 'rgb(28, 30, 34)');
        assert.equal(firstList.style.getPropertyValue('background-color'), '');
        const snapshot = getCachedDropdownMaterial(key);
        assert.ok(snapshot, 'first open must cache daytime frosted snapshot');
        dispose1();

        const secondRoot = createEl('DIV', { className: 'select2-dropdown' });
        secondRoot.dataset.wboInstanceRole = 'editor';
        const secondList = createEl('UL', { className: 'select2-results__options' });
        secondList.parentElement = secondRoot;
        const dispose2 = ensureDropdownSurface(secondRoot, secondList, null, {
            observe: false,
            inkContrastFloor: 4.5,
            reference: () => ({ cachedSnapshot: snapshot, cacheKey: key, kind: 'host-material-cache', dispose() {} }),
        });
        assert.equal(secondRoot.style.getPropertyValue('--wbo-dropdown-shell-base'), 'rgba(255, 255, 255, 0.860)');
        assert.equal(secondRoot.dataset.wboSampledTone, 'light');
        assert.equal(secondRoot.style.getPropertyValue('--wbo-dropdown-ink'), 'rgb(28, 30, 34)');
        assert.equal(secondRoot.style.getPropertyValue('--wbo-dropdown-shell-ink'), 'rgb(28, 30, 34)');
        dispose2();

        const s2Css = read('styles/30-dropdown-select2.css');
        assert.match(s2Css, /:where\(\.wbo-dd-group-head\)\s*\{\s*-webkit-backdrop-filter:\s*none;\s*backdrop-filter:\s*none;\s*\}/);
        assert.match(s2Css, /\.wbo-dd-filter-bar \.wbo-pill-expand-btn\s*\{\s*color:\s*var\(--wbo-dropdown-ink, var\(--wbo-dropdown-shell-ink, currentColor\)\) !important;/);

        const editorCss = read('styles/31-editor-dropdown.css');
        assert.match(editorCss, /#world_editor_select \+ \.select2-container \.select2-selection--single \.select2-selection__arrow > b,[\s\S]*?display:\s*none !important;/);
        assert.match(editorCss, /#world_editor_select \+ \.select2-container \.select2-selection--single \.select2-selection__arrow::after\s*\{/);
    } finally {
        clearDropdownMaterialCache();
        globalThis.document = prevDoc;
        globalThis.getComputedStyle = prevGcs;
    }
});

test('quick hub exclusions merge count and actions into one row and footer integrates flushly', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const root = dom.doc.createElement('div');
        dom.doc.body.appendChild(root);
        mountQuickExcludeEditor(root, {
            sectionOptions: [{ id: 'g1', name: '分组一' }, { id: 'g2', name: '分组二' }],
            getSettings: () => ({ globalHiddenGroupIds: ['g1'], editorHiddenGroupIds: [], editorHiddenGroupsFollowGlobal: false }),
            onMutation: () => {},
        });
        assert.equal(root.querySelectorAll('.wbo-qe-pane-heading').length, 0);
        assert.equal(root.querySelectorAll('.wbo-qe-pane-bar').length, 2);
        const globalLabels = [...root.querySelectorAll('[data-qe-actions="globalHiddenGroupIds"] button')].map((b) => b.textContent.trim());
        const editorLabels = [...root.querySelectorAll('[data-qe-actions="editorHiddenGroupIds"] button')].map((b) => b.textContent.trim());
        assert.deepEqual(globalLabels, ['仅排角色书', '全显', '反选']);
        assert.deepEqual(editorLabels, ['全显', '反选']);
    } finally {
        dom.restore();
    }

    const exclCss = read('styles/82-quick-exclusions.css');
    assert.match(exclCss, /\.wbo-qe-pane-bar\s*\{[\s\S]*?display:\s*flex;[\s\S]*?justify-content:\s*space-between;/);
    assert.match(exclCss, /\.wbo-qe-actions\s*\{[\s\S]*?border-bottom:\s*0;/);

    const hubCss = read('styles/80-quick-hub-picker.css');
    assert.match(hubCss, /\.wbo-qhub-popover\s*\{\s*overflow:\s*hidden !important;\s*\}/);
    assert.match(hubCss, /\.wbo-qhub-popover \.wbo-qe-foot > \.wbo-btn\.wbo-qe-foot-btn\s*\{[\s\S]*?border:\s*0 !important;[\s\S]*?border-radius:\s*0 !important;[\s\S]*?background:\s*transparent !important;/);
    assert.match(hubCss, /\.wbo-qhub-popover \.wbo-qe-foot > \.wbo-btn\.wbo-qe-foot-btn \+ \.wbo-btn\.wbo-qe-foot-btn\s*\{\s*border-inline-start:\s*1px solid var\(--wbo-border\) !important;\s*\}/);
});

test('entry accordion uses pill toggle and compact blue/green segmented control on one row', () => {
    const src = read('src/entry-accordion.js');
    assert.match(src, /class="wbo-tool-switch wbo-acc-status-switch"/);
    assert.match(src, /data-acc-field="enabled"/);
    const prim = read('src/interaction-primitives.js');
    assert.match(src, /renderTriggerModeSegmented\([\s\S]*?fieldAttr:\s*'data-acc-field="mode"'[\s\S]*?extraClass:\s*'wbo-acc-mode-seg'/);
    assert.match(prim, /role="radiogroup"/);
    assert.match(prim, /label:\s*'常驻'[^}]*title:\s*'蓝灯 · 常驻'/);
    assert.match(prim, /label:\s*'关键词'[^}]*title:\s*'绿灯 · 关键词'/);
    assert.match(src, /wireTriggerModeSegmented\(slotEl\);/);

    const accCss = read('styles/70-accordion-editor.css');
    assert.match(accCss, /\.wbo-acc-status-switch-text\s*\{\s*white-space:\s*nowrap;\s*flex-shrink:\s*0;/);
    assert.match(accCss, /\.wbo-acc-mode-btn\[data-acc-mode-opt="blue"\]\.is-active\s*\{[\s\S]*?var\(--wbo-info-solid\)/);
    assert.match(accCss, /\.wbo-acc-mode-btn\[data-acc-mode-opt="green"\]\.is-active\s*\{[\s\S]*?var\(--wbo-success-solid\)/);
});
