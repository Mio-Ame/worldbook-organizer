import {
    alignReplacementGreetings, compareReplacementSettings, getReplacementScriptSections,
    parseReplacementGreetingReferences,
} from './character-replace-card.js';
import { computeDetailedLineDiff } from './core/stitch-diff.js';
import { createRenderedDiff, renderLineDiff } from './stitch-diff-render.js';
import { esc } from './panel-window.js';

const statusLabels = { modified: '有修改', oldOnly: '仅旧卡', newOnly: '新增' };
const choiceLabels = { old: '保留旧版', new: '使用新版' };

function lineDiffHtml(left, right, leftLabel, rightLabel, key, diffCache) {
    const diff = createRenderedDiff(String(left ?? ''), String(right ?? ''));
    diffCache.set(key, diff);
    return `<div class="wbo-replace-section-diff" data-replace-section-diff="${esc(key)}">${renderLineDiff(diff, leftLabel, rightLabel)}</div>`;
}

function choiceButtons(section, key, selected, { old = true, newer = true, oldOnly = false } = {}) {
    if (oldOnly) {
        const retained = selected === 'old';
        return `<button type="button" class="wbo-replace-choice${retained ? ' is-selected' : ''}"
            data-section-choice="${esc(section)}" data-choice-key="${esc(key)}" data-choice-value="${retained ? 'skip' : 'old'}"
            aria-pressed="${retained ? 'true' : 'false'}">${retained ? '已追加旧版' : '追加保留旧版'}</button>`;
    }
    return `<div class="wbo-replace-choice-pair" role="group" aria-label="选择保留版本">
        ${old ? `<button type="button" class="wbo-replace-choice${selected === 'old' ? ' is-selected' : ''}" data-section-choice="${esc(section)}" data-choice-key="${esc(key)}" data-choice-value="old" aria-pressed="${selected === 'old' ? 'true' : 'false'}">${choiceLabels.old}</button>` : ''}
        ${newer ? `<button type="button" class="wbo-replace-choice${selected !== 'old' ? ' is-selected' : ''}" data-section-choice="${esc(section)}" data-choice-key="${esc(key)}" data-choice-value="new" aria-pressed="${selected !== 'old' ? 'true' : 'false'}">${choiceLabels.new}</button>` : ''}
    </div>`;
}

function entryList(payload) {
    const entries = payload?.entries;
    if (Array.isArray(entries)) return entries.map((entry, index) => ({ key: String(index), entry })).filter(({ entry }) => entry && typeof entry === 'object');
    return entries && typeof entries === 'object'
        ? Object.entries(entries).map(([key, entry]) => ({ key, entry })).filter(({ entry }) => entry && typeof entry === 'object')
        : [];
}

function entryUid(entry, key) {
    return String(entry?.uid ?? key);
}

function entryTitle(entry, uid) {
    const title = String(entry?.comment || entry?.title || entry?.name || '').trim();
    return title || `条目 #${uid}`;
}

function mappedUid(uidMap, uid) {
    const value = uidMap instanceof Map ? uidMap.get(String(uid)) : uidMap?.[String(uid)];
    return value == null ? null : String(value);
}

function greetingReferenceIssue(text, side, uidMap, targetUids) {
    const parsed = parseReplacementGreetingReferences(text);
    for (const uids of [parsed.loreUids, parsed.excludeUids]) {
        for (const uid of uids) {
            const sourceUid = String(uid);
            const targetUid = side === 'old' ? mappedUid(uidMap, sourceUid) : sourceUid;
            if (targetUid == null || !targetUids.has(targetUid)) return true;
        }
    }
    return false;
}

