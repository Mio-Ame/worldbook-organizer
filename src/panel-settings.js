import { writeGroupVisibility } from './core/group-visibility.js';
import {
    DEFAULT_LIQUID_BLUR,
    DEFAULT_LIQUID_OPACITY,
    DEFAULT_LIQUID_PRESET,
    DEFAULT_PANEL_CORNER_STYLE,
    LIQUID_MATERIAL_PRESETS,
    EXTRA_CLASSIC_PALETTES,
    LIQUID_PALETTES,
    normalizeLiquidBlur,
    normalizeLiquidCustomAccent,
    normalizeLiquidOpacity,
    normalizePanelCornerStyle,
    resolveLiquidPalette,
    resolveLiquidPreset,
} from './liquid-palettes.js';
/** Organizer settings and configuration import/export. */

import { triggerBlobDownload } from './download-url.js';
import {
    _callbacks,
    applyPanelFontToElement,
    applyThemeClass,
    closeSubModal,
    createSubModal,
    esc,
    excludeChipAttrs,
    excludeChipInnerHtml,
    excludeCountText,
    openConfirmDialog,
    syncAllOpenModalsTheme,
    syncExcludeChip,
    THEME_PALETTES,
} from './panel-window.js';
import {
    normalizeSuffixOptionsFromSettings,
    pushUndoSnapshot,
    resolveUniqueWorldbookName,
    sanitizeWorldbookSuffix,
    getEffectiveHiddenGroupIds,
    isCharBooksExcluded,
    SPECIAL_GROUPS,
} from './core.js';
import { copyTextToClipboard, getHostContext, saveSettings, showToast } from './host.js';
import { exportConfigDataWithFavorites, importConfigDataWithFavorites } from './favorite-store.js';
import { closeAllOpenWorldDropdowns, clearPendingSearchTimers, detectEnhancedScriptSignals, hasCompatibleDropdownScript, isEnhancedScriptActive } from './native-filter/runtime-state.js';
import { openImportRulesModal } from './panel-import-rules.js';
import { getEntryGroupingApi, isEntryGroupingEnabledSetting } from './entry-groups/loader.js';
import { BOOK_MORE_ACTIONS, DRILLDOWN_FILTER_MODE_LABEL, DROPDOWN_GROUP_FILTER_MODE_LABELS, MANAGER_BOOK_SHORTCUTS, MAX_MANAGER_BOOK_SHORTCUTS, setManagerLayoutMode } from './core/settings.js';
import { resolveManagerLayoutMode, syncManagerLayoutMode } from './panel-manager-flat-shell.js';
import { DEFAULT_MANAGER_HEADER_TOOLS } from './manager-header-tools.js';
import { wboIcon } from './icons.js';
import { syncSegmentedTracks } from './interaction-primitives.js';
import { mountAnchoredPortal } from './anchored-popover.js';

// 条目分组是默认关闭的功能，这里**不能**静态 import 它那套模块（AGENTS §12）。
// 渲染期只能读"已加载就有的" API；真正启用/停用由 index.js 通过 onEntryGroupingToggle 负责。
function isIosBlurDisabledEnv() {
    try {
        if (typeof globalThis.CSS?.supports === 'function' && globalThis.CSS.supports('-webkit-touch-callout', 'none')) return true;
    } catch { /* ignore */ }
    const ua = String(globalThis.navigator?.userAgent || '');
    const platform = String(globalThis.navigator?.platform || '');
    return /iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(platform) && (globalThis.navigator?.maxTouchPoints || 0) > 1);
}

function isEntryGroupingEnabled(settings) {
    return isEntryGroupingEnabledSetting(settings);
}

function canConfigureNativeGrouping() {
    return Boolean(getEntryGroupingApi()?.panel?.canConfigureNativeGrouping?.());
}

function nativeEntryButtonVisible() {
    return Boolean(getEntryGroupingApi()?.host?.getNativeGroupingPreferences?.()?.showButton);
}

// ==================== Settings Modal & Extension Settings Panel ====================

async function triggerConfigExport() {
    if (!_callbacks) return;
    const { settings } = _callbacks.getState();
    try {
        const data = await exportConfigDataWithFavorites(settings);
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        triggerBlobDownload(blob, `worldbook-organizer-backup-${new Date().toISOString().slice(0, 10)}.json`, 2000);
        showToast('success', '已导出配置');
    } catch {
        showToast('error', '配置导出失败，请检查浏览器下载权限');
    }
}

async function handleConfigImportFile(file) {
    if (!_callbacks || !file) return;
    const { settings } = _callbacks.getState();
    try {
        const text = await file.text();
        const res = await importConfigDataWithFavorites(settings, text, { saveSettingsFn: null });
        if (!res.ok) {
            showToast('error', res.error || '导入失败');
            return;
        }
        await _callbacks.onMutation({ save: true });
        showToast('success', `导入成功：${res.stats.groups} 个分组、${res.stats.aliases} 条别名`);
    } catch (err) {
        showToast('error', `读取配置失败：${err?.message || err}`);
    }
}

/**
 * Wipe all Worldbook Organizer & Entry Groups persisted data:
 * host extension_settings, wbo-/weg- localStorage keys, and wbo_stitch_projects_db IndexedDB.
 */
export async function wipeAllPluginData() {
    const ctx = getHostContext();
    const extSettings = ctx?.extensionSettings || globalThis.extension_settings;
    if (extSettings && typeof extSettings === 'object') {
        delete extSettings.worldbook_organizer;
        delete extSettings.worldbook_entry_groups;
        delete extSettings.worldbook_entry_grouper;
    }
    try {
        if (typeof ctx?.saveSettingsDebounced === 'function') {
            ctx.saveSettingsDebounced();
        } else {
            saveSettings();
        }
    } catch { /* ignore */ }

    let removedLocalKeys = 0;
    try {
        const storage = globalThis.localStorage;
        if (storage && typeof storage.length === 'number') {
            const toRemove = [];
            for (let i = 0; i < storage.length; i += 1) {
                const key = storage.key(i);
                if (typeof key === 'string' && (key.startsWith('wbo-') || key.startsWith('weg-'))) {
                    toRemove.push(key);
                }
            }
            for (const key of toRemove) {
                storage.removeItem(key);
                removedLocalKeys += 1;
            }
        }
    } catch { /* ignore */ }

    let deletedIdb = false;
    try {
        if (typeof globalThis.indexedDB?.deleteDatabase === 'function') {
            await new Promise((resolve) => {
                let settled = false;
                const finish = () => {
                    if (settled) return;
                    settled = true;
                    resolve();
                };
                try {
                    const req = globalThis.indexedDB.deleteDatabase('wbo_stitch_projects_db');
                    if (req && typeof req === 'object') {
                        req.onsuccess = () => { deletedIdb = true; finish(); };
                        req.onerror = finish;
                        req.onblocked = finish;
                        setTimeout(finish, 400);
                    } else {
                        deletedIdb = true;
                        finish();
                    }
                } catch {
                    finish();
                }
            });
        }
    } catch { /* ignore */ }

    return { removedLocalKeys, deletedIdb };
}

/**
 * Sync live setting values into any container holding `[data-setting]` / `[data-setting-select]`.
 * @param {Element} container
 * @param {Record<string, any>} settings
 */
/**
 * Sync visibility of child native-dropdown controls (mode selector & pill shape)
 * against the master `nativeDropdownEnhanceEnabled` switch (R21-38 W1d-D).
 * @param {Element} container
 * @param {Record<string, any>} settings
 */
export function syncNativeDropdownControlsState(container, settings) {
    if (!container || !settings) return;
    const nativeEnhanceOn = settings.nativeDropdownEnhanceEnabled !== false;
    const filterMode = settings.dropdownGroupFilterMode || 'inline';
    const subControls = container.querySelector('[data-native-dropdown-subcontrols]');
    if (subControls) {
        subControls.hidden = !nativeEnhanceOn;
    }
    const offHint = container.querySelector('[data-native-dropdown-off-hint]');
    if (offHint) {
        offHint.hidden = nativeEnhanceOn;
    }
    const pillShapeRow = container.querySelector('[data-pill-shape-row]');
    if (pillShapeRow) {
        pillShapeRow.hidden = !nativeEnhanceOn || filterMode !== 'inline';
    }
}

/**
 * Coalesce rapid material/palette/theme DOM writes into a single animation frame
 * and defer persistence to a post-paint macrotask (R21-26#2 W1d-D).
 */
export function createAppearanceBatchScheduler({
    scheduleFrame = (cb) => (typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame(cb)
        : globalThis.setTimeout(cb, 0)),
    cancelFrame = (id) => (typeof globalThis.cancelAnimationFrame === 'function'
        ? globalThis.cancelAnimationFrame(id)
        : globalThis.clearTimeout(id)),
    schedulePersist = (cb) => globalThis.setTimeout(cb, 0),
    cancelPersist = (id) => globalThis.clearTimeout(id),
    onFlushVisual = () => {},
    onPersist = () => {},
} = {}) {
    let rafId = null;
    let persistTimer = null;
    let pending = null;
    let disposed = false;

    const flush = () => {
        rafId = null;
        if (disposed || !pending) return;
        const batch = pending;
        pending = null;
        onFlushVisual(batch);
        if (batch.persist) {
            if (persistTimer !== null) cancelPersist(persistTimer);
            persistTimer = schedulePersist(() => {
                persistTimer = null;
                if (!disposed) onPersist();
            });
            persistTimer?.unref?.();
        }
    };

    return {
        schedule(flags = {}) {
            if (disposed) return;
            if (!pending) {
                pending = {
                    syncUiStyle: false,
                    syncTheme: false,
                    syncFont: false,
                    syncModals: false,
                    persist: false,
                    fontValue: undefined,
                };
            }
            if (flags.syncUiStyle) pending.syncUiStyle = true;
            if (flags.syncTheme) pending.syncTheme = true;
            if (flags.syncFont) {
                pending.syncFont = true;
                if (flags.fontValue !== undefined) pending.fontValue = flags.fontValue;
            }
            if (flags.syncModals) pending.syncModals = true;
            if (flags.persist) pending.persist = true;
            if (rafId === null) {
                let fired = false;
                const id = scheduleFrame(() => { fired = true; flush(); });
                if (!fired) {
                    rafId = id;
                    rafId?.unref?.();
                }
            }
        },
        dispose() {
            disposed = true;
            pending = null;
            if (rafId !== null) {
                cancelFrame(rafId);
                rafId = null;
            }
            if (persistTimer !== null) {
                cancelPersist(persistTimer);
                persistTimer = null;
            }
        },
        hasPending() {
            return rafId !== null || persistTimer !== null;
        },
    };
}

