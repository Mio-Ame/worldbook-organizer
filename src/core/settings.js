/**
 * Settings shape, defaults and section/group ordering helpers.
 *
 * Move-only slice of src/core.js (original lines 13-841). Every declaration body is byte-
 * identical; the surroundings are import/export wiring only.
 */

import { migrateManagerLayout } from './migrate.js';
import { createGroupId } from './bindings.js';
import { SPECIAL_GROUPS, charaFileName, compareZhCn, isPotentiallySensitiveTitle } from './primitives.js';
import { DEFAULT_MANAGER_HEADER_TOOLS, normalizeManagerHeaderTools } from '../manager-header-tools.js';
import { normalizeSuffixOptionsFromSettings } from './worldbook-name.js';
import { DEFAULT_LIQUID_BLUR, DEFAULT_LIQUID_CUSTOM_ACCENT, DEFAULT_LIQUID_OPACITY, DEFAULT_LIQUID_PRESET, DEFAULT_PANEL_CORNER_STYLE, normalizeLiquidBlur, normalizeLiquidCustomAccent, normalizeLiquidOpacity, normalizePanelCornerStyle, LEGACY_CLASSIC_PALETTE_MAP, LEGACY_LIQUID_PALETTE_MAP, resolveLiquidPreset } from '../liquid-palettes.js';

export const MODULE_NAME = 'worldbook_organizer';


export { SPECIAL_GROUPS, charaFileName, compareZhCn };


export const GROUP_COLOR_PALETTE = Object.freeze([
    '#5b8def',
    '#4caf84',
    '#e09f3e',
    '#d96b6b',
    '#9b72cf',
    '#3da5b8',
    '#d977a6',
    '#8c99a6',
]);



export const LOCAL_ORGANIZE_CATEGORIES = Object.freeze([
    {
        id: 'user_persona',
        group: 'User 人设',
        defaultEnabled: true,
        prefixRegex: /^(?:人设|user|用户|主角|自设|我方|user人设)$/i,
        test: (s) => /(?:人设|user|自设|主角设定|我方设定|穿搭|外貌|性格设定|软萌)/i.test(s),
    },
    {
        id: 'style',
        group: '文风',
        defaultEnabled: true,
        prefixRegex: /^(?:文风|写法|风格|润色|文笔|叙事)$/i,
        test: (s) => /(?:文风|去八股|去ai味|叙事|文笔|描写|对话风格|散文|古风写作|网文风|小说风|节奏控制|遣词|写作风格|笔触)/i.test(s),
    },
    {
        id: 'nsfw',
        group: 'NSFW',
        defaultEnabled: true,
        prefixRegex: /^(?:nsfw|18\+|r-?18g?|成人|敏感|肉|车)$/i,
        test: (s) => isPotentiallySensitiveTitle(s),
    },
    {
        id: 'stitch',
        group: '缝合',
        defaultEnabled: false,
        prefixRegex: /^(?:缝|缝合|规则|预设|指令|系统|功能|补丁|防抢话)$/i,
        test: (s) => /(?:缝合|防抢话|不抢话|输出格式|记忆增强|防复读|防重复|规则指令|系统指令|提示词|模板|补丁|预设插件)/i.test(s),
    },
    {
        id: 'worldview',
        group: '世界观',
        defaultEnabled: false,
        prefixRegex: /^(?:世界观|背景|设定|世界)$/i,
        test: (s) => /(?:世界观|设定集|历史|地理|势力|魔法体系|时代背景|朝代|社会结构|物价|货币|年表|同人库|赛博|修仙|末世|古代|现代都市|校园|电竞|奇幻|克苏鲁|abo)/i.test(s),
    },
    {
        id: 'scene',
        group: '剧情与互动',
        defaultEnabled: false,
        prefixRegex: /^(?:场景|剧情|事件|互动|日常|跑团|副本)$/i,
        test: (s) => /(?:剧情|互动|日常|情景|场景|事件|流程|指南|攻略|跑团|副本|相处|约会|恋爱|剧情推进)/i.test(s),
    },
    {
        id: 'theater',
        group: '小剧场',
        defaultEnabled: false,
        prefixRegex: /^(?:小剧场|剧场|彩蛋|随机|玩法|扩展|番外)$/i,
        test: (s) => /(?:小剧场|随机事件|彩蛋|抽卡|盲盒|论坛体|微博体|朋友圈|短信|直播|弹幕|番外|热搜)/i.test(s),
    },
    {
        id: 'ui_status',
        group: '状态栏与美化',
        defaultEnabled: false,
        prefixRegex: /^(?:状态栏|前端|美化|界面|ui|mvu)$/i,
        test: (s) => /(?:状态栏|前端|美化|界面|css|mvu|变量|面板|卡片|手机界面|聊天框|播放器|html)/i.test(s),
    },
    {
        id: 'cot_jb',
        group: '破限与思维链',
        defaultEnabled: false,
        prefixRegex: /^(?:破限|思维链|cot|越狱)$/i,
        test: (s) => /(?:破限|思维链|思考链|推理链|越狱|防拒答|(?<![a-z])cot(?![a-z]))/i.test(s),
    },
    {
        id: 'npc',
        group: 'NPC 与角色群',
        defaultEnabled: false,
        prefixRegex: /^(?:npc|配角|路人|群像|家族|关系)$/i,
        test: (s) => /(?:配角|路人|群像|家族|亲友|关系网|同事|同学|室友|(?<![a-z])npc(?![a-z]))/i.test(s),
    },
    {
        id: 'language',
        group: '方言与词库',
        defaultEnabled: false,
        prefixRegex: /^(?:方言|粤语|词库|语料|台词|口癖)$/i,
        test: (s) => /(?:粤语|方言|东北话|川渝|台词|口癖|词库|语料|成语|俗语|对话库|称呼)/i.test(s),
    },
    {
        id: 'reference',
        group: '补充素材',
        defaultEnabled: false,
        prefixRegex: /^(?:补充|素材|通用|常识|百科|生活)$/i,
        test: (s) => /(?:职业|食谱|美食|常识|百科|补充|生活|医学|法律|职场|品牌|护肤|时尚|礼仪|资料)/i.test(s),
    },
]);


export const DEFAULT_LOCAL_ORGANIZE_CATEGORY_IDS = Object.freeze(
    LOCAL_ORGANIZE_CATEGORIES.filter((c) => c.defaultEnabled).map((c) => c.id),
);


export const SECTION_ORDER_VERSION = 3;

export const MANAGER_BOOK_SHORTCUTS = Object.freeze({
    'edit-book': { label: '在编辑器中打开', icon: 'fa-arrow-up-right-from-square' },
    'toggle-global': { label: '全局激活／取消', icon: 'fa-globe' },
    'move-group': { label: '移动分组', icon: 'fa-folder-open' },
    'bind-book-to-character': { label: '绑定到角色', icon: 'fa-user' },
    'entry-groups': { label: '条目分组', icon: 'fa-layer-group' },
    'rename-alias': { label: '编辑名称与备注', icon: 'fa-pen-to-square' },
    'load-into-stitch': { label: '载入缝合', icon: 'fa-code-merge' },
    'compare-in-stitch': { label: '对比差异', icon: 'fa-code-compare' },
    'export-single-book': { label: '导出', icon: 'fa-file-export' },
});

