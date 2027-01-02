/**
 * 崩溃面包屑：把最近发生的关键动作记进**内存环形缓冲**（最多 30 条）。
 *
 * 为什么要落盘：TauriTavern / iOS 上的闪退是**整个 webview 消失**，内存里的调试状态一起没了，
 * 重开以后我们什么都看不到。把最后几步动作持久化，重开后打开诊断（设置 → 诊断）就能把"崩之前在干什么"带出来。
 *
 * 但"永远都写"违反 AGENTS §12（关掉的功能零痕迹、不许无开关的 localStorage 读写），
 * 所以（用户 2026-11-30 批准方案 A）：
 *   - **默认只进内存**，不读也不写 localStorage；
 *   - 只有"用户显式配了 `diagnosticUploadUrl`"或"本会话点过一次上传详细诊断"之后，
 *     才允许落盘（`setCrumbsPersistence(true)`）；
 *   - 落盘时 200 ms 内的多条合并成一次写（突发只写一次），单条 ≤ 120 字，
 *     只存动作名与计数，**不存书名 / 角色名 / 正文**；
 *   - 任何异常都吞掉，绝不影响主流程。
 *
 * 取舍（用户已认可）：刷新/重开时若从未开启过诊断，则拿不到上一次会话的面包屑。
 */

const KEY = 'wbo:crumbs:v1';
const MAX = 30;
/** 已开启落盘时的写合并窗口（毫秒）。 */
const WRITE_GAP_MS = 200;

/** @type {Array<{ t: number, m: string }> | null} */
let _buffer = null;
/** 是否允许落盘。默认 **false**：不读也不写 storage。 */
let _persistenceEnabled = false;
let _lastWriteAt = 0;
/** @type {ReturnType<typeof setTimeout> | null} */
let _pendingFlush = null;

function storage() {
    try {
        return globalThis.localStorage || null;
    } catch {
        return null;
    }
}

function load() {
    if (_buffer) return _buffer;
    _buffer = [];
    // 关着落盘时**不读** storage（AGENTS §12：没有开关的读写都算违规）。
    if (!_persistenceEnabled) return _buffer;
    try {
        const raw = storage()?.getItem(KEY);
        if (!raw) return _buffer;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            // 兼容早期版本：可能存的是字符串数组而不是 {t,m}。
            _buffer = parsed
                .map((item) => (typeof item === 'string' ? { t: 0, m: item } : item))
                .filter((item) => item && typeof item.m === 'string')
                .slice(-MAX)
                .map((item) => ({ t: Number(item.t) || 0, m: String(item.m).slice(0, 120) }));
        }
    } catch { /* ignore */ }
    return _buffer;
}

function writeNow() {
    if (!_persistenceEnabled) return;
    try {
        storage()?.setItem(KEY, JSON.stringify(load()));
        _lastWriteAt = Date.now();
    } catch { /* 配额满 / 隐私模式：静默放弃 */ }
}

/** 立即落盘（测试与 `onDisable` 用；关闭状态下什么都不做）。 */
export function flushCrumbs() {
    if (_pendingFlush !== null) {
        clearTimeout(_pendingFlush);
        _pendingFlush = null;
    }
    writeNow();
}

function scheduleWrite() {
    if (!_persistenceEnabled) return;
    const since = Date.now() - _lastWriteAt;
    if (since >= WRITE_GAP_MS) {
        writeNow();
        return;
    }
    if (_pendingFlush !== null) return;
    _pendingFlush = setTimeout(() => {
        _pendingFlush = null;
        writeNow();
    }, WRITE_GAP_MS - since);
}

/**
 * 打开/关闭面包屑落盘（幂等）。
 * 用户显式配了诊断上传地址、或本会话点过一次上传时调用 `true`；`onDisable` 里调 `false`。
 * @param {boolean} enabled
 */
export function setCrumbsPersistence(enabled) {
    const next = Boolean(enabled);
    if (!next && _pendingFlush !== null) {
        clearTimeout(_pendingFlush);
        _pendingFlush = null;
    }
    if (next === _persistenceEnabled) {
        if (next) scheduleWrite();
        return;
    }
    _persistenceEnabled = next;
    if (next) {
        // 开启时只读一次已有内容（接着上一条会话的尾巴写），随后立即落一次当前缓冲。
        load();
        scheduleWrite();
    }
}

