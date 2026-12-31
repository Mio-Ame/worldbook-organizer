import {
    alignReplacementGreetings, compareReplacementSettings, getReplacementScriptSections,
    parseReplacementGreetingReferences, normalizeLineEndings,
} from './character-replace-card.js';
import { computeDetailedLineDiff } from './core/stitch-diff.js';
import { createRenderedDiff, renderDiffBackdrop } from './stitch-diff-render.js';
import { esc } from './panel-window.js';

const statusLabels = { modified: '有修改', oldOnly: '仅旧卡', newOnly: '新增' };
function choiceButtons(section, key, selected, { status = 'modified', firstGreeting = false } = {}) {
    if (status === 'newOnly' && firstGreeting) {
        return `<div class="wbo-replace-choice-pair" role="group" aria-label="首条开场白始终保留"><button type="button" class="wbo-replace-choice is-selected" disabled aria-pressed="true">首条始终保留</button></div>`;
    }
    const options = status === 'oldOnly'
        ? [['skip', '不保留'], ['old', '迁入新版']]
        : status === 'newOnly'
            ? [['skip', '不引入'], ['new', '保留此条']]
            : [['old', '保留旧版'], ['new', '使用新版']];
    return `<div class="wbo-replace-choice-pair" role="group" aria-label="选择保留版本">
        ${options.map(([value, label]) => `<button type="button" class="wbo-replace-choice${selected === value ? ' is-selected' : ''}" data-section-choice="${esc(section)}" data-choice-key="${esc(key)}" data-choice-value="${value}" aria-pressed="${selected === value}">${label}</button>`).join('')}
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
    const toggle = `<button type="button" class="wbo-compact-toggle" data-reader-action="full" aria-expanded="${full}">${full ? (blocks ? '只看改动行' : '收起') : '展开完整正文'}</button>`;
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

function comparisonControls(id, mode, highlight, { includeDual = true } = {}) {
    const modes = [['diff', '仅看差异'], ['old', '旧版'], ['new', '新版']];
    if (includeDual) modes.push(['dual', '双栏']);
    return `<div class="wbo-replace-compare-tools" data-compare-tools="${esc(id)}">
        <div class="wbo-replace-view-switch" role="group" aria-label="开场白阅读视图">${modes.map(([value, label]) =>
            `<button type="button" data-compare-mode="${esc(id)}" data-mode="${value}" aria-pressed="${mode === value}">${label}</button>`
        ).join('')}</div>
        ${mode === 'diff' ? '' : `<label class="wbo-replace-highlight-toggle"><input type="checkbox" class="wbo-switch-input" data-compare-highlight="${esc(id)}"${highlight ? ' checked' : ''}>高亮差异</label>`}
    </div>`;
}

function comparisonMarkup(id, data, options = {}, readers = new Map(), includeControls = true) {
    let mode = ['diff', 'old', 'new', 'dual'].includes(options.mode) ? options.mode : 'diff';
    const desktop = typeof globalThis.matchMedia !== 'function' || globalThis.matchMedia('(min-width: 768px)').matches;
    if (mode === 'dual' && !desktop) mode = 'diff';
    const highlight = options.highlight !== false;
    const normalizedOld = normalizeLineEndings(data.oldText || '');
    const normalizedNew = normalizeLineEndings(data.newText || '');
    const diff = mode !== 'diff' && highlight
        ? createRenderedDiff(normalizedOld, normalizedNew)
        : null;
    let reader = readers.get(id);
    if (!reader) {
        reader = createCompactReader(normalizedOld, normalizedNew);
        readers.set(id, reader);
    }
    const pane = (side, text, label) => `<section class="wbo-replace-reading-pane is-${side}"><div class="wbo-replace-reading-label">${label}</div>${diffReadingText(side === 'old' ? 'left' : 'right', text, diff, highlight)}</section>`;
    let content = '';
    if (mode === 'diff') {
        content = `<div class="wbo-replace-diff-focus">${compactReaderHtml(reader, id)}</div>`;
    } else if (mode === 'dual') {
        content = `<div class="wbo-replace-reading-panes is-dual">${pane('old', normalizedOld, '旧版')}${pane('new', normalizedNew, '新版')}</div>`;
    } else if (mode === 'old') {
        content = `<div class="wbo-replace-reading-panes is-single">${pane('old', normalizedOld, '旧版')}</div>`;
    } else {
        content = `<div class="wbo-replace-reading-panes is-single">${pane('new', normalizedNew, '新版')}</div>`;
    }
    return `<div class="wbo-replace-comparison-box" data-compare-box="${esc(id)}">${includeControls ? comparisonControls(id, mode, highlight) : ''}${content}</div>`;
}

function expandCardButton(expandAttr, key, expanded = false) {
    return `<button type="button" class="wbo-replace-expand-card" ${expandAttr}="${esc(key)}" aria-expanded="${expanded}">${expanded ? '收起' : '展开'}<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>`;
}

function isLongSettingField(field, reader) {
    const oldText = normalizeLineEndings(field.oldValue || '');
    const newText = normalizeLineEndings(field.newValue || '');
    const maxChars = Math.max(oldText.length, newText.length);
    const maxLines = Math.max(oldText.split('\n').length, newText.split('\n').length);
    const diffBlocks = Array.isArray(reader?.blocks) ? reader.blocks.length : 0;
    return maxChars >= 240 || maxLines >= 6 || diffBlocks >= 6;
}

function replaceElementWithHtml(element, html) {
    const documentRef = element?.ownerDocument || globalThis.document;
    if (!documentRef || typeof element.replaceWith !== 'function') return false;
    const wrapper = documentRef.createElement('div');
    wrapper.innerHTML = html;
    const replacement = wrapper.children?.[0];
    if (!replacement) return false;
    element.replaceWith(replacement);
    return true;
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
        compare = plainReadingText(row.oldText ?? row.newText);
    }
    return `<article class="wbo-replace-content-card${row.status === 'oldOnly' ? ' is-old-only' : row.status === 'newOnly' ? ' is-new-only' : ''}" data-replace-greeting-card="${esc(row.key)}">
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
    const bottomCollapse = isLongSettingField(field, reader)
        ? `<div class="wbo-replace-setting-collapse-bar"><button type="button" class="wbo-replace-expand-card is-bottom-collapse" data-setting-collapse="${esc(field.field)}" aria-expanded="true">收起<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div>`
        : '';
    return `<article class="wbo-replace-setting-card">
        <header class="wbo-replace-detail-head">
            <strong>${esc(field.label)}</strong><span class="wbo-replace-section-status" data-status="modified">有修改</span>
            <span class="wbo-replace-change-summary">+${reader.added} / -${reader.deleted} 行</span>
            ${choiceButtons('settings', field.field, selected || 'new')}
            ${expandCardButton('data-setting-expand', field.field)}
        </header>
        <div class="wbo-replace-setting-expanded" data-setting-body="${esc(field.field)}" hidden>${renderComparison(key)}${bottomCollapse}</div>
    </article>`;
}

