/** Settings and placement for the manager's persistent header tools. */

export const MANAGER_HEADER_TOOL_KEYS = Object.freeze([
    'organize', 'combo', 'scan', 'dedup', 'stitch', 'import', 'export', 'export-all', 'token',
    'entry-groups', 'favorite-library',
]);

export const DEFAULT_MANAGER_HEADER_TOOLS = Object.freeze({
    organize: false,
    combo: false,
    scan: false,
    dedup: true,
    stitch: true,
    import: false,
    export: false,
    'export-all': false,
    token: false,
    'entry-groups': false,
    'favorite-library': false,
});

const LEGACY_HEADER_TOOL_KEYS = Object.freeze(['organize', 'combo', 'scan', 'dedup', 'stitch']);

export function normalizeManagerHeaderTools(settings) {
    const stored = settings?.managerHeaderTools;
    const hasStoredConfig = stored && typeof stored === 'object' && !Array.isArray(stored);
    const hasLegacyAllPinnedConfig = hasStoredConfig
        && settings?.managerHeaderToolsCompactMigrated !== true
        && LEGACY_HEADER_TOOL_KEYS.every((key) => stored[key] === true);
    const cfg = hasLegacyAllPinnedConfig || !hasStoredConfig ? DEFAULT_MANAGER_HEADER_TOOLS : stored;
    const normalized = {};
    for (const key of MANAGER_HEADER_TOOL_KEYS) {
        if (Object.hasOwn(cfg, key)) {
            normalized[key] = cfg[key] !== false;
        } else if (hasStoredConfig && LEGACY_HEADER_TOOL_KEYS.includes(key)) {
            normalized[key] = true;
        } else {
            normalized[key] = Boolean(DEFAULT_MANAGER_HEADER_TOOLS[key]);
        }
    }
    return normalized;
}

export function resolveManagerHeaderToolPlacement(settings, hasCustomGroups) {
    const cfg = settings?.managerHeaderTools && typeof settings.managerHeaderTools === 'object'
        ? settings.managerHeaderTools
        : DEFAULT_MANAGER_HEADER_TOOLS;
    const pinned = [];
    const menu = [];
    for (const key of MANAGER_HEADER_TOOL_KEYS) {
        const isPinned = (Object.hasOwn(cfg, key) ? cfg[key] !== false : Boolean(DEFAULT_MANAGER_HEADER_TOOLS[key])) || (key === 'organize' && !hasCustomGroups);
        (isPinned ? pinned : menu).push(key);
    }
    return { pinned, menu };
}

export function syncManagerHeaderToolPlacement(modal, settings, hasCustomGroups) {
    const row = modal?.querySelector('.wbo-mgr-header-tools');
    const menu = modal?.querySelector('#wbo-mgr-tools-menu');
    const menuItems = modal?.querySelector('#wbo-mgr-tools-menu-items');
    const menuWrap = modal?.querySelector('.wbo-mgr-tools-menu-wrap');
    const trigger = modal?.querySelector('.wbo-mgr-tools-menu-trigger');
    if (!row || !menu || !menuItems || !menuWrap || !trigger) return { pinned: [], menu: [] };

    const placement = resolveManagerHeaderToolPlacement(settings, hasCustomGroups);
    const buttons = new Map(Array.from(modal.querySelectorAll('[data-header-tool]'), (button) => [
        button.getAttribute('data-header-tool'), button,
    ]));
    const staticItems = Array.from(menuItems.querySelectorAll('[data-manager-static-tool]'));
    for (const key of MANAGER_HEADER_TOOL_KEYS) {
        const button = buttons.get(key);
        if (!button) continue;
        if (placement.pinned.includes(key)) {
            button.removeAttribute('role');
            row.insertBefore(button, menuWrap);
        } else {
            button.setAttribute('role', 'menuitem');
            menuItems.appendChild(button);
        }
    }

    const hasMenuItems = staticItems.some((item) => !item.hidden) || placement.menu.length > 0;
    const controller = modal._wboManagerHeaderMenuController;
    if (!hasMenuItems) controller?.close();
    menuWrap.hidden = !hasMenuItems;
    if (trigger.getAttribute('aria-expanded') !== 'true') menu.hidden = true;
    row.hidden = placement.pinned.length === 0 && !hasMenuItems;
    if (placement.menu.length > 0) row.setAttribute('data-has-hidden', '1');
    else row.removeAttribute('data-has-hidden');
    return placement;
}

