/**
 * 诊断用的"最近一次统计"寄存器（只有数字与枚举，绝不存书名/角色名/正文）。
 *
 * 为什么需要它：很多 bug 是"某个动作刚做过就出问题"，而诊断是在之后才导出的。
 * 把每个关键动作的关键数字记下来（扫描了多少本、命中多少、开了几页、弹窗多大、节选成功几条……），
 * 导出时就能对上号，不需要用户复述过程。
 */

const STATS = {
    /** @type {null | { queryLen: number, scanned: number, total: number, hitBooks: number, hits: number, capped: boolean, pages: number }} */
    search: null,
    /** @type {null | { owners: number, chats: number, snippets: number, opened: boolean, failed: boolean }} */
    chat: null,
    /** @type {Array<{ cls: string, w: number, h: number, x: number, y: number }>} */
    modals: [],
};

/**
 * @param {'search'|'chat'|'modals'} key
 * @param {any} value
 */
export function noteDiagStat(key, value) {
    try {
        if (!(key in STATS)) return;
        STATS[key] = value;
    } catch { /* ignore */ }
}

/** @returns {typeof STATS} */
export function readDiagStats() {
    try {
        return STATS;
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
        STATS.modals = list;
        return list;
    } catch {
        return [];
    }
}

/**
 * 启动耗时打点（纯数字，毫秒）。
 * 用途：真机上量"静态 import 图 + 样式表"到底花了多少 —— 桌面浏览器看不出来，手机 WebView 才显形。
 * `boot` = 模块体求值完毕、进入 boot()；`ready` = init() 跑完（含条目分组/悬浮球按需加载）。
 */
const MARKS = {};

export function noteStartupMark(name) {
    try {
        const now = globalThis.performance?.now?.();
        if (typeof now === 'number') MARKS[String(name)] = Math.round(now);
    } catch { /* ignore */ }
}

export function readStartupMarks() {
    const marks = { ...MARKS };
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
