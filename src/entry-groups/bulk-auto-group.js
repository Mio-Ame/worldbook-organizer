import { detectAutoGroups } from './core.js';
import { loadDatabaseAutoGroupModule } from './database-auto-group-runtime.js';
import { isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';
import { loadWorldbookSummariesUncached, resolveGreetingCoordinationForBook } from './host.js';

function yieldScanTurn(signal) {
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const finish = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', finish);
            resolve();
        };
        const timer = setTimeout(finish, 16);
        signal?.addEventListener('abort', finish, { once: true });
    });
}

export async function scanWorldbooksForEntryGroups(worldNames, {
    bookConfigs, databaseAutoGroupingEnabled = true, strategy, customRules, onlyUngrouped, signal, onProgress,
    startIndex = 0, batchSize = Infinity,
}) {
    const plans = new Map();
    const failed = [];
    const start = Math.max(0, Math.min(worldNames.length, Math.floor(Number(startIndex) || 0)));
    const size = batchSize === Infinity ? worldNames.length : Math.max(1, Math.min(50, Math.floor(Number(batchSize) || 20)));
    const end = Math.min(worldNames.length, start + size);
    let nextIndex = start;
    while (nextIndex < end) {
        if (signal?.aborted) break;
        const world = worldNames[nextIndex];
        try {
            const result = await loadWorldbookSummariesUncached(world, { signal });
            if (signal?.aborted) break;
            if (result.ok) {
                const bookConfig = bookConfigs[world] || {};
                let databaseEnabled = isDatabaseAutoGroupingEnabled({ databaseAutoGroupingEnabled }, world, bookConfig);
                let databaseModule = null;
                if (databaseEnabled) {
                    databaseModule = await loadDatabaseAutoGroupModule(() => isDatabaseAutoGroupingEnabled(
                        { databaseAutoGroupingEnabled }, world, bookConfig,
                    ));
                    databaseEnabled = isDatabaseAutoGroupingEnabled({ databaseAutoGroupingEnabled }, world, bookConfig);
                    if (databaseEnabled && !databaseModule) {
                        failed.push(world);
                        nextIndex++;
                        onProgress?.(nextIndex);
                        await yieldScanTurn(signal);
                        continue;
                    }
                }
                const databaseView = databaseEnabled
                    ? databaseModule.deriveDatabaseSections(result.summaries, bookConfig.assignments)
                    : null;
                const detectionSummaries = databaseView
                    ? result.summaries.filter((entry) => !databaseView.readOnlyUids.has(String(entry.uid)))
                    : result.summaries;
                const greeting = strategy === 'smart' || strategy === 'greeting'
                    ? await resolveGreetingCoordinationForBook(world)
                    : null;
                if (signal?.aborted) break;
                const detected = detectAutoGroups(detectionSummaries, {
                    strategy, customRules, onlyUngrouped,
                    existingAssignments: bookConfig.assignments,
                    greetingIndex: greeting?.greetingIndex,
                });
                const proposals = databaseEnabled
                    ? databaseModule.filterDatabaseGroupProposals(detected, result.summaries, bookConfig.assignments, {
                        enabled: true,
                        onlyUngrouped,
                    })
                    : detected;
                if (proposals.length) {
                    const titles = new Map(result.summaries.map(({ uid, title }) => [uid, title]));
                    plans.set(world, proposals.map((proposal) => ({
                        ...proposal, checked: true, mode: proposal.suggestedMode,
                        examples: proposal.uids.slice(0, 3).map((uid) => ({ uid, title: titles.get(uid) || `条目 #${uid}` })),
                    })));
                }
            } else {
                failed.push(world);
            }
        } catch {
            if (signal?.aborted) break;
            failed.push(world);
        }
        nextIndex++;
        onProgress?.(nextIndex);
        // Let input, painting and collection run even when host reads resolve immediately.
        await yieldScanTurn(signal);
    }
    return { plans, failed, nextIndex, processed: nextIndex - start, total: worldNames.length };
}
