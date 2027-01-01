/**
 * Lightweight line-level LCS diff with a hard complexity cap so very large entries
 * never stall mobile browsers.
 */
export function computeLineDiff(textA = '', textB = '', { maxCells = 160000 } = {}) {
    const linesA = String(textA ?? '').replace(/\r\n?/g, '\n').split('\n');
    const linesB = String(textB ?? '').replace(/\r\n?/g, '\n').split('\n');

    let lineA = 0;
    let lineB = 0;
    const lines = diffUnitSequences(linesA, linesB, null, false, maxCells);
    for (const line of lines) {
        line.lineA = line.type === 'add' ? null : ++lineA;
        line.lineB = line.type === 'del' ? null : ++lineB;
    }
    return lines;
}

// WHY: Splitting a surrogate pair across highlight elements breaks the rendered character.
// WHY: Identifiers like HP120 need the stable label separated from the changed numeric value.
const INLINE_DIFF_TOKEN_RE = /[A-Za-z_]+|[0-9]+|[ \t]+|[\s\S]/gu;

function tokenizeDiffLine(line) {
    const s = String(line ?? '');
    if (!s) return [];
    const tokens = [];
    for (const token of s.match(INLINE_DIFF_TOKEN_RE) || []) {
        if (token.length <= 32) tokens.push(token);
        else for (const character of token) tokens.push(character);
    }
    return tokens;
}

function pushMergedSegment(list, type, text) {
    if (!text) return;
    const last = list[list.length - 1];
    if (last && last.type === type) {
        last.text += text;
    } else {
        list.push({ type, text });
    }
}

/**
 * Character/word-level inline diff between two single lines.
 * Returns `{ leftSegments, rightSegments }` where `type` is `'same' | 'del' | 'add'`.
 */
export function computeInlineTokenDiff(lineA = '', lineB = '', { maxCells = 60000 } = {}) {
    return diffInlineTokens(String(lineA ?? ''), String(lineB ?? ''), maxCells);
}

const INLINE_SENTENCE_DELIMS = new Set(['。', '！', '？', '；', '.', '!', '?', ';', '\n']);
const INLINE_CLAUSE_DELIMS = new Set(['，', '、', ',', ':', '：']);
const INLINE_CLOSING_MARKS = new Set(['”', '’', '」', '』', '）', ')', '】', '》', '"', "'", ']']);

/** Split a paragraph into sentence/clause units while keeping their delimiters. */
function splitInlineUnits(text) {
    const source = String(text ?? '');
    if (!source) return [];
    const sentences = [];
    let start = 0;
    for (let i = 0; i < source.length; i += 1) {
        if (!INLINE_SENTENCE_DELIMS.has(source[i])) continue;
        let end = i + 1;
        while (end < source.length && INLINE_CLOSING_MARKS.has(source[end])) end += 1;
        sentences.push(source.slice(start, end));
        start = end;
        i = end - 1;
    }
    if (start < source.length) sentences.push(source.slice(start));
    const units = [];
    const pushBoundedUnit = (unit) => {
        const chars = Array.from(unit);
        if (chars.length <= 64) {
            units.push(unit);
            return;
        }
        // Long unpunctuated CJK paragraphs otherwise collapse to one oversized unit and
        // lose every intra-paragraph match when the cell budget falls back. Bounded chunks
        // keep same-length suffix edits and one-line-to-multiline recomposition diffable.
        const chunkSize = 32;
        for (let i = 0; i < chars.length; i += chunkSize) units.push(chars.slice(i, i + chunkSize).join(''));
    };
    for (const sentence of sentences) {
        if (Array.from(sentence).length <= 28) {
            units.push(sentence);
            continue;
        }
        const clauses = [];
        let clauseStart = 0;
        for (let i = 0; i < sentence.length; i += 1) {
            if (!INLINE_CLAUSE_DELIMS.has(sentence[i])) continue;
            let end = i + 1;
            while (end < sentence.length && INLINE_CLOSING_MARKS.has(sentence[end])) end += 1;
            clauses.push(sentence.slice(clauseStart, end));
            clauseStart = end;
            i = end - 1;
        }
        if (clauseStart < sentence.length) clauses.push(sentence.slice(clauseStart));
        if (clauses.length > 1) clauses.forEach(pushBoundedUnit);
        else pushBoundedUnit(sentence);
    }
    return units;
}

