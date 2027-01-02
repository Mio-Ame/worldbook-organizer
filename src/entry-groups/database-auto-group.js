import {
    classifyDatabaseEntry, hasAgentWorldbookMeta, stripAgentWorldbookMeta,
} from '../database-entry-detect.js';

export { classifyDatabaseEntry, hasAgentWorldbookMeta, stripAgentWorldbookMeta };

const DATABASE_GROUPS = Object.freeze([
    { id: 'db-summary', name: '【数据库】纪要与总结', category: 'summary' },
    { id: 'db-people', name: '【数据库】人物', category: 'people' },
    { id: 'db-index', name: '【数据库】索引', category: 'index' },
    { id: 'db-custom', name: '【数据库】自定义表格', category: 'custom' },
    { id: 'db-imported', name: '【数据库】外部导入', category: 'imported' },
    { id: 'db-control', name: '【数据库】控制项', category: 'control' },
]);

// R62: a saved manual assignment overrides memory grouping, never a control marker.
export function isReadOnlyDatabaseEntry(entry, assignments = {}, category = classifyDatabaseEntry(entry)) {
    const uid = String(entry?.uid ?? '').trim();
    return Boolean(category && (category === 'control' || !assignments
        || !Object.hasOwn(assignments, uid) || !assignments[uid]));
}

export async function toggleDatabaseReader(button, read) {
    const previous = button.parentElement.querySelector('[data-weg-read-body]');
    button.setAttribute('aria-expanded', String(!previous));
    if (previous) return previous.remove();
    const body = document.createElement('div');
    body.dataset.wegReadBody = '';
    body.className = 'wbo-es-entry-body-scroll';
    body.style.gridColumn = '1 / -1';
    body.style.whiteSpace = 'pre-wrap';
    body.style.overflowWrap = 'anywhere';
    body.textContent = '正在读取条目...';
    button.parentElement.append(body);
    const result = await read(button.dataset.wegReadUid).catch(() => null);
    if (body.isConnected) body.textContent = result?.ok ? result.entry?.content || '正文为空' : '读取失败';
}

/** Build view-only groups. Stable IDs are display keys and are never persisted. */
export function deriveDatabaseSections(entries, assignments = {}) {
    const byCategory = new Map(DATABASE_GROUPS.map(({ category }) => [category, []]));
    const readOnlyUids = new Set();
    const seenUids = new Set();
    let classifiedCount = 0;
    let controlCount = 0;

    for (const entry of Array.isArray(entries) ? entries : []) {
        const uid = String(entry?.uid ?? '').trim();
        if (!uid || seenUids.has(uid)) continue;
        const category = classifyDatabaseEntry(entry);
        if (!isReadOnlyDatabaseEntry(entry, assignments, category)) continue;
        seenUids.add(uid);

        if (category === 'control') {
            byCategory.get('control').push(entry);
            readOnlyUids.add(uid);
            controlCount += 1;
            continue;
        }

        byCategory.get(category).push(entry);
        readOnlyUids.add(uid);
        classifiedCount += 1;
    }

    const sections = DATABASE_GROUPS
        .map(({ id, name, category }) => ({ id, name, category, entries: byCategory.get(category) }))
        .filter(({ entries: rows }) => rows.length > 0);

    return { sections, readOnlyUids, classifiedCount, controlCount };
}

/** Keep view-derived memory and control rows out of every bulk host toggle plan. */
export function filterDatabaseTogglePlan(plan, summaries, assignments = {}, { enabled = true } = {}) {
    if (!enabled || !(plan instanceof Map)) return plan;
    const { readOnlyUids } = deriveDatabaseSections(summaries, assignments);
    return new Map([...plan].filter(([uid]) => !readOnlyUids.has(String(uid))));
}

export function filterDatabaseMovableUids(uids, summaries, assignments = {}, { enabled = true } = {}) {
    const liveUids = new Set((Array.isArray(summaries) ? summaries : [])
        .map((entry) => String(entry?.uid ?? '').trim()).filter(Boolean));
    const readOnlyUids = enabled ? deriveDatabaseSections(summaries, assignments).readOnlyUids : new Set();
    const seen = new Set();
    return (Array.isArray(uids) ? uids : []).map((uid) => String(uid ?? '').trim())
        .filter((uid) => uid && !seen.has(uid) && liveUids.has(uid) && !readOnlyUids.has(uid) && seen.add(uid));
}

