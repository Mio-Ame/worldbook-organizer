/**
 * desktop extras / character-bind / standard world-info popup enhancement.
 *
 * Move-only slice of src/native-filter.js (original lines 6141-6705). Not a single body was
 * rewritten: the declarations are byte-identical and the surrounding wiring is import/export
 * only. The hub re-imports whatever it still calls, so import sites outside did not change.
 */

import { SPECIAL_GROUPS } from '../core.js';
import {
    _latestClassification,
    _latestSettings,
    _observersActive,
    bindDrawerSafeBubbleGuard,
    bindSelect2PinHandlers,
    buildPopupGroupedSections,
    customSelect2Matcher,
    ensureSelect2RowsHavePinBtn,
    escHtml,
    isNativeMobileSelectMode,
    patchExistingSelect2InPlace,
    renderSelect2OptionResult,
    restoreSelect2Options,
    unbindDrawerSafeBubbleGuard,
} from './runtime-state.js';
import { attachGroupedSelectControl } from './grouped-select-control.js';
import { createDropdownFilterBar } from './dropdown-bar.js';
import { getCurrentCharacterAvatar } from '../host.js';
import { mountDesktopBindingTheme } from './enhanced-theme.js';
import { installGlobalScrollOcclusion } from './scroll-occlusion.js';

export const _extrasCleanups = new Map();

export const _extrasWaitTimers = new Set();


