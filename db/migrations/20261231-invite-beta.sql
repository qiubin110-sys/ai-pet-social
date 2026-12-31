-- 内测邀请码与邀请关系（2026-12-31）
-- 生产 D1 已存在旧版 invite_codes（code / max_uses / used_count / expires_at / created_at），
-- 本迁移为一次执行：执行前请确认列尚未添加。应用方式：
--   npx wrangler d1 execute ai-pet-social --remote --file=db/migrations/20261231-invite-beta.sql

ALTER TABLE invite_codes ADD COLUMN owner_user_id TEXT;
ALTER TABLE invite_codes ADD COLUMN active INTEGER NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_codes_owner
  ON invite_codes(owner_user_id) WHERE owner_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS invite_bindings (
  invitee_user_id TEXT PRIMARY KEY,
  inviter_user_id TEXT NOT NULL,
  invite_code TEXT NOT NULL,
  bound_at TEXT NOT NULL,
  FOREIGN KEY (invitee_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (inviter_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_invite_bindings_inviter ON invite_bindings(inviter_user_id);
