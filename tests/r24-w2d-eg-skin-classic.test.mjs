import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installMockNativeFilterDom } from './core-prelude.mjs';
import { DEFAULT_SETTINGS, normalizeSettings as normalizeMainSettings } from '../src/core/settings.js';
import {
    MODULE_NAME as WEG_MODULE_NAME,
    VALID_NATIVE_GROUP_SHAPES,
    VALID_NATIVE_VISUAL_SHELLS,
    normalizeSettings as normalizeWegSettings,
    resolveNativeGroupVisualConfig,
} from '../src/entry-groups/core.js';
import {
    removeNativeEntryGroups,
    sampleHostHeaderOpticalVars,
    syncNativeEntryGroups,
    syncNativeEntryGroupsTheme,
} from '../src/entry-groups/native-view.js';
import { bindPreviewGroups } from '../src/entry-groups/lifecycle.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function patchMockDomHelpers(dom) {
    if (typeof dom.doc.createTextNode !== 'function') {
        dom.doc.createTextNode = (text) => {
            const node = dom.doc.createElement('span');
            node.textContent = String(text ?? '');
            return node;
        };
    }
    const proto = Object.getPrototypeOf(dom.doc.body);
    if (proto && typeof proto.replaceChildren !== 'function') {
        proto.replaceChildren = function replaceChildren(...nodes) {
            this.innerHTML = '';
            this.append(...nodes);
        };
    }
    if (proto && typeof proto.before !== 'function') {
        proto.before = function before(...nodes) {
            if (!this.parentElement) return;
            for (const n of nodes) this.parentElement.insertBefore(n, this);
        };
    }
    if (proto && typeof proto.after !== 'function') {
        proto.after = function after(...nodes) {
            if (!this.parentElement) return;
            for (const n of nodes) this.parentElement.append(n);
        };
    }
    if (proto && typeof proto.prepend !== 'function') {
        proto.prepend = function prepend(...nodes) {
            for (const n of [...nodes].reverse()) {
                if (this.firstChild) this.insertBefore(n, this.firstChild);
                else this.append(n);
            }
        };
    }
}

test('R24-5 & R24-32: three orthogonal native group bar settings normalize cleanly and legacy defaults keep hostHeaderSkin=false', () => {
    assert.deepEqual(VALID_NATIVE_VISUAL_SHELLS, ['new', 'classic']);
    assert.deepEqual(VALID_NATIVE_GROUP_SHAPES, ['round', 'square']);

    const legacy = normalizeWegSettings({ version: 2, followNativeTheme: false });
    assert.equal(legacy.followNativeTheme, false);
    assert.equal(legacy.visualShell, 'new');
    assert.equal(legacy.shape, 'round');
    assert.equal(legacy.hostHeaderSkin, false);

    const classic = normalizeWegSettings({
        version: 2,
        followNativeTheme: true,
        visualShell: 'classic',
        shape: 'square',
        hostHeaderSkin: true,
    });
    assert.equal(classic.visualShell, 'classic');
    assert.equal(classic.shape, 'square');
    assert.equal(classic.hostHeaderSkin, true);

    const invalid = normalizeWegSettings({
        visualShell: 'bogus',
        shape: 'triangle',
        hostHeaderSkin: 'yes',
    });
    assert.deepEqual(resolveNativeGroupVisualConfig(invalid), {
        visualShell: 'new',
        shape: 'round',
        hostHeaderSkin: false,
        followNativeTheme: true,
    });
});

