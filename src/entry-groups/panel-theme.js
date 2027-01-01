/** Modal palette, host contrast and font synchronization. */
import { applyPanelFontToElement, getPanelTheme, readHostThemeVar } from '../panel-window.js';
import {
    applyAmbientLiquidVars,
    clearAmbientLiquidVars,
    computeContrastAccentFg,
    deriveAmbientLiquidPalette,
    getLiquidPaletteSeed,
    normalizeLiquidBlur,
    normalizeLiquidCustomAccent,
    normalizeLiquidOpacity,
    normalizePanelCornerStyle,
    resolveLiquidPreset,
} from '../liquid-palettes.js';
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

function resolveEntryGroupsHostQuote(modalEl) {
    const primary = readHostThemeVar(modalEl, '--SmartThemeQuoteColor');
    if (primary) return primary;
    for (const candidate of [document.getElementById('WorldInfo'), document.querySelector('.drawer-content')]) {
        if (!candidate) continue;
        try {
            const val = globalThis.getComputedStyle?.(candidate)?.getPropertyValue('--SmartThemeQuoteColor')?.trim() || '';
            if (val) return val;
        } catch {
            // ignore detached/non-browser errors
        }
    }
    return '';
}

function clearLegacyWegInlineTokens(modalEl) {
    const legacyProps = [
        '--weg-liq-shell-alpha',
        '--weg-liq-blur',
        '--weg-liq-custom-ink',
        '--weg-host-glass-accent',
        '--weg-host-glass-accent-fg',
        '--weg-custom-glass-accent',
        '--weg-custom-glass-accent-fg',
    ];
    for (const prop of legacyProps) {
        modalEl.style.removeProperty(prop);
    }
}

function syncClassicHostTokens(modalEl, palette, mode, liquid, liquidCustomAccent) {
    const tracked = ['--wbo-fg', '--wbo-accent', '--wbo-accent-fg', '--wbo-bg', '--wbo-surface'];
    if (!modalEl._wegHostSampleSaved) modalEl._wegHostSampleSaved = {};
    if (palette === 'host' && !liquid) {
        for (const prop of tracked) {
            if (!(prop in modalEl._wegHostSampleSaved)) {
                modalEl._wegHostSampleSaved[prop] = {
                    value: modalEl.style.getPropertyValue(prop),
                    priority: modalEl.style.getPropertyPriority(prop),
                };
            }
        }
        const hostQuote = resolveEntryGroupsHostQuote(modalEl);
        const { seed, neutral } = getLiquidPaletteSeed('host', liquidCustomAccent, hostQuote);
        const ambient = deriveAmbientLiquidPalette(seed, mode, { neutral });
        modalEl.style.setProperty('--wbo-fg', ambient.fg);
        modalEl.style.setProperty('--wbo-accent', ambient.cta);
        modalEl.style.setProperty('--wbo-accent-fg', ambient.ctaFg);
        modalEl.style.setProperty('--wbo-bg', ambient.shell);
        modalEl.style.setProperty('--wbo-surface', ambient.tileSolid);
        return;
    }
    for (const prop of tracked) {
        const saved = modalEl._wegHostSampleSaved[prop];
        if (!saved) continue;
        if (saved.value) modalEl.style.setProperty(prop, saved.value, saved.priority || '');
        else modalEl.style.removeProperty(prop);
    }
    delete modalEl._wegHostSampleSaved;
}

