import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';

test('82-entry-search-modal CSS keeps × close pinned right and single-row mobile book/entry headers', () => {
    const css = readFileSync(new URL('../styles/82-entry-search-modal.css', import.meta.url), 'utf8');
    // Header flex order: title (0) -> summary (1) -> actions (2) so × never slides before #wbo-es-summary
    assert.match(css, /\.wbo-es-overlay \.wbo-modal-title\s*\{[^}]*order:\s*0;/);
    assert.match(css, /\.wbo-es-overlay #wbo-es-summary\s*\{[^}]*order:\s*1;/);
    assert.match(css, /\.wbo-es-overlay \.wbo-modal-header-actions\s*\{[^}]*order:\s*2;/);

    // Mobile breakpoint keeps book header & entry header single-row without wrapping actions to a second line
    const mobileIdx = css.indexOf('@media (max-width: 600px)');
    assert.ok(mobileIdx > 0);
    const mobileCss = css.slice(mobileIdx);
    assert.match(mobileCss, /\.wbo-es-overlay \.wbo-es-book-head\s*\{[^}]*flex-wrap:\s*nowrap;/);
    assert.match(mobileCss, /\.wbo-es-overlay \.wbo-es-book-actions\s*\{[^}]*flex-wrap:\s*nowrap;/);
    assert.match(mobileCss, /\.wbo-es-overlay \.wbo-es-entry-head\s*\{[^}]*flex-wrap:\s*nowrap;/);
    assert.equal(/flex:\s*1\s+1\s+100%/.test(mobileCss), false, 'book info must not claim 100% row width on mobile');
    assert.equal(/flex-basis:\s*100%/.test(mobileCss), false, 'entry title group must not force actions onto a second line on mobile');
    assert.match(mobileCss, /\.wbo-es-overlay \.wbo-es-filter-toggle\s*\{[^}]*display:\s*inline-flex/);
    assert.match(mobileCss, /\.wbo-es-overlay \.wbo-es-controls\.is-filters-open \.wbo-es-checks\s*\{[^}]*display:\s*flex/);

    // Borderless linear SVG icon buttons (26px book-head, 24px entry-row) + tiered hit capsule + symmetric expanded body padding
    assert.match(css, /\.wbo-es-overlay \.wbo-es-icon-act\s*\{[^}]*width:\s*26px\s*!important;[^}]*height:\s*26px\s*!important;[^}]*border:\s*0\s*!important;[^}]*background:\s*transparent\s*!important;/);
    assert.match(css, /\.wbo-es-overlay \.wbo-es-entry-actions \.wbo-es-icon-act[^}]*\{[^}]*width:\s*24px\s*!important;[^}]*height:\s*24px\s*!important;/);
    assert.match(css, /\.wbo-es-overlay \.wbo-es-book-meta-group\s*\{[^}]*max-width:\s*5\.5em;[^}]*text-overflow:\s*ellipsis;/);
    assert.match(css, /\.wbo-es-overlay \.wbo-es-book-meta-count\s*\{[^}]*flex:\s*0 0 auto;[^}]*white-space:\s*nowrap;/);
    assert.match(css, /\.wbo-es-overlay \.wbo-es-entry-body-wrap\s*\{[^}]*padding:\s*0 14px 12px 14px;/);
    assert.match(mobileCss, /\.wbo-es-overlay \.wbo-es-entry-body-wrap\s*\{[^}]*padding:\s*0 12px 12px 12px;/);
    assert.equal(/padding(?:-left)?:\s*(?:37|33|30)px/.test(css), false, 'asymmetric oversized left body padding removed');
});

