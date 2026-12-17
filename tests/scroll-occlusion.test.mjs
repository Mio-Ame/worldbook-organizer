import assert from 'node:assert/strict';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';
import { installGlobalScrollOcclusion } from '../src/native-filter/scroll-occlusion.js';

const rect = (top, height, left = 10, width = 400) => ({ top, bottom: top + height, left, right: left + width, width, height });

function makeList(dom, { top = 100, height = 200 } = {}) {
    const list = dom.doc.createElement('div');
    list.id = 'occlusion-fixture';
    list._rect = rect(top, height);
    list.clientTop = 0;
    list.scrollTop = 40;
    dom.doc.body.appendChild(list);
    return list;
}

test('shared occlusion helper clips heading-overlapped rows, clears at scroll zero and disposes', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const updates = [];
    try {
        const list = makeList(dom);
        const heading = dom.doc.createElement('div');
        heading.className = 'wbo-dd-group-head';
        heading._rect = rect(100, 30);
        const row = dom.doc.createElement('li');
        row.className = 'select2-results__option book-row';
        row._rect = rect(112, 50);
        list.append(heading, row);
        const occlusion = installGlobalScrollOcclusion(list, {
            titleSelector: '.wbo-dd-group-head',
            rowSelector: '.book-row',
            onUpdate: (payload) => updates.push(payload),
        });
        occlusion.refresh();
        assert.equal(row.style.getPropertyValue('--wbo-global-book-clip'), '18px');
        assert.ok(updates.length >= 1 && updates.at(-1).clippedRows === 1);
        assert.equal(list._wboGlobalTitleOcclusion.clippedRows, 1);

        list.scrollTop = 0;
        occlusion.refresh();
        assert.equal(row.style.getPropertyValue('--wbo-global-book-clip'), '', 'scrolling back to top removes row clipping');
        list.scrollTop = 40;
        occlusion.refresh();
        assert.equal(row.style.getPropertyValue('--wbo-global-book-clip'), '18px');
        occlusion.dispose();
        assert.equal(row.style.getPropertyValue('--wbo-global-book-clip'), '');
        assert.equal(list._wboGlobalTitleOcclusion, undefined);
    } finally {
        dom.restore();
    }
});

test('foreign top band joins the sticky heading band so rows under the pill slot are clipped too', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    try {
        const list = makeList(dom);
        const bar = dom.doc.createElement('div');
        bar.className = 'wbo-foreign-bar-slot';
        bar._rect = rect(100, 32);
        const heading = dom.doc.createElement('div');
        heading.className = 'wbo-foreign-group-head';
        heading._rect = rect(132, 28);
        const row = dom.doc.createElement('div');
        row.className = 'wbo-foreign-option';
        row._rect = rect(120, 40);
        list.append(bar, heading, row);
        const occlusion = installGlobalScrollOcclusion(list, {
            titleSelector: '.wbo-foreign-group-head',
            rowSelector: '.wbo-foreign-option',
            topBandSelector: '.wbo-foreign-bar-slot',
        });
        occlusion.refresh();
        assert.equal(row.style.getPropertyValue('--wbo-global-book-clip'), '40px',
            'the continuous band spans the 32px bar slot plus the 28px sticky group head');
        occlusion.dispose();
    } finally {
        dom.restore();
    }
});
