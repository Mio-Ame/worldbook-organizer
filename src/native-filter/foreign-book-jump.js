import { createSharedThemeObserver } from '../core/theme-observer.js';
import { attachGroupedSelectControl, detachGroupedSelectControl, groupedSelectControls } from './grouped-select-control.js';
import { createForeignComboShortcut } from './foreign-combo-shortcut.js';
import { getActiveGlobalWorldSet, getCurrentCharacterAvatar } from '../host.js';

const DOCK = '[role="dialog"][aria-label="角色档案与世界书一体页"]';
const JUMP = 'select[class*="-book-jump-select"]';
let disposeObserver;
let updateDocks;
let refreshDocks;
let observedPicker;
let observedCombo;
let lastPress = 'none';
let latestSettings = {};

export function syncForeignBookJumpDocks(records) {
    updateDocks?.(records);
}

function matchesBookLabel(label, value) {
    return label === value || label.endsWith(` (${value})`);
}

function bookStatus(option) {
    // WHY: The host preserves spaces in values and can prepend a display alias.
    if (!option?.value) return '';
    const label = option.textContent || '';
    const status = /（(生效中|未启用)）$/.exec(label);
    return status && matchesBookLabel(label.slice(0, status.index), option.value) ? status[1] : '';
}

function matchesCurrentOption(option) {
    const label = option.textContent || '';
    const prefix = '当前查看：';
    if (!option.value) return label === '从全部世界书中选择查看…';
    return label.startsWith(prefix) && matchesBookLabel(label.slice(prefix.length), option.value);
}

function hasBookJumpStructure(select) {
    return [...select.classList].some(name => name.endsWith('-book-jump-select'))
        && [...(select.parentElement?.classList || [])].some(name => name.endsWith('-active-books-row'));
}

function isCurrentBookSelect(select) {
    if (!hasBookJumpStructure(select) || select.multiple || select.size > 1 || select.matches(':disabled')) return false;
    const [current, ...books] = select.options;
    if (current?.parentElement !== select || books.length === 0) return false;
    return matchesCurrentOption(current) && books.every(bookStatus);
}

export function syncForeignBookJump(signal, settings) {
    latestSettings = settings || latestSettings;
    const currentSettings = settings || latestSettings;
    const pickerEnabled = currentSettings?.foreignDropdownBar !== false;
    const comboEnabled = currentSettings?.showForeignComboShortcut !== false;
    if (!signal || signal.aborted || (!pickerEnabled && !comboEnabled)) {
        disposeObserver?.();
        return;
    }
    if (disposeObserver && observedPicker === pickerEnabled && observedCombo === comboEnabled) {
        refreshDocks();
        return;
    }
    disposeObserver?.();
    observedPicker = pickerEnabled;
    observedCombo = comboEnabled;

    const docks = new Map();
    const observeDock = (dock) => {
        if (docks.has(dock)) return;
        const controls = new Map();
        const shortcuts = createForeignComboShortcut(dock);
        const sync = (records = []) => {
            shortcuts.sync(!dock.hidden, comboEnabled, pickerEnabled);
            const candidates = dock.hidden || !pickerEnabled ? [] : [...dock.querySelectorAll(JUMP)].filter(isCurrentBookSelect);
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
                attachGroupedSelectControl(select, {
                    bookJump: {
                        root: dock,
                        status: bookStatus,
                        getPriorityContext: () => ({
                            currentAvatar: latestSettings?.pinCurrentChatCharBookInEditor !== false
                                ? getCurrentCharacterAvatar()
                                : null,
                            activeGlobalNames: getActiveGlobalWorldSet(),
                        }),
                    },
                });
                const control = groupedSelectControls.get(select);
                if (control) controls.set(select, control);
            }
        };
        const observer = createSharedThemeObserver(records => {
            // Selection lists are rendered inside the dock. Ignore our own popup mutations.
            const changes = records.filter(record => !record.target.closest?.('.wbo-mp-backdrop, .wbo-popup-select-trigger, .wbo-submodal-overlay'));
            if (changes.length) sync(changes);
        });
        observer.observe(dock, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'disabled', 'value'] });
        docks.set(dock, { sync, dispose() {
            observer.disconnect();
            shortcuts.dispose();
            for (const select of controls.keys()) detachGroupedSelectControl(select);
        } });
        sync();
    };

    // The host appends the dock directly to body, which the native observer already watches.
    updateDocks = records => {
        for (const [dock, { dispose }] of docks) {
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
    refreshDocks = () => {
        for (const { sync } of docks.values()) sync();
    };
    document.querySelectorAll(`body > ${DOCK}`).forEach(observeDock);
    disposeObserver = () => {
        updateDocks = undefined;
        refreshDocks = undefined;
        for (const { dispose } of docks.values()) dispose();
        docks.clear();
        signal.removeEventListener('abort', disposeObserver);
        disposeObserver = undefined;
    };
    signal.addEventListener('abort', disposeObserver, { once: true });
}

export function noteForeignBookJumpPress(target) {
    if (!(target instanceof Element)) return;
    const select = target.closest(JUMP);
    if (select && hasBookJumpStructure(select)) lastPress = 'native';
    else if (target.closest('[data-wbo-grouped-control] + .wbo-popup-select-trigger')?._wboSourceSelect?.matches(JUMP)) {
        lastPress = 'grouped';
    } else if (target.closest('[data-wbo-foreign-combo]')) lastPress = 'combo';
    else if (target.closest('[data-wbo-foreign-character]')) lastPress = 'character';
}

export function readForeignBookJumpDiagnostics(settings) {
    const roots = [...document.querySelectorAll(DOCK)];
    const candidates = [...document.querySelectorAll(JUMP)];
    const inDock = candidates.filter(select => select.closest(DOCK) && hasBookJumpStructure(select));
    const valid = inDock.filter(isCurrentBookSelect);
    const first = (inDock[0] || candidates[0]);
    const options = first ? [...first.options] : [];
    const nativeVisible = inDock.filter(select => select.getClientRects().length > 0).length;
    const triggers = inDock.filter(select => groupedSelectControls.get(select)?.trigger.getClientRects().length > 0).length;
    const pickerEnabled = settings?.foreignDropdownBar !== false;
    let result = 'attached';
    if (!pickerEnabled) result = 'switch-off';
    else if (!disposeObserver) result = 'observer-off';
    else if (!roots.length) result = 'no-root';
    else if (!inDock.length) result = 'no-select';
    else if (!valid.length) result = 'shape-rejected';
    else if (!triggers) result = 'trigger-not-visible';
    else if (nativeVisible) result = 'native-still-visible';
    return {
        revision: 1, result, lastPress, pickerEnabled, comboEnabled: settings?.showForeignComboShortcut !== false,
        roots: roots.length, bodyRoots: roots.filter(root => root.parentElement === document.body).length,
        candidates: candidates.length, inDock: inDock.length, valid: valid.length,
        options: options.length, currentLabelMatches: Boolean(options[0] && matchesCurrentOption(options[0])), groups: first?.querySelectorAll('optgroup').length || 0,
        unrecognizedBookLabels: options.slice(1).filter(option => !bookStatus(option)).length,
        nativeVisible, triggers, combos: document.querySelectorAll('[data-wbo-foreign-combo]').length,
        characters: document.querySelectorAll('[data-wbo-foreign-character]').length,
    };
}
