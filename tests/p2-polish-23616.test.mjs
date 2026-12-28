import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
    formatDedupRollbackSummary,
    rollbackDedupBookRebindings,
    settleDedupBookRebindings,
} from '../src/dedup-card-safety.js';
import {
    formatUnsupportedNodeMessage,
    isSupportedNodeVersion,
} from '../scripts/run-tests.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('P2-1: outdated floating-ball rules are removed from AGENTS.md and frozen doc while core rules remain', () => {
    const agents = read('AGENTS.md');
    const frozen = read('docs/用户需求-冻结-v1.md');
    for (const term of ['零悬浮球', '零球', 'dev-diag-ball', 'quick-hub-ball']) {
        assert.equal(agents.includes(term), false, `AGENTS.md should not contain ${term}`);
        assert.equal(frozen.includes(term), false, `frozen doc should not contain ${term}`);
    }
    assert.match(agents, /默认只推 `dev`/);
    assert.match(agents, /四处版本号/);
});

test('P2-2: zero-reference dead file src/entry-groups/agent-worldbook-meta.js is deleted', () => {
    assert.equal(fs.existsSync(path.join(ROOT, 'src/entry-groups/agent-worldbook-meta.js')), false);
});

test('P2-3: test runner guards Node >= 22.12 with a clear upgrade prompt', () => {
    assert.equal(isSupportedNodeVersion('20.19.0'), false);
    assert.equal(isSupportedNodeVersion('22.11.9'), false);
    assert.equal(isSupportedNodeVersion('22.12.0'), true);
    assert.equal(isSupportedNodeVersion('24.16.0'), true);
    const msg = formatUnsupportedNodeMessage('20.10.0');
    assert.match(msg, /22\.12/);
    assert.match(msg, /File is not defined/);

    let failed = null;
    try {
        execFileSync(process.execPath, ['scripts/run-tests.mjs', '--check-node=20.10.0'], {
            cwd: ROOT,
            encoding: 'utf8',
            stdio: 'pipe',
        });
    } catch (err) {
        failed = err;
    }
    assert.ok(failed, 'lower Node version must exit non-zero');
    assert.equal(failed.status, 1);
    assert.match(String(failed.stderr || ''), /22\.12/);
    assert.equal(JSON.parse(read('package.json')).scripts.test, 'node scripts/run-tests.mjs');
});

