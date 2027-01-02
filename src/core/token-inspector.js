import { matchesSearchTerms } from './search-match.js';
/**
 * Pure domain logic and lightweight in-memory snapshot store for the on-demand
 * Worldbook Token Inspector panel.
 *
 * Design guarantees:
 * - Zero DOM dependency, zero polling, zero startup preload.
 * - Last-activated snapshot retains ONLY `{ bookName, uid }` references (never entry text).
 * - Token counting strips raw `content` immediately from returned entries so GC can reclaim
 *   worldbook payloads right after counting finishes.
 */

import { charaFileName } from './settings.js';
import { parseOptionalFiniteNumber } from './entries.js';
import { isInternalPluginWorldbook } from './entry-favorites.js';
import { resolveActivePersonaWorldbook, resolveCurrentChatWorldbook } from './bindings.js';

export const MAX_ACTIVATED_SNAPSHOT_ITEMS = 2000;
export const TOKENIZER_CONSECUTIVE_FAILURE_THRESHOLD = 3;
export const PENDING_TURN_SNAPSHOT_TTL_MS = 10 * 60 * 1000;

const CJK_CHAR_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/g;

/** @type {{ recordedAt: number, items: Array<{ bookName: string, uid: string, tokens?: number }>, keys: Set<string>, totalTokens: number | null, isEstimated: boolean } | null} */
let _lastActivatedSnapshot = null;

/** @type {{ total: number, categories: { worldbook: number, preset: number, character: number, persona: number, history: number, other: number }, hasCharacterSplit: boolean, hasPersonaSplit: boolean, isEstimated: boolean, capturedAt: number } | null} */
let _lastPromptSnapshot = null;

/** @type {{ tokens: number, isEstimated: boolean, capturedAt: number } | null} */
let _lastReplySnapshot = null;

// Deferred latest-1-turn raw staging (zero background tokenization while panel is closed).
/** @type {{ entries: Array<{ bookName: string, uid: string, key: string, content: string }>, recordedAt: number, expiresAt: number } | null} */
let _pendingActivatedRaw = null;
/** @type {{ messages: Array<{ role: string, name: string, identifier: string, source: string, content: string }>, capturedAt: number, expiresAt: number } | null} */
let _pendingPromptRaw = null;
/** @type {{ text: string, capturedAt: number, expiresAt: number } | null} */
let _pendingReplyRaw = null;

function purgeExpiredPendingSnapshots(now = Date.now()) {
    if (_pendingActivatedRaw && now > _pendingActivatedRaw.expiresAt) _pendingActivatedRaw = null;
    if (_pendingPromptRaw && now > _pendingPromptRaw.expiresAt) _pendingPromptRaw = null;
    if (_pendingReplyRaw && now > _pendingReplyRaw.expiresAt) _pendingReplyRaw = null;
}

export function stageLastActivatedWorldInfo(rawPayload, now = Date.now()) {
    const tempEntries = extractActivatedEntriesForTempCounting(rawPayload);
    const items = tempEntries.map(({ bookName, uid }) => ({ bookName, uid }));
    const keys = new Set(tempEntries.map((item) => item.key));
    _activatedSeq += 1;
    _pendingActivatedCountPromise = null;
    _lastActivatedSnapshot = { recordedAt: now, items, keys, totalTokens: null, isEstimated: false };
    _pendingActivatedRaw = tempEntries.some((entry) => entry.content.trim().length > 0)
        ? { entries: tempEntries, recordedAt: now, expiresAt: now + PENDING_TURN_SNAPSHOT_TTL_MS }
        : null;
    return { recordedAt: now, count: items.length };
}

export function stageChatCompletionPromptReady(eventData, now = Date.now()) {
    try {
        if (eventData?.dryRun === true) return null;
        const messages = Array.isArray(eventData)
            ? eventData
            : (Array.isArray(eventData?.chat)
                ? eventData.chat
                : (Array.isArray(eventData?.messages) ? eventData.messages : []));
        if (messages.length === 0) return null;
        const slimMessages = messages.map((msg) => ({
            role: typeof msg?.role === 'string' ? msg.role : '',
            name: typeof msg?.name === 'string' ? msg.name : '',
            identifier: typeof msg?.identifier === 'string' ? msg.identifier : '',
            source: typeof msg?.source === 'string' ? msg.source : '',
            content: extractMessageTextForCounting(msg),
        }));
        _promptSeq += 1;
        _lastPromptSnapshot = null;
        _pendingPromptRaw = { messages: slimMessages, capturedAt: now, expiresAt: now + PENDING_TURN_SNAPSHOT_TTL_MS };
        return { count: slimMessages.length, capturedAt: now };
    } catch {
        return null;
    }
}

export function stageMessageReceivedTokens(eventArg, { ctx = null, now = Date.now() } = {}) {
    try {
        let text = '';
        if (typeof eventArg === 'number' && Number.isInteger(eventArg) && Array.isArray(ctx?.chat)) {
            text = extractMessageTextForCounting(ctx.chat[eventArg]);
        } else if (typeof eventArg === 'string') {
            text = eventArg;
        } else if (eventArg && typeof eventArg === 'object') {
            text = extractMessageTextForCounting(eventArg);
        } else if (Array.isArray(ctx?.chat)) {
            for (let i = ctx.chat.length - 1; i >= 0; i -= 1) {
                const msg = ctx.chat[i];
                if (msg && !msg.is_user && !msg.is_system) {
                    text = extractMessageTextForCounting(msg);
                    break;
                }
            }
        }
        _replySeq += 1;
        _lastReplySnapshot = null;
        _pendingReplyRaw = { text, capturedAt: now, expiresAt: now + PENDING_TURN_SNAPSHOT_TTL_MS };
        return { capturedAt: now };
    } catch {
        return null;
    }
}

export function hasPendingLastTurnSnapshots(now = Date.now()) {
    purgeExpiredPendingSnapshots(now);
    return Boolean(_pendingActivatedRaw || _pendingPromptRaw || _pendingReplyRaw);
}

export async function materializePendingLastTurnSnapshots({ ctx = null, now = Date.now() } = {}) {
    purgeExpiredPendingSnapshots(now);
    const pendingAct = _pendingActivatedRaw;
    const pendingPrompt = _pendingPromptRaw;
    const pendingReply = _pendingReplyRaw;
    _pendingActivatedRaw = null;
    _pendingPromptRaw = null;
    _pendingReplyRaw = null;

    if (pendingAct) {
        recordLastActivatedWorldInfo(pendingAct.entries, pendingAct.recordedAt, ctx);
        if (_pendingActivatedCountPromise) {
            try { await _pendingActivatedCountPromise; } catch { /* ignore */ }
        }
    }
    if (pendingPrompt) {
        await captureChatCompletionPromptReady(pendingPrompt.messages, { ctx, now: pendingPrompt.capturedAt });
    }
    if (pendingReply) {
        await captureMessageReceivedTokens(pendingReply.text, { ctx, now: pendingReply.capturedAt });
    }
}

let _activatedSeq = 0;
let _promptSeq = 0;
let _replySeq = 0;
/** @type {Promise<void> | null} */
let _pendingActivatedCountPromise = null;

/**
 * Extract deduplicated `{ bookName, uid }` pairs from a host `WORLD_INFO_ACTIVATED` payload.
 * Never retains entry bodies, titles, or keys.
 *
 * @param {any} rawPayload
 * @returns {Array<{ bookName: string, uid: string }>}
 */
