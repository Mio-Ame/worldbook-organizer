import { createSharedThemeObserver } from '../core/theme-observer.js';
import { diagnosticSignal, isDiagnosticCaptureEnabled as isDiagnosticSnapshotEnabled, setDiagnosticSnapshotEnabled } from '../core/diag-proxy.js';
/** Dropdown toolbars, labels, geometry and visual snapshots. */
import { bindExpandButton } from './expand-button.js';
import { railBounds } from './global-rail-fit.js';
import { createCharacterFitQueue } from './character-fit.js';
import {
    ACTIVE_GLOBAL_SECTION_ID,
    _activeEnhancedObservers,
    getEnhancedOptionNodes,
    ENHANCED_POPOVER_SELECTORS,
    bindDrawerSafeBubbleGuard,
    escHtml,
    updateDropdownInstance,
    _diag,
    _latestClassification,
    _latestSettings,
    getPrimaryGlobalSelectEl,
    _dropdownOpenLog,
    DROPDOWN_LOG_MAX,
} from './runtime-state.js';
import {
    paintDropdownToolbarSurface,
    readDropdownToolbar,
    BAR_HOST_SELECTOR,
    resolveDropdownNode,
    dropdownGeometryAnchors,
    mountBarIntoDropdown,
    readDropdownBackground,
} from './bar-mount.js';
import { SPECIAL_GROUPS } from '../core.js';
import { _dropdownMemory } from './fold-state.js';
import { getCurrentEditorWorldName, getPowerUserSettings } from '../host.js';
import { syncIconClass } from '../group-chevron-icon.js';
import { sampleFoldIcon } from './fold-control.js';
import { classifyDropdownCauses } from './dropdown-audit.js';

function mountEnhancedDropdownBar(optionsHost, bar, searchInput) {
    const isRoot = el => el?.matches('#gr-global-dropdown-container, .gr-container-enhanced');
    const scrollable = isRoot(optionsHost) ? optionsHost : optionsHost.parentElement;
    if (!scrollable?.classList.contains('gr-options') && !isRoot(scrollable)) return false;
    let sticky = scrollable.querySelector(':scope > .wbo-enhanced-sticky');
    if (!sticky) {
        sticky = document.createElement('div');
        sticky.className = 'select2-results wbo-enhanced-sticky';
        sticky.setAttribute('data-wbo-ui', '1');
        const anchor = scrollable === optionsHost
            ? optionsHost.querySelector(':scope > .wbo-pop-section, :scope > .gr-option') : optionsHost;
        scrollable.insertBefore(sticky, anchor);
        const searchBox = searchInput?.closest('.gr-search-box') || searchInput;
        if (searchBox?.parentElement === scrollable) sticky.appendChild(searchBox);
        if (typeof ResizeObserver === 'function') {
            let lastToolbarHeight = -1;
            let toolbarRaf = 0;
            const writeToolbarHeight = () => {
                toolbarRaf = 0;
                if (!sticky.isConnected) {
                    observer.disconnect();
                    _activeEnhancedObservers.delete(observer);
                    return;
                }
                const height = sticky.offsetHeight;
                if (height === lastToolbarHeight) return;
                lastToolbarHeight = height;
                scrollable.style.setProperty('--wbo-enhanced-toolbar-height', `${height}px`);
            };
            const observer = new ResizeObserver(() => {
                if (toolbarRaf) return;
                if (typeof requestAnimationFrame === 'function') toolbarRaf = requestAnimationFrame(writeToolbarHeight);
                else writeToolbarHeight();
            });
            observer.observe(sticky);
            _activeEnhancedObservers.add(observer);
        }
    }
    sticky.appendChild(bar);
    const scrollStyle = getComputedStyle(scrollable);
    for (const [edge, value] of [['top', scrollStyle.paddingTop], ['left', scrollStyle.paddingLeft], ['right', scrollStyle.paddingRight]]) {
        sticky.style.setProperty(`--wbo-toolbar-cover-${edge}`, value);
    }
    paintDropdownToolbarSurface(sticky.closest('#gr-global-dropdown-container, .gr-container-enhanced') || scrollable, sticky);
    scrollable.style.setProperty('--wbo-enhanced-toolbar-height', `${sticky.offsetHeight}px`);
    return true;
}

function enhancePresetDropdownGroups(container) {
    if (container.querySelector('.wbo-preset-filter-bar')) return;
    const optionsHost = container.querySelector('.gr-options-container');
    if (!optionsHost) return;
    const sections = [];
    const options = new Set(getEnhancedOptionNodes(optionsHost));
    let section = { id: 'other', name: '其他', rows: [] };
    sections.push(section);
    for (const child of optionsHost.children) {
        if (child.classList.contains(ENHANCED_POPOVER_SELECTORS.groupLabelClass)) {
            section = { id: String(sections.length), name: child.textContent.trim(), heading: child, rows: [] };
            sections.push(section);
        } else if (options.has(child)) {
            section.rows.push(child);
        }
    }
    const groups = sections.filter((item) => item.name && item.rows.length);
    if (groups.length < 2) return;
    const built = createDropdownFilterBar(groups.map(({ id, name }) => ({ id, label: name })), SPECIAL_GROUPS.ALL, 'wbo-preset-filter-bar');
    container._wboPresetFilterBarDispose?.();
    container._wboPresetFilterBarDispose = built.dispose;
    const barEl = built.barEl;
    bindDrawerSafeBubbleGuard(barEl);
    barEl.addEventListener('mousedown', (event) => event.preventDefault());
    barEl.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-wbo-pill]') : null;
        if (!button) return;
        const id = button.dataset.wboPill;
        for (const item of groups) {
            const hide = id !== SPECIAL_GROUPS.ALL && item.id !== id;
            item.heading?.classList.toggle('wbo-preset-group-hidden', hide);
            for (const row of item.rows) row.classList.toggle('wbo-preset-group-hidden', hide);
        }
        for (const pill of barEl.querySelectorAll('[data-wbo-pill]')) {
            pill.classList.toggle('is-active', pill === button);
            pill.setAttribute('aria-pressed', String(pill === button));
        }
        findScrollableListEl(optionsHost, container).scrollTop = 0;
    });
    if (!mountEnhancedDropdownBar(optionsHost, barEl, container.querySelector(ENHANCED_POPOVER_SELECTORS.searchInputSelector))) {
        optionsHost.before(barEl);
    }
}

function clearEnhancedPresetGroups(container) {
    if (!container) return;
    try { container._wboPresetFilterBarDispose?.(); } catch { /* ignore */ }
    delete container._wboPresetFilterBarDispose;
    if (!container.querySelector('.wbo-preset-filter-bar')) return;
    container.querySelectorAll('.wbo-preset-filter-bar').forEach((el) => el.remove());
    container.querySelectorAll('.wbo-preset-group-hidden').forEach((el) => el.classList.remove('wbo-preset-group-hidden'));
    container.querySelectorAll('.wbo-enhanced-sticky').forEach((el) => el.replaceWith(...el.children));
}

/**
 * Open an anchored in-place dropdown panel right beneath `#wbo-mobile-editor-trigger`
 * (behaves just like desktop Select2 — NEVER hijacks the full screen on iOS/Android!).
 * Tapping outside dismisses it smoothly.
 */
/** R15 补充：超长文本只允许中间省略，尾部至少保留 6 字符（保证（1）/（2）可辨）。 */
function middleEllipsis(text, max = 34) {
    const value = String(text || '');
    if (value.length <= max) return value;
    const tail = Math.min(6, Math.max(3, max - 2));
    return `${value.slice(0, Math.max(1, max - tail - 1))}…${value.slice(-tail)}`;
}

// Keep only the last measurement for a live label, never retain a closed list.
const fittedLabels = new WeakMap();
let _fitBookLabelCanvasDoc = null;
let _fitBookLabelCanvasCtx = null;

