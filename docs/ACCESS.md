# 独立访问密码

在 Sites 平台身份后验证独立密码，限制同平台身份的普通网页和业务 API 访问。站点后台、数据库及部署权限属于管理信任边界；已解锁的同一浏览器在有效期内仍可访问。

## 本机首次使用

1. `npm run access:prepare` 仅添加鉴权表，生成不同的行情 / seed 机器凭证，将哈希追加到 `backend/.dev.vars`，保留 Flex 加密密钥和其他变量。原始机器凭证留在 `private/access-runtime/machine.json`（600，目录 700）。重复执行核对凭证，不一致时拒绝覆盖。
2. 启动 `npm run dev:backend` 和 `npm run dev:frontend`，本机入口为 `http://127.0.0.1:5175`。
3. 平台登录后，在本机表单自行填写密码、确认密码、自定义问题、私密答案。密码与答案均至少 8 个字符，无强制字符组合；不要使用券商密码或把内容发进聊天。保存后进入账户。
4. 忘记密码时，在同一表单回答问题并提供新密码；后端验证答案后才改密，并撤销全部旧会话。

首次设置要求本机配置 `LOCAL_DEVELOPMENT=1`、`ACCESS_LOCAL_SETUP=1`、loopback URL 和同源请求。独立初始化锁与配置原子写入，并发只有一个获胜者；删除配置不会重新开放设置。生产配置不含这些本机开关。没有仅凭平台身份修改问题 / 答案或清空设置的接口。

## 协议

- 未解锁只开放明确列出的 access 状态、问题、登录、设置、恢复入口，仍要求平台身份及必要的同源检查。其余互动 `/api/v1` 默认拒绝，涵盖账户、状态、行情、连接、同步、导入、导出、原始下载、恢复和回滚；数据读取 / 副作用前检查，成功响应返回前复查。
- 服务端随机 256 位会话只保存令牌哈希，绑定平台所有者与密码版本。生产 Cookie 为 `__Host-fomo_access`、Secure、HttpOnly、SameSite=Strict、Path=/；loopback 开发另用本机 Cookie。重复 Cookie 拒绝。默认闲置 15 分钟、绝对 8 小时，无长期免密。
- 读取、行情 / 任务 / 会话状态轮询均不续期。只有同源且带会话 CSRF 的 `access/activity` 更新服务端时间；前端仅在真实键盘、触摸、点击或滚动后发送，最多每 30 秒一次。过期会话不能复活。
- `AccessGate` 控制业务挂载；`apiFetch` 取消请求并隔离旧响应。页面隐藏 / pagehide 时同步隐藏并卸载，返回时重新验证；跨标签只传失效事件，不在 localStorage 保存解锁状态或秘密。截止定时器清理页面，每 15 秒另复核服务端撤销。敏感响应 no-store。
- 变更要求同源、请求标记及会话 CSRF；登录前的设置 / 登录 / 恢复由同源和自定义请求头保护。存储或配置故障保持拒绝 / 503。

## 哈希与限速

密码和答案分别使用随机盐的原生 scrypt：N=32768、r=8、p=3、32 字节输出、约 32 MiB 工作内存（64 MiB 上限）。依据 [Workers crypto 支持范围](https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/) 和 [OWASP scrypt 参数](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt) 选型；未采用快速哈希或运行时降级。原生 Argon2 不受当前 Workers 支持。

隔离 workerd 已运行完整参数，并与独立 Node scrypt 比对。并发初始化墙钟只衡量本机执行，不代表生产计费 CPU；上线前须按目标配额核对 CPU、并发内存及超时，不降低哈希强度来掩盖超限。

D1 在慢哈希之前原子预占次数，分别按用户、来源、全局持久计数。登录每 15 分钟 10 次；初始化和恢复各每小时 5 次；全局阈值为对应单用户的 3 倍。成功、失败及格式错误均计数，成功不清零；固定窗跨 Worker 重载与并发生效。

## 私有服务与采集器

Sites 保持 owner-private，seed 仍专用于私有平台验证。生产机器调用同时需要平台服务授权和独立应用凭证。

- `MARKET_SERVICE_TOKEN_HASH` 只授权 `market/service/manifest`、`quotes`、固定 SPY / QQQ 历史数据的 `benchmarks` 和无账户数据的 `health`。`benchmarks` GET 返回最小回补日期计划，POST 归档并验证未复权日线、交易日历及公司行动，不写账户账本。原 `market/service/status` 已删除。
- `SEED_SERVICE_TOKEN_HASH` 只授权 seed 上传、提交和最小任务状态，不返回快照、NAV、完整结果或原始错误。两个凭证必须不同；缺失 / 相同 / 错误以及带 Origin 均拒绝。
- `X-Fomo-Service-Token` 不能访问互动账户、下载或密码管理，即使附带平台身份 / 浏览器 Cookie 也不能混用。前端不持有平台服务 Token。
- 采集器隐藏 stdin JSON 新增 `market_token`；生产仍需 `site_url`、平台 `service_token`。本机运行 `npm run collector:local -- --python <既有虚拟环境 Python>`，从私有文件经 stdin 传入秘密，先检查不含账户数据的 health。默认 Python 为 `private/collector-venv/bin/python`，环境不同用 `--python` 指定。无需券商登录密码。
- seed 工具始终隐藏读取 `{token, seed_token}`；本机可省平台 token。只接受裸 loopback / Sites HTTPS origin。两种客户端均拒绝重定向，不以参数或日志传秘密。

## 验收边界

本轮完成本机隔离鉴权 / 协议、桌面 / 手机与既有领域回归。合成凭证只用于临时库；真实库仅新增鉴权表和机器配置，真实访问密码 / 答案保持未设置。未改金融核心、活动账本或 Flex 密文，未进行券商同步、交易或网关登录。

此前阶段未部署；本次发布状态见 `docs/RUNBOOK.md`。生产首次配置使用 `ACCESS_PROVISIONING` 私密环境变量，只包含现有密码 / 答案的 scrypt 哈希、问题、重新生成的配置版本、准确站点 origin 和已确认的站点平台所有者 ID。不复制本机会话，不把 `local_owner` 当线上所有者。

仅匹配所有者在指定 HTTPS 站点读取访问状态时可原子初始化已有鉴权表；同一初始化锁防止覆盖或删除后重新开放。没有新增浏览器管理接口，不接受访客提交迁移配置，原本机设置入口在生产继续关闭。初始化确认后从 Sites 环境配置移除该变量并再次发布，使其不再留在活动 Worker。实际 Cookie / 分发与生产配额检查单独记录；不以本机哈希耗时代替生产运行验收。
