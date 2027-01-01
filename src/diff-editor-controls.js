import { middleNameHtml } from './middle-name.js';
import { wboIcon } from './icons.js';
import { createEditorDirty } from './core/editor-dirty.js';
import { analyzeEntrySyntax, summarizeSyntaxIssues } from './core/syntax.js';
import { normalizeTextareaNewlines, selectTextareaRange } from './textarea-selection.js';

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

export function createDiffBaseline() {
    const baseline = createEditorDirty('');
    const metadata = ({ title, enabled, constant, keysText, role, position, depth, order }) =>
        ({ title, enabled, constant, keysText, role, position, depth, order });
    return {
        reset(draft) {
            if (draft) baseline.reset(normalizeTextareaNewlines(draft.content), metadata(draft));
        },
        changed(draft) {
            return Boolean(draft && baseline.isDirty(normalizeTextareaNewlines(draft.content), metadata(draft)));
        },
    };
}

export function createDiffWarnings(root, state, escapeHtml) {
    let revision = 0;
    let cache = new Map();
    let pulseTimer;
    let pulseTarget;
    function clearPulse() {
        clearTimeout(pulseTimer);
        pulseTarget?.classList.remove('is-wbo-syntax-pulse');
        pulseTarget = null;
    }
    function invalidate() {
        revision += 1;
        clearPulse();
    }
    function refresh(onJump) {
        invalidate();
        const slot = root.querySelector('[data-diff-syntax-slot]');
        if (!slot) return;
        const nextCache = new Map();
        const issues = [];
        for (const side of ['left', 'right']) {
            const draft = state[side + 'Draft'];
            if (!draft) continue;
            const source = normalizeTextareaNewlines(draft.content);
            const result = nextCache.get(source) ?? cache.get(source) ?? analyzeEntrySyntax(source);
            nextCache.set(source, result);
            for (const issue of result.issues) issues.push({ ...issue, side, source });
        }
        cache = nextCache;
        issues.sort((a, b) => a.line - b.line || a.start - b.start);
        const first = issues[0];
        if (!first) {
            slot.textContent = '';
            return;
        }
        const { side, source } = first;
        const version = revision;
        const index = state.index;
        const entry = state[side + 'Entry'];
        const uid = entry?.uid ?? entry?.identifier;
        const tip = escapeHtml(summarizeSyntaxIssues(issues));
        const label = escapeHtml(first.message + (issues.length > 1 ? ` 等 ${issues.length} 处` : ''));
        slot.innerHTML = `<button type="button" class="wbo-diffview-warn-chip" data-diff-warn="${side}" title="${tip}" aria-label="${tip}">${wboIcon('alert-triangle', 13)}<span>${label}</span></button>`;
        const button = slot.querySelector('[data-diff-warn]');
        button.addEventListener('click', event => {
            event.stopPropagation();
            // WHY: During the debounce a stale chip can share text and UID with the opposite pane or next pair.
            const field = `[data-diff-field="${side}:content"]`;
            if (version !== revision || index !== state.index || !root.contains(button)
                || button.getAttribute('data-diff-warn') !== side || entry !== state[side + 'Entry']
                || uid !== (entry?.uid ?? entry?.identifier) || state[side + 'Draft']?.uid !== String(uid ?? '')
                || source !== normalizeTextareaNewlines(state[side + 'Draft'].content)
                || (state.viewMode === 'side-by-side' && root.querySelector(field)?.value !== source)) return;
            onJump(side);
            const textarea = root.querySelector(field);
            if (!textarea || textarea.value !== source) return;
            const backdrop = root.querySelector(`[data-diff-backdrop="${side}"]`);
            // WHY: Read-only panes hide the textarea. Measure wrapped lines before restoring the visible backdrop.
            const hiddenStage = textarea.closest('.is-single-layer-hl');
            hiddenStage?.classList.remove('is-single-layer-hl');
            let top;
            try {
                selectTextareaRange(textarea, first);
                top = textarea.scrollTop;
            } finally {
                hiddenStage?.classList.add('is-single-layer-hl');
            }
            if (backdrop) backdrop.scrollTop = top;
            clearPulse();
            pulseTarget = hiddenStage ? backdrop : textarea;
            pulseTarget?.classList.add('is-wbo-syntax-pulse');
            pulseTimer = setTimeout(clearPulse, 1200);
        });
    }
    return { refresh, invalidate, destroy() { invalidate(); cache.clear(); } };
}
