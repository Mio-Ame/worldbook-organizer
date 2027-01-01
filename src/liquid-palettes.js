/** Material palettes are independent of the classic themePalette preference. */
export const DEFAULT_LIQUID_CUSTOM_ACCENT = '#4a78a8';

export const LIQUID_MATERIAL_PRESETS = Object.freeze([
    { id: 'liquid', label: '液态玻璃', desc: '高通透 · 折射高光边', uiStyle: 'liquid' },
    { id: 'frosted', label: '柔雾磨砂', desc: '适中厚度 · 柔和哑光', uiStyle: 'liquid' },
    { id: 'minimal', label: '清透极简', desc: '清爽轻透 · 高可读性', uiStyle: 'liquid' },
    { id: 'solid', label: '清晰实底', desc: '纯色不透 · 极致流畅', uiStyle: 'classic' },
]);

export const DEFAULT_LIQUID_PRESET = 'liquid';
export const DEFAULT_LIQUID_OPACITY = 46;
export const DEFAULT_LIQUID_BLUR = 18;
export const DEFAULT_PANEL_CORNER_STYLE = 'round';

export function resolveLiquidPreset(value) {
    return ['liquid', 'frosted', 'minimal'].includes(value) ? value : DEFAULT_LIQUID_PRESET;
}

export function normalizeLiquidOpacity(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return DEFAULT_LIQUID_OPACITY;
    return Math.min(90, Math.max(15, Math.round(num)));
}

export function normalizeLiquidBlur(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return DEFAULT_LIQUID_BLUR;
    return Math.min(32, Math.max(0, Math.round(num)));
}

export function normalizePanelCornerStyle(value) {
    return value === 'sharp' ? 'sharp' : DEFAULT_PANEL_CORNER_STYLE;
}


export const LIQUID_CUSTOM_ACCENT_PRESETS = Object.freeze([
    '#4a78a8',
    '#4f7d69',
    '#8f6081',
    '#9a6b52',
    '#5c6b7e',
]);

export const LEGACY_CLASSIC_PALETTE_MAP = Object.freeze({
    'warm-blue': 'mist-blue',
    'porcelain-blue': 'mist-blue',
});

export const LEGACY_LIQUID_PALETTE_MAP = Object.freeze({
    'warm-blue': 'glacier',
    'porcelain-blue': 'glacier',
});

export const EXTRA_CLASSIC_PALETTES = Object.freeze([
    { id: 'warm-ink', label: '暖纸墨韵', lightBg: '#f6f4ef', darkBg: '#171614', accent: '#1f1e1c' },
    { id: 'honey', label: '蜜柚暖黄', lightBg: '#faf7ef', darkBg: '#181611', accent: '#9a6d16' },
    { id: 'sunset', label: '暖杏落日', lightBg: '#fbf5ef', darkBg: '#191412', accent: '#b85628' },
]);

export const LIQUID_PALETTES = Object.freeze([
    { id: 'paper', label: '素雅纸墨', lightBg: '#f2f2ef', accent: '#3a3a3d', darkBg: '#232428' },
    { id: 'glacier', label: '冰川雾蓝', lightBg: '#eff3f6', accent: '#39759b', darkBg: '#1c4057' },
    { id: 'frost', label: '霜银曜石', lightBg: '#f5f5f5', accent: '#525e6f', darkBg: '#2e3540' },
    { id: 'sage', label: '鼠尾草绿', lightBg: '#eff5f2', accent: '#39775f', darkBg: '#1d4536' },
    { id: 'honey', label: '蜜柚暖黄', lightBg: '#f9f2dc', accent: '#c9932c', darkBg: '#6e4c0e' },
    { id: 'sunset', label: '暖杏落日', lightBg: '#fae9dc', accent: '#d16a38', darkBg: '#7a3314' },
    { id: 'sakura', label: '雾粉紫烟', lightBg: '#f5eef2', accent: '#cc6b90', darkBg: '#7a3150' },
    { id: 'warm-ink', label: '暖纸墨韵', lightBg: '#f6f4ef', accent: '#1f1e1c', darkBg: '#23211e' },
    { id: 'custom', label: '自定义色', lightBg: '#eff2f6', accent: DEFAULT_LIQUID_CUSTOM_ACCENT, darkBg: '#2b4766' },
    { id: 'host', label: '跟随酒馆', lightBg: '#eff2f6', accent: '#65778a', darkBg: '#394654' },
]);

