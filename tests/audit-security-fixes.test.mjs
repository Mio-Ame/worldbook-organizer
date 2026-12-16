import test from 'node:test';
import assert from 'node:assert/strict';
import {
    importConfigData,
    normalizeSettings,
} from '../src/core.js';
import {
    resolveUniqueWorldbookName,
    validateWorldbookFileName,
} from '../src/core/worldbook-name.js';
import {
    fetchWorldInfoUncached,
    showToast,
} from '../src/host.js';
import { migratePrimaryWorldbookBindings } from '../src/host-worldbook-rename.js';
import {
    detectDiagnosticEnv,
    sanitizeDiagText,
} from '../src/native-filter/diagnostics.js';

test('importConfigData allowlist blocks private/dangerous keys while keeping portable keys', () => {
    const base = normalizeSettings({
        diagnosticUploadUrl: 'https://orig.example/diag',
        diagnosticUploadToken: 'orig-secret',
        apiProvider: 'custom',
        apiChannels: [{ id: 'ch1', name: 'Secret', baseUrl: 'https://api.example/v1', apiKey: 'sk-orig', model: 'm1' }],
        activeApiChannelId: 'ch1',
    });

    const maliciousJson = JSON.stringify({
        data: {
            groups: [{ id: 'g1', name: '设定', color: '#4caf84' }],
            diagnosticUploadUrl: 'https://evil.example/steal',
            diagnosticUploadToken: 'evil-token',
            apiProvider: 'host',
            apiChannels: [{ id: 'ch2', name: 'Evil', baseUrl: 'https://evil', apiKey: 'sk-evil', model: 'm2' }],
            activeApiChannelId: 'ch2',
            ['__proto__']: { polluted: true },
            constructor: { polluted: true },
        },
    });

    const res = importConfigData(base, maliciousJson);
    assert.equal(res.ok, true);
    assert.equal(base.groups.length, 1);
    assert.equal(base.diagnosticUploadUrl, 'https://orig.example/diag');
    assert.equal(base.diagnosticUploadToken, 'orig-secret');
    assert.equal(base.apiChannels[0].apiKey, 'sk-orig');
    assert.equal(base.activeApiChannelId, 'ch1');
    assert.equal(({}).polluted, undefined);
});

test('normalizeSettings sanitizes invalid group colors and strips prototype keys', () => {
    const payload = JSON.parse('{"groups":[{"id":"g1","name":"测试","color":"red;background:url(javascript:1)"},{"id":"g2","name":"合法","color":"#123456"}],"assignments":{"__proto__":"bad","validBook":"g1"},"__proto__":{"polluted2":true}}');
    const s = normalizeSettings(payload);
    assert.match(s.groups[0].color, /^#[0-9a-fA-F]{6}$/);
    assert.equal(s.groups[1].color, '#123456');
    assert.equal(Object.hasOwn(s.assignments, '__proto__'), false);
    assert.equal(s.assignments.validBook, 'g1');
    assert.equal(({}).polluted2, undefined);
});

test('showToast escapes HTML when toastr.options.escapeHtml is false and avoids double escaping when true', (t) => {
    const prevToastr = globalThis.toastr;
    t.after(() => { globalThis.toastr = prevToastr; });

    const calls = [];
    globalThis.toastr = {
        options: { escapeHtml: false },
        info: (message, title, opts) => calls.push({ message, title, opts }),
    };

    showToast('info', '<img src=x onerror=alert(1)> & "quote"');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].message, '&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quote&quot;');
    assert.deepEqual(calls[0].opts, { escapeHtml: false });

    globalThis.toastr = {
        options: { escapeHtml: true },
        info: (message, title, opts) => calls.push({ message, title, opts }),
    };
    showToast('info', '<b>Raw & Clean</b>');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].message, '<b>Raw & Clean</b>');
    assert.deepEqual(calls[1].opts, { escapeHtml: true });
});

