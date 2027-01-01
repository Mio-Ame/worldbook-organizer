import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { selectDefaultDedupPair } from '../src/panel-dedup.js';

const rootDir = new URL('..', import.meta.url);
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function walkJsFiles(dirUrl, prefix = '') {
    const out = [];
    for (const name of readdirSync(dirUrl)) {
        const childUrl = new URL(`${name}`, dirUrl);
        const rel = prefix ? `${prefix}/${name}` : name;
        const st = statSync(childUrl);
        if (st.isDirectory()) {
            out.push(...walkJsFiles(new URL(`${name}/`, dirUrl), rel));
        } else if (name.endsWith('.js')) {
            out.push(rel);
        }
    }
    return out;
}

test('all resizable .wbo-modal !important width/height rules exempt .is-resized', () => {
    const resizableTokens = [
        '.wbo-stitch-modal',
        '.wbo-diffview-modal',
        '.wbo-dedup-modal',
        '.wbo-stitch-fs-modal',
        '.wbo-stitch-ai-modal',
        '.wbo-stitch-api-cfg-modal',
        '.wbo-stitch-rename-modal',
    ];
    const cssFiles = readdirSync(new URL('../styles/', import.meta.url)).filter((f) => f.endsWith('.css'));
    const offenders = [];
    for (const file of cssFiles) {
        const css = read(`styles/${file}`);
        const re = /([^{}]+)\{([^{}]+)\}/g;
        let match;
        while ((match = re.exec(css)) !== null) {
            const selector = match[1].trim().replace(/\s+/g, ' ');
            const body = match[2];
            if (!/\b(?:width|height)\s*:[^;]*!important/i.test(body)) continue;
            if (!resizableTokens.some((tok) => selector.includes(tok))) continue;
            if (selector.includes('>') || selector.includes(' .') || selector.includes('::')) continue;
            if (!selector.includes('.is-resized')) {
                offenders.push(`${file}: ${selector}`);
            }
        }
    }
    assert.deepEqual(offenders, [], `resizable modals must exempt .is-resized: ${offenders.join('; ')}`);
});

