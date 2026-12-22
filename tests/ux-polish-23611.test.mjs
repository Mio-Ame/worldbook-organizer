import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { buildWriteEntryPrompt } from '../src/core/stitch-ai.js';
import { sortPairsForCompare } from '../src/stitch-entry-differences.js';
import { selectDefaultCompareBooks } from '../src/panel-scan-view.js';
import { mountQuickExcludeEditor } from '../src/panel-quick-exclusions.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('optimize prompt fallback does not refer to UI checkbox state', () => {
    const prompt = buildWriteEntryPrompt({
        targetContext: {
            skeletonText: '骨架',
            kind: 'worldbook',
            cotStructure: {},
            styleProfile: { avgLength: 200, usesLeadingDash: false, sampleBanTerms: [] },
        },
        mode: 'optimize',
        requirement: '',
        optimizeEntries: [{ uid: '1', title: '旧条目', content: '旧正文' }],
    });
    assert.match(prompt.userPrompt, /按上述优化方向改写上面列出的待优化条目/);
    assert.doesNotMatch(prompt.userPrompt, /改写勾选条目/);
});

test('panel-stitch-ai resets manual paste bar on tab switch, adds close button, cleans copy and caps COT chips', () => {
    const src = read('src/panel-stitch-ai.js');
    assert.match(src, /state\.tab = next;\s*state\.showManualBox = false;/);
    assert.match(src, /data-stai-manual-close/);
    assert.match(src, /root\.querySelector\('\[data-stai-manual-close\]'\)\?\.addEventListener/);
    assert.doesNotMatch(src, /免 API · 仅统计生效条目/);
    assert.match(src, /思维链关联检查（变量引入/);
    assert.match(src, /通过变量引入思维链/);
    assert.match(src, /思维链正文里提到过/);
    assert.match(src, /独立生效（未在思维链中提到）/);
    assert.match(src, /const COT_COLLAPSE_LIMIT = 12;/);
    assert.match(src, /变量使用检查/);
    assert.match(src, /wbo-stai-var-alert-badge/);
    assert.match(src, /is-quiet/);
});

test('sortPairsForCompare identifies attribute-only diffs and puts differences ahead of identical pairs', () => {
    const same = {
        left: { uid: '1', title: '相同', content: 'abc', disabled: false, constant: true, keys: ['k'], depth: 4, order: 100, position: 0 },
        right: { uid: '11', title: '相同', content: 'abc', disabled: false, constant: true, keys: ['k'], depth: 4, order: 100, position: 0 },
    };
    const attrOnly = {
        left: { uid: '2', title: '属性变', content: 'abc', disabled: false, constant: true, keys: ['k'], depth: 4, order: 100, position: 0 },
        right: { uid: '12', title: '属性变', content: 'abc', disabled: true, constant: true, keys: ['k'], depth: 4, order: 100, position: 0 },
    };
    const unique = {
        left: { uid: '3', title: '独有', content: 'only', disabled: false, constant: true, keys: [], depth: 4, order: 100, position: 0 },
        right: null,
    };
    const bodyDiff = {
        left: { uid: '4', title: '正文变', content: 'old', disabled: false, constant: true, keys: ['k'], depth: 4, order: 100, position: 0 },
        right: { uid: '14', title: '正文变', content: 'new', disabled: false, constant: true, keys: ['k'], depth: 4, order: 100, position: 0 },
    };

    const sorted = sortPairsForCompare([same, unique, attrOnly, bodyDiff], 'worldbook', 'worldbook');
    assert.deepEqual(sorted.map((p) => p.left?.uid), ['4', '2', '3', '1']);
    assert.equal(attrOnly.left.stitchStatus, 'modified');
    assert.equal(attrOnly.right.stitchStatus, 'modified');
    assert.equal(same.left.stitchStatus, 'same');
});

