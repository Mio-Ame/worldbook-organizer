import { computeDetailedLineDiff } from './core/stitch-diff.js';
import { middleNameHtml } from './middle-name.js';
import { esc } from './panel-window.js';

const LINE_DIFF_PAGE_SIZE = 200;

export function createRenderedDiff(left, right) {
    const ops = computeDetailedLineDiff(left, right);
    const firstChange = ops.findIndex(({ type }) => type !== 'same');
    return {
        left, right, ops, firstChange,
        page: Math.max(0, Math.floor(firstChange / LINE_DIFF_PAGE_SIZE)),
        backdrops: {},
    };
}

function renderInlineSegments(segments) {
    return segments.map(({ type, text }) => {
        if (type === 'del' || type === 'add') return `<mark class="wbo-diff-tok-${type}">${esc(text)}</mark>`;
        return esc(text);
    }).join('');
}

export function renderDiffBackdrop(side, diff) {
    if (diff.backdrops[side] !== undefined) return diff.backdrops[side];
    const sideChange = side === 'left' ? 'del' : 'add';
    const lines = diff.ops.filter(({ type }) => type === 'same' || type === sideChange);
    const html = lines.map((line, index) => {
        const cls = line.type === 'same' ? 'eq' : (line.pairedModified ? 'mod-line' : line.type);
        const body = line.pairedModified ? renderInlineSegments(line.segments) : esc(line.text);
        const newline = index < lines.length - 1 ? '\n' : '';
        return `<span class="wbo-diff-hl-line is-${cls}">${body}${newline}</span>`;
    }).join('');
    // WHY: The final empty line still needs a line box matching the textarea's caret line.
    diff.backdrops[side] = lines.at(-1)?.text === '' ? `${html} ` : html;
    return diff.backdrops[side];
}

export function renderLineDiff(diff, leftLabel, rightLabel) {
    // WHY: Render a bounded page so lines beyond the old preview limit remain reachable.
    const { ops, page } = diff;
    const start = page * LINE_DIFF_PAGE_SIZE;
    const lines = ops.slice(start, start + LINE_DIFF_PAGE_SIZE);
    const pageCount = Math.ceil(ops.length / LINE_DIFF_PAGE_SIZE);
    const label = `${leftLabel} → ${rightLabel}`;
    return `
        <div class="wbo-diffview-unified" data-diffview-unified>
            <div class="wbo-diffview-col-head wbo-diffview-line-head">
                <span class="wbo-diffview-col-title" title="${esc(label)}">${middleNameHtml(`行级 Diff（${label}）`, esc)}</span>
                <span>共 ${ops.length} 行</span>
                ${pageCount > 1 ? `<div class="wbo-diffview-line-pager">
                    <button type="button" class="wbo-stitch-chip-btn" data-diff-lines-step="-1" ${page === 0 ? 'disabled' : ''}>上一页</button>
                    <span aria-label="第 ${page + 1} 页，共 ${pageCount} 页">${page + 1}/${pageCount}</span>
                    <button type="button" class="wbo-stitch-chip-btn" data-diff-lines-step="1" ${page + 1 === pageCount ? 'disabled' : ''}>下一页</button>
                </div>` : ''}
            </div>
            <div class="wbo-diffview-lines">
                ${lines.map((line, index) => {
                    const sign = line.type === 'add' ? '+' : (line.type === 'del' ? '-' : ' ');
                    const cls = line.pairedModified ? 'is-mod-line' : `is-${line.type}`;
                    const body = line.pairedModified ? renderInlineSegments(line.segments) : esc(line.text || ' ');
                    return `
                        <div class="wbo-diffview-line ${cls}"${start + index === diff.firstChange ? ' data-diff-first-change' : ''}>
                            <span class="wbo-diffview-lno">${line.lineA ?? ''}</span>
                            <span class="wbo-diffview-lno">${line.lineB ?? ''}</span>
                            <span class="wbo-diffview-sign">${sign}</span>
                            <span class="wbo-diffview-text">${body}</span>
                        </div>
                    `;
                }).join('')}
            </div>
        </div>
    `;
}
