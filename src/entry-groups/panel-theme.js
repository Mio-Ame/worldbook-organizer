/** Modal palette, host contrast and font synchronization. */
import { applyPanelFontToElement, getPanelTheme } from '../panel-window.js';
import { applyAmbientLiquidVars, clearAmbientLiquidVars, computeContrastAccentFg, deriveAmbientLiquidPalette, getLiquidPaletteSeed, normalizeLiquidBlur, normalizeLiquidCustomAccent, normalizeLiquidOpacity, normalizePanelCornerStyle, resolveLiquidPreset } from '../liquid-palettes.js';
import { detectHostColorScheme, getSettings } from './host.js';

function getEntryGroupsTheme(settings) {
    const main = getPanelTheme();
    const palette = settings.palette || 'paper';
    const mode = settings.colorMode || 'auto';
    const followsPalette = settings.followMainPalette ?? (palette === 'paper');
    const followsMode = settings.followMainColorMode ?? (mode === 'auto');
    const modePref = followsMode ? main.mode : mode;
    return {
        palette: main.uiStyle === 'liquid' ? main.liquidPalette : (followsPalette ? (main.palette === 'classic' ? 'paper' : main.palette) : palette),
        mode: modePref === 'auto' ? detectHostColorScheme() : modePref,
        uiStyle: main.uiStyle === 'liquid' ? 'liquid' : 'classic',
        liquidCustomAccent: normalizeLiquidCustomAccent(main.liquidCustomAccent),
        liquidPreset: resolveLiquidPreset(main.liquidPreset),
        liquidOpacity: normalizeLiquidOpacity(main.liquidOpacity),
        liquidBlur: normalizeLiquidBlur(main.liquidBlur),
        liquidIosBlurOptIn: Boolean(main.liquidIosBlurOptIn),
        panelCornerStyle: normalizePanelCornerStyle(main.panelCornerStyle),
    };
}

function parseWegColor(value) {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw || raw === 'transparent') return [0, 0, 0, 0];
    const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (hex) {
        const digits = hex[1].length <= 4 ? [...hex[1]].map((char) => char + char) : hex[1].match(/../g);
        return [parseInt(digits[0], 16), parseInt(digits[1], 16), parseInt(digits[2], 16),
            digits[3] ? parseInt(digits[3], 16) / 255 : 1];
    }
    const srgb = raw.match(/^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/);
    if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255,
        srgb[4] === undefined ? 1 : Number(srgb[4])];
    if (!/^rgba?\(/.test(raw)) return null;
    const parts = raw.match(/[\d.]+/g)?.map(Number) || [];
    if (parts.length < 3) return null;
    return [parts[0], parts[1], parts[2], parts.length >= 4 ? parts[3] : 1];
}

function wegCompositeColor(front, back) {
    const alpha = front[3] + back[3] * (1 - front[3]);
    if (!alpha) return [0, 0, 0, 0];
    return [...front.slice(0, 3).map((value, index) =>
        (value * front[3] + back[index] * back[3] * (1 - front[3])) / alpha), alpha];
}

