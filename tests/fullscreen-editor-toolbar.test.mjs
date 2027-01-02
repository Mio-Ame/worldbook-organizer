import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { openFullscreenTextEditor } from '../src/fullscreen-text-editor.js';

function dispatchInput(dom, el, nextValue) {
    el.value = nextValue;
    el.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
}

test('fullscreen editor toolbar: Undo / Redo / Find & Replace / Copy work cleanly', async (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 440, innerHeight: 860 });
    let handle = null;
    t.after(() => { handle?.close(); dom.restore(); });

    let copiedText = '';
    const prevNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
            clipboard: {
                async writeText(txt) { copiedText = txt; },
            },
        },
    });
    t.after(() => {
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    });

    handle = openFullscreenTextEditor({
        title: '世界观',
        value: 'Alpha beta alpha gamma',
        confirmUnsaved: false,
    });

    const { modal } = handle;
    const ta = modal.querySelector('[data-fse-textarea]');
    const undoBtn = modal.querySelector('[data-fse-undo]');
    const redoBtn = modal.querySelector('[data-fse-redo]');
    const findToggleBtn = modal.querySelector('[data-fse-find-toggle]');
    const copyBtn = modal.querySelector('[data-fse-copy]');
    const findBar = modal.querySelector('[data-fse-find-row]');
    const findInput = modal.querySelector('[data-fse-find-input]');
    const findCount = modal.querySelector('[data-fse-find-count]');
    const findNextBtn = modal.querySelector('[data-fse-find-next]');
    const replaceInput = modal.querySelector('[data-fse-replace-input]');
    const replaceAllBtn = modal.querySelector('[data-fse-replace-all]');

    assert.ok(ta && undoBtn && redoBtn && findToggleBtn && copyBtn, 'toolbar buttons must exist');
    assert.equal(undoBtn.disabled, true, 'undo starts disabled');
    assert.equal(redoBtn.disabled, true, 'redo starts disabled');
    assert.equal(findBar.hidden, true, 'find bar starts collapsed');

    // Edit -> Undo -> Redo
    dispatchInput(dom, ta, 'Alpha beta alpha delta');
    assert.equal(undoBtn.disabled, false, 'undo enabled after edit');
    undoBtn.click();
    assert.equal(ta.value, 'Alpha beta alpha gamma');
    assert.equal(undoBtn.disabled, true);
    assert.equal(redoBtn.disabled, false);
    redoBtn.click();
    assert.equal(ta.value, 'Alpha beta alpha delta');
    assert.equal(redoBtn.disabled, true);

    // Open Find & Replace bar, count matches, step, and replace all
    findToggleBtn.click();
    assert.equal(findBar.hidden, false, 'find bar opens on toggle');
    dispatchInput(dom, findInput, 'alpha');
    assert.equal(findCount.textContent, '1/2');
    findNextBtn.click();
    assert.equal(findCount.textContent, '2/2');

    replaceInput.value = 'OMEGA';
    replaceAllBtn.click();
    assert.equal(ta.value, 'OMEGA beta OMEGA delta');
    assert.equal(findCount.textContent, '0/0');

    // Undo restores pre-replace content
    undoBtn.click();
    assert.equal(ta.value, 'Alpha beta alpha delta');

    // Copy button copies current textarea content
    copyBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(copiedText, 'Alpha beta alpha delta');
});

