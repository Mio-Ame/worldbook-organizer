/**
 * Pure worldbook naming helpers for non-overwriting imports.
 */

const SUFFIX_RE = /^(.*?)\s*\((\d+)\)$/;
const IMPORT_SUFFIX_MODES = new Set(['number', 'date', 'custom']);

/**
 * Strip filesystem-unsafe characters and bound custom import suffix length.
 *
 * @param {any} raw
 * @returns {string}
 */
export function sanitizeWorldbookSuffix(raw) {
    return String(raw ?? '')
        .replace(/[\\/:*?"<>|\r\n\t]+/g, '')
        .trim()
        .slice(0, 24);
}

/**
 * Compact `MM-DD` local date suffix used when `suffixMode === 'date'`.
 *
 * @param {number} [now=Date.now()]
 * @returns {string}
 */
export function formatImportDateSuffix(now = Date.now()) {
    const ms = Number.isFinite(now) ? now : Date.now();
    const d = new Date(ms);
    const pad2 = (n) => String(n).padStart(2, '0');
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Extract normalized suffix options from settings objects.
 *
 * @param {Record<string, any> | null | undefined} settings
 * @returns {{ suffixMode: 'number' | 'date' | 'custom', customSuffix: string }}
 */
export function normalizeSuffixOptionsFromSettings(settings) {
    const rawMode = settings?.protectWorldbookImportSuffixMode;
    const suffixMode = IMPORT_SUFFIX_MODES.has(rawMode) ? rawMode : 'number';
    const customSuffix = sanitizeWorldbookSuffix(settings?.protectWorldbookImportCustomSuffix);
    return { suffixMode, customSuffix };
}

const INVALID_WORLDBOOK_NAME_RE = /[\\/:*?"<>|\x00-\x1f\x7f]/;
const WINDOWS_RESERVED_DEVICE_STEM_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/i;

/** Windows reserves these device names even when followed by an extension. */
export function isReservedWindowsDeviceName(rawName) {
    const firstComponent = String(rawName ?? '').trim().split('.', 1)[0].replace(/[ .]+$/g, '');
    return WINDOWS_RESERVED_DEVICE_STEM_RE.test(firstComponent);
}

/**
 * Validate a user-entered worldbook filename against filesystem & traversal constraints.
 *
 * @param {any} rawName
 * @returns {{ ok: boolean, clean: string, error: string }}
 */
export function validateWorldbookFileName(rawName) {
    const clean = String(rawName ?? '').trim();
    if (!clean) {
        return { ok: false, clean: '', error: '世界书名称不能为空' };
    }
    if (clean.includes('..') || INVALID_WORLDBOOK_NAME_RE.test(clean) || clean.endsWith('.') || isReservedWindowsDeviceName(clean)) {
        return { ok: false, clean, error: '世界书名称不能包含 / \\ .. 特殊符号或以句点结尾' };
    }
    return { ok: true, clean, error: '' };
}

function toLowerNameSet(existingNames) {
    const out = new Set();
    if (existingNames && typeof existingNames[Symbol.iterator] === 'function') {
        for (const item of existingNames) {
            const name = String(item ?? '').trim().toLowerCase();
            if (name) out.add(name);
        }
    }
    return out;
}

function resolveNumericSuffix(base, existing) {
    const existingLower = toLowerNameSet(existing);
    const match = SUFFIX_RE.exec(base);
    let stem = base;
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
    while (existingLower.has(candidate.toLowerCase())) {
        nextNum += 1;
        candidate = `${stem} (${nextNum})`;
    }
    return candidate;
}

/**
 * Resolve a unique worldbook name against `existingNames`.
 * Supports numeric `(1)` (default), local import date (`MM-DD`), or user-defined suffix,
 * automatically falling back to numeric increment when the suffixed name already collides.
 *
 * @param {string} baseName
 * @param {Iterable<string> | null | undefined} existingNames
 * @param {{ suffixMode?: 'number' | 'date' | 'custom', customSuffix?: string, now?: number } | null} [options]
 * @returns {string}
 */
export function resolveUniqueWorldbookName(baseName, existingNames, options = null) {
    const clean = String(baseName ?? '').trim();
    if (!clean) return '';

    const existingLower = toLowerNameSet(existingNames);
    if (!existingLower.has(clean.toLowerCase())) return clean;

    const suffixMode = options?.suffixMode;
    if (suffixMode === 'date') {
        const dateCandidate = `${clean} ${formatImportDateSuffix(options.now)}`;
        return existingLower.has(dateCandidate.toLowerCase()) ? resolveNumericSuffix(dateCandidate, existingLower) : dateCandidate;
    }

    if (suffixMode === 'custom') {
        const suffix = sanitizeWorldbookSuffix(options.customSuffix);
        if (suffix) {
            const customCandidate = /^[\s\-_([（【·.]/.test(suffix)
                ? `${clean}${suffix}`
                : `${clean} ${suffix}`;
            return existingLower.has(customCandidate.toLowerCase()) ? resolveNumericSuffix(customCandidate, existingLower) : customCandidate;
        }
    }

    return resolveNumericSuffix(clean, existingLower);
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
