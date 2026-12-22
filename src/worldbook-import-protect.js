/**
 * Worldbook JSON import overwrite protection.
 * Lets non-conflicting imports pass straight through to SillyTavern's native handler,
 * while giving users a safe "save as (1)" option when a matching worldbook already exists.
 */

import { readReplacementCard, rewriteCharacterCardWorldbookFile } from './character-replace-card.js';
import { charaFileName } from './core/settings.js';
import {
    extractWorldbookJsonBaseName,
    formatCharacterImportTime,
    formatImportDateSuffix,
    normalizeSuffixOptionsFromSettings,
    parseCharacterImportTimestamp,
    resolveUniqueWorldbookName,
    sanitizeWorldbookSuffix,
    validateWorldbookFileName,
} from './core/worldbook-name.js';
import { closeSubModal, createSubModal, esc } from './panel-window.js';

export function isValidWorldbookJson(data) {
    return Boolean(
        data
        && typeof data === 'object'
        && !Array.isArray(data)
        && data.entries
        && typeof data.entries === 'object'
        && !Array.isArray(data.entries),
    );
}

/**
 * Partition selected import files into non-conflicting `.json` files,
 * conflicting `.json` files (with precomputed non-colliding `(1)` names), and non-`.json` passthroughs.
 *
 * @param {Array<{ name: string }>} files
 * @param {Iterable<string>} existingWorldNames
 */
export function planWorldbookFileImport(files, existingWorldNames, options = null) {
    const existingLower = new Set();
    if (existingWorldNames && typeof existingWorldNames[Symbol.iterator] === 'function') {
        for (const item of existingWorldNames) {
            const clean = String(item ?? '').trim().toLowerCase();
            if (clean) existingLower.add(clean);
        }
    }

    const suffixOptions = options?.suffixOptions || (options?.suffixMode ? options : null);
    const reservedLower = new Set(existingLower);
    const seenCleanLower = new Set();
    const preliminary = [];

    for (const file of Array.isArray(files) ? files : []) {
        const baseName = extractWorldbookJsonBaseName(file?.name);
        if (!baseName) {
            preliminary.push({ kind: 'passthrough', file });
            continue;
        }
        const key = baseName.toLowerCase();
        if (!existingLower.has(key) && !seenCleanLower.has(key)) {
            seenCleanLower.add(key);
            reservedLower.add(key);
            preliminary.push({ kind: 'clean', file, targetName: baseName });
            continue;
        }
        preliminary.push({ kind: 'conflict', file, originalName: baseName });
    }

    const clean = [];
    const conflicts = [];
    const passthrough = [];

    for (const item of preliminary) {
        if (item.kind === 'passthrough') {
            passthrough.push({ file: item.file });
        } else if (item.kind === 'clean') {
            clean.push({ file: item.file, targetName: item.targetName });
        } else {
            const suggestedName = resolveUniqueWorldbookName(item.originalName, reservedLower, suffixOptions);
            reservedLower.add(suggestedName.toLowerCase());
            conflicts.push({
                file: item.file,
                originalName: item.originalName,
                suggestedName,
            });
        }
    }

    return { clean, conflicts, passthrough };
}

/**
 * Collect character cards currently bound to `worldName` (primary or extra lorebook),
 * sorted from oldest to newest import time for clear conflict attribution.
 */
export function collectExistingBookOwners(worldName, {
    characters = [],
    cachedCharBindings = {},
    charLore = [],
    excludeAvatar = '',
    now = Date.now(),
} = {}) {
    const target = String(worldName ?? '').trim();
    if (!target) return [];

    const extraAvatars = new Set();
    const extraStems = new Set();
    for (const entry of Array.isArray(charLore) ? charLore : []) {
        if (!Array.isArray(entry?.extraBooks) || !entry.extraBooks.includes(target)) continue;
        const file = String(entry?.name || entry?.file_name || entry?.avatar || '').trim();
        if (!file) continue;
        extraAvatars.add(file);
        const stem = charaFileName(file);
        if (stem) extraStems.add(stem);
    }

    const seen = new Set();
    const owners = [];
    for (const ch of Array.isArray(characters) ? characters : []) {
        const avatar = String(ch?.avatar ?? '').trim();
        if (!avatar || avatar === excludeAvatar || seen.has(avatar)) continue;
        const stem = charaFileName(avatar);
        const isPrimary = !ch?.shallow
            ? String(ch?.data?.extensions?.world || '').trim() === target
            : String(cachedCharBindings?.[avatar]?.primary || '').trim() === target;
        const isExtra = extraAvatars.has(avatar) || (Boolean(stem) && extraStems.has(stem));
        if (!isPrimary && !isExtra) continue;

        seen.add(avatar);
        const name = String(ch?.name || ch?.data?.name || cachedCharBindings?.[avatar]?.name || stem || avatar).trim() || avatar;
        const importTs = parseCharacterImportTimestamp(ch) || 0;
        const importTime = formatCharacterImportTime(ch, now);
        owners.push({
            avatar,
            name,
            role: isPrimary ? '主绑定' : '附加绑定',
            importTs,
            importTime,
        });
    }

    owners.sort((a, b) => {
        if (a.importTs && b.importTs) {
            if (a.importTs !== b.importTs) return a.importTs - b.importTs;
        } else if (a.importTs || b.importTs) {
            return a.importTs ? -1 : 1;
        }
        return a.name.localeCompare(b.name, 'zh-CN');
    });

    return owners;
}

function formatOwnersSummary(owners) {
    const list = [];
    for (const item of Array.isArray(owners) ? owners : []) {
        if (typeof item === 'string') {
            const clean = item.trim();
            if (clean) list.push(clean);
            continue;
        }
        const name = String(item?.name || '').trim();
        if (!name) continue;
        const time = String(item?.importTime || '').trim();
        const roleTag = item?.role === '附加绑定' ? '·附加' : '';
        list.push(time ? `${name}（${time}${roleTag}）` : (roleTag ? `${name}（${roleTag.slice(1)}）` : name));
    }
    if (list.length === 0) return '';
    if (list.length <= 2) return list.join('、');
    return `${list.slice(0, 2).join('、')} 等 ${list.length} 张卡`;
}

function renderInlineRenameEditorHtml({ suggestedName, savedCustomSuffix = '' }) {
    const cleanSaved = sanitizeWorldbookSuffix(savedCustomSuffix);
    const dateLabel = formatImportDateSuffix();
    const chips = [
        { preset: 'number', label: '(1)' },
        { preset: 'date', label: dateLabel },
        { preset: 'custom:-新版', label: '-新版' },
        { preset: 'custom:-备份', label: '-备份' },
    ];
    if (cleanSaved && cleanSaved !== '-新版' && cleanSaved !== '-备份') {
        chips.push({ preset: 'saved', label: cleanSaved });
    }
    return `
        <div class="wbo-import-rename-editor" data-import-rename-editor hidden>
            <div class="wbo-import-suffix-chips" role="group" aria-label="快捷后缀">
                ${chips.map((chip) => `<button type="button" class="wbo-import-suffix-chip" data-import-suffix-preset="${esc(chip.preset)}">${esc(chip.label)}</button>`).join('')}
            </div>
            <input type="text" class="wbo-input wbo-import-rename-input" data-import-rename-input value="${esc(suggestedName)}" maxlength="120" autocomplete="off" spellcheck="false" aria-label="自定义新世界书名称">
            <div class="wbo-import-rename-hint" data-import-rename-hint hidden></div>
        </div>
    `;
}

