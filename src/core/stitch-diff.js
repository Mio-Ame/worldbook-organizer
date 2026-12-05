/**
 * Lightweight line-level LCS diff with a hard complexity cap so very large entries
 * never stall mobile browsers.
 */
export function computeLineDiff(textA = '', textB = '', { maxCells = 160000 } = {}) {
    const linesA = String(textA ?? '').replace(/\r\n?/g, '\n').split('\n');
    const linesB = String(textB ?? '').replace(/\r\n?/g, '\n').split('\n');

    // Trim common prefix & suffix first to drastically shrink DP table
    let start = 0;
    const minLen = Math.min(linesA.length, linesB.length);
    while (start < minLen && linesA[start] === linesB[start]) start += 1;

    let endA = linesA.length - 1;
    let endB = linesB.length - 1;
    while (endA >= start && endB >= start && linesA[endA] === linesB[endB]) {
        endA -= 1;
        endB -= 1;
    }

    const result = [];
    for (let i = 0; i < start; i += 1) {
        result.push({ type: 'same', text: linesA[i], lineA: i + 1, lineB: i + 1 });
    }

    const midA = linesA.slice(start, endA + 1);
    const midB = linesB.slice(start, endB + 1);
    const m = midA.length;
    const n = midB.length;

    if (m === 0 && n === 0) {
        // identical
    } else if (m === 0) {
        for (let j = 0; j < n; j += 1) {
            result.push({ type: 'add', text: midB[j], lineA: null, lineB: start + j + 1 });
        }
    } else if (n === 0) {
        for (let i = 0; i < m; i += 1) {
            result.push({ type: 'del', text: midA[i], lineA: start + i + 1, lineB: null });
        }
    } else if (m * n > maxCells) {
        // Safe linear fallback when diff region is huge
        for (let i = 0; i < m; i += 1) {
            result.push({ type: 'del', text: midA[i], lineA: start + i + 1, lineB: null });
        }
        for (let j = 0; j < n; j += 1) {
            result.push({ type: 'add', text: midB[j], lineA: null, lineB: start + j + 1 });
        }
    } else {
        const dp = new Uint32Array((m + 1) * (n + 1));
        const stride = n + 1;
        for (let i = m - 1; i >= 0; i -= 1) {
            for (let j = n - 1; j >= 0; j -= 1) {
                if (midA[i] === midB[j]) {
                    dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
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
                result.push({ type: 'same', text: midA[i], lineA: start + i + 1, lineB: start + j + 1 });
                i += 1;
                j += 1;
            } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
                result.push({ type: 'del', text: midA[i], lineA: start + i + 1, lineB: null });
                i += 1;
            } else {
                result.push({ type: 'add', text: midB[j], lineA: null, lineB: start + j + 1 });
                j += 1;
            }
        }
        while (i < m) {
            result.push({ type: 'del', text: midA[i], lineA: start + i + 1, lineB: null });
            i += 1;
        }
        while (j < n) {
            result.push({ type: 'add', text: midB[j], lineA: null, lineB: start + j + 1 });
            j += 1;
        }
    }

    for (let i = endA + 1, j = endB + 1; i < linesA.length; i += 1, j += 1) {
        result.push({ type: 'same', text: linesA[i], lineA: i + 1, lineB: j + 1 });
    }

    return result;
}

// WHY: Splitting a surrogate pair across highlight elements breaks the rendered character.
const INLINE_DIFF_TOKEN_RE = /[A-Za-z0-9_]+|[ \t]+|[\s\S]/gu;

function tokenizeDiffLine(line) {
    const s = String(line ?? '');
    if (!s) return [];
    return s.match(INLINE_DIFF_TOKEN_RE) || [];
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

function diffInlineTokens(aStr, bStr, maxCells, budget) {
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
        if (m * n > maxCells || cells > (budget?.remaining ?? Infinity)) {
            pushMergedSegment(leftSegments, 'del', midA.join(''));
            pushMergedSegment(rightSegments, 'add', midB.join(''));
        } else {
            if (budget) budget.remaining -= cells;
            const dp = new Uint32Array(cells);
            const stride = n + 1;
            for (let i = m - 1; i >= 0; i -= 1) {
                for (let j = n - 1; j >= 0; j -= 1) {
                    if (midA[i] === midB[j]) {
                        dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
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
                    pushMergedSegment(leftSegments, 'same', midA[i]);
                    pushMergedSegment(rightSegments, 'same', midB[j]);
                    i += 1;
                    j += 1;
                } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
                    pushMergedSegment(leftSegments, 'del', midA[i]);
                    i += 1;
                } else {
                    pushMergedSegment(rightSegments, 'add', midB[j]);
                    j += 1;
                }
            }
            while (i < m) {
                pushMergedSegment(leftSegments, 'del', midA[i]);
                i += 1;
            }
            while (j < n) {
                pushMergedSegment(rightSegments, 'add', midB[j]);
                j += 1;
            }
        }
    }

    if (endA + 1 < toksA.length) {
        const suffixText = toksA.slice(endA + 1).join('');
        pushMergedSegment(leftSegments, 'same', suffixText);
        pushMergedSegment(rightSegments, 'same', suffixText);
    }

    // WHY: Incidental punctuation and single-character matches obscure heavily rewritten lines.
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
    const meaningfulLength = (text) => (text.match(/[\p{L}\p{N}\p{S}]/gu) || []).length;
    const length = meaningfulLength(aStr) + meaningfulLength(bStr);
    const shared = [...left, ...right].reduce((sum, seg) => sum + (seg.type === 'same' ? meaningfulLength(seg.text) : 0), 0);
    if (aStr && bStr && length > 0 && shared / length < 0.45) {
        return { leftSegments: [{ type: 'del', text: aStr }], rightSegments: [{ type: 'add', text: bStr }] };
    }
    return { leftSegments: left, rightSegments: right };
}

/**
 * Line diff augmented with per-line character/word `segments` for paired `del`/`add` hunks
 * so UI highlights only the exact changed spans rather than whole unchanged sentences.
 */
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
        const pairCount = Math.min(dels.length, adds.length);
        for (let k = 0; k < pairCount; k += 1) {
            const del = dels[k];
            const add = adds[k];
            // WHY: The per-line cap alone allows a long entry to allocate thousands of LCS tables.
            const size = del.text.length + add.text.length;
            if (size > budget.remaining) continue;
            budget.remaining -= size;
            const { leftSegments, rightSegments } = diffInlineTokens(del.text, add.text, 60000, budget);
            if (!leftSegments.some((segment) => segment.type === 'same')) continue;
            del.pairedModified = true;
            del.segments = leftSegments;
            add.pairedModified = true;
            add.segments = rightSegments;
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
