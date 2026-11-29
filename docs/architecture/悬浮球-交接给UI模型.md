# 悬浮球与面板：交接给 UI 模型

> 状态：**默认关闭**（`showQuickHubBall === true` 才加载）。用户 2026-11-30 决定把视觉与交互整体交给 UI 模型重做，
> 我们这边**保留可用实现与契约，不再调整外观**。删掉它会同时丢掉下面这些契约，所以不删。

## 1. 文件

| 文件 | 作用 |
| --- | --- |
| `src/quick-hub-ball.js` | 球 + 面板（当前实现，约 460 行，全部内联样式） |
| `index.js`（`syncOptionalFloatingBalls`） | **动态 import** 的装载/回收入口（默认关闭） |
| `tests/native-picker-window.browser.mjs` | 3 条用例：拖动+吸附+关闭规则、面板列条目/搜索/全关、零痕迹 |

## 2. 必须保留的契约（改了要同步 E2E 与本文件）

1. **可被收纳插件收走**：`position:fixed`、边长 **20–88px**、`z-index ≥ 1`、不在 `[role=dialog]` 里；
   带 `data-wbo-floating-ball="quick-hub"`；登记到 `window.__wboFloatingBalls = [{ id, el, title, activate }]`。
2. **面板 `role="dialog"`**：收纳插件会排除 dialog，避免把面板当球收走。
3. **不抢 `display`**：只写非 `!important` 的值；对端用 `display:none !important` 藏球时要让位成功。
4. **默认关闭、关闭即零加载**（AGENTS §12）：关掉时不得建 DOM、监听、观察器、计时器、localStorage 写入。
5. **面板尺寸记忆**：`localStorage: wbo-hub:panel-size` / `wbo-hub:panel-pos` / `wbo-hub:ball-pos`（都是小 JSON，勿存内容）。
6. **玻璃效果**：允许 `backdrop-filter` / `blur()`，但**必须写在 `@supports` 块里**（老 WebView 退化）。

## 3. 当前行为（可改，但先看这里）

- 拖动：只有距左右边缘 ≤28px 才吸附；中间放手保持原位。
- 面板：默认 320×420，可拖标题栏、可拖右下角缩放；只有「×」或点外部才关。
- 内容：当前正在编辑的那本书的条目（标题 + 正文两行 + 关键词），勾选框直接开关，可全开/全关。
- 让位：插件自己的窗口（`.wbo-overlay/.wbo-modal/.wbo-gm-floating-panel`）打开时球与面板隐藏。

## 4. 用户已明确不满的点（重做时要解决）

1. 太丑、样式不是他想要的；
2. 看不见世界书内容（已加正文两行，但排版仍需重做）；
3. 之前"拖到中间也被吸回边上"（已改成 28px 阈值，仍可再调手感）。

## 5. 建议的重做方式

- 先设计面板的**信息层级**（书 → 分组 → 条目），再定视觉；不要动第 2 节的契约。
- 用 `@supports` 包住玻璃层；给低配设备一个"纯色回退"。
- 保持"每次操作后幂等重绘"，不要引入整panel重建。
