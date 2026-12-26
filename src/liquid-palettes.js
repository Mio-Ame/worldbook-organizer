/** Material palettes are independent of the classic themePalette preference. */
export const LIQUID_PALETTES = Object.freeze([
    { id: 'frost', label: '霜银极光 / 曜石霜灰', lightBg: '#f4f5f7', accent: '#545b66' },
    { id: 'glacier', label: '冰川雾蓝', lightBg: '#edf5fa', accent: '#39759b' },
    { id: 'sage', label: '鼠尾草绿', lightBg: '#eff6f2', accent: '#39775f' },
    { id: 'sakura', label: '雾粉紫烟', lightBg: '#faf1f6', accent: '#a65b87' },
    { id: 'host', label: '跟随酒馆', lightBg: '#f4f5f7', accent: '#65778a' },
]);
export function resolveLiquidPalette(value) {
    return LIQUID_PALETTES.some(p => p.id === value) ? value : 'glacier';
}
