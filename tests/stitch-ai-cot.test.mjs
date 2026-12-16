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
    assert.match(phaseText, /^识别到思维链：分组「思维链」 · 已生效 4 个条目/);
    assert.match(phaseText, /格式示例：「##语言净化」/);
    assert.match(phaseText, /沿用「##」作为思考条目的开头/);
    assert.match(phaseText, /「##要缝合条目的标题」/);
    assert.equal(phaseText.split('\n').length, 3, 'phase structure hint is split into location, format and stitch method lines');

    assert.equal(resolveCotMarker(phase), '##');
    assert.equal(resolveCotMarker({ phaseStyle: '<step>' }), '<step>');
    assert.equal(resolveCotMarker({ phaseStyle: 'Phase 2 - emotion' }), 'Phase 2');

    const xml = describeCotStructure({ type: 'phase_modular', phaseStyle: '<step>', activeCount: 3 });
    assert.match(xml, /按顺序排列/);
    assert.match(xml, /沿用「<step>」作为思考条目的开头/);

    const noMarker = describeCotStructure({ type: 'phase_modular', phaseStyle: '', activeCount: 2 });
    assert.match(noMarker, /沿用示例里的起始写法/);

    const assembled = describeCotStructure({ type: 'var_assembled', mainTitle: '思维总纲', wrapperTag: 'think', activeCount: 5 });
    assert.match(assembled, /变量装配式/);
    assert.match(assembled, /主模板「思维总纲」/);
    assert.match(assembled, /已装配 5 个槽位/);
    assert.match(assembled, /\n缝合方式：/);

    const mono = describeCotStructure({ type: 'monolithic_numbered', mainTitle: '思考流程', stepsCount: 6 });
    assert.match(mono, /单条模板「思考流程」/);
    assert.match(mono, /内含 6 条编号项/);
    assert.match(mono, /不要另建独立条目/);
    assert.match(mono, /\n格式：/);
    assert.match(mono, /\n缝合方式：/);

    // A single block inside a 思维链 group: name the group, the wrapper and the closing anchor.
    const block = describeCotStructure({
        type: 'monolithic_numbered',
        groupName: '思维链',
        groupActive: 2,
        groupTotal: 8,
        mainTitle: '思路 3.0',
        wrapperTag: 'nihilpop',
        closeLine: '好了，我进门了。',
        stepsCount: 9,
    });
    assert.match(block, /分组「思维链」里的单条模板「思路 3.0」/);
    assert.match(block, /该组已生效 2\/8 条/);
    assert.match(block, /用 <nihilpop>…<\/nihilpop> 包住/);
    assert.match(block, /收尾句「好了，我进门了。」/);
    assert.match(block, /收尾句之前/);

    const groupOnly = describeCotStructure({ type: 'cot_group', groupName: '思维链', activeCount: 3, totalCount: 6 });
    assert.match(groupOnly, /看起来是思维链所在/);
    assert.match(groupOnly, /没认出固定格式/);

    assert.equal(
        describeCotStructure(null),
        '未识别到固定思维链。会先看已生效条目放在哪儿，再决定并进现有条目还是新建一条。',
    );
});
