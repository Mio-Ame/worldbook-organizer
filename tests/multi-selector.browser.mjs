import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
    const page = await browser.newPage();
    const sheet = await readFile(new URL('../styles/30-dropdown-select2.css', import.meta.url), 'utf8');
    for (const wrapped of [false, true]) {
        await page.setContent(`<style>
            #wiTopBlock, #WIMultiSelector { display:flex; flex-wrap:wrap }
            #WIMultiSelector { flex:1 }
            .range-block-range { flex:5 }
            select { display:none }
            .select2-container { display:inline-block; width:580px }
            .select2-selection--multiple { display:block; max-height:25vh; overflow-y:auto; overflow-x:hidden }
            .select2-selection__rendered { display:${wrapped ? 'inline' : 'block'}; margin:0; padding:0 }
            .select2-selection__choice { display:inline-block; margin-left:5px; white-space:nowrap;
                overflow:hidden; text-overflow:ellipsis; min-height:32px }
            .select2-search--inline { float:left }
            .select2-search__field { width:600px; margin-left:5px }
        </style>
        <div id="wiTopBlock"><div id="WIMultiSelector"><div class="range-block-range">
            <select id="world_info"></select><span class="select2-container"><span class="selection">
            <span class="select2-selection--multiple"><button class="select2-selection__clear">x</button>
            <ul class="select2-selection__rendered"></ul>
            <span class="select2-search--inline"><input class="select2-search__field"></span>
            </span></span></span></div><button>+</button></div></div>`);
        await page.addStyleTag({ content: sheet });
        for (const width of [320, 360, 390, 440, 860, 1024, 1440]) {
            await page.setViewportSize({ width, height: width === 860 ? 440 : 860 });
            for (const count of [0, 1, 3, 8]) {
                const result = await page.evaluate(({ count, wrapped }) => {
                    const range = document.querySelector('.range-block-range');
                    const box = range.querySelector('.select2-selection--multiple');
                    const input = box.querySelector('input'), choices = box.querySelector('ul');
                    const clear = box.querySelector('button');
                    clear.onclick = () => choices.replaceChildren();
                    for (let i = 0; i < count; i++) {
                        const li = document.createElement('li');
                        li.className = 'select2-selection__choice';
                        const title = (i % 2 ? '长' : 'W').repeat(180);
                        li.innerHTML = '<button>-</button>' + (wrapped
                            ? '<span class="select2-selection__choice__display">' + title + '</span>' : title);
                        li.firstChild.onclick = () => li.remove();
                        choices.append(li);
                    }
                    input.focus({ preventScroll: true });
                    input.dispatchEvent(new CompositionEvent('compositionstart'));
                    input.value = '测'.repeat(140);
                    const overflow = Math.max(document.documentElement.scrollWidth - innerWidth,
                        box.getBoundingClientRect().right - range.getBoundingClientRect().right,
                        box.scrollWidth - box.clientWidth);
                    const scrollable = getComputedStyle(box).overflowY === 'auto' && box.scrollHeight > box.clientHeight;
                    input.dispatchEvent(new CompositionEvent('compositionend'));
                    if (count === 8) clear.click();
                    else for (const li of [...choices.children]) li.firstChild.click();
                    return { overflow, scrollable, remaining: choices.children.length, focused: document.activeElement === input };
                }, { count, wrapped });
                assert.ok(result.overflow <= 1 && result.focused);
                assert.equal(result.remaining, 0);
                if (count === 8) assert.ok(result.scrollable);
            }
        }
    }
    console.log('Passed 56 multi-selector layouts');
} finally {
    await browser.close();
}
