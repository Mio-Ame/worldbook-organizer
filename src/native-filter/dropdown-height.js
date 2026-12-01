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
export function computeDropdownHeight({ view = 'all', rowH = 32, N = 8, contentH = 0, capPx = 480, hostSpaceH = 0, rowHeights = null, collapsed = false } = {}) {
    const safeRowH = Math.max(1, Math.round(Number(rowH) || 0));
    const safeN = Math.max(1, Math.round(Number(N) || 0));
    const slack = Math.max(6, Math.ceil(safeRowH * 0.2));
    const heights = Array.isArray(rowHeights) ? rowHeights.map((h) => Math.max(0, Number(h) || 0)) : [];
    // R16：展开态 = 前 N 行的**真实行高逐行累加** + 余量（分组行 32 与书行 36 混排必须逐行加）。
    const sumHeights = heights.length
        ? heights.slice(0, safeN).reduce((sum, h) => sum + h, 0)
        : safeRowH * safeN;
    // 内容不足 N 行时：已渲染行按真实高度、缺的行按 rowH 补齐（禁止整体退回 rowH×N）。
    const sumN = heights.length === 0
        ? safeRowH * safeN
        : (heights.length >= safeN ? sumHeights : sumHeights + (safeN - heights.length) * safeRowH);
    const cap = Math.max(1, Number(capPx) || 480);
    const host = Number(hostSpaceH) > 0 ? Math.max(1, Number(hostSpaceH)) : Infinity;
    if (view === 'all') {
        // AA1：上限、px、fitInputs.formulaPx 三处全部由 rowSum 派生，禁止再出现 rowH×N。
        const desired = Math.max(1, Math.min(Math.round(sumN + slack), cap));
        const maxPx = Math.max(1, Math.min(desired, host));
        const minPx = desired;
        const fit = Math.max(0, Math.ceil(Number(contentH) || 0)) + 2;
        const px = collapsed ? Math.max(1, Math.min(fit, maxPx)) : maxPx;
        return {
            px,
            formulaPx: desired,
            maxPx,
            minPx,
            rowSum: Math.round(sumN),
            slack,
            mode: collapsed && px < maxPx ? 'collapsed' : 'n-bars',
            pxFloorApplied: !collapsed && px >= desired,
            clamped: px < desired,
        };
    }
    const minPx = safeRowH * safeN + slack;
    const fit = Math.max(0, Math.ceil(Number(contentH) || 0)) + 2;
    const formulaPx = Math.min(minPx, fit);
    let px = Math.min(formulaPx, cap, host);
    if (host >= minPx && cap >= minPx) px = Math.max(px, Math.min(minPx, formulaPx));
    px = Math.max(1, Math.round(px));
    return {
        px,
        formulaPx: Math.round(formulaPx),
        maxPx: Math.round(Math.min(minPx, cap, host)),
        minPx,
        rowSum: Math.round(sumN),
        slack,
        mode: fit >= minPx ? 'n-bars' : 'fit',
        pxFloorApplied: px >= minPx && formulaPx < minPx && px >= minPx,
        clamped: px < Math.round(formulaPx),
    };
}

/** 连点稳定度（W7）：px 极差。 */
export function pxSpread(values = []) {
    const nums = values.map((v) => Number(v)).filter((v) => Number.isFinite(v));
    if (nums.length < 2) return 0;
    return Math.max(...nums) - Math.min(...nums);
}
