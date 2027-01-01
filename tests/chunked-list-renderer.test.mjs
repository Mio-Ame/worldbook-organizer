import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createChunkedListRenderer } from '../src/chunked-dom-sync.js';

const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

function createMockContainer() {
    const markers = [];
    const inserted = [];
    const container = {
        isConnected: true,
        innerHTML: '',
        setHtml(html) {
            this.innerHTML = html;
            markers.length = 0;
            const re = /<template data-wbo-chunk-tail="(\d+)"><\/template>/g;
            let m;
            while ((m = re.exec(html)) !== null) {
                const idx = m[1];
                const marker = {
                    isConnected: true,
                    getAttribute(name) {
                        return name === 'data-wbo-chunk-tail' ? idx : null;
                    },
                    insertAdjacentHTML(pos, chunk) {
                        assert.equal(pos, 'beforebegin');
                        inserted.push({ idx: Number(idx), chunk });
                    },
                    remove() {
                        this.isConnected = false;
                    },
                };
                markers.push(marker);
            }
        },
        querySelectorAll(sel) {
            if (sel === 'template[data-wbo-chunk-tail]') return markers.slice();
            return [];
        },
    };
    return { container, markers, inserted };
}

function createFakeRafRuntime() {
    let nextId = 1;
    const queue = new Map();
    const runtime = {
        requestAnimationFrame(fn) {
            const id = nextId++;
            queue.set(id, fn);
            return id;
        },
        cancelAnimationFrame(id) {
            queue.delete(id);
        },
        setTimeout(fn) {
            const id = nextId++;
            queue.set(id, fn);
            return id;
        },
        clearTimeout(id) {
            queue.delete(id);
        },
    };
    const flushOneFrame = () => {
        const entries = [...queue.entries()];
        queue.clear();
        for (const [, fn] of entries) fn();
        return entries.length;
    };
    return { runtime, queue, flushOneFrame };
}