export function extractActivatedWorldInfoRefs(rawPayload) {
    const rawList = Array.isArray(rawPayload)
        ? rawPayload
        : (Array.isArray(rawPayload?.entries)
            ? rawPayload.entries
            : (Array.isArray(rawPayload?.activatedEntries) ? rawPayload.activatedEntries : []));

    const items = [];
    const seen = new Set();
    for (const entry of rawList) {
        if (!entry || typeof entry !== 'object') continue;
        const bookName = String(entry.world ?? entry.bookName ?? entry.book ?? '').trim();
        const rawUid = entry.uid;
        if (!bookName || isInternalPluginWorldbook(bookName) || rawUid === null || rawUid === undefined) continue;
        const uid = String(rawUid).trim();
        if (!uid) continue;
        const key = `${bookName}\0${uid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ bookName, uid });
        if (items.length >= MAX_ACTIVATED_SNAPSHOT_ITEMS) break;
    }
    return items;
}

function extractActivatedEntriesForTempCounting(rawPayload) {
    const rawList = Array.isArray(rawPayload)
        ? rawPayload
        : (Array.isArray(rawPayload?.entries)
            ? rawPayload.entries
            : (Array.isArray(rawPayload?.activatedEntries) ? rawPayload.activatedEntries : []));

    const out = [];
    const seen = new Set();
    for (const entry of rawList) {
        if (!entry || typeof entry !== 'object') continue;
        const bookName = String(entry.world ?? entry.bookName ?? entry.book ?? '').trim();
        const rawUid = entry.uid;
        if (!bookName || isInternalPluginWorldbook(bookName) || rawUid === null || rawUid === undefined) continue;
        const uid = String(rawUid).trim();
        if (!uid) continue;
        const key = `${bookName}\0${uid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ bookName, uid, key, content: typeof entry.content === 'string' ? entry.content : '' });
        if (out.length >= MAX_ACTIVATED_SNAPSHOT_ITEMS) break;
    }
    return out;
}

function createCountRunState(counter) {
    const missing = !counter || counter.mode === 'estimate' || typeof counter.count !== 'function';
    return {
        isEstimated: missing,
        degraded: missing,
        consecutiveFailures: 0,
        failureCount: 0,
        fallbackReason: missing ? (counter?.reason || 'missing-tokenizer') : '',
        warned: false,
    };
}

function noteTokenizerFailure(counter, state, errorKind = 'Error') {
    state.isEstimated = true;
    state.failureCount += 1;
    state.consecutiveFailures += 1;
    state.fallbackReason = 'call-failed';
    if (state.consecutiveFailures >= TOKENIZER_CONSECUTIVE_FAILURE_THRESHOLD) {
        state.degraded = true;
    }
    if (!state.warned && typeof console !== 'undefined' && typeof console.warn === 'function') {
        state.warned = true;
        const mode = String(counter?.mode || 'unknown');
        const reason = state.degraded ? '连续失败达到阈值，后续回退估算' : '单条回退估算';
        try {
            console.warn(`[WorldbookOrganizer] 分词器调用失败 (${mode}/${errorKind})，${reason}`);
        } catch { /* ignore */ }
    }
}

async function countTextWithCounter(text, counter, state) {
    const s = String(text ?? '');
    if (!s.trim()) return 0;
    if (state.degraded || typeof counter?.count !== 'function') {
        state.isEstimated = true;
        if (!state.fallbackReason) state.fallbackReason = 'missing-tokenizer';
        return estimateTokenCountFallback(s);
    }
    try {
        const value = await counter.count(s);
        const num = Number(value);
        if (Number.isFinite(num) && num >= 0) {
            state.consecutiveFailures = 0;
            return Math.round(num);
        }
        noteTokenizerFailure(counter, state, 'InvalidReturn');
        return estimateTokenCountFallback(s);
    } catch (err) {
        noteTokenizerFailure(counter, state, err?.name || 'Error');
        return estimateTokenCountFallback(s);
    }
}

/**
 * Record the latest `WORLD_INFO_ACTIVATED` event snapshot in memory.
 * Calling this replaces the previous snapshot so memory stays strictly bounded.
 * Immediately stores `{ bookName, uid }` refs synchronously; if `ctx` is supplied
 * or entries contain body text, counts numeric tokens asynchronously and discards text.
 *
 * @param {any} rawPayload
 * @param {number} [now=Date.now()]
 * @param {any} [ctx=null]
 * @returns {{ recordedAt: number, count: number }}
 */
export function recordLastActivatedWorldInfo(rawPayload, now = Date.now(), ctx = null) {
    _pendingActivatedRaw = null;
    const seq = ++_activatedSeq;
    const tempEntries = extractActivatedEntriesForTempCounting(rawPayload);
    const items = tempEntries.map(({ bookName, uid }) => ({ bookName, uid }));
    const keys = new Set(tempEntries.map((item) => item.key));
    _lastActivatedSnapshot = { recordedAt: now, items, keys, totalTokens: null, isEstimated: false };

    const hasContent = tempEntries.some((entry) => entry.content.trim().length > 0);
    if ((ctx || hasContent) && tempEntries.length > 0) {
        const counter = resolveTokenCounter(ctx);
        const countState = createCountRunState(counter);
        const work = (async () => {
            try {
                let totalTokens = 0;
                const tokenMap = new Map();
                for (let i = 0; i < tempEntries.length; i += 1) {
                    if (seq !== _activatedSeq) return;
                    const entry = tempEntries[i];
                    const tokens = entry.content.trim()
                        ? await countTextWithCounter(entry.content, counter, countState)
                        : 0;
                    if (seq !== _activatedSeq) return;
                    entry.content = ''; // Drop reference immediately.
                    tokenMap.set(entry.key, tokens);
                    totalTokens += tokens;
                }
                if (seq !== _activatedSeq || !_lastActivatedSnapshot) return;
                _lastActivatedSnapshot = {
                    recordedAt: _lastActivatedSnapshot.recordedAt,
                    items: _lastActivatedSnapshot.items.map((item) => ({
                        bookName: item.bookName,
                        uid: item.uid,
                        tokens: tokenMap.get(`${item.bookName}\0${item.uid}`) ?? 0,
                    })),
                    keys: _lastActivatedSnapshot.keys,
                    totalTokens: hasContent ? totalTokens : null,
                    isEstimated: countState.isEstimated,
                };
            } catch {
                // Silent: never disturb host generation.
            } finally {
                if (_pendingActivatedCountPromise === work) {
                    _pendingActivatedCountPromise = null;
                }
            }
        })();
        _pendingActivatedCountPromise = work;
    }

    return { recordedAt: now, count: items.length };
}

/**
 * Read a defensive copy of the most recent activated-world-info snapshot, or `null` if none recorded yet.
 * @returns {{ recordedAt: number, items: Array<{ bookName: string, uid: string, tokens?: number }>, keys: Set<string>, totalTokens: number | null, isEstimated: boolean } | null}
 */
export function getLastActivatedWorldInfoSnapshot() {
    if (!_lastActivatedSnapshot) return null;
    return {
        recordedAt: _lastActivatedSnapshot.recordedAt,
        items: _lastActivatedSnapshot.items.map((item) => (
            item.tokens !== undefined
                ? { bookName: item.bookName, uid: item.uid, tokens: item.tokens }
                : { bookName: item.bookName, uid: item.uid }
        )),
        keys: new Set(_lastActivatedSnapshot.keys),
        totalTokens: _lastActivatedSnapshot.totalTokens,
        isEstimated: Boolean(_lastActivatedSnapshot.isEstimated),
    };
}

/**
 * Clear the in-memory activated snapshot (e.g. on chat switch or extension disable).
 */
