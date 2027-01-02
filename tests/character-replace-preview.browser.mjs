import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition, getServerState } = await load('assert-helpers.mjs');

test('mobile and desktop character replacement keeps native actions, PNG photos and stitch drafts independent', { timeout: 45000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const modulePath = '/scripts/extensions/third-party/worldbook-organizer/src/panel-character-replace.js';
    assert.deepEqual(Buffer.from(await fetch(base + modulePath).then(res => res.arrayBuffer())), await readFile(resolve('src/panel-character-replace.js')));
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, base, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed({
        characters: [
            { avatar: 'old.png', name: '旧卡', chat: '原聊天', data: { name: '旧卡', extensions: { world: '旧书' } } },
            { avatar: 'same-display.png', name: '旧卡', data: { name: '旧卡', extensions: { world: '另一张同名书' } } },
        ],
        characterId: 0, selected_world_info: [],
        worldbooks: {
            旧书: { entries: { 0: { uid: 0, comment: '旧稿', content: '旧正文', key: ['旧触发'] } } },
            另一张同名书: { entries: { 0: { uid: 0, comment: '另一张卡', content: '另一张卡的独立正文' } } },
        },
    }) });
    await cdp.evalFn(() => {
        const menu = document.createElement('select');
        document.getElementById('char-management-dropdown')?.remove();
        menu.id = 'char-management-dropdown';
        menu.append(new Option('更多', 'default'), new Option('替换角色'));
        menu.options[0].disabled = true;
        menu.options[1].id = 'replace_update';
        let nativeChanges = 0;
        menu.addEventListener('change', () => { nativeChanges++; });
        window.readReplaceMenu = () => [menu.selectedIndex, menu.options[0].disabled, nativeChanges];
        document.body.append(menu);
        window.openFixtureReplace = ({ desktop = false } = {}) => {
            menu.selectedIndex = 1;
            if (!desktop) menu.dispatchEvent(new Event('change', { bubbles: true }));
            const dialog = document.createElement('dialog');
            dialog.className = 'wbo-replace-fixture';
            dialog.style.textAlign = 'center';
            const theme = document.createElement('style');
            theme.textContent = '.wbo-replace-fixture { --wbo-accent:#5b7f9f; --wbo-accent-soft:rgb(224,233,245); --wbo-border-strong:#557392; --wbo-fg:#242932; --wbo-surface:#f8fafc; }';
            dialog.innerHTML = '<h3>替换角色</h3><div class="popup-controls"><div class="menu_button">替换为 URL</div><div class="menu_button">替换为文件</div><div class="menu_button popup-button-cancel">否</div></div>';
            if (desktop) {
                const [url, file] = dialog.querySelector('.popup-controls').children;
                url.textContent = '从 URL 替换';
                file.textContent = '从文件替换';
                for (const [index, action] of [url, file].entries()) {
                    action.classList.add('popup-button-custom', 'result-control');
                    action.dataset.result = String(1001 + index);
                    action.dataset.i18n = action.textContent;
                }
                dialog.classList.add('popup');
            }
            dialog.append(theme);
            dialog.style.width = desktop ? '520px' : 'min(340px, 90vw)';
            const controls = dialog.querySelector('.popup-controls');
            controls.style.cssText = 'display:flex; align-items:stretch; gap:12px;';
            for (const button of controls.children) {
                button.style.cssText = 'flex:1 1 auto; min-width:0;';
            }
            controls.children[1].style.cssText += 'min-height:38px;box-sizing:border-box;background:#765454;color:#fff;border:2px solid #4b3232;border-radius:5px;font:400 16px/19px serif;padding:4px 10px;';
            dialog.querySelector('.popup-button-cancel').addEventListener('click', () => dialog.close());
            dialog.addEventListener('cancel', ev => {
                ev.preventDefault();
                dialog.close();
            });
            document.body.append(dialog);
            dialog.showModal();
            window.nativeReplaceButtons = [...controls.children];
            window.readNativeControls = () => window.nativeReplaceButtons.map(button => {
                const { left, top, width, height } = button.getBoundingClientRect();
                return { left, top, width, height };
            });
            window.readNativeColors = () => window.nativeReplaceButtons.map(button => {
                const style = getComputedStyle(button);
                return { background: style.backgroundColor, border: style.borderTopColor, color: style.color };
            });
            window.nativeControlsBefore = window.readNativeControls();
            window.nativeColorsBefore = window.readNativeColors();
        };
        window.pickFixtureCard = (format = 'png', selector = '[data-wbo-replace-file], [data-wbo-replace-import]') => {
            const card = {
                spec: 'chara_card_v2', spec_version: '2.0',
                data: { name: '新版角色', extensions: {}, character_book: { name: '新书', entries: [
                    { id: 0, keys: [format === 'same' ? '旧触发' : '新触发'], comment: ['matched', 'same'].includes(format) ? '旧稿' : '新稿', content: format === 'same' ? '旧正文' : '新正文', enabled: true, insertion_order: 100 },
                ] } },
            };
            const transfer = new DataTransfer();
            const json = JSON.stringify(card);
            let file;
            if (format === 'png' || format === 'photo') {
                const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
                const crc32 = bytes => {
                    let crc = 0xffffffff;
                    for (const byte of bytes) {
                        crc ^= byte;
                        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
                    }
                    return (crc ^ 0xffffffff) >>> 0;
                };
                const makeChunk = (type, bytes) => {
                    const chunk = new Uint8Array(12 + bytes.length);
                    new DataView(chunk.buffer).setUint32(0, bytes.length);
                    chunk.set(new TextEncoder().encode(type), 4);
                    chunk.set(bytes, 8);
                    new DataView(chunk.buffer).setUint32(chunk.length - 4, crc32(chunk.subarray(4, chunk.length - 4)));
                    return chunk;
                };
                const base64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
                const metadata = new TextEncoder().encode('chara\0' + base64);
                file = new File([signature, makeChunk('tEXt', metadata), makeChunk('IEND', [])], format === 'photo' ? 'IMG_001' : '新版.png', { type: 'image/png' });
            } else {
                file = new File([format === 'invalid' ? '{}' : json], '新版.json', { type: 'application/json' });
            }
            transfer.items.add(file);
            const input = [...document.querySelectorAll(selector)].find(item => item.closest('.wbo-replace-comparison')) || document.querySelector(selector);
            input.files = transfer.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        };
        window.confirm = (message) => {
            window.fixtureConfirmation = message;
            return true;
        };
        window.openFixtureReplace();
    });
    await waitForCondition(cdp, () => !!document.querySelector('[data-wbo-replace-compare]'));
    const layout = await cdp.evalFn(() => {
        const dialog = document.querySelector('.wbo-replace-fixture');
        const controls = dialog.querySelector('.popup-controls');
        const main = controls.querySelector('[data-wbo-replace-import]').closest('.wbo-replace-file');
        const image = controls.querySelector('[data-wbo-replace-image]').closest('.wbo-replace-file');
        const secondary = [image, ...window.nativeReplaceButtons];
        const secondaryRects = secondary.map(button => button.getBoundingClientRect());
        const controlRows = [...new Set(secondaryRects.map(rect => Math.round(rect.top)))];
        return {
            mainInControlGroup: main.parentElement === controls,
            nativeButtonsPreserved: window.nativeReplaceButtons.every(button => button.parentElement === controls),
            mainCompact: main.getBoundingClientRect().width < controls.getBoundingClientRect().width * 0.75,
            mainCentered: Math.abs((main.getBoundingClientRect().left + main.getBoundingClientRect().right)
                - (controls.getBoundingClientRect().left + controls.getBoundingClientRect().right)) <= 1,
            secondaryRows: controlRows.length,
            secondaryPerRow: controlRows.map(top => secondaryRects.filter(rect => Math.round(rect.top) === top).length).sort(),
            secondaryHeights: secondaryRects.map(rect => rect.height),
            controlsDisplay: getComputedStyle(controls).display,
            gridTemplate: getComputedStyle(controls).gridTemplateColumns,
            viewport: { innerWidth, clientWidth: document.documentElement.clientWidth, mobileQuery: matchMedia('(max-width: 767px)').matches },
            secondaryTops: secondaryRects.map(rect => rect.top),
            text: window.nativeReplaceButtons.map(button => button.textContent),
        };
    });
    assert.deepEqual(await cdp.evalFn(() => window.readReplaceMenu()), [0, true, 1]);
    assert.equal(layout.mainInControlGroup, true);
    assert.equal(layout.nativeButtonsPreserved, true);
    assert.equal(layout.mainCompact, true);
    assert.equal(layout.mainCentered, true);
    assert.equal(layout.secondaryRows, 2, JSON.stringify(layout));
    assert.deepEqual(layout.secondaryPerRow, [2, 2]);
    assert.ok(Math.max(...layout.secondaryHeights) - Math.min(...layout.secondaryHeights) <= 1, JSON.stringify(layout));
    assert.deepEqual(layout.text, ['替换为 URL', '替换为文件', '否']);
    for (const selector of ['[data-wbo-replace-image]', '[data-wbo-replace-import]']) {
        assert.ok(await cdp.evalFn(inputSelector => {
            const dialog = document.querySelector('dialog[open]');
            dialog.querySelector(inputSelector).dispatchEvent(new Event('cancel', { bubbles: true }));
            return dialog.open && !dialog.querySelector('[data-wbo-replace-overview]');
        }, selector), 'Cancelling ' + selector + ' must keep the replace dialog open');
    }
    const secondaryStyle = await cdp.evalFn(() => {
        const dialog = document.querySelector('dialog[open]');
        const controls = dialog.querySelector('.popup-controls');
        const [url, file, cancel] = window.nativeReplaceButtons;
        const image = controls.querySelector('[data-wbo-replace-image]').closest('.wbo-replace-file');
        const imageFace = image.querySelector('.wbo-replace-file-face');
        const fields = ['backgroundColor', 'color', 'borderTopColor'];
        const native = [url, file, cancel].map(button => {
            const style = getComputedStyle(button);
            const { width, height } = button.getBoundingClientRect();
            return { marked: button.classList.contains('wbo-replace-native-secondary'), background: style.backgroundColor,
                border: style.borderTopColor, color: style.color, width, height,
                fontSize: style.fontSize, borderRadius: style.borderRadius };
        });
        const photoStyle = getComputedStyle(imageFace);
        const main = controls.querySelector('[data-wbo-replace-import]').closest('.wbo-replace-file');
        const mainFace = main.querySelector('.wbo-replace-file-face');
        const mainStyle = getComputedStyle(mainFace);
        const fileStyle = getComputedStyle(file);
        return {
            native,
            photo: { background: photoStyle.backgroundColor, border: photoStyle.borderTopColor, color: photoStyle.color,
                height: imageFace.getBoundingClientRect().height,
                matchesNativeHeight: Math.abs(imageFace.getBoundingClientRect().height - file.getBoundingClientRect().height) <= 1 },
            main: {
                width: main.getBoundingClientRect().width,
                containerWidth: controls.clientWidth,
                heightMatchesNative: Math.abs(mainFace.getBoundingClientRect().height - file.getBoundingClientRect().height) <= 1,
                fontMatchesNative: mainStyle.fontSize === fileStyle.fontSize && mainStyle.fontFamily === fileStyle.fontFamily,
                radiusMatchesNative: mainStyle.borderRadius === fileStyle.borderRadius,
                themeAccent: getComputedStyle(controls).getPropertyValue('--wbo-accent-soft').trim(),
                background: mainStyle.backgroundColor,
                distinct: fields.some(field => mainStyle[field] !== fileStyle[field]),
            },
        };
    });
    assert.equal(secondaryStyle.native.every(button => button.marked), true);
    // R17 host material contract: preserve host-owned colors, including the
    // fixture's deliberately red native file action; new controls use menu_button.
    assert.deepEqual(secondaryStyle.native.map(({ background, border, color }) => ({ background, border, color })),
        await cdp.evalFn(() => window.nativeColorsBefore));
    for (const field of ['background', 'border', 'color']) {
        assert.equal(secondaryStyle.photo[field], secondaryStyle.native[0][field], JSON.stringify(secondaryStyle));
    }
    assert.equal(secondaryStyle.photo.matchesNativeHeight, true);
    assert.ok(Math.max(...secondaryStyle.native.map(button => button.height))
        - Math.min(...secondaryStyle.native.map(button => button.height)) <= 1, JSON.stringify(secondaryStyle));
    assert.ok(secondaryStyle.main.width < secondaryStyle.main.containerWidth * 0.75, JSON.stringify(secondaryStyle));
    assert.equal(secondaryStyle.main.heightMatchesNative, true);
    assert.equal(secondaryStyle.main.fontMatchesNative, true);
    assert.equal(secondaryStyle.main.radiusMatchesNative, true);
    assert.equal(secondaryStyle.main.background, secondaryStyle.native[0].background);
    assert.equal(secondaryStyle.main.distinct, true);
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
    const photoTouch = await cdp.evalFn(() => {
        const input = document.querySelector('dialog[open] [data-wbo-replace-image]');
        input.addEventListener('click', event => { window.fixturePhotoTouch = event.isTrusted; }, { once: true });
        const { x, y, width, height } = input.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2, accept: input.accept };
    });
    assert.equal(photoTouch.accept, 'image/*');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: photoTouch.x, y: photoTouch.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitForCondition(cdp, () => window.fixturePhotoTouch === true);
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false });
    const picker = await cdp.evalFn(() => {
        const label = document.querySelector('[data-wbo-replace-compare]');
        const input = label.querySelector('input[type=file]');
        const { left, top, width, height } = label.getBoundingClientRect();
        const face = label.querySelector('.wbo-replace-file-face') || label;
        const { backgroundColor, borderTopWidth, webkitTextFillColor } = getComputedStyle(face);
        const canvas = document.createElement('canvas').getContext('2d');
        const luminance = (cssColor) => {
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillStyle = cssColor;
            canvas.fillRect(0, 0, 1, 1);
            const rgba = canvas.getImageData(0, 0, 1, 1).data;
            if (rgba[3] < 255) return null;
            const linear = [...rgba].slice(0, 3).map(value => {
                const channel = value / 255;
                return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
            return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
        };
        const bg = luminance(backgroundColor);
        const fg = luminance(webkitTextFillColor);
        return {
            buttonContrast: bg !== null && fg !== null ? (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) : 0,
            border: Number.parseFloat(borderTopWidth),
            hasIdleStatus: Boolean(label.closest('dialog').querySelector('[data-wbo-replace-import-status]').textContent.trim()),
            geometry: { left, top, width, height, input: input.getBoundingClientRect().toJSON(),
                hit: document.elementFromPoint(left + width / 2, top + height / 2)?.outerHTML.slice(0, 250),
                pointerEvents: getComputedStyle(input).pointerEvents },
            text: label.innerText.trim(),
            touchable: height >= 36 && document.elementFromPoint(left + width / 2, top + height / 2) === input,
            comparisonMounted: Boolean(document.querySelector('[data-wbo-replace-confirm], [data-diff-save]')),
        };
    });
    const { geometry, buttonContrast, border, hasIdleStatus, ...pickerState } = picker;
    assert.ok(buttonContrast >= 4.5, 'File button contrast: ' + buttonContrast);
    t.diagnostic('File button contrast: ' + buttonContrast.toFixed(2) + ':1');
    assert.ok(border > 0, 'File button has a visible outline');
    assert.equal(hasIdleStatus, false);
    assert.deepEqual(pickerState, { text: '导入新卡并对比', touchable: true, comparisonMounted: false }, JSON.stringify(geometry));
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
    await cdp.evalFn(() => {
        document.querySelector('[data-wbo-replace-import]').addEventListener('click', event => {
            window.fixturePickedByTouch = event.isTrusted;
        }, { once: true });
    });
    const { left, top, width, height } = geometry;
    for (const type of ['touchStart', 'touchEnd']) {
        await cdp.send('Input.dispatchTouchEvent', {
            type, touchPoints: type === 'touchStart' ? [{ x: left + width / 2, y: top + height / 2 }] : [],
        });
    }
    await waitForCondition(cdp, () => window.fixturePickedByTouch === true);
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false });
    await cdp.evalFn(() => window.pickFixtureCard('invalid'));
    await waitForCondition(cdp, () => document.querySelector('[data-wbo-replace-import-status]')?.textContent.includes('请选择带角色数据'));
    assert.equal(await cdp.evalFn(() => !document.querySelector('[data-wbo-replace-import]').disabled
        && !document.querySelector('[data-diff-save]')), true);
    await cdp.evalFn(() => {
        const originalFetch = window.fetch;
        window.fetch = async (resource, options) => {
            if (window.fixtureEmptyWorld && resource === '/api/worldinfo/get' && JSON.parse(options.body).name === '旧书') {
                return Response.json({ entries: {} });
            }
            if (window.fixtureEmptyWorld && resource === '/api/worldinfo/list') {
                if (window.fixtureEmptyWorld === 'legacy') return new Response(null, { status: 404 });
                return Response.json(window.fixtureEmptyWorld === 'exists'
                    ? [{ file_id: '旧书', name: '旧书' }]
                    : [{ file_id: '另一张同名书', name: '旧书' }]);
            }
            if (window.fixtureEmbedded && resource === '/api/characters/get') {
                const { avatar_url: avatar } = JSON.parse(options.body);
                window.fixtureCharacterReads.push(avatar);
                if (avatar === 'old.png') {
                    return Response.json({ avatar, name: '旧卡', chat: '原聊天', data: {
                        name: '旧卡', extensions: { world: '旧书' },
                        character_book: { name: '当前卡内嵌书', entries: [
                            { id: 0, keys: ['卡内'], comment: '本卡独有', content: '旧卡内嵌正文', enabled: true, insertion_order: 100 },
                        ] },
                    } });
                }
            }
            if (window.fixtureNativeMissingGet && resource === '/api/worldinfo/get') {
                const response = await originalFetch(resource, options);
                return response.status === 404 ? Response.json({ entries: {} }) : response;
            }
            return originalFetch(resource, options);
        };
        window.fixtureEmptyWorld = 'missing';
        window.pickFixtureCard('same');
    });
    await waitForCondition(cdp, () => document.querySelector('[data-wbo-replace-import-status]')?.textContent.includes('无法读取旧卡绑定的世界书「旧书」'));
    assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('[data-wbo-replace-overview]'))), false);
    await cdp.evalFn(() => {
        window.fixtureEmbedded = true;
        window.fixtureCharacterReads = [];
        window.pickFixtureCard('same');
    });
    await waitForCondition(cdp, () => document.querySelector('[data-replace-pane="left"] header')?.innerText.includes('当前卡内嵌书'));
    assert.deepEqual(await cdp.evalFn(() => ({
        avatars: window.fixtureCharacterReads,
        oldTitle: document.querySelector('[data-replace-pane="left"] [data-replace-entry] .wbo-stitch-entry-name').textContent.trim(),
        bookOrigin: document.querySelector('[data-replace-pane="left"] .wbo-replace-book-source-desktop').textContent.trim(),
        mobileSummary: document.querySelector('[data-replace-pane="left"] .wbo-replace-book-source-mobile').textContent.trim(),
    })), {
        avatars: ['old.png'],
        oldTitle: '本卡独有',
        bookOrigin: '卡内备份（原绑定失效） · 当前卡内嵌书',
        mobileSummary: '旧 · 当前卡内嵌书 (1条)',
    });
    await cdp.clickSelector('.wbo-replace-comparison .wbo-modal-close');
    await cdp.evalFn(() => {
        window.fixtureEmbedded = false;
        window.fixtureEmptyWorld = 'legacy';
        window.pickFixtureCard('same');
    });
    await waitForCondition(cdp, () => document.querySelector('[data-replace-pane="left"] .wbo-replace-book-source-mobile')
        ?.textContent.trim() === '旧 · 旧书 (0条)');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-replace-filter="newOnly"]').textContent.trim()), '仅新卡 1');
    await cdp.clickSelector('.wbo-replace-comparison .wbo-modal-close');
    await cdp.evalFn(() => {
        window.fixtureEmptyWorld = '';
        window.pickFixtureCard('same');
    });
    await waitForCondition(cdp, () => !!document.querySelector('[data-wbo-replace-overview] [data-replace-filter="same"]'));
    assert.deepEqual(await cdp.evalFn(() => {
        const root = document.querySelector('[data-wbo-replace-overview]');
        return {
            summary: root.querySelector('[data-replace-match-rate]').textContent.trim(),
            old: root.querySelector('[data-replace-pane="left"] .wbo-replace-book-source-mobile').textContent.trim(),
            incoming: root.querySelector('[data-replace-pane="right"] .wbo-replace-book-source-mobile').textContent.trim(),
            diff: Boolean(document.querySelector('[data-diff-save]')),
        };
    }), { summary: '相同率 100%', old: '旧 · 旧书 (1条)', incoming: '新 · 新书 (1条)', diff: false });
    await cdp.clickSelector('[data-replace-filter="same"]');
    await cdp.clickSelector('.wbo-replace-mobile-entry');
    await waitForCondition(cdp, () => !!document.querySelector('[data-diff-save]'));
    assert.deepEqual(await cdp.evalFn(() => ['left', 'right'].map(side =>
        document.querySelector('[data-diff-field="' + side + ':content"]')?.value)), ['旧正文', '旧正文']);
    await cdp.clickSelector('[data-diff-close]');
    await waitForCondition(cdp, () => !document.querySelector('[data-diff-save]'));
    assert.ok(await cdp.evalFn(() => {
        const dialog = document.querySelector('dialog[open]');
        dialog.querySelector('[data-wbo-replace-file]').dispatchEvent(new Event('cancel', { bubbles: true }));
        return dialog.open && Boolean(dialog.querySelector('[data-wbo-replace-overview]'));
    }), 'Cancelling reselect must keep the overview open');
    await cdp.evalFn(() => document.querySelector('dialog[open]').dispatchEvent(new Event('cancel', { cancelable: true })));
    assert.ok(await cdp.evalFn(() => Boolean(document.querySelector('dialog[open]')) && !document.querySelector('[data-wbo-replace-file]')));
    await cdp.evalFn(() => window.pickFixtureCard('matched'));
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-filter="modified"]'));
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-replace-filter="modified"][aria-pressed="true"]')?.textContent.trim()), '有差异 1');
    await cdp.clickSelector('.wbo-replace-mobile-entry');
    await waitForCondition(cdp, () => !!document.querySelector('[data-diff-save]'));
    assert.deepEqual(await cdp.evalFn(() => {
        const label = document.querySelector('[data-wbo-replace-choose]');
        const modal = label.closest('.wbo-modal');
        const back = modal.querySelector('[data-diff-close]');
        const status = modal.querySelector('[data-wbo-replace-status]');
        const outerFooter = modal.querySelector('.wbo-modal-footer');
        return {
            header: label.hidden && back?.textContent.trim() === '‹ 返回列表',
            clearBody: status.textContent === '' && status.getBoundingClientRect().height === 0,
            footerHidden: Boolean(outerFooter?.hidden),
            footer: [...modal.querySelectorAll('.wbo-modal-footer button')].map(button => button.textContent.trim()),
            draft: modal.querySelector('[data-diff-save]').textContent.trim(),
            align: [...modal.querySelectorAll('[data-diff-backdrop]:not([hidden])')].map(el => getComputedStyle(el).textAlign),
        };
    }), { header: true, clearBody: true, footerHidden: true, footer: ['仅更新旧世界书', '用新卡替换角色'], draft: '保存草稿', align: ['left', 'left'] });
    await cdp.clickSelector('[data-diff-highlight-toggle]');
    assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('[data-wbo-replace-diff] textarea')].map(el => getComputedStyle(el).textAlign)), ['left', 'left']);
    await cdp.clickSelector('[data-diff-mode="line-diff"]');
    const lineAlignments = await cdp.evalFn(() => [...document.querySelectorAll('[data-wbo-replace-diff] .wbo-diffview-text')].map(el => getComputedStyle(el).textAlign));
    assert.ok(lineAlignments.length > 0 && lineAlignments.every(alignment => alignment === 'left'));
    await cdp.resizeViewport(360, VIEWPORTS.mobile.height);
    assert.deepEqual(await cdp.evalFn(() => {
        const modal = document.querySelector('.wbo-replace-comparison');
        const title = modal.querySelector('.wbo-modal-title');
        const chooser = modal.querySelector('[data-wbo-replace-choose]');
        const close = modal.querySelector('.wbo-modal-close');
        const outerFooter = modal.querySelector('.wbo-modal-footer');
        const onOneLine = nodes => {
            const rects = nodes.map(node => node.getBoundingClientRect());
            const centers = rects.map(rect => rect.top + rect.height / 2);
            return Math.max(...centers) - Math.min(...centers) <= 1;
        };
        return {
            fullTitle: title.scrollWidth <= title.clientWidth + 1,
            headerRow: onOneLine([title, close]),
            pickerTap: chooser.hidden,
            footerHidden: Boolean(outerFooter?.hidden),
        };
    }), { fullTitle: true, headerRow: true, pickerTap: true, footerHidden: true });
    await cdp.resizeViewport(VIEWPORTS.mobile.width, VIEWPORTS.mobile.height);
    await cdp.evalFn(() => window.pickFixtureCard('invalid'));
    await waitForCondition(cdp, () => document.querySelector('[data-wbo-replace-status]')?.textContent.includes('请选择带角色数据'));
    assert.ok(await cdp.evalFn(() => !!document.querySelector('[data-diff-mode="side-by-side"]')));
    await cdp.evalFn(() => window.pickFixtureCard());
    await waitForCondition(cdp, () => !!document.querySelector('[data-wbo-replace-overview]:not([hidden]) [data-replace-filter="newOnly"]'));
    await cdp.clickSelector('[data-replace-filter="newOnly"]');
    assert.deepEqual(await cdp.evalFn(() => ['left', 'right'].map(side =>
        document.querySelectorAll('[data-replace-pane="' + side + '"] [data-replace-entry]').length)), [0, 1]);
    await cdp.clickSelector('[data-replace-filter="oldOnly"]');
    await cdp.clickSelector('.wbo-replace-mobile-entry');
    await cdp.clickSelector('[data-diff-ov="left-to-right"]');
    await waitForCondition(cdp, () => document.querySelector('[data-diff-field="right:content"]')?.value === '旧正文');
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 0);
    await cdp.clickSelector('[data-diff-close]');
    await waitForCondition(cdp, () => document.querySelector('[data-replace-filter="oldOnly"]')?.textContent.trim() === '仅旧卡 1');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-replace-filter="oldOnly"]').getAttribute('aria-pressed')), 'true');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-replace-filter="oldOnly"][aria-pressed="true"]')
        .closest('.wbo-replace-overview').querySelector('.wbo-replace-migration-note')?.textContent.trim()), '已迁入');
    await cdp.clickSelector('.wbo-replace-comparison .wbo-modal-close');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-cf-ok]'));
    await cdp.clickSelector('[data-replace-cf-ok]');
    await waitForCondition(cdp, () => !document.querySelector('.wbo-replace-comparison'));
    assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-replace-fixture').open
        && !document.querySelector('[data-wbo-replace-file]')), true);

    await cdp.evalFn(() => window.pickFixtureCard());
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-filter="newOnly"]'));
    await cdp.clickSelector('[data-replace-filter="newOnly"]');
    await cdp.clickSelector('.wbo-replace-mobile-entry');
    await cdp.clickSelector('[data-diff-ov="right-to-left"]');
    await waitForCondition(cdp, () => document.querySelector('[data-diff-field="left:content"]')?.value === '新正文');
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 0);
    await cdp.clickSelector('[data-wbo-replace-merge]:enabled');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-cf-ok]'));
    await cdp.clickSelector('[data-replace-cf-ok]');
    await waitForCondition(cdp, () => document.querySelector('[data-wbo-replace-status]')?.textContent?.includes('旧世界书已保存'));
    const state = await getServerState(base);
    assert.equal(state.metrics.worldEditCalls.length, 1);
    assert.deepEqual(Object.values(state.worldbooks['旧书'].entries).map(entry => entry.content), ['旧正文', '新正文']);
    assert.equal(state.characters[0].name, '旧卡');
    await cdp.clickSelector('.wbo-replace-comparison .wbo-modal-close');
    await waitForCondition(cdp, () => !document.querySelector('.wbo-replace-comparison'));
    await cdp.evalFn(() => {
        const originalContext = window.SillyTavern.getContext;
        window.SillyTavern.getContext = () => ({
            ...originalContext.call(window.SillyTavern),
            getCharacters: async () => {},
        });
        const originalFetch = window.fetch;
        window.fetch = async (resource, options) => {
            if (resource === '/api/characters/import') {
                window.replacement = {
                    target: options.body.get('preserved_name'),
                    format: options.body.get('file_type'),
                    card: JSON.parse(await options.body.get('avatar').text()),
                };
                return Response.json({ file_name: 'old' });
            }
            if (resource === '/api/characters/get' && window.replacement) {
                return Response.json({ ...window.replacement.card, avatar: 'old.png', name: '新版角色' });
            }
            if (resource === '/api/characters/edit') {
                throw new Error('Unexpected direct card write');
            }
            return originalFetch(resource, options);
        };
    });
    await cdp.evalFn(() => {
        window.fixtureNativeMissingGet = true;
        window.pickFixtureCard('json');
    });
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-pane="left"] [data-replace-entry]'));
    await cdp.clickSelector('[data-replace-filter="oldOnly"]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-replace-filter="oldOnly"]').textContent.trim()), '仅旧卡 1');
    await cdp.clickSelector('.wbo-replace-mobile-entry');
    await waitForCondition(cdp, () => !!document.querySelector('[data-diff-ov="left-to-right"]:enabled'));
    await cdp.clickSelector('[data-diff-ov="left-to-right"]');
    await waitForCondition(cdp, () => document.querySelector('[data-diff-field="right:content"]')?.value === '旧正文');
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 1);
    await cdp.clickSelector('[data-wbo-replace-confirm]:enabled');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-cf-ok]'));
    assert.match(await cdp.evalFn(() => document.querySelector('.wbo-replace-message')?.textContent || ''), /新版角色.*(?:更新当前绑定世界书|新卡世界书).*原聊天/);
    await cdp.clickSelector('[data-replace-cf-ok]');
    await waitForCondition(cdp, () => Boolean(window.replacement));
    await waitForCondition(cdp, () => !document.querySelector('.wbo-replace-fixture').open);
    const replacement = await cdp.evalFn(() => window.replacement);
    assert.equal(replacement.target, 'old.png');
    assert.equal(replacement.format, 'json');
    assert.equal(replacement.card.data.name, '新版角色');
    const merged = await getServerState(base);
    const mergedBook = merged.worldbooks[replacement.card.data.extensions.world];
    assert.deepEqual(Object.values(mergedBook.entries).map(entry => entry.content), ['新正文', '旧正文']);
    assert.equal(merged.metrics.worldEditCalls.length, 2);
    await cdp.setViewport(VIEWPORTS.desktop);
    await cdp.evalFn(() => {
        window.openFixtureReplace({ desktop: true });
        const comparisonFetch = window.fetch;
        window.imageRequests = [];
        window.confirm = () => {
            window.imageConfirmAttempts = (window.imageConfirmAttempts ?? 0) + 1;
            return window.allowImageReplacement === true;
        };
        window.fetch = async (resource, options) => {
            if (resource === '/api/characters/import') {
                const input = options.body.get('avatar');
                window.imageRequests.push({
                    target: options.body.get('preserved_name'), format: options.body.get('file_type'),
                    filename: input.name, mime: input.type,
                });
                const bytes = new Uint8Array(await input.arrayBuffer());
                const view = new DataView(bytes.buffer);
                let importedCard = null;
                for (let offset = 8; offset + 12 <= bytes.length;) {
                    const length = view.getUint32(offset);
                    const end = offset + 12 + length;
                    if (end > bytes.length) break;
                    const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
                    if (type === 'tEXt') {
                        const data = bytes.subarray(offset + 8, end - 4);
                        const separator = data.indexOf(0);
                        const key = new TextDecoder().decode(data.subarray(0, separator));
                        if (key === 'chara' || key === 'ccv3') {
                            const base64 = new TextDecoder().decode(data.subarray(separator + 1));
                            importedCard = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(base64), char => char.charCodeAt(0))));
                            break;
                        }
                    }
                    offset = end;
                }
                if (!importedCard) throw new Error('Imported PNG card metadata was not found in the browser fixture.');
                window.replacement = { target: options.body.get('preserved_name'), format: 'png', card: importedCard };
                return Response.json({ file_name: 'old' });
            }
            return comparisonFetch(resource, options);
        };
    });
    await waitForCondition(cdp, () => !!document.querySelector('dialog[open] [data-wbo-replace-compare]'));
    const desktopActions = await cdp.evalFn(() => {
        const dialog = document.querySelector('dialog[open]');
        const controls = dialog.querySelector('.popup-controls');
        const primary = controls.querySelector('[data-wbo-replace-import]').closest('.wbo-replace-file');
        const buttons = [primary, ...window.nativeReplaceButtons];
        const rects = buttons.map(button => button.getBoundingClientRect());
        const centers = rects.map(rect => rect.top + rect.height / 2);
        return {
            sameRow: Math.max(...centers) - Math.min(...centers) <= 1,
            compact: rects[0].width < controls.clientWidth * 0.6,
            heights: rects.map(rect => rect.height),
            label: primary.textContent.trim(),
        };
    });
    assert.equal(desktopActions.sameRow, true, JSON.stringify(desktopActions));
    assert.equal(desktopActions.compact, true, JSON.stringify(desktopActions));
    assert.equal(desktopActions.label, '导入新卡并对比');
    assert.ok(Math.max(...desktopActions.heights) - Math.min(...desktopActions.heights) <= 1, JSON.stringify(desktopActions));
    assert.deepEqual(await cdp.evalFn(() => ({
        menu: window.readReplaceMenu(),
        photo: Boolean(document.querySelector('dialog[open] [data-wbo-replace-image]')),
        rows: document.querySelectorAll('dialog[open] [data-wbo-replace-compare-row]').length,
    })), { menu: [0, true, 1], photo: false, rows: 1 });
    await cdp.clickSelector('dialog[open] .popup-button-cancel');
    await waitForCondition(cdp, () => !document.querySelector('dialog[open]'));
    await cdp.setViewport(VIEWPORTS.mobile);
    await cdp.evalFn(() => window.openFixtureReplace());
    await waitForCondition(cdp, () => !!document.querySelector('dialog[open] [data-wbo-replace-image]'));
    const imageInput = 'dialog[open] [data-wbo-replace-image]';
    await cdp.evalFn(selector => window.pickFixtureCard('invalid', selector), imageInput);
    await waitForCondition(cdp, () => !document.querySelector('[data-wbo-replace-image]').disabled);
    assert.equal(await cdp.evalFn(() => window.imageRequests.length), 0);
    await cdp.evalFn(selector => window.pickFixtureCard('photo', selector), imageInput);
    await waitForCondition(cdp, () => {
        const status = document.querySelector('[data-wbo-replace-import-status]')?.textContent.trim();
        return !document.querySelector('dialog[open]') || Boolean(status && status !== '正在用相册角色卡替换…');
    });
    const photoCommit = await cdp.evalFn(() => ({
        dialogOpen: Boolean(document.querySelector('dialog[open]')),
        status: document.querySelector('[data-wbo-replace-import-status]')?.textContent.trim(),
        requests: window.imageRequests,
    }));
    assert.equal(photoCommit.dialogOpen, false, JSON.stringify(photoCommit));
    assert.deepEqual(await cdp.evalFn(() => window.imageRequests), [{ target: 'old.png', format: 'png', filename: 'IMG_001', mime: 'image/png' }]);
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 2);
    assert.equal(await cdp.evalFn(() => window.replacement.card.data.character_book.name), '新书');
    await cdp.evalFn(() => window.openFixtureReplace({ desktop: true }));
    await waitForCondition(cdp, () => !!document.querySelector('dialog[open] [data-wbo-replace-compare]'));
    await cdp.clickSelector('dialog[open] .popup-button-cancel');
    await waitForCondition(cdp, () => !document.querySelector('[data-wbo-replace-compare-row]'));
    await cdp.evalFn(() => {
        window.openFixtureReplace({ desktop: true });
        window.replacement = null;
        window.fixtureEmbedded = true;
        window.fixtureCharacterReads = [];
        window.fixtureEmptyWorld = 'missing';
        window.confirm = () => true;
    });
    await waitForCondition(cdp, () => !!document.querySelector('dialog[open] [data-wbo-replace-import]'));
    await cdp.evalFn(() => window.pickFixtureCard());
    await waitForCondition(cdp, () => document.querySelector('[data-replace-pane="left"] header')?.innerText.includes('当前卡内嵌书'));
    assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-replace-comparison [data-wbo-replace-merge]').textContent.trim()), '另存旧栏为新世界书');
    await cdp.clickSelector('[data-replace-filter="newOnly"]');
    await cdp.clickSelector('.wbo-replace-mobile-entry');
    await cdp.clickSelector('[data-diff-ov="right-to-left"]');
    await waitForCondition(cdp, () => document.querySelector('[data-diff-field="left:content"]')?.value === '新正文');
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 2);
    await cdp.clickSelector('[data-wbo-replace-merge]:enabled');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-cf-ok]'));
    await cdp.clickSelector('[data-replace-cf-ok]');
    await waitForCondition(cdp, () => document.querySelector('[data-wbo-replace-status]')?.textContent?.includes('旧世界书已保存'));
    const recovered = await getServerState(base);
    const rebound = recovered.characters.find(card => card.avatar === 'old.png').data.extensions.world;
    const other = recovered.characters.find(card => card.avatar === 'same-display.png').data.extensions.world;
    assert.match(rebound, /旧卡世界书 · 替换合并/);
    assert.equal(other, '另一张同名书');
    assert.equal(recovered.worldbooks[other].entries[0].content, '另一张卡的独立正文');
    assert.deepEqual(Object.values(recovered.worldbooks[rebound].entries).map(entry => entry.content), ['旧卡内嵌正文', '新正文']);
    assert.deepEqual(recovered.metrics.charMergeCalls.map(call => call.avatar), ['old.png']);
    assert.equal(recovered.metrics.worldEditCalls.length, 3);
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});