const SCRIPT_FULL_PATH_LABELS = {
    scriptName: '脚本名',
    name: '脚本名',
    title: '标题',
    info: '脚本说明',
    enabled: '脚本启用',
    disabled: '脚本启用',
    findRegex: '匹配正则',
    replaceString: '替换正文',
    placement: '作用范围',
    trimStrings: '裁剪文本',
    substituteRegex: '正则宏替换',
    runOnEdit: '编辑时运行',
    markdownOnly: 'Markdown 范围',
    promptOnly: 'Prompt 范围',
    minDepth: '最小深度',
    maxDepth: '最大深度',
    content: '脚本正文',
    button: '按钮设置',
    'button.enabled': '按钮启用',
    'button.buttons': '自定义按钮',
    data: '脚本数据',
    scope: '作用域',
};

const SCRIPT_PART_LABELS = {
    ...SCRIPT_FULL_PATH_LABELS,
    enabled: '启用',
    visible: '可见',
    label: '标签',
    buttons: '按钮列表',
};

const PLACEMENT_LABELS = {
    0: 'MD 显示（旧）',
    1: '用户输入',
    2: 'AI 输出',
    3: '斜杠命令',
    5: '世界书',
    6: '思考过程',
    user_input: '用户输入',
    ai_output: 'AI 输出',
    slash_command: '斜杠命令',
    world_info: '世界书',
    reasoning: '思考过程',
};

const SUBSTITUTE_REGEX_LABELS = {
    0: '不替换',
    1: '原始替换',
    2: '转义替换',
};

