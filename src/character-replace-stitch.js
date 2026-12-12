import { summarizeReplacementEntries } from './character-replace-card.js';
import { esc } from './panel-window.js';
import {
    entryDifferenceLabels as labels,
    replacementDifferenceKind,
    replacementDifferenceLabel,
} from './stitch-entry-differences.js';

const filterLabels = { all: '全部', ...labels };
const matchesFilter = (pair, filter) => filter === 'all'
    || (filter === 'modified' ? pair.status !== 'same' : pair.status === filter);
const uidOf = entry => String(entry?.uid ?? '');

function headerHtml(side, pairs, bookName, origin) {
    const heading = side === 'left' ? '旧卡世界书' : '新卡世界书';
    const shortHeading = side === 'left' ? '旧' : '新';
    const count = pairs.filter(pair => pair[side]).length;
    const source = bookName ? `${origin} · ${bookName}` : origin;
    return `<div class="wbo-replace-pair-book" data-replace-pane="${side}">
        <header class="wbo-stitch-pane-head">
            <div class="wbo-replace-book-heading"><strong>${heading}</strong> <span>${count} 条</span></div>
            <div class="wbo-replace-book-source" title="${esc(source)}">
                <span class="wbo-replace-book-source-desktop">${esc(source)}</span>
                <span class="wbo-replace-book-source-mobile">${shortHeading} · ${esc(bookName || origin)} (${count}条)</span>
            </div>
        </header>
    </div>`;
}

function migrationForPair(pair, records) {
    return records.find(record => uidOf(pair[record.sourceSide]) === record.sourceUid) || null;
}

function withMigration(pair, records) {
    return { ...pair, migration: migrationForPair(pair, records) };
}

function migrationActionsHtml(pair, sourceSide, targetSide) {
    const migration = pair.migration;
    if (migration) {
        if (migration.targetSide !== targetSide) return '';
        return `<span class="wbo-replace-side-migration-actions">
            <span class="wbo-replace-migration-note">已迁入</span>
            <button type="button" class="wbo-replace-migration-action" data-replace-undo="${migration.sourceSide}" data-source-uid="${esc(migration.sourceUid)}">撤销迁入</button>
        </span>`;
    }
    const targetLabel = targetSide === 'right' ? '新卡' : '旧卡';
    const arrow = targetSide === 'right' ? '→' : '←';
    return `<button type="button" class="wbo-replace-migration-action" data-replace-migrate="${sourceSide}" data-source-uid="${esc(uidOf(pair[sourceSide]))}">${arrow} 迁入${targetLabel}</button>`;
}

function sideHtml(side, pair, index) {
    const entry = pair[side];
    const sourceSide = pair.status === 'oldOnly' ? 'left' : pair.status === 'newOnly' ? 'right' : pair.migration?.sourceSide;
    const uniqueTarget = sourceSide && sourceSide !== side;
    if (!entry) return `<div class="wbo-replace-pair-side is-empty" data-replace-pane="${side}">
        <span class="wbo-replace-pair-empty">无对应条目</span>
        ${uniqueTarget ? migrationActionsHtml(pair, sourceSide, side) : ''}
    </div>`;
    const title = String(entry.title || '(无标题)');
    const migrationTarget = pair.migration?.targetSide === side;
    const isUniqueStatus = pair.status === 'oldOnly' || pair.status === 'newOnly';
    const isUniqueSource = !isUniqueStatus || sourceSide === side || !pair.migration;
    const badgeStatus = isUniqueStatus && !isUniqueSource ? '' : pair.status;
    const differenceKind = replacementDifferenceKind(pair);
    const oldName = side === 'right' && pair.left && pair.right && pair.differences?.fields?.title
        ? `<span class="wbo-replace-old-name">旧名：${esc(pair.left.title || '(无标题)')}</span>` : '';
    return `<div class="wbo-replace-pair-side${migrationTarget ? ' has-migration-action' : ''}" data-replace-pane="${side}">
        <button type="button" class="wbo-replace-stitch-entry" data-entry-status="${badgeStatus}" data-replace-entry="${index}" data-entry-side="${side}" data-entry-uid="${esc(uidOf(entry))}">
            <span class="wbo-replace-entry-copy">
                <span class="wbo-stitch-entry-name" title="${esc(title)}">${esc(title)}</span>
                ${oldName}
            </span>
            ${badgeStatus ? `<span class="wbo-replace-pair-diff-badge" data-difference-kind="${differenceKind}">${replacementDifferenceLabel(pair)}</span>` : ''}
        </button>
        ${migrationTarget ? migrationActionsHtml(pair, pair.migration.sourceSide, side) : ''}
    </div>`;
}

function mobileEntryHtml(pair, index) {
    const isUnique = pair.status === 'oldOnly' || pair.status === 'newOnly';
    const side = isUnique ? (pair.status === 'oldOnly' ? 'left' : 'right') : 'right';
    const entry = pair[side];
    if (!entry) return '';
    const title = String(entry.title || entry.comment || '(无标题)');
    const differenceKind = replacementDifferenceKind(pair);
    // WHY: A body-first badge can still hide a simultaneous rename on narrow cards.
    const oldName = pair.differences?.fields?.title && pair.left && pair.right
        ? `<span class="wbo-replace-old-name">旧名：${esc(pair.left.title || pair.left.comment || '(无标题)')}</span>` : '';
    const sourceTone = side === 'left' ? 'old' : 'new';
    let action = '';
    if (isUnique) {
        if (pair.migration) {
            action = `<span class="wbo-replace-mobile-migration-state">
                <span class="wbo-replace-migration-note">已迁入</span>
                <button type="button" class="wbo-replace-migration-action" data-replace-undo="${pair.migration.sourceSide}" data-source-uid="${esc(pair.migration.sourceUid)}">撤销</button>
            </span>`;
        } else {
            const targetSide = side === 'left' ? 'right' : 'left';
            action = `<button type="button" class="wbo-replace-migration-action wbo-replace-mobile-migrate" data-replace-migrate="${side}" data-source-uid="${esc(uidOf(entry))}">${targetSide === 'right' ? '→ 迁入新卡' : '← 迁入旧卡'}</button>`;
        }
    }
    const badge = isUnique ? '' : `<span class="wbo-replace-pair-diff-badge" data-difference-kind="${differenceKind}">${replacementDifferenceLabel(pair)}</span>`;
    return `<div class="wbo-replace-mobile-row${isUnique ? ` is-${sourceTone}-only` : ''}" data-entry-side="${side}">
        <button type="button" class="wbo-replace-mobile-entry wbo-replace-stitch-entry"
            data-replace-entry="${index}" data-entry-side="${side}" data-entry-uid="${esc(uidOf(entry))}">
            <span class="wbo-replace-entry-copy">
                <span class="wbo-stitch-entry-name" title="${esc(title)}">${esc(title)}</span>
                ${oldName}
            </span>
            ${badge}
        </button>
        ${action}
    </div>`;
}

function pairHtml(pair, index) {
    const migration = pair.migration || null;
    const differenceKind = replacementDifferenceKind(pair);
    return `<article class="wbo-replace-pair-card" data-pair-status="${pair.status}" data-difference-kind="${differenceKind}">
        <div class="wbo-replace-pair-sides">
            ${sideHtml('left', pair, index)}
            ${sideHtml('right', pair, index)}
        </div>
        <div class="wbo-replace-mobile-pair">${mobileEntryHtml(pair, index)}</div>
    </article>`;
}

