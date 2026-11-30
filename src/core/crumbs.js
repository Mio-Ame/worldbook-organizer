/**
 * 崩溃面包屑：把最近发生的关键动作写进 localStorage（环形缓冲，最多 30 条）。
 *
 * 为什么要落盘：TauriTavern / iOS 上的闪退是**整个 webview 消失**，内存里的调试状态一起没了，
 * 重开以后我们什么都看不到。把最后几步动作持久化，重开后打开诊断（设置 → 诊断）就能把"崩之前在干什么"带出来。
 *
 * 约束（AGENTS §12 的反面：这个模块允许写 localStorage，但必须极小、永不抛错）：
 *   - 单条 ≤ 120 字，只存动作名与计数，**不存书名 / 角色名 / 正文**；
 *   - 任何异常都吞掉，绝不影响主流程；
 *   - 由 `teardown` 之外的调用方按需清空（设置里可加）。
 */

const KEY = 'wbo:crumbs:v1';
const MAX = 30;

/** @type {Array<{ t: number, m: string }>} */
let _buffer = null;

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

function persist() {
    try {
        storage()?.setItem(KEY, JSON.stringify(_buffer));
    } catch { /* 配额满 / 隐私模式：静默放弃 */ }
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
        persist();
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

/** 清空（设置里的"清空诊断痕迹"或测试用）。 */
export function clearCrumbs() {
    _buffer = [];
    try { storage()?.removeItem(KEY); } catch { /* ignore */ }
}
