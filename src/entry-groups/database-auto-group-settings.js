export const DATABASE_AUTO_GROUPING_DEFAULT_ENABLED = true;

export function isDatabaseAutoGroupingBookPreferenceEnabled(bookConfig) {
    return bookConfig?.databaseAutoGrouping !== false;
}

/** Resolve the one effective feature state used by every read and write guard. */
export function isDatabaseAutoGroupingEnabled(settings, worldName, bookConfigOverride) {
    const bookName = typeof worldName === 'string' ? worldName.trim() : '';
    if (!bookName) return false;
    const bookConfig = bookConfigOverride ?? settings?.books?.[bookName];
    const globalEnabled = settings?.databaseAutoGroupingEnabled !== false;
    return globalEnabled && isDatabaseAutoGroupingBookPreferenceEnabled(bookConfig);
}