function bindInlineRenameController({
    modal,
    originalName,
    initialSuggestedName,
    existingNames = [],
    savedCustomSuffix = '',
    primaryBtn,
    formatPrimaryLabel,
}) {
    const existingLower = new Set();
    for (const name of Array.isArray(existingNames) ? existingNames : []) {
        const clean = String(name ?? '').trim().toLowerCase();
        if (clean) existingLower.add(clean);
    }
    if (originalName) existingLower.add(String(originalName).trim().toLowerCase());

    const toggleBtn = modal.querySelector('[data-import-rename-toggle]');
    const editorEl = modal.querySelector('[data-import-rename-editor]');
    const inputEl = modal.querySelector('[data-import-rename-input]');
    const hintEl = modal.querySelector('[data-import-rename-hint]');
    const displayEl = modal.querySelector('[data-import-target-display]');
    const chipEls = [...modal.querySelectorAll('[data-import-suffix-preset]')];
    const cleanSaved = sanitizeWorldbookSuffix(savedCustomSuffix);

    let chosenName = initialSuggestedName;

    const resolvePresetName = (preset) => {
        if (preset === 'number') {
            return resolveUniqueWorldbookName(originalName, existingLower, { suffixMode: 'number' });
        }
        if (preset === 'date') {
            return resolveUniqueWorldbookName(originalName, existingLower, { suffixMode: 'date' });
        }
        if (preset === 'saved' && cleanSaved) {
            return resolveUniqueWorldbookName(originalName, existingLower, { suffixMode: 'custom', customSuffix: cleanSaved });
        }
        if (preset.startsWith('custom:')) {
            return resolveUniqueWorldbookName(originalName, existingLower, { suffixMode: 'custom', customSuffix: preset.slice(7) });
        }
        return initialSuggestedName;
    };

    const syncChipStates = (activeValue) => {
        for (const chip of chipEls) {
            const preset = chip.getAttribute('data-import-suffix-preset') || '';
            const matches = resolvePresetName(preset) === activeValue;
            chip.classList.toggle('is-active', matches);
            chip.setAttribute('aria-pressed', matches ? 'true' : 'false');
        }
    };

    const applyCandidate = (rawValue) => {
        const check = validateWorldbookFileName(rawValue);
        if (!check.ok) {
            if (hintEl) {
                hintEl.textContent = check.error;
                hintEl.hidden = false;
            }
            if (primaryBtn) primaryBtn.disabled = true;
            syncChipStates('');
            return;
        }
        const trimmed = check.clean;
        if (existingLower.has(trimmed.toLowerCase())) {
            if (hintEl) {
                hintEl.textContent = `书库中已有「${trimmed}」，请换个名字以免覆盖`;
                hintEl.hidden = false;
            }
            if (primaryBtn) primaryBtn.disabled = true;
            syncChipStates('');
            return;
        }
        chosenName = trimmed;
        if (hintEl) hintEl.hidden = true;
        if (primaryBtn) {
            primaryBtn.disabled = false;
            primaryBtn.textContent = formatPrimaryLabel(trimmed);
        }
        if (displayEl) displayEl.textContent = `《${trimmed}》`;
        syncChipStates(trimmed);
    };

    syncChipStates(chosenName);

    toggleBtn?.addEventListener('click', () => {
        if (!(editorEl instanceof HTMLElement)) return;
        const willShow = editorEl.hidden;
        editorEl.hidden = !willShow;
        toggleBtn.setAttribute('aria-expanded', willShow ? 'true' : 'false');
        toggleBtn.textContent = willShow ? '收起' : '改名';
    });

    for (const chip of chipEls) {
        chip.addEventListener('click', () => {
            const preset = chip.getAttribute('data-import-suffix-preset') || '';
            const nextName = resolvePresetName(preset);
            if (inputEl instanceof HTMLInputElement) inputEl.value = nextName;
            applyCandidate(nextName);
        });
    }

    inputEl?.addEventListener('input', () => {
        applyCandidate(inputEl.value);
    });

    return () => chosenName;
}

function renderComparisonPreviewHtml({
    originalName,
    suggestedName,
    existingOwners = [],
    newMeta = '',
    allowInlineRename = false,
    savedCustomSuffix = '',
}) {
    const ownerSummary = formatOwnersSummary(existingOwners);
    const oldMetaText = ownerSummary
        ? `绑定角色：${ownerSummary} · 原样保留`
        : '当前未绑定角色卡 · 原文件保留不动';
    return `
        <div class="wbo-import-preview-card" data-wbo-import-preview>
            <div class="wbo-import-preview-row is-keep">
                <span class="wbo-import-preview-badge">已有旧书</span>
                <div class="wbo-import-preview-content">
                    <div class="wbo-import-preview-book">《${esc(originalName)}》</div>
                    <div class="wbo-import-preview-meta">${esc(oldMetaText)}</div>
                </div>
            </div>
            <div class="wbo-import-preview-row is-new">
                <span class="wbo-import-preview-badge">顺延新书</span>
                <div class="wbo-import-preview-content">
                    <div class="wbo-import-preview-book-line">
                        <span class="wbo-import-preview-book" data-import-target-display>《${esc(suggestedName)}》</span>
                        ${allowInlineRename ? '<button type="button" class="wbo-import-rename-toggle" data-import-rename-toggle aria-expanded="false">改名</button>' : ''}
                    </div>
                    <div class="wbo-import-preview-meta">${esc(newMeta || '本次导入独立保存 · 不覆盖旧书')}</div>
                    ${allowInlineRename ? renderInlineRenameEditorHtml({ suggestedName, savedCustomSuffix }) : ''}
                </div>
            </div>
        </div>
    `;
}

function renderOnboardingExtrasHtml({ disableAttr, disableText = '不需要此保护，关闭并按原生导入' }) {
    const dontAsk = `
        <label class="wbo-check-line wbo-import-dont-ask">
            <input type="checkbox" data-import-dont-ask-again>
            <span>以后遇到同名自动顺延共存，不再每次弹窗</span>
        </label>
    `;
    const disableBtn = `<button type="button" class="wbo-link-btn wbo-import-disable-btn" ${disableAttr}>${esc(disableText)}</button>`;
    const footnote = '<p class="wbo-import-conflict-footnote">可随时在「世界书管理器 → 设置 → 角色与导入」修改或重新开启。</p>';
    return { dontAsk, disableBtn, footnote };
}

function showWorldbookImportConflictModal({
    plan,
    totalFiles,
    existingNames = [],
    savedCustomSuffix = '',
}) {
    const { clean, conflicts, passthrough } = plan;
    const isSingleConflict = totalFiles === 1 && conflicts.length === 1;
    const single = conflicts[0];
    const title = isSingleConflict
        ? '世界书导入重名保护'
        : `世界书导入重名保护（${totalFiles} 个文件）`;

    const nonConflictCount = clean.length + passthrough.length;
    const { dontAsk, disableBtn, footnote } = renderOnboardingExtrasHtml({
        disableAttr: 'data-import-choice="disable"',
        disableText: '不需要此保护，关闭并直接覆盖',
    });
    const singleLeadGroup = `
        <div class="wbo-import-conflict-lead-group">
            <p class="wbo-import-conflict-lead">书库中已存在同名世界书「<b>${esc(single.originalName)}</b>」。</p>
            <p class="wbo-import-conflict-lead is-note">酒馆原生直接导入会覆盖原世界书文件；顺延另存为新书可完整保留旧书：</p>
        </div>
    `;
    const singlePreview = renderComparisonPreviewHtml({
        originalName: single.originalName,
        suggestedName: single.suggestedName,
        existingOwners: single.existingOwners || [],
        newMeta: '本次导入的文件将另存为独立新书',
        allowInlineRename: true,
        savedCustomSuffix,
    });
    const formatPrimaryLabel = (name) => `另存为「${name}」并保留旧书`;

    const bodyHtml = isSingleConflict
        ? `
            <div class="wbo-import-conflict-dialog" data-wbo-import-conflict>
                ${singleLeadGroup}
                ${singlePreview}
                ${dontAsk}
                <div class="wbo-import-conflict-actions">
                    <button type="button" class="wbo-btn wbo-import-btn-safe" data-import-choice="rename">${esc(formatPrimaryLabel(single.suggestedName))}</button>
                    <button type="button" class="wbo-btn wbo-import-btn-native" data-import-choice="overwrite">按酒馆原生直接覆盖「${esc(single.originalName)}」</button>
                    <button type="button" class="wbo-btn wbo-import-btn-cancel" data-import-choice="cancel">取消导入世界书</button>
                </div>
                ${footnote}
                <div class="wbo-import-disable-row">${disableBtn}</div>
            </div>
        `
        : `
            <div class="wbo-import-conflict-dialog" data-wbo-import-conflict>
                <div class="wbo-import-conflict-lead-group">
                    <p class="wbo-import-conflict-lead">以下 <b>${conflicts.length}</b> 个世界书文件与书库重名${nonConflictCount > 0 ? `（另有 ${nonConflictCount} 个不重名文件将正常导入）` : ''}。</p>
                    <p class="wbo-import-conflict-lead is-note">酒馆原生直接导入会覆盖原世界书文件，建议一键顺延保留：</p>
                </div>
                <div class="wbo-import-conflict-list">
                    ${conflicts.map((item, index) => {
                        const ownerSummary = formatOwnersSummary(item.existingOwners);
                        return `
                        <div class="wbo-import-conflict-row" data-import-conflict-row="${index}">
                            <div class="wbo-import-conflict-meta">
                                <b>${esc(item.originalName)}</b>
                                <small>→ 保留旧书并另存为「${esc(item.suggestedName)}」</small>
                                ${ownerSummary ? `<small>现有绑定：${esc(ownerSummary)}</small>` : ''}
                            </div>
                            <select class="wbo-select wbo-import-conflict-select" data-import-item-policy="${index}" aria-label="处理 ${esc(item.originalName)}">
                                <option value="rename" selected>另存为「${esc(item.suggestedName)}」</option>
                                <option value="overwrite">按原生覆盖「${esc(item.originalName)}」</option>
                                <option value="skip">跳过</option>
                            </select>
                        </div>
                    `;
                    }).join('')}
                </div>
                ${dontAsk}
                <div class="wbo-import-conflict-actions">
                    <button type="button" class="wbo-btn wbo-import-btn-safe" data-import-batch="apply">一键全部顺延保留</button>
                    <button type="button" class="wbo-btn wbo-import-btn-native" data-import-batch="overwrite-all">全部按酒馆原生覆盖原有</button>
                    <button type="button" class="wbo-btn wbo-import-btn-cancel" data-import-choice="cancel">取消导入世界书</button>
                    ${disableBtn}
                </div>
                ${footnote}
            </div>
        `;

    return new Promise((resolve) => {
        let settled = false;
        const lifecycle = new AbortController();
        const finish = (result, closeModal = true) => {
            if (settled) return;
            settled = true;
            lifecycle.abort();
            if (closeModal && overlay.isConnected) {
                closeSubModal({ overlay });
            }
            resolve(result);
        };

        const { overlay, modal } = createSubModal(title, bodyHtml, {
            small: true,
            autoHeight: true,
            prompt: true,
            stack: true,
            windowClass: 'wbo-import-conflict-modal',
            onCleanup: () => finish({ canceled: true }, false),
        });

        const readDontAsk = () => Boolean(modal.querySelector('[data-import-dont-ask-again]')?.checked);

        document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && !ev.isComposing && overlay.isConnected) {
                ev.stopPropagation();
                finish({ canceled: true });
            }
        }, { capture: true, signal: lifecycle.signal });

        if (isSingleConflict) {
            const renameBtn = modal.querySelector('[data-import-choice="rename"]');
            const getChosenName = bindInlineRenameController({
                modal,
                originalName: single.originalName,
                initialSuggestedName: single.suggestedName,
                existingNames,
                savedCustomSuffix,
                primaryBtn: renameBtn,
                formatPrimaryLabel,
            });
            modal.querySelectorAll('[data-import-choice]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const choice = btn.getAttribute('data-import-choice');
                    if (choice === 'rename') {
                        finish({
                            canceled: false,
                            policies: ['rename'],
                            customNames: [getChosenName()],
                            dontAskAgain: readDontAsk(),
                        });
                    } else if (choice === 'overwrite') {
                        finish({ canceled: false, policies: ['overwrite'], dontAskAgain: false });
                    } else if (choice === 'disable') {
                        finish({ canceled: false, policies: ['overwrite'], disableProtection: true });
                    } else {
                        finish({ canceled: true });
                    }
                });
            });
            return;
        }

        const applyBtn = modal.querySelector('[data-import-batch="apply"]');
        const selects = [...modal.querySelectorAll('[data-import-item-policy]')];
        let customized = false;
        for (const select of selects) {
            select.addEventListener('change', () => {
                customized = true;
                if (applyBtn) applyBtn.textContent = '按所选方案导入';
            });
        }

        applyBtn?.addEventListener('click', () => {
            const policies = customized
                ? selects.map((sel) => sel.value || 'rename')
                : conflicts.map(() => 'rename');
            finish({ canceled: false, policies, dontAskAgain: readDontAsk() });
        });
        modal.querySelector('[data-import-batch="overwrite-all"]')?.addEventListener('click', () => {
            finish({ canceled: false, policies: conflicts.map(() => 'overwrite'), dontAskAgain: false });
        });
        modal.querySelector('[data-import-choice="disable"]')?.addEventListener('click', () => {
            finish({ canceled: false, policies: conflicts.map(() => 'overwrite'), disableProtection: true });
        });
        modal.querySelector('[data-import-choice="cancel"]')?.addEventListener('click', () => {
            finish({ canceled: true });
        });
    });
}

