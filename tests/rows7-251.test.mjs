import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeSettings } from '../src/core/settings.js';
import { readStyleSource } from './style-source.mjs';

const readSheet = (name) => readFileSync(new URL(`../styles/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('251 X4: an old stored foreignDropdownBar:false migrates to true exactly once', () => {
    const first = normalizeSettings({ foreignDropdownBar: false });
    assert.equal(first.foreignDropdownBar, true);
    assert.equal(first.foreignDropdownBarMigrated, true);
    // A user who turns it off *after* migration keeps it off.
    const second = normalizeSettings({ foreignDropdownBar: false, foreignDropdownBarMigrated: true });
    assert.equal(second.foreignDropdownBar, false);
    assert.equal(second.foreignDropdownBarMigrated, true);
});

test('251 X2: badges truncate at the tail (left aligned), never center-clip', () => {
    const css = readStyleSource('30-dropdown-select2.css');
    const base = css.match(/\.wbo-s2-badge,\s*\n\.wbo-origin-badge\s*\{([\s\S]*?)\n\}/);
    assert.ok(base, 'badge base rule must exist');
    assert.match(base[1], /text-overflow:\s*ellipsis/);
    assert.match(base[1], /overflow:\s*hidden/);
    assert.match(base[1], /white-space:\s*nowrap/);
    assert.match(base[1], /text-align:\s*left/);
    assert.doesNotMatch(base[1], /justify-content:\s*center/);
    const mobile = readStyleSource('10-base-window.css');
    const mp = mobile.match(/\.wbo-mp-popover \.wbo-s2-badge,\s*\n\.wbo-mp-popover \.wbo-origin-badge\s*\{([\s\S]*?)\n\}/);
    assert.ok(mp, 'mobile badge rule must exist');
    assert.doesNotMatch(mp[1], /justify-content:\s*center/);
    assert.match(mp[1], /justify-content:\s*flex-start/);
});

test('251 X3: character rows share one fixed line height', () => {
    const css = readStyleSource('30-dropdown-select2.css');
    assert.match(css, /\.wbo-s2-item\.wbo-s2-char-row[^{]*\{[\s\S]*?height:\s*40px/);
    assert.match(css, /\.wbo-s2-item\.wbo-s2-char-row \.wbo-s2-title[\s\S]*?text-overflow:\s*ellipsis/);
});

test('desktop character rows tighten to 28px while the base and mobile 40px rules stay intact', () => {
    const css = readStyleSource('30-dropdown-select2.css');
    const desktopStart = css.indexOf('@media (min-width: 681px)');
    assert.ok(desktopStart >= 0);
    const desktopBlock = css.slice(desktopStart, css.indexOf('\n[data-wbo-binding-instance] .is-multi-row', desktopStart));
    const compactRule = desktopBlock.match(/\.wbo-s2-item\.wbo-s2-char-row,\s*\.wbo-s2-item\.wbo-s2-char-row \.wbo-s2-main \{([\s\S]*?)\n    \}/);
    assert.ok(compactRule, 'desktop media block contains the compact character-row rule');
    assert.match(compactRule[1], /height:\s*28px !important;/);
    assert.match(compactRule[1], /min-height:\s*28px !important;/);
    assert.match(compactRule[1], /max-height:\s*28px !important;/);
    const mobileStart = css.indexOf('/* WHY: keep two-line character rows compact');
    assert.ok(mobileStart >= 0);
    const mobileEnd = css.indexOf('\n}', mobileStart);
    assert.ok(mobileEnd > mobileStart);
    const mobileBlock = css.slice(mobileStart, mobileEnd);
    assert.match(mobileBlock, /\.wbo-s2-char-row,?[\s\S]*?height:\s*40px !important;/);
    assert.match(css, /\.wbo-s2-item\.wbo-s2-char-row,\s*\n\.wbo-s2-item\.wbo-s2-char-row \.wbo-s2-main \{\s*\n\s*height:\s*40px !important;/,
        'base character-row rule remains at 40px');
});

test('253 AA4: ordinary rows use a two-line clamp, never single-line ellipsis', () => {
    const css = readStyleSource('10-base-window.css');
    const title = css.match(/#wbo-mp-list \.wbo-mp-sec:not\(\.wbo-mp-bare-sec\):not\(\.wbo-mp-char-sec\) \.wbo-mp-row-title[\s\S]*?\{([\s\S]*?)\n\}/);
    assert.ok(title, 'ordinary row title rule must exist');
    assert.match(title[1], /-webkit-line-clamp:\s*2/);
    assert.match(title[1], /white-space:\s*normal/);
});

test('253 AA3: row actions are right-aligned and keep a 45% cap', () => {
    const css = readStyleSource('10-base-window.css');
    const actions = css.match(/\.wbo-mp-row-actions\s*\{([\s\S]*?)\n\}/);
    assert.ok(actions, 'actions rule must exist');
    assert.match(actions[1], /justify-content:\s*flex-end/);
    assert.match(actions[1], /margin-left:\s*auto/);
    assert.match(actions[1], /max-width:\s*45%/);
});

test('253 AA2: badge text is sampled with rendered text and overflow styles', async () => {
    const src = await import('node:fs/promises').then((fs) => fs.readFile('src/native-filter/diag-report.js', 'utf8'));
    assert.match(src, /renderedText/);
    assert.match(src, /textOverflow/);
    assert.match(src, /justifyContent/);
    assert.match(src, /badgeSample/);
});

test('R6 / R14 修订：下拉徽章放宽至 8.5em、保留书名优先与尾部省略、来源胶囊与星标对齐', () => {
    const baseCss = readSheet('10-base-window.css');
    const mp = baseCss.match(/\.wbo-mp-popover \.wbo-s2-badge,\s*\n\.wbo-mp-popover \.wbo-origin-badge\s*\{([\s\S]*?)\n\}/);
    assert.ok(mp, 'mobile badge rule must exist');
    assert.match(mp[1], /max-width:\s*8\.5em\s*!important/);
    assert.match(mp[1], /flex-shrink:\s*1/);
    assert.doesNotMatch(baseCss, /max-width:\s*5\.5em/);
    const mpOrigin = baseCss.match(/\.wbo-mp-popover \.wbo-origin-badge,\s*\n\.wbo-mp-popover \.wbo-s2-badge\.is-origin[\s\S]*?\{([\s\S]*?)\n\}/);
    assert.ok(mpOrigin, 'mobile origin pill rule must exist');
    assert.match(mpOrigin[1], /color-mix\(in srgb,\s*currentColor 7%,\s*transparent\)/);
    assert.match(mpOrigin[1], /color-mix\(in srgb,\s*currentColor 15%,\s*transparent\)/);
    assert.match(mpOrigin[1], /padding-left:\s*5px\s*!important/);
    assert.match(mpOrigin[1], /padding-right:\s*5px\s*!important/);

    const s2Css = readSheet('30-dropdown-select2.css');
    assert.doesNotMatch(s2Css, /max-width:\s*5\.5em/);
    const s2Base = s2Css.match(/\.wbo-s2-badge,\s*\n\.wbo-origin-badge\s*\{([\s\S]*?)\n\}/);
    const s2Origin = s2Css.match(/\.wbo-origin-badge,\s*\n\.wbo-s2-badge\.is-origin\s*\{([\s\S]*?)\n\}/);
    const s2Dd = s2Css.match(/\.select2-dropdown \.wbo-s2-badge,\s*\n\.select2-dropdown \.wbo-origin-badge\s*\{([\s\S]*?)\n\}/);
    assert.ok(s2Base && s2Origin && s2Dd, 'select2 badge rules must exist');
    for (const block of [s2Base[1], s2Origin[1], s2Dd[1]]) {
        assert.match(block, /max-width:\s*8\.5em/);
        assert.doesNotMatch(block, /justify-content:\s*center/);
    }
    assert.match(s2Origin[1], /color-mix\(in srgb,\s*currentColor 7%,\s*transparent\)/);
    assert.match(s2Origin[1], /color-mix\(in srgb,\s*currentColor 15%,\s*transparent\)/);
    assert.match(s2Origin[1], /padding-left:\s*5px\s*!important/);
    assert.match(s2Origin[1], /padding-right:\s*5px\s*!important/);

    const hubCss = readSheet('80-quick-hub-picker.css');
    assert.doesNotMatch(hubCss, /max-width:\s*5\.5em/);
    const rightBadge = hubCss.match(/\.wbo-s2-right \.wbo-s2-badge\s*\{([\s\S]*?\n\})[\s\S]*?\.wbo-s2-right \.wbo-origin-badge\s*\{([\s\S]*?\n\})/);
    assert.ok(rightBadge, 'right badge rules must exist');
    assert.match(rightBadge[0], /\.wbo-s2-right \.wbo-s2-badge\s*\{[\s\S]*?max-width:\s*8\.5em\s*!important/);
    assert.match(rightBadge[2], /max-width:\s*8\.5em\s*!important/);
    assert.match(hubCss, /\.wbo-s2-right,\s*\n\.wbo-mp-row-actions\s*\{\s*\n\s*align-items:\s*center;\s*\n\s*flex:\s*0 0 auto;\s*\n\s*max-width:\s*40%;/);
    assert.match(hubCss, /\.wbo-s2-title\s*\{\s*\n\s*flex:\s*1 1 auto;\s*\n\s*min-width:\s*0;/);
    assert.match(hubCss, /\.wbo-s2-right \.wbo-s2-badge,\s*\n\.wbo-s2-right \.wbo-origin-badge,\s*\n\.wbo-mp-row-actions \.wbo-s2-badge,\s*\n\.wbo-mp-row-actions \.wbo-origin-badge\s*\{\s*\n\s*flex:\s*0 1 auto;\s*\n\s*min-width:\s*0;/);
    assert.match(hubCss, /\.wbo-s2-right,\s*\n\.wbo-mp-row-actions\s*\{\s*\n\s*align-items:\s*center;\s*\n\s*gap:\s*5px\s*!important;/);
    assert.match(hubCss, /\.wbo-s2-right \.wbo-origin-badge[\s\S]*?color-mix\(in srgb,\s*currentColor 7%,\s*transparent\)[\s\S]*?color-mix\(in srgb,\s*currentColor 15%,\s*transparent\)[\s\S]*?padding-left:\s*5px\s*!important;[\s\S]*?padding-right:\s*5px\s*!important;/);

    const searchCss = readSheet('82-entry-search-modal.css');
    assert.match(searchCss, /\.wbo-es-overlay \.wbo-es-book-meta-group\s*\{[\s\S]*?max-width:\s*5\.5em;/, 'R65 search modal badge width remains untouched');
});
