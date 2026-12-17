/**
 * Pure, DOM-free database-entry detection shared by lazy maintenance tools,
 * dedup, replacement comparison, and entry grouping. Never import panel modules here.
 */

const STRUCTURED_EXPORT_ROLES = new Set(['main', 'row', 'header', 'wrapper_before', 'wrapper_after', 'index']);
const STRUCTURED_EXPORT_MEMORY_ROLES = new Map([
    ['main', 'custom'], ['row', 'custom'], ['header', 'custom'], ['index', 'index'],
]);

const CONTROL_PREFIXES = Object.freeze([
    'TavernDB-ACU-WrapperStart',
    'TavernDB-ACU-WrapperEnd',
    'TavernDB-ACU-MemoryStart',
    'TavernDB-ACU-MemoryEnd',
    'TavernDB-ACU-PersonsHeader',
    'TavernDB-ACU-AgentWorldbookConfig',
    'TavernDB-ACU-AgentWorldbookSnapshot',
    'TavernDB-ACU-AgentFinalGenerationGreenlights',
]);

const MEMORY_PREFIXES = Object.freeze([
    ['TavernDB-ACU-ReadableDataTable', 'custom'],
    ['TavernDB-ACU-OutlineTable', 'index'],
    ['TavernDB-ACU-ImportantPersonsIndex', 'people'],
    ['TavernDB-ACU-CustomExport', 'custom'],
]);

const SUMMARY_CUSTOM_EXPORT_PREFIX = 'TavernDB-ACU-CustomExport-纪要';
const IMPORTED_PREFIXES = Object.freeze([
    '外部导入-',
    'TavernDB-ACU-ImportedTxt-',
]);
const ISOLATION_PREFIX = /^ACU-\[[^\]\r\n]{1,96}\]-\s*/u;
const EXPORT_MARKER = /<!--\s*ACU_CUSTOM_TABLE_EXPORT_V1\s+([\s\S]*?)\s*-->/u;
const AGENT_WORLDBOOK_META_MARKERS = Object.freeze([
    '<!-- ACU_SKILL_META_START',
    '<!-- ACU_AGENT_WORLDBOOK_TAKEOVER_META_START',
]);

