/**
 * 环境判定（"这是不是手机"）的唯一口径（AGENTS §26）。
 *
 * 以前这段正则 + `matchMedia` + `maxTouchPoints` + `innerWidth/innerHeight` 被复制了四份
 * （`native-filter.js` 三处、`panel-window.js` 一处），改一处漏三处，而且每次都重新读。
 * 现在统一在这里，带缓存，`resize` / `orientationchange` 时失效。
 *
 * 注意：**只合并"手机口径"**。`isNativeMobileSelectMode()` 仍然保留自己的 select2 判定
 * （手机上装了 select2 与没装，走的是两条不同的渲染路径），它内部只调用本函数。
 */

/** @type {boolean | null} */
let _phoneCache = null;
let _invalidationBound = false;
/** @type {(() => void) | null} */
let _invalidate = null;

function bindInvalidation() {
    if (_invalidationBound) return;
    if (typeof globalThis.addEventListener !== 'function') return;
    _invalidationBound = true;
    _invalidate = () => { _phoneCache = null; };
    try {
        globalThis.addEventListener('resize', _invalidate, { passive: true });
        globalThis.addEventListener('orientationchange', _invalidate, { passive: true });
    } catch { /* ignore */ }
}

/**
 * 解绑缓存失效监听（`onDisable` 调用，AGENTS §21：停用后不许留我们的 window 监听）。
 * 之后再调用 `isPhoneLike()` 会自动重新绑定。
 */
export function disposePhoneLike() {
    if (_invalidate && typeof globalThis.removeEventListener === 'function') {
        try {
            globalThis.removeEventListener('resize', _invalidate);
            globalThis.removeEventListener('orientationchange', _invalidate);
        } catch { /* ignore */ }
    }
    _invalidate = null;
    _invalidationBound = false;
    _phoneCache = null;
}

/**
 * 手机判定：短边 < 800 且（有触点 / UA 像手机 / pointer:coarse 任一命中）。
 * TT 的 WebView 经常把 pointer 报成 fine，所以不能只看媒体查询。
 * @returns {boolean}
 */
export function isPhoneLike() {
    if (_phoneCache !== null) return _phoneCache;
    bindInvalidation();
    let value = false;
    try {
        const ua = String(globalThis.navigator?.userAgent || '');
        const touchy = (globalThis.navigator?.maxTouchPoints || 0) > 0;
        const shortSide = Math.min(globalThis.innerWidth || 0, globalThis.innerHeight || 0);
        value = shortSide < 800 && (touchy || /Android|iPhone|iPod|Mobile|TauriTavern/i.test(ua));
    } catch { value = false; }
    _phoneCache = value;
    return value;
}

/**
 * Detect iOS WebKit (iPhone/iPad/iPadOS desktop-mode). Used to apply conservative memory
 * limits even when a host reports a desktop-like pointer or viewport.
 * @returns {boolean}
 */
export function isIosWebKit() {
    try {
        const nav = globalThis.navigator || {};
        const ua = String(nav.userAgent || '');
        if (/iPhone|iPad|iPod/i.test(ua)) return true;
        return String(nav.platform || '') === 'MacIntel' && Number(nav.maxTouchPoints || 0) > 1;
    } catch {
        return false;
    }
}

/**
 * Conservative low-memory bucket for mobile WebViews that can be jetsam-killed on iOS.
 * TauriTavern, iOS WebKit, and the regular phone-like host bucket all opt in.
 * @returns {boolean}
 */
export function isLowMemMobile() {
    let tauri = false;
    try {
        tauri = Boolean(globalThis.__TAURITAVERN__ || globalThis.__TAURI_RUNNING__);
    } catch { /* ignore */ }
    return tauri || isIosWebKit() || isPhoneLike();
}

/** 测试用：清掉缓存（也用于"外部改了 UA/视口但不触发 resize"的场景）。 */
export function invalidatePhoneLikeCache() {
    _phoneCache = null;
}
