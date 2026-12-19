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
import { validateWorldbookFileName } from './core/worldbook-name.js';
import { isLowMemMobile } from './core/env.js';

export const BATCH_IO_LIMITS = Object.freeze({
    desktop: Object.freeze({ maxFiles: 50, maxFileBytes: 32 * 1024 * 1024, maxTotalBytes: 128 * 1024 * 1024, maxZipBytes: 160 * 1024 * 1024 }),
    lowMemory: Object.freeze({ maxFiles: 16, maxFileBytes: 8 * 1024 * 1024, maxTotalBytes: 24 * 1024 * 1024, maxZipBytes: 6 * 1024 * 1024 }),
});

const _batchExportObjectUrls = new Map();
let _batchExportUrlEventTarget = null;
let _batchExportUrlPageCleanup = null;

function unbindBatchExportUrlPageCleanup() {
    if (!_batchExportUrlEventTarget || !_batchExportUrlPageCleanup) return;
    _batchExportUrlEventTarget.removeEventListener?.('pagehide', _batchExportUrlPageCleanup);
    _batchExportUrlEventTarget.removeEventListener?.('unload', _batchExportUrlPageCleanup);
    _batchExportUrlEventTarget = null;
    _batchExportUrlPageCleanup = null;
}

function revokeBatchExportObjectUrl(url) {
    const timer = _batchExportObjectUrls.get(url);
    if (timer !== undefined) clearTimeout(timer);
    _batchExportObjectUrls.delete(url);
    try { URL.revokeObjectURL(url); } catch { /* Ignore unsupported or already released URLs. */ }
    if (_batchExportObjectUrls.size === 0) unbindBatchExportUrlPageCleanup();
}

/** Release every retained download URL when the page is leaving, including its timers. */
export function cleanupBatchWorldbookExportUrls() {
    for (const url of [..._batchExportObjectUrls.keys()]) revokeBatchExportObjectUrl(url);
    unbindBatchExportUrlPageCleanup();
}

/** Schedule normal download cleanup and bind a page lifecycle fallback for suspended tabs. */
export function scheduleBatchWorldbookExportUrlCleanup(url, delayMs = 1200) {
    if (!url) return;
    if (!_batchExportUrlPageCleanup) {
        const target = globalThis.window && typeof globalThis.window.addEventListener === 'function'
            ? globalThis.window
            : (typeof globalThis.addEventListener === 'function' ? globalThis : null);
        if (target) {
            _batchExportUrlEventTarget = target;
            _batchExportUrlPageCleanup = cleanupBatchWorldbookExportUrls;
            target.addEventListener('pagehide', _batchExportUrlPageCleanup);
            target.addEventListener('unload', _batchExportUrlPageCleanup);
        }
    }
    const previous = _batchExportObjectUrls.get(url);
    if (previous !== undefined) clearTimeout(previous);
    _batchExportObjectUrls.set(url, setTimeout(() => revokeBatchExportObjectUrl(url), Math.max(0, Number(delayMs) || 0)));
}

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

export function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
    if (value >= 1024) return `${Math.ceil(value / 1024)} KB`;
    return `${Math.round(value)} B`;
}

export function sanitizeExportFilename(rawName, usedNames = new Set(), extension = '.json') {
    const suffix = extension.startsWith('.') ? extension : `.${extension}`;
    const base = String(rawName ?? '')
        .trim()
        .replace(/\.json$/i, '')
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
        .replace(/\.{2,}/g, '_')
        .replace(/[. ]+$/g, '')
        .trim()
        .slice(0, 120) || 'worldbook';
    const used = new Set([...usedNames].map(lowerName));
    let candidate = base;
    let index = 1;
    while (used.has(`${candidate}${suffix}`.toLocaleLowerCase())) {
        candidate = `${base} (${index})`;
        index += 1;
    }
    usedNames.add(`${candidate}${suffix}`);
    return `${candidate}${suffix}`;
}

export function serializeWorldbookJson(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || !payload.entries || typeof payload.entries !== 'object' || Array.isArray(payload.entries)) {
        throw new Error('世界书内容缺少有效的 entries 字段');
    }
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