export const BOOK_MORE_ACTIONS = Object.freeze([
    { id: 'edit-book', label: '在编辑器中打开', icon: 'fa-arrow-up-right-from-square', pinnable: true },
    { id: 'toggle-global', label: '设为／取消全局激活', icon: 'fa-globe', pinnable: true },
    { id: 'bind-book-to-character', label: '绑定到角色', icon: 'fa-user-tag', pinnable: true },
    { id: 'unbind-book-from-character', label: '解除角色绑定', icon: 'fa-user-slash', pinnable: true },
    { id: 'split-embedded-book', label: '另存为新世界书并绑定此卡', icon: 'fa-copy', pinnable: true },
    { id: 'move-group', label: '移动分组', icon: 'fa-folder-open', pinnable: true },
    { id: 'entry-groups', label: '条目分组', icon: 'fa-layer-group', pinnable: true },
    { id: 'rename-alias', label: '重命名', icon: 'fa-pen-to-square', pinnable: true },
    { id: 'load-into-stitch', label: '载入缝合', icon: 'fa-code-merge', pinnable: true },
    { id: 'compare-in-stitch', label: '对比差异', icon: 'fa-code-compare', pinnable: true },
    { id: 'export-single-book', label: '导出', icon: 'fa-file-export', pinnable: true },
    { id: 'delete-single-book', label: '删除世界书', icon: 'fa-trash-can', danger: true, pinnable: true },
]);

const BOOK_MORE_ACTION_BY_ID = Object.freeze(
    Object.fromEntries(BOOK_MORE_ACTIONS.map((item) => [item.id, item])),
);

export function isBookRowShortcutAction(id) {
    if (typeof id !== 'string') return false;
    return Object.hasOwn(MANAGER_BOOK_SHORTCUTS, id) || Boolean(BOOK_MORE_ACTION_BY_ID[id]?.pinnable);
}

export function getBookRowShortcutMeta(id) {
    if (typeof id !== 'string') return null;
    if (Object.hasOwn(MANAGER_BOOK_SHORTCUTS, id)) return MANAGER_BOOK_SHORTCUTS[id];
    const item = BOOK_MORE_ACTION_BY_ID[id];
    return item?.pinnable ? { label: item.label, icon: item.icon, danger: Boolean(item.danger) } : null;
}

export const MAX_MANAGER_BOOK_SHORTCUTS = 3;

export const DRILLDOWN_FILTER_MODE_LABEL = '分组目录';
export const DROPDOWN_GROUP_FILTER_MODE_LABELS = Object.freeze({
    inline: '框内胶囊',
    external: '外置前置',
    drilldown: DRILLDOWN_FILTER_MODE_LABEL,
    native: '原生下拉（不注入分组）',
});

const MANAGER_LAYOUT_RELEASE_VERSION = 4;

export const DEFAULT_SETTINGS = Object.freeze({
    version: MANAGER_LAYOUT_RELEASE_VERSION,
    sectionOrderVersion: SECTION_ORDER_VERSION,
    hasDoneInitialAutoScan: false,
    hideCharBooksByDefault: true,
    showCharBooks: false,
    charBookTitleMode: 'char_with_sub', // 'char_with_sub' | 'char_only' | 'original'
    aliasTitleMode: 'alias_with_sub',   // 'alias_with_sub' | 'alias_only'
    themePalette: 'classic',            // 'classic' | 'ink' | 'warm' | 'sakura' | 'mist-blue' | 'sage-green' | 'warm-ink' | 'honey' | 'sunset' | 'host'
    liquidPalette: 'paper',           // Independent glass material palette
    liquidCustomAccent: DEFAULT_LIQUID_CUSTOM_ACCENT,
    liquidPreset: DEFAULT_LIQUID_PRESET, // 'liquid' | 'frosted' | 'minimal'
    liquidOpacity: DEFAULT_LIQUID_OPACITY,
    liquidBlur: DEFAULT_LIQUID_BLUR,
    liquidIosBlurOptIn: false,
    panelCornerStyle: DEFAULT_PANEL_CORNER_STYLE, // 'round' | 'sharp'
    uiStyle: 'liquid',                  // 'classic' | 'liquid' (new users default to liquid; legacy configs without uiStyle stay classic)
    themeMode: 'auto',                  // 'auto' | 'light' | 'dark'
    mainPanelFont: 'system',            // 'follow' | 'system' | 'sans' | 'serif'
    mainPanelGlass: false,
    managerLayoutMode: 'flat',
    managerLayoutModeOrigin: 'default',
    managerLayoutModePendingDefault: false,
    managerBookShortcut: '',
    managerBookShortcuts: [],
    hiddenBookMoreActions: [],
    managerHeaderTools: { ...DEFAULT_MANAGER_HEADER_TOOLS },
    managerHeaderToolsCompactMigrated: false,
    outsideDropdownFollowHostTheme: true,
    includeExtraCharBooks: true,
    includeEmbeddedNameMatch: true,
    autoScanNewCharacters: true,
    autoImportMissingCharBook: false,
    protectWorldbookImportOverwrite: true,
    protectWorldbookImportMode: 'ask', // 'ask' | 'auto'
    protectWorldbookImportIntroSeen: false,
    protectWorldbookImportSuffixMode: 'number', // 'number' | 'date' | 'custom'
    protectWorldbookImportCustomSuffix: '',
    importOrganize: { sensitivePromptSeen: false, sensitiveGroupId: '', rules: [] },
    autoHideInCharBindPopup: true,
    adaptCharBindPopup: true,
    adaptPersonaBindPopup: true,
    adaptChatBindPopup: true,
    adaptMoveEntryPopup: true,
    adaptEnhancedPresetGroups: false,
    overrideEnhancedDropdownStyle: false,
    // How to decide whether the compatible dropdown-beautify script is in use:
    // 'auto' = detect it, 'on' = user forces it, 'off' = ignore it.
    enhancedScriptMode: 'auto',
    showNativeOptgroups: true,
    pinCurrentChatCharBookInEditor: true,
    rememberDropdownScroll: true,
    nativeDropdownEnhanceEnabled: true,
    dropdownGroupFilterMode: 'inline', // 'inline' | 'external' | 'drilldown' | 'native'
    dropdownPillShape: 'square', // 'square' | 'pill'
    externalGlobalGroupId: '',
    externalEditorGroupId: '',
    showNativeCharToggleBtn: true,
    mobileDropdownWidthMode: 'full', // 'full' | 'right' | 'center'
    nativeCharTogglePosition: 'topbar', // 'topbar' | 'editor' | 'hidden'
    autoCollapseLargeGroups: true,
    cfmCompatMode: false,
    cfmWorldbookDisplayEnabled: false,
    nativeQuickActionsMode: 'split', // 'merged' | 'split' | 'off'
    showNativeComboBtn: true,
    showNativeExcludeBtn: true,
    showNativeEntrySearchBtn: true,
    showNativeTokenBtn: true,
    showEntryGroupsInMainPanel: true,
    quickHubLastTab: 'presets',       // 'presets' | 'exclude'
    settingsLastTab: 'appearance',    // 'appearance' | 'worldbook' | 'organize' | 'imports' | 'advanced'
    globalHiddenGroupIds: [SPECIAL_GROUPS.CHARACTER],
    editorHiddenGroupIds: [SPECIAL_GROUPS.CHARACTER],
    editorHiddenGroupsFollowGlobal: false,
    localOrganizeCategories: ['user_persona', 'style', 'nsfw'],
    localOrganizeScope: 'ungrouped',  // 'ungrouped' | 'nonchar'
    localOrganizeUseAnyPrefix: false,
    localOrganizeCleanTitles: false,
    localOrganizeCustomRules: [],     // Array<{ kw: string, group: string }>
    organizeLastTab: 'local',         // 'local' | 'organize'
    aiOrganizeScope: 'ungrouped',     // 'ungrouped' | 'nonchar'
    aiOrganizePresets: null,          // null (use built-in defaults) | Array<{ id, label, cat, text }>
    aiOrganizePresetIds: [],
    aiOrganizeCustomRule: '',
    aiOrganizeIncludeClues: false,
    aiOrganizeClueCount: 5,
    aiOrganizeSnippetLen: 50,
    entrySearchHistory: [],
    entrySearchScope: '__nonchar__',
    scanScopes: {},
    entrySearchInTitle: true,
    entrySearchInContent: true,
    entrySearchIncludeDisabled: true,
    mgrSearchInBookName: true,
    mgrSearchInCharName: true,
    mgrSearchInEntries: false,
    mgrSearchSplitSpaces: false,
    entryEditorMonoFont: false,
    entryEditorTall: false,
    syncEntryOrderOnDrag: false,
    stitchSkipIdentical: false,
    stitchConflictMode: 'copy', // 'copy' | 'overwrite'
    stitchDuplicatePolicy: 'ask', // 'ask' | 'copy' | 'overwrite' | 'skip'
    stitchCompareDefaultFilter: 'skip-identical', // 'modified' | 'skip-identical' | 'all'
    groupPanelExpanded: false,
    charGroupCollapsed: true,
    currentCharGroupCollapsed: false,
    activeGlobalGroupCollapsed: false,
    ungroupedCollapsed: false,
    comboGroupCollapsed: {},
    dropdownCollapsed: {},
    // 单组胶囊视图的折叠状态；与「全部」的 dropdownCollapsed 完全隔离（v2.35.233）。
    // 旧数据只有 dropdownCollapsed；首次读取时只读兜底，绝不双向同步。
    dropdownCollapsedSingle: {},
    // 「全部」视图默认展开几组条目：3 / 5 / 0(=全部)。其余分组只显示一行分组栏，点开才渲染条目。
    allGroupsExpandLimit: 'auto',
    // 248 / S12: the third-party listbox now shares the primary global model (titles, pills,
    // folds, empty states). Default ON; `false` = never touch the vendor DOM (zero side effects).
    foreignDropdownBar: true,
    showForeignComboShortcut: true,
    // X4：旧存储里的 false 会压过新默认；用一次性迁移标记区分"旧关闭"与"用户真关"。
    foreignDropdownBarMigrated: false,
    activeFilterGroupId: SPECIAL_GROUPS.DEFAULT,
    sectionOrder: [SPECIAL_GROUPS.CHARACTER, SPECIAL_GROUPS.UNGROUPED],
    apiProvider: 'custom', // 'custom' | 'host'
    activeApiChannelId: '',
    apiChannels: [], // Array<{ id, name, baseUrl, apiKey, model }>
    groups: [],
    globalPresets: [], // Array<{ id: string, name: string, books: string[], updatedAt: number }>
    bookOrders: {}, // Record<groupId, string[]> custom intra-group drag-order
    assignments: {},
    aliases: {},
    presetAliases: {}, // Record<真实预设名, 显示名>（仅改显示，不动磁盘文件）
    notes: {},
    charBookOverrides: {},
    cachedCharBindings: {},
    pinnedBooks: [],
    favoriteEntryGroups: [], // Array<{ id: string, name: string }>
    favoriteEntries: [], // Array<{ id, groupId, sourceKind, sourceName, sourceUid, title, content, ... }>
    undoSnapshots: [],
    initialSnapshot: null,
});