export function resolveLiquidPalette(value) {
    const mapped = LEGACY_LIQUID_PALETTE_MAP[value] || value;
    return LIQUID_PALETTES.some((p) => p.id === mapped) ? mapped : 'paper';
}

/**
 * Strictly validate and normalize a custom liquid accent hex color (#rrggbb).
 * Rejects any non-hex string to prevent CSS injection.
 */
export function normalizeLiquidCustomAccent(value) {
    const raw = String(value ?? '').trim();
    const short = raw.match(/^#([0-9a-fA-F]{3})$/);
    if (short) {
        const [r, g, b] = short[1].toLowerCase();
        return `#${r}${r}${g}${g}${b}${b}`;
    }
    if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
        return raw.toLowerCase();
    }
    return DEFAULT_LIQUID_CUSTOM_ACCENT;
}

function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
}

function hexToRgb(hexColor) {
    const hex = normalizeLiquidCustomAccent(hexColor).slice(1);
    return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
    ];
}

function rgbToHex([r, g, b]) {
    return `#${[r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
}

export function rgbToHsl([r, g, b]) {
    const rn = clamp(r, 0, 255) / 255;
    const gn = clamp(g, 0, 255) / 255;
    const bn = clamp(b, 0, 255) / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    const d = max - min;
    if (d === 0) return [0, 0, l * 100];
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
    return [((h % 360) + 360) % 360, s * 100, l * 100];
}

export function hslToRgb(h, s, l) {
    const hn = (((h % 360) + 360) % 360) / 360;
    const sn = clamp(s, 0, 100) / 100;
    const ln = clamp(l, 0, 100) / 100;
    if (sn === 0) {
        const gray = Math.round(ln * 255);
        return [gray, gray, gray];
    }
    const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
    const p = 2 * ln - q;
    const hue2rgb = (t) => {
        let tn = t;
        if (tn < 0) tn += 1;
        if (tn > 1) tn -= 1;
        if (tn < 1 / 6) return p + (q - p) * 6 * tn;
        if (tn < 1 / 2) return q;
        if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
        return p;
    };
    return [
        Math.round(hue2rgb(hn + 1 / 3) * 255),
        Math.round(hue2rgb(hn) * 255),
        Math.round(hue2rgb(hn - 1 / 3) * 255),
    ];
}

function hslToHex(h, s, l) {
    return rgbToHex(hslToRgb(h, s, l));
}

function hslaCss(h, s, l, a) {
    const hr = Math.round(((h % 360) + 360) % 360);
    const sr = Number(clamp(s, 0, 100).toFixed(1));
    const lr = Number(clamp(l, 0, 100).toFixed(1));
    const ar = Number(clamp(a, 0, 1).toFixed(3));
    return `hsla(${hr}, ${sr}%, ${lr}%, ${ar})`;
}

function compositeOver(fgRgb, alpha, bgRgb) {
    const a = clamp(alpha, 0, 1);
    return [
        Math.round(fgRgb[0] * a + bgRgb[0] * (1 - a)),
        Math.round(fgRgb[1] * a + bgRgb[1] * (1 - a)),
        Math.round(fgRgb[2] * a + bgRgb[2] * (1 - a)),
    ];
}

/**
 * Compute readable foreground ink (#ffffff or #111827) for a given hex accent color
 * using WCAG 2.1 relative luminance and contrast ratio.
 */
export function computeContrastAccentFg(hexColor) {
    const lum = rgbLuminance(hexToRgb(hexColor));
    // Relative luminance of #111827 is ~0.00801; #ffffff is 1.0
    const whiteContrast = 1.05 / (lum + 0.05);
    const darkContrast = (lum + 0.05) / (0.00801 + 0.05);
    return whiteContrast >= darkContrast ? '#ffffff' : '#111827';
}

function rgbLuminance([r, g, b]) {
    const channels = [r, g, b].map((v) => {
        const s = Math.max(0, Math.min(255, v)) / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatioLum(l1, l2) {
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Compute a hue-preserving adaptive text ink color for custom Liquid Glass accents
 * guaranteeing WCAG AA (>= 4.5) contrast against light or dark glass card surfaces.
 */
export function computeAdaptiveLiquidInk(hexColor, mode = 'dark') {
    const normalized = normalizeLiquidCustomAccent(hexColor);
    const baseRgb = hexToRgb(normalized);
    const isLight = mode === 'light';
    // Surface reference: light glass card (#f5f7fb, lum ~0.93) vs dark glass card (#282c36, lum ~0.025)
    const surfaceLum = isLight ? 0.93 : 0.025;
    if (contrastRatioLum(rgbLuminance(baseRgb), surfaceLum) >= 4.5) {
        return normalized;
    }
    const targetRgb = isLight ? [15, 23, 42] : [255, 255, 255];
    let lo = 0;
    let hi = 1;
    let best = targetRgb;
    for (let i = 0; i < 16; i += 1) {
        const mid = (lo + hi) / 2;
        const mixed = [
            Math.round(baseRgb[0] + (targetRgb[0] - baseRgb[0]) * mid),
            Math.round(baseRgb[1] + (targetRgb[1] - baseRgb[1]) * mid),
            Math.round(baseRgb[2] + (targetRgb[2] - baseRgb[2]) * mid),
        ];
        if (contrastRatioLum(rgbLuminance(mixed), surfaceLum) >= 4.55) {
            best = mixed;
            hi = mid;
        } else {
            lo = mid;
        }
    }
    return rgbToHex(best);
}

/**
 * Adjust lightness of a single-hue (h, s, l) color until it reaches target WCAG
 * contrast against `refLum` without shifting hue or producing garish neon.
 */
function solveHueContrastHex(h, s, initialL, refLum, direction, minContrast = 4.6) {
    const startHex = hslToHex(h, s, initialL);
    if (contrastRatioLum(rgbLuminance(hexToRgb(startHex)), refLum) >= minContrast) {
        return startHex;
    }
    let lo = direction === 'darker' ? 6 : initialL;
    let hi = direction === 'darker' ? initialL : 94;
    let best = hslToHex(h, s, direction === 'darker' ? 6 : 94);
    for (let i = 0; i < 18; i += 1) {
        const mid = (lo + hi) / 2;
        const candidate = hslToHex(h, s, mid);
        const ratio = contrastRatioLum(rgbLuminance(hexToRgb(candidate)), refLum);
        if (ratio >= minContrast) {
            best = candidate;
            if (direction === 'darker') lo = mid;
            else hi = mid;
        } else if (direction === 'darker') {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    return best;
}

/**
 * Parse a CSS hex or rgb(...) color string into normalized #rrggbb, or null.
 */
export function parseCssColorToHex(value) {
    const raw = String(value ?? '').trim();
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) {
        return normalizeLiquidCustomAccent(raw);
    }
    const rgb = raw.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (rgb) {
        const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
        if (alpha < 0.5) return null;
        return rgbToHex([Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]);
    }
    return null;
}

/**
 * Resolve the single-hue seed color & neutral flag for a Liquid Glass palette.
 */
export function getLiquidPaletteSeed(paletteId, customHex = DEFAULT_LIQUID_CUSTOM_ACCENT, hostHex = '') {
    const id = resolveLiquidPalette(paletteId);
    if (id === 'paper') {
        return { seed: '#3a3a3d', neutral: true, warmPaper: true };
    }
    if (id === 'frost') {
        return { seed: '#525e6f', neutral: true };
    }
    if (id === 'custom') {
        return { seed: normalizeLiquidCustomAccent(customHex), neutral: false };
    }
    if (id === 'host') {
        const parsed = parseCssColorToHex(hostHex);
        return { seed: parsed || '#65778a', neutral: !parsed };
    }
    const found = LIQUID_PALETTES.find((p) => p.id === id);
    return { seed: found?.accent || DEFAULT_LIQUID_CUSTOM_ACCENT, neutral: false };
}

/**
 * Single-hue ambient palette derivation (Chrono-style `deriveAmbientPalette`).
 * Derives shell, tile, buttons, segmented tracks, inputs, empty boxes, hairlines,
 * accent ink, and primary CTA + foreground from one seed color's HSL so every panel
 * and control shares a unified color temperature with verified WCAG AA contrast.
 */
export function deriveAmbientLiquidPalette(seedHex, mode = 'dark', options = {}) {
    const normalized = normalizeLiquidCustomAccent(seedHex);
    const [h, rawS, rawL] = rgbToHsl(hexToRgb(normalized));
    const isLight = mode === 'light';
    const isNeutral = Boolean(options.neutral) || rawS < 4;
    const hue = isNeutral ? 0 : h;

    if (isLight) {
        if (options.warmPaper) {
            return {
                mode: 'light',
                neutral: true,
                warmPaper: true,
                hue: 60,
                shell: '#f2f2ef',
                shellL: 94.3,
                shellS: 10,
                tile: '#f8f8f6',
                tileSolid: '#f8f8f6',
                tileStrong: '#f4f4f1',
                tileSoft: '#eeeeeb',
                rowBg: 'rgba(248, 248, 246, 0.90)',
                btnBg: 'linear-gradient(180deg, rgba(250, 250, 248, 0.96), rgba(242, 242, 239, 0.94))',
                btnHover: 'linear-gradient(180deg, rgba(252, 252, 251, 0.98), rgba(245, 245, 242, 0.96))',
                inputBg: 'rgba(234, 234, 230, 0.92)',
                segTrack: 'rgba(34, 34, 36, 0.08)',
                segOnBg: 'rgba(250, 250, 248, 0.96)',
                hairline: 'rgba(34, 34, 36, 0.09)',
                cardBorder: 'rgba(34, 34, 36, 0.10)',
                btnBorder: 'rgba(34, 34, 36, 0.12)',
                rimTop: 'rgba(255, 255, 255, 0.76)',
                rimInner: 'rgba(255, 255, 255, 0.50)',
                fg: '#222224',
                fgMuted: '#666668',
                titleInk: '#1f1f21',
                iconInk: 'rgba(34, 34, 36, 0.72)',
                accentInk: '#3a3a3d',
                cta: '#3a3a3d',
                ctaFg: '#fafaf8',
                stitchIndicator: 'rgba(58, 58, 61, 0.24)',
            };
        }
        const isYellowZone = hue >= 40 && hue <= 72;
        const preserveAccent = Boolean(options.preserveAccent) && !isNeutral;
        const shellS = isNeutral
            ? 0
            : Number(clamp(preserveAccent && isYellowZone ? 11 + (rawS / 120) * 4 : 11 + (rawS / 80) * 7, 11, preserveAccent && isYellowZone ? 15 : 18).toFixed(1));
        const shellL = isNeutral ? 96 : (preserveAccent && isYellowZone ? 95.2 : 94.8);
        const shell = hslToHex(hue, shellS, shellL);

        const tileS = isNeutral ? 0 : Number(clamp(shellS * 0.55, 6, 10).toFixed(1));
        const tile = hslToHex(hue, tileS, 97.5);
        const tileStrong = hslToHex(hue, tileS, 96.5);
        const tileSoft = hslToHex(hue, isNeutral ? 0 : Number(clamp(shellS * 0.72, 7, 12).toFixed(1)), 96.2);

        const darkTintHue = (preserveAccent && isYellowZone) ? Math.max(32, hue - 10) : hue;
        const lineS = isNeutral ? 0 : Number(clamp(shellS * 1.4, 14, 26).toFixed(1));
        const hairline = hslaCss(darkTintHue, lineS, 24, 0.095);
        const cardBorder = hslaCss(darkTintHue, lineS, 24, 0.105);
        const btnBorder = hslaCss(darkTintHue, lineS, 24, 0.125);
        const rimTop = 'rgba(255, 255, 255, 0.85)';
        const rimInner = 'rgba(255, 255, 255, 0.68)';

        const btnBg = `linear-gradient(180deg, ${hslaCss(hue, tileS, 98.6, 0.95)}, ${hslaCss(hue, tileS, 96.6, 0.92)})`;
        const btnHover = `linear-gradient(180deg, ${hslaCss(hue, tileS, 99.3, 0.98)}, ${hslaCss(hue, tileS, 97.4, 0.95)})`;
        const segTrack = hslaCss(hue, isNeutral ? 0 : Math.min(20, shellS + 2), 24, 0.055);
        const inputBg = hslaCss(hue, tileS, 98.4, 0.92);
        const segOnBg = hslaCss(hue, tileS, 98.8, 0.96);
        const rowBg = hslaCss(hue, tileS, 97.8, 0.86);

        const textS = isNeutral ? 0 : Math.min(14, Math.round(shellS * 0.7));
        const fg = hslToHex(hue, textS, 14);
        const fgMuted = hslToHex(hue, isNeutral ? 0 : Math.min(12, Math.round(shellS * 0.6)), 40);
        const iconInk = hslaCss(hue, textS, 18, 0.68);

        const tileLum = rgbLuminance(hexToRgb(tile));
        const inkHue = (preserveAccent && isYellowZone) ? Math.max(32, hue - 12) : hue;
        const accentSat = isNeutral ? 0 : (preserveAccent ? clamp(rawS, 52, 86) : clamp(rawS, 28, 66));
        const accentInk = solveHueContrastHex(inkHue, accentSat, clamp(rawL, 24, 46), tileLum, 'darker', 4.6);

        let cta;
        let ctaFg;
        if (preserveAccent) {
            cta = rawL > 92 ? hslToHex(hue, rawS, 86) : normalized;
            ctaFg = computeContrastAccentFg(cta);
        } else {
            const ctaSat = isNeutral ? 0 : clamp(rawS, 24, 64);
            cta = solveHueContrastHex(hue, ctaSat, clamp(rawL, 28, 52), 1.0, 'darker', 4.6);
            ctaFg = '#ffffff';
        }
        const stitchIndicator = hslaCss(hue, isNeutral ? 0 : clamp(rawS * 0.45, 16, 36), 46, 0.34);

        return {
            mode: 'light',
            neutral: isNeutral,
            hue: Math.round(hue),
            shell,
            shellL,
            shellS,
            tile,
            tileSolid: tile,
            tileStrong,
            tileSoft,
            rowBg,
            btnBg,
            btnHover,
            inputBg,
            segTrack,
            segOnBg,
            hairline,
            cardBorder,
            btnBorder,
            rimTop,
            rimInner,
            fg,
            fgMuted,
            titleInk: fg,
            iconInk,
            accentInk,
            cta,
            ctaFg,
            stitchIndicator,
        };
    }

    // Dark mode: deep obsidian shell (L = 8%–9%, S = 6%–14%) + clean same-hue translucent tile (L = 88%, alpha 0.07–0.09)
    const shellS = isNeutral ? 0 : Number(clamp(6 + (rawS / 100) * 8, 6, 14).toFixed(1));
    const shellL = 8.5;
    const shellRgb = hslToRgb(hue, shellS, shellL);
    const shell = rgbToHex(shellRgb);

    const tintS = isNeutral ? 0 : Number(clamp(shellS * 1.8, 12, 26).toFixed(1));
    const tintRgb = hslToRgb(hue, tintS, 88);
    const tile = hslaCss(hue, tintS, 88, 0.075);
    const tileStrong = hslaCss(hue, tintS, 88, 0.095);
    const tileSoft = hslaCss(hue, tintS, 88, 0.048);
    const tileSolidRgb = compositeOver(tintRgb, 0.085, shellRgb);
    const tileSolid = rgbToHex(tileSolidRgb);

    const btnBg = hslaCss(hue, tintS, 88, 0.078);
    const btnHover = hslaCss(hue, tintS, 88, 0.125);
    const inputBg = 'rgba(0, 0, 0, 0.30)';
    const segTrack = 'rgba(0, 0, 0, 0.28)';
    const segOnBg = hslaCss(hue, tintS, 88, 0.14);
    const rowBg = hslaCss(hue, tintS, 88, 0.028);

    const hairline = isNeutral ? 'rgba(255, 255, 255, 0.09)' : hslaCss(hue, tintS, 84, 0.13);
    const cardBorder = isNeutral ? 'rgba(255, 255, 255, 0.10)' : hslaCss(hue, tintS, 84, 0.155);
    const btnBorder = isNeutral ? 'rgba(255, 255, 255, 0.11)' : hslaCss(hue, tintS, 84, 0.17);
    const rimTop = 'rgba(255, 255, 255, 0.12)';
    const rimInner = 'rgba(255, 255, 255, 0.08)';

    const textS = isNeutral ? 0 : Math.min(12, Math.round(shellS * 0.8));
    const fg = hslToHex(hue, textS, 94);
    const fgMuted = hslToHex(hue, textS, 69);
    const iconInk = hslaCss(hue, textS, 90, 0.76);

    const preserveAccent = Boolean(options.preserveAccent) && !isNeutral;
    const tileSolidLum = rgbLuminance(tileSolidRgb);
    const accentSat = isNeutral ? 0 : (preserveAccent ? clamp(rawS, 48, 92) : clamp(rawS * 0.78, 22, 56));
    const accentInk = solveHueContrastHex(hue, accentSat, preserveAccent ? clamp(rawL, 48, 78) : clamp(Math.max(rawL, 68), 64, 78), tileSolidLum, 'lighter', 4.8);

    let cta;
    let ctaFg;
    if (preserveAccent) {
        cta = rawL < 12 ? hslToHex(hue, rawS, 22) : normalized;
        ctaFg = computeContrastAccentFg(cta);
    } else {
        const ctaSat = isNeutral ? 0 : clamp(rawS * 0.72, 18, 54);
        const darkInkLum = rgbLuminance([16, 21, 27]);
        cta = solveHueContrastHex(hue, ctaSat, clamp(Math.max(rawL, 66), 64, 78), darkInkLum, 'lighter', 4.8);
        ctaFg = '#10151b';
    }
    const stitchIndicator = hslaCss(hue, isNeutral ? 0 : clamp(rawS * 0.45, 16, 36), 72, 0.28);

    return {
        mode: 'dark',
        neutral: isNeutral,
        hue: Math.round(hue),
        shell,
        shellL,
        shellS,
        tile,
        tileSolid,
        tileStrong,
        tileSoft,
        rowBg,
        btnBg,
        btnHover,
        inputBg,
        segTrack,
        segOnBg,
        hairline,
        cardBorder,
        btnBorder,
        rimTop,
        rimInner,
        fg,
        fgMuted,
        titleInk: fg,
        iconInk,
        accentInk,
        cta,
        ctaFg,
        stitchIndicator,
    };
}

const WBO_AMBIENT_PROP_MAP = Object.freeze([
    ['--wbo-bg', 'shell'],
    ['--wbo-surface', 'tileSolid'],
    ['--wbo-fg', 'fg'],
    ['--wbo-fg-muted', 'fgMuted'],
    ['--wbo-accent', 'cta'],
    ['--wbo-accent-fg', 'ctaFg'],
    ['--wbo-liquid-accent', 'cta'],
    ['--wbo-liquid-accent-fg', 'ctaFg'],
    ['--wbo-liquid-accent-ink', 'accentInk'],
    ['--wbo-liquid-title-ink', 'titleInk'],
    ['--wbo-liquid-icon-ink', 'iconInk'],
    ['--wbo-liquid-neutral', 'shell'],
    ['--wbo-liquid-canvas-base', 'shell'],
    ['--wbo-liquid-sticky-base', 'tileSolid'],
    ['--wbo-liquid-card-bg', 'tile'],
    ['--wbo-liquid-card-bg-strong', 'tileStrong'],
    ['--wbo-liquid-tile-soft', 'tileSoft'],
    ['--wbo-liquid-row-bg', 'rowBg'],
    ['--wbo-liquid-btn-bg', 'btnBg'],
    ['--wbo-liquid-btn-hover', 'btnHover'],
    ['--wbo-liquid-input-bg', 'inputBg'],
    ['--wbo-liquid-seg-track', 'segTrack'],
    ['--wbo-liquid-seg-on-bg', 'segOnBg'],
    ['--wbo-liquid-hairline', 'hairline'],
    ['--wbo-liquid-card-border', 'cardBorder'],
    ['--wbo-liquid-btn-border', 'btnBorder'],
    ['--wbo-liquid-rim-top', 'rimTop'],
    ['--wbo-liquid-rim-inner', 'rimInner'],
    ['--wbo-liquid-stitch-indicator', 'stitchIndicator'],
]);

const WEG_AMBIENT_PROP_MAP = Object.freeze([
    ['--weg-bg', 'shell'],
    ['--weg-surface', 'tileSolid'],
    ['--weg-fg', 'fg'],
    ['--weg-fg-muted', 'fgMuted'],
    ['--weg-accent', 'cta'],
    ['--weg-accent-fg', 'ctaFg'],
    ['--weg-liq-accent', 'cta'],
    ['--weg-liq-accent-fg', 'ctaFg'],
    ['--weg-liq-accent-ink', 'accentInk'],
    ['--weg-liq-title-ink', 'titleInk'],
    ['--weg-liq-icon-ink', 'iconInk'],
    ['--weg-liq-neutral', 'shell'],
    ['--weg-liq-canvas-base', 'shell'],
    ['--weg-liq-sticky-base', 'tileSolid'],
    ['--weg-liq-card-bg', 'tile'],
    ['--weg-liq-card-bg-strong', 'tileStrong'],
    ['--weg-liq-tile-soft', 'tileSoft'],
    ['--weg-liq-row-bg', 'rowBg'],
    ['--weg-liq-btn-bg', 'btnBg'],
    ['--weg-liq-btn-hover', 'btnHover'],
    ['--weg-liq-input-bg', 'inputBg'],
    ['--weg-liq-seg-track', 'segTrack'],
    ['--weg-liq-seg-on-bg', 'segOnBg'],
    ['--weg-liq-hairline', 'hairline'],
    ['--weg-liq-card-border', 'cardBorder'],
    ['--weg-liq-btn-border', 'btnBorder'],
    ['--weg-liq-rim-top', 'rimTop'],
    ['--weg-liq-rim-inner', 'rimInner'],
]);

export function applyAmbientLiquidVars(el, tokens, prefix = 'wbo') {
    if (!el?.style || !tokens) return;
    const map = prefix === 'weg' ? WEG_AMBIENT_PROP_MAP : WBO_AMBIENT_PROP_MAP;
    for (const [prop, key] of map) {
        if (tokens[key] !== undefined && tokens[key] !== null) {
            el.style.setProperty(prop, String(tokens[key]));
        }
    }
}

export function clearAmbientLiquidVars(el, prefix = 'wbo') {
    if (!el?.style) return;
    const map = prefix === 'weg' ? WEG_AMBIENT_PROP_MAP : WBO_AMBIENT_PROP_MAP;
    for (const [prop] of map) {
        el.style.removeProperty(prop);
    }
}
