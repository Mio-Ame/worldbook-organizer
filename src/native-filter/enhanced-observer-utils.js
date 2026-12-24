import { cancelPendingSurfaceRefresh } from './enhanced-theme.js';
import { _containerObserverMap, _activeEnhancedObservers } from './runtime-state.js';
export { _containerObserverMap, _activeEnhancedObservers };
/**
 * observer utility helpers for the enhanced popovers.
 *
 * Extracted from src/native-filter.js. The hub re-imports the helpers it still calls;
 * borrowed DOM and listeners are restored here when the enhancement closes or stops.
 */

import { SCRIPT_THEME_PROPERTIES } from './enhanced-theme.js';
import {
    _observersActive,
    detectEnhancedPopoverRole,
    enhanceCustomDropdownPopover,
    getEnhancedOptionNodes,
    getEnhancedPopoverOptionText,
    unbindDrawerSafeBubbleGuard,
} from './runtime-state.js';
import { captureOpenVisualSnapshot, isDiagnosticSnapshotEnabled } from './dropdown-bar.js';

/** @type {WeakMap<HTMLElement, MutationObserver>} */
export const _hostObserverMap = new WeakMap();
/** @type {Set<HTMLElement>} */

export const _observedContainers = new Set();
/** @type {Set<HTMLElement>} */

export const _observedHosts = new Set();
/** @type {Set<any>} */

export const _activePopoverRestoreTimers = new Set();
/** @type {Map<HTMLElement, { kind: 'raf' | 'timeout', id: any }>} */

export const _pendingContainerEnhance = new Map();
/** @type {Set<any>} */

export const _activeEnhancedRafs = new Set();

const _borrowedListeners = new WeakMap();

const _borrowedLayouts = new WeakMap();

export function listenOnBorrowed(target, type, listener, options) {
    target.addEventListener(type, listener, options);
    let listeners = _borrowedListeners.get(target);
    if (!listeners) _borrowedListeners.set(target, listeners = []);
    listeners.push([type, listener, options]);
    target.dataset.wboBorrowedListeners = '1';
}

export function rememberBorrowedLayout(host) {
    const rows = new Set(getEnhancedOptionNodes(host));
    const previous = _borrowedLayouts.get(host);
    if (previous && [...rows].every((row) => previous.rows.has(row))) return;
    let children = [...host.childNodes];
    if (previous && [...rows].some((row) => previous.rows.has(row))) {
        const added = children.filter((node) => !previous.children.includes(node)
            && !(node instanceof Element && node.matches('.wbo-pop-section, [data-wbo-ui]')));
        children = [...previous.children.filter((node) => !previous.rows.has(node) || rows.has(node)), ...added];
    }
    _borrowedLayouts.set(host, { rows, children });
    host.dataset.wboBorrowedLayout = '1';
}

