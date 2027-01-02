import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_SETTINGS, MODULE_NAME, normalizeSettings, setManagerLayoutMode } from '../src/core/settings.js';
import { migrateManagerLayout } from '../src/core/migrate.js';
import { exportConfigData, importConfigData } from '../src/core/entries.js';
import { getSettings } from '../src/host.js';

const pickLayout = ({ version, managerLayoutMode, managerLayoutModeOrigin, managerLayoutModePendingDefault }) => ({
    version,
    managerLayoutMode,
    managerLayoutModeOrigin,
    managerLayoutModePendingDefault,
});

const V1_STAGE = { version: 1, managerLayoutMode: 'classic' };
const V2_RELEASE = { version: 2, managerLayoutMode: 'flat' };
const V3_RELEASE = { version: 3, managerLayoutMode: 'classic' };
const V4_RELEASE = { version: 4, managerLayoutMode: 'flat' };

test('R24-8 (B02): DEFAULT_SETTINGS switches to v4 flat/default while preserving v1->v2->v3 history', () => {
    assert.equal(DEFAULT_SETTINGS.version, 4);
    assert.equal(DEFAULT_SETTINGS.managerLayoutMode, 'flat');
    assert.equal(DEFAULT_SETTINGS.managerLayoutModeOrigin, 'default');
    assert.equal(DEFAULT_SETTINGS.managerLayoutModePendingDefault, false);

    // Historical v1 -> v2 -> v3 -> v4 chain for an unclicked user
    const v1Staged = migrateManagerLayout({ version: 1 }, V1_STAGE);
    assert.deepEqual(v1Staged, { version: 1, managerLayoutMode: 'classic', managerLayoutModePendingDefault: true });

    const v2FromV1 = migrateManagerLayout(v1Staged, V2_RELEASE);
    assert.deepEqual(v2FromV1, { version: 2, managerLayoutMode: 'flat', managerLayoutModePendingDefault: false });

    const v3FromV1 = migrateManagerLayout(v1Staged, V3_RELEASE);
    assert.deepEqual(v3FromV1, {
        version: 3,
        managerLayoutMode: 'classic',
        managerLayoutModeOrigin: 'default',
        managerLayoutModePendingDefault: false,
    });

    // Trusted v3 default upgrades to v4 flat/default
    const v4FromV3Default = migrateManagerLayout(v3FromV1, V4_RELEASE);
    assert.deepEqual(v4FromV3Default, {
        version: 4,
        managerLayoutMode: 'flat',
        managerLayoutModeOrigin: 'default',
        managerLayoutModePendingDefault: false,
    });

    // v2 flat stayed preserved at v3 and stays preserved at v4
    const v3FromV2 = migrateManagerLayout(v2FromV1, V3_RELEASE);
    assert.deepEqual(v3FromV2, {
        version: 3,
        managerLayoutMode: 'flat',
        managerLayoutModeOrigin: 'preserved',
        managerLayoutModePendingDefault: false,
    });
    assert.deepEqual(migrateManagerLayout(v3FromV2, V4_RELEASE), {
        version: 4,
        managerLayoutMode: 'flat',
        managerLayoutModeOrigin: 'preserved',
        managerLayoutModePendingDefault: false,
    });
});

