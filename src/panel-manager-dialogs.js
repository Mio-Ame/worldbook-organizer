import { createPagedList } from './chunked-dom-sync.js';
/** Group management, batch operations and book metadata dialogs. */
import { bookGroupLabel } from './worldbook-labels.js';
import { syncChevronIcon } from './group-chevron-icon.js';
import { isPhoneLike } from './core/env.js';
import { createChunkedDomSync } from './chunked-dom-sync.js';
import { createWorldbookHTMLListRenderer as createChunkedListRenderer } from './worldbook-picker-list.js';
import {
    _callbacks,
    _modalWindowCleanupMap,
    _previewCache,
    applyThemeClass,
    attachModalWindowControls,
    applyPanelAdaptiveFlags,
    bindDrawerSafeBubbleGuard,
    bindImeSafeEnter,
    bringOverlayToFront,
    CLOSE_SVG,
    closeSubModal,
    createSubModal,
    esc,
    GROUP_MGR_OVERLAY_ID,
    isDesktopAutoFocusAllowed,
    MANAGER_OVERLAY_ID,
    openInlineTextPrompt,
    showUndoBanner,
} from './panel-window.js';
import {
    applyTauriSurface,
    deleteWorldbooksFromHost,
    getCharLoreEntries,
    getCharactersInMemory,
    getPowerUserSettings,
    realRenameWorldbook,
    showToast,
} from './host.js';
import {
    addCustomGroup,
    buildCharacterBindingIndex,
    buildPersonaBindingIndex,
    cleanupDeletedWorldSettings,
    GROUP_COLOR_PALETTE,
    moveSectionOrder,
    partitionGroupPickerBooks,
    pushUndoSnapshot,
    SPECIAL_GROUPS,
} from './core.js';

/**
 * Return deduplicated list of existing worldbook names belonging to the given custom group IDs.
 * Excludes stale/non-existent assignment references.
 */
export function collectExistingGroupBookNames(classification, groupIds) {
    const idSet = new Set(Array.isArray(groupIds) ? groupIds : []);
    if (idSet.size === 0) return [];
    const seen = new Set();
    const out = [];
    for (const grp of classification?.customGroups || []) {
        if (!idSet.has(grp?.id)) continue;
        for (const book of grp.books || []) {
            const name = String(book?.realName ?? '').trim();
            if (!name || seen.has(name)) continue;
            seen.add(name);
            out.push(name);
        }
    }
    return out;
}

/**
 * Remove custom group records from settings only (moving any remaining books to ungrouped).
 */
export function deleteGroupRecordsOnly(settings, groupIds, { pushUndo = false, undoLabel = '删除分组' } = {}) {
    const idSet = new Set(Array.isArray(groupIds) ? groupIds : []);
    if (!settings || idSet.size === 0) return { removedNames: [], affectedCount: 0 };
    const removedNames = (settings.groups || []).filter((g) => idSet.has(g.id)).map((g) => g.name);
    if (removedNames.length === 0) return { removedNames: [], affectedCount: 0 };
    const affectedCount = Object.values(settings.assignments || {}).filter((assigned) => idSet.has(assigned)).length;
    if (pushUndo) {
        pushUndoSnapshot(settings, { count: affectedCount, label: undoLabel });
    }
    settings.groups = (settings.groups || []).filter((g) => !idSet.has(g.id));
    for (const [book, assigned] of Object.entries(settings.assignments || {})) {
        if (idSet.has(assigned)) delete settings.assignments[book];
    }
    if (settings.bookOrders && typeof settings.bookOrders === 'object') {
        for (const id of idSet) delete settings.bookOrders[id];
    }
    if (idSet.has(settings.activeFilterGroupId)) {
        settings.activeFilterGroupId = SPECIAL_GROUPS.DEFAULT;
    }
    return { removedNames, affectedCount };
}

/**
 * Execute group deletion with optional serial permanent deletion of existing books in those groups.
 */
export async function executeDeleteGroups({
    settings,
    classification,
    groupIds,
    deleteBooks = false,
    deleteWorldbooks = deleteWorldbooksFromHost,
    cleanupDeleted = cleanupDeletedWorldSettings,
    onMutation = null,
    pushUndo = true,
} = {}) {
    const idSet = new Set(Array.isArray(groupIds) ? groupIds : []);
    const existingBooks = collectExistingGroupBookNames(classification, [...idSet]);
    let deletedBooks = [];
    let failedBooks = [];
    const shouldDeleteBooks = Boolean(deleteBooks) && existingBooks.length > 0;
    if (shouldDeleteBooks) {
        const res = await deleteWorldbooks(existingBooks);
        deletedBooks = Array.isArray(res?.deleted) ? res.deleted : [];
        failedBooks = Array.isArray(res?.failed) ? res.failed : [];
        if (deletedBooks.length > 0) {
            cleanupDeleted(settings, deletedBooks);
        }
    }
    const { removedNames, affectedCount } = deleteGroupRecordsOnly(settings, [...idSet], {
        pushUndo: pushUndo && !shouldDeleteBooks,
        undoLabel: '删除分组',
    });
    if (typeof onMutation === 'function') {
        await onMutation({ save: true });
    }
    return {
        removedNames,
        affectedCount,
        deletedBooks,
        failedBooks,
        deletedWithBooks: shouldDeleteBooks,
    };
}

const GROUP_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Strictly validate a 6-digit CSS hex color (`#rrggbb`) to reject invalid strings and prevent CSS injection.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function parseStrictGroupHexColor(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!GROUP_HEX_COLOR_RE.test(trimmed)) return null;
    return trimmed.toLowerCase();
}

/**
 * Normalize a group color to a strict 6-digit hex string with a safe palette fallback.
 * @param {unknown} raw
 * @param {string} [fallback]
 * @returns {string}
 */
export function normalizeGroupHexColor(raw, fallback = GROUP_COLOR_PALETTE[0]) {
    return parseStrictGroupHexColor(raw)
        || parseStrictGroupHexColor(fallback)
        || GROUP_COLOR_PALETTE[0];
}

function isPaletteGroupColor(hex) {
    const normalized = parseStrictGroupHexColor(hex);
    if (!normalized) return false;
    return GROUP_COLOR_PALETTE.some((c) => c.toLowerCase() === normalized);
}

/**
 * Render shared group color picker (preset palette swatches + custom color picker + 6-digit HEX input).
 * @param {{ initialColor?: string, fallbackColor?: string, variant?: 'inline' | 'modal' }} [opts]
 * @returns {string}
 */
export function renderGroupColorPickerHtml({
    initialColor = '',
    fallbackColor = GROUP_COLOR_PALETTE[0],
    variant = 'modal',
} = {}) {
    const safeColor = normalizeGroupHexColor(initialColor, fallbackColor);
    const isCustom = !isPaletteGroupColor(safeColor);
    const customControlsHtml = `
        <div class="wbo-group-color-custom-group" data-group-color-custom-group>
            <label class="wbo-group-color-custom-btn${isCustom ? ' is-selected' : ''}" data-group-color-custom-wrap style="--wbo-group-custom-color:${esc(safeColor)}" title="自定义颜色">
                <span class="wbo-group-color-custom-dot" aria-hidden="true"><svg class="wbo-group-color-custom-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg></span>
                <input type="color" class="wbo-group-color-native" spellcheck="false" data-group-color-native value="${esc(safeColor)}" aria-label="自定义分组颜色">
                <span class="wbo-sr-only">自定义颜色</span>
            </label>
        </div>
    `;
    if (variant === 'inline') {
        const presetHtml = GROUP_COLOR_PALETTE.map((color, index) => {
            const selected = color.toLowerCase() === safeColor;
            return `<button type="button" class="wbo-inline-group-swatch${selected ? ' is-selected' : ''}" data-inline-group-color="${esc(color)}" style="--wbo-inline-group-color:${esc(color)}" role="radio" aria-checked="${selected}" aria-label="颜色 ${index + 1}" title="颜色 ${index + 1}"><span aria-hidden="true"></span></button>`;
        }).join('');
        return `
            <div class="wbo-group-color-picker is-inline" data-group-color-picker>
                <div class="wbo-inline-group-palette" role="radiogroup" aria-label="分组颜色">
                    ${presetHtml}
                </div>
                ${customControlsHtml}
            </div>
        `;
    }
    const presetHtml = GROUP_COLOR_PALETTE.map((color) => {
        const selected = color.toLowerCase() === safeColor;
        return `<button type="button" class="wbo-swatch${selected ? ' is-selected' : ''}" data-color="${esc(color)}" style="background:${esc(color)}" aria-label="颜色 ${esc(color)}"></button>`;
    }).join('');
    return `
        <div class="wbo-group-color-picker is-modal" data-group-color-picker>
            <div class="wbo-swatches">${presetHtml}</div>
            ${customControlsHtml}
        </div>
    `;
}

/**
 * Bind interactive preset/custom color selection for a shared group color picker root.
 * @param {HTMLElement | null} root
 * @param {{ initialColor?: string, fallbackColor?: string }} [opts]
 * @returns {{ getColor: () => string, isHexInputValid: () => boolean, setColor: (raw: unknown) => boolean }}
 */
export function bindGroupColorPicker(root, {
    initialColor = '',
    fallbackColor = GROUP_COLOR_PALETTE[0],
} = {}) {
    let chosenColor = normalizeGroupHexColor(initialColor, fallbackColor);
    if (!root) {
        return {
            getColor: () => chosenColor,
            isHexInputValid: () => true,
            setColor: (raw) => {
                const parsed = parseStrictGroupHexColor(raw);
                if (!parsed) return false;
                chosenColor = parsed;
                return true;
            },
        };
    }

    const customWrap = root.querySelector('[data-group-color-custom-wrap]');
    const nativeInput = root.querySelector('[data-group-color-native]');
    const hexInput = root.querySelector('[data-group-color-hex]');

    const syncVisuals = ({ syncHexText = true } = {}) => {
        let matchedPreset = false;
        const presetBtns = root.querySelectorAll('[data-inline-group-color], .wbo-swatch[data-color]');
        presetBtns.forEach((btn) => {
            const c = parseStrictGroupHexColor(btn.getAttribute('data-inline-group-color') || btn.getAttribute('data-color') || '');
            const selected = Boolean(c && c === chosenColor);
            if (selected) matchedPreset = true;
            btn.classList.toggle('is-selected', selected);
            if (btn.hasAttribute('aria-checked')) btn.setAttribute('aria-checked', String(selected));
        });
        if (customWrap) {
            customWrap.classList.toggle('is-selected', !matchedPreset);
            customWrap.style?.setProperty('--wbo-group-custom-color', chosenColor);
        }
        if (nativeInput && nativeInput.value !== chosenColor) {
            nativeInput.value = chosenColor;
        }
        if (syncHexText && hexInput) {
            hexInput.value = chosenColor;
            hexInput.classList.remove('is-invalid');
            hexInput.removeAttribute('aria-invalid');
        }
    };

    const setColor = (raw, { syncHexText = true } = {}) => {
        const parsed = parseStrictGroupHexColor(raw);
        if (!parsed) return false;
        chosenColor = parsed;
        syncVisuals({ syncHexText });
        return true;
    };

    root.addEventListener('click', (event) => {
        const target = event.target;
        const swatch = target?.closest?.('[data-inline-group-color], .wbo-swatch[data-color]');
        if (!swatch || !root.contains(swatch)) return;
        const raw = swatch.getAttribute('data-inline-group-color') || swatch.getAttribute('data-color') || '';
        setColor(raw, { syncHexText: true });
    });

    const onNativeColor = () => {
        if (!nativeInput) return;
        setColor(nativeInput.value, { syncHexText: true });
    };
    nativeInput?.addEventListener('input', onNativeColor);
    nativeInput?.addEventListener('change', onNativeColor);

    const onHexInput = () => {
        if (!hexInput) return;
        const parsed = parseStrictGroupHexColor(hexInput.value);
        if (parsed) {
            chosenColor = parsed;
            hexInput.classList.remove('is-invalid');
            hexInput.removeAttribute('aria-invalid');
            syncVisuals({ syncHexText: false });
        } else {
            hexInput.classList.add('is-invalid');
            hexInput.setAttribute('aria-invalid', 'true');
        }
    };
    hexInput?.addEventListener('input', onHexInput);
    hexInput?.addEventListener('change', () => {
        if (!hexInput) return;
        const parsed = parseStrictGroupHexColor(hexInput.value);
        if (parsed) {
            setColor(parsed, { syncHexText: true });
        } else {
            hexInput.classList.add('is-invalid');
            hexInput.setAttribute('aria-invalid', 'true');
        }
    });
    hexInput?.addEventListener('blur', () => {
        if (!hexInput) return;
        const parsed = parseStrictGroupHexColor(hexInput.value);
        if (parsed) {
            setColor(parsed, { syncHexText: true });
        } else {
            hexInput.value = chosenColor;
            hexInput.classList.remove('is-invalid');
            hexInput.removeAttribute('aria-invalid');
        }
    });

    syncVisuals({ syncHexText: true });

    return {
        getColor: () => chosenColor,
        isHexInputValid: () => !hexInput || Boolean(parseStrictGroupHexColor(hexInput.value)),
        setColor,
    };
}

