const AGENT_WORLDBOOK_META_MARKERS = Object.freeze([
    '<!-- ACU_SKILL_META_START',
    '<!-- ACU_AGENT_WORLDBOOK_TAKEOVER_META_START',
]);

/** Agent-takeover metadata belongs to the original character card and must keep its comment intact. */
export function hasAgentWorldbookMeta(entry) {
    return [entry?.rawComment, entry?.comment].some((value) => typeof value === 'string'
        && AGENT_WORLDBOOK_META_MARKERS.some((marker) => value.includes(marker)));
}