/** @returns {boolean} 当前是否落盘 */
export function isCrumbsPersistenceEnabled() {
    return _persistenceEnabled;
}

/**
 * 记一条面包屑。
 * @param {string} message 动作名（不要带书名/正文）
 */
export function pushCrumb(message) {
    try {
        const text = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (!text) return;
        const list = load();
        list.push({ t: Date.now(), m: text });
        if (list.length > MAX) list.splice(0, list.length - MAX);
        scheduleWrite();
    } catch { /* ignore */ }
}

/**
 * 读出面包屑（时间戳转成相对秒数，报告里更好读）。
 * @returns {string[]}
 */
export function readCrumbs() {
    try {
        const list = load();
        const last = list.length ? list[0].t : 0;
        return list.map((item) => {
            const at = item.t ? new Date(item.t) : null;
            const rel = last && item.t ? Math.round((item.t - last) / 1000) : 0;
            const stamp = at ? at.toTimeString().slice(0, 8) : '--:--:--';
            return `${stamp}${rel ? `+${rel}s` : ''} ${item.m}`;
        });
    } catch {
        return [];
    }
}

/** 清空（设置里的"清空诊断痕迹"或测试用）。只在允许落盘时碰 storage。 */
export function clearCrumbs() {
    _buffer = [];
    if (_pendingFlush !== null) {
        clearTimeout(_pendingFlush);
        _pendingFlush = null;
    }
    if (!_persistenceEnabled) return;
    try { storage()?.removeItem(KEY); } catch { /* ignore */ }
}

/** 测试用：把模块状态恢复到"刚加载"的样子。 */
export function __resetCrumbsForTest() {
    _buffer = null;
    _persistenceEnabled = false;
    _lastWriteAt = 0;
    if (_pendingFlush !== null) {
        clearTimeout(_pendingFlush);
        _pendingFlush = null;
    }
}

/**
 * 诊断用的"最近一次统计"寄存器（只有数字与枚举，绝不存书名/角色名/正文）。
 *
 * 为什么需要它：很多 bug 是"某个动作刚做过就出问题"，而诊断是在之后才导出的。
 * 把每个关键动作的关键数字记下来（扫描了多少本、命中多少、开了几页、弹窗多大、节选成功几条……），
 * 导出时就能对上号，不需要用户复述过程。
 */

let stats;
function diagnosticStats() {
    return stats ??= {
        /** @type {null | { queryLen: number, scanned: number, total: number, hitBooks: number, hits: number, capped: boolean, pages: number }} */
        search: null,
        /** @type {null | { owners: number, chats: number, snippets: number, opened: boolean, failed: boolean }} */
        chat: null,
        /** @type {Array<{ cls: string, w: number, h: number, x: number, y: number }>} */
        modals: [],
    };
}

/**
 * @param {'search'|'chat'|'modals'} key
 * @param {any} value
 */
export function noteDiagStat(key, value) {
    try {
        if (!isDiagnosticCaptureEnabled()) return;
        const STATS = diagnosticStats();
        if (!(key in STATS)) return;
        STATS[key] = value;
    } catch { /* ignore */ }
}

/** @returns {ReturnType<typeof diagnosticStats>} */
export function readDiagStats() {
    try {
        return diagnosticStats();
    } catch {
        return { search: null, chat: null, modals: [] };
    }
}

/**
 * 记一次"当前打开的插件窗口"的几何（用于排查"位置不对/大小不对"）。
 * @param {Element | null} root
 */
export function noteModalGeometry(root = globalThis.document) {
    try {
        const doc = root || globalThis.document;
        const list = [...doc.querySelectorAll('.wbo-modal, .wbo-gm-floating-panel, .wbo-vis-popover')]
            .filter((el) => el instanceof HTMLElement && el.getClientRects().length > 0)
            .slice(0, 4)
            .map((el) => {
                const rect = el.getBoundingClientRect();
                return {
                    cls: String(el.className || '').split(/\s+/).filter((name) => /^wbo-/.test(name)).slice(0, 3).join('.'),
                    w: Math.round(rect.width),
                    h: Math.round(rect.height),
                    x: Math.round(rect.left),
                    y: Math.round(rect.top),
                };
            });
        diagnosticStats().modals = list;
        return list;
    } catch {
        return [];
    }
}

