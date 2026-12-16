import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (file) => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';

const fontInfo = `(el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { fontFamily: s.fontFamily, fontSize: parseFloat(s.fontSize), left: r.left, right: r.right, width: r.width };
}`;

test('mobile stitch modals/portals keep compact type, consistent font and touch-select discipline', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.mobile,
            seed: createDefaultSeed({
                worldbooks: {
                    字号书: {
                        entries: {
                            0: {
                                uid: 0, comment: '条目一', key: ['测试'], content: '这是一段用于检查字号的正文。',
                                displayIndex: 0, constant: false, selective: false, position: 4, depth: 4, order: 10, role: 0,
                            },
                        },
                    },
                },
            }),
        });
        await cdp.evalFn(async (path) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.__typeStitch = openWorldbookStitchModal({ stack: true, leftBook: '字号书' });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-modal [data-pane-search="left"]'));
        const base = await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-modal');
            const search = modal.querySelector('[data-pane-search="left"]');
            const s = getComputedStyle(search);
            return {
                fontFamily: getComputedStyle(modal).fontFamily,
                textSizeAdjust: getComputedStyle(modal).getPropertyValue('-webkit-text-size-adjust'),
                searchFontFamily: s.fontFamily,
                searchFontSize: parseFloat(s.fontSize),
            };
        });
        assert.equal(base.textSizeAdjust, '100%');
        assert.equal(base.searchFontFamily, base.fontFamily);
        assert.ok(base.searchFontSize >= 12.5 && base.searchFontSize <= 13, `search should be 12.5–13px, got ${base.searchFontSize}`);

        // ── 缝合项目 dialog ──
        await cdp.evalFn(() => document.querySelector('[data-stitch-tools-toggle]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-tools-menu]'));
        await cdp.evalFn(() => document.querySelector('[data-stitch-projects-open]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-proj-name-input]'));
        const projects = await cdp.evalFn((fnSource) => {
            const read = eval(fnSource);
            const input = document.querySelector('[data-proj-name-input]');
            const modal = input.closest('.wbo-modal');
            return {
                input: read(input),
                modalFont: getComputedStyle(modal).fontFamily,
                modalAdjust: getComputedStyle(modal).getPropertyValue('-webkit-text-size-adjust'),
                inputSelect: getComputedStyle(input).userSelect,
                titleSelect: getComputedStyle(modal.querySelector('.wbo-modal-title')).userSelect,
                rectRight: modal.getBoundingClientRect().right,
                placeholder: input.getAttribute('placeholder'),
            };
        }, fontInfo);
        assert.equal(projects.input.fontFamily, base.fontFamily);
        assert.equal(projects.modalFont, base.fontFamily);
        assert.equal(projects.modalAdjust, '100%');
        assert.ok(projects.input.fontSize >= 12.5 && projects.input.fontSize <= 13.5, `project name input font ${projects.input.fontSize}`);
        assert.ok(projects.input.right <= projects.rectRight + 1, 'project input stays inside the dialog');
        assert.equal(projects.inputSelect, 'text');
        assert.equal(projects.titleSelect, 'none');
        assert.match(projects.placeholder, /输入缝合项目名称/);
        await cdp.evalFn(() => {
            const modal = document.querySelector('[data-proj-name-input]').closest('.wbo-modal');
            modal.querySelector('.wbo-modal-close')?.click();
        });
        await waitForCondition(cdp, () => !document.querySelector('[data-proj-name-input]'));

        // ── 批量替换 popover + 5 visible checkboxes ──
        await cdp.evalFn(() => document.querySelector('[data-stitch-tools-toggle]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-tools-menu]'));
        await cdp.evalFn(() => document.querySelector('[data-replace-toggle]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-replace-popover]'));
        const replace = await cdp.evalFn((fnSource) => {
            const read = eval(fnSource);
            const pop = document.querySelector('[data-replace-popover]');
            const boxes = [...pop.querySelectorAll('.wbo-stitch-replace-opts input[type="checkbox"]')];
            return {
                popFont: getComputedStyle(pop).fontFamily,
                popAdjust: getComputedStyle(pop).getPropertyValue('-webkit-text-size-adjust'),
                find: read(pop.querySelector('[data-replace-find]')),
                with: read(pop.querySelector('[data-replace-with]')),
                boxes: boxes.map((cb) => {
                    const s = getComputedStyle(cb);
                    return {
                        cls: cb.classList.contains('wbo-stitch-checkbox'),
                        type: cb.type,
                        borderWidth: parseFloat(s.borderTopWidth),
                        borderStyle: s.borderTopStyle,
                        borderColor: s.borderTopColor,
                        appearance: s.appearance,
                        width: cb.getBoundingClientRect().width,
                        height: cb.getBoundingClientRect().height,
                    };
                }),
                labelSelect: getComputedStyle(boxes[0].closest('label')).userSelect,
                inputSelect: getComputedStyle(boxes[0]).userSelect,
                rectRight: pop.getBoundingClientRect().right,
            };
        }, fontInfo);
        assert.equal(replace.popFont, base.fontFamily);
        assert.equal(replace.popAdjust, '100%');
        for (const input of [replace.find, replace.with]) {
            assert.equal(input.fontFamily, base.fontFamily);
            assert.ok(input.fontSize >= 12.5 && input.fontSize <= 13.5, `replace input font ${input.fontSize}`);
            assert.ok(input.right <= replace.rectRight + 1, 'replace input stays inside popover');
        }
        assert.equal(replace.boxes.length, 5, 'five batch-replace option checkboxes exist');
        for (const box of replace.boxes) {
            assert.equal(box.cls, true, 'checkbox carries wbo-stitch-checkbox');
            assert.equal(box.appearance, 'none');
            assert.equal(box.borderStyle, 'solid');
            assert.ok(box.borderWidth >= 1, `checkbox border width ${box.borderWidth}`);
            assert.notEqual(box.borderColor, 'rgba(0, 0, 0, 0)');
            assert.ok(box.width >= 15.5 && box.height >= 15.5);
        }
        assert.equal(replace.labelSelect, 'none');
        assert.equal(replace.inputSelect, 'text');
        await cdp.evalFn(() => document.querySelector('[data-replace-close]').click());
        await waitForCondition(cdp, () => !document.querySelector('[data-replace-popover]'));

        // ── + 新建 entry form ──
        await cdp.evalFn(() => document.querySelector('[data-create-menu-toggle="left"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-create-menu="left"]'));
        const createMenuFont = await cdp.evalFn(() => getComputedStyle(document.querySelector('[data-create-menu="left"]')).fontFamily);
        assert.equal(createMenuFont, base.fontFamily);
        await cdp.evalFn(() => document.querySelector('[data-new-entry="left"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-new-entry-content]'));
        const newEntry = await cdp.evalFn((fnSource) => {
            const read = eval(fnSource);
            const fields = {
                title: document.querySelector('[data-new-entry-title]'),
                trigger: document.querySelector('[data-new-entry-trigger]'),
                keys: document.querySelector('[data-new-entry-keys]'),
                content: document.querySelector('[data-new-entry-content]'),
            };
            const out = {};
            for (const [name, el] of Object.entries(fields)) {
                out[name] = read(el);
                out[name + 'Tag'] = el.tagName;
            }
            return out;
        }, fontInfo);
        for (const name of ['title', 'trigger', 'keys']) {
            assert.equal(newEntry[name].fontFamily, base.fontFamily, `${name} font family`);
            assert.ok(newEntry[name].fontSize >= 12.5 && newEntry[name].fontSize <= 13.5, `${name} font size ${newEntry[name].fontSize}`);
        }
        assert.equal(newEntry.content.fontFamily, base.fontFamily);
        assert.ok(newEntry.content.fontSize >= 13 && newEntry.content.fontSize <= 13.5, `new content font ${newEntry.content.fontSize}`);

        // ── rename dialog ──
        await cdp.evalFn(() => document.querySelector('[data-create-menu-toggle="left"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-create-menu="left"]'));
        await cdp.evalFn(() => document.querySelector('[data-rename-target="left"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-rename-input]'));
        const rename = await cdp.evalFn((fnSource) => {
            const read = eval(fnSource);
            const input = document.querySelector('[data-rename-input]');
            const modal = input.closest('.wbo-modal');
            return {
                input: read(input),
                modalFont: getComputedStyle(modal).fontFamily,
                titleSelect: getComputedStyle(modal.querySelector('.wbo-modal-title')).userSelect,
                inputSelect: getComputedStyle(input).userSelect,
            };
        }, fontInfo);
        assert.equal(rename.input.fontFamily, base.fontFamily);
        assert.equal(rename.modalFont, base.fontFamily);
        assert.ok(rename.input.fontSize >= 12.5 && rename.input.fontSize <= 13.5, `rename input font ${rename.input.fontSize}`);
        assert.equal(rename.titleSelect, 'none');
        assert.equal(rename.inputSelect, 'text');
        await cdp.evalFn(() => document.querySelector('[data-rename-cancel]').click());
        await waitForCondition(cdp, () => !document.querySelector('[data-rename-input]'));
        await cdp.evalFn(() => document.querySelector('[data-create-entry-cancel]')?.click());
        await waitForCondition(cdp, () => !document.querySelector('[data-create-entry-form="left"]'));
        await cdp.evalFn(() => {
            const modal = document.querySelector('.wbo-stitch-modal');
            modal.style.setProperty('height', '320px', 'important');
            modal.style.setProperty('max-height', '320px', 'important');
            modal.style.setProperty('min-height', '0', 'important');
        });
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-pane.is-head-compact [data-pane-toolbox-toggle="left"]'));

        // ── ··· pane toolbox menu ──
        await cdp.evalFn(() => document.querySelector('[data-pane-toolbox-toggle="left"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-pane-toolbox-menu="left"]'));
        const toolbox = await cdp.evalFn((fnSource) => {
            const read = eval(fnSource);
            const menu = document.querySelector('[data-pane-toolbox-menu="left"]');
            const input = menu.querySelector('[data-toolbox-search="left"]');
            return {
                menuFont: getComputedStyle(menu).fontFamily,
                menuAdjust: getComputedStyle(menu).getPropertyValue('-webkit-text-size-adjust'),
                search: read(input),
                buttonSelect: getComputedStyle(menu.querySelector('button')).userSelect,
            };
        }, fontInfo);
        assert.equal(toolbox.menuFont, base.fontFamily);
        assert.equal(toolbox.menuAdjust, '100%');
        assert.equal(toolbox.search.fontFamily, base.fontFamily);
        assert.ok(toolbox.search.fontSize >= 12.5 && toolbox.search.fontSize <= 13.5, `toolbox search font ${toolbox.search.fontSize}`);
        assert.equal(toolbox.buttonSelect, 'none');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
