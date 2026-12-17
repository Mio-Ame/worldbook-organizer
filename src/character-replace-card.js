import { createNewRawWorldEntry, deepClone, mergeEntryPatchOntoRaw } from './core.js';
import { alignWorldbookEntriesForStitch } from './core/stitch.js';
import { compareEntryDrafts, createDraftFromEntry, sortReplacementPairs } from './stitch-entry-differences.js';

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const MAX_REPLACEMENT_CARD_BYTES = 32 * 1024 * 1024;

function parseCard(json) {
    const card = JSON.parse(json);
    if (!card?.data || typeof card.data !== 'object' || Array.isArray(card.data) || !String(card.data.name || card.name || '').trim()) {
        throw new Error('请选择带角色数据的 PNG 或 JSON 卡文件。');
    }
    return card;
}

function readPngChunks(bytes) {
    if (!pngSignature.every((byte, i) => bytes[i] === byte)) throw new Error('PNG 文件格式不正确。');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunks = [];
    for (let offset = 8; offset + 12 <= bytes.length;) {
        const length = view.getUint32(offset);
        const end = offset + 12 + length;
        if (end > bytes.length) break;
        const type = decoder.decode(bytes.subarray(offset + 4, offset + 8));
        const data = bytes.subarray(offset + 8, end - 4);
        const separator = type === 'tEXt' ? data.indexOf(0) : -1;
        const key = separator >= 0 ? decoder.decode(data.subarray(0, separator)) : '';
        chunks.push({ type, key, separator, data, raw: bytes.subarray(offset, end) });
        if (type === 'IEND') return chunks;
        offset = end;
    }
    throw new Error('PNG 文件不完整。');
}

function decodeCardChunk(chunk) {
    const base64 = decoder.decode(chunk.data.subarray(chunk.separator + 1));
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return parseCard(decoder.decode(bytes));
}

export async function readReplacementCard(file) {
    const format = file.name.split('.').at(-1)?.toLowerCase();
    const isJson = format === 'json';
    if (!isJson && format !== 'png' && file.type !== 'image/png') throw new Error('请选择本地 PNG 或 JSON 角色卡。');
    const bytes = Number(file?.size ?? 0);
    if (Number.isFinite(bytes) && bytes > MAX_REPLACEMENT_CARD_BYTES) {
        throw new Error(`角色卡文件过大（${(bytes / 1024 / 1024).toFixed(1)} MB），单个文件上限 ${MAX_REPLACEMENT_CARD_BYTES / (1024 * 1024)} MB。`);
    }
    if (isJson) return { file, format, card: parseCard(await file.text()) };
    return readReplacementImage(file);
}

/** Read a gallery-selected original PNG character card (never JSON or another image format). */
export async function readReplacementCardFile(file) {
    const format = String(file?.name || '').split('.').at(-1)?.toLowerCase();
    if (format !== 'png' && file?.type !== 'image/png') {
        throw new Error('请选择保留角色卡数据的原始 PNG 角色卡文件。');
    }
    const preview = await readReplacementCard(file);
    if (preview?.format !== 'png' || !preview.card) {
        throw new Error('请选择保留角色卡数据的原始 PNG 角色卡文件。');
    }
    return preview;
}

async function readReplacementImage(file) {
    const format = 'png';
    const chunks = readPngChunks(new Uint8Array(await file.arrayBuffer()));
    for (const key of ['ccv3', 'chara']) {
        for (const chunk of chunks.filter(item => item.key === key)) {
            try {
                return { file, format, card: decodeCardChunk(chunk), chunks };
            } catch { /* Try the other metadata chunk. */ }
        }
    }
    throw new Error('PNG 里没有可读取的角色卡元数据。');
}

function bindCard(card, name) {
    const copy = deepClone(card);
    if (!copy.data || typeof copy.data !== 'object') copy.data = {};
    copy.data.extensions = { ...copy.data.extensions, world: name };
    delete copy.data.character_book;
    if ('character_book' in copy) delete copy.character_book;
    return copy;
}

function encodeCardChunk(key, card) {
    const json = encoder.encode(JSON.stringify(card));
    const parts = [];
    for (let i = 0; i < json.length; i += 8192) {
        parts.push(String.fromCharCode(...json.subarray(i, i + 8192)));
    }
    const data = encoder.encode(key + '\0' + btoa(parts.join('')));
    const raw = new Uint8Array(data.length + 12);
    const view = new DataView(raw.buffer);
    view.setUint32(0, data.length);
    raw.set(encoder.encode('tEXt'), 4);
    raw.set(data, 8);
    let crc = 0xffffffff;
    for (const byte of raw.subarray(4, raw.length - 4)) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    view.setUint32(raw.length - 4, crc ^ 0xffffffff);
    return raw;
}

