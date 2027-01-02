import { createSharedThemeObserver } from './core/theme-observer.js';
import { createPagedList } from './chunked-dom-sync.js';
import { openAnchoredPopover } from './anchored-popover.js';
/** Global worldbook combinations and host shortcuts. */

import { writeGroupVisibility } from './core/group-visibility.js';
import { bookGroupLabel, groupLabel } from './worldbook-labels.js';
import {
    _callbacks,
    _modalWindowCleanupMap,
    applyThemeClass,
    bindDrawerSafeBubbleGuard,
    bindImeSafeEnter,
    CHAR_TOGGLE_BTN_ID,
    closeGroupVisibilityPopover,
    closeSubModal,
    CLOSE_SVG,
    createSubModal,
    detectHostThemeClass,
    esc,
    isDesktopAutoFocusAllowed,
    MANAGER_OVERLAY_ID,
    showUndoBanner,
    UNDO_SVG,
    WAND_ENTRY_ID,
    WI_QUICK_ACTIONS_ID,
} from './panel-window.js';
import {
    openManagerModal,
    syncEmbeddedPanelIndicators,
} from './panel-manager-actions.js';
import { closeAllOpenWorldDropdowns } from './native-filter/runtime-state.js';
import { setGlobalWorldsBatch } from './core/native-host-actions.js';
import { bindManagerComboStrip, openTokenInspectorModal, loadOptionalStyles } from './core/runtime-handles.js';
import { ensureDropdownSurface, syncFramelessNativeButtons, clearFramelessNativeButton } from './native-filter/bar-mount.js';
import { openEntrySearchModal } from './panel-search-view.js';
import { wboIcon } from './icons.js';
import {
    deleteGlobalPreset,
    findMatchingGlobalPreset,
    getEffectiveHiddenGroupIds,
    isCharBooksExcluded,
    moveGlobalPreset,
    promoteSectionToTop,
    SPECIAL_GROUPS,
    suggestGlobalComboName,
    upsertGlobalPreset,
} from './core.js';
import {
    getActiveGlobalWorldSet,
    restoreVersionedListRecord,
    showToast,
} from './host.js';
import { mountQuickExcludeEditor } from './panel-quick-exclusions.js';
import { createChunkedDomSync } from './chunked-dom-sync.js';
import { createWorldbookHTMLListRenderer as createChunkedListRenderer } from './worldbook-picker-list.js';

/** @type {{ prevBooks: string[], label: string } | null} */
let _lastGlobalSwitchUndo = null;

/** @type {MutationObserver | null} */
let _charBtnWidthObserver = null;

const MAX_QUICKHUB_SCROLL_ENTRIES = 24;

export function buildQuickHubScrollKey({ anchorId = '', tab = 'presets', splitMode = false, pane = 'body' } = {}) {
    const cleanAnchor = String(anchorId ?? '').trim() || 'default';
    const cleanTab = tab === 'exclude' ? 'exclude' : 'presets';
    const cleanPane = String(pane ?? 'body').trim() || 'body';
    return `qhub:${splitMode ? 'split' : 'merged'}:${cleanAnchor}:${cleanTab}:${cleanPane}`;
}

export function createQuickHubScrollMemory({ maxEntries = MAX_QUICKHUB_SCROLL_ENTRIES } = {}) {
    const limit = Math.max(1, Number(maxEntries) || MAX_QUICKHUB_SCROLL_ENTRIES);
    /** @type {Map<string, number>} */
    const store = new Map();
    return {
        get size() { return store.size; },
        save(key, scrollTop) {
            const k = String(key ?? '').trim();
            const n = Number(scrollTop);
            if (!k || !Number.isFinite(n)) return;
            const value = Math.max(0, Math.round(n));
            if (store.has(k)) store.delete(k);
            store.set(k, value);
            while (store.size > limit) {
                const oldest = store.keys().next().value;
                if (oldest === undefined) break;
                store.delete(oldest);
            }
        },
        read(key) {
            const k = String(key ?? '').trim();
            if (!k || !store.has(k)) return 0;
            const value = store.get(k);
            store.delete(k);
            store.set(k, value);
            return value;
        },
        keys() { return [...store.keys()]; },
        clear() { store.clear(); },
    };
}

export function scheduleVisibleScrollRestore(
    el,
    targetTop,
    {
        getEpoch = () => 0,
        isVisible = () => Boolean(el?.isConnected && !el.hidden),
        onApplied = null,
        raf = globalThis.requestAnimationFrame?.bind(globalThis) || ((fn) => setTimeout(fn, 0)),
        cancelRaf = globalThis.cancelAnimationFrame?.bind(globalThis) || clearTimeout,
    } = {},
) {
    if (!el) return () => {};
    const desired = Math.max(0, Math.round(Number(targetTop) || 0));
    const startEpoch = getEpoch();
    let frame1 = null;
    let frame2 = null;
    let cancelled = false;
    const cancel = () => {
        cancelled = true;
        if (frame1 !== null) { cancelRaf(frame1); frame1 = null; }
        if (frame2 !== null) { cancelRaf(frame2); frame2 = null; }
    };
    const alive = () => !cancelled && getEpoch() === startEpoch && Boolean(el.isConnected) && Boolean(isVisible());
    frame1 = raf(() => {
        frame1 = null;
        if (!alive()) return;
        frame2 = raf(() => {
            frame2 = null;
            if (!alive()) return;
            const maxScroll = Math.max(0, (Number(el.scrollHeight) || 0) - (Number(el.clientHeight) || 0));
            const applied = maxScroll > 0 ? Math.min(desired, maxScroll) : desired;
            el.scrollTop = applied;
            onApplied?.(applied);
        });
    });
    return cancel;
}

const _quickHubScrollMemory = createQuickHubScrollMemory();

function resolveWorldInfoFramelessSelectRef() {
    return document.getElementById('world_editor_select')
        || document.getElementById('world_info_sort_order')
        || document.getElementById('world_info')
        || null;
}

function syncQuickActionsFrameless(box) {
    if (!(box instanceof HTMLElement)) return;
    const btns = box.querySelectorAll('.wbo-wi-quick-btn');
    syncFramelessNativeButtons(btns, resolveWorldInfoFramelessSelectRef());
}

function isEditorPinnedExternalTrigger(trigger) {
    return trigger instanceof HTMLElement && trigger.getAttribute('data-wbo-ext-placement') === 'editor';
}

/**
 * Mount minimal theme-native controls right above `#world_editor_select` inside `#world_popup`
 * (right next to the dropdown at natural eye level!) AND add a Magic Wand (`#extensionsMenu`)
 * shortcut so users can open Group Manager from either the World Info panel or the chat bar.
 * @returns {HTMLElement | null}
 */
function ensureWandMenuEntry() {
    const existing = document.getElementById(WAND_ENTRY_ID);
    if (existing) return existing;

    const menu = document.getElementById('extensionsMenu');
    if (!menu) return null;

    const item = document.createElement('div');
    item.id = WAND_ENTRY_ID;
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.title = '打开世界书分组管理';
    item.innerHTML = `
        <i class="fa-solid fa-layer-group fa-fw extensionsMenuExtensionButton"></i>
        <span>世界书分组管理</span>
    `;
    item.addEventListener('click', () => {
        if (menu.style.display !== 'none') document.getElementById('extensionsMenuButton')?.click();
        openManagerModal();
    });

    menu.appendChild(item);

    const wandBtn = document.getElementById('extensionsMenuButton');
    if (wandBtn instanceof HTMLElement && globalThis.getComputedStyle(wandBtn).display === 'none') {
        wandBtn.style.display = 'flex';
    }
    return item;
}

function syncNativeCharBtnWidth(btn) {
    if (!(btn instanceof HTMLElement)) return false;
    const importBtn = document.getElementById('world_import_button');
    if (!(importBtn instanceof HTMLElement)) return false;
    const w = Math.round(importBtn.getBoundingClientRect().width);
    if (w >= 18 && w <= 80) {
        btn.style.setProperty('--wbo-char-btn-w', `${w}px`);
        btn.dataset.wboWidthSynced = '1';
        return true;
    }
    return false;
}

function scheduleNativeCharBtnWidthSync(btn) {
    if (syncNativeCharBtnWidth(btn)) return;
    const wiDrawer = document.getElementById('WorldInfo');
    if (!wiDrawer || typeof MutationObserver !== 'function') return;
    _charBtnWidthObserver?.disconnect();
    let rafId = 0;
    let attempts = 0;
    const stopObs = () => {
        if (rafId) {
            globalThis.cancelAnimationFrame?.(rafId);
            rafId = 0;
        }
        obs.disconnect();
        if (_charBtnWidthObserver?.disconnect === stopObs) _charBtnWidthObserver = null;
    };
    const obs = createSharedThemeObserver(() => {
        if (!btn.isConnected) {
            stopObs();
            return;
        }
        if (!wiDrawer.classList.contains('closedDrawer') && !rafId) {
            rafId = requestAnimationFrame(() => {
                rafId = 0;
                attempts += 1;
                if (syncNativeCharBtnWidth(btn) || attempts >= 3) {
                    stopObs();
                }
            });
        }
    });
    _charBtnWidthObserver = { disconnect: stopObs };
    obs.observe(wiDrawer, { attributes: true, attributeFilter: ['class'] });
}

/**
 * Mount clean, theme-native shortcut buttons on the right side of `#WorldInfo`'s top title row:
 * - Default `'merged'` mode: 1 compact `快捷` button opening the fixed-size Quick Hub (`全局组合 | 排除分组` + `搜条目 / 分组管理`)
 * - Optional `'split'` mode: user-selectable `组合` / `排除` / `搜条目` buttons
 * - Optional `'off'` mode: zero top-bar buttons
 */
function ensureWorldInfoQuickActions(wanted = ['merged']) {
    const signature = wanted.join(',');
    let box = document.getElementById(WI_QUICK_ACTIONS_ID);
    // 只建"当前模式真的会显示"的那几颗按钮；模式变了就整盒重建（签名不同即重建）。
    if (box && box.dataset.wboQuickSig === signature) return box;
    box?.remove();

    const wiDrawer = document.getElementById('WorldInfo');
    const pinDiv = document.getElementById('WI_panel_pin_div');
    const headerRow = pinDiv?.parentElement || wiDrawer?.querySelector(':scope > .flex-container');
    if (!headerRow) return null;

    const defs = {
        merged: '<div id="wbo-wi-merged-btn" class="menu_button wbo-wi-quick-btn wbo-wi-quick-btn-icon" role="button" tabindex="0" title="快捷工具：切换全局组合、设置排除分组、搜条目或查看 Token 占用" aria-label="快捷"><i class="fa-solid fa-sliders" aria-hidden="true"></i></div>',
        combo: '<div id="wbo-wi-combo-btn" class="menu_button wbo-wi-quick-btn" role="button" tabindex="0" title="快速切换或保存全局组合" aria-label="组合"><i class="fa-solid fa-bookmark"></i><span>组合</span></div>',
        exclude: '<div id="wbo-wi-exclude-btn" class="menu_button wbo-wi-quick-btn" role="button" tabindex="0" title="快速设置全局框与编辑框默认排除的分组" aria-label="排除"><i class="fa-solid fa-filter"></i><span>排除</span></div>',
        entry: '<div id="wbo-wi-entry-search-btn" class="menu_button wbo-wi-quick-btn" role="button" tabindex="0" title="跨世界书按需搜索条目内容" aria-label="搜条目"><i class="fa-solid fa-magnifying-glass"></i><span>搜条目</span></div>',
        token: '<div id="wbo-wi-token-btn" class="menu_button wbo-wi-quick-btn" role="button" tabindex="0" title="按需查看当前世界书与条目的 Token 占用并快速开关" aria-label="占用"><i class="fa-solid fa-chart-column"></i><span>占用</span></div>',
    };

    box = document.createElement('div');
    box.id = WI_QUICK_ACTIONS_ID;
    box.className = wanted.length > 1 ? 'wbo-wi-quick-actions is-split' : 'wbo-wi-quick-actions';
    box.dataset.wboQuickSig = signature;
    box.innerHTML = wanted.map((key) => defs[key] || '').join('');
    const topbarControls = ensureTopbarControls(headerRow);
    topbarControls.appendChild(box);
    const existingCharSlot = headerRow.querySelector('.wbo-topbar-char-slot');
    if (existingCharSlot instanceof HTMLElement) {
        topbarControls.insertBefore(existingCharSlot, box);
        syncTopbarCharSlotVisibility(existingCharSlot);
    }

    const bind = (id, handler) => {
        const btn = box.querySelector(`#${id}`);
        btn?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeAllOpenWorldDropdowns();
            handler(btn);
        });
    };
    bind('wbo-wi-merged-btn', (btn) => { if (btn instanceof HTMLElement) openQuickHubPopover(btn); });
    bind('wbo-wi-combo-btn', (btn) => { if (btn instanceof HTMLElement) openQuickHubPopover(btn, { forceTab: 'presets' }); });
    bind('wbo-wi-exclude-btn', (btn) => { if (btn instanceof HTMLElement) openQuickHubPopover(btn, { forceTab: 'exclude' }); });
    bind('wbo-wi-entry-search-btn', () => { openEntrySearchModal(''); });
    bind('wbo-wi-token-btn', () => { openTokenInspectorModal(); });

    syncQuickActionsFrameless(box);
    return box;
}

