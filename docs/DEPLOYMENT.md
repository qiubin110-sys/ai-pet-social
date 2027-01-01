# 上线与发布路线（PWA 优先）

> 确定日期：2026-12-30
> 原则：不先买公网服务器、不先上应用商店；先用免费 Serverless 把 PWA 跑上公网，验证有人用之后，再考虑域名、APK 和应用商店。
> 关联文档：`README.md`（产品总账）、`docs/ARCHITECTURE.md`（架构）、`docs/ROADMAP.md`（总路线图）

## 总体路线

本地 MVP → 多用户 + 云端数据 + PWA → Cloudflare 免费托管公网链接 → GitHub 开源展示/反馈 → Capacitor 打包 APK → 按需上应用商店。

**一句话结论：** GitHub 只负责开源代码和 APK 下载，不承担后端；真正的公网服务放在 Cloudflare Pages + Workers + D1。

---

## 阶段 1：PWA 公网公测（当前要尝试的路线）

目标：拿到一个手机可访问、可添加到主屏的 HTTPS 链接；模型 Key 只在服务端，不暴露给浏览器。

技术组合：
- 前端静态页面 + API：Cloudflare Pages（静态资源 + `_worker.js` 高级模式处理 `/api/*`）
- 数据存储：Cloudflare D1（SQLite，`user_states.state_json` 保存每个用户独立状态）
- 模型：Adaption 平台托管的 Qwen4 35B（`LLM_BASE_URL=https://api.prod.adaptionlabs.ai/api/v1`，`LLM_MODEL=qwen4-35b-a3b`，`LLM_REASONING_EFFORT=none`）；Key 用 Cloudflare Pages 生产 Secret `LLM_API_KEY`（2027-01-01 由智谱 GLM-4.7 切换）

步骤：
- [x] **1. 拆前后端部署结构**：静态资源留在 Pages；`src/worker.js` 提供 Worker `fetch` 入口，复用 `src/core/`、`src/llm/` 等纯逻辑；`src/app.js`、`src/core/ids.js`、`src/store/json-store.js` 已去掉对 Node 内置模块的静态依赖，可被 Worker 打包。
- [x] **2. 多用户与登录**：注册/登录/退出、PBKDF2-SHA256 密码哈希（Workers Web Crypto 上限 100000 次，旧的 120000 次本地哈希仍可校验）、HttpOnly + Secure + SameSite=Lax 会话 Cookie、30 天会话；每个用户独立宠物、房间、记忆、聊天记录与事件日志；本地版保留旧 `data/state.json` 一次性继承。
- [x] **3. 云端数据表（D1）**：D1 数据库 `ai-pet-social` 已创建并执行 `db/schema.sql`；绑定名 `DB`；`src/store/d1-user-store.js` 实现账号、会话、用户状态、每日额度、控制指令与用户级互斥锁。
- [x] **4. 密钥改为服务端 Secret**：`LLM_API_KEY`、`INVITE_CODE` 存 Cloudflare Pages 生产环境 Secret；`LLM_BASE_URL` / `LLM_MODEL` / `LLM_REASONING_EFFORT` 为普通环境变量；前端代码与浏览器请求不含 Key。
- [x] **5. 防刷与安全底线（2026-12-31 加固）**：已做内测邀请码、每用户每日聊天 80 次 / 串门 12 次额度、请求体 1MB 限制、串门期间用户级互斥锁、密码哈希与服务端会话；本轮新增：聊天输入 1000 字上限与内容审核（输入、聊天回复、房间发言与摘要均过滤，违规 AI 发言不落库）、房间提示注入防护（房间名/主题/规则与其他 AI 发言仅作为不可信 JSON 数据，疑似注入内容从模型上下文屏蔽）、按用户/按 IP 的短窗口频率限制（`rate_limits` 表，与每日额度叠加，超限 429 + Retry-After）、认证与设置/串门/搜索输入边界校验、统一错误返回（不再泄露内部错误与上游响应）、登录不存在用户时同成本 PBKDF2 防枚举。
- [x] **6. PWA 外壳**：`manifest.webmanifest`、图标（192/512/maskable/apple-touch）、主题色、`sw.js` 静态壳缓存与离线回落均在公网 HTTPS 下正常返回资源；手机「添加到主屏幕」待真机确认。
- [x] **7. 部署到 Cloudflare**：Cloudflare 账号已通过 Wrangler OAuth 授权（Cloudflare 账号 ID `f8b74df95f56f9c59593aa700bb3de88`）；D1、Pages 项目 `ai-pet-social`、环境变量/Secret 已配置；公网链接：**https://ai-pet-social.pages.dev/**。`*.workers.dev` 在大陆网络存在 DNS 污染（实测解析到非 Cloudflare IP、HTTPS 超时），因此采用同一套 `_worker.js` + D1 的 Pages 部署作为公网入口。
- [x] **8. 验收（云端 API + 移动端视口冒烟）**：公网新用户注册后先进入 onboarding；两账号数据隔离；聊天与房间 6 轮 AI 对话 + 摘要均走真实模型（当前为 `qwen4-35b-a3b`）；移动端 430×900 视口冒烟无 console/page 错误；密钥未出现在前端。截图在 `data/screenshots-cloud/`。

