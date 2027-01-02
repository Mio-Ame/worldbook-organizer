import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ENTRY_ACTIVATION_MODES, WORLD_INFO_POSITION } from '../src/entry-groups/core.js';
import { createEntryView } from '../src/entry-groups/panel-entries.js';
import {
    bindGroupColorPicker,
    normalizeGroupHexColor,
    parseStrictGroupHexColor,
    renderGroupColorPickerHtml,
} from '../src/panel-manager-dialogs.js';
import { GROUP_COLOR_PALETTE } from '../src/core.js';
import { LIQUID_PALETTES } from '../src/liquid-palettes.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

/**
 * Minimal DOM shim supporting HTML parsing, classList, attributes, simple CSS selectors,
 * and event dispatch so real accordion & color picker DOM logic runs in Node without jsdom.
 */
function createMiniDom() {
    class MiniClassList {
        constructor(el) {
            this._el = el;
            this._set = new Set();
        }
        _syncFromAttr(val) {
            this._set = new Set(String(val || '').trim().split(/\s+/).filter(Boolean));
        }
        _syncToAttr() {
            const out = [...this._set].join(' ');
            if (out) this._el._attrs.set('class', out);
            else this._el._attrs.delete('class');
        }
        add(...names) { names.forEach((n) => { if (n) this._set.add(n); }); this._syncToAttr(); }
        remove(...names) { names.forEach((n) => this._set.delete(n)); this._syncToAttr(); }
        contains(name) { return this._set.has(name); }
        toggle(name, force) {
            if (force === undefined) {
                if (this._set.has(name)) { this._set.delete(name); this._syncToAttr(); return false; }
                this._set.add(name); this._syncToAttr(); return true;
            }
            if (force) this._set.add(name);
            else this._set.delete(name);
            this._syncToAttr();
            return Boolean(force);
        }
    }

    function matchesSimpleSelector(el, rawSel) {
        const sel = rawSel.trim();
        if (!sel) return false;
        if (sel.includes(',')) return sel.split(',').some((part) => matchesSimpleSelector(el, part));
        // Support descendant / child combinators right-to-left
        const parts = sel.split(/\s*>\s*|\s+/).filter(Boolean);
        if (parts.length > 1) {
            // Evaluate simple chain
            const tokens = [];
            let rest = sel;
            while (rest.length) {
                const m = rest.match(/^([^>\s]+)(?:\s*(>)\s*|\s+)?/);
                if (!m) break;
                tokens.push({ sel: m[1], child: m[2] === '>' });
                rest = rest.slice(m[0].length);
            }
            let cur = el;
            if (!matchesCompound(cur, tokens[tokens.length - 1].sel)) return false;
            for (let i = tokens.length - 2; i >= 0; i--) {
                const needChild = tokens[i].child;
                if (needChild) {
                    cur = cur.parentElement;
                    if (!cur || !matchesCompound(cur, tokens[i].sel)) return false;
                } else {
                    let anc = cur.parentElement;
                    let ok = false;
                    while (anc) {
                        if (matchesCompound(anc, tokens[i].sel)) { cur = anc; ok = true; break; }
                        anc = anc.parentElement;
                    }
                    if (!ok) return false;
                }
            }
            return true;
        }
        return matchesCompound(el, sel);
    }

    function matchesCompound(el, compound) {
        let rest = compound.trim();
        if (!rest) return false;
        const tagM = rest.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
        if (tagM) {
            if (el.tagName !== tagM[1].toUpperCase()) return false;
            rest = rest.slice(tagM[0].length);
        }
        while (rest.length > 0) {
            if (rest.startsWith('#')) {
                const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
                if (!m || el.id !== m[1]) return false;
                rest = rest.slice(m[0].length);
            } else if (rest.startsWith('.')) {
                const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
                if (!m || !el.classList.contains(m[1])) return false;
                rest = rest.slice(m[0].length);
            } else if (rest.startsWith('[')) {
                const m = rest.match(/^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/);
                if (!m) return false;
                const attr = m[1];
                const expected = m[2] ?? m[3] ?? m[4];
                if (expected === undefined) {
                    if (!el.hasAttribute(attr)) return false;
                } else {
                    const actual = el.getAttribute(attr);
                    if (actual !== expected) return false;
                }
                rest = rest.slice(m[0].length);
            } else {
                return false;
            }
        }
        return true;
    }

    const VOID_TAGS = new Set(['INPUT', 'BR', 'HR', 'IMG', 'META', 'LINK', 'PATH', 'CIRCLE', 'RECT', 'LINE', 'POLYLINE', 'POLYGON']);

    function parseHtmlInto(parent, html) {
        parent.children = [];
        parent._textContent = '';
        const stack = [parent];
        const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)(\/?)\s*>|([^<]+)/g;
        let match;
        while ((match = tokenRe.exec(String(html || '')))) {
            if (match[1]) {
                const closeTag = match[1].toUpperCase();
                for (let i = stack.length - 1; i >= 1; i--) {
                    if (stack[i].tagName === closeTag) {
                        stack.length = i;
                        break;
                    }
                }
            } else if (match[2]) {
                const tag = match[2].toUpperCase();
                const attrsStr = match[3] || '';
                const selfClosing = match[4] === '/' || VOID_TAGS.has(tag);
                const el = createEl(tag);
                const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
                let am;
                while ((am = attrRe.exec(attrsStr))) {
                    const name = am[1];
                    const val = am[2] ?? am[3] ?? am[4] ?? '';
                    el.setAttribute(name, val);
                }
                stack[stack.length - 1].appendChild(el);
                if (!selfClosing) stack.push(el);
            } else if (match[5]) {
                const top = stack[stack.length - 1];
                top._textContent = (top._textContent || '') + match[5];
            }
        }
    }

    class MiniElement {
        constructor(tagName) {
            this.tagName = String(tagName || 'DIV').toUpperCase();
            this._attrs = new Map();
            this.children = [];
            this.parentElement = null;
            this._listeners = new Map();
            this._textContent = '';
            this._rawHtml = '';
            this.hidden = false;
            this.disabled = false;
            this.open = false;
            this.value = '';
            this.checked = false;
            this.indeterminate = false;
            this.scrollTop = 0;
            this.dataset = {};
            this.classList = new MiniClassList(this);
            this._styleVars = new Map();
            this.style = {
                setProperty: (k, v) => this._styleVars.set(k, String(v)),
                getPropertyValue: (k) => this._styleVars.get(k) || '',
            };
        }
        get isConnected() {
            let cur = this;
            while (cur) {
                if (cur === doc.body) return true;
                cur = cur.parentElement;
            }
            return false;
        }
        get id() { return this._attrs.get('id') || ''; }
        set id(v) { this.setAttribute('id', v); }
        get className() { return this._attrs.get('class') || ''; }
        set className(v) { this.setAttribute('class', v); }
        get textContent() {
            return (this._textContent || '') + this.children.map((c) => c.textContent).join('');
        }
        set textContent(v) {
            this.children = [];
            this._textContent = String(v ?? '');
            this._rawHtml = this._textContent;
        }
        get innerHTML() { return this._rawHtml; }
        set innerHTML(html) {
            this._rawHtml = String(html ?? '');
            parseHtmlInto(this, this._rawHtml);
        }
        setAttribute(name, val) {
            const key = String(name);
            const strVal = String(val ?? '');
            this._attrs.set(key, strVal);
            if (key === 'class') this.classList._syncFromAttr(strVal);
            if (key === 'hidden') this.hidden = true;
            if (key === 'disabled') this.disabled = true;
            if (key === 'open') this.open = true;
            if (key === 'value') this.value = strVal;
            if (key === 'checked') this.checked = true;
            if (key.startsWith('data-')) {
                const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
                this.dataset[camel] = strVal;
            }
        }
        getAttribute(name) {
            const key = String(name);
            return this._attrs.has(key) ? this._attrs.get(key) : null;
        }
        hasAttribute(name) { return this._attrs.has(String(name)); }
        removeAttribute(name) {
            const key = String(name);
            this._attrs.delete(key);
            if (key === 'hidden') this.hidden = false;
            if (key === 'disabled') this.disabled = false;
            if (key === 'open') this.open = false;
        }
        get firstChild() { return this.children[0] || null; }
        appendChild(child) {
            if (child.parentElement) child.remove();
            child.parentElement = this;
            this.children.push(child);
            return child;
        }
        insertBefore(child, ref) {
            if (child.parentElement) child.remove();
            child.parentElement = this;
            const idx = ref ? this.children.indexOf(ref) : -1;
            if (idx >= 0) this.children.splice(idx, 0, child);
            else this.children.push(child);
            return child;
        }
        remove() {
            if (!this.parentElement) return;
            const idx = this.parentElement.children.indexOf(this);
            if (idx >= 0) this.parentElement.children.splice(idx, 1);
            this.parentElement = null;
        }
        contains(node) {
            let cur = node;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentElement;
            }
            return false;
        }
        matches(sel) { return matchesSimpleSelector(this, sel); }
        closest(sel) {
            let cur = this;
            while (cur) {
                if (matchesSimpleSelector(cur, sel)) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
        querySelectorAll(sel) {
            const out = [];
            const walk = (node) => {
                for (const child of node.children) {
                    if (matchesSimpleSelector(child, sel)) out.push(child);
                    walk(child);
                }
            };
            walk(this);
            return out;
        }
        querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
        addEventListener(type, fn) {
            if (!this._listeners.has(type)) this._listeners.set(type, []);
            this._listeners.get(type).push(fn);
        }
        removeEventListener(type, fn) {
            const list = this._listeners.get(type);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx >= 0) list.splice(idx, 1);
        }
        dispatchEvent(ev) {
            const event = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
            let cur = this;
            while (cur) {
                event.currentTarget = cur;
                const list = cur._listeners.get(event.type) || [];
                for (const fn of [...list]) fn(event);
                if (!event.bubbles) break;
                cur = cur.parentElement;
            }
        }
        focus() {}
    }

    class MiniInputElement extends MiniElement { constructor() { super('INPUT'); } }
    class MiniSelectElement extends MiniElement { constructor() { super('SELECT'); } }
    class MiniTextAreaElement extends MiniElement { constructor() { super('TEXTAREA'); } }
    class MiniButtonElement extends MiniElement { constructor() { super('BUTTON'); } }

    function createEl(tag) {
        const up = String(tag || 'DIV').toUpperCase();
        if (up === 'INPUT') return new MiniInputElement();
        if (up === 'SELECT') return new MiniSelectElement();
        if (up === 'TEXTAREA') return new MiniTextAreaElement();
        if (up === 'BUTTON') return new MiniButtonElement();
        return new MiniElement(up);
    }

    const doc = {
        body: new MiniElement('BODY'),
        createElement: createEl,
        getElementById(id) { return this.body.querySelector(`#${id}`); },
        querySelector(sel) { return this.body.querySelector(sel); },
        querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
    };

    return {
        doc,
        HTMLElement: MiniElement,
        Element: MiniElement,
        HTMLInputElement: MiniInputElement,
        HTMLSelectElement: MiniSelectElement,
        HTMLTextAreaElement: MiniTextAreaElement,
        HTMLButtonElement: MiniButtonElement,
    };
}