export function mountReplacementStitchOverview(root, openEntry, {
    getMigrations = () => [],
    getEntry = () => null,
    onMigrate = () => {},
    onMigrateMany = () => {},
    onUndo = () => {},
    onUndoMany = () => {},
} = {}) {
    let pairs = [];
    let source;
    let filter = 'all';
    let previousScroll = 0;
    let batchUndo = null;
    const readScroll = () => root.querySelector('.wbo-stitch-list')?.scrollTop || 0;

    function visiblePairs() {
        const records = getMigrations();
        const visible = pairs.filter(pair => matchesFilter(pair, filter)).map(pair => withMigration(pair, records));
        if (filter !== 'oldOnly' && filter !== 'newOnly') return visible;
        const side = filter === 'oldOnly' ? 'left' : 'right';
        const existing = new Set(visible.map(pair => uidOf(pair[side])));
        for (const record of records) {
            if (record.sourceSide !== side || existing.has(record.sourceUid)) continue;
            const sourceEntry = getEntry(side, record.sourceUid);
            const targetEntry = getEntry(record.targetSide, record.targetUid);
            if (!sourceEntry) continue;
            const pair = side === 'left'
                ? { left: sourceEntry, right: targetEntry, status: 'oldOnly', differences: { fields: {} } }
                : { left: targetEntry, right: sourceEntry, status: 'newOnly', differences: { fields: {} } };
            visible.push({ ...pair, migration: record, migratedRecord: true });
            existing.add(record.sourceUid);
        }
        return visible;
    }

    function render({ preserveScroll = true } = {}) {
        const scroll = preserveScroll ? previousScroll || readScroll() : 0;
        previousScroll = 0;
        const records = getMigrations();
        const baseTotals = summarizeReplacementEntries(pairs);
        const oldUnique = new Set(pairs.filter(pair => pair.status === 'oldOnly').map(pair => uidOf(pair.left)));
        const newUnique = new Set(pairs.filter(pair => pair.status === 'newOnly').map(pair => uidOf(pair.right)));
        for (const record of records) (record.sourceSide === 'left' ? oldUnique : newUnique).add(record.sourceUid);
        const totals = { ...baseTotals, oldOnly: oldUnique.size, newOnly: newUnique.size };
        // WHY: Unique-filter history may retain migrated records, but the modified count must match visible non-same pairs.
        totals.modified = pairs.filter(pair => pair.status !== 'same').length;
        const matchedRate = pairs.length ? Math.floor(100 * baseTotals.same / pairs.length) + '%' : '—';
        const displayed = visiblePairs();
        const migratedKeys = new Set(records.map((record) => `${record.sourceSide}:${record.sourceUid}`));
        if (batchUndo) {
            batchUndo.uids = batchUndo.uids.filter((uid) => migratedKeys.has(`${batchUndo.side}:${uid}`));
            if (batchUndo.uids.length === 0) batchUndo = null;
        }
        const migratableCount = filter === 'oldOnly' || filter === 'newOnly'
            ? displayed.filter(pair => (pair.status === 'oldOnly' || pair.status === 'newOnly') && !pair.migration).length : 0;
        const batchSide = filter === 'oldOnly' ? 'left' : 'right';
        const batchTarget = batchSide === 'left' ? '新卡' : '旧卡';
        root.innerHTML = `
            <div class="wbo-replace-stitch-summary">
                <span data-replace-match-rate title="标题、正文和常用条目设置相同：${baseTotals.same} / ${pairs.length} 个对比项">相同率 ${matchedRate}</span>
                <div class="wbo-replace-stitch-filters" role="group" aria-label="筛选对比条目">
                    ${Object.entries(filterLabels).map(([key, label]) => `
                        <button type="button" class="wbo-replace-filter"
                            data-replace-filter="${key}" aria-pressed="${filter === key}">${label}${key === 'all' ? '' : ' ' + totals[key]}</button>
                    `).join('')}
                </div>
                ${(filter === 'oldOnly' || filter === 'newOnly') ? `<button type="button" class="wbo-replace-migration-action is-batch" data-replace-migrate-all="${batchSide}" ${migratableCount ? '' : 'disabled'}>全部迁入${batchTarget}${migratableCount ? ` (${migratableCount})` : ''}</button>` : ''}
                ${batchUndo ? `<button type="button" class="wbo-replace-migration-action is-batch is-undo" data-replace-undo-batch="${batchUndo.side}">撤销批量迁入 (${batchUndo.uids.length})</button>` : ''}
            </div>
            <div class="wbo-stitch-panes">
                <section class="wbo-stitch-pane wbo-replace-pair-list" data-replace-pair-list aria-label="新旧世界书配对条目">
                    <div class="wbo-replace-pair-headings">
                        ${headerHtml('left', pairs, source.oldBookName, source.oldBookOrigin)}
                        ${headerHtml('right', pairs, source.bookName, '卡内')}
                    </div>
                    <div class="wbo-stitch-list" role="region" aria-label="配对条目" tabindex="0">
                        ${displayed.map((pair, index) => pairHtml(pair, index)).join('')
                            || `<p class="wbo-replace-empty">没有符合筛选的条目</p>`}
                    </div>
                </section>
            </div>`;
        const list = root.querySelector('.wbo-stitch-list');
        if (list) list.scrollTop = scroll;
    }

    root.addEventListener('click', event => {
        const filterButton = event.target.closest('[data-replace-filter]');
        if (filterButton) {
            filter = filterButton.dataset.replaceFilter;
            render({ preserveScroll: false });
            root.querySelector(`[data-replace-filter="${filter}"]`)?.focus({ preventScroll: true });
            return;
        }
        const batch = event.target.closest('[data-replace-migrate-all]');
        if (batch) {
            const side = batch.dataset.replaceMigrateAll;
            const status = side === 'left' ? 'oldOnly' : 'newOnly';
            const uids = visiblePairs().filter(pair => pair.status === status && !pair.migration)
                .map(pair => uidOf(pair[side])).filter(Boolean);
            const before = new Set(getMigrations().filter(record => record.sourceSide === side).map(record => record.sourceUid));
            onMigrateMany(side, uids);
            const migrated = getMigrations()
                .filter(record => record.sourceSide === side && !before.has(record.sourceUid))
                .map(record => record.sourceUid);
            batchUndo = migrated.length ? { side, uids: migrated } : null;
            render({ preserveScroll: true });
            return;
        }
        const batchUndoButton = event.target.closest('[data-replace-undo-batch]');
        if (batchUndoButton && batchUndo) {
            const { side, uids } = batchUndo;
            batchUndo = null;
            onUndoMany(side, uids.slice());
            render({ preserveScroll: true });
            return;
        }
        const migrationButton = event.target.closest('[data-replace-migrate]');
        if (migrationButton) {
            onMigrate(migrationButton.dataset.replaceMigrate, migrationButton.dataset.sourceUid);
            return;
        }
        const undoButton = event.target.closest('[data-replace-undo]');
        if (undoButton) {
            onUndo(undoButton.dataset.replaceUndo, undoButton.dataset.sourceUid);
            if (batchUndo?.side === undoButton.dataset.replaceUndo) {
                batchUndo.uids = batchUndo.uids.filter(uid => uid !== undoButton.dataset.sourceUid);
                if (batchUndo.uids.length === 0) batchUndo = null;
            }
            return;
        }
        const row = event.target.closest('[data-replace-entry]');
        if (!row) return;
        previousScroll = readScroll();
        const displayed = visiblePairs();
        const selectedIndex = Number(row.dataset.replaceEntry);
        if (displayed[selectedIndex]) openEntry(displayed, selectedIndex);
    });

    return (nextPairs, nextSource, { resetFilter = false } = {}) => {
        pairs = nextPairs;
        source = nextSource;
        if (resetFilter) filter = pairs.some(pair => pair.status !== 'same') ? 'modified' : 'all';
        render({ preserveScroll: !resetFilter });
    };
}
