/**
 * Pure worldbook naming helpers for non-overwriting imports.
 */

const SUFFIX_RE = /^(.*?)\s*\((\d+)\)$/;

/**
 * Resolve a unique worldbook name against `existingNames`.
 * Appends ` (1)` or increments an existing trailing ` (N)` suffix when conflicted.
 *
 * @param {string} baseName
 * @param {Iterable<string> | null | undefined} existingNames
 * @returns {string}
 */
export function resolveUniqueWorldbookName(baseName, existingNames) {
    const clean = String(baseName ?? '').trim();
    if (!clean) return '';

    const existing = new Set();
    if (existingNames && typeof existingNames[Symbol.iterator] === 'function') {
        for (const item of existingNames) {
            const name = String(item ?? '').trim();
            if (name) existing.add(name);
        }
    }
    if (!existing.has(clean)) return clean;

    const match = SUFFIX_RE.exec(clean);
    let stem = clean;
    let nextNum = 1;
    if (match) {
        const parsedStem = match[1].trim();
        const parsedNum = Number.parseInt(match[2], 10);
        if (parsedStem && Number.isSafeInteger(parsedNum) && parsedNum >= 0) {
            stem = parsedStem;
            nextNum = parsedNum + 1;
        }
    }

    let candidate = `${stem} (${nextNum})`;
    while (existing.has(candidate)) {
        nextNum += 1;
        candidate = `${stem} (${nextNum})`;
    }
    return candidate;
}

/**
 * Extract a worldbook display/file base name from a `.json` file name.
 * Non-`.json` files return `''`.
 *
 * @param {string} fileName
 * @returns {string}
 */
export function extractWorldbookJsonBaseName(fileName) {
    const raw = String(fileName ?? '').trim();
    if (!/\.json$/i.test(raw)) return '';
    return raw.replace(/\.json$/i, '').trim();
}
