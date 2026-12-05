# 架构与实施边界

## 已采用

- 独立 React 19 + Vite 前端：静态产物 `frontend/dist`，开发端口 5175。
- 独立 TypeScript Fetch API 服务：`backend/src/index.ts`，开发端口 8787；可独立构建为标准 Cloudflare Worker。
- 版本化 `/api/v1`，财务计算与券商凭证只存在于后端；前端不依赖 Next、Vinext、RSC 或服务端组件。
- 生产同域部署：网关将 `/api/v1/*` 交给 API，页面和静态资源交给 `ASSETS`。两套构建输出分别保存后组合发布，并不将服务端结果嵌入前端 JS。
- 托管 ChatGPT 登录与 owner-private 站点访问边界。交互 API 校验已注入的身份，写入另校验 Origin。所有财务 API 禁止缓存。
- D1：来源索引、任务、同步状态、快照清单、原子活动指针与审计。R2：原始报表与派生 JSON 快照。原文按哈希寻址，计算版本 `fifo-1.0.0`。

## 与原生产方案的差异

原方案以 PostgreSQL、对象存储、Web/API 与后台任务进程为目标。本阶段利用现有 Sites 托管部署，采用 D1 + R2 和 Worker 后台执行，保留原文、任务状态、幂等键、租约和原子发布边界。不能声称已实现 PostgreSQL PITR、常驻队列、20 个交易日影子运行或运维 SLO。

若后续迁至长期独立服务器：前端静态构建可原样部署；`accounting.ts`、`flex-client.ts` 无 Cloudflare 依赖可复用；需要替换 `store.ts`、`sync.ts` 的 D1/R2 适配，接入 PostgreSQL 事务、对象存储和持久作业调度器。不能把代码的职责分离描述为已经提供两台独立生产服务器。

## 可信账本

XML 解析禁止 DTD/实体/XInclude，限制体积 20 MB、深度 24、节点数与日报数。按天解析并压缩到必要字段，避免在 Worker 内同时保留完整 XML 树。当前样本领域计算本地堆占用约 46 MB；该数值不是生产平台容量保证。

Trades 仅接纳 EXECUTION；汇总及 Lot 不作为第二笔交易。换汇拆分两个币种；佣金成交日入账，本金/税款按结算日。OptionEAE 只关联成交，不再次记现金。空头期权指派先结转权利金，再处理股票交割。价格、汇率与应计项使用券商值；TWR 串联券商日收益率。

范围为单账户、USD 基础币种、FIFO、美股/港股/ETF、观察到的股票期权生命周期、USD/HKD/EUR 现金。期初必须从空仓且现金余额可识别的日报开始。未知资产、更正、转仓、公司行动、不同版本重叠日报进入隔离流程。

## IBKR 安全与重试

仅向固定 IBKR HTTPS 主机发送请求，不跟随响应中的任意 URL，也不接受用户提供的抓取地址。错误文本采用允许列表，不向日志或客户端传播包含 Token 的 URL。请求带 20 秒超时，报表限制 20 MB。

连接 Token 使用 AES-GCM，随机 96 位 IV；密钥由托管秘密变量提供。连接 epoch 在请求与发布前复核；更新或停用凭证使旧同步任务失效。每连接只允许一个活动同步任务，间隔至少 10 秒，未就绪/网络故障有上限退避；失效凭证停止重试。

官方协议参考：[请求报表](https://www.interactivebrokers.com/docs/web-api/api-reference/send-request)、[下载报表](https://www.interactivebrokers.com/docs/web-api/api-reference/get-statement)、[错误码](https://ibkrguides.com/orgportal/performanceandstatements/flex3error.htm)。