export function restoreBorrowedPopover(container) {
    if (!container) return;
    // R11: capture while the enhanced dropdown is still laid out.
    try {
        const bar = container.querySelector('.wbo-pop-filter-bar');
        const list = container.querySelector('.gr-options-container, .gr-options');
        const role = container.dataset.wboPopoverRole === 'editor' ? 'enhancedEditor'
            : container.dataset.wboPopoverRole === 'global' ? 'enhancedGlobal' : null;
        if (isDiagnosticSnapshotEnabled() && role && bar && list) captureOpenVisualSnapshot(role, { root: container, bar, list, entry: 'enhanced-dropdown' });
    } catch { /* diagnostics must not block close */ }
    try { container._wboRemoveSearchPanel?.(); } catch { /* ignore */ }
    delete container._wboRemoveSearchPanel;
    try { container._wboSearchPanelWatcher?.disconnect?.(); } catch { /* ignore */ }
    container._wboSearchPanelWatcher = null;
    const searchPanel = container._wboSearchPanel;
    if (searchPanel instanceof HTMLElement) {
        try { unbindDrawerSafeBubbleGuard(searchPanel); } catch { /* ignore */ }
        searchPanel.remove();
    }
    const searchPanelHost = container._wboSearchPanelListHost;
    if (searchPanelHost instanceof HTMLElement) searchPanelHost.style.removeProperty('display');
    container._wboSearchPanelListHost = null;
    container._wboSearchPanel = null;
    container._wboSearchPanelMount = null;
    container.classList.remove('wbo-enhanced-searching');
    container._wboReleaseResultsSurface?.();
    delete container._wboReleaseResultsSurface;
    delete container._wboRefreshSurface;
    delete container._wboSurfaceHost;
    try { container._wboFilterBarDispose?.(); } catch { /* ignore */ }
    delete container._wboFilterBarDispose;
    try { container._wboPresetFilterBarDispose?.(); } catch { /* ignore */ }
    delete container._wboPresetFilterBarDispose;
    try { container._wboDisposeGlobalSync?.(); } catch { /* ignore */ }
    delete container._wboDisposeGlobalSync;
    delete container._wboGlobalSyncBound;
    delete container._wboGlobalSyncObserver;
    cancelPendingSurfaceRefresh();
    container._wboPopState?.cancelRestore?.();
    for (const host of container.querySelectorAll('[data-wbo-borrowed-layout]')) restoreBorrowedLayout(host);
    if (container.hasAttribute('data-wbo-borrowed-layout')) restoreBorrowedLayout(container);
    container.querySelectorAll('.wbo-pop-filter-bar, .wbo-preset-filter-bar, .wbo-pop-search, .wbo-enhanced-search-panel, .wbo-enhanced-picker-clear, .wbo-s2-right, [data-wbo-editing-badge]').forEach((node) => {
        try { unbindDrawerSafeBubbleGuard(node); } catch { /* ignore */ }
        node.remove();
    });
    container.querySelectorAll('.wbo-enhanced-sticky').forEach((node) => node.replaceWith(...node.children));
    for (const row of getEnhancedOptionNodes(container)) {
        // WHY: Restore borrowed text before the host's controls, preserving node identity and order on disable.
        const label = row.querySelector(':scope > .wbo-gr-world-title');
        for (const holder of row.querySelectorAll(':scope > .wbo-orig-text')) {
            if (label) {
                label.before(...holder.childNodes);
                holder.remove();
            } else holder.replaceWith(...holder.childNodes);
        }
        label?.remove();
    }
    for (const node of [container, ...container.querySelectorAll('*')]) {
        for (const [type, listener, options] of _borrowedListeners.get(node) || []) node.removeEventListener(type, listener, options);
        _borrowedListeners.delete(node);
        unbindDrawerSafeBubbleGuard(node);
        for (const cls of ['wbo-has-pin', 'wbo-pop-search-hidden', 'wbo-dd-pin-hidden', 'wbo-preset-group-hidden', 'wbo-enhanced-clear-option']) node.classList.remove(cls);
        for (const key of Object.keys(node.dataset || {})) if (key.startsWith('wbo')) delete node.dataset[key];
        for (const key of SCRIPT_THEME_PROPERTIES) node.style?.removeProperty?.(`--wbo-script-${key}`);
        node.style?.removeProperty?.('--wbo-enhanced-toolbar-height');
    }
    delete container._wboPopState;
    delete container._wboOnPinChanged;
}

function restoreBorrowedLayout(host) {
    const layout = _borrowedLayouts.get(host);
    if (!layout) return;
    const live = new Set(getEnhancedOptionNodes(host));
    // Restore only this render generation; never resurrect options removed by the host.
    for (const child of layout.children) {
        if (live.has(child) || (child instanceof Element && child.matches('.gr-group-label') && [...layout.rows].some((row) => live.has(row)))) host.appendChild(child);
    }
    host.querySelectorAll(':scope > .wbo-pop-section').forEach((section) => {
        for (const row of getEnhancedOptionNodes(section)) host.appendChild(row);
        section.remove();
    });
    _borrowedLayouts.delete(host);
}

