import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Round 11 #1: stitch inline editor omits redundant 条目内容 label & shares icon-only FULLSCREEN_EXPAND_SVG', () => {
    const stitchJs = read('src/panel-stitch.js');
    assert.match(stitchJs, /import \{[^}]*FULLSCREEN_EXPAND_SVG[^}]*\} from '\.\/fullscreen-text-editor\.js'/, 'panel-stitch imports shared FULLSCREEN_EXPAND_SVG');
    assert.doesNotMatch(stitchJs, /wbo-stitch-ie-content-label">条目内容</, 'redundant 条目内容 label removed from stitch inline editor');
    assert.doesNotMatch(stitchJs, />[^<]*放大编辑<\/button>/, 'stitch expand button omits text label and matches main panel icon-only style');
    assert.match(stitchJs, /data-ie-fullscreen=[^>]+>\$\{FULLSCREEN_EXPAND_SVG\}<\/button>/, 'stitch expand button renders shared FULLSCREEN_EXPAND_SVG');
    assert.doesNotMatch(stitchJs, /wbo-stitch-ie-content-head\$\{contentHits\.length > 0 \? '' : ' is-end-only'\}/, 'content head is omitted when no search hit button is shown (no isolated zoom row)');
    assert.match(stitchJs, /<div class="wbo-stitch-ie-adv-head">[\s\S]*?data-ie-adv-toggle[\s\S]*?wbo-stitch-zoom-btn[\s\S]*?<\/div>/, 'zoom button shares the 属性设置 header row without occupying an empty standalone row');

    const stitchCss = read('styles/90-stitch-dedup.css');
    assert.match(stitchCss, /\.wbo-stitch-ie-adv-head\s*\{[\s\S]*?justify-content:\s*space-between;/, 'adv-head aligns toggle left and zoom icon right');
    assert.match(stitchCss, /\.wbo-stitch-zoom-btn\s*\{[\s\S]*?width:\s*26px\s*!important;[\s\S]*?border-radius:\s*999px\s*!important;/, 'zoom button is a compact 26px circular icon button');

    const liquidCss = read('styles/95-ui-liquid.css');
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid \.wbo-stitch-entry-wrap\.is-expanded > \.wbo-stitch-entry-row\s*\{[\s\S]*?border-bottom-left-radius:\s*0\s*!important;/, 'liquid expanded stitch row flattens bottom corners to connect with inline panel');
    assert.match(liquidCss, /\.wbo-modal\.wbo-ui-liquid \.wbo-stitch-entry-wrap\.is-expanded > \.wbo-stitch-inline-panel\s*\{[\s\S]*?border-top-left-radius:\s*0\s*!important;/, 'liquid expanded stitch inline panel flattens top corners to connect with entry row');
    assert.doesNotMatch(liquidCss, /\.wbo-book-preview \.wbo-acc-item\s*\{\s*background-color:\s*#ffffff\s*!important;/, 'light liquid entry title cards inherit palette card surface instead of hardcoded #ffffff');
});

test('Round 11 #2: stitch worldbook 触发, 深度, and 顺序 share one compact row while 关键词 stays full width', () => {
    const stitchJs = read('src/panel-stitch.js');
    assert.match(stitchJs, /<div class="wbo-stitch-ie-compact-row">[\s\S]*?data-ie-field="constant"[\s\S]*?data-ie-field="depth"[\s\S]*?data-ie-field="order"[\s\S]*?<\/div>/, '触发, 深度, and 顺序 share wbo-stitch-ie-compact-row');
    assert.match(stitchJs, /<div class="wbo-stitch-ie-row">[\s\S]*?data-ie-field="keys"/, '关键词 remains on its own full-width row');

    const stitchCss = read('styles/90-stitch-dedup.css');
    assert.match(stitchCss, /\.wbo-stitch-ie-compact-row\s*\{[\s\S]*?grid-column:\s*1 \/ -1;[\s\S]*?grid-template-columns:/, 'compact row spans grid and lays out 3 controls horizontally');
});

test('Round 11 #3: redundant 收起 button is removed from stitch entry footer (title click collapses)', () => {
    const footerJs = read('src/stitch-entry-footer.js');
    assert.doesNotMatch(footerJs, /data-ie-collapse|>收起</, 'stitch entry footer omits redundant 收起 button');
});
