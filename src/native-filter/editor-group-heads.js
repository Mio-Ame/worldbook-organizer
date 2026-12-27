import { SPECIAL_GROUPS } from '../core.js';
import { syncFoldControl } from './fold-control.js';

// WHY: Synthetic picker views still need one visible, counted, interactive block (R3/R7).
export function decorateEditorGroupHeads(resultsList, { searching, activePill, globalsId, groupByLabel, isCollapsed, groups, groupedRows }) {
    const pinnedView = !searching && activePill === SPECIAL_GROUPS.PINNED;
    const isolated = !searching && activePill !== SPECIAL_GROUPS.ALL;
    for (const li of groups || resultsList.querySelectorAll(':scope > li.select2-results__option--group')) {
        const label = li.getAttribute('aria-label') || li.querySelector(':scope > .select2-results__group')?.textContent?.trim() || '';
        const gid = li.getAttribute('data-wbo-dd-group') || groupByLabel.get(label)?.id || label;
        li.setAttribute('data-wbo-dd-group', gid);
        let head = li.querySelector(':scope > .select2-results__group');
        if (!head && li._wboSyntheticHead instanceof HTMLElement) {
            head = li._wboSyntheticHead;
            li.prepend(head);
            delete li._wboSyntheticHead;
        }
        if (head instanceof HTMLElement) {
            head.hidden = false;
            head.classList.remove('wbo-synthetic-head-hidden');
            head.classList.add('wbo-dd-group-head');
            head.classList.toggle('is-isolated', searching);
            head.setAttribute('data-wbo-dd-group', gid);
        }
        // Mirror blocks own synthetic views; never show the same book again under its origin.
        const hidden = pinnedView ? ![SPECIAL_GROUPS.PINNED, globalsId].includes(gid)
            : isolated && gid !== activePill && gid !== globalsId;
        li.classList.toggle('wbo-dd-group-hidden', hidden);
        const collapsed = !searching && isCollapsed(gid);
        li.classList.toggle('wbo-dd-collapsed', collapsed);
        if (head?.isConnected && !searching) syncFoldControl(head, collapsed);
        const nested = li.querySelector(':scope > ul.select2-results__options--nested');
        const rows = groupedRows?.get(nested) || li.querySelectorAll('li.select2-results__option');
        rows.forEach((row) => {
            row.classList.toggle('wbo-dd-forced-hidden', Boolean(head?.isConnected && collapsed));
        });
    }
}

export function syncDesktopEditorSectionDividers(resultsList, { currentRow, isBareGlobal, searching }) {
    const rows = [...resultsList.children];
    const visible = rows.filter(row => !row.matches('[hidden], .wbo-dd-group-hidden, .wbo-dd-pin-hidden, .wbo-dd-dupe-hidden'));
    const boundaries = new Set();
    if (!searching) {
        let lastGlobal = null;
        for (let index = visible.length - 1; index >= 0; index -= 1) {
            const row = visible[index];
            if (row !== currentRow && isBareGlobal(row)) {
                lastGlobal = row;
                break;
            }
        }
        for (const row of [currentRow, lastGlobal]) {
            if (row && visible.includes(row) && row !== visible.at(-1)) boundaries.add(row);
        }
    }
    for (const row of rows) row.toggleAttribute('data-wbo-editor-divider', boundaries.has(row));
}