function enhanceDesktopExtrasSelect2(extrasSelect, currentAvatar) {
    const $ = globalThis.jQuery;
    if (!$ || !extrasSelect || !_observersActive) return;
    const $sel = $(extrasSelect);
    if (!$sel.data('select2')) return;
    _extrasCleanups.get(extrasSelect)?.();
    let active = true;
    let frame = null;
    let dropdownCleanup = null;
    const clearDropdown = () => {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        dropdownCleanup?.();
        dropdownCleanup = null;
    };
    const dispose = () => {
        active = false;
        clearDropdown();
        $sel.off('.wboExtras');
        restoreSelect2Options($sel);
        for (const group of extrasSelect.querySelectorAll('optgroup[data-wbo-group]')) group.replaceWith(...group.children);
        _extrasCleanups.delete(extrasSelect);
    };
    _extrasCleanups.set(extrasSelect, dispose);

    const rebuildExtrasOptgroups = () => {
        // First unwrap any existing optgroups without losing option.selected
        const existingGroups = Array.from(extrasSelect.querySelectorAll('optgroup'));
        if (existingGroups.length > 0) {
            const unwrapFrag = document.createDocumentFragment();
            for (const g of existingGroups) {
                while (g.firstChild) unwrapFrag.appendChild(g.firstChild);
                g.remove();
            }
            extrasSelect.appendChild(unwrapFrag);
        }

        const { bareBooks, sections } = buildPopupGroupedSections(extrasSelect, {
            currentAvatar,
            prioritizeCharGroup: false,
            pinSelectedSection: true,
        });
        const optMap = new Map();
        for (const opt of Array.from(extrasSelect.querySelectorAll('option'))) {
            if (opt.value !== '') optMap.set(opt.value, opt);
        }

        if (sections.length >= 2) {
            const frag = document.createDocumentFragment();
            for (const b of bareBooks) {
                const opt = optMap.get(b.value);
                if (opt) frag.appendChild(opt);
            }
            for (const sec of sections) {
                const grp = document.createElement('optgroup');
                grp.label = `${sec.name} (${sec.books.length})`;
                grp.setAttribute('data-wbo-group', sec.id);
                for (const b of sec.books) {
                    const opt = optMap.get(b.value);
                    if (opt) grp.appendChild(opt);
                }
                if (grp.childElementCount > 0) frag.appendChild(grp);
            }
            extrasSelect.appendChild(frag);
        } else if (bareBooks.length > 0) {
            const frag = document.createDocumentFragment();
            for (const b of bareBooks) {
                const opt = optMap.get(b.value);
                if (opt) frag.appendChild(opt);
            }
            for (const sec of sections) {
                for (const b of sec.books) {
                    const opt = optMap.get(b.value);
                    if (opt) frag.appendChild(opt);
                }
            }
            extrasSelect.appendChild(frag);
        }
    };

    rebuildExtrasOptgroups();

    patchExistingSelect2InPlace($sel, {
        matcher: customSelect2Matcher,
        templateResult: (state) => renderSelect2OptionResult(state, { showGroupPill: false }),
    });

    const localCollapsed = {};
    if (_latestSettings?.autoHideInCharBindPopup) {
        localCollapsed[SPECIAL_GROUPS.CHARACTER] = true;
    }
    let activePillId = SPECIAL_GROUPS.ALL;

    $sel.off('select2:opening.wboExtras select2:open.wboExtras')
        .on('select2:opening.wboExtras', () => {
            if (!active || !_observersActive) return;
            rebuildExtrasOptgroups();
        })
        .on('select2:close.wboExtras', clearDropdown)
        .on('select2:open.wboExtras', () => {
        clearDropdown();
        frame = requestAnimationFrame(() => {
            frame = null;
            if (!active || !_observersActive || !extrasSelect.isConnected) return;
            const inst = $sel.data('select2');
            const dropdownEl = inst?.$dropdown?.[0];
            if (!(dropdownEl instanceof HTMLElement)) return;
            const resultsList = dropdownEl.querySelector('.select2-results__options');
            if (!(resultsList instanceof HTMLElement)) return;
            const cleanups = [mountDesktopBindingTheme(dropdownEl, resultsList, extrasSelect, 'character-extra-desktop')];
            const listen = (target, type, handler, options) => {
                target.addEventListener(type, handler, options);
                cleanups.push(() => target.removeEventListener(type, handler, options));
            };
            dropdownCleanup = () => {
                for (const cleanup of cleanups) cleanup();
                dropdownEl.querySelectorAll('.wbo-extras-search-wrap, .wbo-dd-filter-bar, .wbo-s2-pin-btn').forEach((node) => node.remove());
                for (const node of [resultsList, ...resultsList.querySelectorAll('[data-wbo-dd-group]')]) {
                    node.classList.remove('wbo-s2-li-flex', 'wbo-dd-group-head', 'is-isolated', 'wbo-dd-group-hidden', 'wbo-dd-collapsed');
                    delete node.dataset.wboDdGroup;
                }
                delete resultsList.dataset.wboExtrasPinBound;
                delete resultsList.dataset.wboExtrasListBound;
                delete resultsList._wboExtrasState;
                unbindDrawerSafeBubbleGuard(dropdownEl);
            };

            ensureSelect2RowsHavePinBtn(resultsList);
            if (resultsList.dataset.wboExtrasPinBound !== '1') {
                resultsList.dataset.wboExtrasPinBound = '1';
                bindDrawerSafeBubbleGuard(dropdownEl);
                cleanups.push(bindSelect2PinHandlers(resultsList));
                const pinObs = new MutationObserver(() => ensureSelect2RowsHavePinBtn(resultsList));
                pinObs.observe(resultsList, { childList: true });
                cleanups.push(() => pinObs.disconnect());
            }

            const resultsContainer = dropdownEl.querySelector('.select2-results');
            const nativeSearchField = extrasSelect.parentElement?.querySelector('.select2-search__field');
            let syncGroups = () => {};
            let searchFrame = null;
            const scheduleSyncGroups = () => {
                if (searchFrame !== null) cancelAnimationFrame(searchFrame);
                searchFrame = requestAnimationFrame(() => {
                    searchFrame = null;
                    if (active && _observersActive) syncGroups();
                });
            };
            cleanups.push(() => {
                if (searchFrame !== null) cancelAnimationFrame(searchFrame);
                searchFrame = null;
            });

            // WHY: Select2 4.1 multi-select omits a visible input inside .select2-search--dropdown
            // (it either leaves the span empty/hidden or relies on an inline selection input);
            // inject a theme-inheriting dropdown search box above the group pills on desktop.
            let injectedSearchInput = null;
            let injectedClearBtn = null;
            const existingNativeInput = dropdownEl.querySelector('.select2-search--dropdown:not(.wbo-extras-search-wrap) input.select2-search__field');
            const existingNativeRect = existingNativeInput instanceof HTMLInputElement
                ? existingNativeInput.getBoundingClientRect()
                : null;
            const hasVisibleNativeSearch = existingNativeInput instanceof HTMLInputElement
                && !existingNativeInput.hidden
                && Boolean(existingNativeRect && existingNativeRect.height >= 16 && existingNativeRect.width >= 40)
                && getComputedStyle(existingNativeInput).display !== 'none'
                && getComputedStyle(existingNativeInput).visibility !== 'hidden';
            if (!hasVisibleNativeSearch && resultsContainer?.parentElement) {
                dropdownEl.querySelector('.wbo-extras-search-wrap')?.remove();
                const searchWrap = document.createElement('span');
                searchWrap.className = 'select2-search select2-search--dropdown wbo-extras-search-wrap';
                const searchInput = document.createElement('input');
                searchInput.type = 'search';
                searchInput.className = 'select2-search__field wbo-extras-search-input';
                searchInput.placeholder = '搜索世界书...';
                searchInput.setAttribute('aria-label', '搜索世界书');
                searchInput.setAttribute('role', 'searchbox');
                searchInput.autocomplete = 'off';
                searchInput.spellcheck = false;
                const clearBtn = document.createElement('button');
                clearBtn.type = 'button';
                clearBtn.className = 'wbo-extras-search-clear';
                clearBtn.setAttribute('aria-label', '清空搜索');
                clearBtn.textContent = '×';
                const initialQuery = nativeSearchField instanceof HTMLInputElement ? nativeSearchField.value : '';
                searchInput.value = initialQuery;
                clearBtn.hidden = initialQuery.length === 0;
                searchWrap.append(searchInput, clearBtn);
                resultsContainer.parentElement.insertBefore(searchWrap, resultsContainer);
                injectedSearchInput = searchInput;
                injectedClearBtn = clearBtn;

                let composing = false;
                const applyFallbackDomFilter = (term) => {
                    const q = String(term || '').trim().toLowerCase();
                    const groups = resultsList.querySelectorAll(':scope > li.select2-results__option--group');
                    if (groups.length > 0) {
                        groups.forEach((grp) => {
                            let visibleInGroup = 0;
                            grp.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)').forEach((row) => {
                                const hay = `${row.textContent || ''} ${row.querySelector('[data-wbo-world]')?.getAttribute('data-wbo-world') || ''}`.toLowerCase();
                                const matched = !q || hay.includes(q);
                                row.style.display = matched ? '' : 'none';
                                if (matched) visibleInGroup++;
                            });
                            grp.style.display = (!q || visibleInGroup > 0) ? '' : 'none';
                        });
                    } else {
                        resultsList.querySelectorAll('li.select2-results__option:not(.select2-results__option--group)').forEach((row) => {
                            const hay = `${row.textContent || ''} ${row.querySelector('[data-wbo-world]')?.getAttribute('data-wbo-world') || ''}`.toLowerCase();
                            row.style.display = (!q || hay.includes(q)) ? '' : 'none';
                        });
                    }
                };
                const runDropdownSearch = (term) => {
                    clearBtn.hidden = term.length === 0;
                    if (nativeSearchField instanceof HTMLInputElement && nativeSearchField.value !== term) {
                        nativeSearchField.value = term;
                    }
                    if (typeof inst?.trigger === 'function') {
                        try { inst.trigger('query', { term }); } catch { applyFallbackDomFilter(term); }
                    } else {
                        applyFallbackDomFilter(term);
                    }
                    scheduleSyncGroups();
                };
                listen(searchWrap, 'mousedown', (ev) => ev.stopPropagation());
                listen(searchWrap, 'click', (ev) => ev.stopPropagation());
                listen(searchInput, 'compositionstart', () => { composing = true; });
                listen(searchInput, 'compositionend', () => {
                    composing = false;
                    runDropdownSearch(searchInput.value);
                });
                listen(searchInput, 'input', () => {
                    clearBtn.hidden = searchInput.value.length === 0;
                    if (composing) return;
                    runDropdownSearch(searchInput.value);
                });
                listen(searchInput, 'keydown', (ev) => {
                    if (ev.key === 'Escape' && searchInput.value.length > 0) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        searchInput.value = '';
                        runDropdownSearch('');
                    }
                });
                listen(clearBtn, 'mousedown', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                });
                listen(clearBtn, 'click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    searchInput.value = '';
                    runDropdownSearch('');
                    searchInput.focus({ preventScroll: true });
                });
            }

            if (nativeSearchField instanceof HTMLInputElement && nativeSearchField.dataset.wboExtrasSearch !== '1') {
                nativeSearchField.dataset.wboExtrasSearch = '1';
                listen(nativeSearchField, 'input', () => {
                    if (injectedSearchInput && injectedSearchInput.value !== nativeSearchField.value) {
                        injectedSearchInput.value = nativeSearchField.value;
                        if (injectedClearBtn) injectedClearBtn.hidden = nativeSearchField.value.length === 0;
                    }
                    scheduleSyncGroups();
                });
                cleanups.push(() => {
                    delete nativeSearchField.dataset.wboExtrasSearch;
                });
            }

            const labelToId = new Map();
            const pillSections = [];
            extrasSelect.querySelectorAll('optgroup[data-wbo-group]').forEach((og) => {
                const gid = og.getAttribute('data-wbo-group');
                const lbl = og.label || '';
                if (gid && lbl) {
                    labelToId.set(lbl, gid);
                    pillSections.push({ id: gid, label: lbl.replace(/\s*\((\d+)\)$/, '').trim() || lbl });
                }
            });
            const scrollOcclusion = installGlobalScrollOcclusion(resultsList, {
                titleSelector: '.wbo-dd-group-head, .wbo-global-group-head, .wbo-global-group-heading',
                rowSelector: 'li.select2-results__option:not(.select2-results__option--group, .select2-results__message)',
            });
            cleanups.push(() => scrollOcclusion.dispose());
            if (pillSections.length < 2) {
                scrollOcclusion.refresh();
                return;
            }
            dropdownEl.querySelector('.wbo-dd-filter-bar')?.remove();
            const built = createDropdownFilterBar(pillSections, activePillId, '', { namesOnly: true });
            const barEl = built.barEl;
            if (typeof built.dispose === 'function') cleanups.push(built.dispose);

            syncGroups = () => {
                const hasNativeQuery = nativeSearchField instanceof HTMLInputElement && nativeSearchField.value.trim().length > 0;
                const hasInjectedQuery = injectedSearchInput instanceof HTMLInputElement && injectedSearchInput.value.trim().length > 0;
                const searching = hasNativeQuery || hasInjectedQuery;
                const isIsolated = !searching && activePillId !== SPECIAL_GROUPS.ALL;
                resultsList.querySelectorAll(':scope > li.select2-results__option--group').forEach((li) => {
                    const head = li.querySelector(':scope > .select2-results__group');
                    if (!(head instanceof HTMLElement)) return;
                    const gid = labelToId.get((head.textContent || '').trim());
                    if (!gid) return;
                    head.classList.add('wbo-dd-group-head');
                    head.classList.toggle('is-isolated', isIsolated);
                    head.setAttribute('data-wbo-dd-group', gid);
                    li.classList.toggle('wbo-dd-group-hidden', isIsolated && gid !== activePillId);
                    li.classList.toggle('wbo-dd-collapsed', !searching && !isIsolated && Boolean(localCollapsed[gid]));
                });
                scrollOcclusion.refresh();
            };

            barEl.addEventListener('mousedown', (ev) => ev.stopPropagation());
            barEl.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const btn = ev.target instanceof Element ? ev.target.closest('.wbo-dd-pill') : null;
                if (!btn) return;
                ev.preventDefault();
                const gid = btn.getAttribute('data-wbo-pill') || SPECIAL_GROUPS.ALL;
                activePillId = (gid === activePillId && gid !== SPECIAL_GROUPS.ALL) ? SPECIAL_GROUPS.ALL : gid;
                barEl.querySelectorAll('.wbo-dd-pill').forEach((b) => {
                    b.classList.toggle('is-active', b.getAttribute('data-wbo-pill') === activePillId);
                });
                syncGroups();
                resultsList.scrollTop = 0;
                scrollOcclusion.refresh();
            });

            resultsList._wboExtrasState = {
                getActivePillId: () => activePillId,
                localCollapsed,
                syncGroups,
            };
            if (resultsList.dataset.wboExtrasListBound !== '1') {
                resultsList.dataset.wboExtrasListBound = '1';
                bindDrawerSafeBubbleGuard(dropdownEl);
                listen(resultsList, 'mousedown', (ev) => {
                    const head = ev.target instanceof Element ? ev.target.closest('.wbo-dd-group-head') : null;
                    if (!head) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    const st = resultsList._wboExtrasState;
                    if (!st || st.getActivePillId() !== SPECIAL_GROUPS.ALL) return;
                    const gid = head.getAttribute('data-wbo-dd-group');
                    if (!gid) return;
                    st.localCollapsed[gid] = !st.localCollapsed[gid];
                    st.syncGroups();
                }, true);
                listen(resultsList, 'mouseup', (ev) => {
                    if (ev.target instanceof Element && ev.target.closest('.wbo-dd-group-head')) {
                        ev.preventDefault();
                        ev.stopPropagation();
                    }
                }, true);
                listen(resultsList, 'click', (ev) => {
                    if (ev.target instanceof Element && ev.target.closest('.wbo-dd-group-head')) {
                        ev.preventDefault();
                        ev.stopPropagation();
                    }
                }, true);
            }

            if (resultsContainer) {
                resultsContainer.parentElement?.insertBefore(barEl, resultsContainer);
            }
            syncGroups();
        });
    });
}

