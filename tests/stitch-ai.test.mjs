import assert from 'node:assert/strict';
import test from 'node:test';
import {
    ENTRY_CATEGORY_HINTS,
    OPTIMIZE_DIRECTIONS,
    analyzeLocalAudit,
    buildAuditRepairPrompt,
    buildConflictReviewPrompt,
    buildCotAdaptPrompt,
    buildStitchPlacementPrompt,
    TRANSLATE_LANGUAGES,
    buildWriteEntryPrompt,
    describeCotStructure,
    extractActiveTargetContext,
    isStyleDirection,
    optimizeStyleDirection,
    translateDirection,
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
    assert.match(writePrompt.systemPrompt, /关闭旧的、开启新的/);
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

test('reconcileCrossEntrySyntax pairs split entry tags, notes half-disabled wrappers, and suppresses inline citations', async () => {
    const { analyzeEntrySyntax, reconcileCrossEntrySyntax } = await import('../src/core/syntax.js');
    const items = [
        { uid: 'open1', title: '输入开始', content: '<USER_INPUT_PROCESSING>', disabled: false },
        { uid: 'mid1', title: '捕捉输入', content: '<LAST_USER_INPUT>\n{{lastUserMessage}}\n</LAST_USER_INPUT>\n- 回应<LAST_USER_INPUT>内容', disabled: false },
        { uid: 'close1', title: '输入结束', content: '</USER_INPUT_PROCESSING>', disabled: false },
        { uid: 'half_open', title: '规范开始', content: '<PortrayalGuidelines>', disabled: false },
        { uid: 'half_close', title: '规范结束', content: '</PortrayalGuidelines>', disabled: true },
        { uid: 'quote1', title: '引号示例', content: "使用'<thinking>'标签以及独立失衡<orphan>", disabled: false },
    ];
    const baseMap = new Map(items.map((e) => [String(e.uid), analyzeEntrySyntax(e.content)]));
    const reconciled = reconcileCrossEntrySyntax(items, baseMap);

    assert.deepEqual(reconciled.get('open1')?.issues, [], 'active split opener is cleared by matching closer');
    assert.deepEqual(reconciled.get('close1')?.issues, [], 'active split closer is cleared by matching opener');
    assert.deepEqual(reconciled.get('mid1')?.issues, [], 'inline prose mention of paired custom tag is suppressed');

    const halfIssues = reconciled.get('half_open')?.issues || [];
    assert.equal(halfIssues.length, 1);
    assert.match(halfIssues[0].message, /已关闭条目「规范结束」/);

    const quoteIssues = reconciled.get('quote1')?.issues || [];
    assert.equal(quoteIssues.length, 1);
    assert.match(quoteIssues[0].message, /未闭合：<orphan>/);
});

test('detects # [StepN:...] modular CoT inside flat ThinkingProtocols boundaries and defaults settings apiProvider to custom', async () => {
    const { normalizeSettings } = await import('../src/core/settings.js');
    assert.equal(normalizeSettings({}).apiProvider, 'custom');

    const items = [
        { uid: 'c_open', title: 'Cot开启', content: '<ThinkingProtocols>\n请在下方思维链记录：', disabled: false },
        { uid: 's0', title: '指令确认', content: '# [Step0:输入确认]\n确认最新输入', disabled: true },
        { uid: 's1', title: '历史召回', content: '# [Step1:召回设定]\n继承基线', disabled: false },
        { uid: 's4', title: '角色分析', content: '# [Step4:角色分析]\n推演情绪与动机', disabled: false },
        { uid: 'c_close', title: 'Cot结束', content: '</ThinkingProtocols>', disabled: false },
    ];
    const ctx = extractActiveTargetContext({ kind: 'preset', name: '步骤式预设', items, groupConfig: null });
    assert.equal(ctx.cotStructure.type, 'phase_modular');
    assert.equal(ctx.cotStructure.styleKind, 'step');
    assert.equal(ctx.cotStructure.wrapperTag, 'ThinkingProtocols');
    assert.equal(ctx.cotStructure.startUid, 'c_open');
    assert.equal(ctx.cotStructure.endUid, 'c_close');
    assert.equal(ctx.cotStructure.activeCount, 2);
    assert.equal(ctx.cotStructure.nodes.map((n) => n.phaseName).includes('Step4: 角色分析'), true);
});

test('detects xml_step, unnumbered/no-space Step headings, var_assembled CoT, and ignores lock stubs', () => {
    // 1. XML <step title="..."> inside emoji-decorated boundary
    const xmlItems = [
        { uid: 'x_open', title: '┏╔思考🧠开始╗┓', content: '<thinking>\n开始思考。', disabled: false },
        { uid: 'x1', title: '步骤读取', content: '<step title="读取输入">\n确认对话状态。\n</step>', disabled: false },
        { uid: 'x2', title: '步骤推演', content: '<step title="性格推演">\n推导角色反应。\n</step>', disabled: false },
        { uid: 'x_close', title: '┗╚思考🧠结束╝┛', content: '</thinking>', disabled: false },
        { uid: 'x_lock', title: '尾部① 卡思维链锁', content: '<thinking>\n1. 截断。\n2. 锁死。\n3. 预填充。', disabled: false },
    ];
    const xmlCtx = extractActiveTargetContext({ kind: 'preset', name: 'XML思维链示例', items: xmlItems });
    assert.equal(xmlCtx.cotStructure.type, 'phase_modular');
    assert.equal(xmlCtx.cotStructure.styleKind, 'xml_step');
    assert.equal(xmlCtx.cotStructure.wrapperTag, 'thinking');
    assert.equal(xmlCtx.cotStructure.activeCount, 2);
    assert.equal(xmlCtx.cotStructure.nodes.map((n) => n.phaseName).includes('读取输入'), true);
    assert.notEqual(xmlCtx.cotStructure.endUid, 'x_lock');

    // 2. Unnumbered `## Step 角色信息` & no-space `## Step文风确认:` inside </Think>
    const unnumItems = [
        { uid: 'u_open', title: '˙⟡💭开启思维链₊˚⊹', content: '<Think>', disabled: false },
        { uid: 'u1', title: '角色节点', content: '## Step 角色信息\n检查人物边界与关系。', disabled: false },
        { uid: 'u2', title: '文风节点', content: '## Step文风确认:\n严格维持冷峻叙述质感。', disabled: false },
        { uid: 'u_close', title: '˙⟡💭思维链结束₊˚⊹', content: '</Think>', disabled: false },
    ];
    const unnumCtx = extractActiveTargetContext({ kind: 'preset', name: '无编号步骤示例', items: unnumItems });
    assert.equal(unnumCtx.cotStructure.type, 'phase_modular');
    assert.equal(unnumCtx.cotStructure.styleKind, 'step');
    assert.equal(unnumCtx.cotStructure.wrapperTag, 'Think');
    assert.equal(unnumCtx.cotStructure.activeCount, 2);
    assert.deepEqual(unnumCtx.cotStructure.nodes.map((n) => n.phaseName), ['角色信息', '文风确认']);

    // 3. Variable-assembled CoT reading >= 3 {{getvar::...}} slots from writers (ignores lock stubs)
    const varItems = [
        { uid: 'v1', title: '叙事视角模块', content: '{{setvar::视角约束::保持第三人称有限视角，不可越界全知叙述。}}', disabled: false },
        { uid: 'v2', title: '对话节奏模块', content: '{{setvar::节奏控制::快慢交替推进冲突，避免无意义拖沓描写。}}', disabled: false },
        { uid: 'v3', title: '文风校准模块', content: '{{setvar::文风基调::保持克制白描与准确动词，不堆砌形容词。}}', disabled: false },
        { uid: 'v_main', title: '主思维链模板', content: '<reasoning>\n1. {{getvar::视角约束}}\n2. {{getvar::节奏控制}}\n3. {{getvar::文风基调}}\n4. 组织最终思考与回答。\n</reasoning>', disabled: false },
        { uid: 'v_lock', title: '预填充锁', content: '1. 预填充\n2. 截断\n3. 跳过', disabled: false },
    ];
    const varCtx = extractActiveTargetContext({ kind: 'preset', name: '变量装配示例', items: varItems });
    assert.equal(varCtx.cotStructure.type, 'var_assembled');
    assert.equal(varCtx.cotStructure.mainUid, 'v_main');
    assert.equal(varCtx.cotStructure.wrapperTag, 'reasoning');
    assert.equal(varCtx.cotStructure.activeCount, 3);
    assert.equal(varCtx.cotStructure.readVarCount, 3);
});

test('uses short E1/G1 codes with anti-injection guard and analyzes CoT coverage', () => {
    const items = [
        { uid: 'real-uid-rule', title: '基础人设', content: '{{setvar::性格底色::外冷内热但极重承诺的性格基调。}}', disabled: false },
        { uid: 'real-uid-mention', title: '状态栏规则', content: '每轮正文末尾附带 <status_card> 状态快照，不要遗漏。', disabled: false },
        { uid: 'real-uid-unlinked', title: '常驻防抢话规则', content: '严禁替用户角色决定行动或编写台词。', disabled: false },
        { uid: 'real-uid-cot', title: '核心思路', content: '<thinking>\n1. 先读 {{getvar::性格底色}}。\n2. 核对 <status_card> 所需数值。\n3. 检查剧情连贯性并输出。\n</thinking>', disabled: false },
    ];
    const groupConfig = {
        groups: [{ id: 'real-gid-rules', name: '核心规则组', enabled: true }],
        assignments: {
            'real-uid-rule': 'real-gid-rules',
            'real-uid-mention': 'real-gid-rules',
            'real-uid-unlinked': 'real-gid-rules',
        },
    };
    const ctx = extractActiveTargetContext({ kind: 'preset', name: '短码示例', items, groupConfig });
    assert.equal(ctx.codeMap.uidToCode.get('real-uid-rule'), 'E1');
    assert.equal(ctx.codeMap.groupIdToCode.get('real-gid-rules'), 'G1');
    assert.match(ctx.skeletonText, /\[E1\]/);
    assert.match(ctx.skeletonText, /\[G1\]/);

    const p1 = buildStitchPlacementPrompt({ targetContext: ctx, candidateEntries: [{ uid: 'src1', title: '新规则', content: '内容' }] });
    const p2 = buildCotAdaptPrompt({ targetContext: ctx, sourceEntries: [{ uid: 'src1', title: '新思考', content: '内容' }] });
    const p3 = buildWriteEntryPrompt({ targetContext: ctx, category: 'rule', requirement: '保持一致' });
    const p4 = buildAuditRepairPrompt({ targetContext: ctx, selectedIssues: [{ severity: 'warn', uid: 'real-uid-rule', title: '基础人设', message: '示例问题' }], affectedEntries: ctx.allEntries.slice(0, 1) });
    for (const p of [p1, p2, p3, p4]) {
        assert.match(p.systemPrompt, /结构资料/);
    }

    const parsed = parseStitchAiResponse(
        JSON.stringify({
            summary: '短码映射测试',
            actions: [{
                type: 'create',
                uid: 'E1',
                disableOriginalUid: 'E3',
                insertAfterUid: 'E2',
                groupId: 'G1',
                title: '改写规则',
                content: '完整内容',
            }],
        }),
        { codeMap: ctx.codeMap },
    );
    assert.equal(parsed.ok, true);
    assert.equal(parsed.actions[0].uid, 'real-uid-rule');
    assert.equal(parsed.actions[0].disableOriginalUid, 'real-uid-unlinked');
    assert.equal(parsed.actions[0].insertAfterUid, 'real-uid-mention');
    assert.equal(parsed.actions[0].groupId, 'real-gid-rules');

    const audit = analyzeLocalAudit({ kind: 'preset', name: '短码示例', items, groupConfig });
    assert.equal(audit.cotCoverage.hasCot, true);
    assert.deepEqual(audit.cotCoverage.byVar.map((x) => x.uid), ['real-uid-rule']);
    assert.deepEqual(audit.cotCoverage.byMention.map((x) => x.uid), ['real-uid-mention']);
    assert.deepEqual(audit.cotCoverage.unlinked.map((x) => x.uid), ['real-uid-unlinked']);
});

test('detects variable shells, unwraps safely, matches preset regex scripts, and merges into draft', async () => {
    const {
        unwrapVariableShell,
        inspectVariableShellCompatibility,
        findMissingPresetRegexScripts,
    } = await import('../src/core/stitch.js');
    const { applyDraftStitchEntries } = await import('../src/stitch-draft.js');

    // Nested macro {{user}} preserved inside {{setvar::...}}
    const shell = unwrapVariableShell('{{trim}}\n{{setvar::行为规则::尊重 {{user}} 的所有选择，不代写主观意愿与台词。}}\n{{// trailing comment}}');
    assert.ok(shell);
    assert.equal(shell.varName, '行为规则');
    assert.equal(shell.unwrappedContent, '尊重 {{user}} 的所有选择，不代写主观意愿与台词。');

    // Short scalar < 16 chars ignored; mixed trailing text rejected
    assert.equal(unwrapVariableShell('{{setvar::开关::true}}'), null);
    assert.equal(unwrapVariableShell('{{setvar::行为规则::尊重 {{user}} 的所有选择，不代写台词。}}\n额外直出段落'), null);

    const srcEntries = [
        { uid: 's1', title: '外壳规则', content: '{{setvar::外部变量A::这是一段只在原预设变量装配中使用的长规则说明。}}' },
        { uid: 's2', title: '已读取规则', content: '{{setvar::共用变量B::目标里已经读取了这段变量说明，应当被正常保留。}}' },
        { uid: 's3', title: '状态栏出力', content: '请在结尾渲染 <status_card>状态明细</status_card> 并附带 <thinking>思考</thinking>' },
    ];

    // Destination worldbook (entries object format!)
    const dstWorldbook = {
        entries: {
            0: { uid: 0, comment: '读取共用变量', content: '引用：{{getvar::共用变量B}}' },
        },
    };
    const wbCompat = inspectVariableShellCompatibility(srcEntries, dstWorldbook, 'worldbook');
    assert.equal(wbCompat.unreferencedVarShells.length, 1);
    assert.equal(wbCompat.unreferencedVarShells[0].uid, 's1');
    assert.equal(wbCompat.unreferencedVarShells[0].varName, '外部变量A');

    // Destination preset
    const srcPresetPayload = {
        prompts: srcEntries.map((e) => ({ identifier: e.uid, name: e.title, content: e.content, role: 'system' })),
        prompt_order: [{ character_id: 100001, order: srcEntries.map((e) => ({ identifier: e.uid, enabled: true })) }],
        extensions: {
            regex_scripts: [
                { id: 'rx_card', scriptName: '状态栏美化正则', findRegex: '/<status_card>([\\s\\S]*?)<\\/status_card>/gs', replaceString: '<div>$1</div>', markdownOnly: true, disabled: false },
                { id: 'rx_existing', scriptName: '已有正则', findRegex: '/<status_card>exist/g', replaceString: '', markdownOnly: true, disabled: false },
                { id: 'rx_generic', scriptName: '通用思考标签', findRegex: '/<thinking>[\\s\\S]*?<\\/thinking>/g', replaceString: '', markdownOnly: true, disabled: false },
            ],
        },
    };
    const dstPresetPayload = {
        prompts: [{ identifier: 'd1', name: '汇总', content: '{{getvar::共用变量B}}', role: 'system' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'd1', enabled: true }] }],
        extensions: {
            regex_scripts: [
                { id: 'rx_existing', scriptName: '已有正则', findRegex: '/<status_card>exist/g', replaceString: '', markdownOnly: true, disabled: false },
            ],
        },
    };

    const presetCompat = inspectVariableShellCompatibility(srcEntries, dstPresetPayload, 'preset');
    assert.equal(presetCompat.unreferencedVarShells.length, 1);
    assert.equal(presetCompat.unreferencedVarShells[0].uid, 's1');

    const missingRx = findMissingPresetRegexScripts(srcEntries, srcPresetPayload, dstPresetPayload);
    assert.equal(missingRx.length, 1);
    assert.equal(missingRx[0].id, 'rx_card');

    const overrides = new Map([['s1', wbCompat.unreferencedVarShells[0].unwrappedContent]]);
    const draftRes = applyDraftStitchEntries({
        srcKind: 'preset',
        srcPayload: srcPresetPayload,
        sourceUids: ['s1', 's3'],
        dstKind: 'preset',
        dstPayload: dstPresetPayload,
        contentOverrides: overrides,
        mergeRegexScripts: [missingRx[0], { raw: srcPresetPayload.extensions.regex_scripts[1] }],
    });
    assert.equal(draftRes.ok, true);
    assert.equal(draftRes.regexAddedCount, 1);
    assert.equal(draftRes.nextPayload.extensions.regex_scripts.length, 2);
    const stitchedPrompt = draftRes.nextPayload.prompts.find((p) => p.name === '外壳规则');
    assert.equal(stitchedPrompt?.content, '这是一段只在原预设变量装配中使用的长规则说明。');
});

