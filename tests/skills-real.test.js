import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { CAPABILITY_HINTS, SKILL_CATALOG } from '../src/core/skills.js';
import { OpenAICompatibleProvider, createProvider } from '../src/llm/provider.js';
import { makeSkillFetchStub } from './helpers/skill-fetch-stub.js';

const fakeProvider = {
  name: 'fake',
  label: '测试模型',
  async chatOwner({ text }) { return `回声：${text}`; },
  async roomTurn() { return '你好呀'; },
  async summarizeRoom() { return { headline: '测试摘要', points: ['要点'], shared: [], memory: '记住这次聊天' }; },
};

function newApp(fetchImpl) {
  const stub = fetchImpl ? { fetchImpl, calls: [] } : makeSkillFetchStub();
  const app = createApp({ persist: false, turnDelayMs: 0, provider: fakeProvider, fetchImpl: stub.fetchImpl });
  app.completeOnboarding({
    petName: '团子',
    avatar: '🐱',
    personality: 'curious',
    theme: 'study',
    roomName: '团子的书房',
  });
  return { app, calls: stub.calls };
}

test('技能目录只保留已接入真实执行器的官方只读技能', () => {
  assert.deepEqual(SKILL_CATALOG.map((s) => s.id), ['weather.lookup', 'web.search', 'web.browse']);
  assert.ok(!SKILL_CATALOG.some((s) => s.id === 'douyin.login' || s.id === 'message.send'));
  assert.ok(CAPABILITY_HINTS.every((h) => ['weather.lookup', 'web.search', 'web.browse'].includes(h.skillId)));
});

test('查天气：走真实天气接口，支持今天/明天，缺城市和未知城市不乱编', async () => {
  const { app, calls } = newApp();

  const today = await app.chat('帮我查一下今天成都天气怎么样？');
  assert.equal(today.learnedSkill.id, 'weather.lookup');
  assert.equal(today.usedSkill.id, 'weather.lookup');
  assert.match(today.reply, /成都今天多云/);
  assert.match(today.reply, /10~18℃/);
  assert.doesNotMatch(today.reply, /演示数据/);
  assert.ok(calls.some((c) => c.url.startsWith('https://geocoding-api.open-meteo.com/v1/search')));
  assert.ok(calls.some((c) => c.url.startsWith('https://api.open-meteo.com/v1/forecast')));

  const tomorrow = await app.chat('明天成都天气怎么样？');
  assert.equal(tomorrow.usedSkill.id, 'weather.lookup');
  assert.match(tomorrow.reply, /成都明天小雨/);
  assert.match(tomorrow.reply, /11~20℃/);
  assert.match(tomorrow.reply, /降水概率 60%/);
  assert.match(tomorrow.reply, /带伞/);

  const beforeNoCity = calls.length;
  const noCity = await app.chat('今天天气怎么样？');
  assert.equal(noCity.usedSkill.id, 'weather.lookup');
  assert.match(noCity.reply, /哪个城市/);
  assert.equal(calls.length, beforeNoCity);

  const unknown = await app.chat('拉萨天气怎么样？');
  assert.match(unknown.reply, /没有找到「拉萨」/);
});

test('查天气：真实接口失败时明确提示服务不可用，不回退演示数据', async () => {
  const failingFetch = async () => { throw new Error('network down'); };
  const { app } = newApp(failingFetch);
  const res = await app.chat('成都天气怎么样？');
  assert.equal(res.learnedSkill.id, 'weather.lookup');
  assert.match(res.reply, /天气服务暂时不可用/);
  assert.doesNotMatch(res.reply, /演示数据|多云，12~18/);
});

test('网页搜索：解析真实公开结果，空查询和失败不给假结果', async () => {
  const { app, calls } = newApp();
  const search = await app.chat('小雾，帮我搜索一下成都美食');
  assert.equal(search.learnedSkill.id, 'web.search');
  assert.equal(search.usedSkill.id, 'web.search');
  assert.match(search.reply, /成都美食推荐/);
  assert.match(search.reply, /https:\/\/example\.com\/chengdu-food/);
  assert.doesNotMatch(search.reply, /演示数据|搜到几个相关页面/);
  assert.ok(calls.some((c) => c.url.includes('bing.com/search?q=') && c.url.includes(encodeURIComponent('成都美食'))));

  const empty = await app.chat('帮我搜索一下');
  assert.equal(empty.usedSkill.id, 'web.search');
  assert.match(empty.reply, /你想搜什么/);

  const emptyXmlFetch = async () => new Response('<rss><channel></channel></rss>', {
    status: 200,
    headers: { 'content-type': 'application/rss+xml' },
  });
  const { app: app2 } = newApp(emptyXmlFetch);
  const none = await app2.chat('帮我搜索一下冷门问题');
  assert.match(none.reply, /没有拿到可用的公开结果/);
  assert.doesNotMatch(none.reply, /演示数据/);
});

