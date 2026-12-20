import { extractWorldbookEntriesForStitchFromPayload, showToast } from './host.js';
import { deepClone } from './core.js';
import { closeSubModal, createSubModal, esc } from './panel-window.js';
import { isPhoneLike } from './core/env.js';
import {
    buildReplacementWorldbookUidMap, composeReplacementCharacterCard, createReplacementDraft, getReplacementUidTargetSet,
    pairReplacementEntries, readReplacementCard, readReplacementCardFile,
} from './character-replace-card.js';
import { commitReplacementCard, commitReplacementImage, commitReplacementOldBook, currentReplacementAvatar, inspectReplacementWorldbookOwnership, readReplacementWorldbook } from './character-replace-host.js';
import { createReplacementMigrationManager } from './character-replace-migrations.js';

import { mountReplacementStitchOverview } from './character-replace-stitch.js';
import { mountReplacementSections } from './character-replace-sections.js';
import {
    bindReplacementChild, keepReplaceDialogOpenOnFileCancel, matchReplacementButtonStyle, watchCharacterReplaceDialogs,
} from './character-replace-dialog.js';

function replacementPickerMarkup(text, mode = 'reselect') {
    const inputAttrs = mode === 'image'
        ? 'accept="image/*" data-wbo-replace-image'
        : `accept=".png,.json,image/png,application/json" ${mode === 'import' ? 'data-wbo-replace-import' : 'data-wbo-replace-file'}`;
    const labelAttr = mode === 'import' ? 'data-wbo-replace-compare' : mode === 'reselect' ? 'data-wbo-replace-choose' : '';
    const styleClass = mode === 'import' ? ' is-primary' : mode === 'reselect' ? ' is-reselect' : ' is-secondary';
    return `<label class="wbo-replace-file${styleClass}" ${labelAttr}>
        <span class="wbo-replace-file-face">${text}</span>
        <input aria-label="${text}" type="file" ${inputAttrs}>
    </label>`;
}

async function preparePreview(avatar, file) {
    const incoming = await readReplacementCard(file);
    const source = await readReplacementWorldbook(avatar, incoming);
    const { parseGreetingCommentTags } = await import('./entry-groups/core.js');
    const { mountEntryCompareDiffView } = await import('./panel-stitch-diff.js');
    return { incoming, source, mountEntryCompareDiffView, parseGreetingCommentTags };
}

