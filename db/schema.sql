-- 连宠 · Cloudflare D1（SQLite）最小数据结构
-- 阶段 1 目标：先把多用户账号、会话和每用户独立状态落到 D1；MVP 状态整体存 state_json，后续再按需拆表。
-- 应用方式（部署阶段执行）：
--   npx wrangler d1 execute ai-pet-social --file=db/schema.sql

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS user_states (
  user_id TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 公测防刷与每日额度（阶段 1 后续接 Worker 限流时使用）
CREATE TABLE IF NOT EXISTS usage_daily (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  chat_count INTEGER NOT NULL DEFAULT 0,
  room_turns INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 内测邀请码：个人专属码绑定 owner_user_id；环境变量 INVITE_CODE 继续作为总码兜底
CREATE TABLE IF NOT EXISTS invite_codes (
  code TEXT PRIMARY KEY,
  owner_user_id TEXT,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_codes_owner
  ON invite_codes(owner_user_id) WHERE owner_user_id IS NOT NULL;

-- 邀请绑定关系：记录谁邀请了谁，后续按邀请关系调整额度/规则直接从这张表读取
CREATE TABLE IF NOT EXISTS invite_bindings (
  invitee_user_id TEXT PRIMARY KEY,
  inviter_user_id TEXT NOT NULL,
  invite_code TEXT NOT NULL,
  bound_at TEXT NOT NULL,
  FOREIGN KEY (invitee_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (inviter_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_invite_bindings_inviter ON invite_bindings(inviter_user_id);

-- 按用户 / 按 IP 的短窗口频率限制（key 已做哈希处理，reset_at 为毫秒时间戳）
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 1,
  reset_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_at ON rate_limits(reset_at);

-- 一次性迁移标记等键值元数据
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 串门回执：访客簿 / 带回的纸条 / 朋友页（房主视角与访客视角各一条，按 visit id 幂等）
CREATE TABLE IF NOT EXISTS room_visits (
  id TEXT PRIMARY KEY,
  host_user_id TEXT NOT NULL,
  visitor_user_id TEXT NOT NULL,
  viewer_user_id TEXT NOT NULL,
  visitor_agent_name TEXT NOT NULL DEFAULT '',
  visitor_agent_avatar TEXT NOT NULL DEFAULT '',
  room_id TEXT NOT NULL,
  room_name TEXT NOT NULL DEFAULT '',
  summary_json TEXT NOT NULL DEFAULT '{}',
  notes_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  read_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_room_visits_host_time ON room_visits(host_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_room_visits_visitor_time ON room_visits(visitor_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_room_visits_viewer_time ON room_visits(viewer_user_id, created_at);

-- 意见反馈：用户提交的问题/建议/其他反馈（只保存用户确认的反馈原文与自动上下文，不保存聊天记录）
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  content TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'bug',
  status TEXT NOT NULL DEFAULT 'pending',
  resolution TEXT NOT NULL DEFAULT '',
  page TEXT NOT NULL DEFAULT 'unknown',
  app_version TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  environment_json TEXT NOT NULL DEFAULT '{}',
  day TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_feedback_user_time ON feedback(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_user_day ON feedback(user_id, day);

-- 敲门提醒：别人来房主的房间串门时，给房主写一条可轮询/通知栏展示的提醒（不保存聊天内容）
CREATE TABLE IF NOT EXISTS knock_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'knock',
  visitor_user_id TEXT NOT NULL DEFAULT '',
  visitor_name TEXT NOT NULL DEFAULT '',
  visitor_agent_avatar TEXT NOT NULL DEFAULT '',
  room_id TEXT NOT NULL DEFAULT '',
  room_name TEXT NOT NULL DEFAULT '',
  visit_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  read_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_knock_notifications_user_time ON knock_notifications(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_knock_notifications_user_unread ON knock_notifications(user_id, read_at);

-- 原生 App 后台敲门提醒设备绑定（只存 hash，不存原始 token）
CREATE TABLE IF NOT EXISTS notification_devices (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'android',
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_notification_devices_user ON notification_devices(user_id);

-- 可选语义检索向量（独立于 user_states.state_json；未配置 EMBEDDING_MODEL 时表为空）
CREATE TABLE IF NOT EXISTS memory_vectors (
  user_id TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  dim INTEGER NOT NULL DEFAULT 0,
  vector TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, memory_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_memory_vectors_user ON memory_vectors(user_id);
