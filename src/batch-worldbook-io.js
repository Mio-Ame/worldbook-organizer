/** Serial batch worldbook import/export helpers for the manager. */
import {
    _callbacks,
    closeSubModal,
    createSubModal,
    esc,
    openConfirmDialog,
} from './panel-window.js';
import {
    fetchLatestWorldbookNamesForConflict,
    fetchWorldbookDirectoryNames,
    fetchWorldInfoUncached,
    flushWorldInfoListRefresh,
    getWorldNames,
    saveWorldbookFromImport,
    showToast,
} from './host.js';
import { extractWorldbookJsonBaseName, resolveUniqueWorldbookName } from './core.js';
import { isReservedWindowsDeviceName, validateWorldbookFileName } from './core/worldbook-name.js';
import { hasUniqueExactWorldbookName } from './dedup-card-safety.js';
import { isLowMemMobile } from './core/env.js';
import { cleanupDownloadUrls as cleanupBatchWorldbookExportUrls, canShareFiles, shareFiles, triggerBlobDownload } from './download-url.js';
export {
    cleanupDownloadUrls as cleanupBatchWorldbookExportUrls,
    scheduleDownloadUrlCleanup as scheduleBatchWorldbookExportUrlCleanup,
} from './download-url.js';

export const BATCH_IO_LIMITS = Object.freeze({
    desktop: Object.freeze({ maxFiles: 50, maxFileBytes: 32 * 1024 * 1024, maxTotalBytes: 128 * 1024 * 1024, maxZipBytes: 160 * 1024 * 1024 }),
    lowMemory: Object.freeze({ maxFiles: 16, maxFileBytes: 8 * 1024 * 1024, maxTotalBytes: 24 * 1024 * 1024, maxZipBytes: 6 * 1024 * 1024 }),
});

export function getBatchIoLimits(lowMemory = isLowMemMobile()) {
    return lowMemory ? BATCH_IO_LIMITS.lowMemory : BATCH_IO_LIMITS.desktop;
}

function lowerName(value) {
    return String(value ?? '').trim().toLocaleLowerCase();
}

function uniqueCaseInsensitiveName(name, reserved) {
    const lower = new Set([...reserved].map(lowerName));
    return lower.has(lowerName(name)) ? resolveUniqueWorldbookName(name, reserved) : name;
}

function truncateUnicodeCodePoints(value, maxPoints) {
    let result = '';
    let count = 0;
    for (const point of value) {
        if (count >= maxPoints) break;
        result += point;
        count += 1;
    }
    return result;
}

export function validateBatchImportFiles(files, limits = getBatchIoLimits()) {
    const items = Array.from(files || []).map((file, index) => ({ file, index, status: 'ready', reason: '' }));
    let totalBytes = 0;
    for (const item of items) {
        const file = item.file;
        if (item.index >= limits.maxFiles) {
            item.status = 'skipped';
            item.reason = `超过文件数上限 ${limits.maxFiles}`;
        } else if (!/\.json$/i.test(String(file?.name || ''))) {
            item.status = 'skipped';
            item.reason = '仅支持 .json 文件';
        } else if (!Number.isFinite(Number(file?.size)) || Number(file.size) < 0) {
            item.status = 'skipped';
            item.reason = '文件大小不可用';
        } else if (Number(file.size) > limits.maxFileBytes) {
            item.status = 'skipped';
            item.reason = `超过单文件上限 ${formatBytes(limits.maxFileBytes)}`;
        } else if (totalBytes + Number(file.size) > limits.maxTotalBytes) {
            item.status = 'skipped';
            item.reason = `超过批次总体积上限 ${formatBytes(limits.maxTotalBytes)}`;
        } else {
            totalBytes += Number(file.size);
        }
    }
    return { items, totalBytes };
}

/** Read candidate names without retaining parsed books, so overwrite can be confirmed once before writes. */
export async function collectBatchOverwriteConflicts(files, existingNames, { limits = getBatchIoLimits(), readPayload = async (file) => JSON.parse(await file.text()) } = {}) {
    const preflight = validateBatchImportFiles(files, limits);
    const lookup = new Map(Array.from(existingNames || [], (name) => String(name ?? '').trim()).filter(Boolean).map(name => [lowerName(name), name]));
    const conflicts = [];
    for (const item of preflight.items) {
        if (item.status !== 'ready') continue;
        try {
            const payload = await readPayload(item.file);
            if (!isValidWorldbookJson(payload)) continue;
            const valid = validateWorldbookFileName(importBaseName(payload, item.file.name));
            if (!valid.ok) continue;
            const normalized = lowerName(valid.clean);
            const matched = lookup.get(normalized);
            if (matched) {
                conflicts.push({ targetName: matched, filename: String(item.file?.name || ''), incomingName: valid.clean });
            } else {
                lookup.set(normalized, valid.clean);
            }
        } catch {
            // Parsing errors are reported by the serial import pass; they are not overwrite candidates.
        }
    }
    return conflicts;
}

export function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
    if (value >= 1024) return `${Math.ceil(value / 1024)} KB`;
    return `${Math.round(value)} B`;
}

function allocateSafeExportFilename(rawName, usedKeys, extension = '.json') {
    const suffix = extension.startsWith('.') ? extension : `.${extension}`;
    let base = String(rawName ?? '')
        .trim()
        .replace(/\.json$/i, '')
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
        .replace(/\.{2,}/g, '_')
        .replace(/[. ]+$/g, '')
        .trim()
        || 'worldbook';
    base = truncateUnicodeCodePoints(base, 120);
    if (isReservedWindowsDeviceName(base)) {
        base = `_${base}`;
    }
    let candidate = base;
    let index = 1;
    while (usedKeys.has(lowerName(`${candidate}${suffix}`))) {
        candidate = `${base} (${index})`;
        index += 1;
    }
    const filename = `${candidate}${suffix}`;
    usedKeys.add(lowerName(filename));
    return filename;
}

export function sanitizeExportFilename(rawName, usedNames = new Set(), extension = '.json') {
    const usedKeys = new Set(Array.from(usedNames || [], lowerName));
    const filename = allocateSafeExportFilename(rawName, usedKeys, extension);
    usedNames.add(filename);
    return filename;
}

function releaseExportFilename(usedKeys, filename) {
    usedKeys.delete(lowerName(filename));
}

function quotedJsonUtf8Length(value) {
    let bytes = 2;
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
            bytes += 2;
        } else if (code < 0x20) {
            bytes += 6;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                index += 1;
            } else {
                bytes += 6;
            }
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            bytes += 6;
        } else if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function utf8ByteLength(value) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) {
            bytes += 4;
            index += 1;
        } else bytes += 3;
    }
    return bytes;
}