/**
 * Safe structured clone fallback for older WebViews.
 * @template T
 * @param {T} value
 * @returns {T}
 */

export function deepClone(value) {
    if (typeof structuredClone === 'function') {
        return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
}

/**
 * Normalize and backfill persisted settings without discarding unknown user keys.
 * @param {Record<string, any> | null | undefined} raw
 * @returns {Record<string, any>}
 */

const DANGEROUS_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function sanitizePlainDict(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const key of Object.keys(raw)) {
        if (DANGEROUS_PROP_KEYS.has(key)) continue;
        out[key] = raw[key];
    }
    return out;
}

/** A first click on the displayed fallback is also a choice. */
export function setManagerLayoutMode(settings, mode) {
    if (mode !== 'flat' && mode !== 'classic') return false;
    const changed = settings.managerLayoutMode !== mode || settings.managerLayoutModeOrigin !== 'explicit'
        || settings.managerLayoutModePendingDefault === true;
    settings.managerLayoutModeOrigin = 'explicit';
    settings.managerLayoutMode = mode;
    settings.managerLayoutModePendingDefault = false;
    return changed;
}

export function normalizeSettings(raw) {
    const base = deepClone(DEFAULT_SETTINGS);
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const merged = { ...base };
    for (const key of Object.keys(source)) {
        if (DANGEROUS_PROP_KEYS.has(key)) continue;
        merged[key] = source[key];
    }

    Object.assign(merged, migrateManagerLayout(source, DEFAULT_SETTINGS));

    // X4：一次性迁移旧存储的 `foreignDropdownBar:false`（新默认是 true）。
    // 迁移后写标记；用户之后再关就按用户的选择，不再翻回 true。
    if (!merged.foreignDropdownBarMigrated) {
        merged.foreignDropdownBar = true;
        merged.foreignDropdownBarMigrated = true;
    }

    if (!Array.isArray(merged.groups)) merged.groups = [];
    merged.groups = merged.groups
        .filter((g) => g && typeof g === 'object' && typeof g.id === 'string' && g.id.trim())
        .map((g, idx) => {
            const rawColor = typeof g.color === 'string' ? g.color.trim() : '';
            const color = HEX_COLOR_RE.test(rawColor)
                ? rawColor
                : GROUP_COLOR_PALETTE[idx % GROUP_COLOR_PALETTE.length];
            return {
                id: g.id.trim(),
                name: String(g.name ?? '未命名分组').trim() || '未命名分组',
                color,
                collapsed: Boolean(g.collapsed),
            };
        });

    merged.importOrganize = normalizeImportOrganize(merged.importOrganize, merged.groups);

    if (!['auto', 'on', 'off'].includes(merged.enhancedScriptMode)) {
        merged.enhancedScriptMode = 'auto';
    }

    for (const dictKey of ['assignments', 'aliases', 'presetAliases', 'notes', 'charBookOverrides', 'cachedCharBindings', 'dropdownCollapsed', 'dropdownCollapsedSingle', 'bookOrders']) {
        merged[dictKey] = sanitizePlainDict(merged[dictKey]);
    }

    if (!Array.isArray(merged.undoSnapshots)) {
        merged.undoSnapshots = [];
    }
    if (merged.initialSnapshot && typeof merged.initialSnapshot !== 'object') {
        merged.initialSnapshot = null;
    }

    if (merged.apiProvider !== 'host') {
        merged.apiProvider = 'custom';
    }
    if (!Array.isArray(merged.apiChannels)) {
        merged.apiChannels = [];
    }
    merged.apiChannels = merged.apiChannels
        .filter((ch) => ch && typeof ch === 'object' && typeof ch.id === 'string' && ch.id.trim())
        .map((ch) => ({
            id: ch.id.trim(),
            name: String(ch.name ?? '自定义 API').trim() || '自定义 API',
            baseUrl: String(ch.baseUrl ?? ch.url ?? '').trim(),
            apiKey: String(ch.apiKey ?? ch.key ?? '').trim(),
            model: String(ch.model ?? '').trim(),
        }));
    if (
        typeof merged.activeApiChannelId !== 'string' ||
        (merged.activeApiChannelId && !merged.apiChannels.some((c) => c.id === merged.activeApiChannelId))
    ) {
        merged.activeApiChannelId = merged.apiChannels[0]?.id || '';
    }

    if (!['char_with_sub', 'char_only', 'original'].includes(merged.charBookTitleMode)) {
        merged.charBookTitleMode = DEFAULT_SETTINGS.charBookTitleMode;
    }
    if (!['alias_with_sub', 'alias_only'].includes(merged.aliasTitleMode)) {
        merged.aliasTitleMode = DEFAULT_SETTINGS.aliasTitleMode;
    }
    if (LEGACY_CLASSIC_PALETTE_MAP[merged.themePalette]) {
        merged.themePalette = LEGACY_CLASSIC_PALETTE_MAP[merged.themePalette];
    }
    if (!['classic', 'ink', 'warm', 'sakura', 'mist-blue', 'sage-green', 'warm-ink', 'honey', 'sunset', 'host'].includes(merged.themePalette)) {
        merged.themePalette = DEFAULT_SETTINGS.themePalette;
    }
    if (LEGACY_LIQUID_PALETTE_MAP[merged.liquidPalette]) {
        merged.liquidPalette = LEGACY_LIQUID_PALETTE_MAP[merged.liquidPalette];
    }
    if (!['paper', 'frost', 'glacier', 'sage', 'sakura', 'warm-ink', 'honey', 'sunset', 'host', 'custom'].includes(merged.liquidPalette)) {
        merged.liquidPalette = DEFAULT_SETTINGS.liquidPalette;
    }
    merged.liquidCustomAccent = normalizeLiquidCustomAccent(merged.liquidCustomAccent);
    merged.liquidPreset = resolveLiquidPreset(merged.liquidPreset);
    merged.liquidOpacity = normalizeLiquidOpacity(merged.liquidOpacity);
    merged.liquidBlur = normalizeLiquidBlur(merged.liquidBlur);
    merged.liquidIosBlurOptIn = merged.liquidIosBlurOptIn === true;
    merged.panelCornerStyle = normalizePanelCornerStyle(merged.panelCornerStyle);
    const isExistingLegacyConfig = Boolean(
        raw && typeof raw === 'object' && Object.keys(raw).length > 0 && !Object.hasOwn(raw, 'uiStyle')
    );
    if (isExistingLegacyConfig) {
        merged.uiStyle = 'classic';
    } else if (!['classic', 'liquid'].includes(merged.uiStyle)) {
        merged.uiStyle = DEFAULT_SETTINGS.uiStyle;
    }
    if (!['auto', 'light', 'dark'].includes(merged.themeMode)) {
        merged.themeMode = DEFAULT_SETTINGS.themeMode;
    }
    if (!['follow', 'system', 'sans', 'serif'].includes(merged.mainPanelFont)) {
        merged.mainPanelFont = DEFAULT_SETTINGS.mainPanelFont;
    }
    merged.mainPanelGlass = merged.mainPanelGlass === true;
    if (typeof merged.managerBookShortcut !== 'string' || !Object.hasOwn(MANAGER_BOOK_SHORTCUTS, merged.managerBookShortcut)) {
        merged.managerBookShortcut = '';
    }
    if (Array.isArray(merged.managerBookShortcuts)) {
        merged.managerBookShortcuts = [...new Set(
            merged.managerBookShortcuts.filter((id) => isBookRowShortcutAction(id)),
        )].slice(0, MAX_MANAGER_BOOK_SHORTCUTS);
    } else {
        merged.managerBookShortcuts = merged.managerBookShortcut ? [merged.managerBookShortcut] : [];
    }
    if (!merged.managerBookShortcuts.length && merged.managerBookShortcut) {
        merged.managerBookShortcuts = [merged.managerBookShortcut];
    }
    const validBookMoreIds = new Set(BOOK_MORE_ACTIONS.map((item) => item.id));
    if (Array.isArray(merged.hiddenBookMoreActions)) {
        const dedupedHidden = [...new Set(
            merged.hiddenBookMoreActions.filter((id) => typeof id === 'string' && validBookMoreIds.has(id)),
        )];
        merged.hiddenBookMoreActions = dedupedHidden.length >= validBookMoreIds.size
            ? dedupedHidden.slice(0, validBookMoreIds.size - 1)
            : dedupedHidden;
    } else {
        merged.hiddenBookMoreActions = [];
    }

    const validLocalCatIds = new Set(LOCAL_ORGANIZE_CATEGORIES.map((c) => c.id));
    if (!Array.isArray(merged.localOrganizeCategories)) {
        merged.localOrganizeCategories = [...DEFAULT_LOCAL_ORGANIZE_CATEGORY_IDS];
    } else {
        merged.localOrganizeCategories = [...new Set(
            merged.localOrganizeCategories.filter((id) => typeof id === 'string' && validLocalCatIds.has(id)),
        )];
    }

    if (!Array.isArray(merged.entrySearchHistory)) {
        merged.entrySearchHistory = [];
    } else {
        merged.entrySearchHistory = [...new Set(
            merged.entrySearchHistory.map((s) => String(s ?? '').trim()).filter(Boolean),
        )].slice(0, 10);
    }

    if (!Array.isArray(merged.pinnedBooks)) {
        merged.pinnedBooks = [];
    } else {
        merged.pinnedBooks = [...new Set(
            merged.pinnedBooks.map((s) => String(s ?? '').trim()).filter(Boolean),
        )];
    }

    merged.entryEditorMonoFont = Boolean(merged.entryEditorMonoFont);
    merged.entryEditorTall = Boolean(merged.entryEditorTall);
    merged.syncEntryOrderOnDrag = Boolean(merged.syncEntryOrderOnDrag);
    merged.protectWorldbookImportOverwrite = merged.protectWorldbookImportOverwrite !== false;
    merged.protectWorldbookImportMode = merged.protectWorldbookImportMode === 'auto' ? 'auto' : 'ask';
    merged.protectWorldbookImportIntroSeen = Boolean(merged.protectWorldbookImportIntroSeen);
    const normalizedSuffixOpts = normalizeSuffixOptionsFromSettings(merged);
    merged.protectWorldbookImportSuffixMode = normalizedSuffixOpts.suffixMode;
    merged.protectWorldbookImportCustomSuffix = normalizedSuffixOpts.customSuffix;
    merged.groupPanelExpanded = Boolean(merged.groupPanelExpanded);
    merged.showNativeComboBtn = merged.showNativeComboBtn !== false;
    merged.showNativeExcludeBtn = merged.showNativeExcludeBtn !== false;
    merged.showNativeEntrySearchBtn = merged.showNativeEntrySearchBtn !== false;
    merged.showNativeTokenBtn = merged.showNativeTokenBtn !== false;
    merged.showEntryGroupsInMainPanel = merged.showEntryGroupsInMainPanel !== false;
    merged.showForeignComboShortcut = merged.showForeignComboShortcut !== false;
    merged.nativeDropdownEnhanceEnabled = merged.nativeDropdownEnhanceEnabled !== false;
    merged.autoCollapseLargeGroups = merged.autoCollapseLargeGroups !== false;
    merged.cfmCompatMode = merged.cfmCompatMode === true;
    merged.cfmWorldbookDisplayEnabled = merged.cfmWorldbookDisplayEnabled === true;
    if (!['inline', 'external', 'drilldown', 'native'].includes(merged.dropdownGroupFilterMode)) {
        merged.dropdownGroupFilterMode = DEFAULT_SETTINGS.dropdownGroupFilterMode;
    }
    if (!['square', 'pill'].includes(merged.dropdownPillShape)) {
        merged.dropdownPillShape = DEFAULT_SETTINGS.dropdownPillShape;
    }
    if (!['full', 'right', 'center'].includes(merged.mobileDropdownWidthMode)) {
        merged.mobileDropdownWidthMode = DEFAULT_SETTINGS.mobileDropdownWidthMode;
    }
    if (raw && raw.nativeCharTogglePosition === undefined && raw.showNativeCharToggleBtn === false) {
        merged.nativeCharTogglePosition = 'hidden';
    }
    if (!['topbar', 'editor', 'hidden'].includes(merged.nativeCharTogglePosition)) {
        merged.nativeCharTogglePosition = DEFAULT_SETTINGS.nativeCharTogglePosition;
    }
    merged.showNativeCharToggleBtn = merged.nativeCharTogglePosition !== 'hidden';
    merged.externalGlobalGroupId = typeof merged.externalGlobalGroupId === 'string'
        ? merged.externalGlobalGroupId.trim()
        : '';
    merged.externalEditorGroupId = typeof merged.externalEditorGroupId === 'string'
        ? merged.externalEditorGroupId.trim()
        : '';
    merged.entrySearchInTitle = merged.entrySearchInTitle !== false;
    merged.entrySearchInContent = merged.entrySearchInContent !== false;
    merged.entrySearchIncludeDisabled = merged.entrySearchIncludeDisabled !== false;
    merged.localOrganizeUseAnyPrefix = Boolean(merged.localOrganizeUseAnyPrefix);
    merged.localOrganizeCleanTitles = Boolean(merged.localOrganizeCleanTitles);
    merged.aiOrganizeIncludeClues = Boolean(merged.aiOrganizeIncludeClues);

    if (
        !Object.hasOwn(source, 'nativeQuickActionsMode') &&
        source.showNativeExcludeBtn === false &&
        source.showNativeEntrySearchBtn === false &&
        source.showNativeTokenBtn !== true
    ) {
        merged.nativeQuickActionsMode = 'off';
    } else if (!['merged', 'split', 'off'].includes(merged.nativeQuickActionsMode)) {
        merged.nativeQuickActionsMode = DEFAULT_SETTINGS.nativeQuickActionsMode;
    }

    if (!['presets', 'exclude'].includes(merged.quickHubLastTab)) {
        merged.quickHubLastTab = DEFAULT_SETTINGS.quickHubLastTab;
    }
    if (merged.settingsLastTab === 'display') merged.settingsLastTab = 'worldbook';
    else if (merged.settingsLastTab === 'behavior') merged.settingsLastTab = 'advanced';
    if (!['appearance', 'worldbook', 'organize', 'imports', 'advanced'].includes(merged.settingsLastTab)) {
        merged.settingsLastTab = DEFAULT_SETTINGS.settingsLastTab;
    }
    if (!['local', 'organize'].includes(merged.organizeLastTab)) {
        merged.organizeLastTab = DEFAULT_SETTINGS.organizeLastTab;
    }
    if (!['ungrouped', 'nonchar'].includes(merged.localOrganizeScope)) {
        merged.localOrganizeScope = DEFAULT_SETTINGS.localOrganizeScope;
    }
    if (!['ungrouped', 'nonchar'].includes(merged.aiOrganizeScope)) {
        merged.aiOrganizeScope = DEFAULT_SETTINGS.aiOrganizeScope;
    }

    const rawEsScope = String(merged.entrySearchScope ?? '').trim();
    merged.entrySearchScope = rawEsScope || '__nonchar__';
    const scanScopes = Object.create(null);
    for (const key of ['search','dedup','cleanup','databaseGrouping','bulkGrouping']) {
        const scope = merged.scanScopes?.[key];
        if (!scope || !['all','nonchar','include','exclude'].includes(scope.mode)) continue;
        scanScopes[key] = { mode:scope.mode, groupIds:[...new Set((Array.isArray(scope.groupIds) ? scope.groupIds : []).filter(id=>typeof id==='string' && id.length<=160 && id.trim()===id && id))].slice(0,128) };
    }
    merged.scanScopes = scanScopes;

    if (!Array.isArray(merged.localOrganizeCustomRules)) {
        merged.localOrganizeCustomRules = [];
    } else {
        merged.localOrganizeCustomRules = merged.localOrganizeCustomRules
            .filter((r) => r && typeof r === 'object')
            .map((r) => ({
                kw: String(r.kw ?? '').trim(),
                group: String(r.group ?? '').trim(),
            }))
            .filter((r) => r.kw && r.group)
            .slice(0, 100);
    }

    const clueCnt = Number(merged.aiOrganizeClueCount);
    merged.aiOrganizeClueCount = Number.isFinite(clueCnt)
        ? Math.max(1, Math.min(15, Math.round(clueCnt)))
        : DEFAULT_SETTINGS.aiOrganizeClueCount;

    const snipLen = Number(merged.aiOrganizeSnippetLen);
    merged.aiOrganizeSnippetLen = [0, 50, 120].includes(snipLen)
        ? snipLen
        : DEFAULT_SETTINGS.aiOrganizeSnippetLen;

    merged.aiOrganizeCustomRule = typeof merged.aiOrganizeCustomRule === 'string'
        ? merged.aiOrganizeCustomRule.slice(0, 2000)
        : '';

    if (!Array.isArray(merged.aiOrganizePresetIds)) {
        merged.aiOrganizePresetIds = [];
    } else {
        merged.aiOrganizePresetIds = [
            ...new Set(merged.aiOrganizePresetIds.map((id) => String(id ?? '').trim()).filter(Boolean)),
        ].slice(0, 24);
    }

    if (Array.isArray(source.aiOrganizePresets)) {
        const validPresetCats = new Set(['group', 'name', 'ver', 'author', 'custom']);
        const seenPresetIds = new Set();
        merged.aiOrganizePresets = source.aiOrganizePresets
            .filter((p) => p && typeof p === 'object')
            .map((p, idx) => {
                let id = String(p.id ?? '').trim() || `aip_${idx + 1}`;
                while (seenPresetIds.has(id)) id = `${id}_${idx + 1}`;
                seenPresetIds.add(id);
                const cat = validPresetCats.has(p.cat) ? p.cat : 'custom';
                return {
                    id,
                    label: String(p.label ?? '').trim(),
                    cat,
                    text: String(p.text ?? '').trim(),
                };
            })
            .filter((p) => p.label && p.text);
    } else {
        merged.aiOrganizePresets = null;
    }

    if (!Array.isArray(merged.globalPresets)) {
        merged.globalPresets = [];
    } else {
        const seenComboIds = new Set();
        merged.globalPresets = merged.globalPresets
            .filter((c) => c && typeof c === 'object')
            .map((c, idx) => {
                let id = String(c.id ?? '').trim() || `cmb_${idx + 1}`;
                while (seenComboIds.has(id)) id = `${id}_${idx + 1}`;
                seenComboIds.add(id);
                const books = Array.isArray(c.books)
                    ? [...new Set(c.books.map((b) => String(b ?? '').trim()).filter(Boolean))]
                    : [];
                const updatedAt = Number.isFinite(Number(c.updatedAt)) ? Number(c.updatedAt) : 0;
                return {
                    id,
                    name: String(c.name ?? '未命名组合').trim() || '未命名组合',
                    books,
                    updatedAt,
                };
            });
    }

    // Normalize favoriteEntryGroups & favoriteEntries (entry-level favorites across worldbooks & presets)
    const rawFavGroups = Array.isArray(merged.favoriteEntryGroups) ? merged.favoriteEntryGroups : [];
    const seenFavGroupIds = new Set();
    merged.favoriteEntryGroups = rawFavGroups
        .filter((g) => g && typeof g === 'object' && typeof g.id === 'string' && g.id.trim())
        .map((g) => ({
            id: g.id.trim(),
            name: String(g.name ?? '未命名收藏组').trim() || '未命名收藏组',
        }))
        .filter((g) => {
            if (seenFavGroupIds.has(g.id)) return false;
            seenFavGroupIds.add(g.id);
            return true;
        });

    const rawFavEntries = Array.isArray(merged.favoriteEntries) ? merged.favoriteEntries : [];
    const seenFavIds = new Set();
    merged.favoriteEntries = rawFavEntries
        .filter((e) => e && typeof e === 'object' && typeof e.id === 'string' && e.id.trim())
        .map((e) => {
            const id = e.id.trim();
            const gid = typeof e.groupId === 'string' && seenFavGroupIds.has(e.groupId.trim()) ? e.groupId.trim() : '';
            const srcKind = e.sourceKind === 'preset' ? 'preset' : 'worldbook';
            const storeUid = (e.storeUid !== undefined && e.storeUid !== null) ? String(e.storeUid).trim() : '';
            const hasInlineContent = typeof e.content === 'string';
            return {
                id,
                groupId: gid,
                sourceKind: srcKind,
                sourceName: String(e.sourceName ?? '').trim(),
                sourceUid: String(e.sourceUid ?? '').trim(),
                ...(storeUid ? { storeUid } : {}),
                title: String(e.title ?? '').trim() || '(无标题)',
                ...(hasInlineContent ? { content: e.content } : {}),
                disabled: Boolean(e.disabled),
                constant: e.constant !== undefined ? Boolean(e.constant) : true,
                keys: Array.isArray(e.keys) ? e.keys.map((k) => String(k ?? '').trim()).filter(Boolean) : [],
                secondaryKeys: Array.isArray(e.secondaryKeys) ? e.secondaryKeys.map((k) => String(k ?? '').trim()).filter(Boolean) : [],
                position: Number.isFinite(Number(e.position)) ? Number(e.position) : 0,
                depth: Number.isFinite(Number(e.depth)) ? Number(e.depth) : 4,
                order: Number.isFinite(Number(e.order)) ? Number(e.order) : 100,
                role: ['system', 'user', 'assistant'].includes(String(e.role ?? '').toLowerCase())
                    ? String(e.role).toLowerCase()
                    : 'system',
                createdAt: Number.isFinite(Number(e.createdAt)) ? Number(e.createdAt) : 0,
                updatedAt: Number.isFinite(Number(e.updatedAt)) ? Number(e.updatedAt) : 0,
            };
        })
        .filter((e) => {
            if (seenFavIds.has(e.id)) return false;
            seenFavIds.add(e.id);
            return true;
        });

    // WHY: Normalize from raw storage once so old all-on defaults compact without overwriting partial user choices.
    merged.managerHeaderTools = normalizeManagerHeaderTools(source);
    merged.managerHeaderToolsCompactMigrated = true;

    merged.stitchSkipIdentical = merged.stitchSkipIdentical === true;
    merged.stitchConflictMode = merged.stitchConflictMode === 'overwrite' ? 'overwrite' : 'copy';
    merged.stitchDuplicatePolicy = ['ask', 'copy', 'overwrite', 'skip'].includes(merged.stitchDuplicatePolicy)
        ? merged.stitchDuplicatePolicy
        : 'ask';
    merged.stitchCompareDefaultFilter = ['modified', 'skip-identical', 'all'].includes(merged.stitchCompareDefaultFilter)
        ? merged.stitchCompareDefaultFilter
        : 'skip-identical';

    const validGroupIds = new Set(merged.groups.map((g) => g.id));
    const specialSet = new Set(Object.values(SPECIAL_GROUPS));
    if (!specialSet.has(merged.activeFilterGroupId) && !validGroupIds.has(merged.activeFilterGroupId)) {
        merged.activeFilterGroupId = SPECIAL_GROUPS.DEFAULT;
    }

    // Normalize unified sectionOrder containing all custom groups + __char__ + __ungrouped__
    // Default main-panel order places character worldbooks first, ungrouped next, and custom groups after.
    const allowedSectionIds = new Set([
        ...merged.groups.map((g) => g.id),
        SPECIAL_GROUPS.UNGROUPED,
        SPECIAL_GROUPS.CHARACTER,
    ]);
    const rawOrder = Array.isArray(merged.sectionOrder) ? merged.sectionOrder : [];
    const cleanedOrder = [];
    const seenOrder = new Set();
    for (const id of rawOrder) {
        if (typeof id === 'string' && allowedSectionIds.has(id) && !seenOrder.has(id)) {
            seenOrder.add(id);
            cleanedOrder.push(id);
        }
    }

    const baseOrder = [...cleanedOrder];
    for (const builtin of [SPECIAL_GROUPS.CHARACTER, SPECIAL_GROUPS.UNGROUPED]) {
        if (!seenOrder.has(builtin)) {
            baseOrder.push(builtin);
        }
    }

    // Migrate legacy v1/v2 default patterns to v3 (`[__char__, __ungrouped__, ...custom]`)
    // BEFORE appending newly missing custom groups, while preserving explicit user custom orders.
    const rawPrevVer = Number(source.sectionOrderVersion);
    const prevOrderVer = Number.isFinite(rawPrevVer) && rawPrevVer > 0 ? rawPrevVer : 1;
    const hasExplicitSourceOrder = Object.hasOwn(source, 'sectionOrder') && Array.isArray(source.sectionOrder);
    const customSet = new Set(merged.groups.map((g) => g.id));
    let finalOrder = [...baseOrder];

    if (hasExplicitSourceOrder && prevOrderVer < SECTION_ORDER_VERSION && finalOrder.length >= 2) {
        const last = finalOrder[finalOrder.length - 1];
        const secondLast = finalOrder[finalOrder.length - 2];
        const headCustomAll = finalOrder.slice(0, -2).every((id) => customSet.has(id));
        const isV2TrailingDefault =
            headCustomAll &&
            secondLast === SPECIAL_GROUPS.UNGROUPED &&
            last === SPECIAL_GROUPS.CHARACTER;
        const isV1TrailingDefault =
            prevOrderVer < 2 &&
            headCustomAll &&
            secondLast === SPECIAL_GROUPS.CHARACTER &&
            last === SPECIAL_GROUPS.UNGROUPED;
        const isV2PromotedCharDefault =
            finalOrder.length >= 3 &&
            finalOrder[0] === SPECIAL_GROUPS.CHARACTER &&
            finalOrder[finalOrder.length - 1] === SPECIAL_GROUPS.UNGROUPED &&
            finalOrder.slice(1, -1).every((id) => customSet.has(id));

        if (isV2TrailingDefault || isV1TrailingDefault || isV2PromotedCharDefault) {
            const customInOrder = finalOrder.filter((id) => customSet.has(id));
            finalOrder = [SPECIAL_GROUPS.CHARACTER, SPECIAL_GROUPS.UNGROUPED, ...customInOrder];
        }
    }

    const finalSeen = new Set(finalOrder);
    const missingCustom = merged.groups.map((g) => g.id).filter((id) => !finalSeen.has(id));
    if (missingCustom.length > 0) {
        finalOrder.push(...missingCustom);
    }

    merged.sectionOrderVersion = SECTION_ORDER_VERSION;
    merged.sectionOrder = finalOrder;

    // Normalize per-selector custom hidden group lists (defaulting smoothly from legacy `hideCharBooksByDefault`).
    // Follow is opt-in so every legacy profile remains independent until the user enables it.
    merged.editorHiddenGroupsFollowGlobal = source.editorHiddenGroupsFollowGlobal === true;
    const defaultHiddenList = merged.hideCharBooksByDefault ? [SPECIAL_GROUPS.CHARACTER] : [];
    for (const key of ['globalHiddenGroupIds', 'editorHiddenGroupIds']) {
        const rawList = Object.hasOwn(source, key) ? source[key] : defaultHiddenList;
        merged[key] = Array.isArray(rawList)
            ? [...new Set(rawList.filter((id) => typeof id === 'string' && allowedSectionIds.has(id)))]
            : [...defaultHiddenList];
    }

    const cleanedBookOrders = {};
    for (const [gid, arr] of Object.entries(merged.bookOrders || {})) {
        if (!allowedSectionIds.has(gid) || !Array.isArray(arr)) continue;
        const cleanArr = [...new Set(arr.map((n) => String(n ?? '').trim()).filter(Boolean))];
        if (cleanArr.length > 0) {
            cleanedBookOrders[gid] = cleanArr;
        }
    }
    merged.bookOrders = cleanedBookOrders;

    return merged;
}

