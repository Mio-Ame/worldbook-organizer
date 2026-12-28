import assert from 'node:assert/strict';
import test from 'node:test';
import { renderStitchEntryFooter } from '../src/stitch-entry-footer.js';
const render = options => renderStitchEntryFooter({ side: 'left', uid: '7', ...options }, value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'));
test('R46 / Round 11: footer removes redundant 收起 and keeps 删除/复制/确认 grouped', () => {
    const html = render();
    assert.deepEqual([...html.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(m => m[1]), ['删除', '复制', '确认']);
    assert.doesNotMatch(html, /data-open-diff|全幅对比|确认修改|复制条目|data-ie-collapse/);
    assert.match(html, /foot-left[\s\S]*data-ie-delete[\s\S]*data-ie-duplicate[\s\S]*foot-right[\s\S]*data-ie-save/);
});
test('R46 / Round 11: footer preserves UID escaping and virtual JSON write protection', () => {
    const html = render({ uid: '\"><script>', readOnly: true });
    assert.doesNotMatch(html, /<script>/);
    assert.equal((html.match(/ disabled /g) || []).length, 3);
});
