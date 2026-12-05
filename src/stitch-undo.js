export function recordStitchUndo(stack, record) {
    const previous = stack.at(-1);
    if (record.toggleKey && previous?.toggleKey === record.toggleKey && previous.targetKey === record.targetKey) {
        // WHY: A continuous toggle run owns the first snapshot, including its dirty state.
        if (previous.toggleBefore === record.toggleAfter) return stack.pop();
        previous.label = record.label;
        return null;
    }
    stack.push(record);
    if (stack.length > 25) stack.shift();
    return null;
}

export function describeStitchUndo(stack) {
    const label = stack.at(-1)?.label;
    return label ? `撤回：${label}（可撤回 ${stack.length} 次）` : '撤回';
}