/**
 * Enhance a dynamically opened `.character_world` ("Link to World Info") popup:
 * - Zero intrusive top filter bars!
 * - Primary Worldbook gets an in-place grouped+searchable dropdown pinning `当前角色` first
 *   and keeping `角色世界书` easily accessible (collapsed by default if `autoHideInCharBindPopup`).
 * - Extra Worldbooks get grouped `<optgroup>` + in-dropdown pills on desktop Select2,
 *   and an in-place multi-select grouped+searchable dropdown on mobile!
 * @param {HTMLElement} charWorldEl
 */
/**
 * Group a desktop single-select worldbook `<select>` in place (no custom popover), so the host's
 * own Select2 keeps opening right under the select box.
 * @param {HTMLSelectElement} selectEl
 * @param {string | null} currentAvatar
 */

function groupDesktopSingleWorldSelect(selectEl, currentAvatar) {
    if (!(selectEl instanceof HTMLSelectElement) || selectEl.dataset.wboSingleGrouped === '1') return;
    const $jq = globalThis.jQuery;
    if (!$jq || !_latestClassification) return;
    const { bareBooks, sections } = buildPopupGroupedSections(selectEl, {
        currentAvatar,
        prioritizeCharGroup: true,
    });
    if (sections.length === 0 && bareBooks.length === 0) return;
    const optMap = new Map();
    for (const opt of Array.from(selectEl.querySelectorAll('option'))) {
        if (opt.value !== '') optMap.set(opt.value, opt);
    }
    const existingGroups = Array.from(selectEl.querySelectorAll('optgroup'));
    if (existingGroups.length > 0) {
        const unwrap = document.createDocumentFragment();
        for (const group of existingGroups) {
            while (group.firstChild) unwrap.appendChild(group.firstChild);
            group.remove();
        }
        selectEl.appendChild(unwrap);
    }
    const build = document.createDocumentFragment();
    for (const book of bareBooks) {
        const opt = optMap.get(book.value);
        if (opt) build.appendChild(opt);
    }
    for (const section of sections) {
        const group = document.createElement('optgroup');
        group.label = `${section.name} (${section.books.length})`;
        group.setAttribute('data-wbo-group', section.id);
        for (const book of section.books) {
            const opt = optMap.get(book.value);
            if (opt) group.appendChild(opt);
        }
        if (group.childElementCount > 0) build.appendChild(group);
    }
    selectEl.appendChild(build);
    selectEl.dataset.wboSingleGrouped = '1';
    $jq(selectEl).trigger('change.select2');
}