function inlineSimilarityChars(text) {
    return String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
}

function inlineUnitSimilarity(a, b) {
    const ca = Array.from(inlineSimilarityChars(a));
    const cb = Array.from(inlineSimilarityChars(b));
    if (ca.length === 0 && cb.length === 0) return a === b ? 1 : 0;
    if (ca.length === 0 || cb.length === 0) return 0;
    const counts = new Map();
    for (const ch of ca) counts.set(ch, (counts.get(ch) || 0) + 1);
    let common = 0;
    for (const ch of cb) {
        const left = counts.get(ch) || 0;
        if (left <= 0) continue;
        counts.set(ch, left - 1);
        common += 1;
    }
    return (common * 2) / (ca.length + cb.length);
}

// A bounded edit frontier preserves sparse edits even when an insertion shifts every fixed-size chunk.
function sparseMatches(a, b) {
    const limit = 64;
    if (Math.abs(a.length - b.length) > limit) return null;
    const paths = new Map([[1, { x: 0, run: null }]]);
    for (let edits = 0; edits <= limit; edits++) {
        for (let k = -edits; k <= edits; k += 2) {
            const del = paths.get(k - 1);
            const add = paths.get(k + 1);
            const down = k === -edits || (k !== edits && del.x < add.x);
            const previous = down ? add : del;
            let x = previous.x + (down ? 0 : 1);
            let y = x - k;
            const start = x;
            while (x < a.length && y < b.length && a[x] === b[y]) { x++; y++; }
            const run = x > start ? { x: start, y: start - k, end: x, previous: previous.run } : previous.run;
            paths.set(k, { x, run });
            if (x >= a.length && y >= b.length) {
                const matches = [];
                for (let cur = run; cur; cur = cur.previous) matches.push(cur);
                return matches.reverse();
            }
        }
    }
    return null;
}

function diffUnitSequences(aUnits, bUnits, budget, weighted = false, maxCells = 120000) {
    let start = 0;
    const minLen = Math.min(aUnits.length, bUnits.length);
    while (start < minLen && aUnits[start] === bUnits[start]) start += 1;
    let endA = aUnits.length - 1;
    let endB = bUnits.length - 1;
    while (endA >= start && endB >= start && aUnits[endA] === bUnits[endB]) {
        endA -= 1;
        endB -= 1;
    }
    const ops = [];
    for (let i = 0; i < start; i += 1) ops.push({ type: 'same', text: aUnits[i] });
    const midA = aUnits.slice(start, endA + 1);
    const midB = bUnits.slice(start, endB + 1);
    const m = midA.length;
    const n = midB.length;
    if (m === 0) {
        for (const text of midB) ops.push({ type: 'add', text });
    } else if (n === 0) {
        for (const text of midA) ops.push({ type: 'del', text });
    } else {
        const cells = (m + 1) * (n + 1);
        if (m * n > maxCells || (budget && cells > budget.remaining)) {
            for (const text of midA) ops.push({ type: 'del', text });
            for (const text of midB) ops.push({ type: 'add', text });
        } else {
            if (budget) budget.remaining = Math.max(0, budget.remaining - cells);
            const dp = new Uint32Array(cells);
            const stride = n + 1;
            for (let i = m - 1; i >= 0; i -= 1) {
                // WHY: Matching a separator must not displace a repeated word or number.
                const weight = weighted && /[\p{N}\p{L}]/u.test(midA[i]) ? 3 : 1;
                for (let j = n - 1; j >= 0; j -= 1) {
                    if (midA[i] === midB[j]) {
                        dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + weight;
                    } else {
                        const down = dp[(i + 1) * stride + j];
                        const right = dp[i * stride + (j + 1)];
                        dp[i * stride + j] = down >= right ? down : right;
                    }
                }
            }
            let i = 0;
            let j = 0;
            while (i < m && j < n) {
                if (midA[i] === midB[j]) {
                    ops.push({ type: 'same', text: midA[i] });
                    i += 1;
                    j += 1;
                } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
                    ops.push({ type: 'del', text: midA[i] });
                    i += 1;
                } else {
                    ops.push({ type: 'add', text: midB[j] });
                    j += 1;
                }
            }
            while (i < m) ops.push({ type: 'del', text: midA[i++] });
            while (j < n) ops.push({ type: 'add', text: midB[j++] });
        }
    }
    for (let i = endA + 1; i < aUnits.length; i += 1) ops.push({ type: 'same', text: aUnits[i] });
    return ops;
}