function defaultForwardNativeFiles(input, files) {
    if (!input || !files?.length) return false;
    if (typeof DataTransfer !== 'function' || !input.isConnected) return false;
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
}

export function createWorldbookImportProtector({
    getSettings,
    getWorldNames,
    getBookOwners = () => [],
    trackImports = () => {},
    saveWorldbook,
    refreshWorldList = async () => {},
    onAfterImport = async () => {},
    onPreferenceChange = () => {},
    showToast = () => {},
    promptConflict = showWorldbookImportConflictModal,
    forwardNativeFiles = defaultForwardNativeFiles,
} = {}) {
    let _bypass = false;

    async function handleChange(event) {
        const input = event?.target;
        if (!input || input.id !== 'world_import_file' || input.type !== 'file') return null;

        const files = Array.from(input.files || []);
        if (files.length === 0) return null;

        const existingNames = getWorldNames?.() || [];
        const settings = getSettings?.() || {};
        if (_bypass || settings.protectWorldbookImportOverwrite === false) {
            trackImports(files.map((file) => file.name), existingNames);
            return { action: 'passthrough', intercepted: false };
        }

        const suffixOptions = normalizeSuffixOptionsFromSettings(settings);
        const plan = planWorldbookFileImport(files, existingNames, { suffixOptions });
        if (plan.conflicts.length === 0) {
            trackImports(files.map((file) => file.name), existingNames);
            return { action: 'passthrough', intercepted: false };
        }

        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        try { input.value = ''; } catch { /* ignore */ }

        const autoMode = settings.protectWorldbookImportMode === 'auto';
        if (!autoMode) {
            for (const item of plan.conflicts) {
                item.existingOwners = getBookOwners?.(item.originalName) || [];
            }
        }
        const decision = autoMode
            ? { canceled: false, policies: plan.conflicts.map(() => 'rename'), autoApplied: true }
            : await promptConflict({
                plan,
                totalFiles: files.length,
                existingNames,
                savedCustomSuffix: suffixOptions.customSuffix,
                isFirstTime: !settings.protectWorldbookImportIntroSeen,
            });
        if (!decision || decision.canceled) {
            return { action: 'canceled', intercepted: true, saved: [], forwarded: 0 };
        }

        if (decision.disableProtection) {
            onPreferenceChange({ introSeen: true, enabled: false });
        } else if (!decision.autoApplied) {
            onPreferenceChange({ introSeen: true, ...(decision.dontAskAgain ? { mode: 'auto' } : {}) });
        }

        const policies = Array.isArray(decision.policies) ? decision.policies : [];
        const customNames = Array.isArray(decision.customNames) ? decision.customNames : [];
        const toRename = [];
        const toForward = [
            ...plan.clean.map((item) => item.file),
            ...plan.passthrough.map((item) => item.file),
        ];

        const overwriteFiles = new WeakSet();
        plan.conflicts.forEach((conflict, index) => {
            const policy = policies[index] || 'rename';
            if (policy === 'overwrite') {
                overwriteFiles.add(conflict.file);
                toForward.push(conflict.file);
            } else if (policy === 'rename') toRename.push({ item: conflict, customName: customNames[index] || '' });
        });

        const saved = [];
        const errors = [];
        const cleanCleanTargetNames = plan.clean.map((i) => i.targetName);
        for (const { item, customName } of toRename) {
            let parsed;
            try {
                parsed = JSON.parse(await item.file.text());
            } catch {
                errors.push(`「${item.file.name}」不是有效的 JSON 文件`);
                continue;
            }
            if (!isValidWorldbookJson(parsed)) {
                errors.push(`「${item.file.name}」缺少有效的 entries 字段`);
                continue;
            }
            const knownBefore = getWorldNames?.() || [];
            const cleanCustom = String(customName ?? '').trim();
            if (cleanCustom) {
                const check = validateWorldbookFileName(cleanCustom);
                if (!check.ok) {
                    errors.push(check.error);
                    continue;
                }
            }
            const reservedNames = [...knownBefore, ...cleanCleanTargetNames, ...saved];
            let uniqueName = cleanCustom
                ? resolveUniqueWorldbookName(cleanCustom, reservedNames)
                : resolveUniqueWorldbookName(item.originalName, reservedNames, suffixOptions);
            let imported = false;
            const errorCountBeforeSave = errors.length;
            for (let attempt = 0; attempt < 8; attempt += 1) {
                const nameCheck = validateWorldbookFileName(uniqueName);
                if (!nameCheck.ok) {
                    errors.push(nameCheck.error);
                    break;
                }
                const res = await saveWorldbook(uniqueName, parsed, {
                    deferRefresh: true,
                    batchConflictCheck: true,
                });
                if (res?.ok) {
                    const savedName = res.name || uniqueName;
                    trackImports([`${savedName}.json`], knownBefore);
                    saved.push(savedName);
                    imported = true;
                    break;
                }
                if (res?.conflict) {
                    const latestNames = [
                        ...reservedNames,
                        ...(Array.isArray(res.directoryNames) ? res.directoryNames : []),
                        res.conflictName || uniqueName,
                    ];
                    const nextName = cleanCustom
                        ? resolveUniqueWorldbookName(cleanCustom, latestNames)
                        : resolveUniqueWorldbookName(item.originalName, latestNames, suffixOptions);
                    if (!nextName || nextName.toLowerCase() === uniqueName.toLowerCase()) {
                        errors.push(res.error || `保存「${uniqueName}」失败`);
                        break;
                    }
                    uniqueName = nextName;
                    continue;
                }
                errors.push(res?.error || `保存「${uniqueName}」失败`);
                break;
            }
            if (!imported && errors.length === errorCountBeforeSave) {
                errors.push(`保存「${uniqueName}」失败：世界书目录冲突重试次数过多`);
            }
        }

        if (saved.length > 0) {
            await refreshWorldList();
            await onAfterImport();
            showToast(
                'success',
                saved.length === 1
                    ? `已另存为「${saved[0]}」并保留原世界书`
                    : `已另存 ${saved.length} 本世界书（${saved.join('、')}）`,
            );
        }
        if (errors.length > 0) {
            showToast('error', errors[0]);
        }

        let forwardedCount = 0;
        if (toForward.length > 0) {
            const knownBeforeForward = getWorldNames?.() || [];
            trackImports(toForward.map((file) => file.name), knownBeforeForward);
            _bypass = true;
            let forwarded = false;
            try {
                forwarded = Boolean(await forwardNativeFiles(input, toForward));
            } finally {
                _bypass = false;
            }
            if (forwarded) {
                forwardedCount = toForward.length;
            } else {
                let fallbackSaved = 0;
                for (const file of toForward) {
                    const baseName = extractWorldbookJsonBaseName(file?.name);
                    if (!baseName) continue;
                    try {
                        const parsed = JSON.parse(await file.text());
                        if (!isValidWorldbookJson(parsed)) {
                            errors.push(`「${file.name}」缺少有效的 entries 字段`);
                            continue;
                        }
                        const saveOptions = overwriteFiles.has(file)
                            ? { deferRefresh: true, expectedExistingName: baseName }
                            : { deferRefresh: true };
                        const res = await saveWorldbook(baseName, parsed, saveOptions);
                        if (res?.ok) {
                            fallbackSaved += 1;
                            forwardedCount += 1;
                        } else {
                            errors.push(res?.error || `导入「${baseName}」失败`);
                        }
                    } catch (err) {
                        console.warn('[WorldbookOrganizer] worldbook import fallback save failed:', baseName, err);
                        errors.push(`导入「${baseName}」失败：${err?.message || err}`);
                    }
                }
                if (fallbackSaved > 0) {
                    await refreshWorldList();
                    await onAfterImport();
                }
                if (errors.length > 0) {
                    showToast('error', errors[0]);
                }
            }
        }

        return {
            action: 'applied',
            intercepted: true,
            saved,
            forwarded: forwardedCount,
            errors,
        };
    }

    return { handleChange };
}

