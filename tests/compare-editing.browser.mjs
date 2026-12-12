import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
const suite = process.env.WBO_E2E_SUITE;
const load = file => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';
async function fixture(run) {
    const server = createMockStServer(), url = await server.start(); let cdp;
    try { cdp = await launchEdgeCdp(); await run(cdp, url, server); }
    finally { await cdp?.close(); await server.stop(); }
}
const book = '可写世界书（1）';
async function boot(cdp, url, viewport = VIEWPORTS.desktop, palette = 'classic', mode = 'light') {
    await resetAndBoot(cdp, url, { viewport, seed: createDefaultSeed({ worldbooks: {
        [book]: makeBook([makeEntry(0, { comment: '很长的条目名需要保留可辨后缀（1）', content: '左侧原正文' }), makeEntry(1, { comment: '很长的条目名需要保留可辨后缀（2）', content: '第二条正文' })]),
        '对照书': makeBook([makeEntry(0, { comment: '很长的条目名需要保留可辨后缀（1）', content: '右侧不同正文', depth: 8, order: 201 }), makeEntry(1, { comment: '很长的条目名需要保留可辨后缀（2）', content: '第二条正文' })]),
    }, pluginSettings: { autoScanNewCharacters: false, themePalette: palette, themeMode: mode } }) });
    if (palette === 'host') await cdp.evalFn(dark => {
        const style=document.createElement('style');
        style.textContent=':root { --SmartThemeBlurTintColor: '+(dark?'#242730':'#faf5e9')+'; --SmartThemeBodyColor: '+(dark?'#e4e8ef':'#292621')+'; --SmartThemeBorderColor: transparent; }';
        document.head.append(style);
        Object.assign(document.getElementById('WorldInfo').style, {backgroundColor:dark?'#242730':'#faf5e9', color:dark?'#e4e8ef':'#292621'});
    }, mode === 'dark');
    await cdp.evalFn(async ({ plugin, book }) => {
        const { openWorldbookStitchModal } = await import(plugin + 'src/panel-stitch.js');
        window.editStitch = openWorldbookStitchModal({ leftBook: book, rightBook: '对照书' });
    }, { plugin, book });
    await waitForCondition(cdp, () => !!document.querySelector('[data-open-diff="left"]'));
    await cdp.clickSelector('[data-open-diff="left"]');
    await waitForCondition(cdp, () => !!document.querySelector('[data-diff-col="left"]'));
}
async function openLeftProperties(cdp) {
    // WHY: Entries with attribute differences open the property panel on entry.
    const selector = '[data-diff-meta-toggle="left"]';
    const isOpen = await cdp.evalFn(selector => document.querySelector(selector)?.getAttribute('aria-expanded') === 'true', selector);
    if (!isOpen) await cdp.clickSelector(selector);
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-diff-meta-body="left"]')?.hidden), false);
}
test('R47: real stitch compare accepts keyboard edits in both panes and keeps explicit draft-save semantics', async () => fixture(async (cdp, url, server) => {
    for (const viewport of [{...VIEWPORTS.mobile,width:360}, VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await boot(cdp, url, viewport);
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-diff-meta-toggle="left"]').getAttribute('aria-expanded')), 'true');
        await cdp.clickSelector('[data-diff-backdrop="left"]');
        await cdp.typeInto('[data-diff-field="left:content"]', '键盘实际修改正文');
        await openLeftProperties(cdp);
        await cdp.typeInto('[data-diff-field="left:keysText"]', '甲, 乙');
        await cdp.typeInto('[data-diff-field="left:depth"]', '6');
        await cdp.typeInto('[data-diff-field="left:order"]', '208');
        await cdp.clickSelector('[data-diff-meta-toggle="left"]');
        await cdp.clickSelector('[data-diff-backdrop="right"]');
        await cdp.typeInto('[data-diff-field="right:content"]', '右栏独立修改');
        assert.deepEqual(await cdp.evalFn(() => ['left','right'].map(side => document.querySelector('[data-diff-field="'+side+':content"]').value)), ['键盘实际修改正文','右栏独立修改']);
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        await cdp.clickSelector('[data-diff-save]');
        await waitForCondition(cdp, () => document.querySelector('[data-diff-save]')?.disabled);
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0, 'compare save inside stitch updates memory drafts only');
        await cdp.clickSelector('[data-diff-close]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-open-diff="left"]'));
        await cdp.clickSelector('[data-open-diff="left"]');
        await waitForCondition(cdp, () => !!document.querySelector('[data-diff-col="left"]'));
        assert.equal(await cdp.evalFn(()=>document.querySelector('[data-diff-field="left:content"]').value), '键盘实际修改正文');
        await openLeftProperties(cdp);
        assert.deepEqual(await cdp.evalFn(() => ['keysText','depth','order'].map(field=>document.querySelector('[data-diff-field="left:'+field+'"]').value)), ['甲, 乙','6','208']);
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
    }
}));
test('R47: compare switches and suffixes remain reachable in mobile and 200/240px desktop cards', async () => fixture(async (cdp, url, server) => {
    const failures=[];let cases=0;
    for (const viewport of [{...VIEWPORTS.mobile,width:360}, VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await boot(cdp, url, viewport);
        for(const width of [200,240,320,350]) {
            const m=await cdp.evalFn(width=>{
                const col=document.querySelector('[data-diff-col="left"]');
                col.style.cssText='width:'+width+'px;max-width:'+width+'px;min-width:0;flex:none';
                const sw=col.querySelector('[role="switch"]'), r=sw.getBoundingClientRect(), cr=col.getBoundingClientRect();
                const tail=col.querySelector('.wbo-diffview-col-pick-label .wbo-middle-name-tail');
                const label=tail.parentElement.parentElement.getBoundingClientRect(), tr=tail.getBoundingClientRect();
                return { width, right:r.right-cr.right, left:cr.left-r.left, hit:document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===sw,
                    suffix:tail.textContent, suffixFits:tr.left>=label.left-1&&tr.right<=label.right+1, checked:sw.getAttribute('aria-checked') };
            },width);
            if(m.right>1||m.left>1||!m.hit||!m.suffixFits||m.suffix!=='（1）') failures.push({viewport:viewport.width,...m});
            await cdp.clickSelector('[data-diff-field="left:enabled"]', {scroll:false});
            assert.notEqual(await cdp.evalFn(()=>document.querySelector('[data-diff-field="left:enabled"]').getAttribute('aria-checked')),m.checked);
            await cdp.clickSelector('[data-diff-field="left:enabled"]', {scroll:false});
            cases++;
        }
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length,0);
    }
    console.log('R47_SWITCH_MATRIX', {cases,failures}); assert.deepEqual(failures,[]);
}));

