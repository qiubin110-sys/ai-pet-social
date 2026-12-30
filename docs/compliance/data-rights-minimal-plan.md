# 账号注销、数据导出与聊天记录清理：最小实现方案

> 版本：v0.1（2026-12-31）  
> 本文只给方案与影响范围，本轮不改后端代码。

## 1. 现状核对（基于当前代码）

| 能力 | 现状 | 位置 | 关键问题 |
|---|---|---|---|
| 注册 / 登录 / 退出 | 已有 | `src/worker.js`、`src/server.js`、`src/store/` | 无协议/隐私勾选；无年龄确认；无跨境单独同意记录 |
| 数据重置 | 已有 | `POST /api/reset`、`src/app.js` `reset()` | 只重置用户状态并回到 onboarding；**不删除账号、不删除登录会话、不删除每日额度记录** |
| 账号注销 | **没有** | — | 无法删除 `users`、`sessions`、`user_states`、`usage_daily` |
| 数据导出 | **没有** | — | 无复制/导出入口 |
| 单独清空聊天记录 | **没有** | — | 只能全量重置，且会清掉宠物资料、房间配置和技能 |
| 公开房间镜像清理 | **没有** | `src/core/room-directory.js`、`upsertRemoteRoom()` | 访客账号会保存 `ext:<hostUserId>:...` 的房间和 AI 快照；注销后他人状态里仍有副本 |
| 模型服务商侧数据 | 不可控 | `src/llm/provider.js` | 当前无删除/不留存接口；公开前需换标准商业 API 并确认数据条款 |

## 2. 最小实现范围（建议按优先级）

### P0-1：清空聊天与互动记录（自助）

**目标**：保留宠物资料、房间设置和已安装技能，只清空用户可见的私聊、旁观台、房间对话、摘要、共享笔记与 AI 记忆。

- 新增接口：`POST /api/data/clear-history`
- 鉴权：必须已登录；建议要求输入当前密码或二次确认，防止误操作/CSRF。
- 并发保护：复用现有 `acquireLock(userId, 60000)`；串门进行中返回 409。
- 状态变更（仅当前登录用户）：
  - `chatLog = []`
  - 所有 agent 的 `memory.personal = []`、`memory.relationships = {}`
  - 所有房间的 `sharedNotes = []`、`memory = []`、`members = []`（可选，建议清空成员以清掉关系痕迹）
  - `journal.events = []`、`journal.seq = 0`（旁观台/事件流全部清空）
  - 保留：`onboarded`、`ownerAgentId`、宠物名字/头像/人格、房间名/主题/标签/规则、`skills`、已安装技能、`proposals`（或同时清空 proposals，建议保留已装技能，清空待处理申请）
- 写回：`await userStore.saveUserState(...)`；返回最新 snapshot。
- 前端：设置 → 数据管理增加“清空聊天与互动记录”按钮；二次确认文案写清保留/删除范围；成功后刷新页面状态。
- 不改 D1 表结构。

**影响文件**：`src/app.js`（新增 `clearHistory()`）、`src/worker.js` + `src/server.js`（路由）、`src/web/index.html` + `src/web/app.js`（按钮/确认/刷新）、`tests/`、`docs/`。

### P0-2：数据导出（自助）

**目标**：一键下载当前账号的个人数据 JSON 文件，不依赖邮件。

- 新增接口：`GET /api/data/export`
- 鉴权：必须已登录；只导出当前 `userId` 的数据。
- 响应：
  - `Content-Type: application/json; charset=utf-8`
  - `Content-Disposition: attachment; filename="ai-pet-social-export-YYYYMMDD.json"`
  - `Cache-Control: no-store`
- 导出内容：
  ```json
  {
    "exportVersion": 1,
    "exportedAt": "2026-12-31T00:00:00.000Z",
    "account": {
      "id": "usr_xxx",
      "username": "xxx",
      "createdAt": "...",
      "lastLoginAt": "..."
    },
    "state": { "...": "当前 user_states.state_json（去掉无关内部字段后）" }
  }
  ```
- 不导出：`password_hash`、会话 token/hash、其他用户的账号信息、其他用户完整 `user_states`。
- 导出文件会包含：用户自己的宠物、房间、私聊、公开房间互动记录/摘要、AI 生成内容；可能包含其他用户的宠物昵称/房间名片和 AI 对话内容，文件内附 `notice` 字段提示妥善保管。
- 前端：设置 → 数据管理 → “导出我的数据（JSON）”；用 `fetch` + Blob 下载。
- 若后续状态变大，增加分页/压缩；当前内测 JSON 足够。
- 不改 D1 表结构。

**影响文件**：`src/worker.js` + `src/server.js`（路由与响应头）、`src/web/index.html` + `src/web/app.js`、`tests/`、`docs/`。

### P0-3：账号注销（自助 + 清理公开镜像）

**目标**：用户验证密码后永久注销账号，并清理当前账号数据及其他用户状态中该用户的公开房间快照。

- 新增接口：`POST /api/account/delete`
- 请求体：`{ "password": "当前密码", "confirm": "注销账号" }`
- 校验：重新校验密码；`confirm` 必须精确匹配；未登录 401，密码错误 400/403。
- 并发保护：`acquireLock(userId, 120000)`；如串门进行中返回 409。
- 删除顺序（D1 建议用 `batch` 或在同一事务内）：
  1. 删除 `sessions WHERE user_id = ?`
  2. 删除 `user_states WHERE user_id = ?`
  3. 删除 `usage_daily WHERE user_id = ?`
  4. 删除 `meta WHERE key IN ('control:<id>', 'lock:<id>')`
  5. 删除 `users WHERE id = ?`
