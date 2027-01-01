#!/usr/bin/env node
/**
 * Read-only static redline guard for Worldbook Organizer (WBO).
 * Verifies liquid-glass @supports isolation, sticky-header opacity,
 * overflow:hidden prohibition on group cards, absence of cold-blue row colors,
 * untouched read-only files against the git base ref, plus D-track ratchet guards:
 * - non-protected CSS `!important` count ratchet (never increases)
 * - no switch outer-glow box-shadow & no deprecated `--weg-liq-*` mirror tokens
 * - light-mode inset pure-white highlight alpha <= 0.55
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LIQUID_FILES = [
    'styles/95-ui-liquid.css',
    'styles/96-entry-groups-liquid.css',
];

const READONLY_FILES = [
    'AGENTS.md',
    'styles/30-dropdown-select2.css',
    'styles/31-editor-dropdown.css',
];

const PROTECTED_CSS_FILES = new Set([
    'styles/30-dropdown-select2.css',
    'styles/31-editor-dropdown.css',
]);

// Ratchet baseline for non-protected CSS `!important` declarations (strictly non-increasing)
export const MAX_NON_PROTECTED_IMPORTANT = 5517;
export const MAX_LIGHT_INSET_WHITE_ALPHA = 0.55;

const COLD_BLUE_HEX_RE = /#(?:f8f9fc|1a1c24)\b/gi;
const BACKDROP_TOKEN_RE = /backdrop-filter|blur\(/gi;
const DEPRECATED_WEG_LIQ_RE = /--weg-liq-[a-z0-9-]+/gi;
const DEPRECATED_SWITCH_ALIAS_RE = /(?<![a-z0-9-])(?:--wbo-track-on|--wbo-switch-on-bg|--wbo-switch-off-bg|--wbo-liquid-track-on|--wbo-st-switch-on|--weg-track-on|--wbo-switch-thumb)(?![a-z0-9-])/gi;
const INSET_PURE_WHITE_RE = /inset\s+[^;{}]*?rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*(0?\.\d+|1(?:\.0+)?)\s*\)/gi;

function walkCssFiles(rootDir) {
    const out = [];
    for (const rel of ['styles', 'src/entry-groups']) {
        const dir = path.join(rootDir, rel);
        if (!fs.existsSync(dir)) continue;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isFile() && entry.name.endsWith('.css')) {
                out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
            }
        }
    }
    const rootCss = path.join(rootDir, 'style.css');
    if (fs.existsSync(rootCss)) out.push('style.css');
    return out.sort();
}

/**
 * Compute for each character index whether it lies inside an `@supports`
 * prelude or block body, ignoring braces inside CSS comments and strings.
 */
export function findBackdropTokensOutsideSupports(cssText) {
    const len = cssText.length;
    const inSupports = new Uint8Array(len);
    let braceDepth = 0;
    const supportsDepthStack = [];
    let pendingSupports = false;
    let inComment = false;
    let quote = '';

    for (let i = 0; i < len; i += 1) {
        const ch = cssText[i];
        const next = cssText[i + 1] || '';

        if (inComment) {
            if (supportsDepthStack.length > 0 || pendingSupports) inSupports[i] = 1;
            if (ch === '*' && next === '/') {
                if (supportsDepthStack.length > 0 || pendingSupports) inSupports[i + 1] = 1;
                inComment = false;
                i += 1;
            }
            continue;
        }

        if (quote) {
            if (supportsDepthStack.length > 0 || pendingSupports) inSupports[i] = 1;
            if (ch === '\\' && i + 1 < len) {
                if (supportsDepthStack.length > 0 || pendingSupports) inSupports[i + 1] = 1;
                i += 1;
            } else if (ch === quote) {
                quote = '';
            }
            continue;
        }

        if (ch === '/' && next === '*') {
            inComment = true;
            if (supportsDepthStack.length > 0 || pendingSupports) {
                inSupports[i] = 1;
                inSupports[i + 1] = 1;
            }
            i += 1;
            continue;
        }

        if (ch === '"' || ch === "'") {
            quote = ch;
            if (supportsDepthStack.length > 0 || pendingSupports) inSupports[i] = 1;
            continue;
        }

        if (!pendingSupports && ch === '@' && /^@supports\b/i.test(cssText.slice(i, i + 10))) {
            pendingSupports = true;
        }

        if (supportsDepthStack.length > 0 || pendingSupports) {
            inSupports[i] = 1;
        }

        if (ch === '{') {
            braceDepth += 1;
            if (pendingSupports) {
                supportsDepthStack.push(braceDepth);
                pendingSupports = false;
            }
        } else if (ch === '}') {
            if (supportsDepthStack.length > 0 && supportsDepthStack[supportsDepthStack.length - 1] === braceDepth) {
                supportsDepthStack.pop();
            }
            braceDepth = Math.max(0, braceDepth - 1);
        } else if (ch === ';' && pendingSupports) {
            pendingSupports = false;
        }
    }

    const violations = [];
    BACKDROP_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = BACKDROP_TOKEN_RE.exec(cssText)) !== null) {
        if (!inSupports[m.index]) {
            const line = cssText.slice(0, m.index).split('\n').length;
            violations.push({ line, token: m[0] });
        }
    }
    return violations;
}

