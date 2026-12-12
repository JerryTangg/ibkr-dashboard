# 模块索引

公开源码索引不包含个人运行记录、账户结果或部署身份。

| 模块 | 主要入口 | 职责 |
| --- | --- | --- |
| 日报与账本 | backend/src/daily-validation.ts、accounting.ts、external-flow.ts | 校验、FIFO、应计、现金与持仓对账；未知事件隔离 |
| 来源与发布 | backend/src/source-archive.ts、account-service.ts、sync.ts、rollback.ts | 原文归档、任务租约、原子活动指针及完整清单回滚 |
| 存储 | backend/src/storage/、ledger-views.ts | 共享内容、不可变页面、受控回收与按页读取 |
| 区间报表 | backend/src/reports*.ts、report-boundary.ts | 按真实期初计算、持久任务恢复、阅读与快照匹配 |
| 行情与采集控制 | backend/src/stock-kline/、stock-quote/、collector-control/、collector/ | 原生周期、历史分页、许可与时效、单机租约及接管 |
| 期权 | backend/src/options*.ts、option-earnings/、option-strike-distance/ | 实际乘数、现金预留、公开公告及行权距离 |
| 自选与研究 | backend/src/watchlist/、research/ | 私有自选与公共上市目录、公开财报和披露材料 |
| 网页 | frontend/src/modules/ | 仅消费 /api/v1、按需加载、会话隔离与响应取消 |
| iPhone | ios/、frontend/src/modules/iphone/ | SwiftUI / WebKit 容器、设备验证与合成预览 |

核算版本 fifo-1.1.0，解析 daily-2，报表阅读 v6，页面清单 v3。数据库迁移按 drizzle 元数据顺序至 0011。新增版本不自动迁移生产。

公开测试使用合成资料；依赖本机历史样本和独立基准的测试明确跳过。真实账户、券商联通、iOS SDK/真机与生产运行分别验收。