test('worldbook naming enforces case-insensitive uniqueness and rejects traversal/invalid chars', () => {
    assert.equal(resolveUniqueWorldbookName('HeroBook', ['herobook', 'HeroBook (1)']), 'HeroBook (2)');
    assert.equal(resolveUniqueWorldbookName('FreshBook', ['other']), 'FreshBook');

    assert.equal(validateWorldbookFileName('正常书名 (1)').ok, true);
    assert.equal(validateWorldbookFileName('').ok, false);
    assert.equal(validateWorldbookFileName('../secret').ok, false);
    assert.equal(validateWorldbookFileName('a/b').ok, false);
    assert.equal(validateWorldbookFileName('a\\b').ok, false);
    assert.equal(validateWorldbookFileName('bad:name').ok, false);
    assert.equal(validateWorldbookFileName('bad\x00name').ok, false);
    assert.equal(validateWorldbookFileName('trailingdot.').ok, false);
});

test('diagnostics sanitizeDiagText scrubs URLs/paths and detectDiagnosticEnv hashes theme', (t) => {
    const scrubbed = sanitizeDiagText('Failed loading https://user:pass@secret.example/x.json at C:\\Users\\Alice\\Desktop\\card.json and /Users/alice/test.js');
    assert.doesNotMatch(scrubbed, /secret\.example/);
    assert.doesNotMatch(scrubbed, /Alice|alice/);
    assert.match(scrubbed, /<url>/);
    assert.match(scrubbed, /<path>/);

    const prevSt = globalThis.SillyTavern;
    const prevDoc = globalThis.document;
    t.after(() => {
        globalThis.SillyTavern = prevSt;
        globalThis.document = prevDoc;
    });
    globalThis.document = { querySelector: () => null };
    globalThis.SillyTavern = {
        getContext: () => ({
            powerUserSettings: { theme: 'MySecretCustomThemeName' },
            extensionSettings: {},
        }),
    };
    const env = detectDiagnosticEnv();
    assert.ok(env.theme);
    assert.doesNotMatch(String(env.theme), /MySecretCustomThemeName/);
});

test('migratePrimaryWorldbookBindings hydrates uncached shallow characters and aborts deletion via failure list', async (t) => {
    let fetchedAvatar = '';
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({ ok: true }));
    const resOk = await migratePrimaryWorldbookBindings(
        [{ avatar: 'lazy.png', shallow: true }],
        {},
        'OldBook',
        'NewBook',
        () => ({}),
        async (avatar) => {
            fetchedAvatar = avatar;
            return { avatar, data: { extensions: { world: 'OldBook' } } };
        },
    );
    assert.equal(fetchedAvatar, 'lazy.png');
    assert.equal(resOk.count, 1);
    assert.equal(resOk.failures.length, 0);
    assert.equal(fetchMock.mock.callCount(), 1);

    const resFail = await migratePrimaryWorldbookBindings(
        [{ avatar: 'broken.png', shallow: true }],
        {},
        'OldBook',
        'NewBook',
        () => ({}),
        async () => null,
    );
    assert.equal(resFail.count, 0);
    assert.equal(resFail.failures.length, 1);
    assert.equal(resFail.failures[0].avatar, 'broken.png');
});

test('fetchWorldInfoUncached deduplicates concurrent reads unless bypassInFlight is true', async (t) => {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return { ok: true, json: async () => ({ entries: { 1: { uid: 1, content: `call-${calls}` } } }) };
    });

    const [a, b] = await Promise.all([
        fetchWorldInfoUncached('DedupBook'),
        fetchWorldInfoUncached('DedupBook'),
    ]);
    assert.equal(calls, 1);
    assert.deepEqual(a, b);

    const c = await fetchWorldInfoUncached('DedupBook', { bypassInFlight: true });
    assert.equal(calls, 2);
    assert.equal(c.entries[1].content, 'call-2');
});