function withMiniDom(fn) {
    const dom = createMiniDom();
    const prev = {
        document: globalThis.document,
        HTMLElement: globalThis.HTMLElement,
        Element: globalThis.Element,
        HTMLInputElement: globalThis.HTMLInputElement,
        HTMLSelectElement: globalThis.HTMLSelectElement,
        HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
        HTMLButtonElement: globalThis.HTMLButtonElement,
        SillyTavern: globalThis.SillyTavern,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
    };
    globalThis.document = dom.doc;
    globalThis.HTMLElement = dom.HTMLElement;
    globalThis.Element = dom.Element;
    globalThis.HTMLInputElement = dom.HTMLInputElement;
    globalThis.HTMLSelectElement = dom.HTMLSelectElement;
    globalThis.HTMLTextAreaElement = dom.HTMLTextAreaElement;
    globalThis.HTMLButtonElement = dom.HTMLButtonElement;
    globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
    globalThis.cancelAnimationFrame = () => {};
    globalThis.SillyTavern = {
        getContext: () => ({
            extensionSettings: { worldbook_organizer: {} },
        }),
    };
    return Promise.resolve()
        .then(() => fn(dom))
        .finally(() => {
            for (const [k, v] of Object.entries(prev)) {
                if (v === undefined) delete globalThis[k];
                else globalThis[k] = v;
            }
        });
}