export function clearLastActivatedWorldInfo() {
    _activatedSeq += 1;
    _pendingActivatedCountPromise = null;
    _pendingActivatedRaw = null;
    _lastActivatedSnapshot = null;
}

/**
 * Read a defensive copy of the last prompt category breakdown snapshot (numbers only, zero text).
 * @returns {{ total: number, categories: { worldbook: number, preset: number, character: number, persona: number, history: number, other: number }, hasCharacterSplit: boolean, hasPersonaSplit: boolean, isEstimated: boolean, capturedAt: number } | null}
 */
export function getLastPromptBreakdownSnapshot() {
    if (!_lastPromptSnapshot) return null;
    return {
        total: _lastPromptSnapshot.total,
        categories: { ..._lastPromptSnapshot.categories },
        hasCharacterSplit: Boolean(_lastPromptSnapshot.hasCharacterSplit),
        hasPersonaSplit: Boolean(_lastPromptSnapshot.hasPersonaSplit),
        isEstimated: Boolean(_lastPromptSnapshot.isEstimated),
        capturedAt: _lastPromptSnapshot.capturedAt,
    };
}

/**
 * Read a defensive copy of the last AI reply token count (single number, zero text).
 * @returns {{ tokens: number, isEstimated: boolean, capturedAt: number } | null}
 */
export function getLastReplyTokenSnapshot() {
    if (!_lastReplySnapshot) return null;
    return {
        tokens: _lastReplySnapshot.tokens,
        isEstimated: Boolean(_lastReplySnapshot.isEstimated),
        capturedAt: _lastReplySnapshot.capturedAt,
    };
}

/**
 * Clear all last-turn in-memory token snapshots (activated worldbooks, prompt breakdown, reply count).
 */
export function clearLastTurnTokenSnapshots() {
    _activatedSeq += 1;
    _promptSeq += 1;
    _replySeq += 1;
    _pendingActivatedCountPromise = null;
    _pendingActivatedRaw = null;
    _pendingPromptRaw = null;
    _pendingReplyRaw = null;
    _lastActivatedSnapshot = null;
    _lastPromptSnapshot = null;
    _lastReplySnapshot = null;
}

/**
 * Extract plain text from a prompt message strictly for temporary token counting.
 * Ignores non-text multimodal parts (e.g., base64 images).
 *
 * @param {any} msg
 * @returns {string}
 */
export function extractMessageTextForCounting(msg) {
    if (typeof msg === 'string') return msg;
    if (!msg || typeof msg !== 'object') return '';
    const content = msg.content ?? msg.mes ?? msg.text;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        const parts = [];
        for (const part of content) {
            if (typeof part === 'string') {
                parts.push(part);
            } else if (part && typeof part === 'object' && (part.type === 'text' || typeof part.text === 'string')) {
                parts.push(String(part.text ?? ''));
            }
        }
        return parts.join('\n');
    }
    return '';
}

const CHARACTER_IDENTIFIERS = new Set([
    'chardescription',
    'charpersonality',
    'scenario',
    'dialogueexamples',
    'charbefore',
    'charafter',
    'character',
]);

const PERSONA_IDENTIFIERS = new Set([
    'personadescription',
    'persona',
]);

const PRESET_IDENTIFIERS = new Set([
    'main',
    'nsfw',
    'jailbreak',
    'enhancedefinitions',
    'systemprompt',
    'posthistoryinstructions',
    'bias',
    'impersonate',
    'quietprompt',
]);

const WORLDBOOK_IDENTIFIERS = new Set([
    'worldinfobefore',
    'worldinfoafter',
    'worldinfo',
    'world_info',
]);

/**
 * Classify a single prompt message into one of the 6 billing categories.
 *
 * @param {any} msg
 * @param {number} idx
 * @param {{ firstHistoryIdx?: number, lastHistoryIdx?: number }} [bounds]
 * @returns {{ category: 'worldbook' | 'preset' | 'character' | 'persona' | 'history' | 'other', explicitCharacter: boolean, explicitPersona: boolean }}
 */
export function classifyPromptMessage(msg, idx, { firstHistoryIdx = -1, lastHistoryIdx = -1 } = {}) {
    if (!msg || typeof msg !== 'object') {
        return { category: 'other', explicitCharacter: false, explicitPersona: false };
    }
    const idRaw = String(msg.identifier ?? msg.collectionId ?? '').trim();
    const idLower = idRaw.toLowerCase();
    const srcLower = String(msg.source ?? '').trim().toLowerCase();
    const roleLower = String(msg.role ?? '').trim().toLowerCase();
    const nameLower = String(msg.name ?? '').trim().toLowerCase();

    if (WORLDBOOK_IDENTIFIERS.has(idLower) || /^(?:worldinfo|world_info|wi[_-])/.test(idLower) || srcLower === 'world_info') {
        return { category: 'worldbook', explicitCharacter: false, explicitPersona: false };
    }
    if (PERSONA_IDENTIFIERS.has(idLower) || /^persona(?:$|[_-])/.test(idLower) || srcLower === 'persona') {
        return { category: 'persona', explicitCharacter: false, explicitPersona: true };
    }
    if (CHARACTER_IDENTIFIERS.has(idLower) || /^char(?:$|[_-])/.test(idLower) || srcLower === 'character') {
        return { category: 'character', explicitCharacter: true, explicitPersona: false };
    }
    if (PRESET_IDENTIFIERS.has(idLower) || srcLower === 'preset') {
        return { category: 'preset', explicitCharacter: false, explicitPersona: false };
    }
    if (idLower === 'chathistory' || srcLower === 'chat') {
        return { category: 'history', explicitCharacter: false, explicitPersona: false };
    }
    if (/^(?:extension|depth|author|summary|memory|vector|smart|inject)/.test(idLower) || srcLower === 'extension') {
        return { category: 'other', explicitCharacter: false, explicitPersona: false };
    }

    if (nameLower === 'example_user' || nameLower === 'example_assistant') {
        return { category: 'character', explicitCharacter: true, explicitPersona: false };
    }
    if (roleLower === 'user' || roleLower === 'assistant') {
        return { category: 'history', explicitCharacter: false, explicitPersona: false };
    }
    if (roleLower === 'system' || roleLower === 'developer' || !roleLower) {
        if (firstHistoryIdx >= 0 && lastHistoryIdx >= 0 && idx > firstHistoryIdx && idx < lastHistoryIdx) {
            return { category: 'other', explicitCharacter: false, explicitPersona: false };
        }
        return { category: 'preset', explicitCharacter: false, explicitPersona: false };
    }
    return { category: 'other', explicitCharacter: false, explicitPersona: false };
}

/**
 * Capture a lightweight numeric category breakdown from `CHAT_COMPLETION_PROMPT_READY`.
 * Stores ONLY numeric category counts & metadata — never persists or retains prompt text.
 *
 * @param {any} eventData
 * @param {{ ctx?: any, now?: number }} [opts]
 * @returns {Promise<{ total: number, categories: { worldbook: number, preset: number, character: number, persona: number, history: number, other: number }, hasCharacterSplit: boolean, hasPersonaSplit: boolean, isEstimated: boolean, capturedAt: number } | null>}
 */
