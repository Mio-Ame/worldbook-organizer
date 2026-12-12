import { esc } from './panel-window.js';
import { entryDifferenceLabels } from './stitch-entry-differences.js';

export function renderEntryDifferenceSummary({ status, fields, body }, replacement, lineMode) {
    const labels = Object.values(fields);
    const text = status === 'same' ? '完全相同'
        : !replacement && status === 'oldOnly' ? '仅左侧'
        : !replacement && status === 'newOnly' ? '仅右侧'
        : entryDifferenceLabels[status];
    const list = labels.join('、');
    let detail = '';
    let hint = '';
    if (status === 'same') hint = '当前条目属性与正文完全一致';
    if (status === 'modified') {
        detail = labels.length
            ? body ? '属性与正文均有差异' : '仅属性差异'
            : '正文有差异';
        if (labels.length && !body) hint = lineMode
            ? '正文完全一致，可返回并排对比查看属性差异'
            : '正文完全一致，差异见属性设置';
    }
    return `<span class="wbo-entry-difference-badge" data-entry-status="${status}">${text}</span>
        ${detail ? `<span class="wbo-diffview-dimension">${detail}${list ? `（${list}）` : ''}</span>` : ''}
        ${hint ? `<span class="wbo-diffview-dimension-hint">${hint}</span>` : ''}`;
}

export function renderAdditionalEntryDifferences(draft, fields) {
    if (draft.isPreset) return '';
    const roles = ['System', 'User', 'Assistant'];
    const values = {
        secondaryKeys: draft.secondaryKeys.join('、') || '—',
        selective: (draft.selective ?? !draft.constant) ? '启用' : '关闭',
        role: roles[draft.role] ?? String(draft.role),
    };
    const rows = Object.entries(values).filter(([field]) => fields[field]);
    if (!rows.length) return '';
    return `<dl class="wbo-diffview-extra-fields">${rows.map(([field, value]) => `
        <div class="is-meta-diff">
            <dt>${fields[field]}</dt><dd>${esc(value)}</dd>
        </div>`).join('')}</dl>`;
}