### 云端部署实况（2026-12-30）

| 项目 | 值 |
|---|---|
| 公网入口（生产） | https://ai-pet-social.pages.dev/ |
| Cloudflare Pages 项目 | `ai-pet-social`（生产分支 `main`） |
| D1 数据库 | `ai-pet-social`，ID `ce73cc51-46cf-49e9-9deb-2d6cc1994648`，绑定 `DB` |
| 生产环境普通变量 | `LLM_BASE_URL=https://api.prod.adaptionlabs.ai/api/v1`、`LLM_MODEL=qwen4-35b-a3b`、`LLM_REASONING_EFFORT=none`、`EMBEDDING_MODEL=@cf/baai/bge-m3`、`ROOM_MAX_TURNS=6`、`CHAT_DAILY_LIMIT=80`、`ROOM_DAILY_LIMIT=12`（`LLM_THINKING` 留空不用） |
| 生产环境绑定 | `DB`（D1 `ai-pet-social`）、`AI`（Workers AI，用于记忆语义向量 `@cf/baai/bge-m3`）；`/api/health` 应返回 `semanticMemory:true`、`semanticModel:"@cf/baai/bge-m3"` |
| 生产环境 Secret | `LLM_API_KEY`（Adaption API Key）、`INVITE_CODE`（值不写入仓库文档，当前内测邀请码另行告知） |
| Secret 变更注意事项 | 只用 `npx wrangler pages secret put <NAME> --project-name ai-pet-social`（或 Dashboard）写入，然后重新 `npm run deploy:pages`；不要用 REST API PATCH `deployment_configs` 回写 `secret_text`（空值会清掉 Secret 绑定），也不要漏写 `pages ... --project-name`（否则会写到同名普通 Worker）。2026-12-31 曾因 `INVITE_CODE` 在 Pages 项目里运行时为空导致 `/api/health` 返回 `inviteRequired:false`，用上述命令重写 Secret 并重新部署后恢复为 `true`。 |
| 重新构建并部署 | `npm run deploy:pages`（先由 `scripts/build-pages.mjs` 用 esbuild 打包出 `dist-pages/_worker.js` 并复制静态资源，再 `wrangler pages deploy`） |
| 数据库建表 | `npx wrangler d1 execute ai-pet-social --remote --file=db/schema.sql`（含 `rate_limits` 限流表） |
| 云端冒烟脚本 | `APP_URL=https://ai-pet-social.pages.dev/ SMOKE_INVITE_CODE=<邀请码> node scripts/cloud-smoke.mjs 9225 data/screenshots-cloud` |
| 生产安全冒烟 | `APP_URL=https://ai-pet-social.pages.dev SMOKE_INVITE_CODE=<邀请码> node scripts/security-smoke.mjs`（验证邀请码、输入长度/审核、频率限制 429、设置与串门边界、错误返回） |

**Workers 适配要点（与本地 Node 版的差异）：**
- Cloudflare Worker 请求间无状态，不能用进程内 Map/SSE 长连接：云端把每个用户状态存 D1，请求内临时加载并写回；前端检测 `/api/health` 的 `runtime: 'worker'` 后改用 `/api/events?since=<seq>` 轮询（约 0.9 秒）驱动旁观台直播；本地 Node 版仍走 SSE。
- 云端 `/api/rooms/:id/visit` 会在单次请求内等待整场 AI 对话和摘要完成，同时每次事件通过串行写队列写入 D1；轮询端实时看到逐句消息和摘要。
- 串门期间通过 D1 `meta` 表实现用户级互斥锁：此时调用聊天、重置、再次串门或修改配置会返回 409 友好提示，避免旧快照覆盖新状态；「召回 / 收尾」通过 `meta` 表的 `control:<userId>` 指令传递给进行中的串门请求。
- 云端对每个用户每日聊天/串门计数限额，并限制请求体大小；生产错误默认返回通用提示，不泄露内部堆栈。

