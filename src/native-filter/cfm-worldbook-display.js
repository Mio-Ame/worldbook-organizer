/** R24-21. Only loaded by the independent CFM gate, never the native selector gate. */
const ROW = '.cfm-row[data-res-id]';
const NAME = '.cfm-worldinfo-name-text';
const OWN_HIDDEN = 'data-wbo-cfm-hidden';
const MODE = '.cfm-multisel-active,.cfm-export-active,.cfm-res-delete-active,.cfm-edit-active,.cfm-multisel-toolbar,.cfm-export-toolbar,.cfm-res-delete-toolbar,.cfm-edit-toolbar';
const BULK_ACTION = '#cfm-res-select-all,#cfm-select-all,#cfm-export-worldinfo-btn,#cfm-res-delete-worldinfo-btn,#cfm-worldinfo-note-btn,#cfm-worldinfo-rename-btn,.cfm-multisel-toggle-worldinfo,.cfm-multisel-selectall,.cfm-export-selectall,.cfm-res-delete-selectall,.cfm-edit-selectall';
const visible = el => !el.hidden && el.style?.display !== 'none' && el.getClientRects().length > 0;
export function cfmWorldbookTitle(meta, realName) {
    if (!meta) return realName;
    const title = String(meta.primaryTitle || realName);
    return meta.subtitle && meta.subtitle !== title ? title + ' · ' + meta.subtitle : title;
}
export function mountCfmWorldbookDisplay(list, { classification, settings, onListReplaced = () => {} } = {}) {
    if (!list?.isConnected || list.id !== 'cfm-worldinfo-right-list' || settings?.cfmWorldbookDisplayEnabled !== true) return null;
    const doc = list.ownerDocument;
    const pane = list.parentElement;
    if (!pane) return null;
    const root = list.closest('#cfm-worldinfo-view') || pane;
    const lifecycle = new AbortController();
    const records = new Map();
    const style = doc.createElement('style');
    style.textContent = '#cfm-worldinfo-right-list [data-wbo-cfm-hidden="1"]{display:none}';
    doc.head.appendChild(style);
    const control = doc.createElement('button');
    control.type = 'button';
    control.className = 'wbo-cfm-display-toggle';
    control.setAttribute('data-wbo-cfm-control','1');
    control.title = '临时切换 CFM 世界书列表中的角色书显示；不会修改 CFM 配置';
    control.style.cssText = 'border-radius:999px;padding:2px 7px;font-size:11px;white-space:nowrap';
    const header = pane.querySelector('.cfm-right-header');
    if (header) header.appendChild(control); else pane.insertBefore(control,list);
    let live = { classification, settings };
    let localShow = null, showFromSettings = settings.showCharBooks !== false;
    let frame = 0, disposed = false;
    const restore = (row, record) => {
        if (record.hidden && row.getAttribute(OWN_HIDDEN) === '1') row.removeAttribute(OWN_HIDDEN);
        record.hidden = false;
        if (record.name && record.written !== null && record.name.textContent === record.written) record.name.textContent = record.original;
        record.written = null;
    };
    const reveal = () => {
        for (const [row, record] of records) restore(row,record);
        observer.takeRecords();
    };
    function repaint() {
        if (disposed) return;
        if (!list.isConnected || doc.getElementById(list.id) !== list) { dispose();onListReplaced();return; }
        const bulk = [...root.querySelectorAll(MODE)].some(visible);
        const show = localShow ?? showFromSettings;
        let count=0;
        for (const [row, record] of records) {
            if (!list.contains(row)) { restore(row,record);records.delete(row); }
        }
        for (const row of list.querySelectorAll(ROW)) {
            const name = row.getAttribute('data-res-id');
            const meta = live.classification?.byName?.get(name);
            const text = row.querySelector(NAME);
            let record = records.get(row);
            if (record && record.name !== text) { restore(row,record); records.delete(row);record=null; }
            if (!record) { record={name:text,original:text?.textContent||'',written:null,hidden:false};records.set(row,record); }
            if (bulk || !meta) { restore(row, record); continue; }
            if (text && text.children.length===0) {
                if (record.written === null || text.textContent !== record.written) record.original=text.textContent;
                const title=cfmWorldbookTitle(meta,name);
                if (text.textContent !== title) {text.textContent=title; record.written=title;}
            }
            if (!show && meta.isInCharGroup) {
                if (!row.hasAttribute(OWN_HIDDEN)) {row.setAttribute(OWN_HIDDEN,'1');record.hidden=true;}
                if (record.hidden) count++;
            } else if (record.hidden && row.getAttribute(OWN_HIDDEN)==='1') {row.removeAttribute(OWN_HIDDEN);record.hidden=false;}
        }
        const label=bulk?'角色书：批量操作暂停隐藏':show?'角色书：显示':`角色书：隐藏 ${count}`;
        if(control.textContent!==label)control.textContent=label;
        control.setAttribute('aria-pressed',String(show));
        control.disabled=bulk;
        observer.takeRecords();
    }
    const schedule=()=>{if(!disposed&&!frame)frame=requestAnimationFrame(()=>{frame=0;repaint();});};
    // W5-C report: watch only the right pane while a real CFM worldbook list is mounted.
    const observer = new MutationObserver(schedule);
    observer.observe(pane,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','hidden','style']});
    if(root!==pane) observer.observe(root,{childList:true});
    // A vendor can remove the complete view, not just rebuild the right list.
    // Only watch direct removal from its current parent, never a whole-body subtree.
    if(root.parentElement) observer.observe(root.parentElement,{childList:true});
    function preBulk(event) {
        const target=event.target;
        if(target instanceof Element && root.contains(target) && target.closest(BULK_ACTION)) {
            // CFM select-all enumerates visible rows inside the same event turn.
            // Never wait for the observer before exposing the vendor's full set.
            reveal();schedule();
        }
    }
    for(const type of ['pointerdown','mousedown','touchstart','touchend','click','keydown']) {
        doc.defaultView.addEventListener(type,preBulk,{capture:true,passive:true,signal:lifecycle.signal});
    }
    control.addEventListener('click',()=>{localShow=!(localShow??showFromSettings);repaint();},{signal:lifecycle.signal});
    function dispose(){
        if(disposed)return;disposed=true;lifecycle.abort();if(frame)cancelAnimationFrame(frame);frame=0;observer.disconnect();
        for(const [row,record] of records)restore(row,record);records.clear();control.remove();style.remove();
    }
    function update(nextClassification,nextSettings){
        if(nextSettings?.cfmWorldbookDisplayEnabled!==true){dispose();return;}
        live={classification:nextClassification,settings:nextSettings};
        const next=nextSettings.showCharBooks!==false;if(next!==showFromSettings){showFromSettings=next;localShow=null;}
        repaint();
    }
    repaint();
    return {update,dispose,list};
}
