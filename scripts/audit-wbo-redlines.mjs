#!/usr/bin/env node
/**
 * Read-only static redline guard for Worldbook Organizer (WBO).
 * Verifies liquid-glass @supports isolation, verified sticky-header opacity,
 * overflow:hidden prohibition on group cards, absence of cold-blue row colors,
 * untouched read-only files against the git base ref (fail-closed), plus ratchet & static guards:
 * - non-protected CSS `!important` count ratchet (<= 5279)
 * - non-protected CSS `:has(` dual-count ratchet (raw <= 31 / stripped <= 29; protected CSS excluded)
 * - no switch outer-glow box-shadow & no deprecated `--weg-liq-*` mirror tokens
 * - light-mode inset pure-white highlight alpha <= 0.55
 * - whole-repo CSS parenthesis balance state-machine guard (comments/strings/url/data URI safe)
 * - production JS 0 `setInterval(` guard (index.js & src/ JS files, comments/strings stripped)
 * - iOS WKWebView `content-visibility: visible` anti-white-screen guardrails
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LIQUID_FILES = [
    'styles/95-ui-liquid.css',
    'styles/96-entry-groups-liquid.css',
];

export const READONLY_FILES = Object.freeze([
    'manifest.json',
    'package.json',
    'AGENTS.md',
    'styles/30-dropdown-select2.css',
    'styles/31-editor-dropdown.css',
    'docs/用户需求-冻结-v1.md',
]);

export const PROTECTED_CSS_FILES = new Set([
    'styles/30-dropdown-select2.css',
    'styles/31-editor-dropdown.css',
]);

// Verified opaque liquid-glass sticky headers (4 verified selectors; do not fabricate unverified entries)
export const VERIFIED_LIQUID_STICKY_HEADERS = Object.freeze([
    Object.freeze({ file: 'styles/95-ui-liquid.css', selector: '.wbo-group-header' }),
    Object.freeze({ file: 'styles/95-ui-liquid.css', selector: '.wbo-stitch-group-head-bar' }),
    Object.freeze({ file: 'styles/95-ui-liquid.css', selector: '.wbo-es-book-head' }),
    Object.freeze({ file: 'styles/96-entry-groups-liquid.css', selector: '.weg-group-header' }),
]);

// R22-15 extended opaque sticky/dirty bars (7 newly hardened surfaces in addition to the 4 above = 11 total)
export const EXTENDED_OPAQUE_STICKY_AND_DIRTY_BARS = Object.freeze([
    Object.freeze({ file: 'styles/95-ui-liquid.css', selector: '.wbo-cov-table-head' }),
    Object.freeze({ file: 'styles/95-ui-liquid.css', selector: '.wbo-preview-group-head' }),
    Object.freeze({ file: 'styles/95-ui-liquid.css', selector: '.wbo-cmb-pick-list .wbo-cmb-sec-toggle' }),
    Object.freeze({ file: 'styles/95-ui-liquid.css', selector: '.wbo-settings-filter-row' }),
    Object.freeze({ file: 'styles/95-ui-liquid.css', selector: '.wbo-acc-editor-footer.is-dirty' }),
    Object.freeze({ file: 'styles/96-entry-groups-liquid.css', selector: '.weg-acc-actions.is-dirty' }),
    Object.freeze({ file: 'styles/81-character-replace.css', selector: '.wbo-replace-compare-tools' }),
]);

// iOS WKWebView content-visibility guardrails
export const IOS_CONTENT_VISIBILITY_VISIBLE_FILES = Object.freeze([
    'styles/10-base-window.css',
    'styles/20-manager-lists.css',
    'src/entry-groups/native-view.css',
]);

export const IOS_NO_CONTENT_VISIBILITY_AUTO_FILES = Object.freeze([
    'styles/90-stitch-dedup.css',
]);

// Ratchet baselines for non-protected CSS (strictly non-increasing)
export const MAX_NON_PROTECTED_IMPORTANT = 5279;
export const MAX_NON_PROTECTED_HAS_RAW = 31;
export const MAX_NON_PROTECTED_HAS_STRIPPED = 29;
export const MAX_LIGHT_INSET_WHITE_ALPHA = 0.55;

const COLD_BLUE_HEX_RE = /#(?:f8f9fc|1a1c24)\b/gi;
const BACKDROP_TOKEN_RE = /backdrop-filter|blur\(/gi;
const DEPRECATED_WEG_LIQ_RE = /--weg-liq-[a-z0-9-]+/gi;
const DEPRECATED_SWITCH_ALIAS_RE = /(?<![a-z0-9-])(?:--wbo-track-on|--wbo-switch-on-bg|--wbo-switch-off-bg|--wbo-liquid-track-on|--wbo-st-switch-on|--weg-track-on|--wbo-switch-thumb)(?![a-z0-9-])/gi;
const INSET_PURE_WHITE_RE = /inset\s+[^;{}]*?rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*(0?\.\d+|1(?:\.0+)?)\s*\)/gi;

function walkFilesByExt(rootDir, subdirs, ext) {
    const out = [];
    const visit = (dir) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === 'node_modules' || entry.name === '.git') continue;
                visit(full);
            } else if (entry.isFile() && entry.name.endsWith(ext)) {
                out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
            }
        }
    };
    for (const rel of subdirs) {
        visit(path.join(rootDir, rel));
    }
    return out;
}

export function walkCssFiles(rootDir) {
    const out = walkFilesByExt(rootDir, ['styles', 'src'], '.css');
    const rootCss = path.join(rootDir, 'style.css');
    if (fs.existsSync(rootCss)) out.push('style.css');
    return out.sort();
}

export function walkProdJsFiles(rootDir) {
    const out = walkFilesByExt(rootDir, ['src'], '.js');
    const rootIndex = path.join(rootDir, 'index.js');
    if (fs.existsSync(rootIndex)) out.push('index.js');
    return out.sort();
}

/**
 * State-machine CSS parenthesis balance checker.
 * Properly handles:
 * - block comments
 * - single/double-quoted strings with backslash escapes
 * - multi-line selectors (e.g. :is(...)) and nested functions (var/calc/min/max/color-mix)
 * - quoted and unquoted url(...) / data: URIs containing semicolons (e.g. url(data:image/svg+xml;charset=utf-8,...))
 * - enforces depth === 0 at `{`, `}`, top-level `;`, and EOF to prevent cross-rule/cross-declaration cancellation.
 */