function startsKnownFamily(text, prefix) {
    if (!text.startsWith(prefix)) return false;
    const next = text[prefix.length];
    return next === undefined || /[\s:#_-]/u.test(next);
}

function startsNumberedFamily(text, prefix) {
    if (!text.startsWith(prefix)) return false;
    // WHY: Database-generated Chinese entry families append a numeric slot directly to the marker.
    return /^\d+(?=$|[\s:#_-])/u.test(text.slice(prefix.length));
}

function classifyExportMarker(comment) {
    const match = EXPORT_MARKER.exec(comment);
    if (!match) return null;
    let parsed;
    try {
        parsed = JSON.parse(match[1]);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || parsed.version !== 1 || parsed.kind !== 'custom_table_export'
        || !STRUCTURED_EXPORT_ROLES.has(parsed.role)
        || !['sheetKey', 'tableName', 'entryName'].every((key) => typeof parsed[key] === 'string' && parsed[key].trim())) {
        return null;
    }
    const roleCategory = STRUCTURED_EXPORT_MEMORY_ROLES.get(parsed.role);
    if (roleCategory && parsed.tableName.trim() === '纪要') return 'summary';
    return roleCategory || 'control';
}

/** Detect Agent/Skill takeover metadata appended to an entry comment. */
export function hasAgentWorldbookMeta(entry) {
    const values = typeof entry === 'string' ? [entry] : [entry?.rawComment, entry?.comment];
    return values.some((value) => typeof value === 'string'
        && AGENT_WORLDBOOK_META_MARKERS.some((marker) => value.includes(marker)));
}

/** Remove only the Agent/Skill metadata comment blocks; surrounding user text stays intact. */
export function stripAgentWorldbookMeta(comment) {
    if (typeof comment !== 'string' || !comment) return typeof comment === 'string' ? comment : '';
    const blockPattern = /<!--\s*ACU_(?:SKILL|AGENT_WORLDBOOK_TAKEOVER)_META_START\b[\s\S]*?-->/gu;
    if (!blockPattern.test(comment)) return comment;
    blockPattern.lastIndex = 0;
    const stripped = comment.replace(blockPattern, '');
    return stripped
        .replace(/[ \t]{2,}/gu, ' ')
        .replace(/[ \t]+\r?\n/gu, '\n')
        .replace(/\n{3,}/gu, '\n\n')
        .replace(/[ \t]+$/u, '')
        .trim();
}

/** Classify only explicit saved-entry markers; never inspect body text, keys, or generated prompt data. */
export function classifyDatabaseEntry(entry) {
    // Agent-takeover metadata is an original card entry; never move it into a database-only group.
    if (hasAgentWorldbookMeta(entry)) return null;
    let comment = String(entry?.rawComment ?? entry?.comment ?? '').trim();
    if (!comment) return null;

    const isolation = ISOLATION_PREFIX.exec(comment);
    if (isolation) comment = comment.slice(isolation[0].length).trimStart();

    const markedCategory = classifyExportMarker(comment);
    if (markedCategory) return markedCategory;

    if (CONTROL_PREFIXES.some((prefix) => startsKnownFamily(comment, prefix))) return 'control';
    if (IMPORTED_PREFIXES.some((prefix) => comment.startsWith(prefix))) return 'imported';
    if (startsKnownFamily(comment, SUMMARY_CUSTOM_EXPORT_PREFIX) || startsNumberedFamily(comment, SUMMARY_CUSTOM_EXPORT_PREFIX)) {
        return 'summary';
    }
    for (const [prefix, category] of MEMORY_PREFIXES) {
        if (startsKnownFamily(comment, prefix)) return category;
    }

    // WHY: database users who keep data isolation disabled still expose these default Chinese families.
    if (startsKnownFamily(comment, '重要人物条目') || startsNumberedFamily(comment, '重要人物条目')) return 'people';
    if (startsKnownFamily(comment, '总结条目') || startsNumberedFamily(comment, '总结条目')
        || startsKnownFamily(comment, '小总结条目') || startsNumberedFamily(comment, '小总结条目')) return 'summary';
    return null;
}

/**
 * Cleanup policy: default ('default') entries are preselected; imported TXT entries
 * ('imported') require an explicit opt-in; Agent metadata entries are never deleted.
 */
export function classifyDatabaseCleanupEntry(entry) {
    if (hasAgentWorldbookMeta(entry)) return null;
    const category = classifyDatabaseEntry(entry);
    if (category === 'imported') return 'imported';
    if (category) return 'default';
    const comment = String(entry?.rawComment ?? entry?.comment ?? '').trim();
    if (!comment) return null;
    if (comment.startsWith('TavernDB-ACU-') || ISOLATION_PREFIX.test(comment)) return 'default';
    return null;
}

/** Entries skipped when comparing replacement cards: DB projections/control, but never imported TXT. */
export function isReplacementDatabaseProjection(entry) {
    const category = classifyDatabaseEntry(entry);
    return Boolean(category) && category !== 'imported';
}

/**
 * True only for a worldbook whose valid entries are all database-managed markers:
 * at least one valid entry, no ordinary lore, and no Agent/Skill takeover entry.
 */
export function isDedicatedDatabaseWorldbookPayload(payload) {
    const entries = payload?.entries;
    if (!entries || typeof entries !== 'object') return false;
    const list = Array.isArray(entries) ? entries : Object.values(entries);
    let validCount = 0;
    for (const entry of list) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length === 0) continue;
        validCount += 1;
        if (hasAgentWorldbookMeta(entry) || !classifyDatabaseEntry(entry)) return false;
    }
    return validCount > 0;
}
