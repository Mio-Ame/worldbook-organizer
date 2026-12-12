import { attachGroupedSelectControl, detachGroupedSelectControl, groupedSelectControls } from './grouped-select-control.js';

const DOCK = '[role="dialog"][aria-label="角色档案与世界书一体页"]';
const JUMP = 'select[class*="-book-jump-select"]';
let disposeObserver;
let updateDocks;

export function syncForeignBookJumpDocks(records) {
    updateDocks?.(records);
}

function bookStatus(option) {
    // WHY: option.text collapses whitespace that the host preserves in the option value.
    const label = option?.textContent || '';
    if (!option?.value || !label.startsWith(option.value)) return '';
    return /^（(生效中|未启用)）$/.exec(label.slice(option.value.length))?.[1] || '';
}

function isCurrentBookSelect(select) {
    if (select.multiple || select.size > 1 || select.matches(':disabled')) return false;
    if (![...select.classList].some(name => name.endsWith('-book-jump-select'))
        || ![...select.parentElement.classList].some(name => name.endsWith('-active-books-row'))) return false;
    const [current, ...books] = select.options;
    if (current?.parentElement !== select || books.length === 0) return false;
    return current.textContent === (current.value ? `当前查看：${current.value}` : '从全部世界书中选择查看…')
        && books.every(bookStatus);
}

export function syncForeignBookJump(signal, enabled) {
    if (!signal || signal.aborted || enabled === false) {
        disposeObserver?.();
        return;
    }
    if (disposeObserver) return;

    const docks = new Map();
    const observeDock = (dock) => {
        if (docks.has(dock)) return;
        const controls = new Map();
        const sync = (records = []) => {
            const candidates = dock.hidden ? [] : [...dock.querySelectorAll(JUMP)].filter(isCurrentBookSelect);
            for (const [select, control] of controls) {
                if (!candidates.includes(select) || !control.trigger.isConnected) {
                    detachGroupedSelectControl(select);
                    controls.delete(select);
                } else if (records.some(record => select.contains(record.target))) {
                    control.closePopover();
                    control.syncTriggerText();
                }
            }
            for (const select of candidates) {
                if (groupedSelectControls.has(select)) continue;
                // WHY: The first option is the host's current-book label and can have a real value.
                // Resolve all names from option values so status suffixes never become book IDs.
                attachGroupedSelectControl(select, { bookJump: { root: dock, status: bookStatus } });
                const control = groupedSelectControls.get(select);
                if (control) controls.set(select, control);
            }
        };
        const observer = new MutationObserver(records => {
            // Selection lists are rendered inside the dock. Ignore our own popup mutations.
            const changes = records.filter(record => !record.target.closest?.('.wbo-mp-backdrop, .wbo-popup-select-trigger'));
            if (changes.length) sync(changes);
        });
        observer.observe(dock, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'disabled', 'value'] });
        docks.set(dock, () => {
            observer.disconnect();
            for (const select of controls.keys()) detachGroupedSelectControl(select);
        });
        sync();
    };

    // The host appends the dock directly to body, which the native observer already watches.
    updateDocks = records => {
        for (const [dock, dispose] of docks) {
            if (!dock.isConnected) {
                dispose();
                docks.delete(dock);
            }
        }
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node instanceof HTMLElement && node.isConnected && node.matches(DOCK)) observeDock(node);
            }
        }
    };
    document.querySelectorAll(`body > ${DOCK}`).forEach(observeDock);
    disposeObserver = () => {
        updateDocks = undefined;
        for (const dispose of docks.values()) dispose();
        docks.clear();
        signal.removeEventListener('abort', disposeObserver);
        disposeObserver = undefined;
    };
    signal.addEventListener('abort', disposeObserver, { once: true });
}