/**
 * 启动耗时打点（纯数字，毫秒）。
 * 用途：真机上量"静态 import 图 + 样式表"到底花了多少 —— 桌面浏览器看不出来，手机 WebView 才显形。
 */
let marksByName;

export function noteStartupMark(name) {
    try {
        const now = globalThis.performance?.now?.();
        if (isDiagnosticCaptureEnabled() && typeof now === 'number') (marksByName ??= {})[String(name)] = Math.round(now);
    } catch { /* ignore */ }
}

export function readStartupMarks() {
    const marks = { ...marksByName };
    const boot = marks.boot ?? null;
    const ready = marks.ready ?? null;
    let styleSheets = -1;
    try {
        styleSheets = [...(globalThis.document?.styleSheets || [])]
            .filter((sheet) => String(sheet.href || '').includes('worldbook-organizer')).length;
    } catch { /* ignore */ }
    return {
        ...marks,
        bootToReady: boot !== null && ready !== null ? ready - boot : null,
        styleSheets,
    };
}

/** localStorage 里属于我们的键（名字 + 体积），排查配额问题用。 */
export function readStorageFootprint() {
    try {
        const storage = globalThis.localStorage;
        if (!storage) return { keys: 0, kb: 0, names: [] };
        let total = 0;
        const names = [];
        for (let index = 0; index < storage.length; index += 1) {
            const key = storage.key(index) || '';
            if (!/^wbo[:\-_.]/i.test(key) && !/worldbook[-_]?organizer/i.test(key)) continue;
            const value = storage.getItem(key) || '';
            total += key.length + value.length;
            names.push(key);
        }
        return { keys: names.length, kb: Math.round(total / 102.4) / 10, names: names.slice(0, 8) };
    } catch {
        return { keys: 0, kb: 0, names: [] };
    }
}

// Each capture owns one signal. Imports may finish after OFF or even a new ON.
// WHY: Checking only the current boolean would revive listeners from an old session.
let explicitCapture = false;
let snapshotCapture = false;
let epoch = 0;
let session = null;
let refreshNative = null;
let reportApi = null;
let reportPromise = null;
const noop = () => {};

export function isDiagnosticCaptureEnabled() {
    return explicitCapture || snapshotCapture || globalThis.__WBO_DIAG_CAPTURE__ === true;
}

// The settings menu consumes strings synchronously. An explicit menu open or
// console request may load the report without starting background capture.
export function prepareDiagnosticReport() {
    reportPromise ??= import('../native-filter/diag-report.js').then(api => {
        reportApi = api;
        return api;
    }).catch(() => { reportPromise = null; return null; });
    return reportPromise;
}
// Existing menu actions read a synchronous string, including with native pickers off.
export function prepareDiagnosticMenu(menu) {
    if (reportApi) {
        window.wboBuildDiagnostic ??= reportApi.buildDiagnosticReport;
        return;
    }
    const buttons = menu.querySelectorAll('[data-diag]:enabled');
    for (const button of buttons) button.disabled = true;
    void prepareDiagnosticReport().then(api => {
        if (!menu.isConnected) return;
        if (api) window.wboBuildDiagnostic ??= api.buildDiagnosticReport;
        for (const button of buttons) button.disabled = false;
    });
}

export function getDiagnosticReport() {
    if (!reportApi) void prepareDiagnosticReport();
    return reportApi;
}
export function bindNativeDiagnosticRefresh(refresh) {
    refreshNative = refresh;
    refresh?.(session?.api?.native);
}