test('R47: stale selection outside the clicked pane must not block entering edit', async () => fixture(async (cdp, url) => {
    await boot(cdp, url, VIEWPORTS.mobile);
    await cdp.clickSelector('[data-diff-mode]');
    await cdp.clickSelector('[data-diff-mode]');
    await cdp.evalFn(() => {
        const node=document.querySelector('[data-diff-backdrop="right"]');
        const range=document.createRange();range.selectNodeContents(node);
        const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    });
    // A click delivered with a retained range must not be treated as selection of this other pane.
    await cdp.evalFn(() => document.querySelector('[data-diff-backdrop="left"]').click());
    await cdp.send('Input.insertText',{text:'触摸后修改'});
    assert.equal(await cdp.evalFn(()=>document.activeElement?.getAttribute('data-diff-field')), 'left:content');
    assert.ok((await cdp.evalFn(()=>document.querySelector('[data-diff-field="left:content"]').value)).includes('触摸后修改'));
}));

test('R47: generic host input styles cannot paint compare fields gray', async () => fixture(async (cdp, url) => {
    await boot(cdp, url);
    await cdp.evalFn(()=>{
        const style=document.createElement('style');
        style.textContent='body input[type="text"],body input[type="number"],body textarea { background: rgb(128,128,128) !important; color: rgb(10,10,10) !important; -webkit-text-fill-color: rgb(10,10,10) !important; }';
        document.head.append(style);
    });
    await openLeftProperties(cdp);
    const gray=await cdp.evalFn(()=>[...document.querySelectorAll('[data-diff-col="left"] input, [data-diff-col="left"] textarea')].filter(el=>getComputedStyle(el).backgroundColor==='rgb(128, 128, 128)').map(el=>el.getAttribute('data-diff-field')));
    assert.deepEqual(gray,[]);
}));

