/**
 * 248-squeeze / S12：世界书下拉的**唯一分组模型**。
 *
 * 主全局框、移动选择器、第三方框（以及测试里的序列化对比）都从这里取"块与胶囊"的顺序、
 * 标题文案与空态文案。适配层只负责把宿主的行映射成 `{ name, value, text }`，不许再写
 * 第二套排序/去重逻辑。
 *
 * 规则（与 AGENTS §0 / S9 / S12 / S16 对齐）：
 *   1. 「已开启的全局世界书」永远第一；「已收藏」第二；普通分组按用户设置；
 *      「未分组」永远最后。
 *   2. 一颗书只出现在一个块里：既收藏又挂载 → 只在全局块（头像计数仍在已收藏头）。
 *   3. 胶囊顺序与块顺序一致：全部 → ★ 已收藏 → 各普通分组。
 *   4. 空块必须给一句中性文案，绝不允许空 body。
 */

import { ACTIVE_GLOBALS_LABEL, groupLabel } from '../worldbook-labels.js';
import { orderSectionsForExternalDropdown } from '../core/settings.js';

export const ALL_PILL = '__all__';
// 与主全局框同一个块 id（ACTIVE_GLOBAL_SECTION_ID），序列化对比才能逐字相等。
export const GLOBALS_BLOCK = '__active_globals__';
export const PINNED_BLOCK = '__pinned__';
export const UNGROUPED_BLOCK = '__ungrouped__';

const PINNED_LABEL = '已收藏';
const PINNED_NOTE_SUFFIX = '本已全局，位于全局分组';

/**
 * @param {object} input
 * @param {string[]} input.names          行名（保持宿主顺序，用于块内排序与未分组兜底）
 * @param {(name:string)=>{groupId?:string, groupName?:string, isPinned?:boolean}|null} [input.metaFor]
 * @param {Set<string>} [input.mounted]   已挂载的全局世界书名
 * @param {Set<string>} [input.pinned]    收藏的书名（settings.pinnedBooks）
 * @param {Array<{id:string,name:string,books?:Array}>} [input.sections]  classification.orderedSections
 * @param {number} [input.pinnedTotal]    settings.pinnedBooks.length（可为 0）
 * @param {string} [input.activePill]
 */
export function buildDropdownModel({
    names = [],
    metaFor = () => null,
    mounted = new Set(),
    pinned = new Set(),
    sections = [],
    pinnedTotal = 0,
    activePill = ALL_PILL,
} = {}) {
    const orderedNames = [];
    const seen = new Set();
    for (const raw of names || []) {
        const name = String(raw ?? '').trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        orderedNames.push(name);
    }
    const meta = new Map(orderedNames.map((name) => [name, metaFor(name) || null]));
    const mountedNames = orderedNames.filter((name) => mounted.has(name));
    const pinnedNames = orderedNames.filter((name) => pinned.has(name) || Boolean(meta.get(name)?.isPinned));
    const pinnedSet = new Set(pinnedNames);
    const mountedPinned = pinnedNames.filter((name) => mounted.has(name));

    const orderedSections = orderSections(sections);

    const blocks = [];
    // 1) 已开启的全局世界书（第一个块，永远）
    blocks.push({
        id: GLOBALS_BLOCK,
        kind: 'globals',
        label: ACTIVE_GLOBALS_LABEL,
        names: mountedNames,
        count: mountedNames.length,
        emptyText: '暂无已开启的全局书',
        defaultCollapsed: true,
        order: 0,
    });
    // 2) 已收藏：既收藏又挂载的书留在全局块，头里只记数字 + 一句差集提示。
    const pinnedRows = pinnedNames.filter((name) => !mounted.has(name));
    blocks.push({
        id: PINNED_BLOCK,
        kind: 'pinned',
        label: PINNED_LABEL,
        names: pinnedRows,
        count: pinnedRows.length,
        note: mountedPinned.length > 0
            ? `${mountedPinned.length} ${PINNED_NOTE_SUFFIX}`
            : '',
        emptyText: '暂无其他收藏世界书',
        defaultCollapsed: true,
        order: 1,
    });
    // 3) 普通分组：按设置顺序；未分组最后。
    const grouped = new Map();
    const ungrouped = [];
    const knownSectionIds = new Set(orderedSections.map((section) => section.id));
    const groupIdOf = (name) => {
        const info = meta.get(name);
        const gid = String(info?.groupId || '').trim();
        return gid || UNGROUPED_BLOCK;
    };
    const totals = new Map();
    for (const name of orderedNames) {
        const gid = groupIdOf(name);
        totals.set(gid, (totals.get(gid) || 0) + 1);
    }
    for (const name of orderedNames) {
        const info = meta.get(name);
        if (mounted.has(name) || pinnedSet.has(name)) continue;
        const gid = groupIdOf(name);
        if (gid === UNGROUPED_BLOCK || !knownSectionIds.has(gid)) {
            ungrouped.push(name);
            continue;
        }
        if (!grouped.has(gid)) grouped.set(gid, []);
        grouped.get(gid).push(name);
    }
    for (const section of orderedSections) {
        if (section.id === UNGROUPED_BLOCK) continue;
        const rows = grouped.get(section.id) || [];
        groupsPush(blocks, section.id, section.name, rows, totals.get(section.id) || 0);
    }
    // 分类里没列出来的 gid（自定义组被删/顺序表过期）按发现顺序补在未分组之前。
    for (const [gid, rows] of grouped) {
        if (orderedSections.some((section) => section.id === gid)) continue;
        const sectionName = meta.get(rows[0])?.groupName || gid;
        groupsPush(blocks, gid, sectionName, rows, totals.get(gid) || rows.length);
    }
    blocks.push({
        id: UNGROUPED_BLOCK,
        kind: 'group',
        label: '未分组',
        names: ungrouped,
        count: ungrouped.length,
        total: totals.get(UNGROUPED_BLOCK) || ungrouped.length,
        emptyText: '该分组暂无世界书',
        defaultCollapsed: false,
        order: blocks.length,
    });

    const uniqueBlocks = dedupeBlocks(blocks);
    // 胶囊：全部 → 已收藏（有收藏时）→ 各普通分组（≥2 组或存在收藏时）。
    const pills = [{ id: ALL_PILL, label: '全部', count: orderedNames.length }];
    const pinnedCount = Math.max(pinnedTotal || 0, pinnedNames.length);
    if (pinnedCount > 0 || activePill === PINNED_BLOCK) pills.push({ id: PINNED_BLOCK, label: `${PINNED_LABEL} ${pinnedCount}`, count: pinnedCount });
    const groupSectionBlocks = uniqueBlocks.filter((block) => block.kind === 'group' && block.id !== UNGROUPED_BLOCK);
    const ungroupedBlocks = uniqueBlocks.filter((block) => block.id === UNGROUPED_BLOCK && block.names.length > 0);
    const showGroupPills = groupSectionBlocks.length >= 2 || pinnedCount > 0;
    if (showGroupPills) {
        for (const block of [...groupSectionBlocks, ...ungroupedBlocks]) {
            // 胶囊计数与主全局框一致：该分组**全部**书数（含已挂载/已收藏），不是块内行数。
            const total = Number(block.total ?? block.count) || 0;
            if (total <= 0) continue;
            pills.push({ id: block.id, label: `${block.label} ${total}`, count: total });
        }
    }
    return {
        activePill,
        names: orderedNames,
        meta,
        mounted: new Set(mountedNames),
        pinned: pinnedSet,
        mountedPinned,
        pinnedCount,
        pills,
        blocks: uniqueBlocks,
    };
}