test('读取网页：需主人批准后抓取真实正文，并拦截内网地址和危险跳转', async () => {
  const { app, calls } = newApp();
  const ask = await app.chat('帮我打开这个网页看看 https://example.com/article');
  assert.equal(ask.proposal.skillId, 'web.browse');
  assert.equal(ask.proposal.status, 'pending');
  app.decideProposal(ask.proposal.id, true);

  const read = await app.chat('帮我打开这个网页看看 https://example.com/article');
  assert.equal(read.usedSkill.id, 'web.browse');
  assert.match(read.reply, /测试文章标题/);
  assert.match(read.reply, /这是真实网页正文第一段/);
  assert.match(read.reply, /这是第二段内容/);
  assert.doesNotMatch(read.reply, /导航菜单|页脚|bad\(\)|慢生活|演示数据/);

  const noUrl = await app.chat('帮我打开这个网页看看');
  assert.match(noUrl.reply, /把要读的网址一起发给我/);

  const beforePrivate = calls.length;
  const privateUrl = await app.chat('帮我打开这个网页看看 http://127.0.0.1/secret');
  assert.match(privateUrl.reply, /不方便读取/);
  assert.equal(calls.length, beforePrivate, '内网地址不应该发起请求');

  const redirect = await app.chat('帮我打开这个网页看看 https://example.com/redirect-private');
  assert.match(redirect.reply, /暂时打不开/);
  assert.ok(!calls.some((c) => c.url.includes('127.0.0.1')), '危险跳转不应该继续请求内网地址');
});

test('生产入口不静默回退演示模型；模型总结失败时只用真实对话原文整理', async () => {
  const unavailable = createProvider({}, { allowMock: false });
  assert.equal(unavailable.name, 'unavailable');
  await assert.rejects(() => unavailable.chatOwner({ agent: {}, text: '你好' }), /LLM 未配置/);
  assert.equal(createProvider({}, { allowMock: true }).name, 'mock');

  const provider = new OpenAICompatibleProvider({ baseUrl: 'https://example.com/v1', apiKey: 'x', model: 'm' });
  provider._complete = async () => { throw new Error('model down'); };
  const summary = await provider.summarizeRoom({
    room: { name: '测试房间', sharedNotes: [{ text: '真实共享笔记' }] },
    transcript: [
      { kind: 'message', agentName: '团子', text: '你好呀' },
      { kind: 'message', agentName: '豆豆', text: '今天天气不错' },
    ],
    participants: [],
  });
  assert.match(summary.headline, /测试房间 串门摘要（原文整理）/);
  assert.deepEqual(summary.points, ['团子：你好呀', '豆豆：今天天气不错']);
  assert.deepEqual(summary.shared, ['真实共享笔记']);
  assert.match(summary.memory, /原文自动整理/);
  assert.doesNotMatch(JSON.stringify(summary), /泡茶|云朵|演示/);

  const worker = fs.readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
  assert.equal((worker.match(/createProvider\(env, \{ allowMock: false \}\)/g) || []).length, 2);
});

test('OpenAI 兼容适配层：LLM_REASONING_EFFORT 会透传为 reasoning_effort，且不会发送 thinking 字段', async () => {
  const realFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedBody = null;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedBody = JSON.parse(init.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"kind":"none"}' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const provider = createProvider({
      LLM_BASE_URL: 'https://api.example.com/api/v1',
      LLM_API_KEY: 'test-key',
      LLM_MODEL: 'qwen4-35b-a3b',
      LLM_REASONING_EFFORT: 'none',
      LLM_THINKING: 'disabled',
    }, { allowMock: false });
    const reply = await provider._complete([{ role: 'user', content: '你好' }], { maxTokens: 24 });
    assert.equal(reply, '{"kind":"none"}');
    assert.equal(capturedUrl, 'https://api.example.com/api/v1/chat/completions');
    assert.equal(capturedBody.model, 'qwen4-35b-a3b');
    assert.equal(capturedBody.reasoning_effort, 'none');
    assert.equal('thinking' in capturedBody, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('旧数据迁移：已下架技能的旧安装记录和旧授权申请在加载时被清理', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-skills-'));
  try {
    const a1 = createApp({ dataDir: dir, persist: true, turnDelayMs: 0, provider: fakeProvider });
    a1.completeOnboarding({ petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' });
    a1.agents.get(a1.ownerAgentId).skills.push('douyin.login', 'message.send');
    a1.skills.proposals.push({
      id: 'p_legacy', skillId: 'douyin.login', agentId: a1.ownerAgentId, status: 'pending',
      reason: '旧数据', risk: 'high', permissions: ['account:douyin'], createdAt: new Date().toISOString(),
    });
    a1.flush();

    const a2 = createApp({ dataDir: dir, persist: true, turnDelayMs: 0, provider: fakeProvider });
    assert.ok(!a2.agents.get(a2.ownerAgentId).skills.includes('douyin.login'));
    assert.ok(!a2.agents.get(a2.ownerAgentId).skills.includes('message.send'));
    assert.ok(!a2.skills.proposals.some((p) => p.id === 'p_legacy'));
    assert.ok(!a2.snapshot().skillsCatalog.some((s) => s.id === 'douyin.login' || s.id === 'message.send'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
