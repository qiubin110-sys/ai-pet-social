# 订单入口第三方接入说明

> 状态：已预留适配层与接口，当前默认 `ORDER_PROVIDER=none`，没有接入任何第三方业务。
> 相关代码：`src/core/order-provider.js`、`src/core/order-entry.js`、`src/app.js`、`src/server.js`、`src/worker.js`。

## 已预留的口子

1. **适配器契约**（`src/core/order-provider.js`）
   - `createOrderProvider({ id, label, description, isConfigured(env), searchCandidates(ctx), buildHandoff(ctx), parseCallback(payload) })`
   - `registerOrderProvider(provider)` 注册；`getOrderProvider(env)` 按 `ORDER_PROVIDER` 取当前平台。
   - 默认内置 `none`：`configured=false`，不会伪造候选、订单号、跳转链接或支付结果。
   - `publicOrderProviderView()` 只暴露 `id/label/configured/capabilities`，不暴露任何密钥。

2. **订单状态机**（`src/core/order-entry.js`）
   - 状态：`pending_confirmation` → `confirmed` → `handoff_issued`；取消为 `denied`。
   - 用户输入 → 候选（最多 6 条）→ 选候选生成订单草稿 → 创建 `order.submit` 大权限待确认请求 → 用户允许后签发一次性跳转令牌（10 分钟有效）→ `handoff` 校验令牌并向适配器换取官方入口。
   - 令牌一次性使用；未确认、伪造、过期、重复使用都会返回 403/409；未接入平台时返回 409 和明确中文提示，不消耗令牌。
   - 所有订单数据只存在用户自己的 state 中，不保存支付密码、验证码、银行卡信息。

3. **大权限动作**（`src/core/trust.js`）
   - `order.submit`：提交订单（确认后到第三方官方小程序下单）
   - `payment.pay`：付款与支付（预留给后续支付确认）
   - `account.authorize`：第三方账号授权（预留给后续账号授权）
   - 均为 `L2`，逐次确认；不提供「一直允许」。

4. **HTTP 接口**
   - `POST /api/order/intent` `{ text }`：理解需求并返回候选；未接入时返回 `configured:false, status:'provider_not_configured'`。
   - `POST /api/order/confirm` `{ candidateId, amountLimit? }`：生成订单草稿与 `order.submit` 大权限请求。
   - `POST /api/order/handoff` `{ orderId, token }`：校验一次性令牌并返回官方入口 `handoff`。
   - `GET /api/health` 增加公开字段 `orderProvider`，可看当前是否接入。
   - 现有 `POST /api/trust/request` 放行 `order.submit` 时返回 `executed.kind='order'`、`orderId`、`handoffToken`，前端据此调用 handoff。

5. **前端入口**
   - 聊天输入框旁新增「🛍️ 订单」入口，打开订单底部弹层。
   - 未接入时显示「订单入口已预留」与四步流程，不展示假数据。
   - 接入后自动展示需求输入、候选列表、最近订单；确认后出现大权限确认卡。
   - 小程序跳转参数会派发 `window` 事件 `lianchong:order-handoff`（detail 为 `{ type:'miniapp', appId, path, fallbackUrl? }`），后续由 App 原生桥或平台 SDK 接管打开。

## 接入第三方适配器步骤

1. 新建例如 `src/core/order-providers/douyin.js`：

```js
import { createOrderProvider, registerOrderProvider } from '../order-provider.js';

registerOrderProvider(createOrderProvider({
  id: 'douyin',
  label: '抖音小程序',
  description: '官方小程序下单',
  isConfigured: (env) => Boolean(env.ORDER_PROVIDER_APP_ID && env.ORDER_PROVIDER_SECRET),
  async searchCandidates({ text, env }) {
    // 调第三方官方接口，返回最多 6 条；不要返回支付凭证
    return [{ title: '示例商品', merchant: '示例商家', amount: 39.9, currency: 'CNY', fulfillment: '到店自取' }];
  },
  async buildHandoff({ order, env }) {
    // 按平台规则生成官方小程序 / 官方页面入口
    return { type: 'miniapp', appId: env.ORDER_PROVIDER_APP_ID, path: `pages/order?draft=${order.id}` };
  },
}));
```

2. 在 `src/app.js` 顶部加一行副作用导入：`import './core/order-providers/douyin.js';`，让 Node 与 Worker 都能注册适配器。
3. 在 Cloudflare / 本机环境变量设置：
   - `ORDER_PROVIDER=douyin`
   - 平台需要的 AppID、Secret 等配置（只由适配器 `env` 读取，禁止写入前端、state、日志）
4. 实现真实接口时优先只返回 `type:'url'`（HTTPS 官方页面）或 `type:'miniapp'`（`appId` + `path`）；不要返回 `javascript:` 或非 HTTPS 链接。
5. 第三方回调（订单状态回执）不要直接复用登录态接口；后续需在服务端校验平台签名后再落库更新状态，当前未开放。

## 不做 / 边界

- 不自建电商、支付账户或资金池，不代用户输入支付密码、短信验证码。
- 不绕过平台官方页面直接扣款；账号授权、提交订单、支付均在官方页面由用户本人完成。
- 无第三方接入时，不显示虚构候选、订单号或「支付成功」。
- 真实接入需要第三方小程序开放平台账号、应用登记/审核、跳转与账号授权能力签约、AppID/密钥等，需用户本人完成平台硬闸。