export function findCssParenViolations(cssText) {
    const len = cssText.length;
    const violations = [];
    const parenStack = [];
    let line = 1;
    let inComment = false;
    let quote = '';
    let pendingUrlArg = false;
    let inUnquotedUrl = false;

    const isIdentChar = (c) => /[A-Za-z0-9_-]/.test(c);
    const isWhitespace = (c) => c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f';

    for (let i = 0; i < len; i += 1) {
        const ch = cssText[i];
        const next = cssText[i + 1] || '';

        if (inComment) {
            if (ch === '\n') line += 1;
            if (ch === '*' && next === '/') {
                inComment = false;
                i += 1;
            }
            continue;
        }

        if (quote) {
            if (ch === '\\' && i + 1 < len) {
                if (next === '\n') line += 1;
                i += 1;
            } else if (ch === quote) {
                quote = '';
            } else if (ch === '\n') {
                line += 1;
            }
            continue;
        }

        if (pendingUrlArg) {
            if (isWhitespace(ch)) {
                if (ch === '\n') line += 1;
                continue;
            }
            pendingUrlArg = false;
            if (ch === '"' || ch === "'") {
                quote = ch;
                continue;
            }
            if (ch === ')') {
                parenStack.pop();
                continue;
            }
            if (ch === '/' && next === '*') {
                inComment = true;
                pendingUrlArg = true;
                i += 1;
                continue;
            }
            inUnquotedUrl = true;
            // fall through to process `ch` in unquoted url state
        }

        if (inUnquotedUrl) {
            if (ch === '\\' && i + 1 < len) {
                if (next === '\n') line += 1;
                i += 1;
                continue;
            }
            if (ch === '\n') {
                line += 1;
                continue;
            }
            if (ch === ')') {
                inUnquotedUrl = false;
                if (parenStack.length > 0) {
                    parenStack.pop();
                } else {
                    violations.push({
                        line,
                        kind: 'unmatched-close',
                        message: 'unmatched closing parenthesis ")"',
                    });
                }
            }
            continue;
        }

        if (ch === '\n') {
            line += 1;
            continue;
        }

        if (ch === '/' && next === '*') {
            inComment = true;
            i += 1;
            continue;
        }

        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }

        if (ch === '(') {
            parenStack.push({ line });
            // Check whether this `(` immediately follows a standalone `url` function name
            if (i >= 3) {
                const prev3 = cssText.slice(i - 3, i).toLowerCase();
                const beforePrev3 = i >= 4 ? cssText[i - 4] : '';
                if (prev3 === 'url' && !isIdentChar(beforePrev3)) {
                    pendingUrlArg = true;
                }
            }
            continue;
        }

        if (ch === ')') {
            if (parenStack.length === 0) {
                violations.push({
                    line,
                    kind: 'unmatched-close',
                    message: 'unmatched closing parenthesis ")"',
                });
            } else {
                parenStack.pop();
            }
            continue;
        }

        if (ch === '{' || ch === '}' || ch === ';') {
            if (parenStack.length > 0) {
                for (const open of parenStack) {
                    violations.push({
                        line: open.line,
                        kind: 'unclosed-open',
                        message: `unclosed opening parenthesis "(" before "${ch}"`,
                    });
                }
                parenStack.length = 0;
            }
        }
    }

    if (parenStack.length > 0) {
        for (const open of parenStack) {
            violations.push({
                line: open.line,
                kind: 'unclosed-open',
                message: 'unclosed opening parenthesis "(" at end of file',
            });
        }
    }

    return violations;
}