test('fullscreen editor direct Save button saves and closes on success, stays open on failure', async (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 440, innerHeight: 860 });
    let handle = null;
    t.after(() => { handle?.close(); dom.restore(); });

    let allowSave = false;
    const savedValues = [];
    const appliedValues = [];

    handle = openFullscreenTextEditor({
        title: '直接保存测试',
        value: '初始正文',
        applyText: '仅应用',
        confirmUnsaved: false,
        onApply: (v) => { appliedValues.push(v); },
        onSave: async (v) => {
            savedValues.push(v);
            return allowSave;
        },
    });

    const { modal, overlay } = handle;
    const ta = modal.querySelector('[data-fse-textarea]');
    const applyBtn = modal.querySelector('[data-fse-apply]');
    const saveBtn = modal.querySelector('[data-fse-save]');

    assert.ok(saveBtn, 'direct save button must render when onSave is provided');
    assert.equal(modal.querySelector('[data-wbo-editor-footer] [data-editor-save]'), saveBtn);
    assert.equal(modal.querySelector('[data-editor-back]'), modal.querySelector('[data-fse-cancel]'));
    assert.equal(saveBtn.textContent, '保存');
    assert.equal(applyBtn.textContent, '仅应用');
    assert.equal(saveBtn.classList.contains('wbo-btn-primary'), true);
    assert.equal(applyBtn.classList.contains('wbo-btn-primary'), false);

    // Failed save keeps modal open & re-enables save button
    dispatchInput(dom, ta, '修改后的正文');
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(savedValues, ['修改后的正文']);
    assert.equal(overlay.isConnected, true, 'failed save must keep fullscreen editor open');
    assert.equal(saveBtn.disabled, false, 'save button must re-enable after failed save');
    assert.equal(saveBtn.textContent, '保存');

    // Successful save closes modal cleanly
    allowSave = true;
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(savedValues, ['修改后的正文', '修改后的正文']);
    assert.equal(overlay.isConnected, false, 'successful save must close fullscreen editor');
    assert.deepEqual(appliedValues, [], 'direct save must not require separate apply click');
});

test('fullscreen editor omits extra save button when onSave is not provided (stitch compatibility)', (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    let handle = null;
    t.after(() => { handle?.close(); dom.restore(); });

    handle = openFullscreenTextEditor({
        title: '拼装器全屏',
        value: 'content',
        applyText: '保存',
        showCancel: false,
        confirmUnsaved: false,
    });

    assert.equal(handle.modal.querySelector('[data-fse-save]'), null);
    assert.equal(handle.modal.querySelector('[data-fse-apply]')?.classList.contains('wbo-btn-primary'), true);
    assert.equal(handle.modal.querySelector('[data-fse-cancel]'), null);
});

