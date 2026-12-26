# M.77 五项升级：本地验收与待复审交接

## 范围与状态

- 分支：`feat/m77-package-booking-upgrades-20261225`。
- 起点：远端 `origin/release/m77-store-v1.0.2`，`31ac87a3820f6941b702016566ac6c7f563efe4d`（v1.0.11）。开始前已 fetch 核对。
- 独立工作树：`/Users/zhouguangyao/.codex/worktrees/package-booking-upgrades/meiye`。
- 本轮仅开发、隔离测试和推送功能分支；等待 Claude 检查和周同学确认，不合并、不上线。
- VERSION 保持当前已发布版本1.0.11，不冒充新版本已发布。
- 未访问生产数据库或生产密钥，未读取真实会员截图，未调用真实短信/微信。

## 实现

1. **套餐模板编辑**：老板专用 PATCH，名称、项目、次数、价格、启用状态；revision 防过期表单覆盖，审计同事务。次卡新增售出项目/名称/使用规则快照，迁移回填历史卡；模板编辑与购卡共用模板行锁。旧卡名称、总次数、余次、实收、有效期、项目及模板启用规则不受后续模板修改影响，卡本身暂停和项目上下架仍按业务规则校验。预约匹配、结算、工资、服务记录、导入及项目删除保护适配快照。
2. **刷新位置**：次卡搜索框左侧，刷新与服务记录同组右侧，窄屏换行。
3. **失效预约删除**：仅老板/店长、实际 EXPIRED；二次确认、软删除 deletedAt/deletedBy、保留原行与审计。关联当前/历史收银或任何扣次（含撤销）时拒绝。列表、计数、容量过滤；禁止已删除行更新/结算/请求重放恢复。重复删除只生成一次业务审计。
4. **自选扣次**：默认1、加减控件上限余次；必选在职可服务美容师。usage.quantity默认1兼容旧记录，条件原子扣减、数量纳入幂等比较、撤销恢复原数量，服务记录/工资/报表按数量汇总。预约逐项目结算维持每项目1次。确定未成功的业务拒绝返回 REDEEM_REJECTED，可调整后重试；网络/未知结果锁定原数量与请求编号，不盲换编号。
5. **久未到店排行**：只排除 DELETED（已注销）；ACTIVE/INACTIVE、无卡/无余次/有余次均纳入，按会员ID分别列姓名。最近未撤销扣次与消费 NORMAL/PENDING 取较晚时间；充值办卡 CARD_PURCHASE、挂账清账 PENDING_CLEAR 不另算到店，作废消费原交易删除后自然排除。无消费/扣次按 registrationDate，缺失日期明确未知，不造日期。北京时间自然日，0–7绿、8–30黄、31–60橙、61及以上红。有效未过期ACTIVE卡汇总；PAUSED卡单列，过期/作废/退款不计余额。仅暂停卡归无余次。姓名/手机号搜索、余次与天数筛选、分页、搜索及余次筛选后的各档人数。手机号列表仅后四位，老板/店长详情按需完整号码且 no-store，不放开其他接口脱敏。排行纯读取，无通知或业务写入。

## 数据库变更及演练

新增迁移 `20261225130000_package_snapshots_quantity_appointment_delete`，无依赖/锁文件变动。

- PackagePlan.revision 默认1。
- PackageHolding.serviceIdSnapshot / serviceNameSnapshot / planActiveSnapshot，回填现有模板引用。
- PackageUsage.quantity 默认1。
- Appointment.deletedAt / deletedBy，默认NULL。

`tests/upgrades/migration-backfill.test.js` 在独立随机本地临时库应用旧26项迁移，写入六张业务表的虚构历史数据，再应用新增迁移。全部旧字段逐值一致，新快照/数量默认值/软删除默认值正确；演练临时库已删除。

## 测试环境

主验收使用独立新建的本地 MariaDB 数据目录，仅监听 `127.0.0.1:13371`，不是生产 MySQL。主库 `m77_upgrade_test_20261225`、后端13382。旧功能回归专库 `m77_booking_card_test_20261224`/13372；P0专库 `m77_p0_test`/13375；运行时专库 `m77_runtime_test_20261224`。所有夹具为虚构资料。

