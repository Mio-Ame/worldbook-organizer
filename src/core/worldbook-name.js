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

const ST_CREATE_DATE_RE = /(\d{4})-(\d{1,2})-(\d{1,2})\s*@\s*(\d{1,2})h\s*(\d{1,2})m(?:.*?(\d{1,2})s)?/;

function parseRawTimestamp(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) && value > 0 ? value : null;
    }
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    if (/^\d{10,16}$/.test(raw)) {
        const num = Number(raw);
        return Number.isFinite(num) && num > 0 ? num : null;
    }
    const stMatch = ST_CREATE_DATE_RE.exec(raw);
    if (stMatch) {
        const year = Number(stMatch[1]);
        const month = Number(stMatch[2]) - 1;
        const day = Number(stMatch[3]);
        const hour = Number(stMatch[4]);
        const minute = Number(stMatch[5]);
        const second = Number(stMatch[6] || 0);
        const ms = new Date(year, month, day, hour, minute, second).getTime();
        return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Extract the local import/creation timestamp (epoch ms) from a SillyTavern character object.
 * Prefers `date_added` (available on both shallow and full cards) and falls back to `create_date`.
 *
 * @param {any} ch
 * @returns {number | null}
 */
export function parseCharacterImportTimestamp(ch) {
    if (!ch || typeof ch !== 'object') return null;
    return parseRawTimestamp(ch.date_added)
        ?? parseRawTimestamp(ch.create_date)
        ?? parseRawTimestamp(ch.data?.create_date)
        ?? null;
}

/**
 * Format a compact human-readable local import time label for distinguishing same-name cards.
 *
 * @param {any} ch
 * @param {number} [now=Date.now()]
 * @returns {string}
 */
export function formatCharacterImportTime(ch, now = Date.now()) {
    const ms = parseCharacterImportTimestamp(ch);
    if (!ms) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const pad2 = (n) => String(n).padStart(2, '0');
    const nowYear = new Date(now).getFullYear();
    const monthDay = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return d.getFullYear() === nowYear
        ? `${monthDay} ${time} 导入`
        : `${d.getFullYear()}-${monthDay} ${time} 导入`;
}