test('R47: all five palettes in light/dark keep native editing surfaces and semantic metadata colors', async () => fixture(async (cdp, url) => {
    const failures=[];let states=0;
    for(const viewport of [VIEWPORTS.mobile,VIEWPORTS.desktop]) for(const palette of ['classic','ink','warm','sakura','host']) for(const mode of ['light','dark']) {
        await boot(cdp,url,viewport,palette,mode);
        await cdp.evalFn(()=>{const style=document.createElement('style');style.textContent='body input[type="text"], body input[type="number"], body textarea {background:#808080!important;color:#101010!important;-webkit-text-fill-color:#101010!important;}';document.head.append(style);});
        await openLeftProperties(cdp);
        const errors=await cdp.evalFn(()=>{
            const col=document.querySelector('[data-diff-col="left"]'), errors=[];
            const probe=document.createElement('span');col.append(probe);
            const token=(name,property)=>{probe.style.setProperty(property,'var('+name+')','important');return getComputedStyle(probe).getPropertyValue(property);};
            const fg=token('--wbo-st-fg','color'), normal=token('--wbo-st-card-on','background-color'), changed=token('--wbo-st-amber-bg','background-color');
            for(const el of col.querySelectorAll('.wbo-diffview-meta-editor input, .wbo-diffview-meta-editor select')) {
                const cs=getComputedStyle(el), expected=el.closest('.is-meta-diff')?changed:normal;
                if(cs.backgroundColor!==expected||cs.color!==fg||cs.webkitTextFillColor!==fg) errors.push({field:el.dataset.diffField,background:cs.backgroundColor,expected,color:cs.color,fg,fill:cs.webkitTextFillColor});
            }
            const ta=col.querySelector('textarea'), cs=getComputedStyle(ta), stage=getComputedStyle(ta.parentElement);
            if(cs.backgroundColor!=='rgba(0, 0, 0, 0)'||cs.color!==fg||cs.webkitTextFillColor!==fg||stage.backgroundColor!==normal) errors.push({textarea:true,bg:cs.backgroundColor,color:cs.color,fg,stage:stage.backgroundColor,normal});
            if(!col.querySelector('.is-meta-diff')) errors.push({reason:'fixture must contain semantic metadata changes'});
            probe.remove();return errors;
        });
        if(errors.length) failures.push({viewport:viewport.width,palette,mode,errors});
        states++;
    }
    console.log('R47_COLOR_MATRIX',JSON.stringify({states,failures}));assert.deepEqual(failures,[]);
}));

test('R47: explicit readonly sources and missing write targets remain disabled', async () => fixture(async (cdp,url,server)=>{
    await boot(cdp,url);
    await cdp.evalFn(()=>window.editStitch.close());
    for(const opts of [{leftName:book,leftReadOnly:true},{leftName:'',leftReadOnly:false}]) {
        await cdp.evalFn(async ({plugin,opts})=>{
            const {openEntryCompareDiffModal}=await import(plugin+'src/panel-stitch-diff.js');
            const left={uid:'0',title:'只读来源',content:'只读正文'},right={...left,content:'可写正文'};
            window.readonlyDiff=openEntryCompareDiffModal({pairs:[{left,right}],...opts,rightName:'对照书'});
        },{plugin,opts});
        await waitForCondition(cdp,()=>!!document.querySelector('[data-diff-col="left"]'));
        await cdp.clickSelector('[data-diff-backdrop="left"]');
        await cdp.send('Input.insertText',{text:'不得写入'});
        assert.deepEqual(await cdp.evalFn(()=>{const ta=document.querySelector('[data-diff-field="left:content"]');return{disabled:ta.disabled,value:ta.value,focused:document.activeElement===ta,switchDisabled:document.querySelector('[data-diff-field="left:enabled"]').disabled};}),{disabled:true,value:'只读正文',focused:false,switchDisabled:true});
        await cdp.clickSelector('[data-diff-backdrop="right"]');
        await cdp.typeInto('[data-diff-field="right:content"]','右侧仍可编辑');
        assert.equal(await cdp.evalFn(()=>document.querySelector('[data-diff-field="right:content"]').value),'右侧仍可编辑');
        await cdp.evalFn(()=>{window.readonlyDiff.close();});
        await waitForCondition(cdp,()=>!!document.querySelector('[data-diff-confirm-discard]'));
        await cdp.clickSelector('[data-diff-confirm-discard]');
        await waitForCondition(cdp,()=>!document.querySelector('.wbo-diffview-modal'));
    }
    assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length,0);
}));