/**
 * Render one option of a single-select worldbook dropdown with the plugin's friendly title.
 * @param {any} state
 */

function renderSingleWorldResult(state) {
    if (!state.id) return state.text;
    const realName = String(state.element?.dataset?.wboRealName || state.text || '').trim();
    const meta = _latestClassification?.byName?.get(realName);
    if (!meta) return state.text;
    const $jq = globalThis.jQuery;
    if (!$jq) return state.text;
    return $jq(`<span class="wbo-s2-item" data-wbo-world="${escHtml(meta.realName)}">
        <span class="wbo-s2-main">
            <span class="wbo-s2-title">${escHtml(meta.primaryTitle)}</span>
            ${meta.subtitle ? `<span class="wbo-s2-sub">${escHtml(meta.subtitle)}</span>` : ''}
        </span>
    </span>`);
}

/**
 * @param {any} state
 */

function renderSingleWorldSelection(state) {
    if (!state.id) return state.text;
    const meta = _latestClassification?.byName?.get(String(state.element?.dataset?.wboRealName || state.text || '').trim());
    return meta?.primaryTitle || state.text;
}

/**
 * Give the bind-popup primary worldbook dropdown the same group pills as the ordinary picker:
 * the optgroups already carry `data-wbo-group`, so a pill simply shows one of them (U2).
 * @param {HTMLSelectElement} selectEl
 */

