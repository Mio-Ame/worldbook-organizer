/** Zero-dependency streaming ZIP entry reader for batch worldbook import. */

export const WBO_GROUPS_MANIFEST_FILENAME = '_wbo-groups-manifest.json';
export const WBO_GROUPS_MANIFEST_FORMAT = 'wbo-batch-groups-v1';

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;
const MAX_EOCD_TAIL = 22 + 65535;
const UTF8_DECODER = new TextDecoder('utf-8');

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let value = n;
        for (let bit = 0; bit < 8; bit += 1) {
            value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
        }
        table[n] = value >>> 0;
    }
    return table;
})();

export function crc32Bytes(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
        crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

export function isZipFile(file) {
    if (!file) return false;
    const name = String(file?.name || '').trim();
    const type = String(file?.type || '').trim().toLowerCase();
    return /\.zip$/i.test(name) || type === 'application/zip' || type === 'application/x-zip-compressed';
}

function asBlobLike(source) {
    if (source && typeof source.slice === 'function' && Number.isFinite(Number(source.size))) {
        return {
            size: Number(source.size),
            async readSlice(start, end) {
                const buf = await source.slice(start, end).arrayBuffer();
                return new Uint8Array(buf);
            },
            sliceStream(start, end) {
                const sliced = source.slice(start, end);
                if (typeof sliced.stream === 'function') return sliced.stream();
                return new Blob([sliced]).stream();
            },
        };
    }
    let bytes = null;
    if (source instanceof Uint8Array) bytes = source;
    else if (source instanceof ArrayBuffer) bytes = new Uint8Array(source);
    else if (ArrayBuffer.isView(source)) bytes = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    if (!bytes) throw new Error('无效的 ZIP 数据源');
    return {
        size: bytes.byteLength,
        async readSlice(start, end) {
            return bytes.subarray(start, end);
        },
        sliceStream(start, end) {
            return new Blob([bytes.subarray(start, end)]).stream();
        },
    };
}

/**
 * Validate and classify a ZIP entry path.
 * - Rejects absolute paths, drive prefixes, NUL/control chars, and `..` traversal.
 * - Ignores directories, `__MACOSX/`, hidden dot-files (`._*`, `.DS_Store`), and non-JSON files.
 * - Recognizes `_wbo-groups-manifest.json` as group metadata rather than a worldbook.
 */
export function sanitizeZipEntryName(rawName) {
    const raw = String(rawName ?? '');
    if (!raw) return { ok: false, ignored: true, reason: '', isManifest: false, basename: '' };
    if (/[\u0000-\u001f\u007f]/.test(raw)) {
        return { ok: false, ignored: false, reason: '拦截不安全路径（包含非法控制字符）', isManifest: false, basename: '' };
    }
    if (raw.startsWith('/') || raw.startsWith('\\') || /^[A-Za-z]:/.test(raw)) {
        return { ok: false, ignored: false, reason: '拦截不安全路径（禁止绝对路径）', isManifest: false, basename: '' };
    }
    const rawSegments = raw.split(/[/\\]/);
    if (rawSegments.some((seg) => seg === '..')) {
        return { ok: false, ignored: false, reason: '拦截不安全路径（包含路径穿越 ..）', isManifest: false, basename: '' };
    }
    if (raw.endsWith('/') || raw.endsWith('\\')) {
        return { ok: false, ignored: true, reason: '', isManifest: false, basename: '' };
    }
    const segments = rawSegments.filter((seg) => seg && seg !== '.');
    if (segments.length === 0) {
        return { ok: false, ignored: true, reason: '', isManifest: false, basename: '' };
    }
    if (segments.some((seg) => seg.toUpperCase() === '__MACOSX')) {
        return { ok: false, ignored: true, reason: '', isManifest: false, basename: '' };
    }
    const basename = segments[segments.length - 1].trim();
    if (!basename || basename.startsWith('.')) {
        return { ok: false, ignored: true, reason: '', isManifest: false, basename: '' };
    }
    if (basename.toLowerCase() === WBO_GROUPS_MANIFEST_FILENAME) {
        return { ok: true, ignored: false, reason: '', isManifest: true, basename: WBO_GROUPS_MANIFEST_FILENAME };
    }
    if (!/\.json$/i.test(basename)) {
        return { ok: false, ignored: true, reason: '', isManifest: false, basename: '' };
    }
    return { ok: true, ignored: false, reason: '', isManifest: false, basename };
}

/**
 * Read ONLY the ZIP End of Central Directory (EOCD) and Central Directory.
 * Never decompresses or buffers file payloads.
 */
export async function readZipDirectory(source, { maxEntries = 4000 } = {}) {
    const blob = asBlobLike(source);
    if (blob.size < 22) throw new Error('不是有效的 ZIP 压缩包（文件过小）');
    const tailLen = Math.min(blob.size, MAX_EOCD_TAIL);
    const tail = await blob.readSlice(blob.size - tailLen, blob.size);
    const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

    let eocdPos = -1;
    for (let pos = tail.byteLength - 22; pos >= 0; pos -= 1) {
        if (tailView.getUint32(pos, true) === EOCD_SIGNATURE) {
            const commentLen = tailView.getUint16(pos + 20, true);
            if (pos + 22 + commentLen === tail.byteLength) {
                eocdPos = pos;
                break;
            }
        }
    }
    if (eocdPos < 0) throw new Error('不是有效的 ZIP 压缩包（未找到目录尾记录）');

    const totalEntries = tailView.getUint16(eocdPos + 10, true);
    const cdSize = tailView.getUint32(eocdPos + 12, true);
    const cdOffset = tailView.getUint32(eocdPos + 16, true);

    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
        throw new Error('暂不支持 ZIP64 格式压缩包');
    }
    if (totalEntries > maxEntries) {
        throw new Error(`ZIP 条目数超过安全上限 ${maxEntries}`);
    }
    if (cdOffset + cdSize > blob.size) {
        throw new Error('ZIP 目录表范围异常或压缩包已损坏');
    }

    const cdBytes = await blob.readSlice(cdOffset, cdOffset + cdSize);
    const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);

    const entries = [];
    const rejectedEntries = [];
    let manifestEntry = null;
    let offset = 0;

    for (let i = 0; i < totalEntries; i += 1) {
        if (offset + 46 > cdBytes.byteLength) {
            throw new Error('ZIP 目录表意外截断');
        }
        if (cdView.getUint32(offset, true) !== CD_SIGNATURE) {
            throw new Error('ZIP 目录表记录签名无效');
        }
        const flags = cdView.getUint16(offset + 8, true);
        const method = cdView.getUint16(offset + 10, true);
        const crc32 = cdView.getUint32(offset + 16, true);
        const compressedSize = cdView.getUint32(offset + 20, true);
        const uncompressedSize = cdView.getUint32(offset + 24, true);
        const nameLen = cdView.getUint16(offset + 28, true);
        const extraLen = cdView.getUint16(offset + 30, true);
        const commentLen = cdView.getUint16(offset + 32, true);
        const localHeaderOffset = cdView.getUint32(offset + 42, true);

        const nextOffset = offset + 46 + nameLen + extraLen + commentLen;
        if (nextOffset > cdBytes.byteLength) {
            throw new Error('ZIP 目录表条目长度越界');
        }
        const nameBytes = cdBytes.subarray(offset + 46, offset + 46 + nameLen);
        const rawName = UTF8_DECODER.decode(nameBytes);
        offset = nextOffset;

        const classified = sanitizeZipEntryName(rawName);
        if (!classified.ok) {
            if (!classified.ignored) {
                rejectedEntries.push({ rawName, reason: classified.reason });
            }
            continue;
        }
        const record = {
            rawName,
            basename: classified.basename,
            isManifest: classified.isManifest,
            encrypted: Boolean(flags & 0x0001),
            flags,
            method,
            crc32,
            compressedSize,
            uncompressedSize,
            localHeaderOffset,
        };
        if (classified.isManifest) {
            if (!manifestEntry) manifestEntry = record;
        } else {
            entries.push(record);
        }
    }

    return { entries, manifestEntry, rejectedEntries, totalEntries };
}

