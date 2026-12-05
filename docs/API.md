# API v1

除专用平台服务入口外，全部要求 Sites 注入的用户身份；未登录 401。POST 还要求同源 Origin，跨域 403。读取返回 `Cache-Control: private, no-store`。失败统一 `{error, message?}`，不返回堆栈或原始券商错误 URL。

| 方法与路径 | 契约 |
|---|---|
| GET `/api/v1/data` | `null` 或完整只读 `Snapshot & {snapshotId}`；类型见 `backend/src/accounting.ts` |
| GET `/api/v1/status` | `{jobs, sources, snapshots}`，按时间倒序的有界列表 |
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
