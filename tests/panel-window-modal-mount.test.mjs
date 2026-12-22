import assert from 'node:assert/strict';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';

test('modal mount resolution prefers explicit roots, inherits a custom parent, then uses the last visible open dialog', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const previousGetComputedStyle = globalThis.getComputedStyle;
    try {
        const panelWindow = await import('../src/panel-window.js');
        panelWindow.closeSubModal({ all: true, force: true });

        const explicitRoot = dom.doc.createElement('div');
        dom.doc.body.append(explicitRoot);
        assert.equal(panelWindow.resolveModalMountRoot(explicitRoot), explicitRoot);

        const customDock = dom.doc.createElement('section');
        dom.doc.body.append(customDock);
        const parent = panelWindow.createSubModal('父面板', '', { stack: true, mountRoot: customDock });
        assert.equal(panelWindow.resolveModalMountRoot(), customDock);
        const inheritedChild = panelWindow.createSubModal('继承挂载点', '', { stack: false });
        assert.equal(parent.overlay.isConnected, false);
        assert.equal(inheritedChild.overlay.parentElement, customDock);
        panelWindow.closeSubModal({ overlay: inheritedChild.overlay });

        globalThis.getComputedStyle = (element) => ({ display: element.style.display || 'block' });
        const firstDialog = dom.doc.createElement('dialog');
        firstDialog.setAttribute('open', '');
        firstDialog.open = true;
        dom.doc.body.append(firstDialog);
        const hiddenDialog = dom.doc.createElement('dialog');
        hiddenDialog.setAttribute('open', '');
        hiddenDialog.open = true;
        hiddenDialog.style.display = 'none';
        dom.doc.body.append(hiddenDialog);
        const zeroSizedDialog = dom.doc.createElement('dialog');
        zeroSizedDialog.setAttribute('open', '');
        zeroSizedDialog.open = true;
        zeroSizedDialog._rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
        dom.doc.body.append(zeroSizedDialog);

        assert.equal(panelWindow.resolveModalMountRoot(), firstDialog);
        const topDialog = dom.doc.createElement('dialog');
        topDialog.setAttribute('open', '');
        topDialog.open = true;
        dom.doc.body.append(topDialog);
        assert.equal(panelWindow.resolveModalMountRoot(), topDialog);

        const confirm = panelWindow.openConfirmDialog({ title: '宿主关闭测试', message: '确认？' });
        const confirmOverlay = topDialog.querySelector('.wbo-submodal-overlay');
        assert.ok(confirmOverlay);
        assert.equal(confirmOverlay.parentElement, topDialog);
        topDialog.dispatchEvent(new dom.MockEvent('close'));
        assert.equal(await confirm, false);
        assert.equal(confirmOverlay.isConnected, false);

        const inline = panelWindow.openInlineTextPrompt({ title: '输入测试', mountRoot: topDialog });
        const inlineOverlay = topDialog.querySelector('#wbo-inline-prompt');
        assert.ok(inlineOverlay || topDialog.querySelector('.wbo-prompt-overlay'));
        topDialog.dispatchEvent(new dom.MockEvent('close'));
        assert.equal(await inline, null);
    } finally {
        globalThis.getComputedStyle = previousGetComputedStyle;
        dom.restore();
    }
});
