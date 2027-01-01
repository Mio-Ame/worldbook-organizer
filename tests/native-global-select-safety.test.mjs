import { getChronoToastHandler, registerChronoToastHandler, __resetChronoToastForTest } from '../src/interaction-primitives.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyWorldbooks, installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';

function addOption(doc, select, value, name, selected = false) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = name;
    option.selected = selected;
    select.appendChild(option);
    return option;
}

function attachPrimaryGlobal(doc, names) {
    const host = doc.createElement('div');
    host.id = 'WIMultiSelector';
    const select = doc.createElement('select');
    select.id = 'world_info';
    select.multiple = true;
    select.setAttribute('multiple', 'multiple');
    names.forEach((name, index) => addOption(doc, select, String(index), name));
    host.appendChild(select);
    doc.body.appendChild(host);
    return select;
}

function installWorldNames(names) {
    globalThis.SillyTavern = {
        getContext: () => ({
            getWorldInfoNames: () => [...names],
            world_names: [...names],
            extensionSettings: {},
            saveSettingsDebounced: () => {},
        }),
    };
}

test('unrelated multi-select with one matching label is neither claimed nor filtered', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    const native = await import('../src/native-filter.js');
    const names = ['已知书', '其他已知书'];
    installWorldNames(names);
    try {
        const select = dom.doc.createElement('select');
        select.id = 'unrelated-options';
        select.multiple = true;
        select.setAttribute('multiple', 'multiple');
        select.classList.add('select2-hidden-accessible');
        addOption(dom.doc, select, '0', names[0], true);
        for (let index = 1; index < 12; index += 1) {
            addOption(dom.doc, select, String(index), `无关选项${index}`);
        }
        dom.doc.body.appendChild(select);

        const settings = normalizeSettings({ groups: [] });
        const classification = classifyWorldbooks({ worldNames: names, bindingMap: new Map(), settings });
        assert.deepEqual(native.getGlobalSelectEls(), []);
        assert.equal(native.isGlobalSelectElement(select), false);

        native.applyAllNativeWorldFilters(classification, settings, { force: true });
        assert.equal(select.options.length, 12, 'filtering must not detach unknown options from an unrelated control');
        assert.equal(select.options[0].selected, true, 'the unrelated control keeps its selected state');
    } finally {
        native.teardownNativeFilters();
        dom.restore();
    }
});

test('global selection batches with missing targets fail atomically', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    const native = await import('../src/native-filter.js');
    const names = ['当前书', '另一书'];
    installWorldNames(names);
    try {
        const primary = attachPrimaryGlobal(dom.doc, names);
        primary.options[0].selected = true;
        let changes = 0;
        primary.addEventListener('change', () => { changes += 1; });

        const result = native.setGlobalWorldsBatch(['已删除书'], { mode: 'replace' });
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'missing-books');
        assert.deepEqual(result.missing, ['已删除书']);
        assert.deepEqual(result.prevActive, ['当前书']);
        assert.deepEqual(result.nextActive, ['当前书']);
        assert.equal(result.changed, false);
        assert.equal(primary.options[0].selected, true, 'missing replacement targets must not clear the existing selection');
        assert.equal(primary.options[1].selected, false);
        assert.equal(changes, 0, 'an aborted batch must not dispatch change');

        const partial = native.setGlobalWorldsBatch(['另一书', '已删除书'], { mode: 'replace' });
        assert.equal(partial.ok, false, 'a partially missing replacement also remains atomic');
        assert.equal(primary.options[0].selected, true);
        assert.equal(primary.options[1].selected, false);
        assert.equal(changes, 0);

        for (const malformed of [['   '], ['另一书', ''], [null], undefined]) {
            const invalid = native.setGlobalWorldsBatch(malformed, { mode: 'replace' });
            assert.equal(invalid.ok, false, 'malformed non-empty input must not be interpreted as an explicit clear');
            assert.equal(invalid.reason, 'invalid-targets');
            assert.equal(primary.options[0].selected, true);
            assert.equal(primary.options[1].selected, false);
            assert.equal(changes, 0);
        }

        const clear = native.setGlobalWorldsBatch([], { mode: 'replace' });
        assert.equal(clear.ok, true, 'an explicit empty preset or empty undo snapshot remains a valid clear');
        assert.equal(clear.changed, true);
        assert.equal(primary.options.some((option) => option.selected), false);
        assert.equal(changes, 1);
    } finally {
        native.teardownNativeFilters();
        dom.restore();
    }
});

