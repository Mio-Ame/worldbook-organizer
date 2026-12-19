import { compareZhCn } from '../core.js';

function belongsToAvatar(book, classification, avatar) {
    if (!avatar) return false;
    return Boolean(classification?.byName?.get(book.realName)?.charOwners?.some(owner => owner.avatar === avatar));
}

function isPinned(book, classification) {
    return Boolean(classification?.byName?.get(book.realName)?.isPinned ?? book.isPinned);
}

function sortPriorityTier(books, classification) {
    return [...books].sort((a, b) => {
        const pinOrder = Number(isPinned(b, classification)) - Number(isPinned(a, classification));
        if (pinOrder) return pinOrder;
        return compareZhCn(a.primaryTitle || a.realName, b.primaryTitle || b.realName);
    });
}

/**
 * Promote current-character and active-global books into the book-jump top block only.
 * The caller has already resolved each book from its real <option>.value.
 */
export function prioritizeBookJumpSections({
    bareBooks = [],
    sections = [],
    classification = null,
    activeGlobalNames = new Set(),
    currentAvatar = null,
} = {}) {
    const active = activeGlobalNames instanceof Set ? activeGlobalNames : new Set(activeGlobalNames || []);
    const uniqueBooks = new Map();
    for (const book of [...bareBooks, ...sections.flatMap(section => section.books || [])]) {
        if (book?.realName && !uniqueBooks.has(book.realName)) uniqueBooks.set(book.realName, book);
    }

    const allBooks = [...uniqueBooks.values()];
    const currentBooks = allBooks.filter(book => belongsToAvatar(book, classification, currentAvatar));
    const globalBooks = allBooks.filter(book => !belongsToAvatar(book, classification, currentAvatar) && active.has(book.realName));
    const alreadyBare = new Set([...currentBooks, ...globalBooks].map(book => book.realName));
    const otherBareBooks = bareBooks.filter(book => !alreadyBare.has(book.realName));
    const orderedBare = [
        ...sortPriorityTier(currentBooks, classification),
        ...sortPriorityTier(globalBooks, classification),
        ...otherBareBooks,
    ];

    const placed = new Set(orderedBare.map(book => book.realName));
    const orderedSections = sections.map(section => {
        const books = [];
        for (const book of section.books || []) {
            if (placed.has(book.realName)) continue;
            placed.add(book.realName);
            books.push(book);
        }
        return { ...section, books };
    }).filter(section => section.books.length > 0);

    return { bareBooks: orderedBare, sections: orderedSections };
}

/** Remove global favorites from the local favorite rows without losing their visible star in All. */
export function excludeActiveGlobalFavorites(pinnedBooks = [], activeGlobalNames = new Set()) {
    const active = activeGlobalNames instanceof Set ? activeGlobalNames : new Set(activeGlobalNames || []);
    const books = [];
    const seen = new Set();
    let hiddenByGlobals = 0;
    for (const book of pinnedBooks) {
        if (!book?.realName || seen.has(book.realName)) continue;
        seen.add(book.realName);
        if (active.has(book.realName)) hiddenByGlobals += 1;
        else books.push(book);
    }
    return { books, hiddenByGlobals };
}
/** Render the common favorites section with the same one-place global-difference note rule. */
export function renderPinnedFavoriteSection({
    allPinnedBooks = [],
    books = allPinnedBooks,
    hiddenByGlobals = 0,
    collapsed = false,
    renderBookRow = () => '',
    renderBooks = list => list.map(renderBookRow).join(''),
} = {}) {
    if (allPinnedBooks.length === 0) return '<div class="wbo-empty-hint">暂无收藏世界书，点击行右侧 ☆ 可收藏</div>';
    const hidden = Math.max(0, Number(hiddenByGlobals) || 0);
    const hint = hidden > 0 ? '另有 ' + hidden + ' 本已在「全局世界书」中' : '';
    const headNote = hint
        ? '<span class="wbo-dd-group-note" title="' + hint + '">' + hint + '</span>'
        : '';
    const body = books.length > 0
        ? (collapsed ? '' : renderBooks(books))
        : '<div class="wbo-mp-sec-hint">暂无可在此处显示的收藏世界书</div>';
    const expandedBody = collapsed ? '' : '<div class="wbo-mp-sec-body">' + body + '</div>';
    return '<div class="wbo-mp-sec' + (collapsed ? ' is-collapsed' : '') + '">'
        + '<button type="button" class="wbo-mp-sec-head" data-pop-toggle="__pinned__" aria-expanded="' + (!collapsed) + '">'
        + '<i class="fa-solid ' + (collapsed ? 'fa-chevron-right' : 'fa-chevron-down') + ' wbo-chevron"></i>'
        + '<span class="wbo-group-name">★ 已收藏</span>'
        + '<span class="wbo-group-count">' + books.length + '</span>' + headNote
        + '</button>' + expandedBody + '</div>';
}
/** Names that must survive the hidden-character prefilter for the workbench top block. */
export function getBookJumpPriorityNames(bookNames = [], classification = null, activeGlobalNames = new Set(), currentAvatar = null) {
    const active = activeGlobalNames instanceof Set ? activeGlobalNames : new Set(activeGlobalNames || []);
    return new Set([...bookNames].filter(name => active.has(name)
        || belongsToAvatar({ realName: name }, classification, currentAvatar)));
}
/** Build the workbench snapshot through the existing popup builder, with its prefilter exemptions. */
export function buildBookJumpGroups({
    selectEl,
    bookJump,
    classification,
    buildGroupedSections,
    options = {},
} = {}) {
    const context = bookJump?.getPriorityContext?.() || {};
    const currentAvatar = Object.prototype.hasOwnProperty.call(context, 'currentAvatar')
        ? context.currentAvatar
        : (options.currentAvatar || null);
    const activeGlobalNames = context.activeGlobalNames instanceof Set
        ? context.activeGlobalNames
        : new Set(context.activeGlobalNames || []);
    const preserveNames = getBookJumpPriorityNames(
        [...selectEl.options].map(option => option.value),
        classification,
        activeGlobalNames,
        currentAvatar,
    );
    const grouped = buildGroupedSections(selectEl, {
        ...options,
        currentAvatar,
        nameFromValue: true,
        preserveNames,
    });
    const prioritized = prioritizeBookJumpSections({
        ...grouped,
        classification,
        activeGlobalNames,
        currentAvatar,
    });
    return { ...grouped, ...prioritized, activeGlobalNames };
}

export function bookJumpStatusLabel(book, option, selectedValue, activeGlobalNames, readHostStatus) {
    const hostStatus = readHostStatus?.(option) || '';
    const currentGlobalWithoutStatus = activeGlobalNames?.has(book.realName)
        && option?.selected && selectedValue === option.value && !hostStatus;
    return currentGlobalWithoutStatus ? '已全局' : hostStatus;
}
