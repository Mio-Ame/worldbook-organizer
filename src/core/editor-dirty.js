// Snapshot JSON-compatible metadata independently of insertion order and mutable form objects.
function metadataKey(meta) {
    return JSON.stringify(meta, (_, value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    });
}

export function createEditorDirty(content, meta = null) {
    let baseline, metadata;
    function reset(text, fields = null) {
        baseline = String(text ?? '');
        metadata = metadataKey(fields);
    }
    reset(content, meta);
    return {
        reset,
        isDirty(text, fields = null) {
            return String(text ?? '') !== baseline || metadataKey(fields) !== metadata;
        },
    };
}

export function changedEditorFields(baseline, current) {
    return Object.keys(baseline).some(key => current[key] !== baseline[key]);
}
