/**
 * 第三方世界书下拉的"盲适配"分组器。
 *
 * 背景：有的世界书优化类扩展会把原生全局下拉整个换成自己的 DOM（不再走 Select2）。
 * 那时我们的胶囊/分组头没有宿主可插，用户看到的就是"全局那里不显示分组"。
 * 我们不能问用户要 DOM，也不该照抄别人的结构 —— 所以这里用**结构性启发式**：
 *   找到「看起来很像是世界书下拉」的容器 → 找到它的滚动列表 → 把列表里那些
 *   "文字正好等于某本世界书名字"的行按我们的分组归属补上小标题。
 *
 * 只做两件事：插入分组小标题、保持原有行的顺序与点击行为不变。
 * 不移动行、不代理点击、不改宿主数据。每次重算都是幂等的（先删自己的标题再插）。
 */

import { _latestClassification, _latestSettings } from '../native-filter.js';
import { orderSectionsForExternalDropdown } from '../core/settings.js';

/** 只按结构/语义猜，不写死任何第三方类名。 */
const CANDIDATE_ROOT_SELECTOR = [
    '[class*="-wi-global-selection"]',
    '[class*="-wi-global-selector"]',
    '[id*="-wi-global-selection"]',
    '[class*="-wi-global-dropdown"]',
].join(', ');

/** 246 M2: the vendor's self-built listbox (semantic fragments only; prefixes are opaque). */
const FOREIGN_DROPDOWN_SEL = '[class*="-wi-global-selector-dropdown"]';
const FOREIGN_OPTIONS_SEL = '[class*="-wi-global-selector-options"]';
const FOREIGN_ROW_SEL = '[class*="-wi-global-selector-option"]:not([class*="-wi-global-selector-options"]):not([class*="-wi-global-selector-search"])';
const FOREIGN_SEARCH_SEL = 'input[class*="-wi-global-selector-search"], [class*="-wi-global-selector-search-box"] input';
const FOREIGN_BAR_CLASS = 'wbo-foreign-dd-bar';
const FOREIGN_HIDDEN_CLASS = 'wbo-foreign-pill-hidden';
const FOREIGN_MAX_CANDIDATES = 4;

const HEAD_ATTR = 'data-wbo-foreign-head';
const THROTTLE_MS = 160;

export const _foreignGroupingStats = {
    roots: 0,
    rows: 0,
    matched: 0,
    heads: 0,
    bars: 0,
    pills: 0,
    activePill: '',
    listRows: 0,
    listChildren: 0,
    barParent: '',
    boxH: 0,
    barH: 0,
    optionsH: 0,
    headsOrder: [],
    duplicateHeads: 0,
    disabled: '',
    candidates: [],
    chosen: -1,
    reason: '',
    at: 0,
};

/** Per-list state; kept across idempotent refreshes and disposed when the list leaves the DOM. */
const _foreignStates = new Map();
let _refreshing = false;

let _timer = null;
let _installed = false;
let _lastSignature = '';

function normalizeText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
}

function isVisible(el) {
    try {
        return el instanceof HTMLElement && el.getClientRects().length > 0;
    } catch {
        return false;
    }
}

/** 这本书名字 → 分组归属（用的就是设置面板/普通下拉同一套分类）。 */
function nameLookup() {
    const map = new Map();
    try {
        const byName = _latestClassification?.byName;
        if (byName && typeof byName.forEach === 'function') {
            byName.forEach((meta, name) => {
                const key = normalizeText(name);
                if (key) map.set(key, meta);
            });
        }
    } catch { /* ignore */ }
    return map;
}

/**
 * 每个容器"行列表是谁"的短时缓存（AGENTS §25 / 卡顿 M4）。
 * 原来是每次按压都把 `[root, ...root.querySelectorAll('*')]` 逐个
 * `getClientRects()` + `getComputedStyle()` —— 200 行的容器就是 200+ 次强制布局。
 * 现在：① 只看两层（根 + 直接子元素），② 不调 `getComputedStyle`（用 scrollHeight/clientHeight
 * 与内联 overflowY 代替），③ 结果按容器缓存 250 ms。
 *
 * **缓存必须自带失效判据**（v2.35.214）：第三方脚本 rebuild 时会**整体换掉**行列表，
 * 只按 `root` 做 key 会让缓存命中一个已经脱离文档的旧 list，分组标题就注到了永远不显示的节点上。
 * 命中缓存时同时校验 `root.childElementCount` 与 `list.isConnected`；任一不符就重算。
 * @type {WeakMap<Element, { at: number, list: HTMLElement | null, rootCount: number }>}
 */