const CORE_SCRIPT_KEYS = ['enabled', 'disabled', 'findRegex', 'placement', 'button.enabled'];
const LONG_SCRIPT_RAW_KEYS = new Set(['replaceString', 'content', 'html', 'scriptBody']);
const BOOLEAN_SCRIPT_RAW_KEYS = new Set(['enabled', 'disabled', 'markdownOnly', 'promptOnly', 'runOnEdit']);

function scriptFieldLabel(path) {
    if (!path) return '';
    if (Object.hasOwn(SCRIPT_FULL_PATH_LABELS, path)) return SCRIPT_FULL_PATH_LABELS[path];
    return path.split('.').map(part => SCRIPT_PART_LABELS[part] || part).join(' · ');
}

function isEmptyScriptValue(value) {
    if (value == null || value === '') return true;
    if (Array.isArray(value)) return value.length === 0 || value.every(item => isEmptyScriptValue(item));
    if (typeof value === 'object') {
        const entries = Object.entries(value);
        return entries.length === 0 || entries.every(([, item]) => isEmptyScriptValue(item));
    }
    return false;
}

function isIgnoredScriptPath(path, rawValue) {
    if (!path) return true;
    if (path === 'type' || path === 'export_with' || path.startsWith('export_with.')) return true;
    if (path === 'info' && (rawValue == null || String(rawValue).trim() === '')) return true;
    return false;
}

function formatPlacementValue(raw) {
    const items = Array.isArray(raw) ? raw : [raw];
    const labels = [];
    for (const item of items) {
        if (item == null || item === '') continue;
        const key = String(item).trim();
        const label = Object.hasOwn(PLACEMENT_LABELS, key) ? PLACEMENT_LABELS[key] : key;
        if (label && !labels.includes(label)) labels.push(label);
    }
    return labels.join('、');
}

function formatTrimStringsValue(raw) {
    if (!Array.isArray(raw)) return typeof raw === 'string' ? normalizeLineEndings(raw) : String(raw ?? '');
    const items = raw
        .filter(item => item != null && String(item) !== '')
        .map(item => normalizeLineEndings(String(item)));
    if (!items.length) return '';
    const multiOrLong = items.some(item => /[\r\n]/.test(item) || item.length > 24);
    return multiOrLong ? items.join('\n') : items.join('、');
}

export function flattenScriptFields(value, prefix = '', depth = 0) {
    const result = new Map();
    if (value == null || typeof value !== 'object') {
        if (!prefix || isIgnoredScriptPath(prefix, value) || isEmptyScriptValue(value)) return result;
        result.set(prefix, typeof value === 'string' ? normalizeLineEndings(value) : String(value));
        return result;
    }
    if (depth >= 3) {
        if (!prefix || isIgnoredScriptPath(prefix, value) || isEmptyScriptValue(value)) return result;
        result.set(prefix, JSON.stringify(value, null, 2).replace(/\r\n?/g, '\n'));
        return result;
    }
    const entries = Array.isArray(value)
        ? value.map((item, index) => [String(index + 1), item])
        : Object.entries(value);
    if (!entries.length) return result;
    for (const [name, item] of entries) {
        const path = prefix ? `${prefix}.${name}` : name;
        if (isIgnoredScriptPath(path, item) || isEmptyScriptValue(item)) continue;
        if (path === 'placement') {
            const text = formatPlacementValue(item);
            if (text) result.set(path, text);
            continue;
        }
        if (path === 'trimStrings' && Array.isArray(item)) {
            const text = formatTrimStringsValue(item);
            if (text) result.set(path, text);
            continue;
        }
        if (item != null && typeof item === 'object' && depth < 2) {
            for (const [nested, text] of flattenScriptFields(item, path, depth + 1)) {
                if (nested && !isEmptyScriptValue(text)) result.set(nested, text);
            }
        } else {
            const text = typeof item === 'string'
                ? normalizeLineEndings(item)
                : Array.isArray(item)
                    ? item.filter(part => !isEmptyScriptValue(part))
                        .map(part => (typeof part === 'object' ? JSON.stringify(part) : normalizeLineEndings(String(part))))
                        .join('、')
                    : String(item);
            if (text !== '') result.set(path, text);
        }
        if (result.size >= 80) break;
    }
    return result;
}

export function changedScriptFields(row) {
    const oldFields = flattenScriptFields(row.old || {});
    const newFields = flattenScriptFields(row.new || {});
    const isSingleSide = row.status === 'newOnly' || row.status === 'oldOnly';
    const titleText = String(row.name || row.new?.name || row.new?.scriptName || row.old?.name || row.old?.scriptName || '').trim();
    const keys = [...new Set([...oldFields.keys(), ...newFields.keys()])];
    const changed = keys
        .filter((key) => {
            if (!key) return false;
            const oldVal = oldFields.get(key) ?? '';
            const newVal = newFields.get(key) ?? '';
            if (oldVal === newVal) return false;
            if (isSingleSide && key.split('.').at(-1) === 'id') return false;
            if (isSingleSide && (key === 'scriptName' || key === 'name')) {
                const valueText = String(row.status === 'oldOnly' ? oldVal : newVal).trim();
                if (titleText && valueText === titleText) return false;
            }
            return true;
        })
        .map(key => ({
            key,
            label: scriptFieldLabel(key),
            oldValue: oldFields.get(key) ?? '',
            newValue: newFields.get(key) ?? '',
        }));
    if (isSingleSide) return changed;
    const idFields = changed.filter(field => field.key.split('.').at(-1) === 'id');
    const contentFields = changed.filter(field => !idFields.includes(field));
    if (contentFields.length) return contentFields;
    if (idFields.length && idFields.every(field => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(field.oldValue) || /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(field.newValue))) {
        return [{ key: '__internal_id_only__', label: '内部编号', oldValue: '', newValue: '', internalIdOnly: true }];
    }
    return changed;
}

function formatScriptSingleValue(field, rawValue) {
    const rawKey = field.key.split('.').at(-1);
    if (rawValue === '' || rawValue == null) return '';
    if (BOOLEAN_SCRIPT_RAW_KEYS.has(rawKey)) {
        const asBoolean = rawValue === 'true' ? true : rawValue === 'false' ? false : null;
        if (asBoolean == null) return String(rawValue);
        const activeLabel = rawKey === 'markdownOnly' ? '仅 Markdown' : rawKey === 'promptOnly' ? '仅 Prompt' : '启用';
        const inactiveLabel = rawKey === 'markdownOnly' || rawKey === 'promptOnly' ? '不限' : '停用';
        return (rawKey === 'disabled' ? !asBoolean : asBoolean) ? activeLabel : inactiveLabel;
    }
    if (rawKey === 'substituteRegex' && Object.hasOwn(SUBSTITUTE_REGEX_LABELS, String(rawValue))) {
        return SUBSTITUTE_REGEX_LABELS[String(rawValue)];
    }
    return String(rawValue);
}

function compactScriptChange(field, status = 'modified') {
    const rawKey = field.key.split('.').at(-1);
    if (LONG_SCRIPT_RAW_KEYS.has(rawKey)) return null;
    if (field.oldValue.length > 90 || field.newValue.length > 90 || /[\r\n]/.test(field.oldValue + field.newValue)) {
        return null;
    }
    if (status === 'newOnly' || status === 'oldOnly') {
        const single = formatScriptSingleValue(field, status === 'oldOnly' ? field.oldValue : field.newValue);
        if (!single) return null;
        return { label: field.label, displayValue: single, line: `${field.label}：${single}` };
    }
    const oldDisplay = formatScriptSingleValue(field, field.oldValue) || '未设置';
    const newDisplay = formatScriptSingleValue(field, field.newValue) || '未设置';
    return { label: field.label, displayValue: `${oldDisplay} → ${newDisplay}`, line: `${field.label}：${oldDisplay} → ${newDisplay}` };
}

function scriptFieldPriority(key) {
    const idx = CORE_SCRIPT_KEYS.indexOf(key);
    return idx >= 0 ? idx : 99;
}

