/** Book commands, embedded worldbooks and the row action menu. */
import { positionBookMoreMenu } from './book-more-position.js';
import {
    _callbacks,
    applyThemeClass,
    bindDrawerSafeBubbleGuard,
    closeGroupVisibilityPopover,
    closeSubModal,
    createSubModal,
    esc,
    isDesktopAutoFocusAllowed,
    openConfirmDialog,
} from './panel-window.js';
import {
    getActiveGlobalWorldSet,
    getCharactersInMemory,
    getWorldNames,
    importEmbeddedWorldbookForCharacter,
    showToast,
    unbindExtraWorldbookFromChar,
    unbindPrimaryWorldbookFromChar,
} from './host.js';
import {
    charaFileName,
    formatCharacterImportTime,
    parseCharacterImportTimestamp,
    resolveUniqueWorldbookName,
} from './core.js';
import { closePanelsThenOpenNative, setGlobalWorldActive } from './native-filter.js';
import { openCharacterBindingModal } from './panel-binding.js';
import { exportWorldbooksSequentially } from './batch-worldbook-io.js';
import { triggerBlobDownload } from './download-url.js';
import { openWorldbookStitchModal } from './workbench-entry.js';

// The search, scan and shortcut panels call the same manager instance without importing its entry.
export let openManagerModal;
export let syncEmbeddedPanelIndicators;
export let renderManagerGroupsListOnly;
export let closeManagerModal;
export let confirmAndDeleteWorldbooks;
export let setPreviewCache;
export let _activePreviewControllers;
export let getManagerSearchQuery;

export function bindManagerActions(actions) {
    ({
        openManagerModal,
        syncEmbeddedPanelIndicators,
        renderManagerGroupsListOnly,
        closeManagerModal,
        confirmAndDeleteWorldbooks,
        setPreviewCache,
        _activePreviewControllers,
        getManagerSearchQuery,
    } = actions);
}

