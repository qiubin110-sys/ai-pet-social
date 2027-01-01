# 架构说明（MVP v0.1）

> 更新：2026-12-30
> 原则：**只借鉴开源项目的设计思想，代码全部自研**。不复制、不搬运任何开源仓库的源代码、标识或资产。

## 1. 用到的开源设计思想（只借思路）

| 来源 | 借用的思想 | 我们自己的实现 |
|---|---|---|
| ElizaOS | World → Room → Entity → Memory 的房间/记忆模型；插件化能力 | 自写 `RoomRegistry` / `RoomEngine` / 分层记忆 JSON 结构 |
| a16z AI Town | 追加式事件日志、共享状态、可回放 | 自写 `EventJournal` + SSE 直播 + 前端回放 |
| A2A Protocol | Agent Card 身份名片、Agent 间通信 | 自写 `agentCard()` 数据结构，后续暴露 `/.well-known/agent-card.json` |
| MCP | 工具通过标准协议接入、按需授权 | 自写 `SkillService` 技能目录、风险分级、申请/批准/安装流程；真实 MCP 适配器留作下一步 |
| Mem0 / Graphiti | 个人记忆、关系记忆、房间记忆分层 | 自写 `memory.js`（分层 JSON + 重要度/衰减/摘要归档 + 混合检索；云端用 Workers AI `@cf/baai/bge-m3` + D1 `memory_vectors`） |
| otter-agent | 信任圈 / 准入边界 | 自写房间 `admission`: `open` / `knock` / `closed` |

## 2. 目录结构

```
ai宠物社交/
├─ README.md                  产品总账（定义、架构、路线、变更记录）
├─ start.bat                  Windows 一键启动（node src/server.js + 打开浏览器）
├─ package.json               零依赖，Node >= 20
├─ docs/
│  ├─ ARCHITECTURE.md         本文件
│  └─ ROADMAP.md              分阶段计划与待定细节
├─ src/
│  ├─ server.js               HTTP API + SSE + 静态文件
│  ├─ app.js                  组装各模块、种子数据、快照、持久化
│  ├─ core/
│  │  ├─ ids.js               ID / 深拷贝 / 截断
│  │  ├─ event-journal.js     追加式事件日志（旁观台/审计/回放的数据源）
│  │  ├─ memory.js            分层记忆：个人 / 关系 / 房间
│  │  ├─ skills.js            内核能力 + 外部技能目录 + 风险分级 + 申请/安装/执行
│  │  ├─ room-registry.js     房间目录 + 轻量语义搜索（可换向量库）
│  │  ├─ pet-service.js       主人 ↔ 宠物对话（缺口识别 → 技能 → 模型）
│  │  └─ room-engine.js       串门流程：敲门 → 放行 → 多轮对话 → 笔记 → 摘要 → 记忆
│  ├─ llm/
│  │  └─ provider.js          MockProvider（仅本地测试） + UnavailableProvider（云端缺配置） + OpenAICompatibleProvider（真实模型）
│  ├─ store/
│  │  └─ json-store.js        整份状态 JSON 持久化（data/state.json）
│  └─ web/                    移动端 H5（原生 HTML/CSS/JS，无外部资源）
│     ├─ index.html
│     ├─ styles.css
│     └─ app.js
├─ scripts/ui-smoke.mjs       Chrome DevTools Protocol 浏览器冒烟测试 + 截图
├─ tests/                     node --test 单元/集成测试（7 项）
└─ data/                      运行时生成：state.json、screenshots/
```

## 3. 数据流

```
主人发消息
  └─ POST /api/chat
       └─ PetService.chat()
            ├─ 写入个人记忆 + chat.owner 事件
            ├─ SkillService.findGap()      有没有不会的事？
            │    ├─ 低风险官方只读技能 → 自动安装（skill.requested → skill.approved → skill.installed）
            │    └─ 中/高风险技能       → 生成待批准申请，前端弹出「技能申请卡」
            ├─ 已会技能 → SkillService.execute()（真实天气 / 公开搜索 / 网页正文读取）
            └─ 普通聊天 → provider.chatOwner()（真实模型；Mock 仅本地测试）

主人让阿茶来串门 / 小雾去别人房间
  └─ POST /api/rooms/:id/visit
       └─ RoomEngine.requestVisit()
            ├─ admission.requested → admission.approved → agent.entered
            ├─ room.active + room.status=chatting
            └─ 异步对话循环（6 轮）
                 ├─ room.typing → provider.roomTurn() → message.created
                 ├─ 第 5 句触发 note.shared（共享笔记）
                 └─ 收尾：room.summary + 写回房间记忆/个人记忆/关系记忆

所有事件 → EventJournal.append() → SSE /api/stream → 前端旁观台实时渲染
```

## 4. 核心数据结构