- 本地测试入口：`http://127.0.0.1:15182`，后端 `http://127.0.0.1:13382/api/health`。
- 私有 `.env` 及各回归 env 仅本地600权限，不提交、不输出；任何运行前必须核对真实进程连接的库。
- 日志与私有辅助配置位于工作树相邻 `../work/`；不可整个目录上传。
- 截图 `docs/evidence/package-upgrades-20261225/` 仅本地虚构数据，覆盖1440/1024/390/320宽度。
- 预览是本机服务，停止进程、休眠或关闭环境后不保证仍在线。

## 本轮最终验收

最终用例总数以以下各套件唯一用例相加；重复运行不重复计数。

| 套件 | 通过 | 失败 | 跳过 | 日志（../work/） |
| --- | ---: | ---: | ---: | --- |
| 新功能后端、HTTP、事务/权限、带数据迁移 | 39 | 0 | 0 | upgrades-final-tests.log |
| 已有预约/选卡/追加/逐项结算及核心回归 | 51 | 0 | 0 | booking-regression-tests.log、booking-core-regression.log、booking-related-regression.log |
| 旧P0完整套件 | 50 | 0 | 0 | p0-tests.log |
| 运行时HTTP回归 | 6 | 0 | 0 | runtime-tests.log |
| 前端单元 | 17 | 0 | 0 | frontend-unit.log |
| 新功能真实隔离DB浏览器 | 6 | 0 | 0 | frontend-browser.log |
| 合计 | **169** | **0** | **0** | 不重复累计重跑 |

Prisma validate通过；完整 ESLint（未用--fix）退出0；Vite构建通过（约1.2s）；变更文本有限密钥模式扫描0命中；git diff --check通过。浏览器六项使用真实本地数据库与后端，其中一项故意中断网络后验证原请求编号重试，非全程模拟API。

里程碑提交：`21038d9` 后端快照与数量；`3e252a2` 预约软删除；`3048483` 全体未注销会员排行；`5a65c45` 带数据迁移与确定拒绝标识；`cdcf0f7` 多卡真实数据库验证；`f29a6b5` 五项前端及浏览器验收。

新功能后端最终命令（backend/app）：

```sh
node --env-file=.env --import tsx --test --test-concurrency=1 tests/upgrades/*.test.js
```

前端检查（frontend/app）：

```sh
node --test tests/*.test.js
./node_modules/.bin/eslint .
./node_modules/.bin/vite build
```

浏览器需要已有本地 Playwright 模块与 Chromium、私有测试环境；测试源码强校验本地隔离库，不能对生产地址运行。

## 测试中的失败与修正记录

- 首轮浏览器写请求受本地私有配置 `CORS_ORIGINS` 拼写错误影响；改为程序实际读取的 `CORS_ORIGIN` 并重启本地后端后复验，不改生产策略。
- P0首轮缺15175本地前端进程，补启动后再次运行触发之前登录次数累计429；重启本地专用测试后端重置夹具限流状态，并使用新随机P0_RUN_ID，最终50/50。未放宽业务限流。
- 新增删除测试的早期夹具存在收银员员工关联、空DELETE带JSON头等问题，已修正夹具后通过；未改业务规则迎合测试。
- 故障注入用例故意产生审计500/Prisma错误，验证全部业务回滚；这些预期错误不算生产故障。

## 复审及未测边界

本地独立只读代码复审未发现阻塞问题。排行当前读取全体未注销会员及持卡后进行内存筛选分页，适用于当前小店规模；会员量显著增加需优化查询。

**未测**：生产迁移/部署、生产写交易、真实MySQL8本轮迁移兼容演练、iPhone Safari真机、真实短信/微信。手机宽度Chromium截图不等于iPhone真机验收。无生产上线授权。

**待完成**：Claude检查、周同学确认；以后发布须另行备份与恢复确认，审查迁移和服务启动入口，不运行旧一键部署脚本。