export async function captureChatCompletionPromptReady(eventData, { ctx = null, now = Date.now() } = {}) {
    try {
        if (eventData?.dryRun === true) return null;
        const messages = Array.isArray(eventData)
            ? eventData
            : (Array.isArray(eventData?.chat)
                ? eventData.chat
                : (Array.isArray(eventData?.messages) ? eventData.messages : []));
        if (messages.length === 0) return null;

        _pendingPromptRaw = null;
        const seq = ++_promptSeq;
        if (_pendingActivatedCountPromise) {
            try { await _pendingActivatedCountPromise; } catch { /* ignore */ }
            if (seq !== _promptSeq) return null;
        }

        const counter = resolveTokenCounter(ctx);
        const countState = createCountRunState(counter);

        let firstHistoryIdx = -1;
        let lastHistoryIdx = -1;
        for (let i = 0; i < messages.length; i += 1) {
            const m = messages[i];
            const roleLower = String(m?.role ?? '').trim().toLowerCase();
            const nameLower = String(m?.name ?? '').trim().toLowerCase();
            if ((roleLower === 'user' || roleLower === 'assistant') && nameLower !== 'example_user' && nameLower !== 'example_assistant') {
                if (firstHistoryIdx < 0) firstHistoryIdx = i;
                lastHistoryIdx = i;
            }
        }

        const categories = {
            worldbook: 0,
            preset: 0,
            character: 0,
            persona: 0,
            history: 0,
            other: 0,
        };
        let hasCharacterSplit = false;
        let hasPersonaSplit = false;

        for (let i = 0; i < messages.length; i += 1) {
            if (seq !== _promptSeq) return null;
            const msg = messages[i];
            const { category, explicitCharacter, explicitPersona } = classifyPromptMessage(msg, i, { firstHistoryIdx, lastHistoryIdx });
            if (explicitCharacter) hasCharacterSplit = true;
            if (explicitPersona) hasPersonaSplit = true;
            const text = extractMessageTextForCounting(msg);
            const tokens = await countTextWithCounter(text, counter, countState);
            if (seq !== _promptSeq) return null;
            categories[category] += tokens;
        }

        const total = categories.worldbook + categories.preset + categories.character + categories.persona + categories.history + categories.other;

        // Align worldbook category with activated snapshot when prompt messages lack explicit WI identifiers.
        const wiTotal = _lastActivatedSnapshot?.totalTokens;
        if (categories.worldbook === 0 && Number.isFinite(wiTotal) && wiTotal > 0) {
            let remaining = Math.min(Math.round(wiTotal), categories.preset + categories.other + categories.character + categories.persona);
            const aligned = remaining;
            const fromPreset = Math.min(remaining, categories.preset);
            categories.preset -= fromPreset;
            remaining -= fromPreset;
            const fromOther = Math.min(remaining, categories.other);
            categories.other -= fromOther;
            remaining -= fromOther;
            const fromChar = Math.min(remaining, categories.character);
            categories.character -= fromChar;
            remaining -= fromChar;
            const fromPersona = Math.min(remaining, categories.persona);
            categories.persona -= fromPersona;
            categories.worldbook = aligned;
            if (_lastActivatedSnapshot.isEstimated) countState.isEstimated = true;
        }

        if (seq !== _promptSeq) return null;
        _lastPromptSnapshot = {
            total,
            categories,
            hasCharacterSplit,
            hasPersonaSplit,
            isEstimated: countState.isEstimated,
            capturedAt: now,
        };
        return getLastPromptBreakdownSnapshot();
    } catch {
        return null;
    }
}

/**
 * Capture ONLY a single numeric token count from `MESSAGE_RECEIVED`, immediately discarding text.
 *
 * @param {any} eventArg
 * @param {{ ctx?: any, now?: number }} [opts]
 * @returns {Promise<{ tokens: number, isEstimated: boolean, capturedAt: number } | null>}
 */
export async function captureMessageReceivedTokens(eventArg, { ctx = null, now = Date.now() } = {}) {
    try {
        _pendingReplyRaw = null;
        const seq = ++_replySeq;
        let text = '';
        if (typeof eventArg === 'number' && Number.isInteger(eventArg) && Array.isArray(ctx?.chat)) {
            const msg = ctx.chat[eventArg];
            text = extractMessageTextForCounting(msg);
        } else if (typeof eventArg === 'string') {
            text = eventArg;
        } else if (eventArg && typeof eventArg === 'object') {
            text = extractMessageTextForCounting(eventArg);
        } else if (Array.isArray(ctx?.chat)) {
            for (let i = ctx.chat.length - 1; i >= 0; i -= 1) {
                const msg = ctx.chat[i];
                if (msg && !msg.is_user && !msg.is_system) {
                    text = extractMessageTextForCounting(msg);
                    break;
                }
            }
        }

        const counter = resolveTokenCounter(ctx);
        const countState = createCountRunState(counter);
        const tokens = await countTextWithCounter(text, counter, countState);
        text = ''; // Drop reference immediately.

        if (seq !== _replySeq) return null;
        _lastReplySnapshot = {
            tokens,
            isEstimated: countState.isEstimated,
            capturedAt: now,
        };
        return getLastReplyTokenSnapshot();
    } catch {
        return null;
    }
}

/**
 * Lightweight local token estimate used only when no host tokenizer is available or it fails.
 * @param {string | null | undefined} text
 * @returns {number}
 */
export function estimateTokenCountFallback(text) {
    const s = String(text ?? '');
    if (!s.trim()) return 0;
    const cjkMatches = s.match(CJK_CHAR_RE);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    const otherCount = Math.max(0, s.length - cjkCount);
    return Math.max(1, Math.ceil(cjkCount * 0.75 + otherCount / 3.8));
}

/**
 * Resolve the best available tokenizer from the SillyTavern / TauriTavern context,
 * optional `/scripts/tokenizers.js` module, or global scope.
 *
 * @param {any} ctx
 * @param {{ tokenizersModule?: any, globalScope?: any }} [opts]
 * @returns {{ mode: 'async' | 'sync' | 'estimate', source: 'ctx' | 'module' | 'global' | 'fallback', reason?: string, count: (text: string) => number | Promise<number> }}
 */
export function resolveTokenCounter(ctx, { tokenizersModule = null, globalScope = null } = {}) {
    if (typeof ctx?.getTokenCountAsync === 'function') {
        return {
            mode: 'async',
            source: 'ctx',
            count: (text) => ctx.getTokenCountAsync(text),
        };
    }
    if (typeof ctx?.getTokenCount === 'function') {
        return {
            mode: 'sync',
            source: 'ctx',
            count: (text) => ctx.getTokenCount(text),
        };
    }
    if (typeof tokenizersModule?.getTokenCountAsync === 'function') {
        return {
            mode: 'async',
            source: 'module',
            count: (text) => tokenizersModule.getTokenCountAsync(text),
        };
    }
    if (typeof tokenizersModule?.getTokenCount === 'function') {
        return {
            mode: 'sync',
            source: 'module',
            count: (text) => tokenizersModule.getTokenCount(text),
        };
    }
    const g = globalScope ?? globalThis;
    if (typeof g?.getTokenCountAsync === 'function') {
        return {
            mode: 'async',
            source: 'global',
            count: (text) => g.getTokenCountAsync(text),
        };
    }
    if (typeof g?.getTokenCount === 'function') {
        return {
            mode: 'sync',
            source: 'global',
            count: (text) => g.getTokenCount(text),
        };
    }
    return {
        mode: 'estimate',
        source: 'fallback',
        reason: 'missing-tokenizer',
        count: (text) => estimateTokenCountFallback(text),
    };
}

/**
 * Format a concise tooltip explaining which tokenizer mode is active or why estimation is used.
 * @param {{ mode?: string, fallbackReason?: string }} [status]
 * @returns {string}
 */
