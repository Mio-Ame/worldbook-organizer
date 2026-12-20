import { createNewRawWorldEntry, deepClone, mergeEntryPatchOntoRaw } from './core.js';
import { alignWorldbookEntriesForStitch } from './core/stitch.js';
import { compareEntryDrafts, createDraftFromEntry, sortReplacementPairs } from './stitch-entry-differences.js';

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const MAX_REPLACEMENT_CARD_BYTES = 32 * 1024 * 1024;
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
    let crc = value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    return crc >>> 0;
});

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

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
        const storedCrc = view.getUint32(end - 4);
        const crcValid = crc32(bytes.subarray(offset + 4, end - 4)) === storedCrc;
        const metadata = inspectCardMetadataChunk(type, data);
        chunks.push({ type, ...metadata, crcValid, data, raw: bytes.subarray(offset, end) });
        if (type === 'IEND') return chunks;
        offset = end;
    }
    throw new Error('PNG 文件不完整。');
}

function inspectCardMetadataChunk(type, data) {
    if (type === 'tEXt') {
        const separator = data.indexOf(0);
        return {
            key: separator >= 0 ? decoder.decode(data.subarray(0, separator)) : '',
            separator,
            textData: separator >= 0 ? data.subarray(separator + 1) : null,
            compressed: false,
        };
    }
    if (type !== 'iTXt') return { key: '', separator: -1, textData: null, compressed: false };
    const keywordEnd = data.indexOf(0);
    if (keywordEnd < 0 || keywordEnd + 2 >= data.length) return { key: '', separator: -1, textData: null, compressed: false };
    const keyword = decoder.decode(data.subarray(0, keywordEnd));
    const compressionFlag = data[keywordEnd + 1];
    const compressionMethod = data[keywordEnd + 2];
    if ((compressionFlag !== 0 && compressionFlag !== 1) || compressionMethod !== 0) {
        return { key: keyword, separator: -1, textData: null, compressed: false };
    }
    const languageEnd = data.indexOf(0, keywordEnd + 3);
    if (languageEnd < 0) return { key: keyword, separator: -1, textData: null, compressed: false };
    const translatedEnd = data.indexOf(0, languageEnd + 1);
    if (translatedEnd < 0) return { key: keyword, separator: -1, textData: null, compressed: false };
    return {
        key: keyword,
        separator: translatedEnd,
        textData: data.subarray(translatedEnd + 1),
        compressed: compressionFlag === 1,
    };
}

