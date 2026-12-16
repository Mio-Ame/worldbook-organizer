import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { formatStitchAiSideDisplayName } from '../src/panel-stitch-ai.js';

const groups = [
    { id: 'grp_style', name: '文风描写' },
    { id: 'grp_plot', name: '剧情推进' },
];

test('AI stitch side formatter never exposes favorite sentinels or raw group IDs', () => {
    for (const raw of ['__all__', '__ungrouped__', 'grp_style', 'stale_group_id']) {
        const target = formatStitchAiSideDisplayName({ kind: 'favorites', name: raw }, groups);
        assert.equal(target, '收藏库（不可写入）');
        assert.equal(target.includes(raw), false);
    }
    assert.equal(formatStitchAiSideDisplayName({ kind: 'favorites', name: '__all__' }, groups, { source: true }), '收藏库 · 全部收藏');
    assert.equal(formatStitchAiSideDisplayName({ kind: 'favorites', name: '__ungrouped__' }, groups, { source: true }), '收藏库 · 未分组');
    assert.equal(formatStitchAiSideDisplayName({ kind: 'favorites', name: 'grp_style' }, groups, { source: true }), '收藏库 · 文风描写');
    assert.equal(formatStitchAiSideDisplayName({ kind: 'favorites', name: 'grp_plot' }, groups, { source: true }), '收藏库 · 剧情推进');
    const unknown = formatStitchAiSideDisplayName({ kind: 'favorites', name: 'stale_group_id' }, groups, { source: true });
    assert.equal(unknown, '收藏库 · 未知分组');
    assert.equal(unknown.includes('stale_group_id'), false);
    assert.equal(formatStitchAiSideDisplayName({ kind: 'worldbook', name: '目标书' }, groups, { source: true }), '目标书');
    assert.equal(formatStitchAiSideDisplayName({ kind: 'worldbook', name: '目标书' }, groups), '目标书');
    assert.equal(formatStitchAiSideDisplayName(null, groups), '');
});

test('AI stitch panel renders all side names through the shared formatter', () => {
    const source = readFileSync(new URL('../src/panel-stitch-ai.js', import.meta.url), 'utf8');
    assert.equal(/sides\.(?:left|right)\?\.name/.test(source), false, 'no raw sideInfo.name interpolations remain');
    assert.equal((source.match(/formatSideDisplayName\(sides\.(?:left|right)/g) || []).length, 4,
        'two source-side and two target-side buttons use the formatter');
});
