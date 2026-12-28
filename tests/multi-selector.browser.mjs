import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
    const page = await browser.newPage();
    const baseSheet = await readFile(new URL('../styles/10-base-window.css', import.meta.url), 'utf8');
    const select2Sheet = await readFile(new URL('../styles/30-dropdown-select2.css', import.meta.url), 'utf8');
    const nativeViewSheet = await readFile(new URL('../src/entry-groups/native-view.css', import.meta.url), 'utf8');

    const hostBaseCss = (wrapped) => `
        * { box-sizing: border-box; }
        body { margin: 0; }
        #WorldInfo {
            width: 100%;
            height: 100vh;
            overflow-y: auto;
            padding: 8px;
        }
        .flex-container { display: flex; gap: 5px; }
        .alignitemscenter { align-items: center; }
        .gap10px { gap: 10px; }
        .margin0 { margin: 0; }
        .margin5 { margin: 5px; }
        .flex1 { flex: 1; }
        .range-block {
            display: flex;
            flex-wrap: wrap;
            justify-content: space-between;
            align-items: center;
            gap: 4px;
        }
        .range-block-title {
            display: flex;
            align-items: center;
        }
        .range-block-range {
            flex: 5;
        }
        select#world_info { display: none; }
        .select2-container { display: inline-block; }
        .select2-selection--multiple {
            display: block;
            min-height: 32px;
            max-height: 25vh;
            overflow-y: auto;
            overflow-x: hidden;
            border: 1px solid #888;
        }
        .select2-selection__rendered { display: ${wrapped ? 'inline' : 'block'}; margin: 0; padding: 0; list-style: none; }
        .select2-selection__choice {
            display: inline-block;
            margin-left: 5px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            min-height: 32px;
        }
        .select2-search--inline { float: left; }
        .select2-search__field { width: 600px; margin-left: 5px; }
        .menu_button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 32px;
            height: 32px;
            padding: 0 6px;
            border: 1px solid #888;
            flex: 0 0 auto;
            white-space: nowrap;
        }
        #world_create_button { min-width: 68px; }
        #world_editor_select { flex: 1 1 160px; height: 32px; }
        #world_info_search { width: 180px; height: 32px; }
        #world_info_sort_order { width: 120px; height: 32px; }
        #world_info_pagination { display: inline-flex; align-items: center; gap: 4px; }
    `;

    const drawerHtml = `
        <div id="WorldInfo" class="drawer-content openDrawer">
            <div class="flex-container alignitemscenter gap10px">
                <div id="WI_panel_pin_div" class="menu_button">Pin</div>
                <h3 class="margin0"><span>Worlds/Lorebooks</span></h3>
                <div class="wbo-wi-quick-actions">
                    <button type="button" class="menu_button wbo-wi-quick-btn">管理</button>
                    <button type="button" class="menu_button wbo-wi-quick-btn">快捷</button>
                </div>
            </div>
            <div id="wi-holder" class="margin5">
                <div id="wiTopBlock" class="flex-container">
                    <div id="WIMultiSelector" class="flex1 flex alignSelfStart range-block">
                        <div class="range-block-title justifyLeft">
                            <span><small>启用的世界（全局有效）</small></span>
                        </div>
                        <div class="range-block-range">
                            <select id="world_info" multiple></select>
                            <span class="select2-container"><span class="selection">
                                <span class="select2-selection--multiple">
                                    <button type="button" class="select2-selection__clear"><span>x</span></button>
                                    <ul class="select2-selection__rendered"></ul>
                                    <span class="select2-search--inline"><input class="select2-search__field"></span>
                                </span>
                            </span></span>
                        </div>
                    </div>
                </div>
                <div id="world_popup">
                    <hr>
                    <div class="flex-container alignitemscenter" id="wbo-test-toolbar-row1">
                        <div id="world_create_button" class="menu_button menu_button_icon"><span>创建</span></div>
                        <small>或</small>
                        <select id="world_editor_select"><option>--- 选择以编辑超长世界书名称测试样本 ---</option></select>
                        <button type="button" class="menu_button wbo-native-char-btn" title="角色书">C</button>
                        <div id="world_import_button" class="menu_button">I</div>
                        <div id="world_popup_export" class="menu_button">E</div>
                        <div id="world_popup_name_button" class="menu_button">R</div>
                        <div id="world_duplicate" class="menu_button">D</div>
                        <div id="world_popup_delete" class="menu_button">X</div>
                    </div>
                    <div class="flex-container alignitemscenter" id="wbo-test-toolbar-row2">
                        <div id="world_popup_new" class="menu_button">+</div>
                        <div id="OpenAllWIEntries" class="menu_button">O</div>
                        <div id="CloseAllWIEntries" class="menu_button">C</div>
                        <div id="world_backfill_memos" class="menu_button">M</div>
                        <div id="world_apply_current_sorting" class="menu_button">S</div>
                        <input type="search" id="world_info_search" placeholder="Search...">
                        <select id="world_info_sort_order"><option>Priority</option></select>
                        <div id="world_refresh" class="menu_button">R</div>
                        <div id="world_info_pagination">
                            <div class="paginationjs"><div class="paginationjs-pages"><ul><li><a>1</a></li></ul></div></div>
                        </div>
                    </div>
                    <div id="world_popup_entries_list"></div>
                </div>
            </div>
        </div>
    `;

    // 1. #WIMultiSelector layout regression across 0/1/3/8 books and 7 viewports (Select2 4.0 & 4.1)
    for (const wrapped of [false, true]) {
        await page.setContent(`<style>${hostBaseCss(wrapped)}</style>${drawerHtml}`);
        await page.addStyleTag({ content: baseSheet });
        await page.addStyleTag({ content: select2Sheet });
        await page.addStyleTag({ content: nativeViewSheet });

        for (const width of [320, 360, 390, 440, 860, 1024, 1440]) {
            await page.setViewportSize({ width, height: width === 860 ? 440 : 860 });
            for (const count of [0, 1, 3, 8]) {
                const result = await page.evaluate(({ count, wrapped }) => {
                    const selector = document.querySelector('#WIMultiSelector');
                    const title = selector.querySelector('.range-block-title');
                    const range = selector.querySelector('.range-block-range');
                    const box = range.querySelector('.select2-selection--multiple');
                    const input = box.querySelector('input');
                    const choices = box.querySelector('ul');
                    const clear = box.querySelector('.select2-selection__clear');
                    clear.onclick = () => choices.replaceChildren();
                    choices.replaceChildren();
                    for (let i = 0; i < count; i++) {
                        const li = document.createElement('li');
                        li.className = 'select2-selection__choice';
                        const label = (i % 2 ? '长' : 'W').repeat(180);
                        li.innerHTML = '<button type="button">-</button>' + (wrapped
                            ? '<span class="select2-selection__choice__display">' + label + '</span>' : label);
                        li.firstChild.onclick = () => li.remove();
                        choices.append(li);
                    }
                    input.focus({ preventScroll: true });
                    input.dispatchEvent(new CompositionEvent('compositionstart'));
                    input.value = '测'.repeat(140);
                    const boxRect = box.getBoundingClientRect();
                    const titleRect = title.getBoundingClientRect();
                    const rangeRect = range.getBoundingClientRect();
                    const overflow = Math.max(
                        document.documentElement.scrollWidth - innerWidth,
                        boxRect.right - rangeRect.right,
                        box.scrollWidth - box.clientWidth,
                    );
                    const scrollable = getComputedStyle(box).overflowY === 'auto' && box.scrollHeight > box.clientHeight;
                    input.dispatchEvent(new CompositionEvent('compositionend'));
                    if (count === 8) clear.click();
                    else for (const li of [...choices.children]) li.firstChild.click();
                    return {
                        overflow,
                        scrollable,
                        remaining: choices.children.length,
                        focused: document.activeElement === input,
                        boxWidth: boxRect.width,
                        rangeClientWidth: range.clientWidth,
                        boxTop: boxRect.top,
                        titleBottom: titleRect.bottom,
                    };
                }, { count, wrapped });
                assert.ok(result.overflow <= 1, `overflow ${result.overflow} at width=${width} count=${count} wrapped=${wrapped}`);
                assert.ok(result.boxWidth >= result.rangeClientWidth - 2,
                    `selection collapsed: width=${result.boxWidth} < range=${result.rangeClientWidth} at viewport=${width} count=${count}`);
                assert.ok(result.boxTop >= result.titleBottom - 1,
                    `selection jumped beside title: boxTop=${result.boxTop} < titleBottom=${result.titleBottom} at viewport=${width} count=${count}`);
                assert.ok(result.focused, `input lost focus at width=${width} count=${count}`);
                assert.equal(result.remaining, 0);
                if (count === 8) assert.ok(result.scrollable, `vertical scroll lost at width=${width}`);
            }
        }
    }

    // 2. #WorldInfo narrow-screen drawer horizontal scroll check (375px and 440px)
    await page.setContent(`<style>${hostBaseCss(true)}</style>${drawerHtml}`);
    await page.addStyleTag({ content: baseSheet });
    await page.addStyleTag({ content: select2Sheet });
    await page.addStyleTag({ content: nativeViewSheet });

    for (const width of [375, 440]) {
        await page.setViewportSize({ width, height: 860 });
        for (const count of [0, 3]) {
            const drawerResult = await page.evaluate(({ count }) => {
                const drawer = document.querySelector('#WorldInfo');
                const choices = drawer.querySelector('.select2-selection__rendered');
                choices.replaceChildren();
                for (let i = 0; i < count; i++) {
                    const li = document.createElement('li');
                    li.className = 'select2-selection__choice';
                    li.innerHTML = '<button type="button">-</button><span class="select2-selection__choice__display">'
                        + '超长无空格世界书名称'.repeat(20) + '</span>';
                    choices.append(li);
                }
                const drawerRect = drawer.getBoundingClientRect();
                const buttons = [...drawer.querySelectorAll('#world_popup .menu_button')];
                const clippedButtons = buttons.filter((btn) => {
                    const r = btn.getBoundingClientRect();
                    return r.width <= 0 || r.height <= 0 || r.right > drawerRect.right + 1;
                }).map((btn) => btn.id || btn.className);
                return {
                    drawerScrollWidth: drawer.scrollWidth,
                    drawerClientWidth: drawer.clientWidth,
                    docOverflow: document.documentElement.scrollWidth - innerWidth,
                    clippedButtons,
                };
            }, { count });
            assert.ok(drawerResult.drawerScrollWidth <= drawerResult.drawerClientWidth + 1,
                `#WorldInfo horizontal overflow at ${width}px (count=${count}): scrollWidth=${drawerResult.drawerScrollWidth} > clientWidth=${drawerResult.drawerClientWidth}`);
            assert.ok(drawerResult.docOverflow <= 1, `document overflow ${drawerResult.docOverflow} at ${width}px`);
            assert.deepEqual(drawerResult.clippedButtons, [], `toolbar buttons clipped at ${width}px`);
        }
    }

    console.log('Passed 56 multi-selector layouts + #WorldInfo 375px/440px drawer checks');
} finally {
    await browser.close();
}
