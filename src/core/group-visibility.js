import { SPECIAL_GROUPS } from './primitives.js';
import { getEffectiveHiddenGroupIds, setCharBooksExcluded, syncCharBooksVisibilityFromExclusions } from './settings.js';

const scopes = ['global', 'editor'];
const keyOf = scope => scope + 'HiddenGroupIds';
const same = (a, b) => a.size === b.size && [...a].every(id => b.has(id));

// One synchronous transaction on the caller's settings. Saving and rendering belong to the caller.
export function writeGroupVisibility(settings, action) {
    const scope = scopes.find(s => action.scope === s || action.scope === keyOf(s));
    const before = scopes.map(s => new Set(getEffectiveHiddenGroupIds(settings, s)));
    const following = settings.editorHiddenGroupsFollowGlobal === true;
    const result = { changedScopes: [], effectiveExcludedChanged: false, fallbackActiveGroups: {} };
    const { type, id, excluded } = action;
    if (type === 'follow') {
        if (following === action.enabled) return result;
        settings.editorHiddenGroupsFollowGlobal = action.enabled;
        result.changedScopes.push('editor');
    } else {
        // WHY: following only borrows the global list. Never overwrite the editor recovery snapshot.
        if (!scope || (following && (scope === 'editor' || type === 'copy'))) return result;
        const target = scope === 'global' ? 0 : 1;
        const next = new Set(before[target]);
        const set = (gid, hide) => hide ? next.add(gid) : next.delete(gid);
        if (type === 'shared-character' || (type === 'legacy-toggle' && id === SPECIAL_GROUPS.CHARACTER)) {
            setCharBooksExcluded(settings, excluded ?? !next.has(SPECIAL_GROUPS.CHARACTER));
        } else {
            switch (type) {
                case 'legacy-toggle':
                case 'toggle': set(id, excluded ?? !next.has(id)); break;
                case 'invert':
                case 'select-all':
                case 'clear':
                case 'char-only':
                case 'copy':
                case 'replace': {
                    const ids = type === 'copy' ? before[1-target] : type === 'char-only' ? [SPECIAL_GROUPS.CHARACTER]
                        : type === 'clear' ? [] : action.ids;
                    next.clear();
                    for (const gid of ids) if (type !== 'invert' || !before[target].has(gid)) next.add(gid);
                    break;
                }
                default: return result;
            }
            if (same(next, before[target])) return result;
            settings[keyOf(scope)] = [...next];
        }
    }

    for (const [i, side] of scopes.entries()) {
        const after = new Set(getEffectiveHiddenGroupIds(settings, side));
        if (same(before[i], after)) continue;
        result.effectiveExcludedChanged = true;
        if (!result.changedScopes.includes(side)) result.changedScopes.push(side);
        const key = side === 'global' ? 'externalGlobalGroupId' : 'externalEditorGroupId';
        const active = action.active?.[side] ?? settings[key];
        if (type === 'replace' && scope === side && action.restore) {
            settings[key] = action.restore.active;
        } else if (after.has(active) && !before[i].has(active)) {
            result.fallbackActiveGroups[side] = settings[key] = SPECIAL_GROUPS.ALL;
        }
    }
    if (result.changedScopes.length) syncCharBooksVisibilityFromExclusions(settings);
    return result;
}
