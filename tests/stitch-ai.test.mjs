import assert from 'node:assert/strict';
import test from 'node:test';
import {
    analyzeLocalAudit,
    buildAuditRepairPrompt,
    buildCotAdaptPrompt,
    buildStitchPlacementPrompt,
    buildWriteEntryPrompt,
    extractActiveTargetContext,
    parseStitchAiResponse,
} from '../src/core/stitch-ai.js';

test('extractActiveTargetContext filters preset group switches and detects phase_modular CoT', () => {
    const items = [
        { uid: 'r1', title: '核心法则', content: '- 遵循既定人设。', disabled: false, role: 'system', position: 0, depth: 4, order: 100 },
        { uid: 'ban', title: '禁用词表', content: '- 避免“深渊”“冰冷”等套词。', disabled: false, role: 'system', position: 0, depth: 4, order: 100 },
        { uid: 'c_start', title: '开始思考', content: '<!-- START: THINKING -->', disabled: false, role: 'system', position: 0, depth: 4, order: 100 },
        { uid: 'p1', title: '人物分析', content: '## Phase【人物主体】\n- 回到具体人物性格推演。', disabled: false, role: 'system', position: 0, depth: 4, order: 100 },
        { uid: 'p2', title: '故事推进', content: '## Phase【故事推进】\n- 依据因果推动剧情。', disabled: false, role: 'system', position: 0, depth: 4, order: 100 },
        { uid: 'c_end', title: '结束思考', content: '<!-- END: THINKING -->', disabled: false, role: 'system', position: 0, depth: 4, order: 100 },
        { uid: 'off_p', title: '停用分块条目', content: '## Phase【旧版】\n- 内容', disabled: false, role: 'system', position: 0, depth: 4, order: 100 },
    ];
    const groupConfig = {
        groups: [
            { id: 'g_rule', name: '创作要求', enabled: true },
            { id: 'g_cot', name: '思维链', enabled: true },
            { id: 'g_off', name: '旧版停用', enabled: false },
        ],
        assignments: {
            r1: 'g_rule',
            ban: 'g_rule',
            c_start: 'g_cot',
            p1: 'g_cot',
            p2: 'g_cot',
            c_end: 'g_cot',
            off_p: 'g_off',
        },
    };
    const ctx = extractActiveTargetContext({ kind: 'preset', name: '示例预设', items, groupConfig });
    assert.equal(ctx.activeCount, 6);
    assert.equal(ctx.inactiveCount, 1);
    assert.equal(ctx.cotStructure.type, 'phase_modular');
    assert.equal(ctx.cotStructure.groupId, 'g_cot');
    assert.equal(ctx.cotStructure.activeCount, 2);
    assert.equal(ctx.cotStructure.endUid, 'c_end');
    assert.ok(ctx.styleProfile.sampleBanTerms.includes('深渊'));
    assert.equal(ctx.wrapperInfo.unclosedBlockOpeners.length, 0);
});

test('extractActiveTargetContext detects monolithic numbered CoT and analyzeLocalAudit flags variable typos', () => {
    const items = [
        { uid: 'u1', title: '主思路', content: '<thinking>\n1. 审视当前冲突。\n2. 核对角色信息边界。\n3. 确定落笔方向。\n</thinking>', disabled: false, role: 'system' },
        { uid: 'u2', title: '变量写入', content: '{{setvar::moodScore::10}}', disabled: false, role: 'system' },
        { uid: 'u3', title: '变量误读', content: '当前心情：{{getvar::moodScor}} / {{getvar::hiddenState}}', disabled: false, role: 'system' },
        { uid: 'u4', title: '已关分支', content: '{{setvar::hiddenState::1}} <unclosed>', disabled: true, role: 'system' },
    ];
    const ctx = extractActiveTargetContext({ kind: 'preset', name: '单条预设', items, groupConfig: null });
    assert.equal(ctx.cotStructure.type, 'monolithic_numbered');
    assert.equal(ctx.cotStructure.wrapperTag, 'thinking');
    assert.equal(ctx.cotStructure.stepsCount, 3);

    const audit = analyzeLocalAudit({ kind: 'preset', name: '单条预设', items, groupConfig: null });
    assert.equal(audit.disabledSyntaxCount, 1, 'syntax errors in disabled entries stay separated');
    assert.equal(audit.variableAudit.undefinedReads.length, 2);
    assert.ok(audit.variableAudit.similarNameHints.some((h) => h.readName === 'moodScor' && h.suggestedWriteName === 'moodScore'));
    assert.ok(audit.variableAudit.undefinedReads.some((r) => r.name === 'hiddenState' && r.definedInDisabled === true));
});

test('prompt builders generate lean prompts and parseStitchAiResponse normalizes JSON safely', () => {
    const targetContext = extractActiveTargetContext({
        kind: 'worldbook',
        name: '测试世界书',
        items: [{ uid: '1', title: '基础规则', content: '- 保持人设。', constant: true }],
    });
    const placement = buildStitchPlacementPrompt({
        targetContext,
        candidateEntries: [{ uid: 'x', title: '新规则', content: '补充规则' }],
    });
    assert.match(placement.systemPrompt, /actions/);
    assert.match(placement.userPrompt, /新规则/);

    const cotPrompt = buildCotAdaptPrompt({
        targetContext,
        sourceEntries: [{ uid: 'x', title: '思考条', content: '思考逻辑' }],
    });
    assert.match(cotPrompt.userPrompt, /待适配的来源条目/);

    const writePrompt = buildWriteEntryPrompt({
        targetContext,
        category: 'rule',
        requirement: '避免人物抢话',
        preferDisableOriginal: true,
    });
    assert.match(writePrompt.systemPrompt, /关旧开新/);
    assert.match(writePrompt.userPrompt, /避免人物抢话/);

    const auditPrompt = buildAuditRepairPrompt({
        targetContext,
        selectedIssues: [{ severity: 'error', uid: '1', title: '基础规则', message: '未闭合：<rule>' }],
        affectedEntries: targetContext.allEntries,
    });
    assert.match(auditPrompt.userPrompt, /未闭合：<rule>/);

    const parsed = parseStitchAiResponse('这是建议：\n```json\n{"summary":"新增 1 条规则","actions":[{"type":"create","title":"防抢话","content":"- 不代写对话。","insertAfterUid":"1","disableOriginalUid":"1","depth":3}]}\n```');
    assert.equal(parsed.ok, true);
    assert.equal(parsed.summary, '新增 1 条规则');
    assert.equal(parsed.actions[0].type, 'create');
    assert.equal(parsed.actions[0].disableOriginalUid, '1');
    assert.equal(parsed.actions[0].depth, 3);

    assert.equal(parseStitchAiResponse('完全不是 JSON 的废话').ok, false);
});
