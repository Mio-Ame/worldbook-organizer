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
import { canShareFiles, shareFiles, triggerBlobDownload } from './download-url.js';
export {
    cleanupDownloadUrls as cleanupBatchWorldbookExportUrls,
    scheduleDownloadUrlCleanup as scheduleBatchWorldbookExportUrlCleanup,
} from './download-url.js';

export const BATCH_IO_LIMITS = Object.freeze({
    desktop: Object.freeze({ maxFiles: 50, maxFileBytes: 32 * 1024 * 1024, maxTotalBytes: 128 * 1024 * 1024, maxZipBytes: 160 * 1024 * 1024 }),
    lowMemory: Object.freeze({ maxFiles: 16, maxFileBytes: 8 * 1024 * 1024, maxTotalBytes: 24 * 1024 * 1024, maxZipBytes: 16 * 1024 * 1024 }),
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

/** Count pretty-printed JSON UTF-8 bytes without building a full string or byte buffer. */
function estimatePrettyJsonBytes(payload, maxBytes = Infinity, limitMessage = '') {
    let bytes = 0;
    const ancestors = new WeakSet();
    const add = (count) => {
        bytes += count;
        if (bytes > maxBytes) throw new Error(limitMessage || `JSON 超过安全序列化上限 ${formatBytes(maxBytes)}`);
    };
    const indentation = (depth) => add(depth * 2);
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
                add(1);
                add(task.depth * 2);
                if (task.array) add(1);
                else add(1);
                ancestors.delete(task.value);
                continue;
            }
            if (task.index > 0) add(1);
            add(1);
            indentation(task.depth + 1);
            if (Object.hasOwn(next.value, 'key')) {
                add(quotedJsonUtf8Length(String(next.value.key)));
                add(2);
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
            add(1);
            indentation(task.depth + 1);
            if (Object.hasOwn(first.value, 'key')) {
                add(quotedJsonUtf8Length(String(first.value.key)));
                add(2);
            }
            stack.push({ type: 'container', value, iterator, depth: task.depth, array, index: 1 });
            stack.push({ type: 'value', value: first.value.value, depth: task.depth + 1, inArray: array });
        }
    }
    return bytes;
}

export function serializeWorldbookJson(payload, { maxBytes = Infinity, limitMessage = '' } = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || !payload.entries || typeof payload.entries !== 'object' || Array.isArray(payload.entries)) {
        throw new Error('世界书内容缺少有效的 entries 字段');
    }
    estimatePrettyJsonBytes(payload, maxBytes, limitMessage);
    return JSON.stringify(payload, null, 2);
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
                const text = serializeWorldbookJson(payload, { maxBytes: serializationLimit, limitMessage });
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
            if (yieldBetween) await new Promise((resolve) => setTimeout(resolve, 0));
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