/** Count JSON UTF-8 bytes without building a full string or byte buffer. */
function estimatePrettyJsonBytes(payload, maxBytes = Infinity, limitMessage = '', compact = false) {
    let bytes = 0;
    const ancestors = new WeakSet();
    const add = (count) => {
        bytes += count;
        if (bytes > maxBytes) throw new Error(limitMessage || `JSON 超过安全序列化上限 ${formatBytes(maxBytes)}`);
    };
    const indentation = (depth) => { if (!compact) add(depth * 2); };
    const objectChildren = function* (value) {
        for (const key in value) {
            if (!Object.hasOwn(value, key)) continue;
            const child = value[key];
            if (child === undefined || typeof child === 'function' || typeof child === 'symbol') continue;
            yield { key, value: child };
        }
    };
    const arrayChildren = function* (value) {
        for (let index = 0; index < value.length; index += 1) {
            let child = value[index];
            if (child === undefined || typeof child === 'function' || typeof child === 'symbol') child = null;
            yield { value: child };
        }
    };
    const stack = [{ type: 'value', value: payload, depth: 0, inArray: false }];
    while (stack.length > 0) {
        const task = stack.pop();
        if (task.type === 'container') {
            const next = task.iterator.next();
            if (next.done) {
                if (!compact) add(1);
                indentation(task.depth);
                if (task.array) add(1);
                else add(1);
                ancestors.delete(task.value);
                continue;
            }
            if (task.index > 0) add(1);
            if (!compact) add(1);
            indentation(task.depth + 1);
            if (Object.hasOwn(next.value, 'key')) {
                add(quotedJsonUtf8Length(String(next.value.key)));
                add(compact ? 1 : 2);
            }
            task.index += 1;
            stack.push(task);
            stack.push({ type: 'value', value: next.value.value, depth: task.depth + 1, inArray: task.array });
            continue;
        }

        const value = task.value;
        if (value === null) {
            add(4);
        } else if (typeof value === 'string') {
            add(quotedJsonUtf8Length(value));
        } else if (typeof value === 'boolean') {
            add(value ? 4 : 5);
        } else if (typeof value === 'number') {
            add(Number.isFinite(value) ? String(value).length : 4);
        } else if (typeof value === 'bigint') {
            throw new TypeError('Do not know how to serialize a BigInt');
        } else if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol') {
            if (task.inArray) add(4);
        } else if (typeof value === 'object') {
            if (typeof value.toJSON === 'function') throw new TypeError('自定义 toJSON 数据不支持安全预估');
            if (ancestors.has(value)) throw new TypeError('Converting circular structure to JSON');
            ancestors.add(value);
            const array = Array.isArray(value);
            const iterator = array ? arrayChildren(value) : objectChildren(value);
            const first = iterator.next();
            if (first.done) {
                add(2);
                ancestors.delete(value);
                continue;
            }
            add(1);
            if (!compact) add(1);
            indentation(task.depth + 1);
            if (Object.hasOwn(first.value, 'key')) {
                add(quotedJsonUtf8Length(String(first.value.key)));
                add(compact ? 1 : 2);
            }
            stack.push({ type: 'container', value, iterator, depth: task.depth, array, index: 1 });
            stack.push({ type: 'value', value: first.value.value, depth: task.depth + 1, inArray: array });
        }
    }
    return bytes;
}

export function serializeWorldbookJson(payload, { maxBytes = Infinity, limitMessage = '', compact = false } = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || !payload.entries || typeof payload.entries !== 'object' || Array.isArray(payload.entries)) {
        throw new Error('世界书内容缺少有效的 entries 字段');
    }
    estimatePrettyJsonBytes(payload, maxBytes, limitMessage, compact);
    return JSON.stringify(payload, null, compact ? undefined : 2);
}

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let value = n;
        for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
        table[n] = value >>> 0;
    }
    return table;
})();

export function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

function asBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return new TextEncoder().encode(String(data ?? ''));
}

function writeU16(view, offset, value) { view.setUint16(offset, value, true); }
function writeU32(view, offset, value) { view.setUint32(offset, value >>> 0, true); }

/** Compress UTF-8 bytes with native raw DEFLATE when supported; fall back to STORE otherwise. */
export async function compressZipEntryBytes(rawBytes) {
    const input = asBytes(rawBytes);
    if (typeof globalThis.CompressionStream !== 'function' || input.byteLength < 64) {
        return { data: input, method: 0 };
    }
    try {
        const stream = new Blob([input]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
        if (compressed.byteLength > 0 && compressed.byteLength < input.byteLength) {
            return { data: compressed, method: 8 };
        }
    } catch {
        // Older WebViews without deflate-raw fall back cleanly to STORE.
    }
    return { data: input, method: 0 };
}

/** Build ZIP record parts (STORE or pre-compressed DEFLATE) without a flat full-archive copy. */
export function buildStoredZipParts(entries, { maxBytes = Infinity } = {}) {
    if (!Array.isArray(entries) || entries.length === 0) throw new Error('没有可导出的世界书');
    if (entries.length > 0xffff) throw new Error('ZIP 文件数超过格式上限');
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let localSize = 0;
    let centralSize = 0;
    let entryCount = 0;
    const used = new Set();

    for (const entry of entries) {
        const filename = sanitizeExportFilename(entry.filename, used, '.json');
        const nameBytes = encoder.encode(filename);
        const data = asBytes(entry.data);
        const method = entry.method === 8 ? 8 : 0;
        const uncompressedSize = Number.isFinite(Number(entry.uncompressedSize)) ? Number(entry.uncompressedSize) : data.byteLength;
        if (nameBytes.length > 0xffff || data.byteLength > 0xffffffff || uncompressedSize > 0xffffffff) throw new Error('ZIP 条目超过格式上限');
        const crc = Number.isFinite(Number(entry.crc)) ? (Number(entry.crc) >>> 0) : crc32(data);
        const local = new Uint8Array(30 + nameBytes.length);
        const localView = new DataView(local.buffer);
        writeU32(localView, 0, 0x04034b50);
        writeU16(localView, 4, 20);
        writeU16(localView, 6, 0x0800);
        writeU16(localView, 8, method);
        writeU16(localView, 12, 33);
        writeU32(localView, 14, crc);
        writeU32(localView, 18, data.byteLength);
        writeU32(localView, 22, uncompressedSize);
        writeU16(localView, 26, nameBytes.length);
        local.set(nameBytes, 30);
        localParts.push(local, data);
        localSize += local.byteLength + data.byteLength;

        const central = new Uint8Array(46 + nameBytes.length);
        const centralView = new DataView(central.buffer);
        writeU32(centralView, 0, 0x02014b50);
        writeU16(centralView, 4, 20);
        writeU16(centralView, 6, 20);
        writeU16(centralView, 8, 0x0800);
        writeU16(centralView, 10, method);
        writeU16(centralView, 14, 33);
        writeU32(centralView, 16, crc);
        writeU32(centralView, 20, data.byteLength);
        writeU32(centralView, 24, uncompressedSize);
        writeU16(centralView, 28, nameBytes.length);
        writeU32(centralView, 42, localSize - local.byteLength - data.byteLength);
        central.set(nameBytes, 46);
        centralParts.push(central);
        centralSize += central.byteLength;
        entryCount += 1;
        if (localSize + centralSize + 22 > maxBytes) throw new Error(`ZIP 总体积超过上限 ${formatBytes(maxBytes)}`);
    }

    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    writeU32(endView, 0, 0x06054b50);
    writeU16(endView, 8, entryCount);
    writeU16(endView, 10, entryCount);
    writeU32(endView, 12, centralSize);
    writeU32(endView, 16, localSize);
    return { parts: [...localParts, ...centralParts, end], size: localSize + centralSize + end.byteLength };
}

/** Flatten stored ZIP parts for callers that need raw archive bytes (for example tests). */
export function buildStoredZip(entries, { maxBytes = Infinity } = {}) {
    const { parts, size } = buildStoredZipParts(entries, { maxBytes });
    const result = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) { result.set(part, offset); offset += part.byteLength; }
    return result;
}

function isValidWorldbookJson(payload) {
    return Boolean(payload && typeof payload === 'object' && !Array.isArray(payload)
        && payload.entries && typeof payload.entries === 'object' && !Array.isArray(payload.entries));
}