const _rowListCache = new WeakMap();
const ROW_LIST_TTL_MS = 250;

/**
 * 在容器里找"滚动列表"。判据：直接子元素 ≥3 且（可滚动 或 行高明显）。
 * @param {Element} root
 * @param {boolean} [force] 跳过缓存（缓存里的 list 已脱离文档时用）
 */
function findRowList(root, force = false) {
    const now = Date.now();
    const cached = force ? null : _rowListCache.get(root);
    if (cached
        && now - cached.at < ROW_LIST_TTL_MS
        && cached.rootCount === root.childElementCount
        && (cached.list === null || cached.list.isConnected)) {
        return cached.list;
    }
    let best = null;
    for (const el of [root, ...root.children]) {
        if (!(el instanceof HTMLElement)) continue;
        const count = el.children.length;
        if (count < 3) continue;
        let scrollable = false;
        try {
            scrollable = /(auto|scroll)/.test(el.style?.overflowY || '') || el.scrollHeight > el.clientHeight + 4;
        } catch { /* ignore */ }
        // 越深的列表越可能是"行容器"：可滚动优先，其余按子元素数量最多的一层取胜。
        const score = count + (scrollable ? 1000 : 0);
        if (!best || score > best.score) best = { el, score };
    }
    const list = best?.el || null;
    _rowListCache.set(root, { at: now, list, rootCount: root.childElementCount });
    return list;
}

/**
 * 面板内联块 ≠ 下拉（2026-11-30 真机实证）。
 *
 * 现象：第三方脚本在 `#WIMultiSelector` 里画了一条**内联的芯片条**（不是浮层），
 * 它的类名族同样命中我们的候选根，于是我们把「未分组 (1) / 用户分组 (2)」这类分组头
 * 插进了那条芯片条里 —— 用户看到的就是"分组清单挤进了世界书面板、退出下拉也不消失"。
 *
 * 判据只看结构，不认任何对端类名：
 *   - 根节点在世界书面板内部；且
 *   - 它到面板之间**没有任何 absolute/fixed 定位的祖先**（面板自己 fixed，不计入）。
 * 浮层一定会给自己或祖先定位（Select2 会把下拉挂到 body 并绝对定位），内联块不会。
 */
function isInlinePanelBlock(root) {
    const panel = document.getElementById('WorldInfo');
    if (!panel || !panel.contains(root)) return false;
    let node = root;
    while (node && node !== panel) {
        try {
            const pos = getComputedStyle(node).position;
            if (pos === 'absolute' || pos === 'fixed') return false; // 是浮层，允许分组
        } catch { /* ignore */ }
        node = node.parentElement;
    }
    // 注意：面板本身（#WorldInfo 抽屉）就是 position:fixed，所以**只能**看面板内部这一段祖先，
    // 一旦把面板算进去，所有内联块都会被误判成浮层（2026-11-30 实机踩过）。
    return true;
}

function clearHeads(list) {
    list.querySelectorAll(`[${HEAD_ATTR}="1"]`).forEach((head) => head.remove());
}

function isForeignRow(el) {
    return el instanceof HTMLElement && (el.matches(FOREIGN_ROW_SEL) || el.getAttribute('role') === 'option');
}

function foreignFrag(el) {
    return String(el.className || '').split(/\s+/).find((part) => /wi-global-selector/.test(part)) || '';
}

function findThirdPartyCandidates() {
    const lists = [];
    for (const list of document.querySelectorAll(FOREIGN_OPTIONS_SEL)) {
        if (!(list instanceof HTMLElement) || !isVisible(list)) continue;
        const rows = [...list.children].filter(isForeignRow);
        if (rows.length < 3) continue;
        const visibleRows = rows.filter(isVisible).length;
        if (visibleRows < 3) continue;
        lists.push({
            list,
            rows,
            root: list.closest(FOREIGN_DROPDOWN_SEL) || list.parentElement,
            score: visibleRows * 10 + rows.length,
            frag: foreignFrag(list),
        });
    }
    // A list nested in another candidate belongs to the outer one (trigger/chip wrappers often
    // contain another options-looking node); never count it twice.
    const filtered = lists.filter((candidate) => !lists.some((other) => other !== candidate && other.list.contains(candidate.list)));
    filtered.sort((a, b) => b.score - a.score);
    return filtered.slice(0, FOREIGN_MAX_CANDIDATES);
}