export function formatTokenizerStatusTitle({ mode = 'estimate', fallbackReason = '' } = {}) {
    if (fallbackReason === 'call-failed') {
        return '宿主分词器调用失败，已回退估算';
    }
    if (mode === 'async' || mode === 'sync') {
        return `已同步酒馆分词器（${mode}）`;
    }
    return '未检测到宿主分词器';
}

/**
 * Extract raw entry descriptors (including `content` strictly for temporary token counting)
 * sorted in SillyTavern's native display order.
 *
 * @param {any} payload
 * @returns {Array<{ uid: string, title: string, constant: boolean, disabled: boolean, order: number, displayIndex: number, originalIndex: number, content: string }>}
 */
export function extractRawEntriesForTokenCount(payload) {
    const entriesObj = payload?.entries;
    if (!entriesObj || typeof entriesObj !== 'object') return [];

    const dispVal = (e, fallback) =>
        parseOptionalFiniteNumber(e?.displayIndex)
        ?? parseOptionalFiniteNumber(e?.extensions?.display_index)
        ?? parseOptionalFiniteNumber(e?.order)
        ?? parseOptionalFiniteNumber(e?.uid)
        ?? fallback;

    const list = Object.entries(entriesObj)
        .filter(([, e]) => e && typeof e === 'object')
        .map(([key, e], idx) => {
            const keys = Array.isArray(e.key)
                ? e.key.map((k) => String(k ?? '').trim()).filter(Boolean)
                : [];
            const uid = String(e.uid ?? key).trim();
            const title = String(e.comment || '').trim() || keys.slice(0, 2).join(' / ') || `条目 #${idx + 1}`;
            const order = parseOptionalFiniteNumber(e.order) ?? 100;
            const displayIndex = dispVal(e, idx);
            return {
                uid,
                title,
                constant: Boolean(e.constant),
                disabled: Boolean(e.disable),
                order,
                displayIndex,
                content: String(e.content ?? ''),
            };
        })
        .sort((a, b) => a.displayIndex - b.displayIndex || a.order - b.order || a.uid.localeCompare(b.uid));

    return list.map((entry, idx) => ({ ...entry, originalIndex: idx }));
}

function defaultYield() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Count tokens for a list of raw entries in abortable, main-thread-yielding batches.
 * Immediately drops `content` from returned descriptors so large bodies are eligible for GC.
 *
 * @param {Array<{ uid: string, title: string, constant: boolean, disabled: boolean, order: number, displayIndex: number, originalIndex: number, content: string }>} rawEntries
 * @param {{ counter?: { mode?: string, count: (text: string) => number | Promise<number> }, signal?: AbortSignal | null, batchSize?: number, yieldFn?: () => Promise<void>, onProgress?: (done: number, total: number) => void }} [opts]
 * @returns {Promise<{ aborted: boolean, isEstimated: boolean, entries: Array<{ uid: string, title: string, constant: boolean, disabled: boolean, tokens: number, order: number, displayIndex: number, originalIndex: number }> }>}
 */
export async function countEntriesTokensBatched(rawEntries, {
    counter = { mode: 'estimate', count: estimateTokenCountFallback },
    signal = null,
    batchSize = 16,
    yieldFn = defaultYield,
    onProgress = null,
} = {}) {
    const list = Array.isArray(rawEntries) ? rawEntries : [];
    const safeBatchSize = Math.max(1, Number(batchSize) || 16);
    const out = [];
    const countState = createCountRunState(counter);

    for (let i = 0; i < list.length; i += 1) {
        if (signal?.aborted) {
            return {
                aborted: true,
                isEstimated: countState.isEstimated,
                fallbackReason: countState.fallbackReason,
                failureCount: countState.failureCount,
                entries: [],
            };
        }
        const raw = list[i];
        const text = String(raw?.content ?? '');
        let tokens = 0;
        if (text.trim()) {
            if (countState.degraded || typeof counter?.count !== 'function') {
                tokens = estimateTokenCountFallback(text);
                countState.isEstimated = true;
                if (!countState.fallbackReason) countState.fallbackReason = 'missing-tokenizer';
            } else {
                try {
                    const value = await counter.count(text);
                    if (signal?.aborted) {
                        return {
                            aborted: true,
                            isEstimated: countState.isEstimated,
                            fallbackReason: countState.fallbackReason,
                            failureCount: countState.failureCount,
                            entries: [],
                        };
                    }
                    const num = Number(value);
                    if (Number.isFinite(num) && num >= 0) {
                        countState.consecutiveFailures = 0;
                        tokens = Math.round(num);
                    } else {
                        noteTokenizerFailure(counter, countState, 'InvalidReturn');
                        tokens = estimateTokenCountFallback(text);
                    }
                } catch (err) {
                    if (signal?.aborted) {
                        return {
                            aborted: true,
                            isEstimated: countState.isEstimated,
                            fallbackReason: countState.fallbackReason,
                            failureCount: countState.failureCount,
                            entries: [],
                        };
                    }
                    noteTokenizerFailure(counter, countState, err?.name || 'Error');
                    tokens = estimateTokenCountFallback(text);
                }
            }
        }
        out.push({
            uid: raw.uid,
            title: raw.title,
            constant: Boolean(raw.constant),
            disabled: Boolean(raw.disabled),
            tokens,
            order: raw.order,
            displayIndex: raw.displayIndex,
            originalIndex: raw.originalIndex,
        });

        const done = i + 1;
        if (done % safeBatchSize === 0 && done < list.length) {
            onProgress?.(done, list.length);
            await yieldFn();
            if (signal?.aborted) {
                return {
                    aborted: true,
                    isEstimated: countState.isEstimated,
                    fallbackReason: countState.fallbackReason,
                    failureCount: countState.failureCount,
                    entries: [],
                };
            }
        }
    }

    onProgress?.(list.length, list.length);
    return {
        aborted: false,
        isEstimated: countState.isEstimated,
        fallbackReason: countState.fallbackReason,
        failureCount: countState.failureCount,
        entries: out,
    };
}

/**
 * Build a deterministic context fingerprint for the active chat/group/character/persona/chat-world
 * so in-flight async token counting results can be discarded immediately if context switches.
 *
 * @param {any} ctx
 * @param {Record<string, any> | null} [powerUserSettings=null]
 * @returns {string}
 */
export function buildTokenContextKey(ctx = null, powerUserSettings = null) {
    const groupId = String(ctx?.groupId ?? '').trim();
    const chatId = String(ctx?.chatId ?? ctx?.chat_id ?? '').trim();
    const charId = ctx?.characterId === undefined || ctx?.characterId === null ? '' : String(ctx.characterId).trim();
    const charAvatar = !groupId && charId !== ''
        ? String(ctx?.characters?.[Number(charId)]?.avatar ?? '').trim()
        : '';
    const chatMeta = ctx?.chatMetadata || ctx?.chat_metadata || null;
    const userAvatar = String(chatMeta?.persona || ctx?.userAvatar || '').trim();
    const personaWorld = resolveActivePersonaWorldbook({ powerUserSettings, userAvatar, chatMetadata: chatMeta });
    const chatWorld = resolveCurrentChatWorldbook({ chatMetadata: chatMeta });
    return JSON.stringify([groupId, chatId, charId, charAvatar, userAvatar, personaWorld, chatWorld]);
}

