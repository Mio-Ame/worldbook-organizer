import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteWorldbooksFromHost, realRenameWorldbook, withWorldbookWriteLock } from '../src/host.js';
import {
    captureTargetNativeSnapshot,
    createEmptyPresetDirect,
    deletePresetEntriesDirect,
    fetchPresetPayloadUncached,
    restoreTargetNativeSnapshotDirect,
    savePresetEntryPatch,
    validateImportedBookJson,
} from '../src/host-preset.js';

const ok = (payload) => ({ ok: true, json: async () => structuredClone(payload) });
const missing = { ok: false, status: 404 };
const worldbook = (content) => ({ entries: { 0: { uid: 0, content } } });
const preset = (content) => ({ prompts: [{ identifier: 'draft', content }] });

function setHost(t, context, handleRequest) {
    const previousHost = globalThis.SillyTavern;
    t.after(() => { globalThis.SillyTavern = previousHost; });
    globalThis.SillyTavern = { getContext: () => context };
    t.mock.method(globalThis, 'fetch', (url, opts) => handleRequest(url, JSON.parse(opts.body), opts));
}

test('cancelling native preset capture stops the on-disk read and skips the fallback', async (t) => {
    const controller = new AbortController();
    const requests = [];
    setHost(t, {}, (url, _body, { signal }) => {
        requests.push({ url, signal });
        if (url === '/api/presets/get') {
            controller.abort();
            return missing;
        }
        return ok({ openai_setting_names: ['Copy'], openai_settings: [preset('stale result')] });
    });

    assert.equal(await captureTargetNativeSnapshot('preset', 'Copy', { signal: controller.signal }), null);
    assert.deepEqual(requests, [{ url: '/api/presets/get', signal: controller.signal }]);
});

test('draft save checks the fresh worldbook after acquiring its write lock', async (t) => {
    let file = worldbook('baseline');
    let edits = 0;
    setHost(t, {}, (url, body) => {
        if (url === '/api/worldinfo/get') return ok(file);
        assert.equal(url, '/api/worldinfo/edit');
        file = body.data;
        edits += 1;
        return ok({});
    });

    const base = worldbook('baseline');
    const first = worldbook('first draft');
    const second = worldbook('second draft');
    const [saved, rejected] = await Promise.all([
        restoreTargetNativeSnapshotDirect('worldbook', 'Story', first, { expectedBase: base }),
        restoreTargetNativeSnapshotDirect('worldbook', 'Story', second, { expectedBase: base }),
    ]);
    assert.equal(saved.ok, true);
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /酒馆.*改动|酒馆.*修改/);
    assert.equal(edits, 1);
    assert.deepEqual(file, first);

    assert.equal((await restoreTargetNativeSnapshotDirect('worldbook', 'Story', second, { expectedBase: {
        entries: { 0: { content: 'first draft', uid: 0 } },
    } })).ok, true);
    assert.equal(edits, 2);
    assert.deepEqual(file, second);
});

test('an empty draft base cannot recreate a deleted or unverifiable worldbook', async (t) => {
    let fileNames = [];
    let edits = 0;
    setHost(t, { getWorldInfoNames: () => ['Empty'] }, (url) => {
        if (url === '/api/worldinfo/get') return ok({ entries: {} });
        if (url === '/api/settings/get') return fileNames ? ok({ world_names: fileNames }) : missing;
        assert.equal(url, '/api/worldinfo/edit');
        edits += 1;
        return ok({});
    });

    const save = () => restoreTargetNativeSnapshotDirect('worldbook', 'Empty', worldbook('draft'), {
        expectedBase: { entries: {} },
    });
    assert.equal((await save()).ok, false);
    fileNames = null;
    assert.equal((await save()).ok, false);
    assert.equal(edits, 0);
    fileNames = ['Empty'];
    assert.equal((await save()).ok, true);
    assert.equal(edits, 1);
});

test('worldbook rename removes the old entry from the context worldInfoCache', async (t) => {
    const cache = new Map([['Original', worldbook('cached old payload')]]);
    const names = ['Original'];
    const context = {
        getWorldInfoNames: () => names,
        characters: [],
        worldInfoCache: cache,
        updateWorldInfoList: async () => {},
    };
    setHost(t, context, (url, body) => {
        if (url === '/api/worldinfo/list') return ok(names.map((file_id) => ({ file_id })));
        if (url === '/api/worldinfo/get') return ok(worldbook('disk payload'));
        if (url === '/api/worldinfo/edit') {
            names.push(body.name);
            return ok({});
        }
        if (url === '/api/worldinfo/delete') {
            names.splice(names.indexOf(body.name), 1);
            return ok({});
        }
        assert.fail(`unexpected request: ${url}`);
    });

    const result = await realRenameWorldbook('Original', 'Renamed', {}, { existingNamesSet: new Set(['Original']) });
    assert.equal(result.ok, true);
    assert.equal(cache.has('Original'), false);
});

