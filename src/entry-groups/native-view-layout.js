import { onWorldInfoDrawerActiveChange } from '../core/drawer-lifecycle.js';
import { isDiagnosticCaptureEnabled } from '../core/diag-proxy.js';
function markBookSwitchAlignDone(list, heading) {
    if (isDiagnosticCaptureEnabled()) void import('../diag-trace.js')
        .then(api => { if (isDiagnosticCaptureEnabled()) api.markBookSwitchAlignDone(list, heading); }).catch(() => {});
}
const NATIVE_COLUMNS = new Map([
    ['Title/Memo', 'textarea[name="comment"]'],
    ['Strategy', '[name="entryStateSelector"]'],
    ['Position', 'select[name="position"]'],
    ['Depth', 'input[name="depth"]'],
    ['Order', 'input[name="order"]'],
    ['Trigger %', 'input[name="probability"]'],
]);

let nativeLayout = null;
let promotedTitleHeader = null;
let cachedColumnGeometry = null;

export function ensureNativeTitleHeader(list) {
    if (promotedTitleHeader && promotedTitleHeader.list !== list) restoreNativeTitleHeader();
    if (!list) return null;

    const headers = [...list.querySelectorAll('#WIEntryHeaderTitlesPC')];
    let placement = promotedTitleHeader?.list === list ? promotedTitleHeader : null;
    let tracked = placement?.header;
    if (tracked && (!tracked.isConnected || !list.contains(tracked))) {
        promotedTitleHeader = null;
        placement = null;
        tracked = null;
    }
    const freshNested = headers.find((candidate) => candidate !== tracked && candidate.parentElement !== list);
    // WHY: A host row rebuild can leave our promoted node beside a fresh nested node; prefer the live host node if its old row was replaced.
    const trackedParentStillRestorable = placement?.parent?.isConnected;
    const header = tracked && !(freshNested && tracked.parentElement === list && !trackedParentStillRestorable)
        ? tracked
        : freshNested || headers.find((candidate) => candidate !== tracked) || tracked || null;
    if (!header) return null;

    if (header.parentElement !== list && placement?.header !== header) {
        promotedTitleHeader = { header, parent: header.parentNode, next: header.nextSibling, list };
    }
    for (const duplicate of headers) if (duplicate !== header) duplicate.remove();
    // WHY: Keep the host's existing title node and listeners above sorted/collapsed rows so an entry's disabled style cannot dim or hide the whole column header.
    if (header.parentElement !== list) list.prepend(header);
    return header;
}

function findVisibleMeasureRow(list) {
    return [...(list?.querySelectorAll('.world_entry[uid]:not(.weg-native-group-collapsed):not(.ui-sortable-helper):not(.ui-sortable-placeholder)') || [])]
        .find((row) => {
            const title = row.querySelector('textarea[name="comment"]');
            return Boolean(title?.getClientRects().length && title.offsetWidth);
        }) || null;
}

function clearNativeColumnAlignment(heading) {
    if (!heading) return;
    heading.classList.remove('weg-native-aligned-columns');
    for (const label of [...(heading.children || [])]) {
        label.removeAttribute?.('data-weg-column-hidden');
        label.style?.removeProperty?.('--weg-native-column-center');
        label.style?.removeProperty?.('--weg-native-column-width');
    }
}

function hasMeasuredNativeColumns(heading) {
    if (!heading) return false;
    return [...(heading.children || [])].some((label) => {
        const center = label.style?.getPropertyValue?.('--weg-native-column-center') || '';
        const width = label.style?.getPropertyValue?.('--weg-native-column-width') || '';
        return Boolean(center && width && parseFloat(width) > 0);
    });
}