function importBaseName(payload, filename) {
    const fromPayload = String(payload?.name ?? '').trim().replace(/\.json$/i, '').trim();
    return fromPayload || extractWorldbookJsonBaseName(filename);
}

/** Parse, resolve conflicts, save and group files strictly one at a time. */
export async function importWorldbooksSequentially(files, {
    policy = 'rename',
    limits = getBatchIoLimits(),
    existingNames = [],
    groupId = '',
    readPayload = async (file) => JSON.parse(await file.text()),
    saveWorldbook = saveWorldbookFromImport,
    confirmOverwrite = async () => false,
    confirmBatchOverwrite = null,
    assignGroup = () => {},
    onProgress = () => {},
    yieldBetween = true,
} = {}) {
    const preflight = validateBatchImportFiles(files, limits);
    const reserved = new Set(Array.from(existingNames || [], (name) => String(name ?? '').trim()).filter(Boolean));
    const existingLookup = new Map([...reserved].map((name) => [lowerName(name), name]));
    const results = preflight.items.map(({ file, status, reason }) => ({
        filename: String(file?.name || ''), status: status === 'ready' ? 'pending' : 'skipped', reason,
    }));
    let approvedBatchOverwriteKeys = null;
    if (policy === 'overwrite' && typeof confirmBatchOverwrite === 'function') {
        const conflicts = await collectBatchOverwriteConflicts(files, [...reserved], { limits, readPayload });
        if (conflicts.length) {
            const approved = await confirmBatchOverwrite(conflicts);
            if (!approved) {
                for (const result of results) {
                    if (result.status === 'pending') {
                        result.status = 'skipped';
                        result.reason = '用户取消批量覆盖';
                    }
                }
                const summary = results.reduce((count, item) => {
                    if (item.status === 'skipped') count.skipped += 1;
                    else if (item.status === 'failed') count.failed += 1;
                    return count;
                }, { success: 0, skipped: 0, renamed: 0, failed: 0 });
                return { results, summary, cancelled: true, overwriteConflicts: conflicts };
            }
            approvedBatchOverwriteKeys = new Set(conflicts.map(item => `${lowerName(item.targetName)}\u0000${item.filename}`));
        } else {
            approvedBatchOverwriteKeys = new Set();
        }
    }
    let done = 0;
    const total = results.length;
    for (let index = 0; index < preflight.items.length; index += 1) {
        const item = preflight.items[index];
        const result = results[index];
        if (result.status !== 'pending') {
            done += 1;
            onProgress({ done, total, currentName: result.filename, result, results });
            continue;
        }
        try {
            const payload = await readPayload(item.file);
            if (!isValidWorldbookJson(payload)) throw new Error('缺少有效的 entries 字段');
            const requestedName = importBaseName(payload, item.file.name);
            const valid = validateWorldbookFileName(requestedName);
            if (!valid.ok) throw new Error(valid.error);
            const baseName = valid.clean;
            const matchedName = existingLookup.get(lowerName(baseName)) || '';
            let targetName = baseName;
            if (matchedName && policy === 'skip') {
                result.status = 'skipped';
                result.reason = `同名世界书「${matchedName}」已存在`;
            } else if (matchedName && policy === 'overwrite') {
                const allowed = approvedBatchOverwriteKeys
                    ? approvedBatchOverwriteKeys.has(`${lowerName(matchedName)}\u0000${String(item.file?.name || '')}`)
                    : await confirmOverwrite({ targetName: matchedName, filename: item.file.name });
                if (!allowed) {
                    result.status = 'skipped';
                    result.reason = '未确认覆盖';
                } else {
                    targetName = matchedName;
                }
            } else if (matchedName || policy === 'rename') {
                targetName = uniqueCaseInsensitiveName(baseName, reserved);
            }

            if (result.status === 'pending') {
                const expectedExistingName = matchedName && policy === 'overwrite' ? targetName : '';
                let saved = await saveWorldbook(targetName, payload, {
                    deferRefresh: true,
                    batchConflictCheck: true,
                    expectedExistingName,
                });
                if (saved?.conflict && policy === 'skip') {
                    result.status = 'skipped';
                    result.reason = `同名世界书「${saved.conflictName || targetName}」在导入期间出现`;
                } else if (saved?.conflict && policy === 'rename') {
                    for (let attempt = 0; attempt < 8 && saved?.conflict; attempt += 1) {
                        if (Array.isArray(saved.directoryNames)) {
                            for (const dirName of saved.directoryNames) {
                                const cleanDir = String(dirName ?? '').trim();
                                if (cleanDir) reserved.add(cleanDir);
                            }
                        }
                        if (saved.conflictName) reserved.add(saved.conflictName);
                        reserved.add(targetName);
                        const nextName = uniqueCaseInsensitiveName(baseName, reserved);
                        if (!nextName || lowerName(nextName) === lowerName(targetName)) break;
                        targetName = nextName;
                        saved = await saveWorldbook(targetName, payload, {
                            deferRefresh: true,
                            batchConflictCheck: true,
                            expectedExistingName: '',
                        });
                    }
                }
                if (result.status !== 'pending') {
                    // A concurrent disk conflict resolved to a skip policy.
                } else if (!saved?.ok) {
                    throw new Error(saved?.error || '宿主保存失败');
                }
                if (result.status === 'pending') {
                    const savedName = String(saved.name || targetName).trim();
                    result.status = matchedName && policy === 'overwrite' ? 'overwritten' : (savedName !== baseName ? 'renamed' : 'imported');
                    result.name = savedName;
                    result.reason = '';
                    reserved.add(savedName);
                    existingLookup.set(lowerName(savedName), savedName);
                    if (groupId) assignGroup(savedName, groupId);
                }
            }
        } catch (error) {
            result.status = 'failed';
            result.reason = String(error?.message || error || '导入失败');
        } finally {
            done += 1;
            onProgress({ done, total, currentName: result.name || result.filename, result, results });
            if (yieldBetween) await new Promise((resolve) => setTimeout(resolve, 0));
        }
    }
    const summary = results.reduce((count, item) => {
        if (item.status === 'imported' || item.status === 'overwritten') count.success += 1;
        else if (item.status === 'renamed') { count.success += 1; count.renamed += 1; }
        else if (item.status === 'skipped') count.skipped += 1;
        else if (item.status === 'failed') count.failed += 1;
        return count;
    }, { success: 0, skipped: 0, renamed: 0, failed: 0 });
    return { results, summary, totalBytes: preflight.totalBytes };
}