function attachBindWorldGroupPills(selectEl) {
    const $jq = globalThis.jQuery;
    if (!$jq || !(selectEl instanceof HTMLSelectElement)) return;
    if (selectEl.dataset.wboBindPills === '1') return;
    selectEl.dataset.wboBindPills = '1';

    let detachCurrent = null;
    const onOpen = () => {
        detachCurrent?.();
        detachCurrent = null;
        const inst = $jq(selectEl).data('select2');
        const dropdownEl = inst?.$dropdown?.[0];
        if (!(dropdownEl instanceof HTMLElement)) return;
        const results = dropdownEl.querySelector('.select2-results__options');
        if (!(results instanceof HTMLElement) || !results.parentElement) return;
        const groups = [...selectEl.querySelectorAll('optgroup[data-wbo-group]')].map((og) => ({
            id: og.getAttribute('data-wbo-group'),
            label: (og.label || '').replace(/\s*\(\d+\)\s*$/, '').trim() || og.label || '',
            rawLabel: og.label || '',
        }));
        if (groups.length === 0) return;

        let activeId = SPECIAL_GROUPS.ALL;
        const built = createDropdownFilterBar(
            // 全部 is rendered by the shared filter bar itself.
            groups.map((group) => ({ id: group.id, label: group.label })),
            activeId,
        );
        const barEl = built.barEl;
        barEl.classList.add('wbo-bind-dd-bar');
        const byLabel = new Map();
        for (const group of groups) {
            byLabel.set(group.rawLabel, group.id);
            byLabel.set(group.label, group.id);
        }
        const applyFilter = () => {
            results.querySelectorAll(':scope > li').forEach((li) => {
                if (!(li instanceof HTMLElement)) return;
                if (li.classList.contains('select2-results__option--group')) {
                    const label = li.getAttribute('aria-label')
                        || li.querySelector('.select2-results__group')?.textContent?.trim()
                        || '';
                    const gid = byLabel.get(label) || byLabel.get(label.replace(/\s*\(\d+\)\s*$/, '').trim());
                    li.style.display = activeId === SPECIAL_GROUPS.ALL || gid === activeId ? '' : 'none';
                    return;
                }
                if (li.classList.contains('select2-results__message')) return;
                // Bare (ungrouped) rows only belong to 全部.
                li.style.display = activeId === SPECIAL_GROUPS.ALL ? '' : 'none';
            });
        };
        barEl.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
        });
        barEl.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const btn = ev.target instanceof Element ? ev.target.closest('.wbo-dd-pill') : null;
            if (!btn) return;
            ev.preventDefault();
            activeId = btn.getAttribute('data-wbo-pill') || SPECIAL_GROUPS.ALL;
            barEl.querySelectorAll('.wbo-dd-pill').forEach((pill) => {
                pill.classList.toggle('is-active', pill.getAttribute('data-wbo-pill') === activeId);
            });
            applyFilter();
        });
        results.parentElement.insertBefore(barEl, results);
        const disposeTheme = mountDesktopBindingTheme(dropdownEl, results, selectEl, 'character-primary-desktop');
        const observer = new MutationObserver(applyFilter);
        observer.observe(results, { childList: true });
        applyFilter();
        detachCurrent = () => {
            observer.disconnect();
            disposeTheme();
            results.querySelectorAll(':scope > li').forEach((li) => {
                if (li instanceof HTMLElement) li.style.display = '';
            });
            try { built.dispose?.(); } catch { /* ignore */ }
            barEl.remove();
            detachCurrent = null;
        };
    };
    $jq(selectEl)
        .off('select2:open.wboBindPills select2:close.wboBindPills')
        .on('select2:open.wboBindPills', onOpen)
        .on('select2:close.wboBindPills', () => {
            detachCurrent?.();
        });
    _extrasCleanups.set(selectEl, () => {
        detachCurrent?.();
        $jq(selectEl).off('.wboBindPills');
        delete selectEl.dataset.wboBindPills;
        _extrasCleanups.delete(selectEl);
    });
}