function alignDiffUnits(leftUnits, rightUnits) {
    const n = leftUnits.length;
    const m = rightUnits.length;
    if (n === 0) return rightUnits.map((right) => ({ type: 'add', right }));
    if (m === 0) return leftUnits.map((left) => ({ type: 'del', left }));
    if (n * m > 40000) {
        const out = [];
        for (let i = 0; i < Math.max(n, m); i += 1) {
            const left = leftUnits[i];
            const right = rightUnits[i];
            if (left !== undefined && right !== undefined && inlineUnitSimilarity(left, right) >= 0.24) {
                out.push({ type: 'pair', left, right });
            } else {
                if (left !== undefined) out.push({ type: 'del', left });
                if (right !== undefined) out.push({ type: 'add', right });
            }
        }
        return out;
    }
    const stride = m + 1;
    const scores = new Uint32Array((n + 1) * stride);
    const sims = new Uint16Array(n * m);
    for (let i = 1; i <= n; i += 1) {
        for (let j = 1; j <= m; j += 1) {
            const sim = Math.round(inlineUnitSimilarity(leftUnits[i - 1], rightUnits[j - 1]) * 1000);
            sims[(i - 1) * m + (j - 1)] = sim;
            let best = Math.max(scores[(i - 1) * stride + j], scores[i * stride + j - 1]);
            if (sim >= 240) best = Math.max(best, scores[(i - 1) * stride + j - 1] + sim);
            scores[i * stride + j] = best;
        }
    }
    let i = n;
    let j = m;
    const out = [];
    while (i > 0 && j > 0) {
        const sim = sims[(i - 1) * m + (j - 1)];
        if (sim >= 240 && scores[i * stride + j] === scores[(i - 1) * stride + j - 1] + sim) {
            out.push({ type: 'pair', left: leftUnits[i - 1], right: rightUnits[j - 1] });
            i -= 1;
            j -= 1;
        } else if (i > 0 && (j === 0 || scores[(i - 1) * stride + j] >= scores[i * stride + j - 1])) {
            out.push({ type: 'del', left: leftUnits[i - 1] });
            i -= 1;
        } else {
            out.push({ type: 'add', right: rightUnits[j - 1] });
            j -= 1;
        }
    }
    while (i > 0) out.push({ type: 'del', left: leftUnits[--i] });
    while (j > 0) out.push({ type: 'add', right: rightUnits[--j] });
    return out.reverse();
}

function finalizeInlineSegments(aStr, bStr, leftSegments, rightSegments) {
    const compact = (segments, changedType) => {
        const result = [];
        segments.forEach((seg, index) => {
            const isolated = seg.type === 'same'
                && segments[index - 1]?.type === changedType
                && segments[index + 1]?.type === changedType
                && ([...seg.text.trim()].length <= 1 || !/[\p{L}\p{N}]/u.test(seg.text));
            pushMergedSegment(result, isolated ? changedType : seg.type, seg.text);
        });
        return result;
    };
    const left = compact(leftSegments, 'del');
    const right = compact(rightSegments, 'add');
    const meaningfulLength = (text) => (text.match(/[0-9]+|[\p{L}\p{N}\p{S}]/gu) || []).length;
    const length = meaningfulLength(aStr) + meaningfulLength(bStr);
    const shared = [...left, ...right].reduce((sum, seg) => sum + (seg.type === 'same' ? meaningfulLength(seg.text) : 0), 0);
    if (aStr && bStr && length > 0 && shared / length < 0.35) {
        return { leftSegments: [{ type: 'del', text: aStr }], rightSegments: [{ type: 'add', text: bStr }] };
    }
    return { leftSegments: left, rightSegments: right };
}