function wegColorLuminance(color) {
    return color.slice(0, 3).map((value) => {
        const channel = Math.max(0, Math.min(255, value)) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
}

function wegContrastRatio(first, second) {
    const a = wegColorLuminance(first);
    const b = wegColorLuminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function wegColorCss(color) {
    const alpha = Math.max(0, Math.min(1, Number.isFinite(color[3]) ? color[3] : 1));
    const channels = color.slice(0, 3).map((value) => Math.round(value)).join(', ');
    return alpha < 0.999 ? `rgba(${channels}, ${Number(alpha.toFixed(3))})` : `rgb(${channels})`;
}

function sampleHostEntryGroupsPalette(mode, glass = false) {
    const candidates = [document.getElementById('WorldInfo'), document.querySelector('.drawer-content')].filter(Boolean);
    let foreground = null;
    let background = null;
    let quote = null;
    for (const candidate of candidates) {
        const style = getComputedStyle(candidate);
        if (!foreground) {
            const color = parseWegColor(style.color);
            if (color && color[3] > 0.05) foreground = color;
        }
        if (!background) {
            const color = parseWegColor(style.backgroundColor);
            if (color && color[3] > 0.05) background = color;
        }
        if (!quote) {
            const color = parseWegColor(style.getPropertyValue('--SmartThemeQuoteColor'));
            if (color && color[3] > 0.05) quote = color;
        }
    }
    if (glass) {
        background = mode === 'dark' ? [16, 17, 22, 1] : [242, 243, 246, 1];
        foreground = parseWegColor(mode === 'dark' ? '#eef2f7' : '#242a32');
    }
    const fallbackBase = mode === 'dark' ? [31, 34, 41, 1] : [245, 245, 245, 1];
    if (!background) background = fallbackBase;
    else if (background[3] < 1) background = wegCompositeColor(background, fallbackBase);
    if (!foreground) foreground = parseWegColor(mode === 'dark' ? '#e2e8f0' : '#1f2329');
    else if (foreground[3] < 1) foreground = wegCompositeColor(foreground, background);
    const safeForeground = wegColorLuminance(background) < 0.5 ? '#e2e8f0' : '#1f2329';
    const chosenForeground = wegContrastRatio(foreground, background) >= 4.5 ? wegColorCss(foreground) : safeForeground;
    const safeAccent = glass ? (mode === 'dark' ? '#9ebfd2' : '#47768e')
        : (wegColorLuminance(background) < 0.5 ? '#6ab0a6' : '#2f5e58');
    const chosenAccent = quote && quote[3] >= 1 && wegContrastRatio(quote, background) >= (glass ? 4.5 : 3)
        ? wegColorCss(quote) : safeAccent;
    return { foreground: chosenForeground, accent: chosenAccent, background: wegColorCss(background) };
}

function syncHostModalPaletteSample(modalEl, palette, mode, glass = false) {
    const properties = ['--weg-fg', '--weg-accent', '--weg-bg-elevated-base'];
    if (!modalEl._wegHostSampleSaved) modalEl._wegHostSampleSaved = {};
    if (palette === 'host') {
        for (const property of properties) {
            if (!(property in modalEl._wegHostSampleSaved)) {
                modalEl._wegHostSampleSaved[property] = {
                    value: modalEl.style.getPropertyValue(property),
                    priority: modalEl.style.getPropertyPriority(property),
                };
            }
        }
        const sample = sampleHostEntryGroupsPalette(mode, glass);
        const accentParsed = parseWegColor(sample.accent);
        const hostAccentFg = accentParsed
            ? (wegContrastRatio(accentParsed, [255, 255, 255, 1]) >= wegContrastRatio(accentParsed, [17, 24, 39, 1]) ? '#ffffff' : '#111827')
            : computeContrastAccentFg(sample.accent);
        modalEl.style.setProperty('--weg-fg', sample.foreground);
        modalEl.style.setProperty('--weg-accent', sample.accent);
        modalEl.style.setProperty('--weg-host-glass-accent', sample.accent);
        modalEl.style.setProperty('--weg-host-glass-accent-fg', hostAccentFg);
        modalEl.style.setProperty('--weg-bg-elevated-base', sample.background);
        return;
    }
    for (const property of properties) {
        const saved = modalEl._wegHostSampleSaved[property];
        if (!saved) continue;
        if (saved.value) modalEl.style.setProperty(property, saved.value, saved.priority || '');
        else modalEl.style.removeProperty(property);
    }
    modalEl.style.removeProperty('--weg-host-glass-accent');
    modalEl.style.removeProperty('--weg-host-glass-accent-fg');
    delete modalEl._wegHostSampleSaved;
}

function applyModalThemeAttributes(modalEl) {
    if (!modalEl) return;
    const settings = getSettings();
    const { palette, mode, uiStyle, liquidCustomAccent, liquidPreset, liquidOpacity, liquidBlur, liquidIosBlurOptIn, panelCornerStyle } = getEntryGroupsTheme(settings);
    const liquid = uiStyle === 'liquid';
    modalEl.setAttribute('data-weg-palette', palette);
    modalEl.setAttribute('data-wbo-corner-style', normalizePanelCornerStyle(panelCornerStyle));
    if (liquid) {
        const alphaPct = Math.round(Math.max(54, Math.min(92, 98 - normalizeLiquidOpacity(liquidOpacity) * 0.52)));
        modalEl.setAttribute('data-wbo-liquid-palette', palette);
        modalEl.setAttribute('data-wbo-liquid-preset', resolveLiquidPreset(liquidPreset));
        if (liquidIosBlurOptIn) modalEl.setAttribute('data-wbo-ios-blur', 'on');
        else modalEl.removeAttribute('data-wbo-ios-blur');
        modalEl.style.setProperty('--weg-liq-shell-alpha', `${alphaPct}%`);
        modalEl.style.setProperty('--weg-liq-blur', `${normalizeLiquidBlur(liquidBlur)}px`);
    } else {
        modalEl.removeAttribute('data-wbo-liquid-palette');
        modalEl.removeAttribute('data-wbo-liquid-preset');
        modalEl.removeAttribute('data-wbo-ios-blur');
        modalEl.style.removeProperty('--weg-liq-shell-alpha');
        modalEl.style.removeProperty('--weg-liq-blur');
    }
    modalEl.classList.toggle('weg-theme-light', mode === 'light');
    modalEl.classList.toggle('weg-theme-dark', mode !== 'light');
    modalEl.classList.toggle('wbo-ui-liquid', liquid);
    modalEl.classList.toggle('weg-ui-liquid', liquid);
    if (!liquid) {
        clearAmbientLiquidVars(modalEl, 'weg');
    }
    syncHostModalPaletteSample(modalEl, palette, mode, liquid);
    if (liquid) {
        const hostQuote = palette === 'host'
            ? (modalEl.style.getPropertyValue('--weg-host-glass-accent')?.trim() || '')
            : '';
        const { seed, neutral, warmPaper } = getLiquidPaletteSeed(palette, liquidCustomAccent, hostQuote);
        const ambient = deriveAmbientLiquidPalette(seed, mode, { neutral, warmPaper, preserveAccent: palette === 'custom' });
        applyAmbientLiquidVars(modalEl, ambient, 'weg');
        if (palette === 'custom') {
            const customAccent = normalizeLiquidCustomAccent(liquidCustomAccent);
            modalEl.style.setProperty('--weg-custom-glass-accent', customAccent);
            modalEl.style.setProperty('--weg-custom-glass-accent-fg', computeContrastAccentFg(customAccent));
            modalEl.style.setProperty('--weg-liq-custom-ink', ambient.accentInk);
        } else {
            modalEl.style.removeProperty('--weg-custom-glass-accent');
            modalEl.style.removeProperty('--weg-custom-glass-accent-fg');
            modalEl.style.removeProperty('--weg-liq-custom-ink');
        }
        if (palette === 'host') {
            modalEl.style.setProperty('--weg-host-glass-accent', ambient.cta);
            modalEl.style.setProperty('--weg-host-glass-accent-fg', ambient.ctaFg);
        }
    } else {
        modalEl.style.removeProperty('--weg-custom-glass-accent');
        modalEl.style.removeProperty('--weg-custom-glass-accent-fg');
        modalEl.style.removeProperty('--weg-liq-custom-ink');
    }
    applyPanelFontToElement(modalEl, null, settings.mainPanelFont || 'follow');
}

export { applyModalThemeAttributes, getEntryGroupsTheme };