function syncSettingControlsInPlace(container, settings) {
    container.querySelectorAll('input[data-setting]').forEach((el) => {
        if (!(el instanceof HTMLInputElement)) return;
        const key = el.getAttribute('data-setting');
        if (!key) return;
        if (key === 'entryGroupsEnabled') el.checked = isEntryGroupingEnabled(settings);
        else if (key === 'nativeDropdownEnhanceEnabled') el.checked = settings.nativeDropdownEnhanceEnabled !== false;
        else if (key === 'showEntryGroupsInMainPanel') el.checked = settings.showEntryGroupsInMainPanel !== false;
        else el.checked = Boolean(settings[key]);
    });
    container.querySelectorAll('[data-setting-seg]').forEach((group) => {
        const key = group.getAttribute('data-setting-seg');
        if (!key || key === 'mainPanelFont') return;
        const val = key === 'managerLayoutMode'
            ? resolveManagerLayoutMode(settings)
            : String(settings[key] ?? '');
        group.querySelectorAll('button[data-setting-seg-val]').forEach((btn) => {
            const active = btn.getAttribute('data-setting-seg-val') === val;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        syncSegmentedTracks(group);
    });
    container.querySelectorAll('select[data-setting-select]').forEach((el) => {
        if (!(el instanceof HTMLSelectElement)) return;
        const key = el.getAttribute('data-setting-select');
        if (!key) return;
        const custom = container.querySelector(`[data-limit-custom="${key}"]`);
        const raw = settings[key];
        if (raw === undefined) { if (custom) custom.hidden = true; return; }
        const presets = [...el.options].map((opt) => opt.value);
        const asText = String(raw);
        if (presets.includes(asText)) {
            el.value = asText;
            if (custom) custom.hidden = true;
        } else {
            // 自定义数字：select 停在 custom，数字框显示真实值
            el.value = 'custom';
            if (custom) { custom.hidden = false; custom.value = asText; }
        }
    });
    syncNativeDropdownControlsState(container, settings);
    if (typeof document !== 'undefined' && document.documentElement) {
        const nextPillShape = settings.dropdownPillShape === 'pill' ? 'pill' : 'square';
        if (document.documentElement.dataset.wboPillShape !== nextPillShape) {
            document.documentElement.dataset.wboPillShape = nextPillShape;
        }
    }
    const mainPanelEntryOption = container.querySelector('[data-entry-main-panel-option]');
    if (mainPanelEntryOption) mainPanelEntryOption.hidden = !isEntryGroupingEnabled(settings);
    const nativeOptions = container.querySelector('[data-entry-native-options]');
    if (nativeOptions) nativeOptions.hidden = !isEntryGroupingEnabled(settings) || !canConfigureNativeGrouping();
    const nativeButton = container.querySelector('input[data-entry-native-button]');
    if (nativeButton) {
        nativeButton.disabled = !isEntryGroupingEnabled(settings) || !canConfigureNativeGrouping();
        nativeButton.checked = isEntryGroupingEnabled(settings) && nativeEntryButtonVisible();
    }
    const headerToolsCfg = settings.managerHeaderTools && typeof settings.managerHeaderTools === 'object'
        ? settings.managerHeaderTools
        : {};
    container.querySelectorAll('[data-header-tool-toggle]').forEach((el) => {
        const key = el.getAttribute('data-header-tool-toggle');
        if (!key) return;
        const enabled = headerToolsCfg[key] !== false;
        if (el instanceof HTMLInputElement) {
            el.checked = enabled;
        } else {
            el.classList.toggle('is-active', enabled);
            el.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        }
    });
}

/**
 * Bind change listeners for `[data-setting]` and `[data-setting-select]` reading live state.
 * @param {Element} container
 */
const QUICK_ACTION_UI_ONLY_KEYS = new Set([
    'showNativeComboBtn',
    'showNativeExcludeBtn',
    'showNativeEntrySearchBtn',
    'showNativeTokenBtn',
    'showNativeCharToggleBtn',
]);

function bindSettingControlListeners(container) {
    container.querySelectorAll('[data-header-tool-toggle]').forEach((el) => {
        if (el instanceof HTMLInputElement) {
            el.addEventListener('change', async () => {
                if (!_callbacks) return;
                const key = el.getAttribute('data-header-tool-toggle');
                if (!key) return;
                const { settings } = _callbacks.getState();
                if (!settings.managerHeaderTools || typeof settings.managerHeaderTools !== 'object') {
                    settings.managerHeaderTools = { ...DEFAULT_MANAGER_HEADER_TOOLS };
                }
                settings.managerHeaderTools[key] = el.checked;
                await _callbacks.onMutation({ save: true });
            });
            return;
        }
        el.addEventListener('click', async () => {
            if (!_callbacks) return;
            const key = el.getAttribute('data-header-tool-toggle');
            if (!key) return;
            const { settings } = _callbacks.getState();
            if (!settings.managerHeaderTools || typeof settings.managerHeaderTools !== 'object') {
                settings.managerHeaderTools = { ...DEFAULT_MANAGER_HEADER_TOOLS };
            }
            const nextVal = !(settings.managerHeaderTools[key] !== false);
            settings.managerHeaderTools[key] = nextVal;
            el.classList.toggle('is-active', nextVal);
            el.setAttribute('aria-pressed', nextVal ? 'true' : 'false');
            await _callbacks.onMutation({ save: true });
        });
    });
    container.querySelectorAll('input[data-setting]').forEach((el) => {
        el.addEventListener('change', async () => {
            if (!(el instanceof HTMLInputElement) || !_callbacks) return;
            const key = el.getAttribute('data-setting');
            if (!key) return;
            const { settings } = _callbacks.getState();
            if (key === 'editorHiddenGroupsFollowGlobal' || key === 'hideCharBooksByDefault') {
                const edit = key === 'editorHiddenGroupsFollowGlobal' ? { type: 'follow', enabled: el.checked }
                    : { type: 'shared-character', scope: 'global', excluded: el.checked };
                if (!writeGroupVisibility(settings, edit).changedScopes.length) return;
                container.dispatchEvent(new CustomEvent('wbo:sync-exclude-chips', { bubbles: true }));
            } else settings[key] = el.checked;
            if (key === 'nativeDropdownEnhanceEnabled') {
                closeAllOpenWorldDropdowns();
                clearPendingSearchTimers();
                syncNativeDropdownControlsState(container, settings);
                if (settings.nativeDropdownEnhanceEnabled !== false) {
                    const subControls = container.querySelector('[data-native-dropdown-subcontrols]');
                    if (subControls) syncSegmentedTracks(subControls);
                }
                await _callbacks.onMutation({ save: true, modeOnly: true });
                return;
            }
            if (key === 'mainPanelGlass') {
                syncAllOpenModalsTheme();
                await _callbacks.onMutation({ save: true, uiOnly: true });
                return;
            }
            if (key === 'showEntryGroupsInMainPanel') {
                if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
                    window.dispatchEvent(new CustomEvent('wbo:main-panel-groups-setting-changed', {
                        detail: { showEntryGroupsInMainPanel: settings.showEntryGroupsInMainPanel !== false },
                    }));
                }
                await _callbacks.onMutation({ save: true, uiOnly: true });
                return;
            }
            if (key === 'entryGroupsEnabled') {
                el.disabled = true;
                try {
                    // 开关由 index.js 负责：开 = 先 import 整条链再 install；关 = 逐个回收。
                    const ok = await _callbacks?.onEntryGroupingToggle?.(el.checked);
                    if (ok === false) throw new Error('条目分组启用失败');
                } catch (error) {
                    settings.entryGroupsEnabled = false;
                    await _callbacks?.onEntryGroupingToggle?.(false);
                    showToast('error', `条目分组启用失败：${error?.message || error}`);
                } finally {
                    el.disabled = false;
                    syncSettingControlsInPlace(container, settings);
                }
                await _callbacks?.onMutation({ save: true, uiOnly: true });
                return;
            }
            if (QUICK_ACTION_UI_ONLY_KEYS.has(key)) {
                await _callbacks.onMutation({ save: true, uiOnly: true, quickActionsOnly: true });
                return;
            }

            if (key === 'syncEntryOrderOnDrag' || key === 'rememberDropdownScroll') {
                await _callbacks.onMutation({ save: true, uiOnly: true });
                return;
            }
            await _callbacks.onMutation({ save: true });
        });
    });

    container.querySelectorAll('[data-setting-seg]').forEach((group) => {
        const key = group.getAttribute('data-setting-seg');
        if (!key || key === 'mainPanelFont') return;
        group.querySelectorAll('button[data-setting-seg-val]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                if (!_callbacks) return;
                const val = btn.getAttribute('data-setting-seg-val') ?? '';
                const { settings } = _callbacks.getState();
                if (key === 'managerLayoutMode') {
                    const layoutChanged = settings.managerLayoutMode !== val;
                    const changed = setManagerLayoutMode(settings, val);
                    const managerModal = typeof document !== 'undefined'
                        ? document.querySelector('.wbo-manager-modal')
                        : null;
                    if (managerModal && layoutChanged) {
                        syncManagerLayoutMode(managerModal, settings);
                    }
                    group.querySelectorAll('button[data-setting-seg-val]').forEach((item) => {
                        const active = item === btn;
                        item.classList.toggle('is-active', active);
                        item.setAttribute('aria-pressed', active ? 'true' : 'false');
                    });
                    syncSegmentedTracks(group);
                    if (!changed) return;
                    group.dispatchEvent(new Event('change', { bubbles: true }));
                    await _callbacks.onMutation({ save: true, uiOnly: true });
                    return;
                }
                if (String(settings[key] ?? '') === val) return;
                const modeOnly = key === 'dropdownGroupFilterMode';
                if (modeOnly) {
                    closeAllOpenWorldDropdowns();
                    clearPendingSearchTimers();
                }
                settings[key] = val;
                if (key === 'nativeCharTogglePosition') {
                    settings.showNativeCharToggleBtn = val !== 'hidden';
                }
                if (key === 'dropdownGroupFilterMode') {
                    syncNativeDropdownControlsState(container, settings);
                    const pillRow = container.querySelector('[data-pill-shape-row]');
                    if (pillRow && !pillRow.hidden) syncSegmentedTracks(pillRow);
                }
                if (key === 'dropdownPillShape' && typeof document !== 'undefined' && document.documentElement) {
                    const nextPillShape = val === 'pill' ? 'pill' : 'square';
                    if (document.documentElement.dataset.wboPillShape !== nextPillShape) {
                        document.documentElement.dataset.wboPillShape = nextPillShape;
                    }
                }
                group.querySelectorAll('button[data-setting-seg-val]').forEach((item) => {
                    const active = item === btn;
                    item.classList.toggle('is-active', active);
                    item.setAttribute('aria-pressed', active ? 'true' : 'false');
                });
                syncSegmentedTracks(group);
                group.dispatchEvent(new Event('change', { bubbles: true }));
                await _callbacks.onMutation({ save: true, modeOnly });
            });
        });
    });
    container.querySelectorAll('select[data-setting-select]').forEach((el) => {
        el.addEventListener('change', async () => {
            if (!(el instanceof HTMLSelectElement) || !_callbacks) return;
            const key = el.getAttribute('data-setting-select');
            if (!key) return;
            const custom = container.querySelector(`[data-limit-custom="${key}"]`);
            // 「自定义…」本身不是合法值：只负责把数字框露出来，不写进设置。
            if (el.value === 'custom') {
                if (custom instanceof HTMLInputElement) {
                    custom.hidden = false;
                    // 手机上不许抢焦点（键盘会顶起整张面板）；桌面才自动聚焦，方便直接输数字。
                    if (isDesktopAutoFocusAllowed()) {
                        custom.focus({ preventScroll: true });
                        custom.select?.();
                    }
                }
                return;
            }
            if (custom instanceof HTMLInputElement) custom.hidden = true;
            const { settings } = _callbacks.getState();
            settings[key] = el.value;
            await _callbacks.onMutation({ save: true });
        });
    });
    // 自定义数字框：1–50，输入即保存
    container.querySelectorAll('input[data-limit-custom]').forEach((el) => {
        if (!(el instanceof HTMLInputElement)) return;
        const commit = async () => {
            const key = el.getAttribute('data-limit-custom');
            if (!key || !_callbacks) return;
            const num = Math.round(Number(el.value));
            if (!Number.isFinite(num) || num < 1) return;
            const clamped = Math.min(50, num);
            el.value = String(clamped);
            const { settings } = _callbacks.getState();
            settings[key] = clamped;
            await _callbacks.onMutation({ save: true });
        };
        el.addEventListener('change', () => { void commit(); });
        el.addEventListener('blur', () => { void commit(); });
    });
}

/**
 * Open the Display & Behavior Settings sub-modal directly inside Group Manager.
 */
