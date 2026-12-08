import assert from 'node:assert/strict';
import test from 'node:test';
import {
    describeCotStructure,
    resolveCotMarker,
} from '../src/core/stitch-ai.js';

test('cot structure summary names the group, the example format and the marker to keep', () => {
    const phase = {
        type: 'phase_modular',
        groupName: '思维链',
        phaseStyle: '##语言净化',
        activeCount: 4,
    };
    const phaseText = describeCotStructure(phase);
    assert.match(phaseText, /^识别到思维链：分组「思维链」，已生效 4 个节点/);
    assert.match(phaseText, /内容格式示例「##语言净化」/);
    assert.match(phaseText, /沿用「##」作为思考节点的起始/);
    assert.match(phaseText, /「##要缝合条目的标题」/);

    assert.equal(resolveCotMarker(phase), '##');
    assert.equal(resolveCotMarker({ phaseStyle: '<step>' }), '<step>');
    assert.equal(resolveCotMarker({ phaseStyle: 'Phase 2 - emotion' }), 'Phase 2');

    const xml = describeCotStructure({ type: 'phase_modular', phaseStyle: '<step>', activeCount: 3 });
    assert.match(xml, /按顺序排列/);
    assert.match(xml, /沿用「<step>」作为思考节点的起始/);

    const noMarker = describeCotStructure({ type: 'phase_modular', phaseStyle: '', activeCount: 2 });
    assert.match(noMarker, /沿用示例里的起始写法/);

    const assembled = describeCotStructure({ type: 'var_assembled', mainTitle: '思维总纲', wrapperTag: 'think', activeCount: 5 });
    assert.match(assembled, /变量装配式/);
    assert.match(assembled, /主模板「思维总纲」/);
    assert.match(assembled, /已装配 5 个槽位/);

    const mono = describeCotStructure({ type: 'monolithic_numbered', mainTitle: '思考流程', stepsCount: 6 });
    assert.match(mono, /单条编号式「思考流程」，共 6 步/);

    assert.equal(
        describeCotStructure(null),
        '未识别到固定思维链。会先看已生效条目放在哪儿，再决定并进现有条目还是新建一条。',
    );
});