/** Build ZIP record parts with the STORE method so browsers can form a Blob without a flat copy. */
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
        if (nameBytes.length > 0xffff || data.byteLength > 0xffffffff) throw new Error('ZIP 条目超过格式上限');
        const crc = crc32(data);
        const local = new Uint8Array(30 + nameBytes.length);
        const localView = new DataView(local.buffer);
        writeU32(localView, 0, 0x04034b50);
        writeU16(localView, 4, 20);
        writeU16(localView, 6, 0x0800);
        writeU16(localView, 8, 0);
        writeU16(localView, 12, 33);
        writeU32(localView, 14, crc);
        writeU32(localView, 18, data.byteLength);
        writeU32(localView, 22, data.byteLength);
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
        writeU16(centralView, 10, 0);
        writeU16(centralView, 14, 33);
        writeU32(centralView, 16, crc);
        writeU32(centralView, 20, data.byteLength);
        writeU32(centralView, 24, data.byteLength);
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
                const allowed = await confirmOverwrite({ targetName: matchedName, filename: item.file.name });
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
                    if (saved.conflictName) reserved.add(saved.conflictName);
                    targetName = uniqueCaseInsensitiveName(baseName, reserved);
                    saved = await saveWorldbook(targetName, payload, {
                        deferRefresh: true,
                        batchConflictCheck: true,
                        expectedExistingName: '',
                    });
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
    let totalBytes = 0;
    const existingLower = existingNames === undefined ? null : new Set(existingNames.map(lowerName));
    for (let index = 0; index < names.length; index += 1) {
        const name = names[index];
        try {
            if (existingLower && !existingLower.has(lowerName(name))) throw new Error('世界书文件已不在当前目录');
            const payload = await loadWorldbook(name);
            const text = serializeWorldbookJson(payload);
            const bytes = new TextEncoder().encode(text);
            const nextTotalBytes = totalBytes + bytes.byteLength;
            const limit = names.length === 1 ? limits.maxTotalBytes : limits.maxZipBytes;
            if (nextTotalBytes > limit) throw new Error(`${names.length === 1 ? '导出文件' : 'ZIP 总体积'}超过上限 ${formatBytes(limit)}`);
            totalBytes = nextTotalBytes;
            exported.push({ filename: sanitizeExportFilename(name, used, '.json'), data: bytes });
        } catch (error) {
            failed.push({ name, error: String(error?.message || error || '读取失败') });
        } finally {
            onProgress({ done: index + 1, total: names.length, currentName: name });
            if (yieldBetween) await new Promise((resolve) => setTimeout(resolve, 0));
        }
    }
    const exportManifest = exported.map(({ filename }) => ({ filename }));
    if (exported.length === 0) return { blob: null, filename: '', exported: exportManifest, failed, error: failed[0]?.error || '没有可导出的世界书' };
    if (names.length === 1) {
        return { blob: new Blob([exported[0].data], { type: 'application/json' }), filename: exported[0].filename, exported: exportManifest, failed };
    }
    try {
        const { parts } = buildStoredZipParts(exported, { maxBytes: limits.maxZipBytes });
        return { blob: new Blob(parts, { type: 'application/zip' }), filename: 'worldbooks.zip', exported: exportManifest, failed };
    } catch (error) {
        return { blob: null, filename: '', exported: exportManifest, failed, error: String(error?.message || error) };
    }
}

