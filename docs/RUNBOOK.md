# 本地运行与恢复

公开说明不包含个人运行记录、站点标识、账户日期范围、金额、权限或秘密配置值。

## 初始化与迁移

安装 Node.js 24 依赖后，使用本地 Wrangler 与 D1。首次初始化按顺序应用 `drizzle/` 中 0000 至 0005 的 SQL，覆盖基础账本、同步、访问控制、同步领取标识、来源归档与页面清单。已应用的迁移不得重复执行，升级前先在私有路径保存数据库备份。

```sh
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config backend/wrangler.jsonc --persist-to .wrangler/state --file drizzle/0000_confused_lady_deathstrike.sql
```

其余迁移使用同一命令并替换为相应 SQL 文件。线上迁移须单独按部署环境核对，不能把本地数据库当作生产库。

按 [访问控制](ACCESS.md) 准备本地访问与用途凭证。真实凭证只放在忽略的运行路径，通过隐藏输入使用。分别运行 `npm run dev:backend` 和 `npm run dev:frontend`。

## 修改后检查

```sh
npm run typecheck
npm test
python3 -m unittest discover -s collector -p 'test_*.py'
python3 -m unittest discover -s scripts/tests -p 'test_*.py'
npm run build
git diff --check
```

依赖私有样本的历史测试必须有独立基准，缺失时明确跳过。金融核心变更还应在私有目录重放原始报表，使用独立 Python Decimal 比较净流、现金、结算、NAV、收益率、成本及指派归属。禁止用当前实现生成期望值、填零或调整残差来获得通过。

`scripts/verify-source-archive.ts` 可在临时 Miniflare 中比较原文与归档路径，输入和输出必须保留在私有目录。历史样本、模拟协议、真实 API 联通与生产运行分别验收。

## 任务与故障

- 同步取消或更新连接后，旧领取标识不得回写或安排重试。临时网络/存储异常使用有界重试。
- queued/running 导入在全局租约缺失或到期时可由状态入口恢复；failed/quarantined 保留人工处理边界。不得跳过对账发布。
- 来源归档损坏从哈希核验原件重建；原文不可恢复时保留旧快照并报告原因，不覆盖原始资料。
- 页面返回 409 时重新读活动指针，有界重试；来源暂不可读时允许后续重试，金额不可用须说明原因。
- 回滚只选择完整有效的历史快照并写审计。备份、恢复、对象清理及长期容量须单独演练。

## 上传与发布

GitHub 只同步审查后的源码树，沿用远端干净历史，不推送原开发目录历史、标签或私有资料。公共证券参考目录须核对来源、固定字段与用途，不能把账户快照伪装成 JSON 源码。自动扫描会拦截未知数据文件和金融核心变更，需完成单独审查及私有财务验证。

公开技术文档与本地个人运行记录分开维护。GitHub Actions 只执行测试和构建；GitHub 推送不等于 Sites 发布。生产部署需另行明确授权，保持 owner-private 与原有访问边界。
