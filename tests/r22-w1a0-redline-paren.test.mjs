import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

import {
    findCssParenViolations,
    findProdSetIntervalViolations,
    verifyIosContentVisibilityGuards,
    auditWboRedlines,
} from '../scripts/audit-wbo-redlines.mjs';

const REPO_ROOT = process.cwd();

function makeTempRepo({
    extraCss = {},
    extraJs = {},
    includeStyleCss = false,
} = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbo-r22-w1a0-'));
    fs.mkdirSync(path.join(dir, 'styles'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src/entry-groups'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });

    fs.writeFileSync(path.join(dir, 'manifest.json'), '{"name":"wbo"}\n');
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"wbo"}\n');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# AGENTS\n');
    fs.writeFileSync(path.join(dir, 'docs/用户需求-冻结-v1.md'), '# Frozen\n');
    fs.writeFileSync(path.join(dir, 'styles/30-dropdown-select2.css'), '/* protected */\n');
    fs.writeFileSync(path.join(dir, 'styles/31-editor-dropdown.css'), '/* protected */\n');
    fs.writeFileSync(
        path.join(dir, 'styles/95-ui-liquid.css'),
        `
:root { --wbo-liquid-sticky-base: #262626; }
.wbo-modal.wbo-ui-liquid :is(.wbo-group-header, .wbo-stitch-group-head-bar, .wbo-es-book-head) {
    --wbo-liquid-sticky-wash: color-mix(in srgb, var(--wbo-liquid-accent) 10%, var(--wbo-liquid-sticky-base));
    background: linear-gradient(var(--wbo-liquid-sticky-wash), var(--wbo-liquid-sticky-wash)) var(--wbo-liquid-neutral) !important;
}
@supports (-webkit-touch-callout: none) {
    .wbo-modal.wbo-ui-liquid { backdrop-filter: none !important; }
}
`,
    );
    fs.writeFileSync(
        path.join(dir, 'styles/96-entry-groups-liquid.css'),
        `
.weg-modal.weg-ui-liquid .weg-group-header {
    --wbo-liquid-sticky-wash: color-mix(in srgb, var(--wbo-liquid-accent) 10%, var(--wbo-liquid-sticky-base));
    background: linear-gradient(var(--wbo-liquid-sticky-wash), var(--wbo-liquid-sticky-wash)) var(--wbo-liquid-neutral) !important;
}
@supports (-webkit-touch-callout: none) {
    .weg-modal.weg-ui-liquid { backdrop-filter: none !important; }
}
`,
    );

    if (includeStyleCss) {
        fs.writeFileSync(path.join(dir, 'style.css'), '/* root */\n');
    }

    for (const [rel, content] of Object.entries(extraCss)) {
        const full = path.join(dir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    }
    for (const [rel, content] of Object.entries(extraJs)) {
        const full = path.join(dir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    }

    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'WBO Test'], { cwd: dir });
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
    return dir;
}

test('R22-27: CSS paren tokenizer accepts valid multi-line :is(), nested functions, strings/comments, and quoted/unquoted data URI url()', () => {
    const validCss = `
/* Comment with stray ) and ( and ; */
.wbo-replace-host :is(
    .wbo-btn-primary,
    .wbo-btn-secondary:not(.is-disabled)
) {
    background: color-mix(in srgb, var(--wbo-accent, var(--SmartThemeQuoteColor, #4a5568)) 62%, transparent);
    width: calc(min(100%, max(240px, var(--wbo-w, 320px))) - 12px);
    content: ") ; \\") \\'; (";
    --single-quote: ') ; \\') (';
    background-image: url("data:image/svg+xml;charset=utf-8,<svg xmlns='http://www.w3.org/2000/svg'><path d='M0 0'/></svg>");
    mask-image: url(data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%3E%3C%2Fsvg%3E);
    list-style-image: url(  data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'></svg>  );
}
`;
    assert.deepEqual(findCssParenViolations(validCss), []);
});

