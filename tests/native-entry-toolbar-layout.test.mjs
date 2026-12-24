import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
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

test('desktop native WorldInfo toolbar keeps search, pagination, and grouping controls on one row', () => {
    const nativeCss = read('src/entry-groups/native-view.css');
    const desktopBlockMatch = nativeCss.match(/@media \(min-width: 980px\) \{([\s\S]*?)\n\}/);
    assert.ok(desktopBlockMatch, 'desktop single-row media query exists');
    const block = desktopBlockMatch[1];
    assert.match(block, /:has\(> #world_info_pagination #weg-native-entry-controls\)/, 'scoped strictly when grouping controls exist');
    assert.match(block, /flex-wrap:\s*nowrap;/, 'prevents premature row wrapping on desktop');
    assert.match(block, /#world_info_search \{[^}]*flex:\s*1 1 80px;[^}]*min-width:\s*72px;/, 'search input shrinks elastically');
    assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'zero hardcoded colors');
});
