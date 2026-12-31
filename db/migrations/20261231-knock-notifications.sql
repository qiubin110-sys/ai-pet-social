-- 敲门提醒与原生 App 通知设备绑定（2026-12-31）
-- 应用方式：
--   npx wrangler d1 execute ai-pet-social --remote --file=db/migrations/20261231-knock-notifications.sql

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
