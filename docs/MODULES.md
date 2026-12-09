# 模块

本文件为公开源码索引。个人操作记录、部署状态、账户数据和私有验收证据保留在本地。

| 模块 | 主要入口 | 职责 |
|---|---|---|
| 核算与外部资金流 | `backend/src/accounting.ts`、`external-flow.ts` | 逐日 FIFO、现金/持仓/NAV 对账及外部净流独立核验 |
| 导入与发布 | `backend/src/store.ts`、`source-archive.ts` | 任务租约、来源归档、断点恢复、原子活动指针 |
| 页面读取 | `backend/src/ledger-views.ts`、`ledger-view-types.ts` | 不可变页面清单、旧快照补建及按快照读取 |
| Flex 同步 | `backend/src/sync.ts`、`daily-sync.ts`、`flex-pacing.ts` | 取消/接管、连接版本、共享限速及重试 |
| 区间报表 | `backend/src/reports.ts`、`reports-store.ts` | 独立归档与阅读，不发布活动账本 |
| 访问控制 | `backend/src/access.ts`、`service-access.ts` | 独立密码会话、CSRF、用途受限机器身份 |
| 行情与基准 | `backend/src/market-store.ts`、`benchmark-store.ts`、`collector/` | 独立报价、时效、基准历史及采集协议 |
| 自选与投研 | `backend/src/watchlist/`、`research/` | 私有名单，公开证券目录、公司财报与材料适配 |
| 前端 | `frontend/src/modules/` | 按业务拆分，页面缓存、详情按需读取、会话失效清理 |

## 账本版本与兼容

核算为 `fifo-1.0.2`，来源归档为 v1，页面清单为 v2，区间报表阅读为 v4。迁移按 0000–0005 顺序执行。保留完整数据、导出和原始来源下载协议。

同步提交在 D1 batch 起点验证租约，后续语句沿用同一领取标识关联来源和导入。无有效全局导入租约时，状态/连接/每日驱动可以恢复 queued/running 导入。

旧快照基础页面可从完整账本补建，来源上下文读取失败允许重试。条件登记避免并发基础视图覆盖完整上下文。前端缓存上限为 32 项，同快照后台刷新保留详情。

## 验证边界

合成领域/协议测试覆盖对账反例、同步取消与接管、原子发布、归档追加与恢复、旧快照、分页、会话和访问隔离。真实样本须在私有环境与独立 Python 基准比较。全历史计算和对象留存仍随历史增长，不代表已完成长期容量、灾备或全部金融事件验收。
