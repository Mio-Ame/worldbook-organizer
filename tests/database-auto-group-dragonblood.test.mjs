import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
    classifyDatabaseEntry,
    deriveDatabaseSections,
    filterDatabaseGroupProposals,
    hasAgentWorldbookMeta,
    renderDatabaseSectionHtml,
} from '../src/entry-groups/database-auto-group.js';
import { applyEntryEditPatchToRawEntry, applyEntryEditToPayload } from '../src/entry-groups/core.js';
import { filterDedupComparableEntries } from '../src/core/stitch-dedup.js';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const entry = (uid, rawComment, extra = {}) => ({
    uid: String(uid), rawComment, comment: rawComment, title: rawComment, keys: [], disabled: false, ...extra,
});
const marker = (role, patch = {}) => `<!-- ACU_CUSTOM_TABLE_EXPORT_V1 ${JSON.stringify({
    version: 1, kind: 'custom_table_export', role, sheetKey: 'sheet-key', tableName: 'table-name', entryName: 'entry-name', ...patch,
})} -->`;

test('classifies unscoped Chinese default families with strict boundaries', () => {
    assert.equal(classifyDatabaseEntry(entry('p1', '重要人物条目: 张三')), 'people');
    assert.equal(classifyDatabaseEntry(entry('p2', '重要人物条目12-周敏')), 'people');
    assert.equal(classifyDatabaseEntry(entry('s1', '总结条目: 周记')), 'summary');
    assert.equal(classifyDatabaseEntry(entry('s2', '总结条目12-长线')), 'summary');
    assert.equal(classifyDatabaseEntry(entry('s3', '小总结条目2')), 'summary');
    assert.equal(classifyDatabaseEntry(entry('s4', '小总结条目: 今日')), 'summary');
    assert.equal(classifyDatabaseEntry(entry('p3', 'ACU-[scope]-重要人物条目1')), 'people');
    assert.equal(classifyDatabaseEntry(entry('n1', '重要人物条目备注')), null);
    assert.equal(classifyDatabaseEntry(entry('n2', '总结条目说明')), null);
    assert.equal(classifyDatabaseEntry(entry('n3', '小总结条目附注')), null);
    assert.equal(classifyDatabaseEntry(entry('n4', '总结条目标题')), null);
});

test('routes 纪要 exports to summary while other custom exports stay consolidated in custom', () => {
    for (const name of [
        'TavernDB-ACU-CustomExport-纪要',
        'TavernDB-ACU-CustomExport-纪要-1',
        'TavernDB-ACU-CustomExport-纪要-23',
        'ACU-[scope]-TavernDB-ACU-CustomExport-纪要-2',
    ]) assert.equal(classifyDatabaseEntry(entry(name, name)), 'summary', name);
    for (const role of ['main', 'row', 'header', 'index']) {
        assert.equal(classifyDatabaseEntry(entry(`纪要-${role}`, marker(role, { tableName: '纪要' }))), 'summary', role);
    }
    assert.equal(classifyDatabaseEntry(entry('纪要-wrapper', marker('wrapper_before', { tableName: '纪要' }))), 'control');
    for (const name of [
        'TavernDB-ACU-CustomExport',
        'TavernDB-ACU-CustomExport-人物',
        'TavernDB-ACU-CustomExport-其他表-1',
        'TavernDB-ACU-CustomExport-纪要Fake',
        marker('main', { tableName: '人物' }),
    ]) assert.equal(classifyDatabaseEntry(entry(name, name)), 'custom', name);
});

test('classifies external imports and hides the imported section when empty', () => {
    for (const name of [
        '外部导入-角色A',
        '外部导入-1',
        'TavernDB-ACU-ImportedTxt-abc',
        'ACU-[scope]-外部导入-角色A',
        'ACU-[scope]-TavernDB-ACU-ImportedTxt-abc',
    ]) assert.equal(classifyDatabaseEntry(entry(name, name)), 'imported', name);
    assert.equal(classifyDatabaseEntry(entry('near1', '外部导入角色')), null);
    assert.equal(classifyDatabaseEntry(entry('near2', 'TavernDB-ACU-ImportedTxt')), null);

    const rows = [entry('i1', '外部导入-角色A'), entry('s1', '总结条目: 周记')];
    const derived = deriveDatabaseSections(rows);
    assert.deepEqual(derived.sections.map(({ id, name }) => [id, name]), [['db-summary', '数据库 · 纪要与总结'], ['db-imported', '数据库 · 外部导入']]);
    assert.ok(derived.readOnlyUids.has('i1'));
    assert.equal(derived.classifiedCount, 2);
    assert.equal(deriveDatabaseSections([entry('s1', '总结条目: 周记')]).sections.some((s) => s.id === 'db-imported'), false);
});