function sameGreetingReferences(row, uidMap, targetUids) {
    if (row.oldText == null || row.newText == null) return true;
    const oldReferences = parseReplacementGreetingReferences(row.oldText);
    const newReferences = parseReplacementGreetingReferences(row.newText);
    for (const field of ['loreUids', 'excludeUids']) {
        const oldUids = oldReferences[field];
        const newUids = newReferences[field];
        if (oldUids.length !== newUids.length) return false;
        for (let index = 0; index < oldUids.length; index += 1) {
            const mapped = mappedUid(uidMap, oldUids[index]);
            if (mapped == null || !targetUids.has(mapped) || !targetUids.has(String(newUids[index])) || mapped !== String(newUids[index])) {
                return false;
            }
        }
    }
    return true;
}

function greetingReferenceHtml(text, side, uidMap, byUid) {
    const parsed = parseReplacementGreetingReferences(text);
    const invalid = [];
    const names = (uids, type) => (uids || []).map((sourceUid) => {
        const oldUid = String(sourceUid);
        const targetUid = side === 'old' ? mappedUid(uidMap, oldUid) : oldUid;
        const entry = targetUid == null ? null : byUid.get(targetUid);
        if (!entry) {
            invalid.push(`${type}:${oldUid}`);
            const collidingEntry = side === 'old' ? byUid.get(oldUid) : null;
            if (collidingEntry) {
                return `<span class="wbo-replace-invalid-uid is-collision">同号碰撞 UID ${esc(oldUid)}：保留旧注释会误触发「${esc(entryTitle(collidingEntry, oldUid))}」，替换时将清除此引用</span>`;
            }
            const missingLabel = side === 'old'
                ? `未映射 UID ${esc(oldUid)}：目标书当前不存在，替换时保留原注释`
                : `新版引用 UID ${esc(oldUid)}：目标书当前不存在，使用新版时保留此注释`;
            return `<span class="wbo-replace-invalid-uid is-missing">${missingLabel}</span>`;
        }
        return `<span class="wbo-replace-ref-name" title="UID ${esc(targetUid)}">${esc(entryTitle(entry, targetUid))}</span>`;
    });
    const include = names(parsed.loreUids, 'lore');
    const exclude = names(parsed.excludeUids, 'exclude');
    if (include.length + exclude.length === 0 && invalid.length === 0) return '';
    return `<div class="wbo-replace-greeting-refs is-${side}${invalid.length ? ' has-invalid' : ''}" ${invalid.length ? 'role="alert"' : ''}>
        <strong class="wbo-replace-greeting-ref-side">${side === 'old' ? '旧版' : '新版'}</strong>
        ${include.length ? `<span><strong>开启</strong> ${include.join('、')}</span>` : ''}
        ${exclude.length ? `<span><strong>关闭</strong> ${exclude.join('、')}</span>` : ''}
    </div>`;
}

function scriptTitle(row, index) {
    return String(row.name || row.new?.id || row.old?.id || `脚本 ${index + 1}`);
}

function scriptDetail(row, diffCache) {
    const oldRaw = row.old ? JSON.stringify(row.old, null, 2) : '';
    const newRaw = row.new ? JSON.stringify(row.new, null, 2) : '';
    if (!row.old || !row.new) return `<pre class="wbo-replace-script-only">${esc(row.old ? oldRaw : newRaw)}</pre>`;
    return lineDiffHtml(oldRaw, newRaw, '旧脚本', '新脚本', `script:${row.key}`, diffCache);
}

// Keep the shared diff's bounded line and token matching, but collapse unchanged
// runs into one block so a long greeting doesn't need a DOM row per line.
const GREETING_PAGE_SIZE = 160;
const greetingFilters = { all: '全部', newOnly: statusLabels.newOnly, modified: statusLabels.modified, oldOnly: statusLabels.oldOnly };

