/**
 * Shared grouped-select popover control (character primary/extra bindings,
 * native move/copy pickers, persona/chat bindings, and entry-group book pickers).
 *
 * Extracted from src/native-filter.js with behavior and public exports preserved.
 */
import { createPickerRows } from './picker-rows.js';
import { SPECIAL_GROUPS, allGroupsExpandLimit } from '../core.js';
import { restoreContentAnchor, scrollContentToItem } from '../content-scroll.js';
import { middleNameHtml } from '../middle-name.js';
import {
    bookJumpStatusLabel,
    buildBookJumpGroups,
    excludeActiveGlobalFavorites,
    renderPinnedFavoriteSection,
} from './book-jump-priority.js';
import { applyPanelFontToElement, getPanelTheme } from '../panel-window.js';
import { ensureDropdownSurface } from './bar-mount.js';
import { liveDialogSelectFor } from './diagnostics.js';
import { bindPickerSearch, matchesPickerSearch, pickerSearchHtml } from './picker-search.js';
import {
    _diag,
    _latestClassification,
    _latestSettings,
    _openCustomPickerClosers,
    _pendingSearchTimers,
    bindDrawerSafeBubbleGuard,
    buildPopupGroupedSections,
    clearPendingSearchTimers,
    closeAllOpenWorldDropdowns,
    consumeRecentDismissedTap,
    diagNow,
    elTagClass,
    escHtml,
    flushPinDirtyOnClose,
    getPrimaryGlobalSelectEl,
    isNativeMobileSelectMode,
    isPointInsideElementRect,
    isTabletViewport,
    toggleWorldPinFromNative,
    updateDropdownInstance,
} from './runtime-state.js';
import { _dropdownMemory } from './fold-state.js';
import { applyPickerListCap, installListScrollAffordance, noteDropdownLimitStats } from './picker-height.js';
import { bindControlTaps, createListScrollGuard, createPillRenderer, groupedPickerTargets } from './picker-controls.js';
import {
    DRILLDOWN_ENABLED_GROUP_ID,
    applyDrilldownHostClasses,
    createDrilldownController,
    isDrilldownDropdownGroupMode,
    renderDrilldownBackbar,
    renderDrilldownDirectory,
} from './drilldown-controller.js';
import { bindDropdownPillsExpansion, fitBookLabels, installCharacterFitQueue, isDiagnosticSnapshotEnabled, syncMobileEditorCharacterRows } from './dropdown-bar.js';
import {
    createHostWorldbookSurfaceReference,
    detectMobilePickerThemeClass,
    getOutsideDropdownPalette,
    mirrorNativeSelectAppearance,
    clearMirroredAppearance,
    syncWorldbookPickerFont,
} from './enhanced-theme.js';

/**
 * Attach a clean, in-place anchored grouped+searchable dropdown trigger to ANY native `<select>`
 * (both single-select and `<select multiple>`), safely rendering inside `<dialog>` top-layer!
 *
 * @param {HTMLSelectElement} selectEl
 * @param {{
 *   multiple?: boolean,
 *   currentAvatar?: string | null,
 *   collapseCharByDefault?: boolean,
 *   prioritizeCharGroup?: boolean,
 *   placeholder?: string,
 * }} [opts]
 */
export const groupedSelectControls = new WeakMap();

export function closeGroupedSelectControl(selectEl) {
    return groupedSelectControls.get(selectEl)?.closePopover() ?? false;
}

export function detachGroupedSelectControl(selectEl) {
    if (!selectEl) return false;
    const control = groupedSelectControls.get(selectEl);
    if (!control) {
        if (selectEl.dataset?.wboGroupedControl) {
            selectEl.classList.remove('wbo-mobile-select-hidden');
            delete selectEl.dataset.wboGroupedControl;
        }
        return false;
    }
    control.closePopover();
    control.restoreOptions?.();
    clearMirroredAppearance(selectEl, control.trigger);
    control.trigger?.remove();
    selectEl.removeEventListener('change', control.syncTriggerText);
    groupedSelectControls.delete(selectEl);
    selectEl.classList.remove('wbo-mobile-select-hidden');
    delete selectEl.dataset.wboGroupedControl;
    return true;
}

export function canVirtualizeGroupedSelect() {
    return Boolean(_latestClassification && _latestSettings);
}