/**
 * 「角色世界书」是否被排除列表挡掉（全局激活框 或 编辑下拉框，任一命中即算排除）。
 *
 * 这是**唯一口径**：原生下拉框是按 `globalHiddenGroupIds` / `editorHiddenGroupIds` 过滤的，
 * 而 `showCharBooks` 只影响面板分类；两者长期各说各话就会出现
 * "排除里已经显示角色书、下拉框旁边的小人却还是划掉的"这种自相矛盾。
 *
 * @param {Record<string, any> | null | undefined} settings
 * @returns {boolean}
 */
/**
 * 「全部」视图默认展开的分组数（0 = 不限）。数字之外的取值一律回落到 3。
 * 与折叠记忆是两回事：这里只决定"默认展开到第几组"，用户点开仍走 dropdownCollapsed。
 */
/**
 * 「全部」视图默认展开的分组数（0 = 不限）。
 *
 * 默认 `auto`：**手机 7 行、电脑 8 行**（R16；其余靠滚动）。
 * 用户在设置里选了具体数字就按用户的选择走。
 */
export function allGroupsExpandLimit(settings, { mobile = false, tablet = false } = {}) {
    // R16：手机 7 行、桌面 8 行；平板按桌面。
    const fallback = (mobile && !tablet) ? 7 : 8;
    const raw = settings?.allGroupsExpandLimit;
    if (raw === undefined || raw === null || raw === '' || raw === 'auto') return fallback;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0) return fallback;
    return Math.round(num);
}

