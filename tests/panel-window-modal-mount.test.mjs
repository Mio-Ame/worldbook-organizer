import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

test('raising a submodal updates stack order and the top z-index together', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const panelWindow = await import('../src/panel-window.js');
        panelWindow.closeSubModal({ all: true, force: true });
        const rootA = dom.doc.createElement('section');
        const rootB = dom.doc.createElement('section');
        dom.doc.body.append(rootA, rootB);
        const first = panelWindow.createSubModal('第一窗', '', { stack: true, mountRoot: rootA });
        const second = panelWindow.createSubModal('第二窗', '', { stack: true, mountRoot: rootB });

        panelWindow.bringOverlayToFront(first.overlay);

        assert.ok(Number(first.overlay.style.getPropertyValue('z-index')) > Number(second.overlay.style.getPropertyValue('z-index')));
        panelWindow.closeSubModal();
        assert.equal(first.overlay.isConnected, false);
        assert.equal(second.overlay.isConnected, true);
        panelWindow.closeSubModal({ all: true, force: true });
    } finally {
        dom.restore();
    }
});

test('closing a parent cascades to children, while close-all retains protected child ancestors', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const panelWindow = await import('../src/panel-window.js');
        panelWindow.closeSubModal({ all: true, force: true });
        const root = dom.doc.createElement('section');
        dom.doc.body.append(root);
        let parentCleanup = 0;
        let childCleanup = 0;
        const parent = panelWindow.createSubModal('父窗', '', {
            stack: true,
            mountRoot: root,
            onCleanup: () => { parentCleanup += 1; },
        });
        const child = panelWindow.createSubModal('子窗', '', {
            stack: true,
            mountRoot: root,
            onCleanup: () => { childCleanup += 1; },
        });

        panelWindow.closeSubModal({ overlay: parent.overlay });
        assert.equal(child.overlay.isConnected, false);
        assert.equal(parent.overlay.isConnected, false);
        assert.equal(childCleanup, 1);
        assert.equal(parentCleanup, 1);

        const protectedParent = panelWindow.createSubModal('受保护父窗', '', { stack: true, mountRoot: root });
        const protectedChild = panelWindow.createSubModal('受保护子窗', '', {
            stack: true,
            mountRoot: root,
            closeProtection: { isProtected: () => true, requestClose() {} },
        });
        panelWindow.closeSubModal({ all: true });
        assert.equal(protectedParent.overlay.isConnected, true);
        assert.equal(protectedChild.overlay.isConnected, true);
        panelWindow.closeSubModal({ all: true, force: true });
        assert.equal(protectedParent.overlay.isConnected, false);
        assert.equal(protectedChild.overlay.isConnected, false);
    } finally {
        dom.restore();
    }
});

test('closing an unrelated overlay does not settle another overlay owner inline prompt', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const panelWindow = await import('../src/panel-window.js');
        panelWindow.closeSubModal({ all: true, force: true });
        const ownerRoot = dom.doc.createElement('section');
        const otherRoot = dom.doc.createElement('section');
        dom.doc.body.append(ownerRoot, otherRoot);
        const owner = panelWindow.createSubModal('拥有者', '', { stack: true, mountRoot: ownerRoot });
        const prompt = panelWindow.openInlineTextPrompt({ title: '仍应可见', mountRoot: ownerRoot });
        const other = panelWindow.createSubModal('无关窗', '', { stack: true, mountRoot: otherRoot });

        panelWindow.closeSubModal({ overlay: other.overlay });
        assert.ok(ownerRoot.querySelector('.wbo-prompt-overlay'));
        panelWindow.closeSubModal({ overlay: owner.overlay });
        assert.equal(await prompt, null);
        assert.equal(owner.overlay.isConnected, false);
    } finally {
        dom.restore();
    }
});

test('sweeping a detached stacked overlay runs its cleanup before later dialogs open', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const panelWindow = await import('../src/panel-window.js');
        panelWindow.closeSubModal({ all: true, force: true });
        const root = dom.doc.createElement('section');
        dom.doc.body.append(root);
        let cleanupCount = 0;
        const stale = panelWindow.createSubModal('稍后脱离', '', {
            stack: true,
            mountRoot: root,
            onCleanup: () => { cleanupCount += 1; },
        });
        stale.overlay.remove();

        const next = panelWindow.createSubModal('下一窗', '', { stack: true, mountRoot: root });

        assert.equal(cleanupCount, 1);
        assert.equal(stale.overlay.isConnected, false);
        assert.equal(next.overlay.isConnected, true);
        panelWindow.closeSubModal({ all: true, force: true });
    } finally {
        dom.restore();
    }
});

test('closeSubModal respects closeProtection unless force: true is passed', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    try {
        const panelWindow = await import('../src/panel-window.js');
        panelWindow.closeSubModal({ all: true, force: true });
        const root = dom.doc.createElement('section');
        dom.doc.body.append(root);
        let requestCloseCount = 0;
        const win = panelWindow.createSubModal('受保护窗口', '', {
            stack: true,
            mountRoot: root,
            closeProtection: {
                isProtected: () => true,
                requestClose: () => { requestCloseCount += 1; },
            },
        });

        panelWindow.closeSubModal({ overlay: win.overlay });
        assert.equal(win.overlay.isConnected, true);
        assert.equal(requestCloseCount, 1);

        panelWindow.closeSubModal({ overlay: win.overlay, force: true });
        assert.equal(win.overlay.isConnected, false);
        assert.equal(requestCloseCount, 1);
    } finally {
        dom.restore();
    }
});