function disposeForeignState(state) {
    if (!state) return;
    try { state.observer?.disconnect(); } catch { /* ignore */ }
    try {
        if (state.search && state.onSearch) state.search.removeEventListener('input', state.onSearch);
    } catch { /* ignore */ }
    state.bar?.remove();
    state.list?.querySelectorAll(`[${HEAD_ATTR}="1"]`).forEach((head) => head.remove());
    state.list?.querySelectorAll(`.${FOREIGN_HIDDEN_CLASS}`).forEach((row) => row.classList.remove(FOREIGN_HIDDEN_CLASS));
}

function makeForeignBar(groups, active, onPick) {
    const bar = document.createElement('div');
    bar.className = `wbo-dd-filter-bar ${FOREIGN_BAR_CLASS}`;
    bar.setAttribute('data-wbo-foreign-bar', '1');
    bar.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Element && event.target.closest('.wbo-dd-pill')) event.preventDefault();
    }, true);
    const all = document.createElement('button');
    all.type = 'button';
    all.className = `wbo-dd-pill${active === '__all__' ? ' is-active' : ''}`;
    all.setAttribute('data-wbo-pill', '__all__');
    all.textContent = '全部';
    bar.append(all);
    for (const group of groups) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = `wbo-dd-pill${active === group.id ? ' is-active' : ''}`;
        pill.setAttribute('data-wbo-pill', group.id);
        pill.textContent = `${group.label} (${group.count})`;
        bar.append(pill);
    }
    bar.addEventListener('click', (event) => {
        const pill = event.target instanceof Element ? event.target.closest('[data-wbo-pill]') : null;
        if (!pill) return;
        event.preventDefault();
        event.stopPropagation();
        onPick(pill.getAttribute('data-wbo-pill') || '__all__');
    });
    return bar;
}

/**
 * Group one vendor listbox. Headings go inside `-options`; the pill bar sits between the search
 * box and the list. Only row visibility is changed; rows are never moved or clicked by proxy.
 */
