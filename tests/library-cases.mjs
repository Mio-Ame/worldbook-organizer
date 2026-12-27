import { normalizeSettings, SPECIAL_GROUPS } from '../src/core.js';

export const tiers = [[200, 180, 120], [700, 700, 500], [4000, 2500, 1800]];

export function libraryCase(cards, books, bound) {
    const hits = Math.min(500, Math.floor(books / 5));
    const worldNames = Array.from({ length: books }, (_, i) =>
        `${i < hits ? '检索' : '普通'}-${i}-${'世界资料LongTitle'.repeat(4)}（${i}）`);
    const characters = Array.from({ length: cards }, (_, i) => ({
        avatar: `c${i}.png`, name: `Card ${i}`,
        data: { extensions: { world: worldNames[i % bound] } },
    }));
    const charLore = characters.map((_, i) => ({
        name: `c${i}`, extraBooks: [worldNames[i % 2 ? 0 : (i + 1) % bound]],
    }));
    const groups = Array.from({ length: 20 }, (_, i) => ({ id: 'group-' + i, name: '分组' + i }));
    const assignments = Object.fromEntries(worldNames.slice(bound).map((name, i) => [name, groups[i < 24 ? 0 : 1 + (i - 24) % 19].id]));
    const mounted = worldNames.slice(-Math.min(80, Math.floor(books / 20)));
    const settings = normalizeSettings({
        groups, assignments, editorHiddenGroupIds: [], globalHiddenGroupIds: [],
        pinnedBooks: worldNames.slice(bound, bound + Math.min(120, Math.floor(books / 10))),
        dropdownCollapsed: { [SPECIAL_GROUPS.CHARACTER]: true },
    });
    return { worldNames, settings, mounted, hits, input: { characters, charLore, worldNamesSet: new Set(worldNames) } };
}
