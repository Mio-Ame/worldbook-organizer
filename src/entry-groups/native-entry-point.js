import { getCurrentEditorWorldName, getNativeGroupingPreferences } from './host.js';
import { clearFramelessNativeButton, syncFramelessNativeButtons } from '../native-filter/bar-mount.js';

const CONTROLS_ID = 'weg-native-entry-controls';
let currentActions = null;
let entryObserver = null;
let entryTargets = new Set();
let entryFrame = 0;
let pageSizeShell = null;
let pageSizeShellHadClass = false;
let searchControlsHost = null;
let searchControlsHostHadClass = false;
let paginationControlsHost = null;
let paginationControlsHostHadClass = false;
let pageHeightOwner = null;
let pageHeightOriginal = null;

function restorePageHeight() {
    if (!pageHeightOwner) return;
    if (pageHeightOriginal?.value) pageHeightOwner.style.setProperty('--weg-native-page-height', pageHeightOriginal.value, pageHeightOriginal.priority);
    else pageHeightOwner.style.removeProperty('--weg-native-page-height');
    pageHeightOwner = null;
    pageHeightOriginal = null;
}

function setPageHeight(pagination, value) {
    if (pageHeightOwner !== pagination) {
        restorePageHeight();
        if (!pagination) return;
        pageHeightOwner = pagination;
        pageHeightOriginal = {
            value: pagination.style.getPropertyValue('--weg-native-page-height'),
            priority: pagination.style.getPropertyPriority('--weg-native-page-height'),
        };
    }
    if (value) pagination.style.setProperty('--weg-native-page-height', value);
    else restorePageHeight();
}

function setPageSizeShell(shell) {
    if (pageSizeShell === shell) return;
    if (pageSizeShell && !pageSizeShellHadClass) pageSizeShell.classList.remove('weg-native-page-size');
    pageSizeShell = shell;
    pageSizeShellHadClass = shell?.classList.contains('weg-native-page-size') || false;
    shell?.classList.add('weg-native-page-size');
}

function setSearchControlsHost(host) {
    if (searchControlsHost === host) return;
    if (searchControlsHost && !searchControlsHostHadClass) searchControlsHost.classList.remove('weg-search-with-controls');
    searchControlsHost = host;
    searchControlsHostHadClass = host?.classList.contains('weg-search-with-controls') || false;
    host?.classList.add('weg-search-with-controls');
}

function setPaginationControlsHost(pagination) {
    if (paginationControlsHost === pagination) return;
    if (paginationControlsHost && !paginationControlsHostHadClass) paginationControlsHost.classList.remove('weg-has-native-controls');
    paginationControlsHost = pagination;
    paginationControlsHostHadClass = pagination?.classList.contains('weg-has-native-controls') || false;
    pagination?.classList.add('weg-has-native-controls');
}

function stopEntryObserver() {
    entryObserver?.disconnect();
    entryObserver = null;
    entryTargets.clear();
    if (entryFrame) cancelAnimationFrame(entryFrame);
    entryFrame = 0;
}

function watchEntryShell(pagination, list) {
    if (typeof MutationObserver !== 'function') return;
    const targets = new Set();
    // Watch shell children, never the entry list or its individual rows.
    const sizeShell = pagination?.querySelector('.paginationjs-size-changer');
    const pageShell = pagination?.querySelector('.paginationjs');
    for (const start of [sizeShell, pageShell, pagination, list?.parentElement,
        document.getElementById('world_popup'), document.getElementById('WorldInfo'), document.body]) {
        for (let node = start; node && node !== document.documentElement; node = node.parentElement) {
            targets.add(node);
            if (node === document.body) break;
        }
    }
    if (entryObserver && targets.size === entryTargets.size && [...targets].every((node) => entryTargets.has(node))) return;
    stopEntryObserver();
    entryTargets = targets;
    const observer = new MutationObserver((records) => {
        if (entryObserver !== observer || !currentActions || entryFrame) return;
        const anchors = '#WorldInfo, #world_popup, #world_info_pagination, #world_popup_entries_list, #weg-native-entry-controls';
        const changed = records.some((record) => record.target === pagination || record.target === pageShell || record.target === sizeShell || [...record.addedNodes, ...record.removedNodes].some((node) =>
            node instanceof Element && (entryTargets.has(node) || node.matches(anchors) || node.querySelector(anchors)),
        ));
        if (!changed) return;
        entryFrame = requestAnimationFrame(() => {
            entryFrame = 0;
            if (entryObserver === observer && currentActions) syncNativeEntryPoint(currentActions);
        });
    });
    entryObserver = observer;
    for (const target of targets) observer.observe(target, { childList: true });
}

export function revealNativeEntryGroup(worldName, uid) {
    if (getNativeGroupingPreferences().active) currentActions?.revealEntryGroup?.(worldName, uid);
}

