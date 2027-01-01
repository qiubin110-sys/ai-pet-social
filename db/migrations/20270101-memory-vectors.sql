-- 可选语义检索向量表：只在配置了 EMBEDDING_MODEL 后启用，未配置时为空表，不影响关键词检索。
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
