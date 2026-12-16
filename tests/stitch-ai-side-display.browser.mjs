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

async function openAiModal(cdp) {
    await cdp.evalFn(() => document.querySelector('[data-stitch-ai-open]').click());
    await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-ai-modal'));
}

async function closeAiModal(cdp) {
    await cdp.evalFn(() => document.querySelector('.wbo-stitch-ai-modal .wbo-modal-close')?.click());
    await waitForCondition(cdp, () => !document.querySelector('.wbo-stitch-ai-modal'));
}

async function readSideButtons(cdp) {
    return cdp.evalFn(() => ({
        targets: [...document.querySelectorAll('.wbo-stitch-ai-modal [data-stai-target]')].map((btn) => ({
            side: btn.getAttribute('data-stai-target'),
            name: btn.querySelector('.wbo-stai-side-name')?.textContent?.trim() || '',
            title: btn.getAttribute('title') || '',
            disabled: btn.disabled,
        })),
        text: document.querySelector('.wbo-stitch-ai-modal')?.textContent || '',
    }));
}

test('AI stitch target/source buttons never show favorite sentinels or raw group IDs', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, {
            viewport: VIEWPORTS.mobile,
            seed: createDefaultSeed({
                worldbooks: {
                    目标书: {
                        entries: {
                            0: { uid: 0, comment: '目标条目', key: ['词'], content: '目标正文', displayIndex: 0, constant: false, selective: false, position: 4, depth: 4, order: 10, role: 0 },
                        },
                    },
                },
                pluginSettings: {
                    favoriteEntryGroups: [{ id: 'grp_style', name: '文风描写' }],
                    favoriteEntries: [{
                        id: 'fav1', groupId: 'grp_style', sourceKind: 'worldbook', sourceName: '来源书', sourceUid: '1',
                        title: '收藏条目', content: '收藏正文', disabled: true, constant: true, keys: ['词'], secondaryKeys: [], position: 0, depth: 4, order: 100, role: 'system',
                    }],
                },
            }),
        });
        await cdp.evalFn(async (path) => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            window.__aiSideStitch = openWorldbookStitchModal({ stack: true, leftKind: 'favorites', rightBook: '目标书' });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('[data-stitch-ai-open]'));

        // Default favorites filter is __all__.
        await openAiModal(cdp);
        const allTargets = await readSideButtons(cdp);
        assert.deepEqual(allTargets.targets.map(({ side, name, disabled }) => ({ side, name, disabled })), [
            { side: 'left', name: '收藏库（不可写入）', disabled: true },
            { side: 'right', name: '目标书', disabled: false },
        ]);
        assert.equal(allTargets.text.includes('__all__'), false);
        await cdp.evalFn(() => document.querySelector('.wbo-stitch-ai-modal [data-stai-tab="cot"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-ai-modal [data-stai-cand-side="left"]'));
        const allSources = await cdp.evalFn(() => [...document.querySelectorAll('.wbo-stitch-ai-modal [data-stai-cand-side]')].map((btn) => ({
            side: btn.getAttribute('data-stai-cand-side'),
            name: btn.querySelector('.wbo-stai-side-name')?.textContent?.trim() || '',
        })));
        assert.deepEqual(allSources, [
            { side: 'left', name: '收藏库 · 全部收藏' },
            { side: 'right', name: '目标书' },
        ]);
        await closeAiModal(cdp);

        // Custom favorite group maps id grp_style -> readable group name.
        await waitForCondition(cdp, () => !!document.querySelector('[data-fav-group-pill="left"][data-fav-group-id="grp_style"]'));
        await cdp.evalFn(() => document.querySelector('[data-fav-group-pill="left"][data-fav-group-id="grp_style"]').click());
        await new Promise((r) => setTimeout(r, 120));
        await openAiModal(cdp);
        await cdp.evalFn(() => document.querySelector('.wbo-stitch-ai-modal [data-stai-tab="cot"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-ai-modal [data-stai-cand-side="left"]'));
        const custom = await cdp.evalFn(() => ({
            targets: [...document.querySelectorAll('.wbo-stitch-ai-modal [data-stai-target]')].map((btn) => ({
                name: btn.querySelector('.wbo-stai-side-name')?.textContent?.trim() || '',
                title: btn.getAttribute('title') || '',
            })),
            sources: [...document.querySelectorAll('.wbo-stitch-ai-modal [data-stai-cand-side]')].map((btn) => btn.querySelector('.wbo-stai-side-name')?.textContent?.trim() || ''),
            text: document.querySelector('.wbo-stitch-ai-modal')?.textContent || '',
        }));
        assert.equal(custom.targets[0].name, '收藏库（不可写入）');
        assert.equal(custom.sources[0], '收藏库 · 文风描写');
        for (const raw of ['__all__', '__ungrouped__', 'grp_style']) {
            assert.equal(custom.text.includes(raw), false, `AI modal text leaks ${raw}`);
            assert.equal(custom.targets.some((item) => item.title.includes(raw)), false, `AI target title leaks ${raw}`);
        }
        await closeAiModal(cdp);

        // __ungrouped__ sentinel maps to its readable label as a source.
        await cdp.evalFn(() => document.querySelector('[data-fav-group-pill="left"][data-fav-group-id="__ungrouped__"]').click());
        await new Promise((r) => setTimeout(r, 120));
        await openAiModal(cdp);
        await cdp.evalFn(() => document.querySelector('.wbo-stitch-ai-modal [data-stai-tab="placement"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-ai-modal [data-stai-cand-side="left"]'));
        const ungrouped = await cdp.evalFn(() => ({
            sourceName: document.querySelector('.wbo-stitch-ai-modal [data-stai-cand-side="left"] .wbo-stai-side-name')?.textContent?.trim() || '',
            text: document.querySelector('.wbo-stitch-ai-modal')?.textContent || '',
        }));
        assert.equal(ungrouped.sourceName, '收藏库 · 未分组');
        assert.equal(ungrouped.text.includes('__ungrouped__'), false);
        await closeAiModal(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
