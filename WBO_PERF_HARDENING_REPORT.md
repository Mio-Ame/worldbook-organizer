# WBO dev 性能巡检

基线 0220cb0，Node 24.22.3。每轮提交均以完整单测、红线审计和无 CSS 变更为前提。各轮均追加本报告，测试文件为 tests/perf-hardening.test.mjs。提交号在下一轮回填。

## R1
基线已门控手势、popup、Select2 快照及全局 sticky 探针。新增源码契约测试覆盖前三项。未重复改写已有逻辑，未测真机回流。
