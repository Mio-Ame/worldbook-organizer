import { middleNameHtml } from './middle-name.js';
import { wboIcon } from './icons.js';

export function renderDiffEntryPicker({ side, entries, currentUid, label }, escapeHtml) {
    if (entries.length < 2) return '';
    const title = entries.find(({ entry }) => String(entry.uid) === currentUid)?.entry.title || '(无标题)';
    const options = entries.map(({ entry }) => `<option value="${escapeHtml(entry.uid)}"${String(entry.uid) === currentUid ? ' selected' : ''}>${escapeHtml(entry.title || '(无标题)')}</option>`).join('');
    // WHY: a visual middle-ellipsis label preserves suffixes without rewriting native option names or values.
    return `<span class="wbo-diffview-col-pick-wrap"><select class="wbo-select wbo-diffview-col-pick" data-diff-pick="${side}" title="${escapeHtml(label)} · ${escapeHtml(title)}" aria-label="切换本侧对比条目">${options}</select><span class="wbo-diffview-col-pick-label" aria-hidden="true">${middleNameHtml(title, escapeHtml)}</span><span class="wbo-diffview-col-pick-chev" aria-hidden="true">${wboIcon('chevron-down', 12)}</span></span>`;
}

export function selectedTextWithin(container, selection) {
    // WHY: unrelated/stale DOM selections must not turn a tap in this pane into an append-selection command.
    if (!selection || !container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return '';
    return String(selection.toString() ?? '');
}
