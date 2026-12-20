import {
    alignReplacementGreetings, compareReplacementSettings, getReplacementScriptSections,
    parseReplacementGreetingReferences, normalizeLineEndings,
} from './character-replace-card.js';
import { computeDetailedLineDiff } from './core/stitch-diff.js';
import { createRenderedDiff, renderDiffBackdrop } from './stitch-diff-render.js';
import { esc } from './panel-window.js';

const statusLabels = { modified: '有修改', oldOnly: '仅旧卡', newOnly: '新增' };
const choiceLabels = { old: '保留旧版', new: '使用新版' };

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

function createCompactReader(oldText, newText, singleValue = null) {
    if (singleValue != null) return { text: normalizeLineEndings(singleValue), full: false, blocks: null };
    const ops = computeDetailedLineDiff(normalizeLineEndings(oldText), normalizeLineEndings(newText));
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

function compactBlockHtml(block, index, reader) {
    if (block.type === 'gap' && !reader.full && !reader.openGaps.has(index)) {
        return `<button type="button" class="wbo-compact-gap" data-reader-action="gap" data-gap="${index}">… 省略 ${block.count} 行相同内容</button>`;
    }
    const type = block.type === 'gap' ? 'same' : block.type;
    const body = block.pairedModified && Array.isArray(block.segments)
        ? block.segments.map(segment => segment.type === 'add' || segment.type === 'del'
            ? `<mark>${esc(segment.text)}</mark>` : esc(segment.text)).join('')
        : esc(block.text || ' ');
    return `<div class="wbo-compact-line is-${type}">${body || ' '}</div>`;
}

function compactReaderHtml(reader, key) {
    const { blocks, full } = reader;
    const toggle = `<button type="button" class="wbo-compact-toggle" data-reader-action="full" aria-expanded="${full}">${full ? (blocks ? '仅看差异' : '收起') : '展开全文'}</button>`;
    if (!blocks) {
        const preview = full ? reader.text : String(reader.text || '').split('\n').slice(0, 3).join('\n');
        return `<div class="wbo-compact-reader" data-compact-reader="${esc(key)}"><div class="wbo-compact-preview${full ? '' : ' is-preview'}">${esc(preview)}</div>${toggle}</div>`;
    }
    const lines = blocks.map((block, i) => compactBlockHtml(block, i, reader)).join('');
    return `<div class="wbo-compact-reader" data-compact-reader="${esc(key)}">
        <div class="wbo-compact-tools"><span>+${reader.added} / -${reader.deleted} 行</span>${toggle}</div>
        <div class="wbo-compact-diff">${lines}</div>
    </div>`;
}

function plainReadingText(text) {
    return `<div class="wbo-greeting-reading-text">${esc(normalizeLineEndings(text || '')) || ' '}</div>`;
}

function diffReadingText(side, text, diff, highlight) {
    if (!highlight || !diff) return plainReadingText(text);
    return `<div class="wbo-greeting-reading-text wbo-greeting-difftext">${renderDiffBackdrop(side, diff) || ' '}</div>`;
}

function comparisonControls(id, mode, highlight) {
    return `<div class="wbo-replace-compare-tools">
        <label class="wbo-replace-highlight-toggle"><input type="checkbox" data-compare-highlight="${esc(id)}"${highlight ? ' checked' : ''}>高亮差异</label>
        <div class="wbo-replace-view-switch" role="group" aria-label="对照视图">
            <button type="button" data-compare-mode="${esc(id)}" data-mode="compare" aria-pressed="${mode === 'compare'}">对比</button>
            <button type="button" data-compare-mode="${esc(id)}" data-mode="new" aria-pressed="${mode === 'new'}">仅看新版</button>
        </div>
    </div>`;
}

function comparisonMarkup(id, data, options = {}) {
    const mode = options.mode === 'new' ? 'new' : 'compare';
    const highlight = options.highlight !== false;
    const diff = mode === 'compare' && highlight
        ? createRenderedDiff(normalizeLineEndings(data.oldText || ''), normalizeLineEndings(data.newText || ''))
        : null;
    const content = mode === 'new'
        ? `<div class="wbo-replace-reading-pane is-new-only"><div class="wbo-replace-reading-label">新版</div>${plainReadingText(data.newText)}</div>`
        : `<div class="wbo-replace-reading-panes">
            <section class="wbo-replace-reading-pane"><div class="wbo-replace-reading-label">旧版</div>${diffReadingText('left', data.oldText, diff, highlight)}</section>
            <section class="wbo-replace-reading-pane"><div class="wbo-replace-reading-label">新版</div>${diffReadingText('right', data.newText, diff, highlight)}</section>
        </div>`;
    return `<div class="wbo-replace-comparison-box" data-compare-box="${esc(id)}">${comparisonControls(id, mode, highlight)}${content}</div>`;
}

function greetingFiltersHtml(rows, active) {
    const counts = { all: rows.length, modified: 0, oldOnly: 0, newOnly: 0 };
    for (const row of rows) counts[row.status]++;
    const labels = { all: '全部', newOnly: '新增', modified: '有修改', oldOnly: '仅旧卡' };
    return `<div class="wbo-greeting-filters" role="group" aria-label="按开场白状态筛选">${Object.entries(labels).map(([status, label]) =>
        `<button type="button" class="wbo-replace-choice" data-greeting-filter="${status}" aria-pressed="${active === status}" ${counts[status] ? '' : 'disabled'}>${label} (${counts[status]})</button>`
    ).join('')}</div>`;
}

function greetingTitle(row) {
    return row.title || `备选开场白 ${Math.max(row.newIndex, row.oldIndex)}`;
}

function renderGreetingCard(row, uidMap, targetEntries, readers, renderComparison) {
    const title = greetingTitle(row);
    const references = [
        row.oldText != null ? greetingReferenceHtml(row.oldText, 'old', uidMap, targetEntries) : '',
        row.newText != null ? greetingReferenceHtml(row.newText, 'new', uidMap, targetEntries) : '',
    ].join('');
    const referencesOnly = row.oldText != null && row.newText != null
        && normalizeLineEndings(row.oldText) === normalizeLineEndings(row.newText);
    const key = `greeting:${row.key}`;
    let compare = '';
    if (referencesOnly) {
        compare = `<div class="wbo-greeting-association-note"><strong>关联条目变化</strong>${plainReadingText(row.newText)}</div>`;
    } else if (row.oldText != null && row.newText != null) {
        compare = renderComparison(key);
    } else {
        let reader = readers.get(key);
        if (!reader) {
            reader = createCompactReader(null, null, row.oldText ?? row.newText);
            readers.set(key, reader);
        }
        compare = compactReaderHtml(reader, key);
    }
    const status = referencesOnly ? '关联条目变化' : ({ modified: '有修改', oldOnly: '仅旧卡', newOnly: '新增' }[row.status] || '相同');
    return `<article class="wbo-replace-content-card${row.status === 'oldOnly' ? ' is-old-only' : row.status === 'newOnly' ? ' is-new-only' : ''}" data-replace-greeting-card="${esc(row.key)}">
        <header class="wbo-replace-content-head"><strong>${esc(title)}</strong><span class="wbo-replace-section-status" data-status="${row.status}">${status}</span></header>
        ${references}
        ${compare}
    </article>`;
}

function renderFieldRow(field, selected, readers, registerComparison, renderComparison) {
    const key = `setting:${field.field}`;
    let reader = readers.get(key);
    if (!reader) {
        reader = createCompactReader(field.oldValue, field.newValue);
        readers.set(key, reader);
    }
    registerComparison(key, field.oldValue, field.newValue);
    return `<article class="wbo-replace-setting-card">
        <header class="wbo-replace-detail-head">
            <strong>${esc(field.label)}</strong><span class="wbo-replace-section-status" data-status="modified">有修改</span>
            <span class="wbo-replace-change-summary">+${reader.added} / -${reader.deleted} 行</span>
            ${choiceButtons('settings', field.field, selected || 'new')}
            <button type="button" class="wbo-replace-expand-card" data-setting-expand="${esc(field.field)}" aria-expanded="false">展开差异 ⌄</button>
        </header>
        <div class="wbo-replace-setting-expanded" data-setting-body="${esc(field.field)}" hidden>${renderComparison(key)}</div>
    </article>`;
}

const SCRIPT_FIELD_LABELS = {
    scriptName: '脚本名', name: '脚本名', enabled: '启用', findRegex: '匹配正则', replaceString: '替换正文',
    placement: '作用范围', runOnEdit: '编辑时运行', content: '脚本正文', button: '按钮设置', data: '脚本数据',
};

function flattenScriptFields(value, prefix = '', depth = 0) {
    const result = new Map();
    if (value == null || typeof value !== 'object') {
        result.set(prefix, typeof value === 'string' ? normalizeLineEndings(value) : String(value ?? ''));
        return result;
    }
    if (depth >= 3) {
        result.set(prefix, JSON.stringify(value, null, 2).replace(/\r\n?/g, '\n'));
        return result;
    }
    const entries = Array.isArray(value) ? value.map((item, index) => [String(index + 1), item]) : Object.entries(value);
    if (!entries.length) result.set(prefix, '');
    for (const [name, item] of entries) {
        const path = prefix ? `${prefix}.${name}` : name;
        if (item != null && typeof item === 'object' && depth < 2) {
            for (const [nested, text] of flattenScriptFields(item, path, depth + 1)) result.set(nested, text);
        } else {
            const text = typeof item === 'string' ? normalizeLineEndings(item)
                : Array.isArray(item) ? item.map(part => typeof part === 'string' ? normalizeLineEndings(part) : String(part ?? '')).join(', ')
                    : String(item ?? '');
            result.set(path, text);
        }
        if (result.size >= 80) break;
    }
    return result;
}

function changedScriptFields(row) {
    const oldFields = flattenScriptFields(row.old || {});
    const newFields = flattenScriptFields(row.new || {});
    const keys = [...new Set([...oldFields.keys(), ...newFields.keys()])];
    return keys.filter(key => oldFields.get(key) !== newFields.get(key)).map(key => ({
        key,
        label: (SCRIPT_FIELD_LABELS[key] || key.split('.').map(part => SCRIPT_FIELD_LABELS[part] || part).join(' · ')),
        oldValue: oldFields.get(key) ?? '',
        newValue: newFields.get(key) ?? '',
    }));
}

const COMPACT_SCRIPT_KEYS = new Set(['enabled', 'disabled', 'markdownOnly', 'promptOnly', 'runOnEdit', 'placement']);

function compactScriptChange(field) {
    const rawKey = field.key.split('.').at(-1);
    if (!COMPACT_SCRIPT_KEYS.has(rawKey)) return '';
    const asBoolean = (value) => value === 'true' ? true : value === 'false' ? false : null;
    if (rawKey === 'disabled' || rawKey === 'enabled' || rawKey === 'markdownOnly' || rawKey === 'promptOnly' || rawKey === 'runOnEdit') {
        const oldBool = asBoolean(field.oldValue);
        const newBool = asBoolean(field.newValue);
        const activeLabel = rawKey === 'markdownOnly' ? '仅 Markdown' : rawKey === 'promptOnly' ? '仅 Prompt' : '启用';
        const inactiveLabel = rawKey === 'markdownOnly' || rawKey === 'promptOnly' ? '不限' : '停用';
        const label = rawKey === 'disabled' || rawKey === 'enabled' ? '启用状态'
            : rawKey === 'runOnEdit' ? '编辑时运行'
                : rawKey === 'markdownOnly' ? 'Markdown 范围' : 'Prompt 范围';
        const oldValue = oldBool == null ? '未设置' : ((rawKey === 'disabled' ? !oldBool : oldBool) ? activeLabel : inactiveLabel);
        const newValue = newBool == null ? '未设置' : ((rawKey === 'disabled' ? !newBool : newBool) ? activeLabel : inactiveLabel);
        return `${label}：${oldValue} → ${newValue}`;
    }
    return `作用范围：${field.oldValue || '未设置'} → ${field.newValue || '未设置'}`;
}

function renderScriptRow(row, section, selected, index, readers, registerComparison, renderComparison) {
    const oldOnly = row.status === 'oldOnly';
    const choice = selected || (row.new ? 'new' : 'skip');
    const selection = oldOnly
        ? choiceButtons(section, row.key, choice, { oldOnly: true })
        : row.status === 'modified' ? choiceButtons(section, row.key, choice)
            : '<span class="wbo-replace-section-note">将随新卡保留</span>';
    const changedFields = changedScriptFields(row);
    const compactFields = changedFields.map((field) => ({ field, line: compactScriptChange(field) })).filter((item) => item.line);
    const longFields = changedFields.filter((field) => !compactScriptChange(field));
    let added = 0, deleted = 0;
    const fields = longFields.map((field) => {
        const key = `${section}:${row.key}:${field.key}`;
        let reader = readers.get(key);
        if (!reader) {
            reader = row.old && row.new ? createCompactReader(field.oldValue, field.newValue)
                : createCompactReader(null, null, field.oldValue || field.newValue);
            readers.set(key, reader);
        }
        added += reader.added || 0;
        deleted += reader.deleted || 0;
        registerComparison(key, field.oldValue, field.newValue);
        const body = row.status === 'modified' ? renderComparison(key) : plainReadingText(row.old ? field.oldValue : field.newValue);
        return `<div class="wbo-replace-detail-field"><strong>${esc(field.label)}</strong>${body}</div>`;
    }).join('');
    return `<article class="wbo-replace-script-card${oldOnly ? ' is-old-only' : row.status === 'newOnly' ? ' is-new-only' : ''}">
        <header class="wbo-replace-detail-head"><strong>${esc(scriptTitle(row, index))}</strong><span class="wbo-replace-section-status" data-status="${row.status}">${statusLabels[row.status] || '相同'}</span>${row.status === 'modified' && longFields.length ? `<span class="wbo-replace-change-summary">+${added} / -${deleted} 行</span>` : ''}${selection}${longFields.length ? `<button type="button" class="wbo-replace-expand-card" data-script-expand="${esc(section)}:${esc(row.key)}" aria-expanded="false">展开差异 ⌄</button>` : ''}</header>
        ${compactFields.length ? `<div class="wbo-replace-script-compact-fields">${compactFields.map(({ line }) => `<div>${esc(line)}</div>`).join('')}</div>` : ''}
        ${fields ? `<div class="wbo-replace-script-fields" data-script-body="${esc(section)}:${esc(row.key)}" hidden>${fields}</div>` : ''}
        ${compactFields.length === 0 && !fields ? '<span class="wbo-replace-section-note">脚本内容没有字段差异</span>' : ''}
    </article>`;
}

function nonSame(rows) {
    return rows.filter((row) => row.status !== 'same');
}

export function mountReplacementSections(root, { oldCard, newCard, parseTags, uidMap = new Map(), targetBook = { entries: {} } } = {}) {
    const choices = { greetings: {}, settings: {}, scripts: { regex: {}, tavern: {} } };
    const lifecycle = new AbortController();
    let model = { greetings: [], settings: [], scripts: { regex: [], tavern: [] }, uidMap, targetBook };
    const readers = new Map();
    let greetingFilter = 'all';
    let greetingQuery = '';
    let currentGreetingKey = '';
    let greetingDropdownOpen = false;
    let settingsFilter = 'all';
    let activeView = 'greetings';
    const comparisons = new Map();
    const comparisonOptions = new Map();

    function registerComparison(id, oldText, newText) {
        comparisons.set(id, { oldText: normalizeLineEndings(oldText || ''), newText: normalizeLineEndings(newText || '') });
    }

    function renderComparison(id) {
        return comparisonMarkup(id, comparisons.get(id) || { oldText: '', newText: '' }, comparisonOptions.get(id));
    }

    function greetingStatus(row) {
        return row.oldText != null && row.newText != null && normalizeLineEndings(row.oldText) === normalizeLineEndings(row.newText)
            ? '关联条目变化'
            : ({ modified: '有修改', oldOnly: '仅旧卡', newOnly: '新增' }[row.status] || '相同');
    }

    function filteredGreetings() {
        const query = normalizeLineEndings(greetingQuery).trim().toLocaleLowerCase();
        return model.greetings.filter((row) => {
            if (greetingFilter !== 'all' && row.status !== greetingFilter) return false;
            if (!query) return true;
            return `${greetingTitle(row)}\n${row.oldText || ''}\n${row.newText || ''}`.toLocaleLowerCase().includes(query);
        });
    }

    function renderGreetingDecision(row) {
        if (!row) return '';
        const selected = choices.greetings[row.key] || (row.status === 'oldOnly' ? 'skip' : 'new');
        const action = row.status === 'oldOnly' ? choiceButtons('greetings', row.key, selected, { oldOnly: true })
            : row.status === 'newOnly' ? '<span class="wbo-replace-section-note">将随新卡保留</span>'
                : choiceButtons('greetings', row.key, selected);
        return `<div class="wbo-greeting-decision-label">当前开场白的保留方式</div><div class="wbo-replace-content-actions">${action}</div>`;
    }

    function syncGreetingPane() {
        const section = root.querySelector?.('[data-replace-section-body="greetings"]');
        if (!section) {
            if (typeof root.querySelector !== 'function') {
                const entries = new Map(entryList(targetBook).map(({ key, entry }) => [entryUid(entry, key), entry]));
                root.innerHTML += model.greetings.map(row => renderGreetingCard(row, uidMap, entries, readers, renderComparison)
                    + renderGreetingDecision(row)).join('');
            }
            return;
        }
        const rows = filteredGreetings();
        if (!rows.some(row => row.key === currentGreetingKey)) currentGreetingKey = rows[0]?.key || '';
        for (const pill of section.querySelectorAll('[data-greeting-filter]')) {
            pill.setAttribute('aria-pressed', String(pill.dataset.greetingFilter === greetingFilter));
        }
        const select = section.querySelector('[data-greeting-select]');
        if (select) {
            select.innerHTML = rows.map(row => `<option value="${esc(row.key)}">${esc(greetingTitle(row))} · ${esc(greetingStatus(row))}</option>`).join('');
            select.value = currentGreetingKey;
            select.disabled = rows.length === 0;
        }
        const index = rows.findIndex(row => row.key === currentGreetingKey);
        const count = section.querySelector('[data-greeting-count]');
        if (count) count.textContent = rows.length ? `${index + 1} / ${rows.length}` : `0 / ${model.greetings.length}`;
        const visibleIndex = section.querySelector('[data-greeting-index]');
        if (visibleIndex) visibleIndex.textContent = rows.length ? `${index + 1}/${rows.length}` : `0/${model.greetings.length}`;
        const current = rows[index] || null;
        const title = section.querySelector('[data-greeting-current-title]');
        if (title) title.textContent = current ? greetingTitle(current) : '没有开场白';
        const status = section.querySelector('[data-greeting-current-status]');
        if (status) status.textContent = current ? greetingStatus(current) : '无匹配项';
        const selector = section.querySelector('[data-greeting-selector]');
        if (selector) selector.setAttribute('aria-expanded', String(greetingDropdownOpen));
        const dropdown = section.querySelector('[data-greeting-dropdown]');
        if (dropdown) dropdown.hidden = !greetingDropdownOpen;
        const search = section.querySelector('[data-greeting-search]');
        if (search && search.value !== greetingQuery) search.value = greetingQuery;
        const options = section.querySelector('[data-greeting-options]');
        if (options) options.innerHTML = rows.map((row, optionIndex) => `<button type="button" role="option" class="wbo-greeting-option${row.key === currentGreetingKey ? ' is-current' : ''}" data-greeting-option="${esc(row.key)}" aria-selected="${row.key === currentGreetingKey}"><span>${esc(greetingTitle(row))}</span><small>${esc(greetingStatus(row))} · ${optionIndex + 1}/${rows.length}</small></button>`).join('') || '<span class="wbo-replace-section-empty">没有符合条件的开场白。</span>';
        const previous = section.querySelector('[data-greeting-step="prev"]');
        const next = section.querySelector('[data-greeting-step="next"]');
        if (previous) previous.disabled = index <= 0;
        if (next) next.disabled = index < 0 || index >= rows.length - 1;
        const content = section.querySelector('[data-greeting-focus]');
        if (content) content.innerHTML = current
            ? renderGreetingCard(current, uidMap, new Map(entryList(targetBook).map(({ key, entry }) => [entryUid(entry, key), entry])), readers, renderComparison)
            : '<p class="wbo-replace-section-empty">没有符合条件的开场白。</p>';
        const decision = section.querySelector('[data-greeting-decision]');
        if (decision) decision.innerHTML = renderGreetingDecision(current);
    }

    function applySettingsFilter() {
        const section = root.querySelector?.('[data-replace-section-body="settings"]');
        if (!section) return;
        for (const button of section.querySelectorAll('[data-settings-filter]')) {
            button.setAttribute('aria-pressed', String(button.dataset.settingsFilter === settingsFilter));
        }
        for (const group of section.querySelectorAll('[data-settings-group]')) {
            group.hidden = settingsFilter !== 'all' && group.dataset.settingsGroup !== settingsFilter;
        }
    }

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
        readers.clear();
        comparisons.clear();
        for (const row of model.greetings) {
            if (row.oldText != null && row.newText != null && normalizeLineEndings(row.oldText) !== normalizeLineEndings(row.newText)) {
                registerComparison(`greeting:${row.key}`, row.oldText, row.newText);
            }
        }
        if (greetingFilter !== 'all' && !model.greetings.some(row => row.status === greetingFilter)) greetingFilter = 'all';
        const settingsContent = model.settings.map((field) => renderFieldRow(field, choices.settings[field.field], readers, registerComparison, renderComparison)).join('')
            || '<p class="wbo-replace-section-empty">角色设定没有差异。</p>';
        const regexContent = nonSame(model.scripts.regex).map((row, index) => renderScriptRow(row, 'regex', choices.scripts.regex[row.key], index, readers, registerComparison, renderComparison)).join('')
            || '<p class="wbo-replace-section-empty">正则脚本没有差异。</p>';
        const tavernContent = nonSame(model.scripts.tavern).map((row, index) => renderScriptRow(row, 'tavern', choices.scripts.tavern[row.key], index, readers, registerComparison, renderComparison)).join('')
            || '<p class="wbo-replace-section-empty">脚本扩展没有差异。</p>';
        const regexCount = nonSame(model.scripts.regex).length;
        const tavernCount = nonSame(model.scripts.tavern).length;
        const settingsFilters = [
            ['all', '全部', model.settings.length + regexCount + tavernCount],
            ['settings', '角色设定', model.settings.length],
            ['regex', '正则脚本', regexCount],
            ['tavern', '内置脚本', tavernCount],
        ].map(([key, label, count]) => `<button type="button" class="wbo-settings-filter" data-settings-filter="${key}" aria-pressed="${settingsFilter === key}" ${count ? '' : 'disabled'}>${label} (${count})</button>`).join('');
        root.innerHTML = `<section class="wbo-replace-section-stack wbo-greeting-view" data-replace-section-body="greetings" aria-label="开场白对比">
                <div class="wbo-greeting-toolbar">
                    ${greetingFiltersHtml(model.greetings, greetingFilter)}
                    <div class="wbo-greeting-navigation">
                        <button type="button" class="wbo-greeting-step" data-greeting-step="prev" aria-label="上一条" disabled>‹</button>
                        <button type="button" class="wbo-greeting-selector" data-greeting-selector aria-haspopup="listbox" aria-expanded="false"><span class="wbo-greeting-selector-copy"><strong data-greeting-current-title>开场白</strong><small data-greeting-current-status></small></span><span class="wbo-greeting-index" data-greeting-index>0/0</span><span aria-hidden="true">⌄</span></button>
                        <button type="button" class="wbo-greeting-step" data-greeting-step="next" aria-label="下一条" disabled>›</button>
                    </div>
                    <div class="wbo-greeting-jump" data-greeting-dropdown hidden><input type="search" data-greeting-search aria-label="检索开场白" placeholder="检索标题或正文" value="${esc(greetingQuery)}"><div class="wbo-greeting-options" data-greeting-options role="listbox"></div></div>
                    <select data-greeting-select aria-label="选择开场白" hidden></select><span data-greeting-count hidden></span>
                </div>
                <div class="wbo-greeting-focus-scroll" data-greeting-focus></div>
                <footer class="wbo-greeting-decision" data-greeting-decision></footer>
            </section>
            <section class="wbo-replace-section-stack" data-replace-section-body="settings" aria-label="设定与扩展对比">
                <div class="wbo-settings-filters" role="group" aria-label="筛选设定与脚本">${settingsFilters}</div>
                <details class="wbo-replace-section-group" data-settings-group="settings" ${model.settings.length ? 'open' : ''} ${model.settings.length ? '' : 'hidden'}><summary class="${model.settings.length ? '' : 'is-empty'}">角色设定差异 <span>${model.settings.length} 项</span></summary><div class="wbo-replace-section-items">${settingsContent}</div></details>
                <details class="wbo-replace-section-group" data-settings-group="regex" ${regexCount ? 'open' : ''} ${regexCount ? '' : 'hidden'}><summary class="${regexCount ? '' : 'is-empty'}">正则脚本 <span>${regexCount} 项</span></summary><div class="wbo-replace-section-items">${regexContent}</div></details>
                <details class="wbo-replace-section-group" data-settings-group="tavern" ${tavernCount ? 'open' : ''} ${tavernCount ? '' : 'hidden'}><summary class="${tavernCount ? '' : 'is-empty'}">内置脚本 <span>${tavernCount} 项</span></summary><div class="wbo-replace-section-items">${tavernContent}</div></details>
            </section>`;
        setView(activeView);
        applySettingsFilter();
        syncGreetingPane();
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
            greetingDropdownOpen = false;
            syncGreetingPane();
            return;
        }
        const settingsCategory = event.target.closest('[data-settings-filter]');
        if (settingsCategory && root.contains(settingsCategory) && !settingsCategory.disabled) {
            settingsFilter = settingsCategory.dataset.settingsFilter;
            applySettingsFilter();
            return;
        }
        const selector = event.target.closest('[data-greeting-selector]');
        if (selector && root.contains(selector)) {
            greetingDropdownOpen = !greetingDropdownOpen;
            syncGreetingPane();
            if (greetingDropdownOpen) root.querySelector('[data-greeting-search]')?.focus?.({ preventScroll: true });
            return;
        }
        const option = event.target.closest('[data-greeting-option]');
        if (option && root.contains(option)) {
            currentGreetingKey = option.dataset.greetingOption;
            greetingDropdownOpen = false;
            syncGreetingPane();
            return;
        }
        const step = event.target.closest('[data-greeting-step]');
        if (step && root.contains(step) && !step.disabled) {
            greetingDropdownOpen = false;
            const rows = filteredGreetings();
            const index = rows.findIndex(row => row.key === currentGreetingKey);
            currentGreetingKey = rows[index + Number(step.dataset.greetingStep === 'next' ? 1 : -1)]?.key || currentGreetingKey;
            syncGreetingPane();
            return;
        }
        const settingExpand = event.target.closest('[data-setting-expand]');
        if (settingExpand && root.contains(settingExpand)) {
            const body = [...root.querySelectorAll('[data-setting-body]')].find(item => item.dataset.settingBody === settingExpand.dataset.settingExpand);
            if (body) {
                body.hidden = !body.hidden;
                settingExpand.setAttribute('aria-expanded', String(!body.hidden));
                settingExpand.textContent = body.hidden ? '展开差异 ⌄' : '收起差异 ⌃';
            }
            return;
        }
        const scriptExpand = event.target.closest('[data-script-expand]');
        if (scriptExpand && root.contains(scriptExpand)) {
            const body = [...root.querySelectorAll('[data-script-body]')].find(item => item.dataset.scriptBody === scriptExpand.dataset.scriptExpand);
            if (body) {
                body.hidden = !body.hidden;
                scriptExpand.setAttribute('aria-expanded', String(!body.hidden));
                scriptExpand.textContent = body.hidden ? '展开差异 ⌄' : '收起差异 ⌃';
            }
            return;
        }
        const modeButton = event.target.closest('[data-compare-mode]');
        if (modeButton && root.contains(modeButton)) {
            const id = modeButton.dataset.compareMode;
            const current = comparisonOptions.get(id) || { mode: 'compare', highlight: true };
            comparisonOptions.set(id, { ...current, mode: modeButton.dataset.mode === 'new' ? 'new' : 'compare' });
            const box = modeButton.closest('[data-compare-box]');
            if (box) {
                box.outerHTML = renderComparison(id);
                root.querySelectorAll('[data-compare-mode]').forEach(button => {
                    if (button.dataset.compareMode === id && button.dataset.mode === (comparisonOptions.get(id)?.mode || 'compare')) button.focus?.({ preventScroll: true });
                });
            }
            return;
        }
        const control = event.target.closest('[data-reader-action]');
        if (control && root.contains(control)) {
            const container = control.closest('[data-compact-reader]');
            const reader = readers.get(container?.dataset.compactReader);
            if (!reader) return;
            const action = control.dataset.readerAction;
            if (action === 'full') {
                reader.full = !reader.full;
                reader.openGaps?.clear();
            } else if (action === 'gap') {
                reader.openGaps.add(Number(control.dataset.gap));
            }
            container.innerHTML = compactReaderHtml(reader, container.dataset.compactReader);
            container.querySelector('[data-reader-action="full"]')?.focus?.({ preventScroll: true });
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
    }, { signal: lifecycle.signal });

    root.addEventListener('input', (event) => {
        if (!event.target.matches?.('[data-greeting-search]')) return;
        greetingQuery = event.target.value;
        syncGreetingPane();
    }, { signal: lifecycle.signal });
    root.addEventListener('change', (event) => {
        if (event.target.matches?.('[data-greeting-select]')) {
            currentGreetingKey = event.target.value;
            greetingDropdownOpen = false;
            syncGreetingPane();
            return;
        }
        if (event.target.matches?.('[data-compare-highlight]')) {
            const id = event.target.dataset.compareHighlight;
            const current = comparisonOptions.get(id) || { mode: 'compare', highlight: true };
            comparisonOptions.set(id, { ...current, highlight: event.target.checked });
            const box = event.target.closest('[data-compare-box]');
            if (box) {
                box.outerHTML = renderComparison(id);
                root.querySelectorAll('[data-compare-highlight]').forEach(input => {
                    if (input.dataset.compareHighlight === id) input.focus?.({ preventScroll: true });
                });
            }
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
        },
        getCounts: () => ({
            greetings: model.greetings.length,
            settings: model.settings.length + nonSame(model.scripts.regex).length + nonSame(model.scripts.tavern).length,
        }),
    };
}