function createGreetingReader(row) {
    if (row.status !== 'modified') return { text: row.oldText ?? row.newText, full: false };
    const ops = computeDetailedLineDiff(row.oldText, row.newText);
    const blocks = [];
    let added = 0, deleted = 0;
    for (let i = 0; i < ops.length;) {
        if (ops[i].type !== 'same') {
            if (ops[i].type === 'add') added++;
            else deleted++;
            blocks.push(ops[i++]);
            continue;
        }
        const start = i;
        while (i < ops.length && ops[i].type === 'same') i++;
        // Leave one context line adjacent to each change, including at either end.
        let from = start;
        if (start > 0) blocks.push(ops[from++]);
        const to = i < ops.length ? i - 1 : i;
        if (to > from) {
            blocks.push({ type: 'gap', count: to - from, text: ops.slice(from, to).map(line => line.text).join('\n') });
        }
        if (to < i && to >= from) blocks.push(ops[to]);
    }
    return { blocks, added, deleted, page: 0, full: false, openGaps: new Set() };
}

function greetingBlockHtml(block, index, reader) {
    if (block.type === 'gap' && !reader.full && !reader.openGaps.has(index)) {
        return `<button type="button" class="wbo-greeting-gap" data-greeting-action="gap" data-gap="${index}">… 省略 ${block.count} 行相同内容</button>`;
    }
    const type = block.type === 'gap' ? 'same' : block.type;
    const segments = block.segments || [block];
    const body = segments.map(segment => segment.type === 'add' || segment.type === 'del'
        ? `<mark>${esc(segment.text)}</mark>` : esc(segment.text)).join('');
    return `<div class="wbo-greeting-line is-${type}">${body || ' '}</div>`;
}

function greetingReaderHtml(reader) {
    const { blocks, full, page } = reader;
    const toggle = `<button type="button" class="wbo-replace-choice" data-greeting-action="full" aria-expanded="${full}">${full ? (blocks ? '仅看差异' : '收起') : '展开全文'}</button>`;
    if (!blocks) {
        // Bound unbroken paragraphs too. Keep automation tags in the full text only.
        const preview = full ? reader.text : reader.text.replace(/^(?:\s*<!--\s*(?:title|desc|lore|exclude)\s*[:：][\s\S]*?-->\s*)+/i, '')
            .slice(0, 512).replace(/[\uD800-\uDBFF]$/, '').split(/\r\n?|\n/, 3).join('\n');
        return `<div class="wbo-replace-greeting-only${full ? '' : ' is-preview'}">${esc(preview)}</div>${toggle}`;
    }
    const pages = Math.ceil(blocks.length / GREETING_PAGE_SIZE);
    const start = page * GREETING_PAGE_SIZE;
    const lines = blocks.slice(start, start + GREETING_PAGE_SIZE)
        .map((block, i) => greetingBlockHtml(block, start + i, reader)).join('');
    const pager = pages > 1 ? `<button type="button" class="wbo-replace-choice" data-greeting-action="prev" ${page === 0 ? 'disabled' : ''}>上一段</button>
        <span>${page + 1}/${pages}</span>
        <button type="button" class="wbo-replace-choice" data-greeting-action="next" ${page === pages - 1 ? 'disabled' : ''}>下一段</button>` : '';
    return `<div class="wbo-greeting-tools"><span>+${reader.added} / -${reader.deleted} 行</span>${pager}${toggle}</div>
        <div class="wbo-greeting-diff">${lines}</div>`;
}

function renderGreetingFilters(rows, active) {
    const counts = { all: rows.length, modified: 0, oldOnly: 0, newOnly: 0 };
    for (const row of rows) counts[row.status]++;
    return `<div class="wbo-greeting-filters" role="group" aria-label="按开场白状态筛选">${Object.entries(greetingFilters).map(([status, label]) =>
        `<button type="button" class="wbo-replace-choice" data-greeting-filter="${status}" aria-pressed="${active === status}" ${counts[status] ? '' : 'disabled'}>${label} (${counts[status]})</button>`
    ).join('')}</div>`;
}