/**
 * Collect all worldbooks currently mounted for the active context:
 * active global books + current chat character(s) primary/extra bindings
 * + active User Persona binding + active Chat binding.
 * Keeps `isGlobal`, `isCharPrimary`, `isCharExtra`, `isPersona`, and `isChat`
 * as five strictly independent flags while deduplicating by worldbook name.
 * Never merges non-current personas from `persona_descriptions` in group chats.
 *
 * @param {{ globalBooks?: Iterable<string>, currentCharacter?: any, currentCharacters?: Array<any>, charLore?: Array<any>, cachedCharBindings?: Record<string, any>, bindingMap?: Map<string, Array<{ avatar: string, charName?: string, source: string, orphan?: boolean }>> | null, worldNamesSet?: Set<string> | null, personaWorld?: string, chatWorld?: string, powerUserSettings?: Record<string, any> | null, userAvatar?: string, chatMetadata?: Record<string, any> | null }} [opts]
 * @returns {Array<{ name: string, isGlobal: boolean, isCharPrimary: boolean, isCharExtra: boolean, isPersona: boolean, isChat: boolean, charName: string, charAvatar: string, globalActive: boolean, mountedActive: boolean, originalIndex: number }>}
 */
export function collectMountedWorldbooks({
    globalBooks = [],
    currentCharacter = null,
    currentCharacters = null,
    charLore = [],
    cachedCharBindings = {},
    bindingMap = null,
    worldNamesSet = null,
    personaWorld = '',
    chatWorld = '',
    powerUserSettings = null,
    userAvatar = '',
    chatMetadata = null,
} = {}) {
    const hasFilterSet = worldNamesSet instanceof Set && worldNamesSet.size > 0;
    const worldNameByLower = new Map();
    if (hasFilterSet) {
        for (const n of worldNamesSet) {
            const clean = String(n ?? '').trim();
            if (clean && !worldNameByLower.has(clean.toLowerCase())) {
                worldNameByLower.set(clean.toLowerCase(), clean);
            }
        }
    }

    const byName = new Map();
    const byLower = new Map();

    const ensureRecord = (rawName) => {
        const clean = String(rawName ?? '').trim();
        if (!clean || isInternalPluginWorldbook(clean)) return null;
        const lower = clean.toLowerCase();
        let name = clean;
        if (hasFilterSet) {
            if (worldNamesSet.has(clean)) {
                name = clean;
            } else if (worldNameByLower.has(lower)) {
                name = worldNameByLower.get(lower);
            } else {
                return null;
            }
        } else if (byLower.has(lower)) {
            return byLower.get(lower);
        }
        let rec = byName.get(name) || byLower.get(lower);
        if (!rec) {
            rec = {
                name,
                isGlobal: false,
                isCharPrimary: false,
                isCharExtra: false,
                isPersona: false,
                isChat: false,
                charName: '',
                charAvatar: '',
                globalActive: false,
                mountedActive: true,
                originalIndex: byName.size,
            };
            byName.set(name, rec);
            byLower.set(lower, rec);
        }
        return rec;
    };

    for (const book of globalBooks || []) {
        const rec = ensureRecord(book);
        if (rec) {
            rec.isGlobal = true;
            rec.globalActive = true;
        }
    }

    const activeChars = [];
    const seenAvatars = new Set();
    const sourceChars = Array.isArray(currentCharacters) && currentCharacters.length > 0
        ? currentCharacters
        : (currentCharacter ? [currentCharacter] : []);

    for (const ch of sourceChars) {
        if (!ch || typeof ch !== 'object') continue;
        const avatar = String(ch.avatar ?? '').trim();
        if (!avatar) continue;
        const avatarLower = avatar.toLowerCase();
        if (seenAvatars.has(avatarLower)) continue;
        seenAvatars.add(avatarLower);
        const charName = String(ch.name || ch?.data?.name || charaFileName(avatar) || '').trim();
        activeChars.push({
            ch,
            avatar,
            avatarLower,
            avatarStem: charaFileName(avatar).toLowerCase(),
            charName,
            charNameLower: charName.toLowerCase(),
        });
    }

    const loreList = Array.isArray(charLore) ? charLore : [];
    for (const info of activeChars) {
        const { ch, avatar, avatarLower, avatarStem, charName, charNameLower } = info;
        const primary = String(
            ch?.data?.extensions?.world
            || cachedCharBindings?.[avatar]?.primary
            || '',
        ).trim();
        if (primary) {
            const rec = ensureRecord(primary);
            if (rec) {
                rec.isCharPrimary = true;
                if (!rec.charName) rec.charName = charName;
                if (!rec.charAvatar) rec.charAvatar = avatar;
            }
        }

        for (const item of loreList) {
            if (!item || typeof item !== 'object') continue;
            const candidates = [item.name, item.avatar]
                .filter((v) => typeof v === 'string' && v.trim())
                .map((v) => v.trim());
            const matches = candidates.some((c) => {
                const cLower = c.toLowerCase();
                const cStem = charaFileName(c).toLowerCase();
                return cLower === avatarLower
                    || cStem === avatarStem
                    || (Boolean(charNameLower) && cLower === charNameLower);
            });
            if (!matches) continue;
            for (const extra of Array.isArray(item.extraBooks) ? item.extraBooks : []) {
                const rec = ensureRecord(extra);
                if (rec) {
                    rec.isCharExtra = true;
                    if (!rec.charName) rec.charName = charName;
                    if (!rec.charAvatar) rec.charAvatar = avatar;
                }
            }
        }
    }

    // Cross-enrich from live bindingMap so any primary/extra binding already resolved by core
    // classification is never missed due to shallow cards or differing avatar/key casing.
    if (bindingMap && typeof bindingMap.entries === 'function' && activeChars.length > 0) {
        const infoByAvatarLower = new Map(activeChars.map((info) => [info.avatarLower, info]));
        for (const [worldName, owners] of bindingMap.entries()) {
            if (!Array.isArray(owners)) continue;
            for (const owner of owners) {
                if (!owner || owner.orphan) continue;
                const ownerAvatar = String(owner.avatar ?? '').trim();
                const matched = ownerAvatar ? infoByAvatarLower.get(ownerAvatar.toLowerCase()) : null;
                if (!matched) continue;
                if (owner.source !== 'primary' && owner.source !== 'extra') continue;
                const rec = ensureRecord(worldName);
                if (!rec) continue;
                if (owner.source === 'primary') rec.isCharPrimary = true;
                else if (owner.source === 'extra') rec.isCharExtra = true;
                if (!rec.charName) rec.charName = owner.charName || matched.charName;
                if (!rec.charAvatar) rec.charAvatar = matched.avatar;
            }
        }
    }

    const resolvedPersonaWorld = String(personaWorld || '').trim()
        || resolveActivePersonaWorldbook({ powerUserSettings, userAvatar, chatMetadata });
    if (resolvedPersonaWorld) {
        const rec = ensureRecord(resolvedPersonaWorld);
        if (rec) rec.isPersona = true;
    }

    const resolvedChatWorld = String(chatWorld || '').trim()
        || resolveCurrentChatWorldbook({ chatMetadata });
    if (resolvedChatWorld) {
        const rec = ensureRecord(resolvedChatWorld);
        if (rec) rec.isChat = true;
    }

    return [...byName.values()];
}

/**
 * Summarize token distribution for one book's entries.
 * Disabled entries are strictly excluded from blue/green/enabled token totals.
 *
 * @param {Array<{ uid: string, constant?: boolean, disabled?: boolean, tokens?: number }>} entries
 * @param {{ hitUids?: Set<string> | null }} [opts]
 */
