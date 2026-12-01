import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

async function withHost(seed, run) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS.desktop, seed });
        await run(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

test('the audit surfaces a duplicated identity', async () => {
    const seed = createDefaultSeed({
        characters: [],
        selected_world_info: ['重复书'],
        worldbooks: { '重复书': { entries: {} }, '普通书': { entries: {} } },
        pluginSettings: {
            autoScanNewCharacters: false, showCharBooks: true, showNativeOptgroups: true,
            groups: [{ id: 'g-a', name: '测试组' }],
            assignments: { '重复书': 'g-a', '普通书': 'g-a' },
            pinnedBooks: ['重复书'],
            dropdownCollapsed: {}, editorHiddenGroupIds: [], globalHiddenGroupIds: [],
        },
    });
    await withHost(seed, async (cdp) => {
        await waitForCondition(cdp, () => typeof window.wboAuditConsistency === 'function');
        const audit = await cdp.evalFn(() => window.wboAuditConsistency());
        assert.ok(audit.multipleIdentities.count >= 1,
            `a book in both 已收藏 and 已全局 must be surfaced: ${JSON.stringify(audit.multipleIdentities)}`);
        const sample = audit.multipleIdentities.samples[0];
        assert.ok(sample.book.startsWith('#'), 'the sample book must be redacted');
        assert.ok(sample.identities.includes('active-global'));
        assert.ok(sample.identities.includes('pinned'));
        assert.equal(JSON.stringify(audit).includes('重复书'), false, 'the audit must never emit a book name');
    });
});
