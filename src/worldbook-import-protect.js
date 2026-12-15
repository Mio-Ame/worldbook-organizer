/**
 * Worldbook JSON import overwrite protection.
 * Lets non-conflicting imports pass straight through to SillyTavern's native handler,
 * while giving users a safe "save as (1)" option when a matching worldbook already exists.
 */

import { extractWorldbookJsonBaseName, resolveUniqueWorldbookName } from './core/worldbook-name.js';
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
export function planWorldbookFileImport(files, existingWorldNames) {
    const existingSet = new Set();
    if (existingWorldNames && typeof existingWorldNames[Symbol.iterator] === 'function') {
        for (const item of existingWorldNames) {
            const clean = String(item ?? '').trim();
            if (clean) existingSet.add(clean);
        }
    }

    const reservedNames = new Set(existingSet);
    const seenClean = new Set();
    const preliminary = [];

    for (const file of Array.isArray(files) ? files : []) {
        const baseName = extractWorldbookJsonBaseName(file?.name);
        if (!baseName) {
            preliminary.push({ kind: 'passthrough', file });
            continue;
        }
        if (!existingSet.has(baseName) && !seenClean.has(baseName)) {
            seenClean.add(baseName);
            reservedNames.add(baseName);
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
            const suggestedName = resolveUniqueWorldbookName(item.originalName, reservedNames);
            reservedNames.add(suggestedName);
            conflicts.push({
                file: item.file,
                originalName: item.originalName,
                suggestedName,
            });
        }
    }

    return { clean, conflicts, passthrough };
}

export function showWorldbookImportConflictModal({ plan, totalFiles }) {
    const { clean, conflicts, passthrough } = plan;
    const isSingleConflict = totalFiles === 1 && conflicts.length === 1;
    const single = conflicts[0];
    const title = isSingleConflict
        ? '世界书导入重名保护'
        : `世界书导入重名保护（${totalFiles} 个文件）`;

    const nonConflictCount = clean.length + passthrough.length;
    const bodyHtml = isSingleConflict
        ? `
            <div class="wbo-import-conflict-dialog" data-wbo-import-conflict>
                <p class="wbo-import-conflict-lead">书库中已存在「<b>${esc(single.originalName)}</b>」。直接导入会覆盖原有世界书，请选择处理方式：</p>
                <div class="wbo-import-conflict-actions">
                    <button type="button" class="wbo-btn wbo-btn-primary" data-import-choice="rename">另存为「${esc(single.suggestedName)}」并保留旧书</button>
                    <button type="button" class="wbo-btn" data-import-choice="overwrite">覆盖原有「${esc(single.originalName)}」</button>
                    <button type="button" class="wbo-btn wbo-btn-subtle" data-import-choice="cancel">取消</button>
                </div>
            </div>
        `
        : `
            <div class="wbo-import-conflict-dialog" data-wbo-import-conflict>
                <p class="wbo-import-conflict-lead">以下 <b>${conflicts.length}</b> 个世界书文件与书库重名${nonConflictCount > 0 ? `（另有 ${nonConflictCount} 个不重名文件将正常导入）` : ''}：</p>
                <div class="wbo-import-conflict-list">
                    ${conflicts.map((item, index) => `
                        <div class="wbo-import-conflict-row" data-import-conflict-row="${index}">
                            <div class="wbo-import-conflict-meta">
                                <b>${esc(item.originalName)}</b>
                                <small>→ 保留旧书并另存为「${esc(item.suggestedName)}」</small>
                            </div>
                            <select class="wbo-select wbo-import-conflict-select" data-import-item-policy="${index}" aria-label="处理 ${esc(item.originalName)}">
                                <option value="rename" selected>另存为「${esc(item.suggestedName)}」</option>
                                <option value="overwrite">覆盖原有「${esc(item.originalName)}」</option>
                                <option value="skip">跳过</option>
                            </select>
                        </div>
                    `).join('')}
                </div>
                <div class="wbo-import-conflict-actions">
                    <button type="button" class="wbo-btn wbo-btn-primary" data-import-batch="apply">一键全部加后缀保留</button>
                    <button type="button" class="wbo-btn" data-import-batch="overwrite-all">全部覆盖原有</button>
                    <button type="button" class="wbo-btn wbo-btn-subtle" data-import-choice="cancel">取消</button>
                </div>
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
            stack: true,
            windowClass: 'wbo-import-conflict-modal',
            onCleanup: () => finish({ canceled: true }, false),
        });

        document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && !ev.isComposing && overlay.isConnected) {
                ev.stopPropagation();
                finish({ canceled: true });
            }
        }, { capture: true, signal: lifecycle.signal });

        if (isSingleConflict) {
            modal.querySelectorAll('[data-import-choice]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const choice = btn.getAttribute('data-import-choice');
                    if (choice === 'rename') finish({ canceled: false, policies: ['rename'] });
                    else if (choice === 'overwrite') finish({ canceled: false, policies: ['overwrite'] });
                    else finish({ canceled: true });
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
            finish({ canceled: false, policies });
        });
        modal.querySelector('[data-import-batch="overwrite-all"]')?.addEventListener('click', () => {
            finish({ canceled: false, policies: conflicts.map(() => 'overwrite') });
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
    trackImports = () => {},
    saveWorldbook,
    refreshWorldList = async () => {},
    onAfterImport = async () => {},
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

        const plan = planWorldbookFileImport(files, existingNames);
        if (plan.conflicts.length === 0) {
            trackImports(files.map((file) => file.name), existingNames);
            return { action: 'passthrough', intercepted: false };
        }

        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        try { input.value = ''; } catch { /* ignore */ }

        const decision = await promptConflict({ plan, totalFiles: files.length });
        if (!decision || decision.canceled) {
            return { action: 'canceled', intercepted: true, saved: [], forwarded: 0 };
        }

        const policies = Array.isArray(decision.policies) ? decision.policies : [];
        const toRename = [];
        const toForward = [
            ...plan.clean.map((item) => item.file),
            ...plan.passthrough.map((item) => item.file),
        ];

        plan.conflicts.forEach((conflict, index) => {
            const policy = policies[index] || 'rename';
            if (policy === 'overwrite') toForward.push(conflict.file);
            else if (policy === 'rename') toRename.push(conflict);
        });

        const saved = [];
        const errors = [];
        for (const item of toRename) {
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
            const uniqueName = resolveUniqueWorldbookName(item.originalName, [...knownBefore, ...saved]);
            trackImports([`${uniqueName}.json`], knownBefore);
            const res = await saveWorldbook(uniqueName, parsed, { deferRefresh: true });
            if (res?.ok) {
                saved.push(res.name || uniqueName);
            } else {
                errors.push(res?.error || `保存「${uniqueName}」失败`);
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
                        if (!isValidWorldbookJson(parsed)) continue;
                        const res = await saveWorldbook(baseName, parsed, { deferRefresh: true });
                        if (res?.ok) {
                            fallbackSaved += 1;
                            forwardedCount += 1;
                        }
                    } catch { /* ignore */ }
                }
                if (fallbackSaved > 0) {
                    await refreshWorldList();
                    await onAfterImport();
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
