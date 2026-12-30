# M.77 AI 助手设置 · v1.0.14 开发验收

2026-12-30。本地分支 `feat/m77-ai-settings-v1.0.14` 基于生产分支 `release/m77-store-v1.0.2` 的 v1.0.13（`2e673d8`）。只使用隔离库、虚构资料和模拟供应商。发布标识仍保留 v1.0.13。合并、推送、标签和生产部署等待用户另行确认。

## 老板操作入口

在「系统设置」第二个标签「AI 助手设置」管理。也可从「久未到店排行 → 微信回访 → AI 助手设置」进入。权限依据登录账号的 ADMIN 角色。店长可处理已允许的回访业务，无法读取或写入配置中心。

1. 先核对回访和模型两个开关。首次升级两者均关闭。没有主密钥也能查看与保存非密钥设置。
2. 选择百炼北京工作空间或 DeepSeek，再选文字模型。百炼需提供工作空间 ID。页面只保存一组有效配置。输入新密钥即替换，留空保留，清除须另行确认。更换供应商或工作空间时须同时清除或替换密钥。切换模型、工作空间、供应商或变更密钥自动关闭外部模型。
3. 保存会使旧草稿失效。旧页面提交会被拒绝，刷新后重新核对。连接测试只对已保存配置执行 GET 模型目录查询。它不生成内容，不使用会员信息，不保证该模型有推理权限、额度或可用余额。没有服务器外调许可时按钮禁用。
4. 如将来获准，先单独启用门店回访，默认用本地模板。确认预算和模型后才可单独开启外部模型。生成采用固定提示词和项目占位符，本地替换核准项目。继续人工核对、手动复制和登记回标，系统不自动发消息。

## 配置和计费口径

| 设置 | 初始值 | 行为 |
| --- | --- | --- |
| 回访阶梯 | 仅 31–60 天 | 可多选 0–7、8–30、31–60、61 天及以上。无可靠到店记录仍拦截 |
| 同一号码最短间隔 | 14 天 | 可设 1–90 天，近 30 天最多 2 次不变 |
| 已发后计未回时间 | 48 小时 | 可设 1–168 小时，从已发登记起算，按当前规则重算。连续两次未回暂停 |
| 每日微信上限 | 5 条 | 全店 0–50 条，按北京时间，以已发登记和跨日待回标占位合计，0 禁止新生成与复制 |
| 日、月预算 | 1 元、5 元 | 各 0–1000 元，精度为分，任一为零关闭模型。另有全店每日 10 次调用限制 |
| 生图预留 | 竖版 3∶4 | 可保存方形或全屏画幅，无生图请求和费用 |

这些是开发默认值。营业前还需确认门店参数、凭证留存、项目白名单及 iPhone Safari 和微信内置浏览器复制流程。未分类项目仍按敏感处理。拒收、单独同意、人工暂缓和 30 天限制不随阶梯设置解除。

预算按北京时间自然日、自然月汇总所有供应商和模型的 AiCall。门店锁内按固定短提示词、2048 输入及最多 256 输出 token 预占，每次至少 1000 微元。外部调用在事务外进行，完成后重新核验上下文。有效用量按单价向上取整至微元结算，超时或缺用量保留预占。超过任一限额使用本地模板。内容审核拦截仍停止生成。统计含日/月调用与预估费用、预占、失败、本地模板次数。连接测试不计入生成次数。预估不替代供应商账单，不能限制此密钥从其他系统产生的费用。

单价快照 cn-202612，单位为元每百万 token，顺序为输入、输出。百炼按短上下文，DeepSeek 按高峰缓存未命中计算。启用前复核模型和价格，后续变价须同步更新 `outreachWriter.js` 的 catalog 与 priceVersion。

| 供应商 | 模型 | 输入 | 输出 |
| --- | --- | ---: | ---: |
| 百炼 | qwen3.7-flash | 0.2 | 0.8 |
| 百炼 | qwen3.8-flash | 0.8 | 2.7 |
| DeepSeek | deepseek-flash | 2 | 8 |
| DeepSeek | deepseek-v4-pro | 9 | 27 |

