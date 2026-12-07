/** Desktop-only maximize state. Never persists a fullscreen box over the user's manual geometry. */
import { fitDesktopBox } from './desktop-window.js';
import { syncIconClass } from './group-chevron-icon.js';
export function createDesktopMaximizeController({ modal, button, getBox, applyBox }) {
    let restoreBox = null;
    const syncButton = () => {
        const activeButton = (button && button.isConnected !== false)
            ? button
            : (modal?.querySelector?.('[data-wbo-fullscreen-btn]') || button);
        const label = restoreBox ? '还原窗口' : '最大化';
        activeButton?.setAttribute('aria-label', label);
        if (activeButton) activeButton.title = label;
        syncIconClass(activeButton?.querySelector('i, svg'), `fa-solid ${restoreBox ? 'fa-compress' : 'fa-expand'}`);
    };
    const resize = bounds => {
        syncButton();
        if (!restoreBox) return false;
        const inset = Math.min(16, Math.floor((bounds.vh - 1) / 2));
        applyBox({ left: 16, top: inset, width: bounds.vw - 32, height: bounds.vh - inset * 2 });
        return true;
    };
    return {
        get active() { return restoreBox !== null; },
        resize,
        toggle(bounds) {
            if (bounds.isMobile || bounds.isNarrow) return false;
            if (restoreBox) {
                const box = restoreBox;
                restoreBox = null;
                modal.removeAttribute('data-wbo-desktop-maximized');
                applyBox(fitDesktopBox(box, bounds));
                syncButton();
            } else {
                // WHY: restore the actual pre-maximize box, not a new default or a saved fullscreen rectangle.
                restoreBox = { ...getBox() };
                modal.setAttribute('data-wbo-desktop-maximized', '');
                resize(bounds);
            }
            return true;
        },
        reset() {
            restoreBox = null;
            modal.removeAttribute('data-wbo-desktop-maximized');
        },
    };
}
