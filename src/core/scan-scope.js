/** R24-18: a per-operation scope snapshot shared by batch readers and their UI. */
import { classifyWorldbooks, buildCharacterBindingIndex } from './classify.js';
import { getWorldNames, getSettings, getCharactersInMemory, getCharLoreEntries } from '../host.js';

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
