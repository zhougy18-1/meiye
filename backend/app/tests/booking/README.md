# 预约创建及模拟通知回归

测试会创建及删除测试数据、在本机启动和强制终止测试后端，并临时重命名测试库里的 `WechatMockDelivery` 表与创建触发器。绝不可连接生产；测试强制要求 `DATABASE_URL` 指向 `127.0.0.1:13371/m77_booking_test`，并使用本地端口 `13440`。执行者仍必须确认数据库服务和进程配置确实为隔离环境，地址和库名检查不能识别本地端口转发。只可在一次性独立测试库中运行，勿与其他测试共用该库。

创建并备份独立空测试库，完成迁移、生成 Prisma Client、初始化虚构管理员及演示数据后，在 `backend/app` 配置仓库外测试用 `DATABASE_URL` 和管理员凭据，执行：

```sh
NODE_ENV=test WECHAT_MOCK_ENABLED=true node --test tests/booking/idempotency-outbox.test.js
```

测试会禁止子进程短信和旧微信外呼，只模拟微信订阅及短信降级。成功输出包含 `tests 1`、`pass 1`、`fail 0`。若被中断，可能留下 `WechatMockDelivery_test_outage` 表或 `test_reject_booking_audit` 触发器，只在确认目标为该隔离测试库后人工检查清理。
