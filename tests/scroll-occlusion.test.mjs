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

test('foreign occlusion orders headings by computed flex order instead of DOM order', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevGcs = globalThis.getComputedStyle;
    try {
        globalThis.getComputedStyle = (el) => ({ order: String(el?._order ?? 0) });
        const list = makeList(dom, { top: 100, height: 260 });
        list.scrollTop = 40;
        const bar = dom.doc.createElement('div');
        bar.className = 'wbo-foreign-bar-slot';
        bar._rect = rect(100, 32);
        const headingA = dom.doc.createElement('div');
        headingA.className = 'wbo-foreign-group-head';
        headingA._order = 1;
        headingA._rect = rect(132, 28);
        const headingB = dom.doc.createElement('div');
        headingB.className = 'wbo-foreign-group-head';
        headingB._order = 2;
        headingB._rect = rect(160, 28);
        const headingC = dom.doc.createElement('div');
        headingC.className = 'wbo-foreign-group-head';
        headingC._order = 3;
        headingC._rect = rect(188, 28);
        const row = dom.doc.createElement('div');
        row.className = 'wbo-foreign-option';
        row._rect = rect(216, 28);
        // DOM order is intentionally reversed versus visual flex order.
        list.append(bar, headingC, headingA, headingB, row);
        const occlusion = installGlobalScrollOcclusion(list, {
            titleSelector: '.wbo-foreign-group-head',
            rowSelector: '.wbo-foreign-option',
            topBandSelector: '.wbo-foreign-bar-slot',
        });
        occlusion.refresh();
        for (const heading of [headingA, headingB, headingC]) {
            assert.equal(heading.style.getPropertyValue('--wbo-global-title-clip'), '',
                'normal flow headings stay unclipped regardless of DOM order');
            assert.equal(heading.style.getPropertyValue('--wbo-global-title-top-clip'), '');
        }
        assert.equal(row.style.getPropertyValue('--wbo-global-book-clip'), '', 'visible row below the sticky band stays unclipped');
        assert.equal(headingA.getBoundingClientRect().height, 28);
        assert.equal(headingC.getBoundingClientRect().height, 28);
        occlusion.dispose();
    } finally {
        globalThis.getComputedStyle = prevGcs;
        dom.restore();
    }
});

test('folded flow headings do not expand the sticky occlusion band over later rows', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevGcs = globalThis.getComputedStyle;
    try {
        globalThis.getComputedStyle = (el) => ({ order: String(el?._order ?? 0) });
        const list = makeList(dom, { top: 100, height: 260 });
        list.scrollTop = 40;
        const bar = dom.doc.createElement('div');
        bar.className = 'wbo-foreign-bar-slot';
        bar._rect = rect(100, 32);
        const headings = [];
        for (let index = 0; index < 4; index += 1) {
            const heading = dom.doc.createElement('div');
            heading.className = 'wbo-foreign-group-head';
            heading._order = index + 1;
            heading._rect = rect(132 + index * 28, 28);
            headings.push(heading);
        }
        const row = dom.doc.createElement('div');
        row.className = 'wbo-foreign-option';
        row._rect = rect(200, 40);
        list.append(bar, ...headings, row);
        const occlusion = installGlobalScrollOcclusion(list, {
            titleSelector: '.wbo-foreign-group-head',
            rowSelector: '.wbo-foreign-option',
            topBandSelector: '.wbo-foreign-bar-slot',
        });
        occlusion.refresh();
        for (const heading of headings) {
            assert.equal(heading.style.getPropertyValue('--wbo-global-title-clip'), '');
            assert.equal(heading.style.getPropertyValue('--wbo-global-title-top-clip'), '');
        }
        assert.equal(row.style.getPropertyValue('--wbo-global-book-clip'), '',
            'only the stuck heading at the top belongs to the occlusion band');
        occlusion.dispose();
    } finally {
        globalThis.getComputedStyle = prevGcs;
        dom.restore();
    }
});

test('heading entering the foreign top band is clipped from above and rows only cover the sticky band', () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    try {
        const list = makeList(dom, { top: 100, height: 240 });
        list.scrollTop = 40;
        const bar = dom.doc.createElement('div');
        bar.className = 'wbo-foreign-bar-slot';
        bar._rect = rect(100, 32);
        const heading = dom.doc.createElement('div');
        heading.className = 'wbo-foreign-group-head';
        heading._rect = rect(120, 28);
        const row = dom.doc.createElement('div');
        row.className = 'wbo-foreign-option';
        row._rect = rect(140, 40);
        list.append(bar, heading, row);
        const occlusion = installGlobalScrollOcclusion(list, {
            titleSelector: '.wbo-foreign-group-head',
            rowSelector: '.wbo-foreign-option',
            topBandSelector: '.wbo-foreign-bar-slot',
        });
        occlusion.refresh();
        assert.equal(heading.style.getPropertyValue('--wbo-global-title-top-clip'), '12px');
        assert.equal(row.style.getPropertyValue('--wbo-global-book-clip'), '8px');
        occlusion.dispose();
        assert.equal(heading.style.getPropertyValue('--wbo-global-title-top-clip'), '');
        assert.equal(row.style.getPropertyValue('--wbo-global-book-clip'), '');
    } finally {
        dom.restore();
    }
});
