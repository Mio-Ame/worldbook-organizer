/**
 * 第三方世界书下拉的"盲适配"分组器（248-squeeze / S12 重写）。
 *
 * 背景：有的世界书优化类扩展会把原生全局下拉整个换成自己的 DOM（不走 Select2）。
 * 我们不知道它的类名（也不许写死），所以只用**结构**找容器与行；找到之后：
 *
 *   - **适配层**只做一件事：把它的每一行映射成 `{ row, name, value, text }`；
 *   - 分组模型（已开启的全局世界书 / ★ 已收藏 / 普通分组 / 未分组最后）、胶囊、
 *     标题折叠、空态文案全部来自 `dropdown-model.js`，与主全局框、移动选择器同源；
 *   - 行的顺序会被重排到各自标题下面（S9 明确允许；不删行、不改 value、不代理点击），
 *     但行内点击行为、data-value、宿主事件一律原样保留。
 *
 * 开关：`settings.foreignDropdownBar === true`（默认 true）。为 `false` 时**完全不碰**
 * 第三方 DOM（零副作用，AGENTS §12）。
 */

import { _latestClassification, _latestSettings, _diag, setDropdownGroupCollapsed } from '../native-filter.js';
import { getActiveGlobalWorldSet, saveSettings } from '../host.js';
import { allGroupsExpandLimit, orderSectionsForExternalDropdown } from '../core/settings.js';
import { computeDropdownHeight } from './dropdown-height.js';
import {
    ALL_PILL,
    GLOBALS_BLOCK,
    PINNED_BLOCK,
    buildDropdownModel,
    shouldRenderBlock,
} from './dropdown-model.js';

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
const FOREIGN_HEAD_CLASS = 'wbo-foreign-group-head';
const FOREIGN_EMPTY_CLASS = 'wbo-foreign-empty';
const FOREIGN_MAX_CANDIDATES = 4;

const HEAD_ATTR = 'data-wbo-foreign-head';
const EMPTY_ATTR = 'data-wbo-foreign-empty';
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
    emptyLines: [],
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
 * ① 只看两层（根 + 直接子元素），② 不调 `getComputedStyle`，③ 结果按容器缓存 250 ms。
 * 命中缓存时校验 `root.childElementCount` 与 `list.isConnected`。
 * @type {WeakMap<Element, { at: number, list: HTMLElement | null, rootCount: number }>}
 */
const _rowListCache = new WeakMap();
const ROW_LIST_TTL_MS = 250;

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
        const score = count + (scrollable ? 1000 : 0);
        if (!best || score > best.score) best = { el, score };
    }
    const list = best?.el || null;
    _rowListCache.set(root, { at: now, list, rootCount: root.childElementCount });
    return list;
}

/**
 * 面板内联块 ≠ 下拉（2026-11-30 真机实证）：根在 #WorldInfo 内、且到面板之间没有
 * absolute/fixed 祖先 → 内联芯片条，不接管。
 */
function isInlinePanelBlock(root) {
    const panel = document.getElementById('WorldInfo');
    if (!panel || !panel.contains(root)) return false;
    let node = root;
    while (node && node !== panel) {
        try {
            const pos = getComputedStyle(node).position;
            if (pos === 'absolute' || pos === 'fixed') return false;
        } catch { /* ignore */ }
        node = node.parentElement;
    }
    return true;
}

function clearForeignArtifacts(list) {
    list.querySelectorAll(`[${HEAD_ATTR}="1"], [${EMPTY_ATTR}="1"]`).forEach((el) => el.remove());
    list.querySelectorAll(`.${FOREIGN_HIDDEN_CLASS}`).forEach((row) => row.classList.remove(FOREIGN_HIDDEN_CLASS));
}

function isForeignRow(el) {
    return el instanceof HTMLElement
        && !el.hasAttribute(HEAD_ATTR)
        && !el.hasAttribute(EMPTY_ATTR)
        && (el.matches(FOREIGN_ROW_SEL) || el.getAttribute('role') === 'option' || el.classList.contains('row'));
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
    if (state.list) clearForeignArtifacts(state.list);
}

/** AC2：第三方行补上与主框同款的星标按钮（同一个类名/行为）。 */
function ensureForeignPin(row, name) {
    if (!(row instanceof HTMLElement) || !name) return;
    let button = row.querySelector('.wbo-s2-pin-btn');
    if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'wbo-s2-pin-btn';
        button.setAttribute('data-wbo-foreign-pin', '1');
        button.setAttribute('aria-label', '收藏');
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            try {
                const list = Array.isArray(_latestSettings.pinnedBooks) ? [..._latestSettings.pinnedBooks] : [];
                const at = list.indexOf(name);
                if (at >= 0) list.splice(at, 1);
                else list.push(name);
                _latestSettings.pinnedBooks = list;
                saveSettings();
                syncForeignPin(button, list.includes(name));
            } catch { /* ignore */ }
        });
        row.append(button);
    }
    syncForeignPin(button, Array.isArray(_latestSettings?.pinnedBooks) && _latestSettings.pinnedBooks.includes(name));
}

