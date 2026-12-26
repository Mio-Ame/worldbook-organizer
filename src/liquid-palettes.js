/** Material palettes are independent of the classic themePalette preference. */
export const DEFAULT_LIQUID_CUSTOM_ACCENT = '#4a78a8';

export const LIQUID_CUSTOM_ACCENT_PRESETS = Object.freeze([
    '#4a78a8',
    '#4f7d69',
    '#8f6081',
    '#9a6b52',
    '#5c6b7e',
]);

export const LIQUID_PALETTES = Object.freeze([
    { id: 'frost', label: '霜银曜石', lightBg: '#eef1f6', accent: '#525e6f' },
    { id: 'glacier', label: '冰川雾蓝', lightBg: '#e9f1f7', accent: '#39759b' },
    { id: 'sage', label: '鼠尾草绿', lightBg: '#eaf3ee', accent: '#39775f' },
    { id: 'sakura', label: '雾粉紫烟', lightBg: '#f4ebf1', accent: '#a65b87' },
    { id: 'host', label: '跟随酒馆', lightBg: '#eef1f6', accent: '#65778a' },
    { id: 'custom', label: '自定义色', lightBg: '#eef1f6', accent: DEFAULT_LIQUID_CUSTOM_ACCENT },
]);

export function resolveLiquidPalette(value) {
    return LIQUID_PALETTES.some((p) => p.id === value) ? value : 'glacier';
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

/**
 * Compute readable foreground ink (#ffffff or #111827) for a given hex accent color
 * using WCAG 2.1 relative luminance and contrast ratio.
 */
export function computeContrastAccentFg(hexColor) {
    const hex = normalizeLiquidCustomAccent(hexColor).slice(1);
    const channels = [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
    ].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    const lum = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    // Relative luminance of #111827 is ~0.00801; #ffffff is 1.0
    const whiteContrast = 1.05 / (lum + 0.05);
    const darkContrast = (lum + 0.05) / (0.00801 + 0.05);
    return whiteContrast >= darkContrast ? '#ffffff' : '#111827';
}