export function scheduleEnhancedRaf(cb) {
    if (!_observersActive || typeof requestAnimationFrame !== 'function') return null;
    let done = false;
    let id = null;
    id = requestAnimationFrame(() => {
        done = true;
        if (id !== null && id !== undefined) _activeEnhancedRafs.delete(id);
        if (!_observersActive) return;
        cb();
    });
    if (!done && id !== null && id !== undefined) {
        _activeEnhancedRafs.add(id);
    }
    return id;
}

function isWboInjectedMutationNode(node) {
    if (!(node instanceof Element)) return false;
    return Boolean(
        node.hasAttribute('data-wbo-ui') ||
        node.classList.contains('wbo-pop-filter-bar') ||
        node.classList.contains('wbo-gr-pin-btn') ||
        node.classList.contains('wbo-dd-group-head') ||
        node.classList.contains('wbo-s2-right') ||
        node.classList.contains('wbo-pop-section'),
    );
}

export function markIfPersistentPopover(el) {
    // WHY: Our detached search panel hides a direct-row list, not the host popup's open lifecycle (R3/R13).
    if (el?._wboSearchPanelListHost === el && el._wboSearchPanel?.isConnected && !el.hidden) return;
    if (el instanceof HTMLElement && (el.hidden || el.style.display === 'none')) {
        el.dataset.wboPersistentPopover = '1';
        delete el.dataset.wboGlobalOpen;
    }
}

function hasNonWboMutation(mutations) {
    if (!Array.isArray(mutations) || mutations.length === 0) return true;
    for (const m of mutations) {
        if (m?.type === 'attributes') continue;
        const added = m?.addedNodes ? Array.from(m.addedNodes) : [];
        const removed = m?.removedNodes ? Array.from(m.removedNodes) : [];
        if (added.length === 0 && removed.length === 0) return true;
        if (added.some((n) => !isWboInjectedMutationNode(n)) || removed.some((n) => !isWboInjectedMutationNode(n))) {
            return true;
        }
    }
    return false;
}

export function scheduleContainerReEnhance(containerEl) {
    if (!_observersActive || !(containerEl instanceof HTMLElement) || _pendingContainerEnhance.has(containerEl)) return;
    let done = false;
    const handle = { kind: 'timeout', id: null };
    _pendingContainerEnhance.set(containerEl, handle);
    const run = () => {
        done = true;
        _pendingContainerEnhance.delete(containerEl);
        if (!_observersActive || !containerEl.isConnected || containerEl.dataset.wboEnhancing === '1') return;
        enhanceCustomDropdownPopover(containerEl);
    };
    if (typeof requestAnimationFrame === 'function') {
        handle.kind = 'raf';
        handle.id = requestAnimationFrame(run);
    } else {
        handle.kind = 'timeout';
        handle.id = setTimeout(run, 0);
    }
    if (done) {
        _pendingContainerEnhance.delete(containerEl);
    }
}

/**
 * 从 mutation 记录里挑出"可能是选项行"的新增节点（AGENTS §25 / 卡顿 M5）。
 * 只认这几种结构：`li`、`[role="option"]`、`[data-value]`、带 `option` 语义的 class。
 * 返回 `null` 表示"这次变化无法增量判断"，调用方退回一次全量扫描。
 * @param {MutationRecord[]} mutations
 * @returns {Element[] | null}
 */
function collectAddedOptionNodes(mutations) {
    const out = [];
    for (const m of mutations) {
        if (m.type !== 'childList') return null;
        // 有移除时顺序可能整体错位，增量判断不可靠 → 交给调用方做一次全量。
        if (m.removedNodes && m.removedNodes.length > 0) return null;
        for (const node of m.addedNodes || []) {
            if (!(node instanceof Element)) continue;
            if (isWboInjectedMutationNode(node)) continue;
            if (node.matches?.('li, [role="option"], [data-value], [data-s2-text]')) out.push(node);
            node.querySelectorAll?.('li, [role="option"], [data-value], [data-s2-text]')
                .forEach((child) => { if (!isWboInjectedMutationNode(child)) out.push(child); });
        }
    }
    return out;
}