function diffInlineByUnits(aStr, bStr, maxCells, budget) {
    const aUnits = splitInlineUnits(aStr);
    const bUnits = splitInlineUnits(bStr);
    if (aUnits.length === 0 || bUnits.length === 0) return null;
    if (aUnits.length === 1 && bUnits.length === 1) return null;
    const ops = diffUnitSequences(aUnits, bUnits, budget);
    const leftSegments = [];
    const rightSegments = [];
    let idx = 0;
    while (idx < ops.length) {
        if (ops[idx].type === 'same') {
            pushMergedSegment(leftSegments, 'same', ops[idx].text);
            pushMergedSegment(rightSegments, 'same', ops[idx].text);
            idx += 1;
            continue;
        }
        const dels = [];
        const adds = [];
        while (idx < ops.length && ops[idx].type !== 'same') {
            if (ops[idx].type === 'del') dels.push(ops[idx].text);
            else adds.push(ops[idx].text);
            idx += 1;
        }
        for (const item of alignDiffUnits(dels, adds)) {
            if (item.type === 'pair') {
                const sub = diffInlineTokens(item.left, item.right, maxCells, budget, { allowSentenceStage: false });
                for (const seg of sub.leftSegments) pushMergedSegment(leftSegments, seg.type, seg.text);
                for (const seg of sub.rightSegments) pushMergedSegment(rightSegments, seg.type, seg.text);
            } else if (item.type === 'del') {
                pushMergedSegment(leftSegments, 'del', item.left);
            } else {
                pushMergedSegment(rightSegments, 'add', item.right);
            }
        }
    }
    return finalizeInlineSegments(aStr, bStr, leftSegments, rightSegments);
}

function diffInlineTokens(aStr, bStr, maxCells, budget, { allowSentenceStage = true } = {}) {
    if (aStr === bStr) {
        return {
            leftSegments: aStr ? [{ type: 'same', text: aStr }] : [],
            rightSegments: bStr ? [{ type: 'same', text: bStr }] : [],
        };
    }
    const toksA = tokenizeDiffLine(aStr);
    const toksB = tokenizeDiffLine(bStr);

    let start = 0;
    const minLen = Math.min(toksA.length, toksB.length);
    while (start < minLen && toksA[start] === toksB[start]) start += 1;

    let endA = toksA.length - 1;
    let endB = toksB.length - 1;
    while (endA >= start && endB >= start && toksA[endA] === toksB[endB]) {
        endA -= 1;
        endB -= 1;
    }

    const leftSegments = [];
    const rightSegments = [];
    if (start > 0) {
        const prefixText = toksA.slice(0, start).join('');
        pushMergedSegment(leftSegments, 'same', prefixText);
        pushMergedSegment(rightSegments, 'same', prefixText);
    }

    const midA = toksA.slice(start, endA + 1);
    const midB = toksB.slice(start, endB + 1);
    const m = midA.length;
    const n = midB.length;

    if (m === 0 && n > 0) {
        pushMergedSegment(rightSegments, 'add', midB.join(''));
    } else if (n === 0 && m > 0) {
        pushMergedSegment(leftSegments, 'del', midA.join(''));
    } else if (m > 0 && n > 0) {
        const cells = (m + 1) * (n + 1);
        const exceedsBudget = m * n > Math.min(maxCells, 120000) || cells > (budget?.remaining ?? Infinity);
        const runs = exceedsBudget ? sparseMatches(midA, midB) : null;
        if (runs) {
            let i = 0;
            let j = 0;
            for (const { x, y, end } of runs) {
                pushMergedSegment(leftSegments, 'del', midA.slice(i, x).join(''));
                pushMergedSegment(rightSegments, 'add', midB.slice(j, y).join(''));
                const same = midA.slice(x, end).join('');
                pushMergedSegment(leftSegments, 'same', same);
                pushMergedSegment(rightSegments, 'same', same);
                i = end;
                j = y + end - x;
            }
            pushMergedSegment(leftSegments, 'del', midA.slice(i).join(''));
            pushMergedSegment(rightSegments, 'add', midB.slice(j).join(''));
        } else if (exceedsBudget) {
            const staged = allowSentenceStage && diffInlineByUnits(aStr, bStr, maxCells, budget);
            if (staged) return staged;
            pushMergedSegment(leftSegments, 'del', midA.join(''));
            pushMergedSegment(rightSegments, 'add', midB.join(''));
        } else {
            for (const { text, type } of diffUnitSequences(midA, midB, budget, true)) {
                if (type !== 'add') pushMergedSegment(leftSegments, type, text);
                if (type !== 'del') pushMergedSegment(rightSegments, type, text);
            }
        }
    }

    if (endA + 1 < toksA.length) {
        const suffixText = toksA.slice(endA + 1).join('');
        pushMergedSegment(leftSegments, 'same', suffixText);
        pushMergedSegment(rightSegments, 'same', suffixText);
    }

    // WHY: Incidental punctuation and single-character matches obscure heavily rewritten lines.
    return finalizeInlineSegments(aStr, bStr, leftSegments, rightSegments);
}

