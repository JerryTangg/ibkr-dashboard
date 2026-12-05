# 模块与当前进展

后续保持同一对话。只读取对应入口及相关接口，跨模块财务规则以 `backend/src/accounting.ts` 为准。

| 模块 | 前端入口 | 后端入口 | 当前状态 |
|---|---|---|---|
| 总览 `/` | `frontend/src/modules/overview/page-view.tsx` | `GET /api/v1/data` | 真实 NAV、收益、走势、分布 |
| 持仓 `/positions` | `frontend/src/modules/positions/page-view.tsx` | 快照 positions/lots/trades | 股票、ETF、期权筛选与详情 |
| 期权 `/options` | `frontend/src/modules/options/page-view.tsx` | `accounting.ts` FIFO 与 EAE | 盈亏、费用、指派归属、名义义务 |
| 现金 `/cash` | `frontend/src/modules/cash/page-view.tsx` | 快照 cash/cashEvents | 币种、结算、换汇、费用与分页 |
| 数据 `/data` | `frontend/src/modules/data/page-view.tsx` | `routes.ts` / `store.ts` | 导入、原文、对账、任务、回滚 |
| IBKR 连接 | `frontend/src/modules/data/flex-connection.tsx` | `sync.ts` / `flex-client.ts` | 真实 API 请求、下载、对账与发布已验证 |
| 公共交互 | `frontend/src/modules/shared/` | DTO 类型来自后端 | 布局、格式化与详情抽屉 |

## 当前实现

- 后端维护 Decimal 账本、FIFO、应计余额、结算现金和指派权利金归属；历史样本基准、账户级结果与原始 XML 只存在本机 `private/`。
- Flex 请求、下载、去重、冲突隔离、对账和原子发布已实现；历史单次真实 API 联通与模拟协议验证分别记录，均不等于生产运行验收。
- `collector/` 通过 loopback 只读连接 Futu OpenD / IB Gateway，向私有后端发送行情；`market.ts` / `market-store.ts` 按合约匹配、时效和报价质量计算参考估值，不改写日终账本。完整连接状态位于数据页，其他页面使用页头摘要。
- 前端使用 fomo 品牌与北京时间。`overview/asset-chart.tsx`、`overview/overview.css` 维护走势图与总览排版，`shared/time.ts` 维护时间显示，`shared/market-presentation.ts` 统一请求失败、过期与断线状态。
- `shared/controls.tsx` / `controls.css` 统一按钮、输入、搜索、分段选择与分页；`shared/filter-select.tsx` / `filter-select.css` 统一下拉菜单与键盘交互。
- 已完成桌面密度、手机适配、详情焦点恢复、筛选分页和全站报表横幅移除。图表、持仓和详情仍消费 `/api/v1`，不在前端执行权威核算。设计说明见 `docs/UI-REDESIGN.md` 与 `design-qa.md`。

## 2026-12-05 GitHub 隐私整理

- 源码及文档移除真实账户金额、持仓代码映射、历史样本数量和运行任务/快照标识；精确历史断言移至忽略的 `private/golden-expectations.json`，原核验规则保留。
- 名称直接显示 API 描述，图标使用通用代码缩写。资产筛选统一为“全部 / 股票与 ETF / 期权”，不再以某个实际持仓代码推断 ETF。
- 本地部署身份保持忽略，干净克隆使用无项目标识的示例配置构建。截图、报表、数据库、凭证及生成结果扩充忽略规则。
- GitHub 从经过审查的独立根提交开始，不推送原有本地历史。原历史和脱敏前文件只留本地，禁止向远程推送旧分支、标签或使用 `--all` / `--mirror`。
- 本阶段不改财务核算、API 授权或生产受众。运行与验证记录见 `docs/RUNBOOK.md`。

## 待办与验收边界

无人值守调度、监控告警、完整灾备、交易时段行情延迟与长期影子运行仍需单独验收。恢复最新数据需要本机网关会话和有效 Flex 配置。历史样本通过、模拟协议通过、真实 API 联通、生产运行验收必须分别表达。
