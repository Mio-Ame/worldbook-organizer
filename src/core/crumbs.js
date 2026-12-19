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