function syncCapture() {
    if (!isDiagnosticCaptureEnabled()) {
        if (!session) return;
        const old = session;
        session = null;
        ++epoch;
        stats = marksByName = null;
        old.controller.abort();
        refreshNative?.(null);
        old.api?.trace.clearDiagTraces();
        old.api?.drag.clearPanelDragDiagnostics();
        old.api?.native.clearNativeDiagnostics();
        return;
    }
    if (session) return session.ready;
    const generation = ++epoch;
    const current = { controller: new AbortController(), api: null, ready: null };
    session = current;
    current.ready = Promise.all([
        import('../diag-trace.js'), import('./panel-drag-diagnostics.js'),
        import('../native-filter/diagnostics.js'), import('../native-filter/picker-focus-diagnostics.js'),
        prepareDiagnosticReport(),
    ]).then(([trace, drag, native, focus, report]) => {
        if (generation !== epoch || !isDiagnosticCaptureEnabled()) return false;
        current.api = { trace, drag, native, focus };
        refreshNative?.(native);
        return Boolean(report);
    }).catch(() => {
        if (generation === epoch) {
            current.controller.abort();
            session = null;
            refreshNative?.(null);
        }
        return false;
    });
    return current.ready;
}
export function setDiagnosticCaptureEnabled(value) {
    explicitCapture = Boolean(value);
    return syncCapture();
}
export function setDiagnosticSnapshotEnabled(value) {
    snapshotCapture = Boolean(value);
    return syncCapture();
}
export function diagnosticSignal() {
    if (!isDiagnosticCaptureEnabled()) return null;
    if (!session) syncCapture();
    return session?.controller.signal;
}
function activeApi() {
    return diagnosticSignal() ? session.api : null;
}
export function clearDiagTraces() {
    session?.api?.trace.clearDiagTraces();
}
export function attachFoldGestureTrace(container, options) {
    const signal = diagnosticSignal();
    if (!signal || !container || options?.signal?.aborted) return noop;
    let dispose;
    let closed = false;
    const cleanup = () => {
        closed = true;
        dispose?.();
        signal.removeEventListener('abort', cleanup);
        options?.signal?.removeEventListener('abort', cleanup);
    };
    options?.signal?.addEventListener('abort', cleanup, { once: true });
    signal.addEventListener('abort', cleanup, { once: true });
    const attach = () => {
        if (!closed && !signal.aborted) dispose = activeApi()?.trace.attachFoldGestureTrace(container, options);
    };
    if (session.api) attach();
    else void session.ready.then(attach);
    return cleanup;
}
export function recordFoldTraceBranch(panel, details) {
    activeApi()?.trace.recordFoldTraceBranch(panel, details);
}
export function beginPanelDragDiagnostic(modal) {
    return activeApi()?.drag.beginPanelDragDiagnostic(modal, session.controller.signal);
}
export function attachEditorTrace(resultsList, selectEl, $) {
    return activeApi()?.native.attachEditorTrace(resultsList, selectEl, $, session.controller.signal);
}
export function beginPickerGesture(entry, action) {
    return activeApi()?.native.beginPickerGesture(entry, action);
}
export function pushDiagTrace(label) {
    activeApi()?.native.pushDiagTrace(label);
}
export function pushDiagAction(label) {
    activeApi()?.native.pushDiagAction(label);
}
export function snapshotNativeEntryState(stage) {
    activeApi()?.native.snapshotNativeEntryState(stage);
}
export function snapshotDiagStage(stage, host, reason) {
    activeApi()?.native.snapshotDiagStage(stage, host, reason);
}
export function recordStickyProbe(scope, list) {
    activeApi()?.native.recordStickyProbe(scope, list);
}
export function trackDiagEnvironment(enhancedActive) {
    activeApi()?.native.trackDiagEnvironment({ enhancedActive });
}
export function schedulePickerOpenFocus(source, pickerSignal, diagnostics, isMobile) {
    const signal = diagnosticSignal();
    if (!signal || pickerSignal?.aborted) return;
    const generation = epoch;
    const schedule = () => {
        if (generation !== epoch || pickerSignal?.aborted) return;
        activeApi()?.focus.schedulePickerOpenFocus(source, { signal, pickerSignal, diagnostics, isMobile });
    };
    if (session.api) schedule();
    else void session.ready.then(schedule);
}
export function recordDiagnosticCrumb(message) {
    if (isDiagnosticCaptureEnabled() || isCrumbsPersistenceEnabled()) pushCrumb(message);
}
export function recordDiagnosticStartupMark(name) {
    if (isDiagnosticCaptureEnabled()) noteStartupMark(name);
}
