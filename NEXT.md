# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.458）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.458**。
- 2.35.457 的审计修复已推送 `dev` / `main`（`3da8b2d`）；本版是在此基础上的缝合台体验优化。

## 2.35.458 已完成
- **缝合行内正文预览**：有搜索词且正文命中时，展开先显示只读高亮预览 `<div>`；所有命中用安全 `highlightSearchText` 输出 `<mark class="wbo-stitch-hit-mark">`，首个加 `.is-current`；「定位命中 k/N」循环切换当前命中并只改预览框 `scrollTop`（按 `mark.offsetTop` 居中），不调用 `scrollIntoView`、不弹键盘、不滚外层页面。
- **点击切编辑**：点击预览任意位置或「放大编辑」立即把预览替换成原生 `<textarea>` 并用 `focusElementPreventScroll` 聚焦；有脏改动时保持编辑态；清词/失焦无改动后按需回预览。`inlineEditKeys` 只存本会话状态并在关闭/清词/收起时清理。
- **字号**：移动端 `.wbo-stitch-inline-textarea` 与 `.wbo-stitch-inline-preview` 回调为 `13.5px !important`，`font-family: inherit`、`line-height: 1.55`；预览框继承 textarea 同一视觉盒子，`white-space: pre-wrap`、`word-break: break-word`、`overflow-y: auto`、`overflow-x: hidden`。
- **工具菜单**：每行补 `wboIcon(...,14)` 左图标与右 `chevron-right`（`.45` 透明度）；行高 34px、`0 10px` 内边距、7px 圆角、8px 间距、`gap:2px`；hover/active 使用 `--wbo-st-tray`；「遇重时」说明移到标题下方独立 11px 小字行，可换行。
- **AI 思维链提示**：`describeCotStructure` 将「节点」统一为「条目」，`phase_modular` / `var_assembled` / `monolithic_numbered` 输出 2–3 行（位置与数量 / 格式或结构 / 缝合方式）；`.wbo-stai-hint-text` 加 `white-space: pre-line; line-height:1.55`；下方灰字改为一行轻提示。

## 验证
- 全量单测：**563/563 通过**；`tests/agents-contract.test.mjs` 通过。
- 新增真实浏览器定向：`tests/stitch-inline-preview.browser.mjs` 通过（移动端 13.5px、全量 mark、滚动仅发生在预览框、外层 scrollY 不变、点击切 textarea 并聚焦）。
- 浏览器定向：`action-layout.browser.mjs` **5/5 通过**（含工具菜单图标/箭头/尺寸/说明换行）；`stitch-feedback.browser.mjs` **7/8 通过**，唯一失败是已知 R41 旧套件断言（早加载 `stitch.js`），与本版无关。
- 真机 iOS / TauriTavern 尚未复验；旧审计项 P1-9 里「条目分组单条开关」双重建仍可后续优化。