export function getEffectiveHiddenGroupIds(settings, scope = 'editor') {
    const fallback = settings?.hideCharBooksByDefault !== false ? [SPECIAL_GROUPS.CHARACTER] : [];
    const global = Array.isArray(settings?.globalHiddenGroupIds) ? settings.globalHiddenGroupIds : fallback;
    if (scope === 'global' || (scope === 'editor' && settings?.editorHiddenGroupsFollowGlobal === true)) return [...global];
    const editor = Array.isArray(settings?.editorHiddenGroupIds) ? settings.editorHiddenGroupIds : fallback;
    return [...editor];
}

export function shouldRevealAllExcludedGroups(settings, scope = 'editor') {
    // WHY: Follow mode makes the global exclusion list authoritative for both selectors; the legacy reveal-all flag must not mask it.
    void scope;
    return Boolean(settings?.showCharBooks)
        && settings?.editorHiddenGroupsFollowGlobal !== true;
}

export function isCharBooksExcluded(settings) {
    return getEffectiveHiddenGroupIds(settings, 'global').includes(SPECIAL_GROUPS.CHARACTER)
        || getEffectiveHiddenGroupIds(settings, 'editor').includes(SPECIAL_GROUPS.CHARACTER);
}

/**
 * 把 `showCharBooks` / `hideCharBooksByDefault` 从排除列表推导回来。
 *
 * 排除 UI（快捷弹层的胶囊、设置面板的胶囊、以及"全部显示/反选/仅排除角色书"这类预设）
 * 改的都是列表 —— 改完必须回调这个函数，小人图标与面板才会跟着变。
 *
 * @param {Record<string, any> | null | undefined} settings
 * @returns {boolean} 角色书是否处于"显示"状态
 */