test('dedup compare defaults to modified filter and lands on first attribute-diff entry', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1200, innerHeight: 800 });
    const host = dom.doc.createElement('div');
    dom.doc.body.appendChild(host);
    let view = null;
    try {
        const { mountEntryCompareDiffView } = await import('../src/panel-stitch-diff.js');
        const same = {
            left: { uid: '1', title: '相同', content: 'same', disabled: false, depth: 4, order: 100 },
            right: { uid: '11', title: '相同', content: 'same', disabled: false, depth: 4, order: 100 },
        };
        const attrDiff = {
            left: { uid: '2', title: '仅改开关', content: 'same', disabled: false, depth: 4, order: 100 },
            right: { uid: '12', title: '仅改开关', content: 'same', disabled: true, depth: 4, order: 100 },
        };
        view = mountEntryCompareDiffView(host, {
            pairs: [same, attrDiff],
            initialIndex: 0,
            defaultFilter: 'modified',
            notifyWhenAllIdentical: true,
        });
        assert.equal(host.querySelector('.wbo-diffview-counter')?.textContent?.trim(), '有差异 1/1');
        assert.match(host.querySelector('.wbo-diffview-title-text')?.textContent || '', /仅改开关/);
    } finally {
        view?.destroy?.();
        dom.restore();
    }
});

test('scan view selects primary + first non-empty extra book, handles empty books clearly and simplifies extra label', () => {
    assert.deepEqual(selectDefaultCompareBooks([
        { worldName: '主书', source: 'primary', entryCount: 12 },
        { worldName: '空附加', source: 'extra', entryCount: 0 },
        { worldName: '非空附加', source: 'extra', entryCount: 5 },
    ]), ['主书', '非空附加']);
    assert.deepEqual(selectDefaultCompareBooks([
        { worldName: '空附加1', source: 'extra', entryCount: 0 },
        { worldName: '空附加2', source: 'extra', entryCount: 0 },
    ]), ['空附加1', '空附加2']);

    const scanSrc = read('src/panel-scan-view.js');
    assert.doesNotMatch(scanSrc, /可能为通用书或旧版残留/);
    assert.match(scanSrc, /if \(s === 'extra'\) return '额外附加';/);
    assert.match(scanSrc, /均为空书，暂无条目可对比/);
    assert.match(scanSrc, /if \(names\.length >= 3\)/);
});

test('quick exclusion editor removes select-all/dots, splits preset buttons cleanly and keeps gap below border', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const root = dom.doc.createElement('div');
        dom.doc.body.appendChild(root);
        mountQuickExcludeEditor(root, {
            sectionOptions: [{ id: 'g1', name: '分组一' }],
            getSettings: () => ({ globalHiddenGroupIds: [], editorHiddenGroupIds: [], editorHiddenGroupsFollowGlobal: false }),
            onMutation: () => {},
        });
        const globalLabels = [...root.querySelectorAll('[data-qe-actions="globalHiddenGroupIds"] button')].map((b) => b.textContent.trim());
        const editorLabels = [...root.querySelectorAll('[data-qe-actions="editorHiddenGroupIds"] button')].map((b) => b.textContent.trim());
        assert.deepEqual(globalLabels, ['仅排角色书', '全部显示', '反选']);
        assert.deepEqual(editorLabels, ['全部显示', '反选']);
        assert.equal(root.querySelectorAll('.wbo-qe-action-btn').length, 5);
    } finally {
        dom.restore();
    }

    const exclCss = read('styles/82-quick-exclusions.css');
    assert.match(exclCss, /\.wbo-qe-independent\s*\{\s*display:\s*flex;\s*flex-direction:\s*column;\s*gap:\s*9px;/);
    assert.doesNotMatch(exclCss, /content:\s*" ·"/);
});

test('quick hub groups top controls and turns footer into equal two-column navigation bar', () => {
    const qv = read('src/panel-quick-view.js');
    assert.match(qv, /wbo-qhub-top-bar[\s\S]*?wbo-qhub-clear-all[\s\S]*?wbo-qhub-action-bar[\s\S]*?wbo-qhub-save-cur-toggle[\s\S]*?wbo-qhub-free-new[\s\S]*?wbo-qhub-open-combos/);
    assert.doesNotMatch(qv, /wbo-qhub-sub-actions/);

    const baseCss = read('styles/10-base-window.css');
    assert.match(baseCss, /\.wbo-qe-foot\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/s);
    assert.match(baseCss, /\.wbo-qe-foot-btn \+ \.wbo-qe-foot-btn/);
});