export function handleEnhancedContainerMutations(containerEl, mutations) {
    if (!_observersActive || !containerEl.isConnected || containerEl.dataset.wboEnhancing === '1') return;
    const reopeningGlobal = !containerEl.hidden && containerEl.style.display !== 'none' &&
        !containerEl.dataset.wboGlobalOpen && containerEl.dataset.wboPopoverRole === 'global';
    if (!reopeningGlobal && !hasNonWboMutation(mutations)) return;
    const nextRole = detectEnhancedPopoverRole(containerEl);
    const hasStaleState = Boolean(
        containerEl.dataset.wboPopoverRole ||
        containerEl.dataset.wboBubbleGuarded ||
        containerEl._wboPopState ||
        containerEl.querySelector('.wbo-pop-filter-bar, .wbo-preset-filter-bar'),
    );
    if (!nextRole) {
        if (hasStaleState || containerEl.dataset.wboSourceRole === 'preset') {
            enhanceCustomDropdownPopover(containerEl);
        }
        return;
    }
    const roleChanged = containerEl.dataset.wboPopoverRole !== nextRole;
    const notReady = containerEl.dataset.wboPopoverReady !== '1';
    // 容器整体重建 / 角色变了 / 还没增强过 → 必须全量（只有这一次）。
    if (reopeningGlobal || roleChanged || notReady) {
        const curOpts = getEnhancedOptionNodes(containerEl);
        const needsEnhance = reopeningGlobal || roleChanged || notReady || curOpts.some((o) => {
            const txt = getEnhancedPopoverOptionText(o);
            return txt && !txt.startsWith('---') && !o.querySelector('.wbo-gr-pin-btn');
        });
        if (needsEnhance) scheduleContainerReEnhance(containerEl);
        return;
    }
    // 已经是增强态：只检查**本次新增**的行有没有漏挂收藏按钮（不再整树 querySelectorAll）。
    const added = collectAddedOptionNodes(mutations);
    if (added === null) {
        scheduleContainerReEnhance(containerEl);
        return;
    }
    const missing = added.some((o) => {
        const txt = getEnhancedPopoverOptionText(o);
        return txt && !txt.startsWith('---') && !o.querySelector('.wbo-gr-pin-btn');
    });
    if (missing) scheduleContainerReEnhance(containerEl);
}

export function ensureEnhancedContainerObserver(containerEl) {
    if (!_observersActive || !(containerEl instanceof HTMLElement) || _containerObserverMap.has(containerEl)) return;
    if (typeof MutationObserver !== 'function') return;
    if (_observedContainers.size > 32) {
        for (const el of _observedContainers) {
            if (!el.isConnected) {
                const oldObs = _containerObserverMap.get(el);
                if (oldObs) {
                    try { oldObs.disconnect(); } catch { /* ignore */ }
                    _activeEnhancedObservers.delete(oldObs);
                    _containerObserverMap.delete(el);
                }
                _observedContainers.delete(el);
            }
        }
    }
    markIfPersistentPopover(containerEl);
    const containerObs = new MutationObserver((mutations) => {
        markIfPersistentPopover(containerEl);
        handleEnhancedContainerMutations(containerEl, mutations);
    });
    containerObs.observe(containerEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'hidden'],
    });
    _containerObserverMap.set(containerEl, containerObs);
    _observedContainers.add(containerEl);
    _activeEnhancedObservers.add(containerObs);
}

/**
 * Progressively enhance custom select popovers when they open for
 * `#world_editor_select` / `#world_info`:
 * - Reorganizes the existing live option nodes in place (preserving all click/touch
 *   listeners and styling!) into collapsible user groups + in-dropdown group filter pills!
 * @param {HTMLElement} containerEl
 */
