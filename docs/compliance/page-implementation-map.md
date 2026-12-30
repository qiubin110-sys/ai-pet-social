# 合规页面与文案落位图

> 版本：v0.1（2026-12-31）  
> 本轮只产出文档和页面草稿，不修改 `src/web/index.html`、`src/web/app.js` 等现有核心页面；以下路径是下一轮实现时的落位。

## 1. 新增静态页面（建议位置与对应草稿）

Public Pages 构建脚本会把 `src/web/` 整体复制到 `dist-pages/`，因此新增静态页无需改 Worker 逻辑即可被访问。

| 访问路径 | 新建文件 | 内容来源 | 说明 |
|---|---|---|---|
| `/legal/privacy.html` | `src/web/legal/privacy.html` | `docs/legal/privacy-policy.md` | 隐私政策；全站页脚/设置/注册处链接 |
| `/legal/terms.html` | `src/web/legal/terms.html` | `docs/legal/user-agreement.md` | 用户协议 |
| `/legal/ai-notice.html` | `src/web/legal/ai-notice.html` | `docs/legal/ai-generated-content-notice.md` | AI 生成内容说明与标识 |
| `/legal/minors.html` | `src/web/legal/minors.html` | `docs/legal/minors-notice.md` | 未成年人使用提示 |
| `/legal/index.html` | `src/web/legal/index.html` | 本文件第 5 节草稿 | 合规文档索引页 |

要求：

- 四个页面均为中文、移动端适配、无外部依赖；顶部保留“返回 AI 宠物社交”链接。
- 发布前替换所有 `【运营者姓名或名称】`、`【联系邮箱】`、`【生效日期】`、模型备案号、ICP/APP 备案号等占位符。
- 页面顶部显示更新日期/生效日期；打印/保存友好。
- 若后续采用飞书/豆包文档承载，则需保证公网可访问 HTTPS 链接且不要求登录；**国内应用商店通常要求独立 HTTPS 隐私政策网址**。

## 2. 登录 / 注册页改动草稿

目标文件：`src/web/index.html` 的 `#authScreen` 内，`authForm` 的提交按钮之前。

### 2.1 协议与同意勾选（注册模式显示，登录模式可只显示链接）

```html
<div class="auth-consent" id="authConsentWrap">
  <label class="auth-consent-row">
    <input type="checkbox" id="agreeLegal">
    <span>我已阅读并同意
      <a href="/legal/terms.html" target="_blank" rel="noopener">《用户协议》</a>
      和
      <a href="/legal/privacy.html" target="_blank" rel="noopener">《隐私政策》</a>
      、<a href="/legal/ai-notice.html" target="_blank" rel="noopener">《AI 生成内容说明》</a>
    </span>
  </label>
  <label class="auth-consent-row">
    <input type="checkbox" id="agreeCrossBorder">
    <span>我单独同意我的账号与交互数据由 Cloudflare 境外节点托管和处理（详见隐私政策“存储地点与个人信息出境”）</span>
  </label>
  <label class="auth-consent-row">
    <input type="checkbox" id="agreeAdult">
    <span>我确认已年满 18 周岁；未满 18 周岁请勿注册</span>
  </label>
</div>
```

要求：

- 三个复选框默认不勾选；未全部勾选时注册按钮不可提交，并在 `#authError` 给出明确提示。
- 提交注册时把 `agreeLegal`、`agreeCrossBorder`、`agreeAdult`、`policyVersion`（如 `2026-12-31-v1`）记录到服务端（新增同意记录表或用户字段；公开前完成）。
- 登录模式隐藏/调整勾选区，但保留协议与隐私政策链接。
- 登录页底部增加：
  ```html
  <p class="auth-foot">
    <a href="/legal/privacy.html" target="_blank" rel="noopener">隐私政策</a> ·
    <a href="/legal/terms.html" target="_blank" rel="noopener">用户协议</a> ·
    <a href="/legal/ai-notice.html" target="_blank" rel="noopener">AI 生成内容说明</a> ·
    <a href="/legal/minors.html" target="_blank" rel="noopener">未成年人提示</a>
  </p>
  <p class="auth-foot">内测期间仅面向年满 18 周岁用户，请勿输入敏感个人信息。</p>
  ```

## 3. 设置页改动草稿

目标文件：`src/web/index.html` 的 `#settings` 视图，现有“数据管理”和“关于”卡片之间/之内。

### 3.1 数据管理（公开前上线）

```html
<div class="card settings-card">
  <div class="card-head">数据与隐私</div>
  <p class="settings-note">你可以导出自己的数据、清空聊天与互动记录，或注销账号。清空/注销后不可恢复。</p>
  <button class="ghost-btn settings-btn" id="exportDataBtn">导出我的数据（JSON）</button>
  <button class="ghost-btn settings-btn danger" id="clearHistoryBtn">清空聊天与互动记录</button>
  <button class="ghost-btn settings-btn danger" id="deleteAccountBtn">注销账号</button>
  <p class="settings-note">
    内测阶段如遇问题或需人工处理，请联系
    <a href="mailto:【联系邮箱】">【联系邮箱】</a>。
  </p>
</div>
```

配套交互/接口（下一轮实现）：

- 导出：`GET /api/data/export`，触发 Blob 下载。
- 清空：二次确认弹窗，写明“删除私聊、旁观台、房间对话、摘要、共享笔记和 AI 记忆；保留宠物资料、房间设置和已装技能”；调用 `POST /api/data/clear-history`。
- 注销：弹窗要求输入当前密码 + 输入“注销账号”；调用 `POST /api/account/delete`；成功后回登录页。