test('quick-view combo failures report missing or invalid targets without a success toast', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    const native = await import('../src/native-filter.js');
    const quickView = await import('../src/panel-quick-view.js');
    const names = ['当前书'];
    const previousToastr = getChronoToastHandler();
    __resetChronoToastForTest();
    installWorldNames(names);
    try {
        const primary = attachPrimaryGlobal(dom.doc, names);
        primary.options[0].selected = true;
        const notifications = [];
        registerChronoToastHandler(({type, message}) => { notifications.push(type === 'success' ? `success:${message}` : message); });

        const missing = quickView.executeGlobalBooksSwitch(['已删除书']);
        assert.equal(missing.ok, false);
        assert.match(notifications[0], /1 本世界书当前不可用/);
        assert.match(notifications[0], /已保留现有全局选择/);

        const invalid = quickView.executeGlobalBooksSwitch(['   ']);
        assert.equal(invalid.ok, false);
        assert.match(notifications[1], /1 个无效目标/);
        assert.equal(notifications.some((message) => String(message).startsWith('success:')), false);
        assert.equal(primary.options[0].selected, true);
    } finally {
        native.teardownNativeFilters();
        __resetChronoToastForTest(); registerChronoToastHandler(previousToastr);
        dom.restore();
    }
});

test('clone changes synchronize by book name and preserve active books absent from the clone', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    const native = await import('../src/native-filter.js');
    const names = ['书甲', '书乙', '隐藏书'];
    installWorldNames(names);
    try {
        const primary = attachPrimaryGlobal(dom.doc, names);
        primary.options[0].selected = true;
        primary.options[2].selected = true;

        const clone = dom.doc.createElement('select');
        clone.id = 'third-party-choice';
        clone.multiple = true;
        clone.setAttribute('multiple', 'multiple');
        clone.classList.add('select2-hidden-accessible');
        // Deliberately reverse the numeric indices and omit the hidden book.
        addOption(dom.doc, clone, '1', '书甲', false);
        addOption(dom.doc, clone, '0', '书乙', true);
        dom.doc.body.appendChild(clone);

        assert.deepEqual(native.getGlobalSelectEls(), [primary, clone]);
        native.startNativeObservers(() => {});
        clone.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));

        assert.equal(primary.options[0].selected, false, 'value 1 on the clone must not select primary book at index 1');
        assert.equal(primary.options[1].selected, true, 'the same stable book name must be selected in the primary');
        assert.equal(primary.options[2].selected, true, 'the clone cannot turn off a primary book it does not contain');
    } finally {
        native.teardownNativeFilters();
        dom.restore();
    }
});

test('a verified clone stays a global source after filtering leaves one visible option', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    const native = await import('../src/native-filter.js');
    const names = ['书甲', '书乙', '隐藏书'];
    installWorldNames(names);
    try {
        const primary = attachPrimaryGlobal(dom.doc, names);
        primary.options[2].selected = true;

        const clone = dom.doc.createElement('select');
        clone.id = 'third-party-filtered-choice';
        clone.multiple = true;
        clone.setAttribute('multiple', 'multiple');
        clone.classList.add('select2-hidden-accessible');
        addOption(dom.doc, clone, '0', '书甲');
        addOption(dom.doc, clone, '1', '书乙');
        dom.doc.body.appendChild(clone);

        const settings = normalizeSettings({
            groups: [{ id: 'hidden', name: '隐藏组' }],
            assignments: { '书乙': 'hidden', '隐藏书': 'hidden' },
            globalHiddenGroupIds: ['hidden'],
        });
        const classification = classifyWorldbooks({ worldNames: names, settings });
        native.applyAllNativeWorldFilters(classification, settings, { force: true });
        assert.equal(clone.options.length, 1, 'the clone is filtered down to a single visible option');
        assert.equal(clone.options[0].textContent, '书甲');
        assert.equal(native.isGlobalSelectElement(clone), true, 'a previously verified source remains recognized after filtering');

        native.startNativeObservers(() => {});
        clone.options[0].selected = true;
        clone.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));

        assert.equal(primary.options.find((option) => option.textContent === '书甲').selected, true);
        assert.equal(primary.options.find((option) => option.textContent === '隐藏书').selected, true,
            'the clone cannot clear an active primary book omitted from its filtered options');
    } finally {
        native.teardownNativeFilters();
        dom.restore();
    }
});
