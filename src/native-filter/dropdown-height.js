/**
 * 250-fitlock / W1+W7：下拉高度的**唯一公式**（纯函数，无 DOM）。
 *
 * 规则（AGENTS §0 R1 / W7）：
 *   - 「全部」视图：px 恒为 rowH × N + 3（展开/收起不改变框高）；
 *   - 单组胶囊 / 搜索：px = min(N 行, contentH + 2)；
 *   - 只要可视空间 ≥ minPx，px 不得小于 minPx（宁可出滚动条，不许压成两行）；
 *   - 容器/视口只做上限夹取，绝不参与"估算内容"。
 *
 * @param {object} input
 * @param {'all'|'single'|'search'} input.view
 * @param {number} input.rowH
 * @param {number} input.N
 * @param {number} [input.contentH]
 * @param {number} [input.capPx]
 * @param {number} [input.hostSpaceH] 与本次写入无关的可视空间（opener 底边到视口底）
 * @returns {{ px:number, formulaPx:number, minPx:number, mode:string, pxFloorApplied:boolean, clamped:boolean }}
 */
export function computeDropdownHeight({ view = 'all', rowH = 32, N = 8, contentH = 0, capPx = 480, hostSpaceH = 0 } = {}) {
    const safeRowH = Math.max(1, Math.round(Number(rowH) || 0));
    const safeN = Math.max(1, Math.round(Number(N) || 0));
    // R16：余量 ≥6px，保证第 N 行整行可见、第 N+1 行不露出。
    const slack = Math.max(6, Math.ceil(safeRowH * 0.2));
    const minPx = safeRowH * safeN + slack;
    const fit = Math.max(0, Math.ceil(Number(contentH) || 0)) + 2;
    const isAll = view === 'all';
    const formulaPx = isAll ? minPx : Math.min(minPx, fit);
    const cap = Math.max(1, Number(capPx) || 480);
    const host = Number(hostSpaceH) > 0 ? Math.max(1, Number(hostSpaceH)) : Infinity;
    let px = Math.min(formulaPx, cap, host);
    // 可视空间够就必须给满 minPx（W1-②，仅「全部」视图；单组/搜索按 R1 允许内容适配）。
    if (isAll && host >= minPx && cap >= minPx) px = Math.max(px, minPx);
    px = Math.max(1, Math.round(px));
    return {
        px,
        formulaPx: Math.round(formulaPx),
        minPx,
        mode: isAll ? 'n-bars' : (fit >= minPx ? 'n-bars' : 'fit'),
        // 「全部」视图本身就是 minPx；单组/搜索被抬到 minPx 时也记 true（A 的验收列）。
        pxFloorApplied: px >= minPx && (isAll || formulaPx < minPx) && px >= minPx,
        clamped: px < Math.round(formulaPx),
    };
}

/** 连点稳定度（W7）：px 极差。 */
export function pxSpread(values = []) {
    const nums = values.map((v) => Number(v)).filter((v) => Number.isFinite(v));
    if (nums.length < 2) return 0;
    return Math.max(...nums) - Math.min(...nums);
}
