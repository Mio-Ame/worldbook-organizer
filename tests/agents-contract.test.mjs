import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

/**
 * 用户需求契约守卫（AGENTS §0 + docs/用户需求-冻结-v1.md）。
 * 目的：任何人都不能"顺手"改掉用户的需求；改需求必须先得到用户同意，
 * 并同时更新冻结副本——否则这里必须红。
 */
const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const norm = (s) => s.split('\n').map((line) => line.replace(/\s+$/, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();

function sectionZero(md) {
    const start = md.indexOf('## 0. 用户需求权威清单');
    assert.ok(start >= 0, 'AGENTS.md 必须保留 §0 用户需求权威清单');
    const end = md.indexOf('\n## 1. ', start);
    assert.ok(end > start, '§0 之后必须紧跟 §1，避免把别的内容吞进契约区');
    return norm(md.slice(start, end));
}

test('AGENTS §0 与冻结副本完全一致（改需求必须用户批准并同步两份文件）', () => {
    const agents = sectionZero(read('../AGENTS.md'));
    const frozenRaw = read('../docs/用户需求-冻结-v1.md');
    const begin = frozenRaw.indexOf('<!-- FROZEN-BEGIN -->');
    const finish = frozenRaw.indexOf('<!-- FROZEN-END -->');
    assert.ok(begin >= 0 && finish > begin, '冻结副本缺少 FROZEN-BEGIN/END 标记');
    const frozen = norm(frozenRaw.slice(begin + '<!-- FROZEN-BEGIN -->'.length, finish));
    assert.equal(
        agents,
        frozen,
        'AGENTS §0 与 docs/用户需求-冻结-v1.md 不一致：需求变更必须先征得用户明确同意，然后同时更新两份文件（禁止先改测试）',
    );
});

test('§0 必须覆盖 R1~R12 且每条都有可测判据', () => {
    const agents = read('../AGENTS.md');
    for (let i = 1; i <= 12; i += 1) {
        const head = `### R${i} `;
        assert.ok(agents.includes(head), `缺少需求条目 ${head.trim()}`);
    }
    const block = sectionZero(agents);
    for (const token of ['判据', '手机默认 6 行', '桌面默认 8 行', '严格', 'pxEffective', 'pills ≥ 2', 'title.left', 'editorPillGroupId']) {
        assert.ok(block.includes(token), `§0 缺少关键判据：${token}`);
    }
});