function syncForeignPin(button, pinned) {
    button.classList.toggle('is-pinned', Boolean(pinned));
    button.setAttribute('aria-pressed', String(Boolean(pinned)));
    button.setAttribute('title', pinned ? '取消收藏' : '收藏到已收藏');
}

function makeForeignBar(pills, active, onPick, onExpand = null) {
    const bar = document.createElement('div');
    bar.className = `wbo-dd-filter-bar ${FOREIGN_BAR_CLASS}`;
    bar.setAttribute('data-wbo-foreign-bar', '1');
    bar.style.setProperty('flex', '0 0 auto', 'important');
    bar.style.setProperty('min-height', '32px', 'important');
    bar.style.setProperty('overflow-x', 'auto', 'important');
    bar.style.setProperty('overflow-y', 'visible', 'important');
    bar.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Element && event.target.closest('.wbo-dd-pill')) event.preventDefault();
    }, true);
    for (const pill of pills) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `wbo-dd-pill${active === pill.id ? ' is-active' : ''}`;
        button.setAttribute('data-wbo-pill', pill.id);
        button.setAttribute('aria-pressed', String(active === pill.id));
        button.setAttribute('title', pill.label);
        button.textContent = pill.label;
        bar.append(button);
    }
    bar.addEventListener('click', (event) => {
        const pill = event.target instanceof Element ? event.target.closest('[data-wbo-pill]') : null;
        if (!pill) return;
        event.preventDefault();
        event.stopPropagation();
        onPick(pill.getAttribute('data-wbo-pill') || ALL_PILL);
    });
    // AC3：与主框同款的「展开全部分组」按钮。
    const expand = document.createElement('button');
    expand.type = 'button';
    expand.className = 'wbo-pill-expand-btn';
    expand.setAttribute('title', '展开全部分组');
    expand.setAttribute('aria-label', '展开全部分组');
    expand.textContent = '⇕';
    expand.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        onExpand?.();
    });
    bar.append(expand);
    return bar;
}