async function decodeCardChunk(chunk) {
    if (!chunk.textData) throw new Error('角色卡元数据块格式不受支持。');
    let textData = chunk.textData;
    if (chunk.compressed) {
        if (typeof DecompressionStream !== 'function') throw new Error('当前环境无法解压角色卡元数据。');
        const stream = new Blob([textData]).stream().pipeThrough(new DecompressionStream('deflate'));
        textData = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    const value = decoder.decode(textData).trim();
    if (value.startsWith('{')) return parseCard(value);
    const base64 = value.replace(/\s/g, '');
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
        for (const chunk of chunks.filter(item => item.crcValid && item.key === key)) {
            try {
                return { file, format, card: await decodeCardChunk(chunk), chunks };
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

function encodeCardChunk(key, card, type = 'tEXt') {
    const json = encoder.encode(JSON.stringify(card));
    const parts = [];
    for (let i = 0; i < json.length; i += 8192) {
        parts.push(String.fromCharCode(...json.subarray(i, i + 8192)));
    }
    const text = btoa(parts.join(''));
    let data;
    if (type === 'iTXt') {
        const keyword = encoder.encode(key);
        const value = encoder.encode(text);
        data = new Uint8Array(keyword.length + 5 + value.length);
        data.set(keyword);
        data.set([0, 0, 0, 0, 0], keyword.length);
        data.set(value, keyword.length + 5);
    } else {
        data = encoder.encode(key + '\0' + text);
    }
    const raw = new Uint8Array(data.length + 12);
    const view = new DataView(raw.buffer);
    view.setUint32(0, data.length);
    raw.set(encoder.encode(type), 4);
    raw.set(data, 8);
    view.setUint32(raw.length - 4, crc32(raw.subarray(4, raw.length - 4)));
    return raw;
}

export function prepareReplacementFile(preview, bookName, { card = null, avatarPreview = null } = {}) {
    const cardToWrite = bindCard(card || preview.card, bookName);
    if (avatarPreview?.format === 'png' && Array.isArray(avatarPreview.chunks)) {
        // Keep both legacy V2 and V3 readers working when the old avatar only has
        // one metadata block. Existing blocks are refreshed and a missing block is added.
        const encodedByKey = new Map(['chara', 'ccv3'].map((key) => [key, encodeCardChunk(key, cardToWrite)]));
        const usedKeys = new Set();
        const blocks = [];
        for (const chunk of avatarPreview.chunks) {
            if (chunk.key === 'chara' || chunk.key === 'ccv3') {
                if (!usedKeys.has(chunk.key)) {
                    blocks.push(encodeCardChunk(chunk.key, cardToWrite, chunk.type));
                    usedKeys.add(chunk.key);
                }
                continue;
            }
            if (chunk.type === 'IEND') {
                for (const [key, encoded] of encodedByKey) {
                    if (!usedKeys.has(key)) {
                        blocks.push(encoded);
                        usedKeys.add(key);
                    }
                }
            }
            blocks.push(chunk.raw);
        }
        return new File([Uint8Array.from(pngSignature), ...blocks], preview.file.name.replace(/\.json$/i, '.png'), { type: 'image/png' });
    }
    if (preview.format === 'json') {
        return new File([JSON.stringify(cardToWrite)], preview.file.name, { type: 'application/json' });
    }
    const blocks = preview.chunks.map(chunk => {
        if (chunk.key !== 'chara' && chunk.key !== 'ccv3') return chunk.raw;
        return encodeCardChunk(chunk.key, cardToWrite, chunk.type);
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
    const card = rewriteCardWorldbook(preview.card, bookName);
    const blocks = preview.chunks.map(chunk => {
        if (chunk.key !== 'chara' && chunk.key !== 'ccv3') return chunk.raw;
        return encodeCardChunk(chunk.key, card, chunk.type);
    });
    return new File(
        [Uint8Array.from(pngSignature), ...blocks],
        preview.file.name,
        { type: preview.file.type || 'image/png' },
    );
}

export function createReplacementDraft(payload, reservedEntries = []) {
    if (!payload || typeof payload !== 'object' || !payload.entries || typeof payload.entries !== 'object') {
        throw new Error('无效的世界书条目数据');
    }
    const draft = deepClone(payload);
    if (!draft.entries || typeof draft.entries !== 'object') draft.entries = {};
    const seenUids = new Map();
    for (const [key, entry] of Object.entries(draft.entries)) {
        if (!entry || typeof entry !== 'object') continue;
        const uid = String(entry.uid ?? key).trim();
        if (!uid) continue;
        const numericUid = Number(uid);
        const identity = Number.isSafeInteger(numericUid) && numericUid >= 0 ? `n:${numericUid}` : `s:${uid}`;
        const previousKey = seenUids.get(identity);
        if (previousKey !== undefined) {
            throw new Error(`检测到重复的条目 UID ${uid}（键「${previousKey}」和「${key}」），已停止创建替换草稿，避免误改其他条目。`);
        }
        seenUids.set(identity, key);
    }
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
            const allocationEntries = Array.isArray(draft.entries) ? draft.entries.slice() : { ...draft.entries };
            for (const [index, reserved] of (Array.isArray(reservedEntries) ? reservedEntries : []).entries()) {
                const key = String(reserved?.key ?? '');
                const entry = reserved?.entry && typeof reserved.entry === 'object' ? reserved.entry : {};
                const reservedEntry = { ...entry, uid: entry.uid ?? key };
                const reserveAt = !Object.hasOwn(allocationEntries, key) ? key : `__wbo_reserved_${index}`;
                allocationEntries[reserveAt] = reservedEntry;
            }
            const allocated = createNewRawWorldEntry(allocationEntries, patch);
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

const REPLACEMENT_SETTING_FIELDS = Object.freeze([
    'description', 'personality', 'scenario', 'system_prompt', 'post_history_instructions', 'mes_example',
]);
const REPLACEMENT_SETTING_LABELS = Object.freeze({
    description: '角色描述', personality: '性格', scenario: '场景',
    system_prompt: '系统提示', post_history_instructions: '历史后指令', mes_example: '示例对话',
});

function replacementCardData(card) {
    return card?.data && typeof card.data === 'object' && !Array.isArray(card.data) ? card.data : {};
}

function cardGreetingSource(card) {
    const data = replacementCardData(card);
    const first = data.first_mes ?? card?.first_mes ?? '';
    const alts = data.alternate_greetings ?? card?.alternate_greetings ?? [];
    return [String(first ?? ''), ...(Array.isArray(alts) ? alts.map((value) => String(value ?? '')) : [])];
}

const NORMALIZED_GREETING_CACHE = new Map();
const GREETING_TOKEN_CACHE = new Map();
const GREETING_TITLE_CACHE = new WeakMap();
const GREETING_ALIGNMENT_CACHE = new WeakMap();
const GREETING_REFERENCE_CACHE = new Map();
const GREETING_CACHE_LIMIT = 256;
const EMPTY_TAG_PARSER = () => ({});

export function normalizeLineEndings(text) {
    return String(text ?? '').replace(/\r\n?/g, '\n');
}

function cacheSet(cache, key, value, limit = GREETING_CACHE_LIMIT) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    if (cache.size > limit) cache.delete(cache.keys().next().value);
    return value;
}

function normalizedGreetingText(value) {
    const raw = normalizeLineEndings(value);
    if (NORMALIZED_GREETING_CACHE.has(raw)) return NORMALIZED_GREETING_CACHE.get(raw);
    const normalized = raw.replace(/<!---[\s\S]*?-->|<!--[\s\S]*?-->/g, '')
        .replace(/\s+/g, ' ').trim().toLocaleLowerCase();
    return raw.length > 30_000 ? normalized : cacheSet(NORMALIZED_GREETING_CACHE, raw, normalized);
}

function greetingTokens(value) {
    const text = String(value ?? '').toLocaleLowerCase();
    if (GREETING_TOKEN_CACHE.has(text)) return GREETING_TOKEN_CACHE.get(text);
    const compact = [...text].filter((char) => /[\p{L}\p{N}]/u.test(char));
    const tokens = new Set();
    if (compact.length < 3) {
        for (const char of compact) tokens.add(char);
    } else {
        for (let index = 0; index <= compact.length - 3; index++) tokens.add(compact.slice(index, index + 3).join(''));
    }
    return compact.length > 1200 ? tokens : cacheSet(GREETING_TOKEN_CACHE, text, tokens, 192);
}

function tokenSimilarity(a, b) {
    const left = greetingTokens(a);
    const right = greetingTokens(b);
    if (!left.size || !right.size) return 0;
    let overlap = 0;
    for (const token of left) if (right.has(token)) overlap++;
    return overlap / (left.size + right.size - overlap);
}

function stableJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

function normalizeNestedLineEndings(value) {
    if (typeof value === 'string') return normalizeLineEndings(value);
    if (Array.isArray(value)) return value.map(normalizeNestedLineEndings);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeNestedLineEndings(item)]));
    }
    return value;
}

function sameReplacementScript(left, right) {
    return stableJson(normalizeNestedLineEndings(left)) === stableJson(normalizeNestedLineEndings(right));
}

function recordIdentity(record, nameKey) {
    const id = String(record?.id ?? '').trim();
    const name = String(record?.[nameKey] ?? '').trim();
    return { id, name };
}

function alignReplacementRecords(oldRecords, newRecords, nameKey, equalForDiff = sameReplacementScript) {
    const oldItems = Array.isArray(oldRecords) ? oldRecords : [];
    const newItems = Array.isArray(newRecords) ? newRecords : [];
    const oldUsed = new Set();
    const newUsed = new Set();
    const links = [];
    const candidates = [];
    for (let oi = 0; oi < oldItems.length; oi++) {
        const oldIdentity = recordIdentity(oldItems[oi], nameKey);
        for (let ni = 0; ni < newItems.length; ni++) {
            const newIdentity = recordIdentity(newItems[ni], nameKey);
            if (oldIdentity.id && newIdentity.id && oldIdentity.id === newIdentity.id) {
                candidates.push({ oi, ni, score: 1000 - Math.abs(oi - ni) });
            } else if (oldIdentity.name && newIdentity.name && oldIdentity.name.toLocaleLowerCase() === newIdentity.name.toLocaleLowerCase()) {
                candidates.push({ oi, ni, score: 500 - Math.abs(oi - ni) });
            }
        }
    }
    candidates.sort((a, b) => b.score - a.score || a.oi - b.oi || a.ni - b.ni);
    for (const candidate of candidates) {
        if (oldUsed.has(candidate.oi) || newUsed.has(candidate.ni)) continue;
        oldUsed.add(candidate.oi);
        newUsed.add(candidate.ni);
        links.push(candidate);
    }
    const oldRemaining = oldItems.map((_, index) => index).filter((index) => !oldUsed.has(index));
    const newRemaining = newItems.map((_, index) => index).filter((index) => !newUsed.has(index));
    for (let index = 0; index < Math.min(oldRemaining.length, newRemaining.length); index++) {
        const oi = oldRemaining[index];
        const ni = newRemaining[index];
        const oldIdentity = recordIdentity(oldItems[oi], nameKey);
        const newIdentity = recordIdentity(newItems[ni], nameKey);
        if ((oldIdentity.id || oldIdentity.name) && (newIdentity.id || newIdentity.name)) continue;
        oldUsed.add(oi);
        newUsed.add(ni);
        links.push({ oi, ni, score: 1 });
    }
    const rows = links.map(({ oi, ni }) => ({
        key: `o${oi}-n${ni}`, old: oldItems[oi], new: newItems[ni], oldIndex: oi, newIndex: ni,
        status: equalForDiff(oldItems[oi], newItems[ni]) ? 'same' : 'modified',
    }));
    for (let oi = 0; oi < oldItems.length; oi++) {
        if (!oldUsed.has(oi)) rows.push({ key: `o${oi}-none`, old: oldItems[oi], new: null, oldIndex: oi, newIndex: -1, status: 'oldOnly' });
    }
    for (let ni = 0; ni < newItems.length; ni++) {
        if (!newUsed.has(ni)) rows.push({ key: `none-n${ni}`, old: null, new: newItems[ni], oldIndex: -1, newIndex: ni, status: 'newOnly' });
    }
    return rows.sort((a, b) => {
        if (a.newIndex >= 0 && b.newIndex >= 0) return a.newIndex - b.newIndex || a.oldIndex - b.oldIndex;
        if (a.newIndex >= 0) return -1;
        if (b.newIndex >= 0) return 1;
        return a.oldIndex - b.oldIndex;
    });
}

function greetingTitle(text, parseTags) {
    const parser = typeof parseTags === 'function' ? parseTags : EMPTY_TAG_PARSER;
    let titles = GREETING_TITLE_CACHE.get(parser);
    if (!titles) GREETING_TITLE_CACHE.set(parser, titles = new Map());
    const key = String(text ?? '');
    if (titles.has(key)) return titles.get(key);
    let title = '';
    try { title = String(parser(key)?.title || '').trim(); } catch { /* Invalid tag parsers do not block comparison. */ }
    return cacheSet(titles, key, title);
}

function greetingSimilarity(oldText, newText, oldTags, newTags) {
    if (oldText === newText) return 100;
    const oldTitle = greetingTitle(oldText, oldTags);
    const newTitle = greetingTitle(newText, newTags);
    if (oldTitle && newTitle && oldTitle.toLocaleLowerCase() === newTitle.toLocaleLowerCase()) return 100;
    const oldBody = normalizedGreetingText(oldText);
    const newBody = normalizedGreetingText(newText);
    if (oldBody && newBody && oldBody === newBody) return 95;
    const titleScore = oldTitle && newTitle ? tokenSimilarity(oldTitle, newTitle) : 0;
    const bodyScore = tokenSimilarity(oldBody, newBody);
    return Math.max(titleScore * 62 + bodyScore * 35, bodyScore * 78);
}

/** Align first messages by position, then alternate greetings only by matching titles or sufficiently similar text. */
export function alignReplacementGreetings(oldCard, newCard, parseTags) {
    if (oldCard && typeof oldCard === 'object' && newCard && typeof newCard === 'object') {
        let byNewCard = GREETING_ALIGNMENT_CACHE.get(oldCard);
        if (!byNewCard) GREETING_ALIGNMENT_CACHE.set(oldCard, byNewCard = new WeakMap());
        let byParser = byNewCard.get(newCard);
        if (!byParser) byNewCard.set(newCard, byParser = new Map());
        const parser = typeof parseTags === 'function' ? parseTags : EMPTY_TAG_PARSER;
        if (byParser.has(parser)) return byParser.get(parser).map((pair) => ({ ...pair }));
        const pairs = alignReplacementGreetingsUncached(oldCard, newCard, parser);
        byParser.set(parser, pairs);
        return pairs.map((pair) => ({ ...pair }));
    }
    return alignReplacementGreetingsUncached(oldCard, newCard, parseTags);
}

function alignReplacementGreetingsUncached(oldCard, newCard, parseTags) {
    const oldGreetings = cardGreetingSource(oldCard);
    const newGreetings = cardGreetingSource(newCard);
    const pairs = [{ oldIndex: 0, newIndex: 0, oldText: oldGreetings[0], newText: newGreetings[0] }];
    const oldUsed = new Set([0]);
    const newUsed = new Set([0]);
    const candidates = [];
    for (let oi = 1; oi < oldGreetings.length; oi++) {
        for (let ni = 1; ni < newGreetings.length; ni++) {
            const similarity = greetingSimilarity(oldGreetings[oi], newGreetings[ni], parseTags, parseTags);
            if (similarity >= 44) candidates.push({ oi, ni, score: similarity - Math.abs(oi - ni) * 0.1 });
        }
    }
    candidates.sort((a, b) => b.score - a.score || a.oi - b.oi || a.ni - b.ni);
    for (const candidate of candidates) {
        if (oldUsed.has(candidate.oi) || newUsed.has(candidate.ni)) continue;
        oldUsed.add(candidate.oi);
        newUsed.add(candidate.ni);
        pairs.push({ oldIndex: candidate.oi, newIndex: candidate.ni, oldText: oldGreetings[candidate.oi], newText: newGreetings[candidate.ni] });
    }
    for (let oi = 0; oi < oldGreetings.length; oi++) {
        if (!oldUsed.has(oi)) pairs.push({ oldIndex: oi, newIndex: -1, oldText: oldGreetings[oi], newText: null });
    }
    for (let ni = 0; ni < newGreetings.length; ni++) {
        if (!newUsed.has(ni)) pairs.push({ oldIndex: -1, newIndex: ni, oldText: null, newText: newGreetings[ni] });
    }
    return pairs.map((pair) => ({
        ...pair,
        key: `g-o${pair.oldIndex}-n${pair.newIndex}`,
        title: pair.newIndex === 0 ? '首条开场白' : greetingTitle(pair.newText ?? pair.oldText, parseTags),
        status: pair.oldIndex < 0 ? 'newOnly' : pair.newIndex < 0 ? 'oldOnly'
            : normalizeLineEndings(pair.oldText) === normalizeLineEndings(pair.newText) ? 'same' : 'modified',
    })).sort((a, b) => {
        if (a.newIndex >= 0 && b.newIndex >= 0) return a.newIndex - b.newIndex || a.oldIndex - b.oldIndex;
        if (a.newIndex >= 0) return -1;
        if (b.newIndex >= 0) return 1;
        return a.oldIndex - b.oldIndex;
    });
}

export function compareReplacementSettings(oldCard, newCard) {
    const oldData = replacementCardData(oldCard);
    const newData = replacementCardData(newCard);
    return REPLACEMENT_SETTING_FIELDS.flatMap((field) => {
        const oldHas = Object.hasOwn(oldData, field);
        const newHas = Object.hasOwn(newData, field);
        const oldRaw = oldData[field];
        const newRaw = newData[field];
        const oldComparable = typeof oldRaw === 'string' ? normalizeLineEndings(oldRaw) : oldRaw;
        const newComparable = typeof newRaw === 'string' ? normalizeLineEndings(newRaw) : newRaw;
        if (oldHas === newHas && stableJson(oldComparable) === stableJson(newComparable)) return [];
        return [{
            field, label: REPLACEMENT_SETTING_LABELS[field],
            oldValue: oldHas ? normalizeLineEndings(oldRaw) : '（未设置）',
            newValue: newHas ? normalizeLineEndings(newRaw) : '（未设置）',
            status: 'modified',
        }];
    });
}

function compareTavernScriptData(left, right) {
    const fields = ['id', 'name', 'enabled', 'content', 'button', 'data'];
    return sameReplacementScript(Object.fromEntries(fields.map((field) => [field, left?.[field]])),
        Object.fromEntries(fields.map((field) => [field, right?.[field]])));
}

function scriptRows(oldList, newList, nameKey, prefix, compare = sameReplacementScript) {
    return alignReplacementRecords(oldList, newList, nameKey, compare).map((row, index) => ({
        ...row, key: `${prefix}:${row.key}:${index}`,
        name: row.new?.[nameKey] || row.old?.[nameKey] || row.new?.id || row.old?.id || `脚本 ${index + 1}`,
    }));
}

export function getReplacementScriptSections(oldCard, newCard) {
    const oldExtensions = replacementCardData(oldCard).extensions || {};
    const newExtensions = replacementCardData(newCard).extensions || {};
    const regex = scriptRows(oldExtensions.regex_scripts, newExtensions.regex_scripts, 'scriptName', 'regex');
    const oldLocations = getTavernScriptArrays(oldExtensions.tavern_helper);
    const newLocations = getTavernScriptArrays(newExtensions.tavern_helper);
    const oldByPath = new Map(oldLocations.map((item) => [item.path, item.items]));
    const newByPath = new Map(newLocations.map((item) => [item.path, item.items]));
    const tavern = [...new Set([...oldByPath.keys(), ...newByPath.keys()])].flatMap((path) =>
        scriptRows(oldByPath.get(path), newByPath.get(path), 'name', `tavern:${path}`, compareTavernScriptData));
    return { regex, tavern };
}

function getTavernScriptArrays(root) {
    const found = [];
    const seen = new Set();
    const walk = (value, path) => {
        if (!value || typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        if (Array.isArray(value)) {
            const isScriptList = value.some((item) => item && typeof item === 'object' && item.type === 'script');
            const isScriptsContainer = /(?:^|\.)scripts$/.test(path);
            if (isScriptList || isScriptsContainer) {
                found.push({
                    path,
                    items: value.filter((item) => item && typeof item === 'object' && item.type === 'script'),
                    raw: value,
                });
            }
            value.forEach((item, index) => walk(item, `${path}[${index}]`));
            return;
        }
        for (const [key, item] of Object.entries(value)) walk(item, path ? `${path}.${key}` : key);
    };
    walk(root, '');
    return found;
}

function setPathValue(root, path, value) {
    if (!path) return value;
    const tokens = path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
    let parent = root;
    for (const token of tokens.slice(0, -1)) parent = parent?.[token];
    if (parent && tokens.length) parent[tokens.at(-1)] = value;
    return root;
}

function getPathValue(root, path) {
    return path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
        .reduce((value, key) => value?.[key], root);
}

function tavernScriptInsertionPath(root) {
    if (Array.isArray(root)) return '';
    if (!root || typeof root !== 'object') return 'scripts';
    if (Array.isArray(root.scripts)) return 'scripts';
    let path = 'scripts';
    for (let depth = 0; depth < 4; depth++) {
        const current = getPathValue(root, path);
        if (current === undefined || Array.isArray(current)) return path;
        if (!current || typeof current !== 'object') return `${path}.scripts`;
        path += '.scripts';
    }
    return path;
}

function appendTavernScripts(root, path, scripts) {
    if (!scripts.length) return root;
    if (!path) return Array.isArray(root) ? [...root, ...scripts] : scripts;
    let result = root;
    if (!result || typeof result !== 'object') result = {};
    const tokens = path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
    let parent = result;
    for (let index = 0; index < tokens.length - 1; index++) {
        const token = tokens[index];
        const nextToken = tokens[index + 1];
        if (!parent[token] || typeof parent[token] !== 'object') {
            parent[token] = /^\d+$/.test(nextToken) ? [] : {};
        }
        parent = parent[token];
    }
    const last = tokens.at(-1);
    const current = parent?.[last];
    parent[last] = Array.isArray(current) ? [...current, ...scripts] : scripts;
    return result;
}

function mergeScriptArray(oldArray, newArray, nameKey, prefix, choices, compare = stableJson, isManaged = (item) => item && typeof item === 'object') {
    const oldScripts = (Array.isArray(oldArray) ? oldArray : []).filter(isManaged);
    const newScripts = (Array.isArray(newArray) ? newArray : []).filter(isManaged);
    const rows = scriptRows(oldScripts, newScripts, nameKey, prefix, compare);
    const selectedByNewIndex = new Map();
    const retainedOldOnly = [];
    for (const row of rows) {
        const choice = choices?.[row.key] || (row.new ? 'new' : 'skip');
        if (row.newIndex >= 0) {
            if (choice !== 'skip') selectedByNewIndex.set(row.newIndex, deepClone(choice === 'old' && row.old ? row.old : row.new));
        } else if (row.old && choice === 'old') retainedOldOnly.push(deepClone(row.old));
    }
    let managedIndex = 0;
    const merged = [];
    for (const item of Array.isArray(newArray) ? newArray : []) {
        if (isManaged(item)) {
            const replacement = selectedByNewIndex.get(managedIndex++);
            if (replacement) merged.push(replacement);
        } else {
            merged.push(deepClone(item));
        }
    }
    return [...merged, ...retainedOldOnly];
}

function mergeTavernHelperScripts(oldHelper, newHelper, choices) {
    const oldCopy = deepClone(oldHelper && typeof oldHelper === 'object' ? oldHelper : {});
    const newCopy = deepClone(newHelper && typeof newHelper === 'object' ? newHelper : {});
    const oldLocations = getTavernScriptArrays(oldCopy);
    const newLocations = getTavernScriptArrays(newCopy);
    const oldByPath = new Map(oldLocations.map((item) => [item.path, item.raw]));
    const newByPath = new Map(newLocations.map((item) => [item.path, item.raw]));
    const allPaths = [...new Set([...oldByPath.keys(), ...newByPath.keys()])];
    let result = newCopy;
    const targetPath = tavernScriptInsertionPath(newCopy);
    const retainedOldScripts = [];
    for (const path of allPaths) {
        const nextArray = mergeScriptArray(oldByPath.get(path), newByPath.get(path), 'name', `tavern:${path}`, choices?.tavern,
            compareTavernScriptData, (item) => item && typeof item === 'object' && item.type === 'script');
        if (newByPath.has(path)) result = setPathValue(result, path, nextArray);
        else retainedOldScripts.push(...nextArray.filter((item) => item?.type === 'script'));
    }
    return appendTavernScripts(result, targetPath, retainedOldScripts);
}

const GREETING_UID_TAG_REGEX = /<!---?[\s\u3000]*(lore|exclude)[\s\u3000]*[:：][\s\u3000]*([\d,\s\u3000，]+)[\s\u3000]*-?-->/gi;

function parseGreetingUidList(rawList) {
    const seen = new Set();
    const uids = [];
    for (const token of String(rawList ?? '').split(/[,，]/)) {
        const number = Number.parseInt(token.trim(), 10);
        if (Number.isNaN(number) || number < 0) continue;
        const uid = String(number);
        if (seen.has(uid)) continue;
        seen.add(uid);
        uids.push(uid);
    }
    return uids;
}

/** Parse every lore/exclude annotation across the full greeting, independent of the shared 1200-character parser cap. */
export function parseReplacementGreetingReferences(text) {
    const raw = String(text ?? '');
    const cached = GREETING_REFERENCE_CACHE.get(raw);
    if (cached) return { loreUids: [...cached.loreUids], excludeUids: [...cached.excludeUids] };
    const result = { loreUids: [], excludeUids: [] };
    const pattern = new RegExp(GREETING_UID_TAG_REGEX.source, 'gi');
    let match;
    while ((match = pattern.exec(raw))) {
        const field = `${match[1].toLowerCase()}Uids`;
        for (const uid of parseGreetingUidList(match[2])) result[field].push(uid);
    }
    cacheSet(GREETING_REFERENCE_CACHE, raw, result);
    return { loreUids: [...result.loreUids], excludeUids: [...result.excludeUids] };
}

function replaceGreetingUidTags(text, uidMap, targetUids) {
    const raw = String(text ?? '');
    const invalidUids = [];
    const pattern = new RegExp(GREETING_UID_TAG_REGEX.source, 'gi');
    let result = '';
    let cursor = 0;
    let match;
    while ((match = pattern.exec(raw))) {
        result += raw.slice(cursor, match.index);
        const name = match[1].toLowerCase();
        const uids = parseGreetingUidList(match[2]);
        const retained = [];
        for (const sourceUid of uids) {
            const target = uidMap instanceof Map ? uidMap.get(sourceUid) : uidMap?.[sourceUid];
            if (target != null && targetUids.has(String(target))) {
                retained.push(String(target));
                continue;
            }
            invalidUids.push({
                key: `${name}:${sourceUid}`,
                name,
                uid: sourceUid,
                reason: targetUids.has(sourceUid) ? 'collision' : 'missing',
            });
            // Remove same-number collisions so an old tag cannot trigger an unrelated target entry.
            if (!targetUids.has(sourceUid)) retained.push(sourceUid);
        }
        if (!uids.length) {
            result += match[0];
        } else if (retained.length) {
            const listStart = match[0].indexOf(match[2]);
            const leadingSpace = match[2].length - match[2].trimStart().length;
            const trailingSpace = match[2].length - match[2].trimEnd().length;
            const prefixEnd = listStart + leadingSpace;
            const suffixStart = listStart + match[2].length - trailingSpace;
            result += `${match[0].slice(0, prefixEnd)}${retained.join(', ')}${match[0].slice(suffixStart)}`;
        }
        cursor = pattern.lastIndex;
    }
    result += raw.slice(cursor);
    return { text: result, invalidUids };
}

export function composeReplacementCharacterCard({ oldCard, newCard, choices = {}, parseTags, uidMap = new Map(), targetUids = new Set() }) {
    const result = deepClone(newCard);
    const oldData = replacementCardData(oldCard);
    const newData = replacementCardData(result);
    const oldGreetings = cardGreetingSource(oldCard);
    const newGreetings = cardGreetingSource(result);
    const greetingPairs = alignReplacementGreetings(oldCard, newCard, parseTags);
    let firstMes = newGreetings[0] ?? '';
    let alts = newGreetings.slice(1);
    const appended = [];
    const skippedNewGreetingIndexes = new Set();
    const invalidGreetingUids = [];
    for (const pair of greetingPairs) {
        const choice = choices.greetings?.[pair.key] || (pair.newIndex >= 0 ? 'new' : 'skip');
        if (pair.newIndex > 0 && pair.oldIndex < 0 && choice === 'skip') {
            skippedNewGreetingIndexes.add(pair.newIndex - 1);
            continue;
        }
        if (choice !== 'old' || pair.oldIndex < 0) continue;
        const rewritten = replaceGreetingUidTags(oldGreetings[pair.oldIndex], uidMap, targetUids);
        for (const item of rewritten.invalidUids) invalidGreetingUids.push({ greetingKey: pair.key, ...item });
        if (pair.newIndex === 0) firstMes = rewritten.text;
        else if (pair.newIndex > 0) alts[pair.newIndex - 1] = rewritten.text;
        else appended.push({ oldIndex: pair.oldIndex, text: rewritten.text });
    }
    if (skippedNewGreetingIndexes.size) alts = alts.filter((_, index) => !skippedNewGreetingIndexes.has(index));
    appended.sort((a, b) => a.oldIndex - b.oldIndex).forEach((item) => alts.push(item.text));
    if ('first_mes' in newData || !('first_mes' in result)) newData.first_mes = firstMes;
    else result.first_mes = firstMes;
    if ('alternate_greetings' in newData || !('alternate_greetings' in result) || alts.length > 0) newData.alternate_greetings = alts;
    else result.alternate_greetings = alts;

    for (const field of REPLACEMENT_SETTING_FIELDS) {
        if (choices.settings?.[field] !== 'old') continue;
        if (Object.hasOwn(oldData, field)) newData[field] = deepClone(oldData[field]);
        else delete newData[field];
    }

    const oldExtensions = oldData.extensions && typeof oldData.extensions === 'object' ? oldData.extensions : {};
    const newExtensions = newData.extensions && typeof newData.extensions === 'object' ? deepClone(newData.extensions) : {};
    if (Array.isArray(oldExtensions.regex_scripts) || Array.isArray(newExtensions.regex_scripts)) {
        newExtensions.regex_scripts = mergeScriptArray(oldExtensions.regex_scripts, newExtensions.regex_scripts, 'scriptName', 'regex', choices.scripts?.regex,
            sameReplacementScript, (item) => item && typeof item === 'object');
    }
    if (oldExtensions.tavern_helper || newExtensions.tavern_helper) {
        newExtensions.tavern_helper = mergeTavernHelperScripts(oldExtensions.tavern_helper, newExtensions.tavern_helper, choices.scripts);
    }
    newData.extensions = newExtensions;
    if (result.data && typeof result.data === 'object') result.data = newData;
    return { card: result, invalidGreetingUids };
}

export function getReplacementUidTargetSet(payload) {
    const entries = payload?.entries;
    const keyedEntries = Array.isArray(entries)
        ? entries.map((entry, index) => [String(index), entry])
        : entries && typeof entries === 'object' ? Object.entries(entries) : [];
    return new Set(keyedEntries.map(([key, entry]) => String(entry?.uid ?? key)).filter(Boolean));
}

export function buildReplacementWorldbookUidMap(oldEntries, newEntries, migrations = []) {
    const { leftItems, rightItems } = alignWorldbookEntriesForStitch(oldEntries, newEntries);
    const uidMap = new Map();
    for (const oldEntry of leftItems) {
        if (oldEntry.counterpartUid != null) uidMap.set(String(oldEntry.uid), String(oldEntry.counterpartUid));
    }
    for (const record of migrations || []) {
        if (record?.sourceSide === 'left' && record.targetSide === 'right' && record.sourceUid != null && record.targetUid != null) {
            uidMap.set(String(record.sourceUid), String(record.targetUid));
        }
    }
    return uidMap;
}