test('entry-accordion and panel-entries wire direct onSave into openFullscreenTextEditor', () => {
    const ea = fs.readFileSync('src/entry-accordion.js', 'utf8');
    const pe = fs.readFileSync('src/entry-groups/panel-entries.js', 'utf8');
    const baseCss = fs.readFileSync('styles/10-base-window.css', 'utf8');

    assert.match(ea, /openFullscreenTextEditor\(\{[\s\S]*?entryMeta:\s*\{[\s\S]*?onSave:\s*async\s*\(nextVal,\s*\{\s*meta\s*\}\s*=\s*\{\}\)\s*=>/);
    assert.match(pe, /openFullscreenTextEditor\(\{[\s\S]*?entryMeta:\s*\{[\s\S]*?onSave:\s*async\s*\(nextVal,\s*\{\s*meta\s*\}\s*=\s*\{\}\)\s*=>[\s\S]*?handleSaveAccordionEntry\(uid\)/);
    assert.match(baseCss, /\.wbo-fse-toolbar\s*\{/);
    assert.match(baseCss, /\.wbo-fse-tool-btn\s*\{/);
});

test('fullscreen editor collapsible entryMeta panel starts collapsed and passes edited fields to onSave', async (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 440, innerHeight: 860 });
    let handle = null;
    t.after(() => { handle?.close(); dom.restore(); });

    let received = null;
    handle = openFullscreenTextEditor({
        title: '世界观',
        value: '正文内容',
        confirmUnsaved: false,
        entryMeta: {
            comment: '世界观',
            enabled: true,
            mode: 'blue',
            modeOptions: [
                { value: 'blue', label: '蓝灯 · 常驻' },
                { value: 'green', label: '绿灯 · 关键词' },
            ],
            position: '4',
            positionOptions: [
                { value: '0', label: '角色定义前' },
                { value: '4', label: '指定深度 (@D)' },
            ],
            depth: '4',
            order: '100',
            key: '卡格拉尔',
        },
        onSave: async (nextVal, { meta } = {}) => {
            received = { nextVal, meta };
            return true;
        },
    });

    const { modal } = handle;
    const toggle = modal.querySelector('[data-fse-meta-toggle]');
    const panel = modal.querySelector('[data-fse-meta-panel]');
    const statsInToolbar = modal.querySelector('[data-fse-toolbar] [data-fse-stats]');
    assert.ok(toggle && panel && statsInToolbar, 'collapsible meta bar and toolbar stats must render');
    assert.equal(panel.hidden, true, 'entryMeta panel must start collapsed');

    toggle.click();
    assert.equal(panel.hidden, false, 'entryMeta panel opens on toggle click');

    const commentEl = modal.querySelector('[data-fse-meta-field="comment"]');
    const depthEl = modal.querySelector('[data-fse-meta-field="depth"]');
    const enabledBtn = modal.querySelector('[data-fse-meta-field="enabled"]');
    dispatchInput(dom, commentEl, '世界观 v2');
    dispatchInput(dom, depthEl, '2');
    enabledBtn.click();

    assert.equal(modal.querySelector('[data-fse-meta-title]').textContent, '世界观 v2');
    modal.querySelector('[data-fse-save]').click();
    await new Promise((r) => setTimeout(r, 0));

    assert.deepEqual(received, {
        nextVal: '正文内容',
        meta: {
            comment: '世界观 v2',
            enabled: false,
            mode: 'blue',
            position: '4',
            depth: '2',
            order: '100',
            key: '卡格拉尔',
        },
    });
});

test('fullscreen editor prevents textarea bleed behind footer and paper ambient palette uses warm low-glare parchment', async () => {
    const baseCss = fs.readFileSync('styles/10-base-window.css', 'utf8');
    assert.match(baseCss, /\.wbo-fse-body\s*\{[^}]*overflow:\s*hidden;/);
    assert.match(baseCss, /\.wbo-fse-textarea\s*\{[^}]*min-height:\s*0;/);
    assert.match(baseCss, /\.wbo-fse-footer\s*\{[^}]*z-index:\s*2;[^}]*background:/);

    const { getLiquidPaletteSeed, deriveAmbientLiquidPalette } = await import('../src/liquid-palettes.js');
    const paperSeed = getLiquidPaletteSeed('paper');
    assert.equal(paperSeed.warmPaper, true);
    const paperLight = deriveAmbientLiquidPalette(paperSeed.seed, 'light', paperSeed);
    assert.equal(paperLight.shell, '#f2f2ef');
    assert.equal(paperLight.tile, '#f8f8f6');
    assert.equal(paperLight.ctaFg, '#fafaf8');
});

test('shared footer keeps edits entered during save and confirms a metadata-only change', async t => {
    const dom = installMockNativeFilterDom();
    let finish;
    const handle = openFullscreenTextEditor({
        value: 'before',
        entryMeta: { comment: 'title' },
        onSave: () => new Promise(resolve => { finish = resolve; }),
    });
    t.after(() => { handle.close(); dom.restore(); });
    const { modal, overlay } = handle;
    const body = modal.querySelector('[data-fse-textarea]');
    const back = modal.querySelector('[data-editor-back]');
    dispatchInput(dom, body, 'submitted');
    assert.equal(modal.querySelector('[data-fse-stats]').textContent, '9 字 · … tokens');
    modal.querySelector('[data-editor-save]').click();
    dispatchInput(dom, body, 'new');
    finish(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(overlay.isConnected);
    assert.equal(body.value, 'new');
    dispatchInput(dom, body, 'submitted');
    const title = modal.querySelector('[data-fse-meta-field="comment"]');
    dispatchInput(dom, title, 'changed');
    back.click();
    dom.doc.querySelector('[data-wbo-confirm-cancel]').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(overlay.isConnected);
    dispatchInput(dom, title, 'title');
    back.click();
    assert.equal(overlay.isConnected, false);
});

test('draft-only application stays retryable after rejection and closes without a disk save', async t => {
    const dom = installMockNativeFilterDom();
    const values = [];
    const handle = openFullscreenTextEditor({
        onApply: async text => {
            values.push(text);
            if (values.length === 1) throw Error('failed');
        },
    });
    t.after(() => { handle.close(); dom.restore(); });
    const { modal, overlay } = handle;
    const apply = modal.querySelector('[data-editor-save]');
    assert.equal(apply, modal.querySelector('[data-fse-apply]'));
    assert.equal(modal.querySelector('[data-fse-save]'), null);
    dispatchInput(dom, modal.querySelector('[data-fse-textarea]'), 'draft');
    apply.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(apply.disabled, false);
    assert.ok(overlay.isConnected);
    apply.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(overlay.isConnected, false);
    assert.deepEqual(values, ['draft', 'draft']);
});

test('R23-35 split editor keeps the primary field and viewport binding through comparison and keyboard changes', async t => {
    const { openStitchSplit } = await import('../src/stitch-fullscreen-split.js');
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const disposers = new Set();
    let editor;
    t.after(() => { editor?.close(); dom.restore(); });
    const longTitle = '对侧条目'.repeat(60);
    const state = {
        draftEdits: new Map(),
        leftTarget: 'A', leftKind: 'worldbook', leftSelected: new Set(),
        leftRawEntries: [{ uid: 0, title: '正文', content: 'before' }],
        rightTarget: 'B', rightKind: 'worldbook', rightSelected: new Set(),
        rightRawEntries: [{ uid: 1, title: longTitle, content: 'peer' }],
    };
    const applied = [];
    await openStitchSplit({
        state, side: 'left', uid: 0, disposers, isVirtualSide: () => false,
        keyFor: (...parts) => JSON.stringify(parts), publish() {}, warn: assert.fail,
        createEditor: options => (editor = openFullscreenTextEditor(options)),
        apply(buffer) { applied.push(...[...buffer.touched.values()].map(item => buffer.value(item))); return true; },
    });
    const { modal, overlay } = editor;
    const viewport = () => ['height', 'top'].map(k => overlay.style.getPropertyValue('--wbo-prompt-viewport-' + k));
    const primary = modal.querySelector('[data-fse-textarea]');
    const select = modal.querySelector('[data-split-peer-select]');
    const back = modal.querySelector('[data-editor-back]');
    const apply = modal.querySelector('[data-editor-save]');
    assert.ok(modal.classList.contains('wbo-split-editor'));
    assert.equal(modal.querySelectorAll('.wbo-split-panes .wbo-fse-body').length, 2);
    assert.equal(modal.querySelector('.wbo-split-title').textContent, 'A · 正文');
    assert.equal(back.textContent, '返回');
    assert.ok(back.classList.contains('wbo-btn-secondary'));
    assert.equal(apply.textContent, '应用到草稿');
    assert.ok(apply.classList.contains('wbo-btn-primary'));
    assert.equal(modal.querySelector('[data-fse-save]'), null);
    assert.deepEqual(viewport(), ['844px', '0px']);
    assert.equal(select.closest('[data-split-side]').dataset.splitSide, 'left');
    select.value = '1';
    select.dispatchEvent(new dom.MockEvent('change'));
    assert.equal(select.title, longTitle);
    assert.equal(select.closest('[data-split-side]').dataset.splitSide, 'right');
    dispatchInput(dom, primary, 'draft');
    dom.vv.height = 420;
    dom.vv.dispatchEvent(new dom.MockEvent('resize'));
    dom.vv.offsetTop = 56;
    dom.vv.dispatchEvent(new dom.MockEvent('scroll'));
    assert.deepEqual(viewport(), ['420px', '56px']);
    assert.notEqual(modal.style.maxHeight, '396px');
    select.value = '';
    select.dispatchEvent(new dom.MockEvent('change'));
    assert.equal(select.closest('[data-split-side]').dataset.splitSide, 'left');
    assert.equal(modal.querySelector('[data-fse-textarea]'), primary);
    assert.equal(primary.value, 'draft');
    Object.assign(dom.vv, { height: 844, offsetTop: 0 });
    dom.vv.dispatchEvent(new dom.MockEvent('resize'));
    assert.deepEqual(viewport(), ['844px', '0px']);
    apply.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(applied, ['draft']);
    assert.equal(disposers.size, 0);
    assert.equal(overlay.isConnected, false);
    for (const listeners of dom.vvListeners.values()) assert.equal(listeners.size, 0);
});
