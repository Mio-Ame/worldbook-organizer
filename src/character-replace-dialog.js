const openDialogSelector = 'dialog[open]';
const replaceUrl = /^(?:replace with url|替换为\s*url|从\s*url\s*替换)$/i;
const replaceFile = /^(?:replace with file|替换为\s*文件|从\s*文件\s*替换)$/i;

function findReplaceControls(dialog) {
    const controls = dialog.querySelector('.popup-controls');
    if (!controls) return null;
    const buttons = [...controls.children].filter(element => element.matches('button, .menu_button'));
    const hasCaption = pattern => buttons.some(button =>
        pattern.test(button.dataset.i18n?.trim()) || pattern.test(button.textContent.trim()));
    return hasCaption(replaceUrl) && hasCaption(replaceFile) ? controls : null;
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
        const controls = findReplaceControls(dialog);
        if (!controls) return;

        resetReplaceMenu();
        const lifecycle = new AbortController();
        const row = mount(dialog, controls, lifecycle.signal);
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

export function bindReplacementChild(nativeDialog, dialogSignal, childSignal, close, requestClose = close) {
    // WHY: The host also listens for cancel on the dialog. Its handler must run only when our child is gone.
    nativeDialog.addEventListener('cancel', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        requestClose();
    }, { capture: true, signal: childSignal });
    nativeDialog.addEventListener('close', close, { once: true, signal: childSignal });
    dialogSignal.addEventListener('abort', close, { once: true, signal: childSignal });
}