function buildEntryFixture(uid, mode, overrides = {}) {
    return {
        uid: String(uid),
        comment: `条目 #${uid}`,
        enabled: true,
        mode,
        position: WORLD_INFO_POSITION.BEFORE,
        depth: 4,
        order: 100,
        key: ['触发词'],
        keysecondary: [],
        content: `正文内容 #${uid}`,
        ...overrides,
    };
}

function createEntryViewHarness(dom, { loadEntryForEdit, mountAccordionForm = null, currentBook = 'BookA', summaries = [] } = {}) {
    const MODAL_BACKDROP_ID = 'weg-modal-backdrop';
    const backdrop = dom.doc.createElement('div');
    backdrop.id = MODAL_BACKDROP_ID;
    backdrop.innerHTML = `
        <div class="weg-modal">
            <div id="weg-body">
                <div class="weg-entry-row" data-weg-entry-row="1"></div>
                <div data-weg-acc-slot="1"></div>
                <div class="weg-entry-row" data-weg-entry-row="2"></div>
                <div data-weg-acc-slot="2"></div>
                <div class="weg-entry-row" data-weg-entry-row="3"></div>
                <div data-weg-acc-slot="3"></div>
            </div>
            <div id="weg-group-nav-list"></div>
            <div id="weg-save-bar" hidden></div>
            <div id="weg-footer"><span class="weg-footer-status"></span></div>
        </div>
    `;
    dom.doc.body.appendChild(backdrop);

    const _openEditors = new Map();
    const _mountedEditorEls = new Map();
    const _selectedUids = new Set();
    const _filteredCollapsed = new Set();
    const _databaseExpandedSections = new Set();
    const _undoStacks = new Map();

    const panel = {
        isOpen: true,
        currentBook,
        page: 'entries',
        batchMode: false,
        writingToggle: false,
        loadingBook: false,
        statusFilter: 'all',
        searchQuery: '',
        editorLoadCounter: 0,
        visibleRenderLimit: 60,
        loadedSummaries: summaries,
        navigationSections: [],
        navigationGroupId: null,
        greetingIndex: null,
    };

    const bookConfig = { groups: [], assignments: {}, collapsedGroupIds: [], pinnedGroupIds: [], pinnedEntryUids: [], manualOrder: [] };
    const view = createEntryView(panel, {
        INCREMENTAL_RENDER_STEP: 60,
        MODAL_BACKDROP_ID,
        _databaseExpandedSections,
        _filteredCollapsed,
        _mountedEditorEls,
        _openEditors,
        _selectedUids,
        _undoStacks,
        adoptGroupToggleSummaries: () => {},
        closeEntryGroupsModal: () => {},
        closeFloatingMenu: () => {},
        cssEsc: (s) => String(s),
        entryDisplayLabel: (u) => `条目 #${u}`,
        esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
        flushPendingDatabaseRefresh: () => {},
        getBookConfigMutable: () => bookConfig,
        getDatabaseActionableSummaries: () => [],
        getDatabaseGroupingView: () => null,
        getDirtyEditorUids: () => [..._openEditors.values()].filter((s) => s.dirty).map((s) => s.uid),
        getUndoCount: () => 0,
        getUndoLabel: () => '撤销',
        isNarrowViewport: () => false,
        makeSafeDomId: (u) => String(u).replace(/[^a-zA-Z0-9_-]/g, '_'),
        notifySettingsChanged: () => {},
        openFloatingMenu: () => {},
        pushUndoAction: () => {},
        renderSubmodalHost: () => {},
        saveBookConfigWithCleanEmpty: () => {},
        setGroupToggleBusy: () => {},
        syncAllNativeEntryPoints: () => {},
        syncDatabaseTableUpdateBinding: () => {},
        undoWorldbookGroupChange: () => {},
        loadEntryForEdit,
        mountAccordionForm,
    });

    return { view, panel, backdrop, _openEditors, _mountedEditorEls };
}