function openReplacementComparison(nativeDialog, avatar, signal, preview) {
    let view;
    let busy = false;
    let confirming = false;
    let finished = false;
    let closed = false;
    let activeSection = 'worldbook';
    let sectionsView = null;
    const lifecycle = new AbortController();
    const { overlay, modal } = createSubModal('角色替换前对比', `
        <div class="wbo-replace-segment-tabs" data-wbo-replace-segments role="tablist" aria-label="新旧角色卡差异">
            <button type="button" class="wbo-replace-segment-tab" data-replace-section-tab="worldbook" role="tab" aria-selected="true">世界书</button>
            <button type="button" class="wbo-replace-segment-tab" data-replace-section-tab="greetings" role="tab" aria-selected="false">开场白</button>
            <button type="button" class="wbo-replace-segment-tab" data-replace-section-tab="settings" role="tab" aria-selected="false">设定与扩展</button>
        </div>
        <p class="wbo-replace-db-skip-note" data-wbo-replace-db-skip hidden></p>
        <p class="wbo-replace-status" data-wbo-replace-status role="status"></p>
        <div class="wbo-stitch-root wbo-replace-overview" data-wbo-replace-overview></div>
        <div class="wbo-replace-section-root" data-wbo-replace-card-sections hidden></div>
        <div class="wbo-diffview-root" data-wbo-replace-diff hidden></div>
        <div class="wbo-modal-footer wbo-footer-pair">
            <label class="wbo-replace-keep-avatar"><input type="checkbox" class="wbo-stitch-checkbox" data-wbo-replace-keep-avatar>保留旧角色头像</label>
            <button type="button" class="wbo-btn" data-wbo-replace-merge disabled>保存到旧世界书</button>
            <button type="button" class="wbo-btn" data-wbo-replace-confirm disabled>用新卡替换角色</button>
        </div>
    `, {
        stack: true, wide: true, pinnedLayout: true, windowClass: 'wbo-diffview-modal wbo-replace-comparison', mountRoot: nativeDialog,
        onCleanup: () => { closed = true; view?.destroy(); sectionsView?.destroy?.(); lifecycle.abort(); },
        closeProtection: {
            isProtected: () => busy || (!finished && Boolean(left?.changes || right?.changes
                || sectionsView?.hasChanges?.() || keepAvatar?.checked || view?.isCloseProtected())),
            requestClose: () => diffRoot?.hidden === false && view ? view.close() : close(),
        },
    });
    modal.querySelector('.wbo-modal-title').insertAdjacentHTML('afterend', replacementPickerMarkup('⇄ 重选角色卡'));
    const reselectControl = modal.querySelector('[data-wbo-replace-choose]');
    const input = modal.querySelector('[data-wbo-replace-file]');
    const status = modal.querySelector('[data-wbo-replace-status]');
    const dbSkipNote = modal.querySelector('[data-wbo-replace-db-skip]');
    const diffRoot = modal.querySelector('[data-wbo-replace-diff]');
    const segmentTabs = modal.querySelector('[data-wbo-replace-segments]');
    const cardSectionsRoot = modal.querySelector('[data-wbo-replace-card-sections]');
    const keepAvatar = modal.querySelector('[data-wbo-replace-keep-avatar]');
    const saveOld = modal.querySelector('[data-wbo-replace-merge]');
    const replace = modal.querySelector('[data-wbo-replace-confirm]');
    const outerFooter = modal.querySelector('.wbo-modal-footer');
    let source, incoming, left, right, mountEntryCompareDiffView, parseGreetingCommentTags;
    let migrations = createReplacementMigrationManager();

    const openInPluginConfirm = (message, { confirmText = '确定', danger = false, choices = null } = {}) => new Promise((resolve) => {
        let settled = false;
        const finish = (accepted, overlayToClose = null, selectedChoice = null) => {
            if (settled) return;
            settled = true;
            if (overlayToClose?.isConnected) closeSubModal({ overlay: overlayToClose });
            resolve(accepted && choices ? selectedChoice : accepted);
        };
        const choiceMarkup = Array.isArray(choices) && choices.length
            ? `<fieldset class="wbo-replace-confirm-choices"><legend>世界书保存方式</legend>${choices.map((choice) => `<label><input type="radio" name="wbo-replace-book-mode" value="${esc(choice.value)}"${choice.checked ? ' checked' : ''}><span>${esc(choice.label)}</span></label>`).join('')}</fieldset>`
            : '';
        const { overlay: cOverlay, modal: cModal } = createSubModal('请确认', `
                <div class="wbo-step-scroll wbo-replace-scroll-slim">
                    <p class="wbo-replace-message">${esc(message)}</p>
                    ${choiceMarkup}
            </div>
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" data-replace-cf-cancel>取消</button>
                <button type="button" class="wbo-btn ${danger ? 'wbo-btn-danger' : 'wbo-btn-primary'}" data-replace-cf-ok>${esc(confirmText)}</button>
            </div>
        `, {
            stack: true,
            prompt: true,
            small: true,
            autoHeight: true,
            onCleanup: () => finish(false),
        });
        cModal?.querySelector('[data-replace-cf-cancel]')?.addEventListener('click', () => finish(false, cOverlay));
        cModal?.querySelector('[data-replace-cf-ok]')?.addEventListener('click', () => {
            const selectedChoice = cModal.querySelector('[name="wbo-replace-book-mode"]:checked')?.value || null;
            finish(true, cOverlay, selectedChoice);
        });
    });

    const mayDiscardDraft = async () => finished || !(left?.changes || right?.changes
        || sectionsView?.hasChanges?.() || keepAvatar.checked)
        || await openInPluginConfirm('放弃此次迁移草稿？', { confirmText: '放弃' });
    const leaveDraft = async () => {
        if (await mayDiscardDraft()) closeSubModal({ overlay });
    };
    const close = () => {
        if (busy) return;
        void guard(leaveDraft);
    };
    bindReplacementChild(nativeDialog, signal, lifecycle.signal, () => closeSubModal({ overlay }), close);
    keepReplaceDialogOpenOnFileCancel(input, lifecycle.signal);
    const updateActions = () => {
        input.disabled = busy || finished;
        keepAvatar.disabled = busy || finished;
        saveOld.disabled = busy || finished || !left?.changes;
        replace.disabled = busy || finished || !right;
    };
    const guard = fn => view ? view.guardDirty(fn) : fn();
    const overviewRoot = modal.querySelector('[data-wbo-replace-overview]');
    const extract = extractWorldbookEntriesForStitchFromPayload;
    const getPairs = () => pairReplacementEntries(extract(left.draft), extract(right.draft));
    const getUidMapping = () => {
        const oldEntries = extract(left?.draft || { entries: {} });
        const newEntries = extract(right?.draft || { entries: {} });
        const migrationsNow = migrations.values();
        return {
            uidMap: buildReplacementWorldbookUidMap(oldEntries, newEntries, migrationsNow),
            targetUids: getReplacementUidTargetSet(right?.draft),
            targetBook: right?.draft || { entries: {} },
        };
    };

    function renderSectionTabs() {
        const worldbookCount = left && right ? getPairs().filter(pair => pair.status !== 'same').length : 0;
        const counts = { worldbook: worldbookCount, ...(sectionsView?.getCounts?.() || { greetings: 0, settings: 0 }) };
        const labels = { worldbook: '世界书', greetings: '开场白', settings: '设定与扩展' };
        segmentTabs.querySelectorAll('[data-replace-section-tab]').forEach((button) => {
            const key = button.dataset.replaceSectionTab;
            const count = Number(counts[key]) || 0;
            button.textContent = count ? `${labels[key]} · ${count} 项` : `${labels[key]} · 无变化`;
            button.setAttribute('aria-selected', key === activeSection ? 'true' : 'false');
            button.classList.toggle('is-active', key === activeSection);
        });
    }

    function setActiveSection(section) {
        activeSection = ['worldbook', 'greetings', 'settings'].includes(section) ? section : 'worldbook';
        overviewRoot.hidden = activeSection !== 'worldbook';
        cardSectionsRoot.hidden = activeSection === 'worldbook';
        sectionsView?.setView?.(activeSection);
        renderSectionTabs();
    }

    function refreshSections() {
        if (!sectionsView || !source || !incoming) return;
        sectionsView.update({ oldCard: source.oldCard, newCard: incoming.card, parseTags: parseGreetingCommentTags, ...getUidMapping() });
        renderSectionTabs();
    }

    segmentTabs.addEventListener('click', (event) => {
        const button = event.target.closest('[data-replace-section-tab]');
        if (!button || !segmentTabs.contains(button) || busy || diffRoot.hidden === false) return;
        setActiveSection(button.dataset.replaceSectionTab);
    }, { signal: lifecycle.signal });
    const refreshOverview = mountReplacementStitchOverview(overviewRoot, openEntry, {
        getMigrations: () => migrations.values(),
        getEntry: (side, uid) => {
            const draft = (side === 'left' ? left : right)?.draft;
            return draft
                ? extract(draft).find(entry => String(entry.uid) === String(uid)) || null
                : null;
        },
        onMigrate: (side, uid) => migrateEntry(side, uid),
        onMigrateMany: (side, uids) => migrateEntries(side, uids),
        onUndo: (side, uid) => undoMigration(side, uid),
        onUndoMany: (side, uids) => undoMigrations(side, uids),
    });

    function refreshAfterDraftMigration() {
        updateActions();
        if (source) refreshOverview(getPairs(), source);
        refreshSections();
    }

    function migrateEntry(side, uid) {
        if (busy || confirming || finished || closed) return;
        const result = migrations.migrate(side, uid, { left, right });
        if (result.ok) refreshAfterDraftMigration();
        else showToast('warning', result.error || '无法迁入草稿。');
    }

    function migrateEntries(side, uids) {
        if (busy || confirming || finished || closed) return;
        const result = migrations.migrateMany(side, uids, { left, right });
        if (result.migrated) refreshAfterDraftMigration();
    }

    async function undoMigration(side, uid) {
        if (busy || confirming || finished || closed) return;
        if (!(await confirmEditedMigrationIfNeeded(side, uid))) return;
        if (busy || confirming || finished || closed) return;
        const result = migrations.undo(side, uid, { left, right }, () => true);
        if (result.ok) refreshAfterDraftMigration();
        else if (!result.canceled) showToast('warning', result.error || '无法撤销迁入。');
    }

    async function confirmEditedMigrationIfNeeded(side, uid) {
        const record = migrations.get(side, uid);
        if (!record) return true;
        const target = record.targetSide === 'left' ? left : right;
        const raw = target?.raw(record.targetUid);
        if (!raw || JSON.stringify(raw) === JSON.stringify(record.snapshot)) return true;
        const title = raw.comment || '无标题条目';
        return openInPluginConfirm(`目标卡中的「${title}」迁入后又被编辑。撤销会删除这条已编辑的草稿，确定继续吗？`, {
            confirmText: '继续撤销',
            danger: true,
        });
    }

    async function undoMigrations(side, uids) {
        if (busy || confirming || finished || closed) return;
        let undone = 0;
        let canceled = false;
        for (const uid of uids || []) {
            if (busy || confirming || finished || closed) break;
            if (!(await confirmEditedMigrationIfNeeded(side, uid))) {
                canceled = true;
                continue;
            }
            if (busy || confirming || finished || closed) break;
            const result = migrations.undo(side, uid, { left, right }, () => true);
            if (result.ok) undone += 1;
            else if (result.canceled) canceled = true;
        }
        if (undone > 0) refreshAfterDraftMigration();
        if (undone > 0) showToast('info', `已撤销 ${undone} 条迁入`);
        else if (!canceled) showToast('warning', '这些条目已经不在迁入草稿里了。');
    }

    function showOverview({ resetFilter = false } = {}) {
        view?.destroy();
        view = null;
        modal.classList.remove('is-mobile-editor-focus');
        reselectControl.hidden = false;
        segmentTabs.hidden = false;
        if (outerFooter) outerFooter.hidden = false;
        diffRoot.replaceChildren();
        diffRoot.hidden = true;
        setActiveSection(activeSection);
        refreshOverview(getPairs(), source, { resetFilter });
    }

    function openEntry(pairs, initialIndex) {
        if (busy || !pairs[initialIndex]) return;
        overviewRoot.hidden = true;
        cardSectionsRoot.hidden = true;
        segmentTabs.hidden = true;
        diffRoot.hidden = false;
        reselectControl.hidden = true;
        if (outerFooter) outerFooter.hidden = true;
        view = mountEntryCompareDiffView(diffRoot, {
            pairs, initialIndex, preserveExplicitSameEntry: true,
            leftLabel: '旧卡世界书', rightLabel: '新卡世界书',
            defaultFilter: 'all', fixedNavigationSet: true,
            saveLabel: '保存草稿',
            returnToListLabel: '‹ 返回列表',
            mobileFocusMode: true,
            emptySideActionLabels: { leftToRight: '迁入新卡', rightToLeft: '迁入旧卡' },
            overwriteActionLabels: { leftToRight: '用旧版覆盖新版', rightToLeft: '用新版覆盖旧版' },
            leftName: '旧卡草稿', rightName: '新卡草稿',
            onSaveDraftPatch: (side, uid, patch) => {
                const result = (side === 'left' ? left : right).patch(uid, patch);
                updateActions();
                refreshSections();
                return result;
            },
            onCreateDraftEntry: (side, patch, sourceUid) => {
                const draft = side === 'left' ? left : right;
                const from = side === 'left' ? right : left;
                const sourceSide = side === 'left' ? 'right' : 'left';
                if (migrations.get(sourceSide, sourceUid)) return { ok: false, error: '该条目已迁入对侧草稿。' };
                const result = draft.add(patch, from.raw(sourceUid));
                if (result.ok) migrations.track(sourceSide, sourceUid, side, result.uid, { left, right });
                updateActions();
                refreshSections();
                return result;
            },
            onClose: () => {
                view = null;
                showOverview();
            },
        });
    }

    const mountPreview = ({ incoming: card, source: bookSource, mountEntryCompareDiffView: mountDiff }) => {
        if (closed || !nativeDialog.open) return;
        const nextLeft = createReplacementDraft(bookSource.oldBook, bookSource.skippedDatabaseEntries);
        const nextRight = createReplacementDraft(bookSource.newBook);
        incoming = card;
        source = bookSource;
        left = nextLeft;
        right = nextRight;
        migrations = createReplacementMigrationManager();
        mountEntryCompareDiffView = mountDiff;
        parseGreetingCommentTags = preview.parseGreetingCommentTags;
        sectionsView?.destroy?.();
        sectionsView = mountReplacementSections(cardSectionsRoot, {
            oldCard: source.oldCard, newCard: incoming.card, parseTags: parseGreetingCommentTags, ...getUidMapping(),
        });
        activeSection = 'worldbook';
        keepAvatar.checked = false;
        const skippedDatabaseCount = Number(bookSource.skippedDatabaseCount) || 0;
        if (dbSkipNote) {
            dbSkipNote.hidden = skippedDatabaseCount < 1;
            dbSkipNote.textContent = skippedDatabaseCount >= 1
                ? `已自动跳过 ${skippedDatabaseCount} 条数据库动态条目（随聊天存档自动同步，无需手动迁移）`
                : '';
        }
        saveOld.textContent = source.oldBookFromBinding ? '仅更新旧世界书' : '另存旧栏为新世界书';
        showOverview({ resetFilter: true });
        status.textContent = '';
        updateActions();
        renderSectionTabs();
    };
    input.addEventListener('change', () => {
        const file = input.files?.[0];
        input.value = '';
        if (!file || busy || finished) return;
        guard(async () => {
            if (!(await mayDiscardDraft())) return;
            // WHY: Keep the current comparison available if the newly chosen file cannot be read.
            busy = true;
            updateActions();
            status.textContent = '正在读取新旧世界书…';
            try {
                mountPreview(await preparePreview(avatar, file));
            } catch (err) {
                status.textContent = err?.message || '无法读取角色卡。';
            } finally {
                busy = false;
                updateActions();
            }
        });
    });
    const confirmWrite = (mode) => guard(async () => {
        if (busy || confirming || finished || closed || !source || !right) return;
        confirming = true;
        try {
        const replacing = mode === 'replace';
        const cardName = incoming.card.data.name || incoming.file.name;
        const keepOldAvatar = Boolean(keepAvatar.checked);
        let overwriteChoice = false;
        let bookModeChoices = null;
        let bookModeReason = '';
        if (replacing && source.oldBookFromBinding && source.boundName) {
            try {
                const ownership = await inspectReplacementWorldbookOwnership(source, { refreshCharacters: true });
                if (ownership.boundBookCanOverwrite) {
                    bookModeChoices = [
                        { value: 'overwrite', label: '覆盖更新当前世界书（不产生副本）', checked: true },
                        { value: 'copy', label: '另存为新世界书（保留旧书作备份）' },
                    ];
                } else if (ownership.boundBookSharedOwnerCount > 0) {
                    bookModeReason = `旧世界书还被其他 ${ownership.boundBookSharedOwnerCount} 个角色使用，本次将另存新书以免影响其他角色。`;
                } else {
                    bookModeReason = '无法确认旧世界书由当前角色独占，本次将另存新书以免影响其他角色。';
                }
            } catch (err) {
                bookModeReason = `无法完成旧书独占校验（${err?.message || '读取失败'}），本次将另存新书。`;
            }
        } else if (replacing) {
            bookModeReason = source.oldBookFromBinding
                ? '旧角色的世界书绑定无法确认，本次将另存新书。'
                : '旧角色原本未绑定外部世界书，本次将另存新书。';
        }
        let composition = null;
        if (replacing) {
            const uidState = getUidMapping();
            composition = composeReplacementCharacterCard({
                oldCard: source.oldCard, newCard: incoming.card, choices: sectionsView?.getChoices?.() || {},
                parseTags: parseGreetingCommentTags, uidMap: uidState.uidMap, targetUids: uidState.targetUids,
            });
        }
        const invalidCount = composition?.invalidGreetingUids.length || 0;
        const collisionCount = composition?.invalidGreetingUids.filter((item) => item.reason === 'collision').length || 0;
        const missingCount = invalidCount - collisionCount;
        const confirmed = await openInPluginConfirm(
            replacing
                ? `用「${cardName}」替换当前角色，并${bookModeChoices ? `更新当前绑定世界书「${source.boundName}」或另存新书` : '绑定对比中的新卡世界书'}？原聊天会保留，原角色卡上的本地修改会被覆盖。${bookModeReason ? ` ${bookModeReason}` : ''}${keepOldAvatar ? '将保留旧角色头像。' : ''}${invalidCount ? `所选旧开场白有 ${invalidCount} 个 UID 无法映射：${collisionCount} 个与目标书现有 UID 同号，替换时会从注释中清除，避免误触发无关条目；${missingCount} 个在目标书中不存在，会原样保留（当前不会触发条目）。` : ''}`
                : source.oldBookFromBinding
                    ? '将草稿写回旧世界书？使用这本书的其他角色也会看到更新。'
                    : '为当前旧角色创建并绑定一本新的世界书？',
            { confirmText: replacing ? '确认替换' : '确认保存', choices: bookModeChoices },
        );
        if (!confirmed || closed || busy || finished || !source || !right) return;
        overwriteChoice = confirmed === 'overwrite';
        busy = true;
        updateActions();
        status.textContent = '正在保存…';
        try {
            if (replacing) {
                const result = await commitReplacementCard(source, incoming, right.draft, {
                    card: composition.card, keepAvatar: keepOldAvatar, overwriteBoundBook: overwriteChoice,
                });
                showToast('success', '角色已替换并绑定「' + result.name + '」。' + (result.chatRestored ? '' : '请手动重开原聊天。'));
                finished = true;
                closeSubModal({ overlay });
                nativeDialog.querySelector('.popup-button-cancel')?.click();
            } else {
                const committed = await commitReplacementOldBook(source, left.draft);
                if (closed) return;
                const savedName = committed?.name || source.boundName;
                try {
                    source = await readReplacementWorldbook(avatar, incoming);
                } catch {
                    source = {
                        ...source,
                        boundName: savedName,
                        oldBookFromBinding: true,
                        oldBook: deepClone(left.draft),
                        rawOldBook: deepClone(committed?.rawBook || left.draft),
                    };
                }
                left = createReplacementDraft(source.oldBook, source.skippedDatabaseEntries);
                migrations = createReplacementMigrationManager();
                refreshSections();
                saveOld.textContent = source.oldBookFromBinding ? '仅更新旧世界书' : '另存旧栏为新世界书';
                showOverview();
                status.textContent = '旧世界书已保存，可继续用新卡替换角色。';
            }
        } catch (err) {
            status.textContent = err?.message || '未能确认保存。';
            // Only lock the dialog after a real write/import attempt; validation or host-check
            // failures before that point must leave the primary actions usable for correction.
            if (replacing && (err?.writeAttempted || err?.wroteBook || err?.importAttempted)) finished = true;
        } finally {
            busy = false;
            updateActions();
        }
        } finally {
            confirming = false;
        }
    });
    saveOld.addEventListener('click', () => confirmWrite('save'));
    replace.addEventListener('click', () => confirmWrite('replace'));
    mountPreview(preview);
}