/**
 * Read and decompress a single ZIP entry on demand with strict streaming size limits.
 * Supports Stored (method 0) and Deflate (method 8 via native DecompressionStream).
 */
export async function readZipEntryBytes(source, entry, { maxBytes = Infinity } = {}) {
    if (!entry) throw new Error('缺少 ZIP 条目元数据');
    if (entry.encrypted) throw new Error('ZIP 条目已加密，暂不支持读取');
    if (entry.method !== 0 && entry.method !== 8) {
        throw new Error(`不支持的 ZIP 压缩算法（method ${entry.method}）`);
    }
    const limit = Number.isFinite(Number(maxBytes)) ? Math.max(0, Number(maxBytes)) : Infinity;
    if (entry.uncompressedSize > limit) {
        throw new Error(`ZIP 条目声明解压体积超过上限（${entry.uncompressedSize} B）`);
    }

    const blob = asBlobLike(source);
    if (entry.localHeaderOffset + 30 > blob.size) {
        throw new Error('ZIP 本地文件头位置越界');
    }
    const lfh = await blob.readSlice(entry.localHeaderOffset, entry.localHeaderOffset + 30);
    const lfhView = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
    if (lfhView.getUint32(0, true) !== LFH_SIGNATURE) {
        throw new Error('ZIP 本地文件头签名无效');
    }
    const localNameLen = lfhView.getUint16(26, true);
    const localExtraLen = lfhView.getUint16(28, true);
    const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataStart > blob.size || dataEnd > blob.size || dataEnd < dataStart) {
        throw new Error('ZIP 条目数据范围越界');
    }

    let output;
    if (entry.method === 0) {
        if (entry.compressedSize > limit) {
            throw new Error(`ZIP 条目体积超过上限（${entry.compressedSize} B）`);
        }
        if (entry.compressedSize !== entry.uncompressedSize) {
            throw new Error('ZIP Stored 条目大小与目录声明不一致');
        }
        const raw = await blob.readSlice(dataStart, dataEnd);
        output = raw instanceof Uint8Array ? new Uint8Array(raw) : new Uint8Array(raw);
    } else {
        if (typeof globalThis.DecompressionStream !== 'function') {
            throw new Error('当前环境不支持原生 ZIP 解压（缺少 DecompressionStream）');
        }
        let decompressedStream;
        try {
            decompressedStream = blob.sliceStream(dataStart, dataEnd).pipeThrough(new DecompressionStream('deflate-raw'));
        } catch (err) {
            throw new Error(`原生 ZIP 解压初始化失败：${String(err?.message || err)}`);
        }
        const reader = decompressedStream.getReader();
        const chunks = [];
        let totalBytes = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
                totalBytes += chunk.byteLength;
                if (totalBytes > limit) {
                    try { await reader.cancel(); } catch { /* ignore cancel error */ }
                    throw new Error('ZIP 条目解压体积超过安全上限（已中止读取）');
                }
                chunks.push(chunk);
            }
        } finally {
            try { reader.releaseLock(); } catch { /* ignore */ }
        }
        if (totalBytes !== entry.uncompressedSize) {
            throw new Error(`ZIP 条目实际解压大小（${totalBytes} B）与目录声明（${entry.uncompressedSize} B）不一致`);
        }
        output = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
            output.set(chunk, offset);
            offset += chunk.byteLength;
        }
    }

    const actualCrc = crc32Bytes(output);
    if (actualCrc !== (entry.crc32 >>> 0)) {
        throw new Error('ZIP 条目 CRC32 校验失败（文件可能已损坏）');
    }
    return output;
}

