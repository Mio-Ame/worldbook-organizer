/** Shared exclusion editor used by both Quick Hub exclusion entry points. */
import { SPECIAL_GROUPS, getEffectiveHiddenGroupIds, setCharBooksExcluded, syncCharBooksVisibilityFromExclusions } from './core.js';
import { isDesktopAutoFocusAllowed } from './panel-window.js';

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function countText(hiddenCount, total) { return '显示 ' + (total - hiddenCount) + ' 组 · 排除 ' + hiddenCount + ' 组'; }

export function mountQuickExcludeEditor(root, { sectionOptions, getSettings, onMutation }) {
    if (!(root instanceof HTMLElement)) return () => {};
    const sections = Array.isArray(sectionOptions) ? sectionOptions : [];
    root.classList.add('wbo-qe-editor');
    root.innerHTML = '<div class="wbo-qe-scope-tabs" role="tablist" aria-label="排除范围">'
        + '<button type="button" class="wbo-qe-scope-tab is-active" role="tab" id="wbo-qe-global-tab" aria-controls="wbo-qe-global-pane" aria-selected="true" tabindex="0" data-qe-scope-tab="globalHiddenGroupIds">全局激活框</button>'
        + '<button type="button" class="wbo-qe-scope-tab" role="tab" id="wbo-qe-editor-tab" aria-controls="wbo-qe-editor-pane" aria-selected="false" tabindex="-1" data-qe-scope-tab="editorHiddenGroupIds">编辑下拉框</button>'
        + '</div>'
        + '<section class="wbo-qe-scope-pane" id="wbo-qe-global-pane" role="tabpanel" aria-labelledby="wbo-qe-global-tab" data-qe-scope-pane="globalHiddenGroupIds">'
        + '<div class="wbo-qe-pane-heading"><span>全局激活框</span><span class="wbo-exclude-count" data-qe-count="globalHiddenGroupIds"></span></div>'
        + '<div class="wbo-qe-actions" data-qe-actions="globalHiddenGroupIds">'
        + '<button type="button" class="wbo-link-btn" data-qe-preset="char-only" data-qe-scope="globalHiddenGroupIds">仅排角色书</button>'
        + '<button type="button" class="wbo-link-btn" data-qe-preset="clear" data-qe-scope="globalHiddenGroupIds">全显</button>'
        + '<button type="button" class="wbo-link-btn" data-qe-preset="invert" data-qe-scope="globalHiddenGroupIds">反选</button>'
        + '<button type="button" class="wbo-link-btn" data-qe-preset="select-all" data-qe-scope="globalHiddenGroupIds">全排</button>'
        + '</div><div class="wbo-qe-chips" data-qe-list="globalHiddenGroupIds"></div>'
        + '</section>'
        + '<section class="wbo-qe-scope-pane" id="wbo-qe-editor-pane" role="tabpanel" aria-labelledby="wbo-qe-editor-tab" data-qe-scope-pane="editorHiddenGroupIds" hidden>'
        + '<div class="wbo-qe-pane-heading"><span>编辑下拉框</span><span class="wbo-exclude-count" data-qe-count="editorHiddenGroupIds"></span></div>'
        + '<button type="button" class="wbo-qe-follow-switch" role="switch" aria-checked="false" data-qe-follow-switch><span class="wbo-qe-switch-track" aria-hidden="true"><span></span></span><span>与全局激活框保持一致</span></button>'
        + '<div class="wbo-qe-follow-status" data-qe-follow-status hidden>当前跟随全局设置</div>'
        + '<div class="wbo-qe-independent" data-qe-independent>'
        + '<div class="wbo-qe-actions" data-qe-actions="editorHiddenGroupIds">'
        + '<button type="button" class="wbo-link-btn" data-qe-preset="char-only" data-qe-scope="editorHiddenGroupIds">仅排角色书</button>'
        + '<button type="button" class="wbo-link-btn" data-qe-preset="clear" data-qe-scope="editorHiddenGroupIds">全显</button>'
        + '<button type="button" class="wbo-link-btn" data-qe-preset="invert" data-qe-scope="editorHiddenGroupIds">反选</button>'
        + '<button type="button" class="wbo-link-btn" data-qe-preset="select-all" data-qe-scope="editorHiddenGroupIds">全排</button>'
        + '</div><div class="wbo-qe-chips" data-qe-list="editorHiddenGroupIds"></div></div>'
        + '</section>';

    let activeScope = 'globalHiddenGroupIds';
    const currentSettings = () => getSettings?.() || {};
    const hiddenFor = (settings, scope) => getEffectiveHiddenGroupIds(settings, scope === 'globalHiddenGroupIds' ? 'global' : 'editor');
    const render = () => {
        const settings = currentSettings();
        for (const scope of ['globalHiddenGroupIds', 'editorHiddenGroupIds']) {
            const hidden = new Set(hiddenFor(settings, scope));
            const count = sections.filter((sec) => hidden.has(sec.id)).length;
            const countEl = root.querySelector('[data-qe-count="' + scope + '"]');
            if (countEl) countEl.textContent = countText(count, sections.length);
            const list = root.querySelector('[data-qe-list="' + scope + '"]');
            // WHY: Replacing a focused chip during Enter/Space drops keyboard focus to body.
            if (list && list.dataset.qeRendered !== '1') {
                list.innerHTML = sections.map((sec) => {
                    const name = escapeHtml(sec.name);
                    return '<button type="button" class="wbo-qe-chip" data-qe-target="' + scope + '" data-qe-gid="' + escapeHtml(sec.id) + '" aria-pressed="false" aria-label="' + name + '：显示中，点击排除" title="' + name + '">' + name + '</button>';
                }).join('');
                list.dataset.qeRendered = '1';
            }
            if (list) {
                const chips = new Map([...list.querySelectorAll('[data-qe-gid]')].map((chip) => [chip.getAttribute('data-qe-gid'), chip]));
                for (const sec of sections) {
                    const chip = chips.get(sec.id);
                    if (!chip) continue;
                    const excluded = hidden.has(sec.id);
                    chip.classList.toggle('is-excluded', excluded);
                    chip.classList.toggle('is-visible', !excluded);
                    const pressed = String(!excluded);
                    if (chip.getAttribute('aria-pressed') !== pressed) chip.setAttribute('aria-pressed', pressed);
                    const name = String(sec.name ?? '');
                    const label = name + '：' + (excluded ? '已排除，点击恢复显示' : '显示中，点击排除');
                    if (chip.getAttribute('aria-label') !== label) chip.setAttribute('aria-label', label);
                    if (chip.title !== name) chip.title = name;
                    if (chip.textContent !== name) chip.textContent = name;
                }
            }
        }
        const follows = settings.editorHiddenGroupsFollowGlobal === true;
        const switchEl = root.querySelector('[data-qe-follow-switch]');
        const independent = root.querySelector('[data-qe-independent]');
        const status = root.querySelector('[data-qe-follow-status]');
        if (switchEl) switchEl.setAttribute('aria-checked', String(follows));
        if (independent) independent.hidden = follows;
        if (status) status.hidden = !follows;
        root.querySelectorAll('[data-qe-scope-tab]').forEach((tab) => {
            const selected = tab.getAttribute('data-qe-scope-tab') === activeScope;
            tab.classList.toggle('is-active', selected);
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
        });
        root.querySelectorAll('[data-qe-scope-pane]').forEach((pane) => {
            pane.hidden = pane.getAttribute('data-qe-scope-pane') !== activeScope;
        });
    };
    const save = async () => {
        render();
        await onMutation?.();
        document.querySelectorAll('.wbo-submodal-overlay').forEach((overlay) => overlay.dispatchEvent(new CustomEvent('wbo:sync-exclude-chips')));
    };
    const toggleGroup = async (scope, gid) => {
        const settings = currentSettings();
        if (scope === 'editorHiddenGroupIds' && settings.editorHiddenGroupsFollowGlobal === true) return;
        const set = new Set(hiddenFor(settings, scope));
        if (set.has(gid)) set.delete(gid); else set.add(gid);
        settings[scope] = [...set];
        if (gid === SPECIAL_GROUPS.CHARACTER) setCharBooksExcluded(settings, set.has(gid));
        else syncCharBooksVisibilityFromExclusions(settings);
        await save();
    };
    const applyPreset = async (preset, scope) => {
        const settings = currentSettings();
        if (scope === 'editorHiddenGroupIds' && settings.editorHiddenGroupsFollowGlobal === true) return;
        const prev = new Set(hiddenFor(settings, scope));
        if (preset === 'clear') settings[scope] = [];
        else if (preset === 'select-all') settings[scope] = sections.map((sec) => sec.id);
        else if (preset === 'invert') settings[scope] = sections.map((sec) => sec.id).filter((id) => !prev.has(id));
        else if (preset === 'char-only') settings[scope] = [SPECIAL_GROUPS.CHARACTER];
        if (['char-only', 'clear', 'select-all', 'invert'].includes(preset)) syncCharBooksVisibilityFromExclusions(settings);
        await save();
    };
    root.addEventListener('click', async (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const tab = target?.closest('[data-qe-scope-tab]');
        if (tab) { activeScope = tab.getAttribute('data-qe-scope-tab') || 'globalHiddenGroupIds'; render(); return; }
        if (target?.closest('[data-qe-follow-switch]')) {
            const settings = currentSettings();
            settings.editorHiddenGroupsFollowGlobal = settings.editorHiddenGroupsFollowGlobal !== true;
            syncCharBooksVisibilityFromExclusions(settings);
            await save();
            return;
        }
        const chip = target?.closest('[data-qe-target]');
        if (chip) { await toggleGroup(chip.getAttribute('data-qe-target'), chip.getAttribute('data-qe-gid')); return; }
        const preset = target?.closest('[data-qe-preset]');
        if (preset) await applyPreset(preset.getAttribute('data-qe-preset'), preset.getAttribute('data-qe-scope'));
    });
    root.addEventListener('keydown', (event) => {
        const tab = event.target instanceof Element ? event.target.closest('[data-qe-scope-tab]') : null;
        if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const tabs = [...root.querySelectorAll('[data-qe-scope-tab]')];
        const current = tabs.indexOf(tab);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
        activeScope = tabs[next].getAttribute('data-qe-scope-tab') || 'globalHiddenGroupIds';
        render();
        // WHY: This focus target is a button, so arrow-key navigation never opens the mobile text keyboard.
        if (isDesktopAutoFocusAllowed() || tabs[next] instanceof HTMLButtonElement) tabs[next].focus({ preventScroll: true });
    });
    render();
    return render;
}
