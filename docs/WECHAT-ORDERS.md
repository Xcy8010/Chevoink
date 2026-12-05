# 微信支付订单 / WeChat Pay orders

## 会员和退款邮件

自动通知默认关闭。经独立上线授权后，`MEMBERSHIP_EMAIL_START_AT` 以带时区的 ISO 时间限定起始事件。通知使用现有邮件队列和账号已验证邮箱，遵守退订及投递抑制。五份模板由业务事件触发，每个实际会员周期或退款结果只生成一条通知记录。到期提醒在到期前 72 小时开始的一小时内发送，提前续费或续接已付费下期会取消旧到期提醒。

SES 240970 的已审核正文须含「退款已提交，到账时间以原支付渠道为准」。审核新版正文后，在定向邮件模板库同步；旧的 24 小时内发起文案会阻止自动发送。退款通知须等微信确认受理，待核状态继续保留在订单管理中。

Automatic notices are off by default. An authorized rollout sets `MEMBERSHIP_EMAIL_START_AT` to an ISO timestamp with a time zone. Notices use the existing queue and verified account addresses with unsubscribe and suppression rules. The reminder is eligible for one hour starting 72 hours before the end of paid coverage. Template 240970 must be approved and synchronized with the revised submitted-refund copy before it can send.

## 授权与配置

当前实现默认关闭。数据库脚本仅为草案。真实支付、迁移、正式会员切换和部署须各自取得授权。先用隔离 PostgreSQL 验证迁移及订单并发测试，再通过同一提交的完整 CI。最后由商户核对产品权限、AppID 关联、回调、支付授权目录及网页授权域名，另行验收真实支付和对账。

商户 API 证书的序列号由服务端从证书读取。启动前对照商户后台确认商户号与序列号。凭据使用受控的服务端文件挂载，不进入网页、App、Git 或日志。修改文件后需重启服务。开关默认关闭。JSAPI 与 Native 共用同一个已绑定服务号。

| 服务端配置 / Server variable | 对应商户资料 / Source |
| --- | --- |
| `WECHAT_PAY_ENABLED` | 主开关，显式设为 `true` 且正式会员已开放才允许下单 / Orders gate |
| `WECHAT_PAY_JSAPI_ENABLED` | JSAPI 开关，显式设为 `true` 才开放 / JSAPI gate |
| `WECHAT_PAY_TEST_ENABLED` | 正式环境设为 `false`，同时关闭 Native 和 JSAPI 的一分实测下单；已有实测账单仍可查看 / Set to `false` in production to close both one-fen pilots while keeping their bills |
| `WECHAT_PAY_REFUNDS_ENABLED` | 启用超级管理员审核通过、向微信提交和恢复已核实缺失的退款指令 / Enables approved refund submissions and recovery of verified missing requests |
| `WECHAT_PAY_MCHID` | `mchid` |
| `WECHAT_PAY_APPID` | `native_appid`，开通 JSAPI 时须与 `jsapi_appid_optional` 一致 |
| `WECHAT_PAY_PUBLIC_KEY_ID` | `wechatpay_public_key_id` |
| `WECHAT_PAY_CERT_FILE` | `apiclient_cert.pem` 的挂载路径 |
| `WECHAT_PAY_PRIVATE_KEY_FILE` | `apiclient_key.pem` 的挂载路径 |
| `WECHAT_PAY_PUBLIC_KEY_FILE` | `pub_key.pem` 的挂载路径 |
| `WECHAT_PAY_APIV3_KEY_FILE` | `apiv3_key.txt` 的挂载路径 |
| `WECHAT_PAY_APP_SECRET_FILE` | `jsapi_app_secret.txt` 的挂载路径，仅 JSAPI 需要 |

- 网页授权域名为 `chevoink.chevolink.com`。微信内收银台由 `https://chevoink.chevolink.com/account/billing` 发起，下单前按微信后台规则核对授权目录 `https://chevoink.chevolink.com/account/`。接入前确保代理和访问日志不记录授权查询参数。
- 下单携带的通知地址为 `https://chevoink.chevolink.com/api/payments/wechat/notify`。代理必须原样转发请求体和微信签名头。当前仅支持微信支付公钥模式。
- 同一账户最多一张待付账单。20 位墨域订单号关联多次付款尝试，每次微信下单预留唯一 28 位商户订单号。已建立微信交易时先查单、关单，再改单或重开倒计时。微信交易号由微信返回。
- 只有验签查单或验签解密通知可确认付款。核对中禁止重复支付。人工核对时，凭墨域订单号查询关联的微信商户订单号、微信交易号、金额、付款时间和权益流水。不要直接重放权益发放。停收新单时仍须保留到账通知、验签密钥和对账能力。
- 到期后微信限制付款，服务端在读取或变更订单时核对并关闭超时交易。当前没有后台定时对账任务或自动退款。正式收款前需要建立商户日常对账与异常处理流程。
- 每日按微信商户交易账单和退款账单逐笔核对订单管理。对照商户订单号、微信交易号、实收或退款金额和时间，以及站内账单状态和权益流水。分开跟进仍在处理、回执不符和结果未知的记录。查明原交易后再继续处理，保留原操作编号与核对结果。

