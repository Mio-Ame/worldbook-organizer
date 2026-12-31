import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('native entry controls wait for and stay beside the native page-size selector', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevST = globalThis.SillyTavern;
    const settings = {
        entryGroupsEnabled: true,
        worldbook_entry_groups: {
            nativeEnabled: true,
            nativeActive: false,
            showNativeButton: true,
        },
    };
    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: {
                worldbook_organizer: settings,
                worldbook_entry_groups: {
                    nativeEnabled: true,
                    nativeActive: false,
                    showNativeButton: true,
                },
            },
        }),
    };
    try {
        const editorSelect = dom.doc.createElement('select');
        editorSelect.id = 'world_editor_select';
        const opt = dom.doc.createElement('option');
        opt.value = '1';
        opt.textContent = 'SampleBook';
        opt.selected = true;
        editorSelect.appendChild(opt);
        editorSelect.value = '1';

        const container = dom.doc.createElement('div');
        container.id = 'WorldInfo';
        const toolbarRow = dom.doc.createElement('div');
        toolbarRow.className = 'flex-container alignitemscenter';
        const pagination = dom.doc.createElement('div');
        pagination.id = 'world_info_pagination';
        toolbarRow.appendChild(pagination);
        const list = dom.doc.createElement('div');
        list.id = 'world_popup_entries_list';
        container.append(editorSelect, toolbarRow, list);
        dom.doc.body.appendChild(container);

        const { syncNativeEntryPoint, removeNativeEntryPoint } = await import('../src/entry-groups/native-entry-point.js');
        syncNativeEntryPoint({ openPanel: () => {}, setActive: () => {} });
        assert.equal(dom.doc.getElementById('weg-native-entry-controls'), null, 'wait for delayed native pagination instead of creating a new row');
        assert.equal(toolbarRow.nextElementSibling, list, 'a delayed page-size selector must not push the list down');

        const pager = dom.doc.createElement('div');
        pager.className = 'paginationjs';
        const sizeChanger = dom.doc.createElement('div');
        sizeChanger.className = 'paginationjs-size-changer';
        const sizeSelect = dom.doc.createElement('select');
        sizeChanger.appendChild(sizeSelect);
        pager.appendChild(sizeChanger);
        pagination.appendChild(pager);
        syncNativeEntryPoint({ openPanel: () => {}, setActive: () => {} });

        const controls = dom.doc.getElementById('weg-native-entry-controls');
        assert.ok(controls, 'controls should mount when the host page-size selector exists');
        assert.equal(controls.parentElement, sizeChanger, 'controls stay inside the native page-size row');
        assert.equal(sizeChanger.childNodes.at(-1), controls, 'controls sit after the complete page-size selector');
        assert.equal(toolbarRow.nextElementSibling, list, 'controls do not add an outer toolbar row');
        assert.equal(pagination.contains(controls), true, 'controls remain inside native pagination');
        assert.equal(sizeChanger.classList.contains('weg-native-page-size'), true, 'the native page-size row gets its scoped inline layout class');

        removeNativeEntryPoint();
        assert.equal(dom.doc.getElementById('weg-native-entry-controls'), null);
        assert.equal(sizeChanger.classList.contains('weg-native-page-size'), false, 'cleanup restores the host page-size class');
    } finally {
        globalThis.SillyTavern = prevST;
        dom.restore();
    }
});