/**
 * Give a desktop single worldbook select the same in-place experience as the extras select:
 * searchable, grouped optgroups, friendly titles, and a dropdown anchored under the select.
 * @param {HTMLSelectElement} selectEl
 * @param {string | null} currentAvatar
 * @param {HTMLElement | null} hostEl
 */

function enhanceDesktopSingleWorldSelect2(selectEl, currentAvatar, hostEl) {
    const $jq = globalThis.jQuery;
    if (!$jq || !(selectEl instanceof HTMLSelectElement)) return;
    if (selectEl.dataset.wboSingleEnhanced === '1') {
        groupDesktopSingleWorldSelect(selectEl, currentAvatar);
        attachBindWorldGroupPills(selectEl);
        return;
    }
    const config = {
        width: '100%',
        minimumResultsForSearch: 0,
        templateResult: renderSingleWorldResult,
        templateSelection: renderSingleWorldSelection,
    };
    if (hostEl instanceof HTMLElement) config.dropdownParent = $jq(hostEl);
    if ($jq(selectEl).data('select2')) {
        $jq(selectEl).select2(config);
    } else {
        $jq(selectEl).select2({ ...config, placeholder: '--- 无主世界书 ---', allowClear: true });
    }
    groupDesktopSingleWorldSelect(selectEl, currentAvatar);
    attachBindWorldGroupPills(selectEl);
    selectEl.dataset.wboSingleEnhanced = '1';
}