export function createBookActions({
    closeManagerModal,
    confirmAndDeleteWorldbooks,
    confirmDiscardDirtyPreviewEditors,
    hasAnyDirtyPreviewEditor,
    isEntryGroupingAvailable,
    openAliasNoteModal,
    openEntryGroupsForBook,
    openMoveGroupModal,
    syncEmbeddedPanelIndicators,
}) {
    function toggleManagerBookGlobal(bookName) {
        setGlobalWorldActive(bookName, !getActiveGlobalWorldSet().has(bookName));
        syncEmbeddedPanelIndicators();
    }

    function cardHasEmbeddedEntries(avatar) {
        if (!avatar) return false;
        const ch = getCharactersInMemory().find((item) => item?.avatar === avatar);
        if (!ch) return false;
        if (ch.shallow) {
            const cached = _callbacks?.getState?.()?.settings?.cachedCharBindings?.[avatar];
            return Boolean(cached?.embedded && Number(cached.embeddedEntryCount || 0) > 0);
        }
        const entries = ch.data?.character_book?.entries;
        const count = Array.isArray(entries)
            ? entries.length
            : (entries && typeof entries === 'object' ? Object.keys(entries).length : 0);
        return count > 0;
    }

    function getSplitEmbeddedOwners(bookMeta) {
        const owners = (bookMeta?.charOwners || []).filter((o) => o && !o.orphan);
        const isShared = owners.length > 1;
        return owners.filter((o) => o.source === 'embedded' || (isShared && cardHasEmbeddedEntries(o.avatar)));
    }

    async function saveEmbeddedAsNewForOwner(owner) {
        if (!owner?.avatar || !_callbacks) return;
        const { settings } = _callbacks.getState();
        const res = await importEmbeddedWorldbookForCharacter(owner.avatar, {
            renameOnConflict: true,
            settings,
        });
        if (res.status !== 'imported' || !res.name) {
            showToast('error', res.error || '另存新世界书失败');
            return;
        }
        await _callbacks.onRescan?.();
        showToast('success', `已另存为「${res.name}」并绑定到当前角色`);
    }

    function openSplitEmbeddedCharacterPicker(bookMeta, owners) {
        const suggested = resolveUniqueWorldbookName(bookMeta.realName, getWorldNames());
        const charByAvatar = new Map(
            getCharactersInMemory().map((ch) => [String(ch?.avatar ?? '').trim(), ch]),
        );
        const sortedOwners = [...owners].sort((a, b) => {
            const ta = parseCharacterImportTimestamp(charByAvatar.get(a.avatar)) ?? Number.MAX_SAFE_INTEGER;
            const tb = parseCharacterImportTimestamp(charByAvatar.get(b.avatar)) ?? Number.MAX_SAFE_INTEGER;
            return ta - tb || String(a.avatar).localeCompare(String(b.avatar));
        });
        const { modal, overlay } = createSubModal(
            '另存为新世界书并绑定此卡',
            `
            <p class="wbo-subtle-tip">选择要独立保存卡内世界书并重新绑定的角色卡（将自动顺延生成如「${esc(suggested)}」，不覆盖原有「${esc(bookMeta.realName)}」）：</p>
            <div class="wbo-ai-book-list">
                ${sortedOwners.map((o) => {
                        const ch = charByAvatar.get(o.avatar);
                        const timeText = formatCharacterImportTime(ch);
                        const fileStem = charaFileName(o.avatar);
                        const parts = [
                            o.source === 'embedded' ? '卡内同名' : '共用此书',
                            timeText,
                            fileStem && fileStem !== o.charName ? `文件：${fileStem}` : '',
                        ].filter(Boolean);
                        return `
                        <button type="button" class="wbo-btn wbo-cov-split-pick" data-split-avatar="${esc(o.avatar)}">
                            <span>${esc(o.charName)}</span>
                            <small>${esc(parts.join(' · '))}</small>
                        </button>
                    `;
                    }).join('')}
            </div>
        `,
            { small: true, autoHeight: true, stack: true },
        );
        modal.querySelectorAll('[data-split-avatar]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const avatar = btn.getAttribute('data-split-avatar') || '';
                const owner = owners.find((o) => o.avatar === avatar);
                if (!owner) return;
                closeSubModal({ overlay });
                await saveEmbeddedAsNewForOwner(owner);
            });
        });
    }

    function getUnbindableCharacterOwners(bookMeta) {
        const byAvatar = new Map();
        for (const owner of Array.isArray(bookMeta?.charOwners) ? bookMeta.charOwners : []) {
            if (!owner || owner.orphan) continue;
            if (owner.source !== 'primary' && owner.source !== 'extra') continue;
            const avatar = String(owner.avatar || '').trim();
            if (!avatar) continue;
            const existing = byAvatar.get(avatar);
            if (existing) {
                if (existing.source !== 'primary' && owner.source === 'primary') existing.source = 'primary';
                continue;
            }
            byAvatar.set(avatar, {
                avatar,
                charName: String(owner.charName || charaFileName(avatar) || avatar).trim(),
                source: owner.source,
            });
        }
        return [...byAvatar.values()].sort((a, b) => a.charName.localeCompare(b.charName) || a.avatar.localeCompare(b.avatar));
    }

    function pickCharactersToUnbind(bookName, owners) {
        return new Promise((resolve) => {
            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            const { modal, overlay } = createSubModal(
                '选择要解除绑定的角色',
                `
                <p class="wbo-subtle-tip">「${esc(bookName)}」绑定了 ${owners.length} 个角色，请勾选要解除绑定的角色（仅解除绑定，世界书文件不会被删除）：</p>
                <div class="wbo-ai-book-list">
                    ${owners.map((owner) => `
                        <label class="wbo-ai-pick-row">
                            <input type="checkbox" class="wbo-group-pick-check" data-unbind-avatar="${esc(owner.avatar)}" value="${esc(owner.avatar)}">
                            <span class="wbo-ai-pick-name">${esc(owner.charName)}<small>${owner.source === 'primary' ? '主世界书' : '附加世界书'}</small></span>
                        </label>
                    `).join('')}
                </div>
                <div class="wbo-modal-footer wbo-footer-pair">
                    <button type="button" class="wbo-btn" data-unbind-picker-cancel>取消</button>
                    <button type="button" class="wbo-btn wbo-btn-primary" data-unbind-picker-confirm disabled>解除所选绑定</button>
                </div>
            `,
                { small: true, autoHeight: true, stack: true, onCleanup: () => finish(null) },
            );
            const confirmBtn = modal.querySelector('[data-unbind-picker-confirm]');
            const syncPicker = () => {
                const checked = [...modal.querySelectorAll('input[data-unbind-avatar]:checked')];
                if (confirmBtn instanceof HTMLButtonElement) {
                    confirmBtn.disabled = checked.length === 0;
                    confirmBtn.textContent = checked.length > 0 ? `解除所选绑定 (${checked.length})` : '解除所选绑定';
                }
            };
            modal.addEventListener('change', syncPicker);
            modal.querySelector('[data-unbind-picker-cancel]')?.addEventListener('click', () => {
                finish(null);
                closeSubModal({ overlay });
            });
            confirmBtn?.addEventListener('click', () => {
                const pickedAvatars = new Set([...modal.querySelectorAll('input[data-unbind-avatar]:checked')]
                    .map((cb) => cb.value));
                const picked = owners.filter((owner) => pickedAvatars.has(owner.avatar));
                if (picked.length === 0) return;
                finish(picked);
                closeSubModal({ overlay });
            });
        });
    }

    async function unbindBookFromCharacters(bookMeta) {
        if (!_callbacks) return;
        const state = _callbacks.getState();
        const freshMeta = state.classification?.byName?.get(bookMeta.realName) || bookMeta;
        const owners = getUnbindableCharacterOwners(freshMeta);
        if (owners.length === 0) {
            showToast('info', '这本书当前没有可解除的角色绑定');
            return;
        }
        let picked = owners;
        if (owners.length > 1) {
            picked = await pickCharactersToUnbind(bookMeta.realName, owners);
            if (!Array.isArray(picked) || picked.length === 0) return;
        }
        const single = picked.length === 1 ? picked[0] : null;
        const sourceLabel = (owner) => (owner.source === 'primary' ? '主世界书' : '附加世界书');
        const confirmed = await openConfirmDialog(single ? {
            title: '解除角色绑定',
            message: `确认解除角色「${single.charName}」对世界书「${bookMeta.realName}」的${sourceLabel(single)}绑定？\n（仅解除绑定，世界书文件不会被删除）`,
            confirmText: '解除绑定',
            danger: true,
        } : {
            title: '解除角色绑定',
            message: `确认解除以下 ${picked.length} 个角色对世界书「${bookMeta.realName}」的绑定？\n${picked.map((owner) => `· ${owner.charName}（${sourceLabel(owner)}）`).join('\n')}\n（仅解除绑定，世界书文件不会被删除）`,
            confirmText: '解除绑定',
            danger: true,
        });
        if (!confirmed) return;
        const settings = _callbacks.getState().settings;
        let unbound = 0;
        const failures = [];
        for (const owner of picked) {
            const res = owner.source === 'primary'
                ? await unbindPrimaryWorldbookFromChar(owner.avatar, settings, { expectedPrimary: bookMeta.realName })
                : await unbindExtraWorldbookFromChar(owner.avatar, bookMeta.realName, {
                    exactCharLoreName: charaFileName(owner.avatar),
                });
            if (res?.ok) unbound += 1;
            else failures.push(`${owner.charName}：${res?.error || '未知错误'}`);
        }
        if (unbound > 0) await _callbacks.onMutation({ save: true });
        if (failures.length > 0) {
            showToast(unbound > 0 ? 'warning' : 'error', `已解除 ${unbound} 个角色绑定，${failures.length} 个失败：${failures[0]}`);
        } else if (unbound > 0) {
            showToast('success', `已解除 ${unbound} 个角色对「${bookMeta.realName}」的世界书绑定`);
        }
    }

    async function runBookMoreAction(action, book) {
        switch (action) {
            case 'edit-book':
                if (hasAnyDirtyPreviewEditor() && !(await confirmDiscardDirtyPreviewEditors('打开原生编辑器'))) {
                    return;
                }
                closePanelsThenOpenNative(book.realName, { closeManagerModalFn: closeManagerModal });
                break;
            case 'entry-groups':
                if (isEntryGroupingAvailable()) openEntryGroupsForBook(book.realName);
                break;
            case 'rename-alias': openAliasNoteModal(book); break;
            case 'move-group': openMoveGroupModal(book); break;
            case 'bind-book-to-character': openCharacterBindingModal(book.realName); break;
            case 'unbind-book-from-character': await unbindBookFromCharacters(book); break;
            case 'split-embedded-book': {
                const owners = getSplitEmbeddedOwners(book);
                if (owners.length === 1) await saveEmbeddedAsNewForOwner(owners[0]);
                else if (owners.length > 1) openSplitEmbeddedCharacterPicker(book, owners);
                break;
            }
            case 'toggle-global':
                if (!book.isInCharGroup) toggleManagerBookGlobal(book.realName);
                break;
            case 'load-into-stitch':
                await openWorldbookStitchModal({ leftKind: 'worldbook', leftBook: book.realName, stack: true }, { loadIntoActive: true });
                break;
            case 'compare-in-stitch':
                openWorldbookStitchModal({
                    leftKind: 'worldbook',
                    leftBook: book.realName,
                    autoPickRightForCompare: true,
                    stack: true,
                });
                break;
            case 'export-single-book': {
                try {
                    const result = await exportWorldbooksSequentially([book.realName], { yieldBetween: false });
                    if (result?.error || !result?.blob || !result?.filename) {
                        const reason = result?.error || result?.failed?.[0]?.error || '导出失败';
                        showToast('error', `导出世界书失败：${reason}`);
                        break;
                    }
                    triggerBlobDownload(result.blob, result.filename);
                    showToast('success', `已导出「${result.filename}」`);
                } catch (error) {
                    showToast('error', `导出世界书失败：${String(error?.message || error)}`);
                }
                break;
            }
            case 'delete-single-book': await confirmAndDeleteWorldbooks([book.realName]); break;
        }
    }

    function openBookMorePopover(anchorBtn, bookMeta) {
        const wasOpen = anchorBtn.getAttribute('aria-expanded') === 'true';
        closeGroupVisibilityPopover();
        if (wasOpen || !bookMeta?.realName) return;

        const backdrop = document.createElement('div');
        backdrop.id = 'wbo-vis-popover-backdrop';
        backdrop.className = 'wbo-vis-backdrop';

        const pop = document.createElement('div');
        pop.className = 'wbo-modal wbo-vis-popover wbo-book-more-popover';
        applyThemeClass(pop);
        const actions = anchorBtn.parentElement;
        const deleteInMenu = !actions?.querySelector('.wbo-book-delete-btn')?.offsetWidth;
        // WHY: themes and container queries can hide either inline control independently of screen width.
        const globalInMenu = !bookMeta.isInCharGroup && !Array.from(actions?.querySelectorAll(
            '.wbo-global-pill, [data-book-shortcut="toggle-global"]',
        ) || []).some((button) => button.offsetWidth > 0 && getComputedStyle(button).visibility !== 'hidden');
        const globalActive = globalInMenu && getActiveGlobalWorldSet().has(bookMeta.realName);
        const splitEmbeddedOwners = getSplitEmbeddedOwners(bookMeta);
        const hiddenMoreSet = new Set(
            Array.isArray(_callbacks?.getState?.()?.settings?.hiddenBookMoreActions)
                ? _callbacks.getState().settings.hiddenBookMoreActions
                : [],
        );
        const primaryItems = [
            { id: 'edit-book', html: `<button type="button" class="wbo-book-more-item" data-more-act="edit-book"><i class="fa-solid fa-arrow-up-right-from-square"></i><span>在编辑器中打开</span></button>` },
            ...(globalInMenu ? [{ id: 'toggle-global', html: `<button type="button" class="wbo-book-more-item" data-more-act="toggle-global"><i class="fa-solid fa-globe" aria-hidden="true"></i><span>${globalActive ? '取消全局激活' : '设为全局激活'}</span></button>` }] : []),
            { id: 'bind-book-to-character', html: `<button type="button" class="wbo-book-more-item" data-more-act="bind-book-to-character"><i class="fa-solid fa-user-tag" aria-hidden="true"></i><span>绑定到角色</span></button>` },
            ...(getUnbindableCharacterOwners(bookMeta).length > 0 ? [{ id: 'unbind-book-from-character', html: `<button type="button" class="wbo-book-more-item" data-more-act="unbind-book-from-character"><i class="fa-solid fa-user-slash" aria-hidden="true"></i><span>解除角色绑定</span></button>` }] : []),
            ...(splitEmbeddedOwners.length > 0 ? [{ id: 'split-embedded-book', html: `<button type="button" class="wbo-book-more-item" data-more-act="split-embedded-book"><i class="fa-solid fa-copy" aria-hidden="true"></i><span>另存为新世界书并绑定此卡</span></button>` }] : []),
            { id: 'move-group', html: `<button type="button" class="wbo-book-more-item" data-more-act="move-group"><i class="fa-solid fa-folder-open"></i><span>移动分组</span></button>` },
            ...(isEntryGroupingAvailable() ? [{ id: 'entry-groups', html: `<button type="button" class="wbo-book-more-item" data-more-act="entry-groups"><i class="fa-solid fa-layer-group" aria-hidden="true"></i><span>条目分组</span></button>` }] : []),
            { id: 'rename-alias', html: `<button type="button" class="wbo-book-more-item" data-more-act="rename-alias"><i class="fa-solid fa-pen-to-square"></i><span>重命名</span></button>` },
            { id: 'load-into-stitch', html: `<button type="button" class="wbo-book-more-item" data-more-act="load-into-stitch"><i class="fa-solid fa-code-merge" aria-hidden="true"></i><span>载入缝合</span></button>` },
            { id: 'compare-in-stitch', html: `<button type="button" class="wbo-book-more-item" data-more-act="compare-in-stitch"><i class="fa-solid fa-code-compare" aria-hidden="true"></i><span>对比差异</span></button>` },
            { id: 'export-single-book', html: `<button type="button" class="wbo-book-more-item" data-more-act="export-single-book"><i class="fa-solid fa-file-export" aria-hidden="true"></i><span>导出</span></button>` },
        ];
        const visiblePrimary = primaryItems.filter((item) => !hiddenMoreSet.has(item.id));
        const showDelete = deleteInMenu && !hiddenMoreSet.has('delete-single-book');
        const finalPrimary = visiblePrimary.length === 0 && !showDelete && primaryItems.length > 0
            ? [primaryItems[0]]
            : visiblePrimary;
        const deleteHtml = showDelete
            ? `${finalPrimary.length > 0 ? '<div class="wbo-book-more-divider"></div>' : ''}<button type="button" class="wbo-book-more-item is-danger" data-more-act="delete-single-book"><i class="fa-regular fa-trash-can"></i><span>删除世界书</span></button>`
            : '';
        pop.innerHTML = `${finalPrimary.map((item) => item.html).join('\n')}\n${deleteHtml}`;

        backdrop.appendChild(pop);
        document.body.appendChild(backdrop);
        anchorBtn.setAttribute('aria-expanded', 'true');
        bindDrawerSafeBubbleGuard(backdrop);
        bindDrawerSafeBubbleGuard(pop);

        const stopPositioning = positionBookMoreMenu(anchorBtn, pop, backdrop);

        const onKeyDown = (ev) => {
            if (!backdrop.isConnected) {
                document.removeEventListener('keydown', onKeyDown, true);
                return;
            }
            if (ev.key === 'Escape') {
                ev.stopPropagation();
                cleanup(true);
            }
        };
        const cleanup = (restoreFocus = false) => {
            closeGroupVisibilityPopover();
            if (restoreFocus && anchorBtn.isConnected && isDesktopAutoFocusAllowed()) {
                anchorBtn.focus({ preventScroll: true });
            }
        };
        let outsidePointer = null;
        const isOutsidePopoverTarget = (target) => {
            if (!(target instanceof Node)) return false;
            return !pop.contains(target) && !anchorBtn.contains(target);
        };
        const shouldPreserveOutsideFocus = (target) => {
            const element = target instanceof Element ? target : target?.parentElement;
            return Boolean(element?.closest(
                'button, input, select, textarea, a[href], summary, [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"]), [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="menuitem"]',
            ));
        };
        const onOutsidePointerDown = (ev) => {
            if (ev.isPrimary === false || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
            outsidePointer = isOutsidePopoverTarget(ev.target)
                ? { pointerId: ev.pointerId, x: ev.clientX, y: ev.clientY }
                : null;
        };
        const onOutsidePointerUp = (ev) => {
            if (ev.isPrimary === false || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
            const start = outsidePointer;
            if (!start || start.pointerId !== ev.pointerId) return;
            outsidePointer = null;
            if (!isOutsidePopoverTarget(ev.target)) return;
            if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 10) return;
            const restoreFocus = !shouldPreserveOutsideFocus(ev.target);
            globalThis.setTimeout(() => {
                if (backdrop.isConnected) cleanup(restoreFocus);
            }, 0);
        };
        const onOutsidePointerCancel = (ev) => {
            if (outsidePointer && outsidePointer.pointerId === ev.pointerId) outsidePointer = null;
        };
        backdrop.addEventListener('wbo:popover-close', () => {
            anchorBtn.setAttribute('aria-expanded', 'false');
            stopPositioning();
            document.removeEventListener('keydown', onKeyDown, true);
            document.removeEventListener('pointerdown', onOutsidePointerDown, true);
            document.removeEventListener('pointerup', onOutsidePointerUp, true);
            document.removeEventListener('pointercancel', onOutsidePointerCancel, true);
            outsidePointer = null;
        }, { once: true });
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('pointerdown', onOutsidePointerDown, true);
        document.addEventListener('pointerup', onOutsidePointerUp, true);
        document.addEventListener('pointercancel', onOutsidePointerCancel, true);

        backdrop.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (ev.target === backdrop) cleanup(true);
        });

        // WHY: one delegated listener on the popover — if a host/theme rebuilds the item markup (or swaps
        // icons for <svg>), per-button listeners would be lost and every entry would look dead on phones.
        pop.addEventListener('click', async (ev) => {
            const btn = ev.target instanceof Element ? ev.target.closest('[data-more-act]') : null;
            if (!btn || !pop.contains(btn)) return;
            ev.stopPropagation();
            const act = btn.getAttribute('data-more-act');
            cleanup();
            await runBookMoreAction(act, bookMeta);
        });
        if (isDesktopAutoFocusAllowed()) {
            pop.querySelector('[data-more-act]')?.focus({ preventScroll: true });
        }
    }

    return { openBookMorePopover, runBookMoreAction, toggleManagerBookGlobal };
}
