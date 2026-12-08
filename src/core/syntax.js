/**
 * 条目正文的轻量语法体检（纯函数，无 DOM）。
 *
 * 只做「酒馆里最容易出错、且能精确定位到行」的三类检查，避免误报：
 *   1. 自定义/XML 标签未闭合或错配（忽略自闭合、HTML 空元素、`<user>`/`<char>` 等单标签宏、`{{...}}` 内的内容、数学比较符）；
 *   2. `{{ ... }}` 双花括号宏未闭合 / 多余闭合；
 *   3. 成对括号 `()`、`[]`、`【】` 严重失衡（差值 >= 2 才报，单个别扭写法不打扰）。
 *
 * 返回的每条 issue 都带 `line`（1 起）与可直接展示的中文 `message`，供三角警告的悬停提示使用。
 */

/** HTML 空元素 + 酒馆常见的「单标签」写法，永远不需要闭合。 */
const VOID_TAGS = new Set([
    'br', 'hr', 'img', 'input', 'meta', 'link', 'wbr', 'source', 'area', 'base', 'col', 'embed',
    'param', 'track', 'user', 'char', 'bot', 'system', 'assistant', 'persona', 'group',
]);

const TAG_RE = /<\s*(\/?)\s*([A-Za-z_][A-Za-z0-9_.:-]*)(?![A-Za-z0-9_.:-])([^<>]*?)(\/?)>/g;

const PAIRS = [
    { open: '(', close: ')', label: '圆括号 ()' },
    { open: '[', close: ']', label: '方括号 []' },
    { open: '【', close: '】', label: '中文方括号 【】' },
];

function lineIndexAt(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i += 1) {
        if (text[i] === '\n') starts.push(i + 1);
    }
    return (offset) => {
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (starts[mid] <= offset) lo = mid;
            else hi = mid - 1;
        }
        return lo + 1;
    };
}

/** 把 `{{...}}` 区间涂成等长空格，避免宏内部的花括号/尖括号参与其它检查。 */
function blankMacros(text) {
    const parts = [];
    let lastIdx = 0;
    let depth = 0;
    let start = -1;
    for (let i = 0; i < text.length; i += 1) {
        if (text[i] === '{' && text[i + 1] === '{') {
            if (depth === 0) start = i;
            depth += 1;
            i += 1;
        } else if (text[i] === '}' && text[i + 1] === '}') {
            if (depth > 0) {
                depth -= 1;
                i += 1;
                if (depth === 0 && start >= 0) {
                    if (start > lastIdx) parts.push(text.slice(lastIdx, start));
                    parts.push(text.slice(start, i + 1).replace(/[^\n]/g, ' '));
                    lastIdx = i + 1;
                    start = -1;
                }
            }
        }
    }
    if (lastIdx === 0) return text;
    if (lastIdx < text.length) parts.push(text.slice(lastIdx));
    return parts.join('');
}

/** 把 ```...``` 代码块与同成对反引号内的示例内容涂成等长空格（保留换行，未闭合不涂白）。 */
function blankCodeSpans(text) {
    if (!text.includes('`')) return text;
    const len = text.length;
    const runs = [];
    for (let i = 0; i < len;) {
        if (text[i] === '`') {
            let run = 1;
            while (i + run < len && text[i + run] === '`') run += 1;
            runs.push({ start: i, run });
            i += run;
        } else {
            i += 1;
        }
    }
    if (runs.length < 2) return text;
    const nextByRun = new Map();
    const out = text.split('');
    let idx = 0;
    while (idx < runs.length) {
        const open = runs[idx];
        const isFence = open.run >= 3;
        let matchIdx = -1;
        if (isFence) {
            let list = nextByRun.get(open.run);
            if (!list) {
                list = [];
                for (let k = 0; k < runs.length; k += 1) {
                    if (runs[k].run === open.run) list.push(k);
                }
                nextByRun.set(open.run, list);
            }
            let lo = 0;
            let hi = list.length - 1;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (list[mid] > idx) {
                    matchIdx = list[mid];
                    hi = mid - 1;
                } else {
                    lo = mid + 1;
                }
            }
        } else {
            const nl = text.indexOf('\n', open.start + open.run);
            const lineEnd = nl === -1 ? len : nl;
            for (let k = idx + 1; k < runs.length; k += 1) {
                if (runs[k].start > lineEnd) break;
                if (runs[k].run === open.run) {
                    matchIdx = k;
                    break;
                }
            }
        }
        if (matchIdx >= 0) {
            const end = runs[matchIdx].start + runs[matchIdx].run;
            for (let p = open.start; p < end; p += 1) {
                if (out[p] !== '\n' && out[p] !== '\r') out[p] = ' ';
            }
            idx = matchIdx + 1;
        } else {
            idx += 1;
        }
    }
    return out.join('');
}

/**
 * @param {string} content
 * @returns {{issues: Array<{type: 'tag'|'macro'|'bracket', name: string, line: number, start: number, end: number, message: string}>, firstLine: number}}
 */