function getFitBookLabelContext() {
    if (typeof document === 'undefined') return null;
    if (_fitBookLabelCanvasDoc === document && _fitBookLabelCanvasCtx) return _fitBookLabelCanvasCtx;
    _fitBookLabelCanvasDoc = document;
    _fitBookLabelCanvasCtx = document.createElement('canvas').getContext?.('2d') || null;
    return _fitBookLabelCanvasCtx;
}

const labelMetrics = new WeakMap();
let lastCanvasFont;

// Probe the proportional estimate and its neighbor, then search only the
// unproven interval. Intermediate candidates are deliberately not cached.
export function fitMiddleLabel(full, width, fullWidth, measure) {
    let lo = 5, hi = full.length - 1;
    let best = middleEllipsis(full, lo);
    let next = Math.min(hi, Math.max(lo, Math.floor(full.length * width / fullWidth)));
    for (let probe = 0; lo <= hi; probe++) {
        const mid = probe < 2 ? next : (lo + hi) >> 1;
        const candidate = middleEllipsis(full, mid);
        if (measure(candidate) <= width) {
            best = candidate;
            next = lo = mid + 1;
        } else {
            next = hi = mid - 1;
        }
    }
    return best;
}

function fitBookLabels(root, rows) {
    const selector = '[data-wbo-book-label]';
    const labels = rows ? rows.flatMap(row => [...row.querySelectorAll(selector)]) : [...root.querySelectorAll(selector)];
    if (!labels.length) return;
    const context = getFitBookLabelContext();
    if (!context) return;
    // Read phase: one getComputedStyle for shared row font + batch clientWidth reads.
    const firstStyle = getComputedStyle(labels[0]);
    const requested = firstStyle.font || `${firstStyle.fontWeight} ${firstStyle.fontSize} ${firstStyle.fontFamily}`;
    if (lastCanvasFont?.context !== context || lastCanvasFont.requested !== requested) {
        context.font = requested;
        lastCanvasFont = { context, requested };
    }
    const widths = labels.map((label) => label.clientWidth);
    const font = context.font;
    const epoch = root._wboTypographyEpoch;
    const ready = document.fonts?.status !== 'loading';
    let metrics = labelMetrics.get(root);
    if (!ready || !metrics || metrics.font !== font || metrics.epoch !== epoch) {
        metrics = { font, epoch, widths: new Map(), results: new Map() };
        if (ready) labelMetrics.set(root, metrics);
        else labelMetrics.delete(root);
    }
    const measure = text => {
        if (!metrics.widths.has(text)) {
            if (metrics.widths.size >= 32768) metrics.widths.clear();
            metrics.widths.set(text, context.measureText(text).width);
        }
        return metrics.widths.get(text);
    };
    // Compute phase: skip non-overflowing labels, binary-search max fitting length otherwise.
    const updates = [];
    for (let i = 0; i < labels.length; i++) {
        const width = widths[i];
        if (width <= 0) continue;
        const label = labels[i];
        const full = label.dataset.wboBookLabel;
        if (!full) continue;
        const hit = ready && fittedLabels.get(label);
        if (hit && hit.width === width && hit.full === full && hit.font === font && hit.epoch === epoch) {
            if (label.textContent !== hit.text) updates.push([label, hit.text]);
            continue;
        }
        let text = full;
        if (full.length > 5 && measure(full) > width) {
            const cached = metrics.results.get(full);
            if (cached?.width === width) text = cached.text;
            else {
                text = fitMiddleLabel(full, width, measure(full), candidate => context.measureText(candidate).width);
                if (metrics.results.size >= 4096) metrics.results.clear();
                metrics.results.set(full, { width, text });
            }
        }
        if (ready) fittedLabels.set(label, { width, full, font, epoch, text });
        else fittedLabels.delete(label);
        if (label.textContent !== text) updates.push([label, text]);
    }
    // Write phase: batch textContent mutations after all reads complete.
    for (const [label, text] of updates) {
        // Updating the existing text node avoids a childList mutation for every fitted row.
        if (label.firstChild?.nodeType === 3 && label.firstChild === label.lastChild) label.firstChild.data = text;
        else label.textContent = text;
    }
}

const characterQueues = new WeakMap();

function checkCharacterLayoutFlip(list, rows) {
    const prev = list.dataset.wboCharacterLayout;
    if (prev === 'double') return false;
    const selector = '.wbo-mp-character-row .wbo-mp-row-text';
    const texts = rows.flatMap(row => [...row.querySelectorAll(selector)]);
    if (!texts.length) return false;
    const widths = texts.map(el => el.clientWidth);
    const layout = widths.some(width => width > 0 && width < 140) ? 'double' : 'single';
    if (prev !== layout) {
        list.dataset.wboCharacterLayout = layout;
        return layout === 'double';
    }
    return false;
}

export function installCharacterFitQueue(list, refit, signal) {
    document.fonts?.addEventListener?.('loadingdone', () => {
        list._wboTypographyEpoch = (list._wboTypographyEpoch || 0) + 1;
        refit();
    }, { signal });
    if (!list.getElementsByClassName || !globalThis.requestAnimationFrame) return null;
    const queue = createCharacterFitQueue(list, fitBookLabels, refit, signal, {
        checkLayout: checkCharacterLayoutFlip,
    });
    characterQueues.set(list, queue);
    signal.addEventListener('abort', () => characterQueues.delete(list), { once: true });
    return queue;
}

function syncMobileEditorCharacterRows(list, rows) {
    const queue = characterQueues.get(list);
    if (queue && rows) {
        // Decouple append batches from insertAdjacentHTML: defer layout recheck
        // and label fitting to the queue's independent rAF read phase.
        queue.add(rows);
        return;
    }
    if (!rows) queue?.cancel();
    if (!rows || list.dataset.wboCharacterLayout !== 'double') {
        const selector = '.wbo-mp-character-row .wbo-mp-row-text';
        const texts = rows ? rows.flatMap(row => [...row.querySelectorAll(selector)]) : [...list.querySelectorAll(selector)];
        if (!texts.length) return;
        const widths = texts.map(el => el.clientWidth);
        const layout = widths.some(width => width > 0 && width < 140) ? 'double' : 'single';
        if (list.dataset.wboCharacterLayout !== layout) {
            list.dataset.wboCharacterLayout = layout;
            // Changing the shared layout invalidates widths of earlier batches too.
            rows = undefined;
        }
    }
    if (queue) queue.add(rows);
    else fitBookLabels(list, rows);
}

function rememberEditorListAnchor(name, row, host, groupId) {
    if (!name || !row || !host.clientHeight) return;
    const rowRect = row.getBoundingClientRect();
    if (!rowRect.height) return;
    const scrollHost = findScrollableListEl(row.parentElement, host);
    _dropdownMemory.editorAnchor = {
        name,
        groupId,
        outerTop: host.scrollTop,
        offset: rowRect.top - scrollHost.getBoundingClientRect().top,
    };
}

function restoreEditorListPosition(host, groupId, findRow, write = (box, top) => { box.scrollTop = top; }) {
    if (!host.isConnected || !host.clientHeight) return;
    const anchor = _dropdownMemory.editorAnchor;
    if (anchor?.groupId === groupId && anchor.name === getCurrentEditorWorldName()) {
        const row = findRow(anchor.name);
        if (row?.getBoundingClientRect().height) {
            const scrollHost = findScrollableListEl(row.parentElement, host);
            if (scrollHost !== host) write(host, anchor.outerTop);
            write(scrollHost, scrollHost.scrollTop + row.getBoundingClientRect().top - scrollHost.getBoundingClientRect().top - anchor.offset);
            return;
        }
    }
    const savedTop = _dropdownMemory.scrollTopByGroup[groupId];
    if (typeof savedTop === 'number') write(host, savedTop);
}

/**
 * Locate the actual vertically scrollable container starting at `startEl` up to `boundaryEl`.
 * Handles both Select2 (`ul.select2-results__options` or `.select2-results`) and
 * custom popovers where either the options list or a wrapper scrolls.
 * @param {HTMLElement} startEl
 * @param {HTMLElement} boundaryEl
 * @returns {HTMLElement}
 */