function stripCopySuffix(raw) {
    return String(raw ?? '').trim().replace(/\s*\(\d+\)$/, '').trim().toLowerCase();
}

function countBookEntries(book) {
    if (!book || typeof book !== 'object') return 0;
    const entries = book.entries;
    if (Array.isArray(entries)) return entries.length;
    if (entries && typeof entries === 'object') return Object.keys(entries).length;
    return 0;
}

function matchImportedAvatars(importedArg, characters) {
    if (!importedArg || !Array.isArray(characters)) return [];
    const rawCandidate = typeof importedArg === 'string'
        ? importedArg
        : (importedArg.avatar || importedArg.file_name || importedArg.fileName || '');
    const clean = String(rawCandidate ?? '').trim();
    if (!clean) return [];
    const stem = charaFileName(clean);
    const matched = [];
    for (const ch of characters) {
        const avatar = String(ch?.avatar ?? '').trim();
        if (!avatar) continue;
        if (avatar === clean || avatar === `${clean}.png` || (stem && charaFileName(avatar) === stem)) {
            matched.push(avatar);
        }
    }
    return matched;
}

/**
 * Confirmation modal shown when a newly imported character card embeds a worldbook
 * that collides with or shares an existing worldbook.
 */
function showCharacterBookConflictModal({
    charName,
    conflictName,
    suggestedName,
    sharedCharNames = [],
    sharedOwners = [],
    existingNames = [],
    savedCustomSuffix = '',
    entryCount = 0,
}) {
    const ownersForPreview = Array.isArray(sharedOwners) && sharedOwners.length > 0 ? sharedOwners : sharedCharNames;
    const leadGroupHtml = `
        <div class="wbo-import-conflict-lead-group">
            <p class="wbo-import-conflict-lead">新导入的角色卡「<b>${esc(charName)}</b>」自带世界书「<b>${esc(conflictName)}</b>」（${entryCount} 条），与已有世界书重名。</p>
            <p class="wbo-import-conflict-lead is-note">酒馆原生导入不会自动为同名书改名，容易导致新旧角色卡共用或互相覆盖；可将新卡拆分为独立新书使用：</p>
        </div>
    `;

    const { dontAsk, disableBtn, footnote } = renderOnboardingExtrasHtml({
        disableAttr: 'data-char-import-choice="disable"',
        disableText: '不需要此保护，关闭并保持现状',
    });
    const previewHtml = renderComparisonPreviewHtml({
        originalName: conflictName,
        suggestedName,
        existingOwners: ownersForPreview,
        newMeta: `仅绑定到新卡「${charName}」· 独立共存`,
        allowInlineRename: true,
        savedCustomSuffix,
    });
    const formatPrimaryLabel = (name) => `另存为「${name}」并仅绑定此新卡`;

    const bodyHtml = `
        <div class="wbo-import-conflict-dialog" data-wbo-char-import-conflict>
            ${leadGroupHtml}
            ${previewHtml}
            ${dontAsk}
            <div class="wbo-import-conflict-actions">
                <button type="button" class="wbo-btn wbo-import-btn-safe" data-char-import-choice="rename">${esc(formatPrimaryLabel(suggestedName))}</button>
                <button type="button" class="wbo-btn wbo-import-btn-cancel" data-char-import-choice="keep">暂不拆分（保持共用）</button>
                ${disableBtn}
            </div>
            ${footnote}
        </div>
    `;

    return new Promise((resolve) => {
        let settled = false;
        const lifecycle = new AbortController();
        const finish = (result, closeModal = true) => {
            if (settled) return;
            settled = true;
            lifecycle.abort();
            if (closeModal && overlay.isConnected) {
                closeSubModal({ overlay });
            }
            resolve(result);
        };

        const { overlay, modal } = createSubModal('同名角色卡世界书保护', bodyHtml, {
            small: true,
            autoHeight: true,
            prompt: true,
            stack: true,
            windowClass: 'wbo-import-conflict-modal',
            onCleanup: () => finish({ choice: 'keep', canceled: true }, false),
        });

        const readDontAsk = () => Boolean(modal.querySelector('[data-import-dont-ask-again]')?.checked);
        const renameBtn = modal.querySelector('[data-char-import-choice="rename"]');
        const getChosenName = bindInlineRenameController({
            modal,
            originalName: conflictName,
            initialSuggestedName: suggestedName,
            existingNames,
            savedCustomSuffix,
            primaryBtn: renameBtn,
            formatPrimaryLabel,
        });

        document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && !ev.isComposing && overlay.isConnected) {
                ev.stopPropagation();
                finish({ choice: 'keep', canceled: true });
            }
        }, { capture: true, signal: lifecycle.signal });

        modal.querySelectorAll('[data-char-import-choice]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const raw = btn.getAttribute('data-char-import-choice');
                if (raw === 'rename') {
                    finish({
                        choice: 'rename',
                        customTargetName: getChosenName(),
                        dontAskAgain: readDontAsk(),
                    });
                } else if (raw === 'disable') {
                    finish({ choice: 'disable', disableProtection: true });
                } else {
                    finish({ choice: 'keep', dontAskAgain: false });
                }
            });
        });
    });
}

/**
 * Post-import detector for newly imported character cards whose embedded `character_book`
 * collides with an existing worldbook or shares a primary worldbook with another card.
 * Runs purely AFTER SillyTavern's native character import completes (never hijacks native upload).
 */
