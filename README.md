# fomo

真实账户核心版：资产总览、持仓、期权、现金与数据对账。前端与后端独立构建、独立运行，同一仓库维护；生产以同域 `/api/v1` 反向代理连接。当前私有发布适配 Cloudflare Workers + D1 + R2。与原方案 PostgreSQL 部署目标的差异见 [架构](docs/ARCHITECTURE.md)。

## 开发与核验

Node.js 24；从项目根目录执行 `npm ci`。在两个终端分别启动：

```sh
npm run dev:backend
npm run dev:frontend
```

前端 http://127.0.0.1:5175；后端 http://127.0.0.1:8787。前端开发服务器将 API 与登录路径转发到后端。回环开发配置与 Cookie 身份模拟仅在显式 `LOCAL_DEVELOPMENT=1` 时启用，不进入生产配置。

首次本地数据库初始化：

```sh
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config backend/wrangler.jsonc --persist-to .wrangler/state --file drizzle/0000_confused_lady_deathstrike.sql
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config backend/wrangler.jsonc --persist-to .wrangler/state --file drizzle/0001_bright_nicolaos.sql
npm run typecheck
npm test
npm run build
```

已经应用的迁移不要重复执行。`npm run build:frontend` 与 `npm run build:backend` 可分别构建；总构建将静态前端与独立 API Worker 组合为部署包，不包含财务报表。Sites 构建插件与平台身份边界保留。

## 数据与 IBKR

原始 XML、回归基准和离线计算文件放在忽略目录 `private/`，不得提交。历史真实样本已在本地与独立 Python 基准核对；账户金额、标的、样本范围与结果只保存在 `private/`。财务金额在后端使用 Decimal，API 按十进制字符串传输。

可以在网站导入 Activity Flex XML；相同文件按 SHA-256 去重，重叠日期按标准化内容比较，冲突修订会隔离并保留现有快照。只有全部对账通过后，D1 事务才切换整套快照指针。原始报表与派生快照存在私有 R2。

IBKR 接口路径：保存连接 → 请求报表 → 记录 ReferenceCode → 等待生成 → 下载原文 → 同一导入/对账链路 → 发布。连接页需要用户自行填写 Flex Token 与 Query ID。协议与异常的模拟测试、历史单次真实 API 联通已分别验证；凭证和账户级记录不随源码分发，生产运行验收尚未完成。

服务器需配置秘密变量 `FLEX_ENCRYPTION_KEY`（32 随机字节的十六进制字符串）。生产通过托管秘密变量配置；本地写入忽略文件 `backend/.dev.vars`。Token 使用 AES-256-GCM 加密存储，接口只返回掩码；密钥与数据库分离。停用连接移除当前保存的密文并停止后续拉取，保留历史报表与已请求的网络响应事实。

目前为手动触发同步；任务状态、重试次数与参考号持久化。报表仍未就绪时保存等待状态，返回连接页会继续处理；没有配置无人值守定时运行。不要把页面轮询描述成定时同步。

## 文档

- [模块与上下文入口](docs/MODULES.md)
- [架构与决策](docs/ARCHITECTURE.md)
- [API 契约](docs/API.md)
- [验收、运行与恢复](docs/RUNBOOK.md)

本地只读行情采集与参考估值已实现；股票营收、复杂公司行动、成交更正、转仓与完整生产运维验收不属于已完成内容。不要将历史样本核验通过描述为整个生产方案已经验收。

## 源码与隐私

GitHub 源码仓库公开可读，直接写入权限仅授予所有者。线上账户看板继续保持 owner-private，公开源码不包含账户数据或生产访问权限。

日常 GitHub 同步：先执行 `npm run github:check` 检查差异，再执行 `npm run github:sync -- --push --message "说明本次代码改动"`。两者均使用隔离副本，只有后者上传源码，不发布线上。完整流程与限制见 [GitHub 同步](docs/GITHUB-SYNC.md)。

GitHub 仅保存代码、通用配置和合成测试。真实 XML、持仓/资金明细、Token、截图、计算结果、数据库及本地运行状态必须保留在忽略的 `private/`、`.dev.vars`、`.wrangler/` 等路径。文档和测试断言也不得写入真实账户值。

无私有样本时，`npm test` 会明确跳过依赖它们的历史测试；这不等于真实样本验收通过。本地重放同时需要原始 XML、独立 `golden*.json` 基准和 `private/golden-expectations.json`，缺少基准不得改为零值或自动生成期望值。

`.openai/hosting.json` 是忽略的本地部署身份配置；干净克隆构建使用 `.openai/hosting.example.json`。部署时单独配置自己的项目与秘密变量，保持 Sites owner-private；源码仓库不包含生产数据或部署凭证。
