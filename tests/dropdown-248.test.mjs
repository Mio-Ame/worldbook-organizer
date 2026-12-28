/**
 * 248-squeeze 单测：共享分组模型 + 静态样式守卫。
 * 只测纯函数与源文件，不依赖浏览器。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ALL_PILL,
    GLOBALS_BLOCK,
    PINNED_BLOCK,
    UNGROUPED_BLOCK,
    buildDropdownModel,
    serializeDropdownStructure,
    shouldRenderBlock,
} from '../src/native-filter/dropdown-model.js';
import { DEFAULT_SETTINGS, SPECIAL_GROUPS } from '../src/core/settings.js';
import { readStyleSource } from './style-source.mjs';

const metas = new Map([
    ['全局甲', { groupId: 'g-p', isPinned: true }],
    ['收藏乙', { groupId: 'g-p', isPinned: true }],
    ['剧情丙', { groupId: 'g-p' }],
    ['文风丁', { groupId: 'g-s' }],
    ['散书戊', { groupId: SPECIAL_GROUPS.UNGROUPED }],
]);
const sections = [
    { id: 'g-s', name: '文风' },
    { id: 'g-p', name: '剧情' },
    { id: SPECIAL_GROUPS.UNGROUPED, name: '未分组' },
];

test('248 ④ 模型：全局块第一、已收藏第二、未分组最后；既收藏又挂载只出现一次', () => {
    const model = buildDropdownModel({
        names: ['散书戊', '文风丁', '收藏乙', '剧情丙', '全局甲'],
        metaFor: (name) => metas.get(name) || null,
        mounted: new Set(['全局甲']),
        pinned: new Set(['全局甲', '收藏乙']),
        sections,
        pinnedTotal: 2,
    });
    assert.deepEqual(model.blocks.map((block) => block.id), [
        GLOBALS_BLOCK, PINNED_BLOCK, 'g-s', 'g-p', UNGROUPED_BLOCK,
    ]);
    const globals = model.blocks[0];
    assert.deepEqual(globals.names, ['全局甲']);
    assert.equal(globals.defaultCollapsed, true, 'synthetic blocks default collapsed (248 ②)');
    const pinned = model.blocks[1];
    assert.deepEqual(pinned.names, ['收藏乙'], 'a mounted favorite stays in the globals block only');
    assert.equal(pinned.count, 1);
    assert.equal(pinned.note, '1 本已全局，位于全局分组');
    assert.equal(pinned.emptyText, '暂无其他收藏世界书');
    assert.equal(model.blocks[4].names[0], '散书戊');
    assert.equal(model.blocks[4].defaultCollapsed, false);
});

test('248 ④ 模型：胶囊顺序 = 全部 → ★ 已收藏 → 普通分组（未分组最后）', () => {
    const model = buildDropdownModel({
        names: ['散书戊', '文风丁', '收藏乙', '剧情丙', '全局甲'],
        metaFor: (name) => metas.get(name) || null,
        mounted: new Set(['全局甲']),
        pinned: new Set(['全局甲', '收藏乙']),
        sections,
        pinnedTotal: 2,
    });
    assert.deepEqual(model.pills.map((pill) => pill.label), [
        '全部', '已收藏 2', '文风 1', '剧情 3', '未分组 1',
    ]);
    assert.equal(model.pills[0].id, ALL_PILL);
});

test('248 ④ 序列化：同一模型喂给两个框会得到完全一致的标题/胶囊/空态序列', () => {
    const build = () => buildDropdownModel({
        names: ['散书戊', '文风丁', '收藏乙', '剧情丙', '全局甲'],
        metaFor: (name) => metas.get(name) || null,
        mounted: new Set(['全局甲']),
        pinned: new Set(['全局甲', '收藏乙']),
        sections,
        pinnedTotal: 2,
    });
    const render = (model) => ({
        pills: model.pills,
        heads: model.blocks
            .filter((block) => shouldRenderBlock(block, { activePill: ALL_PILL }))
            .map((block) => ({ id: block.id, text: `${block.label} (${block.count})`, collapsed: block.defaultCollapsed })),
        empty: model.blocks
            .filter((block) => block.names.length === 0 && shouldRenderBlock(block, { activePill: ALL_PILL }))
            .map((block) => block.emptyText),
    });
    const mainBox = serializeDropdownStructure(render(build()));
    const foreignBox = serializeDropdownStructure(render(build()));
    assert.equal(mainBox, foreignBox);
    assert.match(mainBox, /"id":"__active_globals__"/);
});

test('248 ④ 开关：第三方框默认开启（foreignDropdownBar === true）', () => {
    assert.equal(DEFAULT_SETTINGS.foreignDropdownBar, true);
});

test('248 ⑥ 静态守卫：行缩进只有 --wbo-row-indent 一处，bare 行不再叠加 padding', () => {
    const css = readStyleSource('10-base-window.css');
    const base = css.match(/\.wbo-mp-row\s*\{([\s\S]*?)\}/);
    assert.ok(base, '.wbo-mp-row base rule must exist');
    assert.match(base[1], /padding:[^;]*var\(--wbo-row-indent/, 'base row must use the shared indent variable');
    const bare = css.match(/\.wbo-mp-bare-sec \.wbo-mp-row\s*\{([\s\S]*?)\}/);
    assert.ok(bare, 'bare row rule must exist');
    assert.doesNotMatch(bare[1], /padding/, 'bare row must not add a second padding');
    assert.match(css, /#wbo-mp-list \{[\s\S]*?--wbo-row-indent: 10px/, 'indent source must be 10px (titleLeft <= 14px)');
});

test('248 ⑤ 静态守卫：角色世界书两行仍 36px，两行合计 <= 34px', () => {
    const css = readStyleSource('10-base-window.css');
    const ruleText = (selector) => {
        const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const m = css.match(new RegExp(`(?:^|\\n)\\s*${esc}(?:\\s*,[^\\{]*)?\\s*\\{([\\s\\S]*?)\\n\\}`));
        return m ? m[1] : '';
    };
    const charRow = ruleText('#wbo-mp-list .wbo-mp-char-sec .wbo-mp-row');
    assert.ok(charRow, 'character row rule must exist');
    assert.match(charRow, /height:\s*36px/);
    assert.match(charRow, /min-height:\s*36px/);
    const title = ruleText('#wbo-mp-list .wbo-mp-char-sec .wbo-mp-row-title');
    const sub = ruleText('#wbo-mp-list .wbo-mp-char-sec .wbo-mp-row-sub');
    assert.ok(title && sub, 'title and sub rules must exist');
    const titleLH = Number(title.match(/line-height:\s*([\d.]+)/)?.[1]);
    const subLH = Number(sub.match(/line-height:\s*([\d.]+)/)?.[1]);
    const titleSize = Number(title.match(/font-size:\s*(\d+)px/)?.[1]);
    const subSize = Number(sub.match(/font-size:\s*(\d+)px/)?.[1]);
    assert.ok(titleSize * titleLH + subSize * subLH <= 34,
        `two-line block must be <= 34px, got ${titleSize * titleLH + subSize * subLH}`);
});
