const REQUIRED_DATABASE_API_METHODS = Object.freeze([
    'exportTableAsJson',
    'importTableAsJson',
    'updateCell',
    'syncWorldbookEntries',
]);

const DATABASE_REFRESH_STATES = new Set(['off', 'manual', 'refreshing', 'ready', 'error']);
let databaseAutoGroupingDiagnostic = Object.freeze({ enabled: false, recognizedCount: 0, refreshState: 'off' });

/** Detect only the shared, documented public surface; never invoke database methods to probe it. */
export function getDatabaseRuntimeApi(host = globalThis) {
    try {
        const api = host?.AutoCardUpdaterAPI;
        if (!api || typeof api !== 'object' || Array.isArray(api)) return null;
        return REQUIRED_DATABASE_API_METHODS.every((name) => typeof api[name] === 'function') ? api : null;
    } catch {
        return null;
    }
}

/** The callback pair is optional for older running versions; those retain manual refresh. */
export function getDatabaseRuntimeCapabilities(host = globalThis) {
    const api = getDatabaseRuntimeApi(host);
    return {
        available: Boolean(api),
        tableUpdateCallbacks: Boolean(api
            && typeof api.registerTableUpdateCallback === 'function'
            && typeof api.unregisterTableUpdateCallback === 'function'),
    };
}

/** Small injectable loader keeps absence and disable paths at zero heavy-module requests. */
export function createDatabaseAutoGroupLoader({ loadModule = () => import('./database-auto-group.js') } = {}) {
    let modulePromise = null;
    let loadedModule = null;

    return {
        async loadWhen(isEnabled) {
            if (typeof isEnabled !== 'function' || !isEnabled()) return null;
            if (!modulePromise) {
                modulePromise = Promise.resolve().then(loadModule).then((module) => {
                    loadedModule = module;
                    return module;
                }).catch((error) => {
                    modulePromise = null;
                    throw error;
                });
            }
            await modulePromise;
            return isEnabled() ? loadedModule : null;
        },
        peek() { return loadedModule; },
    };
}

const databaseAutoGroupLoader = createDatabaseAutoGroupLoader();
export function loadDatabaseAutoGroupModule(isEnabled) {
    return databaseAutoGroupLoader.loadWhen(isEnabled);
}
export function peekDatabaseAutoGroupModule() {
    return databaseAutoGroupLoader.peek();
}

/** Store only approved aggregate values; no book, marker, table, or entry details. */
export function setDatabaseAutoGroupingDiagnostic({ enabled = false, recognizedCount = 0, refreshState = 'off' } = {}) {
    const count = Number(recognizedCount);
    databaseAutoGroupingDiagnostic = Object.freeze({
        enabled: enabled === true,
        recognizedCount: Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0,
        refreshState: DATABASE_REFRESH_STATES.has(refreshState) ? refreshState : 'off',
    });
}

/** No runtime means no database-specific diagnostic field should be exported. */
export function readDatabaseAutoGroupingDiagnostic(host = globalThis) {
    if (!getDatabaseRuntimeApi(host)) return null;
    return { ...databaseAutoGroupingDiagnostic };
}

export function mergeDatabaseAutoGroupingUndoConfig(undoConfig, currentConfig) {
    const restored = { ...(undoConfig && typeof undoConfig === 'object' ? undoConfig : {}) };
    if (typeof currentConfig?.databaseAutoGrouping === 'boolean') {
        restored.databaseAutoGrouping = currentConfig.databaseAutoGrouping;
    } else {
        delete restored.databaseAutoGrouping;
    }
    return restored;
}

/** Bind a single callback to the selected book without importing the classifier module. */
export function createDatabaseTableUpdateBinding({ getApi = () => getDatabaseRuntimeApi(), onUpdate = () => {} } = {}) {
    let enabled = false;
    let bookName = '';
    let registeredApi = null;
    let callback = null;
    let registrationGeneration = 0;

    const unregister = () => {
        registrationGeneration += 1;
        if (registeredApi && callback) {
            try { registeredApi.unregisterTableUpdateCallback(callback); } catch { /* host may tear down first */ }
        }
        registeredApi = null;
        callback = null;
    };

    const update = ({ enabled: nextEnabled, bookName: nextBookName } = {}) => {
        enabled = Boolean(nextEnabled);
        bookName = enabled ? String(nextBookName ?? '').trim() : '';
        if (!enabled || !bookName) {
            unregister();
            return 'off';
        }

        let api = null;
        try { api = getApi?.() || null; } catch { api = null; }
        if (typeof api?.registerTableUpdateCallback !== 'function'
            || typeof api?.unregisterTableUpdateCallback !== 'function') {
            unregister();
            return 'manual';
        }
        if (registeredApi !== api) {
            unregister();
            const callbackGeneration = ++registrationGeneration;
            const nextCallback = () => {
                if (callbackGeneration !== registrationGeneration || registeredApi !== api || !enabled || !bookName) return;
                let currentApi = null;
                try { currentApi = getApi?.() || null; } catch { currentApi = null; }
                if (currentApi !== api) {
                    enabled = false;
                    bookName = '';
                    unregister();
                    return;
                }
                onUpdate(bookName);
            };
            try {
                api.registerTableUpdateCallback(nextCallback);
                registeredApi = api;
                callback = nextCallback;
            } catch {
                try { api.unregisterTableUpdateCallback(nextCallback); } catch { /* best effort */ }
                unregister();
                return 'manual';
            }
        }
        return 'callback';
    };

    const dispose = () => {
        enabled = false;
        bookName = '';
        unregister();
    };

    return { update, dispose };
}
