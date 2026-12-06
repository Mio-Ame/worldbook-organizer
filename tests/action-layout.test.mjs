import assert from 'node:assert/strict';
import test from 'node:test';
import { renderStitchEntryFooter } from '../src/stitch-entry-footer.js';
const render = options => renderStitchEntryFooter({ side: 'left', uid: '7', ...options }, value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'));
test('R46: footer contains only four short actions in the requested groups', () => {
    const html = render();
    assert.deepEqual([...html.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(m => m[1]), ['删除', '复制', '收起', '确认']);
    assert.doesNotMatch(html, /data-open-diff|全幅对比|确认修改|复制条目/);
    assert.match(html, /foot-left[\s\S]*data-ie-delete[\s\S]*data-ie-duplicate[\s\S]*foot-right[\s\S]*data-ie-collapse[\s\S]*data-ie-save/);
});
test('R46: footer preserves UID escaping and virtual JSON write protection', () => {
    const html = render({ uid: '\"><script>', readOnly: true });
    assert.doesNotMatch(html, /<script>/);
    assert.equal((html.match(/ disabled /g) || []).length, 3);
    assert.doesNotMatch(html.match(/<button[^>]*data-ie-collapse[^>]*>/)[0], /disabled/);
});