function findScrollableListEl(startEl, boundaryEl) {
    let cur = startEl;
    while (cur && cur instanceof HTMLElement) {
        const cs = globalThis.getComputedStyle(cur);
        const oy = cs?.overflowY || '';
        const isScrollableStyle = oy === 'auto' || oy === 'scroll' || oy === 'overlay';
        if (isScrollableStyle && cur.scrollHeight > cur.clientHeight + 2) {
            return cur;
        }
        if (cur === boundaryEl) break;
        cur = cur.parentElement;
    }
    cur = startEl;
    while (cur && cur instanceof HTMLElement) {
        const cs = globalThis.getComputedStyle(cur);
        const oy = cs?.overflowY || '';
        if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
            return cur;
        }
        if (cur === boundaryEl) break;
        cur = cur.parentElement;
    }
    return startEl;
}

/**
 * Build the split in-dropdown group filter bar:
 * `[全部] | [scrollable group pills...]` so scrolled pills clip cleanly at the divider
 * and NEVER slide underneath the pinned `全部` button!
 * @param {Array<{ id: string, label: string }>} groupItems
 * @param {string} activePillGroupId
 * @param {string} [extraClass='']
 * @returns {{ barEl: HTMLDivElement, scrollEl: HTMLDivElement }}
 */
function createDropdownFilterBar(groupItems, activePillGroupId, extraClass = '', { remember = true, expanded = false, namesOnly = false, onToggle } = {}) {
    const barEl = document.createElement('div');
    barEl.className = `wbo-dd-filter-bar${extraClass ? ` ${extraClass}` : ''}`;
    // Mobile/iOS: tapping a pill blurs the search box, and the host closes the popover on that
    // blur — the panel vanished right as the user picked a group. Keep the focus where it is.
    barEl.addEventListener('pointerdown', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target?.closest('.wbo-dd-pill')) return;
        event.preventDefault();
    }, true);
    barEl.addEventListener('mousedown', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target?.closest('.wbo-dd-pill')) return;
        event.preventDefault();
    }, true);

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `wbo-dd-pill is-pinned-all${activePillGroupId === SPECIAL_GROUPS.ALL ? ' is-active' : ''}`;
    allBtn.setAttribute('data-wbo-pill', SPECIAL_GROUPS.ALL);
    allBtn.setAttribute('aria-pressed', String(activePillGroupId === SPECIAL_GROUPS.ALL));
    allBtn.textContent = '全部';

    const divider = document.createElement('span');
    divider.className = 'wbo-dd-divider';
    divider.setAttribute('aria-hidden', 'true');

    const scrollEl = document.createElement('div');
    scrollEl.className = 'wbo-dd-pill-scroll';
    if (namesOnly) groupItems = groupItems.map((pill) => ({ ...pill, label: pill.label.replace(/\s+\d+$/u, '').replace(/^★\s*/u, '') }));
    scrollEl.innerHTML = groupItems.filter((pill) => pill.id !== SPECIAL_GROUPS.ALL)
        .map((p) => `<button type="button" class="wbo-dd-pill${p.id === activePillGroupId ? ' is-active' : ''}" aria-pressed="${p.id === activePillGroupId}" data-wbo-pill="${escHtml(p.id)}">${escHtml(p.label)}</button>`)
        .join('');

    scrollEl.addEventListener('wheel', (ev) => {
        if (!barEl.classList.contains('is-expanded') && Math.abs(ev.deltaY) > Math.abs(ev.deltaX) && scrollEl.scrollWidth > scrollEl.clientWidth) {
            ev.preventDefault();
            scrollEl.scrollLeft += ev.deltaY;
        }
    }, { passive: false });

    const expandBtn = document.createElement('button');
    expandBtn.type = 'button';
    expandBtn.className = 'wbo-dd-expand-btn wbo-pill-expand-btn';
    expandBtn.hidden = true;
    expandBtn.innerHTML = '<i class="wbo-toolbar-chevron" aria-hidden="true"></i>';
    barEl.append(allBtn, divider, scrollEl, expandBtn);
    const sync = bindDropdownPillsExpansion(scrollEl, expandBtn, { expandedEl: barEl, remember, expanded, persistExpanded: namesOnly, onToggle });
    return { barEl, scrollEl, dispose: sync.dispose };
}

/**
 * 胶囊展开按钮的**每实例**调度状态（AGENTS §26）。
 *
 * 以前是 `window.__wboPillsScheduleSync` / `window.__wboPillsGuardUntil` 两个全局：
 * 编辑器选择器与全局选择器各绑一份，后绑的会覆盖先绑的 —— 在一个里点展开，
 * 另一个的 rAF 会被 400ms 守卫拦掉，表现为"点了没反应"或"图标不跟着变"。
 * 现在每个 `bindDropdownPillsExpansion()` 各持一份，`window` 上不再留任何 `__wbo*`。
 * @returns {{ guardUntil: () => number, setGuard: (ms: number) => void, schedule: (run: () => void) => void, dispose: () => void }}
 */
function createPillsSyncState() {
    let guard = 0;
    let pending = false;
    let rafId = 0;
    return {
        guardUntil: () => guard,
        setGuard(ms) { guard = Date.now() + Math.max(0, Number(ms) || 0); },
        schedule(run) {
            if (pending) return;
            pending = true;
            const fire = () => { pending = false; rafId = 0; run(); };
            if (typeof globalThis.requestAnimationFrame === 'function') rafId = globalThis.requestAnimationFrame(fire);
            else rafId = setTimeout(fire, 16);
        },
        dispose() {
            pending = false;
            if (!rafId) return;
            try {
                if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(rafId);
                else clearTimeout(rafId);
            } catch { /* ignore */ }
            rafId = 0;
        },
    };
}


function recordDropdownToolbarFrame(bar, phase) {
    if (!isDiagnosticSnapshotEnabled() || !bar?.isConnected) return;
    const root = bar.closest('.select2-dropdown, [data-wbo-popover-role], [class*="-wi-global-selector-dropdown"], [data-wbo-editor-picker]');
    if (!root) return;
    const role = root.hasAttribute('data-wbo-editor-picker') ? 'editor'
        : root.dataset.wboPopoverRole ? (root.dataset.wboPopoverRole === 'editor' ? 'enhancedEditor' : 'enhancedGlobal')
            : root.dataset.wboInstanceRole || (bar.classList.contains('wbo-foreign-dd-bar') ? 'foreignGlobal' : null);
    if (!role) return;
    const toolbar = readDropdownToolbar(bar, { includeList: false });
    if (bar.classList.contains('wbo-global-dd-bar')) toolbar.bounds = railBounds(root, root.querySelector('.select2-results__options'));
    const frames = [...(bar._wboToolbarFrames || []), { at: Date.now(), phase, ...toolbar }].slice(-4);
    bar._wboToolbarFrames = frames;
    updateDropdownInstance(role, { instanceId: ensureDropdownInstanceId(root), toolbar, toolbarFrames: frames });
    const list = root.querySelector('.select2-results__options, .wbo-foreign-options, .gr-options, .gr-options-container');
    if (list) scheduleOpenSnapshot(role, { root, bar, list });
}

