# fomo 方案 1 实施验证

## 目标与证据

- Source visual truth: `private/design-review-2026-12-05/fomo-option-1.png`（1487 × 1058）。
- Implementation: `http://127.0.0.1:5175/`，已登录，本地真实历史快照、行情网关断开。
- Viewport: 桌面 1440 × 1024 CSS px，devicePixelRatio 1；另检查 390 × 844 窄屏。
- 完整截图须使用 full-page 模式；此浏览器 viewport 截图会截去右缘，不能据此判定页面溢出。
- 首轮 implementation screenshot: `private/design-review-2026-12-05/fomo-desktop-v1-full.jpg`（1440 × 1122）。
- Normalization: 源图归一化为 1440 × 1024，实际截图取顶部 1440 × 1024；只用于对比，不改动源图或财务数据。
- Full-view comparison: `private/design-review-2026-12-05/compare-desktop-v1.png`，源图在左、实现在右。
- Focused comparisons: `compare-hero-v1.png` 与 `compare-holdings-v1.png`，同目录；核对标题、金额、控件与表格列位置。

## 首轮发现与修正

- [P2] 持仓表文字偏小、两列金额整体靠右，偏离选定设计的列分布。调整至 21px，并重新分配列宽与对齐；窄屏继续保留紧凑的原币显示。
- [P2] 图表与持仓区之间的间距使持仓区域整体下移约 24px。压缩两处各 12px 的区块间距。
- [P2] 页头日期与状态文字较设计偏小，增大桌面文字，保留窄屏断点。
- [P2] 图表首次挂载时容器尚未测量，产生尺寸警告。为 ResponsiveContainer 提供非负初始尺寸，仍以容器实际测量结果布局。

## 已验证交互

- 月份范围与净值 / 收益率切换；键盘 Enter 打开持仓详情；关闭详情；查看全部持仓。
- 搜索无匹配的空状态、清空搜索、按币种筛选。
- 更新报表定位 Flex 连接、配置表单可打开（未输入凭证、未发送同步请求）。
- 查看连接定位行情区；断线网关不误报在线，缺失报价显示空值。
- 窄屏菜单打开及导航至期权、现金、数据，以上页面 document.scrollWidth 均未超过视口。

## 第二轮复验与最终证据

- Implementation screenshot: `private/design-review-2026-12-05/fomo-desktop-v2-full.jpg`（1440 × 1085）。同一历史快照、总览路由、全部区间、净值模式与断线状态。
- Full-view comparison: `private/design-review-2026-12-05/compare-desktop-v2.png`（2880 × 1024）。继续将源图归一化为 1440 × 1024，并取实际页面顶部同尺寸区域，源图在左、实现在右。
- Focused evidence: `compare-hero-v2.png` 与 `compare-holdings-v2.png`。完整图与持仓局部图已同时查看，首轮的字体、列位置与区域间距问题已修正；无剩余 P0/P1/P2 发现。
- 窄屏证据：`fomo-mobile-v2.jpg`（390 × 1259，CSS 视口 390 × 844，DPR 1）；平板证据：`fomo-tablet-v2.jpg`（1024 × 1054，CSS 视口 1024 × 768，DPR 1）。两者 document.scrollWidth 均等于视口宽度。临时视口覆盖已重置。
- 控制台：保留的是修正前的 08:09—08:11 UTC 图表警告；提供初始尺寸后重新载入、缩放及导航，没有新增 warning 或 error。

## 五类视觉检查

1. 字体与层级：系统中英文字体与源图的无衬线方向一致；页头 33px、主资产约 54px、持仓金额 21px。字体回退的字面细微差异可接受，金额和正文无异常折行。移动端保留主资产、两项收益和原币标签。
2. 间距与布局：220px 侧栏、40px 内容左边距，报表条/指标/图表/持仓顺序与源图一致。首轮持仓区下移及列分布已修正；小屏按任务顺序纵排，无页面横向溢出。
3. 色彩与状态：白底、靛蓝操作/选中、暖黄旧报表、绿盈红亏映射一致；使用统一 CSS token。相较生成稿，按钮与盈亏色更克制，归为可接受的 P3 细微差异，不影响状态识别，正负号同时保留。
4. 图像与图标：直接使用已生成的品牌 PNG，透明边缘与 64px 显示清晰，没有代码绘制的替代 logo；常规导航使用现有 Lucide 图标。品牌图在侧栏和 favicon 一致。
5. 文案与内容：名称为小写 fomo，日期明确北京时间；报表日期与行情状态分开。实际页面移除设计稿的“设计预览”标签，增加原币、日终账本与历史核验说明，均为有意的产品文案差异。真实净值曲线和纵轴不同于设计示意，不能为视觉一致而改财务数据。

## 验证边界与检查清单

- [x] 修正首轮 P2 项并以同一视口重新捕获、组合比对。
- [x] 桌面、平板、窄屏显示及上述核心交互。
- [x] 类型检查、30 项测试与前后端构建通过；构建有主包体积提示，不阻断运行。
- [x] 北京时间跨日、图表月末区间、请求失败和陈旧状态已通过测试。
- [ ] 真实最新 Flex 报表与上游行情恢复：需要用户的本机网关会话及 Flex 配置；属于已有运行依赖，本次未假定完成。
- [ ] 完整屏幕阅读器验收、长期生产运行验收未在本次完成。

## 桌面密度复验（用户补充反馈）

最新依据为用户要求“数据太大、不适配电脑，需要修改”，覆盖首轮设计稿中的字号与间距。参考截图用于定位问题，不再要求沿用其中的大字号。

- Source visual truth: `private/design-review-2026-12-05/fomo-density-user-feedback.png`（2940×1662），用户截图按双倍密度归一化为 1470×831；截图包含悬停 tooltip，本次检查静态总览，差异不作为布局缺陷。
- Before: `fomo-desktop-density-before.jpg`，1470×831 CSS px、DPR 1 的完整页面截图。复现 [P2] 账户金额 55.125px、第四行底部 978.94px，只有第一行在首屏内。
- Fix: 桌面主金额 36px、收益 30px、正文表格 14px，侧栏 184px、标题 24px、页头 64px；收紧垂直间距，图表高度跟随视口且封顶，短窗口单独调整。
- Implementation screenshot: `private/design-review-2026-12-05/fomo-desktop-density-after.jpg`（1470×831，CSS 同尺寸，DPR 1）。第四行底部 741.25px，四行完整可见。
- Full-view comparison: `compare-density.png`（2940×831），归一化用户截图在左、实施后截图在右；已合并后查看。
- Focused comparison: `compare-density-hero.png`（2940×300），重点查看页头、导航、报表条与金额大小；已合并后查看。
- 断点证据：`fomo-density-1366.jpg`、`fomo-density-1280.jpg`、`fomo-density-1920.jpg`、`fomo-density-820.jpg`、`fomo-density-390.jpg`。CSS 视口分别为 1366×768、1280×720、1920×1080、820×720、390×844，DPR 均为 1。1366/1280 第四行底部 683.20px；所有视口无整页横向溢出，390px 保持原有触屏布局。
- 二级页面证据：`fomo-density-positions.jpg`。更紧凑的共享页头、导航、提示和摘要没有挤压持仓筛选/表格。