/**
 * Strip JS comments and string/template literal text while preserving newlines
 * and keeping `${...}` expressions inside template literals intact.
 */
export function stripJsCommentsAndStrings(jsText) {
    const len = jsText.length;
    const out = [];
    let state = 'code'; // 'code' | 'line-comment' | 'block-comment' | 'single' | 'double' | 'template'
    const templateBraceStack = [];

    for (let i = 0; i < len; i += 1) {
        const ch = jsText[i];
        const next = jsText[i + 1] || '';

        if (state === 'line-comment') {
            if (ch === '\n') {
                out.push('\n');
                state = 'code';
            }
            continue;
        }

        if (state === 'block-comment') {
            if (ch === '\n') {
                out.push('\n');
            } else if (ch === '*' && next === '/') {
                state = 'code';
                i += 1;
            }
            continue;
        }

        if (state === 'single' || state === 'double') {
            const q = state === 'single' ? "'" : '"';
            if (ch === '\\' && i + 1 < len) {
                if (next === '\n') out.push('\n');
                i += 1;
            } else if (ch === q) {
                out.push(' ');
                state = 'code';
            } else if (ch === '\n') {
                out.push('\n');
            }
            continue;
        }

        if (state === 'template') {
            if (ch === '\\' && i + 1 < len) {
                if (next === '\n') out.push('\n');
                i += 1;
            } else if (ch === '`') {
                out.push(' ');
                state = 'code';
            } else if (ch === '$' && next === '{') {
                templateBraceStack.push(0);
                out.push(' ');
                state = 'code';
                i += 1;
            } else if (ch === '\n') {
                out.push('\n');
            }
            continue;
        }

        // state === 'code'
        if (ch === '/' && next === '/') {
            state = 'line-comment';
            i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            state = 'block-comment';
            i += 1;
            continue;
        }
        if (ch === "'") {
            state = 'single';
            out.push(' ');
            continue;
        }
        if (ch === '"') {
            state = 'double';
            out.push(' ');
            continue;
        }
        if (ch === '`') {
            state = 'template';
            out.push(' ');
            continue;
        }
        if (templateBraceStack.length > 0) {
            if (ch === '{') {
                templateBraceStack[templateBraceStack.length - 1] += 1;
            } else if (ch === '}') {
                if (templateBraceStack[templateBraceStack.length - 1] === 0) {
                    templateBraceStack.pop();
                    state = 'template';
                    out.push(' ');
                    continue;
                }
                templateBraceStack[templateBraceStack.length - 1] -= 1;
            }
        }
        out.push(ch);
    }

    return out.join('');
}

/**
 * Detect production `setInterval(` calls after stripping comments and string literals.
 */
