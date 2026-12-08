/**
 * Guards a third-party toggle trigger against closing on press/blur and
 * immediately reopening on the trailing compatibility `mousedown` / `click`.
 *
 * Pure state machine with no DOM dependencies so it stays fast and unit-testable.
 */
export function createForeignReopenGuard({
    windowMs = 1000,
    now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
} = {}) {
    let armedAt = null;

    function isFresh() {
        if (armedAt === null) return false;
        const elapsed = now() - armedAt;
        if (elapsed >= 0 && elapsed <= windowMs) return true;
        armedAt = null;
        return false;
    }

    /** Record the start of a pointer press and arm when pressing the trigger to close an open popup. */
    function onPress({
        onTrigger = false,
        isAction = false,
        hasOpenDropdown = false,
        hasUntrackedVisible = false,
    } = {}) {
        armedAt = null;
        if (!onTrigger || isAction || hasUntrackedVisible || !hasOpenDropdown) return false;
        armedAt = now();
        return true;
    }

    /** Inspect compatibility `mousedown`: block only if the popup already closed during the same press. */
    function onMouseDown({
        onTrigger = false,
        isAction = false,
        dropdownVisibleNow = false,
    } = {}) {
        if (!isFresh()) return { block: false, elapsedMs: 0 };
        if (!onTrigger || isAction || dropdownVisibleNow) return { block: false, elapsedMs: 0 };
        return { block: true, elapsedMs: Math.max(0, Math.round(now() - armedAt)) };
    }

    /** Inspect trailing `click`: consume the one-shot guard and block only if already closed. */
    function onClick({
        onTrigger = false,
        isAction = false,
        dropdownVisibleNow = false,
    } = {}) {
        const fresh = isFresh();
        const start = armedAt;
        armedAt = null;
        if (!fresh || !onTrigger || isAction) return { block: false, closing: false, elapsedMs: 0 };
        const elapsedMs = Math.max(0, Math.round(now() - start));
        if (!dropdownVisibleNow) return { block: true, closing: true, elapsedMs };
        return { block: false, closing: true, elapsedMs };
    }

    /** Return whether a close-gesture guard is currently active within `windowMs`. */
    function isArmed() {
        return isFresh();
    }

    /** Clear any armed state immediately. */
    function reset() {
        armedAt = null;
    }

    return { onPress, onMouseDown, onClick, isArmed, reset };
}