export function syncCharBooksVisibilityFromExclusions(settings) {
    if (!settings || typeof settings !== 'object') return false;
    const excluded = isCharBooksExcluded(settings);
    settings.showCharBooks = !excluded;
    settings.hideCharBooksByDefault = excluded;
    return !excluded;
}

/**
 * 把「角色世界书」从两个排除列表里加进去 / 拿掉（小人图标的点击就是整体开关）。
 *
 * @param {Record<string, any>} settings
 * @param {boolean} visible true = 两个下拉都显示角色书
 */
export function setCharBooksExcluded(settings, excluded) {
    if (!settings || typeof settings !== 'object') return;
    // WHY: Follow mode treats the editor list as a preserved recovery snapshot, so shared character visibility edits only the live global list.
    const keys = settings.editorHiddenGroupsFollowGlobal === true
        ? ['globalHiddenGroupIds']
        : ['globalHiddenGroupIds', 'editorHiddenGroupIds'];
    for (const key of keys) {
        const list = Array.isArray(settings[key]) ? [...settings[key]] : [];
        const at = list.indexOf(SPECIAL_GROUPS.CHARACTER);
        if (excluded) {
            if (at < 0) list.unshift(SPECIAL_GROUPS.CHARACTER);
        } else if (at >= 0) {
            list.splice(at, 1);
        }
        settings[key] = list;
    }
    syncCharBooksVisibilityFromExclusions(settings);
}

