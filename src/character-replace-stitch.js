import { summarizeReplacementEntries } from './character-replace-card.js';
import { esc } from './panel-window.js';
import { entryDifferenceLabels as labels } from './stitch-entry-differences.js';

const filterLabels = { all: '全部', ...labels };
const matchesFilter = (pair, filter) => filter === 'all' || pair.status === filter;

function paneHtml(side, pairs, bookName, origin, filter) {
    const items = pairs.flatMap((pair, index) =>
        pair[side] ? [{ entry: pair[side], status: pair.status, index }] : []);
    const rows = items.filter(item => matchesFilter(item, filter));
    const heading = side === 'left' ? '旧卡世界书' : '新卡世界书';
    const source = bookName ? `${origin} · ${bookName}` : origin;
    return `<section class="wbo-stitch-pane" data-stitch-pane="${side}" data-replace-pane="${side}" aria-label="${heading}">
        <header class="wbo-stitch-pane-head">
            <div class="wbo-replace-book-heading"><strong>${heading}</strong> <span>${items.length} 条</span></div>
            <div class="wbo-replace-book-source" title="${esc(source)}">${esc(source)}</div>
        </header>
        <div class="wbo-stitch-list" role="region" aria-label="${heading}条目" tabindex="0">
            ${rows.map(({ entry, status, index }) => `
                <button type="button" class="wbo-replace-stitch-entry" data-entry-status="${status}" data-replace-entry="${index}">
                    <span class="wbo-stitch-entry-name" title="${esc(entry.title)}">${esc(entry.title)}</span>
                    <span class="wbo-entry-difference-badge" data-entry-status="${status}">${labels[status]}</span>
                </button>`).join('') || `<p class="wbo-replace-empty">${items.length ? '此栏没有符合筛选的条目' : '0 条可对比条目'}</p>`}
        </div>
    </section>`;
}

export function mountReplacementStitchOverview(root, openEntry) {
    let pairs = [];
    let source;
    let filter = 'all';
    let previousScroll = [];
    const readScroll = () => [...root.querySelectorAll('.wbo-stitch-list')].map(list => list.scrollTop);

    function render({ preserveScroll = true } = {}) {
        const scroll = preserveScroll ? previousScroll : [];
        previousScroll = [];
        const totals = summarizeReplacementEntries(pairs);
        // An unchanged entry contributes once; added and removed entries each contribute once.
        const rate = pairs.length ? Math.floor(100 * totals.same / pairs.length) + '%' : '—';
        root.innerHTML = `
            <div class="wbo-replace-stitch-summary">
                <span data-replace-match-rate title="标题、正文和常用条目设置相同：${totals.same} / ${pairs.length} 个对比项">相同率 ${rate}</span>
                <div class="wbo-replace-stitch-filters" role="group" aria-label="筛选对比条目">
                    ${Object.entries(filterLabels).map(([key, label]) => `
                        <button type="button" class="wbo-replace-filter"
                            data-replace-filter="${key}" aria-pressed="${filter === key}">${label}${key === 'all' ? '' : ' ' + totals[key]}</button>
                    `).join('')}
                </div>
            </div>
            <div class="wbo-stitch-panes">
                ${paneHtml('left', pairs, source.oldBookName, source.oldBookOrigin, filter)}
                ${paneHtml('right', pairs, source.bookName, '卡内', filter)}
            </div>`;
        root.querySelectorAll('.wbo-stitch-list').forEach((list, index) => { list.scrollTop = scroll[index] || 0; });
    }

    root.addEventListener('click', event => {
        const filterButton = event.target.closest('[data-replace-filter]');
        if (filterButton) {
            filter = filterButton.dataset.replaceFilter;
            render({ preserveScroll: false });
            root.querySelector(`[data-replace-filter="${filter}"]`)?.focus({ preventScroll: true });
            return;
        }
        const row = event.target.closest('[data-replace-entry]');
        if (!row) return;
        previousScroll = readScroll();
        const selected = pairs[Number(row.dataset.replaceEntry)];
        // WHY: The detail holds the exact ordered set the user opened, even after a draft edit changes a badge.
        const visiblePairs = pairs.filter(pair => matchesFilter(pair, filter));
        openEntry(visiblePairs, visiblePairs.indexOf(selected));
    });

    return (nextPairs, nextSource, { resetFilter = false } = {}) => {
        pairs = nextPairs;
        source = nextSource;
        if (resetFilter) filter = pairs.some(pair => pair.status === 'modified') ? 'modified' : 'all';
        render({ preserveScroll: !resetFilter });
    };
}