export function findProdSetIntervalViolations(jsText) {
    const stripped = stripJsCommentsAndStrings(jsText);
    const re = /(?<![A-Za-z0-9_$])setInterval\s*\(/g;
    const violations = [];
    let m;
    while ((m = re.exec(stripped)) !== null) {
        const line = stripped.slice(0, m.index).split('\n').length;
        violations.push({ line, match: m[0] });
    }
    return violations;
}

/**
 * Verify iOS WKWebView `content-visibility: visible` guardrails exist and are intact.
 */
export function verifyIosContentVisibilityGuards(rootDir, allCssFiles = walkCssFiles(rootDir)) {
    const errors = [];
    const hasRealRepo = fs.existsSync(path.join(rootDir, 'style.css'));

    const hasIosVisibleGuard = (cssText) => {
        const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
        const iosBlockRe = /@supports\s*\(\s*-webkit-touch-callout\s*:\s*none\s*\)\s*\{([\s\S]*?)\n\}/gi;
        let m;
        while ((m = iosBlockRe.exec(stripped)) !== null) {
            if (/content-visibility\s*:\s*visible\b/i.test(m[1])) {
                return true;
            }
        }
        return false;
    };

    for (const rel of IOS_CONTENT_VISIBILITY_VISIBLE_FILES) {
        const full = path.join(rootDir, rel);
        if (!fs.existsSync(full)) {
            if (hasRealRepo) {
                errors.push(`[ios-content-visibility-guard] ${rel} not found`);
            }
            continue;
        }
        const css = fs.readFileSync(full, 'utf8');
        if (!hasIosVisibleGuard(css)) {
            errors.push(`[ios-content-visibility-guard] ${rel} missing @supports (-webkit-touch-callout: none) content-visibility: visible guardrail`);
        }
    }

    for (const rel of IOS_NO_CONTENT_VISIBILITY_AUTO_FILES) {
        const full = path.join(rootDir, rel);
        if (!fs.existsSync(full)) {
            if (hasRealRepo) {
                errors.push(`[ios-content-visibility-guard] ${rel} not found`);
            }
            continue;
        }
        const stripped = fs.readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        if (/content-visibility\s*:\s*auto\b/i.test(stripped)) {
            errors.push(`[ios-content-visibility-guard] ${rel} must not introduce content-visibility: auto`);
        }
    }

    // Any non-protected CSS file that uses content-visibility: auto must also carry an iOS visible override
    for (const rel of allCssFiles) {
        if (PROTECTED_CSS_FILES.has(rel) || IOS_CONTENT_VISIBILITY_VISIBLE_FILES.includes(rel) || IOS_NO_CONTENT_VISIBILITY_AUTO_FILES.includes(rel)) {
            continue;
        }
        const full = path.join(rootDir, rel);
        if (!fs.existsSync(full)) continue;
        const css = fs.readFileSync(full, 'utf8');
        const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
        if (/content-visibility\s*:\s*auto\b/i.test(stripped) && !hasIosVisibleGuard(css)) {
            errors.push(`[ios-content-visibility-guard] ${rel} uses content-visibility: auto without @supports (-webkit-touch-callout: none) content-visibility: visible override`);
        }
    }

    return errors;
}

/**
 * Count `:has(` occurrences in both raw CSS text and comment-stripped CSS text.
 */
export function countCssHasOccurrences(cssText) {
    const rawMatches = cssText.match(/:has\(/g);
    const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
    const strippedMatches = stripped.match(/:has\(/g);
    return {
        raw: rawMatches ? rawMatches.length : 0,
        stripped: strippedMatches ? strippedMatches.length : 0,
    };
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

/**
 * Verify that all 4 verified liquid-glass sticky headers have 100% opaque
 * solid backing rules (wash + opaque neutral base, never transparent).
 */
export function verifyLiquidStickyHeaderOpacity({ uiLiquidCss = '', egLiquidCss = '' } = {}) {
    const errors = [];
    const uiStripped = uiLiquidCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const egStripped = egLiquidCss.replace(/\/\*[\s\S]*?\*\//g, '');

    const uiStickySelectors = VERIFIED_LIQUID_STICKY_HEADERS
        .filter((h) => h.file === 'styles/95-ui-liquid.css')
        .map((h) => h.selector);
    const egStickySelectors = VERIFIED_LIQUID_STICKY_HEADERS
        .filter((h) => h.file === 'styles/96-entry-groups-liquid.css')
        .map((h) => h.selector);

    const isOpaqueStickyBody = (body) => (
        /var\(--wbo-liquid-sticky-wash\)/.test(body)
        && /var\(--wbo-liquid-neutral\)/.test(body)
        && !/background(?:-color)?\s*:\s*transparent/i.test(body)
    );

    if (!/--wbo-liquid-sticky-base\s*:/.test(uiStripped)) {
        errors.push('[sticky-header-opaque] styles/95-ui-liquid.css missing --wbo-liquid-sticky-base token');
    }

    const uiIsRules = [];
    const uiIsRuleRe = /\.wbo-modal\.wbo-ui-liquid\s+:is\(\s*([^)]+)\)\s*\{([^}]*)\}/g;
    let m;
    while ((m = uiIsRuleRe.exec(uiStripped)) !== null) {
        const sels = m[1].split(',').map((s) => s.trim()).filter(Boolean);
        uiIsRules.push({ selectors: sels, body: m[2] });
    }

    for (const headerSel of uiStickySelectors) {
        if (!uiStripped.includes(headerSel)) {
            errors.push(`[sticky-header-opaque] styles/95-ui-liquid.css missing sticky header rule for ${headerSel}`);
            continue;
        }
        const escaped = headerSel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const directRe = new RegExp(`\\.wbo-modal\\.wbo-ui-liquid\\s+${escaped}\\s*\\{([^}]*)\\}`, 'g');
        const directBodies = [...uiStripped.matchAll(directRe)].map((hit) => hit[1]);
        const isBodies = uiIsRules
            .filter((r) => r.selectors.includes(headerSel))
            .map((r) => r.body);
        if (![...isBodies, ...directBodies].some(isOpaqueStickyBody)) {
            errors.push(
                `[sticky-header-opaque] styles/95-ui-liquid.css missing 100% opaque sticky header rule for ${headerSel}`,
            );
        }
    }

    for (const headerSel of egStickySelectors) {
        const escaped = headerSel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const egRuleRe = new RegExp(`\\.weg-modal\\.weg-ui-liquid\\s+${escaped}\\s*\\{([^}]*)\\}`, 'g');
        const bodies = [...egStripped.matchAll(egRuleRe)].map((hit) => hit[1]);
        if (!bodies.some(isOpaqueStickyBody)) {
            errors.push(
                `[sticky-header-opaque] styles/96-entry-groups-liquid.css missing 100% opaque ${headerSel} sticky rule`,
            );
        }
    }

    return errors;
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

    // 2. .wbo-group / .weg-group-card no overflow: hidden + CSS ratchets + CSS paren balance
    const allCssFiles = walkCssFiles(rootDir);
    let nonProtectedImportantCount = 0;
    let nonProtectedHasRawCount = 0;
    let nonProtectedHasStrippedCount = 0;
    let protectedHasRawCount = 0;
    let protectedHasStrippedCount = 0;
    let cssParenViolationCount = 0;

    for (const rel of allCssFiles) {
        const css = fs.readFileSync(path.join(rootDir, rel), 'utf8');
        const parenHits = findCssParenViolations(css);
        for (const p of parenHits) {
            cssParenViolationCount += 1;
            errors.push(`[css-paren-balance] ${rel}:${p.line} ${p.message}`);
        }
        const hits = findForbiddenGroupCardOverflow(css);
        for (const h of hits) {
            errors.push(`[group-card-overflow] ${rel} sets overflow: hidden on "${h.selector}"`);
        }
        const hasCounts = countCssHasOccurrences(css);
        if (PROTECTED_CSS_FILES.has(rel)) {
            protectedHasRawCount += hasCounts.raw;
            protectedHasStrippedCount += hasCounts.stripped;
        } else if (rel !== 'style.css') {
            const impMatches = css.match(/!important/g);
            nonProtectedImportantCount += impMatches ? impMatches.length : 0;
            nonProtectedHasRawCount += hasCounts.raw;
            nonProtectedHasStrippedCount += hasCounts.stripped;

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
    checks.push('group-card-no-overflow-hidden', 'css-paren-balance');

    if (nonProtectedImportantCount > MAX_NON_PROTECTED_IMPORTANT) {
        errors.push(`[important-ratchet] non-protected CSS !important count is ${nonProtectedImportantCount}, exceeding ratchet ceiling ${MAX_NON_PROTECTED_IMPORTANT}`);
    }
    if (nonProtectedHasRawCount > MAX_NON_PROTECTED_HAS_RAW) {
        errors.push(`[has-ratchet-raw] non-protected CSS :has( raw count is ${nonProtectedHasRawCount}, exceeding ratchet ceiling ${MAX_NON_PROTECTED_HAS_RAW}`);
    }
    if (nonProtectedHasStrippedCount > MAX_NON_PROTECTED_HAS_STRIPPED) {
        errors.push(`[has-ratchet-stripped] non-protected CSS :has( stripped count is ${nonProtectedHasStrippedCount}, exceeding ratchet ceiling ${MAX_NON_PROTECTED_HAS_STRIPPED}`);
    }
    checks.push(
        'important-ratchet',
        'has-dual-count-ratchet',
        'no-switch-glow-and-deprecated-weg-liq',
        'light-inset-highlight-cap',
    );

    // 3. Verified sticky headers opaque solid background
    const uiLiquid = fs.existsSync(path.join(rootDir, 'styles/95-ui-liquid.css'))
        ? fs.readFileSync(path.join(rootDir, 'styles/95-ui-liquid.css'), 'utf8')
        : '';
    const egLiquid = fs.existsSync(path.join(rootDir, 'styles/96-entry-groups-liquid.css'))
        ? fs.readFileSync(path.join(rootDir, 'styles/96-entry-groups-liquid.css'), 'utf8')
        : '';

    errors.push(...verifyLiquidStickyHeaderOpacity({ uiLiquidCss: uiLiquid, egLiquidCss: egLiquid }));
    checks.push('sticky-headers-opaque');

    // 6. Production JS 0 setInterval( guard (index.js & src/ JS files)
    const prodJsFiles = walkProdJsFiles(rootDir);
    let prodSetIntervalCount = 0;
    for (const rel of prodJsFiles) {
        const jsText = fs.readFileSync(path.join(rootDir, rel), 'utf8');
        for (const v of findProdSetIntervalViolations(jsText)) {
            prodSetIntervalCount += 1;
            errors.push(`[prod-no-setinterval] ${rel}:${v.line} forbidden production setInterval( call`);
        }
    }
    checks.push('prod-no-setinterval');

    // 7. iOS WKWebView content-visibility: visible guardrails
    errors.push(...verifyIosContentVisibilityGuards(rootDir, allCssFiles));
    checks.push('ios-content-visibility-guard');

    // 8. R22-25 main modal glass blur(18px) iOS dual-property guard in styles/10-base-window.css
    const baseWinPath = path.join(rootDir, 'styles/10-base-window.css');
    if (fs.existsSync(baseWinPath)) {
        const baseCss = fs.readFileSync(baseWinPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        if (/\.wbo-manager-modal\[data-wbo-manager-glass\][^{]*::before[\s\S]*?blur\(18px\)/.test(baseCss)) {
            const hasIosBlurGuard = /@supports\s*\(\s*-webkit-touch-callout\s*:\s*none\s*\)[\s\S]*?\.wbo-manager-modal\[data-wbo-manager-glass\][^{]*::before\s*\{[^}]*-webkit-backdrop-filter\s*:\s*none\s*!important[^}]*backdrop-filter\s*:\s*none\s*!important/i.test(baseCss);
            if (!hasIosBlurGuard) {
                errors.push('[base-window-ios-blur-guard] styles/10-base-window.css main modal blur(18px) missing @supports (-webkit-touch-callout: none) dual-property backdrop-filter: none !important guard');
            }
        }
    }
    checks.push('base-window-ios-blur-guard');

    // 9. R22-15 extended sticky/dirty bars must remain 100% opaque
    const css95Path = path.join(rootDir, 'styles/95-ui-liquid.css');
    const css96Path = path.join(rootDir, 'styles/96-entry-groups-liquid.css');
    const css81Path = path.join(rootDir, 'styles/81-character-replace.css');
    if (fs.existsSync(css95Path)) {
        const css95 = fs.readFileSync(css95Path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        if (/\.wbo-acc-editor-footer\.is-dirty\s*\{[^}]*color-mix\([^}]*transparent/i.test(css95)) {
            errors.push('[extended-sticky-opaque] styles/95-ui-liquid.css .wbo-acc-editor-footer.is-dirty must be 100% opaque');
        }
    }
    if (fs.existsSync(css96Path)) {
        const css96 = fs.readFileSync(css96Path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        if (/\.weg-acc-actions\.is-dirty\s*\{[^}]*color-mix\([^}]*transparent/i.test(css96)) {
            errors.push('[extended-sticky-opaque] styles/96-entry-groups-liquid.css .weg-acc-actions.is-dirty must be 100% opaque');
        }
    }
    if (fs.existsSync(css81Path)) {
        const css81 = fs.readFileSync(css81Path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        if (/\.wbo-replace-compare-tools\s*\{[^}]*--wbo-st-card-on/i.test(css81)) {
            errors.push('[extended-sticky-opaque] styles/81-character-replace.css .wbo-replace-compare-tools must not use translucent --wbo-st-card-on');
        }
    }
    checks.push('extended-sticky-opaque');

    // 5. Read-only files exist & untouched vs baseRef (fail-closed)
    for (const rel of READONLY_FILES) {
        if (!fs.existsSync(path.join(rootDir, rel))) {
            errors.push(`[readonly-missing] ${rel} does not exist`);
        }
    }
    const trimmedBaseRef = typeof baseRef === 'string' ? baseRef.trim() : '';
    if (!trimmedBaseRef) {
        errors.push('[readonly-base-missing] baseRef is required for readonly-files check (fail-closed); pass a valid git ref or set WBO_REDLINE_BASE');
    } else {
        let revParseOk = false;
        try {
            execFileSync('git', ['rev-parse', '--verify', trimmedBaseRef], { cwd: rootDir, stdio: 'pipe' });
            revParseOk = true;
        } catch (err) {
            const detail = err?.stderr ? String(err.stderr).trim() : (err?.message || 'unknown git error');
            errors.push(`[readonly-base-unresolvable] git rev-parse --verify "${trimmedBaseRef}" failed (fail-closed): ${detail}`);
        }
        if (revParseOk) {
            try {
                const changed = execFileSync(
                    'git',
                    ['-c', 'core.quotepath=false', 'diff', '--name-only', trimmedBaseRef, '--', ...READONLY_FILES],
                    { cwd: rootDir, encoding: 'utf8' },
                ).trim();
                if (changed) {
                    for (const file of changed.split(/\r?\n/).filter(Boolean)) {
                        errors.push(`[readonly-modified] ${file} differs from ${trimmedBaseRef}`);
                    }
                }
            } catch (err) {
                const detail = err?.stderr ? String(err.stderr).trim() : (err?.message || 'unknown git diff error');
                errors.push(`[readonly-diff-failed] git diff against "${trimmedBaseRef}" failed (fail-closed): ${detail}`);
            }
        }
    }
    checks.push('readonly-files-untouched');

    return {
        ok: errors.length === 0,
        checks,
        errors,
        nonProtectedImportantCount,
        nonProtectedHasRawCount,
        nonProtectedHasStrippedCount,
        protectedHasRawCount,
        protectedHasStrippedCount,
        cssParenViolationCount,
        prodSetIntervalCount,
        verifiedStickyHeaders: VERIFIED_LIQUID_STICKY_HEADERS,
    };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
    const baseRef = process.env.WBO_REDLINE_BASE !== undefined ? process.env.WBO_REDLINE_BASE : 'dev';
    const result = auditWboRedlines({ rootDir: process.cwd(), baseRef });
    if (result.ok) {
        console.log(
            `[WBO redline audit] PASS (${result.checks.length} checks: ${result.checks.join(', ')}; `
            + `!important=${result.nonProtectedImportantCount}/${MAX_NON_PROTECTED_IMPORTANT}; `
            + `:has( raw=${result.nonProtectedHasRawCount}/${MAX_NON_PROTECTED_HAS_RAW}, `
            + `stripped=${result.nonProtectedHasStrippedCount}/${MAX_NON_PROTECTED_HAS_STRIPPED}, `
            + `protected_excl=${result.protectedHasRawCount}/${result.protectedHasStrippedCount}; `
            + `css_paren_errors=${result.cssParenViolationCount}; `
            + `prod_setInterval=${result.prodSetIntervalCount}; `
            + `sticky=${result.verifiedStickyHeaders.map((h) => h.selector).join(',')})`,
        );
        process.exit(0);
    } else {
        console.error(`[WBO redline audit] FAIL (${result.errors.length} issue(s)):`);
        for (const err of result.errors) console.error(`  - ${err}`);
        process.exit(1);
    }
}
