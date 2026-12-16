import { analyzeEntrySyntax } from './core/syntax.js';
import { hashText64, normalizeEntryText } from './core/stitch-text.js';

export function prepareStitchEntryContent(entries, previous, { skipSyntax = false } = {}) {
    // WHY: Reordering or toggling must not hash and scan the same long bodies again.
    const content = new Map();
    const syntax = new Map();
    for (const entry of entries) {
        const text = String(entry.content ?? '');
        let cached = content.get(text) || previous.get(text);
        if (!cached) {
            const normalized = normalizeEntryText(text);
            cached = { normalized, hash: hashText64(normalized), syntax: skipSyntax ? null : analyzeEntrySyntax(text) };
        } else if (!skipSyntax && !cached.syntax) {
            cached = { ...cached, syntax: analyzeEntrySyntax(text) };
        }
        content.set(text, cached);
        if (cached.syntax) syntax.set(String(entry.uid), cached.syntax);
    }
    return { content, syntax };
}