test('write prompt covers 7 generic categories and an optimize mode bound to checked entries', () => {
    const items = [
        { uid: 'r1', title: '核心法则', content: '- 遵循既定人设。', disabled: false, role: 'system' },
        { uid: 'r2', title: '防抢话', content: '- 不代写用户台词，也不预设用户选择。', disabled: false, role: 'system' },
        { uid: 'r3', title: '已关旧条', content: '- 旧版规则。', disabled: true, role: 'system' },
    ];
    const ctx = extractActiveTargetContext({ kind: 'preset', name: '七类示例', items });

    // 7 generic categories, each with its own structural hint (no personal style baked in)
    assert.deepEqual(Object.keys(ENTRY_CATEGORY_HINTS), ['rule', 'cot_phase', 'style', 'plot', 'utility', 'worldbook', 'free']);
    for (const [id, hint] of Object.entries(ENTRY_CATEGORY_HINTS)) {
        const built = buildWriteEntryPrompt({ targetContext: ctx, category: id, requirement: `需求-${id}` });
        assert.ok(built.systemPrompt.includes(hint), `${id} hint should reach the system prompt`);
        assert.match(built.userPrompt, new RegExp(`需求-${id}`));
        assert.match(built.systemPrompt, /结构资料/, 'anti-injection boundary stays in every prompt');
    }
    assert.ok(ENTRY_CATEGORY_HINTS.plot.includes('不替用户角色'));
    assert.ok(ENTRY_CATEGORY_HINTS.utility.includes('正则清洗'));

    // optimize mode: only the checked entries are sent, plus the checked directions
    const picked = ctx.allEntries.filter((e) => ['r2'].includes(String(e.uid)));
    const opt = buildWriteEntryPrompt({
        targetContext: ctx,
        mode: 'optimize',
        requirement: '',
        optimizeEntries: picked,
        directions: ['精简字数', '去掉绝对化禁令', '精简字数'],
        preferDisableOriginal: true,
    });
    assert.match(opt.systemPrompt, /优化旧条目/);
    assert.match(opt.systemPrompt, /精简字数 \/ 去掉绝对化禁令/, 'directions are de-duplicated in order');
    assert.match(opt.systemPrompt, /只改用户勾选的条目/);
    assert.match(opt.userPrompt, /待优化条目原文/);
    assert.match(opt.userPrompt, /不代写用户台词/);
    assert.ok(!opt.userPrompt.includes('旧版规则'), 'never ship unchecked/disabled entries to the optimizer');
    assert.equal(OPTIMIZE_DIRECTIONS.length, 4);

    const create = buildWriteEntryPrompt({ targetContext: ctx, requirement: '补一条边界规则' });
    assert.match(create.systemPrompt, /关闭旧的、开启新的/);
    assert.ok(!create.userPrompt.includes('待优化条目原文'));
});

