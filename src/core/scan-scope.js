/** R24-18: a per-operation scope snapshot shared by batch readers and their UI. */
import { classifyWorldbooks, buildCharacterBindingIndex } from './classify.js';
import { getWorldNames, getSettings, getCharactersInMemory, getCharLoreEntries, saveSettings } from '../host.js';

const MODES = new Set(['all', 'nonchar', 'include', 'exclude']);
const KEYS = new Set(['search', 'dedup', 'cleanup', 'databaseGrouping', 'bulkGrouping']);
const safeId = value => typeof value === 'string' && value.length <= 160 && value.trim() === value && Boolean(value);
export function normalizeScanScope(value, fallback = { mode: 'all', groupIds: [] }) {
    if (!value || !MODES.has(value.mode)) return { mode: fallback.mode, groupIds: [...fallback.groupIds] };
    return { mode: value.mode, groupIds: [...new Set((Array.isArray(value.groupIds) ? value.groupIds : []).filter(safeId))].slice(0, 128) };
}
export function readScanScope(settings, key) {
    const legacy = settings?.entrySearchScope || '__nonchar__';
    const fallback = key === 'search'
        ? legacy === '__all__' ? { mode: 'all', groupIds: [] } : legacy === '__nonchar__' ? { mode: 'nonchar', groupIds: [] } : { mode: 'include', groupIds: [legacy] }
        : { mode: 'all', groupIds: [] };
    return normalizeScanScope(settings?.scanScopes?.[key], fallback);
}
export function storeScanScope(settings, key, scope) {
    if (!settings || !KEYS.has(key)) return;
    settings.scanScopes = { ...settings.scanScopes, [key]: normalizeScanScope(scope) };
}
export function snapshotScanScope({ worldNames = [], classification, scope }) {
    const normalized = normalizeScanScope(scope);
    const byName = classification?.byName || new Map();
    const names = [...new Set(worldNames.map(String))].filter(name => byName.has(name));
    const real = new Set(names);
    const groups = new Map((classification?.orderedSections || []).map(section => [
        section.id, (section.books || []).map(book => book.realName).filter(name => real.has(name)),
    ]));
    const result = (books, valid, reason = '') => Object.freeze({ names: Object.freeze(books), valid, reason, scope: Object.freeze({ ...normalized, groupIds: Object.freeze(normalized.groupIds) }) });
    if (normalized.mode === 'all') return result(names, names.length > 0, names.length ? '' : '当前没有可扫描的世界书');
    if (normalized.mode === 'nonchar') {
        const chosen = names.filter(name => !byName.get(name)?.isInCharGroup);
        return result(chosen, chosen.length > 0, chosen.length ? '' : '当前没有非角色世界书');
    }
    // An invalid/deleted/empty selected group must never silently broaden a scan.
    if (!normalized.groupIds.length || normalized.groupIds.some(id => !groups.has(id) || groups.get(id).length === 0)) {
        return result([], false, '所选分组为空或已失效，请重新选择扫描范围。');
    }
    const selected = new Set(normalized.groupIds.flatMap(id => groups.get(id)));
    const wanted = names.filter(name => normalized.mode === 'include' ? selected.has(name) : !selected.has(name));
    return result(wanted, wanted.length > 0, wanted.length ? '' : '当前范围没有可扫描的世界书。');
}
export function liveScanClassification(worldNames = getWorldNames(), settings = getSettings()) {
    const names = [...new Set(worldNames)];
    return classifyWorldbooks({ worldNames: names, settings, bindingMap: buildCharacterBindingIndex({
        characters: getCharactersInMemory(), charLore: getCharLoreEntries(),
        cachedCharBindings: settings?.cachedCharBindings || {}, worldNamesSet: new Set(names),
    }) });
}
export function resolveLiveScanScope(scope, worldNames = getWorldNames(), settings = getSettings()) {
    const classification = liveScanClassification(worldNames, settings);
    return { ...snapshotScanScope({ worldNames, classification, scope }), classification };
}
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
/** Small native selectors, one shared contract; no global listeners or observer. */
export function mountScanScopePicker(container, { key, settings = getSettings(), scope = readScanScope(settings,key), disabled = false, onChange = null, classification = null } = {}) {
    if (!container) return null;
    let current = normalizeScanScope(scope);
    const cls = classification || liveScanClassification(getWorldNames(), settings);
    const groups = (cls.orderedSections || []).filter(g => g.id && g.id !== '__all__');
    const missing = current.groupIds.filter(id => !groups.some(g => g.id === id));
    const groupOptions = [...groups.map(g => ({ id:g.id, name:g.name, count:g.books?.length || 0 })), ...missing.map(id=>({id,name:'已失效分组',count:0}))];
    container.innerHTML = `<div data-wbo-scan-scope style="display:flex;align-items:center;flex-wrap:wrap;gap:4px">
        <label style="flex:1 1 130px;min-width:0">扫描范围<select class="wbo-select" data-scan-mode aria-label="扫描范围">${[['all','全部分组'],['nonchar','全部非角色书'],['include','仅选定分组'],['exclude','排除指定分组']].map(([id,label])=>`<option value="${id}"${id===current.mode?' selected':''}>${label}</option>`).join('')}</select></label>
        <label data-scan-groups-label style="flex:1 1 140px;min-width:0">选择分组<select class="wbo-select" data-scan-groups multiple size="3" aria-label="选择分组">${groupOptions.map(g=>`<option value="${escapeHtml(g.id)}"${current.groupIds.includes(g.id)?' selected':''}>${escapeHtml(g.name)} (${g.count})</option>`).join('')}</select></label>
        </div>`;
    const mode = container.querySelector('[data-scan-mode]'), select = container.querySelector('[data-scan-groups]'), label = container.querySelector('[data-scan-groups-label]');
    const sync = () => { if(label) label.hidden = current.mode !== 'include' && current.mode !== 'exclude'; };
    const changed = () => {
        current = normalizeScanScope({mode:mode?.value,groupIds:[...(select?.selectedOptions || [])].map(o=>o.value)});
        sync(); storeScanScope(settings,key,current); saveSettings(); onChange?.(current);
    };
    mode?.addEventListener('change',changed); select?.addEventListener('change',changed);
    const setDisabled = value => { if(mode) mode.disabled = Boolean(value); if(select) select.disabled = Boolean(value); };
    setDisabled(disabled); sync();
    return { read:()=>current,setDisabled };
}