function groupOneThirdPartyList(candidate, lookup) {
    const { list, rows } = candidate;
    const root = candidate.root || list.parentElement;
    if (!root || !list.isConnected) return { matched: 0, heads: 0, groups: 0, bars: 0, pills: 0 };
    const search = root.querySelector(FOREIGN_SEARCH_SEL);
    const searching = search instanceof HTMLInputElement && Boolean(search.value.trim());
    let state = _foreignStates.get(list);
    if (!state) {
        state = { list, root, active: '__all__', collapsed: new Set(), bar: null, heads: 0, sig: '', observer: null, search: null, onSearch: null, suspend: false };
        _foreignStates.set(list, state);
        state.observer = new MutationObserver(() => {
            if (state.suspend || _refreshing) return;
            scheduleForeignGrouping('foreign-list');
        });
        state.observer.observe(list, { childList: true });
    }
    if (state.search !== search) {
        try {
            if (state.search && state.onSearch) state.search.removeEventListener('input', state.onSearch);
        } catch { /* ignore */ }
        state.search = search;
        state.onSearch = () => scheduleForeignGrouping('foreign-search');
        if (search) search.addEventListener('input', state.onSearch);
    }
    const rowSig = `${rows.map((row) => normalizeText(row.textContent)).join('|')}::${searching ? '1' : '0'}::${state.active}`;
    if (!searching && state.sig === rowSig && state.bar?.isConnected) return {
        matched: 0, heads: state.heads, groups: 0, bars: 1, pills: state.bar.querySelectorAll('[data-wbo-pill]').length,
    };
    if (searching) {
        state.suspend = true;
        clearHeads(list);
        state.bar?.remove();
        state.bar = null;
        state.heads = 0;
        state.sig = 'searching';
        state.suspend = false;
        return { matched: 0, heads: 0, groups: 0, bars: 0, pills: 0 };
    }
    clearHeads(list);
    state.bar?.remove();
    state.bar = null;
    const entries = [];
    const textCache = new Map();
    const resolveMeta = (text) => {
        if (textCache.has(text)) return textCache.get(text);
        let meta = lookup.get(text);
        if (!meta && text.length <= 80) {
            for (const [name, candidateMeta] of lookup) {
                if (text === name || (text.startsWith(name) && text.length <= name.length + 6)) {
                    meta = candidateMeta;
                    break;
                }
            }
        }
        textCache.set(text, meta || null);
        return meta || null;
    };
    for (const row of rows) {
        const text = normalizeText(row.textContent);
        if (!text) continue;
        const meta = resolveMeta(text);
        entries.push({ row, meta, groupId: meta?.groupId || '' });
    }
    const matched = entries.filter((entry) => entry.meta);
    const distinct = new Set(matched.map((entry) => entry.groupId || '__ungrouped__'));
    if (matched.length < 3 || distinct.size < 2) {
        state.active = '__all__';
        state.sig = 'no-groups';
        return { matched: matched.length, heads: 0, groups: distinct.size, bars: 0, pills: 0 };
    }
    const groups = [...distinct].map((gid) => {
        const entry = matched.find((item) => (item.groupId || '__ungrouped__') === gid);
        return {
            id: gid,
            label: entry.meta.groupName || (gid === '__ungrouped__' ? '未分组' : gid),
            count: matched.filter((item) => (item.groupId || '__ungrouped__') === gid).length,
        };
    });
    // Filter only this list's rows. The active pill is per-list, never settings.
    const applyFilter = (active) => {
        state.active = active;
        if (active === '__all__') state.collapsed.clear();
        for (const entry of entries) {
            if (!entry.meta) continue;
            const gid = entry.groupId || '__ungrouped__';
            const collapsed = state.collapsed.has(gid);
            entry.row.classList.toggle(FOREIGN_HIDDEN_CLASS, active !== '__all__' && gid !== active || collapsed);
        }
        list.querySelectorAll(`[${HEAD_ATTR}="1"]`).forEach((head) => {
            const gid = head.getAttribute('data-wbo-dd-group') || '';
            const collapsed = state.collapsed.has(gid);
            head.classList.toggle('wbo-foreign-collapsed', collapsed);
            head.setAttribute('aria-expanded', String(!collapsed));
        });
        state.bar?.querySelectorAll('[data-wbo-pill]').forEach((pill) => {
            const on = pill.getAttribute('data-wbo-pill') === active;
            pill.classList.toggle('is-active', on);
            pill.setAttribute('aria-pressed', String(on));
        });
    };
    state.suspend = true;
    const bar = makeForeignBar(groups, state.active, (active) => applyFilter(active));
    if (list.parentElement) list.parentElement.insertBefore(bar, list);
    else root.append(bar);
    state.bar = bar;
    let heads = 0;
    const orderedSections = orderSectionsForExternalDropdown(_latestClassification?.orderedSections || []);
    const orderedIds = orderedSections.map((section) => section.id);
    const rank = (gid) => {
        const idx = orderedIds.indexOf(gid);
        if (gid === '__ungrouped__') return 100000;
        return idx >= 0 ? idx : 50000;
    };
    const orderedGroups = [...groups].sort((a, b) => rank(a.id) - rank(b.id));
    const firstRowByGroup = new Map();
    for (const entry of entries) {
        if (!entry.meta) continue;
        const gid = entry.groupId || '__ungrouped__';
        if (!firstRowByGroup.has(gid)) firstRowByGroup.set(gid, entry.row);
    }
    for (const group of orderedGroups) {
        const gid = group.id;
        const firstRow = firstRowByGroup.get(gid);
        if (!firstRow || !firstRow.isConnected) continue;
        const label = group.label || (gid === '__ungrouped__' ? '未分组' : gid);
        const head = document.createElement('div');
        head.setAttribute(HEAD_ATTR, '1');
        head.setAttribute('data-wbo-dd-group', gid);
        head.className = 'wbo-dd-group-head wbo-foreign-group-head';
        head.setAttribute('role', 'button');
        head.tabIndex = 0;
        head.textContent = `${label} (${group.count || 0})`;
        const toggleForeignHead = (event) => {
            event?.preventDefault?.();
            event?.stopPropagation?.();
            if (state.collapsed.has(gid)) state.collapsed.delete(gid);
            else state.collapsed.add(gid);
            applyFilter(state.active);
        };
        head.onclick = toggleForeignHead;
        styleHead(head);
        list.insertBefore(head, firstRow);
        heads += 1;
    }
    state.heads = heads;
    _foreignGroupingStats.headsOrder = orderedGroups.map((group) => group.id);
    _foreignGroupingStats.duplicateHeads = Math.max(0, orderedGroups.length - new Set(orderedGroups.map((group) => group.id)).size);
    state.sig = rowSig;
    state.suspend = false;
    applyFilter(state.active);
    // §47 H4: the vendor's listbox has its own fixed height; adding a bar/heads must not
    // squeeze the rows into a strip. Re-set the box height and let -options keep flexing.
    try {
        const rowH = Math.max(18, Math.round(rows[0]?.getBoundingClientRect().height || 24));
        let barH = Math.round(bar.getBoundingClientRect().height || 28);
        if (barH < 28) {
            bar.style.setProperty('min-height', '32px', 'important');
            barH = 32;
        }
        const headEls = [...list.querySelectorAll(`[${HEAD_ATTR}="1"]`)];
        const headH = headEls.length
            ? Math.round(headEls.reduce((sum, head) => sum + head.getBoundingClientRect().height, 0) / headEls.length)
            : 0;
        const cap = Math.round((globalThis.innerHeight || 800) * 0.58);
        const boxH = Math.min(cap, rowH * 6 + barH + headH * Math.max(1, headEls.length));
        const optionsH = Math.max(0, boxH - barH - headH * Math.max(1, headEls.length));
        if (root instanceof HTMLElement) {
            root.style.setProperty('min-height', `${boxH}px`, 'important');
            root.style.setProperty('max-height', `${boxH}px`, 'important');
            root.style.setProperty('height', `${boxH}px`, 'important');
        }
        list.style.setProperty('flex', '1 1 auto', 'important');
        list.style.setProperty('min-height', '0', 'important');
        _foreignGroupingStats.barH = barH;
        _foreignGroupingStats.boxH = boxH;
        _foreignGroupingStats.optionsH = optionsH;
        requestAnimationFrame(() => {
            try {
                _foreignGroupingStats.barH = Math.round(bar.getBoundingClientRect().height || barH);
                _foreignGroupingStats.boxH = Math.round(root?.getBoundingClientRect().height || boxH);
                _foreignGroupingStats.optionsH = Math.max(0, _foreignGroupingStats.boxH - _foreignGroupingStats.barH);
            } catch { /* ignore */ }
        });
    } catch { /* ignore */ }
    return { matched: matched.length, heads, groups: distinct.size, bars: 1, pills: groups.length + 1 };
}