五类视觉复验：

1. 字体：保留系统无衬线与数字等宽，缩小桌面字号后金额仍是第一层级；无截断、重叠或错误换行。
2. 布局：按新需求提高信息密度，保留三个指标、走势图和主要持仓的顺序；四行持仓在常见笔记本首屏可见。
3. 色彩：沿用 fomo 靛蓝、盈亏语义与旧报表提示，未引入新色彩差异。
4. 图像：原品牌图按比例缩小，未替换素材或破坏透明边缘，实际显示清晰。
5. 文案：名称、北京时间、财务口径及数据均沿用已验收内容，本次无内容变动。

图表月份切换、键盘打开/关闭详情、跳转全部持仓并返回总览通过。浏览器控制台无 warning/error，临时视口已重置。类型检查、构建、diff 空白检查通过；本次为 CSS 修改，未新增/重跑领域测试。无剩余 P0/P1/P2 问题。

## 全站筛选组件复验（用户红圈反馈）

用户要求重新设计原生下拉菜单，并明确覆盖其他页面同类控件。目标为统一组件库交互和 fomo 外观，而非复刻问题截图的系统菜单。

- Source visual truth: `private/design-review-2026-12-05/fomo-filters-user-feedback.png`（2940×1662）。参考归一化为 1470×831，红圈为用户标记。
- Implementation: `fomo-cash-currency-final.jpg`（1280×800，CSS 同尺寸，DPR 1），现金页、全部币种/全部流水、币种菜单打开。`fomo-cash-type-desktop-final.jpg` 为流水长菜单状态。
- Full-view evidence: `compare-filters-full.png`（2940×831），问题截图在左，修订截图在右。右侧为整体布局观察放大至 1470px 宽后取顶部；视口宽度不同，不据此判断字体像素差异。
- Focused evidence: `compare-filters-controls.png`（860×300），两侧都按 1 CSS px 对应 1 像素裁取控件区域，用于观察字体、边框、选中态与菜单布局。已同屏查看完整和局部对比。
- Cross-page evidence: `fomo-positions-currency-final.jpg`、`fomo-options-currency-final.jpg`；所有四个下拉筛选都复用同一组件。
- Mobile evidence: `fomo-cash-type-mobile-final.jpg`、`fomo-positions-filter-mobile-final.jpg`、`fomo-options-filter-mobile-final.jpg`（均 390×844，DPR 1）。弹层和页面均未横向溢出；现金长列表可滚动选择最后一项。

发现与处理：原生菜单在平台间外观不一致，当前筛选含义和恢复入口不明确 [P2]。改用现有 Base UI Select，统一标签、菜单和状态，现金页加入结果计数及清除筛选。最终截图及三模块交互确认解决。探测到的 31px 页面滚动来自自动化定位器将控件居中；原生坐标点击前后 scrollY 为 0，不是产品缺陷。依赖热更新时的 hook 错误在完整重载后未复现，重载后筛选正常且无新增控制台错误。

五类视觉检查：

1. 字体：触发器/选项 13px、辅助标签 11–12px，保持系统字体与现有桌面信息密度；中文类型未被截断。
2. 布局：两个筛选对齐，桌面最小 166px、36px 高；手机并排自适应且至少 42px 高。菜单独立于表格滚动区定位，最长 340px 并可滚动。
3. 色彩：白色菜单、淡靛蓝选中态、深色正文与可见焦点，避免系统蓝高亮与原灰色菜单混用。
4. 图像与图标：继续使用既有品牌 PNG 与 Lucide 勾选/箭头，图标清晰；未替换或重绘品牌。
5. 文案：明确“币种 / 类型”，币种附中文名称；现金筛选结果条数、当前条件与清除入口可见。财务金额及应计内容保留。

检查通过：现金组合筛选/空结果/清除/分页回到首页；持仓 HKD、期权 USD；方向键、回车、End、Esc 和焦点返回；外部点击关闭；三个模块窄屏布局；完整重载无新增 warning/error；类型检查、30 项测试及构建。源码已无原生 `<select>` 筛选。无剩余 P0/P1/P2 发现，未发布生产。


## 全产品控件复验（最新宽度及一致性反馈）

本节替代上一节的最终验收结论。用户指出已替换的下拉框仍不像常规 Select，弹层宽度与触发框不一致，要求同时统一全产品按钮、搜索、分页；以上反馈优先于此前生成稿和控件方案。

- Source visual truth: `private/design-review-2026-12-05/fomo-controls-width-feedback.png`（440×300），用户原图，未缩放。整页基线 `fomo-cash-currency-final.jpg`（1280×800）为此前实施的同一路由和筛选状态。
- Implementation: `http://127.0.0.1:5175/cash`，全部币种 / 全部流水、币种菜单打开，本地历史快照。`fomo-controls-cash-desktop-final.jpg`（1280×800 CSS px，DPR 1）。
- Full-view comparison: `compare-controls-full.png`（2560×800），旧实现在左、修订在右，同视口、同数据、同开菜单状态，无缩放。
- Focused comparison: `compare-controls-dropdown.png`（880×300），用户图在左，新的 440×300 原尺寸截取在右，两侧触发框顶部与左边缘定位一致。新版局部源为 `fomo-controls-dropdown-detail.jpg`。两张合成图已同屏检查。
- Desktop evidence: `fomo-controls-positions-desktop.jpg`、`fomo-controls-options-desktop.jpg`、`fomo-controls-overview-desktop.jpg`、`fomo-controls-data-desktop.jpg`、`fomo-controls-pagination-desktop.jpg`。
- Mobile evidence: `fomo-controls-positions-mobile.jpg`、`fomo-controls-options-mobile.jpg`、`fomo-controls-cash-type-mobile.jpg`、`fomo-controls-pagination-mobile.jpg`、`fomo-controls-overview-mobile.jpg`、`fomo-controls-data-mobile.jpg`；CSS 视口均为 390×844，DPR 1。另查 820×768 持仓布局。

发现与修正：