function applyModalThemeAttributes(modalEl) {
    if (!modalEl) return;
    const settings = getSettings();
    const {
        palette,
        mode,
        uiStyle,
        liquidCustomAccent,
        liquidPreset,
        liquidOpacity,
        liquidBlur,
        liquidIosBlurOptIn,
        panelCornerStyle,
    } = getEntryGroupsTheme(settings);
    const liquid = uiStyle === 'liquid';
    modalEl.setAttribute('data-weg-palette', palette);
    modalEl.setAttribute('data-wbo-palette', palette);
    modalEl.setAttribute('data-wbo-corner-style', normalizePanelCornerStyle(panelCornerStyle));
    clearLegacyWegInlineTokens(modalEl);

    if (liquid) {
        const alphaPct = Math.round(Math.max(54, Math.min(92, 98 - normalizeLiquidOpacity(liquidOpacity) * 0.52)));
        modalEl.setAttribute('data-wbo-liquid-palette', palette);
        modalEl.setAttribute('data-wbo-liquid-preset', resolveLiquidPreset(liquidPreset));
        if (liquidIosBlurOptIn) modalEl.setAttribute('data-wbo-ios-blur', 'on');
        else modalEl.removeAttribute('data-wbo-ios-blur');
        modalEl.style.setProperty('--wbo-liquid-shell-alpha', `${alphaPct}%`);
        modalEl.style.setProperty('--wbo-liquid-blur', `${normalizeLiquidBlur(liquidBlur)}px`);
    } else {
        modalEl.removeAttribute('data-wbo-liquid-palette');
        modalEl.removeAttribute('data-wbo-liquid-preset');
        modalEl.removeAttribute('data-wbo-ios-blur');
        modalEl.style.removeProperty('--wbo-liquid-shell-alpha');
        modalEl.style.removeProperty('--wbo-liquid-blur');
    }

    modalEl.classList.toggle('weg-theme-light', mode === 'light');
    modalEl.classList.toggle('weg-theme-dark', mode !== 'light');
    modalEl.classList.toggle('wbo-theme-light', mode === 'light');
    modalEl.classList.toggle('wbo-theme-dark', mode !== 'light');
    modalEl.classList.toggle('wbo-ui-liquid', liquid);
    modalEl.classList.toggle('weg-ui-liquid', liquid);

    clearAmbientLiquidVars(modalEl, 'weg');
    if (!liquid) {
        clearAmbientLiquidVars(modalEl, 'wbo');
    }
    syncClassicHostTokens(modalEl, palette, mode, liquid, liquidCustomAccent);

    if (liquid) {
        const hostQuote = palette === 'host' ? resolveEntryGroupsHostQuote(modalEl) : '';
        const { seed, neutral, warmPaper } = getLiquidPaletteSeed(palette, liquidCustomAccent, hostQuote);
        const ambient = deriveAmbientLiquidPalette(seed, mode, { neutral, warmPaper, preserveAccent: palette === 'custom' });
        applyAmbientLiquidVars(modalEl, ambient, 'wbo');
        if (palette === 'custom') {
            const customAccent = normalizeLiquidCustomAccent(liquidCustomAccent);
            modalEl.style.setProperty('--wbo-liquid-custom-accent', customAccent);
            modalEl.style.setProperty('--wbo-liquid-custom-accent-fg', computeContrastAccentFg(customAccent));
            modalEl.style.setProperty('--wbo-liquid-custom-ink', ambient.accentInk);
        } else {
            modalEl.style.removeProperty('--wbo-liquid-custom-accent');
            modalEl.style.removeProperty('--wbo-liquid-custom-accent-fg');
            modalEl.style.removeProperty('--wbo-liquid-custom-ink');
        }
        if (palette === 'host') {
            modalEl.style.setProperty('--wbo-liquid-host-accent', ambient.cta);
            modalEl.style.setProperty('--wbo-liquid-host-accent-fg', ambient.ctaFg);
        } else {
            modalEl.style.removeProperty('--wbo-liquid-host-accent');
            modalEl.style.removeProperty('--wbo-liquid-host-accent-fg');
        }
    } else {
        modalEl.style.removeProperty('--wbo-liquid-custom-accent');
        modalEl.style.removeProperty('--wbo-liquid-custom-accent-fg');
        modalEl.style.removeProperty('--wbo-liquid-custom-ink');
        modalEl.style.removeProperty('--wbo-liquid-host-accent');
        modalEl.style.removeProperty('--wbo-liquid-host-accent-fg');
    }
    applyPanelFontToElement(modalEl, null, settings.mainPanelFont || 'follow');
}

export { applyModalThemeAttributes, getEntryGroupsTheme };