test('background preset reload reads the changed file and clears deleted content', async (t) => {
    const files = new Map();
    let managerWrites = 0;
    setHost(t, { getPresetManager: () => ({
        getAllPresets: () => ['Active'],
        getCompletionPresetByName: () => preset('stale manager copy'),
        savePreset: () => { managerWrites += 1; },
    }) }, (url, body) => {
        if (url === '/api/presets/get') return missing;
        if (url === '/api/settings/get') return ok({
            openai_setting_names: [...files.keys()],
            openai_settings: [...files.values()].map((value) => JSON.stringify(value)),
        });
        assert.equal(url, '/api/presets/save');
        files.set(body.name, body.preset);
        return ok({ name: body.name });
    });

    assert.equal((await createEmptyPresetDirect('Background')).ok, true);
    files.set('Background', preset('outside edit'));
    assert.deepEqual(await fetchPresetPayloadUncached('Background'), preset('outside edit'));
    files.delete('Background');
    assert.equal(await fetchPresetPayloadUncached('Background'), null);
    assert.equal(managerWrites, 0);
});

test('guarded preset save bypasses stale manager data and writes without activating a registered preset', async (t) => {
    let disk = preset('outside edit');
    let diskWrites = 0;
    const host = { active: 'Active', settingsWrites: 0, events: 0 };
    setHost(t, {
        getPresetManager: () => ({
            getAllPresets: () => ['Active', 'Copy'],
            getCompletionPresetByName: () => preset('loaded baseline'),
            savePreset: (name) => { host.active = name; host.events += 1; },
        }),
        saveSettingsDebounced: () => { host.settingsWrites += 1; },
    }, (url, body) => {
        if (url === '/api/presets/get') return disk ? ok({ preset: disk }) : missing;
        if (url === '/api/settings/get') return ok({ openai_setting_names: [], openai_settings: [] });
        assert.equal(url, '/api/presets/save');
        disk = body.preset;
        diskWrites += 1;
        return ok({ name: body.name });
    });

    const save = (base, content) => restoreTargetNativeSnapshotDirect('preset', 'Copy', preset(content), {
        expectedBase: preset(base),
    });
    assert.equal((await save('loaded baseline', 'stale draft')).ok, false);
    assert.equal((await save('outside edit', 'first save')).ok, true);
    assert.equal((await save('first save', 'second save')).ok, true);
    assert.deepEqual(disk, preset('second save'));
    disk = null;
    assert.equal((await save('second save', 'deleted preset draft')).ok, false);
    assert.equal(diskWrites, 2);
    assert.deepEqual(host, { active: 'Active', settingsWrites: 0, events: 0 });
});

test('partial rename retains the old file and reports every failed primary character binding', async (t) => {
    const files = new Map([['Original', worldbook('source')]]);
    const names = new Set(files.keys());
    const characters = [
        { avatar: 'ok.png', data: { extensions: { world: 'Original' } } },
        { avatar: 'failed.png', data: { extensions: { world: 'Original' } } },
        { avatar: 'shallow.png', shallow: true },
    ];
    const settings = { cachedCharBindings: {
        'ok.png': { primary: 'Original' },
        'shallow.png': { primary: 'Original' },
    } };
    let deletes = 0;
    let attempts = 0;
    setHost(t, {
        characters,
        getWorldInfoNames: () => [...files.keys()],
        // The native helper can return successfully even after a failed HTTP write.
        writeExtensionField: async () => {},
    }, (url, body) => {
        if (url === '/api/worldinfo/list') return ok([...files.keys()].map((file_id) => ({ file_id })));
        if (url === '/api/worldinfo/get') return ok(files.get(body.name));
        if (url === '/api/worldinfo/edit') {
            files.set(body.name, body.data);
            return ok({});
        }
        if (url === '/api/characters/merge-attributes') {
            attempts += 1;
            if (body.avatar === 'ok.png') return ok({});
            if (body.avatar === 'failed.png') return { ok: false, status: 500 };
            throw new Error('network error');
        }
        assert.equal(url, '/api/worldinfo/delete');
        deletes += 1;
        files.delete(body.name);
        return ok({});
    });

    const result = await realRenameWorldbook('Original', 'New', settings, { existingNamesSet: names });
    assert.equal(result.ok, false);
    assert.match(result.error, /Original.*New|New.*Original/);
    assert.match(result.error, /failed.png/);
    assert.match(result.error, /shallow.png/);
    assert.equal(result.migrated.chars, 1);
    assert.equal(deletes, 0);
    assert.equal(attempts, 3);
    assert.deepEqual([...files.keys()], ['Original', 'New']);
    assert.deepEqual([...names], ['Original', 'New']);
    assert.equal(characters[0].data.extensions.world, 'New');
    assert.equal(characters[1].data.extensions.world, 'Original');
    assert.equal(settings.cachedCharBindings['shallow.png'].primary, 'Original');
    assert.equal(settings.cachedCharBindings['ok.png'].primary, 'New');
    assert.equal((await realRenameWorldbook('Original', 'New', settings)).ok, false);
    assert.equal(attempts, 3);
});

