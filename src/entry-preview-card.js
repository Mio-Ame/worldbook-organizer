/**
 * Shared lazy entry preview card component (R21-32).
 *
 * Contract:
 * - Accepts only `recordId`, `loadText(recordId, signal)`, action capabilities, and `dispose()`.
 * - Default collapsed state displays only a bounded plain-text summary.
 * - Expanding triggers `loadText(recordId, signal)` lazily and renders text safely via `textContent`.
 * - Calling `dispose()` (e.g. from modal `onCleanup`) immediately aborts all in-flight reads and detaches listeners.
 */

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function formatBoundedSummary(text, maxLen = 140) {
    const collapsed = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!collapsed) return '';
    if (collapsed.length <= maxLen) return collapsed;
    return `${collapsed.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function renderEntryPreviewCardHtml({
    recordId,
    title = '（无标题）',
    subtitle = '',
    badges = [],
    summary = '',
    actions = [],
    extraControlsHtml = '',
    expandLabel = '查看全文',
    className = '',
} = {}) {
    const id = String(recordId ?? '');
    const safeId = escapeHtml(id);
    const badgeHtml = Array.isArray(badges) && badges.length
        ? `<span class="wbo-epc-badges">${badges.map((b) => `<small class="wbo-epc-badge">${escapeHtml(b)}</small>`).join('')}</span>`
        : '';
    const bounded = formatBoundedSummary(summary);
    const actionsHtml = (Array.isArray(actions) && actions.length) || extraControlsHtml
        ? `<div class="wbo-epc-actions">
            ${extraControlsHtml}
            ${(Array.isArray(actions) ? actions : []).map((act) => {
                const cls = act.danger
                    ? 'wbo-btn wbo-btn-sm wbo-btn-danger-ghost'
                    : act.softPrimary
                        ? 'wbo-btn wbo-btn-sm wbo-btn-soft-primary'
                        : 'wbo-btn wbo-btn-sm';
                const dangerRole = act.danger ? ' data-wbo-danger-role="inline-trigger"' : '';
                const titleAttr = act.title ? ` title="${escapeHtml(act.title)}"` : '';
                return `<button type="button" class="${cls}"${dangerRole} data-epc-action="${escapeHtml(act.id)}" data-epc-record="${safeId}"${titleAttr}>${escapeHtml(act.label)}</button>`;
            }).join('')}
        </div>`
        : '';

    return `<article class="wbo-epc-card${className ? ` ${escapeHtml(className)}` : ''}" data-epc-card="${safeId}" data-epc-expanded="false">
        <div class="wbo-epc-head">
            <span class="wbo-epc-title">${escapeHtml(title)}</span>
            ${badgeHtml}
            <button type="button" class="wbo-stitch-chip-btn wbo-epc-toggle" data-epc-toggle="${safeId}" aria-expanded="false" title="${escapeHtml(expandLabel)}" aria-label="${escapeHtml(expandLabel)}">⌄</button>
        </div>
        ${subtitle ? `<div class="wbo-epc-subtitle">${escapeHtml(subtitle)}</div>` : ''}
        ${bounded ? `<div class="wbo-epc-summary">${escapeHtml(bounded)}</div>` : ''}
        <div class="wbo-epc-body-wrap" data-epc-body="${safeId}" hidden>
            <div class="wbo-epc-status" data-epc-status hidden></div>
            <pre class="wbo-epc-text" data-epc-text hidden></pre>
            <button type="button" class="wbo-btn wbo-btn-sm wbo-epc-fullscreen" data-epc-fullscreen="${safeId}">全屏阅读</button>
        </div>
        ${actionsHtml}
    </article>`;
}

export function createEntryPreviewController({
    container,
    loadText,
    onAction = null,
    expandLabel = '查看全文',
    collapseLabel = '收起',
} = {}) {
    /** @type {Map<string, AbortController>} */
    const inFlight = new Map();
    /** @type {Map<string, string>} */
    const cache = new Map();
    let disposed = false;

    const findCard = (recordId) => {
        if (!container || typeof container.querySelectorAll !== 'function') return null;
        for (const el of container.querySelectorAll('[data-epc-card]')) {
            if (el.getAttribute('data-epc-card') === recordId) return el;
        }
        return null;
    };

    const setExpandedDom = (card, expanded) => {
        if (!card) return;
        card.setAttribute('data-epc-expanded', expanded ? 'true' : 'false');
        const toggleBtn = card.querySelector('[data-epc-toggle]');
        if (toggleBtn) {
            toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
            toggleBtn.textContent = expanded ? '⌃' : '⌄';
            toggleBtn.setAttribute('aria-label', expanded ? collapseLabel : expandLabel);
            toggleBtn.setAttribute('title', expanded ? collapseLabel : expandLabel);
        }
        const bodyWrap = card.querySelector('[data-epc-body]');
        if (bodyWrap) bodyWrap.hidden = !expanded;
    };

    const loadForRecord = async (recordId, externalSignal = null) => {
        if (disposed) return { ok: false, aborted: true, text: '' };
        if (cache.has(recordId)) return { ok: true, aborted: false, text: cache.get(recordId) };

        const prev = inFlight.get(recordId);
        if (prev) prev.abort();
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        if (ctrl) inFlight.set(recordId, ctrl);

        const onExternalAbort = () => ctrl?.abort();
        if (externalSignal) {
            if (externalSignal.aborted) ctrl?.abort();
            else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }

        try {
            const raw = await loadText(recordId, ctrl?.signal);
            if (disposed || ctrl?.signal?.aborted) {
                return { ok: false, aborted: true, text: '' };
            }
            const text = String(raw ?? '');
            cache.set(recordId, text);
            return { ok: true, aborted: false, text };
        } catch (err) {
            if (disposed || ctrl?.signal?.aborted) {
                return { ok: false, aborted: true, text: '' };
            }
            return { ok: false, aborted: false, error: String(err?.message || err || '读取正文失败'), text: '' };
        } finally {
            if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
            if (inFlight.get(recordId) === ctrl) inFlight.delete(recordId);
        }
    };

    const expand = async (recordId) => {
        if (disposed) return;
        const card = findCard(recordId);
        if (!card) return;
        setExpandedDom(card, true);
        const statusEl = card.querySelector('[data-epc-status]');
        const textEl = card.querySelector('[data-epc-text]');

        if (cache.has(recordId)) {
            if (statusEl) { statusEl.hidden = true; statusEl.textContent = ''; }
            if (textEl) {
                textEl.textContent = cache.get(recordId) || '（正文为空）';
                textEl.hidden = false;
            }
            return;
        }

        if (textEl) textEl.hidden = true;
        if (statusEl) {
            statusEl.textContent = '正在读取正文…';
            statusEl.hidden = false;
        }

        const res = await loadForRecord(recordId);
        if (disposed || res.aborted) return;
        const liveCard = findCard(recordId);
        if (!liveCard || liveCard.getAttribute('data-epc-expanded') !== 'true') return;
        const liveStatus = liveCard.querySelector('[data-epc-status]');
        const liveText = liveCard.querySelector('[data-epc-text]');
        if (res.ok) {
            if (liveStatus) { liveStatus.hidden = true; liveStatus.textContent = ''; }
            if (liveText) {
                liveText.textContent = res.text || '（正文为空）';
                liveText.hidden = false;
            }
        } else {
            if (liveText) liveText.hidden = true;
            if (liveStatus) {
                liveStatus.textContent = `读取失败：${res.error || '未知错误'}`;
                liveStatus.hidden = false;
            }
        }
    };

    const collapse = (recordId) => {
        const ctrl = inFlight.get(recordId);
        if (ctrl) {
            ctrl.abort();
            inFlight.delete(recordId);
        }
        const card = findCard(recordId);
        setExpandedDom(card, false);
    };

    const handleClick = (ev) => {
        if (disposed) return;
        const target = ev.target;
        const toggleBtn = target?.closest?.('[data-epc-toggle]');
        if (toggleBtn) {
            const recordId = toggleBtn.getAttribute('data-epc-toggle') ?? '';
            const card = findCard(recordId);
            const isExpanded = card?.getAttribute('data-epc-expanded') === 'true';
            if (isExpanded) collapse(recordId);
            else void expand(recordId);
            return;
        }
        const fullBtn = target?.closest?.('[data-epc-fullscreen]');
        if (fullBtn) {
            const recordId = fullBtn.getAttribute('data-epc-fullscreen') ?? '';
            void (async () => {
                const loaded = await loadForRecord(recordId);
                if (!loaded.ok || disposed || !fullBtn.isConnected) return;
                const { openFullscreenTextEditor } = await import('./fullscreen-text-editor.js');
                if (disposed || !fullBtn.isConnected) return;
                openFullscreenTextEditor({ title: '全文阅读', value: loaded.text, readOnly: true });
            })().catch(() => {});
            return;
        }
        const actionBtn = target?.closest?.('[data-epc-action]');
        if (actionBtn && typeof onAction === 'function') {
            const actionId = actionBtn.getAttribute('data-epc-action') ?? '';
            const recordId = actionBtn.getAttribute('data-epc-record') ?? '';
            void onAction({
                recordId,
                actionId,
                button: actionBtn,
                getCachedText: () => cache.get(recordId),
                loadText: (sig) => loadForRecord(recordId, sig),
            });
        }
    };

    container?.addEventListener?.('click', handleClick);

    return {
        expand,
        collapse,
        loadForRecord,
        getCachedText: (recordId) => cache.get(recordId),
        resetCache: (recordId) => {
            if (recordId === undefined) {
                for (const ctrl of inFlight.values()) ctrl.abort();
                inFlight.clear(); cache.clear();
            } else {
                inFlight.get(recordId)?.abort();
                inFlight.delete(recordId); cache.delete(recordId);
            }
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const ctrl of inFlight.values()) {
                try { ctrl.abort(); } catch { /* ignore */ }
            }
            inFlight.clear();
            cache.clear();
            container?.removeEventListener?.('click', handleClick);
        },
    };
}