/** 顶部快捷区彻底不显示时：连容器和它撑开的面板一起拆掉，不留隐藏节点（AGENTS §12 第 5 条）。 */
function removeNativeQuickActionsBox() {
    document.getElementById(WI_QUICK_ACTIONS_ID)?.remove();
    document.getElementById('wbo-quick-exclude-backdrop')?.remove();
}

let shortcutTarget = null;
let disposeShortcut = null;

function clearCharacterShortcut() {
    disposeShortcut?.();
    disposeShortcut = shortcutTarget = null;
}

function bindCharacterShortcut(btn, external) {
    if (shortcutTarget === btn) return;
    clearCharacterShortcut();
    shortcutTarget = btn;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let timer, x, y, suppressed = false;
    const cancel = () => {
        clearTimeout(timer);
        timer = null;
        document.removeEventListener('scroll', cancel, true);
    };
    const open = () => {
        cancel();
        if (!btn.isConnected || suppressed) return;
        suppressed = true;
        openQuickExcludePopover(btn);
    };
    btn.addEventListener('contextmenu', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        open();
    }, options);
    btn.addEventListener('pointerdown', ev => {
        cancel();
        suppressed = false;
        if (ev.button !== 0) return;
        x = ev.clientX;
        y = ev.clientY;
        document.addEventListener('scroll', cancel, { capture: true, passive: true });
        timer = setTimeout(open, 420);
    }, options);
    btn.addEventListener('pointermove', ev => {
        if (timer && Math.hypot(ev.clientX - x, ev.clientY - y) > 8) cancel();
    }, options);
    for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture']) {
        btn.addEventListener(type, cancel, options);
    }
    btn.addEventListener('click', ev => {
        if (suppressed) {
            suppressed = false;
            ev.preventDefault();
            ev.stopImmediatePropagation();
        } else if (!external) {
            ev.stopPropagation();
            toggleCharacterBooks(shown => paintCharacterBookToggle(btn, shown));
        }
    }, { capture: true, signal: controller.signal });
    disposeShortcut = () => { cancel(); controller.abort(); };
}

function syncTopbarCharSlotVisibility(slot = null) {
    const target = slot instanceof HTMLElement
        ? slot
        : document.querySelector('#WorldInfo .wbo-topbar-char-slot');
    if (!(target instanceof HTMLElement)) return false;
    const hasVisible = !target.hidden && Array.from(target.children).some((child) => (
        child instanceof HTMLElement
        && !child.hidden
        && child.style.display !== 'none'
    ));
    target.classList.toggle('has-visible-char-btn', hasVisible);
    return hasVisible;
}

function yieldCharacterButton(trigger) {
    const state = _callbacks?.getState?.();
    const settings = state?.settings;
    // W3-C/D contract: respect editor-pinned external trigger placement and keep the
    // original character-book button position managed independently.
    if (isEditorPinnedExternalTrigger(trigger)) {
        if (settings && state?.classification) {
            syncNativeCharToggleButton(settings, state.classification);
        } else {
            syncTopbarCharSlotVisibility();
        }
        return;
    }
    document.getElementById(CHAR_TOGGLE_BTN_ID)?.remove();
    disconnectNativeCharBtnWidthObserver();
    const pos = getCharTogglePosition(settings);
    let inTopbar = false;
    let slot = null;
    if (trigger instanceof HTMLElement && (pos === 'topbar' || pos === 'hidden')) {
        slot = ensureTopbarCharSlot();
        if (slot && trigger.parentElement !== slot) slot.appendChild(trigger);
        inTopbar = Boolean(slot && trigger.parentElement === slot);
    }
    if (trigger instanceof HTMLElement) {
        trigger.dataset.wboCharSlot = inTopbar ? 'topbar' : 'editor';
        trigger.classList.toggle('wbo-char-pos-topbar', inTopbar);
        trigger.classList.toggle('wbo-char-pos-editor', !inTopbar);
        if (inTopbar) {
            trigger.style.removeProperty('--wbo-char-btn-w');
            delete trigger.dataset.wboWidthSynced;
        } else {
            scheduleNativeCharBtnWidthSync(trigger);
        }
    }
    if (pos !== 'hidden') bindCharacterShortcut(trigger, true);
    else clearCharacterShortcut();
    if (slot) {
        slot.classList.toggle(
            'has-visible-char-btn',
            inTopbar && pos === 'topbar' && !slot.hidden && !trigger.hidden && trigger.style.display !== 'none',
        );
    } else {
        syncTopbarCharSlotVisibility();
    }
}

const externalEditorActions = {
    mount: yieldCharacterButton,
    release(trigger) {
        if (shortcutTarget === trigger) clearCharacterShortcut();
        if (document.getElementById('wbo-quick-exclude-backdrop')?.dataset.anchorId === trigger.id) closeGroupVisibilityPopover();
        syncTopbarCharSlotVisibility();
    },
    restore: syncNativeQuickActionsUi,
};

function ensureTopbarControls(headerRow) {
    let controls = headerRow.querySelector(':scope > .wbo-wi-topbar-controls');
    if (!(controls instanceof HTMLElement)) {
        controls = document.createElement('div');
        controls.className = 'wbo-wi-topbar-controls';
        headerRow.appendChild(controls);
    }
    return controls;
}

function ensureTopbarCharSlot() {
    const wiDrawer = document.getElementById('WorldInfo');
    const pinDiv = document.getElementById('WI_panel_pin_div');
    const headerRow = pinDiv?.parentElement || wiDrawer?.querySelector(':scope > .flex-container');
    if (!headerRow) return null;
    const controls = ensureTopbarControls(headerRow);
    let slot = headerRow.querySelector('.wbo-topbar-char-slot');
    if (!(slot instanceof HTMLElement)) {
        slot = document.createElement('div');
        slot.className = 'wbo-topbar-char-slot';
    }
    const quickBox = document.getElementById(WI_QUICK_ACTIONS_ID);
    if (quickBox && quickBox.parentElement === controls) {
        if (slot.parentElement !== controls || slot.nextElementSibling !== quickBox) {
            controls.insertBefore(slot, quickBox);
        }
    } else if (slot.parentElement !== controls) {
        controls.appendChild(slot);
    }
    return slot;
}

function getCharTogglePosition(settings) {
    const pos = settings?.nativeCharTogglePosition;
    if (pos === 'topbar' || pos === 'editor' || pos === 'hidden') return pos;
    return settings?.showNativeCharToggleBtn === false ? 'hidden' : 'topbar';
}

function ensureHeaderBar(position = 'topbar') {
    ensureWandMenuEntry();

    // Remove any legacy standalone row from earlier versions
    document.getElementById('wbo-header-bar')?.remove();

    let targetHost = null;
    let insertBeforeNode = null;
    if (position === 'topbar') {
        targetHost = ensureTopbarCharSlot();
    }
    if (!targetHost) {
        const importBtn = document.getElementById('world_import_button');
        const editorSelect = document.getElementById('world_editor_select');
        targetHost = importBtn?.parentElement || editorSelect?.closest?.('.flex-container') || editorSelect?.parentElement;
        if (importBtn && importBtn.parentElement === targetHost) insertBeforeNode = importBtn;
    }
    if (!targetHost) return null;

    let btn = document.getElementById(CHAR_TOGGLE_BTN_ID);
    if (!btn) {
        // Blend seamlessly into SillyTavern's native toolbar row (0 extra rows)
        btn = document.createElement('div');
        btn.id = CHAR_TOGGLE_BTN_ID;
        btn.className = 'menu_button fa-solid fa-fw fa-user-slash wbo-native-toolbar-btn wbo-native-char-btn';
        btn.tabIndex = 0;
        btn.setAttribute('role', 'button');
        btn.title = '角色书已隐藏，点击显示（右键或长按可自定义排除分组）';
    }
    // The host can clone/rebuild the toolbar, preserving the id but not listeners.
    bindCharacterShortcut(btn, false);

    const inTopbar = targetHost.classList?.contains('wbo-topbar-char-slot');
    btn.dataset.wboCharSlot = inTopbar ? 'topbar' : 'editor';
    btn.classList.toggle('wbo-char-pos-topbar', Boolean(inTopbar));
    btn.classList.toggle('wbo-char-pos-editor', !inTopbar);
    if (inTopbar) {
        disconnectNativeCharBtnWidthObserver();
        btn.style.removeProperty('--wbo-char-btn-w');
        delete btn.dataset.wboWidthSynced;
    }
    if (btn.parentElement !== targetHost) {
        if (insertBeforeNode && insertBeforeNode.parentElement === targetHost) {
            targetHost.insertBefore(btn, insertBeforeNode);
        } else {
            targetHost.appendChild(btn);
        }
        if (!inTopbar) scheduleNativeCharBtnWidthSync(btn);
    } else if (!inTopbar && btn.dataset.wboWidthSynced !== '1') {
        syncNativeCharBtnWidth(btn);
    }
    syncFramelessNativeButtons([btn], resolveWorldInfoFramelessSelectRef());
    syncTopbarCharSlotVisibility();
    return btn;
}

export function paintCharacterBookToggle(button, shown) {
    const icon = button.querySelector('i') || button;
    icon.classList.toggle('fa-user', shown);
    icon.classList.toggle('fa-user-slash', !shown);
    button.classList.toggle('is-active', shown);
    button.setAttribute('aria-pressed', String(shown));
    button.setAttribute('aria-label', shown ? '隐藏角色书' : '显示角色书');
}

export function toggleCharacterBooks(onPaint) {
    if (!_callbacks) return;
    const { settings } = _callbacks.getState();
    const nextShown = !Boolean(settings.showCharBooks);
    // 这颗按钮是"角色世界书总开关"：显隐标志和两个下拉的排除列表必须一起改，
    // 否则只翻 showCharBooks 会出现"图标点亮了、下拉框里还是没角色书"的反向矛盾。
    if (!writeGroupVisibility(settings, { type: 'shared-character', scope: 'global', excluded: !nextShown }).changedScopes.length) return;
    if (!nextShown && settings.activeFilterGroupId === SPECIAL_GROUPS.CHARACTER) {
        settings.activeFilterGroupId = SPECIAL_GROUPS.DEFAULT;
    }
    if (nextShown) {
        settings.charGroupCollapsed = false;
        promoteSectionToTop(settings, SPECIAL_GROUPS.CHARACTER);
    }
    onPaint?.(nextShown);
    // 排除胶囊若正开着（设置面板的子窗口），也让它们立刻跟着变。
    try { document.querySelector('#wbo-submodal-overlay')?.dispatchEvent(new CustomEvent('wbo:sync-exclude-chips')); } catch { /* ignore */ }
    requestAnimationFrame(() => {
        setTimeout(() => {
            void _callbacks?.onMutation({ save: true, charToggleOnly: true });
        }, 0);
    });
}

function syncNativeCharToggleButton(settings, classification) {
    const charPos = getCharTogglePosition(settings);
    if (charPos === 'hidden') {
        clearCharacterShortcut();
        // 同上：关掉就拆节点，不靠 hidden。
        const existing = document.getElementById(CHAR_TOGGLE_BTN_ID);
        if (existing) clearFramelessNativeButton(existing);
        existing?.remove();
        _charBtnWidthObserver?.disconnect?.();
        _charBtnWidthObserver = null;
        syncTopbarCharSlotVisibility();
        return;
    }
    const showCharBtn = ensureHeaderBar(charPos);
    if (showCharBtn) {
        // 图标口径与下拉框一致：只要任一排除列表还挡着「角色世界书」，就是"隐藏"态的划掉小人。
        const shown = Boolean(settings.showCharBooks) && !isCharBooksExcluded(settings);
        showCharBtn.classList.toggle('fa-user', shown);
        showCharBtn.classList.toggle('fa-user-slash', !shown);
        showCharBtn.classList.toggle('is-active', shown);
        showCharBtn.setAttribute('aria-pressed', String(shown));

        const gHidden = Array.isArray(settings.globalHiddenGroupIds) ? settings.globalHiddenGroupIds : [];
        const eHidden = getEffectiveHiddenGroupIds(settings, 'editor');
        const allHiddenIds = [...new Set([...gHidden, ...eHidden])];
        const hasExtraExcluded = allHiddenIds.some((id) => id !== SPECIAL_GROUPS.CHARACTER);
        if (hasExtraExcluded) {
            const nameById = new Map((classification.orderedSections || []).map((s) => [s.id, groupLabel(s.id, s.name)]));
            const names = allHiddenIds.map((id) => nameById.get(id)).filter(Boolean);
            showCharBtn.title = shown
                ? `正在显示全部已隐藏分组（${names.join('、')}），点击收起`
                : `已默认隐藏 ${names.join('、')}，点击全部显示`;
        } else {
            showCharBtn.title = shown
                ? `正在显示角色书（${classification.charCount} 本），点击隐藏`
                : `已隐藏角色书（${classification.charCount} 本），点击显示`;
        }
    }
}