export function summarizeBookEntries(entries, { hitUids = null } = {}) {
    const scopeSet = hitUids instanceof Set ? hitUids : null;
    let totalEntries = 0;
    let enabledCount = 0;
    let disabledCount = 0;
    let blueCount = 0;
    let greenCount = 0;
    let blueTokens = 0;
    let greenTokens = 0;
    let disabledTokens = 0;

    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry) continue;
        if (scopeSet && !scopeSet.has(String(entry.uid))) continue;
        totalEntries += 1;
        const tokens = Math.max(0, Number(entry.tokens) || 0);
        if (entry.disabled) {
            disabledCount += 1;
            disabledTokens += tokens;
            continue;
        }
        enabledCount += 1;
        if (entry.constant) {
            blueCount += 1;
            blueTokens += tokens;
        } else {
            greenCount += 1;
            greenTokens += tokens;
        }
    }

    return {
        totalEntries,
        enabledCount,
        disabledCount,
        blueCount,
        greenCount,
        blueTokens,
        greenTokens,
        enabledTokens: blueTokens + greenTokens,
        disabledTokens,
    };
}

/**
 * Aggregate top-level token metrics across all inspected books.
 *
 * @param {Array<{ mountedActive?: boolean, isEstimated?: boolean, summary?: ReturnType<typeof summarizeBookEntries>, entries?: Array<any> }>} books
 * @param {{ mode?: 'preview' | 'last-hit' }} [opts]
 */
export function summarizeAllBooks(books, { mode = 'preview' } = {}) {
    const list = Array.isArray(books) ? books : [];
    let activeBookCount = 0;
    let enabledEntryCount = 0;
    let blueCount = 0;
    let greenCount = 0;
    let blueTokens = 0;
    let greenTokens = 0;
    let isEstimated = false;

    for (const book of list) {
        if (!book) continue;
        if (book.isEstimated) isEstimated = true;
        if (mode !== 'last-hit' && book.mountedActive === false) continue;
        activeBookCount += 1;
        const s = book.summary || summarizeBookEntries(book.entries || []);
        enabledEntryCount += s.enabledCount;
        blueCount += s.blueCount;
        greenCount += s.greenCount;
        blueTokens += s.blueTokens;
        greenTokens += s.greenTokens;
    }

    return {
        activeBookCount,
        totalBookCount: list.length,
        enabledEntryCount,
        blueCount,
        greenCount,
        blueTokens,
        greenTokens,
        totalTokens: blueTokens + greenTokens,
        isEstimated,
    };
}

/**
 * Filter and sort inspected worldbooks & their entries without mutating source objects.
 *
 * @param {Array<any>} books
 * @param {{ query?: string, lightFilter?: 'all' | 'blue' | 'green', sortBy?: 'tokens-desc' | 'original', showDisabled?: boolean, keepVisibleKeys?: Set<string> | null, mode?: 'preview' | 'last-hit' }} [opts]
 */
export function filterAndSortInspectorBooks(books, {
    query = '',
    lightFilter = 'all',
    sortBy = 'tokens-desc',
    showDisabled = false,
    keepVisibleKeys = null,
    mode = 'preview',
} = {}) {
    const q = String(query ?? '').trim().toLowerCase();
    const keptSet = keepVisibleKeys instanceof Set ? keepVisibleKeys : null;
    const out = [];

    for (const book of Array.isArray(books) ? books : []) {
        if (!book) continue;
        const bookHaystack = `${book.name ?? ''} ${book.displayTitle ?? ''}`;
        const bookMatchesQuery = !q || matchesSearchTerms(bookHaystack, q);

        const filteredEntries = [];
        for (const entry of Array.isArray(book.entries) ? book.entries : []) {
            if (!entry) continue;
            if (lightFilter === 'blue' && !entry.constant) continue;
            if (lightFilter === 'green' && entry.constant) continue;
            const entryKey = `${book.name}\0${entry.uid}`;
            if (entry.disabled && !showDisabled && !keptSet?.has(entryKey)) continue;
            if (!bookMatchesQuery) {
                const entryHaystack = `${entry.title ?? ''} ${Array.isArray(entry.keys) ? entry.keys.join(' ') : ''}`;
                if (!matchesSearchTerms(entryHaystack, q)) continue;
            }
            filteredEntries.push(entry);
        }

        if (q && !bookMatchesQuery && filteredEntries.length === 0) continue;

        filteredEntries.sort((a, b) => {
            if (sortBy === 'original') {
                return (a.originalIndex ?? 0) - (b.originalIndex ?? 0);
            }
            return ((b.tokens ?? 0) - (a.tokens ?? 0)) || ((a.originalIndex ?? 0) - (b.originalIndex ?? 0));
        });

        const summary = book.summary || summarizeBookEntries(book.entries || []);
        out.push({
            book,
            summary,
            entries: filteredEntries,
        });
    }

    out.sort((a, b) => {
        if (sortBy === 'original') {
            return (a.book.originalIndex ?? 0) - (b.book.originalIndex ?? 0);
        }
        const aTokens = mode === 'last-hit' || a.book.mountedActive !== false ? a.summary.enabledTokens : -1;
        const bTokens = mode === 'last-hit' || b.book.mountedActive !== false ? b.summary.enabledTokens : -1;
        return (bTokens - aTokens) || ((a.book.originalIndex ?? 0) - (b.book.originalIndex ?? 0));
    });

    return out;
}

const PRESET_MARKER_IDENTIFIERS = new Set([
    'chathistory',
    'worldinfobefore',
    'worldinfoafter',
    'chardescription',
    'charpersonality',
    'scenario',
    'personadescription',
    'dialogueexamples',
]);

function resolveActivePresetOrderBucket(presetData) {
    if (!presetData || typeof presetData !== 'object' || !Array.isArray(presetData.prompt_order)) {
        return null;
    }
    const orderList = presetData.prompt_order;
    const lastBucket = orderList.length > 0 ? orderList[orderList.length - 1] : null;
    const bucket = orderList.find((b) => b && Number(b.character_id) === 100001)
        || orderList.find((b) => b && Number(b.character_id) === 100000)
        || (lastBucket && typeof lastBucket === 'object' && !Array.isArray(lastBucket) ? lastBucket : null);
    return bucket && Array.isArray(bucket.order) ? bucket : null;
}

/**
 * Count tokens for enabled, non-marker prompt entries in the active preset.
 * Counts each prompt body individually without concatenating or retaining prompt text.
 *
 * @param {any} presetData
 * @param {{ counter?: { mode?: string, count: (text: string) => number | Promise<number> } | null, signal?: AbortSignal | null, batchSize?: number, yieldFn?: () => Promise<void> }} [opts]
 * @returns {Promise<{ tokens: number, entryCount: number, isEstimated: boolean, aborted: boolean }>}
 */
