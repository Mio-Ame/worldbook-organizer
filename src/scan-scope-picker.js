import { getSettings, getWorldNames, saveSettings } from './host.js';
import { liveScanClassification, normalizeScanScope, readScanScope, storeScanScope } from './core/scan-scope.js';
import { createSharedThemeObserver } from './core/theme-observer.js';
import { mountAnchoredPortal } from './anchored-popover.js';
import { registerOpenPopover } from './panel-window.js';

const MODES = [['all','全部世界书'],['nonchar','全部非角色书'],['include','仅选中分组'],['exclude','排除指定分组']];
const needsGroups = mode => mode === 'include' || mode === 'exclude';
const MAX_GROUPS = 128;
const sameScope = (a,b) => a.mode === b.mode && a.groupIds.length === b.groupIds.length && a.groupIds.every(id => b.groupIds.includes(id));

/** One draft per picker. No persisted mutation until an explicit commit. */
export function mountScanScopePicker(container, {
    key, settings = getSettings(), scope = readScanScope(settings,key), disabled = false,
    onChange = null, classification = null, signal, ownerSignal = signal, ownerIsCurrent = () => true,
} = {}) {
    if (!container || ownerSignal?.aborted) return null;
    const doc = container.ownerDocument || document;
    const owner = () => container.closest('.wbo-modal, .weg-modal, .weg-submodal-card') || container;
    const events = new AbortController();
    let current = normalizeScanScope(scope), opened = null, disposed = false, blocked = Boolean(disabled);
    const getGroups = () => {
        const cls = (typeof classification === 'function' ? classification() : classification) || liveScanClassification(getWorldNames(), settings);
        const live = new Map((cls.orderedSections || []).filter(g => g.id && g.id !== '__all__').map(g => [
            g.id, {id:g.id,name:String(g.name || g.id),count:g.books?.length || 0},
        ]));
        for (const id of current.groupIds) if (!live.has(id)) live.set(id,{id,name:'已失效分组',count:0,missing:true});
        return [...live.values()];
    };
    const bar = doc.createElement('div');
    bar.className = 'wbo-scan-scope-bar'; bar.dataset.wboScanScope = '';
    bar.innerHTML = '<select class="wbo-select wbo-scan-mode" data-scan-mode aria-label="扫描范围"></select><button type="button" class="wbo-btn wbo-scan-group-trigger" data-scan-groups aria-label="选择分组" aria-haspopup="dialog" aria-expanded="false"></button>';
    const mode = bar.querySelector('[data-scan-mode]'), trigger = bar.querySelector('[data-scan-groups]');
    for(const [id,label] of MODES){const option=doc.createElement('option');option.value=id;option.textContent=label;mode.appendChild(option);}
    container.textContent=""; container.appendChild(bar);
    function sync() {
        mode.value = current.mode;
        trigger.hidden = !needsGroups(current.mode);
        const namesById = current.groupIds.length ? new Map(getGroups().map(g=>[g.id,g.name])) : new Map();
        const names = current.groupIds.map(id => namesById.get(id) || '已失效分组');
        trigger.textContent = names.length ? '已选 '+names.length+' 组 · '+names.join('、') : '选择分组';
        trigger.title = names.join('、') || '选择分组';
        mode.disabled = trigger.disabled = blocked;
    }
    function commit(next) {
        if (disposed || blocked || !container.isConnected || !ownerIsCurrent()) { sync(); return; }
        const normalized = normalizeScanScope(next);
        if (sameScope(current,normalized)) { sync(); return; }
        current = normalized;
        sync(); storeScanScope(settings,key,current); saveSettings(); onChange?.(normalizeScanScope(current));
    }
    function open(draftMode = current.mode) {
        if (blocked || disposed || !ownerIsCurrent() || !needsGroups(draftMode)) return;
        opened?.finish(false);
        const groups = getGroups(), draft = new Set(current.groupIds);
        const portal = doc.createElement('div');
        portal.className = 'wbo-modal wbo-vis-popover wbo-portal-popover wbo-scan-scope-portal';
        portal.dataset.scanScopePortal = key;
        portal.setAttribute('role','dialog'); portal.setAttribute('aria-label','选择扫描分组');
        portal.innerHTML = '<input type="search" class="wbo-input" data-scan-group-search placeholder="搜索分组" aria-label="搜索分组" autocomplete="off"><div class="wbo-scan-group-actions"><button type="button" class="wbo-btn" data-scan-select-all>全选</button><button type="button" class="wbo-btn" data-scan-clear>清空</button><span role="status" data-scan-group-count></span></div><div class="wbo-scan-group-list" data-scan-group-list></div><button type="button" class="wbo-btn wbo-btn-primary" data-scan-done>完成</button>';
        const search = portal.querySelector('[data-scan-group-search]'), list = portal.querySelector('[data-scan-group-list]');
        const count = portal.querySelector('[data-scan-group-count]');
        const local = new AbortController(), options = { signal: local.signal };
        let handle, unregister = () => {}, composing = false, closed = false;
        // Exact existing observer pool; opened only while a portal exists.
        const alive = () => container.isConnected && ownerIsCurrent() && !owner().hidden && owner().getClientRects().length > 0 && trigger.getClientRects().length > 0;
        const watcher = createSharedThemeObserver(() => { if (!container.isConnected || !ownerIsCurrent()) dispose(); else if (!alive()) finish(false); },doc);
        function finish(accept) {
            if (closed) return;
            closed = true; opened = null;
            local.abort(); watcher.disconnect(); unregister(); handle?.close();
            trigger.setAttribute('aria-expanded','false');
            if (accept && alive()) commit({mode:draftMode,groupIds:[...draft]});
            else sync();
        }
        const visible = () => groups.filter(g=>g.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()));
        function paintCount() {
            count.textContent = draft.size+' / '+MAX_GROUPS;
            for (const box of list.querySelectorAll('input')) {
                box.checked = draft.has(box.value);
                box.disabled = !box.checked && draft.size >= MAX_GROUPS;
            }
        }
        function paintList() {
            list.replaceChildren(...visible().map(g=>{
                const row = doc.createElement('label'); row.className = 'wbo-check-line wbo-scan-group-row';
                const box = doc.createElement('input'); box.type='checkbox'; box.value=g.id;
                const name = doc.createElement('span'); name.textContent=g.name; name.title=g.name;
                const size = doc.createElement('small'); size.textContent=g.missing?'已失效':g.count+' 本';
                row.append(box,name,size); return row;
            }));
            paintCount();
        }
        function outside(event) {
            const target = event.target;
            if (portal.contains(target) || trigger.contains(target) || mode.contains(target)) return;
            // Closing/replacing a parent or changing to another book is cancellation, not confirmation.
            const close = target?.closest?.('.wbo-modal-close, [data-dedup-close], [data-weg-sub-close], #weg-detect-back, [data-weg-close], [data-wbo-close], .weg-modal-close');
            const otherOwner=target?.closest?.('.wbo-modal, .weg-modal, .weg-submodal-card');
            finish(!close && (!otherOwner || otherOwner===owner() || owner().contains(otherOwner)));
        }
        doc.addEventListener('click',outside,{capture:true,...options});
        doc.addEventListener('keydown',event=>{
            if(event.key==='Escape' && !event.isComposing && !composing){
                event.preventDefault(); event.stopImmediatePropagation(); finish(false);
                trigger.focus?.({preventScroll:true});
            }
        },{capture:true,...options});
        doc.addEventListener('visibilitychange',()=>{if(doc.hidden)finish(false);},options);
        doc.defaultView.addEventListener('pagehide',()=>finish(false),options);
        search.addEventListener('compositionstart',()=>{composing=true;},options);
        search.addEventListener('compositionend',()=>{composing=false;paintList();},options);
        search.addEventListener('input',()=>{if(!composing)paintList();},options);
        list.addEventListener('change',event=>{
            const box=event.target;
            if (!box.matches('input[type="checkbox"]')) return;
            if (box.checked && draft.size<MAX_GROUPS) draft.add(box.value);
            if (!box.checked) draft.delete(box.value);
            paintCount();
        },options);
        portal.querySelector('[data-scan-select-all]').addEventListener('click',()=>{
            for(const g of visible()) if(draft.size<MAX_GROUPS && !g.missing) draft.add(g.id);
            paintCount();
        },options);
        portal.querySelector('[data-scan-clear]').addEventListener('click',()=>{draft.clear();paintCount();},options);
        portal.querySelector('[data-scan-done]').addEventListener('click',()=>finish(true),options);
        paintList();
        handle = mountAnchoredPortal({id:'scan-scope-'+key,portal,anchor:trigger,width:300,maxHeight:320,
            applyTheme:true,applyFont:true,fontSource:owner(),registerPopover:false,closeOnEscape:false,
            manageAriaExpanded:true,onDismiss:()=>finish(false)});
        unregister=registerOpenPopover({id:'scan-scope-'+key,managedOutsideClose:true,close:()=>finish(false)});
        watcher.observe(doc.body,{childList:true,subtree:true});
        watcher.observe(owner(),{attributes:true,attributeFilter:['hidden','class','style']});
        opened={finish,reposition:handle.reposition};
    }
    mode.addEventListener('change',()=>{
        const next=mode.value; opened?.finish(false);
        if(!MODES.some(([id])=>id===next)){sync();return;}
        if(needsGroups(next)) { mode.value=next; trigger.hidden=false; open(next); }
        else commit({mode:next,groupIds:current.groupIds});
    },{signal:events.signal});
    trigger.addEventListener('click',()=>{ if(opened) opened.finish(true); else open(mode.value); },{signal:events.signal});
    function dispose() {
        if(disposed)return;
        disposed=true; opened?.finish(false); events.abort(); ownerSignal?.removeEventListener('abort',dispose);
        bar.remove();
    }
    ownerSignal?.addEventListener('abort',dispose,{once:true});
    sync();
    return {read:()=>normalizeScanScope(current),setDisabled(value){blocked=Boolean(value);if(blocked)opened?.finish(false);if(opened)opened.reposition();else sync();},dispose};
}