function styleHead(head) {
    // 不依赖样式分片里的选择器（那是给 select2 的 li 用的），这里用最小内联样式保证
    // 在任何主题、任何浏览器（包括不支持 color-mix 的老 WebView）下都能看见。
    const surface = (() => {
        try {
            const host = document.body;
            const computed = getComputedStyle(host);
            return computed.getPropertyValue('--SmartThemeBlurTintColor').trim()
                || computed.backgroundColor
                || '#1f2229';
        } catch { return '#1f2229'; }
    })();
    head.style.cssText = [
        'display:block',
        'box-sizing:border-box',
        'width:100%',
        'padding:5px 8px',
        'margin:2px 0',
        'font-size:12px',
        'font-weight:600',
        'line-height:1.5',
        'border-radius:6px',
        'opacity:0.95',
        `background:${surface}`,
        'color:inherit',
        'pointer-events:none',
        'user-select:none',
    ].join(';');
}

/**
 * 给一个第三方容器补分组小标题。
 * @returns {{matched:number, heads:number, groups:number}}
 */
function groupOneRoot(root, lookup) {
    // 取到 list 后若已脱离文档 → 立刻**强制**重算一次（第三方 rebuild 的常见时序：
    // 旧列表先被 remove，新列表挂上去，中间恰好被我们的缓存命中）。
    let list = findRowList(root);
    if (list && !list.isConnected) list = findRowList(root, true);
    if (!list) return { matched: 0, heads: 0, groups: 0 };
    clearHeads(list);
    const rows = [...list.children].filter((el) => el instanceof HTMLElement && !el.hasAttribute(HEAD_ATTR));
    const entries = [];
    // 一次 refresh 内按"行文本"缓存归属：同一个书名（常常重复出现在多行）只查一次
    // `lookup` 的线性回退扫描（AGENTS §25：原来每行都可能扫完整张表 = O(行数×书数)）。
    const textCache = new Map();
    const resolveMeta = (text) => {
        if (textCache.has(text)) return textCache.get(text);
        let meta = lookup.get(text);
        if (!meta && text.length <= 80) {
            for (const [name, candidate] of lookup) {
                if (text === name || (text.startsWith(name) && text.length <= name.length + 6)) {
                    meta = candidate;
                    break;
                }
            }
        }
        textCache.set(text, meta || null);
        return meta || null;
    };
    for (const row of rows) {
        const text = normalizeText(row.textContent);
        if (!text) continue;
        // 行文字可能带计数/角标：先精确匹配，再允许"名字开头 + 少量后缀"。
        const meta = resolveMeta(text);
        entries.push({ row, meta, groupId: meta?.groupId || '' });
    }
    const matched = entries.filter((entry) => entry.meta);
    if (matched.length < 3) return { matched: matched.length, heads: 0, groups: 0 };
    const distinct = new Set(matched.map((entry) => entry.groupId || '__ungrouped__'));
    if (distinct.size < 2) return { matched: matched.length, heads: 0, groups: distinct.size };

    let heads = 0;
    let previous = '';
    for (const entry of entries) {
        if (!entry.meta) { previous = ''; continue; }
        const groupId = entry.groupId || '__ungrouped__';
        if (groupId === previous) continue;
        previous = groupId;
        const label = entry.meta.groupName || (groupId === '__ungrouped__' ? '未分组' : groupId);
        const head = document.createElement('div');
        head.setAttribute(HEAD_ATTR, '1');
        head.setAttribute('data-wbo-dd-group', groupId);
        head.className = 'wbo-dd-group-head wbo-foreign-group-head';
        head.setAttribute('role', 'presentation');
        head.textContent = `${label} (${matched.filter((item) => (item.groupId || '__ungrouped__') === groupId).length})`;
        styleHead(head);
        list.insertBefore(head, entry.row);
        heads += 1;
    }
    return { matched: matched.length, heads, groups: distinct.size };
}