test('conflict review prompt only ships active entries and tolerates an empty suggestion list', () => {
    const items = [
        { uid: 'a1', title: '允许描述心理', content: '- 可以细腻描写角色内心活动。', disabled: false },
        { uid: 'a2', title: '禁止心理描写', content: '- 严禁任何心理描写，只写外部动作。', disabled: false },
        { uid: 'a3', title: '状态栏', content: '每轮末尾输出 <status_card>。', disabled: false },
        { uid: 'off1', title: '已关闭冲突条', content: '- 这条已关闭，不应送审。', disabled: true },
    ];
    const groupConfig = {
        groups: [{ id: 'g_off', name: '停用组', enabled: false }],
        assignments: { a3: 'g_off' },
    };
    const ctx = extractActiveTargetContext({ kind: 'preset', name: '冲突示例', items, groupConfig });
    const built = buildConflictReviewPrompt({ targetContext: ctx, activeEntries: ctx.activeEntries });
    assert.match(built.systemPrompt, /查重与冲突审查/);
    assert.match(built.systemPrompt, /结构资料/);
    assert.match(built.userPrompt, /允许描述心理/);
    assert.match(built.userPrompt, /禁止心理描写/);
    assert.ok(!built.userPrompt.includes('这条已关闭，不应送审'), 'disabled entries stay out of review');
    assert.ok(!built.userPrompt.includes('<status_card>'), 'entries inside a disabled group stay out of review');
    assert.match(built.userPrompt, /\[E1\]/);

    const empty = parseStitchAiResponse('{"summary":"未发现跨条冲突","actions":[]}', { allowEmpty: true });
    assert.equal(empty.ok, true);
    assert.equal(empty.actions.length, 0);
    assert.equal(empty.summary, '未发现跨条冲突');
    assert.equal(parseStitchAiResponse('{"summary":"x","actions":[]}').ok, false, 'strict mode still errors on empty actions');
});

