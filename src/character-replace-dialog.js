import { createSharedThemeObserver } from './core/theme-observer.js';
const openDialogSelector = 'dialog';
const replaceUrl = /^(?:replace with url|替换为\s*url|从\s*url\s*替换)$/i;
const replaceFile = /^(?:replace with file|替换为\s*文件|从\s*文件\s*替换)$/i;

function findReplaceControls(dialog) {
    const controls = dialog.querySelector('.popup-controls');
    if (!controls) return null;
    const buttons = [...controls.children].filter(element => element.matches('button, .menu_button'));
    const findByCaption = pattern => buttons.find(button =>
        pattern.test(button.dataset.i18n?.trim()) || pattern.test(button.textContent.trim()));
    const nativeFileButton = findByCaption(replaceFile);
    const nativeUrlButton = findByCaption(replaceUrl);
    const nativeCancelButton = buttons.find(button => button.classList.contains('popup-button-cancel')
        || /^(?:no|否|取消|cancel)$/i.test(button.textContent.trim()));
    return nativeFileButton && nativeUrlButton
        ? { controls, nativeFileButton, nativeUrlButton, nativeCancelButton } : null;
}

/**
 * Keep replacement confirmations inside the native character dialog's top layer and make sure
 * closing the comparison parent also settles and removes any confirmation it owns.
 */
export function createReplacementConfirmController({
    nativeDialog,
    createSubModal,
    closeSubModal,
    escapeHtml = String,
    parentOverlay = null,
}) {
    let disposed = false;
    let pendingCancel = null;
    let activeOverlay = null;
    let currentParentOverlay = parentOverlay;

    const open = (message, { confirmText = '确定', danger = false, choices = null } = {}) => new Promise((resolve) => {
        if (disposed) {
            resolve(false);
            return;
        }
        if (pendingCancel) pendingCancel(true);

        let settled = false;
        let overlay = null;
        const finish = (accepted, shouldClose = false, selectedChoice = null) => {
            if (settled) return;
            settled = true;
            if (pendingCancel === cancel) pendingCancel = null;
            if (activeOverlay === overlay) activeOverlay = null;
            if (shouldClose && overlay?.isConnected) closeSubModal({ overlay, force: true });
            resolve(accepted && choices ? selectedChoice : accepted);
        };
        const cancel = (shouldClose = false) => finish(false, shouldClose);
        pendingCancel = cancel;

        const choiceMarkup = Array.isArray(choices) && choices.length
            ? `<div class="wbo-replace-confirm-choices" role="radiogroup" aria-label="世界书保存方式"><div class="wbo-fieldset-heading">世界书保存方式</div>${choices.map((choice) => `<label><input type="radio" name="wbo-replace-book-mode" value="${escapeHtml(choice.value)}"${choice.checked ? ' checked' : ''}><span>${escapeHtml(choice.label)}</span></label>`).join('')}</div>`
            : '';
        let opened = null;
        try {
            opened = createSubModal('请确认', `
                <div class="wbo-step-scroll wbo-replace-scroll-slim">
                    <p class="wbo-replace-message">${escapeHtml(message)}</p>
                    ${choiceMarkup}
            </div>
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" data-replace-cf-cancel>取消</button>
                <button type="button" class="wbo-btn ${danger ? 'wbo-btn-danger' : 'wbo-btn-primary'}" data-replace-cf-ok>${escapeHtml(confirmText)}</button>
            </div>
        `, {
                stack: true,
                prompt: true,
                small: true,
                autoHeight: true,
                windowClass: 'wbo-replace-confirm-modal',
                mountRoot: nativeDialog?.isConnected ? nativeDialog : document.body,
                parentOverlay: currentParentOverlay?.isConnected ? currentParentOverlay : null,
                onCleanup: () => cancel(false),
            });
        } catch {
            finish(false, true);
            return;
        }
        overlay = opened?.overlay || null;
        activeOverlay = overlay;
        const modal = opened?.modal;
        modal?.querySelector('[data-replace-cf-cancel]')?.addEventListener('click', () => finish(false, true));
        modal?.querySelector('[data-replace-cf-ok]')?.addEventListener('click', () => {
            const selectedChoice = modal.querySelector('[name="wbo-replace-book-mode"]:checked')?.value || null;
            finish(true, true, selectedChoice);
        });
        if (!modal || !overlay) finish(false, true);
    });

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        pendingCancel?.(true);
    };

    const setParentOverlay = (nextParent) => {
        currentParentOverlay = nextParent || null;
    };

    return { open, dispose, setParentOverlay, get activeOverlay() { return activeOverlay; } };
}

