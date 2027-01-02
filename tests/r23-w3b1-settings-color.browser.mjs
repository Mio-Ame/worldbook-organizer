import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
const base = '/scripts/extensions/third-party/worldbook-organizer/';
async function boot(page) {
    await page.addInitScript(base => {
        window.base = base;
        const events = new Map();
        const eventSource = {
            on(k, f) { if (!events.has(k)) events.set(k, new Set()); events.get(k).add(f); },
            off(k, f) { events.get(k)?.delete(f); },
            once(k, f) { const wrapped = () => { eventSource.off(k, wrapped); f(); }; eventSource.on(k, wrapped); },
            count(k) { return events.get(k)?.size; },
        };
        const context = {
            extensionSettings: { worldbook_organizer: {
                nativeDropdownEnhanceEnabled: false, diagnosticMode: false, entryGroupsEnabled: false,
                autoScanNewCharacters: false, uiStyle: 'liquid', liquidPalette: 'glacier', themeMode: 'light',
                groups: [{ id: 'g', name: 'G' }], assignments: { A: 'g' },
            } },
            eventSource, eventTypes: Object.fromEntries(['APP_READY', 'MESSAGE_RECEIVED', 'CHAT_CHANGED',
                'WORLD_INFO_ACTIVATED', 'CHAT_COMPLETION_PROMPT_READY', 'WORLDINFO_SETTINGS_UPDATED',
                'EXTENSION_SETTINGS_LOADED'].map(k => [k, k])),
            world_names: ['A', 'B'], characters: [], chat: [], powerUserSettings: {},
            saveSettingsDebounced() {}, getRequestHeaders() { return {}; },
        };
        window.SillyTavern = { getContext: () => context };
    }, base);
    await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
            <meta name="viewport" content="width=device-width"><link rel="stylesheet" href="${base}style.css">
            <div id="extensionsMenu"><button id="extensionsMenuButton">Menu</button></div>
            <div id="WorldInfo" class="openDrawer"><div class="flex-container"><span id="WI_panel_pin_div">WI</span></div>
            <div id="WIMultiSelector"><select multiple id="world_info"><option value="0" selected>A</option><option value="1">B</option></select></div>
            <div id="world_popup"><div class="flex-container"><select id="world_editor_select"><option value="0">A</option><option value="1">B</option></select>
            <button id="world_import_button">I</button></div><div id="world_popup_entries_list"></div></div></div>` });
        if (path === '/scripts/world-info.js') return route.fulfill({ contentType: 'text/javascript',
            body: 'export const world_names=["A","B"],world_info={charLore:[]},selected_world_info=["A"];' });
        if (path.startsWith('/api/')) return route.fulfill({ json: path.endsWith('/list') ? [{file_id:'A'}, {file_id:'B'}] : {} });
        const rel = path.slice(base.length);
        if (!path.startsWith(base) || !/^(?:index\.js|style\.css|(?:src|styles)\/[\w./-]+\.(?:css|js))$/.test(rel)) return route.abort();
        return route.fulfill({ body: await readFile(new URL('../' + rel, import.meta.url)),
            contentType: rel.endsWith('.css') ? 'text/css' : 'text/javascript' });
    });
    await page.goto('http://fixture.local/');
    await page.addScriptTag({ path: process.env.WBO_JQUERY || require.resolve('jquery') });
    await page.evaluate(async () => { window.entry = await import(base + 'index.js'); });
    await page.waitForFunction(() => SillyTavern.getContext().eventSource.count('MESSAGE_RECEIVED') === 1);
    await page.locator('#wbo-wand-entry, [title="打开世界书分组管理"]').first().click();
    await page.locator('#wbo-manager-overlay [data-action="open-settings-modal"]').click();
}
for (const width of [390, 1280]) {
    test('R23 W3b1 real settings and color controls at ' + width, { timeout: 120000 }, async t => {
        const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 800 }, hasTouch: width === 390, isMobile: width === 390, acceptDownloads: true });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await boot(page);
        const root = page.locator('.wbo-settings-font-surface');
        const tab = id => root.locator('[data-settings-tab="' + id + '"]').click();
        const material = id => root.locator('[data-liquid-preset="' + id + '"]');
        await root.locator('[data-liquid-custom-color]').waitFor();
        assert.equal(await root.locator('.wbo-pinned-footer').count(), 0);
        assert.equal(await root.locator('[data-liquid-custom-bar], [data-liquid-custom-hex], [data-liquid-custom-preset]').count(), 0);
        assert.deepEqual(await root.locator('[data-liquid-preset]').evaluateAll(nodes => nodes.map(n=>n.dataset.liquidPreset)), ['liquid','solid','frosted','minimal']);
        assert.deepEqual(await root.locator('.wbo-material-badge').evaluateAll(nodes => nodes.map(n=>n.closest('[data-liquid-preset]').dataset.liquidPreset)), ['liquid','solid']);
        const grid = await root.locator('[data-liquid-preset]').evaluateAll(els => els.map(el => ({ x: el.offsetLeft, y: el.offsetTop })));
        assert.equal(grid[0].y,grid[1].y);
        assert.equal(grid[2].y,grid[3].y);
        assert.ok(grid[0].y<grid[2].y && grid[0].x<grid[1].x);
        for (const theme of ['light', 'dark']) for (const preset of ['liquid','solid','frosted','minimal']) {
            await root.locator('[data-theme-mode="' + theme + '"]').click();
            await material(preset).click();
            await page.waitForFunction(({theme,preset}) => {
                const r = document.querySelector('.wbo-settings-font-surface');
                return r.classList.contains('wbo-theme-' + theme) && r.querySelector('[data-liquid-preset="' + preset + '"]').classList.contains('is-active') &&
                    (preset === 'solid' ? !r.classList.contains('wbo-ui-liquid') : r.dataset.wboLiquidPreset === preset);
            }, { theme, preset });
            if (preset !== 'solid') {
                await root.locator('[data-liquid-custom-color]').fill('#9a6b52');
                await page.waitForFunction(() => document.querySelector('[data-wbo-palette-badge]').textContent.includes('#9a6b52'));
                await page.waitForFunction(() => {
                    const el = document.querySelector('label[data-liquid-palette="custom"]');
                    return el.classList.contains('is-active') && getComputedStyle(el).borderColor !== 'rgba(0, 0, 0, 0)' && getComputedStyle(el).boxShadow !== 'none';
                });
                const ring = await root.locator('label[data-liquid-palette="custom"]').evaluate(el => {
                    const cs = getComputedStyle(el); const input = el.querySelector('input');
                    const i = input.getBoundingClientRect(), o = el.getBoundingClientRect();
                    return { active: el.classList.contains('is-active'), shadow: cs.boxShadow, border: cs.borderColor, cover: [i.width/o.width, i.height/o.height], opacity: getComputedStyle(input).opacity };
                });
                assert.equal(ring.active,true);
                assert.notEqual(ring.shadow,'none');
                assert.notEqual(ring.border,'rgba(0, 0, 0, 0)');
                assert.equal(ring.opacity,'0');
                assert.ok(ring.cover.every(n=>n>=0.85));
            } else {
                assert.equal(await root.locator('[data-liquid-custom-color]').isVisible(),false);
            }
            const group = await page.evaluate(async () => {
                const {renderGroupColorPickerHtml, bindGroupColorPicker} = await import(base + 'src/panel-manager-dialogs.js');
                const modal = document.querySelector('.wbo-settings-font-surface');
                const wrapper = document.createElement('div');
                wrapper.style.cssText='position:fixed;top:0;left:0;width:100%;pointer-events:none;visibility:hidden';
                modal.append(wrapper);
                const result = [];
                for (const variant of ['modal','inline']) {
                    wrapper.innerHTML = renderGroupColorPickerHtml({ initialColor: '#9a6b52', variant });
                    const root = wrapper.querySelector('[data-group-color-picker]');
                    const control = bindGroupColorPicker(root, { initialColor: '#9a6b52' });
                    const custom = root.querySelector('.wbo-group-color-custom-btn');
                    const swatch = root.querySelector(variant === 'modal' ? '.wbo-swatch' : '.wbo-inline-group-swatch');
                    const size = el => [getComputedStyle(el).width,getComputedStyle(el).height];
                    const active = [getComputedStyle(custom).boxShadow, getComputedStyle(custom).borderColor];
                    control.setColor(swatch.dataset.color || swatch.dataset.inlineGroupColor);
                    result.push({variant, custom:size(custom), preset:size(swatch), active, deselected:!custom.classList.contains('is-selected')});
                }
                wrapper.remove();
                return result;
            });
            for (const g of group) {
                assert.deepEqual(g.custom,g.preset,JSON.stringify({theme,preset,g}));
                assert.deepEqual(g.custom,g.variant === 'modal' ? ['24px','24px'] : ['22px','22px']);
                assert.notEqual(g.active[0],'none');
                assert.notEqual(g.active[1],'rgba(0, 0, 0, 0)');
                assert.equal(g.deselected,true);
            }
            t.diagnostic(JSON.stringify({width,theme,preset,group}));
        }
        await tab('dropdown');
        await root.locator('[data-setting="nativeDropdownEnhanceEnabled"]').check();
        await root.locator('[data-setting-seg="dropdownGroupFilterMode"]').waitFor();
        const segments = await root.locator('[data-setting-seg="dropdownGroupFilterMode"],[data-rescue-seg="dropdownGroupFilterMode"]').evaluateAll(nodes=>nodes.map(el=>{
            const rect=el.getBoundingClientRect(), buttons=[...el.querySelectorAll('button')];
            return { labels:buttons.map(b=>b.textContent.trim()), visible:rect.width>0, tops:buttons.map(b=>b.getBoundingClientRect().top), overflow:el.scrollWidth-el.clientWidth, textOverflow:buttons.map(b=>b.scrollWidth-b.clientWidth) };
        }));
        for(const seg of segments) {
            assert.deepEqual(seg.labels,['框内胶囊','前置分组','目录钻取','原生下拉']);
            assert.equal(seg.visible,true);
            assert.ok(Math.max(...seg.tops)-Math.min(...seg.tops)<=1);
            assert.ok(seg.overflow<=1 && seg.textOverflow.every(n=>n<=1),JSON.stringify(seg));
        }
        const compact = await page.evaluate(() => {
            const modal = document.querySelector('.wbo-settings-font-surface');
            const sample = document.createElement('div');
            sample.style.cssText='width:280px;max-width:100%;visibility:hidden;position:absolute';
            sample.innerHTML='<input class="wbo-input wbo-num-input-sm"><div class="wbo-inline-group-create-main"><input class="wbo-input"><button style="width:80px;flex:0 0 80px">OK</button></div><input class="wbo-input wbo-import-suffix-input">';
            modal.append(sample);
            const [num,inline,suffix] = sample.querySelectorAll('input');
            const result={num:num.offsetWidth,inline:inline.offsetWidth,suffix:suffix.offsetWidth};
            sample.remove();return result;
        });
        assert.equal(compact.num,72);
        assert.ok(compact.inline>=60 && compact.inline<200,JSON.stringify(compact));
        assert.equal(compact.suffix,width===390?280:184);
        if (width === 390) {
            const footer = await page.evaluate(() => {
                const modal = document.createElement('div');
                modal.className = 'wbo-modal wbo-touch-window wbo-theme-light';
                modal.style.cssText = 'position:absolute;width:350px;visibility:hidden';
                modal.innerHTML = '<div class="wbo-modal-body wbo-pinned-body"><div class="wbo-modal-footer wbo-pinned-footer"><button class="wbo-btn">OK</button></div></div><span class="wbo-resize-se"></span>';
                document.body.append(modal);
                const foot = modal.querySelector('.wbo-modal-footer');
                const padding = () => [getComputedStyle(foot).paddingInlineStart, getComputedStyle(foot).paddingInlineEnd];
                const full = padding();
                modal.classList.add('is-resized');
                const resized = padding();
                modal.remove();
                return { full, resized };
            });
            assert.equal(footer.full[0],footer.full[1]);
            assert.equal(footer.resized[1],'52px');
        }
        await tab('data');
        const imported = root.locator('[data-settings-pane="data"] #wbo-modal-import-file');
        assert.equal(await imported.count(),1);
        const download = page.waitForEvent('download');
        await root.locator('#wbo-modal-export-btn').click();
        const backup = await download;
        assert.match(backup.suggestedFilename(), /worldbook-organizer-backup/);
        const chooser = page.waitForEvent('filechooser');
        await root.locator('#wbo-modal-import-btn').click();
        await (await chooser).setFiles(await backup.path());
        await page.waitForFunction(() => !document.querySelector('#wbo-modal-import-file').value);
        await tab('advanced');
        await root.locator('#wbo-modal-diag-btn').click();
        await page.locator('#wbo-diag-menu').waitFor();
        await tab('appearance');
        assert.equal(await page.locator('#wbo-diag-menu').count(),0);
        assert.deepEqual(errors,[]);
    });
}
