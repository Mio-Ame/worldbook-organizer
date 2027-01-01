import assert from 'node:assert/strict';
import test from 'node:test';
import { computeDetailedLineDiff, computeInlineTokenDiff } from '../src/core/stitch-diff.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const changed = segments => segments.filter(segment => segment.type !== 'same').map(segment => segment.text);

test('inline edits keep numeric labels, repeated words, mixed scripts and emoji aligned', () => {
    for (const [a, b, removed, added] of [
        ['v12000', 'v99999', ['12000'], ['99999']],
        ['编号 HP120 第三段', '编号 HP250 第三段', ['120'], ['250']],
        ['AA go go wait go stop', 'AA go go run go stop', ['wait'], ['run']],
        ['先走 go 先走 go 原地😀', '先走 go 先走 go 跳跃😀', ['原地'], ['跳跃']],
        ['药水HP2 另有 MP3', '药水HP21 另有 MP32', ['2', '3'], ['21', '32']],
    ]) {
        const { leftSegments, rightSegments } = computeInlineTokenDiff(a, b);
        assert.deepEqual(changed(leftSegments), removed);
        assert.deepEqual(changed(rightSegments), added);
    }
});

test('sparse changes in shifted long lines retain intervening text beyond the matrix budget', () => {
    for (const body of ['甲乙丙丁'.repeat(32000), 'abcd'.repeat(32000)]) {
        const before = '旧' + body + '结尾9';
        const after = '新词' + body + '结尾23';
        const [left, right] = computeDetailedLineDiff(before, after);
        assert.deepEqual(changed(left.segments), ['旧', '9']);
        assert.deepEqual(changed(right.segments), ['新词', '23']);
        assert.equal(left.segments.find(seg => seg.type === 'same').text, body + '结尾');
        assert.equal(right.segments.find(seg => seg.type === 'same').text, body + '结尾');
    }
});

test('bounded alignment never drops input, even with insertions and repeated delimiters', () => {
    for (const a of ['abc😀', '茶茶茶!M100', 'go go go. go', '一二三四'.repeat(200)]) {
        for (const b of ['茶123', 'a' + a + '😀', '1' + a.repeat(2) + 'abc', '😀'.repeat(130)]) {
            const { leftSegments, rightSegments } = computeInlineTokenDiff(a, b, { maxCells: 1 });
            assert.equal(leftSegments.map(part => part.text).join(''), a);
            assert.equal(rightSegments.map(part => part.text).join(''), b);
        }
    }
});

const pair = (uid, left = '第一行\r\n第二行', right = '右侧内容') => ({
    left: { uid, content: left, title: '甲' },
    right: { uid, content: right, title: '乙' },
});

async function mount(t, options = {}) {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const root = dom.doc.createElement('div');
    dom.doc.body.appendChild(root);
    const { mountEntryCompareDiffView } = await import('../src/panel-stitch-diff.js');
    const view = mountEntryCompareDiffView(root, {
        pairs: [pair('a'), pair('b')], leftName: '左目标', rightName: '右目标',
        defaultFilter: 'all', ...options,
    });
    t.after(() => { view.destroy(); dom.restore(); });
    const find = selector => root.querySelector(selector);
    const field = name => find(`[data-diff-field="${name}"]`);
    function edit(name, value) {
        const input = field(name);
        input.value = value;
        input.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
    }
    return { root, view, find, field, edit };
}

test('warnings survive metadata refresh and reject stale source, side and previous pair', async t => {
    const text = '开头\r\n😀 <wrong> 尾部';
    const { root, field, find, edit, view } = await mount(t, { pairs: [pair('a', '正常', text), pair('b', '正常', text)] });
    const button = find('[data-diff-warn]');
    assert.equal(find('[data-diff-syntax-slot]').parentNode, find('[data-diff-dimensions]').parentNode);
    edit('left:title', '不同的标题');
    assert.equal(button, find('[data-diff-warn]'));
    button.setAttribute('data-diff-warn', 'left');
    button.click();
    assert.equal(find('.is-wbo-syntax-pulse'), null);
    button.setAttribute('data-diff-warn', 'right');
    root.scrollTop = 31;
    button.click();
    const target = field('right:content');
    assert.equal(target.value.slice(target.selectionStart, target.selectionEnd), '<wrong>');
    assert.ok(target.classList.contains('is-wbo-syntax-pulse'));
    assert.equal(root.scrollTop, 31);
    edit('right:content', '<another>');
    button.click();
    assert.equal(find('.is-wbo-syntax-pulse'), null);
    find('[data-diff-undo]').click();
    const previous = find('[data-diff-warn]');
    assert.equal(view.isDirty(), false);
    find('[data-diff-next]').click();
    previous.click();
    assert.equal(find('.is-wbo-syntax-pulse'), null);
    find('[data-diff-mode="line-diff"]').click();
    find('[data-diff-warn]').click();
    assert.equal(find('.is-wbo-syntax-pulse'), field('right:content'));
});

