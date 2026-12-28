import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Round 9.1: blue/green mode switch uses concise 常驻/关键词 labels and 2-col responsive grid without card overflow', () => {
    const acc = read('src/entry-accordion.js');
    const prim = read('src/interaction-primitives.js');
    assert.match(acc, /renderTriggerModeSegmented\([\s\S]*?constant:\s*'blue',[\s\S]*?selective:\s*'green'/);
    assert.match(prim, /label:\s*'常驻'[^}]*title:\s*'蓝灯 · 常驻'/);
    assert.match(prim, /label:\s*'关键词'[^}]*title:\s*'绿灯 · 关键词'/);

    const accCss = read('styles/70-accordion-editor.css');
    assert.match(accCss, /\.wbo-acc-mode-seg\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
    assert.match(accCss, /\.wbo-acc-mode-btn\s*\{[\s\S]*?min-width:\s*0 !important;/);
});

test('Round 9.2: dirty entry save bar stays sticky-visible and shares row cleanly without solo line wrap', () => {
    const acc = read('src/entry-accordion.js');
    assert.match(acc, /footerEl\.classList\.toggle\('is-dirty',\s*dirty\)/);

    const accCss = read('styles/70-accordion-editor.css');
    assert.match(accCss, /\.wbo-acc-footer-tools\s*\{\s*display:\s*contents;/);
    assert.match(accCss, /\.wbo-acc-editor-footer\.is-dirty\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?bottom:\s*0;/);

    const liq95 = read('styles/95-ui-liquid.css');
    assert.match(liq95, /\.wbo-modal\.wbo-ui-liquid\s+\.wbo-acc-item\s*\{\s*overflow:\s*clip;/);
    assert.match(liq95, /\.wbo-modal\.wbo-ui-liquid\s+\.wbo-acc-editor-footer\.is-dirty\s*\{/);
    assert.match(liq95, /\.wbo-modal\.wbo-ui-liquid\s+\[data-acc-save\]\.is-dirty\s*\{[\s\S]*?background:\s*var\(--wbo-liquid-accent\)\s*!important;/);

    const weg = read('src/entry-groups/panel-entries.js');
    assert.match(weg, /actionsEl\.classList\.toggle\('is-dirty',\s*Boolean\(state\.dirty \|\| isSaving\)\)/);
    const wegCss = read('src/entry-groups/style.css');
    assert.match(wegCss, /\.weg-acc-actions\.is-dirty\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?bottom:\s*0;/);
});