function groupsPush(blocks, id, name, rows, total = 0) {
    if (!id) return;
    blocks.push({
        id,
        kind: 'group',
        label: groupLabel(id, String(name || id)),
        names: rows,
        count: rows.length,
        total,
        emptyText: '该分组暂无世界书',
        defaultCollapsed: false,
        order: blocks.length,
    });
}

function dedupeBlocks(blocks) {
    const seen = new Set();
    return blocks.filter((block) => {
        if (!block || !block.id || seen.has(block.id)) return false;
        seen.add(block.id);
        return true;
    });
}

function orderSections(sections) {
    const list = Array.isArray(sections) ? sections.filter(Boolean) : [];
    const ordered = orderSectionsForExternalDropdown(list) || list;
    // 未分组永远最后（orderSectionsForExternalDropdown 已保证；这里再兜一次，防止上游换了实现）。
    return [...ordered].sort((a, b) => {
        const ua = a.id === UNGROUPED_BLOCK ? 1 : 0;
        const ub = b.id === UNGROUPED_BLOCK ? 1 : 0;
        return ua - ub;
    });
}

/**
 * 块 → 是否需要渲染（空块规则）：
 *   - 全局块 / 已收藏块：有内容，或者需要展示空态/差集说明 → 渲染；
 *   - 普通分组：只有真的行才渲染（主全局框与第三方框一致）。
 */
export function shouldRenderBlock(block, { activePill = ALL_PILL } = {}) {
    if (!block) return false;
    if (activePill === ALL_PILL) {
        if (block.kind === 'globals') return block.names.length > 0;
        if (block.kind === 'pinned') return block.count > 0 || Boolean(block.note);
        return block.names.length > 0;
    }
    if (activePill === PINNED_BLOCK) return block.kind === 'globals' ? block.names.length > 0 : block.kind === 'pinned';
    if (block.kind === 'globals') return block.names.length > 0;
    return block.id === activePill;
}

/**
 * 把下拉结构序列化成可比较的字符串（两个框的验收方式，S12）。
 * @param {{pills?:Array<{label?:string}>, heads?:Array<{id:string,text:string,collapsed?:boolean}>, empty?:string[]}} input
 */
export function serializeDropdownStructure({ pills = [], heads = [], empty = [] } = {}) {
    return JSON.stringify({
        pills: pills.map((pill) => String(pill?.label ?? pill ?? '').trim()),
        heads: heads.map((head) => ({
            id: String(head?.id || ''),
            text: String(head?.text || '').trim(),
            collapsed: Boolean(head?.collapsed),
        })),
        empty: empty.map((text) => String(text || '').trim()),
    });
}