/**
 * Sync ONLY the native `#WorldInfo` header shortcut buttons & char-toggle icon
 * without touching or re-rendering the Group Manager modal.
 */
function syncNativeQuickActionsUi() {
    if (!_callbacks) return;
    const { settings, classification } = _callbacks.getState();

    // 魔法棒菜单（进设置/管理面板的唯一常驻入口）与顶部快捷区、角色书按钮是**三件独立的事**：
    // 关掉后两者不能把入口一起带走。
    ensureWandMenuEntry();

    // Sync native WorldInfo title-bar shortcut buttons (`快捷`四合一 or `组合` / `排除` / `搜条目`分开显示)
    const mode = settings.nativeQuickActionsMode || 'split';
    const showMerged = mode === 'merged';
    const showCombo = mode === 'split' && settings.showNativeComboBtn !== false;
    const showExclude = mode === 'split' && settings.showNativeExcludeBtn !== false;
    const showEntrySearch = mode === 'split' && settings.showNativeEntrySearchBtn !== false;
    const showToken = mode === 'split' && settings.showNativeTokenBtn !== false;
    const wanted = [];
    if (showMerged) wanted.push('merged');
    if (showCombo) wanted.push('combo');
    if (showExclude) wanted.push('exclude');
    if (showEntrySearch) wanted.push('entry');
    if (showToken) wanted.push('token');
    if (wanted.length === 0) {
        // 全关 = 拆掉容器（含它撑开的面板），不留 hidden 空壳。
        removeNativeQuickActionsBox();
    } else {
        const quickBox = ensureWorldInfoQuickActions(wanted);
        if (quickBox) syncQuickActionsFrameless(quickBox);
        syncNativeQuickComboTitles();
    }

    // WHY: Hand off only for legacy triggers without editor-pinned placement.
    const external = document.getElementById('wbo-ext-editor-group-trigger');
    if (external?.isConnected) {
        yieldCharacterButton(external);
        if (!isEditorPinnedExternalTrigger(external)) return;
    }
    syncNativeCharToggleButton(settings, classification);
}

function syncNativeQuickComboTitles() {
    if (!_callbacks) return;
    const { settings } = _callbacks.getState();
    const activeGlobals = getActiveGlobalWorldSet();
    const matched = findMatchingGlobalPreset(settings.globalPresets, activeGlobals);
    const mergedBtn = document.getElementById('wbo-wi-merged-btn');
    const comboBtn = document.getElementById('wbo-wi-combo-btn');
    const comboSuffix = matched
        ? `（当前组合：${matched.name} · 已开 ${activeGlobals.size} 本）`
        : (activeGlobals.size > 0 ? `（当前已开 ${activeGlobals.size} 本全局书）` : '');
    if (mergedBtn instanceof HTMLElement) {
        mergedBtn.title = `快捷面板${comboSuffix}：全局组合 / 排除分组 / 搜条目 / Token 占用`;
        mergedBtn.classList.toggle('is-active', Boolean(matched));
    }
    if (comboBtn instanceof HTMLElement) {
        comboBtn.title = `全局组合${comboSuffix}`;
        comboBtn.classList.toggle('is-active', Boolean(matched));
    }
}

/**
 * Sync the Group Manager's top `组合` button badge.
 */
function syncManagerComboStripUi() {
    const overlay = document.getElementById(MANAGER_OVERLAY_ID);
    if (!overlay || !_callbacks) return;
    const { settings } = _callbacks.getState();
    const presets = Array.isArray(settings.globalPresets) ? settings.globalPresets : [];
    const activeGlobals = getActiveGlobalWorldSet();
    const matched = findMatchingGlobalPreset(presets, activeGlobals);

    const comboBtn = overlay.querySelector('#wbo-mgr-combo-btn');
    const comboLbl = overlay.querySelector('#wbo-mgr-combo-label');
    if (comboBtn instanceof HTMLElement) {
        comboBtn.classList.toggle('is-active', Boolean(matched));
        comboBtn.title = matched
            ? `全局组合（当前生效：${matched.name}）`
            : '选择全局书并保存为组合';
    }
    if (comboLbl) {
        comboLbl.textContent = presets.length > 0 ? `组合 ${presets.length}` : '组合';
    }
}

/**
 * Apply a Global Worldbook Combo (or clear/undo) in one batch and update all indicators.
 * @param {Iterable<string>} targetBooks
 * @param {{ mode?: 'replace' | 'add', label?: string, recordUndo?: boolean }} [opts]
 */
function executeGlobalBooksSwitch(targetBooks, { mode = 'replace', label = '切换组合', recordUndo = true } = {}) {
    const res = setGlobalWorldsBatch(targetBooks, { mode });
    if (!res.ok) {
        if (res.reason === 'missing-books') {
            showToast('warning', `组合中有 ${res.missing.length} 本世界书当前不可用，已保留现有全局选择`);
        } else if (res.reason === 'invalid-targets') {
            showToast('warning', `组合包含 ${res.invalidCount} 个无效目标，已保留现有全局选择`);
        } else {
            showToast('warning', '当前全局选择框不可用，已保留现有全局选择');
        }
        return res;
    }
    if (res.changed && recordUndo) {
        _lastGlobalSwitchUndo = {
            prevBooks: res.prevActive,
            label,
        };
    }
    syncNativeQuickComboTitles();
    syncEmbeddedPanelIndicators();
    return res;
}

/**
 * Global Worldbook Combos Manager & Free-Pick Builder Modal:
 * - View 1 (`list`): manage saved combos, 1-click apply (replace) / overlay (+add), overwrite with current active,
 *   clear all active globals, 1-click undo, reorder, or delete.
 * - View 2 (`edit`): freely combine ANY worldbooks across collapsible groups (or seed from current active globals),
 *   save, or save & immediately activate!
 */
/** Snapshot just the affected combo ID and its version, never the settings tree. */
function comboUndoRecord(list, id, after = null) {
    const index = list.findIndex(item => item.id === id);
    if (index < 0) return null;
    return { before: JSON.parse(JSON.stringify(list[index])), after, index,
        previousId: list[index - 1]?.id, nextId: list[index + 1]?.id };
}

function showComboMutationUndo(callbacks, record, message, refresh) {
    if (!record || _callbacks !== callbacks) return;
    const actual = callbacks.getState().settings.globalPresets || [];
    const current = actual.find(item => item.id === record.before.id);
    if (record.after ? JSON.stringify(current) !== JSON.stringify(record.after) : Boolean(current)) {
        showToast('warning', '组合已发生其他变化，未生成撤销');
        return;
    }
    showUndoBanner({ message, durationMs: 5000, onUndo: async () => {
        if (_callbacks !== callbacks) return;
        const settings = callbacks.getState().settings;
        const restored = restoreVersionedListRecord(settings.globalPresets, { ...record, uniqueName: true });
        if (!restored) { showToast('warning', '组合已变化或名称冲突，未覆盖新改动'); return; }
        settings.globalPresets = restored;
        await callbacks.onMutation({ save: true, uiOnly: true });
        syncManagerComboStripUi();
        syncNativeQuickComboTitles();
        refresh?.();
        showToast('success', '已恢复组合');
    } });
}

async function deleteComboWithUndo(id, expected, refresh) {
    const callbacks = _callbacks;
    if (!callbacks) return;
    const settings = callbacks.getState().settings;
    const record = comboUndoRecord(settings.globalPresets || [], id);
    if (!record || JSON.stringify(record.before) !== JSON.stringify(expected)) { showToast('warning', '组合已变化，请重新选择'); refresh?.(); return; }
    if (!deleteGlobalPreset(settings, id)) return;
    await callbacks.onMutation({ save: true, uiOnly: true });
    syncManagerComboStripUi();
    syncNativeQuickComboTitles();
    refresh?.();
    showComboMutationUndo(callbacks, record, `已删除组合「${record.before.name}」`, refresh);
}