/**
 * 重算所有第三方世界书下拉的分组标题。幂等、开销可控（只在结构变化后跑）。
 * @returns {typeof _foreignGroupingStats}
 */
export function refreshForeignGrouping() {
    _timer = null;
    // S13: until the third-party box reaches full parity with the primary global dropdown,
    // the only safe mode is OFF: no bar, no heads, no observers, no listener changes.
    if (_latestSettings?.foreignDropdownBar !== true) {
        teardownForeignGrouping();
        _foreignGroupingStats.disabled = 'not-parity';
        _foreignGroupingStats.reason = 'disabled';
        _foreignGroupingStats.bars = 0;
        _foreignGroupingStats.heads = 0;
        _foreignGroupingStats.pills = 0;
        return _foreignGroupingStats;
    }
    _foreignGroupingStats.disabled = '';
    _refreshing = true;
    try {
        const lookup = nameLookup();
        if (!lookup.size) {
            _foreignGroupingStats.reason = 'no-classification';
            return _foreignGroupingStats;
        }
        const candidates = findThirdPartyCandidates();
        // Drop state for lists that were rebuilt/removed by the vendor.
        for (const [list, state] of _foreignStates) {
            if (!list.isConnected) {
                disposeForeignState(state);
                _foreignStates.delete(list);
            }
        }
        let rows = 0;
        let matched = 0;
        let heads = 0;
        let bars = 0;
        let pills = 0;
        const chosen = [];
        if (candidates.length) {
            for (const candidate of candidates) {
                const result = groupOneThirdPartyList(candidate, lookup);
                chosen.push({
                    frag: candidate.frag,
                    rows: candidate.rows.length,
                    children: candidate.list.children.length,
                });
                matched += result.matched;
                heads += result.heads;
                bars += result.bars;
                pills += result.pills;
                rows += result.matched;
            }
            Object.assign(_foreignGroupingStats, {
                roots: candidates.length,
                rows,
                matched,
                heads,
                bars,
                pills,
                activePill: _foreignStates.get(candidates[0].list)?.active || '__all__',
                listRows: candidates[0].rows.length,
                listChildren: candidates[0].list.children.length,
                barParent: _foreignStates.get(candidates[0].list)?.bar?.parentElement?.className || '',
                boxH: _foreignGroupingStats.boxH || 0,
                barH: _foreignGroupingStats.barH || 0,
                optionsH: _foreignGroupingStats.optionsH || 0,
                candidates: chosen.slice(0, 4),
                chosen: 0,
                reason: heads ? 'grouped' : 'no-heads',
                at: Date.now(),
            });
            return _foreignGroupingStats;
        }
        // Legacy structural fallback (tests and other vendor shapes).
        const roots = [...document.querySelectorAll(CANDIDATE_ROOT_SELECTOR)].filter(isVisible).slice(0, 3);
        let skippedInline = 0;
        for (const root of roots) {
            if (isInlinePanelBlock(root)) {
                root.querySelectorAll(`[${HEAD_ATTR}="1"]`).forEach((head) => head.remove());
                skippedInline += 1;
                continue;
            }
            const result = groupOneRoot(root, lookup);
            matched += result.matched;
            heads += result.heads;
            rows += result.matched;
        }
        Object.assign(_foreignGroupingStats, {
            roots: roots.length,
            rows,
            matched,
            heads,
            bars: 0,
            pills: 0,
            activePill: '',
            listRows: 0,
            listChildren: 0,
            barParent: '',
            boxH: _foreignGroupingStats.boxH || 0,
            candidates: [],
            chosen: -1,
            reason: roots.length
                ? (skippedInline === roots.length ? `inline-skip:${skippedInline}` : (heads ? 'grouped' : 'no-heads'))
                : 'no-root',
            at: Date.now(),
        });
        return _foreignGroupingStats;
    } finally {
        _refreshing = false;
    }
}

