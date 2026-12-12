export function presentSimilarPair(pair) {
    const countA = Number(pair?.countA) || 0;
    const countB = Number(pair?.countB) || 0;
    const largerIsA = countA >= countB;
    const books = largerIsA ? [pair.bookA, pair.bookB] : [pair.bookB, pair.bookA];
    const relationLabel = pair.kind === 'contains-a' || pair.kind === 'contains-b'
        ? '上方完全包含下方'
        : pair.kind === 'subset'
            ? `上方基本包含下方 (${Math.round(pair.containment * 100)}%)`
            : `相似度 ${Math.round(pair.jaccard * 100)}%`;
    return { books, relationLabel };
}