export async function exportBatchWorldbooks(bookNames, { lowMemory = isLowMemMobile(), title = '导出选中世界书' } = {}) {
    const limits = getBatchIoLimits(lowMemory);
    const names = [...new Set(Array.from(bookNames || [], (name) => String(name ?? '').trim()).filter(Boolean))];
    if (names.length === 0) return { exported: [], failed: [], error: '请先选择世界书' };
    let exporting = true;
    let activeVolumes = [];
    const { overlay, modal } = createSubModal(title, `
        <div class="wbo-batch-io-export">
            <div data-batch-export-progress>正在导出 0/${names.length}</div>
            <div class="wbo-batch-io-volumes" data-batch-export-volumes hidden></div>
            <details class="wbo-batch-io-details" data-batch-export-details hidden>
                <summary class="wbo-batch-io-details-summary" data-batch-export-details-summary>查看导出明细</summary>
                <ol class="wbo-batch-io-results" data-batch-export-results></ol>
            </details>
            <div class="wbo-modal-footer"><button type="button" class="wbo-btn" data-batch-export-close disabled>关闭</button></div>
        </div>
    `, {
        small: true,
        autoHeight: true,
        stack: true,
        windowClass: 'wbo-batch-io-modal',
        onCleanup: () => { activeVolumes = []; },
        closeProtection: {
            isProtected: () => exporting,
            requestClose: () => { if (!exporting && overlay.isConnected) closeSubModal({ overlay }); },
        },
    });
    const progress = modal.querySelector('[data-batch-export-progress]');
    const volumesEl = modal.querySelector('[data-batch-export-volumes]');
    const detailsEl = modal.querySelector('[data-batch-export-details]');
    const detailsSummary = modal.querySelector('[data-batch-export-details-summary]');
    const list = modal.querySelector('[data-batch-export-results]');
    const close = modal.querySelector('[data-batch-export-close]');
    let downloaded = false;
    close?.addEventListener('click', () => closeSubModal({ overlay }));
    let result = null;
    try {
        const directoryNames = await fetchWorldbookDirectoryNames();
        result = await exportWorldbooksSequentially(names, {
            limits,
            existingNames: directoryNames,
            splitVolumes: true,
            onProgress: ({ done, total, currentName }) => { progress.textContent = `正在导出 ${done}/${total} · ${currentName}`; },
        });
        const volumes = Array.isArray(result.volumes) && result.volumes.length > 0
            ? result.volumes
            : (result.blob ? [{ blob: result.blob, filename: result.filename, count: result.exported.length, bytes: result.blob.size }] : []);
        activeVolumes = volumes;
        if (volumes.length > 0) {
            const supportsMobileShare = lowMemory && canShareFiles(volumes);
            if (supportsMobileShare) {
                downloaded = true;
                progress.textContent = volumes.length > 1
                    ? `已压缩打包 ${result.exported.length} 本为 ${volumes.length} 个分卷，点击下方按钮可一次性保存全部分卷${result.failed.length ? `（失败 ${result.failed.length} 本）` : ''}`
                    : `已压缩打包 ${result.exported.length} 本（${formatBytes(volumes[0].bytes)}），点击下方「保存到文件」保存${result.failed.length ? `（失败 ${result.failed.length} 本）` : ''}`;
                if (volumesEl) {
                    volumesEl.hidden = false;
                    const shareAllLabel = volumes.length > 1
                        ? `一次保存全部 ${volumes.length} 个分卷`
                        : `保存到文件（${esc(volumes[0].filename)}）`;
                    const volumeRowsHtml = volumes.map((vol, idx) => `
                        <div class="wbo-batch-io-volume-row">
                            <div class="wbo-batch-io-volume-meta">
                                <span class="wbo-batch-io-volume-name">${esc(vol.filename)}</span>
                                <span class="wbo-batch-io-volume-sub">${volumes.length > 1 ? `第 ${idx + 1}/${volumes.length} 卷 · ` : ''}${vol.count} 本 · ${esc(formatBytes(vol.bytes))}</span>
                            </div>
                            <button type="button" class="wbo-btn wbo-batch-io-volume-btn" data-volume-idx="${idx}">${volumes.length > 1 ? '单独保存' : '直接下载'}</button>
                        </div>
                    `).join('');
                    volumesEl.innerHTML = `
                        <button type="button" class="wbo-btn wbo-btn-primary wbo-batch-io-share-all" data-share-all="1">${shareAllLabel}</button>
                        ${volumeRowsHtml}
                    `;
                    volumesEl.addEventListener('click', async (ev) => {
                        const shareBtn = ev.target instanceof Element ? ev.target.closest('[data-share-all]') : null;
                        if (shareBtn) {
                            const res = await shareFiles(activeVolumes);
                            if (res.shared) {
                                shareBtn.textContent = volumes.length > 1 ? `已保存全部 ${volumes.length} 个分卷（点击再次保存）` : '已保存（点击再次保存）';
                                volumesEl.querySelectorAll('[data-volume-idx]').forEach((b) => { b.classList.add('is-done'); });
                            } else if (!res.cancelled) {
                                try {
                                    triggerBlobDownload(activeVolumes[0].blob, activeVolumes[0].filename);
                                } catch (err) {
                                    showToast('error', `保存失败：${String(err?.message || err)}`);
                                }
                            }
                            return;
                        }
                        const btn = ev.target instanceof Element ? ev.target.closest('[data-volume-idx]') : null;
                        if (!btn) return;
                        const idx = Number(btn.getAttribute('data-volume-idx'));
                        const vol = activeVolumes[idx];
                        if (!vol?.blob) return;
                        if (volumes.length > 1 && canShareFiles([vol])) {
                            const res = await shareFiles([vol]);
                            if (res.shared) {
                                btn.classList.add('is-done');
                                btn.textContent = '已保存';
                                return;
                            }
                            if (res.cancelled) return;
                        }
                        try {
                            triggerBlobDownload(vol.blob, vol.filename);
                            btn.classList.add('is-done');
                            btn.textContent = '已下载';
                        } catch (err) {
                            showToast('error', `下载 ${vol.filename} 失败：${String(err?.message || err)}`);
                        }
                    });
                }
            } else {
                try {
                    triggerBlobDownload(volumes[0].blob, volumes[0].filename);
                    downloaded = true;
                    if (volumes.length > 1) {
                        progress.textContent = `已打包 ${result.exported.length} 本为 ${volumes.length} 个分卷（第 1 卷已开始下载，请依次点击下方分卷保存）${result.failed.length ? `，失败 ${result.failed.length} 本` : ''}`;
                    } else {
                        progress.textContent = `已导出 ${result.exported.length} 本${result.failed.length ? `，失败 ${result.failed.length} 本` : ''}`;
                    }
                } catch (error) {
                    result.error = String(error?.message || error || '下载失败');
                    progress.textContent = result.error;
                }
                if (volumesEl && volumes.length > 1) {
                    volumesEl.hidden = false;
                    volumesEl.innerHTML = volumes.map((vol, idx) => `
                        <div class="wbo-batch-io-volume-row">
                            <div class="wbo-batch-io-volume-meta">
                                <span class="wbo-batch-io-volume-name">${esc(vol.filename)}</span>
                                <span class="wbo-batch-io-volume-sub">第 ${idx + 1}/${volumes.length} 卷 · ${vol.count} 本 · ${esc(formatBytes(vol.bytes))}</span>
                            </div>
                            <button type="button" class="wbo-btn wbo-batch-io-volume-btn${idx === 0 && downloaded ? ' is-done' : ''}" data-volume-idx="${idx}">${idx === 0 && downloaded ? '重新下载' : '下载'}</button>
                        </div>
                    `).join('');
                    volumesEl.addEventListener('click', (ev) => {
                        const btn = ev.target instanceof Element ? ev.target.closest('[data-volume-idx]') : null;
                        if (!btn) return;
                        const idx = Number(btn.getAttribute('data-volume-idx'));
                        const vol = activeVolumes[idx];
                        if (!vol?.blob) return;
                        try {
                            triggerBlobDownload(vol.blob, vol.filename);
                            btn.classList.add('is-done');
                            btn.textContent = '已下载';
                        } catch (err) {
                            showToast('error', `下载 ${vol.filename} 失败：${String(err?.message || err)}`);
                        }
                    });
                }
            }
        } else {
            progress.textContent = result.error || '导出失败';
        }
        const rows = [
            ...result.exported.map((entry) => ({
                filename: entry.filename,
                status: downloaded ? 'imported' : 'failed',
                reason: downloaded ? '' : (result.error || '未下载导出文件'),
            })),
            ...result.failed.map((entry) => ({ filename: entry.name, status: 'failed', reason: entry.error })),
        ];
        if (result.error && result.exported.length === 0 && result.failed.length === 0) {
            rows.push({ filename: '', status: 'failed', reason: result.error });
        }
        list.innerHTML = rows.map(resultRowHtml).join('');
        if (detailsEl) {
            const failedCount = rows.filter((entry) => entry.status === 'failed').length;
            detailsEl.hidden = rows.length === 0;
            detailsEl.open = failedCount > 0;
            if (detailsSummary) {
                detailsSummary.textContent = failedCount > 0
                    ? `查看 ${rows.length} 条导出明细（含 ${failedCount} 条失败）`
                    : `查看 ${rows.length} 条导出明细`;
            }
        }
        if (result.failed.length > 0 || result.error) showToast(downloaded && result.exported.length > 0 ? 'warning' : 'error', result.error || `导出 ${result.exported.length} 本，失败 ${result.failed.length} 本：${result.failed[0]?.error || ''}`);
        else if (volumes.length > 1) showToast('success', `已拆分为 ${volumes.length} 个分卷（共 ${result.exported.length} 本），第 1 卷已开始下载`);
        else showToast('success', result.exported.length === 1 ? `已下载 ${result.filename}` : `已下载 ZIP，共 ${result.exported.length} 本`);
        return result;
    } catch (error) {
        const message = `批量导出失败：${String(error?.message || error || '未知错误')}`;
        result ||= { blob: null, filename: '', exported: [], failed: [], error: message };
        result.error ||= message;
        if (progress?.isConnected) progress.textContent = message;
        if (list?.isConnected) {
            const rows = result.failed.map((entry) => ({ filename: entry.name, status: 'failed', reason: entry.error }));
            if (rows.length === 0) rows.push({ filename: '', status: 'failed', reason: message });
            list.innerHTML = rows.map(resultRowHtml).join('');
        }
        showToast('error', message);
        return result;
    } finally {
        exporting = false;
        if (close) close.disabled = false;
    }
}
