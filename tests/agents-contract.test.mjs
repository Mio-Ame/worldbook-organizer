import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { THEME_PALETTES } from '../src/panel-window.js';
import { LIQUID_PALETTES } from '../src/liquid-palettes.js';
import { renderStitchEntryFooter } from '../src/stitch-entry-footer.js';
import { computeDropdownHeight } from '../src/native-filter/dropdown-height.js';
import { ACTIVE_GLOBALS_LABEL, GLOBALS_LABEL } from '../src/worldbook-labels.js';
import { createHash } from 'node:crypto';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const norm = s => s.split('\n').map(line => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
const agents = read('../AGENTS.md');
const index = agents.match(/^## 0\. 用户需求权威清单\n([\s\S]*?)\n## 1\. /m)?.[1] ?? '';
const frozen = read('../docs/用户需求-冻结-v1.md');
const block = norm(frozen.match(/<!-- FROZEN-BEGIN -->([\s\S]*?)<!-- FROZEN-END -->/)?.[1] ?? '');
const ids = Array.from({ length: 76 }, (_, i) => i + 1);

test('AGENTS §0 indexes all frozen requirements and pins the entire normalized contract', () => {
    assert.ok(index.includes('](docs/用户需求-冻结-v1.md)'));
    assert.ok(block.startsWith('## 0. 用户需求权威清单'));
    const digest = createHash('sha256').update(block).digest('hex');
    assert.equal(index.match(/<!-- FROZEN-SHA256: ([a-f0-9]{64}) -->/)?.[1], digest,
        '冻结需求变更须经用户同意并同步 AGENTS §0 与冻结文档');
    const referenced = new Set();
    const table = index.split('\n').filter(line => line.startsWith('|')).join('\n');
    for (const [, start, end] of table.matchAll(/R(\d+)(?:–R(\d+))?/g)) {
        for (let i = Number(start); i <= Number(end ?? start); i++) referenced.add(i);
    }
    assert.deepEqual([...referenced].sort((a, b) => a - b), ids);
    assert.doesNotMatch(agents, /\b20\d\d-\d\d-\d\d|\bv?\d+\.\d+\.\d+\b|### 变更记录/);
    assert.ok(Buffer.byteLength(agents) <= 24 * 1024, '开发指南须在宿主自动注入预算内');
});

test('§0 必须覆盖 R1~R76 且保留验收判据', () => {
    assert.deepEqual([...block.matchAll(/^### R(\d+) /gm)].map(m => Number(m[1])), ids);
    const r3 = block.slice(block.indexOf('### R3 '), block.indexOf('### R4 '));
    assert.ok(r3.includes('只展开或收回胶囊栏'), 'R3 胶囊按钮只能改变胶囊栏');
    assert.ok(r3.includes('各组书行的可见性及折叠记忆保持不变'), 'R3 必须保护书行原状态');
    assert.ok(r3.includes('`bar.scrollLeft` 可到 `scrollWidth - clientWidth`（±2px）'), 'R3 必须保留横滚验收');
    assert.ok(r3.includes('主全局与第二全局下拉的胶囊**只显示组名**，包括「全部」'), 'R3 两个全局下拉的胶囊只显示组名');
    assert.ok(r3.includes('胶囊内可见的彩色圆点与计数元素均为零'), 'R3 全局胶囊不显示圆点和数量');
    assert.ok(r3.includes('每个列表分组标题显示该组数量') && r3.includes('点进具体分组后，当前组标题旁仍显示该组数量'), 'R3 全部视图和单组视图都在标题旁显示计数');
    assert.ok(r3.includes('普通编辑器和插件接管的共用选书下拉，分组胶囊**只显示名称**，含「全部」与「已收藏」') && r3.includes('胶囊计数节点数量和占位均为 0') && r3.includes('标题所示计数等于该标题归组的书行数'), 'R3 普通与共用入口只在列表标题显示实际计数');
    assert.ok(r3.includes('搜索框需主动进入才聚焦') && r3.includes('该手势选书次数为 0'));
    assert.ok(r3.includes('角色名与世界书名同一行并留可辨间距') && r3.includes('相邻角色书行有主题细分隔线'));
    const r5 = block.slice(block.indexOf('### R5 '), block.indexOf('### R6 '));
    assert.ok(r5.includes('与组标题一致的分隔线') && r5.includes('搜索结果不显示分区线'));
    const r6 = block.slice(block.indexOf('### R6 '), block.indexOf('### R7 '));
    assert.ok(r6.includes('一行最多 2 个文字徽章') && r6.includes('优先保留「当前编辑」「已全局」'), 'R6 必须限制文字徽章并保留状态优先级');
    assert.ok(r6.includes('`+N` 徽章可见数为 0'), 'R6 所有世界书下拉不得显示 +N');
    const r10 = block.slice(block.indexOf('### R10 '), block.indexOf('### R11 '));
    assert.ok(r10.includes('`{ pinBtn, checkbox, badges }`') && r10.includes('两个入口每行的 `+N` 徽章可见数均为 0'), 'R10 主框与对端保持控件一致并去掉 +N');
    const r12 = block.slice(block.indexOf('### R12 '), block.indexOf('### R13 '));
    assert.ok(r12.includes('本地修改与自动化测试 → 推送 GitHub `dev` → 手机实测') && r12.includes('不得把手机验收当作推送前置条件'), 'R12 手机测试在已授权推 dev 之后');
    assert.ok(r12.includes('无需逐次提醒或另问') && r12.includes('直接提交并推送 GitHub dev'));
    const r17 = block.slice(block.indexOf('### R17 '), block.indexOf('### R18 '));
    assert.ok(r17.includes('所有由插件接管的选书下拉') && r17.includes('即使酒馆所选主题名没有改变'), 'R17 必须包括所有接管入口和脚本独立切色');
    const r18 = block.slice(block.indexOf('### R18 '), block.indexOf('### R19 '));
    assert.ok(r18.includes('软键盘弹出或收起') && r18.includes('触发框的相邻边仅有设计间距'), 'R18 必须验收键盘变化后的选择框贴锚');
    const r19 = block.slice(block.indexOf('### R19 '), block.indexOf('### R20 '));
    assert.ok(r19.includes('默认跟随酒馆界面字体') && r19.includes('允许用户单独覆盖') && r19.includes('恢复跟随后立即回到当前酒馆字体'), 'R19 必须保留主面板字体跟随、覆盖和恢复');
    const r20 = block.slice(block.indexOf('### R20 '), block.indexOf('### R21 '));
    assert.ok(r20.includes('装饰性彩色圆点可见数和残留占位数均为 0') && r20.includes('计数沿用 R3、R7'), 'R20 移除装饰圆点并保持分组计数');
    const r21 = block.slice(block.indexOf('### R21 '), block.indexOf('### R22 '));
    assert.ok(r21.includes('设置各页的卡片、原有分块仍有可见边界') && r21.includes('分隔样式随主题切换'), 'R21 保留随宿主更新的主面板与设置区块边界');
    const r22 = block.slice(block.indexOf('### R22 '), block.indexOf('### R23 '));
    assert.ok(r22.includes('默认打开留边窗口') && r22.includes('保留手动全屏、还原和有效的已保存窗口尺寸'), 'R22 保留首开留边及用户的手动窗口操作');
    assert.ok(r22.includes('缩放图标可隐藏，触摸缩放区域必须保留'), 'R22 图标与触摸缩放区域独立');
    assert.ok(r21.includes('搜索范围按钮共享相同外框高度') && r21.includes('实测差均 ≤0.5px'));
    const r23 = block.slice(block.indexOf('### R23 '), block.indexOf('### R24 '));
    assert.ok(r23.includes('默认关闭') && r23.includes('减少透明度时滤镜关闭'), 'R23 磨砂是可选的，并尊重减少透明度设置');
    const r24 = block.slice(block.indexOf('### R24 '), block.indexOf('### R25 '));
    assert.ok(r24.includes('选一个常用操作'), 'R24 支持配置一项行快捷操作');
    const r27 = block.slice(block.indexOf('### R27 '), block.indexOf('### R28 '));
    assert.ok(r27.includes('手机端可见「清空已选」数为 0') && r27.includes('筛选行和按钮的 WebKit 点击遮罩透明'));
    const r29 = block.slice(block.indexOf('### R29 '), block.indexOf('### R30 '));
    assert.ok(r29.includes('始终可见且可点击，覆盖手机和桌面窄窗'), 'R29 已配置常用操作必须保留行内入口');
    assert.ok(r29.includes('鼠标和触摸分别验证上、下半屏开菜单、点外部关闭、再打开') && r29.includes('外部控件收到一次点击'), 'R29 更多菜单须在上下半屏可开合且保留外部点击');
    for (const [id, terms] of [
        [30, ['对侧留空', '保存前原生写入次数为 0', '滚动位置和未保存草稿']],
        [31, ['实际位置', '只含错误标记', '页面滚动偏差为 0']],
        [32, ['明确点入完全相同条目', '上下条按当前分组跳转', '整行标色']],
        [33, ['只写入新文件', '切换事件数分别保持原值、原值和 0']],
        [34, ['UID 无重复', '成功弹窗数为 0']],
        [35, ['开→关计 1 次', '所有成员原状']],
        [36, ['36–38px', 'chevron-down', '调整分组']],
        [37, ['默认关闭', '原生写入次数为 0']],
        [38, ['底部', '重叠为 0']],
        [39, ['实际溢出时才中间省略', '末尾后缀完整可见', '关闭按钮数为 1']],
        [40, ['辅助窗沿用侧边或锚点布局', '44×44px', '两轴中心偏差 ≤1px', '按 R44 对齐主面板', '已有手动几何优先']],
        [41, ['模块请求数、面板节点数', '中止进行中的书籍请求', '关闭后监听释放和草稿恢复']],
        [42, ['标题栏和收起按钮必须始终可见、可直接触摸操作', '普通窗口、最大化和手动缩小窗口', '分组中段及靠近组尾', '折叠按钮中心命中自身', '该组书行数变为 0']],
        [61, ['本地 PNG／JSON', '回到原生替换窗口', '写入次数为 0', '直接打开系统选择器', '不重复创建独立选卡弹窗', '「重选角色卡」与对比标题同一行', '对比度 ≥4.5:1', '差异均左对齐', '重选失败保留当前对比', '系统图片选择器', '桌面简中', '连续关闭重开', '导入并对比新旧差异', '双栏缝合总览', '相同条目对除以全部对比项', '系统选择器取消时保留当前弹窗', '同名双卡只读取当前卡', '「替换为图片」仅在手机端显示', '「有差异」', '仅使用进入时的筛选集', '字段高亮与属性差异计数']],
        [60, ['当前角色主书在前', '已全局书随后', 'option value', '差集提示数量等于被排除的全局收藏数', '两本短收藏的实际高度贴合内容', '至少一个非第三方共用入口']],
        [59, ['小人按钮', '精炼与详细诊断', '未经接管']],
        [58, ['原生面板 ›', '独立开关', '入口数量为 0']],
        [47, ['200px／240px', '真实点击和键盘输入', '显式保存前原生写入次数为 0', '只读侧保持不可写']],
        [46, ['删除／复制', '右侧仅「确认」', '点击条目标题收起', '触发、深度、顺序同行', '关键词独占一行', '360px／390px', '自动验证后直接推 dev']],
        [45, ['垂直中心差 ≤1px', '手机可见清选数为 0', '自动测试后推 dev']],
        [44, ['关闭按钮数为 1', '标签与挡位间距 ≤8px', 'top 与 height 差均 ≤1px', '测试后推 dev']],
        [43, ['全部配色及浅／深色模式', '整卡 opacity=1', '几何变化 ≤1px', '手机真机在推 dev 后验收']],
    ]) {
        const start = block.indexOf('### R' + id + ' ');
        const next = block.indexOf('### R' + (id + 1) + ' ', start + 1);
        const requirement = block.slice(start, next < 0 ? undefined : next);
        for (const term of terms) assert.ok(requirement.includes(term), 'R' + id + ' 缺少判据 ' + term);
    }
    const r62 = block.slice(block.indexOf('### R62 '), block.indexOf('### R63 '));
    for (const term of [
        '仅在检测到数据库已安装并启用后，「自动整理数据库条目」才默认开启', '仅处理当前选中的世界书', '标准扩展和酒馆助手脚本安装', '不加载数据库专用模块', '更新回调及自动附加读取均为 0', '「条目分组 → 设置」全局关闭', '已有单书关闭设置继续生效', '总开关关闭后不再监听或自动读取', '手工分组优先', 'ACU_CUSTOM_TABLE_EXPORT_V1', '通用中文名称前缀不得单独用于全库识别',
        '派生 UID 和虚拟组 ID 不进入', '未分组批量选择', '开关方案捕获／应用', '聊天代次重读', '不得全库轮询',
        '请求期间临时生成项', '宿主写入 0 次', '真实 SillyTavern',
    ]) assert.ok(r62.includes(term), `R62 缺少判据 ${term}`);
    assert.ok(block.includes('**手机 7 行**、**桌面 8 行**'));
    assert.ok(block.includes('chevron-down') && block.includes('底部「调整分组」按钮'));
    for (const token of ['判据', '前 N 行实际高度', '可用空间', 'pxEffective', 'pills ≥ 2', 'title.left', 'editorPillGroupId']) {
        assert.ok(block.includes(token), `§0 缺少关键判据：${token}`);
    }
});

test('R63 保留原生世界书入口、吸顶与列标题验收判据', () => {
    const requirement = block.split('### R63 ')[1]?.split('\n### ')[0] ?? '';
    for (const token of ['4–6px', '150–175px', '紧跟分页栏每页条数右侧', '保持原生第二行单行', '不增加行数或挤压顶部工具', '3px 状态色条', '未分组', '当前组可撤销', '折叠首组、全部折叠',
        '高度变化 ≤1px', '下缘可见条目标题和开关无压切', '移除最小化', '列表托盘', '360／390px']) {
        assert.ok(requirement.includes(token), 'R63 缺少验收判据：' + token);
    }
});

test('R64 固定原生混排、拖拽落位和写入边界', () => {
    const requirement = block.split('### R64 ')[1]?.split('\n### ')[0] ?? '';
    for (const token of ['合成「未分组」行数为 0', '条目 UID 与组 ID', '保留未归组筛选',
        '缩进插入线', '全宽插入线', '整表重渲染次数为 0', '25／页', '原生世界书写入次数为 0']) {
        assert.ok(requirement.includes(token), 'R64 缺少验收判据：' + token);
    }
});

test('R65 固定搜索书卡层次、展开态与定位验收', () => {
    const requirement = block.split('### R65 ')[1]?.split('\n### ')[0] ?? '';
    for (const token of ['扫描中可见', '无孤立数字标签', '当前书卡片边界内吸顶', '编辑', '原生定位',
        '1–2 行摘要', '展开摘要可见数 0', '每卡命中胶囊数 1', '各主题', '圆角处不透出已滚动条目', '独立滚动', '固定薄底栏', '38–42px', '页数 ≤1 时隐藏', '双引号 HTML 实体', '高度上限 260px', '标题行展开或收起', '打开弹窗不自动扫描或聚焦输入', '柔和 1px 细边框', '10px 14px', '左右对称舒适内边距', '0 12px 12px 12px', '弹窗标题右侧', '孤立数字框可见数为 0', '标题／正文命中徽章可见数为 0', '分组名与命中数合并为一个轻标签', '插件查看', '保留 `aria-label`/`title`',
        '无边框轻量线性 SVG 图标按钮', '精简为「N条」', '永不截断']) {
        assert.ok(requirement.includes(token), 'R65 缺少验收判据：' + token);
    }
});

test('R66 固定排除分组弹窗的跟随与主题验收', () => {
    const requirement = block.split('### R66 ')[1]?.split('\n### ')[0] ?? '';
    for (const token of ['不透明主题实底', '当前跟随全局设置', '保留已存编辑框的独立列表',
        '无边框文字', '勾号和「已排除」后缀数量为 0', '各主题', '恢复旧独立列表', '独立「组合」入口不挂载排除界面', '组合页须为 0']) {
        assert.ok(requirement.includes(token), 'R66 缺少验收判据：' + token);
    }
});

test('去重包含与新旧缝合保留新版排序、迁移和保存判据', () => {
    const dedup = block.slice(block.indexOf('### R44 '), block.indexOf('### R45 '));
    const stitch = block.slice(block.indexOf('### R61 '), block.indexOf('### R62 '));
    for (const term of ['至少多 5 条', '小书条数的 10%', '覆盖率 ≥90%', '上方基本包含下方', '46／45 不判包含']) {
        assert.ok(dedup.includes(term), 'R44 缺少判据 ' + term);
    }
    for (const term of ['「正文差异」「属性差异」「仅改标题」', '只有改名时增加「旧名」副行', '允许全部迁入对侧',
        '「仅更新旧世界书」', '「用新卡替换角色」', '手机专用「从相册选卡」', '对侧空栏同一行显示迁入操作', '详情的关闭键返回列表', '移动端正文聚焦时进入专注编辑', '按触点映射到编辑框实际字符位置']) {
        assert.ok(stitch.includes(term), 'R61 缺少判据 ' + term);
    }
});

test('R67 and R68 retain storage, preset, import and interaction boundaries', () => {
    const projects = section(67), interaction = section(68);
    for (const term of ['IndexedDB', 'listSummaries', 'prompt_order', 'pm.savePreset', 'setSelectionRange']) {
        assert.ok(projects.includes(term), 'R67 缺少 ' + term);
    }
    for (const term of ['全屏编辑', 'openConfirmDialog', 'onlyWhenMissing: true', 'onlyWhenMissing: false', 'visibleWidth - 20px']) {
        assert.ok(interaction.includes(term), 'R68 缺少 ' + term);
    }
});

function section(id) {
    return block.split('### R' + id + ' ')[1]?.split('\n### ')[0] ?? '';
}

test('冻结区只保留现行规则，停用的验收标准不得充当通过条件', () => {
    assert.doesNotMatch(block, /已作废|按 修订|手机默认 6 行|箭头节点数为 0|垂直居中基准下移 16px|收起／确认|独占原生按钮的上一行|触屏端清晰常驻/);
    for (const id of ids) assert.match(section(id), /\n(?:-|\d+\.) \S/, 'R' + id + ' 缺少正文');
});

test('R5、R7、R16 与实际标签及混合行高一致', () => {
    assert.ok(section(5).includes('达到 3 本'));
    for (const label of [ACTIVE_GLOBALS_LABEL, GLOBALS_LABEL]) assert.ok(section(7).includes('「' + label + '」'));
    assert.match(section(16), /前 N 行实际高度/);
    const input = { rowH: 32, rowHeights: [32, 52, 36, 52], N: 3, contentH: 172 };
    assert.equal(computeDropdownHeight(input).px, 32 + 52 + 36 + 7);
    for (const view of ['single', 'search', 'all']) {
        assert.equal(computeDropdownHeight({ ...input, view, hostSpaceH: 95 }).px, 95);
        assert.equal(computeDropdownHeight({ view, rowHeights: [32], contentH: 32, collapsed: true }).px, 34);
    }
});

test('R46 的底栏按钮与实际渲染顺序、显隐一致', () => {
    const rule = section(46);
    const labels = rule.match(/左侧「(.+?)」，右侧仅「(.+?)」/);
    assert.ok(labels);
    const expected = [...labels[1].split('／'), labels[2]];
    assert.ok(rule.includes('未修改隐藏') && rule.includes('底栏无「收起」按钮'));
    for (const hasPendingEdit of [false, true]) {
        const html = renderStitchEntryFooter({ side: 'left', uid: 1, hasPendingEdit }, String);
        const buttons = [...html.matchAll(/<button([^>]*)>([^<]+)<\/button>/g)];
        assert.deepEqual(buttons.map(m => m[2]), expected);
        assert.equal(buttons[2][1].includes(' hidden'), !hasPendingEdit);
    }
});

test('R69–R76 分条检查关键边界和回归入口', () => {
    for (const [id, terms] of [
        [69, ['关闭释放快照', '额外查询 0 次', '相邻行位移 0px', 'global-lazy.test.mjs']],
        [70, ['书名逐项同序', 'Persona', '净变化', 'global-activation.test.mjs']],
        [71, ['≤12px', '450ms', '80ms', '350ms', '≤24px', 'picker-controls.test.mjs']],
        [72, ['轻量占位', '可见行', '分批追加', 'mobile-picker-perf-optimizations.test.mjs']],
        [73, ['精确二分', '字体加载完成', '不改变列表总长', 'character-fit.test.mjs']],
        [74, ['不自动聚焦', '放弃确认', 'action-layout.test.mjs']],
        [75, ['100% 不透明', 'iOS 禁用', 'audit-wbo-redlines.mjs']],
        [76, ['第二次才执行', '5 秒', '5、10、15、25、50', 'batch4-audit-fixes.test.mjs']],
    ]) {
        for (const term of terms) assert.ok(section(id).includes(term), 'R' + id + ' 缺少 ' + term);
    }
});

test('R75 两种外观各自覆盖设置页提供的全部配色', () => {
    for (const [mode, choices] of [['经典纯色', THEME_PALETTES], ['液态玻璃', LIQUID_PALETTES]]) {
        const list = section(75).split(mode + '含')[1]?.split('。')[0]?.split('、') || [];
        const labels = choices.map(choice => choice.label);
        for (const baseLabel of list) {
            assert.ok(labels.includes(baseLabel), `${mode} 缺少既有配色 ${baseLabel}`);
        }
    }
});