参考 [百炼模型价格](https://help.aliyun.com/zh/model-studio/model-pricing)、[百炼模型目录](https://help.aliyun.com/zh/model-studio/list-models)、[DeepSeek 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 和 [DeepSeek 模型目录](https://api-docs.deepseek.com/zh-cn/api/list-models/)。

## 主密钥及权限边界

- 服务端只在启动时从 `M77_AI_MASTER_KEY_FILE` 指向的绝对路径读取一个独立文件。内容为安全随机 32 字节的标准 Base64。要求进程 UID 持有的普通文件，仅持有人可读，建议 0400，拒绝软链接、宽权限和无效内容。容器场景需单独只读挂载并核对进程 UID。此分支没有新增生产挂载、写入环境变量或配置真实密钥。
- 主密钥与应用代码、数据库及备份分离，单独保管恢复副本。不得复用 JWT、会话、数据库凭据或通过聊天传递。遗失主密钥将无法解密，主密钥与数据库同时泄露或后端进程失陷可能导致 API Key 泄露。当前只有一个密文版本。轮换前应先关闭模型，备妥重新签发方式，核对新主密钥后再重新录入并撤销旧凭据。清除活动记录不会抹除历史备份。
- AES-256-GCM 使用随机 12 字节 nonce、16 字节认证标签和绑定供应商、工作空间、记录及版本的附加数据。数据库仅存版本化密文，尾号在服务端解密后生成。缺主密钥、认证错误时不解密回显、不外调、不覆盖损坏密文。清除仍需明确选择。生产录入需要 HTTPS 和正确的可信代理协议转发。禁止代理或监控采集请求体、授权头和含密钥的调试记录。
- `M77_AI_ENABLED` 必须明确为 true 才允许向供应商发请求。仅此开关不会打开店内回访或生成。旧 `M77_AI_KEY` 和工作空间环境变量不再作为后备。网络目的地固定、禁止重定向、8 秒超时。测试连接每分钟每 IP 最多 5 次。前端不保存到浏览器存储，不自动重放含密钥的写请求。
- `GET /api/ai/settings` 只返回设置白名单、状态、尾号和统计。`PUT /api/ai/settings` 在门店锁内校验 revision、加密写入、递增版本并审计非密钥变更。`POST /api/ai/settings/test` 只收 revision。原 `PATCH /api/ai/policy` 在锁内重新校验可用性。通用公开配置无 AI 字段。

## 变更位置和迁移

- 后端 `backend/app` 内的 Prisma schema、`20261230113000_ai_settings`、`src/services/aiSettings.js`、回访路由与四个回访服务、服务端日志脱敏、`tests/outreach`。本次只增加 AiSettings 表与 OutreachPolicy 四列，初始设置行无密钥，升级时关闭两个开关并递增 revision。未改既有四份触发器。
- 前端 `frontend/app` 内的 SettingsView、AiSettings、回访 API 及请求拦截器、排行、待回标和抽屉，附交互测试。未增加应用依赖。
- 如获准发布，先核对线上版本、结构与备份，再迁移和切应用。旧版回退前须关闭门店回访与模型，保留新增表列与触发器，保持旧版环境密钥缺省。恢复后复核开关和版本。不自动重试中断的 MySQL DDL。

## 本机验收与复验

Node 24.16.0、Prisma 7.8.0、MySQL Community 8.0.27。测试共 126 项通过，0 失败，0 跳过。另执行 HTTP 角色矩阵及浏览器检查。

| 验收 | 结果 |
| --- | --- |
| 真实 MySQL 隔离迁移 | 旧版备份、既有回访迁移中断及恢复、v1.0.13 基线上开启状态升级到新结构、34 份迁移、4 个触发器、Prisma 无差异、旧版注销清除兼容 |
| 后端 | 40 项回访流程、37 项规则及回归、7 项设置专项、2 项模拟支付和手机号登录 |
| HTTP | 4 角色加匿名共 5 种身份直调 11 个接口。验证登录、续期、退出、公开配置隔离、无主密钥拒存和非密钥设置写入 |
| 前端 | 34 项回归、6 项 jsdom 组件交互、全量 ESLint 与 Vite 构建。浏览器用模拟接口检查设置组件的禁用态、窄栏、供应商联动和保存 |
| 收尾 | 隔离库两开关为 0，密钥为空，HTTP 冒烟无模型调用记录 |

使用 [原隔离库准备流程](ai-outreach-review-2.md) 和全新空测试库。先确认 `NODE_ENV=test`、`M77_AI_ENABLED=false`、本机端口 13439、库名 `m77_ai_test`。清空测试进程的供应商密钥及主密钥路径，绝不能使用生产库。依次在 `backend/app` 执行以下命令。

```sh
./node_modules/.bin/prisma validate
./node_modules/.bin/prisma generate
node --import tsx tests/outreach/mysql8-rehearsal.mjs
node --import tsx --test tests/outreach/settings.test.js
node --import tsx tests/outreach/http-smoke.mjs
ADMIN_USERNAME=owner-test MANAGER_USERNAME=manager@m77.demo node --import tsx --test tests/outreach/rules.test.js tests/upgrades/member-inactivity.test.js tests/upgrades/appointment-delete-unit.test.js tests/audit/log-request.test.js tests/m1/*.test.js
```

在 `frontend/app` 运行以下命令。jsdom 31.3.0 装在临时测试目录，`JSDOM_MODULE_PATH` 指向其 `lib/api.js` 绝对路径。

```sh
node --test tests/*.test.js
node --test tests/browser/ai-settings.test.mjs
./node_modules/.bin/eslint .
./node_modules/.bin/vite build
```

未验真实供应商鉴权、模型生成、账单、生产 HTTPS 代理与容器挂载、生产迁移、真机复制和完整生产 UI。没有开通或计费调用 API，没有向外部发送会员资料或消息。