function openGlobalCombosModal({ editPresetId = null, initialMode = null, seedCurrentActive = false, mountRoot } = {}) {
    if (!_callbacks) return;
    let { settings, classification } = _callbacks.getState();
    let cancelPickCheckboxSync = () => {};
    let pickFilterTimer = null;

    const startInEdit = Boolean(
        editPresetId ||
        initialMode === 'create' ||
        seedCurrentActive,
    );

    const { overlay, modal } = createSubModal(
        '全局组合',
        `
            <div class="wbo-ai-step wbo-cmb-step" id="wbo-cmb-step-list"${startInEdit ? ' hidden' : ''}>
                <div class="wbo-pinned-top wbo-cmb-topbar">
                    <div class="wbo-cmb-live-row">
                        <span class="wbo-cmb-live-info" id="wbo-cmb-live-info"></span>
                        <span class="wbo-cmb-live-actions">
                            <button type="button" class="wbo-btn wbo-sens-undo-btn" id="wbo-cmb-undo-btn" hidden>${UNDO_SVG}<span>撤回切换</span></button>
                            <button type="button" class="wbo-btn" id="wbo-cmb-clear-global-btn">${wboIcon('x', 12)}<span>关闭所有全局</span></button>
                        </span>
                    </div>
                    <div class="wbo-cmb-create-row">
                        <button type="button" class="wbo-btn" id="wbo-cmb-save-current-btn">
                            <i class="fa-solid fa-floppy-disk"></i> 存当前全局为组合
                        </button>
                        <button type="button" class="wbo-btn" id="wbo-cmb-free-new-btn">
                            <i class="fa-solid fa-plus"></i> 自由勾选新建组合
                        </button>
                    </div>
                </div>
                <div class="wbo-step-scroll">
                    <div class="wbo-cmb-list" id="wbo-cmb-list"></div>
                </div>
                <div class="wbo-modal-footer wbo-pinned-footer">
                    <span class="wbo-subtle-tip">切换组合只会开关全局激活状态，不会改动世界书内容或分组。</span>
                </div>
            </div>

            <div class="wbo-ai-step wbo-cmb-step" id="wbo-cmb-step-edit"${startInEdit ? '' : ' hidden'}>
                <div class="wbo-pinned-top wbo-cmb-edit-top">
                    <div class="wbo-eb-topbar wbo-cmb-edit-head">
                        <button type="button" class="wbo-btn" id="wbo-cmb-back-list-btn">
                            <i class="fa-solid fa-arrow-left"></i> 返回列表
                        </button>
                        <span class="wbo-ai-subview-title" id="wbo-cmb-edit-heading">新建全局组合</span>
                        <span class="wbo-tag wbo-cmb-picked-badge" id="wbo-cmb-picked-badge">已选 0 本</span>
                        <span class="wbo-spacer"></span>
                    </div>
                    <div class="wbo-cmb-name-bar">
                        <label class="wbo-cmb-field-label" for="wbo-cmb-name-input">组合名称</label>
                        <input type="text" class="wbo-input" id="wbo-cmb-name-input" placeholder="可留空：自动用书名前缀或序号命名" spellcheck="false">
                    </div>
                    <div class="wbo-cmb-pill-rows" id="wbo-cmb-pill-rows">
                        <div class="wbo-gp-pills wbo-book-group-switcher" id="wbo-cmb-group-pills" role="group" aria-label="世界书分组"></div>
                        <div class="wbo-gp-pills wbo-book-group-switcher" id="wbo-cmb-pills" role="group" aria-label="世界书范围"></div>
                    </div>
                    <div class="wbo-gp-toolbar wbo-cmb-toolbar">
                        <input type="search" class="wbo-input wbo-group-pick-filter" id="wbo-cmb-book-filter" placeholder="搜索世界书名 / 显示名 / 分组..." autocomplete="off" spellcheck="false">
                        <div class="wbo-cmb-toolbar-actions">
                            <button type="button" class="wbo-btn wbo-gp-quick-btn" id="wbo-cmb-seed-active-btn" title="勾选当前已开启的全局书">加入已开全局</button>
                            <button type="button" class="wbo-btn wbo-gp-quick-btn" id="wbo-cmb-toggle-visible-btn">全选当前可见</button>
                            <button type="button" class="wbo-btn wbo-gp-quick-btn" id="wbo-cmb-clear-pick-btn">取消选中</button>
                        </div>
                    </div>
                    <div class="wbo-cmb-pick-feedback" id="wbo-cmb-pick-feedback" role="status" hidden></div>
                </div>
                <div class="wbo-step-scroll">
                    <div class="wbo-ai-book-list wbo-cmb-pick-list" id="wbo-cmb-pick-list"></div>
                    <div class="wbo-ai-status" id="wbo-cmb-edit-status"></div>
                </div>
                <div class="wbo-modal-footer wbo-pinned-footer wbo-ai-footer wbo-ai-footer-single">
                    <div class="wbo-ai-footer-left">
                        <button type="button" class="wbo-btn" id="wbo-cmb-cancel-edit-btn">取消</button>
                    </div>
                    <div class="wbo-ai-footer-right">
                        <button type="button" class="wbo-btn" id="wbo-cmb-save-only-btn">仅保存</button>
                        <button type="button" class="wbo-btn wbo-btn-primary" id="wbo-cmb-save-apply-btn">保存并立即启用</button>
                    </div>
                </div>
            </div>
        `,
        {
            wide: true,
            pinnedLayout: true,
            floating: true,
            mountRoot,
            onCleanup: () => {
                cancelPickCheckboxSync();
                if (pickFilterTimer) clearTimeout(pickFilterTimer);
                pickFilterTimer = null;
            },
        },
    );

    const stepList = modal.querySelector('#wbo-cmb-step-list');
    const stepEdit = modal.querySelector('#wbo-cmb-step-edit');
    const liveInfoEl = modal.querySelector('#wbo-cmb-live-info');
    const undoBtn = modal.querySelector('#wbo-cmb-undo-btn');
    const clearGlobalBtn = modal.querySelector('#wbo-cmb-clear-global-btn');
    const saveCurrentBtn = modal.querySelector('#wbo-cmb-save-current-btn');
    const listEl = modal.querySelector('#wbo-cmb-list');

    const editHeadingEl = modal.querySelector('#wbo-cmb-edit-heading');
    const pickedBadgeEl = modal.querySelector('#wbo-cmb-picked-badge');
    const nameInput = modal.querySelector('#wbo-cmb-name-input');
    const seedActiveBtn = modal.querySelector('#wbo-cmb-seed-active-btn');
    const pillsEl = modal.querySelector('#wbo-cmb-pills');
    const pillRowsEl = modal.querySelector('#wbo-cmb-pill-rows');
    const groupPillsEl = modal.querySelector('#wbo-cmb-group-pills');
    const filterInput = modal.querySelector('#wbo-cmb-book-filter');
    const toggleVisBtn = modal.querySelector('#wbo-cmb-toggle-visible-btn');
    const pickListEl = modal.querySelector('#wbo-cmb-pick-list');
    const editStatusEl = modal.querySelector('#wbo-cmb-edit-status');
    const pickFeedbackEl = modal.querySelector('#wbo-cmb-pick-feedback');

    let currentEditId = editPresetId || null;
    /** @type {Set<string>} */
    const pickedSet = new Set();
    let activeEditPill = '__nonchar__';
    const pickCheckboxDomSync = createChunkedDomSync({ batchSize: 90 });
    const comboPager = createPagedList();
    const comboPickRenderer = createChunkedListRenderer({ firstBatch: 40, batchSize: 60 });
    let checkboxDomDirty = false;
    let editSections = [];
    let editActiveGlobals = new Set();
    let visibleEditBooks = [];

    cancelPickCheckboxSync = () => {
        pickCheckboxDomSync.cancel();
        comboPickRenderer.cancel();
    };

    const queuePickCheckboxSync = (rows) => {
        const syncRow = (row) => {
            const checkbox = row.querySelector('.wbo-cmb-book-check');
            if (checkbox instanceof HTMLInputElement && checkbox.isConnected) {
                checkbox.checked = pickedSet.has(checkbox.value);
                row.classList.toggle('is-selected', checkbox.checked);
            }
        };
        const syncRows = checkboxDomDirty && pickListEl
            ? Array.from(pickListEl.querySelectorAll('.wbo-cmb-pick-row'))
            : Array.from(rows || []);
        pickCheckboxDomSync.sync(syncRows, syncRow, {
            scrollHost: editScrollHost(),
            isActive: () => modal.isConnected && !stepEdit?.hidden,
            onComplete: () => { checkboxDomDirty = false; },
        });
    };

    const setEditStatus = (msg, isErr = false) => {
        if (!editStatusEl) return;
        editStatusEl.textContent = msg;
        editStatusEl.className = `wbo-ai-status${isErr ? ' is-error' : ''}`;
    };

    const setPickFeedback = (message) => {
        if (!pickFeedbackEl) return;
        pickFeedbackEl.textContent = message;
        pickFeedbackEl.hidden = !message;
    };

    const renderListView = () => {
        ({ settings, classification } = _callbacks.getState());
        const presets = Array.isArray(settings.globalPresets) ? settings.globalPresets : [];
        const activeGlobals = getActiveGlobalWorldSet();
        const matched = findMatchingGlobalPreset(presets, activeGlobals);

        if (liveInfoEl) {
            liveInfoEl.innerHTML = matched
                ? `当前已开 <b>${activeGlobals.size}</b> 本全局书 · 生效组合：<b>「${esc(matched.name)}」</b>`
                : `当前已开 <b>${activeGlobals.size}</b> 本全局书`;
        }
        if (undoBtn instanceof HTMLElement) {
            undoBtn.hidden = !_lastGlobalSwitchUndo;
            if (_lastGlobalSwitchUndo) {
                undoBtn.title = `撤回「${_lastGlobalSwitchUndo.label}」`;
            }
        }
        if (clearGlobalBtn instanceof HTMLButtonElement) {
            clearGlobalBtn.disabled = activeGlobals.size === 0;
        }
        if (saveCurrentBtn instanceof HTMLButtonElement) {
            saveCurrentBtn.disabled = activeGlobals.size === 0;
        }

        if (!listEl) return;
        const savedScrollTop = listEl.scrollTop;
        if (presets.length === 0) {
            listEl.innerHTML = `
                <div class="wbo-empty-hint wbo-qhub-empty">
                    <div class="wbo-qhub-empty-title">还没有保存过全局组合</div>
                    <div class="wbo-qhub-empty-steps">
                        <div>• 点上方<b>「存当前全局为组合」</b>：直接保存当前已开的全局书</div>
                        <div>• 点上方<b>「自由勾选新建组合」</b>：跨分组自由勾选任意世界书</div>
                    </div>
                </div>
            `;
            return;
        }

        listEl.innerHTML = presets.map((p, idx) => {
            const isMatched = matched?.id === p.id;
            const bookTags = p.books.map((realName) => {
                const meta = classification.byName.get(realName);
                const label = meta?.primaryTitle || realName;
                const isOn = activeGlobals.has(realName);
                return `<span class="wbo-tag${isOn ? ' is-on-tag' : ''}" title="${esc(realName)}">${esc(label)}</span>`;
            }).join('');

            return `
                <div class="wbo-card wbo-cmb-card${isMatched ? ' is-active-combo' : ''}" data-cmb-id="${esc(p.id)}">
                    <div class="wbo-cmb-card-head">
                        <div class="wbo-cmb-card-title-wrap">
                            <span class="wbo-cmb-card-name">${esc(p.name)}</span>
                            <span class="wbo-tag">${p.books.length} 本</span>
                            ${isMatched ? '<span class="wbo-tag is-on-tag">当前生效</span>' : ''}
                        </div>
                        <div class="wbo-cmb-card-order">
                            <button type="button" class="wbo-icon-btn" data-cmb-act="up" data-cmb-id="${esc(p.id)}" ${idx === 0 ? 'disabled' : ''} title="上移">
                                <i class="fa-solid fa-arrow-up"></i>
                            </button>
                            <button type="button" class="wbo-icon-btn" data-cmb-act="down" data-cmb-id="${esc(p.id)}" ${idx === presets.length - 1 ? 'disabled' : ''} title="下移">
                                <i class="fa-solid fa-arrow-down"></i>
                            </button>
                        </div>
                    </div>
                    <div class="wbo-cmb-card-books">${bookTags}</div>
                    <div class="wbo-cmb-card-actions">
                        <button type="button" class="wbo-btn wbo-btn-soft-primary" data-cmb-act="apply" data-cmb-id="${esc(p.id)}">
                            ${wboIcon('check', 12)} 应用
                        </button>
                        <button type="button" class="wbo-btn" data-cmb-act="add" data-cmb-id="${esc(p.id)}" title="保留当前已开启的世界书，额外开启本组合中的世界书">
                            ${wboIcon('plus', 12)} 叠加开启
                        </button>
                        <button type="button" class="wbo-btn" data-cmb-act="overwrite-current" data-cmb-id="${esc(p.id)}" ${activeGlobals.size === 0 ? 'disabled' : ''} title="用当前全局已开启的世界书更新此组合">
                            ${wboIcon('refresh', 12)} 更新为当前
                        </button>
                        <button type="button" class="wbo-btn" data-cmb-act="edit" data-cmb-id="${esc(p.id)}">
                            ${wboIcon('pencil', 12)} 编辑
                        </button>
                        <button type="button" class="wbo-btn wbo-btn-danger-ghost" data-wbo-danger-role="inline-trigger" data-cmb-act="delete" data-cmb-id="${esc(p.id)}">
                            ${wboIcon('trash-2', 12)} 删除
                        </button>
                    </div>
                </div>
            `;
        }).join('');
        listEl.scrollTop = savedScrollTop;
    };

    const syncEditPickedBadge = () => {
        if (pickedBadgeEl) pickedBadgeEl.textContent = `已选 ${pickedSet.size} 本`;
        const selPillCnt = pillsEl?.querySelector('[data-cmb-pill="__selected__"] .wbo-pill-count');
        if (selPillCnt) selPillCnt.textContent = String(pickedSet.size);
    };

    const syncToggleVisibleBtn = ({ books = null, allChecked = null } = {}) => {
        if (!(toggleVisBtn instanceof HTMLButtonElement) || !pickListEl) return;
        const visBooks = books || visibleEditBooks;
        const isFiltered = Boolean(filterInput instanceof HTMLInputElement && filterInput.value.trim())
            || !['__all__', '__nonchar__'].includes(activeEditPill);
        const scope = isFiltered ? '筛选' : '列表';
        if (visBooks.length === 0) {
            toggleVisBtn.disabled = true;
            toggleVisBtn.textContent = `全选${scope} (0)`;
            return;
        }
        toggleVisBtn.disabled = false;
        const checked = allChecked ?? visBooks.every((book) => pickedSet.has(book.realName));
        toggleVisBtn.textContent = `${checked ? '取消全选' : '全选'}${scope} (${visBooks.length})`;
    };

    /** Scroll position per pill: each pill reopens exactly where it was left. */
    const editPillScrollState = new Map();
    const editScrollHost = () => {
        if (!pickListEl) return null;
        // The pick list itself scrolls once it is taller than its box; otherwise the step scrolls.
        if (pickListEl.scrollHeight > pickListEl.clientHeight + 1) return pickListEl;
        return pickListEl.closest('.wbo-step-scroll') || pickListEl;
    };

    const saveActivePillScroll = () => {
        const host = editScrollHost();
        if (!host) return;
        editPillScrollState.set(activeEditPill, host.scrollTop);
    };

    const restorePillScroll = (pillId) => {
        const host = editScrollHost();
        if (!host) return;
        host.scrollTop = Math.max(0, Number(editPillScrollState.get(pillId)) || 0);
    };

    const renderComboPickRowHtml = (b, sec) => {
        const checked = pickedSet.has(b.realName) ? ' checked' : '';
        const isLiveGlobal = editActiveGlobals.has(b.realName);
        return `
            <label class="wbo-ai-pick-row wbo-cmb-pick-row${checked ? ' is-selected' : ''}"
                data-cmb-gid="${esc(sec.id)}"
                data-cmb-char="${sec.kind === 'character' ? '1' : '0'}"
                data-cmb-global="${isLiveGlobal ? '1' : '0'}"
                data-cmb-pinned="${b.isPinned ? '1' : '0'}"
                data-pick-search="${esc(b.searchableText || b.realName.toLowerCase())}">
                <input type="checkbox" class="wbo-cmb-book-check" value="${esc(b.realName)}"${checked}>
                <span class="wbo-ai-pick-name" title="${esc(b.realName)}">${esc(b.primaryTitle)}${b.subtitle ? ` <small>${esc(b.subtitle)}</small>` : ''}</span>
                ${isLiveGlobal ? '<span class="wbo-tag is-on-tag">已全局</span>' : ''}
                <span class="wbo-tag" data-cmb-group-badge>${esc(bookGroupLabel(b))}</span>
            </label>
        `;
    };

    const applyEditFilters = ({ preserveScroll = false } = {}) => {
        if (!pickListEl) return;
        pickListEl.classList.toggle('wbo-cmb-single-group', !['__nonchar__', '__selected__', '__all__', '__global__', '__pinned__'].includes(activeEditPill));
        const q = filterInput instanceof HTMLInputElement ? filterInput.value.trim().toLowerCase() : '';
        const foldable = activeEditPill === '__all__' || activeEditPill === '__nonchar__';
        const matchedBooks = [];
        const matchedSections = [];

        for (const sec of editSections) {
            const isChar = sec.kind === 'character';
            const secBooks = [];
            for (const b of sec.books || []) {
                const bookName = b.realName;
                const isGlobalBook = editActiveGlobals.has(bookName);
                let matchPill = true;
                if (activeEditPill === '__nonchar__') {
                    matchPill = !isChar || pickedSet.has(bookName);
                } else if (activeEditPill === '__selected__') {
                    matchPill = Boolean(bookName && pickedSet.has(bookName));
                } else if (activeEditPill === '__all__') {
                    matchPill = true;
                } else if (activeEditPill === '__global__') {
                    matchPill = isGlobalBook;
                } else if (activeEditPill === '__pinned__') {
                    matchPill = Boolean(b.isPinned);
                } else {
                    // Inside one concrete group, the already-mounted globals stay out of the way;
                    // character books are never filtered by that rule.
                    matchPill = sec.id === activeEditPill && (!isGlobalBook || isChar);
                }
                if (!matchPill) continue;
                if (q) {
                    const hay = b.searchableText || bookName.toLowerCase();
                    if (!hay.includes(q)) continue;
                }
                secBooks.push(b);
                matchedBooks.push(b);
            }
            if (secBooks.length > 0) {
                matchedSections.push({ sec, books: secBooks });
            }
        }

        visibleEditBooks = matchedBooks;
        const savedTop = preserveScroll ? pickListEl.scrollTop : 0;
        pickCheckboxDomSync.cancel();
        checkboxDomDirty = false;
        comboPickRenderer.reset();

        const pageSections = comboPager.sections('combo-pick', matchedSections, section => section.books,
            ({ sec }) => foldable && Boolean(settings.comboGroupCollapsed?.[sec.id]), JSON.stringify([activeEditPill, q]));
        const sectionsHtml = pageSections.map(({ section: { sec }, items: books }) => {
            const folded = foldable && Boolean(settings.comboGroupCollapsed?.[sec.id]);
            const rowsHtml = folded ? '' : comboPickRenderer.chunkHtml(books, (b) => renderComboPickRowHtml(b, sec));
            return `
                <div class="wbo-gp-sec${folded ? ' is-folded' : ''}${foldable ? '' : ' is-static'}" data-cmb-sec="${esc(sec.id)}">
                    <button type="button" class="wbo-gp-sec-toggle wbo-cmb-sec-toggle" data-cmb-fold="${esc(sec.id)}" aria-expanded="${folded ? 'false' : 'true'}">
                        <i class="fa-solid fa-chevron-down wbo-gp-chev" aria-hidden="true"></i>
                        <span>${esc(groupLabel(sec.id, sec.name))} <small>(${sec.books.length})</small></span>
                    </button>
                    <div class="wbo-gp-sec-body">${rowsHtml}</div>
                </div>
            `;
        }).join('');

        pickListEl.innerHTML = `${sectionsHtml}${comboPager.render("combo-pick")}<div class="wbo-empty-hint" id="wbo-cmb-pick-empty"${matchedBooks.length > 0 ? ' hidden' : ''}>无匹配世界书</div>`;
        pickListEl.scrollTop = preserveScroll ? savedTop : 0;
        syncToggleVisibleBtn();
        comboPickRenderer.mount(pickListEl, {
            isActive: () => modal.isConnected && !(stepEdit instanceof HTMLElement && stepEdit.hidden),
        });
    };

    comboPager.bind(pickListEl, () => applyEditFilters());
    const openEditView = ({ preset = null, seedActive = false } = {}) => {
        comboPager.reset();
        cancelPickCheckboxSync();
        ({ settings, classification } = _callbacks.getState());
        currentEditId = preset?.id || null;
        pickedSet.clear();
        const activeGlobals = getActiveGlobalWorldSet();

        if (preset) {
            for (const b of preset.books || []) pickedSet.add(b);
        } else if (seedActive) {
            for (const b of activeGlobals) pickedSet.add(b);
        }

        if (editHeadingEl) {
            editHeadingEl.textContent = preset ? `编辑组合：${preset.name}` : '新建全局组合';
        }
        if (nameInput instanceof HTMLInputElement) {
            nameInput.value = preset?.name || suggestGlobalComboName(seedActive ? activeGlobals : pickedSet, settings?.globalPresets || []);
        }
        if (seedActiveBtn instanceof HTMLButtonElement) {
            seedActiveBtn.disabled = activeGlobals.size === 0;
        }
        if (filterInput instanceof HTMLInputElement) {
            filterInput.value = '';
        }
        activeEditPill = '__nonchar__';
        editPillScrollState.clear();
        setEditStatus('');
        setPickFeedback('');

        const orderedSections = classification.orderedSections || [];
        const pinnedBooks = classification.pinnedBooks || [];
        const customSections = orderedSections.filter((section) => section.kind === 'custom' && (section.books?.length || 0) > 0);
        const charSection = orderedSections.find((section) => section.kind === 'character' && (section.books?.length || 0) > 0);
        const ungroupedSection = orderedSections.find((section) => section.kind === 'ungrouped' && (section.books?.length || 0) > 0);
        const activeGlobalCount = [...activeGlobals].filter((name) => classification.byName.has(name)).length;

        const pillHtml = (id, label, count, { dot = '', emphasis = false, active = false } = {}) => `
            <button type="button" class="wbo-pill${emphasis ? ' is-emphasis' : ''}${active ? ' is-active' : ''}" data-cmb-pill="${esc(id)}" aria-pressed="${active ? 'true' : 'false'}">
                ${dot}<span>${esc(label)}</span><span class="wbo-pill-count">${count}</span>
            </button>
        `;

        // First row: the groups themselves — favorites, the user's own groups, then the leftovers.
        // Character books live in the second row's own switch, never as a group pill here.
        if (groupPillsEl) {
            groupPillsEl.innerHTML = [
                pinnedBooks.length > 0 ? pillHtml(SPECIAL_GROUPS.PINNED, '★ 已收藏', pinnedBooks.length) : '',
                ...customSections.map((section) => pillHtml(section.id, section.name, section.books.length, {
                    dot: `<span class="wbo-pill-dot" style="background:${esc(section.color)}"></span>`,
                })),
                ungroupedSection ? pillHtml(ungroupedSection.id, '未分组', ungroupedSection.books.length) : '',
            ].join('');
        }

        // Second row: scopes. Picked stays emphasized so it never reads like a group.
        if (pillsEl) {
            pillsEl.innerHTML = [
                pillHtml('__selected__', '已选', pickedSet.size, { emphasis: true }),
                pillHtml('__all__', '全部', classification.totalCount),
                activeGlobalCount > 0 ? pillHtml('__global__', '全局', activeGlobalCount) : '',
                pillHtml('__nonchar__', '非角色书', classification.nonCharCount, { active: true }),
                charSection ? pillHtml(charSection.id, '角色书', charSection.books.length) : '',
            ].join('');
        }

        editSections = orderedSections.filter((sec) => (sec.books?.length || 0) > 0);
        editActiveGlobals = activeGlobals;

        syncEditPickedBadge();
        applyEditFilters();
        const initialScrollHost = editScrollHost();
        if (initialScrollHost) initialScrollHost.scrollTop = 0;
        if (stepList instanceof HTMLElement) stepList.hidden = true;
        if (stepEdit instanceof HTMLElement) stepEdit.hidden = false;
        if (nameInput instanceof HTMLInputElement && isDesktopAutoFocusAllowed()) {
            nameInput.focus({ preventScroll: true });
        }
    };

    const showListView = () => {
        cancelPickCheckboxSync();
        renderListView();
        if (stepEdit instanceof HTMLElement) stepEdit.hidden = true;
        if (stepList instanceof HTMLElement) stepList.hidden = false;
    };

    const saveEditedCombo = async ({ applyAfterSave = false } = {}) => {
        const typedName = nameInput instanceof HTMLInputElement ? nameInput.value.trim() : '';
        // 留空就直接用建议名（书名前缀 / 序号），省掉每次手打。
        const name = typedName || suggestGlobalComboName(pickedSet, settings?.globalPresets || []);
        const res = upsertGlobalPreset(settings, {
            id: currentEditId,
            name,
            books: pickedSet,
        });
        if (!res.ok) {
            setEditStatus(res.error || '保存失败', true);
            if (!name && nameInput instanceof HTMLInputElement && isDesktopAutoFocusAllowed()) {
                nameInput.focus({ preventScroll: true });
            }
            return;
        }
        await _callbacks.onMutation({ save: true, uiOnly: true });
        if (applyAfterSave && res.preset) {
            const sw = executeGlobalBooksSwitch(res.preset.books, {
                mode: 'replace',
                label: `启用「${res.preset.name}」`,
            });
            if (sw.ok) {
                showToast('success', `已保存并启用组合「${res.preset.name}」（共 ${sw.nextActive.length} 本）`);
            }
        } else if (res.preset) {
            showToast('success', res.created ? `已保存全局组合「${res.preset.name}」` : `已更新组合「${res.preset.name}」`);
        }
        syncManagerComboStripUi();
        syncNativeQuickComboTitles();
        showListView();
    };

    // Wire List View actions
    modal.querySelector('#wbo-cmb-free-new-btn')?.addEventListener('click', () => {
        openEditView({ preset: null, seedActive: false });
    });
    saveCurrentBtn?.addEventListener('click', () => {
        openEditView({ preset: null, seedActive: true });
    });
    clearGlobalBtn?.addEventListener('click', () => {
        const activeGlobals = getActiveGlobalWorldSet();
        if (activeGlobals.size === 0) return;
        const sw = executeGlobalBooksSwitch([], {
            mode: 'replace',
            label: '关闭所有全局',
        });
        if (sw.ok) {
            renderListView();
            showToast('info', `已关闭全部 ${sw.prevActive.length} 本全局书（可点「撤回切换」恢复）`);
        }
    });
    undoBtn?.addEventListener('click', () => {
        if (!_lastGlobalSwitchUndo) return;
        const snap = _lastGlobalSwitchUndo;
        _lastGlobalSwitchUndo = null;
        const sw = executeGlobalBooksSwitch(snap.prevBooks, { mode: 'replace', recordUndo: false });
        if (sw.ok) {
            renderListView();
            showToast('info', `已撤回，恢复 ${sw.nextActive.length} 本全局书`);
        }
    });

    listEl?.addEventListener('click', async (ev) => {
        const btn = ev.target instanceof Element ? ev.target.closest('[data-cmb-act]') : null;
        if (!btn) return;
        const act = btn.getAttribute('data-cmb-act') || '';
        const id = btn.getAttribute('data-cmb-id') || '';
        const preset = (settings.globalPresets || []).find((p) => p.id === id);
        if (!preset) return;

        if (act === 'apply') {
            const sw = executeGlobalBooksSwitch(preset.books, {
                mode: 'replace',
                label: `启用「${preset.name}」`,
            });
            if (sw.ok) {
                renderListView();
                showToast('success', `已切换至「${preset.name}」（共开启 ${sw.nextActive.length} 本）`);
            }
        } else if (act === 'add') {
            const sw = executeGlobalBooksSwitch(preset.books, {
                mode: 'add',
                label: `叠加「${preset.name}」`,
            });
            if (sw.ok) {
                renderListView();
                showToast('success', `已叠加开启「${preset.name}」（当前共开启 ${sw.nextActive.length} 本）`);
            }
        } else if (act === 'overwrite-current') {
            const activeGlobals = getActiveGlobalWorldSet();
            if (activeGlobals.size === 0) return;
            const callbacks = _callbacks;
            const liveSettings = callbacks.getState().settings;
            const record = comboUndoRecord(liveSettings.globalPresets || [], id);
            if (!record || JSON.stringify(record.before) !== JSON.stringify(preset)) {
                renderListView(); showToast('warning', '组合已更新，请重新选择'); return;
            }
            const result = upsertGlobalPreset(liveSettings, { id: preset.id, name: preset.name, books: activeGlobals });
            if (!result.ok) { showToast('warning', result.error); return; }
            record.after = JSON.parse(JSON.stringify(result.preset));
            await callbacks.onMutation({ save: true, uiOnly: true });
            syncManagerComboStripUi();
            syncNativeQuickComboTitles();
            if (modal.isConnected) renderListView();
            showComboMutationUndo(callbacks, record, `已更新组合「${preset.name}」`, () => { if (modal.isConnected) renderListView(); });
        } else if (act === 'edit') {
            openEditView({ preset });
        } else if (act === 'delete') {
            await deleteComboWithUndo(id, preset, () => { if (modal.isConnected) renderListView(); });
        } else if (act === 'up' || act === 'down') {
            if (moveGlobalPreset(settings, preset.id, act === 'up' ? -1 : 1)) {
                await _callbacks.onMutation({ save: true, uiOnly: true });
                syncManagerComboStripUi();
                renderListView();
            }
        }
    });

    // Wire Edit View actions
    modal.querySelector('#wbo-cmb-back-list-btn')?.addEventListener('click', showListView);
    modal.querySelector('#wbo-cmb-cancel-edit-btn')?.addEventListener('click', () => {
        if ((settings.globalPresets || []).length === 0 && startInEdit) {
            closeSubModal({ overlay });
        } else {
            showListView();
        }
    });
    seedActiveBtn?.addEventListener('click', () => {
        checkboxDomDirty = true;
        const currentBooks = _callbacks.getState().classification.byName;
        const activeGlobals = [...getActiveGlobalWorldSet()].filter((name) => currentBooks.has(name));
        for (const name of activeGlobals) pickedSet.add(name);
        syncEditPickedBadge();
        applyEditFilters();
        setPickFeedback(activeGlobals.length ? `已勾选 ${activeGlobals.length} 本已开启的全局书` : '当前没有已开启的全局书');
    });
    modal.querySelector('#wbo-cmb-clear-pick-btn')?.addEventListener('click', () => {
        checkboxDomDirty = true;
        pickedSet.clear();
        setPickFeedback('');
        syncEditPickedBadge();
        applyEditFilters();
    });
    pillRowsEl?.addEventListener('click', (ev) => {
        const btn = ev.target instanceof Element ? ev.target.closest('[data-cmb-pill]') : null;
        if (!btn) return;
        const nextPill = btn.getAttribute('data-cmb-pill') || '__nonchar__';
        if (nextPill === activeEditPill) return;
        saveActivePillScroll();
        activeEditPill = nextPill;
        pillRowsEl.querySelectorAll('[data-cmb-pill]').forEach((b) => {
            const selected = b.getAttribute('data-cmb-pill') === activeEditPill;
            b.classList.toggle('is-active', selected);
            b.setAttribute('aria-pressed', String(selected));
        });
        applyEditFilters();
        restorePillScroll(activeEditPill);
    });
    pickListEl?.addEventListener('click', async (ev) => {
        const head = ev.target instanceof Element ? ev.target.closest('[data-cmb-fold]') : null;
        if (!head) return;
        ev.preventDefault();
        if (activeEditPill !== '__all__' && activeEditPill !== '__nonchar__') return;
        const gid = head.getAttribute('data-cmb-fold');
        if (!gid) return;
        const next = { ...(settings.comboGroupCollapsed || {}) };
        next[gid] = !next[gid];
        settings.comboGroupCollapsed = next;
        await _callbacks.onMutation({ save: true, uiOnly: true });
        applyEditFilters({ preserveScroll: true });
    });
    pickListEl?.addEventListener('change', (ev) => {
        const cb = ev.target;
        if (!(cb instanceof HTMLInputElement) || !cb.classList.contains('wbo-cmb-book-check')) return;
        if (cb.checked) pickedSet.add(cb.value);
        else pickedSet.delete(cb.value);
        setEditStatus('');
        setPickFeedback('');
        syncEditPickedBadge();
        if (activeEditPill === '__selected__') applyEditFilters({ preserveScroll: true });
        else syncToggleVisibleBtn();
    });
    toggleVisBtn?.addEventListener('click', () => {
        if (!pickListEl || visibleEditBooks.length === 0) return;
        setPickFeedback('');
        const allChecked = visibleEditBooks.every((book) => pickedSet.has(book.realName));
        const nextChecked = !allChecked;
        checkboxDomDirty = true;
        for (const book of visibleEditBooks) {
            if (nextChecked) pickedSet.add(book.realName);
            else pickedSet.delete(book.realName);
        }
        syncEditPickedBadge();
        syncToggleVisibleBtn({ books: visibleEditBooks, allChecked: nextChecked });
        if (activeEditPill === '__selected__') applyEditFilters({ preserveScroll: true });
        else queuePickCheckboxSync(pickListEl.querySelectorAll('.wbo-cmb-pick-row'));
    });
    if (filterInput instanceof HTMLInputElement) {
        let composing = false;
        const runFilter = () => {
            if (pickFilterTimer) clearTimeout(pickFilterTimer);
            pickFilterTimer = null;
            applyEditFilters();
        };
        filterInput.addEventListener('compositionstart', () => {
            composing = true;
            if (pickFilterTimer) clearTimeout(pickFilterTimer);
            pickFilterTimer = null;
        });
        filterInput.addEventListener('compositionend', () => { composing = false; runFilter(); });
        filterInput.addEventListener('input', () => {
            if (composing) return;
            if (!filterInput.value.trim()) { runFilter(); return; }
            if (pickFilterTimer) clearTimeout(pickFilterTimer);
            pickFilterTimer = setTimeout(() => { pickFilterTimer = null; applyEditFilters(); }, 100);
        });
    }

    modal.querySelector('#wbo-cmb-save-only-btn')?.addEventListener('click', () => {
        void saveEditedCombo({ applyAfterSave: false });
    });
    modal.querySelector('#wbo-cmb-save-apply-btn')?.addEventListener('click', () => {
        void saveEditedCombo({ applyAfterSave: true });
    });
    bindImeSafeEnter(nameInput, () => {
        void saveEditedCombo({ applyAfterSave: false });
    });
    modal.querySelector('#wbo-cmb-close-btn')?.addEventListener('click', () => closeSubModal({ overlay }));

    if (startInEdit) {
        const targetPreset = editPresetId
            ? (settings.globalPresets || []).find((p) => p.id === editPresetId) || null
            : null;
        openEditView({ preset: targetPreset, seedActive: seedCurrentActive });
    } else {
        renderListView();
    }
    return () => {
        if (overlay.parentElement) closeSubModal({ overlay });
    };
}

