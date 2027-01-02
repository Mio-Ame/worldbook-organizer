// Isolated Chromium export interaction regression; native WebView validation is separate.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inflateRawSync, crc32 as independentCrc } from 'node:zlib';
const { chromium } = await import(process.env.WBO_PLAYWRIGHT || 'playwright-core');
const root = resolve(import.meta.dirname, '..');
let failBook35 = true;
const server = createServer(async (req, res) => {
    try {
        const path = new URL(req.url, 'http://fixture').pathname;
        if (path === '/') { res.end('<!doctype html><body></body>'); return; }
        if (path === '/api/worldinfo/list') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(Array.from({length:215}, (_, i) => ({file_id:`Book${i}`})))); return; }
        if (path === '/api/worldinfo/get') {
            let text = ''; for await (const chunk of req) text += chunk;
            const { name } = JSON.parse(text);
            if (failBook35 && name === 'Book35') { res.writeHead(500).end(); return; }
            res.setHeader('Content-Type','application/json');
            res.end(JSON.stringify({entries:{0:{uid:0,comment:name,content:'body '.repeat(100)}}})); return;
        }
        res.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/css');
        res.end(await readFile(resolve(root, '.' + path)));
    } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
let browser;
try {
    browser = await chromium.launch({ executablePath: process.env.WBO_CHROMIUM || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    for (const width of [390, 1280]) {
        failBook35 = true;
        await page.setViewportSize({width,height:844});
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page.evaluate(async width => {
            const { STYLE_SHEETS } = await import('/src/style-manifest.js');
            for (const href of STYLE_SHEETS) {
                await new Promise(resolve => { const link = Object.assign(document.createElement('link'), {rel:'stylesheet',href:'/'+href}); link.onload=resolve; document.head.append(link); });
            }
            window.exportAudit = { reads:0, urls:[], revoked:[], shares:[], copied:[], releasedBeforeRead:false };
            const audit = window.exportAudit;
            const realFetch = window.fetch.bind(window);
            window.fetch = (url, options) => {
                if (String(url).includes('/api/worldinfo/get')) {
                    audit.reads++;
                    if (audit.reads === 31) audit.releasedBeforeRead = audit.urls.length === 1 && audit.revoked.includes(audit.urls[0]);
                }
                return realFetch(url, options);
            };
            const createUrl = URL.createObjectURL.bind(URL), revokeUrl = URL.revokeObjectURL.bind(URL);
            URL.createObjectURL = blob => { const url=createUrl(blob); audit.urls.push(url); return url; };
            URL.revokeObjectURL = url => { audit.revoked.push(url); revokeUrl(url); };
            Object.defineProperty(navigator, 'canShare', {configurable:true,value:({files})=>files.length===1});
            Object.defineProperty(navigator, 'share', {configurable:true,value:async args => { audit.shares.push({title:args.title,names:args.files.map(f=>f.name)}); throw new DOMException('fixture share blocked','NotAllowedError'); }});
            Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{writeText:async text => {audit.copied.push(text);}}});
            const { bindPanelCallbacks } = await import('/src/panel-window.js');
            const { normalizeSettings } = await import('/src/core.js');
            bindPanelCallbacks({getState:()=>({settings:normalizeSettings({themePalette:'classic',themeMode:'light',uiStyle:'liquid'})})});
            window.exportDialog = await (await import('/src/batch-worldbook-io.js')).exportBatchWorldbooks(Array.from({length:215}, (_,i)=>`Book${i}`), {lowMemory:width===390});
        }, width);
        assert.equal(await page.evaluate(()=>exportAudit.reads),0);
        const safe = page.locator('[data-export-mode="safe"]');
        assert.equal(await safe.isChecked(), width===390);
        assert.equal(await page.locator('[data-export-compact]').isChecked(), false);
        assert.equal(await page.locator('[data-export-batch-size]').inputValue(),width===390?'30':'50');
        const lowMemory = width === 390;
        const risk = page.locator('[data-export-risk]');
        assert.equal(await page.locator('[data-export-mode="single"]').isChecked(), !lowMemory);
        for (const mode of ['single', 'volume', 'safe']) {
            await page.locator('[data-export-mode="' + mode + '"]').check();
            const visible = !lowMemory || mode !== 'safe'; // 215 exceeds both the 30 and 200 limits.
            assert.equal(await risk.isVisible(), visible);
            if (visible) {
                assert.equal(await risk.evaluate(el => el.classList.contains('is-info')), !lowMemory);
                assert.match(await risk.textContent(), lowMemory ? /215 本.*内存不足/ : /数量较多/);
            }
        }
        await page.locator('[data-export-batch-size]').selectOption('30');
        await page.locator('[data-batch-export-start]').click();
        await page.waitForFunction(()=>document.querySelector('.wbo-batch-io-modal .wbo-modal-close').disabled===false);
        assert.equal(await page.evaluate(()=>exportAudit.reads),30);
        if(width===390){
            await page.locator('[data-save-volume]').first().click();
            await page.waitForFunction(()=>!document.querySelector('[data-save-volume]').disabled);
            assert.match(await page.locator('[data-export-save-status]').textContent(), /NotAllowedError|fixture share blocked|分享失败/);
            assert.equal(await page.evaluate(()=>exportAudit.urls.length),0,'share failure never silently downloads');
            assert.deepEqual(await page.evaluate(()=>exportAudit.shares),[{title:'worldbooks-batch1of8.zip',names:['worldbooks-batch1of8.zip']}]);
            await page.locator('[data-copy-volume]').first().click();
            assert.deepEqual(await page.evaluate(()=>exportAudit.copied),['worldbooks-batch1of8.zip']);
            await page.evaluate(() => Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false}));
        } else {
            assert.equal(await page.locator('[data-copy-volume], [data-save-volume]').count(),0);
        }
        const overflow = await page.evaluate(()=>[...document.querySelectorAll('.wbo-batch-io-modal button')].filter(b=>b.getClientRects().length).some(b=>{
            const r=b.getBoundingClientRect(), m=b.closest('.wbo-modal').getBoundingClientRect(); return r.left<m.left-1||r.right>m.right+1;
        }));
        assert.equal(overflow,false,'export actions fit inside the modal');
        await page.locator(lowMemory ? '[data-save-volume]' : '[data-volume-idx]').first().click();
        assert.equal(await page.evaluate(()=>exportAudit.urls.length),1);
        await page.locator('[data-batch-export-start]').click();
        await page.waitForFunction(()=>document.querySelector('.wbo-batch-io-modal .wbo-modal-close').disabled===false);
        assert.equal(await page.evaluate(()=>exportAudit.reads),60);
        assert.equal(await page.evaluate(()=>exportAudit.releasedBeforeRead),true);
        assert.equal(await page.locator('[data-batch-export-details]').evaluate(el=>el.open),true,'partial failures expand details');
        for(let batch=3;batch<=8;batch++){
            await page.locator('[data-batch-export-start]').click();
            await page.waitForFunction(()=>document.querySelector('.wbo-batch-io-modal .wbo-modal-close').disabled===false);
        }
        assert.equal(await page.evaluate(()=>exportAudit.reads),215);
        assert.equal(await page.locator('[data-batch-export-start]').isVisible(),false);
        await page.locator('.wbo-batch-io-modal .wbo-modal-close').click();
        assert.equal(await page.locator('.wbo-batch-io-modal').count(),0);
        console.log(`PASS: ${width}px; 215 books in 8 user-started batches; no prefetch; URL release before next read; copy/share failure and layout`);
        if (lowMemory) {
            const openSingle = async n => {
                await page.evaluate(async count => {
                    const io = await import('/src/batch-worldbook-io.js');
                    window.exportDialog = await io.exportBatchWorldbooks(
                        Array.from({length:count}, (_, i) => 'Book' + i), { lowMemory:true });
                }, n);
                await page.locator('[data-export-mode="single"]').check();
            };
            const start = page.locator('[data-batch-export-start]');
            const close = page.locator('.wbo-batch-io-modal .wbo-modal-close');
            const prompt = page.locator('.wbo-confirm-modal');
            const ready = () => page.waitForFunction(() => !document.querySelector('.wbo-batch-io-modal .wbo-modal-close').disabled);
            const reads = () => page.evaluate(() => exportAudit.reads);
            const before = await reads();
            await openSingle(80);
            for (const dismiss of ['Escape', 'close', 'backdrop']) {
                await start.click();
                await prompt.waitFor();
                assert.equal(await prompt.count(), 1);
                assert.match(await prompt.textContent(), /分批导出（推荐）.*单包导出/s);
                assert.equal(await prompt.locator('[data-export-single].wbo-btn-primary').count(), 0);
                if (dismiss === 'Escape') await page.keyboard.press('Escape');
                if (dismiss === 'close') await prompt.locator('.wbo-modal-close').click();
                if (dismiss === 'backdrop') await page.locator('.wbo-prompt-overlay').click({position:{x:2,y:2}});
                await ready();
                assert.equal(await reads(), before);
                assert.ok(await page.locator('[data-batch-export-config]').isVisible());
            }
            // A real load failure aborts the whole archive: display missing list/count and
            // leave the user's next mode selection explicit, never quietly generate a partial ZIP.
            await start.click();
            await prompt.locator('[data-export-single]').click();
            await ready();
            assert.equal(await reads(), before + 36);
            assert.equal(await page.locator('[data-save-volume]').count(), 0);
            assert.match(await page.locator('[data-batch-export-progress]').textContent(), /单包导出失败.*80 本未交付/);
            assert.ok(await page.locator('[data-batch-export-config]').isVisible());
            assert.match(await page.locator('[data-export-save-status]').textContent(), /重试.*分批/);
            assert.equal(await page.locator('[data-batch-export-details]').evaluate(el => el.open), true);
            // The user can explicitly switch to batches after a failure. No implicit read occurs.
            await page.locator('[data-export-mode="safe"]').check();
            assert.equal(await reads(), before + 36);
            await start.click(); await ready();
            assert.equal(await reads(), before + 66);
            assert.match(await start.textContent(), /第 2 \/ 3 批/);
            await close.click();
            // Fresh explicit single after the server recovers.
            failBook35 = false;
            await openSingle(80); await start.click(); await prompt.locator('[data-export-single]').click(); await ready();
            assert.equal(await reads(), before + 146);
            assert.equal(await page.locator('[data-save-volume]').count(), 1);
            assert.match(await page.locator('[data-batch-export-progress]').textContent(), /已导出 80 本/);
            await close.click();

            await openSingle(215);
            await start.click(); await prompt.waitFor();
            assert.match(await prompt.textContent(), /仍可尝试单包/);
            assert.equal(await prompt.locator('[data-export-single]').count(), 1);
            await prompt.locator('[data-wbo-confirm-cancel]').click();
            await ready(); assert.equal(await reads(), before + 146);
            await start.click(); await prompt.locator('[data-export-single]').click(); await ready();
            assert.equal(await reads(), before + 361);
            assert.equal(await page.locator('[data-save-volume]').count(), 1);
            assert.match(await page.locator('[data-batch-export-progress]').textContent(), /已导出 215 本/);
            await close.click();

            await openSingle(80);
            await start.click(); await prompt.locator('[data-wbo-confirm-ok]').click(); await ready();
            assert.equal(await reads(), before + 391);
            assert.match(await start.textContent(), /第 2 \/ 3 批/);
            await page.evaluate(() => {
                const original = window.fetch;
                window.fetch = (url, options) => {
                    if (!String(url).includes('/api/worldinfo/get')) return original(url, options);
                    window.fetch = original;
                    window.interrupted = options.signal;
                    return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
                };
            });
            await start.click();
            await page.waitForFunction(() => Boolean(window.interrupted));
            await page.locator('[data-export-cancel]').click();
            await ready();
            assert.equal(await page.evaluate(() => window.interrupted.aborted), true);
            assert.match(await page.locator('[data-export-save-status]').textContent(), /已取消.*30 本/);
            assert.equal(await page.locator('[data-save-volume]').count(), 0);
            assert.equal(await reads(), before + 391);
            await close.click();
            console.log('PASS: one choice; ESC/close/backdrop/cancel zero reads; 80 explicit failure and retry; 215 confirmed single; explicit split; mid-read abort');
        }
    }
    // Real secure-context dedicated OPFS Worker and real 4MiB chunked Blob fallback.
    // The ZIP reader validates all entries/CRC; a separate Node zlib decoder validates
    // each central directory record and payload independently of WBO's implementation.
    for (const preferOPFS of [true, false]) {
        const result = await page.evaluate(async preferOPFS => {
            const { exportWorldbooksSequentially } = await import('/src/batch-worldbook-io.js');
            const { createAdaptiveZipSink } = await import('/src/zip-stream-sink.js');
            const { readZipDirectory, readZipEntryBytes } = await import('/src/zip-reader.js');
            const names = Array.from({length:4467}, (_, i) => `Real-${i}-书`);
            const output = await exportWorldbooksSequentially(names, {
                lowMemory:true, allowExceedLimit:true, yieldBetween:false,
                createSink: opts => createAdaptiveZipSink({...opts, preferOPFS}),
                loadWorldbook: async name => ({entries:{0:{uid:0,comment:name,content:(name + ' · ').repeat(30)}}}),
            });
            if (!output.blob) throw new Error(output.error);
            const directory = await readZipDirectory(output.blob,{maxEntries:5000});
            for (const [i, entry] of directory.entries.entries()) {
                const payload = JSON.parse(new TextDecoder().decode(await readZipEntryBytes(output.blob,entry,{maxBytes:1024*1024})));
                if (entry.basename !== `${names[i]}.json` || payload.entries[0].comment !== names[i]) throw new Error('WBO ZIP round-trip mismatch');
            }
            const bytes = new Uint8Array(await output.blob.arrayBuffer());
            let raw=''; for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
            const zipped = btoa(raw), fileName = output.blob.name || output.filename;
            const kind = output.sinkKind;
            // Exercise explicit discard before handoff, not a leaked file.
            await output.volumes[0].release();
            return {kind, count:directory.totalEntries, fileName, zipped};
        },preferOPFS);
        assert.equal(result.kind, preferOPFS?'opfs-worker':'blob');
        assert.equal(result.count,4467); assert.equal(result.fileName,'worldbooks.zip');
        const bytes = Buffer.from(result.zipped,'base64'), eocd=bytes.length-22;
        assert.equal(bytes.readUInt32LE(eocd),0x06054b50); assert.equal(bytes.readUInt16LE(eocd+10),4467);
        let offset=bytes.readUInt32LE(eocd+16);
        for(let i=0;i<4467;i++) {
            assert.equal(bytes.readUInt32LE(offset),0x02014b50);
            const method=bytes.readUInt16LE(offset+10), crc=bytes.readUInt32LE(offset+16), size=bytes.readUInt32LE(offset+20), rawSize=bytes.readUInt32LE(offset+24);
            const nameLen=bytes.readUInt16LE(offset+28), extra=bytes.readUInt16LE(offset+30), comment=bytes.readUInt16LE(offset+32), local=bytes.readUInt32LE(offset+42);
            assert.equal(bytes.toString('utf8',offset+46,offset+46+nameLen),`Real-${i}-书.json`);
            assert.equal(bytes.readUInt32LE(local),0x04034b50);
            const start=local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28);
            const compressed=bytes.subarray(start,start+size), raw=method===8?inflateRawSync(compressed):compressed;
            assert.equal(raw.length,rawSize); assert.equal(independentCrc(raw),crc);
            assert.equal(JSON.parse(raw.toString('utf8')).entries[0].comment,`Real-${i}-书`);
            offset+=46+nameLen+extra+comment;
        }
        assert.equal(offset,eocd);
        console.log(`PASS: ${result.kind}, 4467 distinct entries CRC/name/payload verified by WBO reader and Node zlib`);
    }
    const lease = await page.evaluate(async () => {
        const {createAdaptiveZipSink, cleanupExpiredExportSessions}=await import('/src/zip-stream-sink.js');
        const root=await (await navigator.storage.getDirectory()).getDirectoryHandle('wbo-export-tmp',{create:true});
        const sink=await createAdaptiveZipSink({filename:'worldbooks.zip'});
        await sink.write(new Uint8Array([1,2,3]));
        const result=await sink.finish(); result.markHandedOff();
        await cleanupExpiredExportSessions(root,{now:Date.now()+8*24*60*60*1000});
        const whileActive=(await result.blob.arrayBuffer()).byteLength;
        await result.release();
        let retained=0; for await(const [,dir] of root.entries()) {try {await dir.getFileHandle('retained'); retained++;}catch{}}
        await cleanupExpiredExportSessions(root,{now:Date.now()+8*24*60*60*1000});
        let after=0; for await (const [,dir] of root.entries()) {try{await dir.getFileHandle('retained');after++;}catch{}}
        return {whileActive,retained,after,fileName:result.blob.name};
    });
    assert.deepEqual(lease,{whileActive:3,retained:1,after:0,fileName:'worldbooks.zip'});
    console.log('PASS: real OPFS lock protects active session and handed-off file survives release until lease cleanup');
    const writeFailure = await page.evaluate(async () => {
        const {exportWorldbooksSequentially}=await import('/src/batch-worldbook-io.js');
        const {createAdaptiveZipSink}=await import('/src/zip-stream-sink.js');
        const NativeWorker=window.Worker;
        let writes=0, reads=0, creations=0;
        try {
            window.Worker=class extends NativeWorker {
                postMessage(data, transfer) {
                    if(data.action==='write' && ++writes===3) throw new DOMException('injected mid-write quota failure','QuotaExceededError');
                    return super.postMessage(data,transfer);
                }
            };
            const r=await exportWorldbooksSequentially(['A','B','C'],{lowMemory:true,allowExceedLimit:true,yieldBetween:false,
                createSink: opts=>{creations++;return createAdaptiveZipSink(opts);},
                loadWorldbook:async n=>{reads++;return {entries:{0:{content:n}}};}});
            const root=await (await navigator.storage.getDirectory()).getDirectoryHandle('wbo-export-tmp',{create:true});
            let residual=0;for await(const _ of root.entries())residual++;
            return {creations,reads,writes,incomplete:r.incomplete,blob:!!r.blob,missing:r.missingCount,error:r.error,residual};
        } finally {window.Worker=NativeWorker;}
    });
    assert.deepEqual({...writeFailure,error:undefined},{creations:1,reads:2,writes:3,incomplete:true,blob:false,missing:3,error:undefined,residual:0});
    assert.match(writeFailure.error,/mid-write quota failure/);
    console.log('PASS: real worker mid-write error atomically aborts with no partial ZIP or fallback');
    const tier2 = await page.evaluate(async () => {
        const {createAdaptiveZipSink,createZip32Writer}=await import('/src/zip-stream-sink.js');
        const {readZipDirectory,readZipEntryBytes}=await import('/src/zip-reader.js');
        const {crc32}=await import('/src/batch-worldbook-io.js');
        const sink=await createAdaptiveZipSink({preferWorker:false});
        const writer=createZip32Writer(sink);const data=new TextEncoder().encode('{"entries":{}}');
        await writer.append({filename:'tier2.json',data,crc:crc32(data)});const result=await writer.finish();
        const dir=await readZipDirectory(result.blob);const text=new TextDecoder().decode(await readZipEntryBytes(result.blob,dir.entries[0]));
        await result.release();return {kind:result.kind,text};
    });
    assert.deepEqual(tier2,{kind:'opfs-writable',text:'{"entries":{}}'});
    console.log('PASS: main-thread OPFS createWritable preflight/finish/real extraction');
} finally { await browser?.close(); await new Promise(r=>server.close(r)); }