- [P2，已修复] 旧菜单 216px、触发器 166px，右对齐使菜单向左突出。新菜单直接使用 `--anchor-width`、左对齐、4px 间距；桌面四个 Select 的触发框和菜单均为 156px，现金币种两者 x=907px，持仓/期权两者 x=1071px。手机现金类型两者 152px、x=199px。
- [P2，已修复] 按钮、搜索、分段切换与分页使用不同的手写外观。改用共享 Base UI 封装和统一设计变量；分页明确页码、当前页、条目范围与禁用态，搜索增加清空和焦点恢复。
- [P2，已修复] 旧全局 `nav button` 样式意外作用于分页，使页码高 44px；限制到侧栏，并修正共享样式优先级。桌面页码实测 32px，标准控件 36px。
- [P2，已修复] 持仓行键盘 Enter 打开详情后默认按键动作误触关闭。阻止行激活的默认动作；Enter 打开、Esc 关闭并恢复原行焦点实测通过。

五类视觉检查：

1. 字体：控件使用一致的 13px 正文和 12px 辅助信息；金额和报表口径继续沿用既有样式，无由新控件导致的截断或重叠。
2. 布局：触发框与菜单精确同宽，两个筛选同高；搜索、分类与币种按工具栏空间折行，手机分页完整显示，页面无横向溢出。
3. 色彩与状态：主操作靛蓝，次要操作白底描边，轻操作透明，禁用降对比；分段选择和当前页使用淡靛蓝，键盘焦点清晰。
4. 图像与图标：保留品牌 PNG，控件采用现有 Lucide 图标，箭头、勾选、搜索与翻页的大小和描边一致。
5. 文案：下拉移除重复可见“币种 / 选择币种”，保留可访问名称与中文币种解释；结果条数、当前筛选及清除入口保持，分页新增条目区间。fomo、北京时间与财务口径不变。

验收：搜索与空结果、分类/状态/图表切换、四个下拉、现金组合筛选/清除/分页边界、详情键盘与焦点恢复、导航及连接表单展开均通过。Select 的 End/Enter/Esc、长列表内部滚动通过；Toggle Group 方向键＋空格通过。配置表单未填写凭证或提交。全站源码可见按钮/输入均使用共享封装，唯一保留的原生 input 是隐藏文件上传。类型检查、30 项测试、构建通过；无新增控制台 warning/error。截图仅保存在忽略目录，未部署。未开展完整屏幕阅读器或真实 API 联通/生产验收。无剩余 P0/P1/P2 发现。


## 移除报表横幅（最新反馈）

用户明确要求不再显示截图中的黄色“报表截至 / 报表待更新”提示，本节覆盖先前对此横幅的验收要求。已删除五路由共享的横幅渲染及样式，主内容使用桌面 20px / 手机 16px 顶部间距，总览首组指标取消多余上边距。

实际证据：`private/design-review-2026-12-05/fomo-no-report-banner-desktop.jpg`（1280×800，DPR 1，总览）与 `fomo-no-report-banner-mobile.jpg`（390×844 CSS px 的完整页面，DPR 1）。桌面五路由均确认横幅节点数量为 0；总览指标顶部为 84px。数据页保留“最近数据日”和 IBKR 配置入口；手机总览及数据页无页面横向溢出。图像检查确认顶部间距正常，字体、颜色、品牌和内容无额外变动。控制台无 warning/error。

类型检查、29 项测试、构建及 diff 空白检查通过；移除的 1 项测试仅对应已删除的三日提醒规则。无剩余 P0/P1/P2 发现，未部署。


## 总览走势图与指标切换（最新两张反馈图）

用户要求重新设计图表及“查看收益率”按钮，属于有意改进原界面。采用现有 fomo 视觉系统，以富途/IBKR 的任务分层为参考，不对其品牌或示例数据作像素复刻。

证据与对比：

- Source visual truth: `private/design-review-2026-12-05/fomo-chart-user-feedback.png`（2546×572）及 `fomo-chart-tabs-user-feedback.png`（626×146），对应用户两张问题截图。第二张按 2 倍密度归一化至 313×73 CSS px。
- 实际基线：`fomo-chart-before.jpg`（1280×800 CSS px，DPR 1），总览、全部范围、净值模式、本地同一历史快照。
- 外部参考：富途官方 `https://www.futuhk.com/cn/manual/topic11_85` 的图表例图，已在浏览器查看并保存 `futu-chart-reference.jpg`；IBKR 官方 `https://www.ibkrguides.com/brokerportal/performanceandstatements/pa_viewingaccountperformance.htm` 说明 NAV 变化与 Performance 分开。仅借鉴指标/范围/取值层级。
- Implementation: `http://127.0.0.1:5175/`，`fomo-chart-desktop-final.jpg`（1280×800 CSS px，DPR 1），资产净值、全部范围、未悬停。`fomo-chart-return-desktop-final.jpg` 和 `fomo-chart-hover-final.jpg` 分别记录收益率与取值状态。
- Full-view comparison: `compare-chart-full.png`（2560×800），同视口、同状态、同数据，左为基线，右为修订；已组合后查看。
- Focused comparison: `compare-chart-detail.png`（2080×270），两侧都按 1 CSS px 对应 1 像素，旧图表底部补白以对齐新高度；`compare-chart-tabs.png`（700×90）左侧用户图 2 归一化，右侧新标签区域，均已同屏查看。
- 手机：`fomo-chart-mobile-final.jpg`、`fomo-chart-mobile-return-final.jpg`（390×844 CSS px，DPR 1 的完整页面），`fomo-chart-hover-mobile-final.jpg` 与 `fomo-chart-320-final.jpg`。1280×720 证据为 `fomo-chart-1280-short-final.jpg`。

发现与修正：

- [P2，已修复] 原标题和“查看收益率”按钮视觉层级不一致，且只暴露当前指标与跳转文案。改为 Base UI Tabs，两项直接可选并显示下划线选中态，时间范围仍复用共享控件。
- [P2，已修复] 原图仅两端日期，纵轴留白较多，缺少当前取值层级。改为日历时间比例、最多五个日期刻度、右侧数值轴、图上读数和含两个指标的取值面板。
- [P2，已修复] 首轮新图表省略左侧第一个日期刻度。调整 XAxis 的 preserveStartEnd 与左侧绘图区内边距；最终截图首尾日期均可见。
- [P2，已修复] 首轮只在鼠标移动时更新标题读数，键盘取值与标题不同步。改由自定义 Tooltip 的 active point 同步，键盘方向键后标题和面板为相同日期/数值；移开恢复最近值。

五类视觉检查：

