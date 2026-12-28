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

    assert.match(ea, /openFullscreenTextEditor\(\{[\s\S]*?onSave:\s*async\s*\(nextVal\)\s*=>/);
    assert.match(pe, /openFullscreenTextEditor\(\{[\s\S]*?onSave:\s*async\s*\(nextVal\)\s*=>[\s\S]*?handleSaveAccordionEntry\(uid\)/);
    assert.match(baseCss, /\.wbo-fse-toolbar\s*\{/);
    assert.match(baseCss, /\.wbo-fse-tool-btn\s*\{/);
});
