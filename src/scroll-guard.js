/**
 * 宿主滚动隔离（iOS / TauriTavern 专项）。
 *
 * 现象：插件里点击跳转、聚焦输入框、收起键盘时，整个酒馆页面会被"顶"上去一段并且回不来。
 * 根因有三类：
 *   1. `element.scrollIntoView()` 会一路滚动所有可滚父级，直到把 `document` 也滚走；
 *   2. 无参 `.focus()` 会让浏览器把目标滚进视口（iOS 上还会连带动 visual viewport）；
 *   3. 键盘收起后 WebView 不会把根滚动复位，`window.scrollY` 卡在非 0。
 *
 * 本模块负责第 3 类的兜底复位，并给插件内的滚动容器补 `overscroll-behavior: contain`
 * （防止滚到边界后把滚动链传给宿主页面）。
 */

let _installed = false;
/** 聚焦前的宿主滚动位置，失焦后据此还原。 */
let _hostScrollBefore = null;
let _resetTimer = 0;
let _resetTimerLate = 0;

function readHostScroll() {
    if (typeof window === 'undefined') return 0;
    const doc = document.documentElement;
    const body = document.body;
    return Math.max(
        window.scrollY || 0,
        window.pageYOffset || 0,
        window.visualViewport?.offsetTop || 0,
        doc?.scrollTop || 0,
        body?.scrollTop || 0,
    );
}

function forceHostScrollTo(top) {
    if (typeof window === 'undefined') return;
    try { window.scrollTo(0, top); } catch { /* ignore */ }
    try { if (document.documentElement) document.documentElement.scrollTop = top; } catch { /* ignore */ }
    try { if (document.body) document.body.scrollTop = top; } catch { /* ignore */ }
}

/** 显式点击切换编辑态时的零滚动聚焦辅助函数 */
export function focusElementPreventScroll(el) {
    if (!(el instanceof HTMLElement)) return;
    try { el.focus({ preventScroll: true }); } catch { /* ignore */ }
}

/** 延迟复位：键盘收起 / 浮层关闭后 50ms 检查一次，避免和宿主自己的滚动动画打架。 */
function scheduleHostScrollReset(expectedTop = null) {
    if (typeof window === 'undefined') return;
    if (_resetTimer) clearTimeout(_resetTimer);
    if (_resetTimerLate) clearTimeout(_resetTimerLate);
    const checkReset = () => {
        const active = document.activeElement;
        if (active instanceof Element && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && isPluginField(active)) {
            return;
        }
        const current = readHostScroll();
        const target = expectedTop === null ? 0 : expectedTop;
        if (current === target) return;
        // 只处理"向上漂移"与复位需求；用户在宿主页面正常向下阅读时不打扰
        if (current > target || target === 0) forceHostScrollTo(target);
    };
    _resetTimer = setTimeout(() => {
        _resetTimer = 0;
        checkReset();
    }, 50);
    // iOS keyboard dismissal can finish layout after the first 50ms check.
    _resetTimerLate = setTimeout(() => {
        _resetTimerLate = 0;
        checkReset();
    }, 320);
}

/** Reset host scroll after a plugin modal removes a focused field without a WebKit focusout. */
export function flushHostScrollGuard() {
    const viewportTop = typeof window === 'undefined' ? 0 : (window.visualViewport?.offsetTop || 0);
    if (_hostScrollBefore === null && viewportTop <= 0) return false;
    const expected = _hostScrollBefore ?? 0;
    _hostScrollBefore = null;
    scheduleHostScrollReset(expected);
    return true;
}

function isPluginField(el) {
    if (!(el instanceof Element)) return false;
    return Boolean(el.closest(
        '.wbo-modal-overlay, .wbo-stitch-modal, .wbo-diffview-modal, .wbo-dedup-modal, .wbo-mp-backdrop, .wbo-stitch-portal-popover, .wbo-acc-fav-popover, .wbo-qhub-popover, #wbo-manager-overlay, .weg-modal-backdrop, .weg-modal, .wbo-enhanced-search-panel, .wbo-stitch-replace-popover',
    ));
}

/**
 * Install once at plugin init. Returns a disposer (used by tests / teardown).
 * `overscroll-behavior: contain` for plugin scroll containers lives in CSS (`10-base-window.css`).
 */
export function installHostScrollGuard() {
    if (_installed || typeof document === 'undefined') return () => {};
    _installed = true;

    const onFocusIn = (ev) => {
        const target = ev.target;
        if (!(target instanceof Element) || !/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
        if (!isPluginField(target)) return;
        if (_hostScrollBefore === null) {
            _hostScrollBefore = readHostScroll();
        }
    };
    const onFocusOut = (ev) => {
        const target = ev.target;
        if (!(target instanceof Element)) return;
        if (!/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
        if (!isPluginField(target)) return;
        if (isPluginField(ev.relatedTarget)) return;
        const expected = _hostScrollBefore ?? 0;
        _hostScrollBefore = null;
        scheduleHostScrollReset(expected);
    };

    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);

    return () => {
        document.removeEventListener('focusin', onFocusIn, true);
        document.removeEventListener('focusout', onFocusOut, true);
    if (_resetTimer) clearTimeout(_resetTimer);
    _resetTimer = 0;
    if (_resetTimerLate) clearTimeout(_resetTimerLate);
    _resetTimerLate = 0;
        _hostScrollBefore = null;
        _installed = false;
    };
}

const __scrollGuardInternals = { readHostScroll, forceHostScrollTo };