1. 字体：继续用现有系统字体，指标标签 14px，时间按钮 12px，图上数值 21px，刻度/说明 11px；手机标签和读数略放大。辅助信息可辨，无遮盖或截断。
2. 布局：指标与时间范围分层，桌面一行、手机两行；细线/轻填充和右侧刻度减轻空白感。1280×720 第四行主要持仓底部约 696px，1470×831 约 737px，均在首屏内。320px 和 390px 无横向溢出，手机取值面板在视口内。
3. 色彩：沿用 fomo 靛蓝曲线、淡蓝填充、深色正文和盈亏色；选中指标使用细下划线，范围选中使用淡色底，键盘图表焦点保持可见且弱于主操作。
4. 图像与图标：品牌 PNG 保持原样，本次无新增图像资产。曲线和刻度由 Recharts 根据接口数值绘制，无占位数据或图像替代。
5. 文案与内容：指标明确为资产净值 / 累计收益率，净值标注 USD、取值日期为日终；说明净值包含入出金，累计收益率自成立以来计算。区间选择只筛选日期，不重新计算或归零后端收益率。原“查看收益率”按钮移除。

验证：五个日期范围按最新数据日回溯；指标标签点击/方向键、时间范围切换、图表方向键、鼠标取值与日期/数值同步、手机取值弹层边界通过。完整重载后从 09:10:11 UTC 起无新增 warning/error；初次依赖预构建热更新错误未在重载后复现。类型检查、29 项测试与构建通过，既有主包体积提示保留。private 运行目录已排除类型检查，以免源码备份被编译。未新增依赖或部署；无剩余 P0/P1/P2 发现。

final result: passed

## 持仓字段与成本对照（最新反馈）

**目标与证据**
- Source visual truth: `private/design-review-2026-12-05/fomo-positions-user-feedback.png`（2940×1662，用户原图）以及相同现有代码页面的 `fomo-positions-before.jpg`（1280×1431）。
- Implementation: 同目录 `fomo-positions-desktop-final.jpg`（1280×1473）、`fomo-positions-table-final.jpg`（1040×536）、`fomo-positions-mobile-final.jpg`（390×4110）、`fomo-positions-320-final.jpg`、`fomo-positions-tablet-final.jpg`、`fomo-positions-detail-final.jpg`。
- Viewports: 1280×800、1470×831、1024×768、390×844、320×740。比较使用同状态、同数据、1 CSS px 对 1 图片 px 的浏览器截图；用户原图仅作字段和风格目标，不将原图的双倍密度当作字号差异。
- Full comparison: `compare-positions-full.png`，2560×800，左侧改前 / 右侧改后，各截取 1280×800。
- Focused comparison: `compare-positions-table.png`，2080×320，左右均为 1040×320 表头与持仓行。已合成并查看全图和局部，新增字段是用户要求的扩展，非视觉漂移。
- State: 全部持仓、默认按基础币种市值降序、行情未连接。未公开实际持仓和金额。

**迭代发现与修正**
- [P2，已修复] 手机汇总被旧全局 .metrics.three 规则覆盖为三行。增强模块选择器后恢复主市值一行、两个盈亏并排；320px 单位换行避免贴边。前证据 mobile-v1，后证据 mobile-final / 320-final。
- [P2，已修复] 1024px 固定单元格的滚动范围传播到根页面。对 holdings-scroll 设置 layout/paint containment；最终 document.scrollWidth 与 innerWidth 同为 1024，表格保留独立滚动。键盘 ArrowRight 与最后一列按钮均能触发表内滚动，页面 scrollX 保持 0。
- [P2，已修复] 公司名称在原详情中未传入接口 description；现在详情与列表一致，并显示日终日期和原币。
- 无剩余 P0/P1/P2。平板表格需要横向滚动是为保留全部字段的有意取舍，标的列固定；1280 和 1470 无需横向滚动。

**五项设计检查**
1. 字体：沿用系统字体与 fomo 字重；桌面主数值 13px、成本 11px、名称 13px。数值等宽，右对齐；长公司描述省略且 title 可查看，详情提供全文。
2. 布局：持仓采用价格/成本、盈亏/收益率成对的双行结构；每行 72px，紧凑桌面中股票主行仍可完整比较。手机保留所有字段，筛选菜单与触发器同宽（390px 时均 110px）。
3. 色彩：沿用靛蓝、白底与细分隔线；红绿只用于盈亏，零已实现中性色；多空仓位保留带符号数值与轻量比例条。
4. 图像：保持现有 fomo 品牌 PNG 和通用代码缩写图标，无新增远端品牌资产。表头箭头、帮助与详情图标复用 lucide。
5. 文案：日终价格明确区别实时行情；平均成本指剩余 FIFO 成本含费用与指派调整；已实现限定报表期间，不含股息；不同币种金额按原币展示，货币总额排序统一比较 USD。

**交互与验证**
- 类型筛选、原币筛选、补零港股代码搜索、无结果空态、清除筛选、排序两方向、详情 Enter 打开与 Escape 关闭/焦点恢复通过。
- 详情新增收益率、累计已实现和仓位，同一证券与列表读数一致。保留原始成交与成本批次。
- 32 项测试通过：新增零成本/零 NAV、碎股、负数量和非标准期权乘数、跨币种排序、已实现汇总不重复加权利金测试；现有领域与协议测试仍通过。类型检查、构建通过，既有体积提示未扩大为新错误。
- 浏览器本轮重载后的 console 无新增 warning/error。未部署；行情真实联通和生产运行不属于本次展示验收。

final result: passed

## 持仓页面简化：根据最新两张反馈图重做

本节覆盖上一轮持仓字段扩展的设计验收。上一轮实现虽然通过布局和交互检查，但用户明确认为信息取舍不符合需求；本轮按新的取舍重新验收。

**视觉目标与证据**
- 用户反馈：`private/design-review-2026-12-05/holdings-simplify-feedback-panel.png`、`holdings-simplify-feedback-columns.png`。
- 官方参考：`ibkr-holdings-reference.jpg`、`futu-holdings-reference.jpg`，已在浏览器实际查看。采用券商的摘要/持仓列表层次，按用户要求减少列数，不照搬交易或行情功能。
- 改前：`holdings-simplify-before.jpg`，1280×1473。
- 改后：`holdings-simplify-desktop-final.jpg`，1280×1051；`holdings-simplify-preview.jpg`，1280×800；`holdings-simplify-mobile-final.jpg`，390×3026；`holdings-simplify-1024-final.jpg`、`holdings-simplify-320-final.jpg`。
- 全图合成：`compare-holdings-simplify-full.png`，2560×800，两侧均为 1280×800、同一真实快照、全部持仓状态。
- 表格局部合成：`compare-holdings-simplify-table.png`，2080×280，两侧为 1040×280 的表头及持仓行。已查看两个合成图。
- 密度：浏览器截图按 1 CSS px 对 1 图片 px 比较；用户原图只用于定位删减要求，不把不同像素密度当字号问题。

