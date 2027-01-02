/** Entry group settings tabs and preferences. */
import { getPanelTheme, isDesktopAutoFocusAllowed, openConfirmDialog } from '../panel-window.js';
import { syncSegmentedTracks } from '../interaction-primitives.js';
import { LIQUID_PALETTES } from '../liquid-palettes.js';
import { SPECIAL_GROUP_UNGROUPED, isBookConfigEmpty, normalizeBookConfig, resolveNativeGroupVisualConfig } from './core.js';
import { getNativeGroupingPreferences, getSettings, showToast } from './host.js';
import { getDatabaseRuntimeApi, mergeDatabaseAutoGroupingUndoConfig, readDatabaseAutoGroupingDiagnostic } from './database-auto-group-runtime.js';
import { isDatabaseAutoGroupingBookPreferenceEnabled, isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';

export function createSettingsView(panel, {
    closeSubmodal,
    esc,
    notifySettingsChanged,
    pushUndoSnapshot,
    refreshDatabaseAutoGroupingForPreference,
    renderBodyAndFooterOnly,
    renderModalContents,
    renderSubmodalHost,
    saveBookConfigWithCleanEmpty,
    setNativeEntryButtonVisible,
    wireCommonSubmodalClose,
}) {
    let _lastSettingsTab = 'appearance';

    function wireSettingsSubmodal(host) {
        wireCommonSubmodalClose(host);
        const settings = getSettings();
        const tabs = [...host.querySelectorAll('[data-weg-settings-tab]')];
        const selectTab = (tab) => {
            _lastSettingsTab = tab.dataset.wegSettingsTab;
            for (const button of tabs) {
                const active = button === tab;
                button.classList.toggle('is-active', active);
                button.setAttribute('aria-selected', String(active));
                button.tabIndex = active ? 0 : -1;
            }
            host.querySelectorAll('[data-weg-settings-pane]').forEach((pane) => {
                pane.hidden = pane.dataset.wegSettingsPane !== _lastSettingsTab;
            });
            host.querySelector('.weg-submodal-body').scrollTop = 0;
            syncSegmentedTracks(host);
        };
        tabs.forEach((tab, index) => {
            tab.addEventListener('click', () => selectTab(tab));
            tab.addEventListener('keydown', (event) => {
                let next;
                if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
                else if (event.key === 'ArrowLeft') next = tabs[(index + tabs.length - 1) % tabs.length];
                else if (event.key === 'Home') next = tabs[0];
                else if (event.key === 'End') next = tabs.at(-1);
                if (!next) return;
                event.preventDefault();
                selectTab(next);
                if (isDesktopAutoFocusAllowed()) next.focus({ preventScroll: true });
            });
        });

        const autoChatSwitch = host.querySelector('#weg-set-auto-chat-switch');
        const sceneAutoSwitch = host.querySelector('#weg-set-scene-auto');
        const paletteSel = host.querySelector('#weg-set-palette');
        const modeSel = host.querySelector('#weg-set-colormode');
        const nativeBtnSwitch = host.querySelector('#weg-set-native-btn');
        const nativeThemeSwitch = host.querySelector('#weg-set-native-theme');
        const nativeShellInput = host.querySelector('#weg-set-native-shell');
        const nativeShapeInput = host.querySelector('#weg-set-native-shape');
        const nativeHostSkinSwitch = host.querySelector('#weg-set-native-host-skin');
        const databaseAutoGlobalSwitch = host.querySelector('#weg-set-database-auto-global');
        const closeLocateSwitch = host.querySelector('#weg-set-close-locate');
        const clearBookBtn = host.querySelector('#weg-set-clear-book');
        const dissolveAllBtn = host.querySelector('#weg-dissolve-all-books');

        const applyPaletteValue = (nextVal) => {
            const val = String(nextVal || 'follow');
            if (paletteSel instanceof HTMLInputElement || paletteSel instanceof HTMLSelectElement) paletteSel.value = val;
            host.querySelectorAll('[data-weg-palette-opt]').forEach((btn) => {
                const active = btn.getAttribute('data-weg-palette-opt') === val;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', String(active));
            });
            settings.followMainPalette = val === 'follow';
            if (!settings.followMainPalette) settings.palette = val;
            notifySettingsChanged();
            renderModalContents();
        };

        const applyColorModeValue = (nextVal) => {
            const val = String(nextVal || 'follow');
            if (modeSel instanceof HTMLInputElement || modeSel instanceof HTMLSelectElement) modeSel.value = val;
            host.querySelectorAll('[data-weg-colormode-opt]').forEach((btn) => {
                const active = btn.getAttribute('data-weg-colormode-opt') === val;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-checked', String(active));
            });
            syncSegmentedTracks(host);
            settings.followMainColorMode = val === 'follow';
            if (!settings.followMainColorMode) settings.colorMode = val;
            notifySettingsChanged();
            renderModalContents();
        };

        paletteSel?.addEventListener('change', () => {
            if (paletteSel instanceof HTMLInputElement || paletteSel instanceof HTMLSelectElement) {
                applyPaletteValue(paletteSel.value);
            }
        });
        host.querySelectorAll('[data-weg-palette-opt]').forEach((btn) => {
            btn.addEventListener('click', () => applyPaletteValue(btn.getAttribute('data-weg-palette-opt')));
        });

        modeSel?.addEventListener('change', () => {
            if (modeSel instanceof HTMLInputElement || modeSel instanceof HTMLSelectElement) {
                applyColorModeValue(modeSel.value);
            }
        });
        host.querySelectorAll('[data-weg-colormode-opt]').forEach((btn) => {
            btn.addEventListener('click', () => applyColorModeValue(btn.getAttribute('data-weg-colormode-opt')));
        });
        syncSegmentedTracks(host);

        const bindSwitch = (el, key, onAfter) => {
            el?.addEventListener('click', () => {
                settings[key] = !settings[key];
                notifySettingsChanged();
                onAfter?.();
                renderSubmodalHost();
                renderBodyAndFooterOnly();
            });
        };

        bindSwitch(autoChatSwitch, 'autoSwitchOnChatChange');
        bindSwitch(sceneAutoSwitch, 'enableSceneAutoToggle');
        nativeBtnSwitch?.addEventListener('click', () => setNativeEntryButtonVisible(!getNativeGroupingPreferences().showButton));
        databaseAutoGlobalSwitch?.addEventListener('click', () => {
            settings.databaseAutoGroupingEnabled = settings.databaseAutoGroupingEnabled === false;
            notifySettingsChanged();
            if (panel.currentBook) void refreshDatabaseAutoGroupingForPreference(panel.currentBook);
            renderSubmodalHost();
            renderBodyAndFooterOnly();
        });
        bindSwitch(nativeThemeSwitch, 'followNativeTheme');
        host.querySelectorAll('[data-weg-native-shell-opt]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const next = btn.getAttribute('data-weg-native-shell-opt') === 'classic' ? 'classic' : 'new';
                if (nativeShellInput instanceof HTMLInputElement) nativeShellInput.value = next;
                settings.visualShell = next;
                notifySettingsChanged();
                renderSubmodalHost();
                renderBodyAndFooterOnly();
            });
        });
        host.querySelectorAll('[data-weg-native-shape-opt]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const next = btn.getAttribute('data-weg-native-shape-opt') === 'square' ? 'square' : 'round';
                if (nativeShapeInput instanceof HTMLInputElement) nativeShapeInput.value = next;
                settings.shape = next;
                notifySettingsChanged();
                renderSubmodalHost();
                renderBodyAndFooterOnly();
            });
        });
        nativeHostSkinSwitch?.addEventListener('click', () => {
            if (settings.visualShell === 'classic') return;
            settings.hostHeaderSkin = settings.hostHeaderSkin !== true;
            notifySettingsChanged();
            renderSubmodalHost();
            renderBodyAndFooterOnly();
        });
        bindSwitch(closeLocateSwitch, 'closeOnLocate');

        clearBookBtn?.addEventListener('click', () => {
            if (!panel.currentBook || !settings.books?.[panel.currentBook]) return;
            pushUndoSnapshot(panel.currentBook, settings.books[panel.currentBook]);
            const current = settings.books[panel.currentBook];
            const resetConfig = mergeDatabaseAutoGroupingUndoConfig({
                togglePresets: current.togglePresets,
                toggleBackup: current.toggleBackup,
            }, current);
            saveBookConfigWithCleanEmpty(settings, panel.currentBook, resetConfig);
            closeSubmodal();
            renderModalContents();
            showToast('info', `已重置「${panel.currentBook}」的分组和置顶，点底部撤销可恢复。`);
        });
        dissolveAllBtn?.addEventListener('click', async () => {
            const latest = getSettings();
            const allGroupedBooks = Object.entries(latest.books).filter(([, config]) => config.groups.length > 0);
            if (!allGroupedBooks.length) return;
            const groupCount = allGroupedBooks.reduce((sum, [, config]) => sum + config.groups.length, 0);
            if (!(await openConfirmDialog({
                title: '解散条目分组',
                message: `解散 ${allGroupedBooks.length} 本世界书的 ${groupCount} 个条目分组？条目会回到未分组，可以逐本撤销。`,
                confirmText: '确认解散',
                danger: true,
            }))) return;
            for (const [book, config] of allGroupedBooks) {
                pushUndoSnapshot(book, config);
                const dissolved = {
                    ...config,
                    groups: [],
                    assignments: {},
                    pausedGroupStates: {},
                    pinnedGroupIds: config.pinnedGroupIds.filter((id) => id === SPECIAL_GROUP_UNGROUPED),
                    ungroupedCollapsed: false,
                };
                if (isBookConfigEmpty(dissolved)) delete latest.books[book];
                else latest.books[book] = dissolved;
            }
            notifySettingsChanged();
            closeSubmodal();
            renderModalContents();
            showToast('info', `已解散 ${allGroupedBooks.length} 本世界书的 ${groupCount} 个条目分组。`);
        });
    }

    function renderSettingsView(host) {
            const settings = getSettings();
            const hasBookGroups = Boolean(panel.currentBook && settings.books?.[panel.currentBook]);
            const hasLibraryGroups = Object.values(settings.books).some((config) => config.groups.length > 0);
            const palette = settings.followMainPalette ? 'follow' : settings.palette;
            const colorMode = settings.followMainColorMode ? 'follow' : settings.colorMode;
            const mainTheme = getPanelTheme();
            const isMainLiquid = mainTheme?.uiStyle === 'liquid';
            const activeLiquidName = isMainLiquid
                ? (LIQUID_PALETTES.find((p) => p.id === mainTheme.liquidPalette)?.label || '液态玻璃')
                : '';
            const paletteOpts = [
                { id: 'follow', label: '跟随主面板', swatchClass: 'is-follow' },
                { id: 'paper', label: '素雅纸墨', swatchClass: 'is-paper' },
                { id: 'ink', label: '素纸青岚', swatchClass: 'is-ink' },
                { id: 'warm', label: '暖笺琥珀', swatchClass: 'is-warm' },
                { id: 'sakura', label: '雾粉紫烟', swatchClass: 'is-sakura' },
                { id: 'host', label: '跟随酒馆', swatchClass: 'is-host' },
            ];
            const colorModeOpts = [
                { id: 'follow', label: '跟随主面板' },
                { id: 'light', label: '浅色' },
                { id: 'dark', label: '深色' },
                { id: 'auto', label: '跟随酒馆' },
            ];
            const tabs = [['appearance', '外观'], ['native', '原生编辑器'], ['chat', '聊天联动'], ['reset', '重置与清理']];
            host.innerHTML = `
            <div class="weg-submodal-card weg-settings-card" role="dialog" aria-label="条目分组设置">
                <div class="weg-submodal-header">
                    <span class="weg-submodal-title">条目分组设置</span>
                    <button type="button" class="weg-icon-btn" data-weg-sub-close="1" aria-label="返回"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="weg-settings-tabs wbo-seg-track" role="tablist" aria-label="设置分类">
                    ${tabs.map(([id, title]) => `<button type="button" class="weg-settings-tab${_lastSettingsTab === id ? ' is-active' : ''}" id="weg-settings-tab-${id}" data-weg-settings-tab="${id}" role="tab" aria-controls="weg-settings-pane-${id}" aria-selected="${_lastSettingsTab === id}" tabindex="${_lastSettingsTab === id ? '0' : '-1'}">${title}</button>`).join('')}
                </div>
                <div class="weg-submodal-body weg-settings-list">
                    <section class="weg-settings-section" id="weg-settings-pane-appearance" data-weg-settings-pane="appearance" role="tabpanel" aria-labelledby="weg-settings-tab-appearance"${_lastSettingsTab === 'appearance' ? '' : ' hidden'}>
                    <h3 class="weg-settings-section-title" id="weg-settings-appearance-title">外观</h3>
                    <div class="weg-setting-row weg-setting-stack">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">明暗外观</div>
                        </div>
                        <input type="hidden" id="weg-set-colormode" value="${esc(colorMode)}">
                        <div class="wbo-mode-chips wbo-seg-track weg-appearance-seg" role="radiogroup" aria-label="明暗外观">
                            ${colorModeOpts.map((opt) => `<button type="button" class="wbo-mode-chip${colorMode === opt.id ? ' is-active' : ''}" data-weg-colormode-opt="${opt.id}" role="radio" aria-checked="${colorMode === opt.id ? 'true' : 'false'}">${opt.label}</button>`).join('')}
                        </div>
                    </div>

                    ${isMainLiquid ? `<div class="weg-liquid-sync-note">当前已与主外观「液态玻璃 · ${esc(activeLiquidName)}」联动，质感与氛围色调请在主面板「设置 › 外观」统一调整；下方色板在切换为「清晰实底」时生效。</div>` : ''}

                    <div class="weg-setting-row weg-setting-stack">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">清晰实底色板</div>
                        </div>
                        <input type="hidden" id="weg-set-palette" value="${esc(palette)}">
                        <div class="weg-palette-grid" role="group" aria-label="清晰实底色板">
                            ${paletteOpts.map((opt) => `<button type="button" class="weg-palette-chip${palette === opt.id ? ' is-active' : ''}" data-weg-palette-opt="${opt.id}" aria-pressed="${palette === opt.id ? 'true' : 'false'}"><span class="weg-palette-dot ${opt.swatchClass}" aria-hidden="true"></span><span>${opt.label}</span></button>`).join('')}
                        </div>
                    </div>
                    </section>

                    <section class="weg-settings-section" id="weg-settings-pane-native" data-weg-settings-pane="native" role="tabpanel" aria-labelledby="weg-settings-tab-native"${_lastSettingsTab === 'native' ? '' : ' hidden'}>
                    <h3 class="weg-settings-section-title" id="weg-settings-native-title">原生编辑器</h3>
                    <div class="weg-setting-row weg-setting-featured">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name" id="weg-native-btn-label">使用条目分组</div>
                            <div class="weg-setting-desc">关闭后隐藏入口，保留分组记录。</div>
                        </div>
                        <button type="button" class="weg-switch${getNativeGroupingPreferences().showButton ? ' is-on' : ''}" id="weg-set-native-btn" role="switch" aria-labelledby="weg-native-btn-label" aria-checked="${getNativeGroupingPreferences().showButton}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>

                    ${getDatabaseRuntimeApi() ? (() => {
                        const bookCfg = panel.currentBook ? normalizeBookConfig(settings.books?.[panel.currentBook]) : normalizeBookConfig(null);
                        const bookPrefOn = isDatabaseAutoGroupingBookPreferenceEnabled(bookCfg);
                        const bookEnabled = Boolean(panel.currentBook && isDatabaseAutoGroupingEnabled(settings, panel.currentBook, bookCfg));
                        const bookDisabled = !panel.currentBook || panel.loadingBook || settings.databaseAutoGroupingEnabled === false;
                        const diagnostic = readDatabaseAutoGroupingDiagnostic();
                        const statusText = !panel.currentBook
                            ? '选择世界书后继承默认设置'
                            : bookEnabled
                                ? diagnostic?.refreshState === 'ready'
                                    ? `已识别 ${diagnostic.recognizedCount} 条 · 自动同步中`
                                    : diagnostic?.refreshState === 'refreshing'
                                        ? `已识别 ${diagnostic.recognizedCount} 条 · 正在刷新`
                                        : diagnostic?.refreshState === 'error'
                                            ? `已识别 ${diagnostic.recognizedCount} 条 · 刷新失败，请手动重试`
                                            : `已识别 ${diagnostic?.recognizedCount ?? 0} 条数据库条目`
                                : settings.databaseAutoGroupingEnabled === false
                                    ? '总开关已关闭；本书设置会保留'
                                    : '本书已关闭';
                        return `<div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name" id="weg-db-auto-global-label">自动整理数据库条目（全局）</div>
                            <div class="weg-setting-desc">默认开启；关闭后暂停所有书的只读派生视图与更新监听，保留每本书的设置。</div>
                        </div>
                        <button type="button" class="weg-switch${settings.databaseAutoGroupingEnabled ? ' is-on' : ''}" id="weg-set-database-auto-global" role="switch" aria-labelledby="weg-db-auto-global-label" aria-checked="${settings.databaseAutoGroupingEnabled}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>
                    <div class="weg-setting-row weg-database-auto-control" id="weg-database-auto-control" data-enabled="${String(bookEnabled)}">
                        <div class="weg-setting-text">
                            <label class="weg-setting-name weg-database-auto-label" for="weg-auto-database-grouping">${panel.currentBook ? `当前书「${esc(panel.currentBook)}」自动整理` : '当前书自动整理数据库条目'}</label>
                            <div class="weg-setting-desc weg-database-auto-status" id="weg-database-auto-status" role="status">${esc(statusText)}</div>
                        </div>
                        <input type="checkbox" class="wbo-switch-input" id="weg-auto-database-grouping"${bookPrefOn ? ' checked' : ''}${bookDisabled ? ' disabled' : ''} />
                    </div>`;
                    })() : ''}
                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name" id="weg-native-theme-label">原生分组跟随酒馆主题</div>
                            <div class="weg-setting-desc">仅控制色调与明暗；关闭后跟随本面板配色。</div>
                        </div>
                        <button type="button" class="weg-switch${settings.followNativeTheme ? ' is-on' : ''}" id="weg-set-native-theme" role="switch" aria-labelledby="weg-native-theme-label" aria-checked="${settings.followNativeTheme}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>
                    ${(() => {
                        const navVisual = resolveNativeGroupVisualConfig(settings);
                        const isClassicShell = navVisual.visualShell === 'classic';
                        return `<div class="weg-setting-row weg-setting-stack">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name" id="weg-native-shell-label">原生分组栏样式</div>
                            <div class="weg-setting-desc">经典原样回退旧版分组条外观，保留折叠、拖拽与只读守卫。</div>
                        </div>
                        <input type="hidden" id="weg-set-native-shell" value="${esc(navVisual.visualShell)}">
                        <div class="wbo-mode-chips wbo-seg-track weg-appearance-seg" role="radiogroup" aria-labelledby="weg-native-shell-label">
                            <button type="button" class="wbo-mode-chip${!isClassicShell ? ' is-active' : ''}" data-weg-native-shell-opt="new" role="radio" aria-checked="${!isClassicShell ? 'true' : 'false'}">新版样式</button>
                            <button type="button" class="wbo-mode-chip${isClassicShell ? ' is-active' : ''}" data-weg-native-shell-opt="classic" role="radio" aria-checked="${isClassicShell ? 'true' : 'false'}">经典原样</button>
                        </div>
                    </div>
                    <div class="weg-setting-row weg-setting-stack" data-weg-native-new-only${isClassicShell ? ' hidden' : ''}>
                        <div class="weg-setting-text">
                            <div class="weg-setting-name" id="weg-native-shape-label">分组栏形态</div>
                            <div class="weg-setting-desc">仅在新版样式下生效。</div>
                        </div>
                        <input type="hidden" id="weg-set-native-shape" value="${esc(navVisual.shape)}">
                        <div class="wbo-mode-chips wbo-seg-track weg-appearance-seg" role="radiogroup" aria-labelledby="weg-native-shape-label">
                            <button type="button" class="wbo-mode-chip${navVisual.shape === 'round' ? ' is-active' : ''}" data-weg-native-shape-opt="round" role="radio" aria-checked="${navVisual.shape === 'round' ? 'true' : 'false'}">圆角胶囊</button>
                            <button type="button" class="wbo-mode-chip${navVisual.shape === 'square' ? ' is-active' : ''}" data-weg-native-shape-opt="square" role="radio" aria-checked="${navVisual.shape === 'square' ? 'true' : 'false'}">方角卡片</button>
                        </div>
                    </div>
                    <div class="weg-setting-row" data-weg-native-new-only${isClassicShell ? ' hidden' : ''}>
                        <div class="weg-setting-text">
                            <div class="weg-setting-name" id="weg-native-host-skin-label">复制宿主标题光学配色</div>
                            <div class="weg-setting-desc">仅读取宿主标题栏的背景、边框与文字色，不挂载宿主交互类。</div>
                        </div>
                        <button type="button" class="weg-switch${navVisual.hostHeaderSkin ? ' is-on' : ''}" id="weg-set-native-host-skin" role="switch" aria-labelledby="weg-native-host-skin-label" aria-checked="${navVisual.hostHeaderSkin}"${isClassicShell ? ' disabled' : ''}>
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>`;
                    })()}

                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">电脑宽屏定位时关闭本窗口</div>
                            <div class="weg-setting-desc">手机与窄屏定位时自动让出原生编辑器</div>
                        </div>
                        <button type="button" class="weg-switch${settings.closeOnLocate !== false ? ' is-on' : ''}" id="weg-set-close-locate" role="switch" aria-checked="${settings.closeOnLocate !== false}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>
                    </section>

                    <section class="weg-settings-section" id="weg-settings-pane-chat" data-weg-settings-pane="chat" role="tabpanel" aria-labelledby="weg-settings-tab-chat"${_lastSettingsTab === 'chat' ? '' : ' hidden'}>
                    <h3 class="weg-settings-section-title" id="weg-settings-chat-title">聊天联动</h3>
                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">切换聊天存档时自动恢复本档路线 <span class="weg-test-feature">测试功能</span></div>
                            <div class="weg-setting-desc">按本档记录恢复 IF 线。</div>
                        </div>
                        <button type="button" class="weg-switch${settings.autoSwitchOnChatChange !== false ? ' is-on' : ''}" id="weg-set-auto-chat-switch" role="switch" aria-checked="${settings.autoSwitchOnChatChange !== false}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>

                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">按最近对话自动开关情境组（如 NSFW） <span class="weg-test-feature">测试功能</span></div>
                            <div class="weg-setting-desc">按最近 1～2 条消息判断。</div>
                        </div>
                        <button type="button" class="weg-switch${settings.enableSceneAutoToggle !== false ? ' is-on' : ''}" id="weg-set-scene-auto" role="switch" aria-checked="${settings.enableSceneAutoToggle !== false}">
                            <span class="weg-switch-thumb"></span>
                        </button>
                    </div>
                    </section>

                    <section class="weg-settings-section" id="weg-settings-pane-reset" data-weg-settings-pane="reset" role="tabpanel" aria-labelledby="weg-settings-tab-reset"${_lastSettingsTab === 'reset' ? '' : ' hidden'}>
                    <h3 class="weg-settings-section-title" id="weg-settings-reset-title">重置与清理</h3>
                    <div class="weg-setting-row">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">${panel.currentBook ? `重置「${esc(panel.currentBook)}」的分组与置顶` : '重置本书分组与置顶'}</div>
                            <div class="weg-setting-desc">仅清除此书分组和置顶，保留条目。</div>
                        </div>
                        <button type="button" class="weg-btn weg-btn-danger weg-setting-control" id="weg-set-clear-book" ${hasBookGroups ? '' : 'disabled'}>重置本书</button>
                    </div>
                    <div class="weg-setting-row weg-library-danger">
                        <div class="weg-setting-text">
                            <div class="weg-setting-name">解散所有世界书的条目分组</div>
                            <div class="weg-setting-desc">所有条目回到未分组，保留条目内容、顺序和收藏。完成后可逐本撤销。</div>
                        </div>
                        <button type="button" class="weg-btn weg-btn-danger weg-setting-control" id="weg-dissolve-all-books" ${hasLibraryGroups ? '' : 'disabled'}>解散全部</button>
                    </div>
                    </section>
                </div>
                <div class="weg-submodal-footer">
                    <button type="button" class="weg-btn weg-btn-primary" data-weg-sub-close="1">关闭</button>
                </div>
            </div>
        `;
            wireSettingsSubmodal(host);
    }

    return { renderSettingsView };
}
