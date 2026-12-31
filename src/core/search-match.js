/**
 * Shared case-insensitive whitespace multi-term AND matcher (R18 C-3 / C-4, Req 66).
 *
 * Splits `query` on whitespace into non-empty lowercase tokens and returns true
 * iff every token appears in `haystack` (case-insensitive).
 * Empty or whitespace-only queries always match.
 *
 * @param {string | null | undefined} haystack
 * @param {string | null | undefined} query
 * @returns {boolean}
 */
export function matchesSearchTerms(haystack, query) {
    const q = String(query ?? '').trim().toLowerCase();
    if (!q) return true;
    const hay = String(haystack ?? '').toLowerCase();
    if (!hay) return false;
    const tokens = q.split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i += 1) {
        if (!hay.includes(tokens[i])) return false;
    }
    return true;
}