export function bindManagerHeaderMenu(modal) {
    const menu = modal?.querySelector('#wbo-mgr-tools-menu');
    const menuWrap = modal?.querySelector('.wbo-mgr-tools-menu-wrap');
    const trigger = modal?.querySelector('.wbo-mgr-tools-menu-trigger');
    if (!menu || !trigger) return { toggle() {}, close() {}, dispose() {} };

    let listening = false;
    let portalled = false;
    let scrollHosts = [];

    const clearPortalPlacement = () => {
        menu.classList.remove('is-floating-portal');
        menu.style.top = '';
        menu.style.right = '';
        menu.style.bottom = '';
        menu.style.maxHeight = '';
        if (portalled && menuWrap && menu.parentElement !== menuWrap) {
            menuWrap.appendChild(menu);
        }
        portalled = false;
    };

    const positionPortalledMenu = () => {
        if (!portalled || menu.hidden) return;
        const modalRect = modal.getBoundingClientRect?.();
        const triggerRect = trigger.getBoundingClientRect?.();
        if (!modalRect || !triggerRect || (modalRect.width <= 0 && modalRect.height <= 0)) return;
        const pad = 8;
        const spaceBelow = Math.max(0, modalRect.bottom - triggerRect.bottom - pad - 4);
        const spaceAbove = Math.max(0, triggerRect.top - modalRect.top - pad - 4);
        const rightPx = Math.max(pad, Math.round(modalRect.right - triggerRect.right));
        menu.style.right = `${rightPx}px`;
        if (spaceBelow >= 180 || spaceBelow >= spaceAbove) {
            menu.style.top = `${Math.max(pad, Math.round(triggerRect.bottom - modalRect.top + 4))}px`;
            menu.style.bottom = '';
            menu.style.maxHeight = `${Math.max(120, Math.floor(spaceBelow))}px`;
        } else {
            menu.style.top = '';
            menu.style.bottom = `${Math.max(pad, Math.round(modalRect.bottom - triggerRect.top + 4))}px`;
            menu.style.maxHeight = `${Math.max(120, Math.floor(spaceAbove))}px`;
        }
    };

    let repositionRafId = 0;
    const cancelPendingReposition = () => {
        if (!repositionRafId) return;
        globalThis.cancelAnimationFrame?.(repositionRafId);
        repositionRafId = 0;
    };
    const onReposition = () => {
        if (!portalled || menu.hidden) return;
        if (typeof globalThis.requestAnimationFrame !== 'function') {
            positionPortalledMenu();
            return;
        }
        if (repositionRafId) return;
        repositionRafId = globalThis.requestAnimationFrame(() => {
            repositionRafId = 0;
            positionPortalledMenu();
        });
    };

    const close = () => {
        cancelPendingReposition();
        if (menu.hidden && !listening && !portalled) return;
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        clearPortalPlacement();
        if (listening) {
            document.removeEventListener('pointerdown', onOutsidePointerDown, true);
            document.removeEventListener('keydown', onEscape, true);
            window.removeEventListener('resize', onReposition);
            for (const host of scrollHosts) {
                host.removeEventListener('scroll', onReposition);
            }
            scrollHosts = [];
            listening = false;
        }
    };
    const onOutsidePointerDown = (event) => {
        const target = event.target;
        if (trigger === target || trigger.contains(target) || menu === target || menu.contains(target)) return;
        close();
        // R21-11: Prevent outside pointerdown dismiss from clicking through to underlying manager rows.
        if (event.pointerType === 'touch' || event.pointerType === 'pen' || portalled) {
            let cleared = false;
            const blockClick = (ev) => {
                if (cleared) return;
                cleared = true;
                ev.preventDefault();
                ev.stopPropagation();
                ev.stopImmediatePropagation?.();
                document.removeEventListener('click', blockClick, true);
            };
            document.addEventListener('click', blockClick, true);
            globalThis.setTimeout(() => {
                if (cleared) return;
                cleared = true;
                document.removeEventListener('click', blockClick, true);
            }, 350);
        }
    };
    const onEscape = (event) => {
        if (event.key !== 'Escape' || event.isComposing || menu.hidden) return;
        event.preventDefault();
        event.stopPropagation();
        close();
    };
    const open = () => {
        if (menu.hidden === false) return close();
        if (menu.querySelectorAll('[data-manager-static-tool], [data-header-tool]').length === 0) return;
        if (modal) {
            modal.appendChild(menu);
            menu.classList.add('is-floating-portal');
            portalled = true;
            const hosts = [];
            const flyout = trigger.closest?.('#wbo-mgr-floating-tools');
            if (flyout) hosts.push(flyout);
            const windowScroll = modal.querySelector?.('.wbo-mgr-window-scroll');
            if (windowScroll && !hosts.includes(windowScroll)) hosts.push(windowScroll);
            scrollHosts = hosts;
        }
        menu.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        if (portalled) positionPortalledMenu();
        if (!listening) {
            document.addEventListener('pointerdown', onOutsidePointerDown, true);
            document.addEventListener('keydown', onEscape, true);
            window.addEventListener('resize', onReposition);
            for (const host of scrollHosts) {
                host.addEventListener('scroll', onReposition, { passive: true });
            }
            listening = true;
        }
    };
    const onMenuClick = () => queueMicrotask(close);
    menu.addEventListener('click', onMenuClick);
    const controller = {
        toggle: open,
        close,
        dispose() {
            close();
            menu.removeEventListener('click', onMenuClick);
            if (modal._wboManagerHeaderMenuController === controller) delete modal._wboManagerHeaderMenuController;
        },
    };
    modal._wboManagerHeaderMenuController = controller;
    return controller;
}
