import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as core from '../src/core.js';
import * as primitives from '../src/core/primitives.js';
import * as settingsMod from '../src/core/settings.js';
import * as classifyMod from '../src/core/classify.js';
import { DEFAULT_LIQUID_PRESET } from '../src/liquid-palettes.js';
import { DEFAULT_MANAGER_HEADER_TOOLS } from '../src/manager-header-tools.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function collectStaticImportGraph(entryFiles) {
    const graph = new Map();
    const importRe = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
    for (const rel of entryFiles) {
        const abs = path.join(ROOT, rel);
        const text = fs.readFileSync(abs, 'utf8');
        const deps = [];
        for (const m of text.matchAll(importRe)) {
            const spec = m[1];
            if (spec.startsWith('.')) {
                const resolved = path.relative(ROOT, path.resolve(path.dirname(abs), spec)).replace(/\\/g, '/');
                deps.push(resolved);
            }
        }
        graph.set(rel.replace(/\\/g, '/'), deps);
    }
    return graph;
}

test('R16 D-4a: src/core/primitives.js is a zero-dependency leaf and src/core/* has 0 static cycles', () => {
    const coreFiles = [
        'src/core.js',
        ...fs.readdirSync(path.join(ROOT, 'src/core'))
            .filter((f) => f.endsWith('.js'))
            .map((f) => `src/core/${f}`),
    ];
    const graph = collectStaticImportGraph(coreFiles);

    assert.deepEqual(
        graph.get('src/core/primitives.js'),
        [],
        'src/core/primitives.js must have zero static imports',
    );

    const cycles = [];
    const visiting = new Set();
    const visited = new Set();
    function dfs(node, stack) {
        visiting.add(node);
        stack.push(node);
        for (const dep of graph.get(node) || []) {
            if (visiting.has(dep)) {
                cycles.push([...stack.slice(stack.indexOf(dep)), dep]);
            } else if (!visited.has(dep) && graph.has(dep)) {
                dfs(dep, stack);
            }
        }
        stack.pop();
        visiting.delete(node);
        visited.add(node);
    }
    for (const node of coreFiles) {
        if (!visited.has(node)) dfs(node, []);
    }

    assert.deepEqual(cycles, [], `Expected 0 static cycles in src/core/*, found: ${JSON.stringify(cycles)}`);
});

test('R16 D-4a: compatibility re-exports preserve identical primitive references', () => {
    assert.strictEqual(settingsMod.SPECIAL_GROUPS, primitives.SPECIAL_GROUPS);
    assert.strictEqual(settingsMod.charaFileName, primitives.charaFileName);
    assert.strictEqual(settingsMod.compareZhCn, primitives.compareZhCn);
    assert.strictEqual(classifyMod.isPotentiallySensitiveTitle, primitives.isPotentiallySensitiveTitle);

    assert.strictEqual(core.SPECIAL_GROUPS, primitives.SPECIAL_GROUPS);
    assert.strictEqual(core.charaFileName, primitives.charaFileName);
    assert.strictEqual(core.compareZhCn, primitives.compareZhCn);
    assert.strictEqual(core.isPotentiallySensitiveTitle, primitives.isPotentiallySensitiveTitle);
});

test('R16 D-4a: normalizeSettings handles empty, legacy, default palette, toolbar tools, and sensitive category matcher', () => {
    const empty = core.normalizeSettings(null);
    assert.equal(empty.activeFilterGroupId, primitives.SPECIAL_GROUPS.DEFAULT);
    assert.equal(empty.liquidPreset, DEFAULT_LIQUID_PRESET);
    assert.deepEqual(empty.managerHeaderTools, { ...DEFAULT_MANAGER_HEADER_TOOLS });
    assert.deepEqual(empty.sectionOrder, [primitives.SPECIAL_GROUPS.CHARACTER, primitives.SPECIAL_GROUPS.UNGROUPED]);

    const legacy = core.normalizeSettings({
        hideCharBooksByDefault: false,
        activeFilterGroupId: 'nonexistent_group_id',
        liquidPreset: 'invalid_preset_name',
        managerHeaderTools: { organize: true, unknownTool: true, dedup: false },
        groups: [{ id: 'g1', name: '自定义分组' }],
        sectionOrder: ['g1'],
    });
    assert.equal(legacy.activeFilterGroupId, primitives.SPECIAL_GROUPS.DEFAULT);
    assert.equal(legacy.liquidPreset, DEFAULT_LIQUID_PRESET);
    assert.equal(legacy.managerHeaderTools.organize, true);
    assert.equal(legacy.managerHeaderTools.dedup, false);
    assert.equal(legacy.managerHeaderTools.stitch, true);
    assert.equal('unknownTool' in legacy.managerHeaderTools, false);
    assert.ok(legacy.sectionOrder.includes('g1'));
    assert.ok(legacy.sectionOrder.includes(primitives.SPECIAL_GROUPS.CHARACTER));
    assert.ok(legacy.sectionOrder.includes(primitives.SPECIAL_GROUPS.UNGROUPED));

    const sensitiveCat = core.LOCAL_ORGANIZE_CATEGORIES.find((c) => c.id === 'nsfw');
    assert.ok(sensitiveCat, 'nsfw_sensitive category should exist');
    assert.equal(sensitiveCat.test('NSFW 扩展设定'), true);
    assert.equal(sensitiveCat.test('成人礼仪与传统'), false);
    assert.equal(primitives.charaFileName('Alice.png'), 'Alice');
    assert.equal(primitives.compareZhCn('甲', '甲'), 0);
});
