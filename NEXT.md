# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.474）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.474**。

## 本轮完成
- P1-9（管理分组部分）：`renderList` 重绘前保存/恢复 `listEl.scrollTop`；全选改为原地更新 checkbox、`is-selected` 与底部选择 UI，不再重建列表。
- P1-10（剩余部分）：`.weg-modal` / `.weg-floating-menu` 接入 `--wbo-panel-font`、`-webkit-text-size-adjust: 100%`、非输入区禁选字；输入/textarea/select 保留可选字。
- 已累计完成新 2.35.466：P0-1/P0-2/P0-3、P1-1/P1-2/P1-3/P1-4/P1-5/P1-6、P1-9 管理分组部分、P1-10 主体；旧审计 P2-8/P2-9 已清零。

## 仍未完成
- P0-4 收藏浮层/撤回条脱离全量重绘。
- P1-7 单侧轻操作/切书/收藏跳转局部刷新；P1-8 Diff/去重/分组/AI 整理轻操作局部更新；P1-9 Quick Hub 列表滚动尚未处理；P1-10 实际字体变量在 weg modal 上的 JS 同步仍需真机复核；P1-11 硬编码色与按钮降噪。
- 新报告 P2-1～P2-12 剩余项。

## 验证
- 全量单测：**576/576 通过**；`tests/agents-contract.test.mjs`：**7/7 通过**。
- 真机 iOS/TauriTavern 仍需设备复验。