export async function exportWorldbooksSequentially(bookNames, {
    loadWorldbook = fetchWorldInfoUncached,
    limits = getBatchIoLimits(),
    existingNames = undefined,
    onProgress = () => {},
    yieldBetween = true,
    splitVolumes = false,
    compress = true,
    compact = false,
} = {}) {
    const names = [...new Set(Array.from(bookNames || [], (name) => String(name ?? '').trim()).filter(Boolean))];
    if (names.length === 0) return { blob: null, filename: '', exported: [], failed: [], error: '请先选择世界书' };
    if (existingNames === null || (existingNames !== undefined && !Array.isArray(existingNames))) {
        const error = '无法取得世界书目录，无法确认导出目标';
        return { blob: null, filename: '', exported: [], failed: names.map((name) => ({ name, error })), error };
    }
    const used = new Set();
    const exported = [];
    const failed = [];
    const volumeBuckets = [];
    let currentBucket = [];
    let currentBucketBytes = 0;
    let currentBucketOverhead = 22;
    let totalBytes = 0;
    let zipOverhead = names.length === 1 ? 0 : 22;
    let zipLimitFailure = '';

    const flushCurrentBucket = () => {
        if (currentBucket.length === 0) return;
        const { parts } = buildStoredZipParts(currentBucket, { maxBytes: limits.maxZipBytes });
        const blob = new Blob(parts, { type: 'application/zip' });
        volumeBuckets.push({
            kind: 'zip',
            blob,
            count: currentBucket.length,
            bytes: blob.size,
        });
        currentBucket = [];
        currentBucketBytes = 0;
        currentBucketOverhead = 22;
    };

    for (let index = 0; index < names.length; index += 1) {
        const name = names[index];
        let reservedFilename = '';
        try {
            if (Array.isArray(existingNames) && !hasUniqueExactWorldbookName(existingNames, name)) {
                throw new Error('世界书文件标识已变化、不唯一或不在当前目录');
            }
            const payload = await loadWorldbook(name);
            const limit = names.length === 1 ? limits.maxTotalBytes : limits.maxZipBytes;
            const perFileLimit = Number.isFinite(Number(limits.maxFileBytes)) ? Number(limits.maxFileBytes) : limit;
            reservedFilename = allocateSafeExportFilename(name, used, '.json');
            const entryOverhead = 76 + (utf8ByteLength(reservedFilename) * 2);

            if (splitVolumes && names.length > 1) {
                const text = serializeWorldbookJson(payload, {
                    compact,
                    maxBytes: perFileLimit,
                    limitMessage: `单本世界书超过上限 ${formatBytes(perFileLimit)}`,
                });
                const rawBytes = new TextEncoder().encode(text);
                if (rawBytes.byteLength > perFileLimit) throw new Error(`单本世界书超过上限 ${formatBytes(perFileLimit)}`);
                const rawCrc = crc32(rawBytes);
                const packed = compress ? await compressZipEntryBytes(rawBytes) : { data: rawBytes, method: 0 };
                const entryBytes = packed.data;
                const singleEntryZipSize = 22 + entryOverhead + entryBytes.byteLength;
                if (singleEntryZipSize > limits.maxZipBytes) {
                    // Single book exceeds per-ZIP volume cap: emit as standalone JSON volume instead of aborting batch
                    flushCurrentBucket();
                    const blob = new Blob([rawBytes], { type: 'application/json' });
                    volumeBuckets.push({
                        kind: 'json',
                        filename: reservedFilename,
                        blob,
                        count: 1,
                        bytes: blob.size,
                    });
                } else {
                    if (currentBucket.length > 0 && currentBucketBytes + currentBucketOverhead + entryBytes.byteLength + entryOverhead > limits.maxZipBytes) {
                        flushCurrentBucket();
                    }
                    currentBucket.push({
                        filename: reservedFilename,
                        data: entryBytes,
                        method: packed.method,
                        uncompressedSize: rawBytes.byteLength,
                        crc: rawCrc,
                    });
                    currentBucketBytes += entryBytes.byteLength;
                    currentBucketOverhead += entryOverhead;
                }
                exported.push({ filename: reservedFilename });
                reservedFilename = '';
            } else {
                const nextZipOverhead = names.length === 1 ? 0 : zipOverhead + entryOverhead;
                const archiveBudget = limit - totalBytes - nextZipOverhead;
                const serializationLimit = names.length === 1 || !compress ? Math.min(perFileLimit, archiveBudget) : perFileLimit;
                const limitMessage = names.length === 1
                    ? `导出文件超过上限 ${formatBytes(Math.min(perFileLimit, limit))}`
                    : archiveBudget < perFileLimit && !compress
                        ? `ZIP 总体积超过上限 ${formatBytes(limit)}`
                        : `单本世界书超过上限 ${formatBytes(perFileLimit)}`;
                if (serializationLimit < 0) throw new Error(limitMessage);
                const text = serializeWorldbookJson(payload, { maxBytes: serializationLimit, limitMessage, compact });
                const rawBytes = new TextEncoder().encode(text);
                if (rawBytes.byteLength > perFileLimit) throw new Error(`单本世界书超过上限 ${formatBytes(perFileLimit)}`);
                if (names.length === 1) {
                    if (totalBytes + rawBytes.byteLength > limit) throw new Error(`导出文件超过上限 ${formatBytes(Math.min(perFileLimit, limit))}`);
                    totalBytes += rawBytes.byteLength;
                    exported.push({ filename: reservedFilename, data: rawBytes });
                } else {
                    const rawCrc = crc32(rawBytes);
                    const packed = compress ? await compressZipEntryBytes(rawBytes) : { data: rawBytes, method: 0 };
                    const entryBytes = packed.data;
                    const nextTotalBytes = totalBytes + entryBytes.byteLength;
                    if (nextTotalBytes + nextZipOverhead > limit) throw new Error(`ZIP 总体积超过上限 ${formatBytes(limit)}`);
                    totalBytes = nextTotalBytes;
                    zipOverhead = nextZipOverhead;
                    exported.push({
                        filename: reservedFilename,
                        data: entryBytes,
                        method: packed.method,
                        uncompressedSize: rawBytes.byteLength,
                        crc: rawCrc,
                    });
                }
                reservedFilename = '';
            }
        } catch (error) {
            if (reservedFilename) releaseExportFilename(used, reservedFilename);
            const message = String(error?.message || error || '读取失败');
            failed.push({ name, error: message });
            if (!splitVolumes && names.length > 1 && message.includes('ZIP 总体积超过上限')) {
                zipLimitFailure = message;
                break;
            }
        } finally {
            onProgress({ done: index + 1, total: names.length, currentName: name });
            if (yieldBetween) {
                await new Promise((resolve) => setTimeout(resolve, 0));
                if ((index + 1) % 15 === 0) await new Promise((resolve) => setTimeout(resolve, 20));
            }
        }
    }
    const exportManifest = exported.map(({ filename }) => ({ filename }));
    if (zipLimitFailure) return { blob: null, filename: '', exported: [], failed, error: zipLimitFailure };
    if (exported.length === 0) return { blob: null, filename: '', exported: exportManifest, failed, error: failed[0]?.error || '没有可导出的世界书' };
    if (names.length === 1) {
        const blob = new Blob([exported[0].data], { type: 'application/json' });
        const volumes = [{ blob, filename: exported[0].filename, count: 1, bytes: blob.size }];
        return { blob, filename: exported[0].filename, volumes, exported: exportManifest, failed };
    }
    if (splitVolumes) {
        try {
            flushCurrentBucket();
            const zipVolumes = volumeBuckets.filter((v) => v.kind === 'zip');
            let zipIndex = 0;
            const volumes = volumeBuckets.map((v) => {
                const actualBytes = v.blob ? v.blob.size : (Number(v.bytes) || 0);
                if (v.kind === 'json') {
                    return { blob: v.blob, filename: v.filename, count: v.count, bytes: actualBytes };
                }
                zipIndex += 1;
                const filename = zipVolumes.length === 1
                    ? 'worldbooks.zip'
                    : `worldbooks-part${zipIndex}of${zipVolumes.length}.zip`;
                return { blob: v.blob, filename, count: v.count, bytes: actualBytes };
            });
            return {
                blob: volumes[0]?.blob || null,
                filename: volumes[0]?.filename || 'worldbooks.zip',
                volumes,
                exported: exportManifest,
                failed,
            };
        } catch (error) {
            return { blob: null, filename: '', volumes: [], exported: exportManifest, failed, error: String(error?.message || error) };
        }
    }
    try {
        const { parts } = buildStoredZipParts(exported, { maxBytes: limits.maxZipBytes });
        const blob = new Blob(parts, { type: 'application/zip' });
        return { blob, filename: 'worldbooks.zip', volumes: [{ blob, filename: 'worldbooks.zip', count: exported.length, bytes: blob.size }], exported: exportManifest, failed };
    } catch (error) {
        return { blob: null, filename: '', exported: exportManifest, failed, error: String(error?.message || error) };
    }
}

