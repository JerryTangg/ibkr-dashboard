# API v1

除专用平台服务入口外，全部要求 Sites 注入的用户身份；未登录 401。POST 还要求同源 Origin，跨域 403。读取返回 `Cache-Control: private, no-store`。失败统一 `{error, message?}`，不返回堆栈或原始券商错误 URL。

| 方法与路径 | 契约 |
|---|---|
| GET `/api/v1/data` | `null` 或完整只读 `Snapshot & {snapshotId}`；类型见 `backend/src/accounting.ts` |
| GET `/api/v1/status` | `{jobs, sources, snapshots}`，按时间倒序的有界列表 |
| GET `/api/v1/status?view=import` | `{activeSnapshotId, asOf, optionsConfiguration, pending}`，一次读取当前活动快照标识和是否有排队或运行中的导入。全局导入租约缺失或到期时触发 queued/running 任务恢复。空账本的标识为 `null`。 |
| POST `/api/v1/sources?name=x.xml` | 原始 XML body，20 MB 上限；返回 `{hash,name,duplicate}`，仅归档不发布 |
| POST `/api/v1/imports` | JSON `{hashes:string[]}`，必需 `Idempotency-Key`；202 返回持久任务 |
| POST `/api/v1/imports/:id/resume` | 继续排队/失败/过期租约任务；已发布/隔离任务 409 |
| POST `/api/v1/rollback` | JSON `{snapshotId}`，恢复一份完整有效快照并审计 |
| GET `/api/v1/export` | 下载当前完整 JSON 快照 |
| GET `/api/v1/sources/:hash` | 下载已归档的原始 XML |
| GET `/api/v1/connection` | 脱敏连接状态与同步任务；触发到期的持久重试任务 |
| POST `/api/v1/connection` | `{token,queryId,expiresAt?}`；加密保存；不回传 Token |
| POST `/api/v1/connection/disconnect` | 停用连接并移除当前凭证密文，保留历史数据 |
| POST `/api/v1/sync` | 202 请求最新可用日终报表；活动同步复用，下载后复用导入流水线 |

金额与数量为十进制字符串，日期为 `YYYYMMDD`，任务时间为 ISO UTC；UI 使用 Asia/Shanghai 展示运行时间。日期范围、FX、成本、持仓、收益均来自同一 `snapshotId`，不要拼接不同时刻的接口数据。

`/api/v1/seed` 专供初始私有服务导入，依赖已验证的 owner-private Sites dispatch 边界与平台 bearer；不能用于公开 Site，也不接受浏览器 Origin。生产部署不可绕过平台直接公开 API Worker。


## 账户页面读取

互动页面使用下面的视图，均要求现有会话，并携带 `snapshot=<活动标识>`。响应带 `snapshotId` 与 `asOf`，金额为十进制字符串。无参数的 `/data` 与完整导出继续提供完整账本。数据页的日期直接读取 import 状态；`optionsConfiguration` 是现金管理配置的 SHA-256 指纹。

| 查询参数 | 返回内容 |
|---|---|
| `view=overview` | `{snapshotId,asOf,latest,averageCosts,allocation,performance}`，latest 含前四大股票，performance 含累计盈亏及末日 MWR。图表独立调用 performance。 |
| `view=positions` | `{snapshotId,asOf,latest,averageCosts}`，包含当前现金及全部持仓。 |
| `view=options` | 持仓视图加 `options,events,optionsSummary,configurationKey`。可传 `configuration=<optionsConfiguration>` 核对配置版本。 |
| `view=cash&page=1&currency=USD&type=Dividends` | `{snapshotId,asOf,latest,rows,total,page,currencies,types}`，筛选后每页 20 条，筛选目录为全量目录，页码超出当前总页数时收敛到末页。 |
| `view=detail&conid=123` | `{snapshotId,asOf,latest,averageCosts,trades,option,assignments}`，仅该合约的当前持仓、倒序成交和关联事件。 |

快照切换返回 HTTP 409 和 `SNAPSHOT_CHANGED`；现金配置切换返回 409 和 `CONFIGURATION_CHANGED`。缺少快照参数、非法 view/页码/筛选为 400，未知合约为 404。页面读取遵循 `private, no-store`。旧快照首次访问时补建并登记不可变视图，旧核验版本保留在完整账本中。基础持仓、现金、详情及 TWR 的补建不依赖原文；总览、期权及 MWR 在来源上下文读取成功后升级。来源暂不可读会返回失败，恢复后可重试，避免把临时错误固化为缺失金额。

## 按期间获取与阅读报表

与账户增量同步分开；以下均要求互动访问会话，POST 还要求同源及 CSRF。仅归档报表，不更改活动快照。