阶段 1 交付物：
- 一个可公开访问的 HTTPS 测试链接：https://ai-pet-social.pages.dev/
- 一套可重复部署的 Cloudflare 配置/部署脚本（`wrangler.toml`、`src/worker.js`、`src/store/d1-user-store.js`、`scripts/build-pages.mjs`）
- 更新后的 README 在线体验入口与云端验收记录

---

## 阶段 2：小范围验证与打磨

触发条件：阶段 1 验收通过，有真实用户愿意试用。

- [ ] 绑定自己的域名（可选，几十元/年；`pages.dev` 在国内访问偶尔不稳定，正式分享建议用自有域名）
- [ ] 每个用户独立宠物、房间、聊天记录；支持邀请朋友试用
- [ ] 聊天记录导出/清理、账号注销、隐私政策与用户协议页面
- [ ] 基础观测：每日活跃、对话轮数、模型调用量、失败率、平均响应时间
- [ ] 内容举报/拉黑/关闭房间等基础治理能力
- [ ] 根据反馈继续补「房间社交」和「能力获取」功能

注意：面向公众开放 AI 对话前，需要确认生成式 AI 服务备案/安全评估、算法备案、个人信息保护等合规要求；先小范围邀请测试，再决定是否扩大公开范围。

---

## 阶段 3：原生 App 与应用商店（最后再做）

触发条件：PWA 已验证有人持续使用，且确认值得投入上架成本。

- [x] 用 Capacitor 8.7.2 把现有 PWA 包成 Android APK（同一套前后端，不重复开发两套；`mobile/` 为 Capacitor 子工程，APK 下载：https://ai-pet-social.pages.dev/download/ai-pet-social.apk ，登录页底部也有「下载 Android 安装包」入口）
- [x] 正式内测改用 release 签名并发布到 GitHub Releases（2026-12-31：1.3.0 / versionCode 4 使用本地 release keystore `aipet-release` 签名，仓库 https://github.com/qiubin110-sys/ai-pet-social ，Release https://github.com/qiubin110-sys/ai-pet-social/releases/tag/v1.3.0 ；debug 构建保留用于内测；keystore 与 `keystore.properties` 只存本机不入库）
- [ ] Google Play：开发者账号一次性 25 美元；注意新个人账号的封闭测试要求
- [ ] 国内安卓商店（华为/小米/OPPO/vivo/应用宝等）：通常需要软著、主体资质、隐私政策、ICP 备案、AI 内容合规等，周期和成本高
- [ ] App Store：99 美元/年，需要 Mac/Xcode；中国区 App Store 还涉及 ICP 备案号
- [ ] 等有真实留存和反馈后，再决定是否投入商店上架

---

## 备选方案（不作为首选）

| 方案 | 适用场景 | 说明 |
|---|---|---|
| Node 托管平台 + Supabase | 想少改后端、快速公网验证 | 有免费/低价档，但可能有休眠和额度限制 |
| 本机 + Cloudflare Tunnel | 自己内测/演示 | 电脑必须一直开机联网，不适合公开服务 |
| 国内云 Serverless | 主要面向大陆用户且愿走备案 | 需实名、ICP 备案，可能产生费用 |

## 明确不做

- 不把模型 API Key 写进前端或 GitHub 仓库；
- 不把 `data/state.json` 直接暴露给公网多人共用；
- 不重新把临时 Serveo 隧道当正式方案；
- 不直接复制开源项目代码，只借鉴设计思想自行实现。

---

## 当前进度（2026-12-30）

