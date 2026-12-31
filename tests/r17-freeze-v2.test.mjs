import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const frozen = readFileSync(new URL('../docs/用户需求-冻结-v2.md', import.meta.url),'utf8');
const groups = frozen.split(/^## \d+\. /m).slice(1);
const checks = [
    ['宿主明暗与下拉磨砂', 'dark', '0.82–0.88', '0.86–0.92', '一层模糊', '纸纹'],
    ['开关对比度与零新增行控件', '3:1', '不重复显示「已全局」', '达到 3 本', '不为样式增加包装层'],
    ['暗色降眩光', '禁止双层 inset 亮白高光'],
    ['弹窗布局与功能完整性', '关闭、保存', '命中 N 条', '30 条', '200 本', '16 MiB', '保留已扫结果'],
    ['批量模式零全量重绘', 'innerHTML 重建次数为 0', '列表节点增删为 0', '草稿', '滚动'],
];
for (const [index,[name,...terms]] of checks.entries()) {
    test('R17 冻结 v2 · '+name, () => {
        assert.equal(groups.length, checks.length);
        assert.ok(groups[index].startsWith(name));
        for (const term of terms) assert.ok(groups[index].includes(term), term);
    });
}