export function filterDatabaseGroupProposals(proposals, summaries, assignments = {}, { enabled = true, onlyUngrouped = false } = {}) {
    if (!Array.isArray(proposals)) return [];
    const entryByUid = new Map((Array.isArray(summaries) ? summaries : [])
        .map((entry) => [String(entry?.uid ?? '').trim(), entry]));
    return proposals.map((proposal) => {
        let uids = filterDatabaseMovableUids(proposal?.uids, summaries, assignments, { enabled });
        // WHY: Agent takeover metadata must stay in its original group; bulk regrouping proposals skip it.
        uids = uids.filter((uid) => !hasAgentWorldbookMeta(entryByUid.get(uid)));
        if (enabled) {
            // WHY: A hand-assigned database memory row belongs to its saved group even when a stale preview can still name it.
            uids = uids.filter((uid) => !assignments?.[uid] || !classifyDatabaseEntry(entryByUid.get(uid)));
        }
        return {
            ...proposal,
            uids: onlyUngrouped ? uids.filter((uid) => !Object.hasOwn(assignments || {}, uid) || !assignments[uid]) : uids,
        };
    }).filter((proposal) => proposal.uids.length > 0);
}

/** Keep readonly generated entries at their existing absolute slots during an ordinary row reorder. */
export function preserveDatabaseReadonlySlots(currentUids, proposedUids, readOnlyUids) {
    if (!Array.isArray(proposedUids) || proposedUids.length === 0 || !(readOnlyUids instanceof Set) || !readOnlyUids.size) {
        return proposedUids;
    }
    const movable = proposedUids.filter((uid) => !readOnlyUids.has(String(uid)));
    let cursor = 0;
    return currentUids.map((uid) => readOnlyUids.has(String(uid)) ? uid : (movable[cursor++] ?? uid));
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/gu, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[char]);
}

/** Render a view-only section without the selectors used by writable group or entry handlers. */
export function renderDatabaseSectionHtml(section, { collapsed = false, entries = section?.entries || [], limit = 60 } = {}) {
    if (!section || !Array.isArray(entries) || entries.length === 0) return '';
    const visible = entries.slice(0, Math.max(0, limit));
    const isDisabled = (entry) => entry?.disabled === undefined ? Boolean(entry?.disable) : Boolean(entry.disabled);
    const activeConstantCount = entries.filter((entry) => entry?.constant === true && !isDisabled(entry)).length;
    const hasConstantLight = activeConstantCount > 0;
    const hasGreenLight = entries.some((entry) => entry?.constant === false);
    const summaryActivationHtml = section.category === 'summary' && hasConstantLight && hasGreenLight
        ? `<span class="weg-db-derived-active">本轮激活 ${activeConstantCount}/${entries.length}</span>`
        : '';
    const rowsHtml = visible.map((entry) => {
        const title = String(entry?.title ?? entry?.rawComment ?? '').trim() || '未命名条目';
        const keys = Array.isArray(entry?.keys) ? entry.keys.filter(Boolean).join(' · ') : '';
        const agentMetaHtml = hasAgentWorldbookMeta(entry)
            ? '<span class="weg-agent-takeover-badge">Agent 接管</span>'
            : '';
        return `<article class="weg-db-derived-row" data-weg-readonly="true" aria-readonly="true">
            <button type="button" class="weg-db-derived-title weg-btn-subtle" data-weg-read-uid="${escapeHtml(entry.uid)}" aria-expanded="false">${escapeHtml(title)}</button>
            ${keys ? `<span class="weg-db-derived-keys">${escapeHtml(keys)}</span>` : ''}
            ${agentMetaHtml}
        </article>`;
    }).join('');
    return `<section class="weg-db-derived-card" data-weg-db-group="${escapeHtml(section.id)}">
        <button type="button" class="weg-db-derived-header" data-weg-db-collapse="${escapeHtml(section.id)}" aria-expanded="${collapsed ? 'false' : 'true'}">
            <i class="fa-solid fa-chevron-${collapsed ? 'right' : 'down'} weg-chevron" aria-hidden="true"></i>
            <span class="weg-db-derived-name">${escapeHtml(section.name)}</span>
            <span class="weg-db-derived-count">${entries.length}</span>
            <span class="weg-db-derived-meta">
                ${summaryActivationHtml}
                <span class="weg-db-derived-lock">只读视图</span>
            </span>
        </button>
        ${collapsed ? '' : `<div class="weg-db-derived-list">${rowsHtml}</div>`}
    </section>`;
}
