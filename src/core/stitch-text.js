function fnv1a32(str, seed = 0x811c9dc5) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i += 1) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

export function hashText64(text) {
    const s = String(text ?? '');
    return `${fnv1a32(s, 0x811c9dc5)}${fnv1a32(s, 0x9e3779b9)}`;
}

export function normalizeEntryText(text) {
    return String(text ?? '').replace(/\r\n?/g, '\n').trim();
}

export function normalizeEntryTitleKey(title) {
    return String(title ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}