## 退款与异常处理

真实退款须单独授权。服务端开关 `WECHAT_PAY_REFUNDS_ENABLED` 默认关闭。超级管理员可在订单管理内审核。退款通知地址为 `https://chevoink.chevolink.com/api/payments/wechat/refund-notify`，请保留原始请求体和验签头。原路退款必须绑定原交易、原金额和唯一退款单号。暂停提交后保留查单和接收通知的能力。

按剩余价值退款时，取该笔订单实际购买的一期，按申请时剩余时长占比计算，四舍五入到分。尚未生效为全额，已过期为零。后续权益变更、缺失原始快照和额度包需人工核对。申请和审核期间不提前扣回权益。

如提交中断，先核对微信结果。仅在查明原单不存在时，超级管理员可确认使用原退款单号、原金额恢复。结果未知、异常、已关单或记录不符时，保留证据并联系微信商户支持。切勿另起退款单。已退款但权益冲销待核对时只处理权益，不能再次退款。上线前需验证回调、商户资金、异常退款、用户提示以及日常对账流程。

[微信申请退款](https://pay.wechatpay.cn/doc/v3/merchant/4012791883) · [查询退款](https://pay.wechatpay.cn/doc/v3/merchant/4012791884)

## 单账号 ¥0.01 实测

正式会员收款与退款关闭时，可单独验收一笔真实微信付款。受控服务端配置 `WECHAT_PAY_TEST_ENABLED=true`、`WECHAT_PAY_TEST_USER_ID` 和 `WECHAT_PAY_TEST_RELEASE_ID`，后两项绑定唯一购买账号与已验证的测试版。服务端核对实际分流版本。启用 JSAPI 时同样需要网页授权和支付授权目录。凭据只挂载在受控服务端。

指定账号登录后打开 `/checkout?product=wechat_test` 验收 Native 扫码。网页授权、支付目录和回跳日志验证后，可在手机微信内打开 `/checkout?product=wechat_jsapi_test` 验收 JSAPI 收银台。两种实测订单各收款 1 分，每种最多成功一次。账单保留交易号和金额。套餐及创作额度不随测试订单变化。支付中断后通过原账单查询结果，实测账单需要支持人员核对时使用原交易号。

## Operations

Refunds require separate authorization and the server switch above. Superadmins approve the original amount or unused time for the purchased period at application time, rounded to the nearest fen. Keep signed notifications and status queries available when submissions are paused. Reconcile an interrupted request before recovery. Only a verified missing request may be resumed with the same reference and amount. Escalate uncertain results to merchant support. Never issue another refund to fix missing entitlement reversal.

All switches default to off. Obtain separate approval for migrations, rollout, payments and deployment. Verify isolated PostgreSQL migrations and concurrency tests, complete same-commit CI and merchant/device acceptance before collecting funds. Mount the files above only on the server, verify the merchant certificate serial and restart after rotation. Both channels share the bound service account. Only public-key verification is supported.

For daily reconciliation, compare the merchant's trade and refund statements against order management. Match the merchant order and WeChat transaction numbers, paid or refunded amount and time, local bill status, and entitlement ledger. Track processing records, mismatched receipts and unknown outcomes until the original transaction is confirmed. Preserve the original operation reference and reconciliation result.

Use the authorization domain, directory and callback above. Redact OAuth parameters in logs. Forward callback bytes and signature headers unchanged. A bill may have several attempts. Verify provider receipts, amounts and account ledger before resolving discrepancies. Keep notification verification and reconciliation available while new orders are paused. Expiry reconciliation runs on order access. Daily reconciliation and refunds require merchant operations.

[Native 下单](https://pay.wechatpay.cn/doc/v3/merchant/4012791877) · [JSAPI 下单](https://pay.wechatpay.cn/doc/v3/merchant/4012791856) · [JSAPI 开发指引](https://pay.wechatpay.cn/doc/v3/merchant/4012791870) · [支付成功回调通知](https://pay.wechatpay.cn/doc/v3/merchant/4012791861)
