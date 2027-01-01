import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cosineSimilarity,
  decodeVector,
  encodeVector,
  normalizeCosineScore,
} from '../src/core/semantic.js';
import {
  buildSemanticScores,
  createEmbeddingClient,
  syncMemoryVectors,
} from '../src/llm/embeddings.js';
import { ensureMemory } from '../src/core/memory.js';

function fakeVectorStore() {
  const rows = [];
  return {
    rows,
    async listMemoryVectors() { return rows.map((r) => ({ ...r })); },
    async upsertMemoryVectors(userId, list) {
      for (const row of list) {
        const idx = rows.findIndex((r) => r.user_id === userId && r.memory_id === row.memoryId);
        const saved = {
          user_id: userId,
          memory_id: row.memoryId,
          model: row.model,
          dim: row.dim,
          vector: row.vector,
          updated_at: row.updatedAt,
        };
        if (idx >= 0) rows[idx] = saved;
        else rows.push(saved);
      }
      return list.length;
    },
    async deleteMemoryVectors(userId, ids) {
      const set = new Set(ids);
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].user_id === userId && set.has(rows[i].memory_id)) rows.splice(i, 1);
      }
    },
  };
}

test('语义向量工具：Float32 base64 编解码往返、余弦相似度与归一化', () => {
  const vec = [0.25, -0.5, 1.5, 0];
  const encoded = encodeVector(vec);
  assert.ok(encoded && typeof encoded === 'string');
  const decoded = decodeVector(encoded);
  assert.equal(decoded.length, vec.length);
  for (let i = 0; i < vec.length; i++) assert.ok(Math.abs(decoded[i] - vec[i]) < 1e-6);
  assert.ok(Math.abs(cosineSimilarity(vec, vec) - 1) < 1e-6);
  assert.ok(cosineSimilarity([1, 0], [0, 1]) === 0);
  assert.deepEqual(decodeVector('not-a-vector'), []);
  assert.deepEqual(decodeVector(''), []);
  assert.ok(normalizeCosineScore(1) === 1);
  assert.ok(normalizeCosineScore(0) === 0.5);
  assert.ok(normalizeCosineScore(-1) === 0);
});

test('embedding 客户端：未配置 EMBEDDING_MODEL 不启用，配置后走独立 /embeddings 接口并支持 Workers AI', async () => {
  assert.equal(createEmbeddingClient({ LLM_BASE_URL: 'https://api.example.com/v1', LLM_API_KEY: 'chat-key', LLM_MODEL: 'chat-model' }), null);

  const calls = [];
  const embedder = createEmbeddingClient({
    EMBEDDING_MODEL: 'embed-small',
    EMBEDDING_API_KEY: 'embed-test-key',
    EMBEDDING_BASE_URL: 'https://embed.example.com/v1/',
  }, {
    fetchImpl: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { index: 1, embedding: [0, 1] },
            { index: 0, embedding: [1, 0] },
          ],
        }),
      };
    },
  });
  assert.ok(embedder);
  assert.equal(embedder.model, 'embed-small');
  const vectors = await embedder.embed(['第一句', '第二句']);
  assert.deepEqual(vectors, [[1, 0], [0, 1]], '返回顺序应按 index 对齐输入');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://embed.example.com/v1/embeddings');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer embed-test-key');
  assert.equal(calls[0].body.model, 'embed-small');
  assert.deepEqual(calls[0].body.input, ['第一句', '第二句']);

  const failing = createEmbeddingClient({ EMBEDDING_MODEL: 'embed-small', LLM_BASE_URL: 'https://embed.example.com/v1' }, {
    fetchImpl: async () => ({ ok: false, status: 429, text: async () => 'quota exceeded' }),
  });
  await assert.rejects(() => failing.embed(['x']), /embedding 请求失败 429/);

  const seen = [];
  const workersAi = createEmbeddingClient({
    EMBEDDING_MODEL: '@cf/baai/bge-small-zh-v1.5',
    AI: {
      async run(model, input) {
        seen.push({ model, input });
        return { data: [[0.1, 0.2], [0.3, 0.4]] };
      },
    },
  });
  assert.ok(workersAi.label.includes('workers-ai'));
  const aiVectors = await workersAi.embed(['甲', '乙']);
  assert.deepEqual(aiVectors, [[0.1, 0.2], [0.3, 0.4]]);
  assert.equal(seen[0].model, '@cf/baai/bge-small-zh-v1.5');
  assert.deepEqual(seen[0].input.text, ['甲', '乙']);
});