test('reverting content or metadata clears dirty and cancel preserves both sides', async t => {
    const { view, find, edit, field } = await mount(t);
    edit('left:content', '调整');
    assert.match(find('[data-diff-stats="left"]').textContent, /^2 字/);
    edit('left:content', '第一行\n第二行');
    assert.equal(view.isDirty(), false);
    edit('right:title', '新标题');
    assert.equal(view.isDirty(), true);
    edit('right:title', '乙');
    assert.equal(view.isDirty(), false);
    find('[data-diff-field="left:enabled"]').click();
    find('[data-diff-field="left:enabled"]').click();
    assert.equal(view.isDirty(), false);
    edit('left:content', '甲稿');
    edit('right:content', '乙稿');
    find('[data-diff-next]').click();
    find('[data-diff-confirm-cancel]').click();
    assert.equal(field('left:content').value, '甲稿');
    assert.equal(field('right:content').value, '乙稿');
    find('[data-diff-undo]').click();
    assert.equal(view.isDirty(), false);
});

const settle = () => new Promise(resolve => setImmediate(resolve));

test('failed saves are retryable and never resubmit a successful side', async t => {
    const writes = [];
    const { view, find, edit } = await mount(t, {
        onSaveDraftPatch: async (side, uid, patch) => {
            writes.push([side, uid, patch.content]);
            if (writes.length === 2) throw new Error('模拟保存失败');
            return { ok: true };
        },
    });
    edit('left:content', '甲稿');
    edit('right:content', '乙稿');
    find('[data-diff-save]').click();
    await settle();
    assert.equal(view.isDirty(), true);
    assert.equal(find('[data-diff-save]').disabled, false);
    find('[data-diff-save]').click();
    await settle();
    assert.equal(view.isDirty(), false);
    assert.deepEqual(writes, [['left', 'a', '甲稿'], ['right', 'a', '乙稿'], ['right', 'a', '乙稿']]);
});

test('in-flight saves cannot mark a newer revision as saved', async t => {
    let finish;
    const { view, find, edit, field } = await mount(t, {
        onSaveDraftPatch: () => new Promise(resolve => { finish = resolve; }),
    });
    edit('left:content', '先提交');
    find('[data-diff-save]').click();
    edit('left:content', '随后修改');
    finish({ ok: true });
    await settle();
    assert.equal(view.isDirty(), true);
    assert.equal(field('left:content').value, '随后修改');
    edit('left:content', '先提交');
    assert.equal(view.isDirty(), false);
});

test('undo after a partial save only reverts pending edits', async t => {
    const { view, find, edit, field } = await mount(t, {
        onSaveDraftPatch: async side => {
            if (side === 'left') throw new Error('模拟左侧保存失败');
            return { ok: true };
        },
    });
    edit('left:content', '未能提交');
    edit('right:content', '成功提交');
    find('[data-diff-save]').click();
    await settle();
    assert.equal(view.isDirty(), true);
    find('[data-diff-undo]').click();
    assert.equal(field('right:content').value, '成功提交');
    assert.equal(field('left:content').value, '第一行\n第二行');
    assert.equal(view.isDirty(), false);
});

test('read-only syntax jumps restore the single-layer surface without enabling edits', async t => {
    const { find, field, view } = await mount(t, {
        pairs: [pair(0, '第一段\n<unclosed> 末段', '正常')], leftReadOnly: true,
    });
    const target = field('left:content');
    const backdrop = find('[data-diff-backdrop="left"]');
    find('[data-diff-warn]').click();
    assert.equal(target.value.slice(target.selectionStart, target.selectionEnd), '<unclosed>');
    assert.equal(target.disabled, true);
    assert.ok(backdrop.closest('.is-single-layer-hl'));
    assert.ok(backdrop.classList.contains('is-wbo-syntax-pulse'));
    assert.equal(view.isDirty(), false);
});