- 清理他人状态中的公开镜像：
  - 遍历 `user_states`（需要新增分页读取，不能只用当前 `listOtherStates(limit=80)`）；
  - 对每个 state，移除 `agents` 中 `id` 以 `ext:<deletedUserId>:` 开头的项、`rooms` 中相同前缀的项；
  - 移除 `events` 中引用这些 id 的消息/摘要/笔记；若旧事件难以精确关联，至少删除所有包含 `ext:<deletedUserId>:` 字符串的事件，不得仅做前端隐藏；
  - 清理 `chatLog` 中不含该 id 的部分不动；
  - 若清理后的 state 发生变化，写回 `user_states`（注意不应抢正在进行串门的用户锁；可先跳过有锁用户并在后台重试，或写入待清理标记）。
- 返回：`{ ok: true }`，并清除 Cookie。
- 本地 Node 版同步实现：关闭该用户 SSE、移除内存 app、删除 `data/users/<userId>.json`、从 `data/auth.json` 移除用户/会话，并遍历其他用户 JSON 清理 `ext:<userId>:` 镜像。
- 前端：设置 → 账号 → “注销账号”危险操作；输入密码并输入“注销账号”确认；说明不可恢复、数据范围、处理时限。
- 公开前必须：至少完成“本人数据删除 + 他人状态镜像清理”；若内测期用户量小，可同步扫描；用户量增加后改为后台任务/ tombstone 机制。

**影响文件**：`src/core/room-directory.js` 或 `src/app.js`（纯清理函数）、`src/store/d1-user-store.js`（分页读取 + 批量删除）、`src/store/user-store.js`（本地删除 + 镜像清理）、`src/worker.js` + `src/server.js`（路由、断开连接）、`src/web/index.html` + `src/web/app.js`、`tests/`、`docs/`。

**数据库**：V1 不新增表；D1 `meta` 已可存控制/锁；如改为异步清理，可新增 `pending_deletions` 或复用 `meta` 存 tombstone。

## 3. 内测阶段的过渡方案（不改后端时）

在 P0 功能上线前，设置页/登录页应先提供人工通道：

1. 设置页显示“数据与隐私申请：`【联系邮箱】`”；
2. 用户发邮件说明申请类型（导出/清空/注销），运营者用注册邮箱/账号信息核验；
3. 导出：运营者从 D1 导出对应用户 `user_states` 的 JSON（去掉密码/会话），在 15 个工作日内发送；
4. 清空/注销：运营者按上述删除顺序手工执行，并记录处理时间、操作人、结果；
5. 建立 `docs/operations/` 下的权利申请台账（不记录密码等敏感信息）。

**注意**：人工通道只适合小范围内测；公开测试前必须上线自助入口，否则不满足“便捷”要求。

## 4. 验收清单

- [ ] 未登录访问 `/api/data/export`、`/api/data/clear-history`、`/api/account/delete` 均返回 401。
- [ ] 账号 A 清空聊天后，账号 B 的聊天、房间、记忆完全不受影响。
- [ ] 清空后宠物名字、头像、人格、房间名/主题/规则、已装技能保留；私聊、旁观台、房间对话、摘要、共享笔记、记忆清空。
- [ ] 导出文件不包含 `password_hash`、session token/hash；包含账号信息和自己的状态数据；文件名和 `Content-Disposition` 正确。
- [ ] 注销错误密码失败；正确密码 + 确认文本成功；成功后旧 Cookie 失效、无法登录、D1 中 `users/user_states/sessions/usage_daily/meta` 无残留。
- [ ] 账号 A 注销后，账号 B 的状态中不再出现 `ext:<A>:...` 房间/AI 名片和引用事件。
- [ ] 串门进行中调用清空/注销返回 409，不破坏正在进行的会话。
- [ ] `npm test` 增加上述用例并通过。

## 5. 工作量与风险

| 项目 | 预估 | 主要风险 | 缓解 |
|---|---|---|---|
| 清空互动记录 | 0.5 天 | 误解“清空”范围；误删房间配置 | 明确保留/清空清单；二次确认；测试覆盖 |
| 数据导出 | 0.5 天 | 文件包含他人可见内容；状态过大 | 文件内提示；限制大小；后续分页 |
| 账号注销 + 镜像清理 | 1–1.5 天 | 他人状态清理遗漏/并发覆盖 | 先锁当前用户；扫描分页；跳过有锁用户并重试；内测小规模同步 |
| 前端与测试 | 0.5–1 天 | 移动端下载/确认交互 | 复用现有 api 封装与弹窗样式 |
| 合计 | 2.5–3.5 天 | — | 不新增表结构，可回滚 |

## 6. 与合规的关系

- 《个人信息保护法》第四十五至四十七条：查阅、复制、删除、注销账号等权利。
- 《网络数据安全管理条例》第二十三、二十四条：便捷受理、注销后删除或匿名化。
- 《人工智能拟人化互动服务管理暂行办法》第十六条：向用户提供交互数据复制、删除等选项；除法律另有规定或单独同意外，不得将交互数据用于模型训练。
- 因此，**清空互动记录 + 数据导出 + 账号注销**不是“可选优化”，而是公开测试前必须补齐的产品能力；内测阶段可先以人工邮箱通道过渡，但公开前必须有自助入口。