function resultRowHtml(result) {
    const label = result.status === 'imported' ? '成功'
        : result.status === 'overwritten' ? '覆盖'
            : result.status === 'renamed' ? '重命名'
                : result.status === 'skipped' ? '跳过' : result.status === 'failed' ? '失败' : '等待';
    return `<li class="wbo-batch-io-result is-${esc(result.status)}"><span>${esc(label)} · ${esc(result.filename || result.name || '')}</span>${result.name ? `<span>→ ${esc(result.name)}</span>` : ''}${result.reason ? `<small>${esc(result.reason)}</small>` : ''}</li>`;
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
            <p class="wbo-subtle-tip">串行导入 ${selected.length} 个文件。上限：每批 ${limits.maxFiles} 个、单文件 ${formatBytes(limits.maxFileBytes)}、总计 ${formatBytes(limits.maxTotalBytes)}。超限文件会跳过并记录。</p>
            <label class="wbo-label">重名处理
                <select class="wbo-select" data-batch-import-policy>
                    <option value="rename" selected>自动编号重命名（默认）</option>
                    <option value="skip">跳过重名</option>
                    <option value="overwrite">覆盖（逐本再次确认）</option>
                </select>
            </label>
            <label class="wbo-label">导入后分组
                <select class="wbo-select" data-batch-import-group>${groupOptions}</select>
            </label>
            <p class="wbo-subtle-tip">当前按文件名预估 ${conflictCount} 个重名，实际冲突会在逐本读取后复核。</p>
            <div class="wbo-batch-io-progress" data-batch-import-progress hidden></div>
            <ol class="wbo-batch-io-results" data-batch-import-results hidden></ol>
            <div class="wbo-modal-footer wbo-footer-pair">
                <button type="button" class="wbo-btn wbo-btn-primary" data-batch-import-start>开始导入</button>
                <button type="button" class="wbo-btn" data-batch-import-close>关闭</button>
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
        const policy = modal.querySelector('[data-batch-import-policy]')?.value || 'rename';
        const groupId = modal.querySelector('[data-batch-import-group]')?.value || '';
        start.disabled = true;
        close.disabled = true;
        progress.hidden = false;
        resultsEl.hidden = false;
        try {
            const { results, summary } = await importWorldbooksSequentially(selected, {
                policy,
                limits,
                existingNames: await fetchLatestWorldbookNamesForConflict() || getWorldNames(),
                groupId,
                confirmOverwrite: async ({ targetName, filename }) => openConfirmDialog({
                    title: '确认覆盖世界书',
                    message: `文件「${filename}」将覆盖现有世界书「${targetName}」。此操作无法撤销，确认继续吗？`,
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
            start.hidden = true;
        }
    });
    return { overlay, modal };
}

export async function exportBatchWorldbooks(bookNames, { lowMemory = isLowMemMobile() } = {}) {
    const limits = getBatchIoLimits(lowMemory);
    const names = [...new Set(Array.from(bookNames || [], (name) => String(name ?? '').trim()).filter(Boolean))];
    if (names.length === 0) return { exported: [], failed: [], error: '请先选择世界书' };
    let exporting = true;
    const { overlay, modal } = createSubModal('导出选中世界书', `
        <div class="wbo-batch-io-export">
            <div data-batch-export-progress>正在导出 0/${names.length}</div>
            <ol class="wbo-batch-io-results" data-batch-export-results></ol>
            <div class="wbo-modal-footer"><button type="button" class="wbo-btn" data-batch-export-close disabled>关闭</button></div>
        </div>
    `, {
        small: true,
        autoHeight: true,
        stack: true,
        windowClass: 'wbo-batch-io-modal',
        closeProtection: {
            isProtected: () => exporting,
            requestClose: () => { if (!exporting && overlay.isConnected) closeSubModal({ overlay }); },
        },
    });
    const progress = modal.querySelector('[data-batch-export-progress]');
    const list = modal.querySelector('[data-batch-export-results]');
    const close = modal.querySelector('[data-batch-export-close]');
    let downloaded = false;
    close?.addEventListener('click', () => closeSubModal({ overlay }));
    const directoryNames = await fetchWorldbookDirectoryNames();
    const result = await exportWorldbooksSequentially(names, {
        limits,
        existingNames: directoryNames,
        onProgress: ({ done, total, currentName }) => { progress.textContent = `正在导出 ${done}/${total} · ${currentName}`; },
    });
    if (result.blob) {
        let url = '';
        let anchor = null;
        try {
            url = URL.createObjectURL(result.blob);
            anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = result.filename;
            anchor.hidden = true;
            document.body.appendChild(anchor);
            anchor.click();
            scheduleBatchWorldbookExportUrlCleanup(url);
            url = '';
            downloaded = true;
            progress.textContent = `已导出 ${result.exported.length} 本${result.failed.length ? `，失败 ${result.failed.length} 本` : ''}`;
        } catch (error) {
            result.error = String(error?.message || error || '下载失败');
            progress.textContent = result.error;
        } finally {
            anchor?.remove();
            if (url) revokeBatchExportObjectUrl(url);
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
    exporting = false;
    close.disabled = false;
    if (result.failed.length > 0 || result.error) showToast(downloaded && result.exported.length > 0 ? 'warning' : 'error', result.error || `导出 ${result.exported.length} 本，失败 ${result.failed.length} 本：${result.failed[0]?.error || ''}`);
    else showToast('success', result.exported.length === 1 ? `已下载 ${result.filename}` : `已下载 ZIP，共 ${result.exported.length} 本`);
    return result;
}