function bindDropdownPillsExpansion(pills, button, { expandedEl = pills, remember = false, sticky = false, expanded = false, persistExpanded = false, onToggle } = {}) {
    if (!pills || !button) return () => {};
    let preferExpanded = expanded || Boolean(remember && _dropdownMemory.pillsExpanded);
    button.hidden = true;
    let syncRescheduled;
    let lastMeasureSig = '';
    let lastMeasuredOverflow = false;
    const measureOverflow = () => {
        const sig = `${pills.children.length}|${pills.clientWidth}|${expandedEl.clientWidth}`;
        if (sig === lastMeasureSig) return lastMeasuredOverflow;
        // An expanded rail already proves it needed expansion; never force a single-row
        // re-layout just to re-check overflow while the user is looking at the expanded state.
        if (expandedEl.classList.contains('is-expanded')) return true;
        const all = expandedEl.matches('.wbo-dd-filter-bar') && expandedEl.querySelector('.is-pinned-all');
        if (all) expandedEl.style.setProperty('--wbo-all-pill-reserve', `${all.offsetWidth + 12}px`);
        button.style.position = 'absolute';
        const overflows = pills.scrollWidth > pills.clientWidth;
        button.style.removeProperty('position');
        lastMeasureSig = sig;
        lastMeasuredOverflow = overflows;
        return overflows;
    };
    // 每个胶囊轨一份**本实例**的调度/守卫状态（AGENTS §26）：
    // 以前写在 `window.__wboPillsScheduleSync` / `window.__wboPillsGuardUntil` 上，
    // 两个选择器（编辑器 / 全局）同时开时后绑的会覆盖先绑的 —— A 的 rAF 会被 B 的 400ms 守卫拦掉。
    const pillsState = createPillsSyncState();
    const sync = () => {
        if (!pills.isConnected || !pills.clientWidth) return;
        const { scrollLeft, scrollTop } = pills;
        // 语义保持原样（由是否溢出推导），但加一层**时间守卫**：
        // 用户点击展开后 400ms 内，忽略由布局变化触发的 sync，
        // 否则"展开 → 不溢出 → 判成收起 → 又溢出 → 再展开"会无限闪动（用户 2026-11-30）。
        if (pillsState.guardUntil() > Date.now()) {
            // 守卫期内不翻转状态，但**排一次补算**，保证布局稳定后仍能得到正确结果。
            const remain = pillsState.guardUntil() - Date.now();
            if (!syncRescheduled) { syncRescheduled = setTimeout(() => { syncRescheduled = false; sync(); }, remain + 30); }
            return;
        }
        const overflows = measureOverflow();
        const expanded = (sticky || persistExpanded || overflows) && preferExpanded;
        // 展开后 scrollWidth 不再溢出 → overflows 为 false，此时按钮必须保留，否则无法收起。
        // 内容不需要展开时按钮才隐藏；只要还有可展开内容就一直保留（否则无法收起）。
        const nextHidden = sticky ? pills.children.length <= 1 : (!overflows && !expanded);
        const nextTitle = expanded ? '收起为单行' : '展开查看所有分组';
        const nextAria = String(expanded);
        // 幂等：值没变就一个属性都不碰（写属性 = 失效样式 = 触发 RO 回调）。
        if (button.hidden !== nextHidden) button.hidden = nextHidden;
        if (button.title !== nextTitle) button.title = nextTitle;
        if (button.getAttribute('aria-expanded') !== nextAria) button.setAttribute('aria-expanded', nextAria);
        const iconClass = expanded ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down';
        syncIconClass(button.querySelector('i, svg'), iconClass);
        if (expandedEl.classList.contains('is-expanded') !== expanded) {
            expandedEl.classList.toggle('is-expanded', expanded);
        }
        const railEl = button.closest?.('.wbo-pills-rail');
        if (railEl && railEl !== expandedEl && railEl.classList.contains('is-expanded') !== expanded) {
            railEl.classList.toggle('is-expanded', expanded);
        }
        // 运行期不再移动 DOM、也不再切 rail 的类：那会造成 ResizeObserver 自激（展开按钮无限闪动）。
        if (expanded && pills.scrollTop !== scrollTop) pills.scrollTop = scrollTop;
        else if (!expanded && pills.scrollLeft !== scrollLeft) pills.scrollLeft = scrollLeft;
    };
    button.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
    });
    const releaseButton = bindExpandButton(button, () => {
        const diagEnabled = isDiagnosticSnapshotEnabled();
        const bar = diagEnabled ? (expandedEl.matches('.wbo-dd-filter-bar') ? expandedEl : button.closest('.wbo-pills-rail')) : null;
        if (diagEnabled) recordDropdownToolbarFrame(bar, 'before-toggle');
        preferExpanded = !expandedEl.classList.contains('is-expanded');
        if (remember) _dropdownMemory.pillsExpanded = preferExpanded;
        expandedEl.classList.toggle('is-expanded', preferExpanded);
        try {
            button.closest('.wbo-pills-rail')?.classList.toggle('is-expanded', preferExpanded);
        } catch { /* ignore */ }
        button.setAttribute('aria-expanded', String(preferExpanded));
        button.title = preferExpanded ? '收起为单行' : '展开查看所有分组';
        const iconNow = button.querySelector('i, svg');
        syncIconClass(iconNow, preferExpanded ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down');
        button.closest('[data-wbo-editor-picker]')?._wboRefreshToolbarSurface?.();
        if (diagEnabled) recordDropdownToolbarFrame(bar, 'after-toggle');
        onToggle?.();
        pillsState.setGuard(400);
        pillsState.schedule(sync);
    }, Boolean(onToggle));
    sync.dispose = () => { releaseButton(); clearTimeout(syncRescheduled); pillsState.dispose(); };
    if (typeof globalThis.ResizeObserver === 'function') {
        // RO/MO 一律走同一个 rAF 合并入口（卡顿 H2）：RO 回调里直接调 sync 会在 RO 帧里
        // 写 class/inline style → 触发自己 → 真机上就是 `ResizeObserver loop …` 那条报错。
        // WHY: Caption edits change overflow without changing pill count or track width.
        const pillsObserver = createSharedThemeObserver(() => {
            lastMeasureSig = '';
            pillsState.schedule(sync);
        });
        const sizeObserver = new globalThis.ResizeObserver(() => {
            if (pillsState.guardUntil() > Date.now()) return;
            if (pills.isConnected) pillsState.schedule(sync);
            else {
                sizeObserver.disconnect();
                pillsObserver.disconnect();
            }
        });
        pillsObserver.observe(pills, { childList: true, subtree: true, characterData: true });
        sizeObserver.observe(pills);
        // 显式回收（AGENTS §21）：只靠 RO 回调里"发现节点没了"来断，实测会在每次开合留下 1 个 MO。
        const cleanup = sync.dispose;
        sync.dispose = () => {
            try { pillsObserver.disconnect(); } catch { /* ignore */ }
            try { sizeObserver.disconnect(); } catch { /* ignore */ }
            cleanup();
        };
    } else {
        pillsState.schedule(sync);
    }
    return sync;
}

/** Stable id for the D0 dropdown audit (one Select2 dropdown = one id). */
let _dropdownInstanceSeq = 0;

function ensureDropdownInstanceId(dropdownEl) {
    if (!(dropdownEl instanceof HTMLElement)) return '';
    if (!dropdownEl.dataset.wboDdInstance) {
        dropdownEl.dataset.wboDdInstance = `dd-${++_dropdownInstanceSeq}`;
    }
    return dropdownEl.dataset.wboDdInstance;
}

/**
 * Put a filter bar inside this Select2 instance's own dropdown. Third-party clones sometimes
 * re-parent `.select2-results`, so never assume it is still a direct child of its old parent.
 */
function measureDropdownBar(dropdownEl, barEl) {
    if (!(barEl instanceof HTMLElement)) {
        return { barH: 0, barInDropdown: false, barVisible: false };
    }
    const rect = barEl.getBoundingClientRect();
    const cs = getComputedStyle(barEl);
    const barH = Math.round(rect.height);
    const barOwnsNode = barEl.parentElement?.matches(BAR_HOST_SELECTOR)
        && barEl.closest('.select2-dropdown') === dropdownEl;
    return {
        barH,
        barInDropdown: barOwnsNode,
        barOwnsNode,
        barVisible: barH >= 12 && cs.display !== 'none' && cs.visibility !== 'hidden',
    };
}

/**
 * Keep the bar inside the instance's results and verify height, ownership and trigger geometry.
 */
