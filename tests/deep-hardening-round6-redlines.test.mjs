import test from 'node:test';
import assert from 'node:assert/strict';

import {
    auditWboRedlines,
    findBackdropTokensOutsideSupports,
    findForbiddenGroupCardOverflow,
} from '../scripts/audit-wbo-redlines.mjs';

test('Round 6: WBO static redline audit passes cleanly on repository', () => {
    const res = auditWboRedlines({ rootDir: process.cwd(), baseRef: 'dev' });
    assert.equal(res.ok, true, `Redline audit failed:\n${res.errors.join('\n')}`);
});

test('Round 6: backdrop-filter/blur detector catches naked declarations and comments outside @supports', () => {
    const badCss = `
        /* blur(8px) comment outside supports */
        .foo { backdrop-filter: blur(10px); }
        @supports (backdrop-filter: blur(1px)) {
            .ok { backdrop-filter: blur(12px); }
        }
    `;
    const hits = findBackdropTokensOutsideSupports(badCss);
    assert.ok(hits.length >= 2, 'must flag both comment blur( and naked backdrop-filter outside @supports');
});

test('Round 6: group-card overflow detector flags .wbo-group / .weg-group-card while allowing .wbo-group-body', () => {
    const sample = `
        .wbo-group-body { overflow: hidden; }
        .wbo-group-name { overflow: hidden; }
        .wbo-group { overflow: hidden; }
        .weg-modal .weg-group-card { overflow-y: hidden; }
    `;
    const hits = findForbiddenGroupCardOverflow(sample);
    assert.equal(hits.length, 2);
    assert.deepEqual(hits.map((h) => h.selector), ['.wbo-group', '.weg-modal .weg-group-card']);
});