function renderGreetingRow(row, selected, uidMap, targetEntries, readers, filter) {
    const title = row.title || `备选开场白 ${Math.max(row.newIndex, row.oldIndex)}`;
    const choice = row.status === 'oldOnly' ? (selected || 'skip') : (selected || 'new');
    const references = [
        row.oldText != null ? greetingReferenceHtml(row.oldText, 'old', uidMap, targetEntries) : '',
        row.newText != null ? greetingReferenceHtml(row.newText, 'new', uidMap, targetEntries) : '',
    ].join('');
    const referencesOnly = row.oldText === row.newText;
    let compare = '';
    if (!referencesOnly) {
        const reader = createGreetingReader(row);
        readers.set(row.key, reader);
        compare = `<div class="wbo-greeting-reader" data-greeting-reader="${esc(row.key)}">${greetingReaderHtml(reader)}</div>`;
    }
    return `<article class="wbo-replace-content-card${row.status === 'oldOnly' ? ' is-old-only' : row.status === 'newOnly' ? ' is-new-only' : ''}" data-replace-greeting-card="${esc(row.key)}" data-greeting-status="${row.status}" ${filter !== 'all' && filter !== row.status ? 'hidden' : ''}>
        <header class="wbo-replace-content-head"><strong>${esc(title)}</strong><span class="wbo-replace-section-status" data-status="${row.status}">${referencesOnly ? '关联条目变化' : greetingFilters[row.status]}</span></header>
        ${references}
        ${compare}
        <div class="wbo-replace-content-actions">
            ${row.status === 'oldOnly' ? choiceButtons('greetings', row.key, choice, { oldOnly: true })
        : row.status === 'newOnly' ? '<span class="wbo-replace-section-note">将随新卡保留</span>'
            : choiceButtons('greetings', row.key, choice)}
        </div>
    </article>`;
}

function renderFieldRow(field, selected, diffCache) {
    return `<article class="wbo-replace-setting-card">
        <header class="wbo-replace-content-head"><strong>${esc(field.label)}</strong><span class="wbo-replace-section-status" data-status="modified">有修改</span></header>
        <div class="wbo-replace-content-actions">${choiceButtons('settings', field.field, selected || 'new')}</div>
        <details class="wbo-replace-expand-diff"><summary>展开 Diff</summary>
            ${lineDiffHtml(field.oldValue, field.newValue, '旧卡', '新卡', `field:${field.field}`, diffCache)}
        </details>
    </article>`;
}

function renderScriptRow(row, section, selected, index, diffCache) {
    const oldOnly = row.status === 'oldOnly';
    const choice = selected || (row.new ? 'new' : 'skip');
    const selection = oldOnly
        ? choiceButtons(section, row.key, choice, { oldOnly: true })
        : row.status === 'modified' ? choiceButtons(section, row.key, choice)
            : '<span class="wbo-replace-section-note">将随新卡保留</span>';
    return `<article class="wbo-replace-script-card${oldOnly ? ' is-old-only' : row.status === 'newOnly' ? ' is-new-only' : ''}">
        <header class="wbo-replace-content-head"><strong>${esc(scriptTitle(row, index))}</strong><span class="wbo-replace-section-status" data-status="${row.status}">${statusLabels[row.status] || '相同'}</span></header>
        <div class="wbo-replace-content-actions">${selection}</div>
        <details class="wbo-replace-expand-diff"><summary>展开脚本差异</summary>${scriptDetail(row, diffCache)}</details>
    </article>`;
}

function nonSame(rows) {
    return rows.filter((row) => row.status !== 'same');
}