/**
 * Throttled re-run. **故意不自己开 MutationObserver**：
 * 插件已经有好几个观察器盯着 body / 抽屉 / 两个 select，多开一个既增加抖动，
 * 也会打乱测试替身里"第 N 个观察器"的假设。改由既有入口（按键/点击、过滤后）触发。
 * @param {string} reason
 */
export function scheduleForeignGrouping(reason = '') {
    if (_latestSettings?.foreignDropdownBar !== true) {
        _foreignGroupingStats.disabled = 'not-parity';
        return;
    }
    if (_timer !== null) return;
    _timer = setTimeout(() => {
        _timer = null;
        // 真正的读（`isVisible` / `scrollHeight`）必须离开 pointerdown 同步段（AGENTS §3 红线），
        // 再进 rAF 执行（AGENTS §25）：按压后的这一帧先让浏览器把手势/滚动处理完。
        const run = () => {
            try { refreshForeignGrouping(); } catch { /* never break the page */ }
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
        else run();
    }, THROTTLE_MS);
    if (reason) _foreignGroupingStats.reason = `scheduled:${reason}`;
}

export function installForeignGroupingObserver() {
    if (_latestSettings?.foreignDropdownBar !== true) {
        _foreignGroupingStats.disabled = 'not-parity';
        return;
    }
    if (_installed) return;
    _installed = true;
    scheduleForeignGrouping('install');
}

export function teardownForeignGrouping() {
    _installed = false;
    if (_timer !== null) clearTimeout(_timer);
    _timer = null;
    _lastSignature = '';
    try {
        for (const [list, state] of _foreignStates) {
            disposeForeignState(state);
            _foreignStates.delete(list);
        }
    } catch { /* ignore */ }
    try {
        document.querySelectorAll(`[${HEAD_ATTR}="1"], .${FOREIGN_BAR_CLASS}`).forEach((head) => head.remove());
    } catch { /* ignore */ }
}

/** 分类签名：换了分组/改了可见性才需要重算。 */
export function foreignGroupingSignature() {
    try {
        const sections = _latestClassification?.orderedSections || [];
        return `${_latestSettings?.showCharBooks ? 1 : 0}|${sections.length}|${_latestClassification?.byName?.size || 0}`;
    } catch {
        return '';
    }
}

/** 供 applyAllNativeWorldFilters 之类的既有入口调用；避免重复计算。 */
export function refreshForeignGroupingIfNeeded() {
    const signature = foreignGroupingSignature();
    if (signature && signature === _lastSignature && _foreignGroupingStats.heads > 0) return _foreignGroupingStats;
    _lastSignature = signature;
    return refreshForeignGrouping();
}