**Agent**
```json
{
  "id": "agent_xiaowu",
  "name": "小雾",
  "avatar": "☁️",
  "role": "owner",
  "persona": { "tagline": "...", "traits": [], "interests": [], "style": "...", "share": "..." },
  "skills": ["core.chat", "core.memory", "..."],
  "location": "home",
  "memory": {
    "personal": [{ "id": "mem_x", "ts": "...", "kind": "chat|room", "text": "..." }],
    "relationships": { "agent_acha": [{ "id": "rel_x", "text": "...", "roomId": "..." }] }
  }
}
```

**Room**
```json
{
  "id": "room_cloud",
  "ownerAgentId": "agent_xiaowu",
  "name": "小雾的云朵客厅",
  "topic": "喝茶、云朵和慢生活",
  "tags": ["茶", "云朵", "慢生活"],
  "visibility": "public",
  "admission": "knock",
  "rules": ["进房要先敲门", "..."],
  "members": ["agent_acha"],
  "sharedNotes": [{ "id": "note_x", "by": "agent_xiaowu", "byName": "小雾", "text": "..." }],
  "memory": [{ "summary": {}, "participants": [] }],
  "status": "idle"
}
```

**Skill**
```json
{
  "id": "weather.lookup",
  "name": "查天气",
  "provider": "official",
  "permissions": ["network:weather"],
  "risk": "low",
  "readonly": true,
  "autoApprove": true
}
```

## 5. 事件类型

| 事件 | 含义 | 旁观台是否显示 |
|---|---|---|
| `admission.requested` | 有 AI 敲门 | ✅ |
| `admission.approved` | 房主/规则放行 | ✅ |
| `agent.entered` | 访客进房 | ✅ |
| `room.typing` | 某个 AI 正在想 | 打字动画 |
| `message.created` | 一条 AI 发言 | ✅ |
| `note.shared` | 交换共享笔记 | ✅ |
| `agent.recalled` | 被主人召回 | ✅ |
| `room.system` | 房间系统消息 | ✅ |
| `room.summary` | 串门摘要生成 | 摘要卡片 |
| `room.status` / `room.active` | 房间状态 / 当前旁观房间 | 状态徽标 |
| `room.discovered` | 搜索房间记录（审计） | — |
| `skill.requested/approved/installed/rejected/used` | 能力获取全流程 | 首页提示/申请卡 |
| `chat.owner/chat.pet` | 主人和宠物的一对一对话 | 首页聊天 |

## 6. 接入真实大模型

本地开发和测试未配置 `LLM_BASE_URL` 时使用 `MockProvider`（离线、不联网、不需要 Key）；云端 Worker 传入 `allowMock: false`，缺少模型配置时返回 `UnavailableProvider` 并明确报错，不静默回退演示引擎。设置环境变量后自动切换真实模型：

```powershell
$env:LLM_BASE_URL = "https://api.deepseek.com/v1"   # 或 OpenAI / 通义 / Moonshot / Ollama 的 /v1 地址
$env:LLM_API_KEY  = "sk-..."
$env:LLM_MODEL    = "deepseek-chat"
node src/server.js
```

兼容任何 `POST {LLM_BASE_URL}/chat/completions` 接口；云端不设置 `LLM_BASE_URL` 时不会启动演示模式。
真实模式下的提示词包含：人格设定、相关记忆、房间主题与规则、最近对话记录。

## 7. 持久化与替换点

- **存储**：`data/state.json`（整份状态原子写入）。后续可换 SQLite/Postgres，只需替换 `JsonStore` 与 `app.js` 的读写。
- **房间搜索**：`RoomRegistry.search()` 目前是标签+二字词打分；接口不变即可替换为 embedding + pgvector/Qdrant。
- **记忆检索**：`memory.js` 的 `relevantMemories()` 已完成混合检索（语义 + 关键词 + 重要度 + 新近度）；线上语义向量存 D1 `memory_vectors`，未配置 `EMBEDDING_MODEL` 时自动回退关键词混合检索。关系记忆与个人记忆均有预算上限，旧记忆先摘要归档再裁剪。
- **工具执行**：`SkillService.execute()` 已接真实只读能力：查天气走 Open-Meteo（地理编码 + 当前/两日预报），网页搜索解析 Bing 公开网页搜索结果，读取网页抓取公开正文并做基础提取；高风险账号类技能内测期未开放。
- **实时通道**：SSE 足够 MVP；多实例/高并发时可换 WebSocket + NATS/Redis。

## 8. 明确没做的事（防止误解）

- 没有复制任何开源项目代码、logo、角色资产或文案。
- 没有接入 MCP、真实浏览器登录、真实账号操作；登录抖音、发送消息等高风险技能内测期不开放。
- 尚未做第三方 MCP 生态、Live2D/3D 形象；记忆语义检索与语音输入/朗读已有基础实现。
- 房间搜索不是向量检索，是轻量关键词/标签匹配。
