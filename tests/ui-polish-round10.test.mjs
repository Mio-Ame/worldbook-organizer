import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Round 10 #1: in-plugin grouped dropdown syncs native character-row markup, section class & fit queue', () => {
    const js = read('src/native-filter/grouped-select-control.js');
    assert.match(js, /installCharacterFitQueue/, 'grouped-select-control imports installCharacterFitQueue');
    assert.match(js, /syncMobileEditorCharacterRows/, 'grouped-select-control imports syncMobileEditorCharacterRows');
    assert.match(js, /sec\.id === SPECIAL_GROUPS\.CHARACTER \? ' wbo-mp-char-sec' : ''/, 'character section receives wbo-mp-char-sec');
    assert.match(js, /isCharRow \? ' wbo-mp-character-row' : ''/, 'character rows receive wbo-mp-character-row');
    assert.match(js, /data-wbo-book-label="\$\{escHtml\(subtitle\)\}"/, 'single-select character subtitle exposes data-wbo-book-label for fitting');
    assert.match(js, /isPluginInternal \? 'plugin' : getOutsideDropdownPalette\(\)/, 'internal lists inherit the panel palette while external lists honor settings');

    const baseCss = read('styles/10-base-window.css');
    assert.match(baseCss, /#wbo-pop-list \.wbo-mp-char-sec \.wbo-mp-row-title/, '10-base-window.css styles #wbo-pop-list character titles');
    assert.match(baseCss, /#wbo-pop-list \.wbo-mp-char-sec \.wbo-mp-row-sub/, '10-base-window.css styles #wbo-pop-list character subtitles');
    assert.match(baseCss, /#wbo-pop-search/, '10-base-window.css includes #wbo-pop-search in host dark sampled-tone rules');

    const hubCss = read('styles/80-quick-hub-picker.css');
    assert.match(hubCss, /\.wbo-mp-popover:not\(\[data-wbo-binding-instance\]\) #wbo-pop-list \.wbo-mp-character-row/, '80-quick-hub-picker.css applies native character row typography to #wbo-pop-list');
    assert.match(hubCss, /#wbo-pop-list\[data-wbo-character-layout="double"\] \.wbo-mp-character-row/, '80-quick-hub-picker.css applies double-line fallback layout to #wbo-pop-list');
});

test('Round 10 #2: button wording is concise without 去/跳 prefixes and stitch buttons include matching icons', () => {
    const icons = read('src/icons.js');
    assert.match(icons, /'code-compare':/, 'icons.js defines shared code-compare stitch icon');

    const accordion = read('src/entry-accordion.js');
    assert.doesNotMatch(accordion, /跳原生定位|去缝合/, 'entry-accordion removes 跳原生定位 and 去缝合');
    assert.match(accordion, /wboIcon\('external-link',\s*12\)\}\s*原生定位/, 'entry-accordion uses 原生定位 with external-link icon');
    assert.match(accordion, /wboIcon\('code-compare',\s*12\)\}\s*缝合/, 'entry-accordion uses 缝合 with code-compare icon');

    const entryGroups = read('src/entry-groups/panel-entries.js');
    assert.doesNotMatch(entryGroups, /跳原生定位/, 'entry-groups removes 跳原生定位');
    assert.match(entryGroups, /wboIcon\('external-link',\s*12\)\}\s*原生定位/, 'entry-groups locate button uses 原生定位 with external-link icon');

    const dedup = read('src/panel-dedup.js');
    assert.doesNotMatch(dedup, />去缝合</, 'panel-dedup removes 去缝合');
    assert.match(dedup, /wboIcon\('code-compare',\s*12\)\}<span>缝合<\/span>/, 'panel-dedup uses 缝合 with code-compare icon');
    assert.match(dedup, /wboIcon\('columns-2',\s*12\)\}<span>对比<\/span>/, 'panel-dedup uses 对比 with columns-2 icon');

    const scan = read('src/panel-scan-view.js');
    assert.doesNotMatch(scan, />去绑定<|跳去原生编辑器/, 'panel-scan-view removes 去绑定 and 跳去原生编辑器');

    const token = read('src/panel-token-inspector.js');
    assert.doesNotMatch(token, /<span>去编辑<\/span>/, 'panel-token-inspector removes 去编辑');
    assert.match(token, /<span>原生定位<\/span>/, 'panel-token-inspector uses 原生定位');

    const importRules = read('src/panel-import-rules.js');
    assert.doesNotMatch(importRules, />去扫描</, 'panel-import-rules removes 去扫描');
});
