/**
 * Lazy-loaded AI Stitch Assistant & Local Variable/Syntax Audit modal (`src/panel-stitch-ai.js`).
 * Reuses Organize AI API settings (`apiProvider` / `apiChannels` / host API) + Copy/Paste JSON fallback.
 * Strictly writes ONLY into Stitch memory drafts via `onApplyActions`; never writes host files directly.
 */

import { createApiChannelId } from './core/classify.js';
import { buildGroupedSectionsForEntries } from './core/stitch.js';
import {
    ENTRY_CATEGORY_HINTS,
    OPTIMIZE_DIRECTIONS,
    TRANSLATE_LANGUAGES,
    isStyleDirection,
    optimizeStyleDirection,
    translateDirection,
    analyzeLocalAudit,
    buildAuditRepairPrompt,
    buildConflictReviewPrompt,
    buildCotAdaptPrompt,
    buildStitchPlacementPrompt,
    buildWriteEntryPrompt,
    describeCotStructure,
    extractActiveTargetContext,
    parseStitchAiResponse,
} from './core/stitch-ai.js';
import {
    callCustomApiForOrganize,
    callHostAiForOrganize,
    fetchCustomApiModels,
    showToast,
} from './host.js';
import { wboIcon } from './icons.js';
import { closeSubModal, createSubModal, esc } from './panel-window.js';

const ENTRY_CATEGORIES = [
    { id: 'rule', label: '核心规则' },
    { id: 'cot_phase', label: '思维链节点' },
    { id: 'style', label: '文风与语体' },
    { id: 'plot', label: '剧情与互动' },
    { id: 'utility', label: '功能组件' },
    { id: 'worldbook', label: '世界书设定' },
    { id: 'free', label: '自由/自定义' },
];

const NOTE_EXAMPLES = {
    cot: ['并入现有最贴近的思考节点', '新建独立节点，贴合分组顺序', '只做精简，不改思维链结构'],
    placement: ['放在核心规则之后', '归入文风分组', '尽量靠前注入'],
    audit: ['只修标签闭合，别改语义', '保留原有变量名', '允许合并同名重复条目'],
    optimize: ['只精简不改语义', '去掉绝对化禁令', '合并组内重复条目', '贴合目标平均篇幅'],
};

