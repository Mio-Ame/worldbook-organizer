const openDialogSelector = 'dialog[open]';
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
    return nativeFileButton && nativeUrlButton ? { controls, nativeFileButton, nativeUrlButton } : null;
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
    function attach(dialog) {
        if (!dialog.isConnected || !dialog.open || mounted.has(dialog)) return;
        const match = findReplaceControls(dialog);
        if (!match) return;
        const { controls, nativeFileButton, nativeUrlButton } = match;

        resetReplaceMenu();
        const lifecycle = new AbortController();
        const row = mount(dialog, controls, lifecycle.signal, { nativeFileButton, nativeUrlButton });
        if (!row) return;
        mounted.set(dialog, { row, lifecycle });
    }

    function detach(dialog, entry) {
        mounted.delete(dialog);
        entry.lifecycle.abort();
        entry.row.remove();
    }

    const observer = new MutationObserver(records => {
        for (const [dialog, entry] of mounted) {
            if (!dialog.isConnected || !dialog.open || !entry.row.isConnected) detach(dialog, entry);
        }
        const candidates = new Set();
        for (const record of records) {
            const enclosing = record.target.parentElement?.closest(openDialogSelector);
            if (enclosing) candidates.add(enclosing);
            if (record.target.matches?.(openDialogSelector)) candidates.add(record.target);
            for (const node of record.addedNodes) {
                if (node.matches?.(openDialogSelector)) candidates.add(node);
                node.querySelectorAll?.(openDialogSelector).forEach(dialog => candidates.add(dialog));
            }
        }
        for (const dialog of candidates) attach(dialog);
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-i18n'] });
    document.querySelectorAll(openDialogSelector).forEach(attach);
    signal.addEventListener('abort', () => {
        observer.disconnect();
        for (const [dialog, entry] of mounted) detach(dialog, entry);
    }, { once: true });
}

export function keepReplaceDialogOpenOnFileCancel(input, signal) {
    // WHY: The browser bubbles file-input cancel, and SillyTavern treats any cancel reaching its dialog as dismissal.
    input.addEventListener('cancel', event => event.stopPropagation(), { signal });
}

export function matchReplacementButtonStyle(row, nativeButtons, signal) {
    const [nativeUrlButton, nativeFileButton] = nativeButtons;
    for (const button of nativeButtons) button?.classList.add('wbo-replace-native-secondary');
    const height = nativeFileButton?.getBoundingClientRect().height || 0;
    for (const face of row.querySelectorAll('.wbo-replace-file:not(.is-primary) .wbo-replace-file-face')) {
        if (height > 0) face.style.minHeight = height + 'px';
    }
    signal?.addEventListener('abort', () => {
        nativeUrlButton?.classList.remove('wbo-replace-native-secondary');
        nativeFileButton?.classList.remove('wbo-replace-native-secondary');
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
