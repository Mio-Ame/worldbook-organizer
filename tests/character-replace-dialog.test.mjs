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
        assert.equal(nativeDialog.children[0], openedOverlay);
        assert.equal(document.body.children.includes(openedOverlay), false);

        controller.dispose();

        assert.equal(await pending, false);
        assert.equal(openedOverlay.isConnected, false);
        assert.equal(closeCalls, 1);
        assert.equal(openedOptions.mountRoot, nativeDialog);

        const panelSource = readFileSync(new URL('../src/panel-character-replace.js', import.meta.url), 'utf8');
        assert.match(panelSource, /onCleanup:\s*\(\)\s*=>\s*\{[\s\S]*?const activeConfirmOverlay = pluginConfirm\.activeOverlay;[\s\S]*?closeSubModal\(\{ overlay: activeConfirmOverlay \}\);[\s\S]*?pluginConfirm\.dispose\(\);/);
    } finally {
        dom.restore();
    }
});