test('markSubModalHostDialog pins transform-positioned dialog coordinates and clearSubModalHostMarker restores them', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const previousGetComputedStyle = globalThis.getComputedStyle;
    try {
        const panelWindow = await import('../src/panel-window.js');
        const dialog = dom.doc.createElement('dialog');
        dialog.setAttribute('open', '');
        dialog.open = true;
        dialog.style.setProperty('top', '100%');
        dialog.style.setProperty('left', '50%');
        dialog.style.setProperty('margin', 'auto');
        dialog._rect = { left: 25, top: 320, right: 365, bottom: 520, width: 340, height: 200 };
        dom.doc.body.append(dialog);
        globalThis.getComputedStyle = () => ({
            display: 'block',
            transform: 'matrix(1, 0, 0, 1, -170, -200)',
            translate: 'none',
            scale: 'none',
            rotate: 'none',
        });

        panelWindow.markSubModalHostDialog(dialog);
        assert.equal(dialog.classList.contains('wbo-submodal-host'), true);
        assert.equal(dialog.style.getPropertyValue('left'), '25px');
        assert.equal(dialog.style.getPropertyValue('top'), '320px');
        assert.equal(dialog.style.getPropertyValue('right'), 'auto');
        assert.equal(dialog.style.getPropertyValue('bottom'), 'auto');
        assert.equal(dialog.style.getPropertyValue('margin'), '0');
        assert.equal(dialog.style.getPropertyPriority('top'), 'important');

        panelWindow.clearSubModalHostMarker(dialog);
        assert.equal(dialog.classList.contains('wbo-submodal-host'), false);
        assert.equal(dialog.style.getPropertyValue('top'), '100%');
        assert.equal(dialog.style.getPropertyValue('left'), '50%');
        assert.equal(dialog.style.getPropertyValue('margin'), 'auto');
        assert.equal(dialog.style.getPropertyValue('right'), '');
        assert.equal(dialog.style.getPropertyValue('bottom'), '');
    } finally {
        globalThis.getComputedStyle = previousGetComputedStyle;
        dom.restore();
    }
});

test('source never passes closeSubModal directly as a click handler or calls it without options', () => {
    const srcRoot = fileURLToPath(new URL('../src/', import.meta.url));
    const collectJs = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return collectJs(path);
        return entry.isFile() && entry.name.endsWith('.js') ? [path] : [];
    });
    for (const path of collectJs(srcRoot)) {
        if (path.endsWith(`${join('src', 'panel-window.js')}`)) continue;
        const source = readFileSync(path, 'utf8');
        assert.doesNotMatch(source, /addEventListener\(\s*(['"])click\1\s*,\s*closeSubModal\s*\)/, path);
        assert.doesNotMatch(source, /\bcloseSubModal\s*\(\s*\)/, path);
    }
});

test('protected modals pass force:true when closing after confirmation or completion', () => {
    const organizeSrc = readFileSync(new URL('../src/panel-organize.js', import.meta.url), 'utf8');
    assert.match(organizeSrc, /if \(failedItems\.length === 0\) \{\s*closeSubModal\(\{ overlay, force: true \}\);/);
    assert.match(organizeSrc, /closeSubModal\(\{ overlay, force: true \}\);\s*await _callbacks\.onMutation\(\{ save: true \}\);/);

    const replaceSrc = readFileSync(new URL('../src/panel-character-replace.js', import.meta.url), 'utf8');
    assert.match(replaceSrc, /if \(await mayDiscardDraft\(\)\) closeSubModal\(\{ overlay, force: true \}\);/);
    assert.match(replaceSrc, /finished = true;\s*closeSubModal\(\{ overlay, force: true \}\);/);

    const stitchSrc = readFileSync(new URL('../src/panel-stitch.js', import.meta.url), 'utf8');
    assert.match(stitchSrc, /discardAllDirtyDrafts\(\);[\s\S]*?closeSubModal\(\{ overlay, force: true \}\);/);

    const dialogsSrc = readFileSync(new URL('../src/panel-manager-dialogs.js', import.meta.url), 'utf8');
    assert.match(dialogsSrc, /if \(overlay\.isConnected\) closeSubModal\(\{ overlay, force: true \}\);/);
});

test('diffview modal desktop CSS excludes .is-resized and west/north resize keeps right/bottom anchor math', () => {
    const stitchCss = readFileSync(new URL('../styles/90-stitch-dedup.css', import.meta.url), 'utf8');
    assert.match(
        stitchCss,
        /\.wbo-modal\.wbo-diffview-modal:not\(\.wbo-dedup-modal,\s*\[data-wbo-desktop-window\],\s*\.is-resized\)\s*\{[^}]*width:\s*min\(1040px,\s*92vw\) !important;[^}]*height:\s*82vh !important;/s,
    );
    const panelWindowSrc = readFileSync(new URL('../src/panel-window.js', import.meta.url), 'utf8');
    assert.match(panelWindowSrc, /modal\.classList\.add\('is-resized'\);\s*modal\.style\.width = `\$\{nextW\}px`;\s*modal\.style\.height = `\$\{nextH\}px`;/);
    assert.match(panelWindowSrc, /nextLeft = startRect\.right - nextW;/);
    assert.match(panelWindowSrc, /nextTop = startRect\.bottom - nextH;/);
});
