import { buildGreetingCoordinationIndex, detectAutoGroups } from './core.js';
import { loadDatabaseAutoGroupModule } from './database-auto-group-runtime.js';
import { isDatabaseAutoGroupingEnabled } from './database-auto-group-settings.js';
import { getHostContext, getCurrentCharacterPrimaryWorldName, loadWorldbookSummariesUncached, resolveGreetingCoordinationForBook } from './host.js';
import { isLowMemMobile } from '../core/env.js';

const now = () => globalThis.performance?.now?.() ?? Date.now();

function yieldScanTurn(signal) {
    if (signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
        const finish = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', finish);
            resolve();
        };
        const timer = setTimeout(finish, 0);
        signal?.addEventListener('abort', finish, { once: true });
    });
}

export function bulkScanConcurrency({ lowMemory = isLowMemMobile(), cores = globalThis.navigator?.hardwareConcurrency, maxConcurrency } = {}) {
    const cap = lowMemory ? 2 : 4;
    const preferred = lowMemory ? (Number(cores) >= 6 ? 2 : 1) : (Number(cores) <= 2 ? 2 : 4);
    // Non-browser adapters have no device budget; an explicit cap enables deterministic pool tests.
    const wanted = maxConcurrency ?? (typeof window === 'undefined' ? 1 : preferred);
    return Math.max(1, Math.min(cap, Math.floor(Number(wanted)) || preferred));
}

// Index only in-memory cards. Preserve the active-chat/swipe precedence of the
// host resolver and first loaded match; do not fetch shallow character bodies.
function greetingResolver(worldNames, strategy) {
    if (strategy !== 'smart' && strategy !== 'greeting') return async () => null;
    const ctx = getHostContext();
    const wanted = new Set(worldNames);
    const loadedByBook = new Map();
    for (const ch of Array.isArray(ctx?.characters) ? ctx.characters : []) {
        const book = String(ch?.data?.extensions?.world ?? '').trim();
        if (ch && !ch.shallow && wanted.has(book) && !loadedByBook.has(book)) loadedByBook.set(book, ch);
    }
    const activeBook = !ctx?.groupId && ctx?.characterId != null && ctx.characterId !== ''
        && ctx.characters?.[Number(ctx.characterId)] ? getCurrentCharacterPrimaryWorldName() : null;
    return async world => {
        if (activeBook === world) return resolveGreetingCoordinationForBook(world, { allowFetchShallow: false });
        const ch = loadedByBook.get(world);
        return ch ? { greetingIndex: buildGreetingCoordinationIndex({
            firstMes: ch.first_mes || ch.data?.first_mes || '',
            alternateGreetings: ch.data?.alternate_greetings || [],
            currentSwipeId: null,
        }) } : null;
    };
}