export function prepareReplacementFile(preview, bookName) {
    if (preview.format === 'json') {
        return new File([JSON.stringify(bindCard(preview.card, bookName))], preview.file.name, { type: 'application/json' });
    }
    const blocks = preview.chunks.map(chunk => {
        if (chunk.key !== 'chara' && chunk.key !== 'ccv3') return chunk.raw;
        try {
            return encodeCardChunk(chunk.key, bindCard(decodeCardChunk(chunk), bookName));
        } catch {
            return chunk.raw;
        }
    });
    return new File([Uint8Array.from(pngSignature), ...blocks], preview.file.name, { type: 'image/png' });
}

function rewriteCardWorldbook(card, bookName) {
    const copy = deepClone(card);
    copy.data.extensions = { ...copy.data.extensions, world: bookName };
    if (copy.data.character_book && typeof copy.data.character_book === 'object') {
        copy.data.character_book = { ...copy.data.character_book, name: bookName };
    }
    return copy;
}

export function rewriteCharacterCardWorldbookFile(preview, bookName) {
    if (preview.format === 'json') {
        return new File(
            [JSON.stringify(rewriteCardWorldbook(preview.card, bookName))],
            preview.file.name,
            { type: preview.file.type || 'application/json' },
        );
    }
    const blocks = preview.chunks.map(chunk => {
        if (chunk.key !== 'chara' && chunk.key !== 'ccv3') return chunk.raw;
        try {
            return encodeCardChunk(chunk.key, rewriteCardWorldbook(decodeCardChunk(chunk), bookName));
        } catch {
            return chunk.raw;
        }
    });
    return new File(
        [Uint8Array.from(pngSignature), ...blocks],
        preview.file.name,
        { type: preview.file.type || 'image/png' },
    );
}

export function createReplacementDraft(payload) {
    if (!payload || typeof payload !== 'object' || !payload.entries || typeof payload.entries !== 'object') {
        throw new Error('无效的世界书条目数据');
    }
    const draft = deepClone(payload);
    if (!draft.entries || typeof draft.entries !== 'object') draft.entries = {};
    let changes = 0;
    return {
        draft,
        get changes() { return changes; },
        raw(uid) {
            return Object.entries(draft.entries).find(([id, entry]) => String(entry?.uid ?? id) === String(uid))?.[1];
        },
        patch(uid, patch) {
            const key = Object.keys(draft.entries).find(id => String(draft.entries[id]?.uid ?? id) === String(uid));
            if (key === undefined) return { ok: false, error: '找不到这条草稿条目。' };
            draft.entries[key] = mergeEntryPatchOntoRaw(draft.entries[key], patch);
            changes++;
            return { ok: true };
        },
        add(patch, template) {
            const allocated = createNewRawWorldEntry(draft.entries, patch);
            const entry = template
                ? { ...mergeEntryPatchOntoRaw(deepClone(template), patch), uid: allocated.uid, displayIndex: allocated.displayIndex }
                : allocated;
            draft.entries[String(entry.uid)] = entry;
            changes++;
            return { ok: true, uid: String(entry.uid) };
        },
        remove(uid) {
            const key = Object.keys(draft.entries).find(id => String(draft.entries[id]?.uid ?? id) === String(uid));
            if (key === undefined) return { ok: false, error: '找不到这条草稿条目。' };
            delete draft.entries[key];
            changes++;
            return { ok: true };
        },
    };
}

export function pairReplacementEntries(left, right) {
    const { leftItems, rightItems } = alignWorldbookEntriesForStitch(left, right);
    const rightByUid = new Map(rightItems.map(entry => [entry.uid, entry]));
    const pairs = leftItems.map(entry => {
        const counterpart = rightByUid.get(entry.counterpartUid) ?? null;
        const differences = compareEntryDrafts(createDraftFromEntry(entry), createDraftFromEntry(counterpart));
        return { left: entry, right: counterpart, status: differences.status, differences };
    });
    for (const entry of rightItems) {
        if (entry.counterpartUid === null) pairs.push({ left: null, right: entry, status: 'newOnly', differences: { status: 'newOnly', fields: {}, body: false } });
    }
    return sortReplacementPairs(pairs);
}

export function summarizeReplacementEntries(pairs) {
    const totals = { same: 0, modified: 0, oldOnly: 0, newOnly: 0 };
    for (const { status } of pairs) totals[status]++;
    return totals;
}