test('mobile transform-positioned native dialog preserves position and allows close/discard and replace confirms', { timeout: 45000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, base, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed({
        characters: [
            { avatar: 'old.png', name: '旧卡', chat: '原聊天', data: { name: '旧卡', extensions: { world: '旧书' } } },
        ],
        characterId: 0, selected_world_info: [],
        worldbooks: {
            旧书: { entries: { 0: { uid: 0, comment: '旧稿', content: '旧正文', key: ['旧触发'] } } },
        },
    }) });

    await cdp.evalFn(async () => {
        const crcTable = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
            let c = i;
            for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            crcTable[i] = c >>> 0;
        }
        const crc32 = (bytes) => {
            let c = 0xffffffff;
            for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
            return (c ^ 0xffffffff) >>> 0;
        };
        const pngChunk = (type, data) => {
            const out = new Uint8Array(12 + data.length);
            const dv = new DataView(out.buffer);
            dv.setUint32(0, data.length);
            for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
            out.set(data, 8);
            dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
            return out;
        };
        const makeCardPngBytes = (cardObj) => {
            const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
            const ihdr = new Uint8Array(13);
            const idv = new DataView(ihdr.buffer);
            idv.setUint32(0, 1); idv.setUint32(4, 1); ihdr[8] = 8; ihdr[9] = 6;
            const jsonBytes = new TextEncoder().encode(JSON.stringify(cardObj));
            let bin = '';
            for (const b of jsonBytes) bin += String.fromCharCode(b);
            const b64 = btoa(bin);
            const textPayload = new TextEncoder().encode(`chara\0${b64}`);
            const idat = new Uint8Array([120, 156, 99, 0, 1, 0, 0, 5, 0, 1]);
            const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('tEXt', textPayload), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
            const total = chunks.reduce((n, c) => n + c.length, 0);
            const out = new Uint8Array(total);
            let off = 0;
            for (const c of chunks) { out.set(c, off); off += c.length; }
            return out;
        };
        const oldCard = {
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: '旧卡', extensions: { world: '旧书' } },
        };
        const oldPngBytes = makeCardPngBytes(oldCard);

        const origCtx = window.SillyTavern.getContext;
        window.SillyTavern.getContext = () => ({
            ...origCtx.call(window.SillyTavern),
            getCharacters: async () => {},
        });
        const origFetch = window.fetch;
        window.fetch = async (resource, options) => {
            const url = typeof resource === 'string' ? resource : resource?.url || '';
            if (url.includes('/characters/old.png')) {
                return new Response(oldPngBytes, { status: 200, headers: { 'Content-Type': 'image/png' } });
            }
            if (url === '/api/characters/import') {
                const uploaded = options.body.get('avatar');
                const bytes = new Uint8Array(await uploaded.arrayBuffer());
                const view = new DataView(bytes.buffer);
                let importedCard = null;
                for (let offset = 8; offset + 12 <= bytes.length;) {
                    const length = view.getUint32(offset);
                    const end = offset + 12 + length;
                    if (end > bytes.length) break;
                    const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
                    if (type === 'tEXt') {
                        const data = bytes.subarray(offset + 8, end - 4);
                        const sep = data.indexOf(0);
                        const key = new TextDecoder().decode(data.subarray(0, sep));
                        if (key === 'chara' || key === 'ccv3') {
                            const b64 = new TextDecoder().decode(data.subarray(sep + 1));
                            importedCard = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))));
                            break;
                        }
                    }
                    offset = end;
                }
                window.mobileReplacement = {
                    target: options.body.get('preserved_name'),
                    format: options.body.get('file_type'),
                    card: importedCard,
                };
                return Response.json({ file_name: 'old', replaced: true });
            }
            if (url === '/api/characters/get' && window.mobileReplacement) {
                return Response.json({
                    ...(window.mobileReplacement.card || {}),
                    avatar: 'old.png',
                    name: '新版角色',
                });
            }
            return origFetch(resource, options);
        };

        const dialog = document.createElement('dialog');
        dialog.className = 'popup wbo-replace-transform-fixture';
        dialog.style.cssText = 'position:fixed; top:100%; left:50%; transform:translate(-50%, -100%); margin:0; width:340px; max-width:92vw; padding:12px; border:1px solid #ccc; background:#fff; backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px);';
        dialog.innerHTML = '<h3>替换角色</h3><div class="popup-controls" style="display:flex;gap:8px;"><div class="menu_button">替换为 URL</div><div class="menu_button">替换为文件</div><div class="menu_button popup-button-cancel">否</div></div>';
        dialog.querySelector('.popup-button-cancel').addEventListener('click', () => dialog.close());
        dialog.addEventListener('cancel', ev => { ev.preventDefault(); dialog.close(); });
        document.body.append(dialog);
        dialog.showModal();
        window.dialogRectBefore = dialog.getBoundingClientRect().toJSON();
        window.pickMobileCard = () => {
            const card = {
                spec: 'chara_card_v2',
                spec_version: '2.0',
                data: {
                    name: '新版角色',
                    character_book: {
                        name: '新卡世界书',
                        entries: [{ id: 0, uid: 0, comment: '新稿', content: '新正文', keys: ['新触发'], enabled: true }],
                    },
                },
            };
            const file = new File([JSON.stringify(card)], 'next.json', { type: 'application/json' });
            const transfer = new DataTransfer();
            transfer.items.add(file);
            const input = document.querySelector('dialog[open] [data-wbo-replace-import]');
            input.files = transfer.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        };
    });

    await waitForCondition(cdp, () => !!document.querySelector('dialog[open] [data-wbo-replace-import]'));
    await cdp.evalFn(() => {
        const dialog = document.querySelector('.wbo-replace-transform-fixture');
        window.dialogRectBefore = dialog.getBoundingClientRect().toJSON();
        window.pickMobileCard();
    });
    await waitForCondition(cdp, () => !!document.querySelector('.wbo-replace-comparison [data-wbo-replace-keep-avatar]'));

    // Check keepAvatar so isProtected() is true, then verify × → cancel → × → discard closes cleanly.
    await cdp.clickSelector('.wbo-replace-comparison [data-wbo-replace-keep-avatar]');
    assert.equal(await cdp.evalFn(() => document.querySelector('[data-wbo-replace-keep-avatar]').checked), true);

    await cdp.clickSelector('.wbo-replace-comparison .wbo-modal-close');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-cf-cancel]'));
    const hitCancel = await cdp.evalFn(() => {
        const btn = document.querySelector('[data-replace-cf-cancel]');
        const r = btn.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return Boolean(el && (el === btn || btn.contains(el)));
    });
    assert.equal(hitCancel, true, 'discard confirm cancel button must be hit-testable');
    await cdp.clickSelector('[data-replace-cf-cancel]');
    await waitForCondition(cdp, () => !document.querySelector('[data-replace-cf-cancel]'));
    assert.ok(await cdp.evalFn(() => !!document.querySelector('.wbo-replace-comparison')));

    await cdp.clickSelector('.wbo-replace-comparison .wbo-modal-close');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-cf-ok]'));
    await cdp.clickSelector('[data-replace-cf-ok]');
    await waitForCondition(cdp, () => !document.querySelector('.wbo-replace-comparison'));

    const afterDiscard = await cdp.evalFn(() => {
        const dialog = document.querySelector('.wbo-replace-transform-fixture');
        const rect = dialog.getBoundingClientRect();
        return {
            open: dialog.open,
            hasHostClass: dialog.classList.contains('wbo-submodal-host'),
            topDiff: Math.abs(rect.top - window.dialogRectBefore.top),
            leftDiff: Math.abs(rect.left - window.dialogRectBefore.left),
            bottomInView: rect.bottom <= window.innerHeight + 2,
        };
    });
    assert.equal(afterDiscard.open, true);
    assert.equal(afterDiscard.hasHostClass, false);
    assert.ok(afterDiscard.topDiff <= 2 && afterDiscard.leftDiff <= 2, JSON.stringify(afterDiscard));
    assert.equal(afterDiscard.bottomInView, true, JSON.stringify(afterDiscard));

    // Re-open, check keepAvatar, verify replace confirm is hit-testable and completes cleanly.
    await cdp.evalFn(() => window.pickMobileCard());
    await waitForCondition(cdp, () => !!document.querySelector('.wbo-replace-comparison [data-wbo-replace-keep-avatar]'));
    const duringComparePos = await cdp.evalFn(() => {
        const dialog = document.querySelector('.wbo-replace-transform-fixture');
        const rect = dialog.getBoundingClientRect();
        return {
            hasHostClass: dialog.classList.contains('wbo-submodal-host'),
            topDiff: Math.abs(rect.top - window.dialogRectBefore.top),
            leftDiff: Math.abs(rect.left - window.dialogRectBefore.left),
            bottomInView: rect.bottom <= window.innerHeight + 2,
        };
    });
    assert.equal(duringComparePos.hasHostClass, true);
    assert.ok(duringComparePos.topDiff <= 2 && duringComparePos.leftDiff <= 2, JSON.stringify(duringComparePos));
    assert.equal(duringComparePos.bottomInView, true, JSON.stringify(duringComparePos));

    await cdp.clickSelector('.wbo-replace-comparison [data-wbo-replace-keep-avatar]');
    await cdp.clickSelector('[data-wbo-replace-confirm]:enabled');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-cf-ok]'));
    const hitConfirm = await cdp.evalFn(() => {
        const btn = document.querySelector('[data-replace-cf-ok]');
        const r = btn.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return Boolean(el && (el === btn || btn.contains(el)));
    });
    assert.equal(hitConfirm, true, 'replace confirm OK button must be hit-testable');
    await cdp.clickSelector('[data-replace-cf-ok]');
    await waitForCondition(cdp, () => Boolean(window.mobileReplacement) || Boolean(document.querySelector('[data-wbo-replace-status]')?.textContent?.trim() && document.querySelector('[data-wbo-replace-status]').textContent.trim() !== '正在保存…'));
    const mobileReplaceStatus = await cdp.evalFn(() => ({
        status: document.querySelector('[data-wbo-replace-status]')?.textContent?.trim() || '',
        replaced: window.mobileReplacement || null,
    }));
    assert.ok(mobileReplaceStatus.replaced, JSON.stringify(mobileReplaceStatus));
    await waitForCondition(cdp, () => !document.querySelector('.wbo-replace-comparison'));
    await waitForCondition(cdp, () => !document.querySelector('.wbo-replace-transform-fixture').open);
    assert.equal(await cdp.evalFn(() => window.mobileReplacement?.target), 'old.png');
    assert.equal(await cdp.evalFn(() => window.mobileReplacement?.format), 'png');
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});