test('recognizes both agent takeover metadata markers and keeps those entries out of database groups', () => {
    const skill = { uid: 'a1', rawComment: '原始角色条目 <!-- ACU_SKILL_META_START {"hash":"x"} -->', comment: '标题' };
    const takeover = { uid: 'a2', comment: '原始角色条目 <!-- ACU_AGENT_WORLDBOOK_TAKEOVER_META_START id=1 -->' };
    assert.equal(hasAgentWorldbookMeta(skill), true);
    assert.equal(hasAgentWorldbookMeta(takeover), true);
    assert.equal(hasAgentWorldbookMeta(entry('a3', '普通角色条目')), false);
    assert.equal(classifyDatabaseEntry({ ...skill, rawComment: 'ACU-[scope]-总结条目1 <!-- ACU_SKILL_META_START -->', comment: '' }), null);
    assert.equal(classifyDatabaseEntry({ ...takeover, comment: 'TavernDB-ACU-AgentWorldbookConfig <!-- ACU_AGENT_WORLDBOOK_TAKEOVER_META_START -->' }), null);

    const rows = [skill, takeover, entry('s1', '总结条目: 周记'), entry('ordinary', '普通角色设定')];
    const derived = deriveDatabaseSections(rows);
    assert.deepEqual(derived.sections.map(({ id, entries }) => [id, entries.map(({ uid }) => uid)]), [['db-summary', ['s1']]]);
    assert.equal(derived.readOnlyUids.has('a1'), false);
    assert.equal(derived.readOnlyUids.has('a2'), false);
    assert.deepEqual(filterDatabaseGroupProposals([{ id: 'proposal', uids: ['a1', 'a2', 's1', 'ordinary'] }], rows, [], { enabled: true })[0].uids, ['ordinary']);
});

test('agent takeover entries keep their original comment through edits while other fields remain editable', () => {
    const original = '<!-- ACU_SKILL_META_START {"hash":"abc"} -->\n原始标题';
    const raw = { uid: 7, comment: original, content: 'old body', disable: false, constant: false, key: ['old'] };
    const direct = applyEntryEditPatchToRawEntry(raw, { comment: '被改名', content: 'new body', enabled: false });
    assert.equal(direct.updatedEntry.comment, original);
    assert.equal(direct.updatedEntry.content, 'new body');
    assert.equal(direct.updatedEntry.disable, true);

    const payload = {
        entries: { 0: { ...raw } },
        originalData: { entries: [{ uid: 7, comment: original, enabled: true, content: 'old body' }] },
    };
    const result = applyEntryEditToPayload(payload, '7', { comment: '被改名', content: 'new body' });
    assert.equal(result.ok, true);
    assert.equal(result.updatedEntry.comment, original);
    assert.equal(payload.entries[0].comment, original);
    assert.equal(payload.originalData.entries[0].comment, original);
    assert.equal(payload.entries[0].content, 'new body');
});