/**
 * Reorder a section ID up (-1) or down (+1) in `settings.sectionOrder`,
 * keeping `settings.groups` order synchronized for custom groups.
 * When `visibleSectionIds` is supplied, moves 1 step in the visible list
 * (skipping hidden sections such as `__char__` or `__ungrouped__`).
 *
 * @param {Record<string, any>} settings
 * @param {string} sectionId
 * @param {-1 | 1} delta
 * @param {string[] | null} [visibleSectionIds=null]
 * @returns {boolean}
 */

export function moveSectionOrder(settings, sectionId, delta, visibleSectionIds = null) {
    if (!settings || !sectionId || (delta !== -1 && delta !== 1)) return false;
    const normalized = normalizeSettings(settings);
    const order = [...normalized.sectionOrder];

    if (Array.isArray(visibleSectionIds)) {
        const orderSet = new Set(order);
        const visible = [];
        const seenVis = new Set();
        for (const rawId of visibleSectionIds) {
            const id = String(rawId ?? '').trim();
            if (id && orderSet.has(id) && !seenVis.has(id)) {
                seenVis.add(id);
                visible.push(id);
            }
        }
        const visIdx = visible.indexOf(sectionId);
        const targetVisIdx = visIdx + delta;
        if (visIdx < 0 || targetVisIdx < 0 || targetVisIdx >= visible.length) return false;
        const targetId = visible[targetVisIdx];
        const fromIdx = order.indexOf(sectionId);
        if (fromIdx < 0) return false;
        order.splice(fromIdx, 1);
        const newTargetIdx = order.indexOf(targetId);
        if (newTargetIdx < 0) return false;
        const insertIdx = delta > 0 ? newTargetIdx + 1 : newTargetIdx;
        order.splice(insertIdx, 0, sectionId);
    } else {
        const idx = order.indexOf(sectionId);
        const targetIdx = idx + delta;
        if (idx < 0 || targetIdx < 0 || targetIdx >= order.length) return false;
        [order[idx], order[targetIdx]] = [order[targetIdx], order[idx]];
    }

    settings.sectionOrder = order;

    // Keep custom groups array in the same relative order
    const groupById = new Map((settings.groups || []).map((g) => [g.id, g]));
    settings.groups = order.filter((id) => groupById.has(id)).map((id) => groupById.get(id));
    return true;
}

/**
 * Compute visible move-up / move-down boundary flags for an ordered list of
 * currently displayed section IDs so disabled states always match visible rows.
 * @param {string[]} [visibleSectionIds=[]]
 * @returns {Map<string, { index: number, canMoveUp: boolean, canMoveDown: boolean }>}
 */

export function getVisibleSectionMoveBounds(visibleSectionIds = []) {
    const clean = [];
    const seen = new Set();
    for (const raw of visibleSectionIds || []) {
        const id = String(raw ?? '').trim();
        if (id && !seen.has(id)) {
            seen.add(id);
            clean.push(id);
        }
    }
    const bounds = new Map();
    clean.forEach((id, index) => {
        bounds.set(id, {
            index,
            canMoveUp: index > 0,
            canMoveDown: index < clean.length - 1,
        });
    });
    return bounds;
}

/**
 * Promote a section ID to the very first slot of `settings.sectionOrder`
 * (e.g. bringing `角色世界书` to the top whenever the user toggles it ON).
 * @param {Record<string, any>} settings
 * @param {string} sectionId
 */

export function promoteSectionToTop(settings, sectionId) {
    const normalized = normalizeSettings(settings);
    const nextOrder = [sectionId, ...normalized.sectionOrder.filter((id) => id !== sectionId)];
    settings.sectionOrder = nextOrder;
    const groupById = new Map((settings.groups || []).map((g) => [g.id, g]));
    settings.groups = nextOrder.filter((id) => groupById.has(id)).map((id) => groupById.get(id));
}