export function createManagerDialogs(panel, { _batchSelected, closeFloatingGroupManager }) {
    function openInlineGroupCreateRow(container) {
        if (!(container instanceof HTMLElement) || !_callbacks) return;
        const existing = container.querySelector('.wbo-inline-group-create');
        if (existing instanceof HTMLElement) {
            if (isDesktopAutoFocusAllowed()) existing.querySelector('input')?.focus({ preventScroll: true });
            return;
        }
        const { settings } = _callbacks.getState();
        const fallbackColor = GROUP_COLOR_PALETTE[(settings.groups || []).length % GROUP_COLOR_PALETTE.length];
        const row = document.createElement('form');
        row.className = 'wbo-inline-group-create';
        row.setAttribute('aria-label', '新建分组');
        row.innerHTML = `
            <div class="wbo-inline-group-create-main">
                <input type="text" class="wbo-input" data-inline-group-name placeholder="分组名称" aria-label="分组名称" spellcheck="false">
                <button type="submit" class="wbo-btn wbo-btn-primary">创建</button>
                <button type="button" class="wbo-btn" data-inline-group-cancel>取消</button>
            </div>
            ${renderGroupColorPickerHtml({ initialColor: fallbackColor, fallbackColor, variant: 'inline' })}
        `;
        const groupBar = container.querySelector('.wbo-mgr-groupbar, .wbo-gm-toolbar');
        if (groupBar?.parentElement === container) groupBar.insertAdjacentElement('afterend', row);
        else container.appendChild(row);

        const nameInput = row.querySelector('[data-inline-group-name]');
        const colorPicker = bindGroupColorPicker(row.querySelector('[data-group-color-picker]'), {
            initialColor: fallbackColor,
            fallbackColor,
        });
        row.querySelector('[data-inline-group-cancel]')?.addEventListener('click', () => row.remove());
        row.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (!_callbacks || !row.isConnected) return;
            const name = String(nameInput?.value || '').trim();
            if (!name) {
                showToast('warning', '请输入分组名称');
                if (isDesktopAutoFocusAllowed()) nameInput?.focus({ preventScroll: true });
                return;
            }
            if (!colorPicker.isHexInputValid()) {
                showToast('warning', '请输入有效的 6 位十六进制颜色（如 #6c8ebf）');
                return;
            }
            const current = _callbacks.getState().settings;
            const duplicate = (current.groups || []).some((group) => group.name.trim().toLowerCase() === name.toLowerCase());
            if (duplicate) {
                showToast('warning', `已存在同名分组「${name}」，请换一个名称`);
                if (isDesktopAutoFocusAllowed()) nameInput?.focus({ preventScroll: true });
                return;
            }
            const chosenColor = normalizeGroupHexColor(colorPicker.getColor(), fallbackColor);
            const created = addCustomGroup(current, { name, color: chosenColor });
            if (current.activeFilterGroupId !== SPECIAL_GROUPS.DEFAULT && current.activeFilterGroupId !== SPECIAL_GROUPS.ALL) {
                current.activeFilterGroupId = created.id;
            }
            row.remove();
            await _callbacks.onMutation({ save: true });
            panel.syncFloatingGroupManager?.();
            showToast('success', `已新建分组「${name}」`);
        });
        if (nameInput instanceof HTMLInputElement && isDesktopAutoFocusAllowed()) {
            nameInput.focus({ preventScroll: true });
        }
    }

    /**
     * Assign a worldbook to a target group (`customId`, `UNGROUPED`, or `CHARACTER`).
     */
    function captureBookGroupSnapshot(settings, bookNames) {
        const assignments = settings?.assignments || {};
        const overrides = settings?.charBookOverrides || {};
        return bookNames.map((name) => ({
            name,
            hasAssignment: Object.hasOwn(assignments, name),
            assignment: assignments[name],
            hasOverride: Object.hasOwn(overrides, name),
            override: overrides[name],
        }));
    }

    /**
     * Capture post-move expected state for version-checked undo (R21-31/36).
     * Undo only restores books still matching the post-move state and only removes
     * a newly created group when it was created by this action and is still empty.
     */
    function finalizeMoveUndoRecord(settings, beforeSnapshot, { createdGroupId = null } = {}) {
        const assignments = settings?.assignments || {};
        const overrides = settings?.charBookOverrides || {};
        return {
            createdGroupId: createdGroupId || null,
            items: (beforeSnapshot || []).map((item) => ({
                ...item,
                afterHasAssignment: Object.hasOwn(assignments, item.name),
                afterAssignment: assignments[item.name],
                afterHasOverride: Object.hasOwn(overrides, item.name),
                afterOverride: overrides[item.name],
            })),
        };
    }

    function restoreBookGroupSnapshot(settings, snapshotOrRecord) {
        const result = { restored: 0, skipped: 0, removedCreatedGroup: false };
        if (!settings) return result;
        const isRecord = Boolean(snapshotOrRecord && !Array.isArray(snapshotOrRecord) && Array.isArray(snapshotOrRecord.items));
        const items = isRecord ? snapshotOrRecord.items : (Array.isArray(snapshotOrRecord) ? snapshotOrRecord : []);
        settings.assignments ||= {};
        settings.charBookOverrides ||= {};
        const existingGroupIds = new Set((settings.groups || []).map((g) => g?.id).filter(Boolean));
        for (const item of items) {
            if (isRecord) {
                const curHasA = Object.hasOwn(settings.assignments, item.name);
                const curHasO = Object.hasOwn(settings.charBookOverrides, item.name);
                const matchesAfter = curHasA === item.afterHasAssignment
                    && settings.assignments[item.name] === item.afterAssignment
                    && curHasO === item.afterHasOverride
                    && settings.charBookOverrides[item.name] === item.afterOverride;
                if (!matchesAfter) {
                    result.skipped += 1;
                    continue;
                }
                const targetIsCustom = item.hasAssignment
                    && item.assignment
                    && item.assignment !== SPECIAL_GROUPS.UNGROUPED
                    && item.assignment !== SPECIAL_GROUPS.CHARACTER;
                const afterIsCustom = item.afterHasAssignment && item.afterAssignment
                    && item.afterAssignment !== SPECIAL_GROUPS.UNGROUPED && item.afterAssignment !== SPECIAL_GROUPS.CHARACTER;
                if ((targetIsCustom && !existingGroupIds.has(item.assignment))
                    || (afterIsCustom && !existingGroupIds.has(item.afterAssignment))) {
                    result.skipped += 1;
                    continue;
                }
            }
            if (item.hasAssignment) settings.assignments[item.name] = item.assignment;
            else delete settings.assignments[item.name];
            if (item.hasOverride) settings.charBookOverrides[item.name] = item.override;
            else delete settings.charBookOverrides[item.name];
            result.restored += 1;
        }
        const createdId = isRecord ? snapshotOrRecord.createdGroupId : null;
        if (createdId && Array.isArray(settings.groups)) {
            const stillReferenced = Object.values(settings.assignments).some((gid) => gid === createdId);
            if (!stillReferenced) {
                const idx = settings.groups.findIndex((g) => g?.id === createdId);
                if (idx >= 0) {
                    settings.groups.splice(idx, 1);
                    if (Array.isArray(settings.sectionOrder)) {
                        settings.sectionOrder = settings.sectionOrder.filter((id) => id !== createdId);
                    }
                    result.removedCreatedGroup = true;
                }
            }
        }
        return result;
    }

    function wouldBookChangeGroup(settings, bookMeta, targetGroupId) {
        if (!bookMeta || !targetGroupId) return false;
        const hasRealBinding = Boolean(
            (bookMeta.charOwners || []).some((o) => o && o.source !== 'embedded'),
        );
        const needsIncludeConfirm =
            targetGroupId === SPECIAL_GROUPS.CHARACTER &&
            !hasRealBinding &&
            settings?.charBookOverrides?.[bookMeta.realName] !== 'include_in_char';
        return bookMeta.groupId !== targetGroupId || needsIncludeConfirm;
    }

    function assignBookToGroup(settings, bookMeta, targetGroupId) {
        if (!bookMeta || !targetGroupId) return false;
        const hasRealBinding = Boolean(
            (bookMeta.charOwners || []).some((o) => o && o.source !== 'embedded'),
        );
        const needsIncludeConfirm =
            targetGroupId === SPECIAL_GROUPS.CHARACTER &&
            !hasRealBinding &&
            settings.charBookOverrides?.[bookMeta.realName] !== 'include_in_char';
        if (bookMeta.groupId === targetGroupId && !needsIncludeConfirm) return false;

        settings.assignments ||= {};
        settings.charBookOverrides ||= {};

        if (targetGroupId === SPECIAL_GROUPS.CHARACTER) {
            delete settings.assignments[bookMeta.realName];
            if (hasRealBinding) {
                delete settings.charBookOverrides[bookMeta.realName];
            } else {
                settings.charBookOverrides[bookMeta.realName] = 'include_in_char';
            }
            return true;
        }

        if (targetGroupId === SPECIAL_GROUPS.UNGROUPED) {
            delete settings.assignments[bookMeta.realName];
            if (bookMeta.isCharBound) {
                settings.charBookOverrides[bookMeta.realName] = 'exclude_from_char';
            } else if (settings.charBookOverrides?.[bookMeta.realName] === 'include_in_char') {
                delete settings.charBookOverrides[bookMeta.realName];
            }
            return true;
        }

        settings.assignments[bookMeta.realName] = targetGroupId;
        if (bookMeta.isCharBound) {
            settings.charBookOverrides[bookMeta.realName] = 'exclude_from_char';
        } else if (settings.charBookOverrides?.[bookMeta.realName] === 'include_in_char') {
            delete settings.charBookOverrides[bookMeta.realName];
        }
        return true;
    }

    /**
     * Non-blocking floating / side-docked Group Management panel: view all custom groups,
     * batch-select groups to dissolve/delete, reorder, merge, or rename while keeping the
     * main Worldbook list & entry accordions underneath 100% scrollable and interactive!
     */
    function openManageGroupsModal() {
        if (!_callbacks) return;
        const existingOverlay = document.getElementById(GROUP_MGR_OVERLAY_ID);
        if (existingOverlay instanceof HTMLElement) {
            existingOverlay.hidden = false;
            existingOverlay.style.display = '';
            bringOverlayToFront(existingOverlay);
            panel.syncFloatingGroupManager?.();
            return;
        }

        const selectedGroupIds = new Set();

        const overlay = document.createElement('div');
        overlay.id = GROUP_MGR_OVERLAY_ID;
        overlay.className = 'wbo-modal-overlay wbo-floating-overlay wbo-gm-floating-overlay';
        applyTauriSurface(overlay, 'backdrop');

        const modal = document.createElement('div');
        modal.className = 'wbo-modal is-pinned-layout wbo-gm-floating-panel';
        applyThemeClass(modal);
        applyTauriSurface(modal, 'fullscreen-window');

        const vv = globalThis.visualViewport;
        const vw = Math.max(Math.floor((Number.isFinite(vv?.width) && vv.width > 0) ? vv.width : (globalThis.innerWidth || document.documentElement?.clientWidth || 1200)), 280);
        const vh = Math.max(Math.round((Number.isFinite(vv?.height) && vv.height > 0) ? vv.height : (globalThis.innerHeight || document.documentElement?.clientHeight || 800)), 1);
        const isMobile = (vw < 768 && (Boolean(globalThis.matchMedia?.('(pointer: coarse)')?.matches) || isPhoneLike()))
            || globalThis.__TAURITAVERN_HOST__?.kind === 'mobile';
        let initialBox = null;
        if (!isMobile && vw > 680) {
            const mgrModal = document.querySelector(`#${MANAGER_OVERLAY_ID} .wbo-modal`);
            const mgrRect = mgrModal instanceof HTMLElement ? mgrModal.getBoundingClientRect() : null;
            const panelW = Math.min(400, Math.max(340, Math.round(vw * 0.28)));
            const panelH = Math.min(Math.max(420, Math.round(mgrRect?.height || 560)), vh - 24);
            let panelLeft = Math.max(12, vw - panelW - 16);
            let panelTop = Math.max(12, Math.round((vh - panelH) / 2));
            if (vw >= 1080 && mgrRect && mgrRect.width > 0) {
                panelTop = Math.max(12, Math.min(vh - panelH - 12, Math.round(mgrRect.top)));
                if (mgrRect.right + 12 + panelW <= vw - 12) {
                    panelLeft = Math.round(mgrRect.right + 12);
                } else if (mgrRect.left - 12 - panelW >= 12) {
                    panelLeft = Math.round(mgrRect.left - 12 - panelW);
                }
            }
            initialBox = { left: panelLeft, top: panelTop, width: panelW, height: panelH };
        }

        modal.innerHTML = `
        <div class="wbo-modal-header wbo-draggable-header">
            <div class="wbo-modal-header-top">
                <span class="wbo-modal-title"><i class="fa-solid fa-layer-group wbo-modal-title-icon" aria-hidden="true"></i>管理分组</span>
                <div class="wbo-modal-header-actions">
                    <button type="button" class="wbo-icon-btn wbo-modal-close" aria-label="关闭" title="关闭">
                        ${CLOSE_SVG}
                    </button>
                </div>
            </div>
        </div>
        <div class="wbo-modal-body wbo-pinned-body">
            <div class="wbo-pinned-top">
                <div class="wbo-gm-toolbar">
                    <span class="wbo-batch-count" id="wbo-gm-sel-count">已选 0 个分组</span>
                    <button type="button" class="wbo-link-btn" id="wbo-gm-toggle-all">全选</button>
                    <span class="wbo-spacer"></span>
                    <button type="button" class="wbo-btn" id="wbo-gm-new-btn">
                        <i class="fa-solid fa-folder-plus"></i> 新建分组
                    </button>
                </div>
            </div>
            <div class="wbo-step-scroll">
                <div class="wbo-gm-list" id="wbo-gm-list"></div>
                <div class="wbo-subtle-tip wbo-gm-help">解除分组不会删除世界书，相关世界书将回到「未分组」。</div>
            </div>
            <div class="wbo-modal-footer wbo-pinned-footer wbo-ai-footer wbo-ai-footer-single">
                <div class="wbo-ai-footer-left">
                    <button type="button" class="wbo-btn wbo-btn-danger" id="wbo-gm-del-selected" disabled>
                        <i class="fa-regular fa-trash-can"></i> 解除所选分组
                    </button>
                </div>
            </div>
        </div>
    `;

        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        bringOverlayToFront(overlay);
        bindDrawerSafeBubbleGuard(modal);
        modal.addEventListener('pointerdown', () => bringOverlayToFront(overlay), true);

        const listEl = modal.querySelector('#wbo-gm-list');
        const selCountEl = modal.querySelector('#wbo-gm-sel-count');
        const toggleAllBtn = modal.querySelector('#wbo-gm-toggle-all');
        const delSelBtn = modal.querySelector('#wbo-gm-del-selected');

        const syncSelectionUi = () => {
            if (!modal.isConnected || !_callbacks) return;
            const { settings } = _callbacks.getState();
            const total = (settings.groups || []).length;
            const validIds = new Set((settings.groups || []).map((g) => g.id));
            for (const id of [...selectedGroupIds]) {
                if (!validIds.has(id)) selectedGroupIds.delete(id);
            }
            const selCount = selectedGroupIds.size;
            if (selCountEl) selCountEl.textContent = `已选 ${selCount} / ${total} 个分组`;
            if (toggleAllBtn) {
                toggleAllBtn.textContent = total > 0 && selCount === total ? '取消全选' : '全选';
                toggleAllBtn.hidden = total === 0;
            }
            if (delSelBtn instanceof HTMLButtonElement) {
                delSelBtn.disabled = selCount === 0;
                delSelBtn.innerHTML = selCount > 0
                    ? `<i class="fa-regular fa-trash-can"></i> 解除所选分组 (${selCount})`
                    : '<i class="fa-regular fa-trash-can"></i> 解除所选分组';
            }
        };

    const renderList = () => {
            if (!modal.isConnected || !_callbacks) return;
            const { settings, classification } = _callbacks.getState();
            const countByGroupId = new Map(
                (classification.customGroups || []).map((g) => [g.id, g.books.length]),
            );
        const groups = settings.groups || [];
        if (!listEl) return;
        const prevScrollTop = listEl.scrollTop;

            if (groups.length === 0) {
                listEl.innerHTML = '<div class="wbo-empty-hint">暂无自定义分组，可点右上角「新建分组」或使用「整理」自动创建</div>';
                syncSelectionUi();
                return;
            }

        listEl.innerHTML = groups.map((g, idx) => {
                const bookCount = countByGroupId.get(g.id) || 0;
                const checked = selectedGroupIds.has(g.id) ? ' checked' : '';
                return `
                <div class="wbo-gm-row${checked ? ' is-selected' : ''}" data-gm-id="${esc(g.id)}">
                    <label class="wbo-gm-main">
                        <input type="checkbox" class="wbo-gm-check" value="${esc(g.id)}"${checked}>
                        <span class="wbo-group-dot" style="background:${esc(g.color)}"></span>
                        <span class="wbo-gm-name">${esc(g.name)}</span>
                        <span class="wbo-tag wbo-gm-count">${bookCount}</span>
                    </label>
                    <div class="wbo-gm-actions">
                        <button type="button" class="wbo-icon-btn" data-gm-action="up" data-gm-id="${esc(g.id)}" ${idx === 0 ? 'disabled' : ''} title="上移">
                            <i class="fa-solid fa-arrow-up"></i>
                        </button>
                        <button type="button" class="wbo-icon-btn" data-gm-action="down" data-gm-id="${esc(g.id)}" ${idx === groups.length - 1 ? 'disabled' : ''} title="下移">
                            <i class="fa-solid fa-arrow-down"></i>
                        </button>
                        ${groups.length >= 2 ? `<button type="button" class="wbo-icon-btn" data-gm-action="merge" data-gm-id="${esc(g.id)}" title="整组归入其他分组"><i class="fa-solid fa-code-merge"></i></button>` : ''}
                        <button type="button" class="wbo-icon-btn" data-gm-action="edit" data-gm-id="${esc(g.id)}" title="编辑分组名称、颜色与成员">
                            <i class="fa-solid fa-pen"></i>
                        </button>
                        <button type="button" class="wbo-icon-btn wbo-icon-danger" data-gm-action="delete" data-gm-id="${esc(g.id)}" title="删除分组">
                            <i class="fa-regular fa-trash-can"></i>
                        </button>
                    </div>
                </div>
            `;
        }).join('');
        listEl.scrollTop = prevScrollTop;
        syncSelectionUi();
        };
        panel.syncFloatingGroupManager = renderList;

        let deletingGroups = false;
        const deleteGroupsByIds = async (ids) => {
            if (!ids.length || deletingGroups) return;
            deletingGroups = true;
            try {
                await confirmDeleteGroups(ids, {
                    stack: true,
                    pushUndo: false,
                    onAfterDelete: () => {
                        for (const id of ids) selectedGroupIds.delete(id);
                        renderList();
                    },
                });
            } finally {
                deletingGroups = false;
            }
        };

        listEl?.addEventListener('change', (ev) => {
            const cb = ev.target;
            if (!(cb instanceof HTMLInputElement) || !cb.classList.contains('wbo-gm-check')) return;
            const gid = cb.value;
            if (cb.checked) selectedGroupIds.add(gid);
            else selectedGroupIds.delete(gid);
            cb.closest('.wbo-gm-row')?.classList.toggle('is-selected', cb.checked);
            syncSelectionUi();
        });

        listEl?.addEventListener('click', async (ev) => {
            const btn = ev.target instanceof Element ? ev.target.closest('[data-gm-action]') : null;
            if (!btn) return;
            const act = btn.getAttribute('data-gm-action');
            const gid = btn.getAttribute('data-gm-id');
            if (!gid) return;
            const { settings } = _callbacks.getState();

            if (act === 'up' || act === 'down') {
                const visibleGroupIds = (settings.groups || []).map((g) => g.id);
                if (moveSectionOrder(settings, gid, act === 'up' ? -1 : 1, visibleGroupIds)) {
                    await _callbacks.onMutation({ save: true });
                    renderList();
                }
                return;
            }
            if (act === 'edit') {
                const grp = settings.groups.find((g) => g.id === gid);
                if (grp) openCreateOrRenameGroupModal(grp);
                return;
            }
            if (act === 'merge') {
                const srcGrp = settings.groups.find((g) => g.id === gid);
                const others = settings.groups.filter((g) => g.id !== gid);
                if (!srcGrp || others.length === 0) return;
                const targetListHtml = others.map((og) => `
                <button type="button" class="wbo-move-option" data-merge-target="${esc(og.id)}">
                    <span class="wbo-group-dot" style="background:${esc(og.color)}"></span>
                    <span class="wbo-move-label">${esc(og.name)}</span>
                </button>
            `).join('');
                const { modal: mergeModal, overlay: mergeOverlay } = createSubModal(
                    `将「${srcGrp.name}」整组归入`,
                    `
                    <div class="wbo-step-scroll">
                        <div class="wbo-subtle-tip">该分组下的全部世界书将移入目标分组，并删除原分组「${esc(srcGrp.name)}」。</div>
                        <div class="wbo-move-list">${targetListHtml}</div>
                    </div>
                    <div class="wbo-modal-footer wbo-pinned-footer">
                        <button type="button" class="wbo-btn" id="wbo-merge-cancel-btn">返回</button>
                    </div>
                `,
                    // 整组归入只有「一个列表 + 返回」：桌面端用 520px 的 pinned 版更合身，
                    // 不再借用 680px 的宽版（分组多时那一行列表会被拉得很宽）。
                    // 归入分组只是"选一个目标 + 返回"：用 360px 的小窗，并且**贴着管理分组面板**弹出，
                    // 不用让用户的目光/鼠标跨越半个屏幕（原来居中在页面中间，左侧一大片空白）。
                    (() => {
                        const anchor = document.querySelector('.wbo-gm-floating-panel') || document.querySelector('.wbo-modal');
                        const rect = anchor?.getBoundingClientRect?.();
                        const width = 360;
                        const height = 420;
                        if (!rect || !Number.isFinite(rect.left)) {
                            return { pinnedLayout: true, initialBox: { width, height } };
                        }
                        const left = Math.round(Math.min(
                            Math.max(8, rect.left + (rect.width - width) / 2),
                            (globalThis.innerWidth || 1024) - width - 8,
                        ));
                        const top = Math.round(Math.min(
                            Math.max(8, rect.top + 64),
                            (globalThis.innerHeight || 768) - height - 8,
                        ));
                        return { pinnedLayout: true, initialBox: { left, top, width, height } };
                    })(),
                );
                mergeModal.querySelectorAll('[data-merge-target]').forEach((tBtn) => {
                    tBtn.addEventListener('click', async () => {
                        const targetId = tBtn.getAttribute('data-merge-target');
                        const targetGrp = settings.groups.find((g) => g.id === targetId);
                        if (!targetGrp) return;
                        let moved = 0;
                        for (const [book, assigned] of Object.entries(settings.assignments || {})) {
                            if (assigned === gid) {
                                settings.assignments[book] = targetId;
                                moved += 1;
                            }
                        }
                        settings.groups = settings.groups.filter((g) => g.id !== gid);
                        if (settings.bookOrders && typeof settings.bookOrders === 'object') {
                            delete settings.bookOrders[gid];
                        }
                        if (settings.activeFilterGroupId === gid) {
                            settings.activeFilterGroupId = targetId;
                        }
                        closeSubModal({ overlay: mergeOverlay });
                        await _callbacks.onMutation({ save: true });
                        showToast('success', `已将「${srcGrp.name}」的 ${moved} 本世界书归入「${targetGrp.name}」`);
                        renderList();
                    });
                });
                mergeModal.querySelector('#wbo-merge-cancel-btn')?.addEventListener('click', () => closeSubModal({ overlay: mergeOverlay }));
                return;
            }
            if (act === 'delete') {
                await deleteGroupsByIds([gid]);
            }
        });

    toggleAllBtn?.addEventListener('click', () => {
            const { settings } = _callbacks.getState();
            const groups = settings.groups || [];
            if (selectedGroupIds.size === groups.length) {
                selectedGroupIds.clear();
        } else {
            groups.forEach((g) => selectedGroupIds.add(g.id));
        }
        listEl?.querySelectorAll('.wbo-gm-row').forEach((row) => {
            const id = row.getAttribute('data-gm-id');
            const selected = selectedGroupIds.has(id);
            row.classList.toggle('is-selected', selected);
            const check = row.querySelector('.wbo-gm-check');
            if (check) check.checked = selected;
        });
        syncSelectionUi();
    });

        delSelBtn?.addEventListener('click', () => deleteGroupsByIds([...selectedGroupIds]));
        modal.querySelector('#wbo-gm-new-btn')?.addEventListener('click', () => openInlineGroupCreateRow(modal.querySelector('.wbo-pinned-top')));
        modal.querySelector('#wbo-gm-close-btn')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeFloatingGroupManager();
        });
        modal.querySelector('.wbo-modal-close')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeFloatingGroupManager();
        });

        renderList();

        // Measure natural content height first without pre-setting `is-resized`, then hand
        // initialMobileBox to attachModalWindowControls so it owns floating geometry & safe-area clamping.
        let initialMobileBox = null;
        if (isMobile) {
            const scroll = modal.querySelector('.wbo-step-scroll');
            const header = modal.querySelector('.wbo-modal-header');
            const pinnedTop = modal.querySelector('.wbo-pinned-top');
            const footer = modal.querySelector('.wbo-pinned-footer');
            const targetW = Math.max(Math.min(310, vw - 16), Math.round((vw - 16) * 0.92));
            modal.style.width = `${targetW}px`;
            let contentHeight = 0;
            if (scroll instanceof HTMLElement) {
                const style = getComputedStyle(scroll);
                const children = [...scroll.children].filter((el) => el.getClientRects().length);
                contentHeight = children.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0)
                    + Math.max(0, children.length - 1) * (parseFloat(style.rowGap) || 0)
                    + (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
            }
            const chromeHeight = (header?.getBoundingClientRect().height || 0)
                + (pinnedTop?.getBoundingClientRect().height || 0)
                + (footer?.getBoundingClientRect().height || 0);
            const naturalHeight = Math.ceil(chromeHeight + contentHeight + 4);
            modal.style.removeProperty('width');
            initialMobileBox = (area) => {
                const availW = Math.max(1, area.right - area.left);
                const availH = Math.max(1, area.bottom - area.top);
                return {
                    width: Math.max(Math.min(310, availW), Math.round(availW * 0.92)),
                    height: Math.min(Math.round(availH * 0.78), naturalHeight),
                };
            };
        }
        const gmWinCleanup = attachModalWindowControls(modal, modal.querySelector('.wbo-modal-header'), {
            initialBox,
            initialMobileBox,
            mobileFloatingGeometry: true,
            persistKey: null,
            ensureVisibleOnMount: true,
        });
        const cleanupAdaptive = applyPanelAdaptiveFlags(modal);
        _modalWindowCleanupMap.set(modal, () => {
            if (panel.syncFloatingGroupManager === renderList) {
                panel.syncFloatingGroupManager = null;
            }
            selectedGroupIds.clear();
            try { gmWinCleanup?.(); } catch { /* ignore */ }
            try { cleanupAdaptive?.(); } catch { /* ignore */ }
        });
    }

    /**
     * Open a modal to move multiple selected worldbooks into a target group at once.
     * @param {string[]} bookNames
     */
    function openBatchMoveModal(bookNames) {
        if (!_callbacks || !Array.isArray(bookNames) || bookNames.length === 0) return;
        const { settings, classification } = _callbacks.getState();

        const options = [
            ...settings.groups.map((g) => ({ id: g.id, label: g.name, color: g.color })),
            { id: SPECIAL_GROUPS.CHARACTER, label: '角色书', color: '#7c8594' },
            { id: SPECIAL_GROUPS.UNGROUPED, label: '未分组', color: '#8c99a6' },
        ];

        const optionById = new Map(options.map((opt) => [opt.id, opt]));
        const listHtml = options.map((opt) => `
        <button type="button" class="wbo-move-option" data-target-group="${esc(opt.id)}" aria-selected="false">
            <span class="wbo-group-dot" style="background:${esc(opt.color)}"></span>
            <span class="wbo-move-label">${esc(opt.label)}</span>
        </button>
    `).join('');

        const { modal, overlay } = createSubModal(
            `批量移动 ${bookNames.length} 本世界书`,
            `
            <div class="wbo-move-list" role="listbox" aria-label="选择目标分组">${listHtml}</div>
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" id="wbo-batch-new-group">新建分组并移入</button>
                <button type="button" class="wbo-btn wbo-btn-primary" id="wbo-batch-move-confirm-btn" disabled>确认移动</button>
            </div>
        `,
            { small: true, autoHeight: true },
        );

        let selectedTargetId = null;
        const confirmBtn = modal.querySelector('#wbo-batch-move-confirm-btn');
        const optionBtns = Array.from(modal.querySelectorAll('.wbo-move-option'));

        optionBtns.forEach((btn) => {
            btn.addEventListener('click', () => {
                const targetId = btn.getAttribute('data-target-group');
                if (!targetId) return;
                selectedTargetId = targetId;
                optionBtns.forEach((el) => {
                    const active = el === btn;
                    el.classList.toggle('is-selected', active);
                    el.setAttribute('aria-selected', active ? 'true' : 'false');
                });
                const canMoveAny = bookNames.some((name) => {
                    const meta = classification.byName.get(name);
                    return meta && wouldBookChangeGroup(settings, meta, targetId);
                });
                if (confirmBtn) confirmBtn.disabled = !canMoveAny;
            });
        });

        confirmBtn?.addEventListener('click', async () => {
            if (!selectedTargetId || confirmBtn.disabled) return;
            const snapshot = captureBookGroupSnapshot(settings, bookNames);
            let moved = 0;
            for (const name of bookNames) {
                const meta = classification.byName.get(name);
                if (meta && assignBookToGroup(settings, meta, selectedTargetId)) {
                    moved += 1;
                }
            }
            _batchSelected.clear();
            closeSubModal({ overlay });
            if (moved <= 0) return;
            const undoRecord = finalizeMoveUndoRecord(settings, snapshot);
            await _callbacks.onMutation({ save: true });
            const targetLabel = optionById.get(selectedTargetId)?.label || '目标分组';
            showUndoBanner({
                message: `已将 ${moved} 本世界书移至「${targetLabel}」`,
                onUndo: async () => {
                    const res = restoreBookGroupSnapshot(settings, undoRecord);
                    if (res.restored > 0) await _callbacks.onMutation({ save: true });
                    showToast('info', res.skipped > 0
                        ? `已撤销 ${res.restored} 本世界书的分组移动（${res.skipped} 本已有新改动未覆盖）`
                        : `已撤销 ${res.restored || moved} 本世界书的分组移动`);
                },
            });
        });

        modal.querySelector('#wbo-batch-new-group')?.addEventListener('click', async () => {
            const name = await openInlineTextPrompt({
                title: '新建分组并移入',
                label: '新分组名称',
                placeholder: '例如：文风设定、世界观',
                confirmText: '确定',
            });
            if (!name) return;
            const snapshot = captureBookGroupSnapshot(settings, bookNames);
            const existing = (settings.groups || []).find(
                (g) => g.name.trim().toLowerCase() === name.toLowerCase(),
            );
            const targetGroup = existing || addCustomGroup(settings, { name });
            let moved = 0;
            for (const bookName of bookNames) {
                const meta = classification.byName.get(bookName);
                if (meta && assignBookToGroup(settings, meta, targetGroup.id)) moved += 1;
            }
            const undoRecord = finalizeMoveUndoRecord(settings, snapshot, {
                createdGroupId: existing ? null : targetGroup.id,
            });
            _batchSelected.clear();
            closeSubModal({ overlay });
            await _callbacks.onMutation({ save: true });
            showUndoBanner({
                message: existing
                    ? `已将 ${moved || bookNames.length} 本世界书移至「${targetGroup.name}」`
                    : `已新建「${name}」并移入 ${moved || bookNames.length} 本世界书`,
                onUndo: async () => {
                    const res = restoreBookGroupSnapshot(settings, undoRecord);
                    if (res.restored > 0 || res.removedCreatedGroup) await _callbacks.onMutation({ save: true });
                    showToast('info', res.skipped > 0
                        ? `已撤销 ${res.restored} 本世界书的批量移动（${res.skipped} 本已有新改动未覆盖）`
                        : '已撤销批量移动');
                },
            });
        });
    }

    /**
     * Confirm with binding safety warnings and permanently delete selected worldbooks from disk.
     * @param {string[]} bookNames
     */
    async function confirmAndDeleteWorldbooks(bookNames, {
        stack = false,
        onComplete,
        onProgress,
        beforeDelete,
        afterDelete,
        skipConfirm = false,
        suppressToast = false,
    } = {}) {
        if (!_callbacks || !Array.isArray(bookNames) || bookNames.length === 0) return;
        const { settings } = _callbacks.getState();
        const bindings = buildCharacterBindingIndex({
            characters: getCharactersInMemory(),
            charLore: getCharLoreEntries(),
            cachedCharBindings: settings.cachedCharBindings,
            worldNamesSet: new Set(bookNames),
        });
        const personas = buildPersonaBindingIndex(getPowerUserSettings());

        const boundWarnings = [];
        const embeddedMatches = [];
        for (const name of bookNames) {
            const owners = (bindings.get(name) || []).filter((owner) => !owner.orphan);
            const refs = [];
            for (const [source, label] of [['primary', '主世界书'], ['extra', '附加世界书']]) {
                const names = owners.filter((owner) => owner.source === source).map((owner) => owner.charName);
                if (names.length) refs.push(`${label}：${names.join('、')}`);
            }
            const personaNames = personas.get(name);
            if (personaNames?.length) refs.push(`人设：${personaNames.join('、')}`);
            if (refs.length > 0) {
                boundWarnings.push(`${name}（${refs.join('；')}）`);
            }
            const embeddedNames = owners.filter((owner) => owner.source === 'embedded').map((owner) => owner.charName);
            if (embeddedNames.length) {
                embeddedMatches.push(`${name}（角色：${embeddedNames.join('、')}）`);
            }
        }

        const listItemsHtml = bookNames.map((n) => `<li title="${esc(n)}">${esc(n)}</li>`).join('');
        const warnHtml = boundWarnings.length > 0
            ? `<div class="wbo-refusal-box"><b>注意：其中 ${boundWarnings.length} 本正绑定在角色卡或人设上</b><br>${esc(boundWarnings.slice(0, 5).join('；'))}${boundWarnings.length > 5 ? ' 等' : ''}</div>`
            : '';
        const embeddedHtml = embeddedMatches.length > 0
            ? `<p class="wbo-subtle-tip" data-delete-embedded-note>以下文件与角色卡内嵌世界书同名。卡内条目会保留在角色卡里。<br>${esc(embeddedMatches.slice(0, 5).join('；'))}${embeddedMatches.length > 5 ? ' 等' : ''}</p>`
            : '';

        if (skipConfirm) {
            const res = await deleteWorldbooksFromHost(bookNames, { beforeDelete, onProgress });
            if (res.deleted.length > 0) {
                cleanupDeletedWorldSettings(settings, res.deleted);
                for (const name of res.deleted) {
                    _batchSelected.delete(name);
                    _previewCache.delete(name);
                }
            }
            await afterDelete?.(res);
            await _callbacks.onMutation({ save: true });
            await onComplete?.(res);
            if (!suppressToast) {
                showToast(
                    res.failed.length > 0 ? 'warning' : 'success',
                    `已删除 ${res.deleted.length} 本世界书${res.failed.length > 0 ? `，失败 ${res.failed.length} 本` : ''}`,
                );
            }
            return res;
        }

        let deleting = false;
        const { modal, overlay } = createSubModal(
            `确认删除 ${bookNames.length} 本世界书`,
            `
            <div class="wbo-del-confirm-body">
                <div class="wbo-label">以下 ${bookNames.length} 本酒馆世界书文件将永久删除（无法撤销）：</div>
                <div class="wbo-card wbo-del-list-card">
                    <ul class="wbo-cov-list wbo-del-book-list">${listItemsHtml}</ul>
                </div>
                ${warnHtml}
                ${embeddedHtml}
                <div class="wbo-ai-status wbo-del-status" id="wbo-del-status"></div>
            </div>
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" id="wbo-cancel-btn">取消</button>
                <button type="button" class="wbo-btn wbo-btn-danger" id="wbo-confirm-del-btn">确认永久删除</button>
            </div>
        `,
            {
                stack,
                small: true,
                autoHeight: true,
                windowClass: 'wbo-del-confirm-modal',
                closeProtection: {
                    isProtected: () => deleting,
                    requestClose: () => {
                        if (!deleting && overlay.isConnected) closeSubModal({ overlay });
                    },
                },
            },
        );

        const cancelBtn = modal.querySelector('#wbo-cancel-btn');
        const closeBtn = modal.querySelector('.wbo-modal-close');
        cancelBtn?.addEventListener('click', () => {
            if (!deleting && overlay.isConnected) closeSubModal({ overlay });
        });
        modal.querySelector('#wbo-confirm-del-btn')?.addEventListener('click', async (ev) => {
            if (deleting) return;
            deleting = true;
            const btn = ev.currentTarget;
            if (btn instanceof HTMLButtonElement) btn.disabled = true;
            if (cancelBtn instanceof HTMLButtonElement) cancelBtn.disabled = true;
            if (closeBtn instanceof HTMLButtonElement) closeBtn.disabled = true;
            const statusEl = modal.querySelector('#wbo-del-status');
            if (statusEl) statusEl.textContent = `正在删除 0 / ${bookNames.length}…`;

            try {
                const res = await deleteWorldbooksFromHost(bookNames, {
                    beforeDelete,
                    onProgress: ({ done, total, currentName }) => {
                        if (statusEl) {
                            statusEl.textContent = currentName
                                ? `正在删除 ${done} / ${total} · ${currentName}`
                                : `正在删除 ${done} / ${total}`;
                        }
                        onProgress?.({ done, total, currentName });
                    },
                });
                if (res.deleted.length > 0) {
                    cleanupDeletedWorldSettings(settings, res.deleted);
                    for (const name of res.deleted) {
                        _batchSelected.delete(name);
                        _previewCache.delete(name);
                    }
                }
                if (overlay.isConnected) closeSubModal({ overlay, force: true });
                await afterDelete?.(res);
                await _callbacks.onMutation({ save: true });
                await onComplete?.(res);
                if (!suppressToast) {
                    showToast(
                        res.failed.length > 0 ? 'warning' : 'success',
                        `已删除 ${res.deleted.length} 本世界书${res.failed.length > 0 ? `，失败 ${res.failed.length} 本` : ''}`,
                    );
                }
            } catch (err) {
                showToast('error', err?.message || '删除世界书失败');
                if (statusEl) statusEl.textContent = '';
            } finally {
                deleting = false;
                if (overlay.isConnected) {
                    if (btn instanceof HTMLButtonElement) btn.disabled = false;
                    if (cancelBtn instanceof HTMLButtonElement) cancelBtn.disabled = false;
                    if (closeBtn instanceof HTMLButtonElement) closeBtn.disabled = false;
                }
            }
        });
    }

    /**
     * Confirm deleting one or more custom groups, with optional permanent deletion of existing books inside.
     * Always preserves a clear "取消" button to prevent accidental deletion.
     */
    async function confirmDeleteGroups(groupIds, { stack = true, pushUndo = true, onAfterDelete = null } = {}) {
        if (!_callbacks) return null;
        const ids = Array.isArray(groupIds) ? [...new Set(groupIds.filter(Boolean))] : [];
        if (ids.length === 0) return null;
        const { settings, classification } = _callbacks.getState();
        const idSet = new Set(ids);
        const names = (settings.groups || []).filter((g) => idSet.has(g.id)).map((g) => g.name);
        if (names.length === 0) return null;

        const existingBooks = collectExistingGroupBookNames(classification, ids);
        const bookCount = existingBooks.length;
        const label = names.length === 1
            ? `「${names[0]}」`
            : `这 ${names.length} 个分组（${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}）`;
        const message = bookCount > 0
            ? `确认删除分组${label}？默认仅删除分组，世界书本体不会被删除并会回到未分组。`
            : `确认删除空分组${label}？`;
        const deleteBooksOptionHtml = bookCount > 0
            ? `
                <label class="wbo-del-group-books-opt" data-delete-group-books-opt>
                    <input type="checkbox" data-delete-group-books-check>
                    <span>同时永久删除该分组内的 ${bookCount} 本世界书（不可撤销）</span>
                </label>
            `
            : '';

        const choice = await new Promise((resolve) => {
            let settled = false;
            let dlgOverlay = null;
            const finish = (val) => {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', onEsc, true);
                if (dlgOverlay?.isConnected) closeSubModal({ overlay: dlgOverlay });
                resolve(val);
            };
            const onEsc = (ev) => {
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    finish(null);
                }
            };
            const dlg = createSubModal(
                '删除分组',
                `
                <div class="wbo-confirm-body">
                    <p class="wbo-confirm-msg">${esc(message)}</p>
                    ${deleteBooksOptionHtml}
                    <div class="wbo-modal-footer wbo-footer-pair">
                        <button type="button" class="wbo-btn" data-wbo-confirm-cancel>取消</button>
                        <button type="button" class="wbo-btn wbo-btn-danger-ghost is-armed" data-wbo-danger-role="confirm-primary" data-wbo-confirm-ok>删除分组</button>
                    </div>
                </div>
                `,
                {
                    stack,
                    prompt: true,
                    small: true,
                    autoHeight: true,
                    windowClass: 'wbo-confirm-modal wbo-delete-group-modal',
                    onCleanup: () => {
                        document.removeEventListener('keydown', onEsc, true);
                        if (!settled) {
                            settled = true;
                            resolve(null);
                        }
                    },
                },
            );
            dlgOverlay = dlg?.overlay || null;
            const dlgModal = dlg?.modal || null;
            if (!dlgModal) {
                resolve(null);
                return;
            }
            const okBtn = dlgModal.querySelector('[data-wbo-confirm-ok]');
            const cancelBtn = dlgModal.querySelector('[data-wbo-confirm-cancel]');
            const checkEl = dlgModal.querySelector('[data-delete-group-books-check]');
            const optEl = dlgModal.querySelector('[data-delete-group-books-opt]');
            const syncButtonState = () => {
                const withBooks = Boolean(checkEl?.checked) && bookCount > 0;
                optEl?.classList.toggle('is-checked', withBooks);
                if (okBtn) {
                    okBtn.classList.toggle('wbo-btn-danger', withBooks);
                    okBtn.classList.toggle('wbo-btn-danger-ghost', !withBooks);
                    okBtn.classList.toggle('is-armed', !withBooks);
                    okBtn.textContent = withBooks
                        ? `删除分组并永久删除 ${bookCount} 本书`
                        : '删除分组';
                }
            };
            checkEl?.addEventListener('change', syncButtonState);
            syncButtonState();
            document.addEventListener('keydown', onEsc, true);
            dlgOverlay?.addEventListener('click', (ev) => {
                if (ev.target === dlgOverlay) finish(null);
            });
            cancelBtn?.addEventListener('click', () => finish(null));
            okBtn?.addEventListener('click', () => finish({ deleteBooks: Boolean(checkEl?.checked) && bookCount > 0 }));
        });

        if (!choice) return null;

        if (choice.deleteBooks && existingBooks.length > 0) {
            await confirmAndDeleteWorldbooks(existingBooks, {
                stack,
                afterDelete: async (res) => {
                    if (res?.busy) return;
                    if ((res?.deleted?.length || 0) === 0 && (res?.failed?.length || 0) > 0) {
                        showToast('warning', '世界书删除失败，已保留原分组记录');
                        await onAfterDelete?.(res);
                        return;
                    }
                    deleteGroupRecordsOnly(settings, ids, { pushUndo: false });
                    await onAfterDelete?.(res);
                },
            });
            return { deletedWithBooks: true, groupIds: ids, bookCount: existingBooks.length };
        }

        const { removedNames } = deleteGroupRecordsOnly(settings, ids, { pushUndo, undoLabel: '删除分组' });
        await _callbacks.onMutation({ save: true });
        await onAfterDelete?.();
        if (pushUndo && removedNames.length === 1) {
            showToast('info', `已删除分组「${removedNames[0]}」（可在「整理世界书」内撤销）`);
        } else {
            showToast('success', removedNames.length === 1 ? `已删除分组「${removedNames[0]}」` : `已解除并删除 ${removedNames.length} 个分组`);
        }
        return { deletedWithBooks: false, groupIds: ids, bookCount: 0 };
    }

    /**
     * Create or edit a custom group (including batch member selection for BOTH new and existing groups).
     */
    function openCreateOrRenameGroupModal(group, { initialBookName = null } = {}) {
        if (!_callbacks) return;
        const { settings, classification } = _callbacks.getState();
        const isEdit = Boolean(group);
        const fallbackColor = GROUP_COLOR_PALETTE[settings.groups.length % GROUP_COLOR_PALETTE.length];
        const initialColor = normalizeGroupHexColor(group?.color, fallbackColor);

        const {
            currentMemberSet,
            currentMembers,
            ungroupedBooks,
            otherGroups,
            otherTotalCount,
            allCandidates,
        } = partitionGroupPickerBooks({
            classification,
            groupId: isEdit && group ? group.id : null,
            initialBookName,
        });

        const pickedSet = new Set(currentMemberSet);
        const pickerDomSync = createChunkedDomSync({ batchSize: 90 });
        const groupPickPager = createPagedList();
        const groupPickRenderer = createChunkedListRenderer({ firstBatch: 40, batchSize: 60 });
        let pickerDomDirty = false;
        let pickFilterTimer = null;

        const renderPickRow = (b, sectionKind) => {
            const checked = pickedSet.has(b.realName) ? ' checked' : '';
            return `
            <label class="wbo-ai-pick-row wbo-gp-row${checked ? ' is-selected' : ''}" data-gp-row-sec="${esc(sectionKind)}" data-gp-group-id="${esc(b.groupId)}" data-pick-search="${esc(b.searchableText || b.realName.toLowerCase())}">
                <input type="checkbox" class="wbo-group-pick-check" value="${esc(b.realName)}"${checked}>
                <span class="wbo-ai-pick-name" title="${esc(b.realName)}">${esc(b.primaryTitle)}${b.subtitle ? ` <small>${esc(b.subtitle)}</small>` : ''}</span>
                <span class="wbo-tag">${esc(bookGroupLabel(b))}</span>
            </label>
        `;
        };

        const pickSectionHtml = allCandidates.length > 0
            ? `
            <div class="wbo-field wbo-group-pick-field">
                <div class="wbo-ai-section-head">
                    <span>${isEdit ? '管理分组内的世界书' : '选择要加入此分组的世界书'}</span>
                    <span class="wbo-tag" id="wbo-gp-picked-badge">已选 ${pickedSet.size}</span>
                </div>
                <div class="wbo-gp-pills wbo-book-group-switcher" id="wbo-gp-pills" role="group" aria-label="世界书分组">
                    <button type="button" class="wbo-pill" data-gp-pill="ungrouped">
                        <span>未分组</span><span class="wbo-pill-count">${ungroupedBooks.length}</span>
                    </button>
                    <button type="button" class="wbo-pill" data-gp-pill="selected">
                        <span>已选</span><span class="wbo-pill-count" id="wbo-gp-selected-pill-count">${pickedSet.size}</span>
                    </button>
                    <button type="button" class="wbo-pill is-active" data-gp-pill="all" aria-pressed="true">
                        <span>全部</span><span class="wbo-pill-count">${allCandidates.length}</span>
                    </button>
                    ${otherTotalCount > 0 ? `
                        <button type="button" class="wbo-pill" data-gp-pill="other">
                            <span>其他已分组</span><span class="wbo-pill-count">${otherTotalCount}</span>
                        </button>
                    ` : ''}
                    ${currentMembers.length ? `
                        <button type="button" class="wbo-pill" data-gp-pill="current">
                            <span>本组</span><span class="wbo-pill-count">${currentMembers.length}</span>
                        </button>` : ''}
                    ${otherGroups.map((item) => `
                        <button type="button" class="wbo-pill" data-gp-pill="group:${esc(item.id)}">
                            <span>${esc(item.name)}</span><span class="wbo-pill-count">${item.books.length}</span>
                        </button>`).join('')}
                </div>
                <div class="wbo-gp-toolbar">
                    <input type="search" class="wbo-input wbo-group-pick-filter" id="wbo-group-pick-filter" placeholder="搜索书名/别名/角色..." autocomplete="off" spellcheck="false">
                    ${ungroupedBooks.length > 0 ? '<button type="button" class="wbo-btn wbo-gp-quick-btn" id="wbo-gp-select-ungrouped-btn">全选当前所有未分组</button>' : ''}
                </div>
                <div class="wbo-ai-book-list wbo-group-pick-list" id="wbo-group-pick-list">
                    <div class="wbo-empty-hint" id="wbo-gp-empty" hidden>当前筛选下无匹配世界书</div>
                </div>
            </div>
        `
            : '';

        const { modal, overlay } = createSubModal(
            isEdit ? '编辑分组' : '新建分组',
            `
            <div class="wbo-step-scroll wbo-group-edit-scroll">
                <div class="wbo-field">
                    <label class="wbo-label">分组名称</label>
                    <input type="text" class="wbo-input" id="wbo-group-name-input" value="${esc(group?.name || '')}" placeholder="例如：文风设定、世界观、系统规则" spellcheck="false">
                </div>
                <div class="wbo-field">
                    <label class="wbo-label">标识颜色</label>
                    ${renderGroupColorPickerHtml({ initialColor, fallbackColor, variant: 'modal' })}
                </div>
                ${pickSectionHtml}
            </div>
            <div class="wbo-modal-footer wbo-pinned-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" id="wbo-cancel-btn">取消</button>
                <button type="button" class="wbo-btn wbo-btn-primary" id="wbo-save-group-btn">${isEdit ? '保存' : '创建'}</button>
            </div>
        `,
            {
                wide: true,
                pinnedLayout: true,
                onCleanup: () => {
                    pickerDomSync.cancel();
                    groupPickRenderer.cancel();
                    if (pickFilterTimer) clearTimeout(pickFilterTimer);
                    pickFilterTimer = null;
                },
            },
        );

        const colorPicker = bindGroupColorPicker(modal.querySelector('[data-group-color-picker]'), {
            initialColor,
            fallbackColor,
        });

        const pickListEl = modal.querySelector('#wbo-group-pick-list');
        const pickFilter = modal.querySelector('#wbo-group-pick-filter');
        const pillsWrap = modal.querySelector('#wbo-gp-pills');
        const quickUngroupedBtn = modal.querySelector('#wbo-gp-select-ungrouped-btn');
        const syncPickerChecks = () => {
            if (!pickListEl) return;
            pickerDomDirty = true;
            const rows = Array.from(pickListEl.querySelectorAll('.wbo-gp-row'));
            pickerDomSync.sync(rows, (row) => {
                const cb = row.querySelector('.wbo-group-pick-check');
                if (cb instanceof HTMLInputElement && cb.isConnected) {
                    cb.checked = pickedSet.has(cb.value);
                    row.classList.toggle('is-selected', cb.checked);
                }
            }, {
                scrollHost: pickListEl,
                isActive: () => modal.isConnected,
                onComplete: () => { pickerDomDirty = false; },
            });
        };

        let activeGpPill = 'all';
        let otherManuallyExpanded = false;
        const collapsedSubGroups = new Set();
        let visibleUngroupedBooks = [];

        const syncPickedCounters = () => {
            const badge = modal.querySelector('#wbo-gp-picked-badge');
            const pillCnt = modal.querySelector('#wbo-gp-selected-pill-count');
            if (badge) badge.textContent = `已选 ${pickedSet.size}`;
            if (pillCnt) pillCnt.textContent = String(pickedSet.size);
        };

        const syncQuickUngroupedLabel = () => {
            if (!(quickUngroupedBtn instanceof HTMLButtonElement) || !pickListEl) return;
            quickUngroupedBtn.disabled = visibleUngroupedBooks.length === 0;
            const allChecked = visibleUngroupedBooks.length > 0 && visibleUngroupedBooks.every((book) => pickedSet.has(book.realName));
            quickUngroupedBtn.textContent = allChecked ? '取消全选当前未分组' : '全选当前所有未分组';
        };

        const applyPickerFilters = ({ preserveScroll = false } = {}) => {
            if (!pickListEl) return;
            const q = pickFilter instanceof HTMLInputElement ? pickFilter.value.trim().toLowerCase() : '';
            const groupId = activeGpPill.startsWith('group:') ? activeGpPill.slice('group:'.length) : '';
            const forceOtherOpen = Boolean(q || groupId) || activeGpPill === 'other' || activeGpPill === 'selected';
            const showOtherBody = forceOtherOpen || otherManuallyExpanded;
            const matchesBook = (book, secKind) => {
                if (activeGpPill === 'ungrouped' && secKind !== 'ungrouped') return false;
                if (activeGpPill === 'current' && secKind !== 'current') return false;
                if (activeGpPill === 'selected' && !pickedSet.has(book.realName)) return false;
                if (activeGpPill === 'other' && secKind !== 'other') return false;
                if (groupId && book.groupId !== groupId) return false;
                if (!q) return true;
                const hay = book.searchableText || book.realName.toLowerCase();
                return hay.includes(q);
            };

            const matchedCurrent = currentMembers.filter((book) => matchesBook(book, 'current'));
            const matchedUngrouped = ungroupedBooks.filter((book) => matchesBook(book, 'ungrouped'));
            const matchedOtherGroups = otherGroups
                .map((og) => ({ ...og, books: og.books.filter((book) => matchesBook(book, 'other')) }))
                .filter((og) => og.books.length > 0);
            const matchedOtherCount = matchedOtherGroups.reduce((sum, og) => sum + og.books.length, 0);
            visibleUngroupedBooks = matchedUngrouped;
            const totalVisibleRows = matchedCurrent.length + matchedUngrouped.length + matchedOtherCount;

            const savedTop = preserveScroll ? pickListEl.scrollTop : 0;
            pickerDomSync.cancel();
            pickerDomDirty = false;
            groupPickRenderer.reset();

            const buckets = [
                { kind: 'current', books: matchedCurrent },
                { kind: 'ungrouped', books: matchedUngrouped },
                ...(matchedOtherCount ? (showOtherBody
                    ? matchedOtherGroups.map(og => ({ kind: 'other', ...og }))
                    : [{ kind: 'other-folded', books: [] }]) : []),
            ].filter(b => b.books.length || b.kind === 'other-folded');
            const pageSections = groupPickPager.sections('group-pick', buckets, b => b.books,
                b => b.kind === 'other-folded' || (b.kind === 'other' && !groupId && collapsedSubGroups.has(b.id)),
                JSON.stringify([activeGpPill, q]));
            const pageCurrent = pageSections.find(b => b.section.kind === 'current')?.items || [];
            const pageUngrouped = pageSections.find(b => b.section.kind === 'ungrouped')?.items || [];
            const pageOther = pageSections.filter(b => b.section.kind.startsWith('other'));
            const parts = [];
            if (pageCurrent.length > 0) {
                parts.push(`
                    <div class="wbo-gp-sec" data-gp-sec="current">
                        <div class="wbo-gp-sec-head">
                            <span>本组内世界书 <small>(${currentMembers.length})</small></span>
                        </div>
                        <div class="wbo-gp-sec-body">
                            ${groupPickRenderer.chunkHtml(pageCurrent, (b) => renderPickRow(b, 'current'))}
                        </div>
                    </div>
                `);
            }
            if (pageUngrouped.length > 0) {
                parts.push(`
                    <div class="wbo-gp-sec" data-gp-sec="ungrouped">
                        <div class="wbo-gp-sec-head">
                            <span>未分组 <small>(${ungroupedBooks.length})</small></span>
                        </div>
                        <div class="wbo-gp-sec-body">
                            ${groupPickRenderer.chunkHtml(pageUngrouped, (b) => renderPickRow(b, 'ungrouped'))}
                        </div>
                    </div>
                `);
            }
            if (pageOther.length > 0) {
                const otherBodyHtml = showOtherBody
                    ? pageOther.map(({ section: og, items: pageBooks }) => {
                        const subCollapsed = !groupId && collapsedSubGroups.has(og.id);
                        return `
                            <div class="wbo-gp-sub" data-gp-sub="${esc(og.id)}">
                                <button type="button" class="wbo-gp-sub-toggle" data-gp-sub-toggle="${esc(og.id)}" aria-expanded="${subCollapsed ? 'false' : 'true'}">
                                    <i class="fa-solid fa-chevron-${subCollapsed ? 'right' : 'down'} wbo-gp-chev"></i>
                                    <span class="wbo-group-dot" style="background:${esc(og.color)}"></span>
                                    <span class="wbo-gp-sub-name">${esc(og.name)}</span>
                                    <span class="wbo-tag">${og.books.length}</span>
                                </button>
                                <div class="wbo-gp-sub-body"${subCollapsed ? ' hidden' : ''}>
                                    ${subCollapsed ? '' : groupPickRenderer.chunkHtml(pageBooks, (b) => renderPickRow(b, 'other'))}
                                </div>
                            </div>
                        `;
                    }).join('')
                    : '';
                parts.push(`
                    <div class="wbo-gp-sec${showOtherBody ? '' : ' is-collapsed'}" data-gp-sec="other">
                        <button type="button" class="wbo-gp-sec-toggle" id="wbo-gp-other-toggle" aria-expanded="${showOtherBody ? 'true' : 'false'}">
                            <i class="fa-solid fa-chevron-${showOtherBody ? 'down' : 'right'} wbo-gp-chev"></i>
                            <span>已在其他分组的世界书 <small>(${otherTotalCount})</small></span>
                        </button>
                        <div class="wbo-gp-sec-body" id="wbo-gp-other-body"${showOtherBody ? '' : ' hidden'}>
                            ${otherBodyHtml}
                        </div>
                    </div>
                `);
            }
            parts.push(`<div class="wbo-empty-hint" id="wbo-gp-empty"${totalVisibleRows > 0 ? ' hidden' : ''}>当前筛选下无匹配世界书</div>`);
            pickListEl.innerHTML = parts.join('') + groupPickPager.render('group-pick');
            pickListEl.scrollTop = preserveScroll ? savedTop : 0;
            syncQuickUngroupedLabel();
            groupPickRenderer.mount(pickListEl, { isActive: () => modal.isConnected });
        };

        groupPickPager.bind(pickListEl, () => applyPickerFilters());
        pillsWrap?.addEventListener('click', (ev) => {
            const btn = ev.target instanceof Element ? ev.target.closest('[data-gp-pill]') : null;
            if (!btn) return;
            activeGpPill = btn.getAttribute('data-gp-pill') || 'all';
            pillsWrap.querySelectorAll('[data-gp-pill]').forEach((b) => {
                b.classList.toggle('is-active', b === btn);
                b.setAttribute('aria-pressed', String(b === btn));
            });
            applyPickerFilters();
        });

        pickListEl?.addEventListener('click', (ev) => {
            const otherToggle = ev.target instanceof Element ? ev.target.closest('#wbo-gp-other-toggle') : null;
            if (otherToggle) {
                otherManuallyExpanded = !otherManuallyExpanded;
                applyPickerFilters({ preserveScroll: true });
                return;
            }
            const subToggle = ev.target instanceof Element ? ev.target.closest('[data-gp-sub-toggle]') : null;
            if (!subToggle) return;
            const subId = subToggle.getAttribute('data-gp-sub-toggle') || '';
            if (!subId) return;
            if (collapsedSubGroups.has(subId)) collapsedSubGroups.delete(subId);
            else collapsedSubGroups.add(subId);
            applyPickerFilters({ preserveScroll: true });
        });

        pickListEl?.addEventListener('change', (ev) => {
            const cb = ev.target;
            if (!(cb instanceof HTMLInputElement) || !cb.classList.contains('wbo-group-pick-check')) return;
            if (cb.checked) pickedSet.add(cb.value);
            else pickedSet.delete(cb.value);
            syncPickedCounters();
            if (activeGpPill === 'selected') {
                applyPickerFilters({ preserveScroll: true });
            } else {
                syncQuickUngroupedLabel();
            }
        });

        quickUngroupedBtn?.addEventListener('click', () => {
            if (!pickListEl || visibleUngroupedBooks.length === 0) return;
            const allChecked = visibleUngroupedBooks.every((book) => pickedSet.has(book.realName));
            for (const book of visibleUngroupedBooks) {
                if (!allChecked) pickedSet.add(book.realName);
                else pickedSet.delete(book.realName);
            }
            syncPickerChecks();
            syncPickedCounters();
            syncQuickUngroupedLabel();
        });

        if (pickFilter instanceof HTMLInputElement) {
            let composing = false;
            const runFilter = () => {
                if (pickFilterTimer) clearTimeout(pickFilterTimer);
                pickFilterTimer = null;
                applyPickerFilters();
            };
            pickFilter.addEventListener('compositionstart', () => {
                composing = true;
                if (pickFilterTimer) clearTimeout(pickFilterTimer);
                pickFilterTimer = null;
            });
            pickFilter.addEventListener('compositionend', () => { composing = false; runFilter(); });
            pickFilter.addEventListener('input', () => {
                if (composing) return;
                if (!pickFilter.value.trim()) { runFilter(); return; }
                if (pickFilterTimer) clearTimeout(pickFilterTimer);
                pickFilterTimer = setTimeout(() => { pickFilterTimer = null; applyPickerFilters(); }, 100);
            });
        }

        applyPickerFilters();

        const input = modal.querySelector('#wbo-group-name-input');
        if (input instanceof HTMLInputElement && isDesktopAutoFocusAllowed()) {
            input.focus({ preventScroll: true });
            input.select();
        }

        const submit = async () => {
            const name = input instanceof HTMLInputElement ? input.value.trim() : '';
            if (!name) {
                showToast('warning', '请输入分组名称');
                return;
            }
            const duplicate = (settings.groups || []).some(
                (g) => g.id !== group?.id && g.name.trim().toLowerCase() === name.toLowerCase(),
            );
            if (duplicate) {
                showToast('warning', `已存在同名分组「${name}」，请换一个名称`);
                if (input instanceof HTMLInputElement && isDesktopAutoFocusAllowed()) {
                    input.focus({ preventScroll: true });
                }
                return;
            }

            if (!colorPicker.isHexInputValid()) {
                showToast('warning', '请输入有效的 6 位十六进制颜色（如 #6c8ebf）');
                return;
            }
            const chosenColor = normalizeGroupHexColor(colorPicker.getColor(), fallbackColor);

            if (isEdit && group) {
                group.name = name;
                group.color = chosenColor;
                for (const prevBook of currentMemberSet) {
                    if (!pickedSet.has(prevBook) && settings.assignments[prevBook] === group.id) {
                        delete settings.assignments[prevBook];
                    }
                }
                for (const bookName of pickedSet) {
                    settings.assignments[bookName] = group.id;
                    const meta = classification.byName.get(bookName);
                    if (meta?.isCharBound) {
                        settings.charBookOverrides[bookName] = 'exclude_from_char';
                    }
                }
            } else {
                const created = addCustomGroup(settings, { name, color: chosenColor });
                for (const bookName of pickedSet) {
                    settings.assignments[bookName] = created.id;
                    const meta = classification.byName.get(bookName);
                    if (meta?.isCharBound) {
                        settings.charBookOverrides[bookName] = 'exclude_from_char';
                    }
                }
                if (settings.activeFilterGroupId !== SPECIAL_GROUPS.DEFAULT && settings.activeFilterGroupId !== SPECIAL_GROUPS.ALL) {
                    settings.activeFilterGroupId = created.id;
                }
            }
            closeSubModal({ overlay });
            await _callbacks.onMutation({ save: true });
            showToast('success', isEdit ? `已更新分组「${name}」` : `已新建分组「${name}」`);
        };

        modal.querySelector('#wbo-cancel-btn')?.addEventListener('click', () => closeSubModal({ overlay }));
        modal.querySelector('#wbo-save-group-btn')?.addEventListener('click', () => submit());
        bindImeSafeEnter(input, () => submit());
    }

    /**
     * Edit display alias OR perform a real rename (with full binding sync).
     */
    function openAliasNoteModal(bookMeta) {
        if (!_callbacks) return;
        const { settings } = _callbacks.getState();

        const initialDisplayValue = bookMeta.alias || bookMeta.primaryTitle;
        const initialRealValue = bookMeta.alias || bookMeta.realName;

        const { modal, overlay: aliasOverlay } = createSubModal(
            '编辑名称与备注',
            `
            <div class="wbo-field">
                <label class="wbo-label">原文件名：<code>${esc(bookMeta.realName)}</code></label>
            </div>
            <div class="wbo-radio-row">
                <label class="wbo-radio-opt">
                    <input type="radio" name="wbo-rename-mode" value="alias" checked>
                    <span>仅改显示名</span>
                </label>
                <label class="wbo-radio-opt">
                    <input type="radio" name="wbo-rename-mode" value="real">
                    <span>真实改名并同步绑定</span>
                </label>
            </div>
            <div class="wbo-real-hint" id="wbo-real-rename-hint" hidden>
                同步更新角色卡主/附绑定、User 人设绑定、当前聊天与全局激活；未打开的旧聊天单聊绑定与脚本里写死的固定书名需自行留意。
            </div>
            <div class="wbo-field">
                <label class="wbo-label" id="wbo-name-input-label">显示名称</label>
                <div class="wbo-input-clear-row">
                    <input type="text" class="wbo-input" id="wbo-alias-input" value="${esc(initialDisplayValue)}" placeholder="${esc(bookMeta.primaryTitle)}" spellcheck="false">
                    <button type="button" class="wbo-btn wbo-input-clear-btn" id="wbo-clear-name-input-btn" title="清空输入框">清空</button>
                </div>
            </div>
            <div class="wbo-field">
                <label class="wbo-label">备注</label>
                <input type="text" class="wbo-input" id="wbo-note-input" value="${esc(bookMeta.note || '')}" placeholder="用途或特点" spellcheck="false">
            </div>
            <div class="wbo-ai-status" id="wbo-rename-status"></div>
            <div class="wbo-modal-footer">
                <button type="button" class="wbo-btn" id="wbo-clear-alias-btn">恢复默认</button>
                <span class="wbo-spacer"></span>
                <button type="button" class="wbo-btn" id="wbo-cancel-btn">取消</button>
                <button type="button" class="wbo-btn wbo-btn-primary" id="wbo-save-alias-btn">保存</button>
            </div>
        `,
            { small: true, autoHeight: true },
        );

        const aliasInput = modal.querySelector('#wbo-alias-input');
        const noteInput = modal.querySelector('#wbo-note-input');
        const realHint = modal.querySelector('#wbo-real-rename-hint');
        const nameLabel = modal.querySelector('#wbo-name-input-label');
        const clearBtn = modal.querySelector('#wbo-clear-alias-btn');
        const clearInputBtn = modal.querySelector('#wbo-clear-name-input-btn');
        const statusEl = modal.querySelector('#wbo-rename-status');
        const saveBtn = modal.querySelector('#wbo-save-alias-btn');

        let userEditedName = false;
        aliasInput?.addEventListener('input', () => {
            userEditedName = true;
        });

        const getMode = () => modal.querySelector('input[name="wbo-rename-mode"]:checked')?.value || 'alias';

        modal.querySelectorAll('input[name="wbo-rename-mode"]').forEach((radio) => {
            radio.addEventListener('change', () => {
                const isReal = getMode() === 'real';
                if (realHint instanceof HTMLElement) realHint.hidden = !isReal;
                if (nameLabel) nameLabel.textContent = isReal ? '新文件名' : '显示名称';
                if (clearBtn instanceof HTMLElement) clearBtn.hidden = isReal;
                if (aliasInput instanceof HTMLInputElement && !userEditedName) {
                    aliasInput.value = isReal ? initialRealValue : initialDisplayValue;
                }
            });
        });

        // Avoid auto-popping iOS virtual keyboard during fullscreen modal mount (can destabilize WKWebView)
        if (aliasInput instanceof HTMLInputElement && isDesktopAutoFocusAllowed()) {
            aliasInput.focus({ preventScroll: true });
        }

        const saveImpl = async () => {
            const mode = getMode();
            const inputName = aliasInput instanceof HTMLInputElement ? aliasInput.value.trim() : '';
            const note = noteInput instanceof HTMLInputElement ? noteInput.value.trim() : '';

            if (mode === 'real') {
                if (!inputName) {
                    if (statusEl) {
                        statusEl.textContent = '真实改名不能为空';
                        statusEl.className = 'wbo-ai-status is-error';
                    }
                    return;
                }
                if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = true;
                if (statusEl) {
                    statusEl.textContent = '正在改名并同步绑定...';
                    statusEl.className = 'wbo-ai-status';
                }

                const res = await realRenameWorldbook(bookMeta.realName, inputName, settings);
                const migratedToNew = Boolean(res.migratedToNew);
                if (!res.ok && !migratedToNew) {
                    if (statusEl) {
                        statusEl.textContent = res.error || '改名失败';
                        statusEl.className = 'wbo-ai-status is-error';
                    }
                    if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = false;
                    return;
                }
                if (note) settings.notes[inputName] = note;
                else delete settings.notes[inputName];
                delete settings.aliases[inputName];

                closeSubModal({ overlay: aliasOverlay });
                // Avoid full `onRescan()` (`/api/settings/get` + double save) which can trigger iOS WebView OOM;
                // `realRenameWorldbook` already refreshed the host world list & migrated bindings in memory.
                await _callbacks.onMutation({ save: true });
                const m = res.migrated;
                const summary = [
                    m?.chars ? `${m.chars} 张角色卡` : '',
                    m?.extras ? `${m.extras} 条附加绑定` : '',
                    m?.personas ? `${m.personas} 个人设` : '',
                ].filter(Boolean).join('、');
                if (res.ok) {
                    showToast('success', `已改名为「${inputName}」${summary ? `，同步更新 ${summary}` : ''}`);
                } else {
                    showToast('warning', res.error || `已改名为「${inputName}」，但旧文件清理失败，请稍后手动处理旧文件`);
                }
                return;
            }

            const isUnchangedDefault = !bookMeta.alias && inputName === bookMeta.primaryTitle;
            if (inputName && inputName !== bookMeta.realName && !isUnchangedDefault) {
                settings.aliases[bookMeta.realName] = inputName;
            } else if (!inputName || inputName === bookMeta.realName) {
                delete settings.aliases[bookMeta.realName];
            }

            if (note) settings.notes[bookMeta.realName] = note;
            else delete settings.notes[bookMeta.realName];

            closeSubModal({ overlay: aliasOverlay });
            await _callbacks.onMutation({ save: true });
        };

        let saveInFlight = false;
        const save = async () => {
            if (saveInFlight) return;
            saveInFlight = true;
            if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = true;
            try {
                await saveImpl();
            } finally {
                saveInFlight = false;
                if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = false;
            }
        };

        clearInputBtn?.addEventListener('click', () => {
            if (aliasInput instanceof HTMLInputElement) {
                aliasInput.value = '';
                userEditedName = true;
                if (isDesktopAutoFocusAllowed()) aliasInput.focus({ preventScroll: true });
            }
        });
        clearBtn?.addEventListener('click', () => {
            if (aliasInput instanceof HTMLInputElement) {
                aliasInput.value = bookMeta.realName;
                userEditedName = true;
            }
        });
        modal.querySelector('#wbo-cancel-btn')?.addEventListener('click', () => closeSubModal({ overlay: aliasOverlay }));
        modal.querySelector('#wbo-save-alias-btn')?.addEventListener('click', save);
        bindImeSafeEnter(aliasInput, save);
        bindImeSafeEnter(noteInput, save);
    }

    /**
     * Move a worldbook into a custom group, ungrouped, or back to character group.
     */
    function openMoveGroupModal(bookMeta) {
        if (!_callbacks) return;
        const { settings } = _callbacks.getState();

        const options = [
            ...settings.groups.map((g) => ({
                id: g.id,
                label: g.name,
                color: g.color,
                desc: '',
            })),
            {
                id: SPECIAL_GROUPS.CHARACTER,
                label: '角色书',
                color: '#7c8594',
                desc: bookMeta.isCharBound
                    ? bookMeta.charOwners.map((o) => o.charName).join('、')
                    : '手动归入角色书',
            },
            {
                id: SPECIAL_GROUPS.UNGROUPED,
                label: bookMeta.isCharBound ? '移出角色书' : '未分组',
                color: '#8c99a6',
                desc: '',
            },
        ];

        const optionById = new Map(options.map((opt) => [opt.id, opt]));
        const listHtml = options
            .map(
                (opt) => `
            <button type="button" class="wbo-move-option${bookMeta.groupId === opt.id ? ' is-current' : ''}" data-target-group="${esc(opt.id)}" aria-selected="false">
                <span class="wbo-group-dot" style="background:${esc(opt.color)}"></span>
                <span class="wbo-move-label">${esc(opt.label)}</span>
                ${opt.desc ? `<span class="wbo-move-desc">${esc(opt.desc)}</span>` : ''}
            </button>
        `,
            )
            .join('');

        const { modal, overlay: moveOverlay } = createSubModal(
            `移动到分组：${bookMeta.primaryTitle}`,
            `
            <div class="wbo-move-list" role="listbox" aria-label="选择目标分组">${listHtml}</div>
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" id="wbo-move-new-group">新建分组</button>
                <button type="button" class="wbo-btn wbo-btn-primary" id="wbo-move-confirm-btn" disabled>确认移动</button>
            </div>
        `,
            { small: true, autoHeight: true },
        );

        let selectedTargetId = null;
        const confirmBtn = modal.querySelector('#wbo-move-confirm-btn');
        const optionBtns = Array.from(modal.querySelectorAll('.wbo-move-option'));

        optionBtns.forEach((btn) => {
            btn.addEventListener('click', () => {
                const targetId = btn.getAttribute('data-target-group');
                if (!targetId) return;
                selectedTargetId = targetId;
                optionBtns.forEach((el) => {
                    const active = el === btn;
                    el.classList.toggle('is-selected', active);
                    el.setAttribute('aria-selected', active ? 'true' : 'false');
                });
                const isValidNewTarget = wouldBookChangeGroup(settings, bookMeta, targetId);
                if (confirmBtn) confirmBtn.disabled = !isValidNewTarget;
            });
        });

        confirmBtn?.addEventListener('click', async () => {
            if (!selectedTargetId || confirmBtn.disabled) return;
            const snapshot = captureBookGroupSnapshot(settings, [bookMeta.realName]);
            const changed = assignBookToGroup(settings, bookMeta, selectedTargetId);
            closeSubModal({ overlay: moveOverlay });
            if (!changed) return;
            const undoRecord = finalizeMoveUndoRecord(settings, snapshot);
            await _callbacks.onMutation({ save: true });
            const targetLabel = optionById.get(selectedTargetId)?.label || '目标分组';
            showUndoBanner({
                message: `已将「${bookMeta.primaryTitle}」移至「${targetLabel}」`,
                onUndo: async () => {
                    const res = restoreBookGroupSnapshot(settings, undoRecord);
                    if (res.restored > 0) {
                        await _callbacks.onMutation({ save: true });
                        showToast('info', `已撤销「${bookMeta.primaryTitle}」的分组移动`);
                    } else {
                        showToast('info', `「${bookMeta.primaryTitle}」已有新改动，未执行撤销`);
                    }
                },
            });
        });

        modal.querySelector('#wbo-move-new-group')?.addEventListener('click', () => {
            openCreateOrRenameGroupModal(null, { initialBookName: bookMeta.realName });
        });
    }

    return {
        assignBookToGroup,
        confirmAndDeleteWorldbooks,
        confirmDeleteGroups,
        openAliasNoteModal,
        openBatchMoveModal,
        openCreateOrRenameGroupModal,
        openInlineGroupCreateRow,
        openManageGroupsModal,
        openMoveGroupModal,
    };
}