function resetReplaceMenu() {
    const menu = document.getElementById('char-management-dropdown');
    const placeholder = menu?.options?.[0];
    if (placeholder?.value !== 'default' || menu.selectedOptions[0]?.id !== 'replace_update') return;
    // WHY: Wait until the host has read the menu and opened its dialog before allowing the same choice again.
    menu.selectedIndex = 0;
    if (menu.selectedIndex === 0 || !placeholder.disabled) return;
    placeholder.disabled = false;
    menu.selectedIndex = 0;
    placeholder.disabled = true;
}

export function watchCharacterReplaceDialogs(signal, mount) {
    const mounted = new Map();
    const closedDialogs = new WeakSet();
    function attach(dialog) {
        if (!dialog.isConnected || mounted.has(dialog) || (closedDialogs.has(dialog) && !dialog.open)) return;
        if (dialog.open) closedDialogs.delete(dialog);
        const match = findReplaceControls(dialog);
        if (!match) return;
        const { controls, nativeFileButton, nativeUrlButton, nativeCancelButton } = match;

        if (dialog.open) resetReplaceMenu();
        const lifecycle = new AbortController();
        const row = mount(dialog, controls, lifecycle.signal, { nativeFileButton, nativeUrlButton, nativeCancelButton });
        if (!row) return;
        mounted.set(dialog, { row, lifecycle, wasOpen: Boolean(dialog.open) });
    }

    function detach(dialog, entry) {
        mounted.delete(dialog);
        if (entry.wasOpen && !dialog.open && dialog.isConnected) closedDialogs.add(dialog);
        entry.lifecycle.abort();
        entry.row.remove();
    }

    const candidates = new Map();
    const review = dialog => {
        const entry = mounted.get(dialog);
        if (entry) {
            if (!dialog.isConnected || !entry.row.isConnected || (entry.wasOpen && !dialog.open)) detach(dialog, entry);
            else if (!entry.wasOpen && dialog.open) {
                entry.wasOpen = true;
                resetReplaceMenu();
            }
        }
        if (dialog.isConnected) attach(dialog);
    };
    const watch = dialog => {
        if (!dialog.isConnected || candidates.has(dialog)) return;
        // Only the dialog, not the chat subtree, can affect these controls.
        const observer = new MutationObserver(() => review(dialog));
        observer.observe(dialog, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-i18n'] });
        candidates.set(dialog, observer);
        dialog.addEventListener('close', () => review(dialog), { signal });
        review(dialog);
    };
    const scanAdded = node => {
        if (node.matches?.(openDialogSelector)) watch(node);
        node.querySelectorAll?.(openDialogSelector).forEach(watch);
    };
    const observer = createSharedThemeObserver(records => {
        for (const [dialog, watcher] of candidates) {
            if (dialog.isConnected) continue;
            watcher.disconnect();
            candidates.delete(dialog);
            const entry = mounted.get(dialog);
            if (entry) detach(dialog, entry);
        }
        for (const record of records) for (const node of record.addedNodes) scanAdded(node);
    });
    observer.observe(document.body, { childList: true });
    document.querySelectorAll(openDialogSelector).forEach(watch);
    signal.addEventListener('abort', () => {
        observer.disconnect();
        for (const watcher of candidates.values()) watcher.disconnect();
        candidates.clear();
        for (const [dialog, entry] of mounted) detach(dialog, entry);
    }, { once: true });
}

export function keepReplaceDialogOpenOnFileCancel(input, signal) {
    // WHY: The browser bubbles file-input cancel, and SillyTavern treats any cancel reaching its dialog as dismissal.
    input.addEventListener('cancel', event => event.stopPropagation(), { signal });
}

export function matchReplacementButtonStyle(row, nativeButtons, signal, { pickers = [], primary = null, controls = null } = {}) {
    const nativeFileButton = nativeButtons[1];
    const buttons = nativeButtons.filter(Boolean);
    // Closed dialogs are not laid out yet; CSS fallbacks keep the first open frame stable without forcing layout.
    const canMeasure = Boolean(controls?.closest('dialog')?.open);
    const fileStyle = canMeasure && nativeFileButton ? getComputedStyle(nativeFileButton) : null;
    // WHY: Use offsetHeight so entrance scale(...) animations on dialog.popup never shrink the measured button height.
    const height = canMeasure ? (nativeFileButton?.offsetHeight || nativeFileButton?.getBoundingClientRect().height || 0) : 0;
    const addedMenuButtons = [];
    const ensureHostMenuButton = (el) => {
        if (!el || el.classList.contains('menu_button')) return;
        el.classList.add('menu_button');
        addedMenuButtons.push(el);
    };
    for (const button of buttons) {
        ensureHostMenuButton(button);
        button.classList.add('wbo-replace-native-secondary');
    }
    controls?.classList.add('wbo-replace-host-controls');
    if (height > 0 && controls) controls.style.setProperty('--wbo-replace-secondary-height', `${height}px`);
    if (fileStyle && controls) {
        controls.style.setProperty('--wbo-replace-secondary-font', fileStyle.font);
        controls.style.setProperty('--wbo-replace-secondary-radius', fileStyle.borderRadius);
    }
    for (const picker of pickers) {
        picker.classList.add('wbo-replace-native-picker');
        ensureHostMenuButton(picker.querySelector?.('.wbo-replace-file-face'));
        if (height > 0) picker.style.setProperty('--wbo-replace-secondary-height', `${height}px`);
    }
    if (primary) {
        ensureHostMenuButton(primary.querySelector?.('.wbo-replace-file-face'));
    }
    if (primary && fileStyle) {
        primary.style.setProperty('--wbo-replace-primary-height', `${height || 36}px`);
        primary.style.setProperty('--wbo-replace-primary-font', fileStyle.font);
        primary.style.setProperty('--wbo-replace-primary-radius', fileStyle.borderRadius);
    }
    signal?.addEventListener('abort', () => {
        for (const el of addedMenuButtons) el.classList.remove('menu_button');
        for (const button of buttons) button.classList.remove('wbo-replace-native-secondary');
        controls?.classList.remove('wbo-replace-host-controls');
        controls?.style.removeProperty('--wbo-replace-secondary-height');
        controls?.style.removeProperty('--wbo-replace-secondary-font');
        controls?.style.removeProperty('--wbo-replace-secondary-radius');
        for (const picker of pickers) {
            picker.classList.remove('wbo-replace-native-picker');
            picker.style.removeProperty('--wbo-replace-secondary-height');
        }
        primary?.style.removeProperty('--wbo-replace-primary-height');
        primary?.style.removeProperty('--wbo-replace-primary-font');
        primary?.style.removeProperty('--wbo-replace-primary-radius');
    }, { once: true });
}

export function bindReplacementChild(nativeDialog, dialogSignal, childSignal, close, requestClose = close) {
    // WHY: The host also listens for cancel on the dialog. Its handler must run only when our child is gone.
    nativeDialog.addEventListener('cancel', event => {
        if (event.target !== nativeDialog) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        requestClose();
    }, { capture: true, signal: childSignal });
    nativeDialog.addEventListener('close', close, { once: true, signal: childSignal });
    dialogSignal.addEventListener('abort', close, { once: true, signal: childSignal });
}
