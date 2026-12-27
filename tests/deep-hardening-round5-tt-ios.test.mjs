import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createStitchProjectStore } from '../src/stitch-projects.js';
import { triggerBlobDownload, cleanupDownloadUrls } from '../src/download-url.js';

function walkFiles(dir, exts) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkFiles(full, exts));
        else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
    }
    return out;
}

test('Round 5: Stitch localStorage fallback enforces WebKit size cap and falls back to memory without calling setItem', async () => {
    const writes = [];
    const mockLs = {
        getItem: () => null,
        setItem: (k, v) => { writes.push({ k, len: String(v).length }); },
        removeItem: () => {},
    };
    const store = createStitchProjectStore({
        indexedDB: null,
        localStorage: mockLs,
        maxLocalStorageChars: 512,
    });

    const largeText = 'A'.repeat(1200);
    const saved = await store.save({
        name: 'Oversized Snapshot',
        draftSnapshot: {
            drafts: [['wb:big', { name: 'big', entries: [{ uid: 1, comment: 'c', content: largeText }] }]],
        },
    });

    assert.equal(saved.ok, true);
    assert.equal(saved.backend, 'memory', 'oversized fallback payload must bypass localStorage and stay in memory');
    assert.equal(saved.storageFallback, true);
    assert.ok(String(saved.persistenceWarning || '').length > 0, 'persistenceWarning should be populated on memory fallback');
    assert.equal(writes.length, 0, 'localStorage.setItem must not be called for payloads above safety cap');

    const listed = await store.list();
    assert.equal(listed.length, 1, 'project remains readable from memory fallback');
});

test('Round 5: triggerBlobDownload revokes Blob URL immediately when DOM click throws', () => {
    const prevDoc = globalThis.document;
    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    const revoked = [];
    let removed = false;

    try {
        URL.createObjectURL = () => 'blob:mock-error-url';
        URL.revokeObjectURL = (u) => { revoked.push(u); };
        globalThis.document = {
            createElement: () => ({
                href: '',
                download: '',
                hidden: false,
                click() { throw new Error('simulated WebView click failure'); },
                remove() { removed = true; },
            }),
            body: {
                appendChild() {},
            },
        };

        assert.throws(
            () => triggerBlobDownload(new Blob(['{}'], { type: 'application/json' }), 'test.json', 1000),
            /simulated WebView click failure/,
        );
        assert.deepEqual(revoked, ['blob:mock-error-url'], 'Blob URL must be revoked in catch branch');
        assert.equal(removed, true, 'temporary anchor must be removed in finally branch');
    } finally {
        cleanupDownloadUrls();
        URL.createObjectURL = prevCreate;
        URL.revokeObjectURL = prevRevoke;
        globalThis.document = prevDoc;
    }
});

test('Round 5: TauriTavern 2.5.1 + iOS WKWebView static compliance (no body:has, deprecated TT vars/APIs, or fetch overrides)', () => {
    const cssFiles = [
        ...walkFiles('styles', ['.css']),
        ...walkFiles('src/entry-groups', ['.css']),
    ];
    if (fs.existsSync('style.css')) cssFiles.push('style.css');

    for (const file of cssFiles) {
        const text = fs.readFileSync(file, 'utf8');
        assert.doesNotMatch(text, /\bbody\s*:has\s*\(/i, `${file} must not attach :has() to body`);
        assert.doesNotMatch(text, /--tt-ime-bottom\b/, `${file} must not reference deprecated --tt-ime-bottom`);
    }

    const jsFiles = walkFiles('src', ['.js', '.mjs']);
    for (const file of jsFiles) {
        const text = fs.readFileSync(file, 'utf8');
        assert.doesNotMatch(text, /--tt-ime-bottom\b/, `${file} must not reference deprecated --tt-ime-bottom`);
        assert.doesNotMatch(text, /__TAURI__\.fs\b/, `${file} must not rely on __TAURI__.fs`);
        assert.doesNotMatch(text, /asset:\/\//, `${file} must not assume asset:// URLs`);
        assert.doesNotMatch(text, /\b(?:window|globalThis)\.fetch\s*=/, `${file} must not overwrite native fetch`);
    }
});
