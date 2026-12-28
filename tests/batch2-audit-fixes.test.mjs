import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('A.1: 窄窗工具栏允许换行且主面板具备 min(320px, calc(100vw - 16px)) 兜底', () => {
    const accCss = fs.readFileSync(path.join(ROOT, 'styles/70-accordion-editor.css'), 'utf8');
    assert.ok(!/\.wbo-acc-toolbar-right\s*\{[^}]*flex-wrap:\s*nowrap/.test(accCss), '窄窗工具栏不得 flex-wrap: nowrap');
    const baseCss = fs.readFileSync(path.join(ROOT, 'styles/10-base-window.css'), 'utf8');
    assert.ok(baseCss.includes('min-width: min(320px, calc(100vw - 16px));'));
});

test('A.2: 小窗工具箱具备常驻胶囊标识与仅点击打开/关闭才持久化的首次引导', () => {
    const pm = fs.readFileSync(path.join(ROOT, 'src/panel-manager.js'), 'utf8');
    assert.ok(pm.includes('wbo-mgr-tools-pill-label'));
    const pml = fs.readFileSync(path.join(ROOT, 'src/panel-manager-list.js'), 'utf8');
    assert.ok(pml.includes('wbo_compact_tools_hint_dismissed_v1'));
    assert.ok(pml.includes('去重、缝合等功能已收纳至此'));
});

test('A.6 & A.7: 移除冗余收起按钮并接入通用全屏文本编辑器弹窗', () => {
    const ea = fs.readFileSync(path.join(ROOT, 'src/entry-accordion.js'), 'utf8');
    assert.ok(!ea.includes('data-acc-collapse>收起</button>'), 'entry-accordion 不应再保留冗余收起大按钮');
    assert.ok(ea.includes('openFullscreenTextEditor'));

    const pe = fs.readFileSync(path.join(ROOT, 'src/entry-groups/panel-entries.js'), 'utf8');
    assert.ok(!pe.includes('data-weg-acc-action="collapse">收起</button>'), 'panel-entries 不应再保留冗余收起大按钮');
    assert.ok(pe.includes('openFullscreenTextEditor'));
});

test('B.1 & B.2: 清理桌面端 16px 污染并统一收敛至样式表底部唯一 @supports (-webkit-touch-callout: none)', () => {
    const tokCss = fs.readFileSync(path.join(ROOT, 'styles/83-token-inspector.css'), 'utf8');
    assert.ok(!tokCss.includes('font-size: 16px'), '83-token-inspector.css 不应再写死 16px');
    const baseCss = fs.readFileSync(path.join(ROOT, 'styles/10-base-window.css'), 'utf8');
    assert.ok(baseCss.includes('@supports (-webkit-touch-callout: none)'));
    assert.ok(baseCss.includes('min-width: 36px !important;'));
    const pw = fs.readFileSync(path.join(ROOT, 'src/panel-window.js'), 'utf8');
    assert.ok(pw.includes("addEventListener?.('orientationchange', sync"));
});