function resultRowHtml(result) {
    const label = result.status === 'imported' ? '成功'
        : result.status === 'overwritten' ? '覆盖'
            : result.status === 'renamed' ? '重命名'
                : result.status === 'skipped' ? '跳过' : result.status === 'failed' ? '失败' : '等待';
    const targetText = result.name ? `<span class="wbo-batch-io-result-target">→ ${esc(result.name)}</span>` : '';
    const reasonText = result.reason ? `<small class="wbo-batch-io-result-reason">${esc(result.reason)}</small>` : '';
    return `<li class="wbo-batch-io-result is-${esc(result.status)}"><span class="wbo-batch-io-result-pill"><span class="wbo-batch-io-status-dot" aria-hidden="true"></span>${esc(label)}</span><span class="wbo-batch-io-result-sep" aria-hidden="true"> · </span><span class="wbo-batch-io-result-main"><span class="wbo-batch-io-result-name">${esc(result.filename || result.name || '')}</span>${targetText}${reasonText}</span></li>`;
}

export async function openBatchWorldbookImportDialog(files, { lowMemory = isLowMemMobile() } = {}) {
    const selected = Array.from(files || []);
    if (selected.length === 0) return null;
    if (!_callbacks) return null;
    const limits = getBatchIoLimits(lowMemory);
    const settings = _callbacks.getState()?.settings || {};
    const groups = Array.isArray(settings.groups) ? settings.groups : [];
    const groupOptions = ['<option value="">不自动归组</option>', ...groups.map((group) => `<option value="${esc(group.id)}">${esc(group.name)}</option>`) ].join('');
    const conflictCount = (() => {
        const names = new Set(Array.from(getWorldNames(), lowerName));
        let conflicts = 0;
        for (const file of selected) {
            const base = extractWorldbookJsonBaseName(file?.name);
            if (base && names.has(lowerName(base))) conflicts += 1;
            if (base) names.add(lowerName(base));
        }
        return conflicts;
    })();
    let running = false;
    const { overlay, modal } = createSubModal('批量导入世界书', `
        <div class="wbo-batch-io-config">
            <p class="wbo-subtle-tip">依次导入 ${selected.length} 个文件。上限：每批 ${limits.maxFiles} 个、单文件 ${formatBytes(limits.maxFileBytes)}、总计 ${formatBytes(limits.maxTotalBytes)}。超限文件会跳过并记录。</p>
            <label class="wbo-label">重名处理
                <select class="wbo-select" data-batch-import-policy>
                    <option value="rename" selected>自动编号重命名（默认）</option>
                    <option value="skip">跳过重名</option>
                    <option value="overwrite">覆盖重名（导入前汇总确认）</option>
                </select>
            </label>
            <label class="wbo-label">导入后分组
                <select class="wbo-select" data-batch-import-group>${groupOptions}</select>
            </label>
            <p class="wbo-subtle-tip">当前按文件名预估 ${conflictCount} 个重名，实际冲突会在逐本读取后复核。</p>
            <div class="wbo-batch-io-progress" data-batch-import-progress hidden></div>
            <ol class="wbo-batch-io-results" data-batch-import-results hidden></ol>
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn" data-batch-import-close>关闭</button>
                <button type="button" class="wbo-btn wbo-btn-primary" data-batch-import-start>开始导入</button>
            </div>
        </div>
    `, {
        small: true,
        autoHeight: true,
        stack: true,
        windowClass: 'wbo-batch-io-modal',
        closeProtection: {
            isProtected: () => running,
            requestClose: () => { if (!running && overlay.isConnected) closeSubModal({ overlay }); },
        },
    });
    const start = modal.querySelector('[data-batch-import-start]');
    const close = modal.querySelector('[data-batch-import-close]');
    const progress = modal.querySelector('[data-batch-import-progress]');
    const resultsEl = modal.querySelector('[data-batch-import-results]');
    const syncClose = () => { if (!running && overlay.isConnected) closeSubModal({ overlay }); };
    let completedSummary = null;
    let completedResults = [];
    close?.addEventListener('click', syncClose);
    start?.addEventListener('click', async () => {
        if (running) return;
        running = true;
        try {
            const policy = modal.querySelector('[data-batch-import-policy]')?.value || 'rename';
            const groupId = modal.querySelector('[data-batch-import-group]')?.value || '';
            start.disabled = true;
            close.disabled = true;
            progress.hidden = false;
            resultsEl.hidden = false;
            progress.textContent = policy === 'overwrite' ? '正在检查重名项目…' : '准备导入…';
            const importResult = await importWorldbooksSequentially(selected, {
                policy,
                limits,
                existingNames: await fetchLatestWorldbookNamesForConflict() || getWorldNames(),
                groupId,
                confirmBatchOverwrite: async (conflicts) => openConfirmDialog({
                    title: '确认批量覆盖世界书',
                    message: `以下文件将覆盖同名世界书：\n${conflicts.slice(0, 8).map(item => `• ${item.filename} → ${item.targetName}`).join('\n')}${conflicts.length > 8 ? `\n等共 ${conflicts.length} 本` : ''}\n此操作无法撤销，确认覆盖并开始导入吗？`,
                    confirmText: '确认覆盖',
                    danger: true,
                }),
                assignGroup: (bookName, id) => {
                    const current = _callbacks.getState()?.settings;
                    if (current?.groups?.some((group) => group.id === id)) {
                        current.assignments ||= {};
                        current.assignments[bookName] = id;
                    }
                },
                onProgress: ({ done, total, results: liveResults }) => {
                    progress.textContent = `正在导入 ${done}/${total}`;
                    resultsEl.innerHTML = liveResults.map(resultRowHtml).join('');
                },
                yieldBetween: true,
            });
            if (importResult.cancelled) {
                running = false;
                start.disabled = false;
                close.disabled = false;
                progress.hidden = true;
                resultsEl.hidden = true;
                return;
            }
            const { results, summary } = importResult;
            progress.hidden = false;
            resultsEl.hidden = false;
            completedSummary = summary;
            completedResults = results;
            const successful = summary.success > 0;
            if (successful) {
                await flushWorldInfoListRefresh();
                await _callbacks.onMutation({ save: true });
            }
            progress.textContent = `完成：成功 ${summary.success} 本（重命名 ${summary.renamed}），跳过 ${summary.skipped} 本，失败 ${summary.failed} 本`;
            resultsEl.innerHTML = results.map(resultRowHtml).join('');
            if (summary.failed > 0 || summary.skipped > 0) {
                showToast(summary.success > 0 ? 'warning' : 'error', progress.textContent);
            } else if (summary.success > 0) {
                showToast('success', progress.textContent);
            }
        } catch (error) {
            progress.textContent = completedSummary
                ? `导入结果：成功 ${completedSummary.success} 本（重命名 ${completedSummary.renamed}），跳过 ${completedSummary.skipped} 本，失败 ${completedSummary.failed} 本；列表刷新或设置保存失败：${String(error?.message || error)}`
                : `批量导入失败：${String(error?.message || error)}`;
            if (completedResults.length > 0) resultsEl.innerHTML = completedResults.map(resultRowHtml).join('');
            showToast('warning', progress.textContent);
        } finally {
            running = false;
            close.disabled = false;
            start.disabled = false;
            if (!progress.hidden) {
                start.hidden = true;
            }
        }
    });
    return { overlay, modal };
}


