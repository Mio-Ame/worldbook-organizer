/** Local book-card renderer for the streaming entry-search modal. */

import { SPECIAL_GROUPS } from './core/settings.js';
import { wboIcon } from './icons.js';
import { middleNameHtml } from './middle-name.js';
import { focusElementPreventScroll } from './scroll-guard.js';

const searchSummaryLists = new WeakSet();

function decodeQuoteEntities(value) {
    return String(value ?? '').replace(/&(?:amp;)*(?:quot;|#0*34;|#x0*22;)/gi, '"');
}

export function moveEntrySearchSummaryToTitle(summaryEl, modal) {
    const titleRow = modal?.querySelector('.wbo-modal-header-top');
    const actions = titleRow?.querySelector('.wbo-modal-header-actions');
    if (summaryEl instanceof HTMLElement && titleRow && actions && summaryEl.parentElement !== titleRow) {
        titleRow.insertBefore(summaryEl, actions);
    }
}

export function createEntrySearchPager({ document, resultsEl, pageSize, renderCard }) {
    const pager = document.createElement('nav');
    pager.className = 'wbo-es-pager';
    pager.setAttribute('aria-label', '搜索结果分页');
    pager.hidden = true;
    resultsEl.after(pager);

    const items = [];
    let currentPage = 0;
    const pageCount = () => Math.max(1, Math.ceil(items.length / pageSize));

    if (!searchSummaryLists.has(resultsEl)) {
        searchSummaryLists.add(resultsEl);
        resultsEl.addEventListener('click', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            const summary = target?.closest('details.wbo-es-entry > summary');
            const entry = summary?.parentElement;
            if (!summary || !entry) return;
            const wasOpen = entry.open;
            // WHY: Native details toggles after click dispatch; keep its title reachable around the sticky book heading.
            requestAnimationFrame(() => {
                if (!summary.isConnected) return;
                if (wasOpen && !entry.open) keepEntrySearchSummaryVisible(summary, resultsEl, true);
                else if (!wasOpen && entry.open) keepEntrySearchSummaryVisible(summary, resultsEl, false);
            });
        });
    }

    const updatePager = () => {
        const pages = pageCount();
        pager.hidden = pages <= 1;
        pager.replaceChildren();
        if (pages <= 1) return;

        const previous = document.createElement('button');
        previous.type = 'button';
        previous.className = 'wbo-btn';
        previous.textContent = '‹ 上一页';
        previous.disabled = currentPage <= 0;
        previous.addEventListener('click', () => showPage(currentPage - 1));

        const label = document.createElement('span');
        label.className = 'wbo-hint';
        label.textContent = `${currentPage + 1} / ${pages}`;
        label.setAttribute('aria-live', 'polite');

        const next = document.createElement('button');
        next.type = 'button';
        next.className = 'wbo-btn';
        next.textContent = '下一页 ›';
        next.disabled = currentPage >= pages - 1;
        next.addEventListener('click', () => showPage(currentPage + 1));
        pager.append(previous, label, next);
    };

    const showPage = (nextPage) => {
        currentPage = Math.min(Math.max(0, nextPage), pageCount() - 1);
        resultsEl.replaceChildren();
        const visibleItems = items.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
        for (const item of visibleItems) {
            const card = renderCard(item);
            if (card) resultsEl.appendChild(card);
        }
        updatePager();
        resultsEl.scrollTop = 0;
    };

    const add = (item) => {
        items.push(item);
        const itemPage = Math.floor((items.length - 1) / pageSize);
        if (itemPage === currentPage) {
            const card = renderCard(item);
            if (card) resultsEl.appendChild(card);
        }
        updatePager();
    };

    return { add, showPage, pager, items };
}

function keepEntrySearchSummaryVisible(summary, resultsEl, restoreFocus) {
    const entry = summary?.closest('details.wbo-es-entry');
    if (!entry || !summary?.isConnected || !resultsEl) return false;
    const listRect = resultsEl.getBoundingClientRect();
    const bookHead = entry.closest('.wbo-es-book-card')?.querySelector('.wbo-es-book-head');
    // WHY: A sticky book heading covers the results edge, so list-top visibility alone can hide the summary.
    const visibleTop = Math.max(listRect.top, bookHead?.getBoundingClientRect().bottom ?? listRect.top);
    const summaryRect = summary.getBoundingClientRect();
    if (summaryRect.top < visibleTop) resultsEl.scrollTop += summaryRect.top - visibleTop;
    else if (summaryRect.bottom > listRect.bottom) resultsEl.scrollTop += summaryRect.bottom - listRect.bottom;
    if (restoreFocus) focusElementPreventScroll(summary);
    return true;
}

// WHY: Bound retained snapshots by bytes as well as count, including on mobile.
const searchLru = new Set();
let retainedBytes = 0;
export function createSearchCache() {
    const records = new Map();
    const limit = 16 * 1024 * 1024;
    let bytes = 0;
    function remove(key) {
        const record = records.get(key);
        if (!record) return;
        searchLru.delete(record);
        retainedBytes -= record.bytes;
        bytes -= record.bytes;
        records.delete(key);
    }
    return {
        get size() { return records.size; },
        get bytes() { return bytes; },
        clear() { for (const key of records.keys()) remove(key); },
        delete: remove,
        get(key) {
            const record = records.get(key);
            if (!record) return;
            if (Date.now() >= record.expires) return remove(key);
            searchLru.delete(record);
            searchLru.add(record);
            return JSON.parse(record.text);
        },
        set(key, value) {
            remove(key);
            if (!value) return;
            const text = JSON.stringify(value);
            const cost = 2 * (text.length + key.length);
            if (cost > limit) return;
            while (searchLru.size >= 200 || retainedBytes + cost > limit) searchLru.values().next().value.evict();
            const entry = { text, bytes: cost, expires: Date.now() + 30000, evict: () => remove(key) };
            searchLru.add(entry);
            retainedBytes += cost;
            records.set(key, entry);
            bytes += cost;
        },
    };
}

// WHY: Keep existing detail nodes, edits and focus intact. Only format the next 30 matches.
export function mountMoreHits(card, hits, visible, renderHit) {
    if (hits.length <= visible) return;
    const list = card.querySelector('.wbo-es-entries');
    const more = card.ownerDocument.createElement('button');
    more.type = 'button';
    more.className = 'wbo-btn wbo-es-more';
    const label = () => { more.textContent = '展开其余 ' + (hits.length - visible) + ' 条'; };
    label();
    more.addEventListener('click', () => {
        const next = Math.min(hits.length, visible + 30);
        list.insertAdjacentHTML('beforeend', hits.slice(visible, next).map(renderHit).join(''));
        visible = next;
        if (visible === hits.length) more.remove();
        else label();
    });
    card.appendChild(more);
}

export function renderEntrySearchBookCard({ document, item, meta, tokens, esc, highlightTokensHtml, activeScope = '' }) {
    const { worldName, hits, totalMatchesInBook } = item;
    const card = document.createElement('article');
    card.className = 'wbo-es-book-card';
    card.dataset.worldbook = worldName;

    const shortHitLabel = '命中 ' + totalMatchesInBook + ' 条';
    const hasNamedGroup = Boolean(meta?.groupName && meta?.groupId && !Object.values(SPECIAL_GROUPS).includes(meta.groupId));
    const isSingleGroupScope = Boolean(activeScope && activeScope !== '__all__' && activeScope !== '__nonchar__');
    const showGroupName = hasNamedGroup && !isSingleGroupScope;
    const fullMetaTitle = (hasNamedGroup ? meta.groupName + ' · ' : '') + shortHitLabel;
    const metaInnerHtml = showGroupName
        ? '<span class="wbo-es-book-meta-group">' + esc(meta.groupName) + '</span><span class="wbo-es-book-meta-count">· ' + esc(shortHitLabel) + '</span>'
        : '<span class="wbo-es-book-meta-count">' + esc(shortHitLabel) + '</span>';

    const renderHit = (hit) => {
        const keys = Array.isArray(hit.keys) ? hit.keys : [];
        // WHY: Host content may already quote-encode text; normalize quotes before the highlighter escapes the text once.
        const snippet = decodeQuoteEntities(hit.snippet || hit.content || '(无正文)');
        const hasInlineContent = Object.hasOwn(hit, 'content') && typeof hit.content === 'string';
        const bodyContent = hasInlineContent ? highlightTokensHtml(hit.content || '(无正文)', tokens) : '';
        return [
            '<details class="wbo-es-entry" data-es-world="' + esc(worldName) + '" data-es-uid="' + esc(hit.uid) + '">',
            '<summary class="wbo-es-entry-sum">',
            '<span class="wbo-es-entry-head">',
            '<span class="wbo-es-entry-title-group">',
            '<i class="fa-solid fa-chevron-right wbo-es-entry-caret" aria-hidden="true"></i>',
            '<span class="wbo-es-entry-title" title="' + esc(hit.title) + '">' + highlightTokensHtml(hit.title, tokens) + '</span>',
            hit.disabled ? '<span class="wbo-tag wbo-es-tag-muted">已禁用</span>' : '',
            '</span>',
            '<span class="wbo-es-entry-actions">',
            '<button type="button" class="wbo-es-icon-act wbo-es-jump-uid" data-es-inplugin="' + esc(worldName)
                + '" data-es-uid="' + esc(hit.uid) + '" aria-label="编辑" title="编辑：在插件中编辑此条目">' + wboIcon('pencil', 13.5) + '</button>',
            '<button type="button" class="wbo-es-icon-act" data-es-open="' + esc(worldName)
                + '" data-es-uid="' + esc(hit.uid) + '" aria-label="原生定位" title="原生定位：跳去酒馆原生编辑器定位此条目">' + wboIcon('external-link', 13.5) + '</button>',
            '</span>',
            '</span>',
            keys.length ? '<span class="wbo-es-entry-keys"><span class="wbo-es-meta-label">触发词：</span>'
                + highlightTokensHtml(keys.join('、'), tokens) + '</span>' : '',
            '<span class="wbo-es-entry-preview">' + highlightTokensHtml(snippet, tokens) + '</span>',
            '</summary>',
            '<div class="wbo-es-entry-body-wrap">',
            '<div class="wbo-es-entry-body-scroll"><div class="wbo-es-entry-body"'
                + (hasInlineContent ? ' data-es-rendered="1"' : '') + '>'
                + bodyContent + '</div></div>',
            '</div>',
            '</details>',
        ].join('');
    };
    const rows = hits.slice(0, 8).map(renderHit).join('');

    const owners = Array.isArray(meta?.charOwners) ? meta.charOwners : [];
    const roleAction = owners.length
        ? '<button type="button" class="wbo-link-btn" data-es-char-book="' + esc(worldName)
            + '" title="直接去绑定这本书的角色聊天">角色聊天' + (owners.length > 1 ? ' (' + owners.length + ')' : '') + '</button>'
        : '';

    card.innerHTML = [
        '<div class="wbo-es-book-head">',
        '<div class="wbo-es-book-info">',
        '<span class="wbo-es-book-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M12 6.4c-2.4-1.5-5.2-1.7-8.2-.7v12.7c3-.9 5.8-.7 8.2.8m0-12.8c2.4-1.5 5.2-1.7 8.2-.7v12.7c-3-.9-5.8-.7-8.2.8m0-12.8v12.8"/></svg></span>',
        // WHY: The display title can be an alias, while action data attributes must keep the real worldbook name.
        '<span class="wbo-es-book-title" title="' + esc(meta?.primaryTitle || worldName) + '">' + middleNameHtml(meta?.primaryTitle || worldName, esc) + '</span>',
        '<span class="wbo-es-book-meta" title="' + esc(fullMetaTitle) + '">' + metaInnerHtml + '</span>',
        '</div>',
        '<span class="wbo-es-book-actions">',
        roleAction,
        '<button type="button" class="wbo-es-icon-act" data-es-inplugin="' + esc(worldName)
            + '" aria-label="插件查看" title="插件查看：在插件中浏览这本世界书">' + wboIcon('eye', 14.5) + '</button>',
        '<button type="button" class="wbo-es-icon-act" data-es-open="' + esc(worldName)
            + '" aria-label="原生打开" title="原生打开：在酒馆原生编辑器打开">' + wboIcon('external-link', 14) + '</button>',
        '</span>',
        '</div>',
        '<div class="wbo-es-entries">' + rows + '</div>',
    ].join('');

    mountMoreHits(card, hits, 8, renderHit);
    return card;
}