**发现与解决**
- [P1，已修复] 独立参考行情面板占用持仓页，且与用户日常查看持仓无关。已从持仓路由移除，连接工具仍在数据页。
- [P1，已修复] 累计已实现与日终价格并非用户需要的常用字段。列表及新增详情行已移除，累计已实现汇总卡一并删除。
- [P2，已修复] 大卡片、双层表头、重复成本金额与说明堆叠稀释持仓内容。改为两项摘要、单行表头、64px 行高和六列主信息，数据日期集中在表尾。
- 未新增 P0/P1/P2。参考券商样式并按用户删减字段为有意设计变更；不填入接口尚不提供的实时/今日盈亏。

**五项检查**
1. 字体：沿用 fomo 系统字体，摘要 30px，行内数值 13px，说明 10–11px；金额等宽、右对齐。
2. 布局：移除三张卡片及表格外框，减少信息层次；1024px 表格宽度与容器均为 804px，无横向滚动。手机保留核心字段，320/390px 无页面溢出。
3. 色彩：保持 fomo 靛蓝选中线、浅色表头和原盈亏色；普通成本与市值中性色，仓位仅显示百分比。
4. 图像：保持 fomo 品牌 PNG；按券商列表形式移除持仓缩写图标和仓位进度条；操作图标仍用 lucide。
5. 内容：主表仅名称、市值、数量、成本价、持仓盈亏/收益率、仓位；日期在表尾，金额原币，后台成本规则不变。

验证：资产分类、搜索、清除筛选、升降序、键盘打开/关闭详情、焦点恢复通过；图 1 面板不在持仓 DOM 中，图 2 指定字段不在主表中。数据页与期权模块未改功能。类型检查、31 项测试与构建通过，本轮浏览器重载后无新增控制台 warning/error。截图保持私有，未发布。

final result: passed

## 2026-12-05 持仓现价、现金明细与独立流水页

**目标与证据**
- Source: `private/design-review-2026-12-05/holdings-cash-selected.png`，按同等宽度比对，归一化至 1440×900。用户后续明确覆盖：现金总额白底、隐藏零余额币种、去掉币种数量、总览不展示现金、资金流水跳转独立页、持仓数量放在成本价之后。
- 初版 `holdings-cash-desktop-full-initial.png`，1440×982；最终 `holdings-cash-desktop-final.png`，1440×900，均为“股票与 ETF”状态。
- 全图对照 `holdings-cash-compare-final.jpg`，2880×900，两侧同为 1440×900；局部 `holdings-cash-table-compare-final.jpg`，两侧为 1186×300 的表头及前几行。已查看参考与实现的合成图，比较字型、列宽、行高及现金区域。
- 其余证据同目录：`holdings-cash-1280-final.png`、`holdings-cash-1920-final.png`、`holdings-cash-1024-final.png`、`holdings-cash-mobile-final.png`、`holdings-cash-320-final.png`、`cash-transactions-filtered-final.png`、`cash-transactions-mobile-final.png`、`cash-transactions-320-final.png`。截图保存在忽略的 private 中，不对外发布账户数据。

**发现与修正**
- [P2，已修复] 初版重复筛选提示与现金区留白导致合计超出首屏。去掉仅按资产类型切换时的重复提示，收紧汇总、表尾和现金行；最终 1440×900 的股票筛选状态中现金区底部为 829px。
- [P2，已修复] 数值与次要文字偏小、偏淡。主数字 15px，公司描述 12px，增强文字对比，桌面行高 58px；保留用户先前认可的紧凑 fomo 桌面控件尺寸，不放大整站。
- [P2，已修复] 现金手机规则出现在桌面规则前导致覆盖。将手机覆盖移到末尾，320 / 390px 的现金表和合计无页面溢出。
- [P2，已修复] 新流水地址需在后端静态入口中识别。补充 `/cash/transactions`，保留原鉴权和私有受众边界。
- 无剩余 P0/P1/P2；1024px 持仓表及手机流水表保留独立横向滚动，为显示全部字段的有意取舍。

**五项检查**
1. 字体：系统字体、等宽数值、右对齐金额；标题与正文沿用现有 fomo 样式。桌面主值 15px、摘要 28px；手机金额 12–13px。
2. 布局：数量第四列、紧随成本价；1280 / 1440 / 1920px 持仓表宽分别为 1040 / 1200 / 1384px，无表内横滚。1024px 表格 920px、容器 804px，根页面仍为 1024px。320 / 390px 根页面宽度等于视口。
3. 色彩：保持靛蓝控件、浅灰表头、盈亏红绿；现金总额所有单元格背景均为白色，不用盈亏色强调现金。
4. 资产：复用现有 fomo 标识和 Lucide 操作图标，无新增品牌或生成资产。
5. 文案与数据：用户指定的币种数量与冗余字样移除。当前真实快照、公司名称、持仓数量及金额不同于示意数据；实际断线现价显示“— / 未连接”。快照日期及汇率日期保留，权威现金合计取后端，不拼凑多币种总额。

**交互与验证**
- 资金流水点击跳转、返回持仓现金区、独立 URL 重载、旧 `/cash` 转入、币种和类型组合筛选、清除、翻页与筛选重置到第一页通过。
- 总览 DOM 不包含现金区，侧栏不含现金入口；现金余额列表不显示零值币种，标题不显示币种数量。
- 持仓无结果搜索、清除筛选、数量升降序、Enter 打开详情、Escape 关闭与恢复焦点通过。
- 本轮干净重载后的控制台无新增 warning/error；开发过程中先前入口热更新留下的 createRoot 提示在完整重载后未再发生。
- 类型检查、36 项测试（包含历史样本、模拟协议及新增展示规则测试）、生产构建通过。真实行情仍未连接，不声称本轮真实 API 联通或生产运行验收。

final result: passed
# 数据页精简 · 2026-12-05

- 后续局部调整：连接详情移入富途 OpenD / IB Gateway 各自行内。名称旁显示箭头，右侧状态常显，可独立点击或 Enter 展开/收起；默认收起。恢复说明显示在对应网关下，共同的采集器与请求错误仍在面板级。1280px 桌面与 390/320px 手机布局、独立展开、刷新状态保留检查通过，无新增控制台错误；截图见 `private/data-page-20261205/10-provider-details-desktop.jpg` 至 `12-provider-details-result.jpg`。

