/**
 * 条目分组的**懒加载入口**（AGENTS §12）。
 *
 * 条目分组默认关闭（`entryGroupsEnabled === true` 才算开）。这一整个子图有 3 万行左右，
 * 以前是在 `index.js` 顶层静态 import 的 —— 即使功能关着，模块体也会被求值。
 * 现在全仓库只静态引用本文件；本文件**只允许声明**：常量、函数、闭包变量，没有任何顶层副作用。
 *
 * - `getEntryGroupingApi()`：同步读已加载的 API（未加载 → `null`，调用方按"功能未启用/不可用"处理）；
 * - `loadEntryGroupingApi()`：首次调用时并发 `import()` 整条链，之后复用同一个 Promise。
 *
 * 注意：ESM 一旦求值就不能卸载，所以"关掉功能"= 不安装 + 逐个 `uninstall/stop` 回收，
 * 不是"把模块从内存里赶走"；零痕迹靠的是各模块的安装/卸载成对（见 AGENTS §12 第 3 条）。
 */

/** 功能开关判定（显式屏蔽语义：只认 `=== true`）。 */
export function isEntryGroupingEnabledSetting(settings) {
    return settings?.entryGroupsEnabled === true;
}

/** @type {{ lifecycle: any, gate: any, panel: any, host: any, nativeEntryPoint: any } | null} */
let _api = null;
/** @type {Promise<any> | null} */
let _pending = null;

/** 已加载则返回 API，否则返回 null（同步，供渲染期判可用性）。 */
export function getEntryGroupingApi() {
    return _api;
}

/** 首次调用时加载整条条目分组子图；并发调用共享同一个 Promise。 */
export async function loadEntryGroupingApi() {
    if (_api) return _api;
    if (_pending) return _pending;
    _pending = (async () => {
        const [lifecycle, gate, panel, host, nativeEntryPoint] = await Promise.all([
            import('./lifecycle.js'),
            import('./feature-gate.js'),
            import('./panel.js'),
            import('./host.js'),
            import('./native-entry-point.js'),
        ]);
        _api = { lifecycle, gate, panel, host, nativeEntryPoint };
        return _api;
    })();
    return _pending;
}