export function createCharacterImportBookProtector({
    getSettings,
    getCharacters,
    getWorldNames,
    getBookOwners = null,
    fetchFullCharacter,
    importEmbeddedBook,
    refreshAfterSplit = async () => {},
    onPreferenceChange = () => {},
    showToast = () => {},
    promptConflict = showCharacterBookConflictModal,
    delayMs = 300,
    recentHandledWindowMs = 9000,
} = {}) {
    const knownAvatars = new Set();
    const handledAvatars = new Map();
    const queuedAvatars = new Set();
    const pendingTimers = new Map();
    const suppressedCharNames = new Map();
    const recentWindowMs = Math.max(0, Number(recentHandledWindowMs) || 0);
    /** @type {Array<{ avatar: string, charName: string, primary: string, baseName: string, conflictName: string, sharedCharNames: string[], sharedOwners: Array<{ avatar: string, name: string, importTs: number, importTime: string }>, entryCount: number }>} */
    const queue = [];
    let baselineReady = false;
    let draining = false;
    let disposed = false;

    function syncBaseline(characters) {
        knownAvatars.clear();
        if (!Array.isArray(characters) || characters.length === 0) return;
        for (const ch of characters) {
            const avatar = String(ch?.avatar ?? '').trim();
            if (avatar) knownAvatars.add(avatar);
        }
        baselineReady = true;
    }

    function seedBaselineIfEmpty(characters) {
        if (disposed || baselineReady) return;
        if (!Array.isArray(characters) || characters.length === 0) return;
        syncBaseline(characters);
    }

    function clearPendingTimers() {
        const entries = [...pendingTimers.entries()];
        pendingTimers.clear();
        for (const [timer, resolve] of entries) {
            clearTimeout(timer);
            resolve?.();
        }
    }

    function suppressCharName(charName, durationMs = 15000) {
        const clean = stripCopySuffix(charName);
        if (!clean) return;
        suppressedCharNames.set(clean, Date.now() + Math.max(1000, Number(durationMs) || 15000));
    }

    function isCharNameSuppressed(charName) {
        const clean = stripCopySuffix(charName);
        if (!clean) return false;
        const expiry = suppressedCharNames.get(clean);
        if (!expiry) return false;
        if (Date.now() > expiry) {
            suppressedCharNames.delete(clean);
            return false;
        }
        return true;
    }

    function reset() {
        clearPendingTimers();
        queue.length = 0;
        queuedAvatars.clear();
        handledAvatars.clear();
        knownAvatars.clear();
        suppressedCharNames.clear();
        baselineReady = false;
        draining = false;
        disposed = false;
    }

    function dispose() {
        reset();
        disposed = true;
    }

    async function findSharedPrimaryOwners(targetAvatar, targetCharName, primary, settings) {
        const characters = getCharacters?.() || [];
        const cachedBindings = settings?.cachedCharBindings || {};
        const sharedOwners = [];
        const shallowCandidates = [];
        const targetStem = stripCopySuffix(charaFileName(targetAvatar));
        const targetCharStem = stripCopySuffix(targetCharName);
        const primaryStem = stripCopySuffix(primary);

        const pushOwner = (ch, fallbackName) => {
            const avatar = String(ch?.avatar ?? '').trim();
            const name = String(ch?.name || ch?.data?.name || fallbackName).trim() || avatar;
            const importTs = parseCharacterImportTimestamp(ch) || 0;
            const importTime = formatCharacterImportTime(ch);
            sharedOwners.push({ avatar, name, role: '主绑定', importTs, importTime });
        };

        for (const other of characters) {
            const otherAvatar = String(other?.avatar ?? '').trim();
            if (!otherAvatar || otherAvatar === targetAvatar) continue;
            const otherName = String(other?.name || other?.data?.name || charaFileName(otherAvatar)).trim() || otherAvatar;
            if (!other.shallow) {
                const otherPrimary = String(other?.data?.extensions?.world || '').trim();
                if (otherPrimary === primary) pushOwner(other, otherName);
                continue;
            }
            const cached = cachedBindings[otherAvatar];
            if (cached) {
                if (String(cached.primary || '').trim() === primary) pushOwner(other, cached.name || otherName);
                continue;
            }
            const otherStem = stripCopySuffix(charaFileName(otherAvatar));
            const otherCharStem = stripCopySuffix(otherName);
            const looksRelated = (
                (targetCharStem && otherCharStem === targetCharStem)
                || (targetStem && otherStem === targetStem)
                || (primaryStem && (otherCharStem === primaryStem || otherStem === primaryStem))
            );
            if (looksRelated && shallowCandidates.length < 3) {
                shallowCandidates.push({ avatar: otherAvatar, charName: otherName, shallowRef: other });
            }
        }

        if (sharedOwners.length === 0 && shallowCandidates.length > 0 && typeof fetchFullCharacter === 'function') {
            for (const cand of shallowCandidates) {
                if (disposed) break;
                try {
                    const fullOther = await fetchFullCharacter(cand.avatar);
                    const otherPrimary = String(fullOther?.data?.extensions?.world || '').trim();
                    if (otherPrimary === primary) {
                        pushOwner(
                            { ...cand.shallowRef, ...fullOther, avatar: cand.avatar },
                            cand.charName,
                        );
                    }
                } catch { /* ignore individual fetch failures */ }
            }
        }

        sharedOwners.sort((a, b) => {
            if (a.importTs && b.importTs) return a.importTs - b.importTs;
            if (a.importTs || b.importTs) return a.importTs ? -1 : 1;
            return a.name.localeCompare(b.name, 'zh-CN');
        });

        return {
            sharedCharNames: sharedOwners.map((owner) => owner.name),
            sharedOwners,
        };
    }

    async function inspectAvatar(avatar) {
        if (disposed || !avatar) return;
        const settings = getSettings?.() || {};
        if (settings.protectWorldbookImportOverwrite === false) return;
        if (typeof fetchFullCharacter !== 'function') return;

        let fullChar;
        try {
            fullChar = await fetchFullCharacter(avatar);
        } catch {
            return;
        }
        if (disposed || !fullChar) return;

        const book = fullChar?.data?.character_book;
        const entryCount = countBookEntries(book);
        if (entryCount <= 0) return;

        const charName = String(fullChar.name || fullChar.data?.name || charaFileName(avatar)).trim() || avatar;
        if (isCharNameSuppressed(charName)) return;
        const primary = String(fullChar.data?.extensions?.world || '').trim();
        const rawBookName = String(book.name || '').trim();
        const baseName = rawBookName || primary || `${charName}'s Lorebook`;
        const worldNamesSet = new Set(getWorldNames?.() || []);
        const hasValidPrimary = Boolean(primary && worldNamesSet.has(primary));

        let conflictName = '';
        let sharedCharNames = [];
        let sharedOwners = [];

        if (hasValidPrimary) {
            const found = await findSharedPrimaryOwners(avatar, charName, primary, settings);
            sharedCharNames = found.sharedCharNames;
            sharedOwners = found.sharedOwners;
            if (disposed || sharedCharNames.length === 0) return;
            conflictName = primary;
        } else {
            if (primary && worldNamesSet.has(primary)) {
                conflictName = primary;
            } else if (baseName && worldNamesSet.has(baseName)) {
                conflictName = baseName;
            } else {
                return;
            }
            if (typeof getBookOwners === 'function') {
                sharedOwners = getBookOwners(conflictName, avatar) || [];
            } else {
                sharedOwners = collectExistingBookOwners(conflictName, {
                    characters: getCharacters?.() || [],
                    cachedCharBindings: settings?.cachedCharBindings || {},
                    excludeAvatar: avatar,
                });
            }
        }

        if (queuedAvatars.has(avatar)) return;
        queuedAvatars.add(avatar);
        queue.push({
            avatar,
            charName,
            primary,
            baseName: rawBookName || conflictName || baseName,
            conflictName,
            sharedCharNames,
            sharedOwners,
            entryCount,
        });
    }

    async function drainQueue() {
        if (draining || disposed) return;
        draining = true;
        try {
            while (queue.length > 0 && !disposed) {
                const item = queue.shift();
                if (!item) continue;
                try {
                    const curSettings = getSettings?.() || {};
                    if (curSettings.protectWorldbookImportOverwrite === false) continue;

                    const worldNamesSet = new Set(getWorldNames?.() || []);
                    const suffixOptions = normalizeSuffixOptionsFromSettings(curSettings);
                    const suggestedName = resolveUniqueWorldbookName(item.baseName, worldNamesSet, suffixOptions);
                    const autoMode = curSettings.protectWorldbookImportMode === 'auto';
                    const rawPromptResult = autoMode
                        ? { choice: 'rename', autoApplied: true }
                        : await promptConflict({
                            charName: item.charName,
                            conflictName: item.conflictName,
                            suggestedName,
                            sharedCharNames: item.sharedCharNames,
                            sharedOwners: item.sharedOwners || [],
                            existingNames: [...worldNamesSet],
                            savedCustomSuffix: suffixOptions.customSuffix,
                            entryCount: item.entryCount,
                            isFirstTime: !curSettings.protectWorldbookImportIntroSeen,
                        });
                    const normalized = typeof rawPromptResult === 'string'
                        ? { choice: rawPromptResult }
                        : (rawPromptResult || { choice: 'keep' });
                    if (disposed) continue;
                    if (!normalized.autoApplied && !normalized.canceled) {
                        if (normalized.choice === 'disable' || normalized.disableProtection) {
                            onPreferenceChange({ introSeen: true, enabled: false });
                            continue;
                        }
                        onPreferenceChange({ introSeen: true, ...(normalized.dontAskAgain ? { mode: 'auto' } : {}) });
                    }
                    if (normalized.choice !== 'rename') continue;

                    const res = await importEmbeddedBook?.(item.avatar, {
                        renameOnConflict: true,
                        customTargetName: normalized.customTargetName || '',
                        settings: getSettings?.(),
                    });
                    if (disposed) continue;
                    if (res?.status === 'imported' && res.name) {
                        await refreshAfterSplit?.();
                        showToast?.(
                            'success',
                            `已另存为「${res.name}」并绑定到「${item.charName}」（旧书与老卡保持不变）`,
                        );
                    } else {
                        showToast?.('error', res?.error || '另存新世界书失败');
                    }
                } finally {
                    queuedAvatars.delete(item.avatar);
                }
            }
        } finally {
            draining = false;
        }
    }

    async function checkAvatars(importedArg = null, { fromExplicitImport = false } = {}) {
        if (disposed) return;
        const characters = getCharacters?.() || [];
        if (!Array.isArray(characters) || characters.length === 0) return;

        const targets = new Set();
        if (fromExplicitImport && importedArg) {
            const now = Date.now();
            for (const av of matchImportedAvatars(importedArg, characters)) {
                const handledAt = handledAvatars.get(av);
                if (handledAt && (now - handledAt) < recentWindowMs) continue;
                // Explicit CHARACTER_IMPORTED overrides stale handled guard (e.g. re-imported filename)
                handledAvatars.delete(av);
                targets.add(av);
            }
        }

        if (baselineReady) {
            for (const ch of characters) {
                const avatar = String(ch?.avatar ?? '').trim();
                if (avatar && !knownAvatars.has(avatar)) {
                    targets.add(avatar);
                }
            }
        }
        syncBaseline(characters);

        for (const avatar of targets) {
            if (handledAvatars.has(avatar)) continue;
            handledAvatars.set(avatar, Date.now());
            await inspectAvatar(avatar);
        }
        await drainQueue();
    }

    function scheduleCheck(importedArg = null, { fromExplicitImport = false } = {}) {
        if (disposed) return Promise.resolve();
        const waitMs = Math.max(0, Number(delayMs) || 0);
        if (waitMs === 0) {
            return checkAvatars(importedArg, { fromExplicitImport });
        }
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                pendingTimers.delete(timer);
                void checkAvatars(importedArg, { fromExplicitImport }).then(resolve, resolve);
            }, waitMs);
            pendingTimers.set(timer, resolve);
        });
    }

    function handleCharacterImported(importedArg) {
        return scheduleCheck(importedArg, { fromExplicitImport: true });
    }

    function handleCharacterListLoaded() {
        if (disposed || !baselineReady) return Promise.resolve();
        const characters = getCharacters?.() || [];
        const hasNewAvatar = characters.some((ch) => {
            const avatar = String(ch?.avatar ?? '').trim();
            return avatar && !knownAvatars.has(avatar);
        });
        if (!hasNewAvatar) return Promise.resolve();
        return scheduleCheck(null, { fromExplicitImport: false });
    }

    return {
        syncBaseline,
        seedBaselineIfEmpty,
        suppressCharName,
        handleCharacterImported,
        handleCharacterListLoaded,
        reset,
        dispose,
    };
}