export function mountReplacementSections(root, { oldCard, newCard, parseTags, uidMap = new Map(), targetBook = { entries: {} } } = {}) {
    const choices = { greetings: {}, settings: {}, scripts: { regex: {}, tavern: {} } };
    const diffCache = new Map();
    const lifecycle = new AbortController();
    let model = { greetings: [], settings: [], scripts: { regex: [], tavern: [] }, uidMap, targetBook };
    const readers = new Map();
    let greetingFilter = 'all';
    let activeView = 'greetings';

    function update(next = {}) {
        if (next.oldCard) oldCard = next.oldCard;
        if (next.newCard) newCard = next.newCard;
        if (next.parseTags) parseTags = next.parseTags;
        if (next.uidMap instanceof Map) uidMap = next.uidMap;
        if (next.targetBook) targetBook = next.targetBook;
        const entries = new Map(entryList(targetBook).map(({ key, entry }) => [entryUid(entry, key), entry]));
        model = {
            greetings: nonSame(alignReplacementGreetings(oldCard, newCard, parseTags).map((row) => {
                if (row.status !== 'same') return row;
                if (greetingReferenceIssue(row.oldText, 'old', uidMap, entries) ||
                    greetingReferenceIssue(row.newText, 'new', uidMap, entries) ||
                    !sameGreetingReferences(row, uidMap, entries)) {
                    return { ...row, status: 'modified' };
                }
                return row;
            })),
            settings: compareReplacementSettings(oldCard, newCard),
            scripts: getReplacementScriptSections(oldCard, newCard),
            uidMap, targetBook,
        };
        diffCache.clear();
        readers.clear();
        if (greetingFilter !== 'all' && !model.greetings.some(row => row.status === greetingFilter)) greetingFilter = 'all';
        const greetingContent = model.greetings.map((row) => renderGreetingRow(
            row, choices.greetings[row.key], uidMap, entries, readers, greetingFilter,
        )).join('') || '<p class="wbo-replace-section-empty">新旧开场白没有差异。</p>';
        const settingsContent = model.settings.map((field) => renderFieldRow(field, choices.settings[field.field], diffCache)).join('')
            || '<p class="wbo-replace-section-empty">角色设定没有差异。</p>';
        const regexContent = nonSame(model.scripts.regex).map((row, index) => renderScriptRow(row, 'regex', choices.scripts.regex[row.key], index, diffCache)).join('')
            || '<p class="wbo-replace-section-empty">正则脚本没有差异。</p>';
        const tavernContent = nonSame(model.scripts.tavern).map((row, index) => renderScriptRow(row, 'tavern', choices.scripts.tavern[row.key], index, diffCache)).join('')
            || '<p class="wbo-replace-section-empty">脚本扩展没有差异。</p>';
        root.innerHTML = `<section class="wbo-replace-section-stack" data-replace-section-body="greetings" aria-label="开场白对比">${renderGreetingFilters(model.greetings, greetingFilter)}${greetingContent}</section>
            <section class="wbo-replace-section-stack" data-replace-section-body="settings" aria-label="设定与扩展对比">
                <details class="wbo-replace-section-group"><summary>角色设定差异 <span>${model.settings.length} 项</span></summary><div class="wbo-replace-section-items">${settingsContent}</div></details>
                <details class="wbo-replace-section-group"><summary>正则脚本 <span>${nonSame(model.scripts.regex).length} 项</span></summary><div class="wbo-replace-section-items">${regexContent}</div></details>
                <details class="wbo-replace-section-group"><summary>内置脚本 <span>${nonSame(model.scripts.tavern).length} 项</span></summary><div class="wbo-replace-section-items">${tavernContent}</div></details>
            </section>`;
        setView(activeView);
    }

    function setView(view) {
        activeView = view === 'settings' ? 'settings' : 'greetings';
        root.querySelectorAll('[data-replace-section-body]').forEach((section) => {
            section.hidden = section.dataset.replaceSectionBody !== activeView;
        });
    }

    root.addEventListener('click', (event) => {
        const filter = event.target.closest('[data-greeting-filter]');
        if (filter && root.contains(filter) && !filter.disabled) {
            greetingFilter = filter.dataset.greetingFilter;
            for (const pill of root.querySelectorAll('[data-greeting-filter]')) {
                pill.setAttribute('aria-pressed', String(pill === filter));
            }
            for (const card of root.querySelectorAll('[data-greeting-status]')) {
                card.hidden = greetingFilter !== 'all' && card.dataset.greetingStatus !== greetingFilter;
            }
            return;
        }
        const control = event.target.closest('[data-greeting-action]');
        if (control && root.contains(control)) {
            const container = control.closest('[data-greeting-reader]');
            const reader = readers.get(container?.dataset.greetingReader);
            if (!reader) return;
            const action = control.dataset.greetingAction;
            if (action === 'full') {
                reader.full = !reader.full;
                reader.openGaps?.clear();
            } else if (action === 'gap') {
                reader.openGaps.add(Number(control.dataset.gap));
            } else {
                const last = Math.ceil(reader.blocks.length / GREETING_PAGE_SIZE) - 1;
                reader.page = Math.max(0, Math.min(last, reader.page + (action === 'next' ? 1 : -1)));
            }
            container.innerHTML = greetingReaderHtml(reader);
            container.querySelector('[data-greeting-action="full"]')?.focus?.({ preventScroll: true });
            return;
        }
        const choice = event.target.closest('[data-section-choice]');
        if (choice && root.contains(choice)) {
            const { sectionChoice, choiceKey, choiceValue } = choice.dataset;
            const target = sectionChoice === 'settings' ? choices.settings
                : sectionChoice === 'regex' || sectionChoice === 'tavern' ? choices.scripts[sectionChoice]
                    : choices.greetings;
            const key = choiceKey;
            target[key] = choiceValue;
            const row = sectionChoice === 'greetings' ? model.greetings.find((item) => item.key === key)
                : sectionChoice === 'regex' ? model.scripts.regex.find((item) => item.key === key)
                    : sectionChoice === 'tavern' ? model.scripts.tavern.find((item) => item.key === key)
                        : null;
            const oldOnly = row?.status === 'oldOnly';
            const selectedValue = oldOnly ? (choiceValue === 'old' ? 'old' : 'skip') : choiceValue;
            for (const button of root.querySelectorAll('[data-section-choice]')) {
                if (button.dataset.sectionChoice !== sectionChoice || button.dataset.choiceKey !== key) continue;
                const isSelected = oldOnly ? selectedValue === 'old' : button.dataset.choiceValue === selectedValue;
                button.classList?.toggle('is-selected', isSelected);
                button.setAttribute?.('aria-pressed', isSelected ? 'true' : 'false');
                if (oldOnly) {
                    button.dataset.choiceValue = isSelected ? 'skip' : 'old';
                    button.textContent = isSelected ? '已追加旧版' : '追加保留旧版';
                }
                if (button === choice) button.focus?.({ preventScroll: true });
            }
            return;
        }
        const pager = event.target.closest('[data-diff-lines-step]');
        if (pager && root.contains(pager)) {
            const diffRoot = pager.closest('[data-replace-section-diff]');
            const diff = diffCache.get(diffRoot?.dataset.replaceSectionDiff);
            if (!diff) return;
            const max = Math.max(0, Math.ceil(diff.ops.length / 200) - 1);
            diff.page = Math.min(max, Math.max(0, diff.page + Number(pager.dataset.diffLinesStep || 0)));
            diffCache.set(diffRoot.dataset.replaceSectionDiff, diff);
            diffRoot.innerHTML = renderLineDiff(diff, '旧版', '新版');
        }
    }, { signal: lifecycle.signal });

    update();
    return {
        update,
        setView,
        getChoices: () => JSON.parse(JSON.stringify(choices)),
        hasChanges: () => Object.values(choices.greetings).includes('old')
            || Object.values(choices.settings).includes('old')
            || Object.values(choices.scripts.regex).includes('old')
            || Object.values(choices.scripts.tavern).includes('old'),
        destroy() {
            lifecycle.abort();
            readers.clear();
            diffCache.clear();
        },
        getCounts: () => ({
            greetings: model.greetings.length,
            settings: model.settings.length + nonSame(model.scripts.regex).length + nonSame(model.scripts.tavern).length,
        }),
    };
}