test('Task 1 (#2): entry-groups accordion renders blue/green/purple trigger modes without init ReferenceError', async () => {
    await withMiniDom(async (dom) => {
        const entries = {
            '1': buildEntryFixture('1', ENTRY_ACTIVATION_MODES.CONSTANT, { comment: '蓝灯常驻' }),
            '2': buildEntryFixture('2', ENTRY_ACTIVATION_MODES.SELECTIVE, { comment: '绿灯关键词' }),
            '3': buildEntryFixture('3', ENTRY_ACTIVATION_MODES.VECTORIZED, { comment: '紫灯向量' }),
        };
        const { view, _openEditors, _mountedEditorEls } = createEntryViewHarness(dom, {
            loadEntryForEdit: async (_book, uid) => ({ ok: true, entry: entries[uid] }),
        });

        await view.toggleAccordionEditor('1');
        await view.toggleAccordionEditor('2');
        await view.toggleAccordionEditor('3');

        for (const [uid, expectedMode, expectVector] of [
            ['1', ENTRY_ACTIVATION_MODES.CONSTANT, false],
            ['2', ENTRY_ACTIVATION_MODES.SELECTIVE, false],
            ['3', ENTRY_ACTIVATION_MODES.VECTORIZED, true],
        ]) {
            const state = _openEditors.get(uid);
            const panelEl = _mountedEditorEls.get(uid);
            assert.equal(state.loading, false, `uid=${uid} exits loading`);
            assert.equal(state.error, '', `uid=${uid} has no error`);
            assert.doesNotMatch(panelEl.innerHTML, /正在读取条目/, `uid=${uid} replaced loading placeholder`);
            const hiddenMode = panelEl.querySelector('[data-weg-acc-field="mode"]');
            assert.equal(hiddenMode?.value, expectedMode, `uid=${uid} hidden mode input synced`);
            const activeBtn = panelEl.querySelector(`[data-trigger-seg-opt="${expectedMode}"]`);
            assert.ok(activeBtn?.classList.contains('is-active'), `uid=${uid} active trigger button highlighted`);
            const vectorBtn = panelEl.querySelector(`[data-trigger-seg-opt="${ENTRY_ACTIVATION_MODES.VECTORIZED}"]`);
            assert.equal(Boolean(vectorBtn), expectVector, `uid=${uid} vector option presence`);
        }
    });
});

