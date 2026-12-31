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
    browser = await chromium.launch({executablePath:process.env.WBO_CHROMIUM || '/usr/bin/chromium',headless:true,args:['--no-sandbox']});
    const page = await browser.newPage();
    const glassRequests = [];
    page.on('request',req=>{if(/9[56]-.*liquid/.test(req.url()))glassRequests.push(req.url());});
    for(const width of [390,1280]) {
        glassRequests.length=0;
        await page.setViewportSize({width,height:844});
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page.evaluate(async()=>{
            const {STYLE_SHEETS}=await import('/src/style-manifest.js');
            for(const href of STYLE_SHEETS){await new Promise(resolve=>{const l=Object.assign(document.createElement('link'),{rel:'stylesheet',href:'/'+href});l.onload=resolve;document.head.append(l);});}
            const {normalizeSettings,classifyWorldbooks}=await import('/src/core.js');
            window.settings=normalizeSettings({themePalette:'warm',themeMode:'light'});
            const panel=await import('/src/panel-window.js');
            panel.bindPanelCallbacks({getState:()=>({settings,classification:classifyWorldbooks({worldNames:[],settings}),bindingMap:new Map()}),onMutation:async()=>{}});
            (await import('/src/panel-settings.js')).openSettingsModal();
            // An outside picker must retain its classic palette throughout panel style switches.
            window.outside=document.createElement('div');outside.className='wbo-modal wbo-mp-popover';panel.applyThemeClass(outside);document.body.append(outside);
            outside.innerHTML='<button class="wbo-btn">Outside</button>';
            window.classicState=getComputedStyle(document.querySelector('.wbo-settings-font-surface')).getPropertyValue('--wbo-accent');
            window.pickerState=getComputedStyle(outside).getPropertyValue('--wbo-accent');
        });
        assert.equal(glassRequests.length,0,'classic sends no liquid CSS requests');
        assert.equal(await page.locator('[data-wbo-liquid-sheet]').count(),0);
        assert.equal(await page.locator('[data-theme-palette]:visible').count(),10);
        assert.equal(await page.locator('[data-liquid-palette]:visible').count(),0);
        for(let pass=0;pass<3;pass++){
            await page.locator('[data-ui-style="liquid"]').click();
            await page.waitForFunction(()=>[...document.querySelectorAll('[data-wbo-liquid-sheet]')].length===2 && [...document.querySelectorAll('[data-wbo-liquid-sheet]')].every(l=>l.sheet));
            const palettes = await page.locator('[data-liquid-palette]:visible').evaluateAll(nodes =>
                nodes.map(node => node.dataset.liquidPalette).sort());
            assert.deepEqual(palettes, ['custom', 'frost', 'glacier', 'host', 'paper', 'porcelain-blue', 'sage', 'sakura', 'warm-blue', 'warm-ink']);
            assert.equal(await page.locator('[data-theme-palette]:visible').count(),0);
            await page.locator('[data-liquid-palette="frost"]').click();
            await page.evaluate(async()=>{await(await import('/src/workbench-styles.js')).loadWorkbenchStyles();});
            const state=await page.evaluate(()=>{
                const links=[...document.head.querySelectorAll('link')];
                const first=links.findIndex(l=>l.hasAttribute('data-wbo-liquid-sheet'));
                const lazy=links.map((l,i)=>l.hasAttribute('data-wbo-workbench-style')?i:-1).filter(i=>i>=0);
                const root=document.querySelector('.wbo-settings-font-surface');
                const check=document.createElement('input');check.type='checkbox';check.className='wbo-batch-check';check.checked=true;root.append(check);
                const cs=getComputedStyle(check),after=getComputedStyle(check,'::after');
                const probe=document.createElement('span');probe.style.color='var(--wbo-accent)';root.append(probe);
                const expectedFill=getComputedStyle(probe).color;probe.remove();
                const result={classic:settings.themePalette,glass:settings.liquidPalette,dataPalette:root.dataset.wboPalette,lazyBefore:lazy.every(i=>i<first),glyph:after.transform,fill:cs.backgroundColor,expectedFill,accent:getComputedStyle(root).getPropertyValue('--wbo-accent').trim(),picker:getComputedStyle(outside).getPropertyValue('--wbo-accent'),pickerOriginal:pickerState};
                check.remove();return result;
            });
            assert.equal(state.classic,'warm');assert.equal(state.glass,'frost');assert.equal(state.dataPalette,'frost');assert.equal(state.lazyBefore,true);
            assert.ok(state.glyph.startsWith('matrix(1,'),JSON.stringify(state));
            assert.equal(state.fill,state.expectedFill,'checked fill follows the glass accent');
            assert.equal(state.picker,state.pickerOriginal,'outside picker is never recolored');
            await page.locator('[data-ui-style="classic"]').click();
            assert.equal(await page.locator('[data-wbo-liquid-sheet]').count(),0);
            assert.equal(await page.locator('.wbo-ui-liquid').count(),0);
            assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.wbo-settings-font-surface')).getPropertyValue('--wbo-accent')),await page.evaluate(()=>classicState));
        }
        assert.equal(await page.evaluate(()=>settings.liquidPalette),'frost');
        assert.equal(await page.evaluate(()=>settings.themePalette),'warm');
        await page.locator('[data-ui-style="liquid"]').click();
        await page.locator('[data-liquid-palette="host"]').click();
        const hostColors = await page.evaluate(async()=>{
            const host=document.createElement('div');host.id='WorldInfo';host.style.color='#ffffff';host.style.backgroundColor='#000000';host.style.setProperty('--SmartThemeQuoteColor','#ffffff');document.body.append(host);
            window.weg=document.createElement('div');weg.className='weg-modal';document.body.append(weg);
            const theme=await import('/src/entry-groups/panel-theme.js');theme.applyModalThemeAttributes(weg);
            const contrast = token => {
                const probe = document.createElement('span');
                weg.append(probe);
                probe.style.color = 'var(' + token + ')';
                const rgb = getComputedStyle(probe).color.match(/[\d.]+/g).map(Number);
                probe.remove();
                const luminance = rgb.slice(0,3).reduce((sum,c,i) => {
                    const v = c / 255;
                    return sum + [.2126,.7152,.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
                }, 0);
                return 1.05 / (luminance + .05);
            };
            return {fg:contrast('--weg-fg'),accent:contrast('--weg-accent'),palette:weg.dataset.wboLiquidPalette};
        });
        assert.equal(hostColors.palette,'host');
        assert.ok(hostColors.fg >= 4.5,'light glass keeps dark ink over a dark host');
        assert.ok(hostColors.accent >= 4.5,'white host accent gets a contrast-safe fallback');
        await page.locator('[data-ui-style="classic"]').click();
        await page.evaluate(async()=>{(await import('/src/entry-groups/panel-theme.js')).applyModalThemeAttributes(weg);});
        assert.equal(await page.evaluate(()=>weg.style.getPropertyValue('--weg-host-glass-accent')),'');
        assert.equal(await page.locator('[data-wbo-liquid-sheet]').count(),0);
        console.log(`PASS ${width}px: classic zero requests; 3 load/unload cycles; 7/7 palettes; outside picker unchanged; glyph and workbench order`);
    }
} finally {await browser?.close();await new Promise(r=>server.close(r));}
