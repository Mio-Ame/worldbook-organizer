import {
    alignReplacementGreetings, compareReplacementSettings, getReplacementScriptSections,
    parseReplacementGreetingReferences, normalizeLineEndings,
} from './character-replace-card.js';
import { computeDetailedLineDiff } from './core/stitch-diff.js';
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

function renderGreetingCard(row, uidMap, targetEntries, readers) {
    const title = greetingTitle(row);
    const references = [
        row.oldText != null ? greetingReferenceHtml(row.oldText, 'old', uidMap, targetEntries) : '',
        row.newText != null ? greetingReferenceHtml(row.newText, 'new', uidMap, targetEntries) : '',
    ].join('');
    const referencesOnly = row.oldText != null && row.newText != null
        && normalizeLineEndings(row.oldText) === normalizeLineEndings(row.newText);
    const key = `greeting:${row.key}`;
    let compare = '';
    if (!referencesOnly) {
        let reader = readers.get(key);
        if (!reader) {
            reader = row.oldText == null || row.newText == null
                ? createCompactReader(null, null, row.oldText ?? row.newText)
                : createCompactReader(row.oldText, row.newText);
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

function renderFieldRow(field, selected, readers) {
    const key = `setting:${field.field}`;
    let reader = readers.get(key);
    if (!reader) {
        reader = createCompactReader(field.oldValue, field.newValue);
        readers.set(key, reader);
    }
    return `<article class="wbo-replace-setting-card">
        <header class="wbo-replace-detail-head"><strong>${esc(field.label)}</strong><span class="wbo-replace-section-status" data-status="modified">有修改</span>${choiceButtons('settings', field.field, selected || 'new')}</header>
        ${compactReaderHtml(reader, key)}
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

function renderScriptRow(row, section, selected, index, readers) {
    const oldOnly = row.status === 'oldOnly';
    const choice = selected || (row.new ? 'new' : 'skip');
    const selection = oldOnly
        ? choiceButtons(section, row.key, choice, { oldOnly: true })
        : row.status === 'modified' ? choiceButtons(section, row.key, choice)
            : '<span class="wbo-replace-section-note">将随新卡保留</span>';
    const fields = changedScriptFields(row).map((field) => {
        const key = `${section}:${row.key}:${field.key}`;
        let reader = readers.get(key);
        if (!reader) {
            reader = row.old && row.new ? createCompactReader(field.oldValue, field.newValue)
                : createCompactReader(null, null, field.oldValue || field.newValue);
            readers.set(key, reader);
        }
        return `<div class="wbo-replace-detail-field"><strong>${esc(field.label)}</strong>${compactReaderHtml(reader, key)}</div>`;
    }).join('');
    return `<article class="wbo-replace-script-card${oldOnly ? ' is-old-only' : row.status === 'newOnly' ? ' is-new-only' : ''}">
        <header class="wbo-replace-detail-head"><strong>${esc(scriptTitle(row, index))}</strong><span class="wbo-replace-section-status" data-status="${row.status}">${statusLabels[row.status] || '相同'}</span>${selection}</header>
        <div class="wbo-replace-script-fields">${fields || '<span class="wbo-replace-section-note">脚本内容没有字段差异</span>'}</div>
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
    let activeView = 'greetings';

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
                root.innerHTML += model.greetings.map(row => renderGreetingCard(row, uidMap, entries, readers)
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
            select.innerHTML = rows.map(row => `<option value="${esc(row.key)}">${esc(greetingTitle(row))} · ${esc(row.status === 'modified' ? '有修改' : row.status === 'oldOnly' ? '仅旧卡' : '新增')}</option>`).join('');
            select.value = currentGreetingKey;
            select.disabled = rows.length === 0;
        }
        const index = rows.findIndex(row => row.key === currentGreetingKey);
        const count = section.querySelector('[data-greeting-count]');
        if (count) count.textContent = rows.length ? `${index + 1} / ${rows.length}` : `0 / ${model.greetings.length}`;
        const previous = section.querySelector('[data-greeting-step="prev"]');
        const next = section.querySelector('[data-greeting-step="next"]');
        if (previous) previous.disabled = index <= 0;
        if (next) next.disabled = index < 0 || index >= rows.length - 1;
        const current = rows[index] || null;
        const content = section.querySelector('[data-greeting-focus]');
        if (content) content.innerHTML = current
            ? renderGreetingCard(current, uidMap, new Map(entryList(targetBook).map(({ key, entry }) => [entryUid(entry, key), entry])), readers)
            : '<p class="wbo-replace-section-empty">没有符合条件的开场白。</p>';
        const decision = section.querySelector('[data-greeting-decision]');
        if (decision) decision.innerHTML = renderGreetingDecision(current);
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
        if (greetingFilter !== 'all' && !model.greetings.some(row => row.status === greetingFilter)) greetingFilter = 'all';
        const settingsContent = model.settings.map((field) => renderFieldRow(field, choices.settings[field.field], readers)).join('')
            || '<p class="wbo-replace-section-empty">角色设定没有差异。</p>';
        const regexContent = nonSame(model.scripts.regex).map((row, index) => renderScriptRow(row, 'regex', choices.scripts.regex[row.key], index, readers)).join('')
            || '<p class="wbo-replace-section-empty">正则脚本没有差异。</p>';
        const tavernContent = nonSame(model.scripts.tavern).map((row, index) => renderScriptRow(row, 'tavern', choices.scripts.tavern[row.key], index, readers)).join('')
            || '<p class="wbo-replace-section-empty">脚本扩展没有差异。</p>';
        const regexCount = nonSame(model.scripts.regex).length;
        const tavernCount = nonSame(model.scripts.tavern).length;
        root.innerHTML = `<section class="wbo-replace-section-stack wbo-greeting-view" data-replace-section-body="greetings" aria-label="开场白对比">
                <div class="wbo-greeting-toolbar">
                    ${greetingFiltersHtml(model.greetings, greetingFilter)}
                    <div class="wbo-greeting-navigation">
                        <button type="button" class="wbo-greeting-step" data-greeting-step="prev" disabled>‹ 上一条</button>
                        <select data-greeting-select aria-label="选择开场白"></select>
                        <input type="search" data-greeting-search aria-label="检索开场白" placeholder="检索标题或正文" value="${esc(greetingQuery)}">
                        <button type="button" class="wbo-greeting-step" data-greeting-step="next" disabled>下一条 ›</button>
                        <span data-greeting-count></span>
                    </div>
                </div>
                <div class="wbo-greeting-focus-scroll" data-greeting-focus></div>
                <footer class="wbo-greeting-decision" data-greeting-decision></footer>
            </section>
            <section class="wbo-replace-section-stack" data-replace-section-body="settings" aria-label="设定与扩展对比">
                <details class="wbo-replace-section-group" ${model.settings.length ? 'open' : ''}><summary class="${model.settings.length ? '' : 'is-empty'}">角色设定差异 <span>${model.settings.length} 项</span></summary><div class="wbo-replace-section-items">${settingsContent}</div></details>
                <details class="wbo-replace-section-group" ${regexCount ? 'open' : ''}><summary class="${regexCount ? '' : 'is-empty'}">正则脚本 <span>${regexCount} 项</span></summary><div class="wbo-replace-section-items">${regexContent}</div></details>
                <details class="wbo-replace-section-group" ${tavernCount ? 'open' : ''}><summary class="${tavernCount ? '' : 'is-empty'}">内置脚本 <span>${tavernCount} 项</span></summary><div class="wbo-replace-section-items">${tavernContent}</div></details>
            </section>`;
        setView(activeView);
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
            syncGreetingPane();
            return;
        }
        const step = event.target.closest('[data-greeting-step]');
        if (step && root.contains(step) && !step.disabled) {
            const rows = filteredGreetings();
            const index = rows.findIndex(row => row.key === currentGreetingKey);
            currentGreetingKey = rows[index + Number(step.dataset.greetingStep === 'next' ? 1 : -1)]?.key || currentGreetingKey;
            syncGreetingPane();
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
        if (!event.target.matches?.('[data-greeting-select]')) return;
        currentGreetingKey = event.target.value;
        syncGreetingPane();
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