function openSettingsModal() {
    if (!_callbacks) return;
    const { settings, classification } = _callbacks.getState();

    const sectionOptions = [
        { id: SPECIAL_GROUPS.CHARACTER, name: '角色书', color: '#9b72cf' },
        ...(settings.groups || []).map((g) => ({ id: g.id, name: g.name, color: g.color || '#5b8def' })),
        { id: SPECIAL_GROUPS.UNGROUPED, name: '未分组', color: '#8c99a6' },
    ];
    const renderExcludeChipsHtml = (targetKey, hiddenIds) => {
        const set = new Set(Array.isArray(hiddenIds) ? hiddenIds : []);
        return sectionOptions.map((sec) => `
                <button type="button" ${excludeChipAttrs(sec, set.has(sec.id))}
                    data-exclude-target="${esc(targetKey)}"
                    data-exclude-gid="${esc(sec.id)}">
                    ${excludeChipInnerHtml(sec, set.has(sec.id))}
                </button>
            `).join('');
    };

    const initialCustomAccent = normalizeLiquidCustomAccent(settings.liquidCustomAccent);
    const isInitialLiquid = settings.uiStyle === 'liquid';
    const initialLiquidPreset = resolveLiquidPreset(settings.liquidPreset);
    const initialLiquidOpacity = normalizeLiquidOpacity(settings.liquidOpacity);
    const initialLiquidBlur = normalizeLiquidBlur(settings.liquidBlur);
    const initialCornerStyle = normalizePanelCornerStyle(settings.panelCornerStyle);
    const iosBlurEnv = isIosBlurDisabledEnv();
    const calcSliderPct = (val, min, max) => `${Math.max(0, Math.min(100, ((Number(val) - min) / (max - min)) * 100)).toFixed(1)}%`;

    const getActivePaletteLabel = (cur) => {
        if (cur?.uiStyle === 'liquid') {
            const lpId = resolveLiquidPalette(cur.liquidPalette);
            const found = LIQUID_PALETTES.find((p) => p.id === lpId);
            return lpId === 'custom'
                ? `自定义 · ${normalizeLiquidCustomAccent(cur.liquidCustomAccent)}`
                : (found?.label || '冰川雾蓝');
        }
        const tpId = cur?.themePalette || 'classic';
        return classicPalettes.find((p) => p.id === tpId)?.label || '素雅纸墨';
    };

    const classicPalettes = [
        ...THEME_PALETTES.filter((p) => p.id !== 'host'),
        ...EXTRA_CLASSIC_PALETTES,
        ...THEME_PALETTES.filter((p) => p.id === 'host'),
    ];

    const classicPaletteButtonsHtml = classicPalettes.map((p) => `
        <button type="button"
            class="wbo-palette-chip${(settings.themePalette || 'classic') === p.id ? ' is-active' : ''}"
            data-theme-palette="${esc(p.id)}"${isInitialLiquid ? ' hidden' : ''}>
            <span class="wbo-palette-swatch" style="background:linear-gradient(135deg, ${p.lightBg} 48%, ${p.accent} 52%)"></span>
            <span>${esc(p.label)}</span>
        </button>
    `).join('');

    const liquidPaletteButtonsHtml = LIQUID_PALETTES.map((p) => {
        const isActive = resolveLiquidPalette(settings.liquidPalette) === p.id;
        const isCustom = p.id === 'custom';
        const isHost = p.id === 'host';
        const orbClass = `wbo-liquid-orb-btn${isActive ? ' is-active' : ''}${isCustom ? ' is-custom-orb' : ''}${isHost ? ' is-host-orb' : ''}`;
        const orbStyle = isCustom
            ? ''
            : `background:radial-gradient(circle at 32% 28%, ${p.lightBg} 0%, ${p.accent} 68%, ${p.darkBg || p.accent} 100%)`;
        const customIconHtml = isCustom
            ? '<svg class="wbo-liquid-orb-custom-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>'
            : isHost
                ? '<svg class="wbo-liquid-orb-host-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>'
                : '';
        if (isCustom) {
            return `
                <label class="${orbClass}" title="自定义色" data-liquid-palette="custom"${isInitialLiquid ? '' : ' hidden'}>
                    <span class="wbo-liquid-orb-swatch" data-liquid-custom-swatch aria-hidden="true">${customIconHtml}</span>
                    <input type="color" class="wbo-group-color-native" spellcheck="false" data-liquid-custom-color value="${esc(initialCustomAccent)}" aria-label="选择自定义强调色">
                    <span class="wbo-sr-only">自定义色</span>
                </label>
            `;
        }
        const labelHtml = `<span class="wbo-sr-only">${esc(p.label)}</span>`;
        return `
        <button type="button"
            class="${orbClass}"
            data-liquid-palette="${esc(p.id)}"
            title="${esc(p.label)}"
            aria-label="${esc(p.label)}"
            aria-pressed="${isActive ? 'true' : 'false'}"${isInitialLiquid ? '' : ' hidden'}>
            <span class="wbo-liquid-orb-swatch"${orbStyle ? ` style="${orbStyle}"` : ''}>${customIconHtml}</span>
            ${labelHtml}
        </button>
    `;
    }).join('');

    const modeButtonsHtml = [
        { id: 'light', label: '浅色' },
        { id: 'dark', label: '深色' },
        { id: 'auto', label: '跟随酒馆' },
    ].map((m) => `
        <button type="button"
            class="wbo-mode-chip${(settings.themeMode || 'auto') === m.id ? ' is-active' : ''}"
            data-theme-mode="${esc(m.id)}">${esc(m.label)}</button>
    `).join('');

    const materialCardsHtml = ['liquid', 'solid', 'frosted', 'minimal']
        .map((id) => LIQUID_MATERIAL_PRESETS.find((preset) => preset.id === id))
        .map((preset) => {
        const isSolid = preset.id === 'solid';
        const active = isSolid ? !isInitialLiquid : (isInitialLiquid && initialLiquidPreset === preset.id);
        const uiStyleAttr = isSolid ? ' data-ui-style="classic"' : (preset.id === 'liquid' ? ' data-ui-style="liquid"' : '');
        return `
            <button type="button"
                class="wbo-material-card is-preset-${esc(preset.id)}${active ? ' is-active' : ''}"
                data-liquid-preset="${esc(preset.id)}"${uiStyleAttr}
                aria-pressed="${active ? 'true' : 'false'}">
                <span class="wbo-material-preview" aria-hidden="true"></span>
                <span class="wbo-material-title">${esc(preset.label)}${(preset.id === 'liquid' || isSolid) ? '<span class="wbo-material-badge">推荐</span>' : ''}</span>
                <span class="wbo-material-sub">${esc(preset.desc)}</span>
            </button>
        `;
    }).join('');

    const cornerButtonsHtml = [
        { id: 'round', label: '圆润' },
        { id: 'sharp', label: '利落' },
    ].map((c) => `
        <button type="button"
            class="wbo-mode-chip${initialCornerStyle === c.id ? ' is-active' : ''}"
            data-corner-style="${esc(c.id)}">${esc(c.label)}</button>
    `).join('');

    const initialMainPanelFont = ['follow', 'system', 'sans', 'serif'].includes(settings.mainPanelFont)
        ? settings.mainPanelFont
        : 'system';
    const fontButtonsHtml = [
        { id: 'follow', label: '跟随' },
        { id: 'system', label: '系统' },
        { id: 'sans', label: '无衬线' },
        { id: 'serif', label: '衬线' },
    ].map((f) => `
        <button type="button"
            class="wbo-mode-chip${initialMainPanelFont === f.id ? ' is-active' : ''}"
            data-main-panel-font="${esc(f.id)}"
            aria-pressed="${initialMainPanelFont === f.id ? 'true' : 'false'}">${esc(f.label)}</button>
    `).join('');

    const LEGACY_TAB_MAP = { worldbook: 'dropdown', imports: 'data' };
    const normalizedLastTab = LEGACY_TAB_MAP[settings.settingsLastTab] || settings.settingsLastTab;
    const SETTINGS_TAB_IDS = ['appearance', 'dropdown', 'groups', 'organize', 'data', 'advanced'];
    const initialSettingsTab = SETTINGS_TAB_IDS.includes(normalizedLastTab)
        ? normalizedLastTab
        : 'appearance';
    const quickModeButtonsHtml = [
        { id: 'merged', label: '四合一按钮' },
        { id: 'split', label: '分开显示' },
        { id: 'off', label: '隐藏顶栏按钮' },
    ].map((m) => `
        <button type="button"
            class="wbo-mode-chip${(settings.nativeQuickActionsMode || 'split') === m.id ? ' is-active' : ''}"
            data-quick-actions-mode="${esc(m.id)}">${esc(m.label)}</button>
    `).join('');

    const paneBuilders = {
        appearance: () => `
                <div class="wbo-card wbo-appearance-card">
                    <div class="wbo-ai-section-head"><span>明暗外观</span></div>
                    <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="明暗外观">${modeButtonsHtml}</div>
                </div>

                <div class="wbo-card wbo-appearance-card">
                    <div class="wbo-ai-section-head"><span>质感预设</span></div>
                    <div class="wbo-material-grid" role="group" aria-label="质感预设">${materialCardsHtml}</div>
                    <div class="wbo-subtle-tip">磨砂与玻璃模糊会增加设备显存与耗电；如遇卡顿或闪退，可切换「清晰实底」。</div>
                </div>

                <div class="wbo-card wbo-appearance-card">
                    <div class="wbo-ai-section-head">
                        <span>氛围色调</span>
                        <span class="wbo-palette-badge" data-wbo-palette-badge>${esc(getActivePaletteLabel(_callbacks?.getState?.()?.settings || settings))}</span>
                    </div>
                    <div class="wbo-palette-grid${((_callbacks?.getState?.()?.settings || settings).uiStyle === 'liquid') ? ' is-liquid-orbs' : ''}" data-wbo-palette-grid>${classicPaletteButtonsHtml}${liquidPaletteButtonsHtml}</div>
                </div>

                <div class="wbo-card wbo-appearance-card">
                    <div class="wbo-ai-section-head">
                        <span>细节微调</span>
                        <button type="button" class="wbo-btn wbo-btn-sm wbo-appearance-reset-btn" data-wbo-appearance-reset>恢复默认</button>
                    </div>
                    <div class="wbo-liquid-tuning-rows" data-liquid-tuning-rows${isInitialLiquid ? '' : ' hidden'}>
                        <label class="wbo-slider-row">
                            <span class="wbo-slider-head">
                                <span>通透度</span>
                                <span class="wbo-slider-val" data-liquid-opacity-val>${initialLiquidOpacity}%</span>
                            </span>
                            <span class="wbo-slider-control" data-wbo-slider-control style="--wbo-slider-pct:${Math.round(((initialLiquidOpacity - 15) / 75) * 100)}%">
                                <span class="wbo-slider-track" aria-hidden="true">
                                    <span class="wbo-slider-fill" data-wbo-slider-fill></span>
                                    <span class="wbo-slider-thumb" data-wbo-slider-thumb></span>
                                </span>
                                <input type="range" class="wbo-range-slider" min="15" max="90" step="1" value="${initialLiquidOpacity}" style="--wbo-slider-pct:${Math.round(((initialLiquidOpacity - 15) / 75) * 100)}%" data-liquid-opacity-slider aria-label="通透度">
                            </span>
                        </label>
                        <label class="wbo-slider-row${iosBlurEnv ? ' is-disabled' : ''}" data-liquid-blur-row${iosBlurEnv ? ' hidden' : ''}>
                            <span class="wbo-slider-head">
                                <span>模糊度</span>
                                <span class="wbo-slider-val" data-liquid-blur-val>${initialLiquidBlur}px</span>
                            </span>
                            <span class="wbo-slider-control${iosBlurEnv ? ' is-disabled' : ''}" data-wbo-slider-control style="--wbo-slider-pct:${Math.round((initialLiquidBlur / 32) * 100)}%">
                                <span class="wbo-slider-track" aria-hidden="true">
                                    <span class="wbo-slider-fill" data-wbo-slider-fill></span>
                                    <span class="wbo-slider-thumb" data-wbo-slider-thumb></span>
                                </span>
                                <input type="range" class="wbo-range-slider" min="0" max="32" step="1" value="${initialLiquidBlur}" style="--wbo-slider-pct:${Math.round((initialLiquidBlur / 32) * 100)}%" data-liquid-blur-slider aria-label="模糊度"${iosBlurEnv ? ' disabled' : ''}>
                            </span>
                        </label>
                    </div>
                    <div class="wbo-setting-stack-row">
                        <span class="wbo-setting-subhead">主面板布局</span>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="主面板布局" data-setting-seg="managerLayoutMode">
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="flat" aria-pressed="false" title="去多层嵌套单列透明流，保留分组吸顶与预览能力">扁平浏览</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="classic" aria-pressed="false" title="保留经典分组卡片嵌套样式">经典嵌套</button>
                        </div>
                    </div>
                    <div class="wbo-setting-stack-row">
                        <span class="wbo-setting-subhead">圆角风格</span>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="圆角风格">${cornerButtonsHtml}</div>
                    </div>
                    <div class="wbo-setting-stack-row">
                        <span class="wbo-setting-subhead">字体来源</span>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="字体来源" data-setting-seg="mainPanelFont">${fontButtonsHtml}</div>
                    </div>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="outsideDropdownFollowHostTheme">
                        <span>插件面板外的下拉筛选框跟随酒馆主题</span>
                    </label>
                </div>
        `,
        dropdown: (cur) => {
            const globalHiddenCount = sectionOptions.filter((s) => getEffectiveHiddenGroupIds(cur, 'global').includes(s.id)).length;
            const editorHiddenCount = sectionOptions.filter((s) => getEffectiveHiddenGroupIds(cur, 'editor').includes(s.id)).length;
            return `
                <div class="wbo-card" data-settings-section="dropdown-display">
                    <div class="wbo-ai-section-head"><span>下拉显示与行数</span></div>
                    <label class="wbo-check-line wbo-switch-line" data-native-dropdown-master-row>
                        <input type="checkbox" class="wbo-switch-input" data-setting="nativeDropdownEnhanceEnabled">
                        <span>原生下拉框增强</span>
                    </label>
                    <div class="wbo-subtle-tip" data-native-dropdown-off-hint hidden>已关闭酒馆原生世界书下拉增强，完整保留宿主与第三方布局及下拉；不影响 WBO 主面板与条目分组内选书器。</div>
                    <div data-native-dropdown-subcontrols>
                        <div class="wbo-setting-stack-row">
                            <span>分组筛选方式</span>
                            <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="分组筛选方式" data-setting-seg="dropdownGroupFilterMode">
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="inline" aria-pressed="false" title="在打开的下拉框内顶部显示分组胶囊栏">框内胶囊</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="external" aria-pressed="false" title="在下拉框外侧先选定分组，大幅降低超大书库打开耗时">前置分组</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="drilldown" aria-pressed="false" title="先选分组目录再进入组内世界书，兼顾清爽与超大书库流畅">目录钻取</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="native" aria-pressed="false" title="保留酒馆原生与第三方下拉，不注入 WBO 分组与胶囊">原生下拉</button>
                            </div>
                        </div>
                        <div class="wbo-setting-stack-row" data-pill-shape-row>
                            <span>胶囊外观</span>
                            <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="胶囊外观" data-setting-seg="dropdownPillShape">
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="square" aria-pressed="false" title="默认方角胶囊（6px 圆角）">方角</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="pill" aria-pressed="false" title="全圆角胶囊（999px 圆角）">圆角胶囊</button>
                            </div>
                        </div>
                    </div>
                    <div class="wbo-setting-stack-row">
                        <span>手机端下拉宽度</span>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="手机端下拉宽度" data-setting-seg="mobileDropdownWidthMode">
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="full" aria-pressed="false" title="铺满视口宽度">铺满</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="right" aria-pressed="false" title="靠右展开，留出左侧空白">靠右</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="center" aria-pressed="false" title="居中窄幅展开">居中</button>
                        </div>
                    </div>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="showNativeOptgroups">
                        <span>编辑器下拉框按分组显示</span>
                    </label>
                    <div class="wbo-setting-inline-row">
                        <span>下拉「全部」显示行数</span>
                        <select class="wbo-select" data-setting-select="allGroupsExpandLimit">
                            <option value="auto">自动（手机 7 行 / 平板与电脑 8 行）</option>
                            <option value="2">2 行</option>
                            <option value="3">3 行</option>
                            <option value="4">4 行</option>
                            <option value="5">5 行</option>
                            <option value="7">7 行</option>
                            <option value="8">8 行</option>
                            <option value="0">全部展开</option>
                            <option value="custom">自定义…</option>
                        </select>
                        <input type="number" class="wbo-input wbo-num-input-sm" data-limit-custom="allGroupsExpandLimit"
                            min="1" max="50" step="1" inputmode="numeric" hidden
                            title="自定义展开分组数（1–50）">
                    </div>
                    <div class="wbo-settings-section-divider" data-settings-section-divider></div>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="pinCurrentChatCharBookInEditor">
                        <span>聊天中在编辑下拉框置顶当前角色的世界书</span>
                    </label>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="rememberDropdownScroll">
                        <span>记忆下拉框上次滚动位置</span>
                    </label>
                </div>
                <div class="wbo-card wbo-rescue-card" data-settings-section="dropdown-rescue">
                    <div class="wbo-ai-section-head"><span>痛点解决</span></div>
                    <div class="wbo-rescue-grid">
                        <div class="wbo-rescue-item" data-rescue-action="drilldown">
                            <span class="wbo-rescue-head">
                                <span class="wbo-rescue-title">分组筛选方式</span>
                                <span class="wbo-rescue-state">推荐：${DRILLDOWN_FILTER_MODE_LABEL}</span>
                            </span>
                            <span class="wbo-rescue-desc">书库太大、下拉展开卡顿</span>
                            <div class="wbo-rescue-seg" role="group" aria-label="分组筛选方式" data-rescue-seg="dropdownGroupFilterMode">
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="inline" aria-pressed="false" title="在打开的下拉框内顶部显示分组胶囊栏">框内胶囊</button>
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="external" aria-pressed="false" title="在下拉框外侧先选定分组">前置分组</button>
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="drilldown" aria-pressed="false" title="先选分组目录再进入组内世界书">目录钻取</button>
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="native" aria-pressed="false" title="保留酒馆原生与第三方下拉">原生下拉</button>
                            </div>
                        </div>
                        <div class="wbo-rescue-item" data-rescue-action="mobile-width-full">
                            <span class="wbo-rescue-head">
                                <span class="wbo-rescue-title">手机端下拉宽度</span>
                                <span class="wbo-rescue-state">推荐：铺满</span>
                            </span>
                            <span class="wbo-rescue-desc">手机下拉太窄、书名被裁切</span>
                            <div class="wbo-rescue-seg" role="group" aria-label="手机端下拉宽度" data-rescue-seg="mobileDropdownWidthMode">
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="full" aria-pressed="false">铺满</button>
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="right" aria-pressed="false">靠右</button>
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="center" aria-pressed="false">居中</button>
                            </div>
                        </div>
                        <div class="wbo-rescue-item" data-rescue-action="hide-char-books">
                            <label class="wbo-rescue-head wbo-rescue-switch-head">
                                <span class="wbo-rescue-title">默认隐藏角色卡世界书</span>
                                <input type="checkbox" class="wbo-switch-input" data-rescue-toggle="hide-char-books">
                            </label>
                            <span class="wbo-rescue-desc">角色书太多、淹没全局书</span>
                        </div>
                        <div class="wbo-rescue-item" data-rescue-action="char-toggle-topbar">
                            <span class="wbo-rescue-head">
                                <span class="wbo-rescue-title">角色书显隐按钮位置</span>
                                <span class="wbo-rescue-state">推荐：顶栏</span>
                            </span>
                            <span class="wbo-rescue-desc">编辑栏按钮拥挤</span>
                            <div class="wbo-rescue-seg" role="group" aria-label="角色书显隐按钮位置" data-rescue-seg="nativeCharTogglePosition">
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="topbar" aria-pressed="false">顶栏</button>
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="editor" aria-pressed="false">编辑栏</button>
                                <button type="button" class="wbo-rescue-seg-btn" data-rescue-val="hidden" aria-pressed="false">隐藏</button>
                            </div>
                        </div>
                        <div class="wbo-rescue-item" data-rescue-action="remember-scroll">
                            <label class="wbo-rescue-head wbo-rescue-switch-head">
                                <span class="wbo-rescue-title">记忆下拉框滚动位置</span>
                                <input type="checkbox" class="wbo-switch-input" data-rescue-toggle="remember-scroll">
                            </label>
                            <span class="wbo-rescue-desc">每次重开下拉都跳回顶部</span>
                        </div>
                        <div class="wbo-rescue-item" data-rescue-action="foreign-bar">
                            <label class="wbo-rescue-head wbo-rescue-switch-head">
                                <span class="wbo-rescue-title">美化框下拉同款分组</span>
                                <input type="checkbox" class="wbo-switch-input" data-rescue-toggle="foreign-bar">
                            </label>
                            <span class="wbo-rescue-desc">美化主题或第三方下拉不显示分组</span>
                        </div>
                    </div>
                </div>
                <details class="wbo-card wbo-settings-collapse" data-settings-section="exclusions">
                    <summary class="wbo-settings-collapse-summary">
                        <span>下拉框默认排除分组</span>
                        <span class="wbo-settings-collapse-meta" data-exclusions-summary-meta>已排除 ${globalHiddenCount} 个分组</span>
                    </summary>
                    <div class="wbo-settings-collapse-body">
                        <div class="wbo-subtle-tip">打勾的分组会显示，划掉的分组已排除，点击切换。已全局激活或正在编辑的世界书不会被隐藏。</div>
                        <div class="wbo-exclude-block" data-exclude-area="global">
                            <div class="wbo-exclude-head">
                                <span class="wbo-exclude-title-wrap">
                                    <span>全局激活框</span>
                                    <span class="wbo-exclude-count" data-exclude-count="globalHiddenGroupIds">${excludeCountText(globalHiddenCount, sectionOptions.length)}</span>
                                </span>
                                <span class="wbo-ai-quick-picks">
                                    <button type="button" class="wbo-link-btn" data-exclude-preset="clear" data-exclude-scope="globalHiddenGroupIds">全部显示</button>
                                    <button type="button" class="wbo-link-btn" data-exclude-preset="invert" data-exclude-scope="globalHiddenGroupIds">反选</button>
                                    <button type="button" class="wbo-link-btn" data-exclude-preset="char-only" data-exclude-scope="globalHiddenGroupIds">仅排除角色书</button>
                                    <button type="button" class="wbo-link-btn" data-exclude-preset="select-all" data-exclude-scope="globalHiddenGroupIds">全部排除</button>
                                </span>
                            </div>
                            <div class="wbo-local-cats wbo-exclude-chips" data-exclude-list="globalHiddenGroupIds">
                                ${renderExcludeChipsHtml('globalHiddenGroupIds', cur.globalHiddenGroupIds)}
                            </div>
                        </div>
                        <div class="wbo-local-divider wbo-settings-section-divider" data-settings-section-divider></div>
                        <div class="wbo-exclude-block" data-exclude-area="editor">
                            <label class="wbo-check-line wbo-switch-line wbo-exclude-follow-setting"><input type="checkbox" class="wbo-switch-input" data-setting="editorHiddenGroupsFollowGlobal"><span>与全局激活框保持一致</span></label>
                            <div class="wbo-subtle-tip" data-exclude-follow-status hidden>当前跟随全局设置；编辑下拉框使用全局排除名单。</div>
                            <div class="wbo-exclude-head">
                                <span class="wbo-exclude-title-wrap">
                                    <span>编辑下拉框</span>
                                    <span class="wbo-exclude-count" data-exclude-count="editorHiddenGroupIds">${excludeCountText(editorHiddenCount, sectionOptions.length)}</span>
                                </span>
                                <span class="wbo-ai-quick-picks">
                                    <button type="button" class="wbo-link-btn" data-exclude-preset="clear" data-exclude-scope="editorHiddenGroupIds">全部显示</button>
                                    <button type="button" class="wbo-link-btn" data-exclude-preset="invert" data-exclude-scope="editorHiddenGroupIds">反选</button>
                                    <button type="button" class="wbo-link-btn" data-exclude-preset="char-only" data-exclude-scope="editorHiddenGroupIds">仅排除角色书</button>
                                    <button type="button" class="wbo-link-btn" data-exclude-preset="select-all" data-exclude-scope="editorHiddenGroupIds">全部排除</button>
                                </span>
                            </div>
                            <div class="wbo-local-cats wbo-exclude-chips" data-exclude-list="editorHiddenGroupIds">
                                ${renderExcludeChipsHtml('editorHiddenGroupIds', getEffectiveHiddenGroupIds(cur, 'editor'))}
                            </div>
                        </div>
                    </div>
                </details>
            `;
        },
        groups: (cur) => `
                <div class="wbo-card wbo-entry-settings-card">
                    <div class="wbo-ai-section-head"><span>${wboIcon('layers', 13)} 条目分组（测试）</span></div>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="entryGroupsEnabled">
                        <strong>启用条目分组</strong>
                    </label>
                    <div class="wbo-subtle-tip">关闭后隐藏所有入口，保留分组记录。</div>
                    <label class="wbo-check-line wbo-switch-line" data-entry-main-panel-option hidden>
                        <input type="checkbox" class="wbo-switch-input" data-setting="showEntryGroupsInMainPanel">
                        <span>在主面板展示条目分组标题栏</span>
                    </label>
                    <div data-entry-native-options hidden>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-entry-native-button>
                            <span>在原生编辑器显示条目分组入口</span>
                        </label>
                    </div>
                </div>
                <div class="wbo-card">
                    <div class="wbo-ai-section-head"><span>世界书原生面板快捷按钮</span></div>
                    <div class="wbo-setting-stack-row">
                        <span>顶栏右侧入口样式</span>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full">${quickModeButtonsHtml}</div>
                    </div>
                    <div class="wbo-subtle-tip">四合一包含组合、排除分组、搜条目和 Token 占用。</div>
                    <div class="wbo-split-quick-checks" id="wbo-split-quick-checks"${(cur.nativeQuickActionsMode || 'split') === 'split' ? '' : ' hidden'}>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="showNativeComboBtn">
                            <span>显示顶栏右侧「组合」快捷按钮</span>
                        </label>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="showNativeExcludeBtn">
                            <span>显示顶栏右侧「排除」快捷按钮</span>
                        </label>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="showNativeEntrySearchBtn">
                            <span>显示顶栏右侧「搜条目」快捷按钮</span>
                        </label>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="showNativeTokenBtn">
                            <span>显示顶栏右侧「占用」快捷按钮</span>
                        </label>
                    </div>
                    <div class="wbo-local-divider"></div>
                    <div class="wbo-setting-stack-row">
                        <span>「角色书显隐」按钮位置</span>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="角色书显隐按钮位置" data-setting-seg="nativeCharTogglePosition">
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="topbar" aria-pressed="false" title="放到顶栏「快捷」左侧">顶栏</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="editor" aria-pressed="false" title="保留在编辑下拉框旁">编辑栏</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="hidden" aria-pressed="false" title="不显示此快捷按钮">隐藏</button>
                        </div>
                    </div>
                </div>
                <div class="wbo-card" data-settings-section="group-performance">
                    <div class="wbo-ai-section-head"><span>大书库分组展开策略</span></div>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="autoCollapseLargeGroups">
                        <span>大书库自动折叠分组（超过 200 本或大分组默认折叠以保持流畅）</span>
                    </label>
                </div>
                <div class="wbo-card" data-settings-section="role-automation">
                    <div class="wbo-ai-section-head"><span>角色识别与自动扫描</span></div>
                    <div class="wbo-settings-subsection">
                    <div class="wbo-settings-subsection-title">角色识别</div>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="hideCharBooksByDefault">
                        <span>默认隐藏角色卡绑定的世界书</span>
                    </label>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="includeExtraCharBooks">
                        <span>将角色附加世界书归入角色书</span>
                    </label>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="includeEmbeddedNameMatch">
                        <span>识别角色卡内嵌同名世界书</span>
                    </label>
                    </div>
                    <div class="wbo-settings-subsection">
                    <div class="wbo-settings-subsection-title">角色卡自动处理</div>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="autoScanNewCharacters">
                        <span>导入新角色卡时自动扫描绑定的世界书</span>
                    </label>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="autoImportMissingCharBook">
                        <span>打开角色卡时自动导入缺失的卡内世界书</span>
                    </label>
                    </div>
                </div>
        `,
        organize: (cur) => `
                <div class="wbo-card">
                    <div class="wbo-ai-section-head"><span>世界书行操作</span></div>
                    <div class="wbo-settings-subsection">
                        <div class="wbo-settings-subsection-title">开启开关在「…」菜单中显示；点亮「外露」直接显示在世界书行右侧，不收进「…」（最多 ${MAX_MANAGER_BOOK_SHORTCUTS} 项）。</div>
                        <div class="wbo-more-action-list">
                            <div class="wbo-more-action-head" aria-hidden="true">
                                <span>操作项</span>
                                <span>「…」菜单</span>
                                <span>行内直出</span>
                            </div>
                            ${BOOK_MORE_ACTIONS.map((act) => {
                                const hiddenArr = Array.isArray(cur.hiddenBookMoreActions) ? cur.hiddenBookMoreActions : [];
                                const isHidden = hiddenArr.includes(act.id);
                                const pinnedArr = Array.isArray(cur.managerBookShortcuts) && cur.managerBookShortcuts.length
                                    ? cur.managerBookShortcuts
                                    : (cur.managerBookShortcut ? [cur.managerBookShortcut] : []);
                                const isPinned = pinnedArr.includes(act.id);
                                const inputId = `wbo-more-vis-${esc(act.id)}`;
                                return `<div class="wbo-more-action-row${isHidden ? ' is-hidden-action' : ''}" data-more-action-row="${esc(act.id)}">
                                    <label class="wbo-more-action-label" for="${inputId}">${esc(act.label)}</label>
                                    <span class="wbo-more-action-switch-cell">
                                        <input id="${inputId}" type="checkbox" class="wbo-switch-input" data-book-more-visible="${esc(act.id)}"${isHidden ? '' : ' checked'} aria-label="${esc(act.label)} 在「…」菜单中显示">
                                    </span>
                                    ${act.pinnable
                                        ? `<button type="button" class="wbo-more-pin-btn${isPinned ? ' is-pinned' : ''}" data-book-row-pin="${esc(act.id)}" aria-pressed="${isPinned ? 'true' : 'false'}" title="直接显示在世界书行右侧">${wboIcon('pin', 12)}<span>${isPinned ? '已外露' : '外露'}</span></button>`
                                        : '<span class="wbo-more-pin-placeholder" aria-hidden="true">—</span>'}
                                </div>`;
                            }).join('')}
                        </div>
                    </div>
                    <div class="wbo-settings-subsection">
                        <div class="wbo-settings-subsection-title">固定在顶栏（关闭后会收进「<span class="wbo-inline-icon-ref">工具</span>」菜单，不会消失）</div>
                        <div class="wbo-header-tool-toggles wbo-toggle-pill-group" role="group" aria-label="固定在顶栏的工具按钮">
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="organize" aria-pressed="true">整理</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="combo" aria-pressed="true">组合</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="scan" aria-pressed="true">扫描</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="dedup" aria-pressed="true">去重</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="stitch" aria-pressed="true">缝合</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="import" aria-pressed="true">导入</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="export" aria-pressed="true">导出</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="export-all" aria-pressed="true">导出全部</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="token" aria-pressed="true">占用</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="entry-groups" aria-pressed="false">条目分组</button>
                            <button type="button" class="wbo-toggle-pill" data-header-tool-toggle="favorite-library" aria-pressed="false">条目收藏库</button>
                        </div>
                    </div>
                </div>
                <div class="wbo-card">
                    <div class="wbo-ai-section-head"><span>标题显示</span></div>
                    <div class="wbo-setting-stack-row">
                        <span>角色书标题</span>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="角色书标题" data-setting-seg="charBookTitleMode">
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="char_with_sub" aria-pressed="false" title="角色名 + 小字原标题">角色+原名</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="char_only" aria-pressed="false" title="仅角色名">仅角色名</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="original" aria-pressed="false" title="原标题">原标题</button>
                        </div>
                    </div>
                    <div class="wbo-setting-stack-row">
                        <span>显示名展示方式</span>
                        <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="显示名展示方式" data-setting-seg="aliasTitleMode">
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="alias_with_sub" aria-pressed="false" title="显示名 + 小字原名">显示名+原名</button>
                            <button type="button" class="wbo-mode-chip" data-setting-seg-val="alias_only" aria-pressed="false" title="仅显示名">仅显示名</button>
                        </div>
                    </div>
                    <div class="wbo-setting-inline-row">
                        <span id="wbo-alias-count-label">当前已自定义 ${Object.keys(cur.aliases || {}).length} 个显示名</span>
                        <button type="button" class="wbo-btn" id="wbo-reset-all-aliases-btn"${Object.keys(cur.aliases || {}).length === 0 ? ' disabled' : ''}>
                            ${wboIcon('rotate-ccw', 13)} 全部恢复为文件名
                        </button>
                    </div>
                    <div class="wbo-setting-inline-row">
                        <span id="wbo-note-count-label">当前共有 ${Object.keys(cur.notes || {}).length} 条备注说明</span>
                        <button type="button" class="wbo-btn" id="wbo-clear-all-notes-btn"${Object.keys(cur.notes || {}).length === 0 ? ' disabled' : ''}>
                            ${wboIcon('trash-2', 13)} 清空全部说明
                        </button>
                    </div>
                </div>
                <div class="wbo-card">
                    <div class="wbo-ai-section-head"><span>条目整理</span></div>
                    <label class="wbo-check-line wbo-switch-line" data-wbo-entry-order-move-source>
                        <input type="checkbox" class="wbo-switch-input" data-setting="syncEntryOrderOnDrag">
                        <span>拖动调整条目顺序时同步改写插入顺序 (order)</span>
                    </label>
                </div>
                <details class="wbo-card wbo-settings-collapse" data-settings-section="stitch-rules">
                    <summary class="wbo-settings-collapse-summary"><span>缝合默认规则</span></summary>
                    <div class="wbo-settings-collapse-body">
                        <div class="wbo-setting-stack-row">
                            <span>拖入重复条目处理</span>
                            <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="拖入重复条目处理" data-setting-seg="stitchDuplicatePolicy">
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="ask" aria-pressed="false" title="有冲突时询问（推荐）">询问</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="copy" aria-pressed="false" title="直接作为编号副本插入">副本</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="overwrite" aria-pressed="false" title="覆盖目标已有条目">覆盖</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="skip" aria-pressed="false" title="跳过相同条目">跳过</button>
                            </div>
                        </div>
                        <div class="wbo-setting-stack-row">
                            <span>对比界面默认只看</span>
                            <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="对比界面默认只看" data-setting-seg="stitchCompareDefaultFilter">
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="modified" aria-pressed="false" title="仅看有差异">仅差异</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="skip-identical" aria-pressed="false" title="优先有差异，其次仅左侧或仅右侧">含单侧</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="all" aria-pressed="false" title="全部">全部</button>
                            </div>
                        </div>
                    </div>
                </details>
        `,
        data: () => `
                <div class="wbo-card" data-settings-section="config-backup">
                    <div class="wbo-ai-section-head"><span>配置备份与恢复</span></div>
                    <div class="wbo-setting-inline-row">
                        <button type="button" class="wbo-btn" id="wbo-modal-export-btn">
                            ${wboIcon('download', 13)} 导出配置
                        </button>
                        <button type="button" class="wbo-btn" id="wbo-modal-import-btn">
                            ${wboIcon('upload', 13)} 导入配置
                        </button>
                        <input type="file" id="wbo-modal-import-file" accept=".json" hidden>
                    </div>
                </div>
                <details class="wbo-card wbo-settings-collapse" data-settings-section="import-protection">
                    <summary class="wbo-settings-collapse-summary"><span>导入保护与归类</span></summary>
                    <div class="wbo-settings-collapse-body">
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="protectWorldbookImportOverwrite">
                            <span>世界书与角色卡导入重名保护（同名世界书自动提示顺延共存）</span>
                        </label>
                        <div class="wbo-setting-stack-row" id="wbo-import-protect-mode-row">
                            <span>重名处理方式</span>
                            <div class="wbo-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="重名处理方式" data-setting-seg="protectWorldbookImportMode">
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="ask" aria-pressed="false" title="每次弹窗确认">弹窗确认</button>
                                <button type="button" class="wbo-mode-chip" data-setting-seg-val="auto" aria-pressed="false" title="自动顺延后缀，不再弹窗">自动顺延</button>
                            </div>
                        </div>
                        <div class="wbo-import-protect-suffix-box" id="wbo-import-protect-suffix-box">
                            <div class="wbo-setting-stack-row">
                                <span>默认顺延后缀</span>
                                <div class="wbo-import-suffix-mode-group wbo-seg-track wbo-seg-full" role="group" aria-label="默认顺延后缀">
                                    <button type="button" class="wbo-tool-btn wbo-import-suffix-mode-btn" data-import-suffix-mode="number" aria-pressed="true" data-wbo-surface="mgr-tool-btn">数字 (1)</button>
                                    <button type="button" class="wbo-tool-btn wbo-import-suffix-mode-btn" data-import-suffix-mode="date" aria-pressed="false" data-wbo-surface="mgr-tool-btn">日期</button>
                                    <button type="button" class="wbo-tool-btn wbo-import-suffix-mode-btn" data-import-suffix-mode="custom" aria-pressed="false" data-wbo-surface="mgr-tool-btn">自定义</button>
                                </div>
                            </div>
                            <div class="wbo-setting-inline-row" id="wbo-import-custom-suffix-row" hidden>
                                <span>自定义后缀</span>
                                <input type="text" class="wbo-input wbo-import-suffix-input" data-import-custom-suffix maxlength="24" autocomplete="off" spellcheck="false" placeholder="如：-新版、-备份">
                            </div>
                            <div class="wbo-subtle-tip wbo-import-suffix-preview" data-import-suffix-preview></div>
                        </div>
                        <div class="wbo-setting-inline-row">
                            <span>按世界书标题自动归类</span>
                            <button type="button" class="wbo-btn" data-open-import-rules>导入归类</button>
                        </div>
                    </div>
                </details>

                <details class="wbo-card wbo-settings-collapse" data-settings-section="database-cleanup">
                    <summary class="wbo-settings-collapse-summary"><span>数据库维护</span></summary>
                    <div class="wbo-settings-collapse-body">
                        <div class="wbo-setting-inline-row">
                            <span>清理数据库残留条目</span>
                            <button type="button" class="wbo-btn" data-open-db-cleanup>扫描并清理数据库残留条目</button>
                        </div>
                        <div class="wbo-setting-inline-row">
                            <span>归类数据库专用世界书</span>
                            <button type="button" class="wbo-btn" data-open-db-grouping>扫描并归类数据库专用世界书</button>
                        </div>
                        <div class="wbo-setting-inline-row">
                            <span>数据库记忆世界书</span>
                            <button type="button" class="wbo-btn" data-create-db-memory>为当前角色新建数据库记忆书</button>
                        </div>
                        <div class="wbo-hint wbo-mt-2">面向「龙血玄黄·数据库」玩家的维护工具，不使用数据库无需操作。</div>
                    </div>
                </details>

                <div class="wbo-card" data-settings-section="data-maintenance">
                    <div class="wbo-ai-section-head"><span>重置与数据清理</span></div>
                    <div class="wbo-setting-inline-row">
                        <span>清除全部插件数据（设置、本地缓存与缝合工程）</span>
                        <button type="button" class="wbo-btn" data-wbo-wipe-all-data>清除全部插件数据</button>
                    </div>
                    <div class="wbo-hint wbo-mt-2">仅清除本插件自身配置与缓存，不会删除酒馆中的任何世界书文件。</div>
                </div>
        `,
        // data-settings-pane="advanced"
        advanced: () => `
                <div class="wbo-card">
                    <div class="wbo-ai-section-head"><span>宿主选书弹窗适配</span></div>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="adaptCharBindPopup">
                        <span>角色卡世界书绑定弹窗</span>
                    </label>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="autoHideInCharBindPopup">
                        <span>角色卡绑定弹窗默认排除其他角色书</span>
                    </label>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="adaptPersonaBindPopup">
                        <span>User 人设世界书弹窗</span>
                    </label>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="adaptChatBindPopup">
                        <span>当前聊天世界书弹窗</span>
                    </label>
                    <label class="wbo-check-line wbo-switch-line">
                        <input type="checkbox" class="wbo-switch-input" data-setting="adaptMoveEntryPopup">
                        <span>移动/复制条目目标世界书弹窗</span>
                    </label>
                </div>

                <details class="wbo-card wbo-settings-collapse" data-settings-section="third-party-compatibility">
                    <summary class="wbo-settings-collapse-summary"><span>美化框下拉脚本适配</span></summary>
                    <div class="wbo-settings-collapse-body">
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="showForeignComboShortcut">
                            <span>在「原生面板」旁显示「组合」快捷按钮</span>
                        </label>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="foreignDropdownBar">
                            <span>美化框下拉脚本的自建全局下拉：同款分组（关闭 = 原生）</span>
                        </label>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="cfmCompatMode">
                            <span>CFM 兼容模式（兼容 Chat File Manager 外置控件并避免误关面板）</span>
                        </label>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="cfmWorldbookDisplayEnabled">
                            <span>CFM 世界书列表：名称与角色书显隐</span>
                        </label>
                    </div>
                </details>

                <details class="wbo-card wbo-settings-collapse" data-dropdown-script-settings data-settings-section="third-party-compatibility">
                    <summary class="wbo-settings-collapse-summary"><span>下拉框美化酒馆脚本适配</span></summary>
                    <div class="wbo-settings-collapse-body">
                        <div class="wbo-setting-inline-row">
                            <span>检测状态</span>
                            <span class="wbo-hint" data-enhanced-script-status></span>
                        </div>
                        <label class="wbo-check-line">
                            <span>这个脚本在用吗</span>
                            <select class="wbo-select" data-setting-select="enhancedScriptMode">
                                <option value="auto">自动检测（推荐）</option>
                                <option value="on">当作已启用（强制适配）</option>
                                <option value="off">当作未启用</option>
                            </select>
                        </label>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="adaptEnhancedPresetGroups">
                            <span>预设下拉框显示分组切换</span>
                        </label>
                        <label class="wbo-check-line wbo-switch-line">
                            <input type="checkbox" class="wbo-switch-input" data-setting="overrideEnhancedDropdownStyle">
                            <span>覆盖脚本配色，跟随酒馆主题</span>
                        </label>
                        <div class="wbo-hint" data-enhanced-script-hint></div>
                    </div>
                </details>
                <div class="wbo-card" data-settings-section="diagnostics">
                    <div class="wbo-ai-section-head"><span>问题诊断</span></div>
                    <div class="wbo-setting-inline-row">
                        <button type="button" class="wbo-btn" id="wbo-modal-diag-btn" title="生成问题诊断信息">
                            ${wboIcon('clipboard-list', 13)} 诊断
                        </button>
                    </div>
                </div>
        `,
    };

    const paneSlotsHtml = SETTINGS_TAB_IDS.map((tabId) => (
        `<div class="wbo-settings-tab-pane" data-settings-pane="${tabId}"${initialSettingsTab === tabId ? '' : ' hidden'}></div>`
    )).join('');

    let closeDiagMenu = () => {};
    const { modal, overlay } = createSubModal(
        '设置',
        `
            <div class="wbo-pinned-tabs-bar" id="wbo-settings-tabs">
                <div class="wbo-tabs wbo-seg-track">
                    <button type="button" class="wbo-tab${initialSettingsTab === 'appearance' ? ' is-active' : ''}" data-settings-tab="appearance">外观</button>
                    <button type="button" class="wbo-tab${initialSettingsTab === 'dropdown' ? ' is-active' : ''}" data-settings-tab="dropdown">下拉框</button>
                    <button type="button" class="wbo-tab${initialSettingsTab === 'groups' ? ' is-active' : ''}" data-settings-tab="groups">分组与角色</button>
                    <button type="button" class="wbo-tab${initialSettingsTab === 'organize' ? ' is-active' : ''}" data-settings-tab="organize">整理与缝合</button>
                    <button type="button" class="wbo-tab${initialSettingsTab === 'data' ? ' is-active' : ''}" data-settings-tab="data">数据与导出</button>
                    <button type="button" class="wbo-tab${initialSettingsTab === 'advanced' ? ' is-active' : ''}" data-settings-tab="advanced">高级</button>
                </div>
            </div>

            <div class="wbo-step-scroll">
                ${paneSlotsHtml}
            </div>

        `,
        { pinnedLayout: true, floating: true, desktopWindowId: 'settings', onCleanup: () => { appearanceBatch?.dispose(); closeDiagMenu(); } },
    );

    let appearanceBatch = null;
    modal.classList.add('wbo-settings-font-surface');
    const syncMainPanelFont = (value = _callbacks?.getState?.()?.settings?.mainPanelFont || settings.mainPanelFont || 'system') => {
        for (const surface of document.querySelectorAll('.wbo-modal, .wbo-theme-scope, .wbo-stitch-portal-popover, .weg-modal, .weg-floating-menu')) {
            applyPanelFontToElement(surface, modal, value);
        }
    };
    syncMainPanelFont();

    const syncQuickActionsModeUi = () => {
        const cur = _callbacks?.getState?.()?.settings || settings;
        const curMode = cur.nativeQuickActionsMode || 'split';
        modal.querySelectorAll('[data-quick-actions-mode]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.getAttribute('data-quick-actions-mode') === curMode);
        });
        const splitBox = modal.querySelector('#wbo-split-quick-checks');
        if (splitBox instanceof HTMLElement) splitBox.hidden = curMode !== 'split';
    };

    const syncImportProtectControls = () => {
        const cur = _callbacks?.getState?.()?.settings || settings;
        const hidden = cur.protectWorldbookImportOverwrite === false;
        const modeRow = modal.querySelector('#wbo-import-protect-mode-row');
        const suffixBox = modal.querySelector('#wbo-import-protect-suffix-box');
        if (modeRow instanceof HTMLElement) modeRow.hidden = hidden;
        if (suffixBox instanceof HTMLElement) suffixBox.hidden = hidden;

        const opts = normalizeSuffixOptionsFromSettings(cur);
        modal.querySelectorAll('[data-import-suffix-mode]').forEach((btn) => {
            const active = btn.getAttribute('data-import-suffix-mode') === opts.suffixMode;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        const customRow = modal.querySelector('#wbo-import-custom-suffix-row');
        if (customRow instanceof HTMLElement) {
            customRow.hidden = opts.suffixMode !== 'custom';
        }
        const customSuffixInput = modal.querySelector('[data-import-custom-suffix]');
        const suffixPreviewEl = modal.querySelector('[data-import-suffix-preview]');
        if (customSuffixInput instanceof HTMLInputElement && document.activeElement !== customSuffixInput) {
            customSuffixInput.value = cur.protectWorldbookImportCustomSuffix || '';
        }
        if (suffixPreviewEl) {
            const sample = resolveUniqueWorldbookName('世界书A', ['世界书A'], opts);
            suffixPreviewEl.textContent = `示例：世界书A → ${sample}`;
        }
        if (suffixBox instanceof HTMLElement && !suffixBox.hidden) {
            syncSegmentedTracks(suffixBox);
        }
    };

    const syncMainPanelFontChips = () => {
        const cur = _callbacks?.getState?.()?.settings || settings;
        const fontVal = ['follow', 'system', 'sans', 'serif'].includes(cur.mainPanelFont) ? cur.mainPanelFont : 'system';
        modal.querySelectorAll('[data-main-panel-font]').forEach((btn) => {
            const active = btn.getAttribute('data-main-panel-font') === fontVal;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
    };

    const syncExcludeChips = () => {
        const cur = _callbacks?.getState?.()?.settings || settings;
        for (const targetKey of ['globalHiddenGroupIds', 'editorHiddenGroupIds']) {
            const set = new Set(getEffectiveHiddenGroupIds(cur, targetKey === 'globalHiddenGroupIds' ? 'global' : 'editor'));
            modal.querySelectorAll(`[data-exclude-target="${targetKey}"]`).forEach((btn) => {
                const gid = btn.getAttribute('data-exclude-gid') || '';
                const sec = sectionOptions.find((s) => s.id === gid);
                if (sec) syncExcludeChip(btn, sec, set.has(gid));
            });
            const hiddenCnt = sectionOptions.filter((s) => set.has(s.id)).length;
            const cntEl = modal.querySelector(`[data-exclude-count="${targetKey}"]`);
            if (cntEl) cntEl.textContent = excludeCountText(hiddenCnt, sectionOptions.length);
            if (targetKey === 'globalHiddenGroupIds') {
                const summaryMeta = modal.querySelector('[data-exclusions-summary-meta]');
                if (summaryMeta) summaryMeta.textContent = `已排除 ${hiddenCnt} 个分组`;
            }
        }
        const followsGlobal = cur.editorHiddenGroupsFollowGlobal === true;
        modal.querySelectorAll('[data-exclude-area="editor"] [data-exclude-target], [data-exclude-area="editor"] [data-exclude-preset]').forEach((control) => { control.disabled = followsGlobal; });
        const followStatus = modal.querySelector('[data-exclude-follow-status]');
        if (followStatus) followStatus.hidden = !followsGlobal;
        const followToggle = modal.querySelector('input[data-setting="editorHiddenGroupsFollowGlobal"]');
        if (followToggle) followToggle.checked = followsGlobal;
        const hideCharCb = modal.querySelector('input[data-setting="hideCharBooksByDefault"]');
        if (hideCharCb instanceof HTMLInputElement) {
            // 只读推导：显示态由排除列表决定（口径与小人图标、两个下拉框共用）。
            const charHiddenAnywhere = isCharBooksExcluded(cur);
            hideCharCb.checked = charHiddenAnywhere;
            cur.hideCharBooksByDefault = charHiddenAnywhere;
        }
    };
    modal.addEventListener('wbo:sync-exclude-chips', syncExcludeChips);

    const syncLiquidCustomUi = () => {
        const cur = _callbacks?.getState?.()?.settings || settings;
        const hex = normalizeLiquidCustomAccent(cur.liquidCustomAccent);
        const liquidCustomColorInput = modal.querySelector('[data-liquid-custom-color]');
        if (liquidCustomColorInput && liquidCustomColorInput.value !== hex) liquidCustomColorInput.value = hex;
    };

    const syncSliderVisual = (input, value = input?.value) => {
        if (!(input instanceof HTMLInputElement)) return;
        const min = Number.isFinite(Number(input.min)) ? Number(input.min) : 0;
        const max = Number.isFinite(Number(input.max)) ? Number(input.max) : 100;
        const num = Number(value);
        const clamped = Number.isFinite(num) ? Math.min(max, Math.max(min, num)) : min;
        if (input.value !== String(clamped)) input.value = String(clamped);
        const span = max - min;
        const pct = span > 0 ? Math.max(0, Math.min(100, Math.round(((clamped - min) / span) * 100))) : 0;
        const pctCss = `${pct}%`;
        input.style.setProperty('--wbo-slider-pct', pctCss);
        const control = input.closest('[data-wbo-slider-control]');
        if (control instanceof HTMLElement) {
            control.style.setProperty('--wbo-slider-pct', pctCss);
            control.classList.toggle('is-disabled', Boolean(input.disabled));
        }
        const row = input.closest('.wbo-slider-row');
        if (row instanceof HTMLElement) {
            row.classList.toggle('is-disabled', Boolean(input.disabled));
        }
    };

    const syncUiStyleChips = () => {
        const cur = _callbacks?.getState?.()?.settings || settings;
        const isLiquid = cur.uiStyle === 'liquid';
        const activePreset = isLiquid ? resolveLiquidPreset(cur.liquidPreset) : 'solid';
        modal.querySelectorAll('[data-liquid-preset]').forEach((btn) => {
            const active = btn.getAttribute('data-liquid-preset') === activePreset;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
        const liquidTuningRows = modal.querySelector('[data-liquid-tuning-rows]');
        if (liquidTuningRows instanceof HTMLElement) {
            liquidTuningRows.hidden = !isLiquid;
        }
        const opacityVal = normalizeLiquidOpacity(cur.liquidOpacity);
        const blurVal = normalizeLiquidBlur(cur.liquidBlur);
        const blurRowEl = modal.querySelector('[data-liquid-blur-row]');
        const opacitySlider = modal.querySelector('[data-liquid-opacity-slider]');
        const opacityValEl = modal.querySelector('[data-liquid-opacity-val]');
        const blurSlider = modal.querySelector('[data-liquid-blur-slider]');
        const blurValEl = modal.querySelector('[data-liquid-blur-val]');
        if (opacitySlider instanceof HTMLInputElement) {
            syncSliderVisual(opacitySlider, opacityVal);
        }
        if (opacityValEl) opacityValEl.textContent = `${opacityVal}%`;
        if (blurRowEl instanceof HTMLElement) blurRowEl.hidden = iosBlurEnv;
        if (blurSlider instanceof HTMLInputElement) {
            blurSlider.disabled = iosBlurEnv;
            syncSliderVisual(blurSlider, blurVal);
        }
        if (blurValEl) blurValEl.textContent = `${blurVal}px`;
        const cornerVal = normalizePanelCornerStyle(cur.panelCornerStyle);
        modal.querySelectorAll('[data-corner-style]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.getAttribute('data-corner-style') === cornerVal);
        });
    };

    const syncThemeChips = () => {
        syncLiquidCustomUi();
        const cur = _callbacks?.getState?.()?.settings || settings;
        const isLiquid = cur.uiStyle === 'liquid';
        const paletteGrid = modal.querySelector('[data-wbo-palette-grid]');
        const paletteBadge = modal.querySelector('[data-wbo-palette-badge]');
        paletteGrid?.classList.toggle('is-liquid-orbs', isLiquid);
        if (paletteBadge) paletteBadge.textContent = getActivePaletteLabel(cur);
        modal.querySelectorAll('[data-theme-palette]').forEach((btn) => {
            btn.hidden = isLiquid;
            btn.classList.toggle('is-active', btn.getAttribute('data-theme-palette') === (cur.themePalette || 'classic'));
        });
        modal.querySelectorAll('[data-liquid-palette]').forEach((btn) => {
            const active = btn.dataset.liquidPalette === resolveLiquidPalette(cur.liquidPalette);
            btn.hidden = !isLiquid;
            btn.classList.toggle('is-active', active);
            if (btn instanceof HTMLButtonElement) btn.setAttribute('aria-pressed', String(active));
        });
        modal.querySelectorAll('[data-theme-mode]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.getAttribute('data-theme-mode') === (cur.themeMode || 'auto'));
        });
    };

    const removeDropdownScriptCardIfUnused = () => {
        const forcedOn = (_callbacks?.getState?.().settings?.enhancedScriptMode || 'auto') === 'on';
        if (isEnhancedScriptActive() || forcedOn) return;
        modal.querySelectorAll('[data-dropdown-script-settings]').forEach((node) => node.remove());
    };

    const renderEnhancedScriptStatus = () => {
        const signals = detectEnhancedScriptSignals();
        const mode = _callbacks?.getState?.().settings?.enhancedScriptMode || 'auto';
        const active = isEnhancedScriptActive();
        const statusEl = modal.querySelector('[data-enhanced-script-status]');
        const hintEl = modal.querySelector('[data-enhanced-script-hint]');
        const matched = [
            signals.scriptTree ? '脚本树' : '',
            signals.styleMarker ? '样式标记' : '',
            signals.runtimeDom ? '运行中的下拉' : '',
        ].filter(Boolean);
        if (statusEl) {
            statusEl.textContent = active
                ? `已识别（${mode === 'on' ? '手动指定' : matched.join(' + ') || '自动'}）`
                : '未识别';
        }
        if (hintEl) {
            hintEl.textContent = active
                ? '下面两项只在装了该脚本时才有意义；已识别的功能会按它自动适配。'
                : '没检测到该脚本。如果你确实装了但它较新、标记不同，可把「这个脚本在用吗」改成「当作已启用」强制适配。';
        }
    };

    appearanceBatch = createAppearanceBatchScheduler({
        onFlushVisual(batch) {
            if (batch.syncUiStyle) syncUiStyleChips();
            if (batch.syncTheme) syncThemeChips();
            if (batch.syncFont) {
                syncMainPanelFontChips();
                syncMainPanelFont(batch.fontValue);
            }
            if (batch.syncModals) syncAllOpenModalsTheme();
        },
        onPersist() {
            void _callbacks?.onMutation({ save: true, uiOnly: true });
        },
    });

    const bindPaneInteractions = {
        appearance: (pane) => {
            pane.querySelectorAll('[data-main-panel-font]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const nextFont = btn.getAttribute('data-main-panel-font');
                    if (!nextFont || !['follow', 'system', 'sans', 'serif'].includes(nextFont) || !_callbacks) return;
                    const cur = _callbacks.getState().settings;
                    if (cur.mainPanelFont === nextFont) return;
                    cur.mainPanelFont = nextFont;
                    appearanceBatch.schedule({ syncFont: true, fontValue: nextFont, persist: true });
                });
            });

            pane.querySelectorAll('[data-liquid-preset]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    if (!_callbacks) return;
                    const cur = _callbacks.getState().settings;
                    const preset = btn.getAttribute('data-liquid-preset');
                    if (!preset) return;
                    if (preset === 'solid') {
                        if (cur.uiStyle === 'classic') return;
                        cur.uiStyle = 'classic';
                    } else {
                        const resolved = resolveLiquidPreset(preset);
                        if (cur.uiStyle === 'liquid' && resolveLiquidPreset(cur.liquidPreset) === resolved) return;
                        cur.uiStyle = 'liquid';
                        cur.liquidPreset = resolved;
                    }
                    appearanceBatch.schedule({ syncUiStyle: true, syncTheme: true, syncModals: true, persist: true });
                });
            });

            const opacitySlider = pane.querySelector('[data-liquid-opacity-slider]');
            const opacityValEl = pane.querySelector('[data-liquid-opacity-val]');
            opacitySlider?.addEventListener('input', () => {
                const cur = _callbacks?.getState?.()?.settings;
                if (!cur) return;
                cur.liquidOpacity = normalizeLiquidOpacity(opacitySlider.value);
                syncSliderVisual(opacitySlider, cur.liquidOpacity);
                if (opacityValEl) opacityValEl.textContent = `${cur.liquidOpacity}%`;
                appearanceBatch.schedule({ syncModals: true, persist: false });
            });
            opacitySlider?.addEventListener('change', () => {
                const cur = _callbacks?.getState?.()?.settings;
                if (!cur || !_callbacks) return;
                cur.liquidOpacity = normalizeLiquidOpacity(opacitySlider.value);
                syncSliderVisual(opacitySlider, cur.liquidOpacity);
                appearanceBatch.schedule({ syncModals: true, persist: true });
            });

            const blurSlider = pane.querySelector('[data-liquid-blur-slider]');
            const blurValEl = pane.querySelector('[data-liquid-blur-val]');
            blurSlider?.addEventListener('input', () => {
                const cur = _callbacks?.getState?.()?.settings;
                if (!cur || iosBlurEnv) return;
                cur.liquidBlur = normalizeLiquidBlur(blurSlider.value);
                syncSliderVisual(blurSlider, cur.liquidBlur);
                if (blurValEl) blurValEl.textContent = `${cur.liquidBlur}px`;
                appearanceBatch.schedule({ syncModals: true, persist: false });
            });
            blurSlider?.addEventListener('change', () => {
                const cur = _callbacks?.getState?.()?.settings;
                if (!cur || !_callbacks || iosBlurEnv) return;
                cur.liquidBlur = normalizeLiquidBlur(blurSlider.value);
                syncSliderVisual(blurSlider, cur.liquidBlur);
                appearanceBatch.schedule({ syncModals: true, persist: true });
            });

            pane.querySelectorAll('[data-corner-style]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const val = btn.getAttribute('data-corner-style');
                    if (!val || !_callbacks) return;
                    const cur = _callbacks.getState().settings;
                    cur.panelCornerStyle = normalizePanelCornerStyle(val);
                    appearanceBatch.schedule({ syncUiStyle: true, syncModals: true, persist: true });
                });
            });

            pane.querySelector('[data-wbo-appearance-reset]')?.addEventListener('click', () => {
                if (!_callbacks) return;
                const cur = _callbacks.getState().settings;
                cur.themeMode = 'auto';
                cur.liquidPreset = DEFAULT_LIQUID_PRESET;
                cur.liquidOpacity = DEFAULT_LIQUID_OPACITY;
                cur.liquidBlur = DEFAULT_LIQUID_BLUR;
                cur.liquidIosBlurOptIn = false;
                cur.panelCornerStyle = DEFAULT_PANEL_CORNER_STYLE;
                cur.mainPanelFont = 'system';
                cur.mainPanelGlass = false;
                if (cur.uiStyle === 'liquid') {
                    cur.liquidPalette = 'paper';
                } else {
                    cur.themePalette = 'classic';
                }
                syncSettingControlsInPlace(modal, cur);
                appearanceBatch.schedule({ syncUiStyle: true, syncTheme: true, syncFont: true, fontValue: 'system', syncModals: true, persist: true });
                showToast('success', '已恢复外观默认设置');
            });

            pane.querySelectorAll('[data-theme-palette]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const val = btn.getAttribute('data-theme-palette');
                    if (!val || !_callbacks) return;
                    const cur = _callbacks.getState().settings;
                    if (cur.themePalette === val) return;
                    cur.themePalette = val;
                    appearanceBatch.schedule({ syncTheme: true, syncModals: true, persist: true });
                });
            });

            pane.querySelectorAll('button[data-liquid-palette]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const cur = _callbacks?.getState?.()?.settings;
                    if (!cur) return;
                    const resolved = resolveLiquidPalette(btn.dataset.liquidPalette);
                    if (cur.liquidPalette === resolved) return;
                    cur.liquidPalette = resolved;
                    appearanceBatch.schedule({ syncTheme: true, syncModals: true, persist: true });
                });
            });

            const liquidCustomColorInput = pane.querySelector('[data-liquid-custom-color]');
            const applyCustomLiquidAccent = (rawHex, { persist = false } = {}) => {
                const cur = _callbacks?.getState?.()?.settings;
                if (!cur) return;
                const normalized = normalizeLiquidCustomAccent(rawHex);
                cur.liquidCustomAccent = normalized;
                if (cur.liquidPalette !== 'custom') cur.liquidPalette = 'custom';
                appearanceBatch.schedule({ syncTheme: true, syncModals: true, persist });
            };
            liquidCustomColorInput?.addEventListener('click', () => {
                const cur = _callbacks?.getState?.()?.settings;
                if (cur && cur.liquidPalette !== 'custom') applyCustomLiquidAccent(liquidCustomColorInput.value, { persist: true });
            });
            liquidCustomColorInput?.addEventListener('input', () => {
                applyCustomLiquidAccent(liquidCustomColorInput.value, { persist: false });
            });
            liquidCustomColorInput?.addEventListener('change', () => {
                applyCustomLiquidAccent(liquidCustomColorInput.value, { persist: true });
            });
            pane.querySelectorAll('[data-theme-mode]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const val = btn.getAttribute('data-theme-mode');
                    if (!val || !_callbacks) return;
                    const cur = _callbacks.getState().settings;
                    if (cur.themeMode === val) return;
                    cur.themeMode = val;
                    appearanceBatch.schedule({ syncTheme: true, syncModals: true, persist: true });
                });
            });

            syncUiStyleChips();
            syncThemeChips();
            syncMainPanelFontChips();
        },
        dropdown: (pane) => {
            syncExcludeChips();
            const FILTER_LABELS = DROPDOWN_GROUP_FILTER_MODE_LABELS;
            const WIDTH_LABELS = { full: '铺满', right: '靠右', center: '居中' };
            const CHAR_POS_LABELS = { topbar: '顶栏', editor: '编辑栏', hidden: '隐藏' };
            const syncRescueCard = () => {
                const cur = _callbacks?.getState?.()?.settings || settings;
                const filterMode = cur.dropdownGroupFilterMode || 'inline';
                const widthMode = cur.mobileDropdownWidthMode || 'full';
                const charPos = cur.nativeCharTogglePosition || (cur.showNativeCharToggleBtn === false ? 'hidden' : 'topbar');
                const hideChar = isCharBooksExcluded(cur);
                const remScroll = cur.rememberDropdownScroll !== false;
                const foreignBar = cur.foreignDropdownBar !== false;
                const activeMap = {
                    drilldown: filterMode === 'drilldown',
                    'mobile-width-full': widthMode === 'full',
                    'hide-char-books': hideChar,
                    'char-toggle-topbar': charPos === 'topbar',
                    'remember-scroll': remScroll,
                    'foreign-bar': foreignBar,
                };
                const segValueMap = {
                    dropdownGroupFilterMode: filterMode,
                    mobileDropdownWidthMode: widthMode,
                    nativeCharTogglePosition: charPos,
                };
                pane.querySelectorAll('[data-rescue-action]').forEach((item) => {
                    const act = item.getAttribute('data-rescue-action');
                    const on = Boolean(activeMap[act]);
                    item.classList.toggle('is-active', on);
                    const toggle = item.querySelector('[data-rescue-toggle]');
                    if (toggle instanceof HTMLInputElement) {
                        toggle.checked = on;
                    }
                    const segGroup = item.querySelector('[data-rescue-seg]');
                    if (segGroup) {
                        const key = segGroup.getAttribute('data-rescue-seg');
                        const currentVal = segValueMap[key];
                        segGroup.querySelectorAll('[data-rescue-val]').forEach((btn) => {
                            const selected = btn.getAttribute('data-rescue-val') === currentVal;
                            btn.classList.toggle('is-active', selected);
                            btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
                        });
                    }
                });
            };
            syncRescueCard();
            modal.addEventListener('change', syncRescueCard);
            modal.addEventListener('wbo:sync-exclude-chips', syncRescueCard);
            modal.addEventListener('click', (ev) => {
                if (ev.target?.closest?.('[data-setting-seg-val]')) setTimeout(syncRescueCard, 0);
            });
            pane.querySelectorAll('[data-rescue-toggle]').forEach((input) => {
                input.addEventListener('change', async () => {
                    if (!(input instanceof HTMLInputElement) || !_callbacks) return;
                    const act = input.getAttribute('data-rescue-toggle');
                    const cur = _callbacks.getState().settings;
                    if (act === 'hide-char-books') {
                        writeGroupVisibility(cur, { type: 'shared-character', scope: 'global', excluded: input.checked });
                        modal.dispatchEvent(new CustomEvent('wbo:sync-exclude-chips', { bubbles: true }));
                    } else if (act === 'remember-scroll') {
                        cur.rememberDropdownScroll = input.checked;
                    } else if (act === 'foreign-bar') {
                        cur.foreignDropdownBar = input.checked;
                    }
                    syncSettingControlsInPlace(modal, cur);
                    syncRescueCard();
                    await _callbacks.onMutation({ save: true, uiOnly: act === 'remember-scroll' });
                });
            });
            pane.querySelectorAll('[data-rescue-seg]').forEach((segGroup) => {
                const key = segGroup.getAttribute('data-rescue-seg');
                segGroup.querySelectorAll('[data-rescue-val]').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        if (!_callbacks) return;
                        const val = btn.getAttribute('data-rescue-val');
                        if (!key || !val) return;
                        const cur = _callbacks.getState().settings;
                        let modeOnly = false;
                        if (key === 'dropdownGroupFilterMode') {
                            if ((cur.dropdownGroupFilterMode || 'inline') === val) return;
                            cur.dropdownGroupFilterMode = val;
                            closeAllOpenWorldDropdowns();
                            clearPendingSearchTimers();
                            modeOnly = true;
                        } else if (key === 'mobileDropdownWidthMode') {
                            if ((cur.mobileDropdownWidthMode || 'full') === val) return;
                            cur.mobileDropdownWidthMode = val;
                        } else if (key === 'nativeCharTogglePosition') {
                            const curPos = cur.nativeCharTogglePosition || (cur.showNativeCharToggleBtn === false ? 'hidden' : 'topbar');
                            if (curPos === val) return;
                            cur.nativeCharTogglePosition = val;
                            cur.showNativeCharToggleBtn = val !== 'hidden';
                        }
                        syncSettingControlsInPlace(modal, cur);
                        syncSegmentedTracks(modal);
                        syncRescueCard();
                        await _callbacks.onMutation({ save: true, modeOnly });
                    });
                });
            });
            pane.querySelectorAll('[data-exclude-target]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (!_callbacks) return;
                    const targetKey = btn.getAttribute('data-exclude-target');
                    const gid = btn.getAttribute('data-exclude-gid');
                    if (!targetKey || !gid) return;
                    const cur = _callbacks.getState().settings;
                    if (targetKey === 'editorHiddenGroupIds' && cur.editorHiddenGroupsFollowGlobal === true) return;
                    if (!writeGroupVisibility(cur, { type: 'legacy-toggle', scope: targetKey, id: gid }).changedScopes.length) return;
                    syncExcludeChips();
                    await _callbacks.onMutation({ save: true });
                });
            });
            pane.querySelectorAll('[data-exclude-preset]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (!_callbacks) return;
                    const preset = btn.getAttribute('data-exclude-preset');
                    const scopeKey = btn.getAttribute('data-exclude-scope');
                    if (!preset || !scopeKey) return;
                    const cur = _callbacks.getState().settings;
                    if (scopeKey === 'editorHiddenGroupIds' && cur.editorHiddenGroupsFollowGlobal === true) return;
                    if (!writeGroupVisibility(cur, { type: preset, scope: scopeKey, ids: sectionOptions.map(s => s.id) }).changedScopes.length) return;
                    syncExcludeChips();
                    await _callbacks.onMutation({ save: true });
                });
            });
        },
        groups: (pane) => {
            syncQuickActionsModeUi();
            pane.querySelectorAll('[data-quick-actions-mode]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const val = btn.getAttribute('data-quick-actions-mode');
                    if (!val || !_callbacks) return;
                    const cur = _callbacks.getState().settings;
                    cur.nativeQuickActionsMode = val;
                    syncQuickActionsModeUi();
                    await _callbacks.onMutation({ save: true, uiOnly: true, quickActionsOnly: true });
                });
            });
            pane.querySelector('input[data-entry-native-button]')?.addEventListener('change', (event) => {
                getEntryGroupingApi()?.panel?.setNativeEntryButtonVisible?.(event.target.checked);
            });
        },
        organize: (pane) => {
            pane.querySelector('#wbo-reset-all-aliases-btn')?.addEventListener('click', async () => {
                if (!_callbacks) return;
                const cur = _callbacks.getState().settings;
                const count = Object.keys(cur.aliases || {}).length;
                if (count === 0) return;
                if (!(await openConfirmDialog({
                    title: '恢复原文件名',
                    message: `确认清除全部 ${count} 个自定义显示名，一键恢复为世界书原文件名？\n（不会影响已有分组，且可在历史版本中回退）`,
                    confirmText: '确认恢复',
                    danger: true,
                }))) return;
                pushUndoSnapshot(cur, { count, label: '恢复原文件名' });
                cur.aliases = {};
                await _callbacks.onMutation({ save: true });
                const lbl = pane.querySelector('#wbo-alias-count-label');
                const btn = pane.querySelector('#wbo-reset-all-aliases-btn');
                if (lbl) lbl.textContent = '当前已自定义 0 个显示名';
                if (btn instanceof HTMLButtonElement) btn.disabled = true;
                showToast('success', `已将 ${count} 本世界书恢复为原文件名`);
            });
            pane.querySelector('#wbo-clear-all-notes-btn')?.addEventListener('click', async () => {
                if (!_callbacks) return;
                const cur = _callbacks.getState().settings;
                const count = Object.keys(cur.notes || {}).length;
                if (count === 0) return;
                if (!(await openConfirmDialog({
                    title: '清空全部说明',
                    message: `确认清空全部 ${count} 条世界书备注说明？\n（不会影响已有分组与名称，且可在历史版本中回退）`,
                    confirmText: '确认清空',
                    danger: true,
                }))) return;
                pushUndoSnapshot(cur, { count, label: '清空全部说明' });
                cur.notes = {};
                await _callbacks.onMutation({ save: true });
                const lbl = pane.querySelector('#wbo-note-count-label');
                const btn = pane.querySelector('#wbo-clear-all-notes-btn');
                if (lbl) lbl.textContent = '当前共有 0 条备注说明';
                if (btn instanceof HTMLButtonElement) btn.disabled = true;
                showToast('success', `已清空 ${count} 条备注说明`);
            });
            pane.querySelectorAll('input[data-book-more-visible]').forEach((cb) => {
                cb.addEventListener('change', async () => {
                    if (!(cb instanceof HTMLInputElement) || !_callbacks) return;
                    const actionId = cb.getAttribute('data-book-more-visible');
                    if (!actionId) return;
                    const cur = _callbacks.getState().settings;
                    const hidden = new Set(Array.isArray(cur.hiddenBookMoreActions) ? cur.hiddenBookMoreActions : []);
                    if (cb.checked) {
                        hidden.delete(actionId);
                    } else {
                        const visibleCount = BOOK_MORE_ACTIONS.filter((a) => !hidden.has(a.id)).length;
                        if (visibleCount <= 1) {
                            cb.checked = true;
                            showToast('info', '「…」菜单至少保留 1 项操作可见');
                            return;
                        }
                        hidden.add(actionId);
                    }
                    cur.hiddenBookMoreActions = [...hidden];
                    cb.closest('.wbo-more-action-row')?.classList.toggle('is-hidden-action', !cb.checked);
                    await _callbacks.onMutation({ save: true, uiOnly: true });
                });
            });
            pane.querySelectorAll('[data-book-row-pin]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (!_callbacks) return;
                    const actionId = btn.getAttribute('data-book-row-pin');
                    if (!actionId) return;
                    const cur = _callbacks.getState().settings;
                    const list = Array.isArray(cur.managerBookShortcuts)
                        ? [...cur.managerBookShortcuts]
                        : (cur.managerBookShortcut ? [cur.managerBookShortcut] : []);
                    const wasPinned = list.includes(actionId);
                    if (!wasPinned) {
                        if (list.length >= MAX_MANAGER_BOOK_SHORTCUTS) {
                            showToast('info', `书行最多固定 ${MAX_MANAGER_BOOK_SHORTCUTS} 个快捷按钮`);
                            return;
                        }
                        list.push(actionId);
                    } else {
                        const idx = list.indexOf(actionId);
                        if (idx !== -1) list.splice(idx, 1);
                    }
                    const nextPinned = !wasPinned;
                    cur.managerBookShortcuts = list;
                    cur.managerBookShortcut = list.find((id) => Object.hasOwn(MANAGER_BOOK_SHORTCUTS, id)) || '';
                    btn.classList.toggle('is-pinned', nextPinned);
                    btn.setAttribute('aria-pressed', nextPinned ? 'true' : 'false');
                    const lbl = btn.querySelector('span');
                    if (lbl) lbl.textContent = nextPinned ? '已外露' : '外露';
                    await _callbacks.onMutation({ save: true });
                });
            });
        },
        data: (pane) => {
            bindConfigActions(pane);
            syncImportProtectControls();
            pane.querySelector('input[data-setting="protectWorldbookImportOverwrite"]')?.addEventListener('change', syncImportProtectControls);
            pane.querySelectorAll('[data-import-suffix-mode]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (!_callbacks) return;
                    const mode = btn.getAttribute('data-import-suffix-mode');
                    if (!['number', 'date', 'custom'].includes(mode)) return;
                    const cur = _callbacks.getState().settings;
                    cur.protectWorldbookImportSuffixMode = mode;
                    syncImportProtectControls();
                    await _callbacks.onMutation({ save: true, uiOnly: true });
                });
            });
            const customSuffixInput = pane.querySelector('[data-import-custom-suffix]');
            const suffixPreviewEl = pane.querySelector('[data-import-suffix-preview]');
            if (customSuffixInput instanceof HTMLInputElement) {
                let saveTimer = null;
                const persistCustomSuffix = async (rawValue) => {
                    if (!_callbacks) return;
                    const cur = _callbacks.getState().settings;
                    cur.protectWorldbookImportCustomSuffix = sanitizeWorldbookSuffix(rawValue);
                    syncImportProtectControls();
                    await _callbacks.onMutation({ save: true, uiOnly: true });
                };
                customSuffixInput.addEventListener('input', () => {
                    const cur = _callbacks?.getState?.()?.settings || settings;
                    cur.protectWorldbookImportCustomSuffix = sanitizeWorldbookSuffix(customSuffixInput.value);
                    if (suffixPreviewEl) {
                        const sample = resolveUniqueWorldbookName('世界书A', ['世界书A'], normalizeSuffixOptionsFromSettings(cur));
                        suffixPreviewEl.textContent = `示例：世界书A → ${sample}`;
                    }
                    if (saveTimer) clearTimeout(saveTimer);
                    saveTimer = setTimeout(() => {
                        saveTimer = null;
                        void persistCustomSuffix(customSuffixInput.value);
                    }, 180);
                });
                customSuffixInput.addEventListener('change', () => {
                    if (saveTimer) {
                        clearTimeout(saveTimer);
                        saveTimer = null;
                    }
                    void persistCustomSuffix(customSuffixInput.value);
                });
            }
            pane.querySelector('[data-open-import-rules]')?.addEventListener('click', () => openImportRulesModal({ stack: true }));
            pane.querySelector('[data-open-db-cleanup]')?.addEventListener('click', async () => {
                try {
                    const { openDatabaseCleanupModal } = await import('./panel-db-cleanup.js');
                    await openDatabaseCleanupModal({ stack: true });
                } catch (err) {
                    showToast('error', err?.message || '无法打开数据库清理工具');
                }
            });
            pane.querySelector('[data-open-db-grouping]')?.addEventListener('click', async () => {
                try {
                    const { openDatabaseGroupingModal } = await import('./panel-db-cleanup.js');
                    await openDatabaseGroupingModal();
                } catch (err) {
                    showToast('error', err?.message || '无法打开数据库归类工具');
                }
            });
            pane.querySelector('[data-create-db-memory]')?.addEventListener('click', async (event) => {
                const trigger = event.currentTarget;
                if (!trigger || trigger.disabled) return;
                const originalDisabled = trigger.disabled;
                const originalText = trigger.textContent;
                trigger.disabled = true;
                trigger.textContent = '正在创建…';
                try {
                    const { createDatabaseMemoryWorldbookForCurrentCharacter } = await import('./panel-db-cleanup.js');
                    await createDatabaseMemoryWorldbookForCurrentCharacter();
                } catch (err) {
                    showToast('error', err?.message || '无法创建数据库记忆世界书');
                } finally {
                    trigger.disabled = originalDisabled;
                    trigger.textContent = originalText;
                }
            });
            pane.querySelector('[data-wbo-wipe-all-data]')?.addEventListener('click', () => {
                openConfirmDialog({
                    title: '清除全部插件数据',
                    message: '将清空世界书整理器的所有分组配置、本地缓存及缝合工程记录（不会删除酒馆世界书文件）。确定继续？',
                    confirmText: '确认清除',
                    danger: true,
                    onConfirm: async () => {
                        await wipeAllPluginData();
                        showToast('success', '已清除全部插件数据，刷新页面后生效');
                    },
                });
            });
        },
        advanced: (pane) => {
            pane.querySelector('#wbo-modal-diag-btn')?.addEventListener('click', onDiagClick);
            removeDropdownScriptCardIfUnused();
            renderEnhancedScriptStatus();
            pane.querySelector('select[data-setting-select="enhancedScriptMode"]')?.addEventListener('change', () => {
                setTimeout(renderEnhancedScriptStatus, 0);
            });
        },
    };

    const mountedTabs = new Set();
    const ensureTabMounted = (tabId) => {
        if (mountedTabs.has(tabId)) return;
        const builder = paneBuilders[tabId];
        const pane = modal.querySelector(`[data-settings-pane="${tabId}"]`);
        if (!builder || !(pane instanceof HTMLElement)) return;
        mountedTabs.add(tabId);
        const cur = _callbacks?.getState?.()?.settings || settings;
        pane.innerHTML = builder(cur);
        syncSettingControlsInPlace(pane, cur);
        bindSettingControlListeners(pane);
        bindPaneInteractions[tabId]?.(pane);
    };


    modal.querySelectorAll('[data-settings-tab]').forEach((tabBtn) => {
        tabBtn.addEventListener('click', () => {
            const targetTab = tabBtn.getAttribute('data-settings-tab') || 'appearance';
            closeDiagMenu();
            ensureTabMounted(targetTab);
            if (_callbacks) {
                const cur = _callbacks.getState().settings;
                cur.settingsLastTab = targetTab;
                void _callbacks.onMutation({ save: true, uiOnly: true });
            }
            modal.querySelectorAll('[data-settings-tab]').forEach((b) => {
                b.classList.toggle('is-active', b.getAttribute('data-settings-tab') === targetTab);
            });
            modal.querySelectorAll('[data-settings-pane]').forEach((pane) => {
                if (pane instanceof HTMLElement) {
                    pane.hidden = pane.getAttribute('data-settings-pane') !== targetTab;
                }
            });
            const scrollEl = modal.querySelector('.wbo-step-scroll');
            if (scrollEl) scrollEl.scrollTop = 0;
            syncSegmentedTracks(modal);
        });
    });


    // One advanced-pane button that opens a two-choice sheet, so touch devices work without hover:
    // 「复制简要诊断」 (Discord-friendly text) or 「下载详细诊断」 (a .txt file).
    // Both are structure-only — no book, character or group name ever leaves the user's machine.
    let diagMenuOpenedAt = 0;
    let diagPortalHandle = null;
    closeDiagMenu = () => {
        const handle = diagPortalHandle;
        diagPortalHandle = null;
        handle?.close();
        const menu = document.getElementById('wbo-diag-menu');
        menu?.remove();
        diagMenuOpenedAt = 0;
        document.removeEventListener('pointerdown', onDiagOutside, true);
    };
    const onDiagOutside = (event) => {
        const menu = document.getElementById('wbo-diag-menu');
        if (!menu) return;
        if (event.target instanceof Node && menu.contains(event.target)) return;
        // The button's own pointerdown belongs to the same tap that the click handler toggles.
        // Closing here first would make the click handler see "no menu" and recreate it, so the
        // second tap looked like it did nothing.
        if (event.target instanceof Element && event.target.closest('#wbo-modal-diag-btn')) return;
        // Same pointer sequence that opened the menu (capture can run before the click): ignore it.
        if (Date.now() - diagMenuOpenedAt < 150) return;
        closeDiagMenu();
    };
    /**
     * Put the menu above the button when it fits, otherwise below; then clamp both axes into the
     * visual viewport. The old `bottom = innerHeight - rect.top + 6` went negative whenever the
     * button reported rect.top=0 (mobile collapsed container), placing the menu off-screen.
     */
    const positionDiagMenu = (menu, anchor) => {
        const margin = 8;
        const vw = Math.max(320, globalThis.innerWidth || 1024);
        const vh = Math.max(320, globalThis.innerHeight || 768);
        const a = anchor.getBoundingClientRect();
        const m = menu.getBoundingClientRect();
        const width = Math.min(m.width || 240, vw - margin * 2);
        let height = m.height || 0;
        if (height > vh - margin * 2) {
            menu.style.maxHeight = `${vh - margin * 2}px`;
            menu.style.overflowY = 'auto';
            height = vh - margin * 2;
        }
        const left = Math.min(Math.max(margin, a.left), Math.max(margin, vw - width - margin));
        let top = a.top - height - 6;
        if (top < margin) top = a.bottom + 6;
        top = Math.max(margin, Math.min(top, vh - height - margin));
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
        menu.style.bottom = 'auto';
    };
    /**
     * 精炼诊断（用户 2026-11-30 定的第三种格式）：只含环境、能力、接管判定与最近两条动作的手势摘要，
     * 目标 < 1 KB，手机上必定粘得出来。条目/结构轨迹留给「详细诊断」，
     * `compact`（4 KB 结构版）降级为内部排查格式，不再出现在菜单上。
     */
    const copyEnvDiagnostics = async () => {
        const text = (() => {
            try { return globalThis.window?.wboBuildDiagnostic?.('env') || ''; } catch { return ''; }
        })();
        if (!text) {
            showToast('warning', '诊断尚未就绪，请稍后再试');
            return;
        }
        if (await copyTextToClipboard(text)) {
            showToast('success', `已复制精炼诊断（${Math.max(1, Math.round(text.length / 1024))} KB，手机可直接粘贴）`);
        } else {
            console.log('[worldbook-organizer] 精炼诊断\n' + text);
            showToast('warning', '自动复制失败，请在控制台手动复制诊断');
        }
    };
    // 内部排查仍用 `compact`（4 KB 结构轨迹版）：不暴露菜单，控制台或测试直接调 `wboBuildDiagnostic('compact')`。
    // 上传前让用户补两样东西：一句现象描述 + 截图（可选）。图片在本地缩到 1280px/JPEG 0.72 再上传。
    // 上传前让用户补三样东西（全部可选）：现象描述、截图、录屏。
    // 交互按网页上传的通用做法来：两个大按钮（图标 + 文字）整块可点，选完显示缩略图与删除。
    const downscaleImage = (file, maxWidth = 1280, quality = 0.72) => new Promise((resolve) => {
        try {
            const reader = new FileReader();
            reader.onerror = () => resolve(null);
            reader.onload = () => {
                const img = new Image();
                img.onerror = () => resolve(null);
                img.onload = () => {
                    try {
                        const scale = Math.min(1, maxWidth / Math.max(1, img.width));
                        const canvas = document.createElement('canvas');
                        canvas.width = Math.max(1, Math.round(img.width * scale));
                        canvas.height = Math.max(1, Math.round(img.height * scale));
                        const ctx = canvas.getContext('2d');
                        if (!ctx) { resolve(null); return; }
                        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                        resolve({ name: String(file.name || 'image'), data: canvas.toDataURL('image/jpeg', quality) });
                    } catch { resolve(null); }
                };
                img.src = String(reader.result || '');
            };
            reader.readAsDataURL(file);
        } catch { resolve(null); }
    });

    const readFileAsDataUrl = (file) => new Promise((resolve) => {
        try {
            const reader = new FileReader();
            reader.onerror = () => resolve(null);
            reader.onload = () => resolve({ name: String(file.name || 'clip'), data: String(reader.result || '') });
            reader.readAsDataURL(file);
        } catch { resolve(null); }
    });

    const openUploadDialog = () => {
        const pickTile = (action, icon, title, hint) => '<button type="button" class="wbo-up-tile" data-up-' + action + '>'
            + wboIcon(icon, 16)
            + '<span class="wbo-up-tile-text">'
            + '<span class="wbo-up-tile-title">' + title + '</span>'
            + '<span class="wbo-up-tile-hint">' + hint + '</span>'
            + '</span></button>';
        const body = '<div class="wbo-step-scroll wbo-up-scroll">'
            + '<textarea data-up-note rows="3" spellcheck="false" placeholder="现象描述（可选）：做了什么、看到什么、期望什么。"></textarea>'
            + pickTile('pick-image', 'image', '添加截图', '最多 3 张，会自动压缩')
            + pickTile('pick-video', 'video', '添加录屏', '1 个，≤1.2 MB，建议压缩短视频')
            + '<input data-up-files type="file" accept="image/*" multiple hidden>'
            + '<input data-up-video type="file" accept="video/*" hidden>'
            + '<div data-up-previews class="wbo-up-previews"></div>'
            + '<div data-up-status class="wbo-hint"></div>'
            + '</div>'
            + '<div class="wbo-modal-footer wbo-pinned-footer">'
            + '<button type="button" class="wbo-btn" data-up-cancel>取消</button>'
            + '<span class="wbo-spacer"></span>'
            + '<button type="button" class="wbo-btn wbo-btn-primary" data-up-send>上传</button></div>';
        const { modal: upModal, overlay: upOverlay } = createSubModal('上传诊断', body, { pinnedLayout: true });
        const noteEl = upModal.querySelector('[data-up-note]');
        const fileEl = upModal.querySelector('[data-up-files]');
        const videoEl = upModal.querySelector('[data-up-video]');
        const previewsEl = upModal.querySelector('[data-up-previews]');
        const statusEl = upModal.querySelector('[data-up-status]');
        /** @type {File[]} */
        let shots = [];
        /** @type {File | null} */
        let clip = null;

        const renderPreviews = () => {
            if (!previewsEl) return;
            const chips = [];
            shots.forEach((file, index) => {
                chips.push('<span class="wbo-up-chip" data-up-shot="' + index + '">'
                    + wboIcon('image', 13)
                    + '<span class="wbo-up-chip-name">' + esc(file.name || 'image') + '</span>'
                    + '<button type="button" class="wbo-up-chip-remove" data-up-remove-shot="' + index + '" aria-label="移除" title="移除">'
                    + wboIcon('x', 12) + '</button></span>');
            });
            if (clip) {
                chips.push('<span class="wbo-up-chip" data-up-clip="1">'
                    + wboIcon('video', 13)
                    + '<span class="wbo-up-chip-name">'
                    + esc(clip.name || 'clip') + ' · ' + Math.max(1, Math.round(clip.size / 1024)) + ' KB</span>'
                    + '<button type="button" class="wbo-up-chip-remove" data-up-remove-clip="1" aria-label="移除" title="移除">'
                    + wboIcon('x', 12) + '</button></span>');
            }
            previewsEl.innerHTML = chips.join('');
        };

        upModal.addEventListener('click', async (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (!target) return;
            if (target.closest('[data-up-cancel]')) { closeSubModal({ overlay: upOverlay }); return; }
            // 整块按钮都可点，点完直接弹系统文件选择器（移动端也一样）
            if (target.closest('[data-up-pick-image]')) { fileEl?.click?.(); return; }
            if (target.closest('[data-up-pick-video]')) { videoEl?.click?.(); return; }
            const removeShot = target.closest('[data-up-remove-shot]');
            if (removeShot) {
                shots.splice(Number(removeShot.getAttribute('data-up-remove-shot')) || 0, 1);
                renderPreviews();
                return;
            }
            if (target.closest('[data-up-remove-clip]')) { clip = null; renderPreviews(); return; }
            const sendBtn = target.closest('[data-up-send]');
            if (!sendBtn || sendBtn.disabled) return;
            sendBtn.disabled = true;
            const setStatus = (text) => { if (statusEl) statusEl.textContent = text; };
            try {
                const diag = String(globalThis.window?.wboBuildDiagnostic?.('dev') || '');
                if (!diag) { setStatus('诊断尚未就绪，请稍后再试'); sendBtn.disabled = false; return; }
                const images = [];
                for (let index = 0; index < shots.length; index += 1) {
                    setStatus('处理截图 ' + (index + 1) + '/' + shots.length + '…');
                    const shot = await downscaleImage(shots[index]);
                    if (shot) images.push(shot);
                }
                let video = null;
                if (clip) {
                    if (clip.size > 1.2 * 1024 * 1024) {
                        setStatus('录屏超过 1.2 MB（云端单条上限），请缩短或先压缩');
                        sendBtn.disabled = false;
                        return;
                    }
                    setStatus('读取录屏…');
                    video = await readFileAsDataUrl(clip);
                }
                const payload = JSON.stringify({
                    v: 1,
                    note: String(noteEl?.value || '').slice(0, 4000),
                    diag,
                    images,
                    video,
                });
                const payloadBytes = new TextEncoder().encode(payload).byteLength;
                if (payloadBytes > 1_850_000) {
                    setStatus('内容过大（约 ' + Math.round(payloadBytes / 1024) + ' KB），请去掉录屏或减少截图');
                    sendBtn.disabled = false;
                    return;
                }
                setStatus('上传中…（' + Math.round(payloadBytes / 1024) + ' KB）');
                const { uploadDiagnostic } = await import('./diag-upload.js');
                const result = await uploadDiagnostic(payload);
                if (result.ok) {
                    closeSubModal({ overlay: upOverlay });
                    showToast('success', '诊断已上传' + (result.id ? '（单号 ' + String(result.id).slice(-8) + '）' : ''));
                } else {
                    setStatus('上传失败（' + (result.status || result.error || '未知') + '），可改用「下载详细诊断」');
                    sendBtn.disabled = false;
                }
            } catch (err) {
                setStatus('上传失败：' + String(err?.message || err));
                sendBtn.disabled = false;
            }
        });

        fileEl?.addEventListener('change', () => {
            const picked = Array.from(fileEl.files || []);
            shots = shots.concat(picked).slice(0, 3);
            renderPreviews();
        });
        videoEl?.addEventListener('change', () => {
            clip = videoEl.files?.[0] || null;
            renderPreviews();
        });
    };
    const uploadDetailedDiagnostics = () => { openUploadDialog(); };
    const downloadDetailedDiagnostics = () => {
        // 和「上传详细诊断」用同一份完整报告：手机上也不再降级（否则两条路看到的字段不一样）。
        const text = (() => {
            try { return globalThis.window?.wboBuildDiagnostic?.('dev') || ''; } catch { return ''; }
        })();
        if (!text) {
            showToast('warning', '诊断尚未就绪，请稍后再试');
            return;
        }
        try {
            const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            triggerBlobDownload(blob, 'wbo-diagnostic-' + stamp + '.txt', 4000);
            showToast('success', '已开始下载详细诊断（' + Math.max(1, Math.round(text.length / 1024)) + ' KB）');
            return;
        } catch { /* 落盘失败就走复制 */ }
        // 落盘失败（部分手机 WebView）才退回精简版复制
        const compact = (() => {
            try { return globalThis.window?.wboBuildDiagnostic?.('compact') || ''; } catch { return ''; }
        })();
        void (async () => {
            if (await copyTextToClipboard(compact || text)) {
                showToast('success', '下载失败，已改为复制精简诊断');
            } else {
                console.log('[worldbook-organizer] 诊断\n' + text);
                showToast('warning', '下载与复制都失败，请在控制台手动复制诊断');
            }
        })();
    };
    const onDiagClick = (event) => {
        const existing = document.getElementById('wbo-diag-menu');
        if (existing) {
            closeDiagMenu();
            return;
        }
        const anchor = event.currentTarget;
        if (!(anchor instanceof HTMLElement)) return;
        const menu = document.createElement('div');
        menu.id = 'wbo-diag-menu';
        menu.className = 'wbo-diag-menu wbo-theme-scope';
        menu.setAttribute('role', 'menu');
        menu.innerHTML = `
            <button type="button" role="menuitem" data-diag="upload">${wboIcon('cloud-upload', 14)} 上传详细诊断<span>可附现象描述与截图</span></button>
            <button type="button" role="menuitem" data-diag="dev">${wboIcon('file-down', 14)} 下载详细诊断<span>生成 .txt，自己发送</span></button>
            <button type="button" role="menuitem" data-diag="env">${wboIcon('smartphone', 14)} 复制精炼诊断<span>约 0.5 KB，只含环境与判定</span></button>
            <div class="wbo-diag-menu-note">反馈也可以发到 Discord 帖子或私聊 <b>niviskitten</b></div>
        `;
        // Lives on <body> (or top-layer <dialog open>) via shared mountAnchoredPortal.
        applyThemeClass(menu);
        diagPortalHandle = mountAnchoredPortal({
            id: 'settings-diag-menu',
            portal: menu,
            anchor,
            applyTheme: true,
            align: 'start',
            gap: 6,
            preferAbove: true,
            registerPopover: false,
            onDismiss: () => closeDiagMenu(),
        });
        positionDiagMenu(menu, anchor);
        diagMenuOpenedAt = Date.now();
        menu.addEventListener('click', (ev) => {
            const btn = ev.target instanceof Element ? ev.target.closest('[data-diag]') : null;
            if (!btn) return;
            ev.preventDefault();
            const kind = btn.getAttribute('data-diag');
            closeDiagMenu();
            if (kind === 'upload') void uploadDetailedDiagnostics();
            else if (kind === 'dev') downloadDetailedDiagnostics();
            else if (kind === 'env') copyEnvDiagnostics();
        });
        document.addEventListener('pointerdown', onDiagOutside, true);
    };
    const bindConfigActions = (pane) => {
        pane.querySelector('#wbo-modal-export-btn')?.addEventListener('click', triggerConfigExport);
        const importInput = pane.querySelector('#wbo-modal-import-file');
        pane.querySelector('#wbo-modal-import-btn')?.addEventListener('click', () => {
            if (importInput instanceof HTMLInputElement) {
                importInput.value = '';
                importInput.click();
            }
        });
        importInput?.addEventListener('change', async () => {
            if (!(importInput instanceof HTMLInputElement) || !importInput.files?.[0]) return;
            try {
                await handleConfigImportFile(importInput.files[0]);
            } finally {
                importInput.value = '';
            }
            if (_callbacks) {
                syncSettingControlsInPlace(modal, _callbacks.getState().settings);
                syncExcludeChips();
                syncUiStyleChips();
                syncThemeChips();
                syncQuickActionsModeUi();
                syncImportProtectControls();
                syncMainPanelFontChips();
                syncMainPanelFont();
                syncAllOpenModalsTheme();
            }
        });
    };
    ensureTabMounted(initialSettingsTab);
    syncSegmentedTracks(modal);
    modal.querySelector('#wbo-settings-close-btn')?.addEventListener('click', () => closeSubModal({ overlay }));
}

export { openSettingsModal };
