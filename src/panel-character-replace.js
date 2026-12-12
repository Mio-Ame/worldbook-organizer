import { extractWorldbookEntriesForStitchFromPayload, showToast } from './host.js';
import { closeSubModal, createSubModal } from './panel-window.js';
import { createReplacementDraft, pairReplacementEntries, readReplacementCard } from './character-replace-card.js';
import { commitReplacementCard, commitReplacementOldBook, currentReplacementAvatar, readReplacementWorldbook } from './character-replace-host.js';

const triggerId = 'replace_update';

function replacementPickerMarkup(text, { primary = false } = {}) {
    return `<label class="wbo-btn${primary ? ' wbo-btn-primary' : ''}" style="position:relative; display:inline-flex; min-height:44px !important; justify-content:center; cursor:pointer;" data-wbo-replace-choose>
        ${text}
        <input aria-label="${text}" type="file" accept=".png,.json,image/png,application/json" data-wbo-replace-file
            style="position:absolute; inset:0; display:block !important; width:100%; height:100%; margin:0; opacity:0; cursor:pointer;">
    </label>`;
}

async function preparePreview(avatar, file) {
    const incoming = await readReplacementCard(file);
    const source = await readReplacementWorldbook(avatar, incoming);
    const { mountEntryCompareDiffView } = await import('./panel-stitch-diff.js');
    return { incoming, source, mountEntryCompareDiffView };
}

function openReplacementPicker(nativeDialog, avatar, signal) {
    const lifecycle = new AbortController();
    const { overlay, modal } = createSubModal('选择新版角色卡', `
        <div class="wbo-ai-step" style="display:grid; justify-items:center; gap:12px; padding:12px 16px;">
            ${replacementPickerMarkup('选择角色卡 PNG／JSON', { primary: true })}
            <p class="wbo-subtle-tip" data-wbo-replace-picker-status role="status">读取卡内世界书后进入缝合对比。</p>
        </div>
        <div class="wbo-modal-footer">
            <button type="button" class="wbo-btn wbo-btn-subtle" data-wbo-replace-picker-back>返回替换页面</button>
        </div>`, {
        stack: true, prompt: true, autoHeight: true, mountRoot: nativeDialog,
        onCleanup: () => lifecycle.abort(),
    });
    const close = () => closeSubModal({ overlay });
    const input = modal.querySelector('[data-wbo-replace-file]');
    const status = modal.querySelector('[data-wbo-replace-picker-status]');
    nativeDialog.addEventListener('cancel', event => {
        event.preventDefault();
        close();
    }, { signal: lifecycle.signal });
    nativeDialog.addEventListener('close', close, { once: true, signal: lifecycle.signal });
    signal.addEventListener('abort', close, { once: true, signal: lifecycle.signal });
    modal.querySelector('[data-wbo-replace-picker-back]').addEventListener('click', close);
    input.addEventListener('change', async () => {
        const file = input.files?.[0];
        input.value = '';
        if (!file || input.disabled) return;
        input.disabled = true;
        status.textContent = '正在读取新旧世界书…';
        try {
            const preview = await preparePreview(avatar, file);
            if (lifecycle.signal.aborted || !nativeDialog.open) return;
            close();
            openReplacementComparison(nativeDialog, avatar, signal, preview);
        } catch (err) {
            status.textContent = err?.message || '无法读取角色卡。';
            input.disabled = false;
        }
    });
}