/** Only names are sliced; payloads are fetched on the user's next-batch gesture. */
export function sliceWorldbookExportBatches(bookNames, batchSize = 30) {
    const names = [...new Set(Array.from(bookNames || [], name => String(name ?? '').trim()).filter(Boolean))];
    const parsed = Number(batchSize);
    const size = Number.isFinite(parsed) && parsed >= 1 ? Math.min(500, Math.floor(parsed)) : 30;
    const batches = [];
    for (let i = 0; i < names.length; i += size) batches.push(names.slice(i, i + size));
    return batches;
}

function releaseExportResult(result) {
    if (!result) return;
    result.blob = null;
    for (const volume of result.volumes || []) volume.blob = null;
    if (result.volumes) result.volumes.length = 0;
}

/** Own exactly one batch result, including when a forced close races an in-flight read. */
export function createWorldbookExportSession(bookNames, {
    batchSize = 30, mode = 'safe', compact = false, volumeLimitMb = 10,
    exportBatch = exportWorldbooksSequentially,
    cleanupUrls = cleanupBatchWorldbookExportUrls,
    ...exportOptions
} = {}) {
    const normalizedMode = mode === 'safe' || mode === 'volume' || mode === 'single' || mode === 'all' ? mode : 'safe';
    const batches = sliceWorldbookExportBatches(bookNames, batchSize);
    if (normalizedMode !== 'safe' && batches.length > 1) batches.splice(0, batches.length, batches.flat());
    let current = null;
    let index = -1;
    let busy = false;
    let disposed = false;
    const release = () => {
        cleanupUrls();
        releaseExportResult(current);
        current = null;
    };
    const resolveLimits = () => {
        const base = exportOptions.limits || getBatchIoLimits();
        if (normalizedMode === 'volume') {
            const mb = Number.isFinite(Number(volumeLimitMb)) && Number(volumeLimitMb) >= 1
                ? Math.min(200, Number(volumeLimitMb))
                : 10;
            return { ...base, maxZipBytes: Math.round(mb * 1024 * 1024) };
        }
        if (normalizedMode === 'single') {
            return { ...base, maxZipBytes: Math.max(Number(base.maxZipBytes) || 0, Number(base.maxTotalBytes) || 64 * 1024 * 1024) };
        }
        return base;
    };
    const shouldSplitVolumes = normalizedMode !== 'single';
    return {
        get mode() { return normalizedMode; },
        get batchCount() { return batches.length; },
        get batchIndex() { return index; },
        get busy() { return busy; },
        get hasNext() { return !disposed && index + 1 < batches.length; },
        async next({ onProgress = () => {} } = {}) {
            if (disposed || busy || index + 1 >= batches.length) return null;
            busy = true;
            release(); // Revoke URLs and drop Blob references BEFORE reading another book.
            index += 1;
            try {
                const result = await exportBatch(batches[index], {
                    ...exportOptions,
                    limits: resolveLimits(),
                    compact,
                    splitVolumes: shouldSplitVolumes,
                    onProgress,
                });
                if (disposed) { releaseExportResult(result); return null; }
                current = result;
                if (normalizedMode === 'safe' && batches.length > 1) {
                    const zipCount = (result.volumes || []).filter(v => /\.zip$/i.test(v.filename)).length;
                    let part = 0;
                    for (const volume of result.volumes || []) {
                        if (/\.zip$/i.test(volume.filename)) {
                            part += 1;
                            volume.filename = `worldbooks-batch${index + 1}of${batches.length}${zipCount > 1 ? `-part${part}of${zipCount}` : ''}.zip`;
                        }
                    }
                    result.filename = result.volumes?.[0]?.filename || result.filename;
                }
                return result;
            } catch (error) {
                if (disposed) return null;
                current = { blob: null, volumes: [], exported: [], failed: [], error: String(error?.message || error) };
                return current;
            } finally { busy = false; }
        },
        dispose() { disposed = true; release(); },
    };
}