test('语义分数与向量同步：增量补索引、缓存与模型匹配、清理陈旧向量且不写入 state', async () => {
  const embedder = {
    model: 'embed-small',
    async embed(texts) {
      return texts.map((t, i) => [String(t).length + i, 1, 0]);
    },
  };
  const store = fakeVectorStore();
  const agent = { memory: { personal: [], relationships: {}, archives: [] } };
  const memory = ensureMemory(agent);
  for (let i = 0; i < 20; i++) {
    memory.personal.push({ id: `m${i}`, ts: `2027-01-01T00:00:${String(i).padStart(2, '0')}Z`, kind: 'chat', role: 'owner', text: `记忆文本${i}`, importance: 2 });
  }
  memory.archives.push({
    id: 'arc1',
    createdAt: '2027-01-01T00:00:00Z',
    rangeEnd: '2027-01-01T00:00:00Z',
    summary: '早期去海边的约定',
    events: [],
    promises: [],
    unresolved: [],
    importance: 3,
  });
  const first = await syncMemoryVectors({ embedder, userStore: store, userId: 'u1', agent });
  assert.equal(first.indexed, 16);
  assert.equal(first.pending, 5, '共 21 条（20 条个人 + 1 条归档），首轮补 16 条，剩 5 条待下次');
  const second = await syncMemoryVectors({ embedder, userStore: store, userId: 'u1', agent });
  assert.equal(second.indexed, 5);
  assert.equal(second.pending, 0);
  assert.equal(store.rows.length, 21);
  assert.equal(store.rows.find((r) => r.memory_id === 'arc1').model, 'embed-small');
  assert.ok(!JSON.stringify(agent).includes('"vector"'), '向量不应写进 agent.memory / state_json');

  // 查询语义分数：只使用同模型向量
  const scores = await buildSemanticScores({ embedder, userStore: store, userId: 'u1', query: '去海边' });
  assert.ok(scores instanceof Map);
  assert.ok(scores.has('arc1'));
  assert.ok(scores.get('arc1') > 0.5);
  const mismatched = await buildSemanticScores({
    embedder: { model: 'other-model', embed: embedder.embed },
    userStore: store,
    userId: 'u1',
    query: '去海边',
  });
  assert.equal(mismatched, null);

  // 删除/归档一处记忆后再次同步会清掉陈旧向量
  memory.personal = memory.personal.filter((m) => m.id !== 'm0');
  memory.archives = [];
  const third = await syncMemoryVectors({ embedder, userStore: store, userId: 'u1', agent });
  assert.equal(third.deleted, 2, 'm0 与 arc1 的陈旧向量应被清理');
  assert.ok(!store.rows.some((r) => r.memory_id === 'm0' || r.memory_id === 'arc1'));
});

test('Slice 3 接线：D1 独立向量表/迁移、Worker 语义召回与后台同步、清空记忆级联清向量', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const schema = read('db/schema.sql');
  const migration = read('db/migrations/20270101-memory-vectors.sql');
  for (const text of [schema, migration]) {
    assert.match(text, /CREATE TABLE IF NOT EXISTS memory_vectors/);
    assert.match(text, /memory_id TEXT NOT NULL/);
    assert.match(text, /PRIMARY KEY \(user_id, memory_id\)/);
  }
  const store = read('src/store/d1-user-store.js');
  assert.match(store, /async listMemoryVectors/);
  assert.match(store, /async upsertMemoryVectors/);
  assert.match(store, /async deleteMemoryVectors/);
  assert.match(store, /async clearMemoryVectors/);
  const worker = read('src/worker.js');
  assert.match(worker, /createEmbeddingClient\(env\)/);
  assert.match(worker, /buildSemanticScores\(\{ embedder, userStore, userId, query: cleanText \}\)/);
  assert.match(worker, /syncMemoryVectors\(\{ embedder, userStore, userId, agent: owner \}\)/);
  assert.match(worker, /semanticScores,/);
  assert.match(worker, /clearMemoryVectors\(userId\)/);
  assert.match(worker, /semanticMemory: Boolean\(embedder\)/);
  assert.match(worker, /semanticModel: embedder \? embedder\.model : ''/);
  assert.match(read('wrangler.toml'), /EMBEDDING_MODEL = "@cf\/baai\/bge-m3"/);
  assert.match(read('wrangler.toml'), /\[ai\]\s*binding = "AI"/);
  assert.match(read('src/core/pet-service.js'), /semanticScores: options\.semanticScores/);
  assert.match(read('.env.example'), /EMBEDDING_MODEL/);
  assert.match(read('src/llm/embeddings.js'), /EMBEDDING_MODEL/);
});