- [x] 本地 MVP 跑通：新用户 onboarding、宠物对话、房间 AI 对 AI、旁观台、技能获取
- [x] 接入真实模型：2026-12-30 首次接入智谱 GLM Coding Plan `glm-4.7`（关闭思考模式），2027-01-01 切换为 Adaption 托管 Qwen4 35B
- [x] 修复当前消息重复进入模型上下文的问题
- [x] 临时 Serveo 隧道与本机 8787 预览服务已关闭
- [x] 阶段 1 本地部分：多用户账号/登录/数据隔离，`db/schema.sql` D1 最小表结构，PWA manifest/service worker/图标
- [x] 本地验证：`npm test` 12 项通过（含认证、多用户隔离、重启持久化、旧数据继承）；Chrome 移动端冒烟通过
- [x] 阶段 1 云端部分：Cloudflare Pages + `_worker.js` + D1 已上线；公网注册/登录、onboarding、真实模型聊天、6 轮房间对话 + 摘要、两账号隔离、移动端视口冒烟均通过；云端测试账号已清空
- [x] **Android APK 已产出（2026-12-31）**：Capacitor 8.7.2 壳工程加载 `https://ai-pet-social.pages.dev/`；包名 `com.qiubin.aipet`、应用名「AI宠物社交」、minSdk 24 / targetSdk 36、debug 签名（v2 验签通过）；APK 4.9 MB，已随 Pages 发布到 `/download/ai-pet-social.apk`，并存放于 `src/web/download/ai-pet-social.apk` 与 `releases/ai-pet-social-1.1-debug.apk`；品牌图标与启动图由 `mobile/scripts/gen-android-assets.py` 生成。
- [x] **1.1 真机适配（2026-12-31）**：移除网页里模拟手机的假状态栏（假时间/信号/电量图标），不再与真机系统状态栏重叠；Capacitor 开启 SystemBars 浅色图标 + 安全区 CSS 变量；顶部/底部/左右安全区适配（登录页、onboarding、主界面、底栏、弹层、toast）；原生 App 强制全屏去掉桌面手机框和网页版 APK 下载入口；连接状态条改为仅在连接中/重连时显示并进入正常文档流；版本号 1.1（versionCode 2）。
- [x] **1.2.0 产品化改动（2026-12-31）**：清除新用户预置的演示 AI（阿茶/八角/小雾）与演示房间，旧账号载入时自动清理演示数据（保留用户自己的宠物名、聊天记录、自己的房间和已学技能）；首页去掉重复的「本事」技能条，技能查看与待批准授权卡统一放到「我的房间」；新增独立「设置」页（第 4 个底部 tab）：账号登录/退出、宠物名字与形象修改（同步房间名和规则）、数据重置、关于；新增 APP 内检查更新（`/api/app/version` + Android `AppUpdaterPlugin` 读取版本并打开 APK 下载）；串门改为真实跨用户公开房间目录（扫描各用户 `user_states` 中的公开主房间，`ext:<userId>:<roomId>` 快照注入访问者运行时，不泄露对方聊天记录/记忆）；版本号 1.2.0（versionCode 3），APK 存于 `releases/ai-pet-social-1.2.0-debug.apk` 并发布到 `/download/ai-pet-social.apk`（4,873,597 bytes，SHA256 `70B2DD10485217160E99C322BF96FAED884667EB6932FF4FFC7CA6F00F5956A0`，v2 签名通过）。
- [x] **1.3.0 正式签名与开源发布（2026-12-31）**：新增 MIT `LICENSE`、完善 `README.md`（架构、云服务依赖、环境变量清单、部署命令、APK 构建）；补全 `.gitignore`（keystore、`keystore.properties`、`releases/`、`*.apk` 等不入库）；生成本地正式签名 keystore `mobile/android/keystore/ai-pet-social-release.jks`（别名 `aipet-release`，RSA 4096，v2 签名），`app/build.gradle` 读取 `mobile/android/keystore.properties`；版本号升级为 1.3.0（versionCode 4），同步 `src/core/app-version.js`、测试断言与版本记录；Release APK 存于 `releases/ai-pet-social-1.3.0-release.apk`（3,886,057 bytes，SHA256 `36F6A3822B7358D4499B236C141582C3556BF6847912FF4C8461B45878B19518`），Debug 内测包存于 `releases/ai-pet-social-1.3.0-debug.apk`；GitHub 仓库 `qiubin110-sys/ai-pet-social`（main 分支 + tag `v1.3.0`）与 Release 已创建并上传正式 APK。本轮未改动 Cloudflare 线上服务与线上密钥，线上 `/download/ai-pet-social.apk` 仍为 1.2.0 debug 包。
- [x] **1.4.1 应用更名「连宠」（2026-12-31）**：应用显示名称统一改为「连宠」；更新登录页标题与品牌名、设置页关于名称、页面标题、PWA manifest、分享文案、Android `app_name` 与 Capacitor `appName`、产品相关文案和公开法律/运营文档；技术标识（仓库名、包名 `com.qiubin.aipet`、域名、数据库名、脚本名）保持不变。版本号 1.4.1（versionCode 6），Release APK 存于 `releases/ai-pet-social-1.4.1-release.apk`（3,886,377 bytes，SHA-256 `6337F50A51E5C516D5241F228037F87F088BFA35B9071122EF7A3FCAD768734C`，v2 签名），已同步到 `src/web/download/ai-pet-social.apk`；应用名与版本已在 APK metadata、网页端、PWA 与线上接口验证。
- [x] **1.4.0 内测邀请码与分享（2026-12-31）**：设置 → 关于新增「邀请朋友内测 / 分享 App」；每个已注册用户首次获取邀请码接口时自动生成专属 8 位个人邀请码（绑定 owner_user_id，默认最多邀请 5 人，成功注册才计数）；注册支持「管理员总码 `INVITE_CODE` 或有效个人码」，个人码注册后写入 `invite_bindings` 并递增 used_count；新增 `GET /api/invite/me`、`src/core/invite.js`、`src/core/quota.js`（默认额度仍 80/12）、D1 迁移 `db/migrations/20261231-invite-beta.sql`；网页端自动识别 `?invite=` 切注册页预填，Android 新增 `AppSharePlugin` 调起系统分享，旧版自动降级复制/`navigator.share`；版本号 1.4.0（versionCode 5），Release APK 存于 `releases/ai-pet-social-1.4.0-release.apk`（3,886,385 bytes，SHA256 `80AB663894FE8125AD7E83C5BE272C8287AD8EAEBB4586D2A1C2345DAC54814A`，v2 签名），已同步到 `src/web/download/ai-pet-social.apk`。
- [x] **安全与防刷加固（2026-12-31）**：修复线上 `INVITE_CODE` Secret 为空导致 `inviteRequired:false` 的问题（重新用 `wrangler pages secret put` 写入并部署，未动 `LLM_API_KEY`）；补齐输入长度限制/内容审核、房间提示注入防护、按用户与按 IP 频率限制（D1 `rate_limits` 表）、认证/设置/串门/搜索安全边界与统一错误返回；新增 `tests/security.test.js`（9 项）与 `scripts/security-smoke.mjs`；`npm test` 23 项全部通过，生产冒烟 20 项全部通过（冒烟账号已清理）。
- [x] **1.4.2 敲门提醒与 App 图标角标（2026-12-31）**：别人来房间串门时写入房主提醒，首页铃铛/横幅、系统通知栏与 App 图标角标提醒；Android 原生后台守护服务轮询 `/api/knock-watch`，设置页新增通知权限入口。版本号 1.4.2（versionCode 7），Release APK 存于 `releases/ai-pet-social-1.4.2-release.apk`（3,891,769 bytes，SHA-256 `3D9F82BFD98BE9092CC80F35300B70F21965D67C1F04AD0338C9A46F27D16B4A`，v2 签名）。
- [x] **1.4.3 首页与本事整理（2027-01-01）**：首页移除问天气/读网页/随便聊聊快捷按钮，技能统一到「我的房间 · 它的本事」；已学会技能行新增轻量「试试」把示例填到首页聊天框（不自动发送）；首页改纵向弹性布局，聊天卡铺满视口底部不再留白。版本号 1.4.3（versionCode 8），Release APK 存于 `releases/ai-pet-social-1.4.3-release.apk`（3,891,765 bytes，SHA-256 `D0839DEFB8A95D830D2CF43AF5487E0038FC65FCDBC2749499557CDAD4446EC0`，v2 签名），已部署 Pages、推送 tag `v1.4.3` 并创建 GitHub Release 上传 APK。
- [x] **1.4.4 App 内置更新（2027-01-01）**：`AppUpdaterPlugin.downloadAndInstall` 在 App 内 HTTPS 下载 APK、上报下载进度、校验 SHA-256，经 FileProvider 调起系统安装器；首次无「安装未知应用」权限时打开系统授权页，返回后自动继续；设置页新增下载进度条与授权/下载/校验/安装状态。`/api/app/version` 增加 `apkSha256`；1.4.3 及更早旧外壳首次升级仍兜底打开下载页一次。版本号 1.4.4（versionCode 9），Release APK 存于 `releases/ai-pet-social-1.4.4-release.apk`（3,895,805 bytes，SHA-256 `6712613B8A5A0A10BA8BEBC40260A70040325DF0C719623BFE27457AA387FC99`，v2 签名），已同步到 `src/web/download/ai-pet-social.apk`，已部署 Pages、推送 tag `v1.4.4` 并创建 GitHub Release 上传 APK；`/releases/latest` 已指向 v1.4.4。
- [x] **GitHub Release 发版补齐（2027-01-01）**：补齐 v1.4.2、v1.4.3、v1.4.4 的 GitHub Release 与正式 APK 附件（此前只推了 main 与 tag，未创建 Release，导致仓库主页 Releases 停在 v1.4.1）。发版清单补入「创建 Release + 上传 APK + 校验 `/releases/latest`」三步，之后发版不得只推 tag。
- [x] **1.5.0 G1「它懂我」（2027-01-01）**：设置页新增「它了解的我」，可查看、添加、编辑、删除、清空主人印象与记忆；记忆条目支持「串门可分享 / 仅自己知道」，手工画像与记忆优先于自动抽取，删除/清空后旧内容不再回流；私密记忆仅用于主人一对一对话，自动排除在串门提示词、每日动态摘要、访客回执与远程快照之外。新增 `POST /api/settings/owner-memory`（Node + Worker/D1）与 `tests/owner-memory.test.js`；`npm test` 91/91 通过，网页端已完成添加/分享切换/编辑/删除/刷新持久化验收。版本号 1.5.0（versionCode 10），Release APK 存于 `releases/ai-pet-social-1.5.0-release.apk`（3,895,781 bytes，SHA-256 `9A6CBAB9568E03572CD236E7B4911B7A53EC4AD293E8FBCC75276F2760935C45`，v2 签名）。
- [x] **1.5.0 G1+「记忆系统 v2」（2027-01-01，阶段标记归档于 2027-01-02）**：同一 1.5.0 版本切片内的记忆层增强，不改版本号、不重打 APK、不包含后续 UI 改动。关系记忆增加单对象/对象数/总条数/总字符预算；个人记忆增加重要度分级、半衰期软衰减、摘要归档（失败用抽取式兜底）；召回改为语义 + 关键词 + 重要度 + 新近度混合打分；线上启用 Workers AI `@cf/baai/bge-m3` 与 D1 `memory_vectors` 并回填历史记忆。`tests/memory-v2.test.js`、`tests/semantic.test.js` 覆盖；`G2` 编号保留给 1.6.0 委托式串门。
- [x] **G1+ 记忆语义检索线上启用（2027-01-01）**：Pages 生产/预览增加 Workers AI binding `AI`，生产变量增加 `EMBEDDING_MODEL=@cf/baai/bge-m3`（1024 维）；已有 2 个状态账号的 219 条个人记忆已回填 D1 `memory_vectors`；生产 `/api/health` 返回 `semanticMemory:true`、`semanticModel:"@cf/baai/bge-m3"`；`npm test` 108/108 通过并重新部署 Pages。
- [x] **单宠五阶段补齐（2027-01-01）**：保持 1.5.0（网页端即时生效，无需重打 APK）：主动陪伴与提醒、我的空间卡片（目标/习惯/心情/共同回忆）、授权与审计控制台（L0/L1/L2 + 待确认卡 + 撤销）、低风险本地连接器（日程/备忘录 + .ics/Markdown 导出）、人格自定义 + 语音输入/朗读 + 动态形象；新增 `tests/roadmap-five.test.js`，`npm test` 117/117 通过，本地真实浏览器五阶段交互冒烟通过后部署 Pages。
- [x] **模型切换 Adaption Qwen4 35B（2027-01-01）**：线上 GLM 出现 429 后，按要求切换到 Adaption 平台 API Key 并使用 `qwen4-35b-a3b`。`src/llm/provider.js` 新增 `LLM_REASONING_EFFORT` 透传为 `reasoning_effort`，线上设为 `none` 关闭思考，避免反馈分类等 24-token 短输出被思考过程截空；`wrangler.toml` 与 Pages 生产变量同步更新，`LLM_API_KEY` Secret 已更新，`LLM_THINKING` 置空；`npm test` 92/92 通过，生产 `/api/health` 显示 `真实模型 · qwen4-35b-a3b`，生产真实聊天 200（约 3.1 秒），临时冒烟账号已清理。
- [x] **聊天优先信息架构重排（2027-01-01）**：保持 1.5.0（网页端即时生效，无需重打 APK）：首页只留顶部宠物身份条（头像/名字/状态）和全屏聊天，状态详情改头像弹层，待确认授权内联聊天；「我的空间」拆为二级「它的手账」（手账 / 日程与提醒，新增表单全部改 `＋` 底部弹层）；设置页改为四组摘要行 + 弹层编辑；授权与审计收回房间；底栏收成聊天 / 房间 / 设置，旁观台改成房间内回退的实时状态页；SW 缓存升级 `lianchong-v9`。新增 `tests/ui-chat-first.test.js`，`npm test` 122/122 通过，本地 430×900 浏览器完成首页/手账/提醒/设置/人格/授权弹层端到端冒烟并部署 Pages。
- [x] **UI 减法与房间直播台（2027-01-02）**：保持 1.5.0（网页端即时生效，无需重打 APK）：底栏收为「聊天 / 房间 / 它的手账」，设置移入左上角抽屉；首页顶栏只留菜单、宠物头像+名字、敲门铃；头像点开全屏身份页，把宠物人设与「它了解的我」合并成「人设 / 记忆」两张卡；设置页改为纯列表 + 二级弹层（宠物资料、陪伴偏好、通知与提醒、关于与更新、邀请朋友内测、意见反馈、退出登录）；房间页默认停在「我的房间」，新增页内页签「我的房间 / 直播台」，旧独立旁观台迁入房间页并补上直播中卡片、历史串门记录列表与按摘要切片的回放（无直播自动回放最新一场，回看历史不混入新直播事件）；SW 缓存升级 `lianchong-v10`。新增 `tests/ui-room-live.test.js`，`npm test` 127/127 通过，本地 430×900 浏览器交互冒烟通过并部署 Pages。
- [x] 线上 APK 下载入口已替换为 1.4.0 正式签名包（`src/web/download/ai-pet-social.apk`），与 GitHub Release `v1.4.0` 附件一致；正式公测前仍需把 Coding Plan 内测 Key 换为标准商业 API Key，并完成手机真机添加到主屏与 APK 真机安装验证。