function openReplacementComparison(nativeDialog, avatar, signal, preview) {
    let view;
    let busy = false;
    let finished = false;
    let closed = false;
    const lifecycle = new AbortController();
    const { overlay, modal } = createSubModal('替换前对比世界书', `
        <section>
            ${replacementPickerMarkup('重选角色卡')}
            <p data-wbo-replace-status role="status"></p>
        </section>
        <div class="wbo-diffview-root" data-wbo-replace-diff></div>
        <div class="wbo-modal-footer">
            <button type="button" class="wbo-btn wbo-btn-subtle" data-wbo-replace-back>返回替换页面</button>
            <button type="button" class="wbo-btn" data-wbo-replace-merge disabled>只保存到旧世界书</button>
            <button type="button" class="wbo-btn wbo-btn-primary" data-wbo-replace-confirm disabled>合并后替换角色</button>
        </div>
    `, {
        stack: true, wide: true, pinnedLayout: true, windowClass: 'wbo-diffview-modal', mountRoot: nativeDialog,
        onCleanup: () => { closed = true; view?.destroy(); lifecycle.abort(); },
        closeProtection: {
            isProtected: () => busy || (!finished && Boolean(left?.changes || right?.changes || view?.isCloseProtected())),
            requestClose: () => close(),
        },
    });
    const input = modal.querySelector('[data-wbo-replace-file]');
    const status = modal.querySelector('[data-wbo-replace-status]');
    const diffRoot = modal.querySelector('[data-wbo-replace-diff]');
    const saveOld = modal.querySelector('[data-wbo-replace-merge]');
    const replace = modal.querySelector('[data-wbo-replace-confirm]');
    let source, incoming, left, right;

    const mayDiscardDraft = () => finished || !(left?.changes || right?.changes)
        || globalThis.confirm('放弃此次迁移草稿？');
    const leaveDraft = () => {
        if (mayDiscardDraft()) closeSubModal({ overlay });
    };
    const close = () => {
        if (busy) return;
        if (view) view.close();
        else leaveDraft();
    };
    nativeDialog.addEventListener('cancel', event => {
        event.preventDefault();
        close();
    }, { signal: lifecycle.signal });
    nativeDialog.addEventListener('close', () => closeSubModal({ overlay }), { once: true, signal: lifecycle.signal });
    signal.addEventListener('abort', () => closeSubModal({ overlay }), { once: true, signal: lifecycle.signal });
    const updateActions = () => {
        input.disabled = busy || finished;
        saveOld.disabled = busy || finished || !left?.changes;
        replace.disabled = busy || finished || !right;
    };
    const guard = fn => view ? view.guardDirty(fn) : fn();
    const mountPreview = ({ incoming: card, source: bookSource, mountEntryCompareDiffView }) => {
        incoming = card;
        source = bookSource;
        const extract = extractWorldbookEntriesForStitchFromPayload;
        left = createReplacementDraft(source.oldBook, extract);
        right = createReplacementDraft(source.newBook, extract);
        if (closed || !nativeDialog.open) return;
        view = mountEntryCompareDiffView(diffRoot, {
            pairs: pairReplacementEntries([...left.entries.values()], [...right.entries.values()]),
            leftLabel: '旧卡世界书', rightLabel: '新卡世界书',
            defaultFilter: 'all',
            leftName: '旧卡草稿', rightName: '新卡草稿',
            onSaveDraftPatch: (side, uid, patch) => {
                const result = (side === 'left' ? left : right).patch(uid, patch);
                updateActions();
                return result;
            },
            onCreateDraftEntry: (side, patch, sourceUid) => {
                const draft = side === 'left' ? left : right;
                const from = side === 'left' ? right : left;
                const result = draft.add(patch, from.raw(sourceUid));
                updateActions();
                return result;
            },
            beforeClose: mayDiscardDraft,
            onClose: () => closeSubModal({ overlay }),
        });
        status.textContent = source.boundName ? '正在对比旧卡已绑定世界书和新卡内嵌世界书。对比里的保存只存草稿。'
            : '旧卡没有绑定独立世界书。保存到旧卡时会建立一本新书并绑定。';
        updateActions();
    };
    input.addEventListener('change', () => {
        const file = input.files?.[0];
        input.value = '';
        if (!file || busy || finished) return;
        guard(async () => {
            if (!mayDiscardDraft()) return;
            view?.destroy();
            view = null;
            diffRoot.replaceChildren();
            source = incoming = left = right = null;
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
        if (busy || finished || !source || !right) return;
        const replacing = mode === 'replace';
        if (!globalThis.confirm(replacing
            ? '保存合并世界书并替换当前角色卡？酒馆会保留原聊天，角色数据会换为新卡。'
            : source.boundName
                ? '将草稿写回旧世界书？使用这本书的其他角色也会看到更新。'
                : '为当前旧角色创建并绑定一本新的世界书？')) return;
        busy = true;
        updateActions();
        status.textContent = '正在保存…';
        try {
            if (replacing) {
                const result = await commitReplacementCard(source, incoming, right.draft);
                showToast('success', '角色已替换并绑定「' + result.name + '」。' + (result.chatRestored ? '' : '请手动重开原聊天。'));
                finished = true;
                closeSubModal({ overlay });
                nativeDialog.querySelector('.popup-button-cancel')?.click();
            } else {
                await commitReplacementOldBook(source, left.draft);
                status.textContent = '旧世界书已保存，角色卡未替换。';
            }
            finished = true;
        } catch (err) {
            status.textContent = err?.message || '未能确认保存。';
            if (replacing) finished = true;
        } finally {
            busy = false;
            updateActions();
        }
    });
    saveOld.addEventListener('click', () => confirmWrite('save'));
    replace.addEventListener('click', () => confirmWrite('replace'));
    modal.querySelector('[data-wbo-replace-back]').addEventListener('click', close);
    mountPreview(preview);
}

export function installReplaceCharacterComparison(signal) {
    let waiting;
    let timeout;
    const mounted = new Set();
    const stop = () => {
        waiting?.disconnect();
        waiting = null;
        clearTimeout(timeout);
    };
    signal.addEventListener('abort', () => {
        stop();
        for (const button of mounted) button.remove();
        mounted.clear();
    }, { once: true });
    document.addEventListener('change', event => {
        const select = event.target;
        if (select?.id !== 'char-management-dropdown' || select.selectedOptions?.[0]?.id !== triggerId) return;
        const avatar = currentReplacementAvatar();
        if (!avatar) return;
        stop();
        function attach() {
            for (const dialog of document.querySelectorAll('dialog[open]')) {
                const buttons = [...dialog.querySelectorAll('.popup-controls .menu_button, button')];
                const fileButton = buttons.find(button => /^(替换为\s*文件|Replace with File)$/i.test(button.textContent.trim()));
                const urlButton = buttons.find(button => /^(替换为\s*URL|Replace with URL)$/i.test(button.textContent.trim()));
                if (!fileButton || !urlButton || fileButton.parentElement !== urlButton.parentElement) continue;
                stop();
                if (dialog.querySelector('[data-wbo-replace-compare]')) return;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'menu_button';
                button.dataset.wboReplaceCompare = '';
                button.textContent = '替换前对比世界书';
                button.addEventListener('click', () => openReplacementPicker(dialog, avatar, signal), { signal });
                // WHY: The host sizes its native controls as siblings; adding a fourth shrinks them on phones.
                const row = document.createElement('div');
                row.dataset.wboReplaceCompareRow = '';
                row.style.cssText = 'display:flex; justify-content:center; margin:6px 0;';
                row.append(button);
                fileButton.parentElement.before(row);
                mounted.add(row);
                dialog.addEventListener('close', () => {
                    row.remove();
                    mounted.delete(row);
                }, { once: true, signal });
                return;
            }
        }
        waiting = new MutationObserver(attach);
        waiting.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
        timeout = setTimeout(stop, 2500);
    }, { capture: true, signal });
}