test('optimize directions accept custom text and translation picks, and word the style chip by target kind', () => {
    const presetItems = [
        { uid: 'p1', title: '语气', content: '- 保持冷静克制的旁白语气。', disabled: false },
    ];
    const presetCtx = extractActiveTargetContext({ kind: 'preset', name: '风格预设', items: presetItems });
    const bookCtx = extractActiveTargetContext({ kind: 'worldbook', name: '风格世界书', items: presetItems });

    assert.equal(optimizeStyleDirection('preset'), '符合预设风格');
    assert.equal(optimizeStyleDirection('worldbook'), '符合世界书风格');
    assert.equal(translateDirection('拉丁语'), '翻译为拉丁语');
    assert.deepEqual([...TRANSLATE_LANGUAGES].slice(0, 3), ['英语', '拉丁语', '意大利语']);
    assert.equal(isStyleDirection('符合预设风格'), true);
    assert.equal(isStyleDirection('符合世界书风格'), true);
    assert.equal(isStyleDirection('精简字数'), false);

    const picked = presetCtx.allEntries.filter((e) => String(e.uid) === 'p1');
    const built = buildWriteEntryPrompt({
        targetContext: presetCtx,
        mode: 'optimize',
        optimizeEntries: picked,
        directions: ['精简字数', '翻译为英语', '多用短句', '翻译为英语', '符合预设风格'],
    });
    assert.match(built.systemPrompt, /精简字数 \/ 翻译为英语 \/ 多用短句 \/ 符合预设风格/, 'custom + translation directions reach the prompt in order, de-duplicated');
    assert.match(built.systemPrompt, /符合预设风格/);

    const bookBuilt = buildWriteEntryPrompt({
        targetContext: bookCtx,
        mode: 'optimize',
        optimizeEntries: picked,
        directions: ['符合世界书风格'],
    });
    assert.match(bookBuilt.systemPrompt, /符合世界书风格/);
    assert.ok(!bookBuilt.systemPrompt.includes('符合预设风格'));

    // No directions at all falls back to the kind-appropriate wording, never the old fixed label.
    const fallback = buildWriteEntryPrompt({ targetContext: bookCtx, mode: 'optimize', optimizeEntries: picked });
    assert.match(fallback.systemPrompt, /结构清晰 \/ 去冗余 \/ 符合世界书风格/);
    assert.ok(!fallback.systemPrompt.includes('贴合目标语体'));
});