export async function scanWorldbooksForEntryGroups(worldNames, {
    bookConfigs = {}, databaseAutoGroupingEnabled = true, strategy, customRules, onlyUngrouped, signal, onProgress,
    startIndex = 0, batchSize = Infinity, maxConcurrency, scopeSnapshot = null,
}) {
    if (scopeSnapshot) {
        // Lock to the exact selection taken before the first batch. A resumed
        // cursor must never adopt a broader or re-ordered caller list.
        worldNames = scopeSnapshot.valid ? [...scopeSnapshot.names] : [];
    }
    const plans = new Map();
    const failed = [];
    const start = Math.max(0, Math.min(worldNames.length, Math.floor(Number(startIndex) || 0)));
    const size = batchSize === Infinity ? worldNames.length : Math.max(1, Math.min(50, Math.floor(Number(batchSize) || 20)));
    const end = Math.min(worldNames.length, start + size);
    let nextIndex = start;
    const result = () => ({ plans, failed, nextIndex, processed: nextIndex - start, total: worldNames.length });
    if (signal?.aborted || start === end) return result();
    const limit = bulkScanConcurrency({ maxConcurrency });
    const batchWorlds = worldNames.slice(start, end);
    const configFor = name => bookConfigs[name] || {};
    const databaseEnabled = name => isDatabaseAutoGroupingEnabled({ databaseAutoGroupingEnabled }, name, configFor(name));
    let databaseModule = null;
    // One module acquisition for the whole batch, with an OFF feature still zero-load.
    try { if (batchWorlds.some(databaseEnabled)) databaseModule = await loadDatabaseAutoGroupModule(() => batchWorlds.some(databaseEnabled)); }
    catch { /* affected books become ordinary failed reads, not silently misclassified */ }
    if (signal?.aborted) return result();
    const resolveGreeting = greetingResolver(batchWorlds, strategy);

    async function scanOne(index) {
        const world = worldNames[index];
        try {
            const read = await loadWorldbookSummariesUncached(world, { signal });
            if (signal?.aborted) return null;
            if (!read.ok) return { world, failed: true };
            const bookConfig = configFor(world);
            const enabled = databaseEnabled(world);
            if (enabled && !databaseModule) return { world, failed: true };
            const databaseView = enabled ? databaseModule.deriveDatabaseSections(read.summaries, bookConfig.assignments) : null;
            const summaries = databaseView ? read.summaries.filter(entry => !databaseView.readOnlyUids.has(String(entry.uid))) : read.summaries;
            const greeting = await resolveGreeting(world);
            if (signal?.aborted) return null;
            const detected = detectAutoGroups(summaries, { strategy, customRules, onlyUngrouped,
                existingAssignments: bookConfig.assignments, greetingIndex: greeting?.greetingIndex });
            const proposals = enabled ? databaseModule.filterDatabaseGroupProposals(detected, read.summaries, bookConfig.assignments, {
                enabled: true, onlyUngrouped,
            }) : detected;
            if (!proposals.length) return { world };
            const titles = new Map(read.summaries.map(({ uid, title }) => [uid, title]));
            return { world, proposals: proposals.map(proposal => ({
                ...proposal, checked: true, mode: proposal.suggestedMode,
                examples: proposal.uids.slice(0, 3).map(uid => ({ uid, title: titles.get(uid) || `条目 #${uid}` })),
            })) };
        } catch {
            return signal?.aborted ? null : { world, failed: true };
        }
    }

    // The sliding window is bounded by the contiguous checkpoint, not only
    // by active requests. A slow first book cannot buffer the entire library.
    let cursor = start, yieldedAt = now(), sinceYield = 0, lastProgressAt = -Infinity, reported = start;
    const running = new Map(), completed = new Map();
    const report = force => {
        if (nextIndex === reported) return;
        if (!force && typeof window !== 'undefined' && now() - lastProgressAt < 80) return;
        lastProgressAt = now();
        reported = nextIndex;
        onProgress?.(nextIndex);
    };
    const launch = () => {
        while (!signal?.aborted && cursor < end && cursor < nextIndex + limit) {
            const index = cursor++;
            running.set(index, scanOne(index).then(value => ({ index, value })));
        }
    };
    launch();
    while (running.size && !signal?.aborted) {
        const { index, value } = await Promise.race(running.values());
        running.delete(index);
        if (signal?.aborted || value === null) break;
        completed.set(index, value);
        while (completed.has(nextIndex) && !signal?.aborted) {
            const done = completed.get(nextIndex);
            completed.delete(nextIndex++);
            if (done.failed) failed.push(done.world);
            else if (done.proposals) plans.set(done.world, done.proposals);
            sinceYield++;
            report(false);
        }
        if (signal?.aborted) break;
        if ((typeof window === 'undefined' && limit === 1) || sinceYield >= 8 || now() - yieldedAt >= 16) {
            await yieldScanTurn(signal);
            sinceYield = 0;
            yieldedAt = now();
        }
        launch();
    }
    // Discard speculative completions beyond the frontier on cancellation.
    // A resumed call will read them again once, without duplicate plans.
    await Promise.allSettled(running.values());
    completed.clear();
    report(true);
    return result();
}
