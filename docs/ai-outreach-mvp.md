# M.77 橙档回访 · 本地开发与自测记录

> 本页为首个提交的历史记录。当前授权、复制、门店双开关、频控、迁移和复验结论以[审查整改记录](ai-outreach-review.md)为准。

2026-12-29 · 分支 `feat/m77-ai-outreach-mvp-20261229` · 基线 `release/m77-store-v1.0.2` 上的 v1.0.12（`6fadf296c89e5f75663d19a6b8911ee3635e1954`）。依据经营者批准的《M77_AI助手设计与开发方案_2026-12-29.md》P0。**只在本地完成开发和自测，未独立验收，未合并、推送、发布或改动生产环境。**

## 店内操作预览

在原有「久未到店排行」找到橙档会员，点「AI 回访」。其他档位只开放「联系偏好」。本版不含海报、其他档位文案、群发或发送接口。

1. 核对姓名、尾号、上次到店日和授权。无授权记录默认拦截。只有老板可以凭有效授权登记同意，凭证只填可追溯的字母、数字、下划线或短横线编号。店长可以登记拒收、暂缓和回复。收银员、美容师没有新增权限。
2. 查看上次项目的日期和来源，选择是否提及。近 180 天最多取最近 6 个有效到店日，满 3 天才展示平均间隔。常做项目还须至少出现 2 天且没有并列第一。过往间隔长于当前间隔时建议暂缓。
3. 点「生成回访文案」，选自然或简短。可在本地修改称呼、经办人、项目、美容师、间隔天数和对应项目余次，修改这些选项不另调模型。仅本人核对后复制。主动改写须自行核实内容，关键词检查无法代替审核。
4. 自行在微信发送，回来分别标记「我已手动发送」或「未发送」。复制只记复制。客户拒收时立即登记，登记异常则先线下记录并停止联系。不从私人微信读取真实发送、回复或投诉。

**虚构样稿**　小雅 38 天未到店，上次为水润补水护理，授权齐全且没有待核实预约。以下是本地简短模板拼接结果，未调用模型。

> 小雅你好，我是M.77美肤空间的小美。想再做上次的水润补水护理的话，工作日还是周末更方便？
>
> 直接回复这条微信就能联系我。不想再收提醒，跟我说一声就好。

## 项目识别与主要限制

| 数据情况 | 实现行为 |
| --- | --- |
| 有真实消费或未撤销的扣次 | 复用排行的北京时间自然日计算，消费只取 NORMAL 和 PENDING。忽略未来记录、办卡和充值。不会拿套餐名、常做项目或可用卡反推上次服务 |
| 上次只有一个可靠项目 | 扣次快照和当前名称一致，名称通过保守词表且无冲突时默认勾选。可取消引用 |
| 同日多项目、仅有消费明细、项目更名 | 聚合同日记录，默认通用称呼。仅有消费明细时缺历史名称快照，需人工确认。矛盾或敏感名称不进入候选。门店特殊简称可能需要补入词表 |
| 没有同项目可用次卡 | 可以提及可信的历史项目，不提示余次。需服务 ID、名称和有效卡匹配，项目可用，默认不写具体次数。仅暂停卡先核实 |
| 不符合联系条件 | 仅开放 ACTIVE 且真实到店后 31–60 天的会员。未同意、拒收、暂缓、待核实预约、发送记录待核对均阻断。至少间隔 14 天，滚动 30 天最多 2 次，连续两次未回暂停，回复或再到店后重新判断 |
| 资料变化、重复操作 | 生成后和复制前重查。联系方式只返回尾号。草稿 30 分钟内复核，复制前占用 10 分钟。已复制但未登记结果的记录继续拦截。关闭抽屉不保存正文。复制后离开系统的文字无法远程撤回 |
| 注销、恢复和清除 | 注销后清除正向授权，保留拒收。恢复时需重新确认同意。彻底清除时同事务删除偏好、解除调用记录与会员的关联 |

## 技术与费用

- 新迁移只创建 `MemberOutreach`、`AiCall` 及相应索引、外键，不回填历史同意。部署前必须先验证新表可用。会员注销和彻底清除的事务也会访问新表。外调开关仅控制模型请求，无法回退数据库依赖或关闭联系偏好。
- 只调用受控文字接口。`GET/PATCH /api/ai/outreach/:memberId` 查询和登记偏好，`POST /api/ai/copy` 生成，`POST /api/ai/copy/:id/check` 复核，`POST /api/ai/copy/:id/event` 记录结果，`GET /api/ai/usage` 仅老板可见。保留现有登录和权限边界。没有批量入口。
- 模型默认关闭。仅在获准后由服务端安全注入 `M77_AI_KEY`、北京工作空间标识 `M77_AI_WORKSPACE`，并显式设置 `M77_AI_ENABLED=true`。不要在聊天、前端、Git、普通日志或测试库填写密钥。没有任何开通、充值、配置或付费操作。
- 按方案预设 `qwen3.7-flash`，只提交固定任务和 `{{SERVICE}}`。店内系统核对并替换名称，称呼和权益由浏览器添加。不把会员标识、手机号、项目名、经办人或备注发给模型。调用表只保存状态、摘要、用量与操作时间等元数据，不保存提示词和正文。
- 全店每日最多 10 次，本月 5 元，80% 提醒，单次预占 0.001 元。金额以微元记，按方案费率估算，正式启用前复核账户和计价。相同请求号不重复调用。8 秒超时不自动重试，未知费用保留预占。超限、不可用、格式不合格时仍须满足联系条件才能使用固定模板。内容拒绝直接停止。
- 本版不自动清理 90 天历史或自动汇总账单。试用前确定记录留存、授权凭证和投诉核实流程。未经核实的活动不能插入。

