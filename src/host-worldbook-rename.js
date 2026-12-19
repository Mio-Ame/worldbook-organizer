export async function migratePrimaryWorldbookBindings(
    characters,
    cachedBindings,
    oldName,
    newName,
    buildHeaders,
    fetchFullCharacter = null,
    withAvatarLock = null,
) {
    const resolved = [];
    const failures = [];

    for (const character of Array.isArray(characters) ? characters : []) {
        if (!character?.avatar) continue;
        const hasCachedEntry = Boolean(cachedBindings && Object.hasOwn(cachedBindings, character.avatar));
        if (character.shallow && !hasCachedEntry && typeof fetchFullCharacter === 'function') {
            try {
                const full = await fetchFullCharacter(character.avatar);
                if (!full || typeof full !== 'object') {
                    failures.push({ avatar: character.avatar, error: '无法读取精简角色卡的绑定信息' });
                    continue;
                }
                resolved.push({ orig: character, hydrated: full });
            } catch (error) {
                failures.push({ avatar: character.avatar, error: String(error?.message || error) });
            }
            continue;
        }
        resolved.push({ orig: character, hydrated: character });
    }

    const targets = resolved.filter(({ orig, hydrated }) => {
        const primary = hydrated.shallow
            ? cachedBindings?.[orig.avatar]?.primary
            : hydrated.data?.extensions?.world;
        return primary === oldName;
    });

    let migratedCount = 0;
    for (const { orig, hydrated } of targets) {
        const { avatar } = orig;
        try {
            const migrate = async () => {
                // WHY: writeExtensionField changes local state before saving and can hide a rejected HTTP write.
                const response = await fetch('/api/characters/merge-attributes', {
                    method: 'POST',
                    headers: buildHeaders(),
                    body: JSON.stringify({ avatar, data: { extensions: { world: newName } } }),
                });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                if (orig.data?.extensions) orig.data.extensions.world = newName;
                if (hydrated !== orig && hydrated.data?.extensions) hydrated.data.extensions.world = newName;
                const cached = cachedBindings?.[avatar];
                if (cached?.primary === oldName) cached.primary = newName;
                migratedCount += 1;
            };
            if (typeof withAvatarLock === 'function') await withAvatarLock(avatar, migrate);
            else await migrate();
        } catch (error) {
            failures.push({ avatar, error: String(error?.message || error) });
        }
    }

    return { count: migratedCount, failures };
}
