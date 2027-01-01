import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { searchEntriesInPayload } from '../src/core/entries.js';
import { resolvePresetPromptOrderBucket } from '../src/core/stitch.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('audit P1-6: search hits can omit full content while retaining compact snippets', () => {
    const payload = {
        entries: {
            0: { uid: 0, comment: '长条目', key: ['测试'], content: '前文很长 '.repeat(50) + '测试命中' + ' 后文'.repeat(50) },
        },
    };
    const withContent = searchEntriesInPayload(payload, '测试');
    assert.equal(typeof withContent.hits[0].content, 'string');
    const compact = searchEntriesInPayload(payload, '测试', { includeContent: false });
    assert.equal(compact.hits.length, 1);
    assert.equal(Object.hasOwn(compact.hits[0], 'content'), false, 'large body is not retained in the result list');
    assert.match(compact.hits[0].snippet, /测试命中/);
});

test('audit P1-12: malformed preset prompt_order tail and extension owner do not throw', () => {
    const malformed = { prompts: [], prompt_order: [123] };
    assert.equal(resolvePresetPromptOrderBucket(malformed), null);
    const created = resolvePresetPromptOrderBucket(malformed, { createIfMissing: true });
    assert.equal(created.character_id, 100001);
    assert.equal(Array.isArray(created.order), true);
});

test('audit hardening guardrails: data-safety, memory, search and drag-race fixes stay wired', () => {
    const stitch = read('src/panel-stitch.js');
    const coreStitch = read('src/core/stitch.js');
    const search = read('src/panel-search-view.js');
    const entries = read('src/core/entries.js');
    const host = read('src/host.js');
    const hostPreset = read('src/host-preset.js');
    const accordion = read('src/entry-accordion.js');
    const reorder = read('src/entry-groups/entry-reorder.js');
    const globalDd = read('src/native-filter/global-dropdown.js');
    const scrollOcclusion = read('src/native-filter/scroll-occlusion.js');
    const projects = read('src/stitch-projects.js');
    const replaceHost = read('src/character-replace-host.js');
    const replacePanel = read('src/panel-character-replace.js');
    const organize = read('src/panel-organize.js');
    const scan = read('src/panel-scan-view.js');
    const diff = read('src/panel-stitch-diff.js');
    const settings = read('src/panel-settings.js');

    // P0-1: cached kind switches recreate the draft snapshot before inline editing.
    assert.match(stitch, /releaseCleanStitchSnapshots\(session\);\s*const snapshotRec = await ensureInitialSnapshot\(kind, remembered\);/);
    // P0-2: low-memory preset-name fetch can bypass the whole /api/settings/get payload.
    assert.match(hostPreset, /canUseManagerNames[\s\S]{0,300}!isLowMemMobile\(\)/);
    assert.match(hostPreset, /fetchWorldInfoUncached\(dstName, \{ bypassInFlight: true \}\)/);
    assert.ok((hostPreset.match(/fetchWorldInfoUncached\([^\n]*bypassInFlight: true/g) || []).length >= 5);
    // P0-3: redundant project snapshot clones are disabled on already-owned copies.
    assert.match(projects, /normalizeProjectRecord\(raw = \{\}, \{ clone = true \} = \{\}\)/);
    assert.match(projects, /normalizeProjectRecord\(item, \{ clone: false \}\)/);
    assert.match(projects, /\}, \{ clone: false \}\);/);
    // P0-4: regex heuristics cover bounded/nested/alternating shapes and sync budget is below 40ms.
    assert.match(stitch, /ALTERNATION_GROUP_QUANTIFIER_RE/);
    assert.match(stitch, /NESTED_GROUP_QUANTIFIER_RE/);
    assert.match(stitch, /const deadline = Date\.now\(\) \+ 32;/);
    // P0-5 / P1-10: drag and scroll handlers are rAF-throttled.
    assert.match(accordion, /requestAnimationFrame\(fn\)/);
    assert.match(accordion, /captureDropGeometry/);
    assert.match(reorder, /applyMove/);
    assert.match(stitch, /pendingMove = \{ x: moveEv\.clientX, y: moveEv\.clientY \}/);
    assert.match(scrollOcclusion, /scheduleScrollSync/);
    assert.match(globalDd, /installGlobalScrollOcclusion/);
    // P1-2 / P1-3 / P1-4 / P1-5.
    assert.match(replaceHost, /wrapped\.wroteBook = wroteBook/);
    assert.match(replacePanel, /err\?\.wroteBook \|\| err\?\.importAttempted/);
    assert.match(replacePanel, /boundName: savedName/);
    assert.match(host, /metadataSaveFailed: true/);
    assert.match(stitch, /const migratedToNew = Boolean\(res\.migratedToNew\)/);
    assert.match(organize, /partialBindingFailures/);
    assert.match(organize, /preserveCachedBindings/);
    assert.match(organize, /if \(applyInFlight\) return;/);
    // P1-6 / P1-8 / P1-11 / P1-12.
    assert.match(entries, /includeContent = true/);
    assert.match(search, /includeContent: false/);
    assert.match(search, /createCancelableSearchSignal/);
    assert.doesNotMatch(search, /maxTotalHits:|inlineHitLimit/);
    assert.match(search, /cleanupEntrySearch = \(\) => \{\s*cache\.clear\(\)/);
    assert.match(host, /const abortSignal = signal\?\.abortSignal/);
    assert.match(stitch, /document\.removeEventListener\('visibilitychange', onVisibilityChange\);\s*return null;/);
    assert.match(organize, /const cancelAiRun = \(\) =>/);
    assert.match(scan, /covActionBusy/);
    assert.match(scan, /if \(!modal\.isConnected\) return;/);
    assert.match(coreStitch, /lastBucket && typeof lastBucket === 'object'/);
    // P1-9 / P1-13 / P1-14.
    const ime = read('src/search-input-helper.js');
    assert.match(globalDd, /bindDebouncedImeSearch\(separateSearch,[\s\S]*?\{ delay: 120 \}\)/);
    assert.match(ime, /if \(composing \|\| event\.isComposing\) return;/);
    assert.match(ime, /gen !== generation/);
    assert.match(ime, /value === lastCommitted/);
    assert.match(globalDd, /separateSearchBinding\?\.dispose\(\)/);
    assert.match(settings, /menu\.className = 'wbo-diag-menu wbo-theme-scope'/);
    assert.match(settings, /applyThemeClass\(menu\)/);
    assert.match(diff, /renderJumpListInnerHtml/);
});