test('mobile replace dialog disables transitions, measures unscaled native button height before prepend, and has zero layout drift', { timeout: 45000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, base, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed({
        characters: [
            { avatar: 'old.png', name: '旧卡', chat: '原聊天', data: { name: '旧卡', extensions: { world: '旧书' } } },
        ],
        characterId: 0, selected_world_info: [],
        worldbooks: {
            旧书: { entries: { 0: { uid: 0, comment: '旧稿', content: '旧正文', key: ['旧触发'] } } },
        },
    }) });

    await cdp.evalFn(() => {
        const dialog = document.createElement('dialog');
        dialog.className = 'popup wbo-replace-transition-fixture';
        dialog.style.cssText = 'position:fixed; top:50%; left:50%; width:320px; margin:0; padding:12px; transform:translate(-50%, -50%) scale(0.82); border:1px solid #ccc; background:#fff;';
        const style = document.createElement('style');
        style.textContent = `
            .wbo-replace-transition-fixture .menu_button {
                display: inline-flex; align-items: center; justify-content: center;
                box-sizing: border-box; min-height: 38px; line-height: 20px;
                padding: 8px 10px; border: 1px solid #444; border-radius: 6px;
                background: #666; color: #fff; font: 400 14px/20px sans-serif;
                transition: all 300ms ease;
            }
            .wbo-replace-transition-fixture .popup-controls {
                display: flex; align-items: stretch; gap: 6px; width: 100%;
                transition: all 300ms ease;
            }
        `;
        dialog.innerHTML = '<h3>替换角色</h3><div class="popup-controls"><div class="menu_button">替换为 URL</div><div class="menu_button">替换为文件</div><div class="menu_button popup-button-cancel">否</div></div>';
        dialog.append(style);
        document.body.append(dialog);
        dialog.showModal();
    });

    await waitForCondition(cdp, () => !!document.querySelector('.wbo-replace-transition-fixture [data-wbo-replace-compare]'));
    const result = await cdp.evalFn(async () => {
        const dialog = document.querySelector('.wbo-replace-transition-fixture');
        const controls = dialog.querySelector('.popup-controls');
        const nativeFileBtn = [...controls.children].find(el => el.textContent.trim() === '替换为文件');
        const capture = () => {
            const buttons = [...controls.children].map(el => {
                const r = el.getBoundingClientRect();
                return { left: r.left, top: r.top, width: r.width, height: r.height };
            });
            return {
                buttons,
                transitionDuration: getComputedStyle(nativeFileBtn).transitionDuration,
                controlsTransitionDuration: getComputedStyle(controls).transitionDuration,
                secondaryHeightVar: controls.style.getPropertyValue('--wbo-replace-secondary-height').trim(),
                offsetHeight: nativeFileBtn.offsetHeight,
            };
        };
        const frame1 = capture();
        await new Promise(resolve => setTimeout(resolve, 360));
        const frame2 = capture();
        let maxDrift = 0;
        for (let i = 0; i < frame1.buttons.length; i++) {
            for (const key of ['left', 'top', 'width', 'height']) {
                maxDrift = Math.max(maxDrift, Math.abs(frame1.buttons[i][key] - frame2.buttons[i][key]));
            }
        }
        return {
            frame1Duration: frame1.transitionDuration,
            controlsDuration: frame1.controlsTransitionDuration,
            secondaryHeightPx: Number.parseFloat(frame1.secondaryHeightVar),
            offsetHeight: frame1.offsetHeight,
            maxDrift,
        };
    });

    assert.equal(result.frame1Duration, '0s', JSON.stringify(result));
    assert.equal(result.controlsDuration, '0s', JSON.stringify(result));
    assert.ok(result.secondaryHeightPx >= 37 && result.secondaryHeightPx <= 40, JSON.stringify(result));
    assert.ok(Math.abs(result.secondaryHeightPx - result.offsetHeight) <= 1, JSON.stringify(result));
    assert.ok(result.maxDrift <= 0.5, JSON.stringify(result));
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});