/**
 * Line diff augmented with per-line character/word `segments` for paired `del`/`add` hunks
 * so UI highlights only the exact changed spans rather than whole unchanged sentences.
 */
function splitSegmentsByLines(segments, lineCount) {
    const lines = Array.from({ length: Math.max(0, lineCount) }, () => []);
    if (lines.length === 0) return lines;
    let lineIndex = 0;
    for (const seg of segments) {
        const parts = String(seg.text ?? '').split('\n');
        for (let p = 0; p < parts.length; p += 1) {
            if (parts[p]) pushMergedSegment(lines[Math.min(lineIndex, lines.length - 1)], seg.type, parts[p]);
            if (p < parts.length - 1 && lineIndex < lines.length - 1) lineIndex += 1;
        }
    }
    return lines;
}

export function computeDetailedLineDiff(textA = '', textB = '', options = {}) {
    const out = computeLineDiff(textA, textB, options);
    const budget = { remaining: options.maxInlineCells ?? 240000 };
    let idx = 0;
    while (idx < out.length) {
        if (out[idx].type === 'same') {
            idx += 1;
            continue;
        }
        const dels = [];
        const adds = [];
        while (idx < out.length && out[idx].type !== 'same') {
            if (out[idx].type === 'del') dels.push(out[idx]);
            else adds.push(out[idx]);
            idx += 1;
        }
        // Blank lines should not split two paragraphs that are clearly the same
        // passage with a small wording change. Keep those blank lines in `out`
        // for display, while pairing the surrounding changed lines for inline diff.
        while ((dels.length === 0) !== (adds.length === 0)) {
            let next = idx;
            while (next < out.length && out[next].type === 'same' && !String(out[next].text).trim()) next += 1;
            if (next === idx || next >= out.length || out[next].type === 'same') break;
            const nextDels = [];
            const nextAdds = [];
            while (next < out.length && out[next].type !== 'same') {
                if (out[next].type === 'del') nextDels.push(out[next]);
                else nextAdds.push(out[next]);
                next += 1;
            }
            const extendsPair = dels.length === 0
                ? nextDels.length > 0 && nextAdds.length === 0
                : nextAdds.length > 0 && nextDels.length === 0;
            if (!extendsPair) break;
            const leftPassage = [...dels, ...nextDels].map((line) => line.text).join('\n');
            const rightPassage = [...adds, ...nextAdds].map((line) => line.text).join('\n');
            if (inlineUnitSimilarity(leftPassage, rightPassage) < 0.35) break;
            dels.push(...nextDels);
            adds.push(...nextAdds);
            idx = next;
        }
        const pairCount = Math.min(dels.length, adds.length);
        if (pairCount === 0) continue;
        const sameLineCount = dels.length === adds.length;
        const averageRowSimilarity = sameLineCount
            ? dels.reduce((sum, del, index) => sum + inlineUnitSimilarity(del.text, adds[index].text), 0) / dels.length
            : 0;
        const pairRowByRow = sameLineCount && averageRowSimilarity >= 0.25;
        if (pairRowByRow) {
            for (let k = 0; k < pairCount; k += 1) {
                const del = dels[k];
                const add = adds[k];
                // WHY: The per-line cap alone allows a long entry to allocate thousands of LCS tables.
                const size = del.text.length + add.text.length;
                if (size > budget.remaining && options.maxInlineCells != null) continue;
                budget.remaining = Math.max(0, budget.remaining - size);
                const { leftSegments, rightSegments } = diffInlineTokens(del.text, add.text, options.maxInlineCellsPerLine ?? 60000, budget);
                if (!leftSegments.some((segment) => segment.type === 'same')) continue;
                del.pairedModified = true;
                del.segments = leftSegments;
                add.pairedModified = true;
                add.segments = rightSegments;
            }
            continue;
        }
        // A line-count mismatch or low row similarity means line numbers are not a reliable
        // alignment. Diff the joined block (keeping newlines) and split the result back to lines.
        const blockLeft = dels.map((line) => line.text).join('\n');
        const blockRight = adds.map((line) => line.text).join('\n');
        const blockSize = blockLeft.length + blockRight.length;
        if (blockSize > budget.remaining && options.maxInlineCells != null) continue;
        budget.remaining = Math.max(0, budget.remaining - blockSize);
        const { leftSegments, rightSegments } = diffInlineTokens(blockLeft, blockRight, options.maxInlineCellsPerLine ?? 60000, budget);
        const leftLines = splitSegmentsByLines(leftSegments, dels.length);
        const rightLines = splitSegmentsByLines(rightSegments, adds.length);
        for (let k = 0; k < dels.length; k += 1) {
            if (!leftLines[k]?.some((segment) => segment.type === 'same')) continue;
            dels[k].pairedModified = true;
            dels[k].segments = leftLines[k];
        }
        for (let k = 0; k < adds.length; k += 1) {
            if (!rightLines[k]?.some((segment) => segment.type === 'same')) continue;
            adds[k].pairedModified = true;
            adds[k].segments = rightLines[k];
        }
    }
    return out;
}

