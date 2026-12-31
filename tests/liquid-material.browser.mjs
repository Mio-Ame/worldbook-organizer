// Isolated Chromium CSSOM regression; does not claim native WebView validation.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const { chromium } = await import(process.env.WBO_PLAYWRIGHT || 'playwright-core');
const root = resolve(import.meta.dirname, '..');
const server = createServer(async (req, res) => {
    try {
        const path = new URL(req.url, 'http://fixture').pathname;
        if (path === '/') { res.end('<!doctype html><body></body>'); return; }
        res.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/css');
        res.end(await readFile(resolve(root, '.' + path)));
    } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
let browser;
try {
    browser = await chromium.launch({ executablePath: process.env.WBO_CHROMIUM || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.evaluate(async () => {
        const { STYLE_SHEETS } = await import('/src/style-manifest.js');
        for (const href of [...STYLE_SHEETS, 'src/entry-groups/style.css']) {
            await new Promise(resolve => { const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/' + href }); link.onload = resolve; document.head.append(link); });
        }
        await (await import('/src/liquid-styles.js')).syncLiquidStyleSheets(true);
        await (await import('/src/workbench-styles.js')).loadWorkbenchStyles();
    });
    let cases = 0;
    for (const width of [390, 1280]) for (const light of [false, true]) for (const mode of ['normal', 'no-blur', 'tt']) for (const palette of ['frost','glacier','sage','sakura','host']) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(({ light, mode, palette }) => {
            document.body.className = mode === 'no-blur' ? 'no-blur' : '';
            document.body.innerHTML = `<div class="wbo-modal wbo-manager-modal wbo-dedup-modal wbo-ui-liquid ${light ? 'wbo-theme-light' : 'wbo-theme-dark'}" data-wbo-palette="${palette === 'host' ? 'host' : 'classic'}" data-wbo-liquid-palette="${palette}" ${mode === 'tt' ? 'data-tt-mobile-surface' : ''}>
                <div class="wbo-pinned-tabs-bar" id="wbo-settings-tabs"><div class="wbo-tabs"><button class="wbo-tab is-active">Tab</button></div></div>
                <div class="wbo-dedup-root"><div class="wbo-dedup-body"><div class="wbo-dedup-seg"><button class="wbo-tab is-active">Segment</button></div></div></div>
                <div class="wbo-group" style="--wbo-group-accent:#e09f3e"><div class="wbo-group-header">Group</div><div class="wbo-book-row is-active">Row</div><div class="wbo-book-preview">Preview</div></div>
                <div class="wbo-stitch-group-head-bar">Stitch</div><div class="wbo-es-book-head">Search</div>
                <div class="wbo-acc-item"><button class="wbo-btn wbo-acc-mini-btn">Normal</button><button class="wbo-btn wbo-acc-mini-btn is-active">Active</button><button class="wbo-btn wbo-acc-mini-btn" disabled>Disabled</button><button class="wbo-btn" data-acc-save>Save</button></div></div><div class="weg-modal weg-ui-liquid ${light ? 'weg-theme-light' : 'weg-theme-dark'}" data-weg-palette="${palette === 'host' ? 'host' : 'paper'}" data-wbo-liquid-palette="${palette}" ${mode === 'tt' ? 'data-tt-mobile-surface' : ''}><div class="weg-group-card"><div class="weg-group-header">Entry group</div></div></div>`;
        }, {light,mode,palette});
        const state = await page.evaluate(() => {
            const css = s => getComputedStyle(document.querySelector(s));
            const modal = css('.wbo-modal');
            const paint = style => [style.backgroundColor, style.backgroundImage];
            const tokenPaint = token => {
                const probe = document.createElement('span');
                document.querySelector('.wbo-modal').append(probe);
                probe.style.background = 'var(' + token + ')';
                const result = paint(getComputedStyle(probe));
                probe.remove();
                return result;
            };
            return {
                accent: modal.getPropertyValue('--wbo-liquid-accent').trim(), baseAccent: modal.getPropertyValue('--wbo-accent').trim(),
                transparent: ['.wbo-pinned-tabs-bar','.wbo-dedup-root','.wbo-dedup-body'].map(s => css(s).backgroundColor),
                headers: ['.wbo-group-header','.wbo-stitch-group-head-bar','.wbo-es-book-head','.weg-group-header'].map(s => css(s).backgroundColor),
                buttons: ['.wbo-acc-mini-btn', '.wbo-acc-mini-btn.is-active', '.wbo-acc-mini-btn:disabled'].map(s => paint(css(s))),
                expected: ['--wbo-liquid-btn-bg', '--wbo-liquid-selection', '--wbo-liquid-seg-track'].map(tokenPaint),
                disabled: css('.wbo-acc-mini-btn:disabled').opacity, saveColor: css('[data-acc-save]').color,
                muted: modal.getPropertyValue('--wbo-fg-muted').trim(), filter: modal.backdropFilter,
                shadow: modal.boxShadow,
                order: [...document.head.querySelectorAll('link')].map(l => l.href),
            };
        });
        if (palette !== 'host') assert.equal(state.accent, state.baseAccent);
        assert.ok(state.transparent.every(c => c === 'rgba(0, 0, 0, 0)'), JSON.stringify({width,light,mode,palette,state}));
        assert.ok(state.headers.every(c => !c.includes('/ 0.') && !c.startsWith('rgba(')));
        assert.deepEqual(state.buttons, state.expected, JSON.stringify({width,light,mode,palette,state}));
        assert.notDeepEqual(state.buttons[0], ['rgba(0, 0, 0, 0)', 'none']);
        assert.equal(state.disabled, '0.5');
        if (mode !== 'normal') assert.equal(state.filter, 'none');
        if (mode === 'tt') assert.ok(!state.shadow.includes('40px'));
        const liquid = state.order.findIndex(s => s.includes('95-ui-liquid'));
        assert.ok(state.order.findIndex(s => s.includes('90-stitch-dedup')) < liquid);
        assert.ok(state.order.findIndex(s => s.includes('90b-dedup-workbench')) < liquid);
        assert.ok(state.order.findIndex(s => s.includes('90c-stitch-ai')) < liquid);
        assert.ok(state.order.findIndex(s => s.includes('92-dedup-layout')) < liquid);
        cases++;
    }
    await page.evaluate(async () => {
        document.body.innerHTML = `<div id="modal"><div id="wbo-mgr-floating-tools"><div class="wbo-mgr-tools-menu-wrap"><button class="wbo-mgr-tools-menu-trigger">Menu</button><div id="wbo-mgr-tools-menu" hidden><button data-manager-static-tool data-action="export-all-worldbooks">Export</button></div></div></div></div>`;
        const modal = document.querySelector('#modal');
        const menu = document.querySelector('#wbo-mgr-tools-menu');
        const controller = (await import('/src/manager-header-tools.js')).bindManagerHeaderMenu(modal);
        controller.toggle();
        let sawPortal = false;
        modal.addEventListener('click', () => { sawPortal = menu.classList.contains('is-floating-portal') && !menu.hidden; });
        menu.querySelector('button').click();
        if (!sawPortal) throw Error('portal was moved before modal delegation');
        await Promise.resolve();
        if (!menu.hidden || menu.classList.contains('is-floating-portal')) throw Error('portal did not close after delegation');
        controller.dispose();
    });
    console.log(`PASS: ${cases} Chromium material/palette/viewport cases; lazy stylesheet order verified`);
} finally { await browser?.close(); await new Promise(r => server.close(r)); }