export function enhanceCharBindPopup(charWorldEl) {
    if (!charWorldEl || charWorldEl.dataset.wboEnhanced === '1') return;
    if (!_latestClassification || !_latestSettings) return;
    if (_latestSettings.adaptCharBindPopup === false) return;
    charWorldEl.dataset.wboEnhanced = '1';

    const primarySelect = charWorldEl.querySelector('.character_world_info_selector');
    const extrasSelect = charWorldEl.querySelector('.character_extra_world_info_selector');
    if (!primarySelect && !extrasSelect) return;

    const currentAvatar = getCurrentCharacterAvatar();
    const collapseChar = Boolean(_latestSettings.autoHideInCharBindPopup);

    // Primary worldbook: on desktop stay with the host's own Select2 (it opens right under the
    // select and never drifts); only rebuild its optgroups so the list is grouped. On mobile the
    // host has no Select2, so keep the plugin's grouped control.
    if (primarySelect instanceof HTMLSelectElement) {
        if (isNativeMobileSelectMode()) {
            attachGroupedSelectControl(primarySelect, {
                multiple: false,
                diagnosticRole: 'character-primary',
                currentAvatar,
                collapseCharByDefault: false,
                prioritizeCharGroup: true,
                placeholder: '--- 无主世界书 ---',
            });
        } else {
            let primaryAttempts = 0;
            const waitPrimarySelect2 = () => {
                if (!_observersActive || !primarySelect.isConnected) return;
                const $jq = globalThis.jQuery;
                const hasS2 = Boolean($jq && ($jq(primarySelect).data('select2') || $jq(primarySelect).hasClass('select2-hidden-accessible')));
                if (hasS2) {
                    enhanceDesktopSingleWorldSelect2(primarySelect, currentAvatar, charWorldEl);
                    return;
                }
                if (primaryAttempts < 0) {
                    primaryAttempts += 1;
                    setTimeout(waitPrimarySelect2, 60);
                    return;
                }
                // The host never initialized Select2 here: do it ourselves so the list is
                // searchable, grouped and anchored under the select.
                enhanceDesktopSingleWorldSelect2(primarySelect, currentAvatar, charWorldEl);
            };
            waitPrimarySelect2();
        }
    }

    // Extra worldbooks:
    // - On desktop (`!isNativeMobileSelectMode()`), SillyTavern ALWAYS initializes Select2 inside `Popup.onOpen`
    //   (which may run slightly after the `<dialog>` is appended!). Wait cleanly for Select2 and patch it in place;
    //   NEVER attach a duplicate native trigger button below desktop Select2!
    // - On mobile (`isNativeMobileSelectMode()`), SillyTavern skips Select2 -> attach our clean single-line
    //   grouped+searchable multi-select control.
    if (extrasSelect instanceof HTMLSelectElement) {
        if (isNativeMobileSelectMode()) {
            attachGroupedSelectControl(extrasSelect, {
                multiple: true,
                diagnosticRole: 'character-extra',
                currentAvatar,
                collapseCharByDefault: false,
                prioritizeCharGroup: false,
                placeholder: '未选择附加世界书，点击选择...',
            });
        } else {
            let attempts = 0;
            const later = (delay) => {
                const timer = setTimeout(() => { _extrasWaitTimers.delete(timer); waitDesktopSelect2(); }, delay);
                _extrasWaitTimers.add(timer);
            };
            const waitDesktopSelect2 = () => {
                if (!_observersActive || !extrasSelect.isConnected) return;
                const $ = globalThis.jQuery;
                const hasS2 = Boolean($ && ($(extrasSelect).data('select2') || $(extrasSelect).hasClass('select2-hidden-accessible')));
                if (hasS2) {
                    enhanceDesktopExtrasSelect2(extrasSelect, currentAvatar);
                    return;
                }
                if (attempts < 10) {
                    attempts += 1;
                    later(60);
                }
            };
            later(40);
        }
    }
}