/** 标题也允许点击折叠（R3 补充）；不吞点击行。 */
function styleHead(head, collapsed) {
    const surface = (() => {
        try {
            const computed = getComputedStyle(document.body);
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
        'cursor:pointer',
        `background:${surface}`,
        'color:inherit',
        'user-select:none',
    ].join(';');
    head.className = `wbo-dd-group-head ${FOREIGN_HEAD_CLASS}${collapsed ? ' is-collapsed' : ''}`;
    head.setAttribute('role', 'button');
    head.tabIndex = 0;
    head.setAttribute('aria-expanded', String(!collapsed));
}

function styleEmpty(el) {
    el.style.cssText = [
        'display:block',
        'box-sizing:border-box',
        'width:100%',
        'padding:6px 8px',
        'margin:0',
        'font-size:12px',
        'line-height:1.5',
        'opacity:0.7',
        'pointer-events:none',
        'user-select:none',
    ].join(';');
    el.className = FOREIGN_EMPTY_CLASS;
    el.setAttribute(EMPTY_ATTR, '1');
}

/** 行 → { row, name, value, text }（唯一适配层）。 */
function mapForeignRow(row) {
    const value = String(
        row.dataset?.value
        || row.getAttribute('data-value')
        || row.getAttribute('data-wbo-world')
        || '',
    ).trim();
    const text = normalizeText(row.textContent);
    return { row, value, text, name: value || text };
}

function makeResolver(lookup) {
    const cache = new Map();
    return (name) => {
        if (cache.has(name)) return cache.get(name);
        let meta = lookup.get(name);
        if (!meta && name.length <= 80) {
            for (const [known, candidate] of lookup) {
                if (name === known || (name.startsWith(known) && name.length <= known.length + 6)) {
                    meta = candidate;
                    break;
                }
            }
        }
        cache.set(name, meta || null);
        return meta || null;
    };
}

function rowFoldKey(pill, blockId) {
    return `${pill}::${blockId}`;
}

/** 结构哈希（V5）：同一份模型喂给任何框，四个哈希必须一致。 */
function hashStructure(list) {
    const text = JSON.stringify(list);
    let hash = 5381;
    for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
    return String(hash >>> 0);
}

/** X4：用已缓存的状态重算四哈希（早退路径也能刷新，主框切换后立刻可比较）。 */
function refreshParityFor(state) {
    if (!state?.model || !state.list) return;
    const { list, model } = state;
    const blocks = (model.blocks || []).filter((block) => shouldRenderBlock(block, { activePill: state.active }));
    const parity = { foreign: {
        titles: hashStructure(blocks.map((block) => `${block.label} (${block.count})`)),
        pills: hashStructure(model.pills.map((pill) => pill.label)),
        folds: hashStructure(blocks.map((block) => `${block.id}:${isBlockCollapsed(state, state.active, block) ? 1 : 0}`)),
        emptyText: hashStructure([...list.querySelectorAll(`[${EMPTY_ATTR}="1"]`)].map((el) => el.textContent.trim())),
        controls: hashStructure({ pinBtn: true, checkbox: false, badges: false, plusN: false }),
    } };
    try {
        const mainResults = document.querySelector('.select2-dropdown .select2-results__options');
        const mainDropdown = mainResults?.closest('.select2-dropdown');
        if (mainResults && mainDropdown) {
            const mainHeads = [...mainResults.querySelectorAll('li.wbo-global-group-head')];
            const mainPills = [...mainDropdown.querySelectorAll('.wbo-global-dd-bar [data-wbo-pill], .wbo-dd-filter-bar [data-wbo-pill]')];
            parity.primary = {
                titles: hashStructure(mainHeads.map((el) => {
                    const label = el.getAttribute('data-wbo-group-label') || el.textContent.replace(/\s+/g, ' ').trim();
                    const count = el.getAttribute('data-wbo-group-count');
                    return count === null ? label : `${label} (${count})`;
                })),
                pills: hashStructure(mainPills.map((el) => el.textContent.replace(/\s+/g, ' ').trim())),
                folds: hashStructure(mainHeads.map((el) => `${el.getAttribute('data-wbo-dd-group')}:${el.getAttribute('aria-expanded') === 'false' ? 1 : 0}`)),
                emptyText: hashStructure([...mainResults.querySelectorAll('li.wbo-dd-empty')].map((el) => el.textContent.replace(/\s+/g, ' ').trim())),
                controls: hashStructure({ pinBtn: true, checkbox: false, badges: false, plusN: false }),
            };
            parity.equal = ['titles', 'pills', 'folds', 'emptyText', 'controls'].every((key) => parity.foreign[key] === parity.primary[key]);
        }
    } catch { /* diagnostic only */ }
    _foreignGroupingStats.parity = parity;
}

function isBlockCollapsed(state, pill, block) {
    const key = rowFoldKey(pill, block.id);
    if (state.fold.has(key)) return state.fold.get(key);
    return Boolean(block.defaultCollapsed);
}

/**
 * Group one vendor listbox. Headings and pills come from the shared model; rows are moved under
 * their heading (allowed by S9) but never removed or re-bound.
 */
function groupOneThirdPartyList(candidate, lookup) {
    const { list, rows } = candidate;
    const root = candidate.root || list.parentElement;
    if (!root || !list.isConnected) return { matched: 0, heads: 0, groups: 0, bars: 0, pills: 0 };
    const search = root.querySelector(FOREIGN_SEARCH_SEL);
    const searching = search instanceof HTMLInputElement && Boolean(search.value.trim());

    let state = _foreignStates.get(list);
    if (!state) {
        state = { list, root, active: ALL_PILL, fold: new Map(), bar: null, heads: 0, sig: '', observer: null, search: null, onSearch: null, suspend: false };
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

    const mapped = rows.map(mapForeignRow);
    const resolveMeta = makeResolver(lookup);
    // Y3：data-value 可能是内部 id；value 解析不到分类时改用行文本（含省略后的书名）再解析。
    for (const item of mapped) {
        if (resolveMeta(item.name)) continue;
        if (item.text && item.text !== item.name && resolveMeta(item.text)) {
            item.name = item.text;
            item.value = item.text;
        }
    }
    const names = mapped.map((item) => item.name);
    const mounted = getActiveGlobalWorldSet?.() || new Set();
    const pinned = new Set(Array.isArray(_latestSettings?.pinnedBooks) ? _latestSettings.pinnedBooks : []);
    const sections = orderSectionsForExternalDropdown(_latestClassification?.orderedSections || []);
    const model = buildDropdownModel({
        names,
        metaFor: (name) => resolveMeta(name),
        mounted,
        pinned,
        sections,
        pinnedTotal: pinned.size,
        activePill: state.active,
    });
    const matched = names.filter((name) => Boolean(resolveMeta(name))).length;
    const validPills = new Set(model.pills.map((pill) => pill.id));
    if (!validPills.has(state.active)) state.active = ALL_PILL;

    const rowSig = `${names.join('|')}::${searching ? '1' : '0'}::${state.active}::${matched}`;
    if (!searching && state.sig === rowSig && state.bar?.isConnected) {
        return {
            matched,
            heads: state.heads,
            groups: model.blocks.length,
            bars: 1,
            pills: state.bar.querySelectorAll('[data-wbo-pill]').length,
        };
    }

    state.suspend = true;
    clearForeignArtifacts(list);
    state.bar?.remove();
    state.bar = null;
    state.heads = 0;
    if (searching) {
        // 搜索态不分组：保持宿主自己的过滤结果，不插任何东西。
        state.sig = 'searching';
        state.suspend = false;
        return { matched: 0, heads: 0, groups: 0, bars: 0, pills: 0 };
    }

    const byName = new Map();
    for (const item of mapped) {
        if (!byName.has(item.name)) byName.set(item.name, []);
        byName.get(item.name).push(item);
    }
    const visibleRows = new Set();
    const blocks = model.blocks.filter((block) => shouldRenderBlock(block, { activePill: state.active }));
    const headsOrder = [];
    let heads = 0;
    const anchors = new Map();
    const appendAfter = (anchor, node) => {
        if (anchor && anchor.parentElement === list) anchor.insertAdjacentElement('afterend', node);
        else list.append(node);
    };
    let anchor = null;
    for (const block of blocks) {
        const collapsed = isBlockCollapsed(state, state.active, block);
        const head = document.createElement('div');
        head.setAttribute(HEAD_ATTR, '1');
        head.setAttribute('data-wbo-dd-group', block.id);
        head.setAttribute('data-wbo-group-id', block.id);
        head.setAttribute('data-wbo-group-label', block.label);
        head.setAttribute('data-wbo-group-count', String(block.count));
        head.textContent = `${block.label} (${block.count})`;
        // R3/Z2：标题必须是"看得见的折叠控件"，与主框同款（chevron + aria + is-collapsed）。
        const chevron = document.createElement('span');
        chevron.className = 'wbo-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.textContent = collapsed ? '▸' : '▾';
        head.prepend(chevron);
        head.setAttribute('title', '点击展开或折叠该分组');
        if (block.note) {
            const note = document.createElement('span');
            note.className = 'wbo-dd-group-note';
            note.textContent = block.note;
            head.append(note);
        }
        styleHead(head, collapsed);
        const toggle = (event) => {
            event?.preventDefault?.();
            event?.stopPropagation?.();
            const key = rowFoldKey(state.active, block.id);
            const nextCollapsed = !isBlockCollapsed(state, state.active, block);
            state.fold.set(key, nextCollapsed);
            // AB2：点击必须写进设置（foldKeys 要能看到），并落盘。
            try {
                setDropdownGroupCollapsed(block.id, nextCollapsed, {
                    isolated: Boolean(state.active && state.active !== ALL_PILL),
                    user: true,
                    activePill: state.active && state.active !== ALL_PILL ? state.active : '',
                });
            } catch { /* ignore */ }
            _foreignGroupingStats.fold = {
                ...(_foreignGroupingStats.fold || { hits: 0, misses: 0, lastLevel: 0, lastGid: '' }),
                hits: ((_foreignGroupingStats.fold?.hits) || 0) + 1,
                lastLevel: 1,
                lastGid: block.id,
            };
            // 只重算可见性：整表重建会被 rowSig 提前返回，折叠就"点了没反应"。
            applyForeignVisibility(state, state.model);
        };
        head.addEventListener('click', toggle);
        head.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') toggle(event);
        });
        appendAfter(anchor, head);
        anchor = head;
        headsOrder.push(block.id);
        heads += 1;
        const blockRows = [];
        for (const name of block.names) {
            for (const item of (byName.get(name) || [])) blockRows.push(item);
        }
        if (blockRows.length === 0) {
            const empty = document.createElement('div');
            styleEmpty(empty);
            empty.textContent = block.count > 0 ? block.emptyText : (block.kind === 'pinned' ? block.emptyText : block.emptyText);
            appendAfter(anchor, empty);
            anchor = empty;
        }
        for (const item of blockRows) {
            visibleRows.add(item.row);
            appendAfter(anchor, item.row);
            ensureForeignPin(item.row, item.name);
            anchor = item.row;
        }
    }
    // 归属不明的行：保持原顺序排在最后（不丢行、不改 value）。
    for (const item of mapped) {
        if (visibleRows.has(item.row)) continue;
        visibleRows.add(item.row);
        appendAfter(anchor, item.row);
        anchor = item.row;
    }
    state.heads = heads;
    state.model = model;
    state.blocks = blocks;

    const bar = makeForeignBar(model.pills, state.active, (pill) => {
        state.active = pill === state.active && pill !== ALL_PILL ? ALL_PILL : pill;
        state.sig = '';
        groupOneThirdPartyList(candidate, lookup);
    }, () => {
        // 一键展开当前视图全部分组。
        for (const block of model.blocks) state.fold.set(rowFoldKey(state.active, block.id), false);
        try {
            const map = { ...(_latestSettings.dropdownCollapsed || {}) };
            for (const block of model.blocks) map[block.id] = false;
            _latestSettings.dropdownCollapsed = map;
            saveSettings();
        } catch { /* ignore */ }
        applyForeignVisibility(state, model);
    });
    // AG2/AF0b：只挂进结果容器（.select2-results）；挂载前后宿主几何变化 >2px 就卸载回滚。
    const hostAnchor = document.querySelector('#world_editor_select');
    const hostRectBefore = hostAnchor instanceof HTMLElement ? hostAnchor.getBoundingClientRect() : null;
    const resultsHost = list.closest('.select2-results');
    if (resultsHost && resultsHost !== list) resultsHost.insertBefore(bar, resultsHost.firstChild);
    else list.prepend(bar);
    let reverted = 0;
    const hostRectAfter = hostAnchor instanceof HTMLElement ? hostAnchor.getBoundingClientRect() : null;
    if (hostRectBefore && hostRectAfter
        && (Math.abs(hostRectAfter.top - hostRectBefore.top) > 2 || Math.abs(hostRectAfter.width - hostRectBefore.width) > 2)) {
        bar.remove();
        reverted = 1;
    }
    const barParent = bar.parentElement;
    const barAttachOk = Boolean(barParent && (barParent.matches('.select2-results, .select2-results__options, .select2-dropdown, #wbo-mp-list') || barParent.id === 'wbo-mp-list'));
    _foreignGroupingStats.barAttachReverted = reverted;
    _foreignGroupingStats.barAttachOk = barAttachOk && reverted === 0;
    _foreignGroupingStats.barParentChain = (() => {
        const chain = [];
        let node = barParent;
        for (let i = 0; i < 3 && node; i += 1) {
            chain.push(node.id ? `#${node.id}` : (typeof node.className === 'string' && node.className ? `.${node.className.trim().split(/\s+/).slice(0, 2).join('.')}` : node.tagName?.toLowerCase() || ''));
            node = node.parentElement;
        }
        return chain;
    })();
    if (reverted) return { matched, heads, groups: model.blocks.length, bars: 0, pills: model.pills.length };
    state.bar = bar;

    applyForeignVisibility(state, model);
    state.sig = rowSig;
    state.suspend = false;

    _foreignGroupingStats.headsOrder = headsOrder;
    _foreignGroupingStats.duplicateHeads = Math.max(0, headsOrder.length - new Set(headsOrder).size);
    _foreignGroupingStats.emptyLines = [...list.querySelectorAll(`[${EMPTY_ATTR}="1"]`)].map((el) => el.textContent.trim());
    updateForeignParity(state, list, model, blocks);

function updateForeignParity(state, list, model, blocks) {
    const parity = { foreign: {
        titles: hashStructure(blocks.map((block) => `${block.label} (${block.count})`)),
        pills: hashStructure(model.pills.map((pill) => pill.label)),
        folds: hashStructure(blocks.map((block) => `${block.id}:${isBlockCollapsed(state, state.active, block) ? 1 : 0}`)),
        emptyText: hashStructure([...list.querySelectorAll(`[${EMPTY_ATTR}="1"]`)].map((el) => el.textContent.trim())),
        controls: hashStructure({ pinBtn: true, checkbox: false, badges: false, plusN: false }),
    } };
    try {
        const mainResults = document.querySelector('.select2-dropdown .select2-results__options');
        const mainDropdown = mainResults?.closest('.select2-dropdown');
        if (mainResults && mainDropdown) {
            const mainHeads = [...mainResults.querySelectorAll('li.wbo-global-group-head')];
            const mainPills = [...mainDropdown.querySelectorAll('.wbo-global-dd-bar [data-wbo-pill], .wbo-dd-filter-bar [data-wbo-pill]')];
            parity.primary = {
                titles: hashStructure(mainHeads.map((el) => {
                    const label = el.getAttribute('data-wbo-group-label') || el.textContent.replace(/\s+/g, ' ').trim();
                    const count = el.getAttribute('data-wbo-group-count');
                    return count === null ? label : `${label} (${count})`;
                })),
                pills: hashStructure(mainPills.map((el) => el.textContent.replace(/\s+/g, ' ').trim())),
                folds: hashStructure(mainHeads.map((el) => `${el.getAttribute('data-wbo-dd-group')}:${el.getAttribute('aria-expanded') === 'false' ? 1 : 0}`)),
                emptyText: hashStructure([...mainResults.querySelectorAll('li.wbo-dd-empty')].map((el) => el.textContent.replace(/\s+/g, ' ').trim())),
                controls: hashStructure({ pinBtn: true, checkbox: false, badges: false, plusN: false }),
            };
            parity.equal = ['titles', 'pills', 'folds', 'emptyText', 'controls'].every((key) => parity.foreign[key] === parity.primary[key]);
        }
    } catch { /* parity is diagnostic-only */ }
    if (!parity.primary && _diag?.primaryParity) {
        parity.primary = { ..._diag.primaryParity };
        parity.equal = ['titles', 'pills', 'folds', 'emptyText', 'controls'].every((key) => parity.foreign[key] === parity.primary[key]);
    }
    _foreignGroupingStats.parity = parity;
}

    // Z3：与主框共用同一条 R16 公式（前 N 个真实单元高度累加 + 余量）。
    try {
        const unitHeights = [...list.children]
            .filter((el) => el instanceof HTMLElement && el.getClientRects().length > 0)
            .map((el) => el.getBoundingClientRect().height);
        const rowH = Math.max(18, Math.round(rows[0]?.getBoundingClientRect().height || 24));
        let barH = Math.round(bar.getBoundingClientRect().height || 28);
        if (barH < 28) {
            bar.style.setProperty('min-height', '32px', 'important');
            barH = 32;
        }
        const N = allGroupsExpandLimit(_latestSettings, { mobile: false, tablet: false }) || 8;
        const cap = Math.round((globalThis.innerHeight || 800) * 0.58);
        const decided = computeDropdownHeight({
            view: 'all',
            rowH,
            N,
            contentH: list.scrollHeight,
            capPx: cap,
            hostSpaceH: (globalThis.innerHeight || 800) - 16,
            rowHeights: unitHeights,
            collapsed: false,
        });
        const listH = decided.px;
        const boxH = listH + barH;
        const optionsH = Math.max(0, boxH - 2);
        list.style.setProperty('height', `${listH}px`, 'important');
        list.style.setProperty('min-height', `${listH}px`, 'important');
        list.style.setProperty('max-height', `${listH}px`, 'important');
        if (root instanceof HTMLElement) {
            root.style.setProperty('min-height', `${boxH}px`, 'important');
            root.style.setProperty('max-height', `${boxH}px`, 'important');
            root.style.setProperty('height', `${boxH}px`, 'important');
        }
        list.style.setProperty('flex', '0 0 auto', 'important');
        list.style.setProperty('overflow-y', 'auto', 'important');
        _foreignGroupingStats.barH = barH;
        _foreignGroupingStats.boxH = boxH;
        _foreignGroupingStats.optionsH = optionsH;
        try {
            const trail = Array.isArray(_diag.heightTrail) ? _diag.heightTrail : [];
            trail.push({ at: Date.now(), action: 'open', view: 'foreign', inst: 'foreign', pill: state.active, target: listH, actual: Math.round(list.getBoundingClientRect().height) });
            _diag.heightTrail = trail.slice(-6);
        } catch { /* ignore */ }
        requestAnimationFrame(() => {
            try {
                _foreignGroupingStats.barH = Math.round(bar.getBoundingClientRect().height || barH);
                _foreignGroupingStats.boxH = Math.round(root?.getBoundingClientRect().height || boxH);
                _foreignGroupingStats.optionsH = Math.max(0, _foreignGroupingStats.boxH - 2);
            } catch { /* ignore */ }
        });
    } catch { /* ignore */ }
    return { matched, heads, groups: model.blocks.length, bars: 1, pills: model.pills.length };
}

/** 胶囊过滤 + 折叠只改行可见性；全局块在任何胶囊里都可见（与主全局框一致）。 */
function applyForeignVisibility(state, model) {
    const list = state.list;
    if (!list || !model) return;
    const active = state.active;
    const blocks = model.blocks.filter((block) => shouldRenderBlock(block, { activePill: active }));
    const visibleBlockIds = new Set(blocks.map((block) => block.id));
    const blockOf = new Map();
    for (const block of model.blocks) for (const name of block.names) blockOf.set(name, block);
    for (const row of list.children) {
        if (!isForeignRow(row)) continue;
        const name = mapForeignRow(row).name;
        const block = blockOf.get(name);
        // 已知归属但本胶囊不显示的块 → 必须隐藏；归属不明的行保持可见（不丢行）。
        const keep = block ? (visibleBlockIds.has(block.id) && !isBlockCollapsed(state, active, block)) : true;
        row.classList.toggle(FOREIGN_HIDDEN_CLASS, !keep);
        row.classList.toggle('wbo-dd-forced-hidden', !keep);
    }
    list.querySelectorAll(`[${HEAD_ATTR}="1"]`).forEach((head) => {
        const gid = head.getAttribute('data-wbo-dd-group') || '';
        const block = model.blocks.find((item) => item.id === gid);
        const collapsed = block ? isBlockCollapsed(state, active, block) : false;
        head.classList.toggle('is-collapsed', collapsed);
        head.classList.toggle('wbo-foreign-collapsed', collapsed);
        head.setAttribute('aria-expanded', String(!collapsed));
        // AF2：隐藏对方注入的图标（FA / chevron / svg），并保证我们自己的 .wbo-chevron 存在。
        head.querySelectorAll('i[class*="fa-"], [class*="chevron"], svg').forEach((el) => {
            if (el.classList.contains('wbo-chevron')) return;
            el.style.setProperty('display', 'none', 'important');
        });
        let chevron = head.querySelector('.wbo-chevron');
        if (!chevron) {
            chevron = document.createElement('span');
            chevron.className = 'wbo-chevron';
            chevron.setAttribute('aria-hidden', 'true');
            head.prepend(chevron);
        }
        chevron.textContent = collapsed ? '▸' : '▾';
    });
    // 诊断：head 图标来源 + 本次折叠结果（行是否真隐藏）。
    try {
        const heads = [...list.querySelectorAll(`[${HEAD_ATTR}="1"]`)].slice(0, 3);
        _foreignGroupingStats.headIcon = heads.map((head) => {
            const chevron = head.querySelector('.wbo-chevron');
            const cs = getComputedStyle(head, '::before');
            return {
                source: chevron ? 'ours' : 'none',
                text: String(chevron?.textContent || '').trim(),
                hasChevron: Boolean(chevron),
                pseudoContent: cs?.content || '',
            };
        });
        const lastGid = _foreignGroupingStats.fold?.lastGid || '';
        if (lastGid) {
            const block = model.blocks.find((item) => item.id === lastGid);
            const nameSet = new Set(block?.names || []);
            const rows = [...list.children].filter((el) => isForeignRow(el) && nameSet.has(mapForeignRow(el).name));
            const hidden = rows.filter((el) => el.classList.contains(FOREIGN_HIDDEN_CLASS)).length;
            _foreignGroupingStats.foldResult = { gid: lastGid, rowsTotal: rows.length, rowsHidden: hidden, rowsVisible: rows.length - hidden };
        }
    } catch { /* diagnostics only */ }
    list.querySelectorAll(`[${EMPTY_ATTR}="1"]`).forEach((empty) => {
        const prev = empty.previousElementSibling;
        const gid = prev?.getAttribute('data-wbo-dd-group') || '';
        const block = model.blocks.find((item) => item.id === gid);
        const collapsed = block ? isBlockCollapsed(state, active, block) : false;
        empty.style.display = collapsed ? 'none' : '';
    });
    const bar = state.bar;
    bar?.querySelectorAll('[data-wbo-pill]').forEach((pill) => {
        const on = pill.getAttribute('data-wbo-pill') === active;
        pill.classList.toggle('is-active', on);
        pill.setAttribute('aria-pressed', String(on));
    });
}

/**
 * 重算所有第三方世界书下拉的分组。幂等、开销可控。
 * @returns {typeof _foreignGroupingStats}
 */
export function refreshForeignGrouping() {
    _timer = null;
    if (_latestSettings?.foreignDropdownBar !== true) {
        teardownForeignGrouping();
        _foreignGroupingStats.disabled = 'off';
        _foreignGroupingStats.reason = 'disabled';
        _foreignGroupingStats.absentBecause = 'switch-off';
        _foreignGroupingStats.bars = 0;
        _foreignGroupingStats.heads = 0;
        _foreignGroupingStats.pills = 0;
        _foreignGroupingStats.parity = { reason: 'absent', absentBecause: 'switch-off' };
        return _foreignGroupingStats;
    }
    _foreignGroupingStats.disabled = '';
    if (!_foreignGroupingStats.fold) {
        _foreignGroupingStats.fold = { hits: 0, misses: 0, lastLevel: 0, lastGid: '' };
    }
    _refreshing = true;
    try {
        const lookup = nameLookup();
        if (!lookup.size) {
            _foreignGroupingStats.reason = 'no-classification';
            return _foreignGroupingStats;
        }
        const candidates = findThirdPartyCandidates();
        // AB3：关框后的一次 sync 不许把已经采到的终态覆盖成 no-root。
        if (!candidates.length && !document.querySelector('[data-wbo-foreign-bar]')
            && _foreignGroupingStats.terminal) {
            return _foreignGroupingStats;
        }
        // W6：没找到容器也要给证据（候选数 + 每个候选的可见行数），不能只写 disabled。
        _foreignGroupingStats.candidateProbe = [...document.querySelectorAll(FOREIGN_OPTIONS_SEL)].map((list) => {
            const rows = [...list.children].filter(isForeignRow);
            return {
                visible: isVisible(list),
                children: list.children.length,
                rows: rows.length,
                visibleRows: rows.filter(isVisible).length,
            };
        });
        _foreignGroupingStats.absentBecause = candidates.length
            ? ''
            : (_foreignGroupingStats.candidateProbe.length ? 'no-parity' : 'no-container');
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
                chosen.push({ frag: candidate.frag, rows: candidate.rows.length, children: candidate.list.children.length });
                matched += result.matched;
                heads += result.heads;
                bars += result.bars;
                pills += result.pills;
                rows += result.matched;
            }
            const firstState = _foreignStates.get(candidates[0].list);
            if (firstState) refreshParityFor(firstState);
            Object.assign(_foreignGroupingStats, {
                roots: candidates.length,
                rows,
                matched,
                heads,
                bars,
                pills,
                activePill: _foreignStates.get(candidates[0].list)?.active || ALL_PILL,
                listRows: candidates[0].rows.length,
                listChildren: candidates[0].list.children.length,
                barParent: _foreignStates.get(candidates[0].list)?.bar?.parentElement?.className || '',
                candidates: chosen.slice(0, 4),
                chosen: 0,
                reason: heads ? 'ok' : 'no-heads',
                at: Date.now(),
            });
            if ((_foreignGroupingStats.headsOrder || []).length > 0) _foreignGroupingStats.terminal = true;
            return _foreignGroupingStats;
        }
        const roots = [...document.querySelectorAll(CANDIDATE_ROOT_SELECTOR)].filter(isVisible).slice(0, 3);
        let skippedInline = 0;
        for (const root of roots) {
            if (isInlinePanelBlock(root)) {
                root.querySelectorAll(`[${HEAD_ATTR}="1"], [${EMPTY_ATTR}="1"]`).forEach((head) => head.remove());
                skippedInline += 1;
                continue;
            }
            const list = findRowList(root);
            if (!list) continue;
            const candidate = { list, rows: [...list.children].filter(isForeignRow), root, frag: '' };
            const result = groupOneThirdPartyList(candidate, lookup);
            matched += result.matched;
            heads += result.heads;
            bars += result.bars;
            pills += result.pills;
            rows += result.matched;
        }
        Object.assign(_foreignGroupingStats, {
            roots: roots.length,
            rows,
            matched,
            heads,
            bars,
            pills,
            activePill: '',
            listRows: 0,
            listChildren: 0,
            barParent: '',
            candidates: [],
            chosen: -1,
            reason: roots.length
                ? (skippedInline === roots.length ? `final:inline-skip:${skippedInline}` : (heads ? 'ok' : 'final:no-heads'))
                : 'no-root',
            at: Date.now(),
        });
        return _foreignGroupingStats;
    } finally {
        _refreshing = false;
    }
}

/**
 * Throttled re-run. 故意不自己开 MutationObserver：由既有入口（按键/点击、过滤后）触发。
 * @param {string} reason
 */
export function scheduleForeignGrouping(reason = '') {
    if (_latestSettings?.foreignDropdownBar !== true) {
        _foreignGroupingStats.disabled = 'off';
        return;
    }
    if (_timer !== null) return;
    _timer = setTimeout(() => {
        _timer = null;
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
        _foreignGroupingStats.disabled = 'off';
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
        document.querySelectorAll(`[${HEAD_ATTR}="1"], [${EMPTY_ATTR}="1"], .${FOREIGN_BAR_CLASS}`).forEach((head) => head.remove());
        document.querySelectorAll(`.${FOREIGN_HIDDEN_CLASS}`).forEach((row) => row.classList.remove(FOREIGN_HIDDEN_CLASS));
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