test('Task 1 (#2): accordion remount preserves draft mode/content and isolates mount failures per entry', async () => {
    await withMiniDom(async (dom) => {
        const summaries = [
            { uid: '1', comment: '条1', enabled: true, constant: false, selective: true, vectorized: false, order: 1, keys: [] },
            { uid: '2', comment: '条2', enabled: true, constant: false, selective: true, vectorized: false, order: 2, keys: [] },
        ];
        let failUid2Remount = false;
        const { view, _openEditors, _mountedEditorEls } = createEntryViewHarness(dom, {
            summaries,
            loadEntryForEdit: async (_book, uid) => ({
                ok: true,
                entry: buildEntryFixture(uid, ENTRY_ACTIVATION_MODES.SELECTIVE),
            }),
            mountAccordionForm: null,
        });

        await view.toggleAccordionEditor('1');
        await view.toggleAccordionEditor('2');
        // Mutate draft of uid=1 to vectorized mode + dirty text
        const s1 = _openEditors.get('1');
        s1.draft = { ...s1.draft, mode: ENTRY_ACTIVATION_MODES.VECTORIZED, content: '已编辑草稿正文' };
        s1.dirty = true;
        const s2 = _openEditors.get('2');
        s2.draft = { ...s2.draft, content: '条目2未保存草稿' };
        s2.dirty = true;

        // Force detached remount path for uid=1 (hydrateFromDraft: true)
        _mountedEditorEls.delete('1');
        view.renderBodyAndFooterOnly();
        const remounted1 = _mountedEditorEls.get('1');
        assert.ok(remounted1, 'uid=1 remounted');
        assert.equal(remounted1.querySelector('[data-weg-acc-field="content"]')?.value, '已编辑草稿正文');
        assert.ok(
            remounted1.querySelector(`[data-trigger-seg-opt="${ENTRY_ACTIVATION_MODES.VECTORIZED}"]`),
            'hydrateFromDraft uses draft.mode for vector trigger rendering'
        );

        // Now verify mount exception isolation on remount using a separate harness where uid=2 throws on mount
        const harness2 = createEntryViewHarness(dom, {
            summaries,
            loadEntryForEdit: async (_book, uid) => ({
                ok: true,
                entry: buildEntryFixture(uid, ENTRY_ACTIVATION_MODES.SELECTIVE),
            }),
            mountAccordionForm: (panelEl, st, opts) => {
                if (st.uid === '2' && failUid2Remount) throw new Error('boom-mount');
                panelEl.innerHTML = `<div class="weg-acc-form"><textarea data-weg-acc-field="content">${st.draft.content}</textarea></div>`;
            },
        });
        await harness2.view.toggleAccordionEditor('1');
        await harness2.view.toggleAccordionEditor('2');
        harness2._openEditors.get('1').draft.content = '保留草稿1';
        harness2._openEditors.get('1').dirty = true;
        harness2._openEditors.get('2').draft.content = '保留草稿2';
        harness2._openEditors.get('2').dirty = true;

        failUid2Remount = true;
        harness2._mountedEditorEls.delete('1');
        harness2._mountedEditorEls.delete('2');
        harness2.view.renderBodyAndFooterOnly();

        assert.equal(harness2._openEditors.get('1').error, '', 'uid=1 unaffected by uid=2 mount error');
        assert.equal(harness2._openEditors.get('1').dirty, true, 'uid=1 dirty draft preserved');
        assert.match(harness2._openEditors.get('2').error, /boom-mount/, 'uid=2 records mount error');
        assert.match(harness2._mountedEditorEls.get('2').innerHTML, /boom-mount/, 'uid=2 shows error UI');
        assert.equal(harness2._openEditors.get('2').dirty, true, 'uid=2 dirty flag not wiped');
    });
});