test('dedup 3+ book groups open a pair picker defaulting to recommended keep + first other book', () => {
    assert.deepEqual(selectDefaultDedupPair(['旧书A', '推荐书', '旧书B'], '推荐书'), ['推荐书', '旧书A']);
    assert.deepEqual(selectDefaultDedupPair(['书1', '书2', '书3']), ['书1', '书2']);
    assert.deepEqual(selectDefaultDedupPair(['唯一']), []);

    const src = read('src/panel-dedup.js');
    assert.match(src, /function openDedupBookPairPicker\(/);
    assert.match(src, /data-dedup-pick-left/);
    assert.match(src, /data-dedup-pick-right/);
    assert.match(src, /data-dedup-compare="\$\{esc\(JSON\.stringify\(groupBooks\)\)\}"/);
    assert.match(src, /data-dedup-stitch="\$\{esc\(JSON\.stringify\(groupBooks\)\)\}"/);
    assert.match(src, /if \(books\.length >= 3\) \{\s*openDedupBookPairPicker\(books, \{\s*mode: 'compare'/);
    assert.match(src, /if \(books\.length >= 3\) \{\s*openDedupBookPairPicker\(books, \{\s*mode: 'stitch'/);
});

test('only src/host.js#copyTextToClipboard may invoke the exact legacy copy statement', () => {
    const files = walkJsFiles(new URL('../src/', import.meta.url), 'src');
    const hits = files.filter((rel) => /\bexecCommand\b/.test(read(rel)));
    assert.deepEqual(hits, ['src/host.js'], `unexpected execCommand paths: ${hits.join(', ')}`);
    const host = read('src/host.js');
    const gateway = host.match(/^export async function copyTextToClipboard\(text\) \{\r?\n([\s\S]*?)^\}/m)?.[1];
    assert.ok(gateway, 'the named gateway must exist');
    assert.equal((host.match(/\bexecCommand\b/g) || []).length, 1, 'exactly one occurrence in the entire host file');
    assert.match(gateway, /^[ \t]*return document\.execCommand\('copy'\) === true;[ \t]*\r?$/m);
});

test('cleaned CSS ranges use semantic variables, isolate native dialogs, wrap mobile footers, and drop wildcard selectors', () => {
    const resp = read('styles/60-responsive-media.css');
    const respSlice = resp.slice(resp.indexOf('[data-wbo-enhanced-style] .wbo-pop-filter-bar'), resp.indexOf('/* The enhanced selector owns'));
    assert.doesNotMatch(respSlice, /#[0-9a-f]{3,8}\b|\brgba?\(/i);
    assert.match(resp, /\.wbo-modal-footer:not\(\.wbo-ai-footer\)\s*\{\s*display:\s*flex;\s*flex-wrap:\s*wrap;/);

    const mgr = read('styles/20-manager-lists.css');
    const mgrSlice = mgr.slice(
        mgr.indexOf('.wbo-modal[data-wbo-palette="host"].wbo-theme-light.wbo-touch-window.is-resized'),
        mgr.indexOf('.wbo-touch-window.is-resized .wbo-mgr-window-scroll .wbo-mgr-header-tools'),
    );
    assert.doesNotMatch(mgrSlice, /#[0-9a-f]{3,8}\b|\brgba?\(/i);

    const base = read('styles/10-base-window.css');
    const baseSlice = base.slice(
        base.indexOf('.wbo-modal[data-wbo-palette="host"].wbo-theme-light .wbo-pill:first-child:not(.is-active)'),
        base.indexOf('/* R276: keep the manager'),
    );
    assert.doesNotMatch(baseSlice, /#[0-9a-f]{3,8}\b|\brgba?\(/i);
    assert.match(base, /dialog \.wbo-modal\.wbo-confirm-modal,\s*dialog \.wbo-modal\.wbo-prompt-modal\s*\{[\s\S]*?text-align:\s*left !important;[\s\S]*?font-size:\s*13px !important;/);

    const weg = read('src/entry-groups/style.css');
    const dotSlice = weg.slice(weg.indexOf('.weg-strategy-dot {'), weg.indexOf('.weg-entry-row.is-disabled .weg-strategy-dot'));
    assert.doesNotMatch(dotSlice, /#[0-9a-f]{3,8}\b|\brgba?\(/i);
    assert.match(weg, /\.weg-footer-buttons\s*\{[\s\S]*?flex-wrap:\s*wrap;/);
    assert.match(weg, /\.weg-submodal-footer\s*\{[\s\S]*?flex-wrap:\s*wrap;/);

    const nativeView = read('src/entry-groups/native-view.css');
    const nativeSlice = nativeView.slice(
        nativeView.indexOf('.weg-native-entry-switch[aria-checked="true"] > .weg-native-entry-track'),
        nativeView.indexOf('#weg-native-group-enabled:disabled'),
    );
    assert.doesNotMatch(nativeSlice, /#[0-9a-f]{3,8}\b|\brgba?\(/i);

    const excl = read('styles/82-quick-exclusions.css');
    assert.doesNotMatch(excl, /html body \.wbo-modal:not\(\.wbo-mp-popover\) \*/);
    assert.doesNotMatch(excl, /\.wbo-qhub-popover \*/);

    const batch = read('src/batch-worldbook-io.js');
    assert.match(batch, /共 \$\{readyCount\} 本世界书/);
    assert.doesNotMatch(batch, /串行导入/);
    assert.doesNotMatch(batch, /data-batch-import-close/);
    assert.match(batch, /data-batch-import-start[^>]*>开始导入<\/button>/);

    const stai = read('src/panel-stitch-ai.js');
    assert.match(stai, /预设启用顺序/);
    assert.doesNotMatch(stai, /尊重分组总闸、prompt_order/);
    assert.match(stai, /独立步骤/);
    assert.doesNotMatch(stai, /独立 Phase/);

    const fb = read('tests/feedback-round.browser.mjs');
    assert.doesNotMatch(fb, /\.wbo-qe-actions \.wbo-link-btn/);
    assert.match(fb, /\.wbo-qe-actions \.wbo-qe-action-btn/);
});
