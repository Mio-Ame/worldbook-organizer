# WBO dev 性能巡检

基线 0220cb0，Node 24.22.3。每轮提交均以完整单测、红线审计和无 CSS 变更为前提。各轮均追加本报告，测试文件为 tests/perf-hardening.test.mjs。提交号在下一轮回填。

## R1
基线已门控手势、popup、Select2 快照及全局 sticky 探针。新增源码契约测试覆盖前三项。未重复改写已有逻辑，未测真机回流。

提交 af1e47e

## R2
全局下拉已有批量挂载、折叠懒装饰与单次排序。global-dropdown.js 将搜索命中分流改为单遍，分组标签改 Map。新增 2500 行顺序及读取次数测试。未测宿主打开耗时。

提交 240add6

## R3
mobile-editor-picker.js 复用每次渲染的有序书目，合成分组局部展开，折叠收藏不再预建行。新增合成分组契约测试。空收藏仍重绘以移动提示。基线已有先关窗、异步 change 与二分测宽。

提交 1e588b8

## R4
core/classify.js、index.js 增加精确字段比较、共享书归属索引和卸载清理。picker-height.js 门控裁剪诊断属性。新增 4000 卡原位变更测试。沿用基线 CSSOM 脏标与 15 秒兜底，保留亚像素裁剪精度。未改设置持久化。

提交 4781d92

## R5
enhanced-popover.js 使用 Set 判断行归属、Map 一遍统计胶囊数量，工具栏被动监听。新增嵌套扫描守卫。基线已有编辑框局部观察、缺书刷新、搜索防抖。未新增跨主题涂色缓存，避免直接 CSSOM 改写遗漏。

提交 da5461f

## R6
entry-groups 下 native-view、native-view-layout、panel 复用只读结果、局部折叠、跳过相同 order、布局延帧。为只读拖拽保护保留被动触摸拦截。新增局部折叠契约测试。分页批处理因模拟 DOM 缺少 after、replaceChildren 等 API，两次修复仍未通过，已回滚。浮动工具仍保留遮挡几何判断。

提交 d0fb95f

## R7
native-filter.js 与 mobile-editor-picker.js 将五次焦点重试绑定关窗 abort，普通模式跳过延时焦点探针。index.js 隐藏时停止后台自动扫描、取消排队任务。新增 50 次模拟开关测试，仅断言焦点定时器与遮罩。未验证 iOS 堆、所有子窗和观察器零增长。
