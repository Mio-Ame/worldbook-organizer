import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot } = await load('assert-helpers.mjs');
const prefix = '/scripts/extensions/third-party/worldbook-organizer/';

const GLOBAL_BOOKS = [
    '全局设定甲（超长命名用于换行测试）',
    '全局设定乙（超长命名用于换行测试）',
    '全局设定丙（超长命名用于换行测试）',
    '全局设定丁（超长命名用于换行测试）',
    '全局设定戊（超长命名用于换行测试）',
    '全局设定己（超长命名用于换行测试）',
];

async function withMobileDrawer(verify) {
    const server = createMockStServer();
    let cdp;
    try {
        const url = await server.start();
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.mobile,
            query: 'mobile=1',
            seed: createDefaultSeed({
                characters: [],
                selected_world_info: [],
                worldbooks: Object.fromEntries([...GLOBAL_BOOKS, '编辑目标书'].map((n) => [n, { entries: {} }])),
                pluginSettings: {
                    autoScanNewCharacters: false,
                    groups: [{ id: 'g-1', name: '测试分组' }],
                    assignments: { 编辑目标书: 'g-1' },
                },
            }),
        });
        await cdp.evalFn(() => {
            // Simulate SillyTavern's #WIMultiSelector Select2 tag container + #wiActivationSettings + toolbar row below #world_editor_select
            const multi = document.getElementById('WIMultiSelector');
            const globalSel = document.getElementById('world_info');
            const s2 = document.createElement('span');
            s2.className = 'select2 select2-container select2-container--default';
            s2.style.width = '100%';
            s2.innerHTML = '<span class="selection"><span class="select2-selection select2-selection--multiple"><ul class="select2-selection__rendered"></ul></span></span>';
            multi.appendChild(s2);

            const activation = document.createElement('div');
            activation.id = 'wiActivationSettings';
            activation.style.cssText = 'display:none;padding:12px;margin-top:8px;border:1px solid #444;';
            activation.textContent = '全局世界信息/知识书激活设置展开区域（高度变化锚点测试）\n'.repeat(4);
            multi.insertAdjacentElement('afterend', activation);

            const editorRow = document.getElementById('world_editor_select').parentElement;
            const belowToolbar = document.createElement('div');
            belowToolbar.id = 'wbo-test-below-toolbar';
            belowToolbar.style.cssText = 'display:flex;gap:6px;padding:6px 0;min-height:32px;border-top:1px solid #3c4252;';
            belowToolbar.innerHTML = '<button type="button" class="menu_button">下一行工具栏</button>';
            editorRow.insertAdjacentElement('afterend', belowToolbar);

            const renderGlobalTags = (names) => {
                const ul = s2.querySelector('.select2-selection__rendered');
                ul.innerHTML = names.map((n) => `<li class="select2-selection__choice" style="display:inline-block;margin:2px;padding:2px 6px;">${n}</li>`).join('');
                Array.from(globalSel.options).forEach((opt) => {
                    opt.selected = names.includes(opt.textContent.trim());
                });
                window.jQuery(globalSel).trigger('change');
                globalSel.dispatchEvent(new Event('change', { bubbles: true }));
            };

            window.__WBO_MOBILE_ANCHOR_HELPER__ = {
                setGlobals: renderGlobalTags,
                setActivationOpen(open) {
                    activation.style.display = open ? 'block' : 'none';
                },
                measure() {
                    const select = document.getElementById('world_editor_select');
                    const trigger = document.getElementById('wbo-mobile-editor-trigger');
                    const row = select.parentElement;
                    const below = document.getElementById('wbo-test-below-toolbar');
                    const sr = select.getBoundingClientRect();
                    const tr = trigger.getBoundingClientRect();
                    const br = below.getBoundingClientRect();
                    return {
                        hasAnchorClass: row.classList.contains('wbo-editor-trigger-row'),
                        sameOffsetParent: trigger.offsetParent === row && select.offsetParent === row,
                        topDiff: Math.abs(tr.top - sr.top),
                        leftDiff: Math.abs(tr.left - sr.left),
                        widthDiff: Math.abs(tr.width - sr.width),
                        heightDiff: Math.abs(tr.height - sr.height),
                        overlapsBelow: tr.bottom > br.top + 1,
                        selectTop: sr.top,
                        triggerBottom: tr.bottom,
                        belowTop: br.top,
                    };
                },
            };
        });
        await verify(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

function assertAligned(m, label) {
    assert.ok(m.topDiff <= 1, `${label}: trigger top drifted by ${m.topDiff}px`);
    assert.ok(m.leftDiff <= 1, `${label}: trigger left drifted by ${m.leftDiff}px`);
    assert.ok(m.widthDiff <= 1, `${label}: trigger width drifted by ${m.widthDiff}px`);
    assert.ok(m.heightDiff <= 1, `${label}: trigger height drifted by ${m.heightDiff}px`);
    assert.equal(m.overlapsBelow, false, `${label}: trigger overlapped toolbar below (${m.triggerBottom} > ${m.belowTop})`);
}

test('mobile editor trigger tracks global worldbook mounting/unmounting and activation panel without drifting', async () => withMobileDrawer(async (cdp) => {
    // 0 globals baseline
    const initial = await cdp.evalFn(() => window.__WBO_MOBILE_ANCHOR_HELPER__.measure());
    assert.equal(initial.hasAnchorClass, true);
    assert.equal(initial.sameOffsetParent, true);
    assertAligned(initial, '0 globals');

    // Mount 1 global worldbook
    await cdp.evalFn((books) => window.__WBO_MOBILE_ANCHOR_HELPER__.setGlobals(books.slice(0, 1)), GLOBAL_BOOKS);
    await cdp.evalFn(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const oneGlobal = await cdp.evalFn(() => window.__WBO_MOBILE_ANCHOR_HELPER__.measure());
    assertAligned(oneGlobal, '1 global');

    // Mount 6 long-named global worldbooks -> multi-line wrap pushes #world_popup downward
    await cdp.evalFn((books) => window.__WBO_MOBILE_ANCHOR_HELPER__.setGlobals(books), GLOBAL_BOOKS);
    await cdp.evalFn(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const manyGlobals = await cdp.evalFn(() => window.__WBO_MOBILE_ANCHOR_HELPER__.measure());
    assert.ok(manyGlobals.selectTop > initial.selectTop + 20, 'multi-line global tags should shift #world_editor_select down');
    assertAligned(manyGlobals, '6 wrapped globals');

    // Expand #wiActivationSettings -> pushes further down
    await cdp.evalFn(() => window.__WBO_MOBILE_ANCHOR_HELPER__.setActivationOpen(true));
    await cdp.evalFn(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const expanded = await cdp.evalFn(() => window.__WBO_MOBILE_ANCHOR_HELPER__.measure());
    assert.ok(expanded.selectTop > manyGlobals.selectTop + 20);
    assertAligned(expanded, 'activation expanded');

    // Collapse #wiActivationSettings and unmount globals back to 0
    await cdp.evalFn(() => {
        window.__WBO_MOBILE_ANCHOR_HELPER__.setActivationOpen(false);
        window.__WBO_MOBILE_ANCHOR_HELPER__.setGlobals([]);
    });
    await cdp.evalFn(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const restored = await cdp.evalFn(() => window.__WBO_MOBILE_ANCHOR_HELPER__.measure());
    assert.ok(Math.abs(restored.selectTop - initial.selectTop) <= 1);
    assertAligned(restored, 'restored to 0 globals');

    // Fallback check: simulate an external theme overriding .wbo-editor-trigger-row position to static
    await cdp.evalFn((books) => {
        const style = document.createElement('style');
        style.id = 'wbo-test-override-static';
        style.textContent = '.wbo-editor-trigger-row { position: static !important; }';
        document.head.appendChild(style);
        window.__WBO_MOBILE_ANCHOR_HELPER__.setGlobals(books);
    }, GLOBAL_BOOKS);
    await cdp.evalFn(() => new Promise((r) => setTimeout(r, 80)));
    const fallbackMany = await cdp.evalFn(() => window.__WBO_MOBILE_ANCHOR_HELPER__.measure());
    assertAligned(fallbackMany, 'fallback observer with external static override');

    await cdp.evalFn(() => window.__WBO_MOBILE_ANCHOR_HELPER__.setGlobals([]));
    await cdp.evalFn(() => new Promise((r) => setTimeout(r, 60)));
    const fallbackRestored = await cdp.evalFn(() => window.__WBO_MOBILE_ANCHOR_HELPER__.measure());
    assertAligned(fallbackRestored, 'fallback restored');

    // Disable plugin cleans up .wbo-editor-trigger-row and removes trigger cleanly
    const cleanup = await cdp.evalFn(async (p) => {
        await (await import(p + 'index.js')).onDisable();
        const select = document.getElementById('world_editor_select');
        return {
            hasAnchorClass: select.parentElement.classList.contains('wbo-editor-trigger-row'),
            triggerExists: Boolean(document.getElementById('wbo-mobile-editor-trigger')),
        };
    }, prefix);
    assert.deepEqual(cleanup, { hasAnchorClass: false, triggerExists: false });
}));