/**
 * Check whether any selector directly targeting `.wbo-group` or `.weg-group-card`
 * sets `overflow: hidden` (or `overflow-x/y: hidden`).
 */
export function findForbiddenGroupCardOverflow(cssText) {
    const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
    const violations = [];
    const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
    let m;
    while ((m = ruleRe.exec(stripped)) !== null) {
        const selectorGroup = m[1];
        const body = m[2];
        if (!/\boverflow(?:-[xy])?\s*:\s*hidden\b/i.test(body)) continue;
        const selectors = selectorGroup.split(',').map((s) => s.trim()).filter(Boolean);
        for (const sel of selectors) {
            const subject = sel.split(/[\s>+~]+/).pop() || '';
            const cleanSubject = subject.replace(/:[^.\s#[]+(?:\([^)]*\))?/g, '');
            const classes = cleanSubject.match(/\.[A-Za-z0-9_-]+/g) || [];
            if (classes.includes('.wbo-group') || classes.includes('.weg-group-card')) {
                violations.push({ selector: sel });
            }
        }
    }
    return violations;
}

/**
 * Detect colored outer-glow box-shadow on switch track/input rules in CSS.
 */
export function findSwitchOuterGlowViolations(cssText) {
    const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
    const violations = [];
    const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
    let m;
    while ((m = ruleRe.exec(stripped)) !== null) {
        const selector = m[1].trim();
        const body = m[2];
        if (!/(?:\.wbo-switch-track|\.wbo-switch-input|\.weg-switch|\.wbo-mini-switch|\.wbo-qe-switch-track|\.wbo-stitch-switch)/.test(selector)) {
            continue;
        }
        // Skip thumb pseudo-elements and explicit thumb elements
        if (/::after\b|\.weg-switch-thumb\b/.test(selector)) continue;
        const shadowMatch = /box-shadow\s*:\s*([^;]+);/i.exec(body);
        if (!shadowMatch) continue;
        const shadowVal = shadowMatch[1];
        // Detect outer glow shadows (non-inset spread/blur with color-mix/rgb/rgba on switch tracks)
        const parts = shadowVal.split(/,(?![^(]*\))/).map((p) => p.trim());
        const hasOuterGlow = parts.some((part) => {
            if (/^inset\b/i.test(part)) return false;
            if (!/\b(?:color-mix|rgba?)\s*\(/i.test(part)) return false;
            if (/\bcolor-mix\s*\(/i.test(part)) return true;
            return /^0(?:px)?\s+0(?:px)?\s+[1-9]/i.test(part);
        });
        if (hasOuterGlow) {
            violations.push({ selector, shadow: shadowVal.trim() });
        }
    }
    return violations;
}

/**
 * Detect inset pure-white highlight shadows whose alpha exceeds MAX_LIGHT_INSET_WHITE_ALPHA.
 */
export function findExcessiveLightInsetHighlights(cssText, maxAlpha = MAX_LIGHT_INSET_WHITE_ALPHA) {
    const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
    const violations = [];
    INSET_PURE_WHITE_RE.lastIndex = 0;
    let m;
    while ((m = INSET_PURE_WHITE_RE.exec(stripped)) !== null) {
        const alpha = Number(m[1]);
        if (Number.isFinite(alpha) && alpha > maxAlpha + 1e-9) {
            const line = stripped.slice(0, m.index).split('\n').length;
            violations.push({ line, alpha, snippet: m[0].trim() });
        }
    }
    return violations;
}

export function auditWboRedlines({ rootDir = process.cwd(), baseRef = 'dev' } = {}) {
    const errors = [];
    const checks = [];

    // 1. Liquid glass @supports isolation & iOS touch-callout disable
    for (const rel of LIQUID_FILES) {
        const full = path.join(rootDir, rel);
        if (!fs.existsSync(full)) {
            errors.push(`[missing] ${rel} not found`);
            continue;
        }
        const css = fs.readFileSync(full, 'utf8');
        const naked = findBackdropTokensOutsideSupports(css);
        for (const v of naked) {
            errors.push(`[liquid-backdrop-supports] ${rel}:${v.line} has "${v.token}" outside @supports`);
        }
        const iosBlock = /@supports\s*\(\s*-webkit-touch-callout\s*:\s*none\s*\)\s*\{([\s\S]*?)\n\}/i.exec(css);
        if (!iosBlock || !/backdrop-filter\s*:\s*none\s*!important/i.test(iosBlock[1])) {
            errors.push(`[liquid-ios-guard] ${rel} missing @supports (-webkit-touch-callout: none) with backdrop-filter: none !important`);
        }
        // 4. No hardcoded cold-blue row backgrounds
        COLD_BLUE_HEX_RE.lastIndex = 0;
        let cold;
        while ((cold = COLD_BLUE_HEX_RE.exec(css)) !== null) {
            const line = css.slice(0, cold.index).split('\n').length;
            errors.push(`[liquid-no-cold-blue] ${rel}:${line} contains forbidden cold-blue color ${cold[0]}`);
        }
    }
    checks.push('liquid-backdrop-supports', 'liquid-ios-guard', 'liquid-no-cold-blue');

    // 2. .wbo-group / .weg-group-card no overflow: hidden
    const allCssFiles = walkCssFiles(rootDir);
    let nonProtectedImportantCount = 0;
    for (const rel of allCssFiles) {
        const css = fs.readFileSync(path.join(rootDir, rel), 'utf8');
        const hits = findForbiddenGroupCardOverflow(css);
        for (const h of hits) {
            errors.push(`[group-card-overflow] ${rel} sets overflow: hidden on "${h.selector}"`);
        }
        if (!PROTECTED_CSS_FILES.has(rel) && rel !== 'style.css') {
            const impMatches = css.match(/!important/g);
            nonProtectedImportantCount += impMatches ? impMatches.length : 0;

            // Ratchet 2a: No deprecated --weg-liq-* mirror tokens or legacy switch aliases
            const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
            DEPRECATED_WEG_LIQ_RE.lastIndex = 0;
            const dep = DEPRECATED_WEG_LIQ_RE.exec(stripped);
            if (dep) {
                const line = stripped.slice(0, dep.index).split('\n').length;
                errors.push(`[no-deprecated-weg-liq] ${rel}:${line} reintroduces deprecated mirror token ${dep[0]}`);
            }
            DEPRECATED_SWITCH_ALIAS_RE.lastIndex = 0;
            const swDep = DEPRECATED_SWITCH_ALIAS_RE.exec(stripped);
            if (swDep) {
                const line = stripped.slice(0, swDep.index).split('\n').length;
                errors.push(`[no-deprecated-switch-alias] ${rel}:${line} reintroduces deprecated switch alias ${swDep[0]}`);
            }

            // Ratchet 2b: No colored outer-glow box-shadow on switches
            for (const g of findSwitchOuterGlowViolations(css)) {
                errors.push(`[no-switch-outer-glow] ${rel} switch selector "${g.selector}" has outer-glow shadow: ${g.shadow}`);
            }

            // Ratchet 3: Light-mode inset pure-white highlight alpha <= 0.55
            for (const h of findExcessiveLightInsetHighlights(css, MAX_LIGHT_INSET_WHITE_ALPHA)) {
                errors.push(`[light-inset-highlight-cap] ${rel}:${h.line} inset white alpha ${h.alpha} exceeds ${MAX_LIGHT_INSET_WHITE_ALPHA}`);
            }
        }
    }
    checks.push('group-card-no-overflow-hidden');

    if (nonProtectedImportantCount > MAX_NON_PROTECTED_IMPORTANT) {
        errors.push(`[important-ratchet] non-protected CSS !important count is ${nonProtectedImportantCount}, exceeding ratchet ceiling ${MAX_NON_PROTECTED_IMPORTANT}`);
    }
    checks.push('important-ratchet', 'no-switch-glow-and-deprecated-weg-liq', 'light-inset-highlight-cap');

    // 3. Sticky headers opaque solid background
    const uiLiquid = fs.existsSync(path.join(rootDir, 'styles/95-ui-liquid.css'))
        ? fs.readFileSync(path.join(rootDir, 'styles/95-ui-liquid.css'), 'utf8')
        : '';
    const egLiquid = fs.existsSync(path.join(rootDir, 'styles/96-entry-groups-liquid.css'))
        ? fs.readFileSync(path.join(rootDir, 'styles/96-entry-groups-liquid.css'), 'utf8')
        : '';

    for (const headerSel of ['.wbo-group-header', '.wbo-stitch-group-head-bar', '.wbo-es-book-head']) {
        if (!uiLiquid.includes(headerSel)) {
            errors.push(`[sticky-header-opaque] styles/95-ui-liquid.css missing sticky header rule for ${headerSel}`);
        }
    }
    const uiStickyRule = /\.wbo-modal\.wbo-ui-liquid\s+:is\(\s*\.wbo-group-header\s*,\s*\.wbo-stitch-group-head-bar\s*,\s*\.wbo-es-book-head\s*\)\s*\{([^}]*)\}/.exec(uiLiquid);
    if (!/--wbo-liquid-sticky-base\s*:/.test(uiLiquid) || !uiStickyRule || !/var\(--wbo-liquid-sticky-wash\)/.test(uiStickyRule[1]) || !/var\(--wbo-liquid-neutral\)/.test(uiStickyRule[1]) || /background(?:-color)?\s*:\s*transparent/i.test(uiStickyRule[1])) {
        errors.push('[sticky-header-opaque] styles/95-ui-liquid.css missing 100% opaque sticky header rule for .wbo-group-header / .wbo-stitch-group-head-bar / .wbo-es-book-head');
    }
    const egStickyRule = /\.weg-modal\.weg-ui-liquid\s+\.weg-group-header\s*\{([^}]*)\}/.exec(egLiquid);
    if (!egStickyRule || !/var\(--wbo-liquid-sticky-wash\)/.test(egStickyRule[1]) || !/var\(--wbo-liquid-neutral\)/.test(egStickyRule[1]) || /background(?:-color)?\s*:\s*transparent/i.test(egStickyRule[1])) {
        errors.push('[sticky-header-opaque] styles/96-entry-groups-liquid.css missing 100% opaque .weg-group-header sticky rule');
    }
    checks.push('sticky-headers-opaque');

    // 5. Read-only files exist & untouched vs baseRef (when git baseRef is available)
    for (const rel of READONLY_FILES) {
        if (!fs.existsSync(path.join(rootDir, rel))) {
            errors.push(`[readonly-missing] ${rel} does not exist`);
        }
    }
    if (baseRef) {
        try {
            execFileSync('git', ['rev-parse', '--verify', baseRef], { cwd: rootDir, stdio: 'ignore' });
            const changed = execFileSync(
                'git',
                ['diff', '--name-only', baseRef, '--', ...READONLY_FILES],
                { cwd: rootDir, encoding: 'utf8' },
            ).trim();
            if (changed) {
                for (const file of changed.split(/\r?\n/).filter(Boolean)) {
                    errors.push(`[readonly-modified] ${file} differs from ${baseRef}`);
                }
            }
        } catch {
            // Non-git environment or baseRef absent: skip git diff check gracefully.
        }
    }
    checks.push('readonly-files-untouched');

    return { ok: errors.length === 0, checks, errors, nonProtectedImportantCount };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
    const result = auditWboRedlines({ rootDir: process.cwd(), baseRef: process.env.WBO_REDLINE_BASE || 'dev' });
    if (result.ok) {
        console.log(`[WBO redline audit] PASS (${result.checks.length} checks: ${result.checks.join(', ')}; !important=${result.nonProtectedImportantCount}/${MAX_NON_PROTECTED_IMPORTANT})`);
        process.exit(0);
    } else {
        console.error(`[WBO redline audit] FAIL (${result.errors.length} issue(s)):`);
        for (const err of result.errors) console.error(`  - ${err}`);
        process.exit(1);
    }
}