test('R24-5 & R24-32: visualShell classic overrides liquid/shape/hostHeaderSkin; hostHeaderSkin copies bounded optical vars without .inline-drawer-header', (t) => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 800 });
    patchMockDomHelpers(dom);
    const prevST = globalThis.SillyTavern;
    const prevCS = globalThis.getComputedStyle;
    const wegSettings = normalizeWegSettings({
        version: 2,
        followNativeTheme: true,
        visualShell: 'new',
        shape: 'round',
        hostHeaderSkin: false,
        books: {
            '测试书': {
                groups: [{ id: 'g1', name: '分组一', mode: 'normal', collapsed: false }],
                assignments: { 1: 'g1' },
            },
        },
    });
    const ctx = {
        extensionSettings: {
            worldbook_organizer: { entryGroupsEnabled: true, uiStyle: 'liquid' },
            [WEG_MODULE_NAME]: wegSettings,
        },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    t.after(() => {
        removeNativeEntryGroups();
        globalThis.SillyTavern = prevST;
        globalThis.getComputedStyle = prevCS;
        dom.restore();
    });

    const drawer = dom.doc.createElement('div');
    drawer.id = 'WorldInfo';
    const editorSelect = dom.doc.createElement('select');
    editorSelect.id = 'world_editor_select';
    const opt = dom.doc.createElement('option');
    opt.value = '0';
    opt.textContent = '测试书';
    opt.selected = true;
    editorSelect.append(opt);
    editorSelect.value = '0';
    const list = dom.doc.createElement('div');
    list.id = 'world_popup_entries_list';
    const row = dom.doc.createElement('div');
    row.className = 'world_entry';
    row.setAttribute('uid', '1');
    const hostHeader = dom.doc.createElement('div');
    hostHeader.className = 'inline-drawer-header';
    row.append(hostHeader);
    list.append(row);
    drawer.append(editorSelect, list);
    dom.doc.body.append(drawer);

    globalThis.getComputedStyle = (el) => {
        if (el === hostHeader) {
            return {
                backgroundColor: 'rgba(120, 40, 60, 0.4)',
                borderTopColor: 'rgb(180, 90, 110)',
                borderColor: 'rgb(180, 90, 110)',
                color: 'rgb(245, 235, 238)',
                overflowY: 'auto',
            };
        }
        if (el === drawer) {
            return { backgroundColor: 'rgb(20, 22, 28)', color: 'rgb(240, 240, 240)' };
        }
        return { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(240, 240, 240)', overflowY: 'visible' };
    };

    const actions = {
        getTheme: () => ({ palette: 'paper', mode: 'dark' }),
        toggleGroup: async () => {},
        openManager: () => {},
    };
    syncNativeEntryGroups(actions);

    // Default new + round + hostHeaderSkin=false
    assert.equal(list.getAttribute('data-weg-native-shell'), 'new');
    assert.equal(list.getAttribute('data-weg-native-shape'), 'round');
    assert.equal(list.getAttribute('data-weg-native-host-skin'), null);
    const heading = list.querySelector('.weg-native-group-heading');
    assert.ok(heading);
    assert.equal(heading.classList.contains('inline-drawer-header'), false);

    // Enable shape='square' + hostHeaderSkin=true under visualShell='new'
    wegSettings.shape = 'square';
    wegSettings.hostHeaderSkin = true;
    wegSettings.uiStyle = 'liquid';
    syncNativeEntryGroupsTheme(wegSettings, { updateLayout: false });
    assert.equal(list.getAttribute('data-weg-native-shell'), 'new');
    assert.equal(list.getAttribute('data-weg-native-shape'), 'square');
    assert.equal(list.getAttribute('data-weg-native-host-skin'), 'on');
    assert.equal(list.style.getPropertyValue('--weg-host-head-bg'), 'rgba(120, 40, 60, 0.4)');
    assert.equal(list.style.getPropertyValue('--weg-host-head-border'), 'rgb(180, 90, 110)');
    assert.equal(list.style.getPropertyValue('--weg-host-head-color'), 'rgb(245, 235, 238)');
    // Sticky opaque background must composite rgba(120,40,60,0.4) over rgb(20,22,28) -> rgb(60, 29, 41) (100% opaque!)
    assert.equal(list.style.getPropertyValue('--weg-native-sticky-opaque-bg'), 'rgb(60, 29, 41)');
    assert.equal(list.style.getPropertyValue('--weg-native-sticky-bg'), 'rgb(60, 29, 41)');
    // Never attach host interactive classes
    assert.equal(heading.classList.contains('inline-drawer-header'), false);
    const sticky = list.querySelector('.weg-native-sticky-group');
    assert.equal(sticky?.classList.contains('inline-drawer-header') || false, false);

    // Switch to visualShell='classic': highest priority, strips liquid/shape/hostHeaderSkin vars cleanly
    wegSettings.visualShell = 'classic';
    syncNativeEntryGroupsTheme(wegSettings, { updateLayout: false });
    assert.equal(list.getAttribute('data-weg-native-shell'), 'classic');
    assert.equal(list.classList.contains('weg-ui-liquid'), false);
    assert.equal(list.getAttribute('data-weg-native-shape'), null);
    assert.equal(list.getAttribute('data-weg-native-host-skin'), null);
    assert.equal(list.style.getPropertyValue('--weg-host-head-bg'), '');
    assert.equal(list.style.getPropertyValue('--weg-native-sticky-opaque-bg'), '');

    const sampled = sampleHostHeaderOpticalVars(list, 'dark');
    assert.equal(sampled.stickyOpaque, 'rgb(60, 29, 41)');
});