test('dedup delete guard sees writes ahead of it under the same worldbook lock', async (t) => {
    let file = worldbook('baseline');
    let deletes = 0;
    setHost(t, { deleteWorldInfo: () => { deletes += 1; } }, () => assert.fail('Unexpected host request'));

    const earlierWrite = withWorldbookWriteLock('Story', async () => {
        await new Promise((resolve) => setImmediate(resolve));
        file = worldbook('changed');
    });
    const result = await deleteWorldbooksFromHost(['Story'], { beforeDelete: (name) => {
        assert.equal(name, 'Story');
        if (file.entries[0].content !== 'baseline') throw new Error('changed since dedup scan');
    } });
    await earlierWrite;

    assert.deepEqual(result, { deleted: [], failed: [{ name: 'Story', error: 'changed since dedup scan' }] });
    assert.equal(deletes, 0);
});

test('guarded preset save syncs the exactly named active preset through PresetManager', async (t) => {
    const disk = preset('v1');
    const saveCalls = [];
    let diskWrites = 0;
    let settingsWrites = 0;
    setHost(t, {
        getPresetManager: () => ({
            getSelectedPresetName: () => 'LiveActive',
            getAllPresets: () => ['LiveActive', 'Other'],
            savePreset: async (name, data) => {
                saveCalls.push({ name, data });
            },
        }),
        saveSettingsDebounced: () => { settingsWrites += 1; },
    }, (url, _body) => {
        if (url === '/api/presets/get') return ok({ preset: disk });
        if (url === '/api/settings/get') return ok({ openai_setting_names: [], openai_settings: [] });
        assert.equal(url, '/api/presets/save');
        diskWrites += 1;
        return ok({});
    });

    const next = preset('v2');
    const res = await restoreTargetNativeSnapshotDirect('preset', '  LiveActive  ', next, {
        expectedBase: preset('v1'),
    });
    assert.equal(res.ok, true);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].name, 'LiveActive');
    assert.deepEqual(saveCalls[0].data, next);
    assert.equal(settingsWrites, 1);
    assert.equal(diskWrites, 0);
});

test('preset save refuses case-only identity mismatches and case-colliding names', async (t) => {
    const files = new Map([
        ['Case', preset('upper baseline')],
        ['case', preset('lower baseline')],
    ]);
    const saveCalls = [];
    let diskWrites = 0;
    setHost(t, {
        getPresetManager: () => ({
            getSelectedPresetName: () => 'Case',
            getAllPresets: () => [...files.keys()],
            savePreset: (name, data) => { saveCalls.push({ name, data }); },
        }),
    }, (url, body) => {
        if (url === '/api/presets/get') return ok({ preset: files.get(body.name) });
        if (url === '/api/presets/save') {
            diskWrites += 1;
            files.set(body.name, body.preset);
            return ok({});
        }
        if (url === '/api/settings/get') return ok({ openai_setting_names: [...files.keys()], openai_settings: [] });
        assert.fail(`unexpected request: ${url}`);
    });

    const mismatched = await restoreTargetNativeSnapshotDirect('preset', 'case', preset('unsafe'), {
        expectedBase: preset('lower baseline'),
    });
    assert.equal(mismatched.ok, false);
    assert.match(mismatched.error, /大小写重名|大小写不同/);
    assert.deepEqual(files.get('Case'), preset('upper baseline'));
    assert.deepEqual(files.get('case'), preset('lower baseline'));
    assert.equal(saveCalls.length, 0);
    assert.equal(diskWrites, 0);
});

test('ambiguous duplicate preset identifiers block direct delete and imported files', async (t) => {
    const file = {
        prompts: [{ identifier: 'dup', content: 'one' }, { identifier: 'dup', content: 'two' }],
        prompt_order: [{ order: [{ identifier: 'dup' }] }],
    };
    let writes = 0;
    setHost(t, { getPresetManager: () => ({ getAllPresets: () => ['Book'] }) }, (url, body) => {
        if (url === '/api/presets/get') return ok({ preset: file });
        if (url === '/api/presets/save') { writes += 1; return ok({}); }
        if (url === '/api/settings/get') return ok({ openai_setting_names: ['Book'], openai_settings: [] });
        assert.fail(`unexpected request: ${url}`);
    });

    const deleted = await deletePresetEntriesDirect('Book', ['dup']);
    assert.equal(deleted.ok, false);
    assert.match(deleted.error, /重复条目标识/);
    const imported = validateImportedBookJson(file, 'preset');
    assert.equal(imported.ok, false);
    assert.match(imported.error, /重复条目标识/);
    assert.equal(writes, 0);
});