export function attachGroupedSelectControl(
    selectEl,
    {
        multiple = false,
        role = null,
        diagnosticRole = null,
        currentAvatar = null,
        collapseCharByDefault = true,
        prioritizeCharGroup = false,
        placeholder = '--- 未选择 ---',
        bookJump = null,
        candidateSource = null,
    } = {},
) {
    if (!selectEl) return;
    const existing = groupedSelectControls.get(selectEl);
    if (existing) {
        existing.syncTriggerText();
        return;
    }
    if (!_latestClassification || !_latestSettings) return;
    const directory = !multiple && !selectEl.multiple && !bookJump && !role
        && ((diagnosticRole === 'stitch-picker' && selectEl.matches('.wbo-stitch-book-select[data-target-kind="worldbook"]'))
            || (diagnosticRole === 'entry-group' && selectEl.matches('#weg-book-select.weg-book-select') && selectEl.closest('.weg-modal-backdrop')))
        && typeof candidateSource === 'function' ? candidateSource : null;
    const makeOption = name => {
        const opt = document.createElement('option');
        opt.value = opt.textContent = opt.dataset.wboRealName = name;
        return opt;
    };
    const replaceOptions = (nodes) => {
        if (typeof selectEl.replaceChildren === 'function') {
            selectEl.replaceChildren(...nodes);
            return;
        }
        for (const child of [...(selectEl.childNodes || [])]) child.remove?.();
        for (const node of nodes) selectEl.appendChild(node);
    };
    const restoreOptions = () => {
        if (Object.prototype.hasOwnProperty.call(selectEl, 'value')) {
            delete selectEl.value;
        }
        const selected = selectEl.value;
        const names = directory();
        const keep = [...selectEl.options].filter(opt => !opt.value || (opt.selected && !names.includes(opt.value)));
        replaceOptions([...keep, ...names.map(makeOption)]);
        selectEl.value = selected;
    };
    const panelRoot = selectEl.closest('.weg-modal-backdrop');
    const isPluginInternal = Boolean(panelRoot || selectEl.closest('.wbo-modal, .wbo-modal-overlay, .weg-modal-backdrop'));

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'wbo-mobile-editor-trigger wbo-popup-select-trigger';
    trigger._wboSourceSelect = selectEl;
    trigger.setAttribute('aria-expanded', 'false');
    if (selectEl.getAttribute('aria-label')) trigger.setAttribute('aria-label', selectEl.getAttribute('aria-label'));
    trigger.innerHTML = `
        <span class="wbo-mobile-trigger-text"></span>
        <i class="fa-solid fa-chevron-down wbo-mobile-trigger-chev"></i>
    `;

    const syncTriggerText = () => {
        trigger.disabled = selectEl.disabled;
        const textSpan = trigger.querySelector('.wbo-mobile-trigger-text');
        if (!textSpan) return;
        if (bookJump) {
            const label = selectEl.selectedOptions[0]?.text || placeholder;
            textSpan.textContent = label;
            trigger.title = label;
            return;
        }
        const selectedOpts = Array.from(selectEl.selectedOptions || []).filter((o) => o.value !== '');
        if (selectedOpts.length === 0) {
            const ph = multiple
                ? placeholder
                : (selectEl.querySelector('option[value=""]')?.textContent?.trim() || placeholder);
            textSpan.textContent = ph;
            trigger.removeAttribute('title');
            trigger.classList.add('is-placeholder');
            return;
        }
        trigger.classList.remove('is-placeholder');
        const names = selectedOpts.map((opt) => {
            const realName = (opt.dataset.wboRealName || opt.textContent || '').trim();
            return _latestClassification?.byName?.get(realName)?.primaryTitle || realName;
        });
        if (multiple) {
            textSpan.textContent = names.length <= 2
                ? names.join('、')
                : `已选 ${names.length} 本：${names.slice(0, 2).join('、')}…`;
            trigger.removeAttribute('title');
            return;
        }
        const fullName = names[0] || '';
        textSpan.innerHTML = middleNameHtml(fullName, escHtml);
        if (fullName) trigger.title = fullName;
        else trigger.removeAttribute('title');
    };

    const localCollapsed = {};
    if (collapseCharByDefault) {
        localCollapsed[SPECIAL_GROUPS.CHARACTER] = true;
    }

    let openOverlay = null;
    let popoverLifecycle = null;
    let removeGlobalDismiss = null;
    let disposePopoverSurface = null;
    /** @type {{ disconnect: () => void } | null} 列表 scroll affordance 的回收句柄（AGENTS §21） */
    let disposePopoverAffordance = null;
    /** @type {(() => void) & { dispose?: () => void } | null} 胶囊行 MO/RO 的回收句柄 */
    let disposePopoverPills = null;
    /** 关闭前把尚未去抖落盘的胶囊横向位置写进记忆（v2.35.229）。 */
    let flushPopoverPillScroll = null;
    let captureEntryPickerOnClose = null;
    let lastSelection = null;
    const closePopover = () => {
        popoverLifecycle?.abort();
        popoverLifecycle = null;
        if (!openOverlay) return false;
        const overlayToRemove = openOverlay;
        openOverlay = null;
        try {
            overlayToRemove._wboCancelRows?.();
            try { if (overlayToRemove.isConnected) captureEntryPickerOnClose?.(); } catch { /* diagnostics must not block closing */ }
            captureEntryPickerOnClose = null;
            if (diagnosticRole) updateDropdownInstance('entryPicker', { currentState: 'closed' });
            _openCustomPickerClosers.delete(popoverCloserEntry);
            // 关闭时清掉搜索去抖（AGENTS §26）：否则 80ms 后还会对已分离的列表跑一次 renderList。
            clearPendingSearchTimers();
            if (flushPopoverPillScroll) {
                try { flushPopoverPillScroll(); } catch { /* ignore */ }
                flushPopoverPillScroll = null;
            }
            if (removeGlobalDismiss) {
                removeGlobalDismiss();
                removeGlobalDismiss = null;
            }
            try { disposePopoverSurface?.(); } catch { /* ignore */ }
            disposePopoverSurface = null;
            try { disposePopoverAffordance?.disconnect?.(); } catch { /* ignore */ }
            disposePopoverAffordance = null;
            try { disposePopoverPills?.dispose?.(); } catch { /* ignore */ }
            disposePopoverPills = null;
        } finally {
            overlayToRemove.remove();
            try {
                trigger.classList.remove('is-open');
                trigger.setAttribute('aria-expanded', 'false');
                flushPinDirtyOnClose();
            } catch { /* ignore */ }
        }
        return true;
    };
    const popoverCloserEntry = ({ except } = {}) => {
        if (!role || except !== role) closePopover();
    };

    const openPopover = () => {
        if (openOverlay) {
            closePopover();
            return;
        }
        popoverLifecycle?.abort();
        popoverLifecycle = new AbortController();
        const { signal } = popoverLifecycle;
        closeAllOpenWorldDropdowns({ except: role });
        flushPinDirtyOnClose({ beforeOpen: true });

        const groupOptions = {
            currentAvatar,
            prioritizeCharGroup,
            pinSelectedSection: multiple && role !== 'global',
            candidateSource: directory,
        };
        const grouped = bookJump
            ? buildBookJumpGroups({
                selectEl,
                bookJump,
                classification: _latestClassification,
                buildGroupedSections: buildPopupGroupedSections,
                options: groupOptions,
            })
            : buildPopupGroupedSections(selectEl, groupOptions);
        let { bareBooks, sections, optByRealName } = grouped;
        const activeGlobalNames = grouped.activeGlobalNames || new Set();
        const selection = lastSelection?.value === selectEl.value ? lastSelection : null;
        const selectionGroup = selection && sections.find((section) => section.books.some((book) => book.value === selection.value));
        let activePillId = SPECIAL_GROUPS.ALL;
        if (selection?.pillId === SPECIAL_GROUPS.PINNED || (selectionGroup && selectionGroup.id === selection.pillId)) {
            activePillId = selection.pillId;
        }
        if (selectionGroup) localCollapsed[selectionGroup.id] = false;
        let searchQuery = '';
        const drilldownMode = isDrilldownDropdownGroupMode(_latestSettings);
        const drilldownScope = role === 'global' ? 'global' : 'popup';

        // CRITICAL: mount inside `<dialog>` when inside SillyTavern's native Popup so we stay in top-layer!
        // Also mount inside our own floating/sub-modal overlay: a body-mounted popover sits at z-index 10020,
        // which is *below* a stacked stitch window (10020 + stackIdx) and gets painted behind the card —
        // that was the "选书下拉打不开" bug when entering the stitch workbench from the dedup page.
        const ownOverlay = selectEl.closest('.wbo-modal-overlay');
        const mountRoot = bookJump?.root || panelRoot || ownOverlay || selectEl.closest('dialog') || document.body;
        const overlay = document.createElement('div');
        overlay.className = 'wbo-mp-backdrop';
        openOverlay = overlay;
        let rowQueue = null;
        overlay._wboCancelRows = () => rowQueue?.cancel();

        const popover = document.createElement('div');
        const theme = isPluginInternal ? getPanelTheme() : null;
        popover.className = 'wbo-modal wbo-mp-popover ' + (theme ? 'wbo-theme-' + theme.mode : detectMobilePickerThemeClass());
        if (theme?.uiStyle === 'liquid') {
            popover.classList.add('wbo-ui-liquid');
            popover.dataset.wboLiquidPalette = theme.liquidPalette;
        }
        if (multiple && role !== 'global') popover.dataset.wboBindingInstance = selectEl.id || 'character-extra';
        popover.setAttribute('data-wbo-palette', isPluginInternal ? 'plugin' : getOutsideDropdownPalette());
        popover.setAttribute('data-wbo-mobile-dd-width', _latestSettings?.mobileDropdownWidthMode || 'full');

        const getSelectedValSet = () =>
            new Set(Array.from(selectEl.selectedOptions || []).map((o) => o.value).filter((v) => v !== ''));

        popover.innerHTML = `
            <div class="wbo-mp-top">
                ${pickerSearchHtml('wbo-pop-search', '搜索世界书 / 角色名（空格多词）...', '搜索世界书或角色名')}
                ${panelRoot || bookJump ? '' : `<button type="button" class="wbo-mp-clear-selection" id="wbo-pop-clear"${getSelectedValSet().size > 0 ? '' : ' hidden'}>清空已选</button>`}
            </div>
            <div class="wbo-mp-pills-row"${drilldownMode ? ' hidden' : ''}>
                <div class="wbo-pills-rail">
                    <div class="wbo-pills" id="wbo-pop-pills"></div>
                    <button type="button" class="wbo-pill-expand-btn" id="wbo-pop-expand" title="展开全部分组" hidden>
                        <i class="fa-solid fa-chevron-down"></i>
                    </button>
                </div>
            </div>
            <div class="wbo-dd-group-backbar" id="wbo-pop-dd-backbar" hidden></div>
            <div class="wbo-mp-list" id="wbo-pop-list"></div>
        `;

        overlay.appendChild(popover);
        mountRoot.appendChild(overlay);
        trigger.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        overlay.addEventListener('wbo:popover-close', () => closePopover());
        overlay.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            event.stopPropagation();
            closePopover();
        });

        let lockedOpenAbove = null;

        const viewportBounds = () => {
            const vv = globalThis.visualViewport;
            const layoutW = globalThis.innerWidth || document.documentElement.clientWidth || 0;
            const layoutH = globalThis.innerHeight || document.documentElement.clientHeight || 0;
            const left = Math.max(0, vv?.offsetLeft || 0);
            const top = Math.max(0, vv?.offsetTop || 0);
            return {
                left, top,
                right: Math.min(layoutW, left + (Number.isFinite(vv?.width) ? vv.width : layoutW)),
                bottom: Math.min(layoutH, top + (Number.isFinite(vv?.height) ? vv.height : layoutH)),
            };
        };
        /** Transform/filter/contain ancestors become the fixed-position containing block. */
        const fixedContainingBlock = () => {
            for (let node = overlay.parentElement; node; node = node.parentElement) {
                const style = getComputedStyle(node);
                const willChange = String(style.willChange || 'auto').split(',').map(value => value.trim());
                const containsFixed = Boolean(style.transform && style.transform !== 'none') || Boolean(style.perspective && style.perspective !== 'none')
                    || Boolean(style.filter && style.filter !== 'none')
                    || Boolean((style.backdropFilter && style.backdropFilter !== 'none')
                        || (style.webkitBackdropFilter && style.webkitBackdropFilter !== 'none'))
                    || /(?:paint|strict|content)/.test(style.contain || '')
                    || willChange.some(value => ['transform', 'perspective', 'filter'].includes(value));
                if (containsFixed) {
                    const rect = node.getBoundingClientRect();
                    const left = rect.left + node.clientLeft;
                    const top = rect.top + node.clientTop;
                    return { left, top, right: left + node.clientWidth, bottom: top + node.clientHeight };
                }
                if (node === document.documentElement) break;
            }
            return { left: 0, top: 0, right: globalThis.innerWidth || 0, bottom: globalThis.innerHeight || 0 };
        };
        /** Clamp the actual rendered rectangle to the visual viewport, in the active fixed CB. */
        const clampPopoverIntoViewport = () => {
            const r = popover.getBoundingClientRect();
            const viewport = viewportBounds();
            const fixedBox = fixedContainingBlock();
            if (viewport.right <= viewport.left || viewport.bottom <= viewport.top) return;
            const margin = 8;
            let dx = 0;
            if (r.left < viewport.left + margin) dx = viewport.left + margin - r.left;
            else if (r.right > viewport.right - margin) dx = viewport.right - margin - r.right;
            if (dx) {
                const left = Number.parseFloat(popover.style.left) || 0;
                popover.style.left = String(Math.round(left + dx)) + 'px';
            }
            let dy = 0;
            if (r.top < viewport.top + margin) dy = viewport.top + margin - r.top;
            else if (r.bottom > viewport.bottom - margin) dy = viewport.bottom - margin - r.bottom;
            if (dy) {
                if (popover.style.bottom && popover.style.bottom !== 'auto') {
                    const bottom = Number.parseFloat(popover.style.bottom) || 0;
                    popover.style.bottom = String(Math.round(bottom - dy)) + 'px';
                } else {
                    const top = Number.parseFloat(popover.style.top) || 0;
                    popover.style.top = String(Math.round(top + dy)) + 'px';
                }
            }
        };
        const positionPopover = ({ preserveDirection = false } = {}) => {
            const rect = trigger.getBoundingClientRect();
            const viewport = viewportBounds();
            const fixedBox = fixedContainingBlock();
            const effectiveTop = Math.min(viewport.bottom, Math.max(6, viewport.top));
            const effectiveBottom = viewport.bottom;
            const margin = 10;
            const visibleWidth = Math.max(1, viewport.right - viewport.left);
            const availableWidth = Math.max(1, visibleWidth - margin * 2);
            const popWidth = Math.min(Math.max(rect.width, 280), availableWidth);
            const left = Math.max(viewport.left + margin, Math.min(rect.left, viewport.right - popWidth - margin));

            const spaceBelow = Math.max(0, effectiveBottom - rect.bottom - 10);
            const spaceAbove = Math.max(0, rect.top - effectiveTop - 10);
            const keepDir = preserveDirection || popover.contains(document.activeElement);
            let openAbove;
            if (lockedOpenAbove === null || !keepDir) {
                openAbove = spaceBelow < 210 && spaceAbove > spaceBelow;
                lockedOpenAbove = openAbove;
            } else {
                openAbove = lockedOpenAbove;
                if (openAbove && spaceAbove < 120 && spaceBelow > spaceAbove + 40) {
                    openAbove = false;
                    lockedOpenAbove = false;
                } else if (!openAbove && spaceBelow < 120 && spaceAbove > spaceBelow + 40) {
                    openAbove = true;
                    lockedOpenAbove = true;
                }
            }

            popover.style.width = String(Math.round(popWidth)) + 'px';
            popover.style.left = String(Math.round(left - fixedBox.left)) + 'px';

            const availTotal = Math.max(1, Math.floor(effectiveBottom - effectiveTop));
            const minClampH = Math.min(120, availTotal);
            let maxH = 390;
            if (openAbove) {
                const desiredEdgeFromTop = Math.max(
                    effectiveTop + minClampH,
                    Math.min(rect.top - 4, effectiveBottom - 6),
                );
                const availAbove = Math.max(1, Math.floor(desiredEdgeFromTop - effectiveTop));
                maxH = Math.min(390, availAbove);
                popover.style.top = 'auto';
                popover.style.bottom = String(Math.round(fixedBox.bottom - desiredEdgeFromTop)) + 'px';
                popover.style.maxHeight = String(maxH) + 'px';
            } else {
                const maxTopAllowed = Math.max(effectiveTop, effectiveBottom - minClampH - 6);
                const topPx = Math.max(effectiveTop, Math.min(rect.bottom + 4, maxTopAllowed));
                const availBelow = Math.max(1, Math.floor(effectiveBottom - topPx - 6));
                maxH = Math.min(390, availBelow);
                popover.style.bottom = 'auto';
                popover.style.top = String(Math.round(topPx - fixedBox.top)) + 'px';
                popover.style.maxHeight = String(maxH) + 'px';
            }
            popover.style.setProperty('--wbo-dropdown-bg-lock-h', `${maxH}px`);
            clampPopoverIntoViewport();
        };
        positionPopover();

        bindDrawerSafeBubbleGuard(overlay);
        bindDrawerSafeBubbleGuard(popover);
        const onGlobalDismiss = (ev) => {
            const t = ev?.target instanceof Element ? ev.target : null;
            if (t && (popover.contains(t) || trigger.contains(t))) return;
            if (isPointInsideElementRect(ev, trigger)) {
                trigger.dataset.wboDismissedTapAt = String(Date.now());
            }
            closePopover();
        };
        const onViewportChange = (ev) => { const isOrientation = ev?.type === 'orientationchange';
            positionPopover({ preserveDirection: !isOrientation });
        };
        document.addEventListener('pointerdown', onGlobalDismiss, true);
        globalThis.addEventListener('resize', onViewportChange);
        globalThis.addEventListener('orientationchange', onViewportChange);
        globalThis.visualViewport?.addEventListener('resize', onViewportChange, { passive: true });
        globalThis.visualViewport?.addEventListener('scroll', onViewportChange, { passive: true });
        removeGlobalDismiss = () => {
            document.removeEventListener('pointerdown', onGlobalDismiss, true);
            globalThis.removeEventListener('resize', onViewportChange);
            globalThis.removeEventListener('orientationchange', onViewportChange);
            globalThis.visualViewport?.removeEventListener('resize', onViewportChange);
            globalThis.visualViewport?.removeEventListener('scroll', onViewportChange);
        };
        _openCustomPickerClosers.add(popoverCloserEntry);
        overlay.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (ev.target === overlay) closePopover();
        });

        const pillsEl = popover.querySelector('#wbo-pop-pills');
        const expandBtn = popover.querySelector('#wbo-pop-expand');
        const syncExpand = bindDropdownPillsExpansion(pillsEl, expandBtn, { sticky: true });
        disposePopoverPills = syncExpand;
        const clearBtn = popover.querySelector('#wbo-pop-clear');
        const searchInput = popover.querySelector('#wbo-pop-search');
        const ddBackbarEl = popover.querySelector('#wbo-pop-dd-backbar');
        const listEl = popover.querySelector('#wbo-pop-list');
        if (selectEl === getPrimaryGlobalSelectEl()) listEl.dataset.wboInstanceRole = 'primaryGlobal';
        const allowedDiagnosticRoles = new Set(['move-copy-target', 'character-primary', 'character-extra', 'persona-bind', 'chat-bind', 'entry-group']);
        const entryDiagnosticRole = allowedDiagnosticRoles.has(diagnosticRole) ? diagnosticRole : null;
        const diagnosticAlpha = (color) => {
            if (!color || color === 'transparent') return 0;
            const rgba = String(color).match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/i);
            return rgba ? Math.max(0, Math.min(1, Number(rgba[1]))) : 1;
        };
        const diagnosticOffset = (value) => Number.isFinite(value)
            ? Math.round(Math.max(-9999, Math.min(9999, value)) * 10) / 10 : null;
        const recordEntryPickerDiagnostics = ({ root, probe } = {}) => {
            if (!entryDiagnosticRole || !isDiagnosticSnapshotEnabled()) return;
            const materialReference = popover._wboDropdownMaterialReference || {};
            const shellStyle = getComputedStyle(root || popover);
            const listStyle = getComputedStyle(listEl);
            const probeStyle = probe instanceof Element ? getComputedStyle(probe) : null;
            const head = listEl.querySelector('.wbo-mp-sec-head');
            const headStyle = head ? getComputedStyle(head) : null;
            const shellColor = shellStyle.backgroundColor;
            const listColor = listStyle.backgroundColor;
            const images = [shellStyle.backgroundImage, listStyle.backgroundImage, probeStyle?.backgroundImage];
            const triggerRect = trigger.getBoundingClientRect();
            const popoverRect = popover.getBoundingClientRect();
            const direction = popoverRect.bottom <= triggerRect.top ? 'above' : 'below';
            const gapPx = direction === 'above'
                ? triggerRect.top - popoverRect.bottom : popoverRect.top - triggerRect.bottom;
            updateDropdownInstance('entryPicker', {
                entry: entryDiagnosticRole,
                currentState: 'open',
                material: {
                    type: materialReference.kind || 'plugin-surface',
                    shellColor,
                    shellAlpha: diagnosticAlpha(shellColor),
                    listColor,
                    listAlpha: diagnosticAlpha(listColor),
                    texture: images.some((image) => image && image !== 'none'),
                    shellBackdrop: shellStyle.backdropFilter || 'none',
                    listBackdrop: listStyle.backdropFilter || 'none',
                    headingColor: headStyle?.backgroundColor || null,
                },
                typography: { host: getComputedStyle(selectEl.parentElement || document.body).fontFamily,
                    trigger: getComputedStyle(trigger).fontFamily, search: getComputedStyle(searchInput).fontFamily,
                    heading: headStyle?.fontFamily || null },
                stickyHeadOcclusion: listEl._wboStickyHeadOcclusion || null,
                anchor: {
                    direction,
                    offsetX: diagnosticOffset(popoverRect.left - triggerRect.left),
                    offsetY: diagnosticOffset(popoverRect.top - triggerRect.bottom),
                    gapPx: diagnosticOffset(Math.abs(gapPx)),
                },
            });
        };
        captureEntryPickerOnClose = entryDiagnosticRole ? recordEntryPickerDiagnostics : null;
        let fittedEpoch = listEl._wboTypographyEpoch;
        const syncPopCharacterRows = (added) => {
            if (multiple && role !== 'global') {
                fitBookLabels(listEl, added);
                return;
            }
            syncMobileEditorCharacterRows(listEl, added);
        };
        const refitPopTypography = () => {
            if (openOverlay !== overlay || !listEl.isConnected) return;
            fittedEpoch = listEl._wboTypographyEpoch;
            syncPopCharacterRows();
            listEl._wboScheduleScrollAffordance?.();
        };
        const characterFits = (!multiple || role === 'global')
            ? installCharacterFitQueue(listEl, refitPopTypography, signal)
            : null;
        const syncCharacterFitPause = () => {
            characterFits?.setPaused?.(Boolean(rowQueue?.pending));
        };
        // WHY: Internal lists share the panel surface. Sampling a native dialog would replace its palette.
        if (isPluginInternal) {
            applyPanelFontToElement(popover, selectEl);
            popover.style.setProperty('--wbo-picker-font', 'var(--wbo-panel-font)');
            refitPopTypography();
            recordEntryPickerDiagnostics();
        } else {
            disposePopoverSurface = ensureDropdownSurface(popover, listEl, (sample) => {
                const font = syncWorldbookPickerFont(popover, selectEl);
                if (font && trigger.style.fontFamily !== font) trigger.style.setProperty('font-family', font, 'important');
                if (fittedEpoch !== listEl._wboTypographyEpoch) refitPopTypography();
                recordEntryPickerDiagnostics(sample);
            }, {
                inkContrastFloor: 4.5,
                fontSource: selectEl,
                reference: getOutsideDropdownPalette() === 'host' ? () => createHostWorldbookSurfaceReference(mountRoot === document.body ? null : mountRoot, { targetKind: 'mobile-popover' }) : null,
            });
            popover._wboRefreshSurface = disposePopoverSurface.refresh;
            const initialFont = syncWorldbookPickerFont(popover, selectEl);
            if (initialFont && trigger.style.fontFamily !== initialFont) trigger.style.setProperty('font-family', initialFont, 'important');
        }

        // 全局 pop 的胶囊横向记忆与编辑器各用一份（v2.35.229）：滚动 150ms 去抖落盘，
        // 打开时在 rAF 里按当前宽度夹取恢复；关闭前 flush 未到点的滚动。
        let globalPillScrollTimer = null;
        function writeGlobalPillScrollMemory() {
            if (!pillsEl || !pillsEl.isConnected || !pillsEl.clientWidth) return;
            _dropdownMemory.globalPillBarScrollLeft = Math.max(0, pillsEl.scrollLeft);
        }
        function restoreGlobalPillBarScroll(value = _dropdownMemory.globalPillBarScrollLeft, retry = true) {
            if (!pillsEl || !pillsEl.isConnected) return;
            if (!pillsEl.clientWidth) {
                if (retry && typeof globalThis.requestAnimationFrame === 'function') {
                    globalThis.requestAnimationFrame(() => restoreGlobalPillBarScroll(value, false));
                }
                return;
            }
            const max = Math.max(0, pillsEl.scrollWidth - pillsEl.clientWidth);
            const next = Math.max(0, Math.min(Number(value) || 0, max));
            if (pillsEl.scrollLeft !== next) pillsEl.scrollLeft = next;
        }
        function restoreGlobalPillBarNextFrame(value = _dropdownMemory.globalPillBarScrollLeft) {
            if (typeof globalThis.requestAnimationFrame === 'function') {
                globalThis.requestAnimationFrame(() => restoreGlobalPillBarScroll(value));
            } else {
                setTimeout(() => restoreGlobalPillBarScroll(value), 0);
            }
        }
        pillsEl?.addEventListener('scroll', () => {
            if (globalPillScrollTimer) clearTimeout(globalPillScrollTimer);
            globalPillScrollTimer = setTimeout(() => {
                globalPillScrollTimer = null;
                writeGlobalPillScrollMemory();
            }, 150);
        }, { passive: true });
        flushPopoverPillScroll = () => {
            if (globalPillScrollTimer) {
                clearTimeout(globalPillScrollTimer);
                globalPillScrollTimer = null;
            }
            writeGlobalPillScrollMemory();
        };

        const getPinnedBooks = () => {
            const list = [];
            const seen = new Set();
            for (const b of bareBooks) {
                if ((_latestClassification?.byName?.get(b.realName)?.isPinned ?? b.isPinned) && !seen.has(b.realName)) {
                    seen.add(b.realName);
                    list.push(b);
                }
            }
            for (const sec of sections) {
                for (const b of sec.books) {
                    if ((_latestClassification?.byName?.get(b.realName)?.isPinned ?? b.isPinned) && !seen.has(b.realName)) {
                        seen.add(b.realName);
                        list.push(b);
                    }
                }
            }
            return list;
        };

        const syncPillsMarkup = pillsEl ? createPillRenderer(pillsEl, (items) => (
            '<span class="wbo-pills-gutter" aria-hidden="true"></span>' + items.map((p) => `
                <button type="button" class="wbo-pill" data-pop-pill="${escHtml(p.id)}" aria-pressed="false">
                    <span>${escHtml(p.label)}</span>
                </button>
            `).join('')
        )) : null;

        const renderPills = () => {
            if (!pillsEl || !syncPillsMarkup) return false;
            const pinnedCount = getPinnedBooks().length;
            const items = [
                { id: SPECIAL_GROUPS.ALL, label: '全部', color: '' },
                ...(pinnedCount > 0 || activePillId === SPECIAL_GROUPS.PINNED
                    ? [{ id: SPECIAL_GROUPS.PINNED, label: '已收藏', color: '' }]
                    : []),
                ...sections.map((s) => ({ id: s.id, label: s.name, color: s.color })),
            ];
            const rebuilt = syncPillsMarkup(items, activePillId);
            if (rebuilt) syncExpand();
            return rebuilt;
        };

        const renderPopRowHtml = (b, selectedSet, { inlineSubtitle = false } = {}) => {
            const isSel = selectedSet.has(b.value);
            const meta = _latestClassification?.byName?.get(b.realName);
            const owner = String(meta?.charOwners?.[0]?.charName || meta?.charOwners?.[0]?.name || '').trim();
            const baseTitle = String(b.primaryTitle || b.realName);
            const rowTitle = baseTitle === b.realName && owner ? owner : baseTitle;
            const rowSub = b.subtitle || (rowTitle !== b.realName ? b.realName : '');
            const isPinned = Boolean(_latestClassification?.byName?.get(b.realName)?.isPinned ?? b.isPinned);
    const pinHtml = `<button type="button" class="wbo-mp-pin-btn${isPinned ? ' is-pinned' : ''}" data-pop-pin="${escHtml(b.realName)}" title="${isPinned ? '取消收藏' : '收藏世界书'}" aria-pressed="${isPinned ? 'true' : 'false'}"><svg width="14" height="14" viewBox="0 0 24 24" fill="${isPinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z"/></svg></button>`;
            const isCharRow = Boolean(owner && rowSub);
            if (multiple) {
                return `
                    <div class="wbo-mp-row is-multi-row${isSel ? ' is-selected' : ''}${isCharRow ? ' wbo-mp-character-row' : ''}" data-pop-row-val="${escHtml(b.value)}">
                        <span class="wbo-mp-row-text">
                            <span class="wbo-mp-row-title" ${rowSub ? '' : `data-wbo-book-label="${escHtml(rowTitle)}"`} title="${escHtml(rowTitle)}">${escHtml(rowTitle)}</span>
                            ${rowSub ? `<span class="wbo-mp-row-sub" data-wbo-book-label="${escHtml(rowSub)}" title="${escHtml(rowSub)}">${escHtml(rowSub)}</span>` : ''}
                        </span>
                        <div class="wbo-mp-row-actions">
                            ${pinHtml}
                            <button type="button" class="wbo-mp-toggle-pill${isSel ? ' is-on' : ''}" data-pop-toggle-val="${escHtml(b.value)}">
                                ${isSel ? '<i class="fa-solid fa-check"></i><span>已选</span>' : '<span>添加</span>'}
                            </button>
                        </div>
                    </div>
                `;
            }
            // Keep character-name + original-book-name formatting and layout identical to the native editor picker.
            const title = rowTitle;
            const subtitle = rowSub;
            const label = subtitle ? `${title} · ${subtitle}` : title;
            const option = optByRealName.get(b.realName);
            const status = bookJump
                ? bookJumpStatusLabel(b, option, selectEl.value, activeGlobalNames, bookJump.status)
                : '';
            return `
                <div class="wbo-mp-row${isSel ? ' is-selected' : ''}${isCharRow ? ' wbo-mp-character-row' : ''}">
                    <button type="button" class="wbo-mp-row-main" title="${escHtml(label)}" data-pop-val="${escHtml(b.value)}">
                        <span class="wbo-mp-row-text">
                            <span class="wbo-mp-row-title">${escHtml(title)}</span>
                            ${subtitle ? `<span class="wbo-mp-row-sub${inlineSubtitle ? ' is-inline' : ''}"${owner ? ` data-wbo-book-label="${escHtml(subtitle)}" title="${escHtml(subtitle)}"` : ''}>${escHtml(subtitle)}</span>` : ''}
                        </span>
                    </button>
                    <div class="wbo-mp-row-actions">
                        ${status ? `<span class="wbo-s2-badge" title="${escHtml(status)}">${escHtml(status)}</span>` : ''}
                        ${pinHtml}
                    </div>
                </div>
            `;
        };

        const getPopDrilldownGroupBooks = (gid, selectedSet) => {
            if (gid === DRILLDOWN_ENABLED_GROUP_ID) {
                const seen = new Set();
                const out = [];
                for (const b of [...bareBooks, ...sections.flatMap((s) => s.books)]) {
                    if (selectedSet.has(b.value) && !seen.has(b.realName)) {
                        seen.add(b.realName);
                        out.push(b);
                    }
                }
                return out;
            }
            if (gid === SPECIAL_GROUPS.PINNED) return getPinnedBooks();
            const sec = sections.find((s) => s.id === gid);
            return sec ? sec.books : [];
        };
        const buildPopDrilldownGroups = (selectedSet) => {
            const out = [];
            if (multiple && selectedSet.size > 0) {
                out.push({ id: DRILLDOWN_ENABLED_GROUP_ID, name: '已启用', count: selectedSet.size, isEnabledRow: true });
            }
            const pinned = getPinnedBooks();
            if (pinned.length > 0) {
                out.push({ id: SPECIAL_GROUPS.PINNED, name: '已收藏', count: pinned.length });
            }
            for (const sec of sections) {
                if (!sec.books?.length) continue;
                const enabledCount = multiple ? sec.books.filter((b) => selectedSet.has(b.value)).length : 0;
                out.push({ id: sec.id, name: sec.name, count: sec.books.length, enabledCount });
            }
            return out;
        };
        const drilldownCtrl = drilldownMode
            ? createDrilldownController({ scope: drilldownScope, groups: buildPopDrilldownGroups(getSelectedValSet()) })
            : null;

        const renderList = (onComplete) => {
            if (!listEl || openOverlay !== overlay) return;
            characterFits?.cancel();
            rowQueue?.cancel();
            const finishRows = () => {
                syncCharacterFitPause();
                const done = onComplete;
                onComplete = null;
                done?.();
            };
            rowQueue = createPickerRows(listEl, 24, (_target, added) => syncPopCharacterRows(added), finishRows, { batchSize: isNativeMobileSelectMode() ? 20 : 24 });
            const selectedSet = getSelectedValSet();
            if (clearBtn instanceof HTMLElement) clearBtn.hidden = selectedSet.size === 0;
            const q = searchQuery.trim().toLowerCase();
            const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
            const hideDdBackbar = () => {
                if (!ddBackbarEl) return;
                ddBackbarEl.hidden = true;
                ddBackbarEl.textContent = '';
            };
            if (drilldownMode && drilldownCtrl) {
                if (!q) drilldownCtrl.resetSearchScope();
                const dirGroups = buildPopDrilldownGroups(selectedSet);
                const ddState = drilldownCtrl.syncGroups(dirGroups);
                applyDrilldownHostClasses(popover, ddState.view, Boolean(q));
                const handleDrilldownBack = () => {
                    if (searchQuery) {
                        searchQuery = '';
                        if (searchInput instanceof HTMLInputElement) searchInput.value = '';
                    }
                    drilldownCtrl.backToDirectory();
                    renderList();
                };
                if (!q && ddState.view === 'directory') {
                    hideDdBackbar();
                    listEl.replaceChildren();
                    const dirEl = renderDrilldownDirectory(dirGroups, {
                        onSelectGroup: (gid) => {
                            drilldownCtrl.enterGroup(gid);
                            renderList();
                        },
                    });
                    listEl.appendChild(dirEl);
                    applyPickerListCap(listEl, { isolated: false });
                    syncCharacterFitPause();
                    return;
                }
                if (ddState.view === 'group' && ddState.groupId && (!q || !ddState.searchAll)) {
                    const grp = drilldownCtrl.getGroup(ddState.groupId);
                    const groupBooks = getPopDrilldownGroupBooks(ddState.groupId, selectedSet);
                    const filtered = q
                        ? groupBooks.filter((b) => matchesPickerSearch(b.searchableText || b.realName, searchQuery))
                        : groupBooks;
                    listEl.replaceChildren();
                    renderDrilldownBackbar({
                        bar: ddBackbarEl,
                        title: grp?.name || ddState.groupId,
                        count: filtered.length,
                        showSearchAll: Boolean(q),
                        searchAllActive: false,
                        onBack: handleDrilldownBack,
                        onSearchAll: () => {
                            drilldownCtrl.setSearchAll(true);
                            renderList();
                        },
                    });
                    if (ddBackbarEl) ddBackbarEl.hidden = false;
                    if (filtered.length === 0) {
                        const empty = document.createElement('div');
                        empty.className = 'wbo-empty-hint';
                        empty.textContent = '无匹配世界书';
                        listEl.appendChild(empty);
                    } else {
                        const secWrap = document.createElement('div');
                        secWrap.className = 'wbo-mp-sec wbo-mp-bare-sec';
                        secWrap.innerHTML = `<div class="wbo-mp-sec-body">${rowQueue.html(filtered, (b) => renderPopRowHtml(b, selectedSet, { inlineSubtitle: Boolean(bookJump) }))}</div>`;
                        listEl.appendChild(secWrap);
                        rowQueue.mount();
                    }
                    applyPickerListCap(listEl, { isolated: true, search: Boolean(q) });
                    syncPopCharacterRows();
                    syncCharacterFitPause();
                    return;
                }
            }
            hideDdBackbar();
            if (bookJump) pillsEl.closest('.wbo-mp-pills-row').hidden = Boolean(q);
            if (!q && activePillId === SPECIAL_GROUPS.PINNED) {
                const allPinned = getPinnedBooks();
                const filtered = bookJump
                    ? excludeActiveGlobalFavorites(allPinned, activeGlobalNames)
                    : { books: allPinned, hiddenByGlobals: 0 };
                const pinned = filtered.books;
                const collapsed = Boolean(localCollapsed[SPECIAL_GROUPS.PINNED]);
                listEl.innerHTML = renderPinnedFavoriteSection({
                    allPinnedBooks: allPinned,
                    books: pinned,
                    hiddenByGlobals: filtered.hiddenByGlobals,
                    collapsed,
                    renderBooks: books => rowQueue.html(books, book => renderPopRowHtml(book, selectedSet)),
                });
                rowQueue.mount();
                syncCharacterFitPause();
                listEl.dataset.wboActivePill = activePillId;
                // WHY: This isolated branch returns before the shared cap; short favorites must not inherit the taller All-view height.
                applyPickerListCap(listEl, { isolated: true, collapsed });
                return;
            }
            const isIsolated = !q && activePillId !== SPECIAL_GROUPS.ALL;

            const matchingBare = !isIsolated
                ? (q
                    ? bareBooks.filter((b) => matchesPickerSearch(b.searchableText || b.realName, searchQuery))
                    : bareBooks)
                : [];
            const bareHtml = matchingBare.length > 0
                ? `<div class="wbo-mp-sec wbo-mp-bare-sec"><div class="wbo-mp-sec-body">${rowQueue.html(matchingBare, b => renderPopRowHtml(b, selectedSet, { inlineSubtitle: Boolean(bookJump) }))}</div></div>`
                : '';

            // 与主选择器同一口径：全部视图只展开前 N 组，其余只留一行分组栏。
            const popExpandLimit = allGroupsExpandLimit(_latestSettings, { mobile: isNativeMobileSelectMode(), tablet: isTabletViewport() });
            let popSectionIndex = 0;
            const popLimitStats = { sections: 0, expanded: 0, collapsed: 0 };
            const secHtml = sections.map((sec) => {
                if (isIsolated && sec.id !== activePillId) return '';
                const books = q
                    ? sec.books.filter((b) => matchesPickerSearch(b.searchableText || b.realName, searchQuery))
                    : sec.books;
                if (books.length === 0) return '';
                if (bookJump && q) return rowQueue.html(books, b => renderPopRowHtml(b, selectedSet));
                const beyondPopLimit = !isIsolated && popExpandLimit > 0 && popSectionIndex >= popExpandLimit;
                popSectionIndex += 1;
                popLimitStats.sections += 1;
                const collapsed = !q && (localCollapsed[sec.id] === undefined ? beyondPopLimit : Boolean(localCollapsed[sec.id]));
                if (collapsed) popLimitStats.collapsed += 1; else popLimitStats.expanded += 1;
                const rowsHtml = collapsed
                    ? ''
                    : rowQueue.html(books, b => renderPopRowHtml(b, selectedSet));

                return `
                    <div class="wbo-mp-sec${collapsed ? ' is-collapsed' : ''}${sec.id === SPECIAL_GROUPS.CHARACTER ? ' wbo-mp-char-sec' : ''}">
                        <button type="button" class="wbo-mp-sec-head${q ? ' is-static' : ''}" data-pop-toggle="${escHtml(sec.id)}" aria-expanded="${!collapsed}">
                            ${q ? '<span class="wbo-mp-dot-ind">•</span>' : `<i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} wbo-chevron"></i>`}
                            <span class="wbo-group-name">${escHtml(sec.name)}</span>
                            <span class="wbo-group-count">${books.length}</span>
                        </button>
                        ${collapsed ? '' : `<div class="wbo-mp-sec-body">${rowsHtml}</div>`}
                    </div>
                `;
            }).filter(Boolean).join('');

            const html = `${bareHtml}${secHtml}`;
            listEl.innerHTML = html || '<div class="wbo-empty-hint">无匹配世界书</div>';
            rowQueue.mount();
            if (!rowQueue.pending) onComplete = null;
            if (isDiagnosticSnapshotEnabled()) {
                noteDropdownLimitStats({
                    raw: _latestSettings?.allGroupsExpandLimit,
                    mobile: isNativeMobileSelectMode(),
                    resolved: popExpandLimit,
                    stats: popLimitStats,
                    listEl,
                });
            }
        disposePopoverAffordance = installListScrollAffordance(listEl) || disposePopoverAffordance;
        // 用户 2026-11-30：选了 3 组就该"只看得到约 3 组"，其余靠滚。
        // 折叠组只有一行（约 40-56px），8 行照样塞满一屏，所以这里按"分组数"直接限高。
        applyPickerListCap(listEl, { isolated: isIsolated });
        syncPopCharacterRows();
        syncCharacterFitPause();
        if (multiple && role !== 'global') {
            if (isDiagnosticSnapshotEnabled()) {
                const rows = [...listEl.querySelectorAll('.is-multi-row')].filter((row) => row.getClientRects().length);
                const box = listEl.getBoundingClientRect();
                const heights = rows.map((row) => row.getBoundingClientRect().height);
                updateDropdownInstance('characterBinding', {
                    instance: popover.dataset.wboBindingInstance, candidates: selectEl.options.length,
                    rowsRendered: listEl.querySelectorAll('.is-multi-row').length,
                    rowsVisible: rows.length, rowsFullyVisible: rows.filter((row) => {
                        const rect = row.getBoundingClientRect();
                        return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
                    }).length, px: box.height, pxEffective: listEl.clientHeight, rowHeights: heights,
                    rowHeightSpread: heights.length ? Math.max(...heights) - Math.min(...heights) : null,
                    errors: [],
                });
            }
        }
        };

        const fireSelectChange = record => {
            // A NATIVE bubbling change event is the only form every listener sees. jQuery's
            // `.trigger('change')` runs jQuery handlers only and never dispatches a DOM event, so a
            // host that tracks state with `select.addEventListener('change', …)` misses it
            // completely — SillyTavern's 移动/复制条目 dialog does exactly that: it remembers the
            // target in a closure (`selectedWorldIndex`) and then `return`s when it is still -1, so
            // the popup closes and nothing is moved. jQuery-bound handlers receive native events
            // too, so dispatching natively covers both cases without double-firing.
            for (const target of [selectEl, liveDialogSelectFor(selectEl)]) {
                if (!(target instanceof HTMLSelectElement)) continue;
                if (record) record.changes++;
                try { target.dispatchEvent(new Event('change', { bubbles: true })); } catch { /* ignore */ }
            }
            syncTriggerText();
        };

        clearBtn?.addEventListener('click', () => {
            if (multiple) {
                for (const opt of Array.from(selectEl.options)) {
                    opt.selected = false;
                }
                fireSelectChange();
                renderList();
            } else {
                selectEl.value = '';
                fireSelectChange();
                closePopover();
            }
        });

        const switchPopPill = (btn) => {
            const gid = btn.getAttribute('data-pop-pill') || SPECIAL_GROUPS.ALL;
            activePillId = (gid === activePillId && gid !== SPECIAL_GROUPS.ALL) ? SPECIAL_GROUPS.ALL : gid;
            if (activePillId !== SPECIAL_GROUPS.ALL) {
                localCollapsed[activePillId] = false;
            }
            const keepPillLeft = pillsEl ? pillsEl.scrollLeft : _dropdownMemory.globalPillBarScrollLeft;
            _dropdownMemory.globalPillBarScrollLeft = Math.max(0, keepPillLeft);
            if (renderPills()) {
                restoreGlobalPillBarScroll(keepPillLeft);
                restoreGlobalPillBarNextFrame(keepPillLeft);
            }
            renderList();
            if (listEl) listEl.scrollTop = 0;
        };

        const togglePopSection = (toggleBtn) => {
            if (searchQuery.trim()) return;
            const gid = toggleBtn.getAttribute('data-pop-toggle');
            if (!gid) return;
            characterFits?.cancel();
            const secEl = toggleBtn.closest('.wbo-mp-sec');
            // Sync with native v2.35.235: use actual rendered collapsed state so groups collapsed
            // by popExpandLimit (localCollapsed[gid] === undefined) expand on the very first click.
            const wasCollapsed = secEl instanceof HTMLElement
                ? secEl.classList.contains('is-collapsed')
                : Boolean(localCollapsed[gid]);
            const willCollapse = !wasCollapsed;
            localCollapsed[gid] = willCollapse;
            const targetSec = gid !== SPECIAL_GROUPS.PINNED ? sections.find((s) => s.id === gid) : null;
            if (secEl instanceof HTMLElement && targetSec) {
                const prevTop = listEl.scrollTop;
                const isIsolatedNow = activePillId !== SPECIAL_GROUPS.ALL;
                secEl.classList.toggle('is-collapsed', willCollapse);
                toggleBtn.setAttribute('aria-expanded', String(!willCollapse));
                const chev = toggleBtn.querySelector('.wbo-chevron');
                if (chev) {
                    chev.classList.toggle('fa-chevron-right', willCollapse);
                    chev.classList.toggle('fa-chevron-down', !willCollapse);
                }
                // Detached markers are skipped by the shared queue.
                syncCharacterFitPause();
                secEl.querySelector('.wbo-mp-sec-body')?.remove();
                if (!willCollapse && targetSec.books.length > 0) {
                    const selectedSet = getSelectedValSet();
                    const bodyEl = document.createElement('div');
                    bodyEl.className = 'wbo-mp-sec-body';
                    if (targetSec.books.length <= 24) {
                        bodyEl.innerHTML = targetSec.books.map((b) => renderPopRowHtml(b, selectedSet)).join('');
                        secEl.appendChild(bodyEl);
                        if (multiple && role !== 'global') fitBookLabels(bodyEl);
                        else syncMobileEditorCharacterRows(listEl);
                    } else {
                        rowQueue.appendSection(bodyEl, targetSec.books, b => renderPopRowHtml(b, selectedSet));
                        secEl.appendChild(bodyEl);
                        if (!(multiple && role !== 'global')) syncMobileEditorCharacterRows(listEl);
                        syncCharacterFitPause();
                    }
                }
                applyPickerListCap(listEl, { isolated: isIsolatedNow, collapsed: isIsolatedNow && willCollapse });
                if (willCollapse) scrollContentToItem(listEl, toggleBtn);
                else listEl.scrollTop = prevTop;
                return;
            }
            const prevTop = listEl.scrollTop;
            renderList();
            if (willCollapse) {
                const nextBtn = listEl.querySelector(`[data-pop-toggle="${CSS.escape(gid)}"]`);
                if (nextBtn) scrollContentToItem(listEl, nextBtn);
            } else {
                listEl.scrollTop = prevTop;
            }
        };

        const dragged = createListScrollGuard(listEl, signal);
        bindControlTaps(document, pillsEl, listEl, activateControl, signal, { targets: groupedPickerTargets, dragged });

        function activateControl(button, action, record) {
            if (action === 'pill') return switchPopPill(button);
            if (action === 'toggle') return togglePopSection(button);
            if (action === 'pin') {
                const pinWorld = button.getAttribute('data-pop-pin') || '';
                if (pinWorld) {
                    const nextPinned = toggleWorldPinFromNative(pinWorld);
                    for (const b of bareBooks) {
                        if (b.realName === pinWorld) b.isPinned = nextPinned;
                    }
                    for (const sec of sections) {
                        for (const b of sec.books) {
                            if (b.realName === pinWorld) b.isPinned = nextPinned;
                        }
                    }
                    const prevTop = listEl.scrollTop;
                    renderPills();
                    restoreGlobalPillBarNextFrame();
                    renderList();
                    listEl.scrollTop = prevTop;
                }
                return;
            }
            if (multiple && action === 'toggle-val') {
                const pillBtn = button;
                const val = pillBtn.getAttribute('data-pop-toggle-val') ?? '';
                let opt = optByRealName.get(val) || null;
                if (!opt || opt.value !== val) {
                    const opts = selectEl.options;
                    opt = null;
                    for (let i = 0; i < opts.length; i++) {
                        if (opts[i].value === val) { opt = opts[i]; break; }
                    }
                }
                if (!opt) return;
                const nextSel = !opt.selected;
                opt.selected = nextSel;
                fireSelectChange();
                const rowEl = pillBtn.closest('.wbo-mp-row');
                rowEl?.classList.toggle('is-selected', nextSel);
                pillBtn.classList.toggle('is-on', nextSel);
                pillBtn.innerHTML = nextSel
                    ? '<i class="fa-solid fa-check"></i><span>已选</span>'
                    : '<span>添加</span>';
                if (clearBtn instanceof HTMLElement) {
                    clearBtn.hidden = getSelectedValSet().size === 0;
                }
                return;
            }
            if (!multiple && action === 'val') {
                const rowBtn = button;
                const val = rowBtn.getAttribute('data-pop-val') ?? '';
                if (panelRoot) {
                    const row = rowBtn.closest('.wbo-mp-row');
                    lastSelection = {
                        value: val,
                        pillId: activePillId,
                        offset: row.getBoundingClientRect().top - listEl.getBoundingClientRect().top,
                        scrollTop: listEl.scrollTop,
                        searching: Boolean(searchQuery.trim()),
                    };
                }
                if (directory) {
                    if (!directory().includes(val)) { overlay._wboRefreshBooks(); return; }
                    // Retain the current option until the pane confirms or rejects the change.
                    if (![...selectEl.options].some(opt => opt.value === val)) selectEl.appendChild(makeOption(val));
                }
                const liveSelect = liveDialogSelectFor(selectEl);
                if (liveSelect) liveSelect.value = val;
                selectEl.value = val;
                if (record) Object.assign(record, { connected: selectEl.isConnected, valueMatches: selectEl.value === val });
                fireSelectChange(record);
                // Diagnostics only: a host dialog reads this value on confirm. If our write did not
                // stick (value not in the option list) the host aborts silently — record that fact,
                // together with whether the element we just wrote to is still in the document.
                _diag.lastPickerWrite = {
                    at: diagNow(),
                    applied: String((liveSelect || selectEl).value ?? '') === String(val) ? 'ok' : 'mismatch',
                    connected: selectEl.isConnected !== false,
                    live: Boolean(liveSelect),
                    native: typeof Event === 'function',
                    target: elTagClass(selectEl, 20),
                };
                closePopover();
            }
        }

        if (searchInput instanceof HTMLInputElement) {
            let searchTimer = null;
            bindPickerSearch(searchInput, (query, immediate) => {
                clearTimeout(searchTimer);
                _pendingSearchTimers.delete(searchTimer);
                characterFits?.cancel();
                rowQueue?.cancel();
                searchQuery = query;
                if (immediate) {
                    renderList();
                    return;
                }
                searchTimer = setTimeout(() => {
                    _pendingSearchTimers.delete(searchTimer);
                    if (!listEl?.isConnected) return;
                    renderList();
                }, 80);
                _pendingSearchTimers.add(searchTimer);
            });
        }

        renderPills();
        restoreGlobalPillBarNextFrame();
        const restoreSelection = () => {
            if (!selection || !listEl || openOverlay !== overlay) return;
            const selector = `[data-pop-val="${CSS.escape(selection.value)}"]`;
            let row = listEl.querySelector(selector)?.closest('.wbo-mp-row');
            if (!row && activePillId !== SPECIAL_GROUPS.ALL) {
                activePillId = SPECIAL_GROUPS.ALL;
                renderPills();
                restoreGlobalPillBarNextFrame();
                renderList(restoreSelection);
                if (rowQueue.pending) return;
                row = listEl.querySelector(selector)?.closest('.wbo-mp-row');
            }
            if (row) {
                if (!selection.searching && activePillId === selection.pillId) {
                    listEl.scrollTop = selection.scrollTop;
                } else {
                    restoreContentAnchor(listEl, row, selection.offset);
                }
                requestAnimationFrame(() => requestAnimationFrame(() => {
                    if (openOverlay === overlay) restoreContentAnchor(listEl, row, selection.offset);
                }));
            }
        };
        overlay._wboRefreshBooks = () => {
            ({ bareBooks, sections, optByRealName } = buildPopupGroupedSections(selectEl, groupOptions));
            if (activePillId !== SPECIAL_GROUPS.PINNED && !sections.some(sec => sec.id === activePillId)) activePillId = SPECIAL_GROUPS.ALL;
            renderPills();
            renderList();
        };
        if (selection) {
            renderList(restoreSelection);
            if (!rowQueue?.pending) restoreSelection();
        } else {
            renderList();
        }
    };

    trigger.addEventListener('click', (ev) => {
        if (consumeRecentDismissedTap(trigger)) {
            ev.preventDefault();
            ev.stopPropagation();
            return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        openPopover();
    });

    try {
        selectEl.insertAdjacentElement('afterend', trigger);
        mirrorNativeSelectAppearance(selectEl, trigger);
        syncTriggerText();
        if (!trigger.parentNode) throw new Error('Picker was not mounted');
        selectEl.dataset.wboGroupedControl = '1';
        selectEl.classList.add('wbo-mobile-select-hidden');
        selectEl.addEventListener('change', syncTriggerText);
        groupedSelectControls.set(selectEl, { syncTriggerText, closePopover, trigger,
            restoreOptions: directory ? restoreOptions : null, refreshBooks: () => openOverlay?._wboRefreshBooks?.() });
        if (directory) {
            const selected = selectEl.value;
            const keep = Array.from(selectEl.options).filter(option => !option.value || option.selected);
            replaceOptions(keep);
            selectEl.value = selected;
            let proto = Object.getPrototypeOf(selectEl);
            let protoValue = null;
            while (proto && !protoValue) {
                protoValue = Object.getOwnPropertyDescriptor(proto, 'value');
                proto = Object.getPrototypeOf(proto);
            }
            if (protoValue?.get && protoValue?.set) {
                Object.defineProperty(selectEl, 'value', {
                    configurable: true,
                    get() {
                        return protoValue.get.call(this);
                    },
                    set(next) {
                        const str = String(next ?? '');
                        if (str && !Array.from(this.options).some(opt => opt.value === str) && directory().includes(str)) {
                            this.appendChild(makeOption(str));
                        }
                        protoValue.set.call(this, str);
                    },
                });
            }
        }
    } catch (error) {
        if (Object.prototype.hasOwnProperty.call(selectEl, 'value')) {
            delete selectEl.value;
        }
        clearMirroredAppearance(selectEl, trigger);
        trigger.remove();
        selectEl.removeEventListener('change', syncTriggerText);
        groupedSelectControls.delete(selectEl);
        selectEl.classList.remove('wbo-mobile-select-hidden');
        delete selectEl.dataset.wboGroupedControl;
        throw error;
    }
}