test('R50: compare picker paints a single text layer and property fields follow one type scale', async () => fixture(async (cdp, url) => {
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await boot(cdp, url, viewport);
        await openLeftProperties(cdp);
        const metrics = await cdp.evalFn(() => {
            const pick = document.querySelector('[data-diff-pick="left"]');
            const pickCs = getComputedStyle(pick);
            const label = pick.parentElement.querySelector('.wbo-diffview-col-pick-label');
            const labelCs = getComputedStyle(label);
            const fields = [...document.querySelectorAll('[data-diff-col="left"] .wbo-diffview-meta-editor input, [data-diff-col="left"] .wbo-diffview-meta-editor select')]
                .map((el) => ({ field: el.getAttribute('data-diff-field'), font: getComputedStyle(el).fontSize, h: Math.round(el.getBoundingClientRect().height) }));
            const wrap = pick.parentElement;
            const wrapCs = getComputedStyle(wrap);
            return {
                pickOpacity: pickCs.opacity,
                pickFill: pickCs.webkitTextFillColor,
                optFont: getComputedStyle(pick.options[0]).fontSize,
                labelFont: labelCs.fontSize,
                labelText: label.textContent.trim(),
                labelFits: label.getBoundingClientRect().width <= pick.getBoundingClientRect().width + 1,
                wrapH: Math.round(wrap.getBoundingClientRect().height),
                wrapBorder: wrapCs.borderTopWidth + ' ' + wrapCs.borderTopStyle,
                pickCovers: pick.getBoundingClientRect().width >= wrap.getBoundingClientRect().width - 2,
                fields,
                labelSpan: getComputedStyle(document.querySelector('[data-diff-col="left"] .wbo-diffview-meta-editor .wbo-diffview-field > span')).fontSize,
            };
        });
        // WHY: iOS still paints a closed select's own text even with a transparent fill, so the
        // control itself is fully transparent and the wrapper/label are the only visible layer.
        assert.equal(metrics.pickOpacity, '0', viewport.name);
        assert.equal(metrics.pickFill, 'rgba(0, 0, 0, 0)', viewport.name);
        assert.equal(metrics.wrapH, 22, viewport.name);
        assert.ok(metrics.wrapBorder.startsWith('1px solid'), viewport.name + ' ' + metrics.wrapBorder);
        assert.equal(metrics.pickCovers, true, viewport.name);
        assert.equal(metrics.optFont, '12px', viewport.name);
        assert.equal(metrics.labelFont, '11.5px', viewport.name);
        assert.ok(metrics.labelText.length > 0);
        assert.equal(metrics.labelFits, true, viewport.name);
        const expected = viewport.width <= 767 ? '12px' : '13px';
        for (const field of metrics.fields) {
            assert.equal(field.font, expected, viewport.name + ' ' + field.field);
            assert.equal(field.h, 28, viewport.name + ' ' + field.field);
        }
        assert.equal(metrics.labelSpan, '12px', viewport.name);
    }
}));

test('R50: compare picker paints a single text layer and property fields follow one type scale', async () => fixture(async (cdp, url) => {
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop]) {
        await boot(cdp, url, viewport);
        await openLeftProperties(cdp);
        const metrics = await cdp.evalFn(() => {
            const pick = document.querySelector('[data-diff-pick="left"]');
            const pickCs = getComputedStyle(pick);
            const label = pick.parentElement.querySelector('.wbo-diffview-col-pick-label');
            const labelCs = getComputedStyle(label);
            const fields = [...document.querySelectorAll('[data-diff-col="left"] .wbo-diffview-meta-editor input, [data-diff-col="left"] .wbo-diffview-meta-editor select')]
                .map((el) => ({ field: el.getAttribute('data-diff-field'), font: getComputedStyle(el).fontSize, h: Math.round(el.getBoundingClientRect().height) }));
            const wrap = pick.parentElement;
            const wrapCs = getComputedStyle(wrap);
            return {
                pickOpacity: pickCs.opacity,
                pickFill: pickCs.webkitTextFillColor,
                optFont: getComputedStyle(pick.options[0]).fontSize,
                labelFont: labelCs.fontSize,
                labelText: label.textContent.trim(),
                labelFits: label.getBoundingClientRect().width <= pick.getBoundingClientRect().width + 1,
                wrapH: Math.round(wrap.getBoundingClientRect().height),
                wrapBorder: wrapCs.borderTopWidth + ' ' + wrapCs.borderTopStyle,
                pickCovers: pick.getBoundingClientRect().width >= wrap.getBoundingClientRect().width - 2,
                fields,
                labelSpan: getComputedStyle(document.querySelector('[data-diff-col="left"] .wbo-diffview-meta-editor .wbo-diffview-field > span')).fontSize,
            };
        });
        // WHY: iOS still paints a closed select's own text even with a transparent fill, so the
        // control itself is fully transparent and the wrapper/label are the only visible layer.
        assert.equal(metrics.pickOpacity, '0', viewport.name);
        assert.equal(metrics.pickFill, 'rgba(0, 0, 0, 0)', viewport.name);
        assert.equal(metrics.wrapH, 22, viewport.name);
        assert.ok(metrics.wrapBorder.startsWith('1px solid'), viewport.name + ' ' + metrics.wrapBorder);
        assert.equal(metrics.pickCovers, true, viewport.name);
        assert.equal(metrics.optFont, '12px', viewport.name);
        assert.equal(metrics.labelFont, '11.5px', viewport.name);
        assert.ok(metrics.labelText.length > 0);
        assert.equal(metrics.labelFits, true, viewport.name);
        const expected = viewport.width <= 767 ? '12px' : '13px';
        for (const field of metrics.fields) {
            assert.equal(field.font, expected, viewport.name + ' ' + field.field);
            assert.equal(field.h, 28, viewport.name + ' ' + field.field);
        }
        assert.equal(metrics.labelSpan, '12px', viewport.name);
    }
}));
