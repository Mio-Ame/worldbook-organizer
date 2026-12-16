import assert from 'node:assert/strict';
import test from 'node:test';

import { computeDetailedLineDiff } from '../src/core/stitch-diff.js';

test('long Chinese paragraph keeps unchanged sentences as same segments when char matrix exceeds budget', () => {
    const opening = '清晨的风从山谷里吹来，街道上的人慢慢醒来，远处的钟声还带着一点潮湿的回响。';
    const changedA = '那幅画上的蓝天可辨认，云朵的边缘带着温暖的金色。';
    const middleA = '她把旧书摊在窗边，阳光停在书页上，字迹像被时间轻轻擦亮。';
    const middleB = '院子里的树叶偶尔落下，一只灰猫从墙头跳过去，没惊动任何人。';
    const middleC = '厨房的水壶轻轻响着，蒸汽爬上玻璃窗，桌边的钟摆一下一下摇。';
    const middleD = '巷口的杂货铺刚开门，木门上的铜铃响了两声，店主把招牌擦得发亮。';
    const middleE = '河面有细小的波纹，渡船靠着岸边的木桩，一只白鸟停在船头休息。';
    const middleF = '孩子们在石阶上数着影子，远方的云慢慢压低，天色比刚才柔和了一些。';
    const middleG = '街角的理发店换了新灯箱，老板把椅子摆回原处，收音机里放着旧歌。';
    const middleH = '午后的光线穿过纱帘，桌上的纸页被风翻起，停在写了笔记的那一页。';
    const middleI = '楼下有人推着自行车经过，车铃响过之后，整条巷子又安静了下来。';
    const tailA = '到了傍晚，卖花的人推着车经过石板路，花瓣洒在台阶上，香气跟着风走远。';
    const tailB = '夜里屋檐滴着雨，屋内的灯还亮着，桌上那杯茶慢慢凉了，故事也还没有讲完。';
    const left = opening + changedA + middleA + middleB + middleC + middleD + middleE + middleF + middleG + middleH + middleI + tailA + tailB;
    const inserted = '新插的第一句说明天气正在转凉。新插的第二句让主角推门离开。';
    const right = opening + changedA.replace('可辨认', '鲜明') + middleA + middleB + middleC + middleD + middleE + middleF + middleG + middleH + middleI + inserted + tailA + tailB;
    assert.ok(left.length >= 400, `fixture must be a long paragraph, got ${left.length}`);
    assert.ok(left.length * right.length > 60000, 'fixture must exceed the per-line character matrix budget');

    const started = performance.now();
    const diff = computeDetailedLineDiff(left, right);
    const elapsed = performance.now() - started;
    const del = diff.find((item) => item.type === 'del');
    const add = diff.find((item) => item.type === 'add');
    assert.ok(del?.pairedModified && add?.pairedModified, 'long modified lines keep refined inline segments');
    assert.ok(Array.isArray(del.segments) && Array.isArray(add.segments));
    const sameLeft = del.segments.filter((s) => s.type === 'same').map((s) => s.text).join('');
    const sameRight = add.segments.filter((s) => s.type === 'same').map((s) => s.text).join('');
    for (const unchanged of [opening, middleA, middleB, middleC, middleD, middleE, middleF, middleG, middleH, middleI, tailA, tailB]) {
        assert.ok(sameLeft.includes(unchanged), 'left keeps unchanged sentence as same');
        assert.ok(sameRight.includes(unchanged), 'right keeps unchanged sentence as same');
    }
    assert.equal(sameLeft.includes('可辨认'), false, 'changed word is not marked same');
    assert.equal(sameRight.includes('鲜明'), false, 'new word is not marked same');
    assert.equal(sameLeft.includes('新插的第一句'), false, 'inserted sentence is not marked same on left');
    assert.equal(sameRight.includes('新插的第一句'), false, 'inserted sentence is a real addition');
    const leftChanged = del.segments.filter((s) => s.type === 'del').map((s) => s.text).join('');
    const rightChanged = add.segments.filter((s) => s.type === 'add').map((s) => s.text).join('');
    assert.match(leftChanged, /可辨认/);
    assert.match(rightChanged, /鲜明/);
    assert.match(rightChanged, /新插的第一句说明天气正在转凉/);
    assert.ok(leftChanged.length < 40, `local edit should not paint the whole paragraph, got ${leftChanged.length} chars`);
    assert.ok(elapsed < 500, `two-stage diff should stay fast, got ${elapsed.toFixed(1)}ms`);
});

test('one-to-two line hunk keeps a moved original sentence inside a comment wrapper as same', () => {
    const left = '前一保留。\n原标题。\n后一保留。';
    const right = '前一保留。\n短标题\n<!-- 原标题。 -->\n后一保留。';
    const diff = computeDetailedLineDiff(left, right);
    const deleted = diff.find((item) => item.type === 'del');
    const added = diff.filter((item) => item.type === 'add');
    assert.equal(deleted?.text, '原标题。');
    assert.equal(added.length, 2, 'the del block is paired with a two-line add block');
    const deletedSegments = deleted.segments || [];
    const deletedSame = deletedSegments.filter((s) => s.type === 'same').map((s) => s.text).join('');
    const deletedChanged = deletedSegments.filter((s) => s.type === 'del').map((s) => s.text).join('');
    assert.equal(deletedSame, '原标题。');
    assert.equal(deletedChanged, '', 'moved original sentence needs no deletion highlight');

    const titleAdd = added.find((item) => item.text === '短标题');
    const commentAdd = added.find((item) => item.text.startsWith('<!--'));
    assert.ok(titleAdd && commentAdd, 'new title line and wrapped original line both exist');
    assert.equal((titleAdd.segments || []).some((s) => s.type === 'same'), false);
    const commentSegments = commentAdd.segments || [];
    const commentSame = commentSegments.filter((s) => s.type === 'same').map((s) => s.text).join('');
    const commentChanged = commentSegments.filter((s) => s.type === 'add').map((s) => s.text).join('');
    assert.match(commentSame, /原标题。/);
    assert.match(commentChanged, /<!--/);
    assert.match(commentChanged, /-->/);
    assert.equal(commentChanged.includes('原标题。'), false, 'original sentence stays unhighlighted inside the marker additions');
});
