import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Round 4: entry-accordion save, delete, and create handlers enforce re-entrancy locks and try/finally recovery', () => {
    const src = readFileSync('src/entry-accordion.js', 'utf8');
    assert.match(src, /let entryWriteBusy = false;/);
    assert.match(src, /deleteBtn\?\.addEventListener\('click',\s*async\s*\(\)\s*=>\s*\{\s*if\s*\(entryWriteBusy\)\s*return;/);
    assert.match(src, /saveBtn\?\.addEventListener\('click',\s*async\s*\(\)\s*=>\s*\{\s*if\s*\(entryWriteBusy\)\s*return;/);
    assert.match(src, /let creatingEntry = false;\s*newBtn\?\.addEventListener\('click',\s*async\s*\(\)\s*=>\s*\{\s*if\s*\(creatingEntry\)\s*return;/);
    assert.match(src, /finally\s*\{\s*creatingEntry = false;/);
});

test('Round 4: panel-manager batch write actions and dialog group deletion enforce mutex guards', () => {
    const mgrSrc = readFileSync('src/panel-manager.js', 'utf8');
    assert.match(mgrSrc, /case 'export-all-worldbooks':\s*\{\s*if\s*\(modal\._wboBatchActionBusy\)\s*break;/);
    assert.match(mgrSrc, /case 'batch-export':\s*\{\s*if\s*\(modal\._wboBatchActionBusy\)\s*break;/);
    assert.match(mgrSrc, /case 'batch-delete':\s*\{\s*if\s*\(modal\._wboBatchActionBusy\)\s*break;/);
    assert.match(mgrSrc, /modal\._wboBatchImportOpening = true;/);

    const dlgSrc = readFileSync('src/panel-manager-dialogs.js', 'utf8');
    assert.match(dlgSrc, /let deletingGroups = false;\s*const deleteGroupsByIds = async \(ids\) => \{\s*if \(!ids\.length \|\| deletingGroups\) return;/);
});

test('Round 4: dedup, organize-ai, and entry-groups retain in-flight write locks with finally release', () => {
    const dedupSrc = readFileSync('src/panel-dedup.js', 'utf8');
    assert.match(dedupSrc, /if\s*\(deleting\)\s*return;\s*deleting = true;/);

    const orgSrc = readFileSync('src/panel-organize.js', 'utf8');
    assert.match(orgSrc, /let applyInFlight = false;/);
    assert.match(orgSrc, /if\s*\(applyInFlight\)\s*return;\s*applyInFlight = true;/);

    const egSrc = readFileSync('src/entry-groups/panel.js', 'utf8');
    assert.match(egSrc, /_writingToggle = true;/);
    assert.match(egSrc, /finally\s*\{\s*_writingToggle = false;/);
});
