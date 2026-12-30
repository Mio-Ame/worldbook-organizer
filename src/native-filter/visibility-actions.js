import { getEffectiveHiddenGroupIds } from '../core/settings.js';

const action = (id, label) => `<button type="button" class="wbo-btn wbo-ext-footer-btn" data-ext-action="${id}" hidden>${label}</button>`;
export const managementHeader = `<div class="wbo-ext-manage-head" hidden>
    <button type="button" data-ext-action="back" title="返回" aria-label="返回"><svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M11 3L5 9l6 6"/></svg></button>
    <strong>管理显隐</strong>
    <button type="button" class="wbo-btn wbo-ext-footer-btn" role="switch" data-ext-action="follow">跟随全局<span class="wbo-mini-switch" aria-hidden="true"></span></button>
</div>`;
export const managementFooter = action('invert', '反选') + action('copy', '同步')
    + action('undo', '撤销') + '<span class="wbo-ext-feedback" role="status" aria-live="polite"></span>';

// One short-lived undo ticket, owned by the open popover. A later write invalidates it.
export function visibilityActions(popover, role, settings, commit, signal) {
    const target = role === 'editor' ? 'global' : 'editor';
    const destination = target === 'global' ? '全局' : '编辑';
    const control = key => popover.querySelector('[data-ext-action="' + key + '"]');
    const info = popover.querySelector('.wbo-ext-feedback');
    const follow = control('follow'), invert = control('invert'), copy = control('copy'), undo = control('undo');
    let timer, pending, ticket;
    const snapshot = scope => JSON.stringify([getEffectiveHiddenGroupIds(settings(), scope),
        settings()[scope === 'global' ? 'externalGlobalGroupId' : 'externalEditorGroupId']]);
    function reset() {
        clearTimeout(timer);
        ticket = pending = null;
        undo.hidden = true;
        info.textContent = '';
        copy.textContent = '同步到' + destination;
    }
    signal.addEventListener('abort', reset, {once:true});
    reset();
    function paint(managing) {
        const linked = !!settings().editorHiddenGroupsFollowGlobal;
        popover.querySelector('.wbo-ext-manage-head').hidden = !managing;
        follow.hidden = role !== 'editor';
        follow.setAttribute('aria-checked', String(linked));
        follow.querySelector('.wbo-mini-switch').classList.toggle('is-on', linked);
        copy.hidden = invert.hidden = !managing;
        copy.disabled = linked;
        invert.disabled = role === 'editor' && linked;
    }
    function run(command, ids) {
        if (command === 'follow' && role === 'editor') {
            reset();
            commit({type:'follow', enabled: !settings().editorHiddenGroupsFollowGlobal});
            return;
        }
        if (command === 'undo') {
            const prev = ticket;
            reset();
            if (!prev || snapshot(prev.scope) !== prev.after || settings().editorHiddenGroupsFollowGlobal !== prev.follow) {
                info.textContent = '设置已变化，未覆盖';
                return;
            }
            const [list, active] = JSON.parse(prev.before);
            commit({type:'replace', scope:prev.scope, ids:list, restore:{active}});
            info.textContent = '已撤销';
            timer = setTimeout(reset, 5000);
            return;
        }
        const copying = command === 'copy';
        const scope = copying ? target : role;
        const before = snapshot(scope);
        const linked = settings().editorHiddenGroupsFollowGlobal;
        if (linked && (copying || role === 'editor')) return;
        if (copying && (pending?.to !== before || pending?.from !== snapshot(role))) {
            reset();
            pending = {to:before, from:snapshot(role)};
            copy.textContent = '确认覆盖' + destination;
            info.textContent = '将替换' + destination + '侧的显隐设置';
            timer = setTimeout(reset, 5000);
            return;
        }
        reset();
        const changed = commit({type:command, scope, ids});
        info.textContent = changed ? (copying ? '已同步到' + destination : '已反选') : '设置无变化';
        if (changed) {
            ticket = {scope, before, after:snapshot(scope), follow:linked};
            undo.hidden = false;
        }
        timer = setTimeout(reset, 5000);
    }
    return {paint, run, reset};
}