/**
 * Fixed-size, theme-following 3-in-1 Quick Hub popover anchored inside `#WorldInfo`:
 * - Tab 1 (`presets`): apply, layer, save and undo global combinations.
 * - Tab 2 (`exclude`): toggle Global & Editor default excluded groups.
 * - Pinned bottom bar: jump directly to `分组管理` or `搜条目`.
 *
 * @param {HTMLElement} anchorEl
 * @param {{ forceTab?: 'presets' | 'exclude' | null }} [opts]
 */
let quickHubOpenGeneration = 0;
let pendingQuickHubAnchor = null;
async function openQuickHubPopover(anchorEl, { forceTab = null } = {}) {
    const generation = ++quickHubOpenGeneration;
    if (pendingQuickHubAnchor === anchorEl) { pendingQuickHubAnchor = null; return; }
    pendingQuickHubAnchor = null;
    const existing = document.getElementById('wbo-quick-exclude-backdrop');
    if (existing) {
        const prevAnchorId = existing.getAttribute('data-anchor-id') || '';
        const nextAnchorId = anchorEl?.id || '';
        if (prevAnchorId === nextAnchorId) {
            closeGroupVisibilityPopover();
            return;
        }
        closeGroupVisibilityPopover();
    }
    closeGroupVisibilityPopover();
    if (!_callbacks) return;
    pendingQuickHubAnchor = anchorEl;
    const [surface, stylesReady] = await Promise.all([
        import('./native-filter/enhanced-theme.js'),
        loadOptionalStyles(['styles/82-quick-exclusions.css']),
    ]).catch(() => [null, false]);
    if (generation !== quickHubOpenGeneration) return;
    pendingQuickHubAnchor = null;
    if (!stylesReady || !surface || !anchorEl?.isConnected || !_callbacks) return;
    const { createHostWorldbookSurfaceReference } = surface;
    const { settings, classification } = _callbacks.getState();
    const isSplitMode = Boolean(forceTab);
    let activeHubTab = forceTab || (settings.quickHubLastTab === 'exclude' ? 'exclude' : 'presets');
    let selectedQhubPresetId = '';

    const sectionOptions = [
        { id: SPECIAL_GROUPS.CHARACTER, name: '角色书', color: '#9b72cf' },
        ...(settings.groups || []).map((g) => ({ id: g.id, name: g.name, color: g.color || '#5b8def' })),
        { id: SPECIAL_GROUPS.UNGROUPED, name: '未分组', color: '#8c99a6' },
    ];
    const backdrop = document.createElement('div');
    backdrop.id = 'wbo-quick-exclude-backdrop';
    backdrop.className = 'wbo-vis-backdrop';
    backdrop.setAttribute('data-anchor-id', anchorEl?.id || '');

    const pop = document.createElement('div');
    pop.className = 'wbo-modal wbo-mp-popover wbo-qe-popover wbo-qhub-popover';
    if (activeHubTab === 'exclude') pop.classList.add('is-exclusion-view');
    if (settings.outsideDropdownFollowHostTheme !== false) {
        pop.classList.add(detectHostThemeClass());
        pop.setAttribute('data-wbo-palette', 'host');
    } else {
        applyThemeClass(pop);
    }

    // WHY: The split combo entry must not mount exclusions; the combined Quick Hub shows only its active pane.
    pop.innerHTML = `
        <div class="wbo-qe-head wbo-qhub-head">
            ${isSplitMode
                ? `<div class="wbo-qhub-single-title">${activeHubTab === 'exclude' ? '排除分组' : '全局组合'}</div>`
                : `
                    <div class="wbo-qhub-tabs">
                        <button type="button" class="wbo-qhub-tab${activeHubTab === 'presets' ? ' is-active' : ''}" data-qhub-tab="presets">全局组合</button>
                        <button type="button" class="wbo-qhub-tab${activeHubTab === 'exclude' ? ' is-active' : ''}" data-qhub-tab="exclude">排除分组</button>
                    </div>
                `}
            <button type="button" class="wbo-icon-btn wbo-qe-close" aria-label="关闭" title="关闭">${CLOSE_SVG}</button>
        </div>
        <div class="wbo-qe-body wbo-qhub-body">
            <div class="wbo-qhub-pane" data-qhub-pane="presets"${activeHubTab === 'presets' ? '' : ' hidden'}>
                <div class="wbo-qhub-top-bar">
                    <span class="wbo-qhub-status" id="wbo-qhub-status"></span>
                    <button type="button" class="wbo-qhub-clear-btn" id="wbo-qhub-clear-all">关闭所有全局</button>
                </div>
                <div class="wbo-qhub-action-bar">
                    <button type="button" class="wbo-btn wbo-btn-soft-primary wbo-qhub-act-btn" id="wbo-qhub-save-cur-toggle">+ 存当前</button>
                    <button type="button" class="wbo-btn wbo-qhub-act-btn" id="wbo-qhub-free-new">自由新建</button>
                    <button type="button" class="wbo-btn wbo-qhub-act-btn is-subtle" id="wbo-qhub-open-combos">管理全部组合</button>
                </div>
                <div class="wbo-qhub-save-row" id="wbo-qhub-save-row" hidden>
                    <input type="text" class="wbo-input" id="wbo-qhub-save-input" placeholder="组合名称，如：现代通用套" spellcheck="false">
                    <button type="button" class="wbo-btn wbo-btn-primary" id="wbo-qhub-save-ok">保存</button>
                    <button type="button" class="wbo-btn" id="wbo-qhub-save-cancel">取消</button>
                </div>
                <div class="wbo-qhub-undo-bar" id="wbo-qhub-undo-bar" hidden>
                    <span id="wbo-qhub-undo-text"></span>
                    <button type="button" class="wbo-btn wbo-sens-undo-btn" id="wbo-qhub-undo-btn">${UNDO_SVG}<span>撤回</span></button>
                </div>
                <div class="wbo-qhub-combo-list" id="wbo-qhub-combo-list"></div>
            </div>

            ${forceTab === 'presets' ? '' : `
            <div class="wbo-qhub-pane" data-qhub-pane="exclude"${activeHubTab === 'exclude' ? '' : ' hidden'}>
                <div class="wbo-qe-editor-mount"></div>
            </div>
            `}
        </div>
        ${isSplitMode ? '' : `
        <div class="wbo-qe-foot">
            <button type="button" class="wbo-btn wbo-qe-foot-btn" id="wbo-qe-open-mgr">
                <i class="fa-solid fa-layer-group"></i> 分组管理
            </button>
            <button type="button" class="wbo-btn wbo-qe-foot-btn" id="wbo-qe-open-search">
                <i class="fa-solid fa-magnifying-glass"></i> 搜条目
            </button>
            <button type="button" class="wbo-btn wbo-qe-foot-btn" id="wbo-qe-open-token">
                ${wboIcon('bar-chart-3', 12)}<span>Token 占用</span>
            </button>
        </div>
        `}
    `;

    backdrop.appendChild(pop);
    document.body.appendChild(backdrop);
    bindDrawerSafeBubbleGuard(backdrop);
    bindDrawerSafeBubbleGuard(pop);
    // WHY: When the host theme sets --SmartThemeBlurTintColor to transparent (e.g. textured
    // paper themes), .wbo-qhub-popover[data-wbo-palette="host"] needs the 4-arg
    // ensureDropdownSurface call to sample the real host drawer background & paper texture.
    if (settings.outsideDropdownFollowHostTheme !== false) {
        try {
            const qhubBodyEl = pop.querySelector('.wbo-qhub-body') || pop;
            const syncOpaqueFallback = (surface) => {
                const paint = Array.isArray(surface?.shellPaint) ? surface.shellPaint : null;
                const alpha = paint ? Number(paint[3]) : 1;
                const backdrop = String(surface?.shellBackdrop || surface?.backdrop || '').trim();
                const needsOpaque = Boolean(paint) && alpha < 0.999 && (!backdrop || backdrop === 'none');
                if (needsOpaque) {
                    if (pop.getAttribute('data-wbo-qhub-opaque-fallback') !== '1') {
                        pop.setAttribute('data-wbo-qhub-opaque-fallback', '1');
                    }
                } else if (pop.hasAttribute('data-wbo-qhub-opaque-fallback')) {
                    pop.removeAttribute('data-wbo-qhub-opaque-fallback');
                }
            };
            const disposeQuickHubSurface = ensureDropdownSurface(pop, qhubBodyEl, syncOpaqueFallback, {
                reference: () => createHostWorldbookSurfaceReference(anchorEl, { targetKind: 'qhub' }),
                opaqueShellBase: true,
                observe: false,
            });
            if (typeof disposeQuickHubSurface === 'function') {
                _modalWindowCleanupMap.set(pop, () => {
                    pop.removeAttribute('data-wbo-qhub-opaque-fallback');
                    disposeQuickHubSurface();
                });
            }
        } catch { /* fallback to opaque CSS surface */ }
    }

    const rect = anchorEl.getBoundingClientRect();
    const vw = globalThis.innerWidth || document.documentElement.clientWidth || 390;
    const vh = globalThis.innerHeight || document.documentElement.clientHeight || 800;
    const popW = Math.min(348, vw - 20);
    const left = Math.max(10, Math.min(rect.right - popW, vw - popW - 10));
    const spaceBelow = vh - rect.bottom - 14;
    const spaceAbove = rect.top - 14;
    const openAbove = spaceBelow < 240 && spaceAbove > spaceBelow;
    const availSpace = Math.floor((openAbove ? spaceAbove : spaceBelow) - 6);
    const fixedH = Math.max(230, Math.min(380, availSpace));
    pop.style.width = `${Math.round(popW)}px`;
    pop.style.height = `${fixedH}px`;
    pop.style.maxHeight = `${fixedH}px`;
    pop.style.left = `${Math.round(left)}px`;
    if (openAbove) {
        pop.style.bottom = `${Math.round(vh - rect.top + 6)}px`;
        pop.style.top = 'auto';
    } else {
        pop.style.top = `${Math.round(rect.bottom + 6)}px`;
        pop.style.bottom = 'auto';
    }

    const qhubStatusEl = pop.querySelector('#wbo-qhub-status');
    const qhubSaveToggleBtn = pop.querySelector('#wbo-qhub-save-cur-toggle');
    const qhubSaveRow = pop.querySelector('#wbo-qhub-save-row');
    const qhubSaveInput = pop.querySelector('#wbo-qhub-save-input');
    const qhubUndoBar = pop.querySelector('#wbo-qhub-undo-bar');
    const qhubUndoText = pop.querySelector('#wbo-qhub-undo-text');
    const qhubListEl = pop.querySelector('#wbo-qhub-combo-list');
    const qhubClearBtn = pop.querySelector('#wbo-qhub-clear-all');

    const renderQhubCombos = () => {
        const curState = _callbacks?.getState?.() || { settings, classification };
        const curSettings = curState.settings;
        const curCls = curState.classification;
        const presets = Array.isArray(curSettings.globalPresets) ? curSettings.globalPresets : [];
        const activeGlobals = getActiveGlobalWorldSet();
        const matched = findMatchingGlobalPreset(presets, activeGlobals);

        if (qhubStatusEl) {
            qhubStatusEl.innerHTML = matched
                ? `已开 <b>${activeGlobals.size}</b> 本 · 生效：<b>${esc(matched.name)}</b>`
                : `当前已开 <b>${activeGlobals.size}</b> 本全局书`;
        }
        if (qhubSaveToggleBtn instanceof HTMLButtonElement) {
            qhubSaveToggleBtn.disabled = activeGlobals.size === 0;
        }
        if (qhubClearBtn instanceof HTMLButtonElement) {
            qhubClearBtn.disabled = activeGlobals.size === 0;
        }
        if (qhubUndoBar instanceof HTMLElement) {
            qhubUndoBar.hidden = !_lastGlobalSwitchUndo;
            if (_lastGlobalSwitchUndo && qhubUndoText) {
                qhubUndoText.textContent = `刚执行：${_lastGlobalSwitchUndo.label}`;
            }
        }
        if (!qhubListEl) return;
        const savedScrollTop = qhubListEl.scrollTop;
        if (presets.length === 0) {
            qhubListEl.innerHTML = `
                <div class="wbo-empty-hint wbo-qhub-empty">
                    <div class="wbo-qhub-empty-title">暂无已保存的全局组合</div>
                    <div class="wbo-qhub-empty-steps">
                        <div>• 点<b>「+ 存当前」</b>：保存当前已开的全局书</div>
                        <div>• 点<b>「自由新建」</b>：勾选任意世界书搭配组合</div>
                    </div>
                </div>
            `;
            return;
        }
        qhubListEl.innerHTML = presets.map((p) => {
            const isMatched = matched?.id === p.id;
            const selected = selectedQhubPresetId === p.id;
            const previewTitles = p.books
                .slice(0, 3)
                .map((n) => curCls?.byName?.get(n)?.primaryTitle || n)
                .join('、');
            const moreCnt = p.books.length > 3 ? ` 等 ${p.books.length} 本` : '';
            return `
                <div class="wbo-qhub-combo-row${isMatched ? ' is-active' : ''}${selected ? ' is-selected' : ''}">
                    <button type="button" class="wbo-qhub-combo-main" data-qhub-select="${esc(p.id)}" aria-pressed="${selected}">
                        <span class="wbo-qhub-combo-title">
                            <span>${esc(p.name)}</span>
                            <span class="wbo-tag">${p.books.length}本</span>
                            ${isMatched ? '<span class="wbo-tag is-on-tag">生效</span>' : ''}
                        </span>
                        <span class="wbo-qhub-combo-sub">${esc(`${previewTitles}${moreCnt}`)}</span>
                    </button>
                    <div class="wbo-qhub-combo-acts">
                        <button type="button" class="wbo-btn wbo-btn-soft-primary wbo-qhub-mini-btn" data-qhub-apply="${esc(p.id)}" title="切换到此全局组合" aria-label="应用 ${esc(p.name)}">应用</button>
                        <button type="button" class="wbo-btn wbo-qhub-mini-btn" data-qhub-add="${esc(p.id)}" title="保留已开并叠加开启">+叠加</button>
                        <button type="button" class="wbo-icon-btn wbo-qhub-more-btn" data-qhub-more="${esc(p.id)}" title="更多操作" aria-label="更多操作 ${esc(p.name)}" aria-expanded="false"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
                    </div>
                    <div class="wbo-qhub-row-menu" data-qhub-row-menu="${esc(p.id)}" hidden>
                        <button type="button" class="wbo-qhub-row-menu-item" data-qhub-edit="${esc(p.id)}" title="编辑此组合"><i class="fa-solid fa-pen" aria-hidden="true"></i><span>编辑此组合</span></button>
                        <button type="button" class="wbo-qhub-row-menu-item is-danger" data-qhub-delete="${esc(p.id)}" title="删除此组合" aria-label="删除此组合"><i class="fa-regular fa-trash-can" aria-hidden="true"></i><span>删除此组合</span></button>
                    </div>
                </div>
            `;
        }).join('');
        qhubListEl.scrollTop = savedScrollTop;
    };

    const qhubBodyScrollEl = pop.querySelector('.wbo-qhub-body');
    const qhubAnchorId = anchorEl?.id || '';
    let qhubScrollEpoch = 0;
    let qhubRestoringScroll = false;
    let cancelPendingScrollRestores = () => {};
    const qhubKeyFor = (tab, pane) => buildQuickHubScrollKey({
        anchorId: qhubAnchorId,
        tab,
        splitMode: isSplitMode,
        pane,
    });
    const saveCurrentQuickHubScroll = (tab = activeHubTab) => {
        if (qhubBodyScrollEl instanceof HTMLElement) {
            _quickHubScrollMemory.save(qhubKeyFor(tab, 'body'), qhubBodyScrollEl.scrollTop);
        }
        if (tab === 'presets' && qhubListEl instanceof HTMLElement) {
            _quickHubScrollMemory.save(qhubKeyFor('presets', 'list'), qhubListEl.scrollTop);
        }
    };
    const restoreQuickHubScrollForTab = (tab = activeHubTab) => {
        cancelPendingScrollRestores();
        qhubScrollEpoch += 1;
        const cancelers = [];
        const paneEl = pop.querySelector(`[data-qhub-pane="${tab}"]`);
        const paneVisible = () => Boolean(pop.isConnected && paneEl instanceof HTMLElement && !paneEl.hidden);
        if (qhubBodyScrollEl instanceof HTMLElement) {
            const savedBodyTop = _quickHubScrollMemory.read(qhubKeyFor(tab, 'body'));
            cancelers.push(scheduleVisibleScrollRestore(qhubBodyScrollEl, savedBodyTop, {
                getEpoch: () => qhubScrollEpoch,
                isVisible: paneVisible,
                onApplied: () => {
                    qhubRestoringScroll = true;
                    queueMicrotask(() => { qhubRestoringScroll = false; });
                },
            }));
        }
        if (tab === 'presets' && qhubListEl instanceof HTMLElement) {
            const savedListTop = _quickHubScrollMemory.read(qhubKeyFor('presets', 'list'));
            cancelers.push(scheduleVisibleScrollRestore(qhubListEl, savedListTop, {
                getEpoch: () => qhubScrollEpoch,
                isVisible: paneVisible,
                onApplied: () => {
                    qhubRestoringScroll = true;
                    queueMicrotask(() => { qhubRestoringScroll = false; });
                },
            }));
        }
        cancelPendingScrollRestores = () => {
            for (const fn of cancelers) fn();
            cancelers.length = 0;
        };
    };
    const onBodyScroll = () => {
        if (qhubRestoringScroll || !pop.isConnected) return;
        qhubScrollEpoch += 1;
        cancelPendingScrollRestores();
        if (qhubBodyScrollEl instanceof HTMLElement) {
            _quickHubScrollMemory.save(qhubKeyFor(activeHubTab, 'body'), qhubBodyScrollEl.scrollTop);
        }
    };
    const onListScroll = () => {
        if (qhubRestoringScroll || !pop.isConnected || activeHubTab !== 'presets') return;
        qhubScrollEpoch += 1;
        cancelPendingScrollRestores();
        if (qhubListEl instanceof HTMLElement) {
            _quickHubScrollMemory.save(qhubKeyFor('presets', 'list'), qhubListEl.scrollTop);
        }
    };
    qhubBodyScrollEl?.addEventListener('scroll', onBodyScroll, { passive: true });
    qhubListEl?.addEventListener('scroll', onListScroll, { passive: true });
    backdrop.addEventListener('wbo:popover-close', () => {
        saveCurrentQuickHubScroll(activeHubTab);
        qhubScrollEpoch += 1;
        cancelPendingScrollRestores();
        qhubBodyScrollEl?.removeEventListener('scroll', onBodyScroll);
        qhubListEl?.removeEventListener('scroll', onListScroll);
    }, { once: true });

    const excludeMount = pop.querySelector('.wbo-qe-editor-mount');
    if (excludeMount) {
        mountQuickExcludeEditor(excludeMount, {
            sectionOptions,
            getSettings: () => _callbacks?.getState?.()?.settings || settings,
            onMutation: async () => { await _callbacks?.onMutation({ save: true }); },
        });
    }

    renderQhubCombos();
    restoreQuickHubScrollForTab(activeHubTab);

    pop.querySelectorAll('[data-qhub-tab]').forEach((tabBtn) => {
        tabBtn.addEventListener('click', () => {
            const nextTab = tabBtn.getAttribute('data-qhub-tab') === 'exclude' ? 'exclude' : 'presets';
            if (nextTab === activeHubTab) return;
            saveCurrentQuickHubScroll(activeHubTab);
            activeHubTab = nextTab;
            pop.classList.toggle('is-exclusion-view', nextTab === 'exclude');
            if (!forceTab && _callbacks) {
                const cur = _callbacks.getState().settings;
                cur.quickHubLastTab = nextTab;
                void _callbacks.onMutation({ save: true, uiOnly: true });
            }
            pop.querySelectorAll('[data-qhub-tab]').forEach((b) => {
                b.classList.toggle('is-active', b.getAttribute('data-qhub-tab') === nextTab);
            });
            pop.querySelectorAll('[data-qhub-pane]').forEach((pane) => {
                if (pane instanceof HTMLElement) {
                    pane.hidden = pane.getAttribute('data-qhub-pane') !== nextTab;
                }
            });
            restoreQuickHubScrollForTab(nextTab);
        });
    });

    qhubSaveToggleBtn?.addEventListener('click', () => {
        if (!(qhubSaveRow instanceof HTMLElement)) return;
        const willShow = qhubSaveRow.hidden;
        qhubSaveRow.hidden = !willShow;
        if (willShow && qhubSaveInput instanceof HTMLInputElement && isDesktopAutoFocusAllowed()) {
            qhubSaveInput.focus({ preventScroll: true });
        }
    });
    pop.querySelector('#wbo-qhub-save-cancel')?.addEventListener('click', () => {
        if (qhubSaveRow instanceof HTMLElement) qhubSaveRow.hidden = true;
    });
    const confirmQuickSaveCurrent = async () => {
        if (!_callbacks) return;
        const cur = _callbacks.getState().settings;
        const activeGlobals = getActiveGlobalWorldSet();
        const name = qhubSaveInput instanceof HTMLInputElement ? qhubSaveInput.value.trim() : '';
        const res = upsertGlobalPreset(cur, { name, books: activeGlobals });
        if (!res.ok) {
            showToast('warning', res.error || '保存失败');
            return;
        }
        if (qhubSaveInput instanceof HTMLInputElement) qhubSaveInput.value = '';
        if (qhubSaveRow instanceof HTMLElement) qhubSaveRow.hidden = true;
        await _callbacks.onMutation({ save: true, uiOnly: true });
        syncNativeQuickComboTitles();
        syncManagerComboStripUi();
        renderQhubCombos();
        showToast('success', `已保存全局组合「${res.preset?.name}」（${activeGlobals.size} 本）`);
    };
    pop.querySelector('#wbo-qhub-save-ok')?.addEventListener('click', () => { void confirmQuickSaveCurrent(); });
    bindImeSafeEnter(qhubSaveInput, () => { void confirmQuickSaveCurrent(); });

    pop.querySelector('#wbo-qhub-free-new')?.addEventListener('click', () => {
        closeGroupVisibilityPopover();
        openGlobalCombosModal({ initialMode: 'create' });
    });
    pop.querySelector('#wbo-qhub-open-combos')?.addEventListener('click', () => {
        closeGroupVisibilityPopover();
        openGlobalCombosModal();
    });
    qhubClearBtn?.addEventListener('click', () => {
        const activeGlobals = getActiveGlobalWorldSet();
        if (activeGlobals.size === 0) return;
        const sw = executeGlobalBooksSwitch([], {
            mode: 'replace',
            label: '关闭所有全局',
        });
        if (sw.ok) {
            renderQhubCombos();
            showToast('info', `已关闭全部 ${sw.prevActive.length} 本全局书`);
        }
    });
    pop.querySelector('#wbo-qhub-undo-btn')?.addEventListener('click', () => {
        if (!_lastGlobalSwitchUndo) return;
        const snap = _lastGlobalSwitchUndo;
        _lastGlobalSwitchUndo = null;
        const sw = executeGlobalBooksSwitch(snap.prevBooks, { mode: 'replace', recordUndo: false });
        if (sw.ok) {
            renderQhubCombos();
            showToast('info', `已撤回，恢复 ${sw.nextActive.length} 本全局书`);
        }
    });
    qhubListEl?.addEventListener('click', async (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target || !_callbacks) return;
        const cur = _callbacks.getState().settings;
        const selectBtn = target.closest('[data-qhub-select]');
        if (selectBtn) {
            selectedQhubPresetId = selectBtn.getAttribute('data-qhub-select') || '';
            qhubListEl.querySelectorAll('[data-qhub-select]').forEach((button) => {
                const selected = button.getAttribute('data-qhub-select') === selectedQhubPresetId;
                button.setAttribute('aria-pressed', String(selected));
                button.closest('.wbo-qhub-combo-row')?.classList.toggle('is-selected', selected);
            });
            return;
        }
        const applyBtn = target.closest('[data-qhub-apply]');
        if (applyBtn) {
            const id = applyBtn.getAttribute('data-qhub-apply') || '';
            const preset = (cur.globalPresets || []).find((p) => p.id === id);
            if (preset) {
                selectedQhubPresetId = preset.id;
                const sw = executeGlobalBooksSwitch(preset.books, {
                    mode: 'replace',
                    label: `启用「${preset.name}」`,
                });
                if (sw.ok) {
                    renderQhubCombos();
                    showToast('success', `已切换至「${preset.name}」（共开启 ${sw.nextActive.length} 本）`);
                }
            }
            return;
        }
        const addBtn = target.closest('[data-qhub-add]');
        if (addBtn) {
            const id = addBtn.getAttribute('data-qhub-add') || '';
            const preset = (cur.globalPresets || []).find((p) => p.id === id);
            if (preset) {
                const sw = executeGlobalBooksSwitch(preset.books, {
                    mode: 'add',
                    label: `叠加「${preset.name}」`,
                });
                if (sw.ok) {
                    renderQhubCombos();
                    showToast('success', `已叠加开启「${preset.name}」（共 ${sw.nextActive.length} 本）`);
                }
            }
            return;
        }
        const moreBtn = target.closest('[data-qhub-more]');
        if (moreBtn) {
            const id = moreBtn.getAttribute('data-qhub-more') || '';
            const row = moreBtn.closest('.wbo-qhub-combo-row');
            const menu = row?.querySelector('[data-qhub-row-menu]');
            const willOpen = Boolean(menu && menu.hidden);
            qhubListEl.querySelectorAll('[data-qhub-row-menu]').forEach((el) => {
                el.hidden = true;
            });
            qhubListEl.querySelectorAll('[data-qhub-more]').forEach((btn) => {
                btn.setAttribute('aria-expanded', 'false');
            });
            if (menu) menu.hidden = !willOpen;
            moreBtn.setAttribute('aria-expanded', String(willOpen));
            return;
        }
        const editBtn = target.closest('[data-qhub-edit]');
        if (editBtn) {
            const id = editBtn.getAttribute('data-qhub-edit') || '';
            closeGroupVisibilityPopover();
            openGlobalCombosModal({ editPresetId: id });
            return;
        }
        const delBtn = target.closest('[data-qhub-delete]');
        if (delBtn) {
            const id = delBtn.getAttribute('data-qhub-delete') || '';
            const preset = (cur.globalPresets || []).find((p) => p.id === id);
            if (!preset) return;
            await deleteComboWithUndo(id, preset, () => { if (pop.isConnected) renderQhubCombos(); });
        }
    });

    pop.addEventListener('click', (ev) => ev.stopPropagation());
    pop.querySelector('.wbo-qe-close')?.addEventListener('click', closeGroupVisibilityPopover);
    backdrop.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (ev.target === backdrop) closeGroupVisibilityPopover();
    });

    pop.querySelector('#wbo-qe-open-mgr')?.addEventListener('click', () => {
        closeGroupVisibilityPopover();
        openManagerModal();
    });
    pop.querySelector('#wbo-qe-open-search')?.addEventListener('click', () => {
        closeGroupVisibilityPopover();
        openEntrySearchModal('');
    });
    pop.querySelector('#wbo-qe-open-token')?.addEventListener('click', () => {
        closeGroupVisibilityPopover();
        openTokenInspectorModal();
    });
}