export function syncNativeLayout(list, pagination, button) {
    const heading = ensureNativeTitleHeader(list);
    const sizeControl = pagination?.querySelector('select');
    if (nativeLayout?.list === list && nativeLayout?.heading === heading
        && nativeLayout?.sizeControl === sizeControl && nativeLayout?.button === button) {
        nativeLayout.update();
        return;
    }
    clearNativeLayout({ keepGeometryCache: cachedColumnGeometry?.list === list });
    const row = findVisibleMeasureRow(list);
    if (!list && (!sizeControl || !button)) return;

    const setVar = (element, property, value) => {
        if (!element || element.style.getPropertyValue(property) === value) return;
        element.style.setProperty(property, value);
    };
    let observer = null;
    let drawerActive = true;
    let unsubscribe = null;
    let observedSample = new Set();
    const observeSample = (sample) => {
        for (const element of observedSample) observer?.unobserve(element);
        observedSample = new Set();
        if (!sample) return;
        observedSample.add(sample);
        observer?.observe(sample);
        for (const selector of NATIVE_COLUMNS.values()) {
            const control = sample.querySelector(selector);
            if (!control) continue;
            observedSample.add(control);
            observer?.observe(control);
        }
    };

    let frame = 0;
    const schedule = () => {
        if (typeof requestAnimationFrame !== 'function' || typeof cancelAnimationFrame !== 'function') { update(); return; }
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (nativeLayout?.schedule === schedule) update();
        });
    };
    const update = () => {
        const current = nativeLayout;
        if (!drawerActive || !current || current.update !== update) return;
        list?.classList.toggle('weg-native-scroll-boundary', list.clientHeight > 0
            && list.scrollHeight > list.clientHeight
            && /^(auto|scroll|overlay)$/.test(getComputedStyle(list).overflowY));

        const sample = findVisibleMeasureRow(list);
        if (sample && sample !== current.row) {
            current.row = sample;
            observeSample(sample);
        }
        const hasEntries = Boolean(list?.querySelector('.world_entry[uid]'));
        if (heading && !hasEntries) {
            // An empty book must fall back to the native header layout instead of applying stale measured columns.
            cachedColumnGeometry = null;
            clearNativeColumnAlignment(heading);
        }
        // A fully folded list has no measurable entry controls. Keep only real, previously measured column geometry.
        let measuredColumn = false;
        if (heading && sample) {
            const rect = heading.getBoundingClientRect();
            const headerLeft = rect.left;
            const scale = rect.width / heading.offsetWidth || 1;
            const border = heading.clientLeft;
            const geometry = [...(heading.children || [])].map((label) => {
                const selector = NATIVE_COLUMNS.get(label.getAttribute('data-i18n')) || ':not(*)';
                const control = current.row.querySelector(selector);
                const replacement = control?.matches('select') ? control.nextElementSibling : null;
                const visible = control?.offsetWidth ? control
                    : replacement?.matches('.select2-container, .gr-select2-display') ? replacement : null;
                return [label, visible?.getBoundingClientRect()];
            });
            const snapshot = new Map();
            for (const [label, rect] of geometry) {
                const key = label.getAttribute('data-i18n') || '';
                if (rect?.width) label.removeAttribute('data-weg-column-hidden');
                else if (!label.hasAttribute('data-weg-column-hidden')) label.setAttribute('data-weg-column-hidden', '');
                if (!rect?.width) {
                    if (key) snapshot.set(key, { hidden: true, center: '', width: '' });
                    continue;
                }
                measuredColumn = true;
                const { left, width } = rect;
                const centerVal = `${(left + width / 2 - headerLeft) / scale - border}px`;
                const widthVal = `${width / scale}px`;
                setVar(label, '--weg-native-column-center', centerVal);
                setVar(label, '--weg-native-column-width', widthVal);
                if (key) snapshot.set(key, { hidden: false, center: centerVal, width: widthVal });
            }
            if (measuredColumn && list && list.clientWidth > 0) {
                cachedColumnGeometry = { list, clientWidth: list.clientWidth, columns: snapshot };
            }
        } else if (heading && hasEntries && !hasMeasuredNativeColumns(heading)
            && cachedColumnGeometry?.list === list
            && list.clientWidth > 0 && cachedColumnGeometry.clientWidth === list.clientWidth) {
            for (const label of [...(heading.children || [])]) {
                const key = label.getAttribute('data-i18n') || '';
                const entry = cachedColumnGeometry.columns.get(key);
                if (!entry) continue;
                if (entry.hidden) {
                    if (!label.hasAttribute('data-weg-column-hidden')) label.setAttribute('data-weg-column-hidden', '');
                } else {
                    label.removeAttribute('data-weg-column-hidden');
                    setVar(label, '--weg-native-column-center', entry.center);
                    setVar(label, '--weg-native-column-width', entry.width);
                }
            }
        }
        if (heading && (measuredColumn || (hasEntries && hasMeasuredNativeColumns(heading)))) {
            heading.classList.add('weg-native-aligned-columns');
        } else {
            heading?.classList.remove('weg-native-aligned-columns');
        }
        if (heading?.offsetHeight) setVar(list, '--weg-native-title-height', `${heading.getBoundingClientRect().height}px`);
        if (button && sizeControl?.offsetHeight) {
            setVar(button, '--weg-native-page-height', `${sizeControl.getBoundingClientRect().height}px`);
            setVar(button, '--weg-native-page-font', getComputedStyle(sizeControl).fontSize);
        }
        markBookSwitchAlignDone(list, heading);
    };

    observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    nativeLayout = { list, heading, row, sizeControl, button, observer, schedule, update,
        cancel: () => { if (frame) cancelAnimationFrame(frame); frame = 0; unsubscribe?.(); } };
    const setActive = active => {
        drawerActive = active;
        observer?.disconnect();
        if (!active) {
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            return;
        }
        if (list) observer?.observe(list);
        if (heading) observer?.observe(heading);
        if (sizeControl) observer?.observe(sizeControl);
        observeSample(nativeLayout?.row);
        update();
    };
    if (globalThis.document?.getElementById('WorldInfo')?.contains(list || button)) unsubscribe = onWorldInfoDrawerActiveChange(setActive);
    else setActive(true);
}

export function updateNativeLayout() {
    nativeLayout?.update();
}

export function clearNativeLayout({ keepGeometryCache = false } = {}) {
    if (!keepGeometryCache) cachedColumnGeometry = null;
    nativeLayout?.observer?.disconnect();
    nativeLayout?.cancel?.();
    nativeLayout?.list?.classList.remove('weg-native-scroll-boundary');
    nativeLayout?.list?.style.removeProperty('--weg-native-title-height');
    nativeLayout?.heading?.classList.remove('weg-native-aligned-columns');
    for (const label of nativeLayout?.heading?.children || []) {
        label.removeAttribute('data-weg-column-hidden');
        label.style.removeProperty('--weg-native-column-center');
        label.style.removeProperty('--weg-native-column-width');
    }
    nativeLayout?.button?.style.removeProperty('--weg-native-page-height');
    nativeLayout?.button?.style.removeProperty('--weg-native-page-font');
    nativeLayout = null;
}

export function restoreNativeTitleHeader() {
    const placement = promotedTitleHeader;
    promotedTitleHeader = null;
    if (!placement?.header?.isConnected || placement.header.parentElement !== placement.list || !placement.parent?.isConnected) return;
    const before = placement.next?.parentNode === placement.parent ? placement.next : null;
    placement.parent.insertBefore(placement.header, before);
}