test('createChunkedListRenderer renders small lists synchronously without tail markers', () => {
    const { runtime, queue } = createFakeRafRuntime();
    const { container } = createMockContainer();
    const renderer = createChunkedListRenderer({ firstBatch: 40, batchSize: 60, runtime });
    let completed = 0;

    renderer.reset();
    const items = Array.from({ length: 12 }, (_, i) => `book-${i}`);
    const html = renderer.chunkHtml(items, (name) => `<div data-b="${name}"></div>`);
    assert.doesNotMatch(html, /data-wbo-chunk-tail/);
    assert.equal((html.match(/data-b="/g) || []).length, 12);
    assert.equal(renderer.pending, false);

    container.setHtml(html);
    renderer.mount(container, { onComplete: () => { completed += 1; } });
    assert.equal(completed, 1);
    assert.equal(queue.size, 0);
});

test('createChunkedListRenderer bounds first paint across multiple sections and drains 5000 items in frames', () => {
    const { runtime, queue, flushOneFrame } = createFakeRafRuntime();
    const { container, markers, inserted } = createMockContainer();
    const renderer = createChunkedListRenderer({ firstBatch: 40, batchSize: 100, runtime });
    const selected = new Set(['s1-0']);
    let batches = 0;
    let completed = 0;

    const sec1 = Array.from({ length: 25 }, (_, i) => `s1-${i}`);
    const sec2 = Array.from({ length: 4975 }, (_, i) => `s2-${i}`);

    renderer.reset();
    const html1 = renderer.chunkHtml(sec1, (id) => `<i data-id="${id}" data-sel="${selected.has(id) ? 1 : 0}"></i>`);
    const html2 = renderer.chunkHtml(sec2, (id) => `<i data-id="${id}" data-sel="${selected.has(id) ? 1 : 0}"></i>`);

    // First paint strictly capped at 40 (25 from sec1 + 15 from sec2)
    assert.equal((html1.match(/data-id="/g) || []).length, 25);
    assert.doesNotMatch(html1, /data-wbo-chunk-tail/);
    assert.equal((html2.match(/data-id="/g) || []).length, 15);
    assert.match(html2, /data-wbo-chunk-tail="0"/);
    assert.equal(renderer.pending, true);

    container.setHtml(html1 + html2);
    renderer.mount(container, {
        onBatch: () => { batches += 1; },
        onComplete: () => { completed += 1; },
    });
    assert.equal(queue.size, 1);

    // Mutate live state mid-drain: newly drained items must pick up live state
    selected.add('s2-15');
    flushOneFrame();
    assert.equal(batches, 1);
    assert.equal(inserted.length, 1);
    assert.match(inserted[0].chunk, /data-id="s2-15" data-sel="1"/);
    assert.equal((inserted[0].chunk.match(/data-id="/g) || []).length, 100);

    let frames = 1;
    while (queue.size > 0 && frames < 100) {
        flushOneFrame();
        frames += 1;
    }
    assert.equal(completed, 1);
    assert.equal(renderer.pending, false);
    assert.equal(markers[0].isConnected, false);
    const totalDrained = inserted.reduce((sum, item) => sum + (item.chunk.match(/data-id="/g) || []).length, 0);
    assert.equal(totalDrained, 4960);
});

test('createChunkedListRenderer cancels cleanly on cancel(), disconnect, or inactive tab', () => {
    const { runtime, queue, flushOneFrame } = createFakeRafRuntime();
    const { container, inserted } = createMockContainer();
    const renderer = createChunkedListRenderer({ firstBatch: 10, batchSize: 20, runtime });
    const items = Array.from({ length: 200 }, (_, i) => i);

    renderer.reset();
    container.setHtml(renderer.chunkHtml(items, (i) => `<span>${i}</span>`));
    let active = true;
    renderer.mount(container, { isActive: () => active });
    assert.equal(queue.size, 1);

    // Cancel before flush leaves zero pending timers and zero writes
    renderer.cancel();
    assert.equal(queue.size, 0);
    assert.equal(renderer.pending, false);
    assert.equal(inserted.length, 0);

    // Inactive tab stops draining on next frame
    renderer.reset();
    container.setHtml(renderer.chunkHtml(items, (i) => `<span>${i}</span>`));
    renderer.mount(container, { isActive: () => active });
    active = false;
    flushOneFrame();
    assert.equal(queue.size, 0);
    assert.equal(renderer.pending, false);
    assert.equal(inserted.length, 0);
});

test('all three sibling book-picker modals share common-layer createChunkedListRenderer and lazy rendering', () => {
    const chunked = readSrc('chunked-dom-sync.js');
    assert.doesNotMatch(chunked, /\bstyle\s*=/i, 'common-layer renderer must not emit inline style attributes');

    const organize = readSrc('panel-organize.js');
    assert.match(organize, /import\s*\{\s*createWorldbookHTMLListRenderer as createChunkedListRenderer\s*\}\s*from\s*'\.\/worldbook-picker-list\.js'/);
    assert.match(organize, /const aiBookListRenderer = createChunkedListRenderer\(/);
    assert.match(organize, /const previewListRenderer = createChunkedListRenderer\(/);
    assert.match(organize, /aiBookListRenderer\.cancel\(\)/);
    assert.match(organize, /previewListRenderer\.cancel\(\)/);
    assert.match(organize, /if \(startTab === 'organize'\)\s*\{\s*ensureAiBookPickerMounted\(\)/);
    assert.doesNotMatch(organize, /const bookChecksHtml = renderAiBookListHtml\(/);

    const dialogs = readSrc('panel-manager-dialogs.js');
    assert.match(dialogs, /import\s*\{\s*createWorldbookHTMLListRenderer as createChunkedListRenderer\s*\}\s*from\s*'\.\/worldbook-picker-list\.js'/);
    assert.match(dialogs, /const groupPickRenderer = createChunkedListRenderer\(/);
    assert.match(dialogs, /groupPickRenderer\.cancel\(\)/);
    assert.match(dialogs, /const otherBodyHtml = showOtherBody\b/);
    assert.doesNotMatch(dialogs, /const otherGroupsHtml = otherGroups\.length > 0/);

    const quick = readSrc('panel-quick-view.js');
    assert.match(quick, /import\s*\{\s*createWorldbookHTMLListRenderer as createChunkedListRenderer\s*\}\s*from\s*'\.\/worldbook-picker-list\.js'/);
    assert.match(quick, /const comboPickRenderer = createChunkedListRenderer\(/);
    assert.match(quick, /comboPickRenderer\.cancel\(\)/);
    assert.match(quick, /const rowsHtml = folded \? '' : comboPickRenderer\.chunkHtml\(/);
});