test('native pagination controls stay compact and the editor clear and arrow align', () => {
    const nativeCss = read('src/entry-groups/native-view.css');
    const controlsRule = nativeCss.match(/#weg-native-entry-controls \{([^}]*)\}/);
    const pageSizeRule = nativeCss.match(/#world_info_pagination\.weg-native-page-size,[\s\S]*?\{([^}]*)\}/);
    assert.ok(controlsRule && pageSizeRule);
    assert.match(controlsRule[1], /display:\s*inline-flex;/);
    assert.match(controlsRule[1], /flex:\s*0 0 auto;/);
    assert.match(controlsRule[1], /inline-size:\s*auto;/);
    assert.doesNotMatch(controlsRule[1], /width:\s*100%|flex:\s*0 0 100%/);
    assert.match(pageSizeRule[1], /display:\s*inline-flex;/);
    assert.match(pageSizeRule[1], /flex-wrap:\s*nowrap;/);
    assert.match(pageSizeRule[1], /inline-size:\s*max-content !important;/);
    assert.doesNotMatch(controlsRule[1], /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);

    const editorCss = read('styles/31-editor-dropdown.css');
    const clearRule = editorCss.match(/\.select2-selection--single \.select2-selection__clear \{([^}]*)\}/);
    const arrowRule = editorCss.match(/\.select2-selection--single \.select2-selection__arrow \{([^}]*)\}/);
    assert.ok(clearRule && arrowRule);
    assert.match(clearRule[1], /top:\s*50% !important;/);
    assert.match(clearRule[1], /right:\s*34px !important;/);
    assert.match(clearRule[1], /transform:\s*translateY\(-50%\) !important;/);
    assert.match(arrowRule[1], /top:\s*0 !important;/);
    assert.match(arrowRule[1], /bottom:\s*0 !important;/);
    assert.match(arrowRule[1], /right:\s*6px !important;/);
    assert.equal(34 - 6 - 20, 8, 'the clear button and arrow reserve an 8px horizontal gap');
    assert.match(editorCss, /\.select2-selection__rendered:has\(\.select2-selection__clear\)\s*\{\s*padding-right:\s*62px;/);
});

test('desktop native WorldInfo toolbar prevents pagination compression and keeps one row when wide enough', () => {
    const nativeCss = read('src/entry-groups/native-view.css');
    const lockBlockMatch = nativeCss.match(/@media \(min-width: 980px\) \{([\s\S]*?)\n\}/);
    assert.ok(lockBlockMatch, 'desktop pagination lock media query exists');
    const lockBlock = lockBlockMatch[1];
    assert.match(
        lockBlock,
        /#world_info_pagination:has\(#weg-native-entry-controls\)\s*\{[^}]*flex:\s*0 0 auto !important;[^}]*min-width:\s*max-content !important;[^}]*min-inline-size:\s*max-content !important;[^}]*gap:\s*4px;/,
        'pagination container overrides legacy !important shrink rules',
    );
    for (const sel of ['.paginationjs', '.paginationjs-nav', '.paginationjs-pages', '.paginationjs-size-changer', '.weg-native-page-size']) {
        assert.ok(lockBlock.includes(sel), `pagination lock includes ${sel}`);
    }
    assert.match(
        lockBlock,
        /\.paginationjs-size-changer,[\s\S]*?\.weg-native-page-size\)?\s*\{[^}]*flex:\s*0 0 auto !important;[^}]*min-width:\s*max-content !important;[^}]*min-inline-size:\s*max-content !important;[^}]*gap:\s*4px;/,
        'pagination inner controls override legacy !important shrink rules',
    );
    assert.doesNotMatch(lockBlock, /flex:\s*0 1 auto|min-width:\s*0\b|min-inline-size:\s*0\b/, 'removes shrinking overrides inside pagination lock');
    assert.doesNotMatch(lockBlock, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'zero hardcoded colors in 980px block');

    const rowBlockMatch = nativeCss.match(/@media \(min-width: 1100px\) \{([\s\S]*?)\n\}/);
    assert.ok(rowBlockMatch, 'wide desktop single-row media query exists');
    const rowBlock = rowBlockMatch[1];
    assert.match(rowBlock, /#WorldInfo\s+\.weg-search-with-controls\s*\{/, 'scoped strictly via .weg-search-with-controls semantic class');
    assert.match(rowBlock, /flex-wrap:\s*nowrap;/, 'prevents premature row wrapping when viewport fits');
    assert.match(
        rowBlock,
        /#world_info_search\s*\{[^}]*flex:\s*1 1 56px !important;[^}]*min-width:\s*56px !important;[^}]*min-inline-size:\s*56px !important;/,
        'search input overrides legacy 1024px lock and absorbs horizontal compression',
    );
    assert.doesNotMatch(rowBlock, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'zero hardcoded colors in 1100px block');
});

