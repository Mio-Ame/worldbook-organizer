/** Local book-card renderer for the streaming entry-search modal. */

export function renderEntrySearchBookCard({ document, item, meta, tokens, esc, highlightTokensHtml }) {
    const { worldName, hits, totalMatchesInBook } = item;
    const card = document.createElement('article');
    card.className = 'wbo-es-book-card';
    card.dataset.worldbook = worldName;

    const countLabel = totalMatchesInBook > hits.length
        ? '命中 ' + totalMatchesInBook + ' 条 · 显示前 ' + hits.length + ' 条'
        : '命中 ' + totalMatchesInBook + ' 条';

    const rows = hits.map((hit) => {
        const matchTags = (Array.isArray(hit.matchedIn) ? hit.matchedIn : [])
            .map((match) => '<span class="wbo-tag wbo-es-tag-hit">' + esc(match) + '</span>')
            .join('');
        const keys = Array.isArray(hit.keys) ? hit.keys : [];
        const snippet = hit.snippet || hit.content || '(无正文)';
        return [
            '<details class="wbo-es-entry">',
            '<summary class="wbo-es-entry-sum">',
            '<span class="wbo-es-entry-head">',
            '<span class="wbo-es-entry-title-group">',
            '<i class="fa-solid fa-chevron-right wbo-es-entry-caret" aria-hidden="true"></i>',
            '<span class="wbo-es-entry-title">' + highlightTokensHtml(hit.title, tokens) + '</span>',
            hit.disabled ? '<span class="wbo-tag wbo-es-tag-muted">已禁用</span>' : '',
            matchTags,
            '</span>',
            '<span class="wbo-es-entry-actions">',
            '<button type="button" class="wbo-link-btn wbo-es-jump-uid" data-es-inplugin="' + esc(worldName)
                + '" data-es-uid="' + esc(hit.uid) + '">编辑</button>',
            '<button type="button" class="wbo-link-btn" data-es-open="' + esc(worldName)
                + '" data-es-uid="' + esc(hit.uid) + '" title="跳去酒馆原生编辑器定位此条目">原生定位</button>',
            '</span>',
            '</span>',
            keys.length ? '<span class="wbo-es-entry-keys"><span class="wbo-es-meta-label">触发词：</span>'
                + highlightTokensHtml(keys.join('、'), tokens) + '</span>' : '',
            '<span class="wbo-es-entry-preview">' + highlightTokensHtml(snippet, tokens) + '</span>',
            '</summary>',
            '<div class="wbo-es-entry-body">' + highlightTokensHtml(hit.content || '(无正文)', tokens) + '</div>',
            '</details>',
        ].join('');
    }).join('');

    const owners = Array.isArray(meta?.charOwners) ? meta.charOwners : [];
    const roleAction = owners.length
        ? '<button type="button" class="wbo-link-btn" data-es-char-book="' + esc(worldName)
            + '" title="直接去绑定这本书的角色聊天">角色聊天' + (owners.length > 1 ? ' (' + owners.length + ')' : '') + '</button>'
        : '';

    card.innerHTML = [
        '<div class="wbo-es-book-head">',
        '<div class="wbo-es-book-info">',
        '<span class="wbo-es-book-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M12 6.4c-2.4-1.5-5.2-1.7-8.2-.7v12.7c3-.9 5.8-.7 8.2.8m0-12.8c2.4-1.5 5.2-1.7 8.2-.7v12.7c-3-.9-5.8-.7-8.2.8m0-12.8v12.8"/></svg></span>',
        '<span class="wbo-es-book-title">' + esc(meta?.primaryTitle || worldName) + '</span>',
        '<span class="wbo-es-hit-count">' + countLabel + '</span>',
        meta?.groupName ? '<span class="wbo-tag wbo-es-group-tag">' + esc(meta.groupName) + '</span>' : '',
        '</div>',
        '<span class="wbo-es-book-actions">',
        roleAction,
        '<button type="button" class="wbo-link-btn" data-es-inplugin="' + esc(worldName)
            + '" title="在插件中浏览这本世界书">打开整本 ↗</button>',
        '<button type="button" class="wbo-link-btn" data-es-open="' + esc(worldName)
            + '" title="在酒馆原生编辑器打开">原生打开</button>',
        '</span>',
        '</div>',
        '<div class="wbo-es-entries">' + rows + '</div>',
    ].join('');

    return card;
}