test('desktop replace comparison resizes accurately without drift and fixes settings/view/footer/confirm styles', { timeout: 45000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, base, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({
        characters: [
            {
                avatar: 'old.png',
                name: '旧卡',
                chat: '原聊天',
                data: {
                    name: '旧卡',
                    description: Array.from({ length: 8 }, (_, i) => `旧角色描述第${i + 1}行，足够长以触发底部收起按钮。`).join('\n'),
                    first_mes: '旧版开场白第一行\n共同行\n旧版末尾',
                    extensions: { world: '旧书' },
                },
            },
        ],
        characterId: 0,
        selected_world_info: [],
        worldbooks: {
            旧书: { entries: { 0: { uid: 0, comment: '旧稿', content: '旧正文', key: ['旧触发'] } } },
        },
    }) });

    await cdp.evalFn(() => {
        const dialog = document.createElement('dialog');
        dialog.className = 'popup wbo-replace-desktop-fixture';
        dialog.style.cssText = 'position:fixed; inset:0; width:100vw; height:100vh; max-width:none; max-height:none; margin:0; padding:16px; text-align:center; font-size:20px; border:0; background:transparent;';
        dialog.innerHTML = '<h3>替换角色</h3><div class="popup-controls"><div class="menu_button">从 URL 替换</div><div class="menu_button">从文件替换</div><div class="menu_button popup-button-cancel">否</div></div>';
        document.body.append(dialog);
        dialog.showModal();
        window.pickDesktopFixtureCard = () => {
            const incoming = {
                spec: 'chara_card_v2',
                spec_version: '2.0',
                data: {
                    name: '新卡',
                    description: Array.from({ length: 8 }, (_, i) => `新角色描述第${i + 1}行，足够长以触发底部收起按钮。`).join('\n'),
                    first_mes: '新版开场白第一行\n共同行\n新版末尾',
                    personality: '新性格',
                    character_book: { entries: [{ uid: 0, comment: '旧稿', content: '新正文', key: ['旧触发'] }] },
                    extensions: {
                        regex_scripts: [{
                            id: 'rx-1',
                            scriptName: '脚本一',
                            enabled: true,
                            placement: [1, 2],
                            findRegex: 'a',
                            replaceString: 'b',
                            trimStrings: [],
                            emptyMeta: {},
                            info: '   ',
                        }],
                    },
                },
            };
            const input = dialog.querySelector('[data-wbo-replace-import]');
            const dt = new DataTransfer();
            dt.items.add(new File([JSON.stringify(incoming)], 'new.json', { type: 'application/json' }));
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        };
    });

    await waitForCondition(cdp, () => !!document.querySelector('.wbo-replace-desktop-fixture [data-wbo-replace-import]'));
    await cdp.evalFn(() => window.pickDesktopFixtureCard());
    await waitForCondition(cdp, () => !!document.querySelector('.wbo-replace-comparison [data-replace-section-tab="settings"]'));

    // 1. Desktop resize checks (west, east, north, south) — width/height must track pointer and keep opposite edge anchored
    const resizeCheck = await cdp.evalFn(async () => {
        const modal = document.querySelector('.wbo-replace-comparison');
        const dispatchDrag = async (dir, dx, dy) => {
            const edge = modal.querySelector(`.wbo-resize-edge[data-resize-dir="${dir}"]`);
            const r = edge.getBoundingClientRect();
            const before = modal.getBoundingClientRect();
            const x0 = Math.round(r.left + r.width / 2);
            const y0 = Math.round(r.top + r.height / 2);
            edge.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, clientX: x0, clientY: y0, bubbles: true, cancelable: true }));
            edge.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, clientX: x0 + dx, clientY: y0 + dy, bubbles: true, cancelable: true }));
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const after = modal.getBoundingClientRect();
            edge.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, clientX: x0 + dx, clientY: y0 + dy, bubbles: true, cancelable: true }));
            return { before, after, resized: modal.hasAttribute('data-wbo-desktop-window') && modal.classList.contains('is-positioned') && Boolean(modal.style.getPropertyValue('--wbo-desktop-width')) };
        };
        const west = await dispatchDrag('w', 90, 0);
        const east = await dispatchDrag('e', -60, 0);
        const north = await dispatchDrag('n', 0, 70);
        const south = await dispatchDrag('s', 0, -50);
        return {
            west: { dw: Math.round(west.after.width - west.before.width), rightDrift: Math.abs(west.after.right - west.before.right), resized: west.resized },
            east: { dw: Math.round(east.after.width - east.before.width), leftDrift: Math.abs(east.after.left - east.before.left) },
            north: { dh: Math.round(north.after.height - north.before.height), bottomDrift: Math.abs(north.after.bottom - north.before.bottom) },
            south: { dh: Math.round(south.after.height - south.before.height), topDrift: Math.abs(south.after.top - south.before.top) },
        };
    });
    assert.equal(resizeCheck.west.resized, true, JSON.stringify(resizeCheck));
    assert.ok(Math.abs(resizeCheck.west.dw - (-90)) <= 2, JSON.stringify(resizeCheck));
    assert.ok(resizeCheck.west.rightDrift <= 1.5, JSON.stringify(resizeCheck));
    assert.ok(Math.abs(resizeCheck.east.dw - (-60)) <= 2, JSON.stringify(resizeCheck));
    assert.ok(resizeCheck.east.leftDrift <= 1.5, JSON.stringify(resizeCheck));
    assert.ok(Math.abs(resizeCheck.north.dh - (-70)) <= 2, JSON.stringify(resizeCheck));
    assert.ok(resizeCheck.north.bottomDrift <= 1.5, JSON.stringify(resizeCheck));
    assert.ok(Math.abs(resizeCheck.south.dh - (-50)) <= 2, JSON.stringify(resizeCheck));
    assert.ok(resizeCheck.south.topDrift <= 1.5, JSON.stringify(resizeCheck));

    // 2 & 5. Footer natural button widths & keep-avatar aligned left
    const footerCheck = await cdp.evalFn(() => {
        const footer = document.querySelector('.wbo-replace-comparison .wbo-modal-footer');
        const keep = footer.querySelector('.wbo-replace-keep-avatar');
        const merge = footer.querySelector('[data-wbo-replace-merge]');
        const confirm = footer.querySelector('[data-wbo-replace-confirm]');
        const fr = footer.getBoundingClientRect();
        const kr = keep.getBoundingClientRect();
        const mr = merge.getBoundingClientRect();
        const cr = confirm.getBoundingClientRect();
        return {
            display: getComputedStyle(footer).display,
            keepLeft: kr.left - fr.left,
            mergeWidthRatio: mr.width / fr.width,
            confirmWidthRatio: cr.width / fr.width,
            rightGap: fr.right - cr.right,
            noOverlap: kr.right < mr.left && mr.right < cr.left,
        };
    });
    assert.equal(footerCheck.display, 'flex', JSON.stringify(footerCheck));
    assert.ok(footerCheck.noOverlap, JSON.stringify(footerCheck));
    assert.ok(footerCheck.mergeWidthRatio < 0.35 && footerCheck.confirmWidthRatio < 0.35, JSON.stringify(footerCheck));

    // 3 & 5. Greetings view: view-switch 4 buttons aligned & decision right-aligned
    await cdp.clickSelector('[data-replace-section-tab="greetings"]');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-section-body="greetings"]:not([hidden]) .wbo-replace-view-switch'));
    const greetingCheck = await cdp.evalFn(() => {
        const btns = [...document.querySelectorAll('[data-replace-section-body="greetings"] .wbo-replace-view-switch > button')];
        const rects = btns.map(b => {
            const r = b.getBoundingClientRect();
            return { text: b.textContent.trim(), left: r.left, right: r.right, top: r.top, height: r.height, midY: r.top + r.height / 2 };
        });
        const decision = document.querySelector('.wbo-greeting-decision');
        const decisionLabel = decision.querySelector('.wbo-greeting-decision-label');
        const decisionActions = decision.querySelector('.wbo-replace-content-actions');
        const dr = decision.getBoundingClientRect();
        const lr = decisionLabel.getBoundingClientRect();
        const ar = decisionActions.getBoundingClientRect();
        const heights = rects.map(r => r.height);
        const midYs = rects.map(r => r.midY);
        const overlaps = rects.some((r, i) => i > 0 && r.left < rects[i - 1].right - 0.5);
        return {
            count: rects.length,
            heightSpread: Math.max(...heights) - Math.min(...heights),
            midYSpread: Math.max(...midYs) - Math.min(...midYs),
            overlaps,
            decisionJustify: getComputedStyle(decision).justifyContent,
            decisionGap: Math.round(ar.left - lr.right),
            decisionRightGap: Math.round(dr.right - ar.right),
        };
    });
    assert.equal(greetingCheck.count, 4, JSON.stringify(greetingCheck));
    assert.ok(greetingCheck.heightSpread <= 1, JSON.stringify(greetingCheck));
    assert.ok(greetingCheck.midYSpread <= 1, JSON.stringify(greetingCheck));
    assert.equal(greetingCheck.overlaps, false, JSON.stringify(greetingCheck));
    assert.ok(['flex-end', 'flow-end'].includes(greetingCheck.decisionJustify), JSON.stringify(greetingCheck));
    assert.ok(greetingCheck.decisionGap >= 10 && greetingCheck.decisionGap <= 14, JSON.stringify(greetingCheck));
    assert.ok(greetingCheck.decisionRightGap <= 16, JSON.stringify(greetingCheck));

    // 2 & 4. Settings view: transparent non-sticky .wbo-settings-filters, batch preset unobstructed, tiered labels & bottom collapse
    await cdp.clickSelector('[data-replace-section-tab="settings"]');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-section-body="settings"]:not([hidden]) .wbo-settings-filter-row'));
    const settingsCheck = await cdp.evalFn(() => {
        const row = document.querySelector('.wbo-settings-filter-row');
        const filters = row.querySelector('.wbo-settings-filters');
        const batchOld = row.querySelector('[data-batch-preset="settings-old"]');
        const fr = filters.getBoundingClientRect();
        const br = batchOld.getBoundingClientRect();
        const expandBtn = document.querySelector('[data-setting-expand="description"]');
        expandBtn.click();
        const body = document.querySelector('[data-setting-body="description"]');
        const readerToggle = body.querySelector('[data-reader-action="full"]');
        const collapseBtn = body.querySelector('[data-setting-collapse="description"]');
        const beforeCollapse = {
            expandText: expandBtn.firstChild.textContent,
            readerText: readerToggle.textContent,
            hasCollapse: Boolean(collapseBtn),
            expandBorderWidth: getComputedStyle(expandBtn).borderTopWidth,
            readerBorderWidth: getComputedStyle(readerToggle).borderTopWidth,
        };
        collapseBtn.click();
        return {
            filtersBg: getComputedStyle(filters).backgroundColor,
            filtersPosition: getComputedStyle(filters).position,
            rowPosition: getComputedStyle(row).position,
            batchUnobstructed: br.left >= fr.right - 0.5 || br.top >= fr.bottom - 0.5,
            beforeCollapse,
            afterHidden: body.hidden,
            afterExpandText: expandBtn.firstChild.textContent,
        };
    });
    assert.equal(settingsCheck.filtersPosition, 'static', JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.filtersBg, 'rgba(0, 0, 0, 0)', JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.rowPosition, 'sticky', JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.batchUnobstructed, true, JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.beforeCollapse.expandText, '收起', JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.beforeCollapse.readerText, '展开完整正文', JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.beforeCollapse.hasCollapse, true, JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.beforeCollapse.expandBorderWidth, '1px', JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.beforeCollapse.readerBorderWidth, '1px', JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.afterHidden, true, JSON.stringify(settingsCheck));
    assert.equal(settingsCheck.afterExpandText, '展开', JSON.stringify(settingsCheck));

    // 6. Confirm modal isolation inside centered oversized native <dialog>
    await cdp.clickSelector('[data-replace-section-tab="settings"]');
    await cdp.clickSelector('[data-batch-preset="settings-old"]');
    await cdp.clickSelector('.wbo-replace-comparison .wbo-modal-close');
    await waitForCondition(cdp, () => !!document.querySelector('.wbo-replace-confirm-modal'));
    const confirmCheck = await cdp.evalFn(() => {
        const modal = document.querySelector('.wbo-replace-confirm-modal');
        const msg = modal.querySelector('.wbo-replace-message');
        const footer = modal.querySelector('.wbo-modal-footer');
        const body = modal.querySelector('.wbo-modal-body');
        const fr = footer.getBoundingClientRect();
        const mr = msg.getBoundingClientRect();
        return {
            modalTextAlign: getComputedStyle(modal).textAlign,
            msgTextAlign: getComputedStyle(msg).textAlign,
            msgFontSize: getComputedStyle(msg).fontSize,
            footerTopBorder: getComputedStyle(footer).borderTopWidth,
            alignedLeft: Math.abs(fr.left - mr.left) <= 1,
            alignedRight: Math.abs(fr.right - mr.right) <= 1,
            bodyPaddingLeft: getComputedStyle(body).paddingLeft,
        };
    });
    assert.equal(confirmCheck.modalTextAlign, 'left', JSON.stringify(confirmCheck));
    assert.equal(confirmCheck.msgTextAlign, 'left', JSON.stringify(confirmCheck));
    assert.equal(confirmCheck.msgFontSize, '13px', JSON.stringify(confirmCheck));
    assert.equal(confirmCheck.footerTopBorder, '1px', JSON.stringify(confirmCheck));
    assert.ok(confirmCheck.alignedLeft && confirmCheck.alignedRight, JSON.stringify(confirmCheck));
    await cdp.clickSelector('[data-replace-cf-cancel]');

    // 7. Script card readability & desktop --mainFontSize clamp scaling
    const scriptCheck = await cdp.evalFn(() => {
        const card = document.querySelector('.wbo-replace-script-card');
        const text = card?.textContent || '';
        const summary = card?.querySelector('.wbo-replace-script-compact-fields')?.textContent || '';
        return {
            hasArrowEmpty: /未设置 →|→ 未设置/.test(text),
            summary,
        };
    });
    assert.equal(scriptCheck.hasArrowEmpty, false, JSON.stringify(scriptCheck));
    assert.match(scriptCheck.summary, /脚本启用：启用/, JSON.stringify(scriptCheck));
    assert.match(scriptCheck.summary, /用户输入、AI 输出/, JSON.stringify(scriptCheck));

    await cdp.clickSelector('[data-replace-section-tab="greetings"]');
    await waitForCondition(cdp, () => !!document.querySelector('[data-replace-section-body="greetings"]:not([hidden]) .wbo-compact-line'));
    const fontClamp = await cdp.evalFn(() => {
        const readSize = (val) => {
            document.documentElement.style.setProperty('--mainFontSize', val);
            const el = document.querySelector('[data-replace-section-body="greetings"] .wbo-compact-line');
            return getComputedStyle(el).fontSize;
        };
        const at17 = readSize('17px');
        const at26 = readSize('26px');
        document.documentElement.style.removeProperty('--mainFontSize');
        return { at17, at26 };
    });
    assert.equal(fontClamp.at17, '17px', JSON.stringify(fontClamp));
    assert.equal(fontClamp.at26, '18px', JSON.stringify(fontClamp));

    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});