test('R16 D-2: 360/390/420/421/440px narrow-phone branch avoids orphan wrap and preserves both mount points', async () => {
    const nativeCss = read('src/entry-groups/native-view.css');
    const respCss = read('styles/60-responsive-media.css');

    // Compact 17px arrow + tight gap branch extends through 480px and sits AFTER max-width: 680px so cascade wins
    const idx680 = nativeCss.indexOf('@media (max-width: 680px)');
    const idx480 = nativeCss.indexOf('@media (max-width: 480px)');
    assert.ok(idx680 !== -1 && idx480 > idx680, 'R17 D-1: @media (max-width: 480px) must come after @media (max-width: 680px)');
    const narrowMatch = nativeCss.match(/@media \(max-width: 480px\) \{([\s\S]*?)\n\}/);
    assert.ok(narrowMatch, 'compact narrow-phone branch covers 360-440px via max-width: 480px');
    assert.match(narrowMatch[1], /inline-size:\s*17px;/);
    assert.match(narrowMatch[1], /\.weg-native-page-size\s*\{[^}]*gap:\s*4px;/);
    assert.match(narrowMatch[1], /#weg-native-entry-controls\s*\{[^}]*gap:\s*4px !important;/);
    assert.match(narrowMatch[1], /padding-inline:\s*5px !important;/);
    assert.match(narrowMatch[1], /font-size:\s*11px !important;/);
    assert.match(narrowMatch[1], /inline-size:\s*24px;/);

    // R17 D-1: native toolbar opacity on icon only, token btn uses FA icon, replace dialog keeps host menu_button
    const baseCss = read('styles/10-base-window.css');
    const quickViewJs = read('src/panel-quick-view.js');
    const replaceJs = read('src/character-replace-dialog.js');
    assert.doesNotMatch(baseCss, /\.wbo-native-toolbar-btn,\s*\.wbo-native-char-btn\s*\{[^}]*opacity:\s*0\.72/);
    assert.match(baseCss, /\.wbo-native-toolbar-btn\s*>\s*i,[\s\S]*?opacity:\s*0\.72;/);
    assert.match(quickViewJs, /wbo-wi-token-btn[\s\S]*?fa-solid fa-chart-column/);
    assert.match(replaceJs, /classList\.add\('menu_button'\)/);

    // Mobile main search input keeps 16px specificity above 10-base-window.css without blanket-forcing all inputs
    assert.match(respCss, /#wbo-mgr-search-input\.wbo-search-input[\s\S]*?font-size:\s*16px\s*!important/);

    // Verify both mount points (size-changer vs before-list when pagination is absent) across 360/390/420/421/440px
    const prevST = globalThis.SillyTavern;
    const settings = {
        entryGroupsEnabled: true,
        worldbook_entry_groups: { nativeEnabled: true, nativeActive: true, showNativeButton: true },
    };
    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: {
                worldbook_organizer: settings,
                worldbook_entry_groups: settings.worldbook_entry_groups,
            },
        }),
    };
    try {
        const { syncNativeEntryPoint, removeNativeEntryPoint } = await import('../src/entry-groups/native-entry-point.js');
        for (const width of [360, 390, 420, 421, 440]) {
            const dom = installMockNativeFilterDom({ innerWidth: width, innerHeight: 844 });
            try {
                const sel = dom.doc.createElement('select');
                sel.id = 'world_editor_select';
                const opt = dom.doc.createElement('option');
                opt.value = '1'; opt.textContent = 'Book'; opt.selected = true;
                sel.appendChild(opt); sel.value = '1';

                const wi = dom.doc.createElement('div');
                wi.id = 'WorldInfo';
                const list = dom.doc.createElement('div');
                list.id = 'world_popup_entries_list';
                wi.append(sel, list);
                dom.doc.body.appendChild(wi);

                // Mount point B: no pagination -> mounts directly before list (single node, no duplicate wrapper)
                syncNativeEntryPoint({ openPanel: () => {}, setActive: () => {} });
                const beforeCtrl = dom.doc.getElementById('weg-native-entry-controls');
                assert.ok(beforeCtrl, `before-list mount works at ${width}px`);
                assert.equal(beforeCtrl.nextElementSibling, list, `before-list sits directly before list at ${width}px`);

                // Mount point A: pagination with size-changer -> moves inside .paginationjs-size-changer
                const pag = dom.doc.createElement('div');
                pag.id = 'world_info_pagination';
                const sc = dom.doc.createElement('div');
                sc.className = 'paginationjs-size-changer';
                sc.appendChild(dom.doc.createElement('select'));
                pag.appendChild(sc);
                list.before(pag);
                syncNativeEntryPoint({ openPanel: () => {}, setActive: () => {} });
                assert.equal(beforeCtrl.parentElement, sc, `size-changer mount moves controls into page-size row at ${width}px`);
                assert.equal(sc.classList.contains('weg-native-page-size'), true, `page-size class applied at ${width}px`);
                assert.equal(dom.doc.querySelectorAll('#weg-native-entry-controls').length, 1, `single entry-controls instance at ${width}px`);

                removeNativeEntryPoint();
            } finally {
                dom.restore();
            }
        }
    } finally {
        globalThis.SillyTavern = prevST;
    }
});
