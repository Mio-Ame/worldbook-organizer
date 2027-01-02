import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
after(() => browser.close());

for (const pkg of ['select2', 'select2-old']) {
    test('R24-15 real ' + pkg + ': stationary native clear, bounded tags, rebuild, OFF and foreign surface', async () => {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        try {
            await page.route('**/*', async route => {
                const path = new URL(route.request().url()).pathname;
                if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="WorldInfo" class="openDrawer"><div id="WIMultiSelector"><select multiple id="world_info"></select></div><div id="world_popup"><select id="world_editor_select"></select></div></div>' });
                if (!/^\/(index|src\/[\w./-]+|styles\/[\w./-]+)\.(js|css)$/.test(path)) return route.abort();
                return route.fulfill({ body: await readFile(new URL('..' + path, import.meta.url)), contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript' });
            });
            await page.goto('http://fixture.local/');
            await page.addScriptTag({ path: require.resolve('jquery') });
            await page.addScriptTag({ path: require.resolve(pkg + '/dist/js/select2.js') });
            await page.addStyleTag({ path: require.resolve(pkg + '/dist/css/select2.css') });
            await page.evaluate(async () => {
                const names = Array.from({ length: 20 }, (_, i) => 'Worldbook long name ' + (i + 1));
                const s = document.getElementById('world_info');
                s.innerHTML = names.map(n => '<option>' + n + '</option>').join('');
                document.getElementById('world_editor_select').innerHTML = '<option></option>' + s.innerHTML;
                $(s).select2({ placeholder: 'Choose', allowClear: true, width: '100%', closeOnSelect: false });
                const ctx = { world_names: names, getWorldInfoNames: () => names, characters: [], powerUserSettings: {},
                    extensionSettings: { worldbook_organizer: { autoScanNewCharacters: false, showNativeOptgroups: true } }, saveSettingsDebounced() {} };
                window.SillyTavern = { getContext: () => ctx };
                window.fetch = async () => Response.json({ world_info: { charLore: [] } });
                window.app = await import('/index.js');
                window.fixture = { s, names, changes: 0, set(count) {
                    const target = new Set(names.slice(0, count));
                    $(s).val([...s.options].filter(o => target.has(o.text)).map(o=>o.value)).trigger('change.select2');
                    this.changes = 0;
                } };
                $(s).on('change.r24', () => fixture.changes++);
            });
            await page.waitForFunction(() => document.documentElement.dataset.wboNativeEnhance === '1');
            // Wait for the actual first-frame stylesheet, not a duplicate test-only substitute.
            await page.waitForFunction(() => [...document.styleSheets].some(s => s.href?.includes('80-quick-hub-picker.css')));
            const read = () => page.evaluate(() => {
                const inst = $(fixture.s).data('select2'), selection = inst.$selection[0];
                const rendered = selection.querySelector('.select2-selection__rendered');
                const clear = selection.querySelector('.select2-selection__clear');
                const r = selection.getBoundingClientRect(), c = clear?.getBoundingClientRect();
                return { h:r.height, scroll:rendered.scrollHeight, client:rendered.clientHeight, top:rendered.scrollTop,
                    max:getComputedStyle(rendered).maxHeight, clear: c && { x:c.x,y:c.y,w:c.width,h:c.height, hit:clear.contains(document.elementFromPoint(c.x+c.width/2,c.y+c.height/2)), within:c.top>=r.top && c.bottom<=r.bottom },
                    count: $(fixture.s).val().length, changes:fixture.changes };
            });
            await page.evaluate(() => fixture.set(0));
            assert.equal((await read()).count, 0);
            assert.equal((await read()).clear ?? null, null);
            await page.evaluate(() => fixture.set(3));
            const few = await read();
            assert.equal(few.count,3);
            assert.ok(few.h < 110 && few.scroll <= few.client + 1, JSON.stringify(few));
            await page.evaluate(() => fixture.set(20));
            const top = await read();
            assert.ok(top.scroll > top.client + 10 && top.h <= 110, JSON.stringify(top));
            assert.ok(top.clear?.hit && top.clear.within, JSON.stringify(top));
            await page.evaluate(() => {
                const rendered = $(fixture.s).data('select2').$selection[0].querySelector('.select2-selection__rendered');
                rendered.scrollTop = rendered.scrollHeight;
            });
            const bottom = await read();
            assert.ok(bottom.top > 0 && bottom.clear?.hit && bottom.clear.within, JSON.stringify(bottom));
            assert.ok(Math.abs(top.clear.y-bottom.clear.y) <= 1, JSON.stringify({top,bottom}));
            await page.mouse.click(bottom.clear.x+bottom.clear.w/2,bottom.clear.y+bottom.clear.h/2);
            await page.waitForFunction(() => $(fixture.s).val().length === 0);
            assert.equal((await read()).changes, 1);
            await page.waitForFunction(() => !$(fixture.s).data('select2').isOpen());
            await page.evaluate(() => fixture.set(3));
            const remove = page.locator('#world_info + .select2 .select2-selection__choice__remove').first();
            await remove.click({timeout:3000});
            assert.equal((await read()).count, 2);
            await page.evaluate(() => fixture.set(20)); // real Select2 update creates its own new clear element
            const rebuilt = await read();
            assert.ok(rebuilt.clear.hit && rebuilt.clear.within);
            await page.evaluate(() => {
                // Select2's native keyboard handler supports Delete on the collapsed selection.
                const instance = $(fixture.s).data('select2');
                instance.close();
                instance.$selection[0].focus({ preventScroll: true });
            });
            await page.keyboard.press('Delete');
            await page.waitForFunction(() => $(fixture.s).val().length === 0);
            assert.equal((await read()).changes, 1);
            if (pkg === 'select2') {
                await page.evaluate(async () => {
                    const { getSettings } = await import('/src/host.js');
                    const { classifyWorldbooks } = await import('/src/core.js');
                    const nf = await import('/src/native-filter.js');
                    const cfg = getSettings();
                    cfg.dropdownGroupFilterMode = 'external';
                    cfg.nativeCharTogglePosition = 'hidden';
                    cfg.groups = fixture.names.map((name,i)=>({id:'group-'+i,name:'Group '+i,color:'#6699aa'}));
                    cfg.assignments = Object.fromEntries(fixture.names.map((name,i)=>[name,'group-'+i]));
                    cfg.pinnedBooks = [fixture.names[0]];
                    nf.applyAllNativeWorldFilters(classifyWorldbooks({worldNames:fixture.names,settings:cfg}),cfg,{force:true});
                });
                const editor = page.locator('#wbo-ext-editor-group-trigger');
                const global = page.locator('#wbo-ext-global-group-trigger');
                const pop = page.locator('.wbo-ext-group-popover');
                await editor.waitFor();
                assert.equal(await editor.evaluate(el=>el.tagName),'BUTTON');
                assert.equal(await editor.evaluate(el=>Math.round(el.getBoundingClientRect().height)),26);
                assert.equal(await editor.evaluate(el=>el.classList.contains('menu_button')),false);
                await editor.click();
                await pop.waitFor();
                await editor.click();
                await pop.waitFor({state:'detached'});
                await editor.focus();
                await page.keyboard.press('Enter');
                await pop.waitFor();
                await global.click();
                await pop.locator('[data-wbo-ext-list="global"]').waitFor();
                assert.equal(await page.locator('.wbo-ext-group-popover').count(),1);
                await pop.locator('[data-wbo-ext-gid="group-3"]').first().click();
                await pop.waitFor({state:'detached'});
                await global.click();
                await pop.locator('.wbo-ext-recent [data-wbo-ext-gid="group-3"]').waitFor();
                const scroller = pop.locator('.wbo-ext-group-list');
                const remembered = await scroller.evaluate(el=>{el.scrollTop=el.scrollHeight; return el.scrollTop;});
                assert.ok(remembered > 0);
                await pop.locator('[data-ext-action="manage"]').click();
                await pop.locator('[data-ext-action="back"]').click();
                await page.waitForFunction(top=>Math.abs(document.querySelector('.wbo-ext-group-list').scrollTop-top)<=2,remembered);
                await global.click();
                await pop.waitFor({state:'detached'});
            }
            const badges = await page.evaluate(() => {
                const out = [];
                for (const [surface, actions] of [['select2-dropdown','wbo-s2-right'],['wbo-mp-popover','wbo-mp-row-actions']]) {
                    const root = document.createElement('div'); root.className = surface;
                    root.style.cssText = 'position:absolute;left:-5000px;top:0;';
                    root.innerHTML = '<div class="'+actions+'">'+['is-editing','is-current-char','is-global','is-search-match'].map(cls=>'<span class="wbo-s2-badge '+cls+'">标签</span>').join('')+'</div>';
                    document.body.append(root);
                    out.push([...root.querySelectorAll('.wbo-s2-badge')].map(el=>{
                        const css=getComputedStyle(el);
                        return {height:el.getBoundingClientRect().height, font:css.fontSize,weight:css.fontWeight,opacity:css.opacity,shrink:css.flexShrink,padding:css.paddingLeft};
                    }));
                    root.remove();
                }
                return out;
            });
            for (const surface of badges) {
                assert.equal(new Set(surface.map(b=>b.height)).size,1,JSON.stringify(surface));
                for (const badge of surface) assert.deepEqual({...badge,height:undefined},{height:undefined,font:'10px',weight:'600',opacity:'1',shrink:'0',padding:'5px'});
            }
            await page.evaluate(() => {
                fixture.set(20);
                document.documentElement.removeAttribute('data-wbo-native-enhance');
            });
            assert.notEqual((await read()).max, '90px');
            await page.evaluate(() => {
                document.documentElement.setAttribute('data-wbo-native-enhance','1');
                const container = document.querySelector('#world_info + .select2');
                container.hidden = true;
                const foreign = document.createElement('div');
                foreign.className = 'gr-select2-display';
                foreign.innerHTML = '<div style="overflow:auto;max-height:100px"><div style="height:300px">foreign</div></div>';
                container.parentElement.append(foreign);
            });
            assert.equal(await page.locator('.gr-select2-display > div').evaluate(el=>getComputedStyle(el).maxHeight),'100px');
            await page.evaluate(() => {
                document.querySelector('.gr-select2-display')?.remove();
                document.querySelector('#world_info + .select2').hidden = false;
                window.app.onDisable();
            });
            assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-wbo-native-enhance')),false);
            assert.notEqual((await read()).max,'90px');
            assert.deepEqual(errors, []);
        } finally {
            await page.evaluate(() => window.app?.onDisable()).catch(()=>{});
            await page.close();
        }
    });
}