- 当前页面截图审查：数据页维护信息过长，持仓报价和盈亏与业务页重复；总览负责资产表现，持仓负责现价/成本/现金，期权负责合约与收益。完整截图与逐步记录保存在忽略目录 `private/data-page-20261205/`。
- 结果：数据页只展示行情来源与连接状态，账户日终日期及次级更新设置；全站旧对账跳转移除。数据页不再渲染金融表格。
- 1280×800、390×844、320×740 展示通过；手机配置表单单列、无横向溢出。原生 details 支持 Enter 展开/收起，有焦点轮廓，表单字段有标签，状态同时有文字与颜色。
- 手动刷新、账户设置、`#market-connection` / `#report-connection` 跳转与完整重载通过，无新增控制台 warning/error。没有提交凭证或执行真实更新、停用、导入与回滚；尚不构成完整无障碍合规或生产运行验收。


## 2026-12-05 Options implementation review (in progress)

- Target: approved final cash and earnings popover mocks in private/design/options-review/mock-v5-cash-refined.png and mock-v5-pnl-refined.png; subsequent user changes remove search, cash-ETF subtitle and data-as-of copy.
- Initial same-input comparison: both references and implemented-cash.jpg / implemented-pnl.jpg viewed together. Compact existing shell retained; live account values and disconnected quotes intentionally differ from fictional references.
- [P2] At 390px, inherited global table minimum width kept the mobile grid at 650px and clipped right-hand fields inside its scroll region. Fixed with a module-scoped mobile table minimum-width override. Pending recapture and comparison.
- [P3] Pointer transit test left a text selection in desktop captures; recapture after clearing selection before final evidence.
- Current final result: blocked (awaiting post-fix mobile visual verification).

## 2026-12-05 Options implementation — final review

**Findings**
- No remaining actionable P0/P1/P2 issues after the mobile table correction.
- Fixed P2: inherited minimum width made the 390px mobile grid 650px wide. `.options-view .options-scroll .options-table` now overrides that rule; measured table/container widths are 350/350px at 390 and 280/280px at 320. Post-fix screenshots visibly show cost and expiry fields in full.
- Cleared the temporary text selection from pointer transit testing and recaptured final desktop states.

**Visual truth and evidence**
- Source: `private/design/options-review/mock-v5-cash-refined.png` and `mock-v5-pnl-refined.png`, both 1487×1058. User overrides: no search, no cash-ETF subtitle, no data-as-of line.
- Full-view implementation: `implemented-cash-final.jpg`, `implemented-pnl-final.jpg`, `implemented-default-final.jpg` in the same private directory, captured at a 1487×1058 CSS viewport. Same-state source and implementation images were opened together in one comparison input before passing.
- Focused evidence: `implemented-cash-focus.jpg`, browser crop x200/y75/w1270/h330, compared with the source summary / popup region in the same input. This shows readable typography, data alignment, border, shadow and spacing without scaling the live UI.
- Responsive evidence: `implemented-tablet.jpg` (1024×768), `implemented-mobile-390-fixed.jpg` (390×844), `implemented-mobile-pnl-fixed.jpg` (390×844, earnings open), `implemented-mobile-320-fixed.jpg` (320×740). Browser screenshot output uses CSS pixel dimensions; no bitmap stretching or density conversion was applied. Browser viewport override reset after checking.
- Capture history: initial desktop / phone captures and later `*-final` / `*-fixed` files retained privately. Initial 390px crop failure is documented above; final same-input comparison includes both approved references and corrected implementation images.

**Required fidelity surfaces**
- Typography: existing app system font preserved; 40px desktop primary numbers, 16px metric headings, compact 14px table content, tabular numeric alignment. Popovers use 14px headings and 13px rows. No wrapping or clipping of primary numbers at checked sizes.
- Layout: three metrics on a white surface; each popup anchored to the whole metric bottom-start with 12px clearance. Desktop measured left positions match metric starts (cash 212px, earnings approximately 640px); overlays do not reflow the contract list. Mobile retains cash first and splits the earnings pair below, with collision-aware popovers.
- Tokens: reused existing fomo white / charcoal / indigo / green / red system. Negative remaining cash stays visible in red; reserved capital uses neutral dark text. Subtle 8px popover radius, border and shadow; no triangular arrow or colored budget card.
- Assets: original bundled fomo brand image and existing Lucide icon system reused. No generated artwork, substitute logos or custom SVG art introduced.
- Copy/content: approved three metrics and market/cost columns; requested search/subtitle/as-of removals verified, including options drawer. Dates attached to contracts and transaction history remain meaningful content. Native currency breakdowns use backend data. Fictional amounts, future example expiries and connected example quotes in mocks intentionally replaced by actual local snapshot and disconnected quote states. Existing global shell density retained rather than altering other modules.

**Interaction checks**
- Hovering the three-dot region opens details; pointer transit into the popup retains it. Click / Enter opens, Escape closes and restores focus; another metric replaces the open popup; outside click dismisses.
- Holding/ended tabs, Put/Call filters, ascending/descending expiry sort and keyboard contract detail opening checked. Detail close returns focus to the originating row.
- Phone click-open earnings and cash panels stay within viewport; 320/390px tables have no internal clipping after the fix. Tablet and desktop have no root overflow.
- Full reload console error/warning log empty. Live broker quotes were unavailable, so authenticated live quote refresh is not part of this acceptance.

**Implementation Checklist**
- [x] Approved layout and user refinements implemented.
- [x] Mobile clipping fixed, recaptured and compared.
- [x] Backend planning/P&L independently checked against private XML samples.
- [x] Type checks, domain/protocol tests and production build passed.
- [x] Private screenshots/results ignored; no deployment or remote write.

**Follow-up Polish**
- Existing global shell is denser than the image concept; this is an intentional consistency choice for the established app. No remaining blocking design changes.

final result: passed


## 2026-12-06 独立访问密码界面验收

**Findings**

- 初轮 [P2] 表单尺寸偏小：480px 表单、30px 标题与 52px 输入使桌面视觉密度低于源图。已统一为 540px 表单、36px 标题、58px 输入和 60px 主按钮，修正标签及字段间距；手机保留 48px 控件和 16px 输入。修订后重新捕获并做同框全图 / 局部比较，无剩余 P0/P1/P2。
- 源图三种状态宽度不同，按用户要求归一公共组件比例。系统中文字体、现有 PNG 品牌 / Lucide 图标及平面靛蓝按钮保留应用风格；不宣称逐像素一致。

**Source / rendered evidence**