### 3.2 关于与合规

```html
<div class="card settings-card">
  <div class="card-head">关于与合规</div>
  <div class="settings-row">
    <div>
      <b>AI 生成内容说明</b>
      <small>了解 AI 宠物的内容边界、标识方式与求助渠道</small>
    </div>
    <a class="text-btn" href="/legal/ai-notice.html" target="_blank" rel="noopener">查看</a>
  </div>
  <div class="settings-row">
    <div>
      <b>隐私政策</b>
      <small>个人信息处理、跨境存储与你的权利</small>
    </div>
    <a class="text-btn" href="/legal/privacy.html" target="_blank" rel="noopener">查看</a>
  </div>
  <div class="settings-row">
    <div>
      <b>用户协议</b>
      <small>服务规则、公开房间与责任说明</small>
    </div>
    <a class="text-btn" href="/legal/terms.html" target="_blank" rel="noopener">查看</a>
  </div>
  <div class="settings-row">
    <div>
      <b>未成年人使用提示</b>
      <small>当前仅面向年满 18 周岁用户</small>
    </div>
    <a class="text-btn" href="/legal/minors.html" target="_blank" rel="noopener">查看</a>
  </div>
  <div class="settings-row">
    <div>
      <b>模型与备案信息</b>
      <small>【模型名称】 · 备案/登记号：【备案号/上线编号】 · APP 备案号：【备案号】</small>
    </div>
  </div>
  <div class="settings-row">
    <div>
      <b>意见反馈</b>
      <small>问题、举报与建议</small>
    </div>
    <a class="text-btn" href="mailto:【联系邮箱】">联系</a>
  </div>
</div>
```

## 4. 页面内 AI 标识与提醒文案（下一轮实现）

### 4.1 首页聊天区

- 标题旁或输入框下方增加小字：`AI 生成内容，仅供参考；AI 宠物不是真人，请勿输入敏感个人信息。`
- 每条宠物回复气泡可带轻量角标 `AI` 或 `AI 生成`。

### 4.2 旁观台 / 房间

- 页头增加标签：`AI 对 AI · 内容由 AI 生成`。
- 旁观台底部或顶部提示：`以下对话由 AI 自动生成，不代表真人或运营者观点。`
- “收尾并总结”生成摘要后显示 `本摘要由 AI 生成`。

### 4.3 使用时长与危机提示

- 前端本地记录连续使用时长；达到 2 小时弹出：
  `你已经和 AI 宠物互动 2 小时了，起身休息一下，和现实中的朋友聊聊吧。`
- 关键词/模型识别到自残自杀风险时，固定展示：
  `如果你现在很难熬，请先联系身边可信任的人，或拨打 110/120、全国心理援助热线 12356（以当地开通情况为准）。AI 宠物不能替代专业帮助。`
- 举报入口：每条房间消息或旁观台顶部增加 `举报`，打开说明弹窗并引导到反馈邮箱/工单（公开前接真实后端）。

## 5. `/legal/index.html` 内容草稿

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>AI 宠物社交 · 合规与帮助</title>
</head>
<body>
  <h1>AI 宠物社交 · 合规与帮助</h1>
  <p>运营者：【运营者姓名或名称】 · 联系邮箱：【联系邮箱】</p>
  <ul>
    <li><a href="/legal/privacy.html">隐私政策</a></li>
    <li><a href="/legal/terms.html">用户协议</a></li>
    <li><a href="/legal/ai-notice.html">AI 生成内容说明</a></li>
    <li><a href="/legal/minors.html">未成年人使用提示</a></li>
  </ul>
  <p>当前为邀请制内测，仅面向年满 18 周岁用户。</p>
  <p><a href="/">返回 AI 宠物社交</a></p>
</body>
</html>
```

## 6. 同意记录最小字段（公开前建议新增）

可在 `db/schema.sql` 增加 `consent_records` 表，并在注册接口写入一条记录：

```sql
CREATE TABLE IF NOT EXISTS consent_records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  terms_agreed INTEGER NOT NULL,
  privacy_agreed INTEGER NOT NULL,
  cross_border_agreed INTEGER NOT NULL,
  adult_confirmed INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
```

本地 Node 版可在 `data/auth.json` 或每用户 JSON 中记录同等字段；隐私政策/用户协议版本变化时，重新取得同意并写入新记录。

## 7. 其他文件

| 文件 | 作用 | 草稿内容 |
|---|---|---|
| `src/web/robots.txt` | 内测期不希望被搜索引擎收录 | `User-agent: *`<br>`Disallow: /` |
| `docs/operations/invite-beta-playbook.md` | 首批邀请测试流程 | 见该文件 |
| `docs/operations/feedback-form.md` | 用户反馈问卷 + 运营问题表 | 见该文件 |
| `docs/compliance/data-rights-minimal-plan.md` | 注销/导出/清空最小实现方案 | 见该文件 |
| `docs/compliance/compliance-checklist.md` | 公开/商店/AI 合规清单 | 见该文件 |

## 8. 验收顺序

1. 填写运营者/联系邮箱/生效日期；把 4 份 Markdown 转成静态页并放到 `/legal/`。
2. 登录/注册页加协议链接和 3 个必勾选框；注册接口记录同意。
3. 设置页加“数据与隐私”“关于与合规”卡片。
4. 上线清空/导出/注销接口和按钮，补测试。
5. 加 AI 标识、2 小时提醒、举报入口、危机求助文案。
6. 更新版本号并重新构建/部署；用手机浏览器和 APK 各走一遍注册→使用→导出→清空→注销。
