import {
    buildCharacterBindingIndex,
    findUnboundCharacterNameMatches,
    isPotentiallySensitiveTitle,
    normalizeImportOrganize,
    pushUndoSnapshot,
} from './core.js';

const importExpiryMs = 5 * 60_000;

function titleKey(value) {
    return value.normalize('NFKC').toLowerCase();
}

function eligibleNonCharacterTitles({ settings, titles, characters = [], charLore = [], includeGrouped = false }) {
    const candidates = [...new Set(titles)].filter((title) =>
        typeof title === 'string' && title &&
        settings.charBookOverrides?.[title] !== 'include_in_char' &&
        (includeGrouped || !Object.hasOwn(settings.assignments || {}, title)),
    );
    if (candidates.length === 0) return candidates;

    const bindings = buildCharacterBindingIndex({
        characters,
        charLore,
        cachedCharBindings: settings.cachedCharBindings,
        worldNamesSet: new Set(candidates),
        includeExtraCharBooks: true,
        includeEmbeddedNameMatch: true,
    });
    const ambiguous = new Set(findUnboundCharacterNameMatches(candidates, characters, bindings, {
        cachedCharBindings: settings.cachedCharBindings,
    }).map((match) => match.worldName));
    return candidates.filter((title) =>
        !ambiguous.has(title) && !bindings.get(title)?.some((owner) => !owner.orphan),
    );
}

export function findSensitiveImportCandidates({ titles, ...options }) {
    return eligibleNonCharacterTitles({ ...options, titles: titles.filter(isPotentiallySensitiveTitle) });
}

export function planImportedWorldbooks({ settings, titles, ...options }) {
    const config = normalizeImportOrganize(settings.importOrganize, settings.groups);
    const rules = config.rules.map((rule) => ({ groupId: rule.groupId, keyword: titleKey(rule.keyword) }));
    if (!rules.length && !config.sensitiveGroupId) return [];

    const matches = new Map();
    for (const title of titles) {
        if (typeof title !== 'string') continue;
        const key = titleKey(title);
        const custom = rules.find((rule) => key.includes(rule.keyword));
        const groupId = custom?.groupId || (config.sensitiveGroupId && isPotentiallySensitiveTitle(title) ? config.sensitiveGroupId : '');
        if (groupId) matches.set(title, groupId);
    }
    return eligibleNonCharacterTitles({ ...options, settings, titles: [...matches.keys()] })
        .map((title) => ({ title, groupId: matches.get(title) }));
}

export function applyImportedWorldbookPlan(settings, plan) {
    const groups = new Set(settings.groups.map((group) => group.id));
    const rows = plan.filter(({ title, groupId }) =>
        groups.has(groupId) && !Object.hasOwn(settings.assignments, title) && settings.charBookOverrides[title] !== 'include_in_char',
    );
    if (!rows.length) return 0;
    pushUndoSnapshot(settings, { count: rows.length, label: '导入归类' });
    for (const { title, groupId } of rows) {
        Object.defineProperty(settings.assignments, title, { value: groupId, configurable: true, enumerable: true, writable: true });
    }
    return rows.length;
}

export function createWorldbookImportTracker() {
    const pending = new Map();
    return {
        capture(fileNames, knownTitles, now = Date.now()) {
            const known = new Set(knownTitles);
            for (const [title, end] of pending) if (end < now) pending.delete(title);
            for (const name of fileNames) {
                const title = typeof name === 'string' ? name.replace(/\.(?:json|png)$/i, '').trim() : '';
                if (!title || title === name || known.has(title)) continue;
                if (pending.size >= 128) pending.delete(pending.keys().next().value);
                pending.set(title, now + importExpiryMs);
            }
        },
        collect(liveTitles, now = Date.now()) {
            if (!pending.size) return [];
            const live = new Set(liveTitles);
            const imported = [];
            for (const [title, end] of pending) {
                if (end < now) pending.delete(title);
                else if (live.has(title)) {
                    pending.delete(title);
                    imported.push(title);
                }
            }
            return imported;
        },
        clear() { pending.clear(); },
    };
}

/** Cold import arbitration: validate replay support BEFORE swallowing a native
 * event. Preserve a concrete File[] and dispatch at most one replacement event.
 * The loaded protector retains its own normal synchronous capture/bypass path. */
export function createLazyImportInterceptor({ load, peek, enabled, runLoaded, track = () => {}, report = () => {}, runtime = globalThis } = {}) {
    const replayed = new WeakSet();
    let generation = 0;
    let tail = Promise.resolve();
    function invalidate() { generation++; }
    function capture(event, kind) {
        const target = event?.target;
        const files = Array.from(kind === 'drop' ? event?.dataTransfer?.files || [] : target?.files || []);
        if (!target || !files.length || replayed.has(event)) return;
        if (kind === 'world') track(files);
        if (!enabled()) return;
        const run = api => kind === 'world' ? api.world.handleChange(event)
            : kind === 'character' ? api.characterFile.handleInputChange(event) : api.characterFile.handleDrop(event);
        if (peek()) {
            // Critical: invoke immediately, not from a Promise callback, so
            // the existing protector can stop the host's same dispatch.
            try { void Promise.resolve(runLoaded ? runLoaded(peek(), event, kind) : run(peek())).catch(report); } catch (error) { report(error); }
            return;
        }
        let transfer, synthetic;
        try {
            transfer = new runtime.DataTransfer();
            for (const file of files) transfer.items.add(file);
            if (kind === 'drop') {
                synthetic = new runtime.DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer });
                if (synthetic.dataTransfer?.files?.length !== files.length) return;
            } else {
                synthetic = new runtime.Event('change', { bubbles: true });
                // Feature probe prior to suppressing native dispatch.
                target.files = transfer.files;
                if (target.files?.length !== files.length) return;
            }
        } catch { return; } // unsupported WebView: never swallow the event
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        const captured = generation;
        let replayDone = false;
        function replay() {
            if (replayDone) return;
            if (target.isConnected === false) { report(new Error('导入控件已关闭，请重新选择文件')); return; }
            replayDone = true;
            try {
                if (kind !== 'drop') target.files = transfer.files;
                replayed.add(synthetic);
                target.dispatchEvent(synthetic);
            } catch (error) { report(error); }
        }
        const task = async () => {
            let api;
            try { api = await load(); } catch (error) { report(error); replay(); return; }
            if (!api || generation !== captured || !enabled()) { replay(); return; }
            if (target.isConnected === false) { report(new Error('导入控件已关闭，请重新选择文件')); return; }
            if (kind !== 'drop') target.files = transfer.files;
            // Do not dispatch into host until the protector has made its
            // decision. A passthrough is native replay, an intercepted import
            // owns its own forwards/renames (never resend a completed batch).
            const facade = { target, dataTransfer: transfer, preventDefault() {}, stopImmediatePropagation() {} };
            let result;
            try {
                result = await (kind === 'world' ? api.world.handleChange(facade)
                    : kind === 'character' ? api.characterFile.handleInputChange(facade) : api.characterFile.handleDrop(facade));
            } catch (error) {
                // A protector may already have saved files before throwing;
                // avoid duplicate writes. Only a failed module load is replayed.
                report(error);
                return;
            }
            if (!result?.intercepted) replay();
        };
        tail = tail.then(task, task).catch(report);
        return tail;
    }
    return { capture, invalidate };
}