function isCandidateCardFile(file) {
    const rawName = String(file?.name ?? '').trim();
    const ext = rawName.includes('.') ? rawName.split('.').pop().toLowerCase() : '';
    const mime = String(file?.type ?? '').toLowerCase();
    return ext === 'png' || ext === 'json' || mime === 'image/png' || mime === 'application/json';
}

function buildReservedWorldNames(existingWorldNames) {
    const reserved = new Set();
    if (existingWorldNames && typeof existingWorldNames[Symbol.iterator] === 'function') {
        for (const item of existingWorldNames) {
            const clean = String(item ?? '').trim().toLowerCase();
            if (clean) reserved.add(clean);
        }
    }
    return reserved;
}

/**
 * Resolve embedded character_book naming conflict against an existing worldbook set.
 *
 * @param {any} card
 * @param {Set<string>} existingNamesSet
 */
function resolveCardEmbeddedConflict(card, existingNamesSet) {
    const charName = String(card?.data?.name || card?.name || '').trim();
    const book = card?.data?.character_book;
    const entryCount = countBookEntries(book);
    if (!book || typeof book !== 'object' || entryCount <= 0) {
        return { hasEmbedded: false, charName, rawBookName: '', boundName: '', targetName: '', conflictName: '', entryCount: 0 };
    }

    const existingLower = new Set();
    if (existingNamesSet && typeof existingNamesSet[Symbol.iterator] === 'function') {
        for (const item of existingNamesSet) {
            const clean = String(item ?? '').trim().toLowerCase();
            if (clean) existingLower.add(clean);
        }
    }

    const rawBookName = String(book.name || '').trim();
    const boundName = String(card?.data?.extensions?.world || '').trim();
    const defaultLoreName = charName ? `${charName}'s Lorebook` : '';

    let targetName = '';
    let conflictName = '';
    if (rawBookName) {
        targetName = rawBookName;
        conflictName = existingLower.has(rawBookName.toLowerCase())
            ? rawBookName
            : (boundName && existingLower.has(boundName.toLowerCase()) ? boundName : '');
    } else {
        targetName = boundName || defaultLoreName || charName;
        for (const cand of [boundName, defaultLoreName, charName]) {
            if (cand && existingLower.has(cand.toLowerCase())) {
                conflictName = cand;
                break;
            }
        }
    }

    return {
        hasEmbedded: true,
        charName,
        rawBookName,
        boundName,
        targetName,
        conflictName,
        entryCount,
    };
}

/**
 * Parse candidate `.png`/`.json` character cards before SillyTavern's native import runs,
 * partitioning clean vs conflicting embedded worldbooks while leaving non-cards untouched.
 */
export async function planCharacterCardFileImport(files, existingWorldNames, { readCard = readReplacementCard, suffixOptions = null } = {}) {
    const reservedNames = buildReservedWorldNames(existingWorldNames);
    const clean = [];
    const conflicts = [];
    const passthrough = [];

    for (const file of Array.isArray(files) ? files : []) {
        if (!isCandidateCardFile(file)) {
            passthrough.push({ file });
            continue;
        }
        let parsed;
        try {
            parsed = await readCard(file);
        } catch {
            passthrough.push({ file });
            continue;
        }

        const info = resolveCardEmbeddedConflict(parsed?.card, reservedNames);
        if (!info.hasEmbedded) {
            passthrough.push({ file });
            continue;
        }

        if (!info.conflictName) {
            if (info.targetName) reservedNames.add(info.targetName.toLowerCase());
            clean.push({ file, parsed, targetName: info.targetName });
            continue;
        }

        const suggestedName = resolveUniqueWorldbookName(info.conflictName, reservedNames, suffixOptions);
        reservedNames.add(suggestedName.toLowerCase());
        conflicts.push({
            file,
            parsed,
            charName: info.charName || String(file?.name || '').trim(),
            originalName: info.conflictName,
            suggestedName,
            entryCount: info.entryCount,
            characterBook: parsed.card.data.character_book,
        });
    }

    return { clean, conflicts, passthrough };
}