export async function countActivePresetTokens(presetData, {
    counter = null,
    signal = null,
    batchSize = 20,
    yieldFn = defaultYield,
} = {}) {
    if (signal?.aborted) {
        return { tokens: 0, entryCount: 0, isEstimated: false, aborted: true };
    }
    if (!presetData || typeof presetData !== 'object' || !Array.isArray(presetData.prompts)) {
        return { tokens: 0, entryCount: 0, isEstimated: false, aborted: false };
    }

    const activeCounter = counter && typeof counter.count === 'function'
        ? counter
        : { mode: 'estimate', reason: 'missing-tokenizer', count: estimateTokenCountFallback };
    const countState = createCountRunState(activeCounter);
    const safeBatchSize = Math.max(1, Number(batchSize) || 20);

    const byId = new Map();
    for (const p of presetData.prompts) {
        if (!p || typeof p !== 'object') continue;
        const id = String(p.identifier ?? '').trim();
        if (!id || byId.has(id)) continue;
        byId.set(id, p);
    }

    const activePrompts = [];
    const seen = new Set();
    const bucket = resolveActivePresetOrderBucket(presetData);
    if (bucket) {
        for (const item of bucket.order) {
            const id = String(item?.identifier ?? '').trim();
            if (!id || seen.has(id)) continue;
            const p = byId.get(id);
            if (!p) continue;
            const enabled = item.enabled !== undefined ? Boolean(item.enabled) : (p.enabled !== false);
            if (!enabled) continue;
            if (Boolean(p.marker) || PRESET_MARKER_IDENTIFIERS.has(id.toLowerCase())) continue;
            seen.add(id);
            activePrompts.push(p);
        }
    } else {
        for (const p of presetData.prompts) {
            if (!p || typeof p !== 'object') continue;
            const id = String(p.identifier ?? '').trim();
            if (id && seen.has(id)) continue;
            if (p.enabled === false) continue;
            if (Boolean(p.marker) || (id && PRESET_MARKER_IDENTIFIERS.has(id.toLowerCase()))) continue;
            if (id) seen.add(id);
            activePrompts.push(p);
        }
    }

    let tokens = 0;
    let entryCount = 0;
    for (let i = 0; i < activePrompts.length; i += 1) {
        if (signal?.aborted) {
            return { tokens: 0, entryCount: 0, isEstimated: false, aborted: true };
        }
        const rawContent = activePrompts[i]?.content;
        const text = typeof rawContent === 'string' ? rawContent : '';
        if (text.trim()) {
            const count = await countTextWithCounter(text, activeCounter, countState);
            if (signal?.aborted) {
                return { tokens: 0, entryCount: 0, isEstimated: false, aborted: true };
            }
            tokens += count;
            entryCount += 1;
        }
        const done = i + 1;
        if (activeCounter.mode !== 'estimate' && done % safeBatchSize === 0 && done < activePrompts.length) {
            await yieldFn();
            if (signal?.aborted) {
                return { tokens: 0, entryCount: 0, isEstimated: false, aborted: true };
            }
        }
    }

    return {
        tokens,
        entryCount,
        isEstimated: Boolean(countState.isEstimated && tokens > 0),
        fallbackReason: countState.fallbackReason,
        aborted: false,
    };
}

const CHARACTER_COUNT_FIELDS = [
    'description',
    'personality',
    'scenario',
    'mes_example',
    'system_prompt',
    'post_history_instructions',
];

/**
 * Count tokens for the active character card fields and active User Persona.
 * Counts each non-empty field individually without concatenating or retaining text.
 *
 * @param {{ currentCharacters?: Array<any>, powerUserSettings?: Record<string, any> | null, userAvatar?: string }} [sources]
 * @param {{ counter?: { mode?: string, count: (text: string) => number | Promise<number> } | null, signal?: AbortSignal | null }} [opts]
 * @returns {Promise<{ tokens: number, charTokens: number, personaTokens: number, isEstimated: boolean, aborted: boolean }>}
 */
export async function countCharacterAndPersonaTokens({
    currentCharacters = [],
    powerUserSettings = null,
    userAvatar = '',
} = {}, {
    counter = null,
    signal = null,
} = {}) {
    if (signal?.aborted) {
        return { tokens: 0, charTokens: 0, personaTokens: 0, isEstimated: false, aborted: true };
    }

    const activeCounter = counter && typeof counter.count === 'function'
        ? counter
        : { mode: 'estimate', reason: 'missing-tokenizer', count: estimateTokenCountFallback };
    const countState = createCountRunState(activeCounter);

    let charTokens = 0;
    const chars = Array.isArray(currentCharacters) ? currentCharacters : [];
    for (const ch of chars) {
        if (!ch || typeof ch !== 'object') continue;
        for (const field of CHARACTER_COUNT_FIELDS) {
            if (signal?.aborted) {
                return { tokens: 0, charTokens: 0, personaTokens: 0, isEstimated: false, aborted: true };
            }
            const fromData = typeof ch?.data?.[field] === 'string' ? ch.data[field] : '';
            const fromTop = typeof ch?.[field] === 'string' ? ch[field] : '';
            const value = fromData.trim() ? fromData : fromTop;
            if (!value.trim()) continue;
            const count = await countTextWithCounter(value, activeCounter, countState);
            if (signal?.aborted) {
                return { tokens: 0, charTokens: 0, personaTokens: 0, isEstimated: false, aborted: true };
            }
            charTokens += count;
        }
    }

    let personaTokens = 0;
    let personaText = typeof powerUserSettings?.persona_description === 'string'
        ? powerUserSettings.persona_description
        : '';
    if (!personaText.trim() && userAvatar) {
        const mapped = powerUserSettings?.persona_descriptions?.[userAvatar];
        if (typeof mapped === 'string') {
            personaText = mapped;
        } else if (mapped && typeof mapped === 'object' && typeof mapped.description === 'string') {
            personaText = mapped.description;
        }
    }
    if (personaText.trim()) {
        if (signal?.aborted) {
            return { tokens: 0, charTokens: 0, personaTokens: 0, isEstimated: false, aborted: true };
        }
        personaTokens = await countTextWithCounter(personaText, activeCounter, countState);
        if (signal?.aborted) {
            return { tokens: 0, charTokens: 0, personaTokens: 0, isEstimated: false, aborted: true };
        }
    }

    const tokens = charTokens + personaTokens;
    return {
        tokens,
        charTokens,
        personaTokens,
        isEstimated: Boolean(countState.isEstimated && tokens > 0),
        fallbackReason: countState.fallbackReason,
        aborted: false,
    };
}

/**
 * Fast synchronous token estimator for current chat history messages.
 * Skips system messages and never concatenates chat history into a single string.
 *
 * @param {Array<any> | null | undefined} chat
 * @returns {{ tokens: number, messageCount: number, isEstimated: boolean }}
 */
export function estimateChatHistoryTokens(chat) {
    if (!Array.isArray(chat) || chat.length === 0) {
        return { tokens: 0, messageCount: 0, isEstimated: false };
    }
    let tokens = 0;
    let messageCount = 0;
    for (const msg of chat) {
        if (!msg || typeof msg !== 'object' || msg.is_system === true) continue;
        const text = extractMessageTextForCounting(msg);
        if (!text.trim()) continue;
        tokens += estimateTokenCountFallback(text);
        messageCount += 1;
    }
    return {
        tokens,
        messageCount,
        isEstimated: tokens > 0,
    };
}

/**
 * Build the normalized numeric category breakdown for the「当前生效预览」summary card.
 * Always keeps `sum(categories) === total`.
 *
 * @param {{ worldbookTokens?: number, presetTokens?: number, characterTokens?: number, personaTokens?: number, historyTokens?: number, isEstimated?: boolean }} [input]
 * @returns {{ total: number, categories: { worldbook: number, preset: number, character: number, persona: number, history: number }, isEstimated: boolean }}
 */
export function buildPreviewBreakdown({
    worldbookTokens = 0,
    presetTokens = 0,
    characterTokens = 0,
    personaTokens = 0,
    historyTokens = 0,
    isEstimated = true,
} = {}) {
    const worldbook = Math.max(0, Math.round(Number(worldbookTokens) || 0));
    const preset = Math.max(0, Math.round(Number(presetTokens) || 0));
    const character = Math.max(0, Math.round(Number(characterTokens) || 0));
    const persona = Math.max(0, Math.round(Number(personaTokens) || 0));
    const history = Math.max(0, Math.round(Number(historyTokens) || 0));
    return {
        total: worldbook + preset + character + persona + history,
        categories: {
            worldbook,
            preset,
            character,
            persona,
            history,
        },
        isEstimated: Boolean(isEstimated),
    };
}