function removeOtherGlobalBars(barEl) {
    if (!barEl?.classList?.contains('wbo-global-dd-bar') || typeof document === 'undefined') return;
    for (const el of document.querySelectorAll('.wbo-global-dd-bar')) {
        if (el !== barEl) el.remove();
    }
}

function ensureDropdownBar(dropdownEl, barEl, selectEl) {
    dropdownEl = resolveDropdownNode(dropdownEl);
    if (!(dropdownEl instanceof HTMLElement) || !(barEl instanceof HTMLElement)) {
        return {
            placement: 'none', reinserted: false, impossible: true, clipped: false,
            barH: 0, barInDropdown: false, barOwnsNode: false, barVisible: false,
        };
    }
    // The bar itself must never be clipped by Select2's result overflow.
    barEl.style.position = 'relative';
    barEl.style.flex = '0 0 auto';
    barEl.style.maxHeight = 'none';
    barEl.style.overflow = 'visible';
    if (barEl.hidden) {
        removeOtherGlobalBars(barEl);
        return {
            placement: 'hidden', reinserted: false, impossible: false, clipped: false,
            ...measureDropdownBar(dropdownEl, barEl),
        };
    }

    let reinserted = false;
    const nativeEditor = document.getElementById('world_editor_select');
    const trigger = nativeEditor?.getBoundingClientRect().width > 2
        ? nativeEditor : nativeEditor?.parentElement?.querySelector('.select2-selection') || selectEl;
    const icon = document.getElementById('world_import_button');
    const anchors = dropdownGeometryAnchors(dropdownEl, trigger, icon);
    let mount = mountBarIntoDropdown(dropdownEl, barEl, anchors);
    if (mount.ok) removeOtherGlobalBars(barEl);
    let check = measureDropdownBar(dropdownEl, barEl);
    if (mount.ok && (!check.barOwnsNode || !check.barVisible)) {
        // One reinsert through the same API; never try body / container / another dropdown.
        reinserted = true;
        mount = mountBarIntoDropdown(dropdownEl, barEl, anchors);
        if (mount.ok) removeOtherGlobalBars(barEl);
        check = measureDropdownBar(dropdownEl, barEl);
    }
    const impossible = !mount.ok;
    if (impossible) {
        // Never leave a stray bar in another container; with no valid home, keep the page at 0
        // rather than showing a bar that belongs to a different dropdown.
        try { barEl.remove(); } catch { /* ignore */ }
        if (typeof document !== 'undefined') {
            document.querySelectorAll('.wbo-global-dd-bar').forEach((el) => el.remove());
        }
        dropdownEl.dataset.wboBarImpossible = '1';
    } else {
        dropdownEl.dataset.wboBarImpossible = '0';
    }
    if (reinserted) dropdownEl.dataset.wboBarReinsertedLogged = '0';
    return {
        placement: mount.placement || 'none',
        barAttachOk: mount.ok,
        barAttachReverted: mount.barAttachReverted,
        hostGeometry: mount.hostGeometry,
        reinserted,
        impossible,
        // clipped is reserved for a genuinely visible-height failure after the final placement.
        clipped: !impossible && !check.barVisible,
        ...check,
    };
}

function storeDropdownBarCheck(dropdownEl, check, instance) {
    if (!(dropdownEl instanceof HTMLElement) || !check) return;
    dropdownEl.dataset.wboBarH = String(Math.max(0, Math.round(check.barH || 0)));
    dropdownEl.dataset.wboBarInDropdown = check.barInDropdown ? '1' : '0';
    dropdownEl.dataset.wboBarOwnsNode = check.barOwnsNode ? '1' : '0';
    dropdownEl.dataset.wboBarVisible = check.barVisible ? '1' : '0';
    dropdownEl.dataset.wboBarReinserted = check.reinserted ? '1' : '0';
    dropdownEl.dataset.wboBarClipped = check.clipped ? '1' : '0';
    dropdownEl.dataset.wboBarImpossible = check.impossible ? '1' : '0';
    dropdownEl.dataset.wboBarPlacement = check.placement || '';
    dropdownEl.dataset.wboBarAttachOk = check.barAttachOk ? '1' : '0';
    dropdownEl.dataset.wboBarAttachReverted = String(check.barAttachReverted || 0);
    dropdownEl.dataset.wboBarHostGeometry = JSON.stringify(check.hostGeometry || null);
    if (instance && isDiagnosticSnapshotEnabled()) updateDropdownInstance(instance, {
        barAttachOk: Boolean(check.barAttachOk),
        barAttachReverted: check.barAttachReverted || 0,
        hostGeometry: check.hostGeometry || null,
        barParentChain: barParentChain(dropdownEl.querySelector('.wbo-dd-filter-bar')),
    });
}

/** Structure-only snapshot used by C0's ring buffer. */
function dropdownStructure(dropdownEl) {
    const bar = dropdownEl.querySelector('.wbo-global-dd-bar')
        || dropdownEl.querySelector('.wbo-dd-filter-bar');
    const rows = [...dropdownEl.querySelectorAll(
        'li.select2-results__option:not(.select2-results__option--group):not(.select2-results__message)',
    )];
    const visibleRows = rows.filter((row) => !row.classList.contains('wbo-dd-pin-hidden')
        && !row.classList.contains('wbo-global-group-collapsed')
        && !row.classList.contains('wbo-dd-dupe-hidden')
        && !row.classList.contains('wbo-dd-forced-hidden')
        && row.style.display !== 'none'
        && !row.closest('.wbo-dd-collapsed, .wbo-dd-group-hidden')).length;
    const heads = new Set(dropdownEl.querySelectorAll(
        '.wbo-dd-group-head, .wbo-global-group-head, .wbo-global-group-heading, .select2-results__group',
    ));
    const pills = dropdownEl.querySelectorAll('[data-wbo-pill]').length;
    const barH = Number(dropdownEl.dataset.wboBarH || 0);
    const barInDropdown = dropdownEl.dataset.wboBarInDropdown === '1';
    const barOwnsNode = dropdownEl.dataset.wboBarOwnsNode === '1';
    const barVisible = dropdownEl.dataset.wboBarVisible === '1';
    const clipped = dropdownEl.dataset.wboBarClipped === '1';
    return {
        bars: bar ? 1 : 0,
        pills,
        groups: Math.max(0, pills - 1),
        groupHeads: heads.size,
        rows: rows.length,
        visibleRows,
        clipped,
        barH,
        barInDropdown,
        barOwnsNode,
        barVisible,
        barInside: barInDropdown,
        placement: String(dropdownEl.dataset.wboBarPlacement || ''),
        usedGroupsFallback: dropdownEl.dataset.wboGroupsFallback === '1',
        noWrap: !dropdownEl.querySelector('.select2-results')?.parentElement,
        reinserted: dropdownEl.dataset.wboBarReinserted === '1',
        impossible: dropdownEl.dataset.wboBarImpossible === '1',
        groupsSource: String(dropdownEl.dataset.wboGroupsSource || 'classification'),
        pillLabelsSource: String(dropdownEl.dataset.wboPillLabelsSource || 'sections'),
        groupsSourceMismatch: dropdownEl.dataset.wboGroupsMismatch === '1',
        groupsRaw: Number(dropdownEl.dataset.wboGroupsRaw || 0),
        groupsFiltered: Number(dropdownEl.dataset.wboGroupsFiltered || 0),
        groupsFilterDropped: dropdownEl.dataset.wboGroupsFilterDropped === '1',
        barHiddenReason: String(dropdownEl.dataset.wboBarHiddenReason || ''),
    };
}