test('R24-38: showEntryGroupsInMainPanel defaults true and disabling or searching clears visual grouping without removing DB readonly guard', async (t) => {
    assert.equal(DEFAULT_SETTINGS.showEntryGroupsInMainPanel, true);
    assert.equal(normalizeMainSettings({}).showEntryGroupsInMainPanel, true);
    assert.equal(normalizeMainSettings({ showEntryGroupsInMainPanel: false }).showEntryGroupsInMainPanel, false);

    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    patchMockDomHelpers(dom);
    const prevST = globalThis.SillyTavern;
    const mainSettings = normalizeMainSettings({ entryGroupsEnabled: true, showEntryGroupsInMainPanel: true });
    const wegSettings = normalizeWegSettings({
        version: 2,
        databaseAutoGroupingEnabled: false,
        books: {
            '主面板测试书': {
                groups: [{ id: 'g1', name: '核心设定', mode: 'normal', collapsed: true }],
                assignments: { 10: 'g1' },
            },
        },
    });
    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: {
                worldbook_organizer: mainSettings,
                [WEG_MODULE_NAME]: wegSettings,
            },
        }),
    };
    const host = dom.doc.createElement('div');
    const toolbarBtn = dom.doc.createElement('button');
    toolbarBtn.setAttribute('data-acc-extra', 'open-entry-groups');
    const search = dom.doc.createElement('input');
    search.className = 'wbo-acc-search';
    search.value = '';
    const list = dom.doc.createElement('div');
    list.className = 'wbo-acc-list';
    const row10 = dom.doc.createElement('div');
    row10.dataset.accUid = '10';
    const row11 = dom.doc.createElement('div');
    row11.dataset.accUid = '11';
    list.append(row10, row11);
    host.append(toolbarBtn, search, list);
    dom.doc.body.append(host);

    const handle = bindPreviewGroups(host, '主面板测试书');
    t.after(() => {
        handle?.dispose();
        globalThis.SillyTavern = prevST;
        dom.restore();
    });
    await new Promise((r) => setTimeout(r, 10));

    // Default ON: preview group header rendered, collapsed row hidden, order applied
    assert.ok(list.querySelector('[data-weg-preview-group="g1"]'));
    assert.equal(row10.style.display, 'none');
    assert.notEqual(row10.style.order, '');

    // Searching clears visual grouping headers, order, and display while preserving toolbar entry
    search.value = '核心';
    search.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
    assert.equal(list.querySelectorAll('[data-weg-preview-group]').length, 0);
    assert.equal(row10.style.order || '', '');
    assert.equal(row10.style.display || '', '');
    assert.equal(host.querySelector('[data-acc-extra="open-entry-groups"]'), toolbarBtn);

    // Clearing search restores visual grouping
    search.value = '';
    search.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
    assert.ok(list.querySelector('[data-weg-preview-group="g1"]'));
    assert.equal(row10.style.display, 'none');

    // Setting showEntryGroupsInMainPanel = false clears visual grouping cleanly
    mainSettings.showEntryGroupsInMainPanel = false;
    await handle.refresh(true);
    assert.equal(list.querySelectorAll('[data-weg-preview-group]').length, 0);
    assert.equal(row10.style.order || '', '');
    assert.equal(row10.style.display || '', '');
    assert.equal(host.querySelector('[data-acc-extra="open-entry-groups"]'), toolbarBtn);
});

test('R24-37/39/11/30 static contracts: left-aligned preview group, system font fallback, elastic lists, takeover badge', () => {
    const panelSettingsJs = read('src/panel-settings.js');
    const egStyleCss = read('src/entry-groups/style.css');
    const nativeCss = read('src/entry-groups/native-view.css');
    const egSettingsViewJs = read('src/entry-groups/panel-settings-view.js');

    // R24-39 tail: panel-settings.js initialMainPanelFont fallback aligns with 'system' while keeping 'follow' selectable
    assert.match(panelSettingsJs, /const initialMainPanelFont = \['follow', 'system', 'sans', 'serif'\]\.includes\(settings\.mainPanelFont\)\s*\?\s*settings\.mainPanelFont\s*:\s*'system';/);
    assert.match(panelSettingsJs, /cur\.mainPanelFont = 'system';/);
    assert.match(panelSettingsJs, /data-setting="showEntryGroupsInMainPanel"/);

    // R24-37: [data-weg-preview-group] left-aligned
    assert.match(egStyleCss, /\.wbo-acc-list > button\.wbo-btn\.wbo-acc-row\[data-weg-preview-group\]\s*\{[^}]*justify-content:\s*flex-start;[^}]*text-align:\s*left;/s);

    // R24-11: elastic list heights (no rigid 220px/320px lock)
    assert.match(egStyleCss, /\.weg-move-target-list\s*\{[^}]*max-height:\s*clamp\(/s);
    assert.match(egStyleCss, /\.weg-detect-list\s*\{[^}]*max-height:\s*clamp\(/s);

    // R24-30: aligned high-contrast takeover pill badge
    assert.match(egStyleCss, /\.weg-agent-takeover-badge\s*\{[^}]*display:\s*inline-flex;[^}]*border-radius:\s*999px;[^}]*color:\s*var\(--weg-fg\);/s);

    // R24-5/32 UI & CSS hooks present and zero .inline-drawer-header attached to WBO headings
    assert.match(egSettingsViewJs, /data-weg-native-shell-opt="classic"/);
    assert.match(egSettingsViewJs, /data-weg-native-shape-opt="square"/);
    assert.match(egSettingsViewJs, /id="weg-set-native-host-skin"/);
    assert.match(nativeCss, /\[data-weg-native-shell="classic"\]/);
    assert.match(nativeCss, /\[data-weg-native-shape="square"\]/);
    assert.match(nativeCss, /\[data-weg-native-host-skin="on"\]/);
});