/**
 * Enhance any standard SillyTavern single-select worldbook popup
 * (User Persona / Chat / Move-Copy Entry) with the same clean in-place grouped+searchable dropdown!
 * Zero external filter bars glued above the popup!
 *
 * @param {HTMLElement} hostContainer
 * @param {HTMLSelectElement} selectEl
 * @param {{ settingKey: string }} opts
 */

export function enhanceStandardWorldSelectPopup(hostContainer, selectEl, { settingKey }) {
    if (!hostContainer || !selectEl || selectEl.dataset.wboEnhanced === '1') return;
    if (!_latestClassification || !_latestSettings) return;
    if (settingKey && _latestSettings[settingKey] === false) return;
    selectEl.dataset.wboEnhanced = '1';
    const diagnosticRole = settingKey === 'adaptMoveEntryPopup' ? 'move-copy-target'
        : settingKey === 'adaptPersonaBindPopup' ? 'persona-bind'
            : settingKey === 'adaptChatBindPopup' ? 'chat-bind' : null;

    attachGroupedSelectControl(selectEl, {
        multiple: false,
        diagnosticRole,
        currentAvatar: null,
        collapseCharByDefault: !Boolean(_latestSettings.showCharBooks),
        prioritizeCharGroup: false,
        placeholder: selectEl.querySelector('option[value=""]')?.textContent?.trim() || '--- 无 ---',
    });
}

/** @type {(() => void) | null} */
