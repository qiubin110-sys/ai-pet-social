-- 反馈记录补充客户端环境快照（JSON）：由请求携带、服务端合并写入，不由模型编造。
ALTER TABLE feedback ADD COLUMN environment_json TEXT NOT NULL DEFAULT '{}';