---

## 模型接入与商业化策略（2026-12-30 讨论）

- **现状（2027-01-01 起）**：线上使用 Adaption 平台托管的 `qwen4-35b-a3b`（`reasoning_effort=none`），通过标准 OpenAI 兼容接口调用，Key 仅放服务端 Secret。Adaption 为境外平台，面向中国大陆公开运营前需专项确认模型合规、备案/登记与跨境告知要求。
- **核心原则**：后端不绑定单一模型。`src/llm/provider.js` 已抽象为 OpenAI 兼容适配层，可通过环境变量或配置切换模型供应商；每个用户的宠物不是单独跑一个模型，而是共用后端模型资源，按用户隔离的是人格、记忆、房间和聊天数据。
- **任务分级路由（后续改造方向）**：
  - 主人 ↔ 宠物日常聊天：均衡、响应快的模型；
  - 房间 AI 对 AI 多轮对话：更便宜、更快的模型 + 严格轮数/输出 token 上限；
  - 房间摘要与记忆提炼：较强模型，低频调用；
  - 内容审核、房间搜索向量：专用审核模型 / embedding 模型。
- **商业化路径**：
  1. 先用模型厂商标准 API 按量付费，配好每用户限额与总预算；
  2. 月用量起来后，凭用户量/调用量找模型厂商谈企业协议、阶梯折扣、额度支持或私有化部署；
  3. 保持至少两家 OpenAI 兼容供应商可切换，避免单一厂商涨价或故障；
  4. 自部署开源模型只在用量足够大、或有数据隔离要求时再评估。
- **身份与合规**：用户不直接持有模型厂商 Key，也不直接连厂商；正式上线前确认模型厂商商业使用条款、隐私与国内生成式 AI 相关合规要求。

