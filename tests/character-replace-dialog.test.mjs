import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { createReplacementConfirmController } from '../src/character-replace-dialog.js';

test('replacement confirmation mounts inside the native dialog and parent cleanup closes it with false', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const nativeDialog = document.createElement('dialog');
        nativeDialog.open = true;
        document.body.append(nativeDialog);

        let openedOptions = null;
        let openedOverlay = null;
        let closeCalls = 0;
        const createSubModal = (_title, bodyHtml, options) => {
            openedOptions = options;
            openedOverlay = document.createElement('div');
            openedOverlay.className = 'wbo-submodal-overlay';
            const modal = document.createElement('div');
            modal.innerHTML = bodyHtml;
            openedOverlay.append(modal);
            options.mountRoot.append(openedOverlay);
            return { overlay: openedOverlay, modal };
        };
        const closeSubModal = ({ overlay }) => {
            closeCalls++;
            openedOptions?.onCleanup?.();
            overlay.remove();
        };
        const controller = createReplacementConfirmController({
            nativeDialog,
            createSubModal,
            closeSubModal,
            escapeHtml: (value) => String(value),
        });

        const pending = controller.open('确认替换角色？');

        assert.equal(openedOptions.mountRoot, nativeDialog);
        assert.equal(openedOptions.windowClass, 'wbo-replace-confirm-modal');
        assert.equal(nativeDialog.children[0], openedOverlay);
        assert.equal(document.body.children.includes(openedOverlay), false);

        controller.dispose();

        assert.equal(await pending, false);
        assert.equal(openedOverlay.isConnected, false);
        assert.equal(closeCalls, 1);
        assert.equal(openedOptions.mountRoot, nativeDialog);

        const panelSource = readFileSync(new URL('../src/panel-character-replace.js', import.meta.url), 'utf8');
        assert.match(panelSource, /onCleanup:\s*\(\)\s*=>\s*\{[\s\S]*?const activeConfirmOverlay = pluginConfirm\.activeOverlay;[\s\S]*?closeSubModal\(\{ overlay: activeConfirmOverlay, force: true \}\);[\s\S]*?pluginConfirm\.dispose\(\);/);
    } finally {
        dom.restore();
    }
});

test('replacement confirmation closes prior open confirmation with force:true and settles it to false', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const nativeDialog = document.createElement('dialog');
        nativeDialog.open = true;
        document.body.append(nativeDialog);

        const closeCalls = [];
        const created = [];
        const createSubModal = (_title, bodyHtml, options) => {
            const overlay = document.createElement('div');
            overlay.className = 'wbo-submodal-overlay';
            const modal = document.createElement('div');
            modal.innerHTML = bodyHtml;
            overlay.append(modal);
            options.mountRoot.append(overlay);
            const record = { overlay, modal, options };
            created.push(record);
            return record;
        };
        const closeSubModal = (opts) => {
            closeCalls.push(opts);
            const record = created.find(item => item.overlay === opts.overlay);
            record?.options?.onCleanup?.();
            opts.overlay.remove();
        };
        const controller = createReplacementConfirmController({
            nativeDialog,
            createSubModal,
            closeSubModal,
            escapeHtml: (value) => String(value),
        });

        const first = controller.open('第一个确认？');
        const second = controller.open('第二个确认？');

        assert.equal(await first, false);
        assert.equal(created[0].overlay.isConnected, false);
        assert.equal(created[1].overlay.isConnected, true);
        assert.deepEqual(closeCalls[0], { overlay: created[0].overlay, force: true });

        created[1].modal.querySelector('[data-replace-cf-ok]').click();
        assert.equal(await second, true);
        assert.deepEqual(closeCalls[1], { overlay: created[1].overlay, force: true });
        assert.equal(created[1].overlay.isConnected, false);
    } finally {
        dom.restore();
    }
});

test('replacement confirmation uses parentOverlay and fails cleanly when createSubModal throws', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const nativeDialog = document.createElement('dialog');
        nativeDialog.open = true;
        const parentOverlay = document.createElement('div');
        nativeDialog.append(parentOverlay);
        document.body.append(nativeDialog);

        let capturedParent = null;
        const okController = createReplacementConfirmController({
            nativeDialog,
            createSubModal: (_title, bodyHtml, options) => {
                capturedParent = options.parentOverlay;
                const overlay = document.createElement('div');
                const modal = document.createElement('div');
                modal.innerHTML = bodyHtml;
                overlay.append(modal);
                options.mountRoot.append(overlay);
                return { overlay, modal };
            },
            closeSubModal: ({ overlay }) => overlay.remove(),
            escapeHtml: (value) => String(value),
        });
        okController.setParentOverlay(parentOverlay);
        const pending = okController.open('测试父层');
        assert.equal(capturedParent, parentOverlay);
        okController.dispose();
        assert.equal(await pending, false);

        const throwingController = createReplacementConfirmController({
            nativeDialog,
            createSubModal: () => { throw new Error('boom'); },
            closeSubModal: () => {},
            escapeHtml: (value) => String(value),
        });
        assert.equal(await throwingController.open('异常测试'), false);
    } finally {
        dom.restore();
    }
});