test('Task 1 (#2): read failure, mount error on open, and stale cross-book same-UID errors are strictly isolated', async () => {
    await withMiniDom(async (dom) => {
        // 1. Read failure ({ ok: false }) & rejected promise
        let mode = 'fail-res';
        const harness = createEntryViewHarness(dom, {
            loadEntryForEdit: async () => {
                if (mode === 'fail-res') return { ok: false, error: '磁盘读取失败' };
                if (mode === 'throw') throw new Error('网络超时');
                return { ok: true, entry: buildEntryFixture('3', ENTRY_ACTIVATION_MODES.CONSTANT) };
            },
            mountAccordionForm: (panelEl, st) => {
                if (st.uid === '3') throw new Error('表单挂载崩溃');
                panelEl.innerHTML = '<div>ok</div>';
            },
        });

        await harness.view.toggleAccordionEditor('1');
        assert.equal(harness._openEditors.get('1').loading, false);
        assert.equal(harness._openEditors.get('1').error, '磁盘读取失败');
        assert.match(harness._mountedEditorEls.get('1').innerHTML, /磁盘读取失败/);

        mode = 'throw';
        await harness.view.toggleAccordionEditor('2');
        assert.equal(harness._openEditors.get('2').loading, false);
        assert.match(harness._openEditors.get('2').error, /网络超时/);
        assert.match(harness._mountedEditorEls.get('2').innerHTML, /网络超时/);

        mode = 'ok';
        await harness.view.toggleAccordionEditor('3');
        assert.equal(harness._openEditors.get('3').loading, false);
        assert.match(harness._openEditors.get('3').error, /表单挂载崩溃/);
        assert.match(harness._mountedEditorEls.get('3').innerHTML, /表单挂载崩溃/);

        // 2. Book switch same-UID isolation: stale BookA rejection must NOT clobber BookB's uid='1'
        let rejectOldBook;
        const raceHarness = createEntryViewHarness(dom, {
            currentBook: 'BookA',
            loadEntryForEdit: (book, uid) => {
                if (book === 'BookA') {
                    return new Promise((_, reject) => { rejectOldBook = reject; });
                }
                return Promise.resolve({
                    ok: true,
                    entry: buildEntryFixture(uid, ENTRY_ACTIVATION_MODES.CONSTANT, { comment: '新书条目' }),
                });
            },
        });

        const oldPromise = raceHarness.view.toggleAccordionEditor('1');
        // Switch book to BookB and clear/reopen same UID '1'
        raceHarness.panel.currentBook = 'BookB';
        raceHarness._openEditors.clear();
        raceHarness._mountedEditorEls.clear();
        await raceHarness.view.toggleAccordionEditor('1');

        const newState = raceHarness._openEditors.get('1');
        const newPanelEl = raceHarness._mountedEditorEls.get('1');
        assert.equal(newState.worldName, 'BookB');
        assert.equal(newState.error, '');

        // Now reject the stale BookA request
        rejectOldBook(new Error('旧书读取异常'));
        await oldPromise;

        assert.equal(raceHarness._openEditors.get('1'), newState, 'BookB state still active');
        assert.equal(newState.error, '', 'stale BookA error must not overwrite BookB state');
        assert.doesNotMatch(newPanelEl.innerHTML, /旧书读取异常/, 'stale BookA error must not overwrite BookB DOM');
    });
});