test('R22-27: CSS paren tokenizer catches stray ), missing ), and prevents cross-declaration / cross-block cancellation with exact line numbers', () => {
    const badCss = [
        '.a {',                                                                  // line 1
        '    background: var(--wbo-surface-hover)) !important;',                 // line 2: stray )
        '    width: calc(100% - 10px;',                                          // line 3: missing ) before ;
        '    height: var(--h));',                                                // line 4: stray ) (must NOT cancel line 3)
        '    background-image: url(data:image/svg+xml;charset=utf-8,abc));',     // line 5: stray ) after unquoted url()
        '}',                                                                     // line 6
        '.b { width: calc(10px }',                                               // line 7: missing ) before }
        '.c { height: 20px); }',                                                 // line 8: stray ) (must NOT cancel line 7)
    ].join('\n');

    const violations = findCssParenViolations(badCss);
    assert.deepEqual(
        violations.map((v) => ({ line: v.line, kind: v.kind })),
        [
            { line: 2, kind: 'unmatched-close' },
            { line: 3, kind: 'unclosed-open' },
            { line: 4, kind: 'unmatched-close' },
            { line: 5, kind: 'unmatched-close' },
            { line: 7, kind: 'unclosed-open' },
            { line: 8, kind: 'unmatched-close' },
        ],
    );
});

test('R22-27: prod JS setInterval( guard ignores comments/strings and blocks active calls with exact line numbers', () => {
    const cleanJs = [
        '// never use setInterval( in production',
        '/* block comment setInterval(fn, 100) */',
        'const a = "setInterval(fn, 100)";',
        "const b = 'window.setInterval(fn, 100)';",
        'const c = `template setInterval(fn, 100)`;',
        'export function ok() { return setTimeout(() => {}, 10); }',
    ].join('\n');
    assert.deepEqual(findProdSetIntervalViolations(cleanJs), []);

    const badJs = [
        'const x = 1;',
        'const t1 = setInterval(() => {}, 100);',
        'const t2 = window.setInterval(() => {}, 200);',
        'const s = `val=${globalThis.setInterval(() => {}, 300)}`;',
    ].join('\n');
    const hits = findProdSetIntervalViolations(badJs);
    assert.deepEqual(hits.map((h) => h.line), [2, 3, 4]);
});

test('R22-27 + B11: auditWboRedlines blocks CSS paren errors, prod setInterval(, and broken iOS content-visibility guardrails', (t) => {
    const dir = makeTempRepo({
        includeStyleCss: true,
        extraCss: {
            'styles/10-base-window.css': '.x { color: red; }\n',
            'styles/20-manager-lists.css': '.wbo-book-row { content-visibility: auto; }\n',
            'styles/90-stitch-dedup.css': '.row { content-visibility: auto; background: var(--wbo-surface-hover)); }\n',
            'src/entry-groups/native-view.css': '.weg-entry-row { content-visibility: auto; }\n',
        },
        extraJs: {
            'src/bad-timer.js': 'export function start() { return setInterval(() => {}, 500); }\n',
        },
    });
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const res = auditWboRedlines({ rootDir: dir, baseRef: 'HEAD' });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('[css-paren-balance]') && e.includes('styles/90-stitch-dedup.css:1')));
    assert.ok(res.errors.some((e) => e.includes('[prod-no-setinterval]') && e.includes('src/bad-timer.js:1')));
    assert.ok(res.errors.some((e) => e.includes('[ios-content-visibility-guard]') && e.includes('styles/10-base-window.css')));
    assert.ok(res.errors.some((e) => e.includes('[ios-content-visibility-guard]') && e.includes('styles/20-manager-lists.css')));
    assert.ok(res.errors.some((e) => e.includes('[ios-content-visibility-guard]') && e.includes('styles/90-stitch-dedup.css')));
    assert.ok(res.errors.some((e) => e.includes('[ios-content-visibility-guard]') && e.includes('src/entry-groups/native-view.css')));
});

