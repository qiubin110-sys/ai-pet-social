import { clip } from '../core/ids.js';
import { cosineSimilarity, decodeVector, encodeVector, normalizeCosineScore } from '../core/semantic.js';
import { collectMemoryIndexEntries } from '../core/memory.js';

/**
 * 可插拔 embedding 客户端（Slice 3 语义检索通道）：
 *  - 只有显式配置 EMBEDDING_MODEL 才启用，绝不默认拿聊天模型当 embedding；
 *  - 支持 OpenAI 兼容 /embeddings 接口，以及 Cloudflare Workers AI binding（模型名以 @cf/ 开头且 env.AI 存在）；
 *  - 任何 embedding 调用失败/超时都向上抛出，由调用方静默回退到关键词 + 重要度 + 新近度排序。
 */
export function createEmbeddingClient(env = process.env, { fetchImpl = globalThis.fetch, timeoutMs = 3500 } = {}) {
  const model = String(env?.EMBEDDING_MODEL || '').trim();
  if (!model) return null;
  const baseUrl = String(env?.EMBEDDING_BASE_URL || env?.LLM_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(env?.EMBEDDING_API_KEY || env?.LLM_API_KEY || '').trim();
  const ai = env?.AI && typeof env.AI.run === 'function' ? env.AI : null;
  const useWorkersAi = model.startsWith('@cf/') && ai;
  if (!useWorkersAi && !baseUrl) return null;

  async function embedOneBatch(texts) {
    const input = texts.map((t) => clip(String(t || ''), 500));
    if (useWorkersAi) {
      const result = await ai.run(model, { text: input });
      const data = Array.isArray(result?.data) ? result.data : Array.isArray(result?.response) ? result.response : [];
      if (!Array.isArray(data) || data.length !== input.length) throw new Error('embedding 返回条数不匹配');
      return data;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ model, input }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res || !res.ok) {
      const body = res && typeof res.text === 'function' ? await res.text().catch(() => '') : '';
      throw new Error(`embedding 请求失败 ${res ? res.status : 'unknown'}: ${clip(body, 160)}`);
    }
    const json = await res.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    if (!rows.length || rows.length !== input.length) throw new Error('embedding 返回条数不匹配');
    const ordered = [...rows].sort((a, b) => (Number(a?.index) || 0) - (Number(b?.index) || 0));
    const vectors = ordered.map((row) => (Array.isArray(row?.embedding) ? row.embedding : null));
    if (vectors.some((v) => !v || !v.length)) throw new Error('embedding 向量格式无效');
    return vectors;
  }

  return {
    model,
    label: useWorkersAi ? `workers-ai · ${model}` : `embedding · ${model}`,
    async embed(texts, { timeoutMs: callTimeout } = {}) {
      const list = Array.isArray(texts) ? texts : [texts];
      if (!list.length) return [];
      const batches = [];
      // 控制单次请求大小，避免长文本列表撑爆嵌入接口
      for (let i = 0; i < list.length; i += 16) batches.push(list.slice(i, i + 16));
      const out = [];
      for (const batch of batches) {
        // 调用级超时：用 Promise.race 兼容 AI binding（无 AbortSignal）
        const work = embedOneBatch(batch);
        const limit = Number(callTimeout) > 0 ? Number(callTimeout) : timeoutMs;
        let timerId = null;
        const timer = new Promise((_, reject) => {
          timerId = setTimeout(() => reject(new Error('embedding 超时')), limit);
        });
        let vectors;
        try {
          vectors = await Promise.race([work, timer]);
        } finally {
          if (timerId) clearTimeout(timerId);
        }
        for (const vec of vectors) out.push(vec);
      }
      return out;
    },
  };
}

/**
 * 计算当前问题的语义相似度：只读取 D1 memory_vectors 中与当前模型匹配的向量。
 * 返回 null 表示没有可用向量/查询向量失败，调用方应回退关键词通道。
 */
export async function buildSemanticScores({ embedder, userStore, userId, query }) {
  if (!embedder || !userStore || !userId || !String(query || '').trim()) return null;
  if (typeof userStore.listMemoryVectors !== 'function') return null;
  const rows = await userStore.listMemoryVectors(userId);
  if (!Array.isArray(rows) || !rows.length) return null;
  const usable = rows.filter((r) => r && r.model === embedder.model && r.memory_id && r.vector);
  if (!usable.length) return null;
  const [queryVector] = await embedder.embed([query], { timeoutMs: 2500 });
  if (!Array.isArray(queryVector) || !queryVector.length) return null;
  const scores = new Map();
  for (const row of usable) {
    const vec = decodeVector(row.vector);
    if (!vec.length || vec.length !== queryVector.length) continue;
    scores.set(row.memory_id, normalizeCosineScore(cosineSimilarity(queryVector, vec)));
  }
  return scores.size ? scores : null;
}

/**
 * 增量同步向量索引：
 *  - 只为当前 personal + archives 中还没有同模型向量的条目生成 embedding；
 *  - 每次最多补 16 条，其余留给下次聊天后的后台任务；
 *  - 清掉已不在当前记忆里的陈旧向量，避免删除/归档/清空后残留。
 */
export async function syncMemoryVectors({ embedder, userStore, userId, agent }) {
  if (!embedder || !userStore || !userId || !agent) return { indexed: 0, deleted: 0, pending: 0 };
  if (typeof userStore.listMemoryVectors !== 'function' || typeof userStore.upsertMemoryVectors !== 'function') {
    return { indexed: 0, deleted: 0, pending: 0 };
  }
  const entries = collectMemoryIndexEntries(agent);
  const activeIds = new Set(entries.map((e) => e.id));
  const existingRows = await userStore.listMemoryVectors(userId);
  const byId = new Map();
  const staleIds = [];
  for (const row of existingRows || []) {
    if (!row || !row.memory_id) continue;
    if (!activeIds.has(row.memory_id)) staleIds.push(row.memory_id);
    else if (row.model === embedder.model) byId.set(row.memory_id, row);
  }
  if (staleIds.length && typeof userStore.deleteMemoryVectors === 'function') {
    await userStore.deleteMemoryVectors(userId, staleIds);
  }
  const missing = entries.filter((e) => !byId.has(e.id));
  const batch = missing.slice(0, 16);
  let indexed = 0;
  if (batch.length) {
    const vectors = await embedder.embed(batch.map((e) => e.text));
    if (!Array.isArray(vectors) || vectors.length !== batch.length) throw new Error('embedding 返回条数不匹配');
    const now = new Date().toISOString();
    const rows = batch.map((entry, i) => {
      const vec = vectors[i];
      if (!Array.isArray(vec) || !vec.length) throw new Error('embedding 向量格式无效');
      return {
        memoryId: entry.id,
        model: embedder.model,
        dim: vec.length,
        vector: encodeVector(vec),
        updatedAt: now,
      };
    });
    await userStore.upsertMemoryVectors(userId, rows);
    indexed = rows.length;
  }
  return { indexed, deleted: staleIds.length, pending: Math.max(0, missing.length - batch.length) };
}
