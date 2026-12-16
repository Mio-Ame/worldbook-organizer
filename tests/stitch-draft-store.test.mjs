import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { getStitchSessionStore, resetStitchSessionStore } from '../src/stitch-draft.js';

test('stitch session store initializes lazily and resets without a top-level store access', () => {
    const source = readFileSync(new URL('../src/stitch-draft.js', import.meta.url), 'utf8');
    assert.match(source, /let _sessionStore = null;/);
    assert.doesNotMatch(source, /let _sessionStore = createInitialSessionStore\(\)/);
    assert.match(source, /if \(!_sessionStore\) _sessionStore = createInitialSessionStore\(\);/);
    assert.doesNotMatch(source, /from '\.\/host-preset\.js'/);
    assert.doesNotMatch(source, /from '\.\/panel-stitch[^']*\.js'/);

    const first = getStitchSessionStore();
    assert.ok(first && first.drafts instanceof Map, 'first access creates the session store');
    assert.equal(getStitchSessionStore(), first, 'subsequent access reuses the lazy store');
    const reset = resetStitchSessionStore();
    assert.notEqual(reset, first);
    assert.equal(getStitchSessionStore(), reset);
    assert.equal(reset.drafts instanceof Map, true);
});

test('a fresh process imports panel-stitch.js and reads the session store without TDZ error', () => {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const script = [
        "const panel = await import('./src/panel-stitch.js');",
        "const draft = await import('./src/stitch-draft.js');",
        'const store = draft.getStitchSessionStore();',
        "if (!store || !(store.drafts instanceof Map)) throw new Error('bad store');",
        "console.log(typeof panel.openWorldbookStitchModal, store.leftKind);",
    ].join('\n');
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: root,
        encoding: 'utf8',
        timeout: 30000,
    }).trim();
    assert.equal(output, 'function worldbook');
});