/**
 * Convert `computeLineDiff` output into aligned side-by-side rows where
 * contiguous del/add blocks are paired row-by-row for easy visual comparison.
 */
export function computeSideBySideDiff(textA = '', textB = '', options = {}) {
    const lines = computeLineDiff(textA, textB, options);
    const rows = [];
    let i = 0;
    while (i < lines.length) {
        const cur = lines[i];
        if (cur.type === 'same') {
            rows.push({
                left: { lineNo: cur.lineA, text: cur.text, type: 'same' },
                right: { lineNo: cur.lineB, text: cur.text, type: 'same' },
            });
            i += 1;
            continue;
        }
        const dels = [];
        const adds = [];
        while (i < lines.length && lines[i].type !== 'same') {
            if (lines[i].type === 'del') dels.push(lines[i]);
            else adds.push(lines[i]);
            i += 1;
        }
        const maxLen = Math.max(dels.length, adds.length);
        for (let k = 0; k < maxLen; k += 1) {
            const d = dels[k] || null;
            const a = adds[k] || null;
            rows.push({
                left: d ? { lineNo: d.lineA, text: d.text, type: 'del' } : { lineNo: null, text: '', type: 'empty' },
                right: a ? { lineNo: a.lineB, text: a.text, type: 'add' } : { lineNo: null, text: '', type: 'empty' },
            });
        }
    }
    return rows;
}