- 源图：`private/design/access-review/01-access.png`、`02-setup.png`、`03-reset.png`，均 1487×1058。
- 浏览器实现：`private/access-verification/login-desktop.jpg`、`setup-desktop.jpg`、`reset-desktop.jpg`，CSS 视口与截图均为 1487×1058，无设备框或密度缩放。
- 全图同框证据为该目录下 `login-comparison.jpg`、`setup-comparison.jpg`、`reset-comparison.jpg`（2974×1058，左源图 / 右实现），对应局部同框为 `*-focus-comparison.jpg`（1300×560）。全部六张已实际打开比较；局部可读地核对标题、字段、图标、颜色、间距。
- 初轮保留 `initial-setup-desktop.jpg` / `initial-setup-mobile.jpg`；修复后证据为新版 setup 截图与同框图。登录源图含已输入并聚焦状态，实现空表单先聚焦标题，此差异不作空字段颜色判断；Tab、眼睛聚焦、Space 显示 / 隐藏另经键盘实测。
- 390px 证据：`setup-mobile.jpg`、`login-mobile.jpg`、`reset-mobile.jpg`；320px：`reset-320.jpg`、`login-320.jpg`、`rate-limited-320.jpg`。失败状态另存 `setup-mismatch-mobile.jpg`、`reset-error-mobile.jpg`、`service-failure-mobile.jpg`。截图均位于上述忽略目录。

**Required fidelity surfaces**

- Fonts / typography：应用 Inter / 系统中文无衬线回退；桌面 36px 标题与 20px 正文 / 输入，手机 26px 标题和 16px 输入。初轮偏小已修正，无截断。
- Spacing / layout：纯白、单列居中、无外层卡片，统一 540px；初设 / 恢复靠上，验证表单略高于垂直中心。手机保留 24px 边距，无横向溢出，主按钮可触达。
- Colors / tokens：深蓝文字、灰蓝次级字、共享 #465ce5 按钮与 8px 圆角；错误红、可见靛蓝焦点。生成图的纹理与渐变未引入产品控件。
- Assets / quality：原始 `frontend/public/brand/fomo.png`，现有 Lucide 眼睛图标（20px 图形 / 44px 触控区）；无自制 SVG 品牌或账户背景。
- Copy / content：三种标题、字段与动作符合批准稿；答案提示补充最少 8 位。问题从 API 读取，示例仅在空库测试输入；没有手动锁定、旧密码、恢复码、复杂度条或账户预览。

**Interaction / privacy checks**

- 设置、不一致焦点、错误密码 / 答案、动态问题、眼睛与 Enter、正确重设及旧密码失效全部浏览器验证。提交禁用，限速禁用并显示等待，断线提供简短中文反馈。
- 未解锁 DOM 不含业务容器；两个标签在服务端过期后退回验证。过期后刷新、导航及返回仍未挂载业务容器。迟到 / 并发响应另由 transport 测试覆盖，不假称浏览器穷举所有网络时序。
- 桌面 1487×1058，手机 390×844 / 320×740，无根节点横向溢出。正常主要流程 console error / warn 为空。故障测试停止隔离服务，已加载页面的恢复操作显示中文连接失败；主文档断线时的浏览器错误页不算应用状态证据。
- 最后打开真实 `http://127.0.0.1:5175`，确认停在首次设置且业务未挂载，未填写真实密码或答案；默认视口已恢复，本机入口保留。

**Open Questions / limits**

- 未部署，真实 Sites Cookie / 分发和 Workers 配额未验收；真实密码由用户在私有表单自行设置。

**Implementation Checklist**

- [x] 三种状态、手机、键盘与失败反馈完成。
- [x] 初轮问题已修复并重新捕获 / 同框比较。
- [x] 五项视觉面完成，无剩余 P0/P1/P2。
- [x] 私有截图与状态忽略，无远程写入。

**Follow-up Polish**

- 保留平台中文字体渲染差异，不复制生成图中的文字模糊纹理。

final result: passed

## 2026-12-06 首页基准对比与持仓分布

Final result: **passed**（本机实现与隔离数据浏览器验收；不代表生产验收）。

Source: `private/design/benchmark-review/homepage-benchmark-v5-selected.png`，1504×1046，用户批准第四版并删除分布右上角公文包图标。Implementation: `private/benchmark-verification/desktop-final.jpg`，1504×1046 CSS px、devicePixelRatio 1、同一虚构示例状态。两个图在同一比较输入中查看，另检查分布区的实尺寸截图；原设计静态曲线不作为精确行情轨迹。

| 检查面 | 观察、修复与结论 |
|---|---|
| 字体与文字 | 沿用现有字体和数字体系；顶部累计数据、三组期间读数、分布、持仓保持层级。持仓表恢复 16px 桌面数值。320px 累计金额由 25px 调至 23px，文本右边界 154.5px，小于 160px 分隔线；两项指标基线对齐。 |
| 结构与间距 | 主区域 x=212；分布上界约 y=511，持仓盈亏约 y=798，与目标 y≈504 / 791 相近。保持白底开放区块、两条浅分隔线、176px 环图和两列列表。修复旧全局 `.allocation-legend` 造成的行间距 / 页高偏移，新增类名前缀隔离样式。 |
| 颜色与图形 | 账户靛蓝、SPY 青色、QQQ 琥珀色固定映射；三条实线，无 stroke-dasharray、收益填充、常驻端点圆点或账户末端名称。保留 SPY / QQQ 端点文字。 |
| 图像与图标 | 直接复用原 fomo 品牌 PNG 和既有 Lucide 图标；无新增装饰资产。分布头部无公文包图标。环图使用 Recharts 数据绘制。截图初次重设视口后的缩放模糊在稳定后重新捕获，最终原尺寸清晰。 |
| 文案与内容 | 保留“收益率 / 资产净值”、基础币种、口径说明；不恢复常驻领先 / 落后、图下日期 / 币种标签。详细实际估值日期在说明 / 取值中保留。净值读屏内容已纠正，缺失基准读为不可用。示例标记仅由 private 预览环境注入，不写入真实业务页。 |
| 响应式 | 1504×1046、1024×768、390×844、320×780 检查；DOM 宽度等于视口，无右侧溢出。手机三组读数完整，分布图在上、列表在下，长页自然滚动；表格保持既有手机列裁简规则。 |
| 交互与状态 | 指数显隐与本地偏好、五种区间、TWR / MWR / NAV、键盘左右取值、Escape / 关闭按钮、口径展开、分布高亮均可用。期间变化不改顶部累计金额和分布。隐藏基准不改变共同日期。 |
| 失败与负值 | 隔离后端删除基准指针后仅显示账户线和缺失提示，重试恢复三线；模拟 503 显示错误而不保留旧值；延迟下连续点击 3月 / 1月 / 6月，最终仅呈现 6月结果。应计负债场景绘制中性环及带符号列表，负比例保留，无正向饼图扇区。 |
| 可访问性 | 图例按下状态、原生按钮 / 下拉与键盘焦点可用；图表键盘取值同步读数，浮层在 320px 内完整。只存图例偏好，不存账户数据。最新正常页面控制台无错误 / 警告；503 只在主动故障模拟中出现。 |