test('summary section shows active mixed-light count only when both blue and green entries exist', () => {
    const mixed = [
        entry('b1', '总结条目: 常驻蓝灯', { constant: true, disabled: false }),
        entry('g1', '总结条目: 本轮命中', { constant: false, disabled: false }),
        entry('g2', '总结条目: 未命中', { constant: false, disabled: true }),
    ];
    const mixedHtml = renderDatabaseSectionHtml({ id: 'db-summary', name: '数据库 · 纪要与总结', category: 'summary', entries: mixed });
    // ACU switches only the recalled summary rows to constant/blue; unselected rows stay green.
    assert.match(mixedHtml, /本轮激活 1\/3/);
    assert.match(mixedHtml, /weg-db-derived-count">3<\/span>/);
    assert.match(mixedHtml, /<span class="weg-db-derived-meta">\s*<span class="weg-db-derived-active">本轮激活 1\/3<\/span>\s*<span class="weg-db-derived-lock">只读视图<\/span>\s*<\/span>/);
    assert.doesNotMatch(mixedHtml, /weg-db-derived-readonly/, 'derived rows do not repeat the header readonly badge');

    const allBlue = renderDatabaseSectionHtml({ id: 'db-summary', name: '数据库 · 纪要与总结', category: 'summary', entries: [mixed[0]] });
    assert.doesNotMatch(allBlue, /本轮激活/);
    const allGreen = renderDatabaseSectionHtml({ id: 'db-summary', name: '数据库 · 纪要与总结', category: 'summary', entries: mixed.slice(1) });
    assert.doesNotMatch(allGreen, /本轮激活/);
    const custom = renderDatabaseSectionHtml({ id: 'db-custom', name: '数据库 · 自定义表格', category: 'custom', entries: mixed });
    assert.doesNotMatch(custom, /本轮激活/);
});

test('derived database headers keep the count after the name and align active/lock badges in a right-side group', () => {
    const css = readFileSync(new URL('../src/entry-groups/style.css', import.meta.url), 'utf8');
    const nameRule = css.match(/\.weg-db-derived-name \{([\s\S]*?)\n\}/);
    assert.ok(nameRule);
    assert.match(nameRule[1], /flex:\s*0 1 auto;/);
    assert.match(nameRule[1], /overflow:\s*hidden;/);
    assert.match(nameRule[1], /text-overflow:\s*ellipsis;/);
    assert.match(nameRule[1], /white-space:\s*nowrap;/);
    assert.doesNotMatch(nameRule[1], /flex:\s*1\s*;/);
    const metaRule = css.match(/\.weg-db-derived-meta \{([\s\S]*?)\n\}/);
    assert.ok(metaRule);
    assert.match(metaRule[1], /display:\s*flex;/);
    assert.match(metaRule[1], /margin-inline-start:\s*auto;/);
    assert.match(metaRule[1], /flex:\s*0 0 auto;/);
    const activeRule = css.match(/\.weg-db-derived-active \{([\s\S]*?)\n\}/);
    assert.ok(activeRule);
    assert.match(activeRule[1], /border-radius:\s*999px;/);
    assert.match(activeRule[1], /background:\s*color-mix\(in srgb,\s*var\(--weg-accent/);
    assert.doesNotMatch(css, /\.weg-db-derived-readonly\b/);
});

test('dedup scan and exact-delete verification ignore database projections and control entries', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    try {
        const ordinary = { uid: 1, comment: '普通设定', content: 'same ordinary body', key: ['设定'] };
        const dbA = { uid: 2, comment: 'ACU-[scope]-总结条目1', content: 'dynamic projection A', key: [] };
        const dbConfig = { uid: 3, comment: 'TavernDB-ACU-AgentWorldbookConfig: enabled', content: '{"state":"a"}', key: [] };
        const imported = { uid: 4, comment: '外部导入-资料手册', content: 'imported body survives dedup', key: [] };
        const dbB = { uid: 5, comment: 'TavernDB-ACU-AgentWorldbookConfig: enabled', content: '{"state":"b"}', key: [] };
        const books = new Map([
            ['CopyA', { entries: { 0: ordinary, 1: dbA, 2: dbConfig, 3: imported } }],
            ['CopyB', { entries: { 0: ordinary, 1: { ...dbA, content: 'dynamic projection B' }, 2: dbB, 3: { ...imported } } }],
        ]);
        globalThis.SillyTavern = {
            getContext: () => ({
                getWorldInfoNames: () => [...books.keys()],
                extensionSettings: { worldbook_organizer: {} },
                getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            }),
        };
        globalThis.fetch = async (url, init = {}) => {
            const body = init.body ? JSON.parse(init.body) : {};
            if (String(url).includes('/api/worldinfo/get')) {
                const payload = books.get(body.name);
                return { ok: Boolean(payload), status: payload ? 200 : 404, json: async () => payload || { entries: {} } };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        const { scanWorldbookFingerprintsStream } = await import('../src/host.js');
        const { verifySuggestedDuplicateDelete } = await import('../src/core/stitch-dedup.js');
        const scanned = await scanWorldbookFingerprintsStream({ worldNames: ['CopyA', 'CopyB'], yieldMs: 0, concurrency: 1 });
        assert.equal(scanned.cancelled, false);
        assert.equal(scanned.fingerprints.length, 2);
        for (const fp of scanned.fingerprints) {
            assert.equal(fp.entryCount, 2);
            assert.equal(fp.nonEmptyCount, 2);
        }
        assert.deepEqual(
            filterDedupComparableEntries([dbA, dbConfig, imported], classifyDatabaseEntry),
            [imported],
            'only regenerated projections and control metadata are skipped; imported text remains comparable',
        );
        const [fpA, fpB] = scanned.fingerprints;
        assert.equal(fpA.bookHash, fpB.bookHash);
        assert.deepEqual([...fpA.entryHashes], [...fpB.entryHashes]);
        await verifySuggestedDuplicateDelete('CopyB', { keep: 'CopyA', bookHash: fpA.bookHash }, {
            load: async (name) => books.get(name),
            isProtected: () => false,
            skipEntry: classifyDatabaseEntry,
        });
        await assert.rejects(verifySuggestedDuplicateDelete('CopyB', { keep: 'CopyA', bookHash: fpA.bookHash }, {
            load: async (name) => books.get(name),
            isProtected: () => false,
        }));
        books.get('CopyB').entries[3] = { ...imported, content: 'unique imported user content' };
        await assert.rejects(verifySuggestedDuplicateDelete('CopyB', { keep: 'CopyA', bookHash: fpA.bookHash }, {
            load: async (name) => books.get(name),
            isProtected: () => false,
            skipEntry: classifyDatabaseEntry,
        }), /建议删除的世界书已更改/);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});
