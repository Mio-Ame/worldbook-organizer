import { isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';

/** Load protection first, then take one current read and return only if the caller still owns the operation. */
export async function loadDatabaseAutoGroupBeforeFreshRead({
    worldName,
    getSettings,
    normalizeBookConfig,
    isCurrent = () => true,
    peekModule,
    loadModule,
    readFresh,
} = {}) {
    const clean = String(worldName ?? '').trim();
    const readState = () => {
        const settings = getSettings?.() || {};
        const bookConfig = normalizeBookConfig(settings.books?.[clean]);
        return {
            settings,
            bookConfig,
            databaseEnabled: isDatabaseAutoGroupingEnabled(settings, clean, bookConfig),
        };
    };

    if (!clean || !isCurrent()) return { status: 'stale' };
    let state = readState();
    let module = typeof peekModule === 'function' ? peekModule() : null;
    if (state.databaseEnabled && !module) {
        module = await loadModule?.(() => readState().databaseEnabled);
        if (!isCurrent()) return { status: 'stale' };
    }
    if (!isCurrent()) return { status: 'stale' };

    const fresh = await readFresh();
    if (!isCurrent()) return { status: 'stale' };
    state = readState();
    if (state.databaseEnabled && !module) return { status: 'unavailable', ...state };
    return { status: fresh?.ok ? 'ready' : 'error', ...state, module: module || null, fresh };
}