| 方法与路径 | 契约 |
|---|---|
| GET `/api/v1/reports?page=1` | `{jobs,total,configured,latestDate}`；每页 20 项；恢复到期的待处理任务 |
| POST `/api/v1/reports` | `{from,to,refresh?:boolean}`，日期 `YYYYMMDD`；必需 `Idempotency-Key`；202 返回持久任务。有效范围含首尾最多 365 天，不晚于服务端可请求日期；原已完成期间默认复用，`refresh:true` 重新获取 |
| GET `/api/v1/reports/:id` | `{job,report}`；任务完成前 report 为 null，完成后返回固定版本的元数据、期间指标、曲线、分类与覆盖情况；不返回内部引用码或凭证 |
| GET `/api/v1/reports/:id/rows` | `section=summary/positions/trades/cash/income/other`，可选 `page/q/type/currency/group`；返回 `{rows,total,page,currencies,types,available}`，每页 20 条 |
| GET `/api/v1/reports/:id/rows/:rowId` | 固定版本单条来源记录；包括区段和日报序号 |

待处理的 `job` 带有 `pollAfterMs`，表示从收到响应开始到下次查询的建议毫秒数。查询到期任务时，服务端最多短等 1.5 秒以取得本次处理结果，已完成即可在该响应中返回概览。较慢的下载继续持有同一任务租约。页面进入后台时暂停检查，返回后继续。

显式 `refresh:true` 会重新请求券商。相同连接、请求期间、原文件 SHA-256 和阅读版本全部匹配时，新任务通过 `duplicateOf` 关联已有分析。新旧任务 ID 都可用于读取。文件内容有变时分别归档。历史单文件版本仍可打开，后端在首次读取时补存独立概览。

原始文件继续从受保护的 `/api/v1/sources/:hash` 下载。分类 `available:false` 表示来源未提供，不等于零条；指标缺失用 null 与原因表达。报表日期及原始金额保持来源语义，前端不重新计算账户账本。报表及账户更新共享持久 Flex 请求间隔；待处理任务在返回列表 / 详情时恢复。任务和范围索引使用既有 `app_state` 命名空间，报表视图使用私有 R2，无新增数据库迁移。

## 私有自选股

| 方法与路径 | 契约 |
|---|---|
| GET `/api/v1/instruments/search?q=` | 登录并解锁后搜索三地后端目录，最多返回 30 条证券及其市场、交易所、原代码、名称和币种 |
| GET `/api/v1/watchlist` | 返回所有者的 `{revision,items}`，每只证券携带可缺值的行情；首次为空 |
| PUT `/api/v1/watchlist/items/{id}` | 幂等追加目录中存在的证券，例如 `HK:00700`；返回当前名单 |
| PATCH `/api/v1/watchlist` | 提交 `{revision,ids}`，同一次写入保存所留股票与次序。409 表示另一设备已更新 |
| GET / POST `/api/v1/market/service/watchlist` | 行情专用服务凭证；GET 读采集名单，POST 交付 `{revision,collectedAt,quotes}`。单批最多 100 笔，校验证券、币种、数值与来源时间；涨跌由后端用可比前收计算 |

写入私有名单需同源与会话 CSRF 校验。行情凭证仅供机器入口使用。数值以十进制字符串或 `null` 传输。网页不接触采集凭证或原始供应商响应。
## 个股投研接口补充

2026-12-08。两个接口均要求所有者已解锁会话，返回私有禁止缓存的 HTTP 响应。后端对公开来源保留六小时数据缓存，过期时优先显示旧内容并重新核对；失败和部分结果不替换成功缓存。

- `GET /api/v1/research/:listingId` 返回证券身份、财务指标、按单季／累计／年度区分的期间、原币数值、计算同比、来源、核对时间和可用官方目录。证券 ID 使用目录中的上市地与代码，例如 `NASDAQ%3AMSFT`。
- `GET /api/v1/research/:listingId/materials?period=2025-06-30%3Aquarterly` 返回该已知期间的原始报告和会议资料。无效证券或未取得的期间返回 404。上游暂不可用时返回可辨识的问题与目录入口。

字段类型位于 `backend/src/research/types.ts`。每个差额生成的单季值标记 `derived`，期末余额保持原值，每股收益仅展示直接取得的数值。

指标定义在 `indicators[]`，包含 `id`、名称、五种分类之一、单位和口径说明。各期的 `indicatorValues[id]` 返回以下字段。

| 字段 | 含义 |
|---|---|
| `value` | 十进制字符串或 `null`。百分数以 68.82 表示 68.82%。金额为报告原币，`times` 为倍数，`turns` 为周转次数。 |
| `change` | 与上年可比期间的绝对或相对变化。百分数类返回百分点，倍数与次数返回本单位差值，金额返回同比百分数。缺少可比上期、金额同比基数非正时返回 `null`。 |
| `reason` | 指标缺值时的原因，例如缺少期初权益或分母不适用。 |
| `inputs` | 五项计算型盈利比率有值时附分子、分母的原始金额与名称，单位为当期报告原币。 |

`roe` 使用期初与期末归母权益均值。`weightedRoe` 是 A 股披露序列，两者独立。年度、累计、单季分别匹配币种、准则和期间。报告期 ID 使用实际截止日与口径，展示标签按公司财年生成。
