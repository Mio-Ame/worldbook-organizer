import assert from 'node:assert/strict';
import test from 'node:test';
import { compareEntryDrafts, createDraftFromEntry } from '../src/stitch-entry-differences.js';

test('entry comparison separates editable and read-only attributes from body changes', () => {
    const left = createDraftFromEntry({ rawComment: '旧标题', keys: ['甲'], secondaryKeys: ['旧'], position: 1, content: '正文' });
    const right = createDraftFromEntry({ rawComment: '新标题', keys: ['乙'], secondaryKeys: ['新'], position: 0, content: '正文' });
    const attrs = compareEntryDrafts(left, right);
    assert.deepEqual(Object.keys(attrs.fields), ['title', 'keysText', 'secondaryKeys', 'position']);
    assert.equal(attrs.status, 'modified');
    assert.equal(attrs.body, false);
    assert.equal(compareEntryDrafts(left, {...left, content: '新正文'}).body, true);
    assert.equal(compareEntryDrafts(left, {...left, keysText: ' 甲 '}).status, 'same');
    assert.equal(compareEntryDrafts({...left, content: '上\r\n下'}, {...left, content: '上\n下'}).status, 'same');
    assert.equal(compareEntryDrafts(left, {...left, content: '正文\n'}).body, true);
    assert.equal(compareEntryDrafts(createDraftFromEntry({keys: ['甲, 乙']}), createDraftFromEntry({keys: ['甲', '乙']})).fields.keysText, '关键词');
    assert.equal(compareEntryDrafts(left, null).status, 'oldOnly');
    assert.equal(compareEntryDrafts(null, right).status, 'newOnly');
});