test('R24-8 (B02): origin-based v4 migration matrix covers every upgrade, preserve, invalid, and non-downgrade case', () => {
    // 1. Fresh, missing, invalid mode, v1 stagedDefault, and trusted v3 default -> v4 flat/default
    for (const raw of [
        null,
        {},
        { version: 1 },
        { version: 1, managerLayoutMode: 'classic', managerLayoutModePendingDefault: true },
        { version: 1, managerLayoutMode: 'bogus' },
        { version: 2 },
        { version: 3, managerLayoutMode: 'classic', managerLayoutModeOrigin: 'default' },
        { version: 3, managerLayoutMode: 'flat', managerLayoutModeOrigin: 'default' },
        { version: 3, managerLayoutMode: 'invalid', managerLayoutModeOrigin: 'explicit' },
    ]) {
        const cfg = normalizeSettings(raw);
        assert.deepEqual(pickLayout(cfg), {
            version: 4,
            managerLayoutMode: 'flat',
            managerLayoutModeOrigin: 'default',
            managerLayoutModePendingDefault: false,
        }, JSON.stringify(raw));
    }

    // 2. Explicit classic & explicit flat survive v3 -> v4 unchanged in mode & origin
    for (const mode of ['classic', 'flat']) {
        const explicit = normalizeSettings({ version: 3, managerLayoutMode: mode, managerLayoutModeOrigin: 'explicit' });
        assert.deepEqual(pickLayout(explicit), {
            version: 4,
            managerLayoutMode: mode,
            managerLayoutModeOrigin: 'explicit',
            managerLayoutModePendingDefault: false,
        });
    }

    // 3. Preserved / missing / invalid origin on v3 (and untrusted v2 origin) conservatively preserve valid mode
    for (const mode of ['classic', 'flat']) {
        for (const raw of [
            { version: 1, managerLayoutMode: mode },
            { version: 2, managerLayoutMode: mode },
            { version: 2, managerLayoutMode: mode, managerLayoutModeOrigin: 'default' },
            { version: 3, managerLayoutMode: mode },
            { version: 3, managerLayoutMode: mode, managerLayoutModeOrigin: 'preserved' },
            { version: 3, managerLayoutMode: mode, managerLayoutModeOrigin: 'corrupted' },
        ]) {
            const cfg = normalizeSettings(raw);
            assert.deepEqual(pickLayout(cfg), {
                version: 4,
                managerLayoutMode: mode,
                managerLayoutModeOrigin: 'preserved',
                managerLayoutModePendingDefault: false,
            }, JSON.stringify(raw));
        }
    }

    // 4. Never downgrade version (v5 stays v5 and does not overwrite a future v5 default)
    const futureExplicit = normalizeSettings({ version: 5, managerLayoutMode: 'classic', managerLayoutModeOrigin: 'explicit' });
    assert.deepEqual(pickLayout(futureExplicit), {
        version: 5,
        managerLayoutMode: 'classic',
        managerLayoutModeOrigin: 'explicit',
        managerLayoutModePendingDefault: false,
    });
    const futureDefault = normalizeSettings({ version: 5, managerLayoutMode: 'classic', managerLayoutModeOrigin: 'default' });
    assert.equal(futureDefault.version, 5);
    assert.equal(futureDefault.managerLayoutMode, 'classic');
});

test('R24-8 (B02): repeated normalize, restart reload, export/import, and same-value click remain consistent', (t) => {
    const prevST = globalThis.SillyTavern;
    const extensionSettings = {};
    globalThis.SillyTavern = { getContext: () => ({ extensionSettings }) };
    t.after(() => { globalThis.SillyTavern = prevST; });

    // A. Trusted v3 default migrates once on boot, stays stable across restarts & repeated normalize
    extensionSettings[MODULE_NAME] = { version: 3, managerLayoutMode: 'classic', managerLayoutModeOrigin: 'default' };
    const booted = getSettings();
    assert.deepEqual(pickLayout(booted), {
        version: 4,
        managerLayoutMode: 'flat',
        managerLayoutModeOrigin: 'default',
        managerLayoutModePendingDefault: false,
    });
    assert.deepEqual(pickLayout(normalizeSettings(normalizeSettings(booted))), pickLayout(booted));

    // Same-value click on default 'flat' promotes origin -> 'explicit' once, then becomes a no-op
    assert.equal(setManagerLayoutMode(booted, 'flat'), true);
    assert.equal(booted.managerLayoutModeOrigin, 'explicit');
    assert.equal(setManagerLayoutMode(booted, 'flat'), false);

    // Simulated restart (JSON serialization round-trip) preserves explicit 'flat'
    extensionSettings[MODULE_NAME] = JSON.parse(JSON.stringify(booted));
    const restarted = getSettings();
    assert.deepEqual(pickLayout(restarted), {
        version: 4,
        managerLayoutMode: 'flat',
        managerLayoutModeOrigin: 'explicit',
        managerLayoutModePendingDefault: false,
    });

    // B. Export/import portable config preserves destination user's explicit 'classic' layout
    const classicUser = normalizeSettings({ version: 3, managerLayoutMode: 'classic', managerLayoutModeOrigin: 'explicit' });
    const exported = exportConfigData(restarted);
    const imp = importConfigData(classicUser, JSON.stringify(exported));
    assert.equal(imp.ok, true);
    assert.deepEqual(pickLayout(classicUser), {
        version: 4,
        managerLayoutMode: 'classic',
        managerLayoutModeOrigin: 'explicit',
        managerLayoutModePendingDefault: false,
    });
});
