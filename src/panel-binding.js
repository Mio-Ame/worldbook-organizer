import { bindWorldbookToCharacter, getCharactersInMemory, getWorldNames, inspectCharacterWorldbookBinding, openCharacterByAvatar, showToast } from './host.js';
import { _callbacks, closeSubModal, createSubModal, esc } from './panel-window.js';
import { wboIcon } from './icons.js';
let bindingPickerSerial = 0;

export function openCharacterBindingModal(worldName, { suggestedAvatar, onBound, stack = false } = {}) {
    if (!_callbacks) return;
    if (!getWorldNames().includes(worldName)) {
        showToast('warning', '找不到这本世界书。请回角色的发布处找，导入后再绑定。');
        return;
    }
    const characters = getCharactersInMemory()
        .filter((card) => typeof card?.avatar === 'string' && card.avatar)
        .map((card) => ({ avatar: card.avatar, name: card.name || card.data?.name || card.avatar }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.avatar.localeCompare(b.avatar));
    const renderChoices = (cards, emptyLabel) =>
        `<option value="">${cards.length ? '请选择角色卡' : emptyLabel}</option>`
        + cards.map((card) =>
            `<option value="${esc(card.avatar)}">${esc(card.name)} (${esc(card.avatar)})</option>`,
        ).join('');
    const listId = `wbo-bind-character-list-${++bindingPickerSerial}`;

    const { modal, overlay } = createSubModal('绑定世界书到角色', `
        <div class="wbo-bind-content">
            <div class="wbo-bind-heading">
                <strong>${esc(worldName)}</strong>
                <button type="button" class="wbo-icon-btn wbo-bind-help-btn" data-bind-help-toggle aria-expanded="false" aria-label="查看绑定说明" title="查看绑定说明">ⓘ</button>
            </div>
            <div class="wbo-bind-help-panel" data-bind-help-panel hidden>
                <p>这本书会跟着角色走。酒馆角色编辑页的 ${wboIcon('globe', 13)} 小地球也能查看绑定。</p>
                <p>主世界书只能有一本，导出角色卡时会随卡带走。附加世界书可以有多本，导出角色卡时不会一同带走。</p>
            </div>
            <div class="wbo-bind-picker">
                <label class="wbo-bind-label">角色卡
                    <span class="wbo-bind-combo">
                        <input type="search" class="wbo-input" data-bind-character-search placeholder="选择角色卡或输入角色名搜索" autocomplete="off" spellcheck="false"
                            role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${listId}">
                        <button type="button" class="wbo-icon-btn" data-bind-picker-toggle aria-label="展开角色卡列表" aria-controls="${listId}" aria-expanded="false">${wboIcon('chevron-down', 12)}</button>
                    </span>
                </label>
                <div class="wbo-bind-choices" id="${listId}" role="listbox" aria-label="角色卡" data-bind-choices hidden></div>
                <select data-bind-character hidden aria-hidden="true" tabindex="-1">
                    ${renderChoices(characters, '没有可绑定的角色卡')}
                </select>
            </div>
            <div class="wbo-bind-card" data-bind-card hidden>
                <img data-bind-avatar alt="角色头像" width="68" height="68">
                <div class="wbo-bind-card-info">
                    <div class="wbo-bind-card-head">
                        <strong data-bind-name></strong>
                        <button type="button" class="wbo-btn wbo-btn-sm" data-bind-open-char hidden>前往角色页</button>
                    </div>
                    <div class="wbo-cov-reason" data-bind-filename></div>
                    <div data-bind-current></div>
                    <div class="wbo-bind-char-tags" data-bind-tags hidden></div>
                </div>
                <details class="wbo-bind-char-details" data-bind-char-details hidden>
                    <summary>查看角色简介与备注</summary>
                    <div class="wbo-bind-char-details-body" data-bind-char-details-body></div>
                </details>
            </div>
            <div class="wbo-bind-options" data-bind-options role="radiogroup" aria-label="绑定方式">
                <div class="wbo-bind-options-head">绑定方式</div>
                <div class="wbo-bind-option-grid">
                    <label class="wbo-bind-option-card is-disabled" data-bind-option-card="primary" aria-checked="false" aria-disabled="true">
                        <input type="radio" name="wbo-bind-kind" value="primary" disabled>
                        <span class="wbo-bind-option-head">
                            <span class="wbo-bind-option-radio" aria-hidden="true"></span>
                            <span class="wbo-bind-option-title">设为主世界书</span>
                        </span>
                        <span class="wbo-bind-option-desc">唯一主绑，导出角色卡时随卡带走</span>
                    </label>
                    <label class="wbo-bind-option-card is-disabled" data-bind-option-card="extra" aria-checked="false" aria-disabled="true">
                        <input type="radio" name="wbo-bind-kind" value="extra" disabled>
                        <span class="wbo-bind-option-head">
                            <span class="wbo-bind-option-radio" aria-hidden="true"></span>
                            <span class="wbo-bind-option-title">添加为附加世界书</span>
                        </span>
                        <span class="wbo-bind-option-desc">可绑定多本，仅在本机随角色生效</span>
                    </label>
                </div>
            </div>
            <p class="wbo-cov-missing" data-bind-warning hidden></p>
            <p role="status" data-bind-status hidden></p>
        </div>
        <div class="wbo-modal-footer wbo-pinned-footer wbo-footer-pair">
            <button type="button" class="wbo-btn" data-bind-cancel>取消</button>
            <button type="button" class="wbo-btn wbo-btn-primary" data-bind-confirm disabled>确认绑定</button>
        </div>
    `, { pinnedLayout: true, stack });

    const select = modal.querySelector('[data-bind-character]');
    const search = modal.querySelector('[data-bind-character-search]');
    const choices = modal.querySelector('[data-bind-choices]');
    const pickerToggle = modal.querySelector('[data-bind-picker-toggle]');
    const cardEl = modal.querySelector('[data-bind-card]');
    const avatarEl = modal.querySelector('[data-bind-avatar]');
    const warning = modal.querySelector('[data-bind-warning]');
    const status = modal.querySelector('[data-bind-status]');
    const options = modal.querySelector('[data-bind-options]');
    const confirmBtn = modal.querySelector('[data-bind-confirm]');
    const helpToggleBtn = modal.querySelector('[data-bind-help-toggle]');
    const helpPanel = modal.querySelector('[data-bind-help-panel]');
    const openCharBtn = modal.querySelector('[data-bind-open-char]');
    const tagsEl = modal.querySelector('[data-bind-tags]');
    const detailsEl = modal.querySelector('[data-bind-char-details]');
    const detailsBodyEl = modal.querySelector('[data-bind-char-details-body]');
    helpToggleBtn?.addEventListener('click', () => {
        const nextOpen = helpPanel.hidden;
        helpPanel.hidden = !nextOpen;
        helpToggleBtn.setAttribute('aria-expanded', String(nextOpen));
    });
    openCharBtn?.addEventListener('click', async () => {
        const targetAvatar = selected?.avatar || select.value;
        if (!targetAvatar) return;
        const opened = await openCharacterByAvatar(targetAvatar);
        if (opened) close();
        else showToast('warning', '未能打开该角色页面，请确认角色卡仍在列表中。');
    });
    let searchTimer = 0;
    let composing = false;
    const close = () => {
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = 0;
        closeSubModal({ overlay });
    };
    let selected = null;
    let busy = false;
    let request = 0;
    let matchedCharacters = characters;
    let activeChoice = -1;
    const searchIndex = characters.map((card) => ({
        card,
        key: card.name.normalize('NFKC').toLowerCase(),
    }));

    function setPickerOpen(open) {
        choices.hidden = !open;
        search.setAttribute('aria-expanded', String(open));
        pickerToggle.setAttribute('aria-expanded', String(open));
        pickerToggle.setAttribute('aria-label', open ? '收起角色卡列表' : '展开角色卡列表');
        if (!open) search.removeAttribute('aria-activedescendant');
    }

    function renderPicker() {
        activeChoice = -1;
        search.removeAttribute('aria-activedescendant');
        choices.innerHTML = matchedCharacters.length ? matchedCharacters.map((card, index) => `
            <button type="button" role="option" tabindex="-1" id="${listId}-${index}" data-bind-avatar-choice="${esc(card.avatar)}" aria-selected="${card.avatar === select.value}">
                <img class="wbo-bind-choice-avatar" src="/thumbnail?type=avatar&file=${encodeURIComponent(card.avatar)}" alt="" loading="lazy">
                <span class="wbo-bind-choice-text"><span>${esc(card.name)}</span><small>${esc(card.avatar)}</small></span>
            </button>`).join('') : '<p class="wbo-empty-state">没有匹配的角色卡</p>';
    }

    function chooseCard(avatar) {
        select.value = avatar;
        setPickerOpen(false);
        void selectCard();
    }

    function showStatus(message) {
        status.textContent = message;
        status.hidden = !message;
    }

    function syncConfirm() {
        const kind = modal.querySelector('[name="wbo-bind-kind"]:checked')?.value;
        const replacement = kind === 'primary' && selected?.primary && selected.primary !== worldName;
        warning.hidden = !replacement;
        warning.textContent = replacement ? `主世界书只能有一本。继续会将「${selected.primary}」替换为「${worldName}」。` : '';
        confirmBtn.textContent = replacement ? '替换主世界书' : '确认绑定';
        confirmBtn.disabled = busy || !selected || !kind;
        const optionsDisabled = busy || !selected;
        for (const input of options.querySelectorAll('input[name="wbo-bind-kind"]')) {
            input.disabled = optionsDisabled;
            const card = input.closest('[data-bind-option-card]');
            const isSelected = !optionsDisabled && input.checked;
            card?.classList.toggle('is-disabled', optionsDisabled);
            card?.classList.toggle('is-selected', isSelected);
            card?.setAttribute('aria-disabled', String(optionsDisabled));
            card?.setAttribute('aria-checked', String(isSelected));
        }
        select.disabled = busy || select.options.length <= 1;
        search.disabled = busy || !characters.length;
        pickerToggle.disabled = search.disabled;
    }

    async function selectCard() {
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = 0;
        }
        const id = ++request;
        const avatar = select.value;
        const choice = characters.find((card) => card.avatar === avatar);
        if (choice) search.value = choice.name;
        setPickerOpen(false);
        selected = null;
        for (const option of options.querySelectorAll('input')) option.checked = false;
        cardEl.hidden = !choice;
        showStatus(choice ? '正在读取角色卡…' : '');
        syncConfirm();
        if (!choice) return;
        avatarEl.src = `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`;
        modal.querySelector('[data-bind-name]').textContent = choice.name;
        modal.querySelector('[data-bind-filename]').textContent = avatar;
        modal.querySelector('[data-bind-current]').textContent = '';
        openCharBtn.hidden = true;
        tagsEl.hidden = true;
        tagsEl.innerHTML = '';
        detailsEl.hidden = true;
        detailsEl.open = false;
        detailsBodyEl.innerHTML = '';
        const card = await inspectCharacterWorldbookBinding(avatar);
        if (id !== request || !overlay.isConnected) return;
        selected = card;
        modal.querySelector('[data-bind-name]').textContent = card?.name || choice.name;
        if (card) {
            openCharBtn.hidden = false;
            const extraBooks = Array.isArray(card.extraBooks) ? card.extraBooks.filter(Boolean) : [];
            const extraSuffix = extraBooks.length ? `；附加世界书：${extraBooks.length} 本` : '';
            modal.querySelector('[data-bind-current]').textContent = `当前主世界书：${card.primary || '无'}${extraSuffix}`;
            const tags = Array.isArray(card.tags) ? card.tags.filter(Boolean) : [];
            if (tags.length) {
                tagsEl.innerHTML = tags.slice(0, 8).map((tag) => `<span class="wbo-bind-char-tag">${esc(tag)}</span>`).join('');
                tagsEl.hidden = false;
            }
            const desc = String(card.description ?? '').trim();
            const notes = String(card.creatorNotes ?? '').trim();
            const blocks = [];
            if (extraBooks.length) blocks.push(`<div><strong>附加世界书：</strong>${esc(extraBooks.join('、'))}</div>`);
            if (desc) blocks.push(`<div><strong>角色简介：</strong>\n${esc(desc)}</div>`);
            if (notes) blocks.push(`<div><strong>作者备注：</strong>\n${esc(notes)}</div>`);
            if (blocks.length) {
                detailsBodyEl.innerHTML = blocks.join('');
                detailsEl.hidden = false;
            }
        } else {
            modal.querySelector('[data-bind-current]').textContent = '';
        }
        showStatus(card ? '' : '读不到这张角色卡，请重新选择。');
        syncConfirm();
    }

    function filterCharacters({ renderChoicesNow = true } = {}) {
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = 0;
        }
        const query = search.value.trim().normalize('NFKC').toLowerCase();
        const matches = searchIndex.filter((item) => item.key.includes(query)).map((item) => item.card);
        matchedCharacters = matches;
        const avatar = select.value;
        select.innerHTML = renderChoices(matches, '没有匹配的角色卡');
        select.value = matches.some((card) => card.avatar === avatar && card.name === search.value) ? avatar : '';
        if (select.value !== avatar) void selectCard();
        else syncConfirm();
        if (renderChoicesNow) {
            renderPicker();
            setPickerOpen(true);
        }
    }

    const scheduleFilter = () => {
        if (composing) return;
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(filterCharacters, 120);
    };
    const flushPendingFilter = () => {
        if (!searchTimer) return;
        clearTimeout(searchTimer);
        searchTimer = 0;
        filterCharacters();
    };

    search.addEventListener('compositionstart', () => {
        composing = true;
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = 0;
    });
    search.addEventListener('compositionend', () => {
        composing = false;
        filterCharacters();
    });
    search.addEventListener('input', (event) => {
        if (!composing && !event.isComposing) {
            // Keep the hidden native <select> options in sync for keyboard/assistive selection;
            // the visible picker list (the expensive innerHTML rebuild) stays debounced.
            filterCharacters({ renderChoicesNow: false });
            scheduleFilter();
        }
    });
    search.addEventListener('click', () => {
        flushPendingFilter();
        if (busy || !characters.length) return;
        if (selected && search.value === selected.name) {
            matchedCharacters = characters;
            select.innerHTML = renderChoices(characters, '没有可绑定的角色卡');
            select.value = selected.avatar;
        }
        renderPicker();
        setPickerOpen(true);
    });
    pickerToggle.addEventListener('click', () => {
        flushPendingFilter();
        if (!choices.hidden) setPickerOpen(false);
        else {
            matchedCharacters = characters;
            const avatar = select.value;
            select.innerHTML = renderChoices(characters, '没有可绑定的角色卡');
            select.value = avatar;
            renderPicker();
            setPickerOpen(true);
        }
    });
    choices.addEventListener('click', (event) => {
        const choice = event.target.closest('[data-bind-avatar-choice]');
        if (choice) chooseCard(choice.dataset.bindAvatarChoice);
    });
    modal.addEventListener('click', (event) => {
        if (!event.target.closest('.wbo-bind-picker')) setPickerOpen(false);
    });
    const picker = modal.querySelector('.wbo-bind-picker');
    picker.addEventListener('focusout', (event) => {
        if (!picker.contains(event.relatedTarget)) setPickerOpen(false);
    });
    picker.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || choices.hidden || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        setPickerOpen(false);
    });
    search.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (searchTimer && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === 'Escape')) {
            flushPendingFilter();
        }
        if (event.key === 'Escape' && !choices.hidden) {
            event.preventDefault();
            event.stopPropagation();
            setPickerOpen(false);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setPickerOpen(true);
            const buttons = [...choices.querySelectorAll('[role="option"]')];
            if (!buttons.length) return;
            activeChoice = (activeChoice + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
            buttons.forEach((button, index) => button.classList.toggle('is-active', index === activeChoice));
            const target = buttons[activeChoice];
            search.setAttribute('aria-activedescendant', target.id);
            const top = target.offsetTop - choices.offsetTop;
            if (top < choices.scrollTop) choices.scrollTop = top;
            else if (top + target.offsetHeight > choices.scrollTop + choices.clientHeight) choices.scrollTop = top + target.offsetHeight - choices.clientHeight;
        } else if (event.key === 'Enter' && !choices.hidden && activeChoice >= 0) {
            event.preventDefault();
            chooseCard(matchedCharacters[activeChoice].avatar);
        }
    });
    select.addEventListener('change', selectCard);
    options.addEventListener('change', syncConfirm);
    modal.querySelector('[data-bind-cancel]').addEventListener('click', close);
    confirmBtn.addEventListener('click', async () => {
        const kind = modal.querySelector('[name="wbo-bind-kind"]:checked')?.value;
        if (!selected || !kind || busy || selected.avatar !== select.value) return;
        busy = true;
        const { avatar, name, primary } = selected;
        try {
            syncConfirm();
            showStatus('正在保存…');
            const result = await bindWorldbookToCharacter(avatar, worldName, {
                kind, expectedPrimary: primary, settings: _callbacks.getState().settings,
            });
            if (!result.ok) {
                if (!overlay.isConnected) return;
                if (result.stale) await selectCard();
                showStatus(result.error);
                return;
            }
            if (overlay.isConnected) close();
            await _callbacks.onMutation({ save: kind === 'primary' && !result.already });
            onBound?.();
            showToast('success', result.already
                ? `「${name}」已绑定这本世界书`
                : `已为「${name}」${kind === 'primary' ? '设置主世界书' : '添加附加世界书'}`);
        } catch (error) {
            if (overlay.isConnected) showStatus(`绑定失败：${String(error?.message || error || '未知错误')}`);
        } finally {
            busy = false;
            if (overlay.isConnected) syncConfirm();
        }
    });

    renderPicker();
    if (suggestedAvatar && characters.some((card) => card.avatar === suggestedAvatar)) {
        select.value = suggestedAvatar;
        void selectCard();
    } else {
        syncConfirm();
    }
}
