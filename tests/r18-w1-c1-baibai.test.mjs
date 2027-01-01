import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('C-1 Path B: 3 anti-teardown guard points keep mobile overlay trigger alive alongside Select2', () => {
    const src = read('src/native-filter.js');

    // Guard 1: applyEditorWorldSelectFilter keeps mobileOverlay active even when hasSelect2 is true
    assert.match(
        src,
        /syncMobileEditorTrigger\(selectEl,\s*Boolean\(mobileOverlay\s*\|\|\s*\(!hasSelect2/,
        'applyEditorWorldSelectFilter must preserve mobileOverlay trigger when Select2 is present',
    );

    // Guard 2: reconcileEditorEntrypoint only tears down trigger on non-mobile (!isNativeMobileSelectMode())
    assert.match(
        src,
        /function reconcileEditorEntrypoint\(selectEl\)[\s\S]*?if \(bound && !isNativeMobileSelectMode\(\)\) syncMobileEditorTrigger\(selectEl,\s*false\);/,
        'reconcileEditorEntrypoint must NOT tear down mobile trigger in native mobile mode',
    );

    // Guard 3: syncExternalEditorFilter preserves mobileOverlay trigger
    assert.match(
        src,
        /syncMobileEditorTrigger\(select,\s*Boolean\(mobileOverlay\s*\|\|\s*\(native/,
        'syncExternalEditorFilter must preserve mobileOverlay trigger',
    );

    // Overlay placement attaches wbo-mobile-trigger-host & wbo-mobile-trigger-overlay
    assert.match(src, /bound\.classList\.add\('wbo-mobile-trigger-host'\)/);
    assert.match(src, /trigger\.classList\.add\('wbo-mobile-trigger-overlay'\)/);
});

test('C-1 Path B: select2:opening is intercepted with ev.preventDefault() at window, selectEl, and sheet layers', () => {
    const nfSrc = read('src/native-filter.js');
    const mpSrc = read('src/native-filter/mobile-editor-picker.js');

    // 1. Window-level select2:opening guard
    assert.match(
        nfSrc,
        /if \(ev\?\.target\?\.id === 'world_editor_select'\)\s*\{\s*if \(editorCompatibilityYield\(_latestSettings, ev.target\)\) return;\s*if \(isNativeMobileSelectMode\(\) && _mobileEditorTrigger\?\.isConnected\)\s*\{\s*ev\.preventDefault\?\.\(\);\s*return;\s*\}/,
        'window-level select2:opening handler must preventDefault in mobile Path B overlay',
    );

    // 2. Direct #world_editor_select element-level select2:opening.wboMobilePathB guard & cleanup
    assert.match(
        nfSrc,
        /\$jq\(selectEl\)\?\.off\?\.\('select2:opening\.wboMobilePathB'\)\?\.on\?\.\('select2:opening\.wboMobilePathB',\s*\(ev\)\s*=>\s*\{\s*if \(isNativeMobileSelectMode\(\) && _mobileEditorTrigger\?\.isConnected\)\s*\{\s*ev\.preventDefault\?\.\(\);\s*\}\s*\}\);/,
        'syncMobileEditorTrigger must bind direct select2:opening.wboMobilePathB interception on #world_editor_select',
    );
    assert.match(
        nfSrc,
        /\$jq\(selectEl\)\?\.off\?\.\('select2:opening\.wboMobilePathB'\)/,
        'syncMobileEditorTrigger(selectEl, false) must clean up select2:opening.wboMobilePathB',
    );

    // 3. Sheet-level select2:opening.wboMobileSheet guard & cleanup while picker sheet is open
    assert.match(
        mpSrc,
        /\$sheetJq\(selectEl\)\?\.off\?\.\('select2:opening\.wboMobileSheet'\)\?\.on\?\.\('select2:opening\.wboMobileSheet',\s*\(ev\)\s*=>\s*\{\s*ev\.preventDefault\?\.\(\);\s*\}\);/,
        'openMobileEditorPickerSheet must preventDefault select2:opening while sheet is open',
    );
    assert.match(
        mpSrc,
        /if \(\$sheetJq\) \$sheetJq\(selectEl\)\?\.off\?\.\('select2:opening\.wboMobileSheet'\);/,
        'runPickerCloseCleanup must unbind select2:opening.wboMobileSheet',
    );
});

test('C-1 Path B: mobile editor selection performs change + change.select2 dual sync and preserves host DOM guard', () => {
    const mpSrc = read('src/native-filter/mobile-editor-picker.js');
    const rowSyncSrc = read('src/entry-groups/native-row-sync.js');

    // Dual sync: native change + jQuery change.select2
    assert.match(mpSrc, /dispatchEvent\(new Event\('change',\s*\{\s*bubbles:\s*true\s*\}\)\)/);
    assert.match(mpSrc, /\$\(selectEl\)\.trigger\('change\.select2'\)/);

    // Preserve required host DOM class matching in native-row-sync.js
    assert.match(rowSyncSrc, /bai-bai-wi-mobile-/);
});

test('C-1 G#50: data-mp-val + selectionGeneration lock prevents mis-selection and outer-edge taps resolve row button', async () => {
    const mpSrc = read('src/native-filter/mobile-editor-picker.js');
    const ctrlSrc = read('src/native-filter/picker-controls.js');

    // 1. Row button carries data-mp-val & data-mp-world, selectBook reads lockedVal and passes to selectOptionValue
    assert.match(mpSrc, /data-mp-val="\$\{escHtml\(optVal\)\}" data-mp-world="\$\{escHtml\(b\.realName\)\}"/);
    assert.match(mpSrc, /const lockedVal = rowBtn\.getAttribute\('data-mp-val'\);/);
    assert.match(mpSrc, /selectOptionValue\(realName,\s*record,\s*lockedVal\);/);

    // 2. selectionGeneration monotonically increments per ticket and guards async commit
    assert.match(mpSrc, /let selectionGeneration = 0;/);
    assert.match(mpSrc, /const ticket = \{\s*name,\s*clear,\s*previous,\s*lockedVal,\s*generation:\s*\+\+selectionGeneration\s*\};/);
    assert.match(mpSrc, /const current = \(\) => pendingSelection\.get\(selectEl\) === ticket && selectEl\.isConnected;/);

    // 3. Outer-edge tap resolution on .wbo-mp-row resolves nested [data-mp-val] button
    assert.match(ctrlSrc, /const valBtn = row\.querySelector\?\.\('\[data-mp-val\]'\);/);
    assert.match(ctrlSrc, /return \{ button: valBtn, box: list, action: 'val', field: 'mpVal' \};/);

    // Behavioral check on bindControlTaps outer-edge fallback
    const { bindControlTaps } = await import('../src/native-filter/picker-controls.js');
    let picked = null;
    let pickedAction = null;
    const valBtn = {
        isConnected: true,
        disabled: false,
        dataset: { mpVal: '42', mpWorld: 'Book-42' },
        closest: () => null,
    };
    const row = {
        querySelector: (sel) => (sel === '[data-mp-val]' ? valBtn : null),
    };
    const outerPadding = {
        closest: (sel) => (sel === '.wbo-mp-row' ? row : null),
    };
    const listListeners = new Map();
    const list = {
        scrollLeft: 0,
        scrollTop: 0,
        contains: (el) => el === row || el === outerPadding || el === valBtn,
        addEventListener: (type, fn) => listListeners.set(type, fn),
    };
    const doc = {
        addEventListener: () => {},
        removeEventListener: () => {},
        elementFromPoint: () => outerPadding,
    };
    const ac = new AbortController();
    bindControlTaps(doc, null, list, (button, action) => { picked = button; pickedAction = action; }, ac.signal, { trace: () => ({}) });
    listListeners.get('click')?.({ target: outerPadding, detail: 1, pointerId: 0, preventDefault() {}, stopPropagation() {} });
    ac.abort();
    assert.equal(picked, valBtn, 'tapping outer padding of .wbo-mp-row must resolve its [data-mp-val] button');
    assert.equal(pickedAction, 'val');
});