function sanitizeManifestColor(color) {
    const clean = String(color ?? '').trim();
    if (!clean) return '';
    if (/^#[0-9a-f]{3,8}$/i.test(clean) || /^(rgb|hsl)a?\([^;{}<>]{1,64}\)$/i.test(clean)) {
        return clean;
    }
    return '';
}

/**
 * Parse `_wbo-groups-manifest.json` safely. Returns null on invalid/unsupported payloads.
 */
export function parseWboGroupsManifest(rawTextOrBytes) {
    try {
        const text = typeof rawTextOrBytes === 'string'
            ? rawTextOrBytes
            : UTF8_DECODER.decode(rawTextOrBytes instanceof Uint8Array ? rawTextOrBytes : new Uint8Array(rawTextOrBytes));
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        if (parsed.format !== WBO_GROUPS_MANIFEST_FORMAT) return null;
        if (!Array.isArray(parsed.groups) || !parsed.books || typeof parsed.books !== 'object' || Array.isArray(parsed.books)) {
            return null;
        }
        const groupsById = new Map();
        const groups = [];
        for (const item of parsed.groups) {
            if (!item || typeof item !== 'object') continue;
            const id = String(item.id ?? '').trim();
            const name = String(item.name ?? '').trim();
            if (!id || !name || groupsById.has(id)) continue;
            const group = { id, name, color: sanitizeManifestColor(item.color) };
            groupsById.set(id, group);
            groups.push(group);
        }
        const booksByFilename = new Map();
        const booksByName = new Map();
        const books = {};
        for (const [rawFilename, meta] of Object.entries(parsed.books)) {
            if (!meta || typeof meta !== 'object') continue;
            const filename = String(rawFilename ?? '').trim();
            const bookName = String(meta.name ?? '').trim();
            const groupId = String(meta.groupId ?? '').trim();
            const group = groupsById.get(groupId);
            if (!filename || !group) continue;
            const entry = { name: bookName, groupId, group };
            books[filename] = { name: bookName, groupId };
            booksByFilename.set(filename.toLocaleLowerCase(), entry);
            if (bookName) booksByName.set(bookName.toLocaleLowerCase(), entry);
        }
        if (groups.length === 0 || booksByFilename.size === 0) return null;
        return {
            format: WBO_GROUPS_MANIFEST_FORMAT,
            exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
            groups,
            groupsById,
            books,
            booksByFilename,
            booksByName,
        };
    } catch {
        return null;
    }
}
