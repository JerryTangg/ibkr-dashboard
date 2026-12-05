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

final result: passed
