const FOREIGN_ICON_SELECTOR = 'i[class*="fa-"], [class*="chevron"], svg';
const TRIANGLE_PREFIX = /^[\s▲▼▸▶◀▾]+/u;

function foldLabel(text) {
    return text.replace(TRIANGLE_PREFIX, '').replace(/\s*\(\d+\)\s*$/u, '').trim();
}

export function matchFoldControl(target, list, groups) {
    if (!(target instanceof Element) || !list.contains(target)) return null;
    const byId = new Map(groups.map(({ id, label }) => [id, label]));
    const toggle = target.closest('[data-mp-toggle]');
    const gid = toggle?.getAttribute('data-mp-toggle');
    if (toggle && list.contains(toggle) && byId.has(gid)) return { head: toggle, gid, level: 1 };
    const own = target.closest('.wbo-dd-group-head, [data-wbo-dd-group][role="button"]');
    const ownId = own?.getAttribute('data-wbo-dd-group');
    if (own && list.contains(own) && byId.has(ownId)) return { head: own, gid: ownId, level: 2 };
    const foreign = target.closest('.select2-results__group, [role="button"][aria-expanded]');
    if (!foreign || !list.contains(foreign)) return null;
    const label = foldLabel([...foreign.childNodes]
        .filter((node) => !(node instanceof Element && node.matches(`${FOREIGN_ICON_SELECTOR}, .wbo-dd-group-note, .wbo-group-count`)))
        .map((node) => node.textContent).join(''));
    for (const [id, name] of byId) {
        if (name && foldLabel(name) === label) return { head: foreign, gid: id, level: 3 };
    }
    return { head: foreign, gid: '', level: 0 };
}

export function syncFoldControl(head, collapsed) {
    head.classList.add('wbo-has-fold-icon');
    head.classList.toggle('is-collapsed', collapsed);
    head.setAttribute('role', 'button');
    head.setAttribute('aria-expanded', String(!collapsed));
    head.title = '点击展开或折叠该分组';
    head.querySelectorAll(FOREIGN_ICON_SELECTOR).forEach((icon) => {
        if (!icon.matches('[data-wbo-fold-icon]')) icon.classList.add('wbo-fold-icon-hidden');
    });
    for (const node of [...head.childNodes]) {
        if (node.nodeType !== Node.TEXT_NODE || !/[▲▼▸▶◀▾]/u.test(node.textContent)) continue;
        const text = node.textContent;
        const mark = text.match(/^\s*([▲▼▸▶◀▾]+)\s*/u);
        if (!mark) continue;
        const triangle = document.createElement('span');
        triangle.className = 'wbo-fold-icon-hidden';
        triangle.textContent = mark[0];
        node.before(triangle);
        node.textContent = text.slice(mark[0].length);
    }
    let chevron = head.querySelector(':scope > [data-wbo-fold-icon]');
    if (!chevron) {
        chevron = document.createElement('span');
        chevron.className = 'wbo-chevron';
        chevron.dataset.wboFoldIcon = '1';
        chevron.setAttribute('aria-hidden', 'true');
        head.prepend(chevron);
    }
    const direction = collapsed ? 'right' : 'down';
    if (chevron.dataset.wboFoldDirection !== direction) chevron.dataset.wboFoldDirection = direction;
}

export function sampleFoldIcon(head) {
    const chevron = head.querySelector(':scope > [data-wbo-fold-icon]');
    const style = chevron && getComputedStyle(chevron);
    const rect = chevron?.getBoundingClientRect();
    return {
        source: chevron?.getClientRects().length ? 'ours' : head.querySelector(FOREIGN_ICON_SELECTOR) ? 'foreign' : 'none',
        text: chevron?.textContent || '',
        direction: chevron?.dataset.wboFoldDirection || null,
        hasChevron: Boolean(chevron),
        pseudoContent: getComputedStyle(head, '::before').content,
        paint: style ? { color: style.color, stroke: style.borderRightColor, borderWidth: style.borderRightWidth,
            opacity: style.opacity, visibility: style.visibility, width: rect.width, height: rect.height,
            background: getComputedStyle(head).backgroundColor } : null,
    };
}

export function measureFoldRows(list, rows, overlay = null) {
    const box = list.getBoundingClientRect();
    const top = Math.max(box.top + list.clientTop, overlay?.getBoundingClientRect().bottom || 0);
    const bottom = box.top + list.clientTop + list.clientHeight;
    const rects = rows.flatMap((row) => [...row.getClientRects()]);
    const rowsVisible = rects.length;
    return {
        rowsTotal: rows.length,
        rowsHidden: rows.length - rowsVisible,
        rowsVisible,
        rowsFullyVisible: rects.filter((rect) => rect.top >= top - 1 && rect.bottom <= bottom + 1).length,
    };
}

export function trackFoldState(previous, view, gid, collapsed, sample) {
    const history = previous?.view === view && previous?.gid === gid ? previous : { view, gid };
    return { ...history, [collapsed ? 'collapsed' : 'expanded']: sample };
}

export function captureSelect2Fold(list, readGroups, onFold, isSearching, { protectRelease = false } = {}) {
    const controller = new AbortController();
    let down = null;
    function handle(event) {
        if (event.type === 'mousedown') down = null;
        if (!(event.target instanceof Element) || !list.contains(event.target)) return;
        // WHY: Collapse can move a new book under the pointer before Select2 handles mouseup.
        if (protectRelease && down && event.button === 0 && event.timeStamp - down.at < 1000
            && (event.type === 'mouseup' || (event.type === 'click' && event.detail > 0))) {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.type === 'click') down = null;
            return;
        }
        if (!event.target.closest('[data-mp-toggle], .wbo-dd-group-head, .select2-results__group')) return;
        if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
        const hit = matchFoldControl(event.target, list, readGroups());
        if (!hit) return;
        if (isSearching() || hit.head.classList.contains('is-isolated')) return;
        if (event.type === 'mouseup') return;
        if (!protectRelease && event.type === 'click' && event.detail > 0 && down?.gid === hit.gid && event.timeStamp - down.at < 1000) {
            event.preventDefault();
            event.stopImmediatePropagation();
            down = null;
            return;
        }
        if (hit.gid) {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.type === 'mousedown') down = { gid: hit.gid, at: event.timeStamp };
        }
        onFold(hit);
    }
    const events = ['mousedown', 'click', 'keydown'];
    if (protectRelease) events.push('mouseup');
    for (const type of events) {
        document.addEventListener(type, handle, { capture: true, signal: controller.signal });
    }
    return () => controller.abort();
}