export function analyzeEntrySyntax(content) {
    const text = String(content ?? '');
    const issues = [];
    if (!text.trim()) return { issues, firstLine: 0 };
    const lineAt = lineIndexAt(text);

    // ---- 1. 宏未闭合 / 多余闭合 ----
    const macroStack = [];
    for (let i = 0; i < text.length; i += 1) {
        if (text[i] === '{' && text[i + 1] === '{') {
            macroStack.push(i);
            i += 1;
        } else if (text[i] === '}' && text[i + 1] === '}') {
            if (macroStack.length > 0) macroStack.pop();
            else {
                issues.push({
                    type: 'macro',
                    name: '}}',
                    start: i,
                    end: i + 2,
                    line: lineAt(i),
                    message: `多余闭合：}}（第 ${lineAt(i)} 行）`,
                });
            }
            i += 1;
        }
    }
    for (const offset of macroStack) {
        const line = lineAt(offset);
        issues.push({
            type: 'macro',
            name: '{{',
            start: offset,
            end: offset + 2,
            line,
            message: `未闭合：{{ 宏（第 ${line} 行）`,
        });
    }

    // ---- 2. 标签栈校验（先抹掉宏与反引号示例，避免宏/示例内尖括号干扰） ----
    const masked = blankCodeSpans(blankMacros(text));
    const tagTokens = [];
    const remainingCloses = new Map();
    TAG_RE.lastIndex = 0;
    let m = TAG_RE.exec(masked);
    while (m) {
        const [, closing, rawName, , selfClose] = m;
        const name = rawName.toLowerCase();
        const offset = m.index;
        // 排除 `a < b`、`1<2>` 之类的数学比较（仅对开标签生效，否则 `</b>` 会被误判）
        const prevChar = offset > 0 ? masked[offset - 1] : '';
        const looksLikeMath = closing !== '/' && Boolean(prevChar) && /[A-Za-z0-9_)\]]/.test(prevChar);
        if (!VOID_TAGS.has(name) && selfClose !== '/' && !looksLikeMath) {
            const len = m[0].length;
            const line = lineAt(offset);
            tagTokens.push({ closing: closing === '/', name, offset, len, line });
            if (closing === '/') {
                remainingCloses.set(name, (remainingCloses.get(name) || 0) + 1);
            }
        }
        m = TAG_RE.exec(masked);
    }

    const stack = [];
    const openDepth = new Map();
    for (const tok of tagTokens) {
        const { closing, name, offset, len, line } = tok;
        if (closing) {
            remainingCloses.set(name, Math.max(0, (remainingCloses.get(name) || 0) - 1));
            let found = -1;
            for (let k = stack.length - 1; k >= 0; k -= 1) {
                if (stack[k].name === name) {
                    found = k;
                    break;
                }
            }
            if (found < 0) {
                issues.push({
                    type: 'tag',
                    name,
                    start: offset,
                    end: offset + len,
                    line,
                    message: `多余闭合：</${name}>（第 ${line} 行）`,
                });
            } else {
                for (let k = stack.length - 1; k >= found; k -= 1) {
                    const entry = stack[k];
                    openDepth.set(entry.name, Math.max(0, (openDepth.get(entry.name) || 0) - 1));
                    if (k > found) {
                        issues.push({
                            type: 'tag',
                            name: entry.name,
                            start: entry.start,
                            end: entry.end,
                            line: entry.line,
                            message: `未闭合：<${entry.name}>（第 ${entry.line} 行）`,
                        });
                    }
                }
                stack.length = found;
            }
        } else {
            const curOpen = openDepth.get(name) || 0;
            const remClose = remainingCloses.get(name) || 0;
            // WHY: Prose/rules inside `<tag>...</tag>` often mention `<tag>` inline without another `</tag>`.
            if (curOpen > 0 && curOpen >= remClose) continue;
            stack.push({ name, line, start: offset, end: offset + len });
            openDepth.set(name, curOpen + 1);
        }
    }
    for (const open of stack) {
        issues.push({
            type: 'tag',
            name: open.name,
            start: open.start,
            end: open.end,
            line: open.line,
            message: `未闭合：<${open.name}>（第 ${open.line} 行）`,
        });
    }

    // ---- 3. 成对括号严重失衡（差值 >= 2 才提示） ----
    const noMacro = masked;
    for (const pair of PAIRS) {
        const opens = [];
        const extraCloses = [];
        for (let i = 0; i < noMacro.length; i += 1) {
            const ch = noMacro[i];
            if (ch === pair.open) opens.push(i);
            else if (ch === pair.close) {
                if (opens.length > 0) opens.pop();
                else extraCloses.push(i);
            }
        }
        const drift = opens.length + extraCloses.length;
        if (drift < 2) continue;
        // WHY: A stray close can appear before an unmatched open in the same entry.
        const anchor = Math.min(opens[0] ?? Infinity, extraCloses[0] ?? Infinity);
        const line = lineAt(anchor);
        const detail = opens.length > 0 && extraCloses.length > 0
            ? `多出 ${opens.length} 个「${pair.open}」、${extraCloses.length} 个「${pair.close}」`
            : (opens.length > 0 ? `多出 ${opens.length} 个「${pair.open}」` : `多出 ${extraCloses.length} 个「${pair.close}」`);
        issues.push({
            type: 'bracket',
            name: pair.label,
            start: anchor,
            end: anchor + 1,
            line,
            message: `${pair.label} 失衡：${detail}（首次出现在第 ${line} 行）`,
        });
    }

    issues.sort((a, b) => a.start - b.start);
    return { issues, firstLine: issues[0]?.line ?? 0 };
}

/** 单行摘要，供三角图标的 `title` 使用。 */
export function summarizeSyntaxIssues(issues) {
    if (!Array.isArray(issues) || issues.length === 0) return '';
    const head = issues.slice(0, 3).map((i) => i.message).join('；');
    return issues.length > 3 ? `${head}；等 ${issues.length} 处` : head;
}