function showCharacterFileImportConflictModal({
    plan,
    totalFiles,
    existingNames = [],
    savedCustomSuffix = '',
    isFirstTime = false,
}) {
    const { clean, conflicts, passthrough } = plan;
    const isSingleConflict = totalFiles === 1 && conflicts.length === 1;
    const single = conflicts[0];
    const title = isSingleConflict
        ? '同名世界书导入保护'
        : `同名世界书导入保护（${totalFiles} 个文件）`;
    const nonConflictCount = clean.length + passthrough.length;
    const { dontAsk, disableBtn, footnote } = renderOnboardingExtrasHtml({
        disableAttr: 'data-char-file-choice="disable"',
        disableText: '不需要此保护，关闭并按原生导入',
    });
    const singleLeadGroup = `
        <div class="wbo-import-conflict-lead-group">
            <p class="wbo-import-conflict-lead">新角色卡「<b>${esc(single.charName)}</b>」自带的世界书，与已有「<b>${esc(single.originalName)}</b>」重名。</p>
            <p class="wbo-import-conflict-lead is-note">酒馆原生导入同名角色卡时，会直接用新世界书覆盖旧卡的原世界书（或让两张卡共用同一本）。</p>
            ${isFirstTime ? `<p class="wbo-import-conflict-lead is-note">本插件可在导入前把新书自动顺延保存为独立新书，旧卡与旧书原样保留：</p>` : ''}
        </div>
    `;
    const singlePreview = renderComparisonPreviewHtml({
        originalName: single.originalName,
        suggestedName: single.suggestedName,
        existingOwners: single.existingOwners || [],
        newMeta: `新导入角色「${single.charName}」独立绑定 · 顺延共存`,
        allowInlineRename: true,
        savedCustomSuffix,
    });
    const formatPrimaryLabel = (name) => `顺延为「${name}」并导入`;

    const bodyHtml = isSingleConflict
        ? `
            <div class="wbo-import-conflict-dialog" data-wbo-char-file-conflict>
                ${singleLeadGroup}
                ${singlePreview}
                ${dontAsk}
                <div class="wbo-import-conflict-actions">
                    <button type="button" class="wbo-btn wbo-import-btn-safe" data-char-file-choice="rename">${esc(formatPrimaryLabel(single.suggestedName))}</button>
                    <button type="button" class="wbo-btn wbo-import-btn-native" data-char-file-choice="keep">按酒馆原生直接导入（可能覆盖或共用旧书）</button>
                    <button type="button" class="wbo-btn wbo-import-btn-cancel" data-char-file-choice="cancel">取消导入角色卡</button>
                </div>
                ${footnote}
                <div class="wbo-import-disable-row">${disableBtn}</div>
            </div>
        `
        : `
            <div class="wbo-import-conflict-dialog" data-wbo-char-file-conflict>
                <div class="wbo-import-conflict-lead-group">
                    <p class="wbo-import-conflict-lead">以下 <b>${conflicts.length}</b> 张角色卡的内嵌世界书与书库或同批卡片重名${nonConflictCount > 0 ? `（另有 ${nonConflictCount} 个不重名文件将按原样导入）` : ''}。</p>
                    <p class="wbo-import-conflict-lead is-note">酒馆原生直接导入会覆盖旧书或让多张卡共用同一本，建议一键顺延保留：</p>
                </div>
                <div class="wbo-import-conflict-list">
                    ${conflicts.map((item, index) => {
                        const ownerSummary = formatOwnersSummary(item.existingOwners);
                        return `
                        <div class="wbo-import-conflict-row" data-char-file-row="${index}">
                            <div class="wbo-import-conflict-meta">
                                <b>${esc(item.charName)}</b>
                                <small>「${esc(item.originalName)}」(${item.entryCount} 条) → 顺延为「${esc(item.suggestedName)}」</small>
                                ${ownerSummary ? `<small class="wbo-import-owner-hint">现有绑定：${esc(ownerSummary)}</small>` : ''}
                            </div>
                            <select class="wbo-select wbo-import-conflict-select" data-char-file-policy="${index}" aria-label="处理 ${esc(item.charName)}">
                                <option value="rename" selected>顺延为「${esc(item.suggestedName)}」</option>
                                <option value="keep">按酒馆原生导入（可能覆盖或共用）</option>
                                <option value="skip">跳过</option>
                            </select>
                        </div>
                    `;
                    }).join('')}
                </div>
                ${dontAsk}
                <div class="wbo-import-conflict-actions">
                    <button type="button" class="wbo-btn wbo-import-btn-safe" data-char-file-batch="apply">一键全部加后缀导入</button>
                    <button type="button" class="wbo-btn wbo-import-btn-native" data-char-file-batch="keep-all">全部按酒馆原生导入（可能覆盖或共用旧书）</button>
                    <button type="button" class="wbo-btn wbo-import-btn-cancel" data-char-file-choice="cancel">取消导入角色卡</button>
                    ${disableBtn}
                </div>
                ${footnote}
            </div>
        `;

    return new Promise((resolve) => {
        let settled = false;
        const lifecycle = new AbortController();
        const finish = (result, closeModal = true) => {
            if (settled) return;
            settled = true;
            lifecycle.abort();
            if (closeModal && overlay.isConnected) {
                closeSubModal({ overlay });
            }
            resolve(result);
        };

        const { overlay, modal } = createSubModal(title, bodyHtml, {
            small: true,
            autoHeight: true,
            prompt: true,
            stack: true,
            windowClass: 'wbo-import-conflict-modal',
            onCleanup: () => finish({ canceled: true }, false),
        });

        const readDontAsk = () => Boolean(modal.querySelector('[data-import-dont-ask-again]')?.checked);

        document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && !ev.isComposing && overlay.isConnected) {
                ev.stopPropagation();
                finish({ canceled: true });
            }
        }, { capture: true, signal: lifecycle.signal });

        if (isSingleConflict) {
            const renameBtn = modal.querySelector('[data-char-file-choice="rename"]');
            const getChosenName = bindInlineRenameController({
                modal,
                originalName: single.originalName,
                initialSuggestedName: single.suggestedName,
                existingNames,
                savedCustomSuffix,
                primaryBtn: renameBtn,
                formatPrimaryLabel,
            });
            modal.querySelectorAll('[data-char-file-choice]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const choice = btn.getAttribute('data-char-file-choice');
                    if (choice === 'rename') {
                        finish({
                            canceled: false,
                            policies: ['rename'],
                            customNames: [getChosenName()],
                            dontAskAgain: readDontAsk(),
                        });
                    } else if (choice === 'keep') {
                        finish({ canceled: false, policies: ['keep'], dontAskAgain: false });
                    } else if (choice === 'disable') {
                        finish({ canceled: false, policies: ['keep'], disableProtection: true });
                    } else {
                        finish({ canceled: true });
                    }
                });
            });
            return;
        }

        const applyBtn = modal.querySelector('[data-char-file-batch="apply"]');
        const selects = [...modal.querySelectorAll('[data-char-file-policy]')];
        let customized = false;
        for (const select of selects) {
            select.addEventListener('change', () => {
                customized = true;
                if (applyBtn) applyBtn.textContent = '按所选方案导入';
            });
        }

        applyBtn?.addEventListener('click', () => {
            const policies = customized
                ? selects.map((sel) => sel.value || 'rename')
                : conflicts.map(() => 'rename');
            finish({ canceled: false, policies, dontAskAgain: readDontAsk() });
        });
        modal.querySelector('[data-char-file-batch="keep-all"]')?.addEventListener('click', () => {
            finish({ canceled: false, policies: conflicts.map(() => 'keep'), dontAskAgain: false });
        });
        modal.querySelector('[data-char-file-choice="disable"]')?.addEventListener('click', () => {
            finish({ canceled: false, policies: conflicts.map(() => 'keep'), disableProtection: true });
        });
        modal.querySelector('[data-char-file-choice="cancel"]')?.addEventListener('click', () => {
            finish({ canceled: true });
        });
    });
}

function defaultForwardDropFiles(target, files) {
    if (!target || !files?.length) return false;
    if (typeof DataTransfer !== 'function' || typeof DragEvent !== 'function') return false;
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    const dropEvent = new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
    });
    if (!dropEvent.dataTransfer || dropEvent.dataTransfer.files.length !== files.length) {
        return false;
    }
    target.dispatchEvent(dropEvent);
    return true;
}

let _cachedSyntheticDropSupport = null;
function checkSyntheticDropSupport() {
    if (_cachedSyntheticDropSupport !== null) return _cachedSyntheticDropSupport;
    try {
        if (typeof DataTransfer !== 'function' || typeof DragEvent !== 'function' || typeof File !== 'function') {
            _cachedSyntheticDropSupport = false;
            return false;
        }
        const dt = new DataTransfer();
        dt.items.add(new File(['x'], 'probe.json', { type: 'application/json' }));
        const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
        _cachedSyntheticDropSupport = Boolean(ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length === 1);
    } catch {
        _cachedSyntheticDropSupport = false;
    }
    return _cachedSyntheticDropSupport;
}

/**
 * Pre-import protection for `#character_import_file` (and drop uploads when supported):
 * only pauses native character card import when an embedded `character_book` collides
 * with an existing worldbook, allowing the user to rename the card's embedded book to `(1)`
 * before SillyTavern overwrites the existing book on disk.
 */
