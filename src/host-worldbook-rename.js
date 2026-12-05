export async function migratePrimaryWorldbookBindings(characters, cachedBindings, oldName, newName, buildHeaders) {
    const targets = characters.filter((character) => {
        if (!character?.avatar) return false;
        const primary = character.shallow ? cachedBindings?.[character.avatar]?.primary : character.data?.extensions?.world;
        return primary === oldName;
    });
    const failures = [];

    for (const character of targets) {
        const { avatar } = character;
        try {
            // WHY: writeExtensionField changes local state before saving and can hide a rejected HTTP write.
            const response = await fetch('/api/characters/merge-attributes', {
                method: 'POST',
                headers: buildHeaders(),
                body: JSON.stringify({ avatar, data: { extensions: { world: newName } } }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            if (character.data?.extensions) character.data.extensions.world = newName;
            const cached = cachedBindings?.[avatar];
            if (cached?.primary === oldName) cached.primary = newName;
        } catch (error) {
            failures.push({ avatar, error: String(error?.message || error) });
        }
    }

    return { count: targets.length - failures.length, failures };
}