test('P2-4: dedup multi-card rebind partial failure rolls back cleanly in reverse order and reports outcome', async () => {
    const calls = [];
    const entryA = { candidate: { avatar: 'a.png', charName: 'CardA' }, targetName: 'KeepBook' };
    const entryB = { candidate: { avatar: 'b.png', charName: 'CardB' }, targetName: 'KeepBook' };
    const entryMissing = { candidate: { avatar: 'm.png', charName: 'CardM' }, targetName: 'KeepBook', missing: true };

    // 1. All rebound entries roll back successfully in reverse order; missing entry skipped
    const okResult = await rollbackDedupBookRebindings([entryA, entryB, entryMissing], 'OldBook', {
        rebindFn: async (avatar, nextPrimary, expectedCurrent) => {
            calls.push([avatar, nextPrimary, expectedCurrent]);
            return { ok: true };
        },
    });
    assert.deepEqual(calls, [
        ['b.png', 'OldBook', 'KeepBook'],
        ['a.png', 'OldBook', 'KeepBook'],
    ]);
    assert.equal(okResult.rolledBack.length, 2);
    assert.equal(okResult.rollbackFailed.length, 0);
    assert.equal(formatDedupRollbackSummary(okResult, 'OldBook'), '已自动回滚 2 张角色卡恢复绑定「OldBook」');

    // settleDedupBookRebindings excludes cleanly rolled-back cards from partialRebound
    const cleanupResult = { rebound: [], partialRebound: [] };
    settleDedupBookRebindings(cleanupResult, [entryA, entryB], { rolledBack: okResult.rolledBack });
    assert.equal(cleanupResult.partialRebound.length, 0);

    // 2. Partial rollback failure keeps failed card in partialRebound and formats clear warning
    const partialResult = await rollbackDedupBookRebindings([entryA, entryB], 'OldBook', {
        rebindFn: async (avatar) => (avatar === 'b.png' ? { ok: true } : { ok: false, error: 'disk busy' }),
    });
    assert.equal(partialResult.rolledBack.length, 1);
    assert.equal(partialResult.rollbackFailed.length, 1);
    assert.match(formatDedupRollbackSummary(partialResult, 'OldBook'), /已自动回滚 1 张角色卡；另有 1 张回滚失败（CardA），请手动核对/);

    const cleanupPartial = { rebound: [], partialRebound: [] };
    settleDedupBookRebindings(cleanupPartial, [entryA, entryB], { rolledBack: partialResult.rolledBack });
    assert.deepEqual(cleanupPartial.partialRebound.map((i) => i.candidate.avatar), ['a.png']);

    // 3. Externally mutated binding (actual !== targetName) must NOT be rolled back
    const mutatedCalls = [];
    const mutatedEntry = { candidate: { avatar: 'c.png', charName: 'CardC' }, targetName: 'KeepBook', actual: 'ThirdBook' };
    const mutatedRes = await rollbackDedupBookRebindings([entryB, mutatedEntry], 'OldBook', {
        rebindFn: async (avatar, nextPrimary, expectedCurrent) => {
            mutatedCalls.push([avatar, nextPrimary, expectedCurrent]);
            return { ok: true };
        },
    });
    assert.deepEqual(mutatedCalls, [['b.png', 'OldBook', 'KeepBook']]);
    assert.equal(mutatedRes.rolledBack.length, 1);

    // 4. panel-dedup wires rollback into beforeDelete catch and onComplete summary
    const panelDedup = read('src/panel-dedup.js');
    assert.match(panelDedup, /rollbackDedupBookRebindings\(/);
    assert.match(panelDedup, /formatDedupRollbackSummary\(rollbackResult, name\)/);
    assert.match(panelDedup, /已自动回滚 \$\{cleanupResult\.rolledBack\.length\} 张角色卡/);
});

test('P2-5: body.no-blur global CSS disables backdrop-filter and keeps opaque theme surfaces', () => {
    const base = read('styles/10-base-window.css');
    assert.match(base, /body\.no-blur :is\([\s\S]*?\.wbo-modal[\s\S]*?\.weg-floating-menu[\s\S]*?\)\s*\{\s*-webkit-backdrop-filter:\s*none !important;\s*backdrop-filter:\s*none !important;\s*\}/);
    assert.match(base, /body\.no-blur \.wbo-modal\.wbo-manager-modal\[data-wbo-manager-glass\][\s\S]*?background-color:\s*var\(--wbo-bg\) !important;/);
    assert.match(base, /body\.no-blur :is\(\.wbo-mp-popover\[data-wbo-palette="host"\], \.select2-dropdown\[data-wbo-instance-role\]\[data-wbo-palette="host"\]\)\s*\{\s*background-color:\s*var\(--wbo-dropdown-shell-opaque-base, var\(--wbo-bg\)\) !important;\s*\}/);
});

test('P2-6: desktop >= 768px --mainFontSize reading/editing typography covers all 4 regions', () => {
    const base = read('styles/10-base-window.css');
    assert.match(base, /@media \(min-width: 768px\)\s*\{\s*:root\s*\{\s*--wbo-reading-font-size:\s*clamp\(13px, var\(--mainFontSize, 14px\), 18px\);/);
    assert.match(read('styles/70-accordion-editor.css'), /@media \(min-width: 768px\)[\s\S]*?\.wbo-acc-textarea[\s\S]*?--wbo-reading-font-size/);
    assert.match(read('src/entry-groups/style.css'), /@media \(min-width: 768px\)[\s\S]*?\.weg-modal \.weg-textarea[\s\S]*?--mainFontSize/);
    assert.match(read('styles/90-stitch-dedup.css'), /@media \(min-width: 768px\)[\s\S]*?\.wbo-stitch-inline-textarea[\s\S]*?--wbo-reading-font-size/);
    assert.match(read('styles/82-entry-search-modal.css'), /@media \(min-width: 768px\)[\s\S]*?\.wbo-es-overlay \.wbo-es-entry-body[\s\S]*?--wbo-reading-font-size/);
    assert.match(read('styles/50-entry-browser.css'), /@media \(min-width: 768px\)[\s\S]*?\.wbo-preview-entry-content[\s\S]*?--wbo-reading-font-size/);
});

test('P2-7: settings modal uses pure-CSS Toggle switches, widescreen max-width, and preserves DOM hooks', () => {
    const base = read('styles/10-base-window.css');
    const settingsJs = read('src/panel-settings.js');
    assert.match(base, /\.wbo-settings-font-surface \.wbo-settings-tab-pane\s*\{[^}]*max-width:\s*680px;/);
    assert.match(base, /\.wbo-modal\.wbo-settings-font-surface \.wbo-check-line input\[type="checkbox"\]:is\(\[data-setting\], \[data-entry-native-button\], \[data-header-tool-toggle\]\):not\(\[hidden\]\)/);
    assert.match(base, /\.wbo-modal\.wbo-settings-font-surface \.wbo-check-line input\[type="checkbox"\]:is\(\[data-setting\], \[data-entry-native-button\], \[data-header-tool-toggle\]\):not\(\[hidden\]\):checked::after\s*\{[^}]*translate\(12px, -50%\)/);
    assert.match(base, /\.wbo-modal\.wbo-settings-font-surface \.wbo-header-tool-toggles \.wbo-check-line input\[type="checkbox"\]\[data-header-tool-toggle\]:not\(\[hidden\]\):checked::after\s*\{[^}]*translate\(10px, -50%\)/);
    assert.match(base, /--wbo-track-off/);
    assert.match(base, /--wbo-track-on/);
    assert.doesNotMatch(settingsJs, /<input type="checkbox" data-setting="mainPanelGlass">/);
    assert.match(settingsJs, /<input type="checkbox" data-entry-native-button>/);
    assert.match(settingsJs, /<input type="checkbox" data-header-tool-toggle="organize">/);
    assert.match(settingsJs, /<select class="wbo-select" data-setting-select="enhancedScriptMode">/);
});

test('P2-8: --wbo-radius-* tokens are defined and scattered FA icons migrated to wboIcon', () => {
    const base = read('styles/10-base-window.css');
    for (const tok of ['--wbo-radius-xs', '--wbo-radius-sm', '--wbo-radius-md', '--wbo-radius-lg', '--wbo-radius-xl', '--wbo-radius-pill']) {
        assert.match(base, new RegExp(`${tok}:`));
    }
    for (const rel of ['src/panel-settings.js', 'src/panel-import-rules.js', 'src/panel-binding.js']) {
        const src = read(rel);
        assert.doesNotMatch(src, /class="fa-/, `${rel} should not contain leftover FontAwesome icons`);
        assert.match(src, /wboIcon\(/, `${rel} should use wboIcon`);
    }
});