// Keep the entry point available without importing the native list enhancement.
export function syncNativeEntryPoint(actions) {
    currentActions = actions;
    const { enabled, active, showButton } = getNativeGroupingPreferences();
    const pagination = document.getElementById('world_info_pagination');
    const list = document.getElementById('world_popup_entries_list');
    const anchor = pagination || list;
    let controls = document.getElementById(CONTROLS_ID);
    if (!showButton) {
        stopEntryObserver();
        setPageSizeShell(null);
        setSearchControlsHost(null);
        setPaginationControlsHost(null);
        setPageHeight(null);
        controls?.remove();
        return;
    }
    watchEntryShell(pagination, list);
    if (!anchor || !getCurrentEditorWorldName()) {
        setPageSizeShell(null);
        setSearchControlsHost(null);
        setPaginationControlsHost(null);
        setPageHeight(null);
        controls?.remove();
        return;
    }
    const size = pagination?.querySelector('select');
    const sizeShell = size?.closest('.paginationjs-size-changer')
        || (size && pagination?.contains(size) ? size.parentElement : null);
    // WHY: Keep grouping controls beside the native per-page selector. If the host is still rendering that
    // control, wait for the observed pagination mutation instead of inserting a new toolbar row.
    if (pagination && !sizeShell) {
        setPageSizeShell(null);
        setSearchControlsHost(null);
        setPaginationControlsHost(null);
        setPageHeight(null);
        controls?.remove();
        return;
    }
    if (!controls?.querySelector('#weg-native-group-manager > .weg-native-entry-label')
        || controls.querySelector('#weg-native-group-manager > .weg-native-entry-label')?.textContent !== '管理分组'
        || !controls.querySelector('#weg-native-group-enabled > .weg-native-entry-track > span')) {
        controls?.remove();
        controls = document.createElement('div');
        controls.id = CONTROLS_ID;
        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'weg-native-group-manager';
        button.className = 'menu_button weg-native-entry-manager';
        button.title = '管理分组';
        button.setAttribute('aria-label', '打开分组管理窗口');
        button.innerHTML = '<span class="weg-native-entry-label">管理分组</span>';
        button.addEventListener('click', () => void currentActions?.openPanel({ worldName: getCurrentEditorWorldName() }));
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.id = 'weg-native-group-enabled';
        toggle.className = 'menu_button weg-native-entry-switch';
        toggle.setAttribute('role', 'switch');
        toggle.setAttribute('aria-label', '分组视图');
        toggle.innerHTML = '<span class="weg-native-visibility-label">分组</span><span class="weg-native-entry-track" aria-hidden="true"><span></span></span>';
        toggle.addEventListener('click', () => currentActions?.setActive(!getNativeGroupingPreferences().active));
        controls.append(button, toggle);
        for (const type of ['mousedown', 'click']) controls.addEventListener(type, (event) => event.stopPropagation());
        controls.addEventListener('touchstart', (event) => event.stopPropagation(), { passive: true });
    }
    const toggle = controls.querySelector('#weg-native-group-enabled');
    toggle.disabled = !enabled;
    const checked = String(active);
    if (toggle.getAttribute('aria-checked') !== checked) toggle.setAttribute('aria-checked', checked);
    const label = toggle.querySelector('.weg-native-visibility-label');
    if (label.textContent !== '分组') label.textContent = '分组';
    toggle.title = !enabled ? '请先在条目分组设置中允许原生分组显示' : `分组视图：${active ? '开启' : '关闭'}`;
    const sizeOffsetH = size?.offsetHeight || 0;
    if (sizeOffsetH) {
        if (controls._wegLastSizeEl !== size || controls._wegLastSizeOffsetH !== sizeOffsetH) {
            controls._wegLastSizeEl = size;
            controls._wegLastSizeOffsetH = sizeOffsetH;
            controls._wegLastSizeHeight = `${size.getBoundingClientRect().height}px`;
            controls._wegLastSizeFont = getComputedStyle(size).fontSize;
        }
        setPageHeight(pagination, controls._wegLastSizeHeight);
        controls.style.setProperty('--weg-native-page-height', controls._wegLastSizeHeight);
        controls.style.setProperty('--weg-native-page-font', controls._wegLastSizeFont);
    } else {
        controls._wegLastSizeEl = null;
        controls._wegLastSizeOffsetH = 0;
        setPageHeight(null);
        controls.style.removeProperty('--weg-native-page-height');
    }
    setPageSizeShell(sizeShell);
    if (sizeShell) {
        if (controls.parentElement !== sizeShell) sizeShell.append(controls);
    } else {
        const pinned = document.getElementById('weg-native-pinned-entries');
        const before = pinned?.nextElementSibling === list ? pinned : list;
        if (before.previousElementSibling !== controls) before.before(controls);
    }
    setSearchControlsHost(pagination?.parentElement || null);
    setPaginationControlsHost(pagination || null);
    const selectRef = size || document.getElementById('world_info_sort_order') || document.getElementById('world_editor_select');
    syncFramelessNativeButtons(controls.querySelectorAll(':scope > .menu_button'), selectRef);
}

export function removeNativeEntryPoint() {
    currentActions = null;
    stopEntryObserver();
    setPageSizeShell(null);
    setSearchControlsHost(null);
    setPaginationControlsHost(null);
    setPageHeight(null);
    const controls = document.getElementById(CONTROLS_ID);
    controls?.querySelectorAll(':scope > .menu_button').forEach((btn) => clearFramelessNativeButton(btn));
    controls?.remove();
}