已修复 P2：全局样式冲突、桌面图表过高、小屏金额碰撞、NAV 读屏文案。当前无未解决 P0 / P1 / P2。小幅文字宽度、既有品牌颜色和精确行情轨迹差异属于现有字体 / 数据绘制约束；不改变设计意图。

截图：`desktop-final.jpg`、`tablet-1024.jpg`、`mobile-390.jpg`、`mobile-320-final.jpg`、`keyboard-tooltip.jpg`、`missing-benchmarks.jpg`、`request-failed.jpg`、`signed-allocation.jpg`，均在 `private/benchmark-verification/`。包含实际财务输入的独立验算结果同样仅保存在 private。

本机正常应用仍由现有访问密码保护，未在浏览器解锁真实账户或改动密码；真实行情 API 入库与历史财务重放独立验收，不能表述为生产运行通过。

## 2026-12-06 持仓分布局部修订

Final result: **passed**。

- 视觉目标：用户本轮标注的持仓分布截图；取消常驻说明，原位保留小提示图标；灰环改为有彩色扇区的环形饼图，延续中心持仓数量及两列图例。原图保存在本机临时附件，归一化参考为 `private/benchmark-verification/allocation-user-annotation-1x.png`。
- 证据：`allocation-pie-desktop.jpg`（默认状态）、`allocation-pie-tip.jpg`（说明展开）、`allocation-pie-mobile.jpg`（320px 提示）、`allocation-pie-comparison.jpg`（页面整体），均位于 `private/benchmark-verification/`。实现来自实际构建产物及隔离合成数据，不将账户真实结果作为交付图。
- 尺寸与状态：参考 2534×592 按 2 倍密度归一化为 1267×296；实现为 1504×1046 CSS 桌面的 1264×302 模块截图、1 倍密度，以及 320×780 手机。参考保留一小段左侧截图边距，实现从模块边界裁切。比较时以标题、176px 圆环和图例的模块坐标对齐；账户内容由合成数据替换，图例条数及占比不作为视觉差异。
- 整体与局部比较：修改前的同一合成负值状态截图 `signed-allocation.jpg` 与实现全图放在同一比较输入；参考模块与实现模块另在同一比较输入检查字体、圆环、说明位置。两张全图原始视口不同，因此未据此判断全页栅格宽度，聚焦模块的裁切与归一化对比作为本次验收依据。

| 必查项 | 结论 |
|---|---|
| 字体与排版 | 保留标题、基础币种、数量和图例的既有字号、字重及数值对齐；说明展开使用 12px 正文。 |
| 间距与布局 | 保留左图右侧两列图例、176px 图表；说明区域仅留 15px Info 图标，交互区域桌面 24px、手机 32px；手机提示宽 292px、位于 x=12…304，无水平溢出。 |
| 颜色与状态 | 沿用蓝灰系列、浅灰现金、白色扇区分隔；负应计项目保留负号，扇区以规模口径显示。 |
| 图像与图标 | 圆环由既有 Recharts Pie 绘制，Info 使用既有 Lucide；无新增位图、手工装饰图或公文包图标。 |
| 文案与内容 | 常驻说明移入 Tooltip，保留原负值说明并明确“环图按市值绝对值表示规模，列表为净资产带符号占比”；中心数量、图例值不变。 |
| 交互与可访问性 | 浏览器已验证默认关闭、点击打开、Tab 聚焦打开、Escape 关闭，提示按钮有中文标签及焦点轮廓；Base UI 提供悬停触发。320px 点击展开可完整阅读，控制台无 error / warn。 |

修订闭环：原灰环没有分块、常驻说明过长的问题已修复。此次对比没有新增需修复的 P0 / P1 / P2；无残留 P3。未操作真实账户访问密码、未部署。仅更改前端图形与交互语义，后端财务计算不变。

## 2026-12-06 环图数值浮层遮挡修复

Final result: **passed**。

- 来源：用户本轮截图 `private/benchmark-verification/allocation-tooltip-overlap-reference.png`，572×364，2 倍密度；对照时归一化为 286×182 的 `allocation-tooltip-overlap-reference-1x.png`。截图明确显示数值浮层遮住中央名称 / 占比，属于 P1。
- 实现证据：`allocation-readout-desktop-full.jpg`（1280px 桌面全页）、`allocation-readout-final.jpg`（同一截图的 1040×334 模块区域）、`allocation-readout-mobile.jpg`（320×780 CSS 手机的完整页面），均在 `private/benchmark-verification/`。桌面使用合成证券的选中状态，手机选中负应计项目；参考图的真实证券与金额不复制进测试或公开文档。
- 比较方式：已将归一化来源与实现模块在同一输入中打开检查，并检查实现全页。图表保持 176px、1 倍密度；用户来源是紧贴图形的局部裁切，故对齐圆环本身比较，不按两张画布总尺寸判断偏差。新增下方固定金额行是为修复遮挡的有意改变。
- 修复闭环：移除原 Recharts 数值浮层，名称 / 占比保留圆心，金额显示在图下；初次检查发现单一选中状态会被鼠标移出清除，已拆分悬停和焦点状态，最新构建重新验收。浏览器测得金额距圆环下缘 8px，选中与清除时图形列均高 208px；数值浮层数量为 0。

| 必查面 | 结果 |
|---|---|
| 字体 | 保留中央名称与 27px 占比，金额使用 13px 数字及 11px 币种，完整可读。 |
| 间距与布局 | 图表与读数为普通文档流的两个区域，不相互叠加；预留金额行避免选中时跳动，320px 页面宽度与 scrollWidth 同为 320。 |
| 颜色 | 沿用蓝灰扇区、选中弱化及原有正文色，未改变数据的正负含义。 |
| 图像与图标 | 仍用 Recharts Pie 和既有 Info 图标，无新增位图或图标替代。 |
| 文案与信息 | 中央名称 / 占比和下方金额各显示一次；保留负号、币种，原口径说明按钮保留。 |
| 交互 | 图例点击、Tab 切换、Escape 清除与 320px 点选通过；代码沿用 Pie 悬停入口，移除数值浮层从结构上消除遮挡。控制台无 error / warn。 |

无待处理 P0 / P1 / P2，无新增 P3。此为本机视觉与交互验收，不涉及账本算法、真实行情或生产运行验收。
