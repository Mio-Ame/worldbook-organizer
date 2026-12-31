import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeSettings } from '../src/core/settings.js';
import { filterAndSortInspectorBooks } from '../src/core/token-inspector.js';
import { matchesSearchTerms } from '../src/core/search-match.js';

test('C-4 Req 48 & Req 50: settings normalization & legacy showNativeCharToggleBtn migration', () => {
    const def = normalizeSettings({});
    assert.equal(def.mobileDropdownWidthMode, 'full');
    assert.equal(def.nativeCharTogglePosition, 'topbar');
    assert.equal(def.showNativeCharToggleBtn, true);

    assert.equal(normalizeSettings({ mobileDropdownWidthMode: 'right' }).mobileDropdownWidthMode, 'right');
    assert.equal(normalizeSettings({ mobileDropdownWidthMode: 'center' }).mobileDropdownWidthMode, 'center');
    assert.equal(normalizeSettings({ mobileDropdownWidthMode: 'bad' }).mobileDropdownWidthMode, 'full');

    // Legacy showNativeCharToggleBtn: false -> nativeCharTogglePosition: 'hidden'
    const migrated = normalizeSettings({ showNativeCharToggleBtn: false });
    assert.equal(migrated.nativeCharTogglePosition, 'hidden');
    assert.equal(migrated.showNativeCharToggleBtn, false);

    // Explicit nativeCharTogglePosition overrides legacy flag
    const explicit = normalizeSettings({ showNativeCharToggleBtn: false, nativeCharTogglePosition: 'editor' });
    assert.equal(explicit.nativeCharTogglePosition, 'editor');
    assert.equal(explicit.showNativeCharToggleBtn, true);

    const hidden = normalizeSettings({ nativeCharTogglePosition: 'hidden' });
    assert.equal(hidden.nativeCharTogglePosition, 'hidden');
    assert.equal(hidden.showNativeCharToggleBtn, false);
});

test('C-4 Req 66: filterAndSortInspectorBooks uses multi-term AND matching across book & entry fields', () => {
    const books = [
        {
            name: 'Fantasy_World_A',
            displayTitle: '幻想世界',
            entries: [
                { uid: 1, title: 'Dragon Guild Lore', keys: ['dragon', 'guild'], constant: false, disabled: false, tokens: 120, originalIndex: 0 },
                { uid: 2, title: 'Tavern Menu', keys: ['food'], constant: true, disabled: false, tokens: 80, originalIndex: 1 },
            ],
        },
    ];
    const hitEntry = filterAndSortInspectorBooks(books, { query: 'dragon lore' });
    assert.equal(hitEntry.length, 1);
    assert.equal(hitEntry[0].entries.length, 1);
    assert.equal(hitEntry[0].entries[0].uid, 1);

    const hitBook = filterAndSortInspectorBooks(books, { query: 'fantasy 幻想' });
    assert.equal(hitBook.length, 1);
    assert.equal(hitBook[0].entries.length, 2);

    const miss = filterAndSortInspectorBooks(books, { query: 'dragon nonexistent' });
    assert.equal(miss.length, 0);
    assert.equal(matchesSearchTerms('Alpha Beta Gamma', 'gamma alpha'), true);
});

test('C-4 picker-search.js: unified multi-term AND matching and default placeholder', async () => {
    const {
        DEFAULT_PICKER_SEARCH_PLACEHOLDER,
        matchesPickerSearch,
        pickerSearchHtml,
    } = await import('../src/native-filter/picker-search.js');

    assert.equal(matchesPickerSearch('Fantasy Dragon Lore', 'dragon fantasy'), true);
    assert.equal(matchesPickerSearch('Fantasy Dragon Lore', '  FANTASY\u3000lore  '), true);
    assert.equal(matchesPickerSearch('Fantasy Dragon Lore', 'dragon sci-fi'), false);
    assert.equal(matchesPickerSearch('Any Book', '   '), true);

    const htmlDefault = pickerSearchHtml('wbo-test-search');
    assert.match(htmlDefault, new RegExp(`placeholder="${DEFAULT_PICKER_SEARCH_PLACEHOLDER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    assert.match(htmlDefault, /spellcheck="false"/);
});
