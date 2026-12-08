export function recordStitchUndo(stack, record, maxDepth = 25) {
    if (!record) return null;
    // WHY: undo is now counted per pane (one target per pane), so a toggle run must coalesce with
    // the last record of its OWN target instead of whatever record happens to be on top.
    // Only the immediate predecessor of that target may merge: an interleaved non-toggle edit
    // (e.g. a body edit) must still split the run so both steps stay undoable in order.
    const lastOfTarget = record.toggleKey
        ? [...stack].reverse().find((entry) => entry?.targetKey === record.targetKey)
        : null;
    const previous = lastOfTarget && lastOfTarget.toggleKey === record.toggleKey ? lastOfTarget : null;
    if (previous) {
        // WHY: A continuous toggle run owns the first snapshot, including its dirty state.
        if (previous.toggleBefore === record.toggleAfter) {
            stack.splice(stack.indexOf(previous), 1);
            return previous;
        }
        previous.label = record.label;
        return null;
    }
    stack.push(record);
    const limit = Math.max(1, Number(maxDepth) || 25);
    while (stack.length > limit) stack.shift();
    return null;
}

/** Undo records that belong to one pane's current target (used by the per-pane undo chips). */
export function filterStitchUndoRecords(stack, targetKey) {
    const key = String(targetKey || '');
    if (!key) return [];
    return (Array.isArray(stack) ? stack : []).filter((entry) => String(entry?.targetKey || '') === key);
}

export function describeStitchUndoRecords(records) {
    const list = Array.isArray(records) ? records : [];
    const label = list.at(-1)?.label;
    return label ? `撤回：${label}（本栏可撤回 ${list.length} 次）` : '撤回';
}

export function describeStitchUndo(stack) {
    const label = stack.at(-1)?.label;
    return label ? `撤回：${label}（可撤回 ${stack.length} 次）` : '撤回';
}
