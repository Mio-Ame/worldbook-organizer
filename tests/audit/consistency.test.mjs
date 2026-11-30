import assert from 'node:assert/strict';
import test from 'node:test';

import { buildConsistencyAudit } from '../../src/native-filter/diagnostics.js';

test('consistency audit reports zero conflicts on the fixture', () => {
    const result = buildConsistencyAudit({
        settings: {
            showCharBooks: true,
            dropdownCollapsed: {},
            dropdownCollapsedSingle: {},
            editorHiddenGroupIds: [],
            globalHiddenGroupIds: [],
            pinnedBooks: [],
            nativeQuickActionsMode: 'off',
        },
        classification: {
            byName: new Map([
                ['书甲', { realName: '书甲', groupId: 'g-1' }],
            ]),
        },
        activeGlobals: [],
        manualFoldAll: [],
        manualFoldSingle: [],
        doc: null,
    });
    assert.equal(result.multipleIdentities.count, 0);
    assert.equal(result.stateConflicts.count, 0);
    assert.equal(result.instanceConflicts.count, 0);
    assert.equal(result.duplicateRegistrations.count, 0);
    assert.equal(result.crossViewDifferences.count, 0);
});