/**
 * Reorder a section ID by dragging it before or after a target section ID,
 * keeping `settings.groups` order synchronized for custom groups.
 * @param {Record<string, any>} settings
 * @param {string} draggedId
 * @param {string} targetId
 * @param {'before' | 'after'} [position='before']
 * @returns {boolean}
 */

export function reorderSection(settings, draggedId, targetId, position = 'before') {
    if (!draggedId || !targetId || draggedId === targetId) return false;
    const normalized = normalizeSettings(settings);
    const order = [...normalized.sectionOrder];
    const fromIdx = order.indexOf(draggedId);
    const rawTargetIdx = order.indexOf(targetId);
    if (fromIdx < 0 || rawTargetIdx < 0) return false;

    order.splice(fromIdx, 1);
    const targetIdx = order.indexOf(targetId);
    const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
    order.splice(insertIdx, 0, draggedId);

    const unchanged = order.every((id, i) => id === normalized.sectionOrder[i]);
    if (unchanged) return false;

    settings.sectionOrder = order;
    const groupById = new Map((settings.groups || []).map((g) => [g.id, g]));
    settings.groups = order.filter((id) => groupById.has(id)).map((id) => groupById.get(id));
    return true;
}

/**
 * Reorder a worldbook within a group (`settings.bookOrders[groupId]`),
 * seeding from `currentOrderedNames` when no custom order exists yet.
 *
 * @param {Record<string, any>} settings
 * @param {string} groupId
 * @param {string} draggedBookName
 * @param {string} targetBookName
 * @param {'before' | 'after'} [position='before']
 * @param {string[] | null} [currentOrderedNames=null]
 * @returns {boolean}
 */

export function reorderBookInGroup(
    settings,
    groupId,
    draggedBookName,
    targetBookName,
    position = 'before',
    currentOrderedNames = null,
) {
    const cleanGid = String(groupId ?? '').trim();
    const cleanDragged = String(draggedBookName ?? '').trim();
    const cleanTarget = String(targetBookName ?? '').trim();
    if (!settings || !cleanGid || !cleanDragged || !cleanTarget || cleanDragged === cleanTarget) {
        return false;
    }

    if (!settings.bookOrders || typeof settings.bookOrders !== 'object' || Array.isArray(settings.bookOrders)) {
        settings.bookOrders = {};
    }

    const existing = Array.isArray(settings.bookOrders[cleanGid])
        ? [...new Set(settings.bookOrders[cleanGid].map((n) => String(n ?? '').trim()).filter(Boolean))]
        : [];
    const baseSet = new Set(existing);
    const seed = Array.isArray(currentOrderedNames)
        ? currentOrderedNames.map((n) => String(n ?? '').trim()).filter(Boolean)
        : [];
    const order = [...existing];
    for (const name of seed) {
        if (!baseSet.has(name)) {
            baseSet.add(name);
            order.push(name);
        }
    }
    if (!baseSet.has(cleanDragged)) {
        baseSet.add(cleanDragged);
        order.push(cleanDragged);
    }
    if (!baseSet.has(cleanTarget)) {
        baseSet.add(cleanTarget);
        order.push(cleanTarget);
    }

    const prevSnapshot = [...order];
    const fromIdx = order.indexOf(cleanDragged);
    if (fromIdx < 0) return false;
    order.splice(fromIdx, 1);
    const targetIdx = order.indexOf(cleanTarget);
    if (targetIdx < 0) return false;
    const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
    order.splice(insertIdx, 0, cleanDragged);

    const unchanged = order.length === prevSnapshot.length && order.every((n, i) => n === prevSnapshot[i]);
    if (unchanged) return false;

    for (const [otherGid, list] of Object.entries(settings.bookOrders)) {
        if (otherGid === cleanGid || !Array.isArray(list)) continue;
        const filtered = list.filter((n) => String(n ?? '').trim() !== cleanDragged);
        if (filtered.length !== list.length) {
            if (filtered.length > 0) settings.bookOrders[otherGid] = filtered;
            else delete settings.bookOrders[otherGid];
        }
    }

    settings.bookOrders[cleanGid] = order;
    return true;
}


export function normalizeImportOrganize(raw, groups = []) {
    const ids = new Set(groups.map((group) => group.id));
    const seen = new Set();
    const rules = [];
    for (const rule of Array.isArray(raw?.rules) ? raw.rules : []) {
        const keyword = typeof rule?.keyword === 'string' ? rule.keyword.trim().slice(0, 100) : '';
        if (!keyword || !ids.has(rule.groupId)) continue;
        const key = keyword.normalize('NFKC').toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        rules.push({ keyword, groupId: rule.groupId });
        if (rules.length >= 100) break;
    }
    return {
        sensitivePromptSeen: raw?.sensitivePromptSeen === true,
        sensitiveGroupId: ids.has(raw?.sensitiveGroupId) ? raw.sensitiveGroupId : '',
        rules,
    };
}

/**
 * Append a new custom group after existing sections in chronological creation order.
 * @param {Record<string, any>} settings
 * @param {{ name: string, color?: string }} input
 */

export function addCustomGroup(settings, { name, color }) {
    const normalized = normalizeSettings(settings);
    const group = {
        id: createGroupId(normalized.groups),
        name: String(name || '').trim() || '未命名分组',
        color: color || GROUP_COLOR_PALETTE[normalized.groups.length % GROUP_COLOR_PALETTE.length],
        collapsed: false,
    };
    settings.groups = [...normalized.groups, group];
    const nextOrder = normalized.sectionOrder.filter((id) => id !== group.id);
    nextOrder.push(group.id);
    settings.sectionOrder = nextOrder;
    return group;
}

/**
 * Reorder sections for external SillyTavern dropdowns/popovers so `未分组`
 * (`SPECIAL_GROUPS.UNGROUPED`) is always placed last (after custom groups),
 * without mutating the input array.
 * @param {Array<any>} [orderedSections=[]]
 * @returns {Array<any>}
 */

export function orderSectionsForExternalDropdown(orderedSections = []) {
    if (!Array.isArray(orderedSections) || orderedSections.length === 0) return [];
    const rest = [];
    const ungrouped = [];
    for (const sec of orderedSections) {
        if (!sec) continue;
        const isUngrouped = typeof sec === 'string'
            ? sec === SPECIAL_GROUPS.UNGROUPED
            : (sec.id === SPECIAL_GROUPS.UNGROUPED || sec.kind === 'ungrouped');
        if (isUngrouped) ungrouped.push(sec);
        else rest.push(sec);
    }
    return [...rest, ...ungrouped];
}

/**
 * Generate a collision-free custom group ID.
 * @param {Array<{ id: string }>} existingGroups
 * @returns {string}
 */


/**
 * 组合名建议：默认取已选书名的前几个字（两本用 + 连接，更多标 等N本）；
 * 一本都没有时退回序号（1、2、3…）；撞名时补（2）（3）…
 * @param {Iterable<string>} books
 * @param {Array<{ name?: string }>} presets
 * @returns {string}
 */
export function suggestGlobalComboName(books, presets = []) {
    const list = [...(books || [])].map((name) => String(name || '').trim()).filter(Boolean);
    const existing = new Set((Array.isArray(presets) ? presets : []).map((item) => String(item?.name || '')));
    const unique = (base) => {
        if (!existing.has(base)) return base;
        let index = 2;
        while (existing.has(`${base}（${index}）`)) index += 1;
        return `${base}（${index}）`;
    };
    if (list.length === 0) {
        let index = (Array.isArray(presets) ? presets.length : 0) + 1;
        while (existing.has(String(index))) index += 1;
        return String(index);
    }
    const prefix = (name) => String(name).replace(/\.[a-z0-9]+$/i, '').slice(0, 4);
    const head = list.slice(0, 2).map(prefix).join('+');
    return unique(list.length > 2 ? `${head} 等${list.length}本` : head);
}
