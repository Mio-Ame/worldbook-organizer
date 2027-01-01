// Chromium HTTP/HTTPS fixture with real input focus and native dialog top layer.
// Browser-level acceptance is not a claim about WKWebView or a physical iPhone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
test.after(async () => browser.close());

const fixtureHtml = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{height:1800px;margin:0}dialog{width:280px;max-height:200px;overflow:auto}textarea{display:block;width:220px;height:70px;font-size:16px}#scroller{height:200px;overflow:auto}#spacer{height:220px}</style>
<div id="chat"></div><div id="WorldInfo"></div>
<div id="scroller"><textarea id="source">0123456789\nsecond\nthird\nfourth\nfifth\nsixth</textarea><button id="copy">Copy</button><div id="spacer"></div></div>
<dialog id="dialog"><textarea id="dialog-source">0123456789\nsecond\nthird\nfourth\nfifth\nsixth</textarea><button id="dialog-copy">Copy</button><div style="height:200px"></div></dialog>
<div id="editable" contenteditable="true">0123456789</div>`;
async function fixture(t, scheme = 'http') {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'fixture.local') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: fixtureHtml });
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(url.pathname)) return route.abort();
        try {
            return route.fulfill({ body: await readFile(new URL('..' + url.pathname, import.meta.url)), contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
        } catch { return route.abort(); }
    });
    await page.goto(scheme + '://fixture.local/');
    return { page, context, errors };
}

test('HTTPS native modern API copies text through the actual user gesture with no temporary node', async t => {
    const { page, context, errors } = await fixture(t, 'https');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://fixture.local' });
    await page.evaluate(async () => {
        const { copyTextToClipboard } = await import('/src/host.js');
        const copy = document.getElementById('copy');
        window.copyResult = null;
        window.legacyCalls = 0;
        const original = document.execCommand.bind(document);
        document.execCommand = (...args) => { window.legacyCalls++; return original(...args); };
        copy.addEventListener('click', async () => { window.copyResult = await copyTextToClipboard('HTTPS 雨点\n🧪'); });
    });
    await page.locator('#copy').click();
    await page.waitForFunction(() => window.copyResult !== null);
    const result = await page.evaluate(async () => ({
        secure: isSecureContext, available: !!navigator.clipboard,
        result: window.copyResult, text: await navigator.clipboard.readText(),
        legacyCalls: window.legacyCalls, temporary: document.querySelectorAll('textarea[readonly][tabindex="-1"]').length,
    }));
    assert.deepEqual(result, { secure: true, available: true, result: true, text: 'HTTPS 雨点\n🧪', legacyCalls: 0, temporary: 0 });
    assert.deepEqual(errors, []);
});

for (const nativeDialog of [false, true]) {
    test('insecure HTTP real legacy copy restores focused input/selection/scroll' + (nativeDialog ? ' inside native dialog' : ''), async t => {
        const { page, errors } = await fixture(t);
        const sourceId = nativeDialog ? 'dialog-source' : 'source';
        const buttonId = nativeDialog ? 'dialog-copy' : 'copy';
        await page.evaluate(async ({ nativeDialog, sourceId, buttonId }) => {
            const { copyTextToClipboard } = await import('/src/host.js');
            const dialog = document.getElementById('dialog');
            if (nativeDialog) dialog.showModal();
            const source = document.getElementById(sourceId);
            const button = document.getElementById(buttonId);
            const host = nativeDialog ? dialog : document.getElementById('scroller');
            window.copyResult = null;
            window.observed = [];
            document.addEventListener('copy', () => {
                const field = document.activeElement;
                window.observed.push({ text: field.value, start: field.selectionStart, end: field.selectionEnd,
                    readonly: field.readOnly, parent: field.parentElement.tagName, topLayer: !!field.closest('dialog:modal') });
            });
            button.addEventListener('click', async () => {
                source.focus({ preventScroll: true });
                source.setSelectionRange(2, 7, 'backward');
                source.scrollTop = 55;
                host.scrollTop = 24;
                if (!nativeDialog) window.scrollTo(0, 300);
                const snapshot = () => [source.scrollLeft, source.scrollTop, host.scrollLeft, host.scrollTop, scrollX, scrollY];
                window.beforeScroll = snapshot();
                const copied = await copyTextToClipboard('HTTP 雨点\n🧪');
                window.copyResult = {
                    copied, secure: isSecureContext, modern: !!navigator.clipboard,
                    active: document.activeElement.id, selection: [source.selectionStart, source.selectionEnd, source.selectionDirection],
                    afterScroll: snapshot(), beforeScroll: window.beforeScroll,
                    temp: document.querySelectorAll('textarea[readonly][tabindex="-1"]').length,
                };
            });
        }, { nativeDialog, sourceId, buttonId });
        await page.locator('#' + buttonId).click();
        await page.waitForFunction(() => window.copyResult !== null);
        const { result, observed } = await page.evaluate(() => ({ result: window.copyResult, observed: window.observed }));
        console.log('HTTP clipboard fixture:', JSON.stringify({ result, observed }));
        assert.equal(result.secure, false);
        assert.equal(result.modern, false);
        assert.equal(result.copied, true, 'Chromium legacy operation reports success');
        assert.equal(result.active, sourceId);
        assert.deepEqual(result.selection, [2, 7, 'backward']);
        assert.deepEqual(result.afterScroll, result.beforeScroll);
        if (!nativeDialog) assert.ok(result.beforeScroll[5] > 0, 'nonzero viewport scroll was exercised');
        assert.equal(result.temp, 0);
        assert.deepEqual(observed, [{ text: 'HTTP 雨点\n🧪', start: 0, end: 'HTTP 雨点\n🧪'.length, readonly: true,
            parent: nativeDialog ? 'DIALOG' : 'BODY', topLayer: nativeDialog }]);
        assert.deepEqual(errors, []);
    });
}

test('contenteditable backward selection restored after denied modern API and legacy copy', async t => {
    const { page, errors } = await fixture(t, 'https');
    await page.evaluate(async () => {
        const { copyTextToClipboard } = await import('/src/host.js');
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw Error('denied'); } } });
        const button = document.getElementById('copy');
        const field = document.getElementById('editable');
        window.copyResult = null;
        button.addEventListener('click', async () => {
            field.focus({ preventScroll: true });
            const text = field.firstChild, sel = getSelection();
            sel.setBaseAndExtent(text, 8, text, 2);
            const captured = await copyTextToClipboard('fallback after denial');
            window.copyResult = { captured, active: document.activeElement.id, anchor: sel.anchorOffset, focus: sel.focusOffset,
                same: sel.anchorNode === text && sel.focusNode === text, temporary: document.querySelectorAll('textarea[readonly][tabindex="-1"]').length };
        });
    });
    await page.locator('#copy').click();
    await page.waitForFunction(() => window.copyResult !== null);
    assert.deepEqual(await page.evaluate(() => window.copyResult), { captured: true, active: 'editable', anchor: 8, focus: 2, same: true, temporary: 0 });
    assert.deepEqual(errors, []);
});

test('actual Stitch AI copy button with both routes denied shows manual text, then true modern result reports success', async t => {
    const { page, errors } = await fixture(t);
    await page.evaluate(async () => {
        const { loadWorkbenchStyles } = await import('/src/workbench-styles.js');
        const { openStitchAiModal } = await import('/src/panel-stitch-ai.js');
        await loadWorkbenchStyles('ai');
        window.legacyCalls = 0;
        document.execCommand = () => { window.legacyCalls++; return false; };
        const side = { kind: 'worldbook', name: 'Synthetic worldbook', items: [] };
        const settings = { apiProvider: 'host' };
        openStitchAiModal({ getSidesState: () => ({ left: side, right: side }), getSettings: () => settings, saveSettings: () => {} });
    });
    await page.locator('[data-stai-req]').fill('Synthetic requirement for manual copy');
    await page.locator('[data-stai-copy-prompt]').click();
    await page.waitForFunction(() => document.querySelector('.wbo-stai-status')?.textContent.includes('手动复制'));
    const failure = await page.evaluate(() => ({ status: document.querySelector('.wbo-stai-status').textContent,
        manual: document.querySelector('[data-stai-manual-json]').value, legacyCalls: window.legacyCalls,
        temporary: document.querySelectorAll('textarea[readonly][tabindex="-1"]').length }));
    assert.match(failure.status, /剪贴板不可用/);
    assert.doesNotMatch(failure.status, /已复制提示词/);
    assert.match(failure.manual, /Synthetic requirement for manual copy/);
    assert.equal(failure.legacyCalls, 1);
    assert.equal(failure.temporary, 0);
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.writtenText = text; } } });
    });
    await page.locator('[data-stai-copy-prompt]').click();
    await page.waitForFunction(() => document.querySelector('.wbo-stai-status')?.textContent.includes('已复制提示词'));
    const success = await page.evaluate(() => ({ written: window.writtenText, manual: document.querySelector('[data-stai-manual-json]').value, legacyCalls: window.legacyCalls }));
    assert.match(success.written, /Synthetic requirement for manual copy/);
    assert.equal(success.manual, '');
    assert.equal(success.legacyCalls, 1);
    assert.deepEqual(errors, []);
});
