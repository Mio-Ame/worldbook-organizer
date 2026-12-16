# NEXT · Worldbook Organizer

## 当前状态（2026-12-17 v2.35.460）
- 分支：`Mio-Ame/fix-stitch-preset-save`；版本四处同步为 **2.35.460**。
- 2.35.459 的启动顺序、冲突策略持久化和两阶段 diff 已推送 `dev` / `main`（`a12cf9a`）；本版清理移动端 16px 字号残留并锁定弹窗/浮层字体与触控选择纪律。

## 2.35.460 已完成
- **16px 字号清理**：`10-base-window.css` 移动端通用 input/select/textarea 回到紧凑档（单行 input/select 12.5–13px、textarea 13px；仅 `.wbo-mp-popover` 原生选择器保留 16px）；`30-dropdown-select2.css`、`80-quick-hub-picker.css`、`81-character-replace.css`、`90-stitch-dedup.css`、`src/entry-groups/style.css` 的输入控件 16px 覆盖同步清理；缝合台 filter/policy/num 输入统一到 12.5px，inline textarea/preview 移动端 13.5px。
- **批量替换复选框**：`wbo-stitch-replace-opts` 5 个复选框与命中列表复选框统一补 `wbo-stitch-checkbox`；补充 `.wbo-stitch-portal-popover` 作用域的未勾选边框/勾选 SVG 样式，保证 portal 中可见。
- **iOS 文本缩放锁定**：`.wbo-modal`、`.wbo-theme-scope`、`.wbo-stitch-portal-popover`、overlay 根统一 `-webkit-text-size-adjust: 100%; text-size-adjust: 100%;`。
- **字体继承统一**：新增 `applyPanelFontToElement()`；`applyThemeClass()`、`createSubModal()` 与 `applyPortalThemeAndFont()` 统一把实际计算的 font-family 写入 `--wbo-panel-font`；子弹窗/portal 及其内部 button/input/select/textarea 强制 inherit；字体设置切换时同步所有已打开 surface。
- **触控选择纪律**：标题、按钮、菜单项、确认/冲突说明等 UI chrome 设置 `user-select:none` 与 `-webkit-touch-callout:none`；输入框/文本域显式保留 `user-select:text`，正文预览不受影响。

## 验证
- 全量单测：**567/567 通过**；`tests/agents-contract.test.mjs` **7/7 通过**。
- 浏览器定向：
  - `stitch-mobile-typography.browser.mjs` **1/1**：手机窄屏缝合项目/批量替换/新建/重命名/工具/··· 菜单字体族一致、字号在紧凑档、5 个替换复选框边框可见、text-size-adjust 100%、chrome 不可选。
  - `stitch-conflict-policy.browser.mjs` **1/1**：冲突弹窗与工具浮层字体一致、按钮/标题不可选、input 可输入、永久策略与工具切换仍通过。
  - `stitch-inline-preview.browser.mjs` **1/1** 与 `compare-editing.browser.mjs` **8/8** 保持通过。
- 真机 iOS WKWebView / TauriTavern 长按气泡与键盘行为仍需设备复验；旧审计项「条目分组单条开关」双重建仍可后续优化。