test('Task 2 (#1): liquid glass active pills, seg-track exclusions, static AI stitch tabs, and entry-groups liquid fixes', () => {
    const css95 = read('styles/95-ui-liquid.css');
    const css96 = read('styles/96-entry-groups-liquid.css');
    const organizeJs = read('src/panel-organize.js');
    const stitchAiJs = read('src/panel-stitch-ai.js');

    // 2.1 Normal & hover liquid button fill rules exclude sliding seg-track buttons and active import suffix mode buttons
    const excludedMatches = css95.match(/\.wbo-seg-track\.has-seg-indicator\s*>\s*button/g) || [];
    assert.ok(excludedMatches.length >= 4, '95-ui-liquid.css excludes .wbo-seg-track.has-seg-indicator > button in both base/hover and transparent track rules');
    assert.match(css95, /\.wbo-import-suffix-mode-group:not\(\.has-seg-indicator\)\s*>\s*\.wbo-import-suffix-mode-btn:is\(\.is-active,\s*\[aria-pressed="true"\]\)/);
    assert.match(css95, /:not\(\.wbo-theme-light\)\s+\.wbo-import-suffix-mode-group:not\(\.has-seg-indicator\)\s*>\s*\.wbo-import-suffix-mode-btn:is\(\.is-active,\s*\[aria-pressed="true"\]\)/);

    // 2.2 Unified active pill/chip rules for Scan, Organize, Exclude Groups, Create/Edit Group
    assert.match(css95, /\.wbo-cov-tab-bar\s+\.wbo-pill\.is-active/);
    assert.match(css95, /\.wbo-pill:is\(\[data-ai-book-tab\],\s*\[data-ai-group-tab\],\s*\[data-preview-filter\]\)\.is-active/);
    assert.match(css95, /#wbo-gp-pills\s+\.wbo-pill\.is-active/);
    assert.match(css95, /\.wbo-preset-chip\.is-active/);
    assert.match(css95, /\.wbo-local-cat-btn\.is-selected:not\(\.is-excluded\)/);
    assert.match(css95, /\.wbo-redo-chip\.is-active/);
    assert.match(css95, /\.wbo-redo-chip\.is-partial/);
    assert.match(organizeJs, /import\s*\{[^}]*syncSegmentedTracks[^}]*\}\s*from\s*'\.\/interaction-primitives\.js'/);
    assert.match(organizeJs, /syncSegmentedTracks\(modal\)/);

    // 2.3 Static CSS liquid track for AI Stitch primary/secondary tabs without JS slider binding
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid\s+\.wbo-stai-tabs\s*\{[^}]*--wbo-liquid-seg-track/);
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid\s+\.wbo-stai-tabs\s*>\s*button\.wbo-stitch-seg-btn:is\(\.is-active,\s*\[aria-selected="true"\]\)/);
    assert.match(css95, /\.wbo-modal\.wbo-ui-liquid:not\(\.wbo-theme-light\)\s+\.wbo-stai-tabs\s*>\s*button\.wbo-stitch-seg-btn:is\(\.is-active,\s*\[aria-selected="true"\]\)/);
    assert.doesNotMatch(stitchAiJs, /syncSegmentedTracks|attachSlidingIndicator/);

    // 2.4 Entry Groups liquid CSS: aria-current, aria-selected, seg-track, and split sakura CTA
    assert.match(css96, /\.weg-group-nav-pill:not\(\.is-active\):not\(\[aria-current="true"\]\)/);
    assert.match(css96, /\.weg-filter-pill:not\(\.is-active\):not\(\[aria-pressed="true"\]\):not\(\[aria-selected="true"\]\)/);
    assert.match(css96, /\.weg-group-nav-pill:is\(\.is-active,\s*\[aria-current="true"\]\)/);
    assert.match(css96, /\.weg-modal\.weg-ui-liquid\s+\.wbo-seg-track\s*\{/);
    assert.match(css96, /\.weg-modal\.weg-ui-liquid\s+\.wbo-seg-track\s*>\s*\.wbo-seg-indicator\s*\{/);
    assert.match(css96, /\.weg-modal\.weg-ui-liquid\s+\.wbo-seg-track\.has-seg-indicator\s*>\s*button\s*\{[^}]*background:\s*transparent\s*!important;/);
    // Sakura light primary CTA separated from filter/group-nav pills
    assert.match(css96, /\.weg-modal\.weg-ui-liquid\.weg-theme-light\[data-wbo-liquid-palette="sakura"\]\s+\.weg-btn\.weg-btn-primary:not\(:disabled\)\s*\{/);
});

test('Task 3 (#10a): stitch fullscreen editor footer overrides negative margins and mobile full-width stretch strictly in stitch scope', () => {
    const css90 = read('styles/90-stitch-dedup.css');
    assert.match(
        css90,
        /\.wbo-stitch-fs-modal\s+\.wbo-fse-footer\s*\{[^}]*bottom:\s*0\s*!important;[^}]*margin:\s*0\s*!important;[^}]*padding:\s*10px 16px max\(12px,\s*env\(safe-area-inset-bottom,\s*0px\)\)\s*!important;[^}]*justify-content:\s*flex-end\s*!important;/s
    );
    assert.match(
        css90,
        /\.wbo-stitch-fs-modal\s+\.wbo-modal-footer\.wbo-fse-footer\s*>\s*\.wbo-btn\[data-fse-apply\]\s*\{[^}]*flex:\s*0 0 auto\s*!important;[^}]*width:\s*auto\s*!important;/s
    );
});

