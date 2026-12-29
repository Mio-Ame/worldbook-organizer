import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const load = name => import(pathToFileURL(resolve(process.env.WBO_E2E_SUITE, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { resetAndBoot } = await load('assert-helpers.mjs');

test('R11 expanded Select2 rail stays in the visual viewport', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.mobile });
        const result = await cdp.evalFn(async () => {
            const prefix = '/scripts/extensions/third-party/worldbook-organizer/src/native-filter/';
            const { createDropdownFilterBar } = await import(prefix + 'dropdown-bar.js');
            const style = document.createElement('style');
            style.textContent = `#rail-test { position:fixed; width:340px; left:0; bottom:auto; z-index:9999 }
                #rail-test .select2-results__options { max-height:240px; overflow:auto; margin:0; padding:0 }
                #rail-test li { height:40px }`;
            document.head.append(style);
            const root = document.createElement('div');
            root.id = 'rail-test';
            root.className = 'select2-dropdown select2-dropdown--below';
            root.dataset.wboInstanceRole = 'global';
            root.innerHTML = '<div class="select2-results"><ul class="select2-results__options">' +
                '<li>Row</li>'.repeat(50) + '</ul></div>';
            const list = root.querySelector('ul');
            document.body.append(root);
            const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
            const groups = Array.from({ length: 48 }, (_, i) => ({ id: 'g' + i, label: 'Group ' + i }));
            const { watchGlobalRail } = await import(prefix + 'global-rail-fit.js');
            let calls = 0;
            const fit = watchGlobalRail(root, list, null, { _positionDropdown() { calls++; } });
            const built = createDropdownFilterBar(groups, 'g1', 'wbo-global-dd-bar', { namesOnly: true, onToggle: fit.changed });
            root.prepend(built.barEl);
            await frame();
            await frame();
            const button = built.barEl.querySelector('.wbo-pill-expand-btn');
            for (let i = 0; i < 12 && button.hidden; i++) await frame();
            root.style.top = (visualViewport.height - root.offsetHeight - 2) + 'px';
            const read = () => {
                const { top, bottom } = root.getBoundingClientRect();
                return { top, bottom, bar: built.barEl.offsetHeight, list: list.offsetHeight,
                    above: root.classList.contains('select2-dropdown--above'),
                    view: [visualViewport.offsetTop, visualViewport.height], hidden: button.hidden };
            };
            const before = read();
            const rect = button.getBoundingClientRect();
            const touch = { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true,
                clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
            button.dispatchEvent(new PointerEvent('pointerdown', touch));
            button.dispatchEvent(new PointerEvent('pointerup', touch));
            await new Promise(resolve => setTimeout(resolve, 110));
            const compensated = built.barEl.classList.contains('is-expanded');
            button.dispatchEvent(new PointerEvent('click', { ...touch, detail: 1 }));
            await frame();
            await frame();
            const after = read();
            list.scrollTop = list.scrollHeight;
            const reachable = list.lastElementChild.getBoundingClientRect().bottom <= visualViewport.height + 1;
            button.click();
            await frame();
            const collapsed = read();
            button.click();
            await frame();
            const repeated = read();
            built.dispose();
            fit.dispose();
            root.className = 'select2-dropdown select2-dropdown--above';
            root.style.top = 'auto';
            root.style.bottom = (visualViewport.height - 350) + 'px';
            list.removeAttribute('style');
            const anchor = document.createElement('button');
            document.body.append(anchor);
            anchor.getBoundingClientRect = () => ({ top: 350, height: anchor.offsetHeight });
            const aboveFit = watchGlobalRail(root, list, anchor, { _positionDropdown() {} });
            aboveFit.changed();
            await frame();
            const above = read();
            aboveFit.dispose();
            anchor.remove();
            root.remove();
            return { compensated, before, after, collapsed, repeated, calls, reachable, above };
        });
        console.log(result);
        assert.ok(result.compensated);
        assert.ok(result.above.top >= -1 && result.above.bottom <= 351 && result.above.above);
        assert.equal(result.calls, 3);
        assert.ok(result.reachable);
        assert.ok(result.collapsed.list <= result.after.list);
        assert.ok(Math.abs(result.repeated.list - result.after.list) <= 2);
        assert.ok(result.after.bar > result.before.bar);
        assert.ok(result.after.bottom <= result.after.view[1] + 1);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
