import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Round 13 #1: trigger lamp/mode labels use unified 常驻 / 关键词 / 向量 labels and 蓝灯 · 常驻 / 绿灯 · 关键词 / 紫灯 · 向量 titles', () => {
    const acc = read('src/entry-accordion.js');
    assert.ok(!acc.includes("蓝灯（常驻）"), 'entry-accordion uses unified dot title');
    assert.ok(!acc.includes("绿灯（关键词触发）"), 'entry-accordion uses unified green dot title');
    assert.ok(acc.includes("const modeText = constant ? '常驻' : '关键词';"), 'entry-accordion summary uses 常驻/关键词');

    const egEntries = read('src/entry-groups/panel-entries.js');
    assert.ok(!egEntries.includes('蓝灯 · 常驻生效'), 'entry-groups select drops 常驻生效 suffix');
    assert.ok(!egEntries.includes('绿灯 · 关键词触发'), 'entry-groups select drops 关键词触发 suffix');
    assert.ok(!egEntries.includes('紫灯 · 向量触发'), 'entry-groups select drops 向量触发 suffix');
    assert.ok(egEntries.includes("dotTitle = '蓝灯 · 常驻';"));
    assert.ok(egEntries.includes("dotTitle = '绿灯 · 关键词';"));
    assert.ok(egEntries.includes("dotTitle = '紫灯 · 向量';"));

    const tok = read('src/panel-token-inspector.js');
    assert.ok(!tok.includes('蓝灯常驻'), 'token inspector drops 蓝灯常驻 variant');
    assert.ok(!tok.includes('绿灯按需'), 'token inspector drops 绿灯按需 variant');
    assert.ok(tok.includes("const lightTitle = entry.constant ? '蓝灯 · 常驻' : '绿灯 · 关键词';"));
});

test('Round 13 #2: action buttons, form colons, tooltips, and search placeholders are unified across panels', () => {
    const egDialogs = read('src/entry-groups/panel-dialogs.js');
    assert.ok(!egDialogs.includes('创建分组'), 'entry-groups dialog uses 新建分组');
    assert.ok(egDialogs.includes("${isEdit ? '保存' : '新建分组'}"), 'entry-groups dialog uses 保存 / 新建分组');

    const egEntries = read('src/entry-groups/panel-entries.js');
    assert.ok(!egEntries.includes('添加条目'), 'entry-groups empty hint uses 新建条目');

    const egPanel = read('src/entry-groups/panel.js');
    assert.ok(egPanel.includes('placeholder="搜索条目标题、触发词、正文或 UID..."'), 'search placeholder uses ASCII ...');

    const stitch = read('src/panel-stitch.js');
    assert.ok(!stitch.includes("confirmText: '创建分组'"), 'stitch uses 新建分组');
    assert.ok(!stitch.includes('放大编辑正文'), 'stitch zoom button title matches 全屏编辑');
    for (const oldLabel of ['<span>标题：</span>', '<span>触发：</span>', '<span>深度：</span>', '<span>顺序：</span>', '<span>关键词：</span>', '<span>位置：</span>']) {
        assert.ok(!stitch.includes(oldLabel), `stitch drops trailing colon in ${oldLabel}`);
    }
});

test('all three fullscreen actions use the shared icon, accessible name and blank-title fallback', () => {
    const editor = read('src/fullscreen-text-editor.js');
    assert.match(editor, /title = '全屏编辑'/);
    assert.match(editor, /trim\(\) \|\| '全屏编辑'/);
    for (const file of ['src/entry-accordion.js', 'src/entry-groups/panel-entries.js', 'src/panel-stitch.js']) {
        const source = read(file);
        assert.match(source, /title="全屏编辑" aria-label="全屏编辑">\s*\$\{FULLSCREEN_EXPAND_SVG\}\s*<\/button>/, file);
        assert.match(source, /trim\(\) \|\| '全屏编辑'/, file);
        assert.ok(!source.includes('全屏编辑正文'), file);
    }
});