function renderScriptRow(row, section, selected, index, readers, registerComparison, renderComparison, registerGroup, groupControls) {
    const oldOnly = row.status === 'oldOnly';
    const newOnly = row.status === 'newOnly';
    const choice = selected || (row.new ? 'new' : 'skip');
    const selection = choiceButtons(section, row.key, choice, { status: row.status });
    const changedFields = changedScriptFields(row);
    const internalIdOnly = changedFields.length === 1 && changedFields[0].internalIdOnly;
    const realFields = changedFields.filter(field => !field.internalIdOnly);
    const compactAll = [];
    const longFields = [];
    for (const field of realFields) {
        const compact = compactScriptChange(field, row.status);
        if (compact) compactAll.push({ field, ...compact });
        else longFields.push(field);
    }

    const coreCompact = compactAll
        .filter(item => CORE_SCRIPT_KEYS.includes(item.field.key))
        .sort((a, b) => scriptFieldPriority(a.field.key) - scriptFieldPriority(b.field.key));
    const secondaryCompact = compactAll.filter(item => !CORE_SCRIPT_KEYS.includes(item.field.key));

    const groupId = `script-group:${section}:${row.key}`;
    const comparisonIds = [];
    let added = 0, deleted = 0;
    const longMeta = longFields.map((field) => {
        const key = `${section}:${row.key}:${field.key}`;
        let reader = readers.get(key);
        if (!reader) {
            reader = row.old && row.new ? createCompactReader(field.oldValue, field.newValue)
                : createCompactReader(null, null, oldOnly ? field.oldValue : field.newValue);
            readers.set(key, reader);
        }
        added += reader.added || 0;
        deleted += reader.deleted || 0;
        registerComparison(key, field.oldValue, field.newValue);
        comparisonIds.push(key);
        const body = row.status === 'modified' ? renderComparison(key, false) : plainReadingText(oldOnly ? field.oldValue : field.newValue);
        const singleText = oldOnly ? field.oldValue : field.newValue;
        const lineCount = singleText ? normalizeLineEndings(singleText).split('\n').length : 0;
        const summaryLine = row.status === 'modified'
            ? `${field.label}：+${reader.added || 0} / -${reader.deleted || 0} 行`
            : `${field.label}：共 ${lineCount} 行`;
        return {
            summaryLine,
            html: `<div class="wbo-replace-detail-field"><strong>${esc(field.label)}</strong>${body}</div>`,
        };
    });
    const fieldsHtml = longMeta.map(item => item.html).join('');
    if (comparisonIds.length) registerGroup(groupId, comparisonIds);

    // Keep collapsed summary concise (2–4 key lines); overflow minor config goes inside expand area.
    const MAX_SUMMARY_LINES = 4;
    const summaryItems = [];
    const secondaryItems = [];
    for (const item of coreCompact) {
        if (summaryItems.length < MAX_SUMMARY_LINES) summaryItems.push(item.line);
        else secondaryItems.push(item);
    }
    for (const item of longMeta) {
        if (summaryItems.length < MAX_SUMMARY_LINES) summaryItems.push(item.summaryLine);
    }
    if (summaryItems.length === 0) {
        for (const item of secondaryCompact) {
            if (summaryItems.length < MAX_SUMMARY_LINES) summaryItems.push(item.line);
            else secondaryItems.push(item);
        }
    } else {
        secondaryItems.push(...secondaryCompact);
    }

    const hasExpandable = secondaryItems.length > 0 || longMeta.length > 0;
    const secondarySection = secondaryItems.length
        ? `<div class="wbo-replace-script-section"><div class="wbo-replace-script-section-title">${row.status === 'modified' ? '配置项差异' : '其他配置'}</div><div class="wbo-replace-script-secondary-list">${secondaryItems.map(item => `<div class="wbo-replace-script-kv"><strong>${esc(item.label)}</strong><span>${esc(item.displayValue)}</span></div>`).join('')}</div></div>`
        : '';
    const longSection = fieldsHtml
        ? `<div class="wbo-replace-script-section">${secondaryItems.length ? `<div class="wbo-replace-script-section-title">${row.status === 'modified' ? '正文与长字段差异' : '正文与长字段'}</div>` : ''}${row.status === 'modified' ? groupControls(groupId) : ''}${fieldsHtml}</div>`
        : '';
    const expandedBody = hasExpandable
        ? `<div class="wbo-replace-script-fields" data-script-body="${esc(section)}:${esc(row.key)}" hidden>${secondarySection}${longSection}</div>`
        : '';

    return `<article class="wbo-replace-script-card${oldOnly ? ' is-old-only' : newOnly ? ' is-new-only' : ''}">
        <header class="wbo-replace-detail-head"><strong>${esc(scriptTitle(row, index))}</strong><span class="wbo-replace-section-status" data-status="${row.status}">${statusLabels[row.status] || '相同'}</span>${row.status === 'modified' && longMeta.length ? `<span class="wbo-replace-change-summary">+${added} / -${deleted} 行</span>` : ''}${selection}${hasExpandable ? expandCardButton('data-script-expand', `${section}:${row.key}`) : ''}</header>
        ${summaryItems.length ? `<div class="wbo-replace-script-compact-fields">${summaryItems.map(line => `<div>${esc(line)}</div>`).join('')}</div>` : ''}
        ${expandedBody}
        ${internalIdOnly ? '<span class="wbo-replace-section-note">仅内部编号变化，规则内容未变</span>' : summaryItems.length === 0 && !hasExpandable ? '<span class="wbo-replace-section-note">脚本内容没有字段差异</span>' : ''}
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
    const comparisonGroups = new Map();

    function registerComparison(id, oldText, newText) {
        comparisons.set(id, { oldText: normalizeLineEndings(oldText || ''), newText: normalizeLineEndings(newText || '') });
    }

    function renderComparison(id, includeControls = true) {
        return comparisonMarkup(id, comparisons.get(id) || { oldText: '', newText: '' }, comparisonOptions.get(id), readers, includeControls);
    }

    function registerComparisonGroup(id, members) {
        comparisonGroups.set(id, members);
    }

    function renderGroupControls(id) {
        const options = comparisonOptions.get(id) || { mode: 'diff', highlight: true };
        return comparisonControls(id, options.mode, options.highlight, { includeDual: false });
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
        const action = choiceButtons('greetings', row.key, selected, { status: row.status, firstGreeting: row.newIndex === 0 });
        return `<div class="wbo-greeting-decision-label">当前开场白的保留方式</div><div class="wbo-replace-content-actions">${action}</div>`;
    }

    function greetingPresetHtml(rows) {
        const switchable = rows.filter(row => !(row.status === 'newOnly' && row.newIndex === 0));
        if (switchable.length < 2) return '';
        return `<div class="wbo-replace-batch-presets" role="group" aria-label="批量设置开场白策略">
            <button type="button" data-batch-preset="greetings-old">全留旧版</button>
            <button type="button" data-batch-preset="greetings-new">全用新版</button>
        </div>`;
    }

    function settingsPresetHtml() {
        const rows = [
            ...model.settings.map(row => ({ kind: 'setting', row })),
            ...nonSame(model.scripts.regex).map(row => ({ kind: 'regex', row })),
            ...nonSame(model.scripts.tavern).map(row => ({ kind: 'tavern', row })),
        ];
        if (rows.length < 2) return '';
        return `<div class="wbo-replace-batch-presets" role="group" aria-label="批量设置设定与脚本策略">
            <button type="button" data-batch-preset="settings-old">全留旧版</button>
            <button type="button" data-batch-preset="settings-new">全用新版</button>
        </div>`;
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
        if (status) {
            status.textContent = current ? greetingStatus(current) : '无匹配项';
            status.dataset.status = current?.status || 'same';
        }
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
            group.hidden = Number(group.dataset.settingsCount || 0) === 0
                || (settingsFilter !== 'all' && group.dataset.settingsGroup !== settingsFilter);
        }
    }

    function update(next = {}) {
        if (next.oldCard) oldCard = next.oldCard;
        if (next.newCard) newCard = next.newCard;
        if (next.parseTags) parseTags = next.parseTags;
        if (next.uidMap instanceof Map) uidMap = next.uidMap;
        if (next.targetBook) targetBook = next.targetBook;
        const entries = new Map(entryList(targetBook).map(({ key, entry }) => [entryUid(entry, key), entry]));
        comparisonGroups.clear();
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
        const regexContent = nonSame(model.scripts.regex).map((row, index) => renderScriptRow(row, 'regex', choices.scripts.regex[row.key], index, readers, registerComparison, renderComparison, registerComparisonGroup, renderGroupControls)).join('')
            || '<p class="wbo-replace-section-empty">正则脚本没有差异。</p>';
        const tavernContent = nonSame(model.scripts.tavern).map((row, index) => renderScriptRow(row, 'tavern', choices.scripts.tavern[row.key], index, readers, registerComparison, renderComparison, registerComparisonGroup, renderGroupControls)).join('')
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
                    <div class="wbo-greeting-filter-row">${greetingFiltersHtml(model.greetings, greetingFilter)}${greetingPresetHtml(model.greetings)}</div>
                    <div class="wbo-greeting-navigation">
                        <button type="button" class="wbo-greeting-step" data-greeting-step="prev" aria-label="上一条" disabled><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button>
                        <button type="button" class="wbo-greeting-selector" data-greeting-selector aria-haspopup="listbox" aria-expanded="false"><strong data-greeting-current-title>开场白</strong><span class="wbo-replace-section-status" data-greeting-current-status data-status="same"></span><span class="wbo-greeting-index" data-greeting-index>0/0</span><svg class="wbo-greeting-selector-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
                        <button type="button" class="wbo-greeting-step" data-greeting-step="next" aria-label="下一条" disabled><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></button>
                    </div>
                    <div class="wbo-greeting-jump" data-greeting-dropdown hidden><input type="search" data-greeting-search aria-label="检索开场白" placeholder="检索标题或正文" value="${esc(greetingQuery)}"><div class="wbo-greeting-options" data-greeting-options role="listbox"></div></div>
                    <select data-greeting-select aria-label="选择开场白" hidden></select><span data-greeting-count hidden></span>
                </div>
                <div class="wbo-greeting-focus-scroll" data-greeting-focus></div>
                <footer class="wbo-greeting-decision" data-greeting-decision></footer>
            </section>
            <section class="wbo-replace-section-stack" data-replace-section-body="settings" aria-label="设定与扩展对比">
                <div class="wbo-settings-filter-row"><div class="wbo-settings-filters" role="group" aria-label="筛选设定与脚本">${settingsFilters}</div>${settingsPresetHtml()}</div>
                <details class="wbo-replace-section-group" data-settings-group="settings" data-settings-count="${model.settings.length}" ${model.settings.length ? 'open' : ''} ${model.settings.length ? '' : 'hidden'}><summary class="${model.settings.length ? '' : 'is-empty'}">角色设定差异 <span>${model.settings.length} 项</span></summary><div class="wbo-replace-section-items">${settingsContent}</div></details>
                <details class="wbo-replace-section-group" data-settings-group="regex" data-settings-count="${regexCount}" ${regexCount ? 'open' : ''} ${regexCount ? '' : 'hidden'}><summary class="${regexCount ? '' : 'is-empty'}">正则脚本 <span>${regexCount} 项</span></summary><div class="wbo-replace-section-items">${regexContent}</div></details>
                <details class="wbo-replace-section-group" data-settings-group="tavern" data-settings-count="${tavernCount}" ${tavernCount ? 'open' : ''} ${tavernCount ? '' : 'hidden'}><summary class="${tavernCount ? '' : 'is-empty'}">内置脚本 <span>${tavernCount} 项</span></summary><div class="wbo-replace-section-items">${tavernContent}</div></details>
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
        if (greetingDropdownOpen && !event.target.closest?.('[data-greeting-selector], [data-greeting-dropdown]')) {
            greetingDropdownOpen = false;
            syncGreetingPane();
        }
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
                settingExpand.firstChild.textContent = body.hidden ? '展开' : '收起';
            }
            return;
        }
        const settingCollapse = event.target.closest('[data-setting-collapse]');
        if (settingCollapse && root.contains(settingCollapse)) {
            const key = settingCollapse.dataset.settingCollapse;
            const body = [...root.querySelectorAll('[data-setting-body]')].find(item => item.dataset.settingBody === key);
            const toggle = [...root.querySelectorAll('[data-setting-expand]')].find(item => item.dataset.settingExpand === key);
            if (body) body.hidden = true;
            if (toggle) {
                toggle.setAttribute('aria-expanded', 'false');
                toggle.firstChild.textContent = '展开';
            }
            return;
        }
        const scriptExpand = event.target.closest('[data-script-expand]');
        if (scriptExpand && root.contains(scriptExpand)) {
            const body = [...root.querySelectorAll('[data-script-body]')].find(item => item.dataset.scriptBody === scriptExpand.dataset.scriptExpand);
            if (body) {
                body.hidden = !body.hidden;
                scriptExpand.setAttribute('aria-expanded', String(!body.hidden));
                scriptExpand.firstChild.textContent = body.hidden ? '展开' : '收起';
            }
            return;
        }
        const batchPreset = event.target.closest('[data-batch-preset]');
        if (batchPreset && root.contains(batchPreset)) {
            const presetOld = batchPreset.dataset.batchPreset.endsWith('-old');
            if (batchPreset.dataset.batchPreset.startsWith('greetings-')) {
                for (const row of model.greetings) {
                    if (row.status === 'newOnly' && row.newIndex === 0) continue;
                    choices.greetings[row.key] = row.status === 'oldOnly' ? (presetOld ? 'old' : 'skip')
                        : row.status === 'newOnly' ? (presetOld ? 'skip' : 'new')
                            : (presetOld ? 'old' : 'new');
                }
                syncGreetingPane();
            } else {
                for (const field of model.settings) choices.settings[field.field] = presetOld ? 'old' : 'new';
                for (const row of nonSame(model.scripts.regex)) choices.scripts.regex[row.key] = row.status === 'oldOnly' ? (presetOld ? 'old' : 'skip') : row.status === 'newOnly' ? (presetOld ? 'skip' : 'new') : (presetOld ? 'old' : 'new');
                for (const row of nonSame(model.scripts.tavern)) choices.scripts.tavern[row.key] = row.status === 'oldOnly' ? (presetOld ? 'old' : 'skip') : row.status === 'newOnly' ? (presetOld ? 'skip' : 'new') : (presetOld ? 'old' : 'new');
                update();
            }
            return;
        }
        const modeButton = event.target.closest('[data-compare-mode]');
        if (modeButton && root.contains(modeButton)) {
            const id = modeButton.dataset.compareMode;
            const current = comparisonOptions.get(id) || { mode: 'diff', highlight: true };
            comparisonOptions.set(id, { ...current, mode: modeButton.dataset.mode });
            const members = comparisonGroups.get(id) || [id];
            for (const member of members) {
                const childOptions = comparisonOptions.get(member) || { mode: 'diff', highlight: true };
                comparisonOptions.set(member, { ...childOptions, mode: modeButton.dataset.mode });
            }
            const box = modeButton.closest('[data-compare-box]');
            if (box) {
                replaceElementWithHtml(box, renderComparison(id));
            } else if (comparisonGroups.has(id)) {
                const controls = modeButton.closest('.wbo-replace-compare-tools');
                if (controls) replaceElementWithHtml(controls, renderGroupControls(id));
                for (const member of members) {
                    const memberBox = [...root.querySelectorAll('[data-compare-box]')].find(item => item.dataset.compareBox === member);
                    if (memberBox) replaceElementWithHtml(memberBox, renderComparison(member, false));
                }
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
            for (const button of root.querySelectorAll('[data-section-choice]')) {
                if (button.dataset.sectionChoice !== sectionChoice || button.dataset.choiceKey !== key) continue;
                const isSelected = button.dataset.choiceValue === choiceValue;
                button.classList?.toggle('is-selected', isSelected);
                button.setAttribute?.('aria-pressed', isSelected ? 'true' : 'false');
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
            const current = comparisonOptions.get(id) || { mode: 'diff', highlight: true };
            comparisonOptions.set(id, { ...current, highlight: event.target.checked });
            const members = comparisonGroups.get(id) || [id];
            for (const member of members) {
                const childOptions = comparisonOptions.get(member) || { mode: current.mode, highlight: true };
                comparisonOptions.set(member, { ...childOptions, highlight: event.target.checked });
            }
            const box = event.target.closest('[data-compare-box]');
            if (box) {
                replaceElementWithHtml(box, renderComparison(id));
            } else if (comparisonGroups.has(id)) {
                const controls = event.target.closest('.wbo-replace-compare-tools');
                if (controls) replaceElementWithHtml(controls, renderGroupControls(id));
                for (const member of members) {
                    const memberBox = [...root.querySelectorAll('[data-compare-box]')].find(item => item.dataset.compareBox === member);
                    if (memberBox) replaceElementWithHtml(memberBox, renderComparison(member, false));
                }
            }
        }
    }, { signal: lifecycle.signal });

    root.ownerDocument?.addEventListener('click', (event) => {
        if (!greetingDropdownOpen || root.contains?.(event.target)) return;
        greetingDropdownOpen = false;
        syncGreetingPane();
    }, { signal: lifecycle.signal });

    update();
    return {
        update,
        setView,
        getChoices: () => JSON.parse(JSON.stringify(choices)),
        hasChanges: () => model.greetings.some(row => {
            const choice = choices.greetings[row.key];
            return choice != null && choice !== (row.status === 'oldOnly' ? 'skip' : 'new');
        }) || Object.values(choices.settings).includes('old')
            || ['regex', 'tavern'].some(section => nonSame(model.scripts[section]).some(row => {
                const choice = choices.scripts[section][row.key];
                return choice != null && choice !== (row.status === 'oldOnly' ? 'skip' : 'new');
            })),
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
