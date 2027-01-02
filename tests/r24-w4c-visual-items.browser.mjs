import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const { chromium }=createRequire(import.meta.url)('playwright');
test('R24-25 actual CSS: filter capsules, normal title weight, preview single edge and 38px divider hit region',async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium'});
 try{
  for(const width of [390,1280]){
   const page=await browser.newPage({viewport:{width,height:844}});
   const dedup=await readFile(new URL('../src/dedup-layout.js',import.meta.url),'utf8');
   const chip=dedup.match(/<label class="wbo-stitch-check-label wbo-dedup-skip-chip"[^>]*>/)[0];
   await page.setContent('<div class="wbo-modal wbo-stitch-modal"><div class="wbo-stitch-entry-row is-on"><span class="wbo-stitch-entry-name">entry</span></div><button class="wbo-stitch-status-pill is-only-enabled"><span class="wbo-stitch-only-box"></span>Enabled</button>'+chip+'<input type="checkbox" class="wbo-stitch-checkbox">Skip</label><div class="wbo-stitch-mobile-divider" style="width:250px"><span class="wbo-stitch-split-bar"></span></div><div class="wbo-diffview-mobile-divider" style="width:250px;height:14px"><span class="wbo-diffview-split-bar"></span></div><div class="wbo-es-overlay"><div class="wbo-es-entry-body-scroll">text</div></div><div class="wbo-tok-entry-preview">text</div></div>');
   for(const file of ['10-base-window.css','70-accordion-editor.css','82-entry-search-modal.css','83-token-inspector.css','90-stitch-dedup.css','90b-dedup-workbench.css','95-ui-liquid.css']){
    await page.addStyleTag({content:await readFile(new URL('../styles/'+file,import.meta.url),'utf8')});
   }
   const state=await page.evaluate(()=>{
    const css=s=>getComputedStyle(document.querySelector(s));
    const hit=s=>{const el=document.querySelector(s),r=el.getBoundingClientRect(),p=getComputedStyle(el,'::after');return [r.height,parseFloat(p.top),parseFloat(p.bottom)];};
    return {weight:css('.wbo-stitch-entry-name').fontWeight,filterHeight:css('.wbo-stitch-status-pill').height,skipHeight:css('.wbo-dedup-skip-chip').height,radius:css('.wbo-stitch-status-pill').borderRadius,skipRadius:css('.wbo-dedup-skip-chip').borderRadius,search:[css('.wbo-es-entry-body-scroll').borderLeftWidth,css('.wbo-es-entry-body-scroll').borderRightWidth],token:[css('.wbo-tok-entry-preview').borderLeftWidth,css('.wbo-tok-entry-preview').borderRightWidth],divider:hit('.wbo-stitch-mobile-divider'),compare:hit('.wbo-diffview-mobile-divider')};
   });
   assert.equal(state.weight,'400');
   assert.equal(state.filterHeight,state.skipHeight);
   assert.equal(state.radius,'999px');assert.equal(state.skipRadius,'999px');
   assert.deepEqual(state.search,['2px','0px']);assert.deepEqual(state.token,['2px','0px']);
   if(width===390){
    for(const [size,top,bottom] of [state.divider,state.compare]){assert.ok(size>=14&&size<=16);assert.ok(size-top-bottom>=36&&size-top-bottom<=40);}
   }
   await page.close();
  }
 }finally{await browser.close();}
});
