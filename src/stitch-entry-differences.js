import { normalizePresetRole } from './core/core-preset-role.js';
import { normalizeTextareaNewlines } from './textarea-selection.js';

export function createDraftFromEntry(entry, kind) {
    if (!entry) return null;
    const isPreset = kind === 'preset' || entry.sourceKind === 'preset';
    const disabled = entry.disabled !== undefined
        ? Boolean(entry.disabled)
        : (entry.disable !== undefined ? Boolean(entry.disable) : entry.enabled === false);
    const title = entry.rawComment !== undefined
        ? String(entry.rawComment)
        : String(entry.title ?? entry.comment ?? entry.name ?? '');
    const originalKeys = Array.isArray(entry.keys) ? [...entry.keys] : [];
    return {
        uid: String(entry.uid ?? entry.identifier ?? ''),
        isPreset,
        title,
        content: String(entry.content ?? ''),
        enabled: !disabled,
        constant: entry.constant !== undefined ? Boolean(entry.constant) : true,
        keysText: originalKeys.join(', '),
        originalKeys,
        secondaryKeys: Array.isArray(entry.secondaryKeys) ? [...entry.secondaryKeys] : [],
        selective: typeof entry.selective === 'boolean' ? entry.selective : null,
        role: isPreset
            ? normalizePresetRole(entry.role)
            : (Number.isFinite(Number(entry.role)) ? Number(entry.role) : 0),
        position: Number.isFinite(Number(entry.position)) ? Number(entry.position) : 0,
        depth: Number.isFinite(Number(entry.depth)) ? Number(entry.depth) : 4,
        order: Number.isFinite(Number(entry.order)) ? Number(entry.order) : 100,
    };
}

const fields = [
    ['title', '标题'], ['enabled', '启用状态'], ['constant', '触发方式'], ['keysText', '关键词'],
    ['secondaryKeys', '次要关键词'], ['selective', '选择性触发'], ['role', '角色'],
    ['position', '插入位置'], ['depth', '深度'], ['order', '顺序'],
];
const worldbookFields = new Set(['constant', 'keysText', 'secondaryKeys', 'selective']);
const keywords = (draft) => draft.keysText === draft.originalKeys.join(', ')
    ? draft.originalKeys
    : String(draft.keysText ?? '').split(/[,，\n]/).map(key => key.trim()).filter(Boolean);

export function compareEntryDrafts(left, right) {
    const different = {};
    if (!left || !right) return { status: left ? 'oldOnly' : 'newOnly', fields: different, body: false };
    const bothWorldbooks = !left.isPreset && !right.isPreset;
    for (const [field, label] of fields) {
        if (!bothWorldbooks && worldbookFields.has(field)) continue;
        if (left.isPreset !== right.isPreset && (field === 'role' || field === 'position')) continue;
        let a = left[field];
        let b = right[field];
        if (field === 'title') [a, b] = [a.trim(), b.trim()];
        if (field === 'keysText') [a, b] = [keywords(left), keywords(right)];
        if (field === 'selective') {
            // WHY: The usual selective value is derived from the trigger. Count only independent flag changes.
            a = a !== null && a !== !left.constant;
            b = b !== null && b !== !right.constant;
        }
        if (Array.isArray(a) ? JSON.stringify(a) !== JSON.stringify(b) : a !== b) different[field] = label;
    }
    const body = normalizeTextareaNewlines(left.content) !== normalizeTextareaNewlines(right.content);
    return { status: body || Object.keys(different).length ? 'modified' : 'same', fields: different, body };
}

export function replacementDifferenceKind(pair) {
    if (pair?.status === 'oldOnly' || pair?.status === 'newOnly') return pair.status;
    if (!pair?.left || !pair?.right) return pair?.left ? 'oldOnly' : 'newOnly';
    const difference = pair.differences || compareEntryDrafts(
        createDraftFromEntry(pair.left), createDraftFromEntry(pair.right),
    );
    if (difference.status === 'same') return 'same';
    if (difference.body) return 'body';
    if (Object.keys(difference.fields || {}).some(field => field !== 'title')) return 'attributes';
    return 'title';
}

export function replacementDifferenceLabel(pair) {
    return ({
        body: '正文差异', attributes: '属性差异', title: '仅改标题',
        oldOnly: '仅旧卡', newOnly: '仅新卡', same: '相同',
    })[replacementDifferenceKind(pair)];
}

export function sortReplacementPairs(pairs = []) {
    const priorities = { body: 0, attributes: 1, title: 2, oldOnly: 3, newOnly: 3, same: 4 };
    return pairs.map((pair, index) => ({ pair, index, rank: priorities[replacementDifferenceKind(pair)] ?? 3 }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(({ pair }) => pair);
}

/**
 * Evaluate full entry differences (body + switches/keys/position/depth/order/role/title)
 * and sort pairs so differences always surface first: body > attributes > unique > identical.
 */
export function sortPairsForCompare(pairs = [], leftKind = 'worldbook', rightKind = 'worldbook') {
    const scored = (Array.isArray(pairs) ? pairs : []).map((pair, index) => {
        if (!pair) return { pair, index, rank: 3 };
        if (!pair.left || !pair.right) return { pair, index, rank: 2 };
        const diff = compareEntryDrafts(
            createDraftFromEntry(pair.left, leftKind),
            createDraftFromEntry(pair.right, rightKind),
        );
        if (diff.status === 'modified') {
            pair.left.stitchStatus = 'modified';
            pair.right.stitchStatus = 'modified';
            return { pair, index, rank: diff.body ? 0 : 1 };
        }
        pair.left.stitchStatus = 'same';
        pair.right.stitchStatus = 'same';
        return { pair, index, rank: 3 };
    });
    return scored.sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ pair }) => pair);
}

export const entryDifferenceLabels = Object.freeze({ modified: '有差异', oldOnly: '仅旧卡', newOnly: '仅新卡', same: '相同' });
