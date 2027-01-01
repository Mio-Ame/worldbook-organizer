/** R22-36: presentation only. Both modes keep the same semantic group/body/item
 * contracts for the manager's queue, drag, selection and live preview controllers.
 * D styles the flat regions as a single transparent column, not nested cards.
 * Never duplicate lists, reparent active editors, or mount a second controller. */
import { DEFAULT_SETTINGS } from './core/settings.js';
import { createListAnchor } from './worldbook-picker-list.js';

export function resolveManagerLayoutMode(settings) {
    const mode = settings?.managerLayoutMode;
    return mode === 'flat' || mode === 'classic' ? mode : DEFAULT_SETTINGS.managerLayoutMode;
}

export function mountManagerFlatShell(modal, content, settings) {
    modal.dataset.wboLayoutMode = resolveManagerLayoutMode(settings);
    modal.innerHTML = `<div class="wbo-mgr-window-scroll" data-wbo-layout-role="scroll">${content}</div><div class="wbo-mgr-floating-tools" id="wbo-mgr-floating-tools" role="region" aria-label="世界书工具" hidden></div>`;
}

/** Shared with minimize/restore, drag and queue anchor operations. */
export function getManagerScrollHost(listEl) {
    return listEl?.closest('.wbo-touch-window.is-resized')?.querySelector('.wbo-mgr-window-scroll') || listEl;
}

/** Change only the visual shell; preserve the live list, drafts, focus, selection
 * and queued rows. Use the existing anchor helper only for an actual mode change. */
export function syncManagerLayoutMode(modal, settings, scrollHost) {
    if (!modal) return false;
    const mode = resolveManagerLayoutMode(settings);
    if (modal.dataset.wboLayoutMode === mode) return false;
    scrollHost ??= getManagerScrollHost(modal.querySelector('#wbo-mgr-groups-list'));
    const anchor = scrollHost?.scrollTop > 0 && scrollHost.getClientRects?.().length
        ? createListAnchor({ rowAttribute: 'data-book', headerAttribute: 'data-group-id',
            escapeId: value => globalThis.CSS?.escape ? globalThis.CSS.escape(String(value)) : String(value).replaceAll('"', '\\"') })
        : null;
    const saved = anchor?.capture(scrollHost);
    modal.dataset.wboLayoutMode = mode;
    anchor?.restore(scrollHost, saved);
    return true;
}

/** Callers supply already escaped IDs/colors and the shared rendered controls.
 * The retained wrappers are logical ownership boundaries, not mandatory cards.
 * CSS scopes the flat/classic presentation to the layout-mode on the modal. */
export function renderManagerGroupShell({ id, color, count, collapsed, disableReorder, title, actions, rows }) {
    return `
        <div class="wbo-group${collapsed ? ' is-collapsed' : ''}" data-group-id="${id}" data-book-count="${count}" style="--wbo-group-accent:${color}" data-wbo-layout-role="group">
            <div class="wbo-group-header"${disableReorder ? '' : ` data-drag-group-id="${id}"`} data-wbo-layout-role="heading">
                ${title}
                <div class="wbo-group-actions">${actions}</div>
            </div>
            ${rows}
        </div>
    `;
}

export function renderManagerBookShell({ book, rowClasses, content }) {
    return `
        <div class="wbo-book-item" data-book="${book}" data-wbo-layout-role="book">
            <div class="wbo-book-row${rowClasses}" data-book="${book}" data-wbo-layout-role="row">${content}</div>
        </div>
    `;
}
