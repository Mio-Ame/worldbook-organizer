function nativeJsonMatches(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
    if (Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length
        && keys.every((key) => Object.hasOwn(right, key) && nativeJsonMatches(left[key], right[key]));
}

export async function verifyNativeDraftBase(kind, name, expectedBase, current, buildHeaders) {
    const isPreset = kind === 'preset';
    const label = isPreset ? '预设' : '世界书';
    const unavailable = { ok: false, error: `无法确认酒馆${label}「${name}」仍存在且可读取，草稿已保留。` };
    if (!current || (isPreset ? !Array.isArray(current.prompts) : !current.entries || typeof current.entries !== 'object')) {
        return unavailable;
    }
    if (!nativeJsonMatches(expectedBase, current)) {
        return { ok: false, error: `酒馆${label}「${name}」已有改动，草稿已保留。请核对酒馆里的当前内容。` };
    }
    // WHY: SillyTavern can return an empty book for a missing file. Confirm it still exists on disk.
    if (!isPreset && Object.keys(current.entries).length === 0) {
        try {
            const response = await fetch('/api/settings/get', {
                method: 'POST', headers: buildHeaders(), body: '{}',
            });
            if (!response.ok) return unavailable;
            const settings = await response.json();
            if (!Array.isArray(settings?.world_names) || !settings.world_names.includes(name)) return unavailable;
        } catch { return unavailable; }
    }
    return { ok: true };
}