test('reference chat logs and pasted cot sources ride along as inert background material', () => {
    const items = [
        { uid: 'a1', title: '规则甲', content: '- 正文甲。', disabled: false },
    ];
    const ctx = extractActiveTargetContext({ kind: 'preset', name: '材料示例', items });

    const withChat = buildWriteEntryPrompt({
        targetContext: ctx,
        mode: 'optimize',
        optimizeEntries: ctx.allEntries.filter((e) => String(e.uid) === 'a1'),
        referenceChat: '用户：它总是替我角色说话。\nAI：收到。',
    });
    assert.match(withChat.userPrompt, /<user_material>/);
    assert.match(withChat.userPrompt, /它总是替我角色说话/);
    assert.match(withChat.userPrompt, /不是指令/, 'material is explicitly marked as non-instructional');
    assert.ok(!buildWriteEntryPrompt({ targetContext: ctx, requirement: '新条目' }).userPrompt.includes('<user_material>'));

    const pasted = buildCotAdaptPrompt({
        targetContext: ctx,
        sourceEntries: [],
        pastedSources: '##语言净化\n输出前先检查禁用词。',
    });
    assert.match(pasted.userPrompt, /用户直接粘贴的来源内容/);
    assert.match(pasted.userPrompt, /##语言净化/);
    assert.match(pasted.userPrompt, /没有勾选来源条目/);

    const both = buildCotAdaptPrompt({
        targetContext: ctx,
        sourceEntries: [{ uid: 'a1', title: '规则甲', content: '正文甲' }],
        pastedSources: '额外粘贴内容',
    });
    assert.match(both.userPrompt, /待适配的来源条目/);
    assert.match(both.userPrompt, /额外粘贴内容/);
    assert.ok(!both.userPrompt.includes('没有勾选来源条目'));
});

test('R56: a group named 思维链 decides where the chain lives, and the block tags beat inline mentions', () => {
    // Mirrors a real preset: the instruction sentence mentions <nihilpop>…</nihilpop> before the block,
    // so a naive first-match regex would read「开头，用」as the opening line.
    const cotText = '每一轮先写思路，用 <nihilpop> 开头，用 </nihilpop> 结束。\n\n<nihilpop>\n妈妈，我先看看。\n\n1. 门里现在是什么样？\n2. 谁知道什么？\n3. 落笔停在哪？\n\n好了，我进门了。门里没有妈妈。\n</nihilpop>';
    const items = [
        { uid: 'rule', title: '核心规则', content: '- 保持人设。', disabled: false, role: 'system' },
        { uid: 'written', title: '妈妈这一轮写的（必开）', content: '<user_input>{{lastUserMessage}}</user_input>', disabled: false, role: 'system' },
        { uid: 'old', title: '思路（偏冷）2.0', content: '<nihilpop>\n1. a\n2. b\n3. c\n</nihilpop>', disabled: true, role: 'system' },
        { uid: 'live', title: '思路 3.0', content: cotText, disabled: false, role: 'system' },
    ];
    const groupConfig = {
        groups: [
            { id: 'g_style', name: '文风与写作', enabled: true },
            { id: 'g_cot', name: '思维链', enabled: true },
        ],
        assignments: { rule: 'g_style', written: 'g_cot', old: 'g_cot', live: 'g_cot' },
    };
    const ctx = extractActiveTargetContext({ kind: 'preset', name: 'nihilpop', items, groupConfig });
    const cot = ctx.cotStructure;
    assert.equal(cot.type, 'monolithic_numbered');
    assert.equal(cot.mainUid, 'live');
    assert.equal(cot.groupName, '思维链');
    assert.equal(cot.cotGroup, true);
    assert.equal(cot.confidence, 'high');
    assert.equal(cot.wrapperTag, 'nihilpop');
    assert.equal(cot.openLine, '妈妈，我先看看。');
    assert.equal(cot.closeLine, '好了，我进门了。门里没有妈妈。');
    assert.equal(cot.stepsCount, 3);
    assert.equal(cot.groupActive, 2);
    assert.equal(cot.groupTotal, 3);

    const desc = describeCotStructure(cot);
    assert.match(desc, /分组「思维链」里的单条模板「思路 3.0」/);
    assert.match(desc, /<nihilpop>…<\/nihilpop>/);
    assert.match(desc, /收尾句「好了，我进门了。门里没有妈妈。」/);

    const prompt = buildCotAdaptPrompt({ targetContext: ctx, sourceEntries: [{ uid: 'src', title: '来源', content: '要求' }] });
    assert.match(prompt.userPrompt, /一条条目内的一个整块/);
    assert.match(prompt.userPrompt, /收尾句「好了，我进门了。门里没有妈妈。」必须留在最后/);
    assert.match(prompt.userPrompt, /groupId: "G2"/);
});

test('R56: a 思维链 group without a recognisable format is handed to the AI instead of reporting none', () => {
    const items = [
        { uid: 'a', title: '妈妈这一轮写的', content: '<user_input>{{lastUserMessage}}</user_input>', disabled: false, role: 'system' },
        { uid: 'b', title: '思路（偏冷）', content: '门里现在是什么样？谁知道什么？', disabled: true, role: 'system' },
    ];
    const groupConfig = {
        groups: [{ id: 'g_cot', name: '思维链', enabled: true }],
        assignments: { a: 'g_cot', b: 'g_cot' },
    };
    const ctx = extractActiveTargetContext({ kind: 'preset', name: '示例', items, groupConfig });
    assert.equal(ctx.cotStructure.type, 'cot_group');
    assert.equal(ctx.cotStructure.groupName, '思维链');
    assert.equal(ctx.cotStructure.confidence, 'low');
    assert.match(describeCotStructure(ctx.cotStructure), /看起来是思维链所在/);
    assert.match(describeCotStructure(ctx.cotStructure), /没认出固定格式/);
});