test('entry search modal toggles mobile 筛选(N), auto-closes on 角色聊天 jump, and cleans up book browser listeners', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings } = await import('../src/core/settings.js');
    const { classifyWorldbooks } = await import('../src/core.js');
    const { openBookEntryBrowserModal, openEntrySearchModal } = await import('../src/panel-search.js');
    const prevCallbacks = pw._callbacks;
    const prevFetch = globalThis.fetch;
    const prevST = globalThis.SillyTavern;

    const settings = normalizeSettings({ entrySearchScope: '__all__' });
    const classification = classifyWorldbooks({
        worldNames: ['user人设'],
        settings,
        bindingMap: new Map([['user人设', [{ avatar: 'alice.png', charName: 'User 人设', source: 'primary' }]]]),
    });
    const wbPayload = {
        entries: {
            1: { uid: 1, comment: '恋爱相关细化', key: ['恋爱'], content: '关于说“我爱你”的正文设定', disable: false },
        },
    };
    const selectedChars = [];

    pw.bindPanelCallbacks({
        getState: () => ({ settings, classification }),
        onMutation: async () => {},
        onRescan: async () => {},
    });
    globalThis.SillyTavern = {
        getContext: () => ({
            characters: [{ avatar: 'alice.png', name: 'User 人设' }],
            selectCharacterById: async (idx) => { selectedChars.push(idx); },
            getWorldInfoNames: () => ['user人设'],
            extensionSettings: { worldbook_organizer: settings },
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/get')) {
            return { ok: true, json: async () => structuredClone(wbPayload) };
        }
        return { ok: true, json: async () => ({ ok: true }) };
    };

    let MockProto = null;
    const prevProtoMethods = {};
    try {
        openEntrySearchModal('');
        const modal = dom.doc.querySelector('.wbo-es-window');
        assert.ok(modal, 'entry search modal mounts');
        MockProto = Object.getPrototypeOf(modal);
        const installShim = (name, fn) => {
            if (typeof MockProto[name] !== 'function') {
                prevProtoMethods[name] = undefined;
                MockProto[name] = fn;
            }
        };
        installShim('after', function after(...nodes) {
            const p = this.parentNode;
            if (!p) return;
            const list = p.childNodes || [];
            const idx = list.indexOf(this);
            const ref = idx >= 0 && idx + 1 < list.length ? list[idx + 1] : null;
            for (const n of nodes) p.insertBefore(n, ref);
        });
        installShim('replaceChildren', function replaceChildren(...nodes) {
            while (this.firstChild) this.removeChild(this.firstChild);
            for (const n of nodes) if (n) this.appendChild(n);
        });
        installShim('append', function append(...nodes) {
            for (const n of nodes) if (n) this.appendChild(n);
        });

        // 1. Mobile 筛选(N) toggle & live count
        const toggleBtn = modal.querySelector('#wbo-es-filter-toggle');
        const controls = modal.querySelector('#wbo-es-controls');
        assert.equal(toggleBtn?.textContent.trim(), '筛选(3)');
        assert.equal(toggleBtn?.getAttribute('aria-expanded'), 'false');
        toggleBtn.click();
        assert.equal(controls?.classList.contains('is-filters-open'), true);
        assert.equal(toggleBtn?.getAttribute('aria-expanded'), 'true');
        const splitCb = modal.querySelector('#wbo-es-split-spaces');
        splitCb.checked = true;
        splitCb.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        assert.equal(toggleBtn?.textContent.trim(), '筛选(4)');

        // 2. Run search & click 角色聊天 -> jumps to character and closes search modal
        const queryEl = modal.querySelector('#wbo-es-query');
        queryEl.value = '我爱你';
        modal.querySelector('#wbo-es-run-btn').click();
        for (let i = 0; i < 40 && !modal.querySelector('[data-es-char-book="user人设"]'); i++) {
            await new Promise((r) => setTimeout(r, 10));
        }
        const charBtn = modal.querySelector('[data-es-char-book="user人设"]');
        assert.ok(charBtn, 'book head renders 角色聊天 button');
        charBtn.click();
        await new Promise((r) => setTimeout(r, 15));
        assert.deepEqual(selectedChars, [0], 'clicking 角色聊天 selects the bound character');
        assert.equal(dom.doc.querySelector('.wbo-es-window'), null, 'search modal closes automatically after jumping to character chat');

        // 3. openBookEntryBrowserModal cleanup registers onCleanup with _modalWindowCleanupMap
        openBookEntryBrowserModal('user人设', { stack: true });
        await new Promise((r) => setTimeout(r, 15));
        const ebOverlay = dom.doc.querySelector('.wbo-submodal-overlay');
        const ebModal = ebOverlay?.querySelector('.wbo-modal');
        assert.ok(ebModal, 'book entry browser opens');
        assert.equal(typeof pw._modalWindowCleanupMap.get(ebModal), 'function', 'onCleanup registers disposer');
        pw.closeSubModal({ overlay: ebOverlay });
        assert.equal(dom.doc.querySelector('.wbo-eb-acc-host'), null, 'book entry browser closes cleanly');

        // 4. R65: borderless SVG icon actions, compact N条 capsule, and single-group deduplication
        const { renderEntrySearchBookCard } = await import('../src/panel-search-results.js');
        const escFn = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const hlFn = (s) => escFn(s);
        const sampleItem = {
            worldName: 'user人设',
            totalMatchesInBook: 3,
            hits: [
                { uid: 1, title: '恋爱相关细化', keys: ['恋爱'], content: '正文', disabled: false },
                { uid: 2, title: '相处日常', keys: [], content: '正文', disabled: false },
                { uid: 3, title: '约定记录', keys: [], content: '正文', disabled: false },
            ],
        };
        const sampleMeta = {
            primaryTitle: 'user人设',
            groupId: 'grp-user',
            groupName: 'User 人设',
            charOwners: [{ avatar: 'alice.png', charName: 'User 人设' }],
        };
        const allScopeCard = renderEntrySearchBookCard({
            document: dom.doc,
            item: sampleItem,
            meta: sampleMeta,
            tokens: ['正文'],
            esc: escFn,
            highlightTokensHtml: hlFn,
            activeScope: '__all__',
        });
        assert.equal(allScopeCard.querySelector('.wbo-es-book-meta-group')?.textContent, 'User 人设');
        assert.equal(allScopeCard.querySelector('.wbo-es-book-meta-count')?.textContent, '· 命中 3 条');
        const bookIn = allScopeCard.querySelector('.wbo-es-book-actions [data-es-inplugin]');
        const bookOut = allScopeCard.querySelector('.wbo-es-book-actions [data-es-open]');
        const rowEdit = allScopeCard.querySelector('.wbo-es-entry-actions [data-es-inplugin]');
        const rowLoc = allScopeCard.querySelector('.wbo-es-entry-actions [data-es-open]');
        for (const [btn, label] of [[bookIn, '插件查看'], [bookOut, '原生打开'], [rowEdit, '编辑'], [rowLoc, '原生定位']]) {
            assert.ok(btn?.classList.contains('wbo-es-icon-act'), `${label} uses wbo-es-icon-act`);
            assert.equal(btn?.getAttribute('aria-label'), label);
            assert.ok(btn?.getAttribute('title')?.includes(label));
            assert.ok(btn?.querySelector('svg'), `${label} renders inline SVG`);
            assert.equal(btn?.textContent.trim(), '', `${label} omits inline button text`);
        }

        const groupScopeCard = renderEntrySearchBookCard({
            document: dom.doc,
            item: sampleItem,
            meta: sampleMeta,
            tokens: ['正文'],
            esc: escFn,
            highlightTokensHtml: hlFn,
            activeScope: 'grp-user',
        });
        assert.equal(groupScopeCard.querySelector('.wbo-es-book-meta-group'), null, 'single-group filter deduplicates group name');
        assert.equal(groupScopeCard.querySelector('.wbo-es-book-meta-count')?.textContent, '命中 3 条');
        assert.match(groupScopeCard.querySelector('.wbo-es-book-meta')?.getAttribute('title') || '', /User 人设 · 命中 3 条/);
    } finally {
        if (MockProto) {
            for (const name of Object.keys(prevProtoMethods)) delete MockProto[name];
        }
        pw.closeSubModal({ all: true });
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});
