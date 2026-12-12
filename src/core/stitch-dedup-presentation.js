export function presentSimilarPair(pair) {
    const countA = Number(pair?.countA) || 0;
    const countB = Number(pair?.countB) || 0;
    const largerIsA = countA >= countB;
    const books = largerIsA ? [pair.bookA, pair.bookB] : [pair.bookB, pair.bookA];
    const relationLabel = pair.kind === 'contains-a' || pair.kind === 'contains-b'
        ? `前者完全包含后者 (${Math.round(pair.containment * 100)}%)`
        : pair.kind === 'subset'
            ? `前者基本包含后者 (${Math.round(pair.containment * 100)}%)`
            : `相似度 ${Math.round(pair.jaccard * 100)}%`;
    return { books, relationLabel };
}
