# 开发、验证与恢复

本文件只说明通用运行方法。个人报表、金额、日志、凭证和站点身份保存在忽略的 private/、.dev.vars、.wrangler/。

## 本地开发

使用 Node.js 24，执行 npm ci。首次初始化按 drizzle/meta/_journal.json 的顺序应用 drizzle/0000–0011 SQL，已执行迁移不能重复执行。使用 Wrangler --local、backend/wrangler.jsonc 和本机持久目录，不把 --remote 用于本地验证。

按 ACCESS.md 准备本地用途凭证，分别运行 npm run dev:backend 与 npm run dev:frontend。本地身份模拟及设置开关不能用于生产。公开配置不包含生产站点标识。

## 验证

```sh
npm run typecheck -- --incremental false
node --import tsx --test --test-concurrency=2 tests/*.test.ts
python3 -m unittest discover -s collector -p 'test_*.py'
python3 -m unittest discover -s scripts/tests -p 'test_*.py'
npm run build
```

采集器测试如需要官方 SDK，应使用按 collector/requirements.txt 准备的隔离环境。合成 Worker、D1、R2 测试不会调用真实券商或生产站点。iPhone 使用 bash ios/verify-project.sh 和 bash ios/test-core.sh；缺少完整 Xcode 时静态检查不能代替 iOS SDK 编译、签名或真机验证。

金融核心变更必须在私有目录重放真实原始报表并比较独立 Python Decimal 基准。可使用 scripts/verify-source-archive.ts 在临时存储验证原文、归档及页面依赖等价。基准与结果不得提交，也不能以当前实现生成期望值、补零或调整残差来通过。

## 恢复边界

来源摘要冲突、缺失金融证据及未知事件保持隔离。任务依赖领取标识与版本恢复，不允许旧执行回写。回滚先核验根清单及全部依赖，再条件切换活动指针。临时存储故障和内容损坏分别报告。

K 线保持原生周期、已核验时标及来源许可。历史缺口不补造价格，缺失报价不能显示为实时。内容回收默认仅预演；物理删除、数据库恢复、长期容量及生产运维必须单独授权和验收。

GitHub Actions 只测试和构建；源码推送不部署 Sites。公开源码不授予私有网站访问权，Sites 保持 owner-private，seed 和机器调用继续受用途与平台边界保护。
