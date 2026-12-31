import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

async function countMagentaPixels(cdp, area) {
    const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return cdp.evalFn(async (png, sample) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + png;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const scaleX = image.width / innerWidth;
        const scaleY = image.height / innerHeight;
        const left = Math.max(0, Math.floor(sample.x * scaleX));
        const top = Math.max(0, Math.floor(sample.y * scaleY));
        const width = Math.max(1, Math.min(image.width - left, Math.ceil(sample.width * scaleX)));
        const height = Math.max(1, Math.min(image.height - top, Math.ceil(sample.height * scaleY)));
        const pixels = context.getImageData(left, top, width, height).data;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i] > 220 && pixels[i + 1] < 60 && pixels[i + 2] > 220) count++;
        }
        return count;
    }, screenshot.data, area);
}

export async function verifyEntrySearchVisuals({ cdp, suite, waitForCondition }) {
    const cardState = await cdp.evalFn(() => {
        const card = document.querySelector('#wbo-es-results [data-worldbook="搜索书01"]');
        const ungroupedCard = document.querySelector('#wbo-es-results [data-worldbook="搜索书03"]');
        const head = card?.querySelector('.wbo-es-book-head');
        const title = card?.querySelector('.wbo-es-book-title');
        const counts = [...(card?.querySelectorAll('.wbo-es-book-meta') || [])];
        const details = card?.querySelector('.wbo-es-entry');
        const preview = details?.querySelector('.wbo-es-entry-preview');
        const bodyWrap = details?.querySelector('.wbo-es-entry-body-wrap');
        const bodyScroll = details?.querySelector('.wbo-es-entry-body-scroll');
        const body = details?.querySelector('.wbo-es-entry-body');
        const entryTitle = details?.querySelector('.wbo-es-entry-title');
        const titleStyle = title ? getComputedStyle(title) : null;
        const entryTitleStyle = entryTitle ? getComputedStyle(entryTitle) : null;
        const headStyle = head ? getComputedStyle(head) : null;
        const bodyScrollStyle = bodyScroll ? getComputedStyle(bodyScroll) : null;
        const bodyStyle = body ? getComputedStyle(body) : null;
        const bookAction = card?.querySelector('.wbo-es-book-actions [data-es-inplugin]');
        const actionStyle = bookAction ? getComputedStyle(bookAction) : null;
        const bg = headStyle?.backgroundColor || '';
        const alpha = /^rgba\(/i.test(bg) ? Number(bg.match(/,\s*([\d.]+)\s*\)$/)?.[1]) : 1;
        return {
            cardExists: Boolean(card),
            bookIconCount: card?.querySelectorAll('.wbo-es-book-glyph').length || 0,
            bookSvgCount: card?.querySelectorAll('.wbo-es-book-glyph svg').length || 0,
            countPills: counts.length,
            countText: counts[0]?.textContent.trim() || '',
            titleText: title?.textContent.trim() || '',
            metaLabelCount: card?.querySelectorAll('.wbo-es-book-meta').length || 0,
            entryCount: card?.querySelectorAll('.wbo-es-entry').length || 0,
            previewVisible: Boolean(preview?.getClientRects().length),
            previewText: preview?.textContent.trim() || '',
            bodyVisible: Boolean(bodyWrap?.getClientRects().length),
            detailsOpen: Boolean(details?.open),
            bodyDisplay: body ? getComputedStyle(body).display : 'missing',
            bodyWhiteSpace: body ? getComputedStyle(body).whiteSpace : '',
            bodyBorder: body ? getComputedStyle(body).borderTopWidth : '',
            bodyColor: bodyStyle?.color || '',
            bodyScrollMaxHeight: bodyScrollStyle ? parseFloat(bodyScrollStyle.maxHeight) : 0,
            bodyScrollBackground: bodyScrollStyle?.backgroundColor || '',
            bodyScrollRadius: bodyScrollStyle?.borderTopLeftRadius || '',
            bodyScrollPadding: bodyScrollStyle?.paddingTop || '',
            bodyHighlights: body?.querySelectorAll('mark').length || 0,
            previewHighlights: preview?.querySelectorAll('mark').length || 0,
            keyLabel: details?.querySelector('.wbo-es-meta-label')?.textContent.trim() || '',
            matchBadges: card?.querySelectorAll('.wbo-es-tag-hit').length || 0,
            bodyScrollerExists: Boolean(bodyScroll),
            collapseButtonCount: details?.querySelectorAll('.wbo-es-entry-collapse').length || 0,
            entryTitleWeight: entryTitleStyle ? Number(entryTitleStyle.fontWeight) : 0,
            entryTitleSize: entryTitleStyle ? parseFloat(entryTitleStyle.fontSize) : 0,
            entryTitleColor: entryTitleStyle?.color || '',
            bookTitleSize: titleStyle ? parseFloat(titleStyle.fontSize) : 0,
            previewClamp: preview ? getComputedStyle(preview).webkitLineClamp : '',
            closeRadius: getComputedStyle(document.querySelector('.wbo-es-window .wbo-modal-close')).borderRadius,
            titleSize: titleStyle ? parseFloat(titleStyle.fontSize) : 0,
            titleWeight: titleStyle ? Number(titleStyle.fontWeight) : 0,
            sticky: headStyle?.position || '',
            headAlpha: alpha === undefined ? 1 : Number(alpha),
            cardOverflowY: card ? getComputedStyle(card).overflowY : '',
            actionText: [...(card?.querySelectorAll('.wbo-es-book-actions button') || [])].map(x => x.textContent.trim()),
            actionLabels: [...(card?.querySelectorAll('.wbo-es-book-actions button') || [])].map(x => x.getAttribute('aria-label') || x.textContent.trim()),
            actionIconsOk: Boolean(card?.querySelector('.wbo-es-book-actions [data-es-inplugin] svg'))
                && Boolean(card?.querySelector('.wbo-es-book-actions [data-es-open] svg')),
            entryIconCount: card?.querySelectorAll('.wbo-es-entry-actions .wbo-es-icon-act svg').length || 0,
            groupSpanText: card?.querySelector('.wbo-es-book-meta-group')?.textContent.trim() || '',
            countSpanText: card?.querySelector('.wbo-es-book-meta-count')?.textContent.trim() || '',
            actionBorderWidth: actionStyle?.borderTopWidth || '',
            actionRadius: actionStyle?.borderTopLeftRadius || '',
            actionBackground: actionStyle?.backgroundColor || '',
            actionMinHeight: actionStyle?.minHeight || '',
            actionHeight: bookAction ? bookAction.getBoundingClientRect().height : 0,
            pluginTarget: bookAction?.getAttribute('data-es-inplugin') || '',
            nativeTarget: card?.querySelector('.wbo-es-book-actions [data-es-open]')?.getAttribute('data-es-open') || '',
            ungroupedTitle: ungroupedCard?.querySelector('.wbo-es-book-title')?.textContent.trim() || '',
            ungroupedMetaText: ungroupedCard?.querySelector('.wbo-es-book-meta')?.textContent.trim() || '',
            ungroupedMetaCount: ungroupedCard?.querySelectorAll('.wbo-es-book-meta').length || 0,
        };
    });
    assert.equal(cardState.cardExists, true);
    assert.equal(cardState.bookIconCount, 1, 'a book glyph anchors each book heading');
    assert.equal(cardState.bookSvgCount, 1, 'the book glyph renders independently of host icon fonts');
    assert.equal(cardState.countPills, 1, 'each book has one hit-count capsule');
    assert.equal(cardState.groupSpanText, '搜索分组 2');
    assert.equal(cardState.countSpanText, '· 命中 9 条');
    assert.equal(cardState.metaLabelCount, 1, 'book group and hit count share one metadata pill');
    assert.equal(cardState.titleText, '自定义别名', 'the configured display alias remains visible');
    assert.equal(cardState.pluginTarget, '搜索书01', 'plugin actions keep using the real worldbook name');
    assert.equal(cardState.nativeTarget, '搜索书01', 'native actions keep using the real worldbook name');
    assert.equal(cardState.ungroupedTitle, '搜索书03');
    assert.equal(cardState.ungroupedMetaText, '命中 1 条', 'ungrouped books show concise hit count');
    assert.equal(cardState.ungroupedMetaCount, 1);
    assert.equal(cardState.entryCount, 8, 'the per-book preview remains capped at eight');
    assert.equal(cardState.previewVisible, true, 'collapsed entries show a short preview');
    assert.ok(cardState.previewText.includes('"我不这么觉得"'), 'encoded quote entities display as normal quotation marks');
    assert.equal(cardState.previewText.includes('&quot;'), false, 'the summary does not expose escaped HTML entity text');
    assert.equal(cardState.bodyVisible, false, 'collapsed entries hide the full body: ' + JSON.stringify(cardState));
    assert.equal(cardState.previewClamp, '2');
    assert.equal(cardState.bodyWhiteSpace, 'pre-wrap');
    assert.equal(cardState.bodyBorder, '0px', 'expanded text has no second frame');
    assert.notEqual(cardState.bodyScrollBackground, 'rgba(0, 0, 0, 0)', 'the body scroll region has a very light filled surface');
    assert.ok(parseFloat(cardState.bodyScrollRadius) >= 6, 'the body surface has soft rounded corners');
    assert.ok(parseFloat(cardState.bodyScrollPadding) >= 8, 'the body text has comfortable inner padding');
    assert.ok(cardState.bodyScrollMaxHeight <= 260, 'the body region uses the 260px maximum');
    assert.equal(cardState.entryTitleWeight, 600, 'entry titles use a clear medium-bold weight');
    assert.ok(cardState.entryTitleSize < cardState.bookTitleSize, 'entry titles remain smaller than book titles');
    assert.notEqual(cardState.entryTitleColor, cardState.bodyColor, 'entry titles are visually darker than body text');
    assert.equal(cardState.bodyHighlights, 0, 'the full body is loaded lazily only when expanded');
    assert.ok(cardState.previewHighlights > 0, 'keyword highlighting remains in the visible search preview');
    assert.equal(cardState.matchBadges, 0, 'redundant title/body match badges are removed');
    assert.equal(cardState.keyLabel, '触发词：');
    assert.equal(cardState.bodyScrollerExists, true);
    assert.equal(cardState.collapseButtonCount, 0, 'the redundant bottom collapse button is removed');
    assert.equal(cardState.closeRadius, '50%', 'the close control keeps its circular treatment');
    assert.equal(cardState.titleSize, 15);
    assert.equal(cardState.titleWeight, 700);
    assert.equal(cardState.sticky, 'sticky');
    assert.equal(cardState.headAlpha, 1, 'the sticky heading background is opaque');
    assert.equal(cardState.cardOverflowY, 'visible', 'the card does not trap sticky scrolling');
    assert.ok(cardState.actionLabels.includes('插件查看'));
    assert.ok(cardState.actionLabels.includes('原生打开'));
    assert.ok(cardState.actionText.includes('角色聊天 (2)'), 'role access retains the owner count');
    assert.equal(cardState.actionIconsOk, true, 'book actions use inline SVG icon buttons');
    assert.ok(cardState.entryIconCount >= 2, 'entry actions use inline SVG icon buttons');
    assert.equal(cardState.actionBorderWidth, '0px', 'icon actions stay borderless at rest');
    assert.equal(cardState.actionBackground, 'rgba(0, 0, 0, 0)', 'icon actions stay quiet and borderless until hovered');
    assert.ok(cardState.actionHeight >= 24 && cardState.actionHeight <= 28, 'book icon buttons stay ~26px: ' + JSON.stringify(cardState));

    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const actionFocus = await cdp.evalFn(() => {
        const action = document.querySelector('#wbo-es-results .wbo-es-book-actions [data-es-inplugin]');
        const rect = action.getBoundingClientRect();
        const baseBackground = getComputedStyle(action).backgroundColor;
        action.focus({ preventScroll: true });
        const style = getComputedStyle(action);
        const result = {
            focused: document.activeElement === action,
            focusVisible: action.matches(':focus-visible'),
            outlineWidth: style.outlineWidth,
            outlineStyle: style.outlineStyle,
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
            baseBackground,
        };
        action.blur();
        return result;
    });
    assert.equal(actionFocus.focused, true, 'book actions remain keyboard focusable');
    assert.equal(actionFocus.focusVisible, true, 'keyboard focus receives the visible focus treatment');
    assert.equal(actionFocus.outlineWidth, '2px');
    assert.equal(actionFocus.outlineStyle, 'solid');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: actionFocus.x, y: actionFocus.y });
    await new Promise((resolve) => setTimeout(resolve, 140));
    const actionHover = await cdp.evalFn(() => {
        const action = document.querySelector('#wbo-es-results .wbo-es-book-actions [data-es-inplugin]');
        return { hovered: action.matches(':hover'), background: getComputedStyle(action).backgroundColor };
    });
    assert.equal(actionHover.hovered, true, 'the desktop action responds to pointer hover');
    assert.notEqual(actionHover.background, actionFocus.baseBackground, 'hover has a distinct light surface');

    const desktopShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(suite, 'screenshots', 'entry-search-desktop.png'), Buffer.from(desktopShot.data, 'base64'));

    const desktopSticky = await cdp.evalFn(async () => {
        const list = document.querySelector('#wbo-es-results');
        const card = list.querySelector('.wbo-es-book-card');
        list.scrollTop = 160;
        await new Promise(requestAnimationFrame);
        const head = card.querySelector('.wbo-es-book-head');
        const listRect = list.getBoundingClientRect();
        const headRect = head.getBoundingClientRect();
        const probe = document.createElement('span');
        probe.className = 'wbo-es-sticky-bleed-probe';
        Object.assign(probe.style, {
            position: 'absolute', left: '1px', top: `${list.scrollTop}px`, width: '22px', height: '22px',
            background: '#ff00ff', zIndex: '1', pointerEvents: 'none',
        });
        card.style.position = 'relative';
        card.appendChild(probe);
        return {
            sample: { x: headRect.left + 2, y: listRect.top + 2, width: 12, height: 12 },
            downDelta: headRect.top - listRect.top,
        };
    });
    assert.ok(Math.abs(desktopSticky.downDelta) <= 2, 'desktop sticky header reaches the shared scroll edge');
    const desktopCornerLeak = await countMagentaPixels(cdp, desktopSticky.sample);
    assert.equal(desktopCornerLeak, 0, 'desktop screenshot shows no bright content through the sticky corner');
    const desktopStickyShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(suite, 'screenshots', 'entry-search-sticky-desktop.png'),
        Buffer.from(desktopStickyShot.data, 'base64'));
    const desktopScrollUp = await cdp.evalFn(async () => {
        const list = document.querySelector('#wbo-es-results');
        list.scrollTop = 92;
        await new Promise(requestAnimationFrame);
        const head = list.querySelector('.wbo-es-book-head');
        return Math.abs(head.getBoundingClientRect().top - list.getBoundingClientRect().top);
    });
    assert.ok(desktopScrollUp <= 2, 'desktop sticky stays sealed while scrolling upward');
    await cdp.evalFn(() => {
        document.querySelector('.wbo-es-sticky-bleed-probe')?.remove();
        document.querySelector('#wbo-es-results').scrollTop = 0;
    });

    const themeReadings = await cdp.evalFn(async () => {
        const modal = document.querySelector('.wbo-es-window');
        const head = document.querySelector('#wbo-es-results .wbo-es-book-head');
        const title = document.querySelector('#wbo-es-results .wbo-es-book-title');
        const card = document.querySelector('#wbo-es-results .wbo-es-book-card');
        const bodyScroll = document.querySelector('#wbo-es-results .wbo-es-entry-body-scroll');
        const body = document.querySelector('#wbo-es-results .wbo-es-entry-body');
        const originalClass = modal.className;
        const originalPalette = modal.getAttribute('data-wbo-palette');
        const originalHostBg = modal.style.getPropertyValue('--wbo-modal-host-bg');
        const readings = [];
        const colorChannels = (value) => {
            const srgb = String(value).match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i);
            if (srgb) return srgb.slice(1, 4).map((channel) => Number(channel) * 255);
            const rgb = String(value).match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
            return rgb ? rgb.slice(1, 4).map(Number) : null;
        };
        for (const palette of ['default', 'ink', 'warm', 'sakura', 'host']) {
            for (const mode of ['light', 'dark']) {
                if (palette === 'default') modal.removeAttribute('data-wbo-palette');
                else modal.setAttribute('data-wbo-palette', palette);
                modal.classList.toggle('wbo-theme-light', mode === 'light');
                modal.classList.toggle('wbo-theme-dark', mode === 'dark');
                if (palette === 'host') {
                    modal.style.setProperty('--wbo-modal-host-bg', mode === 'light' ? '#f4f0e8' : '#222832');
                }
                await new Promise((resolve) => setTimeout(resolve, 140));
                const bg = getComputedStyle(head).backgroundColor;
                const modalStyle = getComputedStyle(modal);
                const roleBtn = modal.querySelector('.wbo-es-book-actions [data-es-char-book]');
                const iconBtn = modal.querySelector('.wbo-es-book-actions [data-es-inplugin]');
                const actionStyle = getComputedStyle(roleBtn || iconBtn);
                const iconStyle = getComputedStyle(iconBtn);
                const bodyScrollStyle = getComputedStyle(bodyScroll);
                const bodyRgb = colorChannels(bodyScrollStyle.backgroundColor);
                const cardRgb = colorChannels(getComputedStyle(card).backgroundColor);
                const bodyColor = getComputedStyle(body).color;
                const bodyTextRgb = colorChannels(bodyColor);
                const titleTextRgb = colorChannels(getComputedStyle(title).color);
                const bodyAlpha = Number(bodyColor.match(/\/\s*([\d.]+)\s*\)/)?.[1] || 1);
                readings.push({
                    palette,
                    mode,
                    background: bg,
                    alpha: /^rgba\(/i.test(bg) ? Number(bg.match(/,\s*([\d.]+)\s*\)$/)?.[1]) : 1,
                    titleColor: getComputedStyle(title).color,
                    bodyColor,
                    bodyTextAlpha: bodyAlpha,
                    bodyTextDelta: bodyTextRgb && titleTextRgb
                        ? Math.max(...bodyTextRgb.map((channel, index) => Math.abs(channel - titleTextRgb[index])))
                        : null,
                    bodyBackground: bodyScrollStyle.backgroundColor,
                    bodySurfaceDelta: bodyRgb && cardRgb
                        ? Math.max(...bodyRgb.map((channel, index) => Math.abs(channel - cardRgb[index])))
                        : null,
                    bodyBorderWidth: bodyScrollStyle.borderTopWidth,
                    bodyBorderColor: bodyScrollStyle.borderTopColor,
                    actionBackground: actionStyle.backgroundColor,
                    actionBgToken: actionStyle.getPropertyValue('--wbo-bg'),
                    actionElevatedToken: actionStyle.getPropertyValue('--wbo-bg-elevated'),
                    modalElevatedToken: modalStyle.getPropertyValue('--wbo-bg-elevated'),
                    actionBorderWidth: actionStyle.borderTopWidth,
                    actionOpacity: actionStyle.opacity,
                    iconColor: iconStyle.color,
                });
            }
        }
        modal.setAttribute('data-wbo-palette', 'host');
        modal.classList.add('wbo-theme-light');
        modal.classList.remove('wbo-theme-dark');
        modal.style.setProperty('--wbo-modal-host-bg', '#fff2e5');
        await new Promise((resolve) => setTimeout(resolve, 140));
        const hostBefore = getComputedStyle(head).backgroundColor;
        const hostRoleBtn = modal.querySelector('.wbo-es-book-actions [data-es-char-book]');
        const hostActionBefore = getComputedStyle(hostRoleBtn || modal.querySelector('.wbo-es-book-actions [data-es-inplugin]')).backgroundColor;
        const hostElevatedBefore = getComputedStyle(modal.querySelector('.wbo-es-book-actions [data-es-inplugin]')).getPropertyValue('--wbo-bg-elevated');
        modal.style.setProperty('--wbo-modal-host-bg', '#233142');
        await new Promise((resolve) => setTimeout(resolve, 140));
        const hostAfter = getComputedStyle(head).backgroundColor;
        const hostActionAfter = getComputedStyle(hostRoleBtn || modal.querySelector('.wbo-es-book-actions [data-es-inplugin]')).backgroundColor;
        const hostElevatedAfter = getComputedStyle(modal.querySelector('.wbo-es-book-actions [data-es-inplugin]')).getPropertyValue('--wbo-bg-elevated');
        modal.className = originalClass;
        if (originalPalette === null) modal.removeAttribute('data-wbo-palette');
        else modal.setAttribute('data-wbo-palette', originalPalette);
        if (originalHostBg) modal.style.setProperty('--wbo-modal-host-bg', originalHostBg);
        else modal.style.removeProperty('--wbo-modal-host-bg');
        return {
            readings,
            hostRespondsWhileOpen: hostBefore !== hostAfter,
            hostActionsRespondWhileOpen: hostActionBefore !== hostActionAfter,
            hostActionBefore,
            hostActionAfter,
            hostElevatedBefore,
            hostElevatedAfter,
        };
    });
    assert.equal(themeReadings.readings.length, 10, 'all five theme palettes are sampled in light and dark mode');
    assert.ok(themeReadings.readings.every((sample) => sample.alpha === 1 && sample.titleColor !== 'transparent'),
        'book headings stay opaque and readable across all palette modes: ' + JSON.stringify(themeReadings.readings));
    assert.ok(themeReadings.readings.every((sample) => sample.bodyBorderWidth === '1px'
        && sample.bodyBorderColor !== 'rgba(0, 0, 0, 0)'
        && sample.bodyColor !== sample.titleColor
        && sample.bodyTextAlpha >= 0.95
        && sample.bodyTextDelta !== null && sample.bodyTextDelta <= 20
        && sample.bodySurfaceDelta !== null && sample.bodySurfaceDelta <= 20),
    'body panels stay lightly filled, softly edged, and use normal text contrast across themes: '
        + JSON.stringify(themeReadings.readings));
    assert.ok(new Set(themeReadings.readings.map((sample) => sample.background)).size >= 5,
        'the five palettes resolve to their own theme surfaces');
    assert.ok(themeReadings.readings.every((sample) => sample.actionBackground !== 'rgba(0, 0, 0, 0)'
        && sample.actionBorderWidth === '1px' && sample.actionOpacity === '1' && sample.iconColor !== 'rgba(0, 0, 0, 0)'),
    'buttons retain theme surfaces/borders and icon actions retain readable contrast across palettes: ' + JSON.stringify(themeReadings.readings));
    assert.ok(new Set(themeReadings.readings.map((sample) => sample.actionBackground)).size >= 2,
        'action button surfaces distinguish light and dark themes');
    assert.equal(themeReadings.hostRespondsWhileOpen, true, 'host palette surface updates while the modal stays open');
    assert.equal(themeReadings.hostActionsRespondWhileOpen, true,
        'host palette changes reach action surfaces while open: ' + JSON.stringify(themeReadings));

    const hostStickyScroll = await cdp.evalFn(async () => {
        const modal = document.querySelector('.wbo-es-window');
        const list = document.querySelector('#wbo-es-results');
        const head = list.querySelector('.wbo-es-book-head');
        const originalClass = modal.className;
        const originalPalette = modal.getAttribute('data-wbo-palette');
        const originalHostBg = modal.style.getPropertyValue('--wbo-modal-host-bg');
        modal.setAttribute('data-wbo-palette', 'host');
        modal.classList.add('wbo-theme-light');
        modal.classList.remove('wbo-theme-dark');
        modal.style.setProperty('--wbo-modal-host-bg', '#f4f0e8');
        list.scrollTop = 150;
        await new Promise(requestAnimationFrame);
        const listRect = list.getBoundingClientRect();
        const downDelta = head.getBoundingClientRect().top - listRect.top;
        const downBackground = getComputedStyle(head).backgroundColor;
        modal.style.setProperty('--wbo-modal-host-bg', '#263548');
        list.scrollTop = 78;
        await new Promise(requestAnimationFrame);
        await new Promise((resolve) => setTimeout(resolve, 140));
        const upDelta = head.getBoundingClientRect().top - list.getBoundingClientRect().top;
        const upBackground = getComputedStyle(head).backgroundColor;
        modal.className = originalClass;
        if (originalPalette === null) modal.removeAttribute('data-wbo-palette');
        else modal.setAttribute('data-wbo-palette', originalPalette);
        if (originalHostBg) modal.style.setProperty('--wbo-modal-host-bg', originalHostBg);
        else modal.style.removeProperty('--wbo-modal-host-bg');
        return { downDelta, upDelta, downBackground, upBackground };
    });
    assert.ok(Math.abs(hostStickyScroll.downDelta) <= 2 && Math.abs(hostStickyScroll.upDelta) <= 2,
        'host-follow headers stay at the shared edge in both scroll directions: ' + JSON.stringify(hostStickyScroll));
    assert.notEqual(hostStickyScroll.downBackground, hostStickyScroll.upBackground,
        'host surface changes reach the sticky header while the results stay open');

    await cdp.evalFn(async () => {
        document.querySelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry > summary').click();
    });
    await waitForCondition(cdp, () => (document.querySelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry-body')?.textContent || '').includes('第二行保留换行'), 5000);
    // Cached body text may precede the scheduled scroll correction.
    await cdp.evalFn(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))));
    const expanded = await cdp.evalFn(() => {
        const entry = document.querySelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry');
        const summary = entry.querySelector(':scope > summary');
        const scroll = entry.querySelector('.wbo-es-entry-body-scroll');
        const list = document.querySelector('#wbo-es-results');
        const head = entry.closest('.wbo-es-book-card').querySelector('.wbo-es-book-head');
        const nativeJump = summary.querySelector('.wbo-es-entry-actions [data-es-open]');
        scroll.scrollTop = scroll.scrollHeight;
        const endReached = scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2;
        const maxHeight = parseFloat(getComputedStyle(scroll).maxHeight);
        const summaryRect = summary.getBoundingClientRect();
        const listRect = list.getBoundingClientRect();
        const headRect = head.getBoundingClientRect();
        return {
            open: entry.open,
            previewVisible: Boolean(entry.querySelector('.wbo-es-entry-preview').getClientRects().length),
            bodyVisible: Boolean(entry.querySelector('.wbo-es-entry-body-wrap').getClientRects().length),
            text: entry.querySelector('.wbo-es-entry-body').textContent,
            endReached,
            scrollHeight: scroll.scrollHeight,
            clientHeight: scroll.clientHeight,
            maxHeight,
            summaryTop: summaryRect.top,
            summaryBottom: summaryRect.bottom,
            summaryHeight: summaryRect.height,
            summaryVisibleTop: Math.max(listRect.top, headRect.bottom),
            summaryDisplay: getComputedStyle(summary).display,
            entryTitle: summary.querySelector('.wbo-es-entry-title')?.textContent.trim() || '',
            collapseButtonCount: entry.querySelectorAll('.wbo-es-entry-collapse').length,
            scrollBackground: getComputedStyle(scroll).backgroundColor,
            scrollRadius: getComputedStyle(scroll).borderTopLeftRadius,
            scrollPadding: getComputedStyle(scroll).paddingTop,
            scrollPaddingLeft: getComputedStyle(scroll).paddingLeft,
            scrollPaddingRight: getComputedStyle(scroll).paddingRight,
            scrollBorderWidth: getComputedStyle(scroll).borderTopWidth,
            scrollBorderColor: getComputedStyle(scroll).borderTopColor,
            bodyColor: getComputedStyle(entry.querySelector('.wbo-es-entry-body')).color,
            bodyHighlights: entry.querySelector('.wbo-es-entry-body').querySelectorAll('mark').length,
            entryTitleColor: getComputedStyle(summary.querySelector('.wbo-es-entry-title')).color,
            rightEdgeDelta: Math.abs(scroll.getBoundingClientRect().right - nativeJump.getBoundingClientRect().right),
        };
    });
    assert.equal(expanded.open, true);
    assert.equal(expanded.previewVisible, false, 'expanded entries replace rather than duplicate the summary');
    assert.equal(expanded.bodyVisible, true);
    assert.ok(expanded.bodyHighlights > 0, 'the lazily loaded full body preserves keyword highlighting');
    assert.ok(expanded.summaryTop >= expanded.summaryVisibleTop - 1,
        'expanded title rows stay visible below the sticky book heading: ' + JSON.stringify(expanded));
    assert.match(expanded.text, /第二行保留换行/);
    assert.ok(expanded.scrollHeight > expanded.clientHeight, 'long bodies scroll within their own content region');
    assert.ok(expanded.endReached, 'the content scroller reaches its final line');
    assert.ok(expanded.maxHeight <= 260, 'expanded content stays within the 260px maximum');
    assert.equal(expanded.collapseButtonCount, 0, 'there is no extra control below the final body line');
    assert.notEqual(expanded.scrollBackground, 'rgba(0, 0, 0, 0)');
    assert.ok(parseFloat(expanded.scrollRadius) >= 6);
    assert.equal(expanded.scrollPadding, '10px');
    assert.equal(expanded.scrollPaddingLeft, '14px');
    assert.equal(expanded.scrollPaddingRight, '14px');
    assert.equal(expanded.scrollBorderWidth, '1px');
    assert.notEqual(expanded.scrollBorderColor, 'rgba(0, 0, 0, 0)');
    assert.notEqual(expanded.bodyColor, expanded.entryTitleColor, 'the semibold entry title stays distinct from normal body text');
    assert.ok(expanded.rightEdgeDelta <= 1.5,
        'the body panel right edge aligns to the native locate action: ' + JSON.stringify(expanded));
    const expandedScreenshot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(suite, 'screenshots', 'entry-search-expanded-body.png'), Buffer.from(expandedScreenshot.data, 'base64'));
    const originalModalClass = await cdp.evalFn(() => document.querySelector('.wbo-es-window').className);
    await cdp.evalFn(async () => {
        const modal = document.querySelector('.wbo-es-window');
        modal.classList.add('wbo-theme-light');
        modal.classList.remove('wbo-theme-dark');
        await new Promise(requestAnimationFrame);
    });
    const expandedLightScreenshot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(suite, 'screenshots', 'entry-search-expanded-body-light.png'), Buffer.from(expandedLightScreenshot.data, 'base64'));
    await cdp.evalFn((className) => { document.querySelector('.wbo-es-window').className = className; }, originalModalClass);
    const collapsed = await cdp.evalFn(async () => {
        const list = document.querySelector('#wbo-es-results');
        const entry = list.querySelector('[data-worldbook="搜索书01"] .wbo-es-entry');
        const summary = entry.querySelector(':scope > summary');
        const head = entry.closest('.wbo-es-book-card').querySelector('.wbo-es-book-head');
        const listRect = list.getBoundingClientRect();
        list.scrollTop += summary.getBoundingClientRect().top - (listRect.top + 22);
        await new Promise(requestAnimationFrame);
        const overlapBefore = summary.getBoundingClientRect().top < head.getBoundingClientRect().bottom;
        summary.click();
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        const rect = entry.getBoundingClientRect();
        const summaryRect = summary.getBoundingClientRect();
        const headRect = head.getBoundingClientRect();
        const finalListRect = list.getBoundingClientRect();
        return {
            overlapBefore,
            open: entry.open,
            previewVisible: Boolean(entry.querySelector('.wbo-es-entry-preview').getClientRects().length),
            bodyVisible: Boolean(entry.querySelector('.wbo-es-entry-body-wrap').getClientRects().length),
            focusRestored: document.activeElement === entry.querySelector('summary'),
            entryInResultsView: rect.bottom > finalListRect.top && rect.top < finalListRect.bottom,
            summaryTop: summaryRect.top,
            effectiveTop: Math.max(finalListRect.top, headRect.bottom),
            queryStillOpen: Boolean(document.querySelector('#wbo-es-query')),
        };
    });
    assert.equal(collapsed.overlapBefore, true, 'fixture places the collapsed summary beneath its sticky book heading');
    assert.equal(collapsed.open, false);
    assert.equal(collapsed.previewVisible, true);
    assert.equal(collapsed.bodyVisible, false);
    assert.equal(collapsed.focusRestored, true);
    assert.equal(collapsed.entryInResultsView, true);
    assert.ok(collapsed.summaryTop >= collapsed.effectiveTop - 1,
        'collapse scrolls the summary below the sticky heading: ' + JSON.stringify(collapsed));
    assert.equal(collapsed.queryStillOpen, true, 'collapse does not route to the native editor');

    const shortBody = await cdp.evalFn(() => {
        const entries = document.querySelectorAll('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry');
        const entry = entries[1];
        entry.querySelector('summary').click();
        const scroller = entry.querySelector('.wbo-es-entry-body-scroll');
        const sizes = { scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight };
        entry.querySelector(':scope > summary').click();
        return sizes;
    });
    assert.ok(shortBody.scrollHeight <= shortBody.clientHeight + 1,
        'short expanded text keeps its natural height without an empty scroll area: ' + JSON.stringify(shortBody));

    const dimensions = [
        { width: 360, height: 800 },
        { width: 390, height: 844 },
        { width: 360, height: 520 },
    ];
    const mobileLayouts = [];
    for (const viewport of dimensions) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width, height: viewport.height, deviceScaleFactor: 2, mobile: true,
        });
        const layout = await cdp.evalFn(async () => {
            await new Promise(requestAnimationFrame);
            const list = document.querySelector('#wbo-es-results');
            const card = document.querySelector('#wbo-es-results [data-worldbook="搜索书01"]');
            const pager = document.querySelector('.wbo-es-pager');
            const modal = document.querySelector('.wbo-es-window');
            const head = card.querySelector('.wbo-es-book-head');
            list.scrollTop = 140;
            await new Promise(requestAnimationFrame);
            const listRect = list.getBoundingClientRect();
            const headRect = head.getBoundingClientRect();
            const pagerRect = pager.getBoundingClientRect();
            const modalRect = modal.getBoundingClientRect();
            const probe = document.createElement('span');
            probe.className = 'wbo-es-sticky-bleed-probe';
            Object.assign(probe.style, {
                position: 'absolute', left: '1px', top: `${list.scrollTop}px`, width: '22px', height: '22px',
                background: '#ff00ff', zIndex: '1', pointerEvents: 'none',
            });
            card.style.position = 'relative';
            card.appendChild(probe);
            return {
                viewport: innerWidth,
                listWidth: Math.round(listRect.width),
                pagerHeight: pagerRect.height,
                pagerInViewport: pagerRect.top >= 0 && pagerRect.bottom <= innerHeight,
                pagerInsideModal: pagerRect.top >= modalRect.top && pagerRect.bottom <= modalRect.bottom,
                pagerBelowResults: pagerRect.top >= listRect.bottom - 1,
                pagerWidth: pagerRect.width,
                listClientHeight: list.clientHeight,
                scrollHeight: list.scrollHeight,
                headerTopDelta: Math.round(headRect.top - listRect.top),
                listTopPadding: getComputedStyle(list).paddingTop,
                cornerRadius: getComputedStyle(head).borderTopLeftRadius,
                hitAtTopLeft: head.contains(document.elementFromPoint(headRect.left + 5, listRect.top + 3)),
                sample: { x: headRect.left + 2, y: listRect.top + 2, width: 12, height: 12 },
                horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                touchActions: [...card.querySelectorAll('.wbo-es-book-actions button')].map((button) => {
                    const rect = button.getBoundingClientRect();
                    const style = getComputedStyle(button);
                    return {
                        height: rect.height,
                        top: rect.top,
                        bottom: rect.bottom,
                        opacity: Number(style.opacity),
                        background: style.backgroundColor,
                        borderWidth: style.borderTopWidth,
                        isIcon: button.classList.contains('wbo-es-icon-act'),
                        hasSvg: Boolean(button.querySelector('svg')),
                        color: style.color,
                        withinViewport: rect.left >= 0 && rect.right <= innerWidth,
                    };
                }),
                bookTitleRect: card.querySelector('.wbo-es-book-title').getBoundingClientRect().toJSON(),
                entryHeadRects: {
                    title: card.querySelector('.wbo-es-entry-title').getBoundingClientRect().toJSON(),
                    actions: card.querySelector('.wbo-es-entry-actions').getBoundingClientRect().toJSON(),
                },
            };
        });
        assert.equal(layout.viewport, viewport.width);
        assert.ok(layout.scrollHeight > layout.listClientHeight, 'the results list remains the single vertical scroll area');
        assert.ok(Math.abs(layout.headerTopDelta) <= 2, `sticky header reaches the list edge: ${JSON.stringify(layout)}`);
        assert.equal(layout.listTopPadding, '0px', 'the sticky edge has no leading padding gap');
        assert.equal(layout.cornerRadius, '0px', 'the sticky surface covers rounded top corners');
        assert.equal(layout.hitAtTopLeft, true, 'the opaque sticky surface owns the scrolled top-left pixels');
        assert.ok(layout.pagerHeight >= 38 && layout.pagerHeight <= 42,
            `the fixed pager remains thin at ${viewport.width}px: ${layout.pagerHeight}`);
        assert.equal(layout.pagerInViewport, true, `the pager remains visible at ${viewport.width}px`);
        assert.equal(layout.pagerInsideModal, true, `the pager stays inside its modal at ${viewport.width}px`);
        assert.equal(layout.pagerBelowResults, true, `the pager does not cover results at ${viewport.width}px`);
        assert.equal(await countMagentaPixels(cdp, layout.sample), 0,
            `the ${viewport.width}px screenshot has no content bleeding through the sticky corner`);
        assert.ok(layout.horizontalOverflow <= 0, `results stay within the ${viewport.width}px viewport: ${JSON.stringify(layout)}`);
        assert.ok(layout.touchActions.length >= 3 && layout.touchActions.every((action) => action.height >= 22 && action.height <= 26
            && action.opacity === 1 && action.withinViewport
            && (action.isIcon ? action.borderWidth === '0px' && action.hasSvg && action.color !== 'rgba(0, 0, 0, 0)'
                : action.background !== 'rgba(0, 0, 0, 0)' && action.borderWidth === '1px')
            && action.top < layout.bookTitleRect.bottom && action.bottom > layout.bookTitleRect.top),
        `touch actions stay single-row, visible and within ${viewport.width}px: ${JSON.stringify(layout.touchActions)}`);
        assert.ok(layout.entryHeadRects.actions.top < layout.entryHeadRects.title.bottom
            && layout.entryHeadRects.actions.bottom > layout.entryHeadRects.title.top,
        `entry actions stay on the same single row as the title at ${viewport.width}px`);
        mobileLayouts.push({
            width: layout.viewport,
            listWidth: layout.listWidth,
            pagerHeight: layout.pagerHeight,
            pagerInViewport: layout.pagerInViewport,
            pagerInsideModal: layout.pagerInsideModal,
            pagerBelowResults: layout.pagerBelowResults,
            scrollHeight: layout.scrollHeight,
            clientHeight: layout.listClientHeight,
            stickyDelta: layout.headerTopDelta,
            topPadding: layout.listTopPadding,
            cornerRadius: layout.cornerRadius,
            cornerLeakPixels: 0,
            horizontalOverflow: layout.horizontalOverflow,
            actionHeights: layout.touchActions.map((action) => action.height),
        });
        if (viewport.height > 600) {
            const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            const screenshotPath = resolve(suite, 'screenshots', `entry-search-${viewport.width}.png`);
            await writeFile(screenshotPath, Buffer.from(screenshot.data, 'base64'));
        }
        await cdp.evalFn(() => document.querySelector('.wbo-es-sticky-bleed-probe')?.remove());
    }

    const shortViewportBody = await cdp.evalFn(async () => {
        const modal = document.querySelector('.wbo-es-window');
        const originalViewport = { width: innerWidth, height: innerHeight };
        const entry = document.querySelector('#wbo-es-results [data-worldbook="搜索书01"] .wbo-es-entry');
        entry.querySelector('summary').click();
        await new Promise(requestAnimationFrame);
        const body = entry.querySelector('.wbo-es-entry-body-scroll');
        const nativeJump = entry.querySelector('.wbo-es-entry-actions [data-es-open]');
        const result = {
            maxHeight: parseFloat(getComputedStyle(body).maxHeight),
            viewportHeight: innerHeight,
            rightEdgeDelta: Math.abs(body.getBoundingClientRect().right - nativeJump.getBoundingClientRect().right),
        };
        entry.querySelector(':scope > summary').click();
        await new Promise(requestAnimationFrame);
        return { ...result, viewport: originalViewport };
    });
    assert.ok(shortViewportBody.maxHeight <= Math.min(260, shortViewportBody.viewportHeight * 0.38) + 1,
        'the body scroller shrinks with a short mobile viewport: ' + JSON.stringify(shortViewportBody));
    assert.ok(shortViewportBody.rightEdgeDelta <= 1.5,
        'the body panel right edge also aligns to native locate on mobile: ' + JSON.stringify(shortViewportBody));


    const successorSticky = await cdp.evalFn(async () => {
        const list = document.querySelector('#wbo-es-results');
        const cards = [...list.querySelectorAll('.wbo-es-book-card')];
        list.scrollTop = 0;
        await new Promise(requestAnimationFrame);
        const listRect = list.getBoundingClientRect();
        const secondTop = cards[1].getBoundingClientRect().top - listRect.top + list.scrollTop;
        list.scrollTop = secondTop + 1;
        await new Promise(requestAnimationFrame);
        return {
            title: cards[1].querySelector('.wbo-es-book-title').textContent,
            delta: cards[1].querySelector('.wbo-es-book-head').getBoundingClientRect().top - list.getBoundingClientRect().top,
        };
    });
    assert.equal(successorSticky.title, '搜索书02');
    assert.ok(Math.abs(successorSticky.delta) <= 2,
        'the next book takes over the shared sticky edge: ' + JSON.stringify(successorSticky));

    const pagerVisibility = await cdp.evalFn(async () => {
        const list = document.querySelector('#wbo-es-results');
        const pager = document.querySelector('.wbo-es-pager');
        list.scrollTop = 0;
        await new Promise(requestAnimationFrame);
        const topRect = pager.getBoundingClientRect();
        const listRect = list.getBoundingClientRect();
        list.scrollTop = list.scrollHeight;
        await new Promise(requestAnimationFrame);
        const scrolledRect = pager.getBoundingClientRect();
        return {
            visibleAtTop: topRect.top < innerHeight && topRect.bottom <= innerHeight,
            visibleAfterResultsScroll: scrolledRect.top < innerHeight && scrolledRect.bottom <= innerHeight,
            fixedTopDelta: Math.abs(scrolledRect.top - topRect.top),
            listGap: topRect.top - listRect.bottom,
            height: topRect.height,
            borderTop: getComputedStyle(pager).borderTopWidth,
            pagerBackground: getComputedStyle(pager).backgroundColor,
            bodyBackground: getComputedStyle(document.querySelector('.wbo-es-window')).backgroundColor,
        };
    });
    assert.equal(pagerVisibility.visibleAtTop, true, 'the fixed pager is available before scrolling results');
    assert.equal(pagerVisibility.visibleAfterResultsScroll, true, 'scrolling results does not move the pager');
    assert.ok(pagerVisibility.fixedTopDelta <= 1, 'the pager stays pinned while result cards scroll');
    assert.ok(pagerVisibility.listGap >= -1, 'the pager does not cover the last visible result text');
    assert.ok(pagerVisibility.height >= 38 && pagerVisibility.height <= 42);
    assert.equal(pagerVisibility.borderTop, '1px');
    assert.equal(pagerVisibility.pagerBackground, pagerVisibility.bodyBackground,
        'pager and modal body share the same theme surface');

    await cdp.clickSelector('.wbo-es-pager button:last-of-type');
    await waitForCondition(cdp, () => document.querySelector('.wbo-es-results .wbo-es-book-card')
        && document.querySelectorAll('.wbo-es-results .wbo-es-book-card').length === 1);
    const secondPage = await cdp.evalFn(() => ({
        cards: document.querySelectorAll('#wbo-es-results .wbo-es-book-card').length,
        pagerLabel: document.querySelector('.wbo-es-pager .wbo-hint').textContent.trim(),
        firstBook: document.querySelector('#wbo-es-results .wbo-es-book-card')?.dataset.worldbook || '',
        scrollTop: document.querySelector('#wbo-es-results').scrollTop,
    }));
    assert.equal(secondPage.cards, 1);
    assert.equal(secondPage.pagerLabel, '2 / 2');
    assert.equal(secondPage.firstBook, '搜索书21');
    assert.equal(secondPage.scrollTop, 0, 'changing page returns the result list to its top');

    return {
        cardState,
        actionFocus,
        desktopSticky,
        desktopScrollUp,
        desktopCornerLeak,
        themeReadings,
        expanded,
        collapsed,
        shortBody,
        mobileLayouts,
        shortViewportBody,
        successorSticky,
        hostStickyScroll,
        pagerVisibility,
        secondPage,
    };
}