export function installReplaceCharacterComparison(signal) {
    watchCharacterReplaceDialogs(signal, (dialog, controls, dialogSignal, nativeButtons) => {
        const avatar = currentReplacementAvatar();
        if (!avatar) return null;
        const row = document.createElement('div');
        row.className = 'wbo-replace-dialog-actions';
        row.dataset.wboReplaceCompareRow = '';
        row.innerHTML = '<p class="wbo-replace-status" data-wbo-replace-import-status role="status"></p>';
        const pickerTemplate = document.createElement('template');
        pickerTemplate.innerHTML = `${replacementPickerMarkup('导入新卡并对比', 'import')}${isPhoneLike() ? replacementPickerMarkup('从相册选卡', 'image') : ''}`;
        const primaryLabel = pickerTemplate.content.querySelector('[data-wbo-replace-compare]');
        const photoLabel = pickerTemplate.content.querySelector('.wbo-replace-file.is-secondary');
        controls.prepend(primaryLabel, ...(photoLabel ? [photoLabel] : []));
        const importInput = controls.querySelector('[data-wbo-replace-import]');
        const status = row.querySelector('[data-wbo-replace-import-status]');
        const imageInputInControls = controls.querySelector('[data-wbo-replace-image]');
        const setPickerBusy = (busy) => {
            importInput.disabled = busy;
            if (imageInputInControls) imageInputInControls.disabled = busy;
        };
        if (imageInputInControls) keepReplaceDialogOpenOnFileCancel(imageInputInControls, dialogSignal);
        keepReplaceDialogOpenOnFileCancel(importInput, dialogSignal);
        importInput.addEventListener('change', async () => {
            const file = importInput.files?.[0];
            importInput.value = '';
            if (!file || importInput.disabled) return;
            setPickerBusy(true);
            status.textContent = '正在读取新旧世界书…';
            try {
                const preview = await preparePreview(avatar, file);
                if (!dialogSignal.aborted && dialog.open) {
                    status.textContent = '';
                    openReplacementComparison(dialog, avatar, dialogSignal, preview);
                }
            } catch (err) {
                status.textContent = err?.message || '无法读取角色卡。';
            } finally {
                setPickerBusy(false);
            }
        }, { signal: dialogSignal });
        imageInputInControls?.addEventListener('change', async () => {
            const file = imageInputInControls.files?.[0];
            imageInputInControls.value = '';
            if (!file || imageInputInControls.disabled) return;
            setPickerBusy(true);
            status.textContent = '正在用相册角色卡替换…';
            try {
                const incoming = await readReplacementCardFile(file);
                if (dialogSignal.aborted || !dialog.open) return;
                await commitReplacementImage(avatar, incoming);
                status.textContent = '';
                if (dialog.open) dialog.close();
                showToast('success', '已用相册角色卡替换原角色。');
            } catch (err) {
                status.textContent = err?.message || '无法用相册角色卡替换。请选择保留角色卡数据的原始 PNG。';
            } finally {
                setPickerBusy(false);
            }
        }, { signal: dialogSignal });
        // WHY: Sharing the host flex row shrinks and wraps its original three buttons on phones.
        matchReplacementButtonStyle(row,
            [nativeButtons.nativeUrlButton, nativeButtons.nativeFileButton, nativeButtons.nativeCancelButton],
            dialogSignal, { pickers: [photoLabel].filter(Boolean), primary: primaryLabel, controls });
        controls.before(row);
        dialogSignal.addEventListener('abort', () => {
            primaryLabel?.remove();
            photoLabel?.remove();
        }, { once: true });
        return row;
    });
}