test('R22-17 + R22-27: live repository passes all redline guards including 0 CSS paren errors, 0 prod setInterval(, and iOS content-visibility guards', () => {
    const res = auditWboRedlines({ rootDir: REPO_ROOT, baseRef: 'HEAD' });
    assert.equal(res.ok, true, `Expected PASS, got:\n${res.errors.join('\n')}`);
    assert.equal(res.cssParenViolationCount, 0);
    assert.equal(res.prodSetIntervalCount, 0);
    assert.deepEqual(verifyIosContentVisibilityGuards(REPO_ROOT), []);
    assert.ok(res.checks.includes('css-paren-balance'));
    assert.ok(res.checks.includes('prod-no-setinterval'));
    assert.ok(res.checks.includes('ios-content-visibility-guard'));

    const nativeCss = fs.readFileSync(path.join(REPO_ROOT, 'src/entry-groups/native-view.css'), 'utf8');
    assert.doesNotMatch(nativeCss, /#5c626c|#1c1e22/i, 'must remove hardcoded cold-gray #5c626c and near-black #1c1e22');
    assert.match(nativeCss, /--weg-native-sw-off:\s*color-mix\(in srgb, currentColor 14%, transparent\);/);
    assert.match(nativeCss, /--weg-native-sw-off-border:\s*color-mix\(in srgb, currentColor 30%, transparent\);/);
    assert.match(nativeCss, /--weg-native-sw-on:\s*var\(--wbo-sw-track-on,\s*var\(--SmartThemeQuoteColor,\s*currentColor\)\);/);
});

async function launchChromiumCdp(bin) {
    const proc = spawn(bin, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--remote-debugging-port=0',
        '--window-size=1024,768',
        'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const wsUrl = await new Promise((res, rej) => {
        let stderr = '';
        const timer = setTimeout(() => rej(new Error(`Chromium CDP timeout: ${stderr}`)), 15000);
        proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
            const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (m) {
                clearTimeout(timer);
                res(m[1]);
            }
        });
        proc.on('exit', (code) => {
            clearTimeout(timer);
            rej(new Error(`Chromium exited early (${code}): ${stderr}`));
        });
    });

    const port = new URL(wsUrl).port;
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', rej, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
            const { resolve: r, reject: j } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) j(new Error(msg.error.message || JSON.stringify(msg.error)));
            else r(msg.result);
        }
    });

    const send = (method, params = {}) => new Promise((r, j) => {
        const id = ++seq;
        pending.set(id, { resolve: r, reject: j });
        ws.send(JSON.stringify({ id, method, params }));
    });

    const evalJs = async (expression) => {
        const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (out.exceptionDetails) {
            throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
        }
        return out.result?.value;
    };

    return {
        send,
        evalJs,
        async close() {
            try { ws.close(); } catch {}
            try { proc.kill('SIGKILL'); } catch {}
        },
    };
}

