import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body:
            '<!doctype html><meta name="viewport" content="width=device-width">' +
            STYLE_SHEETS.map(s => '<link rel="stylesheet" href="/' + s + '">').join('') +
            '<div class="select2-dropdown"><ul class="select2-results__options"></ul></div>' });
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(path)) return route.abort();
        return route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript',
            body: await readFile(new URL('..' + path, import.meta.url)) });
    });
    await page.goto('http://fixture.local/');
    // Simulate an unrelated light host stylesheet, including borderless controls.
    await page.addStyleTag({ content: `
        html body .select2-dropdown, html body .select2-dropdown ul, html body .select2-dropdown li {
            color: #222 !important; background: #fafafa !important;
        }
        .b::before,.a::after,li input[type="checkbox"],li [role="checkbox"] {
            display: inline-block; content: ""; width: 14px; height: 14px; appearance: none;
            border: none; background-color: rgba(220,220,220,.35);
        }
        .strong .b::before,.strong .a::after,.strong li input,.strong li [role="checkbox"] { background-color: #333 }
        li.hidden::before { visibility:hidden }
        li.wide::before { width:25px }
    ` });
    const result = await page.evaluate(async () => {
        const { ensureDropdownSurface, luminance, colorChannels } = await import('/src/native-filter/bar-mount.js');
        const { applyDrilldownHostClasses, markDropdownMode } = await import('/src/native-filter/drilldown-controller.js');
        const root = document.querySelector('.select2-dropdown'), list = root.querySelector('ul');
        const frame = () => new Promise(requestAnimationFrame);
        const flags = () => ['before','after','control'].filter(name => root.hasAttribute('data-wbo-unchecked-' + name));
        const modes = [undefined, 'inline', 'external', 'drilldown'].map(mode => {
            markDropdownMode(root, mode);
            return root.dataset.wboDropdownMode;
        });
        const release = ensureDropdownSurface(root, list, null, { observe: false });
        const samples = [];
        for (const [kind, html] of [['b', ''], ['a', ''], ['native', '<input type="checkbox">'],
            ['aria', '<span role="checkbox" aria-checked="false"></span>'], ['b hidden',''], ['b wide','']]) {
            root.classList.remove('strong');
            applyDrilldownHostClasses(root, 'directory');
            list.replaceChildren();
            await frame();
            if (flags().length) throw Error('stale directory outline');
            applyDrilldownHostClasses(root, 'group');
            list.innerHTML = '<li class="select2-results__option ' + kind + '" role="option" aria-selected="false">One' + html +
                '</li><li class="select2-results__option ' + kind + '" role="option" aria-selected="true">Two' +
                html.replace('<input', '<input checked').replace('aria-checked="false"', 'aria-checked="true"') + '</li>';
            const row = list.firstElementChild, other = list.lastElementChild;
            const height = row.getBoundingClientRect().height;
            const paint = el => getComputedStyle(el.firstElementChild || el, el.firstElementChild ? null : kind === 'a' ? '::after' : '::before');
            root._wboScheduleUnchecked();
            await frame();
            const lum = c => luminance(colorChannels(c)) + .05;
            const ratio = lum(getComputedStyle(row).backgroundColor) / lum(paint(row).outlineColor);
            const sample = { kind, flags: flags(), ratio, width: paint(row).outlineWidth,
                checked: paint(other).outlineColor, stable: height === row.getBoundingClientRect().height };
            root.classList.add('strong');
            release.refresh({ force: true });
            await frame();
            sample.strong = flags();
            samples.push(sample);
        }
        root._wboScheduleUnchecked();
        release();
        await frame();
        return { modes, samples, clean: !flags().length && !root._wboScheduleUnchecked && !root._wboUncheckedDetected };
    });
    assert.deepEqual(result.modes, ['pills', 'pills', 'external', 'drilldown']);
    for (const [i, sample] of result.samples.entries()) {
        const msg = JSON.stringify(sample);
        assert.deepEqual(sample.flags, i < 4 ? [['before'], ['after'], ['control'], ['control']][i] : [], msg);
        if (i < 4) {
            assert.ok(sample.ratio >= 3 && sample.width === '1px', msg);
            assert.equal(sample.checked, 'rgba(0, 0, 0, 0)', msg);
        }
        assert.deepEqual(sample.strong, [], msg);
        assert.equal(sample.stable, true, msg);
    }
    assert.ok(result.clean);
    assert.deepEqual(errors, []);
    console.log('WB-02 PASS', JSON.stringify(result));
} finally { await browser.close(); }