function barParentChain(barEl) {
    const parts = [];
    let node = barEl?.parentElement;
    for (let depth = 0; depth < 3 && node; depth += 1) {
        const tag = String(node.tagName || '').toLowerCase();
        const cls = String(node.className || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
        parts.push(`${tag}${node.id ? `#${node.id}` : ''}${cls ? `.${cls}` : ''}`);
        node = node.parentElement;
    }
    return parts.join(' < ');
}

function dropdownLogId(dropdownEl) {
    return String(dropdownEl?.id || dropdownEl?.className || '').slice(0, 80);
}

/**
 * C0: record every open/close snapshot. Zero user action; the detailed upload already calls
 * `wboBuildDiagnostic('dev')`, which now carries this ring.
 */
function snapshotRect(el) {
    if (!(el instanceof HTMLElement)) return null;
    const box = el.getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
}

/** R11-M: host theme values may be strings or objects; compare one stable identity, not references. */
function themeIdentity(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object') {
        for (const key of ['name', 'id', 'theme', 'title']) {
            if (typeof value[key] === 'string' && value[key]) return value[key];
        }
        try {
            const text = JSON.stringify(value);
            if (text && text !== '{}' && text.length <= 200) return text;
        } catch { /* ignore */ }
    }
    return String(value);
}

function themeLabel(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') return String(value.name || value.id || value.theme || '');
    return '';
}

function themeSnapshot(value) {
    return { key: themeIdentity(value), host: themeLabel(value) };
}

function snapshotHeading(head, root, theme) {
    if (!(head instanceof HTMLElement)) return null;
    const style = getComputedStyle(head);
    return {
        gid: head.dataset.wboDdGroup || head.dataset.mpToggle || null,
        color: style.color,
        background: style.backgroundColor,
        image: style.backgroundImage,
        boxShadow: style.boxShadow,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        rect: snapshotRect(head),
        icon: sampleFoldIcon(head),
        paint: readDropdownBackground(root, head, theme),
    };
}

/**
 * R11: store the last valid open-frame reading for one role before its nodes are torn down.
 * Called from every close path (and from select2:closing, before Select2 hides the dropdown).
 * Never overwrites a good snapshot with a hidden/zero-size frame.
 */
const OPEN_SNAPSHOT_THROTTLE_MS = 600;

function cancelScheduledOpenSnapshot(bar) {
    if (!bar || typeof bar !== 'object') return;
    if (bar._wboSnapshotIdleId && typeof globalThis.cancelIdleCallback === 'function') {
        try { globalThis.cancelIdleCallback(bar._wboSnapshotIdleId); } catch { /* ignore */ }
    }
    bar._wboSnapshotRelease?.();
    bar._wboSnapshotRelease = null;
    bar._wboSnapshotIdleId = null;
    if (bar._wboSnapshotTimer) {
        clearTimeout(bar._wboSnapshotTimer);
    }
    bar._wboSnapshotTimer = null;
    if (bar._wboSnapshotFrame && typeof globalThis.cancelAnimationFrame === 'function') {
        try { globalThis.cancelAnimationFrame(bar._wboSnapshotFrame); } catch { /* ignore */ }
    }
    bar._wboSnapshotFrame = null;
    bar._wboSnapshotPending = false;
}

function captureOpenVisualSnapshot(role, { root, bar, list, selectEl = null, entry = '', force = false } = {}) {
    try {
        if (!force && !isDiagnosticSnapshotEnabled()) return null;
        if (!role || !(root instanceof HTMLElement) || !(bar instanceof HTMLElement) || !(list instanceof HTMLElement)) return null;
        cancelScheduledOpenSnapshot(bar);
        if (!bar.isConnected || !bar.getClientRects().length) return null;
        const toolbar = readDropdownToolbar(bar);
        const head = [...root.querySelectorAll('.wbo-dd-group-head')].find((el) => el.getClientRects().length);
        const rail = bar.querySelector('.wbo-dd-pill-scroll, .wbo-pills');
        const hostTheme = getPowerUserSettings()?.theme || null;
        const editorSelect = role === 'editor' ? (selectEl || document.getElementById('world_editor_select')) : null;
        const fontOf = (node) => node ? getComputedStyle(node).fontFamily : null;
        const snapshot = {
            openState: 'open',
            capturedBeforeClose: true,
            at: Date.now(),
            role,
            entry: entry || (selectEl?.id ? `#${selectEl.id}` : String(root.dataset.wboInstanceRole || 'dropdown')),
            instanceId: ensureDropdownInstanceId(root),
            theme: themeSnapshot(hostTheme),
            viewport: { width: globalThis.innerWidth, height: globalThis.innerHeight, dpr: globalThis.devicePixelRatio || 1 },
            search: toolbar?.seam?.searchWrapper || toolbar?.searchWrapper || null,
            bar: toolbar?.bar || { rect: snapshotRect(bar), background: getComputedStyle(bar).backgroundColor },
            all: toolbar?.all || null,
            button: toolbar?.buttonRect || null,
            rail: {
                scrollLeft: rail?.scrollLeft ?? null,
                scrollWidth: rail?.scrollWidth ?? null,
                clientWidth: rail?.clientWidth ?? null,
            },
            heading: snapshotHeading(head, root, hostTheme),
            ...(list._wboGlobalTitleOcclusion && { titleOcclusion: list._wboGlobalTitleOcclusion }),
            ...(editorSelect && { typography: { native: fontOf(editorSelect), host: fontOf(editorSelect.parentElement),
                search: fontOf(root.querySelector('.select2-search__field')), pill: fontOf(bar.querySelector('.wbo-dd-pill')),
                heading: fontOf(head), book: fontOf(list.querySelector('.wbo-s2-title')) } }),
            background: readDropdownBackground(root, list, hostTheme),
            rowsVisible: [...list.querySelectorAll('li[role="option"], [class*="-wi-global-selector-option"]')]
                .filter((el) => !el.classList.contains('wbo-dd-pin-hidden')
                    && !el.classList.contains('wbo-global-group-collapsed')
                    && !el.classList.contains('wbo-dd-dupe-hidden')
                    && !el.classList.contains('wbo-dd-forced-hidden')
                    && el.style.display !== 'none'
                    && !el.closest('.wbo-dd-collapsed, .wbo-dd-group-hidden')).length,
        };
        (_diag.lastOpenSnapshots ??= {})[role] = snapshot;
        bar._wboLastSnapshotAt = snapshot.at;
        return snapshot;
    } catch { return null; }
}

/** Idle-deferred, per-instance throttled snapshot for open/scroll/toggle paths (zero sync layout on open). */
function scheduleOpenSnapshot(role, { root, bar, list, selectEl = null, entry = '' } = {}) {
    if (!isDiagnosticSnapshotEnabled()) return;
    if (!role || !(bar instanceof HTMLElement) || !(root instanceof HTMLElement) || !(list instanceof HTMLElement)) return;
    if (bar._wboSnapshotPending) return;
    const signal = diagnosticSignal();
    const cancel = () => cancelScheduledOpenSnapshot(bar);
    signal.addEventListener('abort', cancel, { once: true });
    bar._wboSnapshotRelease = () => signal.removeEventListener('abort', cancel);
    bar._wboSnapshotPending = true;
    const elapsed = Date.now() - (bar._wboLastSnapshotAt || 0);
    const waitMs = Math.max(0, OPEN_SNAPSHOT_THROTTLE_MS - elapsed);
    const run = () => {
        if (signal.aborted) return;
        bar._wboSnapshotRelease?.();
        bar._wboSnapshotRelease = null;
        bar._wboSnapshotPending = false;
        bar._wboSnapshotIdleId = null;
        bar._wboSnapshotTimer = null;
        if (!bar.isConnected || !root.isConnected || !list.isConnected) return;
        captureOpenVisualSnapshot(role, { root, bar, list, selectEl, entry });
    };
    const queueIdle = () => {
        if (signal.aborted) return;
        bar._wboSnapshotTimer = null;
        if (typeof globalThis.requestIdleCallback === 'function') {
            bar._wboSnapshotIdleId = globalThis.requestIdleCallback(run, { timeout: 500 });
        } else {
            bar._wboSnapshotTimer = setTimeout(run, 160);
        }
    };
    if (waitMs > 0) {
        bar._wboSnapshotTimer = setTimeout(queueIdle, waitMs);
    } else {
        queueIdle();
    }
}

/** R11 mobile counterpart: the WBO in-place editor sheet has its own rail/list nodes. */
function captureMobilePickerSnapshot({ popover, pillsEl, listEl, searchInput, activePill = null, force = false } = {}) {
    try {
        if (!force && !isDiagnosticSnapshotEnabled()) return null;
        if (!(popover instanceof HTMLElement) || !(pillsEl instanceof HTMLElement) || !(listEl instanceof HTMLElement)) return null;
        if (!pillsEl.getClientRects().length) return null;
        const pills = [...pillsEl.querySelectorAll('.wbo-pill, [data-mp-pill]')].filter((el) => el.getClientRects().length);
        const headings = [...popover.querySelectorAll('.wbo-mp-sec-head, .wbo-dd-group-head')];
        // R11-M: prefer a collapsible section head; the first visible head may be a static title.
        const head = headings.find((el) => el.getClientRects().length && (el.dataset.mpToggle || el.dataset.wboDdGroup))
            || headings.find((el) => el.getClientRects().length);
        const hostTheme = getPowerUserSettings()?.theme || null;
        const normalRow = [...listEl.querySelectorAll('.wbo-mp-row')]
            .find((row) => row.getClientRects().length && !row.classList.contains('is-selected'));
        const normalBookText = normalRow?.querySelector('.wbo-mp-row-title') || null;
        const star = normalRow?.querySelector('.wbo-mp-pin-btn');
        const theme = {
            ...themeSnapshot(hostTheme),
            palette: popover.dataset.wboPalette || '',
            themeClass: [...popover.classList].find((name) => name.startsWith('wbo-theme-')) || '',
        };
        const all = pills.find((el) => (el.dataset.mpPill || '') === '__all__');
        const button = pillsEl.querySelector('.wbo-pill-expand-btn') || popover.querySelector('#wbo-mp-expand');
        const snapshot = {
            openState: 'open',
            capturedBeforeClose: true,
            at: Date.now(),
            role: 'editor',
            entry: 'mobile-popover',
            instanceId: (popover.dataset.wboMpInstance ||= `mp-${++_dropdownInstanceSeq}`),
            theme,
            viewport: { width: globalThis.innerWidth, height: globalThis.innerHeight, dpr: globalThis.devicePixelRatio || 1 },
            search: { rect: snapshotRect(searchInput), valueLength: String(searchInput?.value || '').length },
            bar: { rect: snapshotRect(pillsEl), background: getComputedStyle(pillsEl).backgroundColor, image: getComputedStyle(pillsEl).backgroundImage },
            all: snapshotRect(all),
            button: snapshotRect(button),
            rail: { scrollLeft: pillsEl.scrollLeft, scrollWidth: pillsEl.scrollWidth, clientWidth: pillsEl.clientWidth },
            pills: pills.slice(0, 40).map((pill) => ({ id: pill.dataset.mpPill || '', active: pill.classList.contains('is-active'), rect: snapshotRect(pill) })),
            heading: snapshotHeading(head, popover, hostTheme),
            bookText: normalBookText ? { color: getComputedStyle(normalBookText).color,
                paint: readDropdownBackground(popover, normalBookText, hostTheme) } : null,
            typography: { native: getComputedStyle(document.getElementById('world_editor_select') || popover).fontFamily,
                host: getComputedStyle(document.getElementById('world_editor_select')?.parentElement || document.body).fontFamily,
                search: searchInput ? getComputedStyle(searchInput).fontFamily : null,
                pill: pills.length ? getComputedStyle(pills[0]).fontFamily : null,
                heading: head ? getComputedStyle(head).fontFamily : null,
                book: normalBookText ? getComputedStyle(normalBookText).fontFamily : null },
            favorite: star ? { color: getComputedStyle(star).color, artworkKeyline: popover.hasAttribute('data-wbo-artwork-star') } : null,
            background: readDropdownBackground(popover, listEl, hostTheme),
            rowsVisible: listEl._wboCapInfo?.visibleBookRows ?? 0,
            stickyHeadOcclusion: listEl._wboStickyHeadOcclusion || null,
            activePill,
        };
        (_diag.lastOpenSnapshots ??= {}).editor = snapshot;
        return snapshot;
    } catch { return null; }
}

function recordDropdownSnapshot(selectEl, phase, options) {
    if (!isDiagnosticSnapshotEnabled()) return null;
    const rebuilt = options?.rebuilt ?? false;
    if (!selectEl || typeof document === 'undefined') return null;
    try {
        const rawDropdownEl = globalThis.jQuery?.(selectEl)?.data('select2')?.$dropdown?.[0];
        const dropdownEl = resolveDropdownNode(rawDropdownEl);
        if (!(dropdownEl instanceof HTMLElement)) return null;
        const s = dropdownStructure(dropdownEl);
        const mounted = selectEl.selectedOptions?.length || 0;
        const reinsertedFresh = phase === 'open' && s.reinserted
            && dropdownEl.dataset.wboBarReinsertedLogged !== '1';
        if (reinsertedFresh) dropdownEl.dataset.wboBarReinsertedLogged = '1';
        const reasons = classifyDropdownCauses({
            ...s,
            mounted,
            rebuilt,
            reinserted: reinsertedFresh,
            impossible: phase === 'open' && s.impossible,
            clipped: phase === 'open' && s.clipped,
            hasGroupsData: Boolean(_latestClassification?.orderedSections?.length),
        });
        const entry = {
            at: new Date().toISOString(),
            phase,
            instanceId: ensureDropdownInstanceId(dropdownEl),
            dropdownId: dropdownLogId(dropdownEl),
            dropdownRawClass: String(rawDropdownEl?.className || ''),
            dropdownNodeClass: String(dropdownEl.className || ''),
            isPrimary: selectEl === getPrimaryGlobalSelectEl() || selectEl.id === 'world_editor_select',
            bars: s.bars,
            pills: s.pills,
            groupHeads: s.groupHeads,
            rows: s.rows,
            groups: s.groupsFiltered,
            groupsRaw: s.groupsRaw,
            groupsFiltered: s.groupsFiltered,
            hasGroupsData: Boolean(_latestClassification?.orderedSections?.length),
            clipped: s.clipped,
            rebuilt: Boolean(rebuilt),
            barH: s.barH,
            barInDropdown: s.barInDropdown,
            barOwnsNode: s.barOwnsNode,
            barVisible: s.barVisible,
            barAttachOk: dropdownEl.dataset.wboBarAttachOk === '1',
            barAttachReverted: Number(dropdownEl.dataset.wboBarAttachReverted || 0),
            hostGeometry: JSON.parse(dropdownEl.dataset.wboBarHostGeometry || 'null'),
            barParentChain: barParentChain(dropdownEl.querySelector('.wbo-global-dd-bar, .wbo-dd-filter-bar')),
            groupsSource: s.groupsSource,
            pillLabelsSource: s.pillLabelsSource,
            barHiddenReason: s.barHiddenReason,
            reason: reasons.join('|') || 'ok',
        };
        _dropdownOpenLog.push(entry);
        while (_dropdownOpenLog.length > DROPDOWN_LOG_MAX) _dropdownOpenLog.shift();
        dropdownEl.dataset.wboLastReason = entry.reason;
        return entry;
    } catch { return null; }
}

function measureRowGeometry(root, row, label = '') {
    if (!(root instanceof HTMLElement) || !(row instanceof HTMLElement) || !row.getClientRects().length) return null;
    const rr = row.getBoundingClientRect();
    const isHead = row.matches?.('li.select2-results__group, .wbo-dd-group-head, .wbo-mp-sec-head');
    const title = row.querySelector('.wbo-mp-row-title, .wbo-s2-title, .wbo-group-name');
    const text = row.querySelector('.wbo-mp-row-text, .wbo-s2-main');
    const main = row.querySelector('.wbo-mp-row-main, .wbo-s2-item');
    const star = row.querySelector('.wbo-mp-pin-btn, .wbo-s2-pin-btn');
    const actions = row.querySelector('.wbo-mp-row-actions, .wbo-s2-right');
    const tr = title?.getBoundingClientRect?.();
    const rowPadLeft = Math.round(parseFloat(getComputedStyle(row).paddingLeft) || 0);
    const textLeft = (() => {
        // 分组标题不是行：统一按 padding 量（chevron 图标不算缩进），保证 R4 的 1px 判据。
        if (isHead) return rowPadLeft;
        if (tr) return Math.round(tr.left - rr.left);
        try {
            const firstText = [...row.querySelectorAll('*')].find((el) => el instanceof HTMLElement && (el.textContent || '').trim());
            if (firstText) return Math.round(firstText.getBoundingClientRect().left - rr.left);
            const range = document.createRange();
            range.selectNodeContents(row);
            return Math.round(range.getBoundingClientRect().left - rr.left);
        } catch { return rowPadLeft; }
    })();
    return {
        label,
        // 标题节点缺失时用文本 Range 兜底：诊断里不允许出现 null / 0 的"量到外层"值。
        titleLeft: textLeft,
        measuredAs: title ? 'book-title' : isHead ? 'group-heading' : 'text-range',
        titleViewportLeft: tr?.left ?? null,
        titleListLeft: tr ? tr.left - root.getBoundingClientRect().left : null,
        rowPadLeft,
        textPadLeft: text ? Math.round(parseFloat(getComputedStyle(text).paddingLeft) || 0) : 0,
        iconSlotWidth: main ? Math.round(parseFloat(getComputedStyle(main, '::before').width) || 0) : 0,
        actions: star ? (() => {
            const scroller = row.closest('#wbo-mp-list, .select2-results__options, .select2-results, .wbo-foreign-options');
            const scrollbarWidth = scroller ? Math.max(0, Math.round(scroller.offsetWidth - scroller.clientWidth)) : 0;
            const listVisibleRight = scroller ? Math.round(scroller.getBoundingClientRect().right - scrollbarWidth) : Math.round(rr.right);
            const starRect = star.getBoundingClientRect();
            return {
                listVisibleRight,
                rowRight: Math.round(rr.right),
                starRight: Math.round(starRect.right),
                gap: Math.round(listVisibleRight - starRect.right),
                actionsWidth: actions ? Math.round(actions.getBoundingClientRect().width) : 0,
                scrollbarWidth,
            };
        })() : null,
    };
}

function collectRowGeometry(results = null) {
    const out = { picker: {}, desktop: {} };
    try {
        const picker = document.getElementById('wbo-mp-list');
        if (picker) {
            // W3：折叠态的块没有行 → 退到该块的标题按钮量一次，别把外层容器当行（titleLeft=0）。
            const anchorOf = (section) => {
                if (!section) return null;
                return section.querySelector('.wbo-mp-row')
                    || section.querySelector(':scope > .wbo-mp-sec-head')
                    || section.querySelector('.wbo-mp-sec-head');
            };
            const globalsSec = picker.querySelector('[data-mp-globals-sec]')
                || picker.querySelector('[data-mp-toggle="__globals__"]')?.closest('.wbo-mp-sec');
            const favSec = picker.querySelector('[data-mp-toggle="__pinned__"]')?.closest('.wbo-mp-sec');
            const normalSec = picker.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec)');
            const globalsRow = anchorOf(globalsSec);
            const favoritesRow = anchorOf(favSec);
            const normalRow = anchorOf(normalSec);
            const fallback = picker.querySelector('.wbo-mp-row') || picker.querySelector('.wbo-mp-sec-head');
            for (const [key, row] of [['globals', globalsRow || fallback], ['favorites', favoritesRow || fallback], ['normal', normalRow || fallback]]) {
                const geometry = measureRowGeometry(picker, row, key);
                if (geometry) out.picker[key] = geometry;
            }
        }
        const dropdown = results || document.querySelector('.select2-dropdown .select2-results__options');
        if (dropdown) {
            const allRows = dropdown.querySelectorAll('li.select2-results__option:not(.select2-results__option--group):not(.select2-results__option--message)');
            // W3：块折叠时没有行 → 直接量该块标题（li 本身），别再回落到外层行。
            const headOf = (gid) => {
                const escapedGid = CSS.escape(String(gid));
                return dropdown.querySelector(`li[data-wbo-dd-group="${escapedGid}"], .wbo-dd-group-head[data-wbo-dd-group="${escapedGid}"]`);
            };
            let firstVisible = null;
            let secondVisible = null;
            let globalsMatch = null;
            let favoritesMatch = null;
            let normalMatch = null;
            for (const row of allRows) {
                if (row.classList.contains('wbo-dd-pin-hidden')
                    || row.classList.contains('wbo-global-group-collapsed')
                    || row.classList.contains('wbo-dd-dupe-hidden')
                    || row.classList.contains('wbo-dd-forced-hidden')
                    || row.style.display === 'none') continue;
                const isGlobal = (!globalsMatch || !normalMatch) && (row.dataset.wboFoldRowGroup === ACTIVE_GLOBAL_SECTION_ID
                    || Boolean(row.closest('li[data-wbo-dd-group="__globals__"]'))
                    || Boolean(row.querySelector('.wbo-s2-badge.is-global')));
                const isFav = !favoritesMatch && !isGlobal && row.dataset.wboFoldRowGroup !== ACTIVE_GLOBAL_SECTION_ID
                    && Boolean(row.querySelector('.wbo-s2-pin-btn.is-pinned'));
                const wantsRow = !firstVisible || !secondVisible
                    || (!globalsMatch && isGlobal)
                    || isFav
                    || (!normalMatch && !isGlobal);
                if (!wantsRow) continue;
                if (!row.getClientRects().length) continue;
                if (!firstVisible) firstVisible = row;
                else if (!secondVisible) secondVisible = row;
                if (!globalsMatch && isGlobal) globalsMatch = row;
                if (isFav && row !== globalsMatch) favoritesMatch = row;
                if (!normalMatch && !isGlobal) normalMatch = row;
                if (globalsMatch && favoritesMatch && normalMatch) break;
            }
            const globalsRow = globalsMatch || headOf(ACTIVE_GLOBAL_SECTION_ID) || firstVisible;
            const favoritesRow = favoritesMatch || headOf(SPECIAL_GROUPS.PINNED) || secondVisible || firstVisible;
            const normalRow = normalMatch || firstVisible;
            for (const [key, row] of [['globals', globalsRow], ['favorites', favoritesRow], ['normal', normalRow]]) {
                const geometry = measureRowGeometry(dropdown, row, key);
                if (geometry) out.desktop[key] = geometry;
            }
        }
    } catch { /* ignore */ }
    return out;
}

function desktopGeometrySafe(geometry) {
    const g = geometry || {};
    return {
        globals: g.globals || { reason: 'absent', absentBecause: 'no-globals-block' },
        favorites: g.favorites || { reason: 'absent', absentBecause: 'no-favorites-block' },
        normal: g.normal || { reason: 'absent', absentBecause: 'no-normal-group' },
    };
}

export {
    bindDropdownPillsExpansion,
    cancelScheduledOpenSnapshot,
    captureMobilePickerSnapshot,
    captureOpenVisualSnapshot,
    clearEnhancedPresetGroups,
    collectRowGeometry,
    createDropdownFilterBar,
    desktopGeometrySafe,
    enhancePresetDropdownGroups,
    ensureDropdownBar,
    ensureDropdownInstanceId,
    findScrollableListEl,
    fitBookLabels,
    isDiagnosticSnapshotEnabled,
    measureRowGeometry,
    mountEnhancedDropdownBar,
    recordDropdownSnapshot,
    rememberEditorListAnchor,
    restoreEditorListPosition,
    scheduleOpenSnapshot,
    setDiagnosticSnapshotEnabled,
    storeDropdownBarCheck,
    syncMobileEditorCharacterRows,
    themeIdentity,
    themeLabel,
};