export async function exportBatchWorldbooks(bookNames, { lowMemory = isLowMemMobile(), title = '导出选中世界书' } = {}) {
    const names = [...new Set(Array.from(bookNames || [], name => String(name ?? '').trim()).filter(Boolean))];
    if (!names.length) return { exported: [], failed: [], error: '请先选择世界书' };
    const multiple = names.length >= 2;
    let exporting = false;
    let sharing = false;
    let closed = false;
    let session = null;
    let activeVolumes = [];
    const defaultMode = lowMemory && names.length > 30 ? 'safe' : 'single';
    const defaultBatchSize = lowMemory ? 30 : 50;
    const defaultVolumeMb = lowMemory ? 6 : 10;
    const { overlay, modal } = createSubModal(title, `
        <div class="wbo-batch-io-export">
            <div class="wbo-batch-export-config" data-batch-export-config${multiple ? '' : ' hidden'}>
                <p class="wbo-batch-export-lead" data-export-estimate>已选 <strong>${names.length}</strong> 本 · 体积待读取</p>
                <div class="wbo-batch-export-modes" role="radiogroup" aria-label="导出方式">
                    <label class="wbo-batch-export-option${defaultMode === 'single' ? ' is-selected' : ''}" data-export-option="single">
                        <input class="wbo-batch-export-radio" type="radio" name="wbo-export-mode" value="single" data-export-mode="single"${defaultMode === 'single' ? ' checked' : ''}>
                        <span class="wbo-batch-export-option-body">
                            <span class="wbo-batch-export-option-head">
                                <span class="wbo-batch-export-option-title">合并为单个 ZIP（不拆分）</span>
                                ${!lowMemory ? '<span class="wbo-batch-export-badge">默认</span>' : ''}
                            </span>
                            <span class="wbo-batch-export-option-desc">全部打包进同一个压缩包，方便电脑端一次性保存或备份</span>
                        </span>
                    </label>
                    <label class="wbo-batch-export-option${defaultMode === 'safe' ? ' is-selected' : ''}" data-export-option="safe">
                        <input class="wbo-batch-export-radio" type="radio" name="wbo-export-mode" value="safe" data-export-mode="safe"${defaultMode === 'safe' ? ' checked' : ''}>
                        <span class="wbo-batch-export-option-body">
                            <span class="wbo-batch-export-option-head">
                                <span class="wbo-batch-export-option-title">按本数分批导出</span>
                                <span class="wbo-batch-export-badge">推荐 · 省内存</span>
                            </span>
                            <span class="wbo-batch-export-option-desc">逐批读取并释放上一批内存，大批量或移动端导出更稳妥</span>
                        </span>
                    </label>
                    <label class="wbo-batch-export-option${defaultMode === 'volume' ? ' is-selected' : ''}" data-export-option="volume">
                        <input class="wbo-batch-export-radio" type="radio" name="wbo-export-mode" value="volume" data-export-mode="volume"${defaultMode === 'volume' ? ' checked' : ''}>
                        <span class="wbo-batch-export-option-body">
                            <span class="wbo-batch-export-option-head">
                                <span class="wbo-batch-export-option-title">按体积分卷导出</span>
                                <span class="wbo-batch-export-badge is-neutral">自动切分</span>
                            </span>
                            <span class="wbo-batch-export-option-desc">一次读取并按单卷体积上限自动拆分为多个 ZIP 分卷</span>
                        </span>
                    </label>
                </div>
                <div class="wbo-batch-export-subcard">
                    <div class="wbo-batch-export-field" data-export-batch-row${defaultMode === 'safe' ? '' : ' hidden'}>
                        <span class="wbo-batch-export-field-label">每批上限</span>
                        <div class="wbo-batch-export-field-control">
                            <select class="wbo-input wbo-batch-export-select" data-export-batch-size aria-label="每批上限">
                                ${[30, 50, 80].map(n => `<option value="${n}"${n === defaultBatchSize ? ' selected' : ''}>每批 ${n} 本</option>`).join('')}
                                <option value="custom">自定义…</option>
                            </select>
                            <input type="number" class="wbo-input wbo-batch-export-custom" data-export-batch-custom min="1" max="500" step="1" value="${defaultBatchSize}" aria-label="自定义每批本数" hidden>
                        </div>
                    </div>
                    <div class="wbo-batch-export-field" data-export-volume-row${defaultMode === 'volume' ? '' : ' hidden'}>
                        <span class="wbo-batch-export-field-label">单卷上限</span>
                        <div class="wbo-batch-export-field-control">
                            <select class="wbo-input wbo-batch-export-select" data-export-volume-limit aria-label="单卷上限">
                                ${[6, 10, 16].map(mb => `<option value="${mb}"${mb === defaultVolumeMb ? ' selected' : ''}>每卷 ${mb} MB</option>`).join('')}
                                <option value="custom">自定义…</option>
                            </select>
                            <input type="number" class="wbo-input wbo-batch-export-custom" data-export-volume-custom min="1" max="200" step="1" value="${defaultVolumeMb}" aria-label="自定义单卷 MB 上限" hidden>
                        </div>
                    </div>
                    <label class="wbo-batch-export-toggle">
                        <input type="checkbox" data-export-compact${lowMemory ? ' checked' : ''}>
                        <span class="wbo-batch-export-toggle-text">
                            <span class="wbo-batch-export-toggle-title">紧凑格式导出</span>
                            <span class="wbo-batch-export-toggle-desc">去除 JSON 缩进，更省内存且完全兼容酒馆导入</span>
                        </span>
                    </label>
                </div>
                <p class="wbo-batch-export-risk" data-export-risk role="alert" hidden></p>
            </div>
            <div data-batch-export-progress aria-live="polite"${multiple ? ' hidden' : ''}>${multiple ? '' : '正在导出'}</div>
            <p data-export-save-status aria-live="polite" hidden></p>
            <div class="wbo-batch-io-volumes" data-batch-export-volumes hidden></div>
            <details class="wbo-batch-io-details" data-batch-export-details hidden>
                <summary class="wbo-batch-io-details-summary" data-batch-export-details-summary>查看导出明细</summary>
                <ol class="wbo-batch-io-results" data-batch-export-results></ol>
            </details>
            <p data-export-next-note hidden>请先保存本批文件；继续下一批会释放本批文件。</p>
            <div class="wbo-modal-footer">
                <button type="button" class="wbo-btn" data-batch-export-close>关闭</button>
                <button type="button" class="wbo-btn wbo-btn-primary" data-batch-export-start${multiple ? '' : ' hidden'}>开始导出</button>
            </div>
        </div>
    `, {
        small: true, autoHeight: true, stack: true, windowClass: 'wbo-batch-io-modal',
        onCleanup: () => {
            closed = true;
            activeVolumes = [];
            session?.dispose();
            cleanupBatchWorldbookExportUrls();
        },
        closeProtection: {
            isProtected: () => exporting || sharing,
            requestClose: () => { if (!exporting && !sharing && overlay.isConnected) closeSubModal({ overlay }); },
        },
    });
    const find = selector => modal.querySelector(selector);
    const config = find('[data-batch-export-config]');
    const start = find('[data-batch-export-start]');
    const close = find('[data-batch-export-close]');
    const progress = find('[data-batch-export-progress]');
    const saveStatus = find('[data-export-save-status]');
    const volumesEl = find('[data-batch-export-volumes]');
    const details = find('[data-batch-export-details]');
    const summary = find('[data-batch-export-details-summary]');
    const list = find('[data-batch-export-results]');
    const estimateEl = find('[data-export-estimate]');
    const riskEl = find('[data-export-risk]');
    const batchRow = find('[data-export-batch-row]');
    const batchSelect = find('[data-export-batch-size]');
    const batchCustom = find('[data-export-batch-custom]');
    const volumeRow = find('[data-export-volume-row]');
    const volumeSelect = find('[data-export-volume-limit]');
    const volumeCustom = find('[data-export-volume-custom]');

    const mode = () => {
        if (find('[data-export-mode="safe"]')?.checked) return 'safe';
        if (find('[data-export-mode="volume"]')?.checked) return 'volume';
        return 'single';
    };
    const readBatchSize = () => {
        const raw = batchSelect?.value === 'custom' ? batchCustom?.value : batchSelect?.value;
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed >= 1 ? Math.min(500, Math.floor(parsed)) : defaultBatchSize;
    };
    const readVolumeLimitMb = () => {
        const raw = volumeSelect?.value === 'custom' ? volumeCustom?.value : volumeSelect?.value;
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed >= 1 ? Math.min(200, Math.floor(parsed)) : defaultVolumeMb;
    };
    const updateConfig = () => {
        const currentMode = mode();
        const isSafe = currentMode === 'safe';
        const isVolume = currentMode === 'volume';
        for (const opt of ['single', 'safe', 'volume']) {
            find(`[data-export-option="${opt}"]`)?.classList.toggle('is-selected', currentMode === opt);
        }
        if (batchRow) batchRow.hidden = !isSafe;
        if (volumeRow) volumeRow.hidden = !isVolume;
        if (batchCustom) batchCustom.hidden = !isSafe || batchSelect?.value !== 'custom';
        if (volumeCustom) volumeCustom.hidden = !isVolume || volumeSelect?.value !== 'custom';
        const batchSize = readBatchSize();
        const volumeMb = readVolumeLimitMb();
        const batchCount = sliceWorldbookExportBatches(names, batchSize).length;
        if (estimateEl) {
            const plan = isSafe
                ? (batchCount > 1 ? `预计分 ${batchCount} 批导出（每批 ${batchSize} 本）` : '预计 1 批导出')
                : isVolume
                    ? `按单卷 ${volumeMb} MB 自动分卷`
                    : '合并为 1 个 ZIP';
            estimateEl.innerHTML = `已选 <strong>${names.length}</strong> 本 · 体积待读取 · ${esc(plan)}`;
        }
        if (riskEl) {
            if (lowMemory && !isSafe && names.length > 30) {
                riskEl.hidden = false;
                riskEl.classList.remove('is-info');
                riskEl.textContent = `一次读取 ${names.length} 本在移动端（尤其 iOS）有较高概率因内存不足触发白屏或闪退，建议改用「按本数分批导出」。`;
            } else if (!lowMemory && names.length > 200) {
                riskEl.hidden = false;
                riskEl.classList.add('is-info');
                riskEl.textContent = '数量较多，打包可能需要数秒。';
            } else {
                riskEl.hidden = true;
                riskEl.classList.remove('is-info');
                riskEl.textContent = '';
            }
        }
        start.textContent = isSafe && batchCount > 1 ? `开始导出第 1 / ${batchCount} 批` : '开始导出';
    };
    config.addEventListener('change', updateConfig);
    config.addEventListener('input', updateConfig);
    updateConfig();
    close.addEventListener('click', () => { if (!exporting && !sharing) closeSubModal({ overlay }); });

    const runNext = async () => {
        if (closed || exporting || sharing || (session && !session.hasNext)) return null;
        exporting = true;
        start.disabled = true;
        close.disabled = true;
        config.hidden = true;
        progress.hidden = false;
        saveStatus.hidden = true;
        find('[data-export-next-note]').hidden = true;
        // Empty the DOM and local volume owner before the session releases its result.
        activeVolumes = [];
        volumesEl.innerHTML = '';
        volumesEl.hidden = true;
        details.hidden = true;
        list.innerHTML = '';
        const selectedMode = multiple ? mode() : 'single';
        session ||= createWorldbookExportSession(names, {
            mode: selectedMode,
            batchSize: readBatchSize(),
            volumeLimitMb: readVolumeLimitMb(),
            compact: multiple && find('[data-export-compact]').checked,
            limits: getBatchIoLimits(lowMemory),
            exportBatch: async (batch, options) => {
                const existingNames = await fetchWorldbookDirectoryNames();
                if (closed) return { blob: null, volumes: [], exported: [], failed: [] };
                return exportWorldbooksSequentially(batch, { ...options, existingNames });
            },
        });
        let result;
        try {
            result = await session.next({ onProgress: ({ done, total, currentName }) => {
                if (closed) return;
                const prefix = session.batchCount > 1 ? `第 ${session.batchIndex + 1} / ${session.batchCount} 批 · ` : '正在导出 · ';
                progress.textContent = `${prefix}${done}/${total} · ${currentName}`;
            } });
            if (closed || !result) return null;
            activeVolumes = result.volumes || [];
            const batchPrefix = session.batchCount > 1 ? `第 ${session.batchIndex + 1} / ${session.batchCount} 批 · ` : '';
            const totalVolBytes = activeVolumes.reduce((sum, v) => sum + (Number(v?.blob?.size) || 0), 0);
            if (result.failed.length === 0 && !result.error) {
                const volSummary = activeVolumes.length > 1
                    ? `共 ${activeVolumes.length} 个分卷`
                    : formatBytes(totalVolBytes);
                progress.textContent = `${batchPrefix}已导出 ${result.exported.length} 本（${volSummary}）`;
            } else {
                progress.textContent = `${batchPrefix}已导出 ${result.exported.length} 本 · 失败 ${result.failed.length} 本${result.error ? `：${result.error}` : ''}`;
            }
            if (activeVolumes.length) {
                volumesEl.hidden = false;
                volumesEl.innerHTML = activeVolumes.map((vol, idx) => `
                    <div class="wbo-batch-io-volume-row">
                        <div class="wbo-batch-io-volume-meta">
                            <span class="wbo-batch-io-volume-name" title="${esc(vol.filename)}">${esc(vol.filename)}</span>
                            <small class="wbo-batch-io-volume-sub">${vol.count} 本 · ${esc(formatBytes(vol.blob.size))}</small>
                        </div>
                        <div class="wbo-batch-io-volume-actions">
                            ${lowMemory
                                ? `<button type="button" class="wbo-btn wbo-btn-primary wbo-batch-io-volume-btn" data-save-volume="${idx}">保存</button>
                                   <button type="button" class="wbo-btn wbo-batch-io-volume-btn" data-copy-volume="${idx}">复制名</button>`
                                : `<button type="button" class="wbo-btn wbo-batch-io-volume-btn" data-volume-idx="${idx}">下载</button>`}
                        </div>
                    </div>`).join('');
                if (!multiple) triggerBlobDownload(activeVolumes[0].blob, activeVolumes[0].filename);
            }
            const rows = [
                ...result.exported.map(e => ({ filename: e.filename, status: 'imported', reason: '已打包' })),
                ...result.failed.map(e => ({ filename: e.name, status: 'failed', reason: e.error })),
            ];
            if (result.error) rows.push({ filename: '', status: 'failed', reason: result.error });
            list.innerHTML = rows.map(resultRowHtml).join('');
            details.hidden = !rows.length;
            details.open = Boolean(result.failed.length || result.error);
            summary.textContent = `查看 ${rows.length} 条导出明细${result.failed.length ? `（含 ${result.failed.length} 条失败）` : ''}`;
            return result;
        } catch (error) {
            const message = `批量导出失败：${String(error?.message || error)}`;
            if (result) result.error = message;
            else result = { blob: null, volumes: [], exported: [], failed: [], error: message };
            if (!closed) { progress.textContent = message; showToast('error', message); }
            return result;
        } finally {
            exporting = false;
            if (!closed) {
                close.disabled = false;
                start.disabled = false;
                start.hidden = !session.hasNext;
                find('[data-export-next-note]').hidden = !session.hasNext || !activeVolumes.length;
                if (session.hasNext) {
                    start.textContent = `继续导出下一批（第 ${session.batchIndex + 2} / ${session.batchCount} 批）`;
                }
            }
        }
    };
    start.addEventListener('click', runNext);
    // One delegated listener: it captures no old batch Blob or result.
    volumesEl.addEventListener('click', async ev => {
        const button = ev.target instanceof Element ? ev.target.closest('button') : null;
        if (!button || exporting || sharing || closed) return;
        const savingIndex = button.getAttribute('data-save-volume');
        const copyingIndex = button.getAttribute('data-copy-volume');
        const index = Number(savingIndex ?? copyingIndex ?? button.getAttribute('data-volume-idx'));
        const volume = activeVolumes[index];
        if (!volume?.blob) return;
        sharing = true;
        start.disabled = close.disabled = true;
        button.disabled = true;
        try {
            if (savingIndex !== null) {
                if (canShareFiles([volume])) {
                    const response = await shareFiles([volume]); // Never send multiple archives on mobile.
                    if (closed || response.cancelled) return;
                    if (response.shared) {
                        saveStatus.hidden = false;
                        saveStatus.textContent = '已提交系统分享面板。若系统未保留文件名，可点「复制名」后重命名。';
                        button.textContent = '已保存';
                        button.classList.add('is-done');
                        return;
                    }
                }
                triggerBlobDownload(volume.blob, volume.filename);
                if (!closed) {
                    saveStatus.hidden = false;
                    saveStatus.textContent = '已触发直接下载。若系统未保留文件名，可点「复制名」后重命名。';
                    button.textContent = '已保存';
                    button.classList.add('is-done');
                }
            } else if (copyingIndex !== null) {
                if (!globalThis.navigator?.clipboard?.writeText) throw new Error(`无法访问剪贴板，请手动复制：${volume.filename}`);
                await navigator.clipboard.writeText(volume.filename);
                if (!closed) {
                    button.textContent = '已复制';
                    button.classList.add('is-done');
                }
            } else {
                triggerBlobDownload(volume.blob, volume.filename);
                button.textContent = '已下载';
                button.classList.add('is-done');
            }
        } catch (error) {
            if (!closed) { saveStatus.hidden = false; saveStatus.textContent = String(error?.message || error); }
        } finally {
            sharing = false;
            if (!closed) { start.disabled = close.disabled = button.disabled = false; }
        }
    });
    if (!multiple) return runNext(); // Preserve direct single-book JSON export.
    return { overlay, modal, runNext };
}
