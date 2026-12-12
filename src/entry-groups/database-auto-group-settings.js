import { getDatabaseRuntimeApi } from './database-auto-group-runtime.js';

export const DATABASE_AUTO_GROUPING_DEFAULT_ENABLED = true;

export function isDatabaseAutoGroupingBookPreferenceEnabled(bookConfig) {
    return bookConfig?.databaseAutoGrouping !== false;
}

/** Resolve the one effective feature state used by every read and write guard. */
export function isDatabaseAutoGroupingEnabled(settings, worldName, bookConfigOverride, host = globalThis) {
    const bookName = typeof worldName === 'string' ? worldName.trim() : '';
    if (!bookName || !getDatabaseRuntimeApi(host)) return false;
    const bookConfig = bookConfigOverride ?? settings?.books?.[bookName];
    const globalEnabled = settings?.databaseAutoGroupingEnabled !== false;
    return globalEnabled && isDatabaseAutoGroupingBookPreferenceEnabled(bookConfig);
}