function openQuickExcludePopover(anchorEl) {
    openQuickHubPopover(anchorEl, { forceTab: 'exclude' });
}

/**
 * Quick 2-checkbox anchored popover right beneath a group header's eye icon so users
 * can toggle global/editor dropdown exclusion for any group in 1 tap without opening Settings.
 * @param {HTMLElement} anchorBtn
 * @param {string} groupId
 * @param {string} groupName
 */
let _visPopoverJustClosedGid = '';
let _visPopoverClosedAt = 0;

function openGroupVisibilityPopover(anchorBtn, groupId, groupName) {
    if (!_callbacks) return;
    _visPopoverJustClosedGid = '';
    const { settings } = _callbacks.getState();
    const gHidden = Array.isArray(settings.globalHiddenGroupIds) && settings.globalHiddenGroupIds.includes(groupId);
    const eHidden = getEffectiveHiddenGroupIds(settings, 'editor').includes(groupId);
    const editorFollowsGlobal = settings.editorHiddenGroupsFollowGlobal === true;

    openAnchoredPopover({
        anchor: anchorBtn,
        id: 'wbo-vis-popover-backdrop',
        popoverKey: 'wbo-group-visibility-popover',
        toggleKey: `vis:${groupId}`,
        dataset: { wboGid: groupId },
        className: 'wbo-modal wbo-vis-popover',
        width: 196,
        html: `
            <div class="wbo-vis-title">${esc(groupName)}</div>
            <label class="wbo-check-line wbo-switch-line">
                <input type="checkbox" class="wbo-switch-input" data-vis-scope="globalHiddenGroupIds"${gHidden ? '' : ' checked'}>
                <span>在全局激活框显示</span>
            </label>
            <label class="wbo-check-line wbo-switch-line">
                <input type="checkbox" class="wbo-switch-input" data-vis-scope="editorHiddenGroupIds"${eHidden ? '' : ' checked'}${editorFollowsGlobal ? ' disabled' : ''}>
                <span>${editorFollowsGlobal ? '编辑下拉框跟随全局设置' : '在编辑下拉框显示'}</span>
            </label>
        `,
        onChange: async (cb) => {
            if (!(cb instanceof HTMLInputElement) || !_callbacks) return;
            const scopeKey = cb.getAttribute('data-vis-scope');
            if (!scopeKey) return;
            const cur = _callbacks.getState().settings;
            if (scopeKey === 'editorHiddenGroupIds' && cur.editorHiddenGroupsFollowGlobal === true) return;
            if (!writeGroupVisibility(cur, { type: 'legacy-toggle', scope: scopeKey, id: groupId, excluded: !cb.checked }).changedScopes.length) return;
            await _callbacks.onMutation({ save: true });
        },
    });
}

function takeGlobalSwitchUndo() {
    const snap = _lastGlobalSwitchUndo;
    _lastGlobalSwitchUndo = null;
    return snap;
}

function disconnectNativeCharBtnWidthObserver() {
    _charBtnWidthObserver?.disconnect();
    _charBtnWidthObserver = null;
}

bindManagerComboStrip(syncManagerComboStripUi);
export function bindNativeQuickIntegrations({ bindExternalEditorActions, bindForeignComboActions }) {
    bindExternalEditorActions(externalEditorActions);
    bindForeignComboActions({ openGlobalCombosModal, paintCharacterBookToggle, toggleCharacterBooks });
}

export {
    disconnectNativeCharBtnWidthObserver,
    executeGlobalBooksSwitch,
    openGlobalCombosModal,
    openGroupVisibilityPopover,
    openQuickHubPopover,
    syncManagerComboStripUi,
    syncNativeQuickActionsUi,
    syncNativeQuickComboTitles,
    takeGlobalSwitchUndo,
    yieldCharacterButton,
};