## 自测证据

使用 Node 24.16、Prisma 7.8，测试记录均为虚构。共 69 项通过，0 失败、0 跳过，含 31 项新增和 38 项既有测试。

| 范围 | 结果 | 覆盖重点 |
| --- | --- | --- |
| 后端规则与既有回归 | 30/30 | 档位边界、项目冲突、错配权益、频率、无授权、权限、日志、预约删除、模拟模型请求和响应 |
| Fastify 注入与数据库流程 | 16/16 | 真实 SQL、模拟身份和模型、撤回与重放、月预算和日限额、复制占用、混合结算、注销恢复及清除、现金收银与套餐扣次重试、旧稿失效 |
| 前端全套 Node 测试 | 23/23 | 生成、复核、复制、手动确认、拒绝剪贴板、过期草稿清空、权益和文案校验、原有组件工具与构建资源 |
| 额外检查 | 通过 | Prisma 校验、生成客户端、迁移差异比对、后端变更文件语法检查、前端 ESLint 和 Vite 构建 |

本机不允许数据库监听 TCP 或 Unix 套接字。测试使用临时 MariaDB 13 离线模式，禁用网络。先在空库执行历史迁移，加入虚构会员后执行新增迁移，核实原会员保留、偏好默认 UNKNOWN、删除时外键级联或置空。接口测试通过临时适配器将 Prisma 生成的 SQL 交给同一隔离实例执行。适配器仅用于本次本机自测，没有改动业务数据库驱动。测试验证了请求交错和重复提交，未验证真实多连接锁竞争。

### 在具备独立测试库的环境复验

以下命令只适用于没有真实凭据和会员数据的本地测试工作副本。预先准备仅供测试、已应用迁移的空库 `127.0.0.1/m77_ai_test`，用本地安全配置提供 `DATABASE_URL`，不要复用线上配置。接口测试会写入、清理带随机前缀的虚构数据，不能指向共享环境。

```sh
cd backend/app
export NODE_ENV=test M77_AI_ENABLED=false SMS_PROVIDER=mock WECHAT_MOCK_ENABLED=false
./node_modules/.bin/prisma validate
./node_modules/.bin/prisma generate
ADMIN_USERNAME=owner-test MANAGER_USERNAME=manager@m77.demo node --test tests/outreach/rules.test.js tests/upgrades/member-inactivity.test.js tests/upgrades/appointment-delete-unit.test.js tests/audit/log-request.test.js tests/m1/shop-access.test.js
node --import tsx --test --test-concurrency=1 tests/outreach/flow.test.js
cd ../../frontend/app
./node_modules/.bin/eslint .
./node_modules/.bin/vite build
node --test tests/*.test.js
```

### 合并前尚需验证

1. 在独立 MySQL 8 用原生连接池进行迁移和恢复演练，验证双店员同时操作、月末并发预算、登录与全局审计、各类支付和退款。已测的是部分核心路径。
2. 本机浏览器自动化进程启动失败。现有 Vue 测试采用内存渲染，替代了 Element Plus 控件和系统剪贴板。需在桌面浏览器和 iPhone 实测抽屉排版、编辑、长按复制、系统权限及退出后再进入。
3. 由经营者审核虚构样稿、授权记录和项目简称。有需要时只提供不含个人资料的项目名称与对外简称。真实百炼、费用和网络链路未联调。未经另行确认不启用、不试发。
4. 独立验收针对固定提交开展，合并和部署分别等待经营者授权。没有改动版本号或发布标签。

## 分支文件清单

| 位置 | 文件 |
| --- | --- |
| 后端数据 | `backend/app/prisma/schema.prisma`、`backend/app/prisma/migrations/20261229190000_ai_outreach/migration.sql` |
| 后端入口与权限 | `backend/app/src/server.js`、`backend/app/src/utils/shopAccess.js`、`backend/app/src/routes/members.js`、`backend/app/src/routes/outreach.js` |
| 后端服务 | `backend/app/src/services/outreachContext.js`、`backend/app/src/services/outreach.js`、`backend/app/src/services/outreachWriter.js` |
| 后端测试 | `backend/app/tests/outreach/rules.test.js`、`backend/app/tests/outreach/flow.test.js` |
| 前端 | `frontend/app/src/components/InactivityRanking.vue`、`frontend/app/src/components/OutreachDrawer.vue`、`frontend/app/src/api/outreach.js`、`frontend/app/src/utils/outreach.js` |
| 前端测试 | `frontend/app/tests/outreach.test.js`、`frontend/app/tests/outreach-drawer.test.js` |
| 本次记录 | `docs/ai-outreach-mvp.md`、`HANDOFF.md` |
