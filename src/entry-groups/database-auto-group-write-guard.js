import { isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';

/** Prepare the readonly classifier before a caller takes its final whole-book write snapshot. */
export function prepareDatabaseAutoGroupWriteGuard({ worldName, getSettings, peekModule, loadModule } = {}) {
    const clean = String(worldName ?? '').trim();
    const readCurrent = () => {
        const settings = typeof getSettings === 'function' ? getSettings() || {} : {};
        const bookConfig = settings.books?.[clean];
        return {
            settings,
            bookConfig,
            enabled: Boolean(clean && isDatabaseAutoGroupingEnabled(settings, clean, bookConfig)),
        };
    };

    const initial = readCurrent();
    const cachedModule = typeof peekModule === 'function' ? peekModule() : null;
    if (!initial.enabled || cachedModule) return { ...initial, module: cachedModule || null };

    return Promise.resolve(loadModule?.(() => readCurrent().enabled)).then((module) => ({
        ...readCurrent(),
        module: module || null,
    }));
}