export function createCharacterFileImportProtector({
    getSettings,
    getWorldNames,
    getBookOwners = () => [],
    readCard = readReplacementCard,
    rewriteCardFile = rewriteCharacterCardWorldbookFile,
    ensureWorldbookSaved = async () => ({ status: 'exists' }),
    refreshAfterImport = async () => {},
    onExplicitKeep = () => {},
    onPreferenceChange = () => {},
    showToast = () => {},
    promptConflict = showCharacterFileImportConflictModal,
    forwardInputFiles = defaultForwardNativeFiles,
    forwardDropFiles = defaultForwardDropFiles,
    fallbackDelayMs = 900,
    canInterceptDrop = checkSyntheticDropSupport,
} = {}) {
    let _bypass = false;
    let _disposed = false;
    const _fallbackTimers = new Map();
    const usesDefaultInputForwarder = forwardInputFiles === defaultForwardNativeFiles;

    function clearFallbackTimers() {
        const entries = [..._fallbackTimers.entries()];
        _fallbackTimers.clear();
        for (const [timer, resolve] of entries) {
            clearTimeout(timer);
            resolve?.();
        }
    }

    function reset() {
        clearFallbackTimers();
        _bypass = false;
        _disposed = false;
    }

    function dispose() {
        clearFallbackTimers();
        _bypass = false;
        _disposed = true;
    }

    function scheduleFallbackSaves(renamedEntries) {
        if (!renamedEntries.length || _disposed) return Promise.resolve();
        const run = async () => {
            if (_disposed) return;
            let createdAny = false;
            for (const entry of renamedEntries) {
                if (_disposed) break;
                const bookPayload = entry.book && typeof entry.book === 'object'
                    ? { ...entry.book, name: entry.name }
                    : null;
                if (!bookPayload) continue;
                try {
                    const res = await ensureWorldbookSaved(entry.name, bookPayload);
                    if (res?.status === 'created') createdAny = true;
                } catch (err) {
                    console.warn('[WorldbookOrganizer] character book fallback save failed:', entry.name, err);
                    showToast('warning', `顺延世界书「${entry.name}」兜底保存失败：${err?.message || err}`);
                }
            }
            if (createdAny && !_disposed) {
                await refreshAfterImport();
            }
        };

        const waitMs = Math.max(0, Number(fallbackDelayMs) || 0);
        if (waitMs === 0) return run();
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                _fallbackTimers.delete(timer);
                void run().then(resolve, resolve);
            }, waitMs);
            _fallbackTimers.set(timer, resolve);
        });
    }

    async function processFiles(files, forwardFn) {
        try {
            const existingNames = getWorldNames?.() || [];
            const settings = getSettings?.() || {};
            const suffixOptions = normalizeSuffixOptionsFromSettings(settings);
            const plan = await planCharacterCardFileImport(files, existingNames, { readCard, suffixOptions });
            if (_disposed) return { action: 'disposed', intercepted: true, forwarded: 0, renamed: [] };

            if (plan.conflicts.length === 0) {
                let ok = false;
                let forwardErr = null;
                _bypass = true;
                try {
                    ok = await forwardFn(files);
                } catch (err) {
                    forwardErr = err;
                } finally {
                    _bypass = false;
                }
                if (forwardErr || ok === false) {
                    showToast('error', `角色卡导入转发失败${forwardErr ? `：${forwardErr?.message || forwardErr}` : '，请重试导入'}`);
                    return { action: 'forward-failed', intercepted: true, forwarded: 0, renamed: [] };
                }
                return { action: 'passthrough', intercepted: true, forwarded: files.length, renamed: [] };
            }

            const autoMode = settings.protectWorldbookImportMode === 'auto';
            if (!autoMode) {
                for (const item of plan.conflicts) {
                    item.existingOwners = getBookOwners?.(item.originalName) || [];
                }
            }
            const decision = autoMode
                ? { canceled: false, policies: plan.conflicts.map(() => 'rename'), autoApplied: true }
                : await promptConflict({
                    plan,
                    totalFiles: files.length,
                    existingNames,
                    savedCustomSuffix: suffixOptions.customSuffix,
                    isFirstTime: !settings.protectWorldbookImportIntroSeen,
                });
            if (_disposed || !decision || decision.canceled) {
                return { action: 'canceled', intercepted: true, forwarded: 0, renamed: [] };
            }

            if (decision.disableProtection) {
                onPreferenceChange({ introSeen: true, enabled: false });
            } else if (!decision.autoApplied) {
                onPreferenceChange({ introSeen: true, ...(decision.dontAskAgain ? { mode: 'auto' } : {}) });
            }

            const policies = Array.isArray(decision.policies) ? decision.policies : [];
            const customNames = Array.isArray(decision.customNames) ? decision.customNames : [];
            const outFiles = [
                ...plan.clean.map((item) => item.file),
                ...plan.passthrough.map((item) => item.file),
            ];
            const renamedEntries = [];
            let rewriteFailed = false;

            const cleanBatchTargets = plan.clean.map((item) => item.targetName).filter(Boolean);
            plan.conflicts.forEach((conflict, index) => {
                const policy = policies[index] || 'rename';
                if (policy === 'skip') return;
                if (policy === 'keep') {
                    onExplicitKeep(conflict.charName);
                    outFiles.push(conflict.file);
                    return;
                }
                const knownBefore = getWorldNames?.() || [];
                const alreadyReserved = [...cleanBatchTargets, ...renamedEntries.map((entry) => entry.name)];
                const rawCustom = String(customNames[index] ?? '').trim();
                const customCheck = rawCustom ? validateWorldbookFileName(rawCustom) : { ok: false };
                const cleanCustom = customCheck.ok ? customCheck.clean : '';
                if (rawCustom && !customCheck.ok) {
                    showToast('warning', customCheck.error);
                }
                const targetName = cleanCustom
                    ? resolveUniqueWorldbookName(cleanCustom, [...knownBefore, ...alreadyReserved])
                    : resolveUniqueWorldbookName(conflict.originalName, [...knownBefore, ...alreadyReserved], suffixOptions);
                try {
                    const rewrittenFile = rewriteCardFile(conflict.parsed, targetName);
                    outFiles.push(rewrittenFile);
                    renamedEntries.push({ name: targetName, book: conflict.characterBook });
                } catch (err) {
                    rewriteFailed = true;
                    showToast('error', `重命名角色卡「${conflict.charName}」内嵌世界书失败：${err?.message || err}`);
                }
            });

            if (outFiles.length === 0) {
                return { action: rewriteFailed ? 'error' : 'applied', intercepted: true, forwarded: 0, renamed: [] };
            }

            let forwarded = 0;
            let forwardError = null;
            _bypass = true;
            try {
                const ok = await forwardFn(outFiles);
                if (ok !== false) forwarded = outFiles.length;
            } catch (err) {
                forwardError = err;
            } finally {
                _bypass = false;
            }

            if (forwarded > 0) {
                if (renamedEntries.length > 0) {
                    showToast(
                        'success',
                        renamedEntries.length === 1
                            ? `已将新角色卡内嵌世界书顺延为「${renamedEntries[0].name}」导入（旧书与老卡保持不变）`
                            : `已将 ${renamedEntries.length} 张角色卡的内嵌世界书顺延保留（${renamedEntries.map((e) => e.name).join('、')}）`,
                    );
                    void scheduleFallbackSaves(renamedEntries);
                }
            } else {
                showToast(
                    'error',
                    `角色卡导入转发失败${forwardError ? `：${forwardError?.message || forwardError}` : '，已取消顺延世界书保存，请重试'}`,
                );
            }

            return {
                action: forwarded > 0 ? 'applied' : 'forward-failed',
                intercepted: true,
                forwarded,
                renamed: forwarded > 0 ? renamedEntries.map((e) => e.name) : [],
            };
        } catch (err) {
            _bypass = false;
            showToast('error', `角色卡导入保护失败：${err?.message || err}`);
            return {
                action: 'error',
                intercepted: true,
                forwarded: 0,
                renamed: [],
                error: String(err?.message || err),
            };
        }
    }

    async function handleInputChange(event) {
        const input = event?.target;
        if (!input || input.id !== 'character_import_file' || input.type !== 'file') return null;
        const files = Array.from(input.files || []);
        if (files.length === 0) return null;

        const settings = getSettings?.() || {};
        if (_bypass || _disposed || settings.protectWorldbookImportOverwrite === false) {
            return { action: 'passthrough', intercepted: false };
        }
        if (!files.some(isCandidateCardFile)) {
            return { action: 'passthrough', intercepted: false };
        }
        if (usesDefaultInputForwarder && typeof DataTransfer !== 'function') {
            return { action: 'passthrough', intercepted: false };
        }

        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        try { input.value = ''; } catch { /* ignore */ }

        return processFiles(files, (outFiles) => forwardInputFiles(input, outFiles));
    }

    async function handleDrop(event) {
        if (_bypass || _disposed || !canInterceptDrop()) return null;
        const settings = getSettings?.() || {};
        if (settings.protectWorldbookImportOverwrite === false) return null;

        const targetEl = event?.target;
        if (targetEl?.closest?.('.wbo-modal, [data-wbo-modal], input, textarea')) return null;

        const files = Array.from(event?.dataTransfer?.files || []);
        if (files.length === 0 || !files.some(isCandidateCardFile)) return null;

        event.preventDefault?.();
        event.stopImmediatePropagation?.();

        return processFiles(files, (outFiles) => forwardDropFiles(targetEl, outFiles));
    }

    return {
        handleInputChange,
        handleDrop,
        reset,
        dispose,
    };
}
