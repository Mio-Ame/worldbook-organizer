import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { normalizeSettings } from '../src/core/settings.js';
import { ACTIVE_GLOBALS_LABEL, GLOBALS_LABEL } from '../src/worldbook-labels.js';

const root = new URL('../', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8').replace(/\r\n/g, '\n');
const frozen = 'docs/用户需求-冻结-v1.md';
const guides = [
    'AGENTS.md', 'README.md', frozen, '协作/README.md', '协作/VERIFY.md',
    'docs/architecture/README.md', 'docs/architecture/模块地图.md',
    'docs/regression-log.md', 'docs/archive/README.md', 'deploy/README-feedback.md',
];

test('现行指南的仓库链接、源码和回归入口可解析', () => {
    const missing = [];
    for (const file of guides) {
        const text = read(file);
        const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1]);
        assert.ok(links.length, file + ' 缺少导航');
        for (const link of links) {
            if (/^(?:https?:|mailto:|#)/i.test(link)) continue;
            const target = new URL(link, new URL(file, root));
            if (!target.href.startsWith(root.href) || !existsSync(target)) missing.push(file + ' → ' + link);
        }
    }
    assert.deepEqual(missing, []);
});

test('真机清单、架构和回归记录中的条款可回查，单组至多五步', () => {
    const ids = new Set([...read(frozen).matchAll(/^### R(\d+) /gm)].map(m => m[1]));
    for (const name of guides) {
        for (const [, id] of read(name).matchAll(/\bR(\d+)\b/g)) {
            assert.ok(ids.has(id), name + ' 引用了不存在的 R' + id);
        }
    }
    const scenarios = read('协作/VERIFY.md').split(/^## /m).filter(s => /^\d+\. /m.test(s));
    assert.ok(scenarios.length);
    for (const group of scenarios) {
        const heading = group.split('\n')[0];
        assert.match(heading, /R\d+/);
        const steps = [...group.matchAll(/^(\d+)\. /gm)].map(m => Number(m[1]));
        assert.ok(steps.length <= 5, heading);
        assert.deepEqual(steps, steps.map((_, i) => i + 1));
    }
});

test('README 与实际扩展名、分组展示、外观默认值及升级行为一致', () => {
    const guide = read('README.md');
    for (const label of [JSON.parse(read('manifest.json')).display_name, ACTIVE_GLOBALS_LABEL, GLOBALS_LABEL]) {
        assert.ok(guide.includes('「' + label + '」'), label);
    }
    assert.doesNotMatch(guide, /角色世界书|已开启的全局世界书|手机端自动全屏|NEXT\.md/);
    assert.match(guide, /首次打开默认留边/);
    const styleName = { liquid: '液态玻璃', classic: '经典纯色' };
    assert.ok(guide.includes('新配置默认使用「' + styleName[normalizeSettings({}).uiStyle] + '」'));
    const legacy = normalizeSettings({ version: 1 });
    assert.ok(guide.includes('已有配置缺少外观选项时保留「' + styleName[legacy.uiStyle] + '」'));
});
