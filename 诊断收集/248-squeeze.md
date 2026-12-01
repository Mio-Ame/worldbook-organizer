# 248-squeeze：内容底线 / 第三方框 / 折叠隔离 / 切视图重算 / 滚动记忆（v2.35.248）

## S1 内容底线
- 手机与桌面：`px = min(CAP, max(公式, contentH + 2))`；
- 手机写完先按容器夹取，再用 `contentH+2` 抬回（内容 ≤ CAP 时）；
- 诊断 `contentFloor` 写入 dataset；`px >= contentH+2`。

## S2 第三方 bar 不被压扁
- `.wbo-foreign-dd-bar { flex:0 0 auto; min-height:32px }`；
- 插入后读 `barH`，`<28` 时强制 `min-height:32px` 并重算 `boxH`，剩余高度给 `-options`。

## S3 第三方标题可折叠 + 全部切回
- 分组头 `role=button`，点击切换 `state.collapsed`，行加 `wbo-foreign-pill-hidden`，头加 `wbo-foreign-collapsed`；
- 点「全部」清空 collapsed 并恢复所有行；两者互不覆盖。

## S4 第三方框高
- `boxH = min(CAP, N×rowH + barH + 标题行数×headH)`，`N=6`；
- `-options flex:1 1 auto; min-height:0` 取剩余滚动；
- 诊断 `barH/boxH/optionsH`，下一帧回读。

## S5 全局块按视图隔离
- 渲染键：`__globals__@<activePill>`（全局胶囊本身仍用 `__globals__`）；
- 其它视图默认折叠，用户在该视图展开后才保存 `false`；
- 点击写同一个键，不污染其它视图。

## S6 切胶囊高度滞后
- 高度签名加入 `activePillId`；
- 切胶囊先 `renderList()`，末尾 `applyPickerListCap`；
- `|px - clientHeight| > 2` 记 `capStaleRecomputed=1` 并下一帧补算。

## S7 滚动记忆
- 键 = `activePillId`（全部/每个分组/已收藏/全局各一份）；
- 滚动 150ms 去抖保存，`closePicker` flush；
- 渲染完成后 rAF 恢复，按 `scrollHeight-clientHeight` 夹取，越界只夹取不归零；
- 诊断 `scrollMemory{key,saved,applied,clamped}`。

## S8 展开块识别
- 展开块从全部 `.wbo-mp-sec` 中取有 `.wbo-mp-row` 的最后一个，包含全局/已收藏/普通组；
- `barsAbove/bookCount` 按实际块；`px` 两分支都抬到 `contentH+2`；
- 诊断 `cap.expandedBlock` 与 env `block=`。

## 测试
- 单测 **256/256**
- E2E **140/140**（S1 后旧的“正好七行”改为 ≥7；S1 内容底线使组视图可超过 N 行，这是 §0 R1 补充）
- 版本 **2.35.248**，只推 dev。

## S9-S11
- S9�����������ⰴ orderedSections ����δ������󣩣�һ��ֻ��һ������� headsOrder/duplicateHeads��
- S10���ֻ���ȫ�����ָ��ϸ� rowH��6+3�����ݵ���ֻ���� isolated/collapsed��
- S11�������� min-height:36px��height:auto��max-height:none����ֹ�̶��߶Ȳ��С�

