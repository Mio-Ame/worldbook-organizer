import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { STYLE_SHEETS } from '../src/style-manifest.js';

const paths = ['src/entry-groups/style.css', 'src/entry-groups/native-view.css', 'styles/96-entry-groups-liquid.css'];
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const [groupCss, nativeCss, liquidCss] = paths.map(read);
const stripped = text => text.replace(/\/\*[\s\S]*?\*\//g, '');
const ruleCount = (css, token) => (stripped(css).match(token) || []).length;

test('R23 W2-C: group domain only, per-sheet ratchets and iOS guards stay intact', () => {
    for (const [css, max, has] of [[groupCss,160,2],[nativeCss,99,0],[liquidCss,162,0]]) {
        assert.ok(ruleCount(css, /!important\b/g) <= max);
        assert.ok(ruleCount(css, /:has\(/g) <= has);
    }
    const common = liquidCss.match(/\.weg-modal\.weg-ui-liquid \.weg-db-derived-header,\s*\.weg-modal\.weg-ui-liquid \.weg-group-header\s*\{([^}]+)\}/)?.[1] || '';
    assert.match(common, /background:\s*linear-gradient\(var\(--wbo-liquid-sticky-wash\), var\(--wbo-liquid-sticky-wash\)\) var\(--wbo-liquid-neutral\) !important;/);
    assert.match(common, /border-bottom:\s*1px solid/);
    assert.match(liquidCss, /\.weg-db-derived-header\[aria-expanded="false"\],\s*\.weg-modal\.weg-ui-liquid \.weg-group-card\.is-collapsed \.weg-group-header\s*\{[^}]*border-radius:\s*16px !important;/);
    assert.match(nativeCss, /@supports \(-webkit-touch-callout: none\)\s*\{[\s\S]*?content-visibility:\s*visible;/);
    assert.match(liquidCss, /@supports \(-webkit-touch-callout: none\)\s*\{[\s\S]*?backdrop-filter:\s*none !important;/);
    assert.match(groupCss, /\.weg-db-derived-header,\s*\.weg-group-header\s*\{[^}]*-webkit-touch-callout:\s*none;/);
    assert.match(groupCss, /\.weg-db-derived-count,\s*\.weg-db-derived-lock\s*\{[^}]*border-radius:\s*999px;/);
});

test('R23 W2-C real Chromium: classic/liquid × light/dark headers, text selection and native switch contrast', {skip: process.env.WBO_W2C_BROWSER !== '1'}, async () => {
    const require = createRequire(import.meta.url);
    const { chromium } = process.env.WBO_PLAYWRIGHT ? await import(process.env.WBO_PLAYWRIGHT) : require('playwright');
    const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined});
    const css = [...STYLE_SHEETS, ...paths.slice(0,2), 'styles/95-ui-liquid.css', paths[2]].map(read).join('\n');
    try {
        for (const width of [390,1280]) {
            const page = await browser.newPage({ viewport: {width, height:844}, hasTouch: width===390, isMobile: width===390 });
            await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+css+'</style><main id="stage"></main>');
            for (const liquid of [false,true]) for (const light of [false,true]) {
                const result = await page.evaluate(async ({liquid,light}) => {
                    const mode = light ? 'light' : 'dark';
                    const stage = document.querySelector('#stage');
                    const fg = light ? '#1f2329' : '#e2e8f0', bg = light ? '#ffffff' : '#1a1c22';
                    const theme = 'weg-theme-'+mode+' wbo-theme-'+mode;
                    stage.innerHTML = `<div class="weg-modal ${theme} ${liquid?'weg-ui-liquid wbo-ui-liquid':''} wbo-touch-window" data-weg-palette="paper" data-wbo-palette="paper" data-wbo-liquid-palette="paper" style="--wbo-bg:${bg};--wbo-surface:${bg};--wbo-fg:${fg};--wbo-accent:#548e82;">
                      <section class="weg-group-card is-collapsed"><div class="weg-group-header">Group <button class="weg-switch" aria-checked="false"><span class="weg-switch-thumb"></span></button></div></section>
                      <section class="weg-db-derived-card"><button class="weg-db-derived-header" aria-expanded="false"><span class="weg-db-derived-name">DB group</span><span class="weg-db-derived-count">37</span><span class="weg-db-derived-lock">Read only</span></button><article class="weg-db-derived-row"><span class="weg-db-derived-title">Selectable entry</span><span class="weg-db-derived-keys">key</span><textarea class="weg-test-readonly-body" readonly>Select readonly body</textarea></article></section>
                    </div><div id="WorldInfo" style="background:${bg};color:${fg};--SmartThemeQuoteColor:${light?'#4a5568':'#8ab4f8'};">
                      <div id="weg-native-entry-controls"><button id="weg-native-group-enabled" class="weg-native-entry-switch" aria-checked="false"><span class="weg-native-entry-track"><span></span></span></button></div>
                      <div id="world_popup_entries_list" class="weg-native-sorted-groups weg-native-themed ${theme} ${liquid?'weg-ui-liquid':''}">
                       <div class="weg-native-group-heading"><button class="weg-native-group-disclosure">Group</button><button class="weg-native-group-drag">Drag</button><span class="weg-native-db-readonly-badge">Read only</span></div>
                       <div class="weg-native-sticky-group">Sticky</div><div class="world_entry" uid="1"><textarea>Editable body</textarea></div>
                      </div></div>`;
                    const get = selector => stage.querySelector(selector);
                    const style = selector => getComputedStyle(get(selector));
                    const canvas = document.createElement('canvas'); canvas.width=canvas.height=1;
                    const ctx=canvas.getContext('2d',{willReadFrequently:true});
                    const rgba = color => { ctx.clearRect(0,0,1,1);ctx.fillStyle='transparent';ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data]; };
                    const alpha = color => rgba(color)[3];
                    const composite=(a,b)=>a.slice(0,3).map((v,i)=>v*a[3]/255+b[i]*(1-a[3]/255));
                    const lum=a=>a.slice(0,3).map(v=>{const x=v/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
                    const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
                    const switchEl=get('#weg-native-group-enabled'), track=get('.weg-native-entry-track'), knob=track.querySelector('span');
                    const ratios=[], modalRatios=[], trackColors=[], modalTrackColors=[];
                    const modalSwitch=get('.weg-switch'), modalThumb=get('.weg-switch-thumb');
                    for(const on of [false,true]) {
                        switchEl.setAttribute('aria-checked',String(on));
                        modalSwitch.setAttribute('aria-checked',String(on));
                        modalSwitch.classList.toggle('is-on',on);
                        // Flush the changed styles, then finish CSS transitions before sampling.
                        for (const el of [track,knob,modalSwitch,modalThumb]) void getComputedStyle(el).backgroundColor;
                        for (const el of [track,knob,modalSwitch,modalThumb]) for (const animation of el.getAnimations()) animation.finish();
                        const trackColor=getComputedStyle(track).backgroundColor;
                        trackColors.push(trackColor);
                        modalTrackColors.push(getComputedStyle(modalSwitch).backgroundColor);
                        const t=composite(rgba(trackColor),rgba(bg));
                        const k=composite(rgba(getComputedStyle(knob).backgroundColor),t);
                        ratios.push(contrast(t,k));
                        const mt=composite(rgba(getComputedStyle(modalSwitch).backgroundColor),rgba(getComputedStyle(get('.weg-group-header')).backgroundColor));
                        const mk=composite(rgba(getComputedStyle(modalThumb).backgroundColor),mt);
                        modalRatios.push(contrast(mt,mk));
                    }
                    const heads=['.weg-group-header','.weg-db-derived-header'].map(sel=>{const s=style(sel);return {position:s.position,alpha:alpha(s.backgroundColor),opacity:s.opacity,radius:s.borderTopLeftRadius,bottom:s.borderBottomWidth,bottomAlpha:alpha(s.borderBottomColor),select:s.userSelect,blur:s.backdropFilter};});
                    const native=['.weg-native-group-heading','.weg-native-sticky-group','.weg-native-group-disclosure','.weg-native-group-drag','.weg-native-db-readonly-badge'].map(sel=>style(sel).userSelect);
                    const cards=['.weg-group-card','.weg-db-derived-card'].map(sel=>({overflow:style(sel).overflow,border:style(sel).borderTopColor}));
                    const badges=['.weg-db-derived-count','.weg-db-derived-lock'].map(sel=>({radius:style(sel).borderTopLeftRadius,border:style(sel).borderTopColor}));
                    get('.weg-db-derived-header').setAttribute('aria-expanded','true');
                    get('.weg-group-card').classList.remove('is-collapsed');
                    const expanded=['.weg-group-header','.weg-db-derived-header'].map(sel=>({radius:style(sel).borderBottomLeftRadius,alpha:alpha(style(sel).backgroundColor)}));
                    return {heads,native,cards,badges,ratios,modalRatios,trackColors,modalTrackColors,expanded,body:style('.weg-test-readonly-body').userSelect,textarea:style('.world_entry textarea').userSelect,nativeSticky:alpha(style('.weg-native-sticky-group').backgroundColor)};
                },{liquid,light});
                for (const head of result.heads) {
                    assert.equal(head.position,'sticky');
                    assert.equal(head.opacity,'1');
                    assert.equal(head.alpha,255,JSON.stringify({width,liquid,light,head}));
                    assert.equal(head.select,'none');
                    assert.equal(head.blur,'none');
                    if(liquid) { assert.equal(head.radius,'16px');assert.equal(head.bottom,'1px');assert.ok(head.bottomAlpha>0); }
                }
                assert.deepEqual(result.native,['none','none','none','none','none']);
                assert.notEqual(result.body,'none');
                assert.notEqual(result.textarea,'none');
                assert.equal(result.nativeSticky,255);
                assert.ok(result.cards.every(card=>card.overflow==='visible'));
                assert.equal(result.cards[0].border,result.cards[1].border);
                assert.ok(result.badges.every(badge=>badge.radius==='999px'));
                assert.equal(result.badges[0].border,result.badges[1].border);
                assert.notEqual(result.trackColors[0],result.trackColors[1]);
                assert.notEqual(result.modalTrackColors[0],result.modalTrackColors[1]);
                assert.ok(result.expanded.every(head=>head.alpha===255&&head.radius==='0px'));
                assert.ok([...result.ratios,...result.modalRatios].every(cr=>cr>=3),JSON.stringify({width,liquid,light,result}));
                console.log(JSON.stringify({width,liquid,light,result}));
            }
            await page.close();
        }
    } finally { await browser.close(); }
});