test('R22-17: native grouping switch achieves >= 3:1 WCAG non-text contrast without IACVT across light-pink (Xiaofulei), light, and dark themes in real Chromium', async (t) => {
    const bin = process.env.WBO_CHROMIUM || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : '');
    if (!bin || !fs.existsSync(bin)) {
        t.skip('Chromium binary not available in this environment');
        return;
    }

    const nativeCss = fs.readFileSync(path.join(REPO_ROOT, 'src/entry-groups/native-view.css'), 'utf8');
    const cdp = await launchChromiumCdp(bin);
    try {
        await cdp.send('Page.enable');
        const { frameTree } = await cdp.send('Page.getFrameTree');
        const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>${nativeCss}</style></head>
<body style="margin:0;padding:12px;"><div id="stage"></div></body>
</html>`;
        await cdp.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });
        await new Promise((r) => setTimeout(r, 80));

        const report = await cdp.evalJs(`(() => {
            const canvas = document.createElement('canvas');
            canvas.width = 1;
            canvas.height = 1;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            function parseColor(str) {
                if (!str || str === 'transparent') return [0, 0, 0, 0];
                ctx.clearRect(0, 0, 1, 1);
                ctx.fillStyle = 'rgba(0,0,0,0)';
                ctx.fillStyle = str;
                ctx.fillRect(0, 0, 1, 1);
                const d = ctx.getImageData(0, 0, 1, 1).data;
                return [d[0], d[1], d[2], d[3] / 255];
            }
            function composite(fg, bg) {
                const a = fg[3];
                return [
                    fg[0] * a + bg[0] * (1 - a),
                    fg[1] * a + bg[1] * (1 - a),
                    fg[2] * a + bg[2] * (1 - a),
                    1,
                ];
            }
            function relLum([r, g, b]) {
                const f = (c) => {
                    const s = c / 255;
                    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                };
                return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
            }
            function contrast(c1, c2) {
                const l1 = relLum(c1), l2 = relLum(c2);
                return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            }

            const themes = [
                { name: 'light-pink-xiaofulei', bg: '#fdf2f6', fg: '#3a222b', quote: '#f4a6c1' },
                { name: 'medium-pink', bg: '#fdf2f6', fg: '#3a222b', quote: '#d66c96' },
                { name: 'light-default', bg: '#ffffff', fg: '#1f2329', quote: '#4a5568' },
                { name: 'light-blue-accent', bg: '#ffffff', fg: '#1f2329', quote: '#2563eb' },
                { name: 'dark-sky-accent', bg: '#1a1c22', fg: '#e2e8f0', quote: '#8ab4f8' },
                { name: 'dark-cobalt-accent', bg: '#1a1c22', fg: '#e2e8f0', quote: '#3b82f6' },
                { name: 'bare-no-quote-light', bg: '#ffffff', fg: '#1f2329', quote: '' },
                { name: 'bare-no-quote-dark', bg: '#1a1c22', fg: '#e2e8f0', quote: '' },
            ];

            const stage = document.getElementById('stage');
            const rows = [];
            for (const th of themes) {
                const wrap = document.createElement('div');
                wrap.setAttribute('style', 'background:' + th.bg + ';color:' + th.fg + ';' + (th.quote ? '--SmartThemeQuoteColor:' + th.quote + ';' : ''));
                wrap.innerHTML = \`
                    <div id="weg-native-entry-controls">
                        <button id="weg-native-group-enabled" aria-checked="false" class="sw-off"><span class="weg-native-entry-track"><span></span></span></button>
                        <button id="weg-native-group-enabled" aria-checked="true" class="sw-on"><span class="weg-native-entry-track"><span></span></span></button>
                    </div>
                \`;
                stage.appendChild(wrap);
                const hostBg = parseColor(getComputedStyle(wrap).backgroundColor);
                for (const st of ['off', 'on']) {
                    const track = wrap.querySelector('.sw-' + st + ' .weg-native-entry-track');
                    const knob = track.querySelector('span');
                    const trackRaw = parseColor(getComputedStyle(track).backgroundColor);
                    const knobRaw = parseColor(getComputedStyle(knob).backgroundColor);
                    const compTrack = composite(trackRaw, hostBg);
                    const compKnob = composite(knobRaw, compTrack);
                    const cr = contrast(compKnob, compTrack);
                    rows.push({
                        theme: th.name,
                        state: st,
                        trackBg: getComputedStyle(track).backgroundColor,
                        knobBg: getComputedStyle(knob).backgroundColor,
                        trackAlpha: trackRaw ? trackRaw[3] : 0,
                        contrast: Number(cr.toFixed(2)),
                    });
                }
            }
            return rows;
        })()`);

        for (const row of report) {
            assert.ok(row.trackAlpha > 0, `${row.theme}:${row.state} track background must not be transparent (IACVT): ${JSON.stringify(row)}`);
            assert.ok(
                row.contrast >= 3.0,
                `${row.theme}:${row.state} knob/track contrast ${row.contrast} < 3.0 (${JSON.stringify(row)})`,
            );
        }
    } finally {
        await cdp.close();
    }
});
