# fomo

私有账户看板，前后端独立构建。React / Vite 前端只消费 `/api/v1`，TypeScript Worker 后端使用 D1 与 R2 保存任务、原始报表及核验快照。

支持账户总览、持仓、期权、现金流水、区间报表、自选股和公开公司财务资料。权威财务计算在后端完成，未知金融事件隔离并保留已有有效账本。

## 开发

使用 Node.js 24，执行 `npm ci`。按 [运行说明](docs/RUNBOOK.md) 初始化本地数据库，再分别运行 `npm run dev:backend` 和 `npm run dev:frontend`。本地身份模拟仅在显式开启开发配置并使用回环地址时有效。

```sh
npm run typecheck
npm test
python3 -m unittest discover -s collector -p 'test_*.py'
python3 -m unittest discover -s scripts/tests -p 'test_*.py'
npm run build
```

无真实私有报表和独立基准时，相关历史测试明确跳过。合成测试不能代替真实样本、券商 API 或生产运行验收。

## 隐私与部署

GitHub 保存源码、合成测试和公共证券参考目录。真实 XML、账户明细、凭证、密码/答案及其哈希、生产身份、数据库、截图、计算结果和个人运行记录不属于公开源码。保持 `private/`、`.dev.vars`、`.wrangler/` 等运行路径不提交。

公开源码不授予生产访问权限。Sites 部署必须保持 owner-private；平台服务入口另有用途受限的应用授权。不要将 API Worker 直接公开，或在公开站点上沿用私有分发边界。仓库工作流只执行测试和构建，不部署网站。

## 文档

- [模块](docs/MODULES.md)
- [架构](docs/ARCHITECTURE.md)
- [API](docs/API.md)
- [访问控制](docs/ACCESS.md)
- [日报更新](docs/DAILY-UPDATES.md)
- [本地运行与恢复](docs/RUNBOOK.md)
- [源码同步安全边界](docs/GITHUB-SYNC.md)
