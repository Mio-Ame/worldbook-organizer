const VALID_PRESET_ROLES = new Set(['system', 'user', 'assistant']);

export function normalizePresetRole(role) {
    if (role === 1 || role === '1') return 'user';
    if (role === 2 || role === '2') return 'assistant';
    const clean = String(role ?? '').trim().toLowerCase();
    return VALID_PRESET_ROLES.has(clean) ? clean : 'system';
}
