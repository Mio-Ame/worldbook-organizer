import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    FAVORITE_ENTRIES_STORE_WORLD_NAME,
    LEGACY_FAVORITE_ENTRIES_STORE_WORLD_NAMES,
    isFavoritesStoreBook,
    isInternalPluginWorldbook,
} from '../src/core/entry-favorites.js';
import {
    exportWorldbooksSequentially,
    summarizeExportResultRows,
} from '../src/batch-worldbook-io.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('A.3: panel-manager 原地折叠必须使用 syncChevronIcon 保留 fa-solid 与 wbo-chevron', () => {
    const pm = fs.readFileSync(path.join(ROOT, 'src/panel-manager.js'), 'utf8');
    assert.ok(!pm.includes("syncIconClass(chev, 'fa-chevron-down', 'fa-chevron-right')"), '旧双参误用必须清除');
    assert.ok(pm.includes("syncChevronIcon(chev, 'right', 'wbo-chevron')"), '必须调用 syncChevronIcon 保留完整类名');

    const pml = fs.readFileSync(path.join(ROOT, 'src/panel-manager-list.js'), 'utf8');
    assert.ok(!pml.includes('isSingleView: filterId === SPECIAL_GROUPS.CHARACTER'), '角色世界书单组视图应保留折叠箭头');
});

test('A.4: summarizeExportResultRows 消除单本失败与全局错误重复记账，保证计数 100% 一致', () => {
    const dupCase = summarizeExportResultRows({
        exported: [],
        failed: [{ name: 'BookA', error: 'ZIP 总体积超过上限 24 MB' }],
        error: 'ZIP 总体积超过上限 24 MB',
    });
    assert.equal(dupCase.rows.length, 1);
    assert.equal(dupCase.failedCount, 1);
    assert.equal(dupCase.summaryText, '查看 1 条导出明细（含 1 条失败）');

    const distinctCase = summarizeExportResultRows({
        exported: [{ filename: 'a.json' }],
        failed: [{ name: 'b', error: '读取失败' }],
        error: 'ZIP 打包中断',
    });
    assert.equal(distinctCase.rows.length, 3);
    assert.equal(distinctCase.failedCount, 2);
    assert.equal(distinctCase.summaryText, '查看 3 条导出明细（含 2 条失败）');
});

test('A.4: exportWorldbooksSequentially 超限时标记 exceededLimit，传入 allowExceedLimit=true 可放行', async () => {
    const bigContent = 'A'.repeat(2000);
    const loadWorldbook = async (name) => ({ entries: { '0': { uid: 0, comment: name, content: bigContent } } });
    const tinyLimits = { maxFiles: 10, maxFileBytes: 10000, maxTotalBytes: 800, maxZipBytes: 800 };

    const blocked = await exportWorldbooksSequentially(['Book1', 'Book2'], {
        loadWorldbook,
        limits: tinyLimits,
        compress: false,
        yieldBetween: false,
    });
    assert.equal(blocked.exceededLimit, true);
    assert.equal(blocked.blob, null);

    const allowed = await exportWorldbooksSequentially(['Book1', 'Book2'], {
        loadWorldbook,
        limits: tinyLimits,
        compress: false,
        yieldBetween: false,
        allowExceedLimit: true,
    });
    assert.ok(allowed.blob, 'allowExceedLimit=true 应允许用户自主继续导出大 ZIP');
    assert.equal(allowed.exported.length, 2);
    assert.equal(allowed.failed.length, 0);
});

test('A.5: 收藏库世界书更名为中文语义名且向后兼容旧名 __wbo_favorites_store__', () => {
    assert.equal(FAVORITE_ENTRIES_STORE_WORLD_NAME, '世界书使用优化插件 · 收藏库条目');
    assert.ok(LEGACY_FAVORITE_ENTRIES_STORE_WORLD_NAMES.includes('__wbo_favorites_store__'));
    assert.equal(isFavoritesStoreBook('世界书使用优化插件 · 收藏库条目'), true);
    assert.equal(isFavoritesStoreBook('  __WBO_FAVORITES_STORE__  '), true);
    assert.equal(isInternalPluginWorldbook('__wbo_favorites_store__'), true);
    assert.equal(isInternalPluginWorldbook('世界书使用优化插件 · 收藏库条目'), true);
    assert.equal(isInternalPluginWorldbook('普通世界书'), false);
});