test('Task 4 (#7): shared group color picker strictly validates 6-digit hex, echoes custom colors, and rejects CSS injection', async () => {
    assert.equal(parseStrictGroupHexColor('#A1B2c3'), '#a1b2c3');
    assert.equal(parseStrictGroupHexColor(' #00ff88 '), '#00ff88');
    assert.equal(parseStrictGroupHexColor('#fff'), null);
    assert.equal(parseStrictGroupHexColor('red'), null);
    assert.equal(parseStrictGroupHexColor('#ff0000;background:url(x)'), null);
    assert.equal(parseStrictGroupHexColor('rgb(1,2,3)'), null);
    assert.equal(normalizeGroupHexColor('javascript:alert(1)', GROUP_COLOR_PALETTE[0]), GROUP_COLOR_PALETTE[0].toLowerCase());

    await withMiniDom(async (dom) => {
        for (const variant of ['inline', 'modal']) {
            const host = dom.doc.createElement('div');
            const customHex = '#d9486b';
            host.innerHTML = renderGroupColorPickerHtml({ initialColor: customHex, variant });
            dom.doc.body.appendChild(host);
            const root = host.querySelector('[data-group-color-picker]');
            const api = bindGroupColorPicker(root, { initialColor: customHex });

            assert.equal(api.getColor(), customHex, `${variant}: preserves existing custom color`);
            const customWrap = root.querySelector('[data-group-color-custom-wrap]');
            assert.ok(customWrap?.classList.contains('is-selected'), `${variant}: marks custom wrap selected for non-palette color`);
            const presetSelected = root.querySelectorAll('.is-selected').filter((el) => el !== customWrap);
            assert.equal(presetSelected.length, 0, `${variant}: no preset swatch selected for custom color`);

            // R17 D-4: bare hex input is removed; colorful + circular orb + native color picker drive custom color
            assert.equal(root.querySelector('[data-group-color-hex]'), null, `${variant}: bare hex input removed`);
            assert.ok(root.querySelector('.wbo-group-color-custom-icon'), `${variant}: custom + icon rendered`);
            assert.equal(api.isHexInputValid(), true);

            // Native color picker updates chosenColor
            const nativeInput = root.querySelector('[data-group-color-native]');
            nativeInput.value = '#23b5a7';
            nativeInput.dispatchEvent({ type: 'input', bubbles: true });
            assert.equal(api.getColor(), '#23b5a7');

            // Clicking a preset swatch switches cleanly back to palette color
            const firstPreset = root.querySelector('[data-inline-group-color], .wbo-swatch[data-color]');
            const expectedPreset = (firstPreset.getAttribute('data-inline-group-color') || firstPreset.getAttribute('data-color')).toLowerCase();
            firstPreset.dispatchEvent({ type: 'click', bubbles: true });
            assert.equal(api.getColor(), expectedPreset);
            assert.ok(firstPreset.classList.contains('is-selected'));
            assert.equal(customWrap.classList.contains('is-selected'), false);
        }
    });
});

test('Task 5 (#8): liquid custom/host orbs are equal-size circles and R17 D-4 extends palettes to 10 (R75 preserved)', () => {
    const settingsJs = read('src/panel-settings.js');
    const baseCss = read('styles/10-base-window.css');
    const liquidCss = read('styles/95-ui-liquid.css');
    const coreSettingsJs = read('src/core/settings.js');

    assert.match(settingsJs, /wbo-liquid-orb-custom-icon/);
    assert.match(settingsJs, /wbo-liquid-orb-host-icon/);
    assert.doesNotMatch(settingsJs, /wbo-liquid-orb-custom-label/);
    assert.match(settingsJs, /data-liquid-custom-swatch/);
    assert.doesNotMatch(settingsJs, /data-liquid-custom-bar|data-liquid-custom-preset|data-liquid-custom-hex/);
    assert.match(settingsJs, /<label[^>]*data-liquid-palette="custom"[\s\S]*?<input type="color"[^>]*data-liquid-custom-color/);
    assert.match(baseCss, /\.wbo-liquid-orb-btn\s*\{[^}]*width:\s*36px;[^}]*border-radius:\s*50%\s*!important;/s);
    assert.match(liquidCss, /\.wbo-settings-font-surface\.wbo-ui-liquid\s+\.wbo-liquid-orb-btn\.is-custom-orb\.is-active/);
    assert.deepEqual(
        LIQUID_PALETTES.map((p) => p.id),
        ['paper', 'glacier', 'frost', 'sage', 'honey', 'sunset', 'sakura', 'warm-ink', 'custom', 'host']
    );
    assert.match(coreSettingsJs, /\['classic', 'ink', 'warm', 'sakura', 'mist-blue', 'sage-green', 'warm-ink', 'honey', 'sunset', 'host'\]\.includes\(merged\.themePalette\)/);
    assert.match(coreSettingsJs, /\['paper', 'frost', 'glacier', 'sage', 'sakura', 'warm-ink', 'honey', 'sunset', 'host', 'custom'\]\.includes\(merged\.liquidPalette\)/);
});
