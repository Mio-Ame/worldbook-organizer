import { createNewRawWorldEntry, deepClone, mergeEntryPatchOntoRaw } from './core.js';

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function parseCard(json) {
    const card = JSON.parse(json);
    if (!card?.data || typeof card.data !== 'object' || Array.isArray(card.data) || !String(card.data.name || card.name || '').trim()) {
        throw new Error('请选择带角色数据的 PNG 或 JSON 卡文件。');
    }
    return card;
}

function readPngChunks(bytes) {
    if (!pngSignature.every((byte, i) => bytes[i] === byte)) throw new Error('PNG 文件格式不正确。');
    const view = new DataView(bytes.buffer);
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
    return parseCard(decoder.decode(Uint8Array.from(atob(base64), char => char.charCodeAt(0))));
}

export async function readReplacementCard(file) {
    const format = file.name.split('.').at(-1)?.toLowerCase();
    if (format === 'json') return { file, format, card: parseCard(await file.text()) };
    if (format !== 'png') throw new Error('请选择本地 PNG 或 JSON 角色卡。');
    return readReplacementImage(file);
}

export async function readReplacementImage(file) {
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
    copy.data.extensions = { ...copy.data.extensions, world: name };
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

export function createReplacementDraft(payload, extract) {
    const original = deepClone(payload);
    const draft = deepClone(payload);
    let changes = 0;
    const entries = new Map(extract(draft).map(item => [String(item.uid), item]));
    return {
        original, draft, entries,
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
    };
}

export function pairReplacementEntries(left, right) {
    const key = (entry) => String(entry.rawComment || entry.title || '').trim().toLowerCase()
        || JSON.stringify(entry.keys || []);
    const bucket = new Map();
    for (const entry of right) {
        const id = key(entry);
        if (!bucket.has(id)) bucket.set(id, []);
        bucket.get(id).push(entry);
    }
    const pairs = left.map(entry => ({ left: entry, right: bucket.get(key(entry))?.shift() || null }));
    const pairedRight = new Set(pairs.map(pair => pair.right));
    for (const entry of right) {
        if (!pairedRight.has(entry)) pairs.push({ left: null, right: entry });
    }
    return pairs;
}
