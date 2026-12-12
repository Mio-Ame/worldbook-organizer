import { getCurrentEditorWorldName, getNativeGroupingPreferences } from './host.js';

const CONTROLS_ID = 'weg-native-entry-controls';
let currentActions = null;
let entryObserver = null;
let entryTargets = new Set();
let entryFrame = 0;
let pageSizeShell = null;
let pageSizeShellHadClass = false;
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
        setPageHeight(null);
        controls?.remove();
        return;
    }
    watchEntryShell(pagination, list);
    if (!anchor || !getCurrentEditorWorldName()) {
        setPageSizeShell(null);
        setPageHeight(null);
        controls?.remove();
        return;
    }
    if (!controls?.querySelector('#weg-native-group-manager > .weg-native-entry-label')
        || controls.querySelector('#weg-native-group-manager > .weg-native-entry-label')?.textContent !== '管理'
        || !controls.querySelector('#weg-native-group-manager > .weg-native-entry-external')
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
        button.innerHTML = '<span class="weg-native-entry-label">管理</span><svg class="weg-native-entry-external" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3h8v8M13 3 6 10"/><path d="M11 13H3V5"/></svg>';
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
        for (const type of ['mousedown', 'touchstart', 'click']) controls.addEventListener(type, (event) => event.stopPropagation());
    }
    const toggle = controls.querySelector('#weg-native-group-enabled');
    toggle.disabled = !enabled;
    const checked = String(active);
    if (toggle.getAttribute('aria-checked') !== checked) toggle.setAttribute('aria-checked', checked);
    const label = toggle.querySelector('.weg-native-visibility-label');
    if (label.textContent !== '分组') label.textContent = '分组';
    toggle.title = !enabled ? '请先在条目分组设置中允许原生分组显示' : `分组视图：${active ? '开启' : '关闭'}`;
    const size = pagination?.querySelector('select');
    if (size?.offsetHeight) {
        const height = `${size.getBoundingClientRect().height}px`;
        setPageHeight(pagination, height);
        controls.style.setProperty('--weg-native-page-height', height);
        controls.style.setProperty('--weg-native-page-font', getComputedStyle(size).fontSize);
    } else {
        setPageHeight(null);
        controls.style.removeProperty('--weg-native-page-height');
    }
    const sizeShell = size?.closest('.paginationjs-size-changer') || (size?.parentElement === pagination ? pagination : null);
    setPageSizeShell(sizeShell);
    if (sizeShell) {
        if (controls.parentElement !== sizeShell) sizeShell.append(controls);
    } else if (pagination) {
        if (pagination.nextElementSibling !== controls) pagination.after(controls);
    } else {
        const pinned = document.getElementById('weg-native-pinned-entries');
        const before = pinned?.nextElementSibling === list ? pinned : list;
        if (before.previousElementSibling !== controls) before.before(controls);
    }
}

export function removeNativeEntryPoint() {
    currentActions = null;
    stopEntryObserver();
    setPageSizeShell(null);
    setPageHeight(null);
    document.getElementById(CONTROLS_ID)?.remove();
}