test('guarded save of an inactive preset keeps the active preset selected and refreshes PresetManager cache', async (t) => {
    const diskByName = new Map([
        ['BgObj', preset('old-obj')],
        ['BgStr', preset('old-str')],
    ]);
    const presetList = {
        preset_names: { LiveActive: 0, BgObj: 1, BgStr: 2 },
        presets: [preset('active-0'), preset('stale-obj'), JSON.stringify(preset('stale-str'))],
    };
    let activeName = 'LiveActive';
    let settingsWrites = 0;
    let diskWrites = 0;

    setHost(t, {
        getPresetManager: () => ({
            getSelectedPresetName: () => activeName,
            getAllPresets: () => ['LiveActive', 'BgObj', 'BgStr'],
            getPresetList: () => presetList,
            savePreset: () => assert.fail('must not switch to or overwrite via savePreset for inactive presets'),
        }),
        saveSettingsDebounced: () => { settingsWrites += 1; },
    }, (url, body) => {
        if (url === '/api/presets/get') {
            const p = diskByName.get(body.name);
            return p ? ok({ preset: p }) : missing;
        }
        if (url === '/api/settings/get') return ok({ openai_setting_names: [], openai_settings: [] });
        assert.equal(url, '/api/presets/save');
        diskWrites += 1;
        diskByName.set(body.name, body.preset);
        return ok({ name: body.name });
    });

    const nextObj = preset('new-obj');
    const resObj = await restoreTargetNativeSnapshotDirect('preset', 'BgObj', nextObj, {
        expectedBase: preset('old-obj'),
    });
    assert.equal(resObj.ok, true);

    const nextStr = preset('new-str');
    const resStr = await restoreTargetNativeSnapshotDirect('preset', 'BgStr', nextStr, {
        expectedBase: preset('old-str'),
    });
    assert.equal(resStr.ok, true);

    assert.equal(diskWrites, 2);
    assert.equal(activeName, 'LiveActive');
    assert.equal(settingsWrites, 0);
    assert.deepEqual(presetList.presets[1], nextObj);
    assert.equal(typeof presetList.presets[2], 'string');
    assert.deepEqual(JSON.parse(presetList.presets[2]), nextStr);
});

test('a background-created preset later selected as active syncs via PresetManager on guarded restore and patch', async (t) => {
    const diskByName = new Map();
    let activeName = 'OtherPreset';
    const saveCalls = [];
    let settingsWrites = 0;

    setHost(t, {
        getPresetManager: () => ({
            getSelectedPresetName: () => activeName,
            getAllPresets: () => ['OtherPreset', ...diskByName.keys()],
            getCompletionPresetByName: (name) => diskByName.get(name),
            savePreset: async (name, data) => {
                saveCalls.push({ name, data });
                diskByName.set(name, data);
            },
        }),
        saveSettingsDebounced: () => { settingsWrites += 1; },
    }, (url, body) => {
        if (url === '/api/presets/get') {
            const p = diskByName.get(body.name);
            return p ? ok({ preset: p }) : missing;
        }
        if (url === '/api/settings/get') return ok({ openai_setting_names: [], openai_settings: [] });
        assert.equal(url, '/api/presets/save');
        diskByName.set(body.name, body.preset);
        return ok({ name: body.name });
    });

    assert.equal((await createEmptyPresetDirect('PromotedFresh')).ok, true);
    assert.equal(saveCalls.length, 0);

    // Simulate the user switching SillyTavern's active preset to PromotedFresh.
    activeName = 'PromotedFresh';
    const initial = diskByName.get('PromotedFresh');
    const v1 = preset('promoted-v1');
    const restoreRes = await restoreTargetNativeSnapshotDirect('preset', 'PromotedFresh', v1, {
        expectedBase: initial,
    });
    assert.equal(restoreRes.ok, true);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].name, 'PromotedFresh');
    assert.equal(settingsWrites, 1);

    const patchRes = await savePresetEntryPatch('PromotedFresh', 'draft', { content: 'promoted-v2' });
    assert.equal(patchRes.ok, true);
    assert.equal(saveCalls.length, 2);
    assert.equal(saveCalls[1].data.prompts[0].content, 'promoted-v2');
    assert.equal(settingsWrites, 2);
});