export function openStitchAiModal({
    initialTab = 'write',
    getSidesState,
    getSettings,
    saveSettings,
    onApplyActions,
    onJumpToEntry,
    onLoadSide,
    onClose,
} = {}) {
    const sides0 = getSidesState?.() || {};
    const isWritableTarget = (s) => Boolean(s && s.name && (s.kind === 'worldbook' || s.kind === 'preset') && !s.isVirtual);
    const defaultTargetSide = isWritableTarget(sides0.right)
        ? (isWritableTarget(sides0.left) && sides0.left.kind === 'preset' && sides0.right.kind !== 'preset' ? 'left' : 'right')
        : (isWritableTarget(sides0.left) ? 'left' : 'right');

    const settings0 = getSettings?.() || {};
    const channels0 = Array.isArray(settings0.apiChannels) ? settings0.apiChannels : [];
    const activeCh0 = channels0.find((c) => c.id === settings0.activeApiChannelId) || channels0[0] || null;
    const initChannelVal = settings0.apiProvider === 'host'
        ? 'host'
        : (activeCh0 ? `custom:${activeCh0.id}` : 'custom:__none__');

    const state = {
        tab: ['write', 'cot', 'placement', 'audit'].includes(initialTab) ? initialTab : 'write',
        targetSide: defaultTargetSide,
        candidateSourceSide: defaultTargetSide === 'right' ? 'left' : 'right',
        selectedCandidateUids: new Set(),
        selectedOptimizeUids: new Set(),
        selectedAuditIssueIds: new Set(),
        userNote: '',
        category: 'free',
        requirement: '',
        preferDisableOriginal: true,
        writeMode: 'create',
        directions: new Set(),
        customDirectionDraft: '',
        showCustomDirection: false,
        showTranslatePicker: false,
        referenceChat: '',
        cotPastedText: '',
        optSearch: '',
        auditIntent: 'repair',
        selectedChannelVal: initChannelVal,
        apiCfgEditId: activeCh0 ? activeCh0.id : '',
        apiCfgName: activeCh0?.name || '',
        apiCfgUrl: activeCh0?.baseUrl || 'https://api.openai.com/v1',
        apiCfgKey: activeCh0?.apiKey || '',
        apiCfgModel: activeCh0?.model || '',
        apiCfgShowKey: false,
        apiCfgModels: [],
        apiCfgBusy: false,
        apiCfgStatus: '',
        apiCfgError: false,
        showManualBox: false,
        manualJsonText: '',
        candSearch: '',
        candCollapsed: new Map(),
        bookPickKind: {}, // side -> 'worldbook' | 'preset'（每栏各自记住当前浏览类型）
        bookPickOpen: null, // 当前展开选书下拉的 side（'left' | 'right' | null）
        bookPickGroup: {}, // side -> 世界书分组 id（'__all__' 为全部）
        bookGroupCollapsed: new Map(), // 世界书分组 id -> true（折叠）
        lastCodeMap: null,
        busy: false,
        statusMsg: '',
        statusError: false,
        result: null, // { summary, actions, checked:Set<number> }
    };

    /** Standalone API config dialog (opened from the title chip). */
    let apiCfgModalRef = null;

    // Pre-select opposite pane checked entries (if user already checked rows)
    const initCandSideInfo = sides0[state.candidateSourceSide];
    if (Array.isArray(initCandSideInfo?.selectedUids) && initCandSideInfo.selectedUids.length > 0) {
        for (const u of initCandSideInfo.selectedUids) state.selectedCandidateUids.add(String(u));
    }

    let disposed = false;
    let activeAbort = null;
    let overlayRef = null;

    const cleanup = () => {
        if (disposed) return;
        disposed = true;
        if (activeAbort) {
            try { activeAbort.abort(); } catch { /* ignore */ }
            activeAbort = null;
        }
        onClose?.();
    };

    const created = createSubModal('AI 辅助缝合', '<div class="wbo-stai-root" data-stai-root></div>', {
        pinnedLayout: true,
        stack: true,
        floating: true,
        windowClass: 'wbo-stitch-ai-modal',
        onCleanup: cleanup,
    });
    if (!created?.modal) {
        cleanup();
        return null;
    }
    overlayRef = created.overlay;
    const modal = created.modal;
    const root = modal.querySelector('[data-stai-root]');

    // WHY: the API config entry belongs next to the window title — cramming it into the tab toolbar made
    // a second row of chips of unclear meaning. It stays a plain chip on the title line.
    const headerCfgBtn = document.createElement('button');
    headerCfgBtn.type = 'button';
    headerCfgBtn.className = 'wbo-stitch-chip-btn wbo-stai-header-cfg';
    headerCfgBtn.setAttribute('data-stai-api-cfg-toggle', '');
    headerCfgBtn.innerHTML = '<span class="wbo-stai-header-cfg-label">API 配置</span>';
    modal.querySelector('.wbo-modal-title')?.insertAdjacentElement('afterend', headerCfgBtn);
    headerCfgBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openApiCfgModal();
    });

    // WHY: the interface picker belongs to the window, not to each tab — one select on the title line
    // replaces the same 「AI 接口」 row repeated inside all four tab bodies.
    const headerApiSel = document.createElement('select');
    headerApiSel.className = 'wbo-select wbo-stitch-policy-select wbo-stai-header-select';
    headerApiSel.setAttribute('data-stai-channel', '');
    headerApiSel.setAttribute('aria-label', 'AI 接口');
    headerCfgBtn.insertAdjacentElement('afterend', headerApiSel);

    const syncHeaderApiSelect = () => {
        const settings = getSettings?.() || {};
        const chs = Array.isArray(settings.apiChannels) ? settings.apiChannels : [];
        const items = [];
        if (chs.length === 0) {
            items.push({ value: 'custom:__none__', label: '自定义 API', tip: '自定义 API（未配置，点「API 配置」填写）' });
        } else {
            for (const c of chs) {
                items.push({
                    value: `custom:${c.id}`,
                    label: c.name || '自定义通道',
                    tip: `${c.name || '自定义通道'}${c.model ? ` · ${c.model}` : ''}`,
                });
            }
        }
        items.push({ value: 'host', label: '酒馆当前 API', tip: '酒馆当前 API（备用）' });
        const known = items.some((i) => i.value === state.selectedChannelVal)
            ? state.selectedChannelVal
            : items[0].value;
        state.selectedChannelVal = known;
        headerApiSel.innerHTML = items
            .map((i) => `<option value="${esc(i.value)}"${i.value === known ? ' selected' : ''}>${esc(i.label)}</option>`)
            .join('');
        const hit = items.find((i) => i.value === known);
        headerApiSel.title = `AI 接口：${hit?.tip || hit?.label || ''}`;
    };

    const syncHeaderCfgBtn = () => {
        const isOpen = Boolean(apiCfgModalRef?.bodyEl?.isConnected);
        headerCfgBtn.classList.toggle('is-active', isOpen);
        headerCfgBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        headerCfgBtn.title = isOpen ? 'API 配置已打开' : '编辑自定义 API';
    };

    const getTargetInfo = () => {
        const sides = getSidesState?.() || {};
        return { sides, target: sides[state.targetSide] || {}, otherSide: state.targetSide === 'left' ? 'right' : 'left' };
    };

    const resolveApiMode = () => {
        const s = getSettings?.() || {};
        const val = state.selectedChannelVal;
        if (val.startsWith('custom:')) {
            const id = val.slice(7);
            const ch = (s.apiChannels || []).find((c) => c.id === id);
            if (ch?.baseUrl && ch?.model) return { kind: 'custom', channel: ch };
        }
        return { kind: 'host' };
    };

    const invokeAiWithCurrentChannel = async (prompts) => {
        activeAbort?.abort();
        const controller = new AbortController();
        activeAbort = controller;
        const api = resolveApiMode();
        try {
            if (api.kind === 'custom') {
                return await callCustomApiForOrganize({
                    baseUrl: api.channel.baseUrl,
                    apiKey: api.channel.apiKey || '',
                    model: api.channel.model,
                    systemPrompt: prompts.systemPrompt,
                    userPrompt: prompts.userPrompt,
                    signal: controller.signal,
                });
            }
            return await callHostAiForOrganize(prompts);
        } finally {
            if (activeAbort === controller) activeAbort = null;
        }
    };

    const buildPromptsForActiveTab = (intent = 'repair') => {
        const { sides, target } = getTargetInfo();
        if (!isWritableTarget(target)) {
            return { error: '当前目标栏未打开可写世界书或预设（收藏库和临时 JSON 只读）' };
        }
        const targetContext = extractActiveTargetContext({
            kind: target.kind,
            name: target.name,
            items: target.items || [],
            groupConfig: target.groupConfig || null,
        });

        if (state.tab === 'placement' || state.tab === 'cot') {
            const srcInfo = sides[state.candidateSourceSide] || {};
            const allCands = Array.isArray(srcInfo.items) ? srcInfo.items : [];
            const picked = allCands.filter((e) => state.selectedCandidateUids.has(String(e.uid)));
            const pasted = state.tab === 'cot' ? String(state.cotPastedText || '').trim() : '';
            if (picked.length === 0 && !pasted) {
                return { error: state.tab === 'cot' ? '请勾选至少 1 条来源条目，或直接粘贴来源内容' : '请先勾选至少 1 条来源条目' };
            }
            const limited = picked.slice(0, 12);
            const prompts = state.tab === 'cot'
                ? buildCotAdaptPrompt({ targetContext, sourceEntries: limited, userNote: state.userNote, pastedSources: pasted })
                : buildStitchPlacementPrompt({ targetContext, candidateEntries: limited, userNote: state.userNote });
            return { prompts, targetContext };
        }

        if (state.tab === 'write') {
            if (state.writeMode === 'optimize') {
                const ownEntries = (Array.isArray(target.items) ? target.items : []).filter((e) => !e.marker);
                const picked = ownEntries.filter((e) => state.selectedOptimizeUids.has(String(e.uid)));
                if (picked.length === 0) {
                    return { error: '请先勾选至少 1 条要优化的现有条目' };
                }
                return {
                    prompts: buildWriteEntryPrompt({
                        targetContext,
                        category: state.category,
                        requirement: state.requirement,
                        preferDisableOriginal: state.preferDisableOriginal,
                        mode: 'optimize',
                        optimizeEntries: picked.slice(0, 8),
                        directions: [...state.directions],
                        referenceChat: state.referenceChat,
                    }),
                    targetContext,
                };
            }
            if (!String(state.requirement || '').trim()) {
                return { error: '请填写需要 AI 编写的规则或条目需求' };
            }
            return {
                prompts: buildWriteEntryPrompt({
                    targetContext,
                    category: state.category,
                    requirement: state.requirement,
                    preferDisableOriginal: state.preferDisableOriginal,
                    mode: 'create',
                }),
                targetContext,
            };
        }

        if (state.tab === 'audit') {
            if (intent === 'conflict') {
                if (targetContext.activeCount === 0) {
                    return { error: '当前生效条目为 0，无法做查重与冲突审查' };
                }
                return {
                    prompts: buildConflictReviewPrompt({
                        targetContext,
                        activeEntries: targetContext.activeEntries,
                        userNote: state.userNote,
                    }),
                    targetContext,
                };
            }
            const audit = analyzeLocalAudit({
                kind: target.kind,
                name: target.name,
                items: target.items || [],
                groupConfig: target.groupConfig || null,
                syntaxMap: target.syntax || null,
            });
            const selectedIssues = state.selectedAuditIssueIds.size > 0
                ? audit.issues.filter((it) => state.selectedAuditIssueIds.has(it.id))
                : audit.issues.slice(0, 10);
            if (selectedIssues.length === 0) {
                return { error: '当前未发现或未勾选需要 AI 修复的问题，可改用「AI 查重与冲突审查」' };
            }
            const uidSet = new Set(selectedIssues.map((it) => String(it.uid || '')).filter(Boolean));
            const affectedEntries = targetContext.allEntries.filter((e) => uidSet.has(String(e.uid))).slice(0, 8);
            return {
                prompts: buildAuditRepairPrompt({
                    targetContext,
                    selectedIssues: selectedIssues.slice(0, 12),
                    affectedEntries,
                    userNote: state.userNote,
                }),
                targetContext,
            };
        }

        return { error: '未知模式' };
    };

    const runAiGeneration = async ({ copyOnly = false, intent = 'repair' } = {}) => {
        if (state.busy || disposed) return;
        const built = buildPromptsForActiveTab(intent);
        if (built.error) {
            state.statusMsg = built.error;
            state.statusError = true;
            render();
            return;
        }
        const { prompts, targetContext } = built;
        state.lastCodeMap = targetContext?.codeMap || null;
        if (copyOnly) {
            const full = `${prompts.systemPrompt}\n\n---\n\n${prompts.userPrompt}`;
            state.showManualBox = true;
            state.manualJsonText = '';
            try {
                await navigator.clipboard?.writeText(full);
                state.statusMsg = '已复制提示词，请将外部 AI 返回的 JSON 粘贴到下方后点击「解析预览」';
                state.statusError = false;
            } catch {
                state.manualJsonText = full;
                state.statusMsg = '剪贴板不可用，已把提示词填入下方文本框供手动复制';
                state.statusError = false;
            }
            render();
            return;
        }

        if (state.selectedChannelVal !== 'host' && resolveApiMode().kind !== 'custom') {
            openApiCfgModal();
            state.statusMsg = '当前默认使用自定义 API，请先填写并保存 Base URL 与模型（或改选酒馆当前 API）';
            state.statusError = true;
            render();
            return;
        }

        state.busy = true;
        state.statusMsg = '正在调用 AI 分析与生成建议...';
        state.statusError = false;
        render();
        try {
            const raw = await invokeAiWithCurrentChannel(prompts);
            if (disposed) return;
            const parsed = parseStitchAiResponse(raw, { codeMap: state.lastCodeMap, allowEmpty: intent === 'conflict' });
            if (!parsed.ok) {
                state.statusMsg = parsed.error || '解析 AI 返回失败';
                state.statusError = true;
                state.showManualBox = true;
                state.manualJsonText = String(raw ?? '');
            } else if (parsed.actions.length === 0) {
                state.result = null;
                state.statusMsg = parsed.summary || '未发现跨条冲突或重复冗余';
                state.statusError = false;
            } else {
                state.result = {
                    summary: parsed.summary,
                    actions: parsed.actions,
                    checked: new Set(parsed.actions.map((_, idx) => idx)),
                };
                state.statusMsg = parsed.summary || `已生成 ${parsed.actions.length} 条建议，请核对后应用到草稿`;
                state.statusError = false;
            }
        } catch (err) {
            if (disposed || err?.name === 'AbortError') return;
            state.statusMsg = `AI 调用失败：${err?.message || err}`;
            state.statusError = true;
        } finally {
            state.busy = false;
            if (!disposed) render();
        }
    };

    const parseManualResponse = () => {
        let codeMap = state.lastCodeMap;
        if (!codeMap) {
            const { target } = getTargetInfo();
            if (target?.name) {
                codeMap = extractActiveTargetContext({
                    kind: target.kind,
                    name: target.name,
                    items: target.items || [],
                    groupConfig: target.groupConfig || null,
                })?.codeMap || null;
            }
        }
        const parsed = parseStitchAiResponse(state.manualJsonText, { codeMap, allowEmpty: state.tab === 'audit' && state.auditIntent === 'conflict' });
        if (!parsed.ok) {
            state.statusMsg = parsed.error || 'JSON 解析失败';
            state.statusError = true;
            render();
            return;
        }
        if (parsed.actions.length === 0) {
            state.result = null;
            state.statusMsg = parsed.summary || '未发现跨条冲突或重复冗余';
            state.statusError = false;
            render();
            return;
        }
        state.result = {
            summary: parsed.summary,
            actions: parsed.actions,
            checked: new Set(parsed.actions.map((_, idx) => idx)),
        };
        state.statusMsg = parsed.summary || `已解析 ${parsed.actions.length} 条建议`;
        state.statusError = false;
        render();
    };

    const applyCheckedActions = async () => {
        if (!state.result || state.busy || disposed) return;
        const chosen = state.result.actions.filter((_, idx) => state.result.checked.has(idx));
        if (chosen.length === 0) {
            showToast('info', '请先勾选要应用到草稿的建议');
            return;
        }
        const res = await onApplyActions?.(state.targetSide, chosen);
        if (disposed) return;
        if (!res?.ok) {
            state.statusMsg = res?.error || '应用到草稿失败';
            state.statusError = true;
            render();
            return;
        }
        showToast('success', res.message || `已将 ${chosen.length} 条 AI 建议写入草稿（可撤回）`);
        state.result = null;
        state.statusMsg = `已写入草稿（${res.appliedCount ?? chosen.length} 项），关闭缝合前请记得点「保存到酒馆」`;
        state.statusError = false;
        render();
    };

    const getSideLabels = () => {
        const isMobile = (globalThis.innerWidth || document.documentElement?.clientWidth || 1024) <= 767;
        return { leftTag: isMobile ? '上栏' : '左栏', rightTag: isMobile ? '下栏' : '右栏' };
    };

    const renderSideBtnHtml = ({ attr, side, tag, name, active, disabled }) => `
        <button type="button" class="wbo-stai-side-btn${active ? ' is-active' : ''}" ${attr}="${side}" ${disabled ? 'disabled' : ''} title="${esc(tag)}${name ? `：${esc(name)}` : '（未选）'}">
            <span class="wbo-stai-side-tag">${tag}</span>
            <span class="wbo-stai-side-name">${esc(name || '未选择')}</span>
        </button>
    `;

    const getCatalog = () => {
        const sides = getSidesState?.() || {};
        const cat = sides.catalog || {};
        const clean = (list) => (Array.isArray(list) ? list.map((n) => String(n ?? '').trim()).filter(Boolean) : []);
        const groups = (Array.isArray(cat.worldGroups) ? cat.worldGroups : [])
            .map((g) => ({
                id: String(g?.id ?? ''),
                name: String(g?.name ?? ''),
                color: String(g?.color ?? ''),
                books: clean(g?.books),
            }))
            .filter((g) => g.name && g.books.length > 0);
        return { worldbooks: clean(cat.worldbooks), presets: clean(cat.presets), worldGroups: groups };
    };

    /**
     * 在 AI 面板里直接换书：用户不必先关掉这个窗、回缝合页选书、再打开。
     * 选中后走 `onLoadSide` 载入该栏（沿用草稿保护与空态规则），随后原地刷新。
     *
     * 结构（与缝合页一致）：世界书 / 预设分成两栏；世界书下拉带插件的分组（可折叠）。
     */
    const renderBookPickHtml = (side, label) => {
        if (typeof onLoadSide !== 'function') return '';
        const sides = getSidesState?.() || {};
        const info = sides[side] || {};
        const loadedKind = info.kind === 'preset' ? 'preset' : (info.kind === 'favorites' ? 'favorites' : 'worldbook');
        const curName = String(info.name || '');
        const curLabel = loadedKind === 'favorites' ? '收藏库' : curName;
        const catalog = getCatalog();

        // 每栏记住自己当前浏览类型，默认跟随已载入类型。
        const browseKind = state.bookPickKind[side] || (loadedKind === 'preset' ? 'preset' : 'worldbook');
        const open = state.bookPickOpen === side;
        const activeKind = browseKind === 'preset' ? 'preset' : 'worldbook';

        // 分组后的世界书：有分组时按分组呈现（含未分组兜底），否则退化为平铺列表。
        const groupedBooks = catalog.worldGroups || [];
        const groupedNames = new Set(groupedBooks.flatMap((g) => g.books));
        const ungroupedBooks = catalog.worldbooks.filter((n) => !groupedNames.has(n));
        const hasGroups = groupedBooks.length > 0;

        const segBtn = (kind, text) => `
            <button type="button" class="wbo-stitch-seg-btn${activeKind === kind ? ' is-active' : ''}" data-stai-book-kind="${esc(side)}" data-kind="${kind}" aria-pressed="${activeKind === kind ? 'true' : 'false'}">${text}</button>
        `;

        const worldBookOption = (name) => {
            const selected = loadedKind === 'worldbook' && name === curName;
            return `<button type="button" class="wbo-stai-book-opt${selected ? ' is-selected' : ''}" data-stai-book-opt="${esc(side)}" data-kind="worldbook" data-name="${esc(name)}" title="${esc(name)}">${esc(name)}</button>`;
        };
        const presetOption = (name) => {
            const selected = loadedKind === 'preset' && name === curName;
            return `<button type="button" class="wbo-stai-book-opt${selected ? ' is-selected' : ''}" data-stai-book-opt="${esc(side)}" data-kind="preset" data-name="${esc(name)}" title="${esc(name)}">${esc(name)}</button>`;
        };

        // 世界书分组列表（可折叠），顶部是「全部 | 分组胶囊」切换条，与主面板一致。
        const allGroups = [
            ...groupedBooks,
            ...(ungroupedBooks.length > 0 ? [{ id: '__ungrouped__', name: '未分组', color: '', books: ungroupedBooks }] : []),
        ];
        const activeGroup = state.bookPickGroup[side] || '__all__';
        const visibleGroups = activeGroup === '__all__'
            ? allGroups
            : allGroups.filter((g) => g.id === activeGroup);

        const pillBtn = (g) => {
            const isAll = g.id === '__all__';
            const label = isAll ? '全部' : g.name;
            const count = isAll ? allGroups.reduce((n, x) => n + x.books.length, 0) : g.books.length;
            const active = activeGroup === g.id;
            return `<button type="button" class="wbo-stai-book-pill${active ? ' is-active' : ''}" data-stai-book-pill="${esc(side)}" data-group="${esc(g.id)}" aria-pressed="${active ? 'true' : 'false'}">${esc(label)}<span class="wbo-stai-book-pill-count">${count}</span></button>`;
        };

        const section = (g) => {
            const collapsed = state.bookGroupCollapsed.has(g.id) ? state.bookGroupCollapsed.get(g.id) : false;
            return `
                <div class="wbo-stai-book-group${collapsed ? ' is-collapsed' : ''}" data-stai-book-group>
                    <button type="button" class="wbo-stai-book-group-head" data-stai-book-group-toggle="${esc(g.id)}" aria-expanded="${collapsed ? 'false' : 'true'}">
                        ${wboIcon(collapsed ? 'chevron-right' : 'chevron-down', 12, { strokeWidth: 2 })}
                        ${g.color ? `<span class="wbo-stai-book-group-dot" style="background:${esc(g.color)}"></span>` : ''}
                        <span class="wbo-stai-book-group-name">${esc(g.name)}</span>
                        <span class="wbo-stai-book-group-count">${g.books.length}</span>
                    </button>
                    ${collapsed ? '' : `<div class="wbo-stai-book-group-body">${g.books.map(worldBookOption).join('')}</div>`}
                </div>
            `;
        };

        const worldBody = hasGroups
            ? `<div class="wbo-stai-book-pillbar" data-stai-book-pillbar="${esc(side)}">${pillBtn({ id: '__all__' })}${allGroups.map(pillBtn).join('')}</div><div class="wbo-stai-book-list wbo-stai-book-groups">${visibleGroups.map(section).join('') || '<div class="wbo-stai-book-empty">暂无世界书</div>'}</div>`
            : `<div class="wbo-stai-book-list">${catalog.worldbooks.map(worldBookOption).join('') || '<div class="wbo-stai-book-empty">暂无世界书</div>'}</div>`;

        const presetBody = `<div class="wbo-stai-book-list">${catalog.presets.map(presetOption).join('') || '<div class="wbo-stai-book-empty">暂无预设</div>'}</div>`;

        const triggerText = curLabel ? `${activeKind === 'preset' ? '预设' : '世界书'} · ${curLabel}` : (activeKind === 'preset' ? '选择预设' : '选择世界书');

        return `
            <div class="wbo-stai-book-row">
                <span class="wbo-stai-field-label">${label}</span>
                <div class="wbo-stai-book-pick" data-stai-book-pick="${esc(side)}">
                    <div class="wbo-stitch-kind-seg" role="group" aria-label="${esc(label)}类型">
                        ${segBtn('worldbook', '世界书')}
                        ${segBtn('preset', '预设')}
                    </div>
                    <button type="button" class="wbo-stitch-preset-trigger${open ? ' is-open' : ''}" data-stai-book-trigger="${esc(side)}" aria-expanded="${open ? 'true' : 'false'}" title="${esc(curLabel || triggerText)}">
                        <span class="wbo-stitch-preset-trigger-text">${esc(triggerText)}</span>
                        ${wboIcon(open ? 'chevron-up' : 'chevron-down', 12, { strokeWidth: 2 })}
                    </button>
                    ${open ? `<div class="wbo-stai-book-popover">${activeKind === 'preset' ? presetBody : worldBody}</div>` : ''}
                </div>
            </div>
        `;
    };

    const renderActionPreviewHtml = (targetContext) => {
        if (!state.result) return '';
        const { actions, checked } = state.result;
        const entryByUid = new Map((targetContext?.allEntries || []).map((e) => [String(e.uid), e]));
        const groupById = new Map((targetContext?.groups || []).map((g) => [String(g.id), g.name]));
        const typeLabel = { create: '新建/插入', patch: '修改正文', move: '调序/归组', toggle: '启停开关' };

        return `
            <div class="wbo-stai-card is-results" data-stai-results>
                <div class="wbo-stai-card-head wbo-stai-results-head">
                    <span class="wbo-stai-card-title">建议预览（共 ${actions.length} 项）</span>
                    <button type="button" class="wbo-stitch-chip-btn is-primary" data-stai-apply ${checked.size === 0 ? 'disabled' : ''}>应用所选到草稿 (${checked.size})</button>
                </div>
                <div class="wbo-stai-results-list">
                    ${actions.map((act, idx) => {
                        const isChecked = checked.has(idx);
                        const anchorEntry = act.insertAfterUid ? entryByUid.get(act.insertAfterUid) : null;
                        const origEntry = act.disableOriginalUid ? entryByUid.get(act.disableOriginalUid) : null;
                        const grpLabel = groupById.get(act.groupId) || act.groupName || '';
                        return `
                            <div class="wbo-stai-action-card" data-stai-action-idx="${idx}">
                                <div class="wbo-stai-action-top">
                                    <label class="wbo-stitch-check-label">
                                        <input type="checkbox" class="wbo-stitch-checkbox" data-stai-act-check="${idx}" ${isChecked ? 'checked' : ''}>
                                        <span class="wbo-stai-badge">${esc(typeLabel[act.type] || act.type)}</span>
                                    </label>
                                    <input type="text" class="wbo-input wbo-stitch-filter-input wbo-stai-title-input" data-stai-act-title="${idx}" value="${esc(act.title || entryByUid.get(act.uid)?.title || '')}" placeholder="条目标题" spellcheck="false" autocomplete="off">
                                </div>
                                <div class="wbo-stai-action-meta">
                                    ${grpLabel ? `<span>分组：<b>${esc(grpLabel)}</b></span>` : ''}
                                    ${anchorEntry ? `<span>插在「${esc(anchorEntry.title)}」后</span>` : ''}
                                    ${act.role ? `<span>role=${esc(act.role)}</span>` : ''}
                                    ${act.position !== undefined ? `<span>pos=${act.position}</span>` : ''}
                                    ${act.depth !== undefined ? `<span>d=${act.depth}</span>` : ''}
                                    ${act.order !== undefined ? `<span>ord=${act.order}</span>` : ''}
                                    ${origEntry ? `<span class="is-warn">关旧原条：「${esc(origEntry.title)}」</span>` : ''}
                                </div>
                                ${act.reason ? `<div class="wbo-stai-action-reason">${esc(act.reason)}</div>` : ''}
                                ${act.content !== undefined ? `<textarea class="wbo-stitch-inline-textarea wbo-stai-action-body" data-stai-act-content="${idx}" spellcheck="false">${esc(act.content)}</textarea>` : ''}
                            </div>
                        `;
                    }).join('')}
                </div>
            </div>
        `;
    };

    const renderAuditTabHtml = (target, audit) => {
        if (!target?.name || !audit) {
            return `
                <div class="wbo-stai-card">
                    <div class="wbo-stai-card-head">
                        <span class="wbo-stai-card-title">本地体检</span>
                        <span class="wbo-stai-card-meta">免 API</span>
                    </div>
                    <div class="wbo-empty-state">请先在对应栏选择世界书或预设</div>
                </div>
            `;
        }
        const sevLabel = { error: '异常', warn: '提醒', info: '提示' };
        const undefinedCount = audit.variableAudit.undefinedReads.length;
        return `
            <div class="wbo-stai-card">
                <div class="wbo-stai-card-head">
                    <span class="wbo-stai-card-title">本地体检概览</span>
                    <span class="wbo-stai-card-meta">免 API · 仅统计生效条目</span>
                </div>
                <div class="wbo-stai-stat-grid">
                    <div class="wbo-stai-stat-tile">
                        <span class="wbo-stai-stat-val">${audit.activeCount}</span>
                        <span class="wbo-stai-stat-label">已生效</span>
                    </div>
                    <div class="wbo-stai-stat-tile">
                        <span class="wbo-stai-stat-val">${audit.inactiveCount}</span>
                        <span class="wbo-stai-stat-label">未生效</span>
                    </div>
                    <div class="wbo-stai-stat-tile${undefinedCount > 0 ? ' is-warn' : ''}">
                        <span class="wbo-stai-stat-val">${audit.variableAudit.reads.length}/${audit.variableAudit.writes.length}</span>
                        <span class="wbo-stai-stat-label">${undefinedCount > 0 ? `变量(读未写 ${undefinedCount})` : '变量 读/写'}</span>
                    </div>
                    <div class="wbo-stai-stat-tile${audit.issues.length > 0 ? ' is-warn' : ''}">
                        <span class="wbo-stai-stat-val">${audit.issues.length}</span>
                        <span class="wbo-stai-stat-label">生效异常</span>
                    </div>
                </div>
                ${audit.disabledSyntaxCount > 0 ? `<div class="wbo-stai-muted-note">另有 ${audit.disabledSyntaxCount} 条已关闭条目存在语法告警，不计入生效体检</div>` : ''}
                ${audit.variableAudit.similarNameHints.length > 0 ? `
                    <div class="wbo-stai-hint-box">疑似变量名拼写差异：${audit.variableAudit.similarNameHints.map((h) => `<span class="wbo-stai-var-chip">${esc(h.readName)}</span> ≈ <span class="wbo-stai-var-chip">${esc(h.suggestedWriteName)}</span>`).join('，')}</div>
                ` : ''}
            </div>
            <div class="wbo-stai-card">
                <div class="wbo-stai-card-head">
                    <span class="wbo-stai-card-title">检测明细</span>
                    <span class="wbo-stai-card-meta">${audit.issues.length > 0 ? `共 ${audit.issues.length} 项` : '全部正常'}</span>
                </div>
                ${audit.issues.length === 0
                    ? '<div class="wbo-stai-empty-note">当前已生效条目未检出标签未闭合、读未写变量或结构异常</div>'
                    : `<div class="wbo-stai-list">
                        ${audit.issues.map((it) => `
                            <div class="wbo-stai-issue-row is-${esc(it.severity)}">
                                <label class="wbo-stai-issue-check">
                                    <input type="checkbox" class="wbo-stitch-checkbox" data-stai-audit-check="${esc(it.id)}" ${state.selectedAuditIssueIds.has(it.id) ? 'checked' : ''}>
                                    <span class="wbo-stai-sev">${sevLabel[it.severity] || '提示'}</span>
                                </label>
                                <div class="wbo-stai-issue-main">
                                    <div class="wbo-stai-issue-title">${esc(it.title || '全局结构')}</div>
                                    <div class="wbo-stai-issue-msg">${esc(it.message)}</div>
                                </div>
                                ${it.uid ? `<button type="button" class="wbo-stitch-chip-btn" data-stai-jump="${esc(state.targetSide)}" data-uid="${esc(it.uid)}">定位</button>` : ''}
                            </div>
                        `).join('')}
                    </div>`}
            </div>
            ${audit.cotCoverage?.hasCot ? (() => {
                const renderCovChips = (list = []) => {
                    if (!Array.isArray(list) || list.length === 0) return '<span class="wbo-stai-muted-note">无</span>';
                    const shown = list.slice(0, 60).map((item) => `<span class="wbo-stai-var-chip">${esc(item.title || '(无标题)')}</span>`).join('');
                    return list.length > 60 ? `${shown}<span class="wbo-stai-muted-note">…等共 ${list.length} 条</span>` : shown;
                };
                return `
                    <details class="wbo-stai-card wbo-stai-var-card">
                        <summary>思维链关联度（变量注入 ${audit.cotCoverage.byVar.length} / 名称提及 ${audit.cotCoverage.byMention.length} / 未点名 ${audit.cotCoverage.unlinked.length}）</summary>
                        <div class="wbo-stai-var-grid">
                            <div class="wbo-stai-var-group">
                                <div class="wbo-stai-var-head">变量直接装配进思维链（${audit.cotCoverage.byVar.length}）</div>
                                <div class="wbo-stai-var-chips">${renderCovChips(audit.cotCoverage.byVar)}</div>
                            </div>
                            <div class="wbo-stai-var-group">
                                <div class="wbo-stai-var-head">思维链正文提及（${audit.cotCoverage.byMention.length}）</div>
                                <div class="wbo-stai-var-chips">${renderCovChips(audit.cotCoverage.byMention)}</div>
                            </div>
                            <div class="wbo-stai-var-group">
                                <div class="wbo-stai-var-head">全局常驻/未在思维链点名（${audit.cotCoverage.unlinked.length}）</div>
                                <div class="wbo-stai-var-chips">${renderCovChips(audit.cotCoverage.unlinked)}</div>
                            </div>
                        </div>
                    </details>
                `;
            })() : ''}
            <details class="wbo-stai-card wbo-stai-var-card">
                <summary>查看变量读写清单（读 ${audit.variableAudit.reads.length} / 写 ${audit.variableAudit.writes.length} / 写了未读 ${audit.variableAudit.unusedWrites.length}）</summary>
                <div class="wbo-stai-var-grid">
                    <div class="wbo-stai-var-group">
                        <div class="wbo-stai-var-head">写入变量（${audit.variableAudit.writes.length}）</div>
                        <div class="wbo-stai-var-chips">${audit.variableAudit.writes.length > 0 ? audit.variableAudit.writes.map((w) => `<span class="wbo-stai-var-chip">${esc(w.name)}</span>`).join('') : '<span class="wbo-stai-muted-note">无</span>'}</div>
                    </div>
                    <div class="wbo-stai-var-group">
                        <div class="wbo-stai-var-head">读取变量（${audit.variableAudit.reads.length}）</div>
                        <div class="wbo-stai-var-chips">${audit.variableAudit.reads.length > 0 ? audit.variableAudit.reads.map((r) => `<span class="wbo-stai-var-chip">${esc(r.name)}</span>`).join('') : '<span class="wbo-stai-muted-note">无</span>'}</div>
                    </div>
                </div>
            </details>
            <div class="wbo-stai-card is-conflict">
                <div class="wbo-stai-card-head">
                    <span class="wbo-stai-card-title">AI 查重与冲突审查</span>
                    <span class="wbo-stai-card-meta">需 API · 0 报错也能用</span>
                </div>
                <div class="wbo-stai-hint-text">只按当前实际生效条目（尊重分组总闸、prompt_order 与条目开关）排查跨条指令冲突、重复冗余与功能重叠；命中的建议可勾选后写入草稿。</div>
                <div class="wbo-stai-card-actions">
                    <button type="button" class="wbo-stitch-chip-btn is-primary" data-stai-conflict-run ${state.busy ? 'disabled' : ''}>${state.busy && state.auditIntent === 'conflict' ? '审查中...' : `AI 查重与冲突审查（${audit.activeCount} 条生效）`}</button>
                </div>
            </div>
            ${renderNoteCardHtml({
                title: 'AI 修复 / 审查补充说明',
                examples: NOTE_EXAMPLES.audit,
                placeholder: '可选：补充说明（例如只修标签闭合、保留某个全局读取）...',
            })}
        `;
    };

    const getPickProfile = (flavor) => {
        const side = flavor === 'opt' ? state.targetSide : state.candidateSourceSide;
        const sides = getSidesState?.() || {};
        const info = sides[side] || {};
        return {
            flavor,
            side,
            info,
            set: flavor === 'opt' ? state.selectedOptimizeUids : state.selectedCandidateUids,
            search: flavor === 'opt' ? state.optSearch : state.candSearch,
            key: `${flavor}:${side}:${String(info?.name || '')}`,
            list: flavor === 'opt' ? 'data-stai-opt-list' : 'data-stai-cand-list',
            clear: flavor === 'opt' ? 'data-stai-opt-clear' : 'data-stai-cand-clear',
            attr: flavor === 'opt'
                ? { check: 'data-stai-opt-check', toggle: 'data-stai-opt-gtoggle', select: 'data-stai-opt-gselect', group: 'data-stai-opt-group', meta: 'data-stai-opt-gmeta' }
                : { check: 'data-stai-cand-check', toggle: 'data-stai-cand-gtoggle', select: 'data-stai-cand-gselect', group: 'data-stai-cand-group', meta: 'data-stai-cand-gmeta' },
        };
    };

    const getPickCollapseSet = (profile, sections = []) => {
        if (!state.candCollapsed.has(profile.key)) {
            const set = new Set();
            if (sections.length >= 4) {
                for (let i = 1; i < sections.length; i += 1) {
                    const sec = sections[i];
                    const hasChecked = (sec.entries || []).some((e) => profile.set.has(String(e.uid)));
                    if (!hasChecked) set.add(sec.id);
                }
            }
            state.candCollapsed.set(profile.key, set);
        }
        return state.candCollapsed.get(profile.key);
    };

    const getGroupedPickModel = (profile) => {
        const nonMarker = (Array.isArray(profile.info?.items) ? profile.info.items : []).filter((e) => !e.marker);
        const q = String(profile.search || '').trim().toLowerCase();
        const sections = buildGroupedSectionsForEntries(nonMarker, profile.info?.groupConfig || null, { hideEmpty: true });
        const hasGroups = Array.isArray(sections) && (sections.length > 1 || (sections.length === 1 && sections[0].id !== '__ungrouped__'));
        if (!hasGroups) {
            const filtered = q
                ? nonMarker.filter((e) => String(e.title || '').toLowerCase().includes(q))
                : nonMarker;
            return { nonMarker, hasGroups: false, q, sections: [], filtered };
        }
        const visibleSections = [];
        for (const sec of sections) {
            const secMatch = q ? sec.name.toLowerCase().includes(q) : true;
            const visibleEntries = !q || secMatch
                ? sec.entries
                : sec.entries.filter((e) => String(e.title || '').toLowerCase().includes(q));
            if (visibleEntries.length === 0) continue;
            visibleSections.push({ ...sec, visibleEntries });
        }
        return { nonMarker, hasGroups: true, q, sections, visibleSections };
    };

    const renderPickRowHtml = (e, profile) => {
        const uid = String(e.uid);
        const checked = profile.set.has(uid);
        const isOff = profile.flavor === 'opt'
            ? Boolean(e.disabled !== undefined ? e.disabled : e.disable)
            : Boolean(e.disabled);
        const badge = profile.flavor === 'opt'
            ? (e.stitchStatus === 'modified' ? '<span class="wbo-stai-badge">有差异</span>' : '')
            : (e.stitchStatus === 'only' ? '<span class="wbo-stai-badge">仅本侧</span>' : (e.stitchStatus === 'modified' ? '<span class="wbo-stai-badge">有差异</span>' : ''));
        return `
            <label class="wbo-stai-cand-row${isOff ? ' is-off' : ''}">
                <input type="checkbox" class="wbo-stitch-checkbox" ${profile.attr.check}="${esc(uid)}" ${checked ? 'checked' : ''}>
                <span class="wbo-stai-cand-title">${esc(e.title || '(无标题)')}</span>
                ${badge}
            </label>
        `;
    };

    const renderPickInnerHtml = (profile) => {
        const model = getGroupedPickModel(profile);
        const emptyText = profile.flavor === 'opt' ? '当前目标暂无可优化的条目' : '该来源栏暂无可选条目';
        if (model.nonMarker.length === 0) {
            return `<div class="wbo-stai-empty-note">${emptyText}</div>`;
        }
        if (!model.hasGroups) {
            if (model.filtered.length === 0) {
                return '<div class="wbo-stai-empty-note">未找到匹配的条目</div>';
            }
            return model.filtered.map((e) => renderPickRowHtml(e, profile)).join('');
        }
        if (model.visibleSections.length === 0) {
            return '<div class="wbo-stai-empty-note">未找到匹配的条目或分组</div>';
        }
        const collapsedSet = getPickCollapseSet(profile, model.sections);
        return model.visibleSections.map((sec) => {
            const isCollapsed = !model.q && collapsedSet.has(sec.id);
            const checkedCount = sec.visibleEntries.filter((e) => profile.set.has(String(e.uid))).length;
            const allChecked = sec.visibleEntries.length > 0 && checkedCount === sec.visibleEntries.length;
            return `
                <div class="wbo-stai-cand-group${isCollapsed ? ' is-collapsed' : ''}" ${profile.attr.group}="${esc(sec.id)}">
                    <div class="wbo-stai-cand-ghead">
                        <button type="button" class="wbo-stai-cand-gtoggle" ${profile.attr.toggle}="${esc(sec.id)}" aria-expanded="${isCollapsed ? 'false' : 'true'}">
                            <span class="wbo-stai-cand-chev" aria-hidden="true">${wboIcon(isCollapsed ? 'chevron-right' : 'chevron-down', 12, { strokeWidth: 2 })}</span>
                            <span class="wbo-stai-cand-gtitle">${esc(sec.name)}</span>
                            ${sec.enabled === false ? '<span class="wbo-stai-badge">已关</span>' : ''}
                            <span class="wbo-stai-cand-gmeta" ${profile.attr.meta}="${esc(sec.id)}">${checkedCount}/${sec.visibleEntries.length}</span>
                        </button>
                        <button type="button" class="wbo-stitch-chip-btn wbo-stai-cand-gselect" ${profile.attr.select}="${esc(sec.id)}">${allChecked ? '取消此组' : '全选此组'}</button>
                    </div>
                    ${isCollapsed ? '' : `<div class="wbo-stai-cand-grows">${sec.visibleEntries.map((e) => renderPickRowHtml(e, profile)).join('')}</div>`}
                </div>
            `;
        }).join('');
    };

    const renderNoteCardHtml = ({ title, examples = [], placeholder }) => `
        <div class="wbo-stai-card">
            <div class="wbo-stai-card-head">
                <span class="wbo-stai-card-title">${esc(title)}</span>
                <span class="wbo-stai-card-meta">可选</span>
            </div>
            ${examples.length > 0 ? `<div class="wbo-stai-examples">${examples.map((t) => `<button type="button" class="wbo-stitch-chip-btn wbo-stai-example" data-stai-note-ex="${esc(t)}">+ ${esc(t)}</button>`).join('')}</div>` : ''}
            <textarea class="wbo-stai-note-input" data-stai-note rows="2" spellcheck="false" placeholder="${esc(placeholder)}">${esc(state.userNote)}</textarea>
        </div>
    `;

    const buildCotBadge = (cot) => esc(describeCotStructure(cot));

    const renderCandPickTabHtml = (sides, targetContext) => {
        const profile = getPickProfile('cand');
        const { leftTag, rightTag } = getSideLabels();
        const cot = targetContext?.cotStructure;
        const cotBadge = buildCotBadge(cot);

        return `
            ${state.tab === 'cot' ? `
                <div class="wbo-stai-card is-hint">
                    <div class="wbo-stai-card-head">
                        <span class="wbo-stai-card-title">目标思维链识别</span>
                        <span class="wbo-stai-card-meta">${cot?.confidence === 'low' ? '识别存疑 · 交给 AI 判断' : '自动识别'}</span>
                    </div>
                    <div class="wbo-stai-hint-text">${cotBadge}</div>
                    <div class="wbo-stai-muted-note">自动识别只看分组名、条目标题和编号/标签格式，读错位置或格式是可能的；生成时 AI 会按目标正文再核对一次，也可以在下方说明真正的思维链在哪。</div>
                </div>
            ` : ''}
            <div class="wbo-stai-card is-list-card">
                <div class="wbo-stai-card-head">
                    <span class="wbo-stai-card-title">选择来源条目</span>
                    <div class="wbo-stai-card-actions">
                        <button type="button" class="wbo-stitch-chip-btn" data-stai-cand-only>全选仅本侧</button>
                        <button type="button" class="wbo-stitch-chip-btn" data-stai-cand-clear>清空 (${state.selectedCandidateUids.size})</button>
                    </div>
                </div>
                <div class="wbo-stai-side-grid">
                    ${renderSideBtnHtml({ attr: 'data-stai-cand-side', side: 'left', tag: leftTag, name: sides.left?.name, active: profile.side === 'left', disabled: false })}
                    ${renderSideBtnHtml({ attr: 'data-stai-cand-side', side: 'right', tag: rightTag, name: sides.right?.name, active: profile.side === 'right', disabled: false })}
                </div>
                ${renderBookPickHtml(profile.side, '来源书目')}
                <input type="text" class="wbo-input wbo-stitch-filter-input wbo-stai-input wbo-stai-cand-search" data-stai-cand-search value="${esc(state.candSearch)}" placeholder="按标题或分组名筛选来源条目..." spellcheck="false" autocomplete="off">
                <div class="wbo-stai-list" data-stai-cand-list>${renderPickInnerHtml(profile)}</div>
            </div>
            ${state.tab === 'cot' ? renderCotPasteCard() : ''}
            ${renderNoteCardHtml({
                title: state.tab === 'cot' ? '适配要求' : '用途说明',
                examples: state.tab === 'cot' ? NOTE_EXAMPLES.cot : NOTE_EXAMPLES.placement,
                placeholder: state.tab === 'cot' ? '可选：说明适配要求（如合并到现有步骤或独立 Phase）...' : '可选：说明用途或期望放置分组...',
            })}
        `;
    };

    const renderOptimizePickCard = () => {
        const profile = getPickProfile('opt');
        return `
            <div class="wbo-stai-card is-list-card">
                <div class="wbo-stai-card-head">
                    <span class="wbo-stai-card-title">选择要优化的现有条目</span>
                    <div class="wbo-stai-card-actions">
                        <button type="button" class="wbo-stitch-chip-btn" data-stai-opt-clear>清空 (${profile.set.size})</button>
                    </div>
                </div>
                <input type="text" class="wbo-input wbo-stitch-filter-input wbo-stai-input wbo-stai-cand-search" data-stai-opt-search value="${esc(state.optSearch)}" placeholder="按标题或分组名筛选现有条目..." spellcheck="false" autocomplete="off">
                <div class="wbo-stai-list" data-stai-opt-list>${renderPickInnerHtml(profile)}</div>
            </div>
        `;
    };

    const renderDirectionCard = (targetKind) => {
        const styleDir = optimizeStyleDirection(targetKind);
        const fixed = [...OPTIMIZE_DIRECTIONS, styleDir];
        // Anything the user typed (or a 翻译为X pick) renders as its own removable chip.
        const extras = [...state.directions].filter((d) => !fixed.includes(d) && !isStyleDirection(d));
        const chip = (d) => `<button type="button" class="wbo-stitch-chip-btn${state.directions.has(d) ? ' is-active' : ''}" data-stai-direction="${esc(d)}">${esc(d)}</button>`;
        return `
            <div class="wbo-stai-card">
                <div class="wbo-stai-card-head">
                    <span class="wbo-stai-card-title">优化方向</span>
                    <span class="wbo-stai-card-meta" data-stai-direction-meta>可多选 · 已选 ${state.directions.size}</span>
                </div>
                <div class="wbo-stai-examples">
                    ${fixed.map(chip).join('')}
                    ${extras.map(chip).join('')}
                    <button type="button" class="wbo-stitch-chip-btn${state.showCustomDirection ? ' is-active' : ''}" data-stai-direction-more>+ 自定义</button>
                    <button type="button" class="wbo-stitch-chip-btn${state.showTranslatePicker ? ' is-active' : ''}" data-stai-direction-translate>+ 翻译</button>
                </div>
                ${state.showCustomDirection ? `
                    <div class="wbo-stai-dir-row">
                        <input type="text" class="wbo-input wbo-stai-input" data-stai-direction-input value="${esc(state.customDirectionDraft)}" placeholder="写下你想要的方向，回车添加" spellcheck="false" autocomplete="off">
                        <button type="button" class="wbo-stitch-chip-btn is-primary" data-stai-direction-add>添加</button>
                    </div>
                ` : ''}
                ${state.showTranslatePicker ? `
                    <div class="wbo-stai-dir-row">
                        <select class="wbo-select wbo-stitch-policy-select wbo-stai-select" data-stai-translate-lang aria-label="翻译成哪种语言">
                            <option value="">选择语言…</option>
                            ${TRANSLATE_LANGUAGES.map((l) => `<option value="${esc(l)}">翻译为${esc(l)}</option>`).join('')}
                        </select>
                    </div>
                ` : ''}
            </div>
        `;
    };

    const renderReferenceCard = () => `
        <div class="wbo-stai-card">
            <div class="wbo-stai-card-head">
                <span class="wbo-stai-card-title">参考对话 / 你的说明</span>
                <span class="wbo-stai-card-meta">可选 · 仅作背景</span>
            </div>
            <textarea class="wbo-stai-note-input wbo-stai-refchat" data-stai-refchat rows="3" spellcheck="false" placeholder="可粘贴你与 AI 的聊天记录，或说明具体哪里不对、想改成什么样；AI 会据此判断问题点">${esc(state.referenceChat)}</textarea>
        </div>
    `;

    const renderCotPasteCard = () => `
        <div class="wbo-stai-card">
            <div class="wbo-stai-card-head">
                <span class="wbo-stai-card-title">直接粘贴来源内容</span>
                <span class="wbo-stai-card-meta">可选 · 免勾选</span>
            </div>
            <textarea class="wbo-stai-note-input" data-stai-cot-paste rows="3" spellcheck="false" placeholder="不想回缝合页勾选？把要适配的条目正文粘贴到这里，AI 直接用它">${esc(state.cotPastedText)}</textarea>
        </div>
    `;

    const renderWriteTabHtml = () => {
        const isOpt = state.writeMode === 'optimize';
        return `
            <div class="wbo-stai-card">
                <div class="wbo-stai-card-head">
                    <span class="wbo-stai-card-title">编写模式</span>
                    <span class="wbo-stai-card-meta">${isOpt ? '改写已勾选的旧条目' : '新增一条条目'}</span>
                </div>
                <div class="wbo-stai-tabs wbo-stai-tabs-2" role="tablist">
                    <button type="button" class="wbo-stitch-seg-btn${isOpt ? '' : ' is-active'}" data-stai-wmode="create">新建条目</button>
                    <button type="button" class="wbo-stitch-seg-btn${isOpt ? ' is-active' : ''}" data-stai-wmode="optimize">优化旧条目</button>
                </div>
            </div>
            ${isOpt ? renderOptimizePickCard() : `
            <div class="wbo-stai-card">
                <div class="wbo-stai-card-head">
                    <span class="wbo-stai-card-title">条目类型</span>
                    <span class="wbo-stai-card-meta">7 类通用类型</span>
                </div>
                <div class="wbo-stai-cat-grid wbo-stai-cat-grid-7">
                    ${ENTRY_CATEGORIES.map((c) => `<button type="button" class="wbo-stitch-chip-btn${state.category === c.id ? ' is-active' : ''}" data-stai-cat="${c.id}">${esc(c.label)}</button>`).join('')}
                </div>
            </div>`}
            ${isOpt ? renderDirectionCard(state.targetSide === 'left' ? state.leftKind : state.rightKind) : ''}
            ${isOpt ? renderReferenceCard() : ''}
            <div class="wbo-stai-card">
                <div class="wbo-stai-card-head">
                    <span class="wbo-stai-card-title">${isOpt ? '优化要求' : '编写需求'}</span>
                    <span class="wbo-stai-card-meta">${isOpt ? '可留空，按方向改写' : '遵循通用结构与目标语体'}</span>
                </div>
                <textarea class="wbo-stitch-inline-textarea wbo-stai-req-input" data-stai-req placeholder="${isOpt ? '可选：补充勾选条目现在哪里不对、想改成什么样...' : '描述你想新增的条目需求，或需要替代/优化的目标现有规则；AI 会先对照已生效骨架、思维链格式和语体习惯后再落笔...'}" spellcheck="false">${esc(state.requirement)}</textarea>
                <label class="wbo-stitch-check-label wbo-stai-toggle-row">
                    <input type="checkbox" class="wbo-stitch-checkbox" data-stai-disable-orig ${state.preferDisableOriginal ? 'checked' : ''}>
                    <span>替换旧条目时，关闭旧的、开启新的，新条目紧跟旧条目之后</span>
                </label>
            </div>
        `;
    };

    /** Standalone 「API 配置」 dialog body — same fields the Organize page edits. */
    const renderApiCfgBodyHtml = () => {
        const settings = getSettings?.() || {};
        const channels = Array.isArray(settings.apiChannels) ? settings.apiChannels : [];
        return `
            <div class="wbo-stai-cfg-form">
                <div class="wbo-stai-cfg-field is-span-2">
                    <span class="wbo-stai-field-label">API 方案</span>
                    <div class="wbo-stai-cfg-channel-row">
                        <select class="wbo-select wbo-stitch-policy-select wbo-stai-select" data-stai-cfg-select aria-label="选择已保存的 API 方案">
                            <option value=""${!state.apiCfgEditId ? ' selected' : ''}>+ 新建方案</option>
                            ${channels.map((c) => `<option value="${esc(c.id)}"${state.apiCfgEditId === c.id ? ' selected' : ''}>${esc(c.name || '自定义')}${c.model ? ` · ${esc(c.model)}` : ''}</option>`).join('')}
                        </select>
                        <button type="button" class="wbo-stitch-chip-btn wbo-stai-cfg-mini" data-stai-cfg-new>新建</button>
                        <button type="button" class="wbo-stitch-chip-btn wbo-stai-cfg-mini" data-stai-cfg-del ${!state.apiCfgEditId ? 'disabled' : ''}>删除</button>
                    </div>
                </div>
                <div class="wbo-stai-cfg-field">
                    <span class="wbo-stai-field-label">名称</span>
                    <input type="text" class="wbo-input wbo-stai-input" data-stai-cfg-name value="${esc(state.apiCfgName)}" placeholder="例如：常用通道 1" spellcheck="false" autocomplete="off">
                </div>
                <div class="wbo-stai-cfg-field">
                    <span class="wbo-stai-field-label">模型</span>
                    <div class="wbo-stai-cfg-row">
                        <input type="text" class="wbo-input wbo-stai-input" data-stai-cfg-model value="${esc(state.apiCfgModel)}" list="wbo-stai-models-datalist" placeholder="例如 gpt-4o" spellcheck="false" autocomplete="off">
                        <datalist id="wbo-stai-models-datalist">${state.apiCfgModels.map((m) => `<option value="${esc(m)}"></option>`).join('')}</datalist>
                        <button type="button" class="wbo-stitch-chip-btn" data-stai-cfg-fetch ${state.apiCfgBusy ? 'disabled' : ''}>${state.apiCfgBusy ? '拉取中...' : '拉取模型'}</button>
                    </div>
                </div>
                <div class="wbo-stai-cfg-field is-span-2">
                    <span class="wbo-stai-field-label">Base URL</span>
                    <input type="text" class="wbo-input wbo-stai-input" data-stai-cfg-url value="${esc(state.apiCfgUrl)}" placeholder="例如 https://api.openai.com/v1" spellcheck="false" autocomplete="off">
                </div>
                <div class="wbo-stai-cfg-field is-span-2">
                    <span class="wbo-stai-field-label">API Key</span>
                    <div class="wbo-stai-cfg-row">
                        <input type="${state.apiCfgShowKey ? 'text' : 'password'}" class="wbo-input wbo-stai-input" data-stai-cfg-key value="${esc(state.apiCfgKey)}" placeholder="可选" spellcheck="false" autocomplete="off">
                        <button type="button" class="wbo-stitch-chip-btn" data-stai-cfg-eye>${state.apiCfgShowKey ? '隐藏' : '显示'}</button>
                    </div>
                </div>
                ${state.apiCfgStatus ? `<div class="wbo-stai-cfg-status is-span-2${state.apiCfgError ? ' is-error' : ''}">${esc(state.apiCfgStatus)}</div>` : ''}
            </div>
            <div class="wbo-stai-cfg-modal-foot">
                <span class="wbo-stai-cfg-foot-note">${state.apiCfgEditId ? '正在编辑已保存方案' : '新方案，保存后加入列表'}</span>
                <span class="wbo-stai-cfg-foot-gap"></span>
                <button type="button" class="wbo-stitch-chip-btn is-primary wbo-stai-cfg-save" data-stai-cfg-save>保存</button>
            </div>
        `;
    };

    const renderCfgModal = () => {
        const bodyEl = apiCfgModalRef?.bodyEl;
        if (!bodyEl || !bodyEl.isConnected) return;
        bodyEl.innerHTML = renderApiCfgBodyHtml();
        bindCfgEvents(bodyEl);
    };

    /** Refresh both the dialog and the parent panel (channel select / API chip). */
    const refreshCfgUi = () => {
        renderCfgModal();
        syncHeaderApiSelect();
        render();
    };

    const openApiCfgModal = () => {
        if (apiCfgModalRef?.bodyEl?.isConnected) return;
        const created2 = createSubModal('API 配置', '<div class="wbo-stai-cfg-scope" data-stai-cfg-modal></div>', {
            stack: true,
            autoHeight: true,
            windowClass: 'wbo-stitch-api-cfg-modal',
            onCleanup: () => {
                apiCfgModalRef = null;
                syncHeaderCfgBtn();
            },
        });
        if (!created2?.modal) return;
        apiCfgModalRef = { modal: created2.modal, bodyEl: created2.modal.querySelector('[data-stai-cfg-modal]') };
        renderCfgModal();
        syncHeaderCfgBtn();
    };

    const bindCfgEvents = (scope) => {
        if (!scope) return;
        scope.querySelector('[data-stai-cfg-select]')?.addEventListener('change', (ev) => {
            const id = ev.currentTarget.value;
            const s = getSettings?.() || {};
            const ch = (s.apiChannels || []).find((c) => c.id === id) || null;
            state.apiCfgEditId = ch ? ch.id : '';
            state.apiCfgName = ch?.name || '';
            state.apiCfgUrl = ch?.baseUrl || 'https://api.openai.com/v1';
            state.apiCfgKey = ch?.apiKey || '';
            state.apiCfgModel = ch?.model || '';
            state.apiCfgStatus = '';
            state.apiCfgError = false;
            if (ch && typeof s === 'object') {
                s.apiProvider = 'custom';
                s.activeApiChannelId = ch.id;
                state.selectedChannelVal = `custom:${ch.id}`;
                saveSettings?.();
            }
            refreshCfgUi();
        });
        scope.querySelector('[data-stai-cfg-new]')?.addEventListener('click', () => {
            state.apiCfgEditId = '';
            state.apiCfgName = '';
            state.apiCfgUrl = 'https://api.openai.com/v1';
            state.apiCfgKey = '';
            state.apiCfgModel = '';
            state.apiCfgStatus = '已切换为新建方案，填写后点击「保存」';
            state.apiCfgError = false;
            renderCfgModal();
        });
        scope.querySelector('[data-stai-cfg-name]')?.addEventListener('input', (ev) => { state.apiCfgName = ev.target.value; });
        scope.querySelector('[data-stai-cfg-url]')?.addEventListener('input', (ev) => { state.apiCfgUrl = ev.target.value; });
        scope.querySelector('[data-stai-cfg-key]')?.addEventListener('input', (ev) => { state.apiCfgKey = ev.target.value; });
        scope.querySelector('[data-stai-cfg-model]')?.addEventListener('input', (ev) => { state.apiCfgModel = ev.target.value; });
        scope.querySelector('[data-stai-cfg-eye]')?.addEventListener('click', () => {
            state.apiCfgShowKey = !state.apiCfgShowKey;
            renderCfgModal();
        });
        scope.querySelector('[data-stai-cfg-fetch]')?.addEventListener('click', async () => {
            if (state.apiCfgBusy) return;
            state.apiCfgBusy = true;
            state.apiCfgStatus = '正在拉取模型列表...';
            state.apiCfgError = false;
            renderCfgModal();
            try {
                const models = await fetchCustomApiModels({ baseUrl: state.apiCfgUrl, apiKey: state.apiCfgKey });
                if (disposed) return;
                state.apiCfgModels = models;
                if (!String(state.apiCfgModel || '').trim() && models.length > 0) {
                    state.apiCfgModel = models[0];
                }
                state.apiCfgStatus = models.length > 0 ? `已拉取 ${models.length} 个模型，可在输入框选择` : '接口未返回模型列表，请手动填写模型名';
                state.apiCfgError = false;
            } catch (err) {
                if (disposed) return;
                state.apiCfgStatus = String(err?.message || err);
                state.apiCfgError = true;
            } finally {
                state.apiCfgBusy = false;
                if (!disposed) refreshCfgUi();
            }
        });
        scope.querySelector('[data-stai-cfg-save]')?.addEventListener('click', () => {
            const baseUrl = String(state.apiCfgUrl || '').trim();
            const model = String(state.apiCfgModel || '').trim();
            const apiKey = String(state.apiCfgKey || '').trim();
            const name = String(state.apiCfgName || '').trim() || '自定义通道';
            if (!baseUrl) {
                state.apiCfgStatus = '请先填写 Base URL';
                state.apiCfgError = true;
                renderCfgModal();
                return;
            }
            const s = getSettings?.();
            if (!s || typeof s !== 'object') return;
            if (!Array.isArray(s.apiChannels)) s.apiChannels = [];
            let savedCh = state.apiCfgEditId ? s.apiChannels.find((c) => c.id === state.apiCfgEditId) : null;
            if (savedCh) {
                Object.assign(savedCh, { name, baseUrl, apiKey, model });
            } else {
                savedCh = { id: createApiChannelId(s.apiChannels), name, baseUrl, apiKey, model };
                s.apiChannels.push(savedCh);
                state.apiCfgEditId = savedCh.id;
            }
            s.apiProvider = 'custom';
            s.activeApiChannelId = savedCh.id;
            state.selectedChannelVal = `custom:${savedCh.id}`;
            state.apiCfgStatus = model ? `已保存「${name} · ${model}」` : `已保存「${name}」，请再填写或拉取模型名`;
            state.apiCfgError = false;
            saveSettings?.();
            refreshCfgUi();
        });
        scope.querySelector('[data-stai-cfg-del]')?.addEventListener('click', () => {
            if (!state.apiCfgEditId) return;
            const s = getSettings?.();
            if (!s || !Array.isArray(s.apiChannels)) return;
            const idx = s.apiChannels.findIndex((c) => c.id === state.apiCfgEditId);
            if (idx >= 0) s.apiChannels.splice(idx, 1);
            const next = s.apiChannels[0] || null;
            s.activeApiChannelId = next?.id || '';
            state.apiCfgEditId = next?.id || '';
            state.apiCfgName = next?.name || '';
            state.apiCfgUrl = next?.baseUrl || 'https://api.openai.com/v1';
            state.apiCfgKey = next?.apiKey || '';
            state.apiCfgModel = next?.model || '';
            state.selectedChannelVal = next ? `custom:${next.id}` : 'custom:__none__';
            state.apiCfgStatus = '已删除该配置';
            state.apiCfgError = false;
            saveSettings?.();
            refreshCfgUi();
        });
    };

    const renderTargetCardHtml = ({ sides, leftTag, rightTag, targetKindLabel }) => `
        <div class="wbo-stai-card is-config">
            <div class="wbo-stai-card-head">
                <span class="wbo-stai-card-title">应用目标</span>
                <span class="wbo-stai-card-meta">${esc(targetKindLabel)}</span>
            </div>
            <div class="wbo-stai-side-grid">
                ${renderSideBtnHtml({ attr: 'data-stai-target', side: 'left', tag: leftTag, name: sides.left?.name, active: state.targetSide === 'left', disabled: !isWritableTarget(sides.left) })}
                ${renderSideBtnHtml({ attr: 'data-stai-target', side: 'right', tag: rightTag, name: sides.right?.name, active: state.targetSide === 'right', disabled: !isWritableTarget(sides.right) })}
            </div>
            ${renderBookPickHtml(state.targetSide, '目标书目')}
        </div>
    `;

    const render = ({ preserveScroll = true } = {}) => {
        if (disposed || !root) return;
        const prevScroll = preserveScroll ? (root.querySelector('.wbo-stai-scroll')?.scrollTop || 0) : 0;
        const { sides, target } = getTargetInfo();
        const targetContext = target?.name
            ? extractActiveTargetContext({ kind: target.kind, name: target.name, items: target.items || [], groupConfig: target.groupConfig || null })
            : null;
        const audit = (state.tab === 'audit' && target?.name)
            ? analyzeLocalAudit({
                kind: target.kind,
                name: target.name,
                items: target.items || [],
                groupConfig: target.groupConfig || null,
                syntaxMap: target.syntax || null,
            })
            : null;
        const { leftTag, rightTag } = getSideLabels();
        const targetKindLabel = target?.kind === 'preset' ? '预设' : (target?.kind === 'worldbook' ? '世界书' : '未选择');

        let bodyHtml = '';
        if (state.tab === 'audit') bodyHtml = renderAuditTabHtml(target, audit);
        else if (state.tab === 'write') bodyHtml = renderWriteTabHtml();
        else bodyHtml = renderCandPickTabHtml(sides, targetContext);

        const isConflictIntent = state.tab === 'audit' && state.auditIntent === 'conflict';
        const isOptimizeWrite = state.tab === 'write' && state.writeMode === 'optimize';
        const copyBtnText = state.tab === 'audit' ? (isConflictIntent ? '复制审查提示词' : '复制修复提示词') : '复制提示词';
        const runBtnText = state.busy
            ? (isConflictIntent ? '审查中...' : (state.tab === 'write' ? '撰写中...' : (state.tab === 'audit' ? '分析中...' : '生成中...')))
            : (state.tab === 'audit'
                ? (isConflictIntent ? 'AI 审查冲突' : 'AI 生成修复')
                : (state.tab === 'write'
                    ? (isOptimizeWrite ? 'AI 改写条目' : 'AI 生成条目')
                    : (state.tab === 'cot' ? 'AI 思维链适配' : 'AI 定位与参数建议')));
        const runBtnDisabled = state.busy || (state.tab === 'audit' && !isConflictIntent && (!audit || audit.issues.length === 0));

        root.innerHTML = `
            <div class="wbo-stai-nav-bar">
                <div class="wbo-stai-tabs" role="tablist">
                    <button type="button" class="wbo-stitch-seg-btn${state.tab === 'write' ? ' is-active' : ''}" data-stai-tab="write">AI 写条目</button>
                    <button type="button" class="wbo-stitch-seg-btn${state.tab === 'cot' ? ' is-active' : ''}" data-stai-tab="cot">思维链适配</button>
                    <button type="button" class="wbo-stitch-seg-btn${state.tab === 'placement' ? ' is-active' : ''}" data-stai-tab="placement">定位建议</button>
                    <button type="button" class="wbo-stitch-seg-btn${state.tab === 'audit' ? ' is-active' : ''}" data-stai-tab="audit">体检排错</button>
                </div>
            </div>
            <div class="wbo-stai-scroll">
                ${renderTargetCardHtml({ sides, leftTag, rightTag, targetKindLabel })}
                ${state.statusMsg ? `<div class="wbo-stai-status${state.statusError ? ' is-error' : ''}">${esc(state.statusMsg)}</div>` : ''}
                ${state.showManualBox ? `
                    <div class="wbo-stai-card is-manual">
                        <div class="wbo-stai-card-head">
                            <span class="wbo-stai-card-title">粘贴外部 AI 的回复</span>
                            <button type="button" class="wbo-stitch-chip-btn is-primary" data-stai-parse-manual>解析并预览</button>
                        </div>
                        <textarea class="wbo-stitch-inline-textarea" data-stai-manual-json placeholder="把外部 AI 回复的 JSON 粘贴到这里：解析后只做预览，点「应用所选到草稿」才会进草稿。" spellcheck="false">${esc(state.manualJsonText)}</textarea>
                    </div>
                ` : ''}
                ${bodyHtml}
                ${renderActionPreviewHtml(targetContext)}
            </div>
            <div class="wbo-stai-footer">
                <button type="button" class="wbo-stitch-chip-btn wbo-stai-footer-sec" data-stai-copy-prompt ${state.busy ? 'disabled' : ''}>${copyBtnText}</button>
                <button type="button" class="wbo-stitch-chip-btn wbo-stai-footer-sec${state.showManualBox ? ' is-active' : ''}" data-stai-manual-toggle title="把外部 AI 回复的 JSON 粘进来，解析成可勾选的建议">粘贴结果</button>
                <button type="button" class="wbo-stitch-chip-btn is-primary wbo-stai-footer-pri" data-stai-run ${runBtnDisabled ? 'disabled' : ''}>${runBtnText}</button>
            </div>
        `;

        const scrollBox = root.querySelector('.wbo-stai-scroll');
        if (scrollBox && prevScroll > 0) scrollBox.scrollTop = prevScroll;
        syncHeaderCfgBtn();
        syncHeaderApiSelect();
        bindEvents();
    };

    /** Bring a freshly opened card into view without scrolling the page behind the dialog. */
    const revealInScroll = (selector) => {
        const box = root.querySelector('.wbo-stai-scroll');
        const card = root.querySelector(selector);
        if (!box || !card) return;
        const delta = card.getBoundingClientRect().top - box.getBoundingClientRect().top;
        if (delta < 0 || delta > box.clientHeight - 80) box.scrollTop += delta - 8;
    };

    const refreshPickInPlace = (flavor) => {
        const profile = getPickProfile(flavor);
        const listEl = root.querySelector(`[${profile.list}]`);
        if (!listEl) {
            render();
            return;
        }
        const prevScroll = listEl.scrollTop;
        listEl.innerHTML = renderPickInnerHtml(profile);
        listEl.scrollTop = prevScroll;
        bindPickEvents(listEl, flavor);
        const clearBtn = root.querySelector(`[${profile.clear}]`);
        if (clearBtn) clearBtn.textContent = `清空 (${profile.set.size})`;
    };

    const bindPickEvents = (listEl, flavor) => {
        if (!listEl) return;
        const profile = getPickProfile(flavor);
        listEl.querySelectorAll(`[${profile.attr.check}]`).forEach((cb) => {
            cb.addEventListener('change', () => {
                const uid = cb.getAttribute(profile.attr.check);
                if (cb.checked) profile.set.add(uid);
                else profile.set.delete(uid);
                const clearBtn = root.querySelector(`[${profile.clear}]`);
                if (clearBtn) clearBtn.textContent = `清空 (${profile.set.size})`;
                const grpEl = cb.closest(`[${profile.attr.group}]`);
                if (grpEl) {
                    const boxes = [...grpEl.querySelectorAll(`[${profile.attr.check}]`)];
                    const checkedCount = boxes.filter((b) => b.checked).length;
                    const metaEl = grpEl.querySelector(`[${profile.attr.meta}]`);
                    const selBtn = grpEl.querySelector(`[${profile.attr.select}]`);
                    if (metaEl) metaEl.textContent = `${checkedCount}/${boxes.length}`;
                    if (selBtn) selBtn.textContent = (boxes.length > 0 && checkedCount === boxes.length) ? '取消此组' : '全选此组';
                }
            });
        });
        listEl.querySelectorAll(`[${profile.attr.toggle}]`).forEach((btn) => {
            btn.addEventListener('click', () => {
                const gid = btn.getAttribute(profile.attr.toggle);
                if (!gid) return;
                const liveProfile = getPickProfile(flavor);
                const model = getGroupedPickModel(liveProfile);
                if (!model.hasGroups) return;
                const collapsedSet = getPickCollapseSet(liveProfile, model.sections);
                if (collapsedSet.has(gid)) collapsedSet.delete(gid);
                else collapsedSet.add(gid);
                refreshPickInPlace(flavor);
            });
        });
        listEl.querySelectorAll(`[${profile.attr.select}]`).forEach((btn) => {
            btn.addEventListener('click', () => {
                const gid = btn.getAttribute(profile.attr.select);
                if (!gid) return;
                const liveProfile = getPickProfile(flavor);
                const model = getGroupedPickModel(liveProfile);
                if (!model.hasGroups) return;
                const sec = model.visibleSections.find((s) => s.id === gid);
                if (!sec) return;
                const uids = sec.visibleEntries.map((e) => String(e.uid));
                const allChecked = uids.length > 0 && uids.every((u) => liveProfile.set.has(u));
                for (const u of uids) {
                    if (allChecked) liveProfile.set.delete(u);
                    else liveProfile.set.add(u);
                }
                refreshPickInPlace(flavor);
            });
        });
    };

    const bindEvents = () => {
        root.querySelectorAll('[data-stai-target]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-stai-target');
                if (side !== state.targetSide) {
                    state.targetSide = side;
                    // The style direction is worded per target kind; swap it instead of leaving a stale label.
                    const nextKind = side === 'left' ? state.leftKind : state.rightKind;
                    for (const d of [...state.directions]) {
                        if (!isStyleDirection(d)) continue;
                        state.directions.delete(d);
                        state.directions.add(optimizeStyleDirection(nextKind));
                    }
                    state.candidateSourceSide = side === 'left' ? 'right' : 'left';
                    state.selectedCandidateUids.clear();
                    state.selectedOptimizeUids.clear();
                    state.selectedAuditIssueIds.clear();
                    state.candSearch = '';
                    state.optSearch = '';
                    state.auditIntent = 'repair';
                    state.lastCodeMap = null;
                    state.result = null;
                    render({ preserveScroll: false });
                }
            });
        });
        root.querySelectorAll('[data-stai-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const next = btn.getAttribute('data-stai-tab');
                if (next && next !== state.tab) {
                    state.tab = next;
                    state.auditIntent = 'repair';
                    state.result = null;
                    state.statusMsg = '';
                    state.bookPickOpen = null;
                    render({ preserveScroll: false });
                }
            });
        });
        if (!headerApiSel.dataset.bound) {
            headerApiSel.dataset.bound = '1';
            headerApiSel.addEventListener('change', (ev) => {
                const val = ev.currentTarget.value;
                state.selectedChannelVal = val;
                const s = getSettings?.();
                if (s && typeof s === 'object') {
                    if (val === 'host') {
                        s.apiProvider = 'host';
                    } else {
                        s.apiProvider = 'custom';
                        if (val.startsWith('custom:') && val !== 'custom:__none__') {
                            const id = val.slice(7);
                            s.activeApiChannelId = id;
                            const ch = (s.apiChannels || []).find((c) => c.id === id);
                            if (ch) {
                                state.apiCfgEditId = ch.id;
                                state.apiCfgName = ch.name || '';
                                state.apiCfgUrl = ch.baseUrl || 'https://api.openai.com/v1';
                                state.apiCfgKey = ch.apiKey || '';
                                state.apiCfgModel = ch.model || '';
                            }
                        }
                    }
                    saveSettings?.();
                }
                if (val === 'custom:__none__') openApiCfgModal();
            });
        }
        root.querySelector('[data-stai-manual-toggle]')?.addEventListener('click', () => {
            state.showManualBox = !state.showManualBox;
            render();
            if (state.showManualBox) revealInScroll('.wbo-stai-card.is-manual');
        });
        root.querySelector('[data-stai-manual-json]')?.addEventListener('input', (ev) => {
            state.manualJsonText = ev.target.value;
        });
        root.querySelector('[data-stai-parse-manual]')?.addEventListener('click', parseManualResponse);

        root.querySelectorAll('[data-stai-cand-side]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const s = btn.getAttribute('data-stai-cand-side');
                if (s && s !== state.candidateSourceSide) {
                    state.candidateSourceSide = s;
                    state.selectedCandidateUids.clear();
                    state.candSearch = '';
                    render();
                }
            });
        });
        // 在面板内直接换书（不必回缝合页选书再打开本窗）
        let bookPickBusy = false;
        const loadSideByName = async (pickSide, kind, name) => {
            if (!pickSide || !name || typeof onLoadSide !== 'function' || bookPickBusy) return;
            bookPickBusy = true;
            try {
                state.statusMsg = `正在载入「${name}」…`;
                state.statusError = false;
                const ok = await onLoadSide(pickSide, kind, name);
                if (disposed) return;
                state.selectedCandidateUids.clear();
                state.selectedOptimizeUids.clear();
                state.selectedAuditIssueIds.clear();
                state.candSearch = '';
                state.optSearch = '';
                state.result = null;
                state.bookPickOpen = null;
                state.statusMsg = ok === false ? '载入失败，请重试或在缝合页选择' : '';
                state.statusError = ok === false;
            } catch (err) {
                if (!disposed) {
                    state.statusMsg = `载入失败：${err?.message || err}`;
                    state.statusError = true;
                }
            } finally {
                bookPickBusy = false;
                if (!disposed) render();
            }
        };
        // 世界书/预设 分段切换
        root.querySelectorAll('[data-stai-book-kind]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const pickSide = btn.getAttribute('data-stai-book-kind');
                const kind = btn.getAttribute('data-kind') === 'preset' ? 'preset' : 'worldbook';
                state.bookPickKind[pickSide] = kind;
                state.bookPickOpen = pickSide;
                render();
            });
        });
        // 打开/收起选书下拉
        root.querySelectorAll('[data-stai-book-trigger]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const pickSide = btn.getAttribute('data-stai-book-trigger');
                state.bookPickOpen = state.bookPickOpen === pickSide ? null : pickSide;
                render();
            });
        });
        // 世界书分组胶囊切换（全部 / 具体分组）
        root.querySelectorAll('[data-stai-book-pill]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const pickSide = btn.getAttribute('data-stai-book-pill');
                const gid = btn.getAttribute('data-group') || '__all__';
                state.bookPickGroup[pickSide] = gid;
                render();
            });
        });
        // 世界书分组折叠
        root.querySelectorAll('[data-stai-book-group-toggle]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const gid = btn.getAttribute('data-stai-book-group-toggle');
                const next = !state.bookGroupCollapsed.get(gid);
                state.bookGroupCollapsed.set(gid, next);
                render();
            });
        });
        // 选中某本书/预设
        root.querySelectorAll('[data-stai-book-opt]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const pickSide = btn.getAttribute('data-stai-book-opt');
                const kind = btn.getAttribute('data-kind') === 'preset' ? 'preset' : 'worldbook';
                const name = btn.getAttribute('data-name');
                state.bookPickKind[pickSide] = kind;
                void loadSideByName(pickSide, kind, name);
            });
        });
        root.querySelector('[data-stai-cand-search]')?.addEventListener('input', (ev) => {
            state.candSearch = ev.target.value;
            refreshPickInPlace('cand');
        });
        root.querySelector('[data-stai-cand-only]')?.addEventListener('click', () => {
            const sides = getSidesState?.() || {};
            const items = sides[state.candidateSourceSide]?.items || [];
            state.selectedCandidateUids.clear();
            for (const e of items) {
                if (e.stitchStatus === 'only' && !e.marker) state.selectedCandidateUids.add(String(e.uid));
            }
            refreshPickInPlace('cand');
        });
        root.querySelector('[data-stai-cand-clear]')?.addEventListener('click', () => {
            state.selectedCandidateUids.clear();
            refreshPickInPlace('cand');
        });
        bindPickEvents(root.querySelector('[data-stai-cand-list]'), 'cand');

        root.querySelectorAll('[data-stai-cat]').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.category = btn.getAttribute('data-stai-cat') || 'rule';
                render();
            });
        });
        root.querySelectorAll('[data-stai-wmode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const next = btn.getAttribute('data-stai-wmode') === 'optimize' ? 'optimize' : 'create';
                if (next === state.writeMode) return;
                state.writeMode = next;
                state.result = null;
                state.statusMsg = '';
                render();
            });
        });
        root.querySelectorAll('[data-stai-direction]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const dir = btn.getAttribute('data-stai-direction') || '';
                if (!dir) return;
                if (state.directions.has(dir)) state.directions.delete(dir);
                else state.directions.add(dir);
                btn.classList.toggle('is-active', state.directions.has(dir));
                const meta = root.querySelector('[data-stai-direction-meta]');
                if (meta) meta.textContent = `可多选 · 已选 ${state.directions.size}`;
            });
        });
        const commitCustomDirection = () => {
            const value = String(state.customDirectionDraft || '').trim();
            if (!value) return;
            const kind = state.targetSide === 'left' ? state.leftKind : state.rightKind;
            const styleDir = optimizeStyleDirection(kind);
            if (!OPTIMIZE_DIRECTIONS.includes(value) && value !== styleDir && !isStyleDirection(value)) {
                state.directions.add(value);
            }
            state.customDirectionDraft = '';
            state.showCustomDirection = false;
            render();
        };
        root.querySelector('[data-stai-direction-more]')?.addEventListener('click', () => {
            state.showCustomDirection = !state.showCustomDirection;
            if (state.showCustomDirection) state.showTranslatePicker = false;
            render();
        });
        root.querySelector('[data-stai-direction-translate]')?.addEventListener('click', () => {
            state.showTranslatePicker = !state.showTranslatePicker;
            if (state.showTranslatePicker) state.showCustomDirection = false;
            render();
        });
        root.querySelector('[data-stai-direction-input]')?.addEventListener('input', (ev) => {
            state.customDirectionDraft = ev.target.value;
        });
        root.querySelector('[data-stai-direction-input]')?.addEventListener('keydown', (ev) => {
            if (ev.key !== 'Enter') return;
            ev.preventDefault();
            commitCustomDirection();
        });
        root.querySelector('[data-stai-direction-add]')?.addEventListener('click', () => {
            commitCustomDirection();
        });
        root.querySelector('[data-stai-translate-lang]')?.addEventListener('change', (ev) => {
            const lang = String(ev.currentTarget.value || '').trim();
            if (!lang) return;
            for (const d of [...state.directions]) {
                if (String(d).startsWith('翻译为')) state.directions.delete(d);
            }
            state.directions.add(translateDirection(lang));
            state.showTranslatePicker = false;
            render();
        });
        root.querySelector('[data-stai-refchat]')?.addEventListener('input', (ev) => {
            state.referenceChat = ev.target.value;
        });
        root.querySelector('[data-stai-cot-paste]')?.addEventListener('input', (ev) => {
            state.cotPastedText = ev.target.value;
        });
        root.querySelector('[data-stai-opt-search]')?.addEventListener('input', (ev) => {
            state.optSearch = ev.target.value;
            refreshPickInPlace('opt');
        });
        root.querySelector('[data-stai-opt-clear]')?.addEventListener('click', () => {
            state.selectedOptimizeUids.clear();
            refreshPickInPlace('opt');
        });
        bindPickEvents(root.querySelector('[data-stai-opt-list]'), 'opt');

        root.querySelector('[data-stai-req]')?.addEventListener('input', (ev) => {
            state.requirement = ev.target.value;
        });
        root.querySelector('[data-stai-disable-orig]')?.addEventListener('change', (ev) => {
            state.preferDisableOriginal = ev.target.checked;
        });
        root.querySelector('[data-stai-note]')?.addEventListener('input', (ev) => {
            state.userNote = ev.target.value;
        });
        root.querySelectorAll('[data-stai-note-ex]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const text = btn.getAttribute('data-stai-note-ex') || '';
                if (!text) return;
                const cur = String(state.userNote || '').trim();
                if (!cur) state.userNote = text;
                else if (!cur.includes(text)) state.userNote = `${cur}；${text}`;
                const ta = root.querySelector('[data-stai-note]');
                if (ta) ta.value = state.userNote;
            });
        });

        root.querySelectorAll('[data-stai-audit-check]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const id = cb.getAttribute('data-stai-audit-check');
                if (cb.checked) state.selectedAuditIssueIds.add(id);
                else state.selectedAuditIssueIds.delete(id);
            });
        });
        root.querySelectorAll('[data-stai-jump]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.getAttribute('data-stai-jump');
                const uid = btn.getAttribute('data-uid');
                if (side && uid) onJumpToEntry?.(side, uid);
            });
        });

        root.querySelector('[data-stai-run]')?.addEventListener('click', () => {
            if (state.tab === 'audit' && state.auditIntent === 'conflict') {
                void runAiGeneration({ copyOnly: false, intent: 'conflict' });
                return;
            }
            if (state.tab === 'audit') state.auditIntent = 'repair';
            void runAiGeneration({ copyOnly: false, intent: 'repair' });
        });
        root.querySelector('[data-stai-copy-prompt]')?.addEventListener('click', () => {
            const intent = state.tab === 'audit' && state.auditIntent === 'conflict' ? 'conflict' : 'repair';
            void runAiGeneration({ copyOnly: true, intent });
        });
        root.querySelector('[data-stai-conflict-run]')?.addEventListener('click', () => {
            state.auditIntent = 'conflict';
            void runAiGeneration({ copyOnly: false, intent: 'conflict' });
        });
        root.querySelector('[data-stai-apply]')?.addEventListener('click', () => { void applyCheckedActions(); });

        root.querySelectorAll('[data-stai-act-check]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const idx = Number(cb.getAttribute('data-stai-act-check'));
                if (!state.result) return;
                if (cb.checked) state.result.checked.add(idx);
                else state.result.checked.delete(idx);
                const applyBtn = root.querySelector('[data-stai-apply]');
                if (applyBtn) {
                    applyBtn.textContent = `应用所选到草稿 (${state.result.checked.size})`;
                    applyBtn.disabled = state.result.checked.size === 0;
                }
            });
        });
        root.querySelectorAll('[data-stai-act-title]').forEach((inp) => {
            inp.addEventListener('input', () => {
                const idx = Number(inp.getAttribute('data-stai-act-title'));
                if (state.result?.actions[idx]) state.result.actions[idx].title = inp.value;
            });
        });
        root.querySelectorAll('[data-stai-act-content]').forEach((ta) => {
            ta.addEventListener('input', () => {
                const idx = Number(ta.getAttribute('data-stai-act-content'));
                if (state.result?.actions[idx]) state.result.actions[idx].content = ta.value;
            });
        });
    };

    render();

    return {
        close: () => {
            if (!disposed && overlayRef) closeSubModal({ overlay: overlayRef });
        },
        refresh: () => {
            if (!disposed) render();
        },
        setTab: (nextTab) => {
            if (['placement', 'cot', 'write', 'audit'].includes(nextTab)) {
                state.tab = nextTab;
                render();
            }
        },
    };
}
