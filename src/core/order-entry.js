import { newId } from './ids.js';
import { httpError } from './errors.js';
import { moderationCategory, requireText, sanitizeOneLine } from './moderation.js';
import { createTrustRequest, recordAudit } from './trust.js';
import { getOrderProvider, publicOrderProviderView } from './order-provider.js';

/**
 * 订单入口（G3 预留层）：
 *  - 当前没有接入任何第三方业务，默认 provider=none 只返回“未接入”状态；
 *  - 候选、订单草稿、一次性跳转令牌、大权限确认与审计全部走服务端；
 *  - 第三方适配器只通过 order-provider.js 的接口接入，不把平台密钥或跳转逻辑写进前端；
 *  - 连宠不保存支付密码、验证码或银行卡信息，也不伪造订单号/支付结果。
 */

export const ORDER_HANDOFF_TTL_MS = 10 * 60 * 1000;
const CANDIDATE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_INTENTS = 20;
const MAX_CANDIDATES = 30;
const MAX_ORDERS = 50;
const MAX_TOKENS = 50;
const MAX_EVENTS = 120;
const MAX_CANDIDATE_PRICE = 1000000;
const ORDER_STATUSES = new Set(['pending_confirmation', 'confirmed', 'denied', 'handoff_issued']);

function nowIsoOf(nowMs) {
  return new Date(nowMs).toISOString();
}

function trimTail(list, max) {
  if (Array.isArray(list) && list.length > max) list.splice(0, list.length - max);
  return list;
}

function roundMoney(value) {
  return Math.round(Number(value) * 100) / 100;
}

function formatMoney(amount, currency = 'CNY') {
  const n = Number(amount);
  const value = Number.isFinite(n) ? String(roundMoney(n)) : '—';
  return currency === 'CNY' ? `¥${value}` : `${currency} ${value}`;
}

function publicCandidate(candidate) {
  return {
    id: candidate.id,
    title: candidate.title,
    merchant: candidate.merchant,
    amount: candidate.amount,
    currency: candidate.currency,
    fulfillment: candidate.fulfillment,
    note: candidate.note,
  };
}

export function publicOrderView(order) {
  if (!order || typeof order !== 'object') return null;
  return {
    id: order.id,
    providerId: order.providerId,
    providerLabel: order.providerLabel,
    title: order.title,
    merchant: order.merchant,
    amount: order.amount,
    amountLimit: order.amountLimit,
    currency: order.currency,
    fulfillment: order.fulfillment,
    summary: order.summary,
    status: order.status,
    handoffType: order.handoffType || '',
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

function publicTrustRequest(req) {
  if (!req) return null;
  return {
    id: req.id,
    action: req.action,
    title: req.title,
    level: req.level,
    description: req.description,
    summary: req.summary,
    target: req.target,
    status: req.status,
    decision: req.decision,
    createdAt: req.createdAt,
  };
}

export function ensureOrderEntry(raw) {
  const entry = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  entry.version = 1;
  entry.intents = Array.isArray(entry.intents)
    ? entry.intents.filter((i) => i && typeof i === 'object' && i.id).map((i) => ({
        id: String(i.id),
        text: sanitizeOneLine(i.text || '', 200),
        providerId: sanitizeOneLine(i.providerId || 'none', 32),
        status: sanitizeOneLine(i.status || '', 40),
        candidateCount: Number.isFinite(Number(i.candidateCount)) ? Number(i.candidateCount) : 0,
        createdAt: String(i.createdAt || ''),
      }))
    : [];
  entry.candidates = Array.isArray(entry.candidates)
    ? entry.candidates.filter((c) => c && typeof c === 'object' && c.id && c.title).map((c) => ({
        id: String(c.id),
        providerId: sanitizeOneLine(c.providerId || 'none', 32),
        title: sanitizeOneLine(c.title || '', 80),
        merchant: sanitizeOneLine(c.merchant || '', 80),
        amount: Number.isFinite(Number(c.amount)) && c.amount !== null && c.amount !== '' ? roundMoney(c.amount) : null,
        currency: sanitizeOneLine(c.currency || 'CNY', 8).toUpperCase() || 'CNY',
        fulfillment: sanitizeOneLine(c.fulfillment || '', 120),
        note: sanitizeOneLine(c.note || '', 120),
        createdAt: String(c.createdAt || ''),
      }))
    : [];
  entry.orders = Array.isArray(entry.orders)
    ? entry.orders.filter((o) => o && typeof o === 'object' && o.id && ORDER_STATUSES.has(o.status)).map((o) => ({
        id: String(o.id),
        providerId: sanitizeOneLine(o.providerId || 'none', 32),
        providerLabel: sanitizeOneLine(o.providerLabel || '', 40),
        candidateId: String(o.candidateId || ''),
        title: sanitizeOneLine(o.title || '', 80),
        merchant: sanitizeOneLine(o.merchant || '', 80),
        amount: Number.isFinite(Number(o.amount)) ? roundMoney(o.amount) : null,
        amountLimit: Number.isFinite(Number(o.amountLimit)) ? roundMoney(o.amountLimit) : 0,
        currency: sanitizeOneLine(o.currency || 'CNY', 8).toUpperCase() || 'CNY',
        fulfillment: sanitizeOneLine(o.fulfillment || '', 120),
        summary: sanitizeOneLine(o.summary || '', 160),
        status: o.status,
        handoffType: sanitizeOneLine(o.handoffType || '', 20),
        createdAt: String(o.createdAt || ''),
        updatedAt: String(o.updatedAt || ''),
      }))
    : [];
  entry.tokens = Array.isArray(entry.tokens)
    ? entry.tokens.filter((t) => t && typeof t === 'object' && t.token && t.orderId).map((t) => ({
        token: String(t.token),
        orderId: String(t.orderId),
        createdAt: String(t.createdAt || ''),
        expiresAt: String(t.expiresAt || ''),
        usedAt: String(t.usedAt || ''),
      }))
    : [];
  entry.events = Array.isArray(entry.events)
    ? entry.events.filter((e) => e && typeof e === 'object').map((e) => ({
        id: String(e.id || newId('oev')),
        type: sanitizeOneLine(e.type || '', 40),
        status: sanitizeOneLine(e.status || '', 40),
        orderId: String(e.orderId || ''),
        detail: sanitizeOneLine(e.detail || '', 160),
        createdAt: String(e.createdAt || ''),
      }))
    : [];
  trimTail(entry.intents, MAX_INTENTS);
  trimTail(entry.candidates, MAX_CANDIDATES);
  trimTail(entry.orders, MAX_ORDERS);
  trimTail(entry.tokens, MAX_TOKENS);
  trimTail(entry.events, MAX_EVENTS);
  return entry;
}

function pushEvent(entry, event, nowMs) {
  entry.events.push({
    id: newId('oev'),
    type: event.type || '',
    status: event.status || '',
    orderId: event.orderId || '',
    detail: String(event.detail || '').slice(0, 160),
    createdAt: nowIsoOf(nowMs),
  });
  trimTail(entry.events, MAX_EVENTS);
}

function normalizeCandidate(raw, resolved, nowMs) {
  if (!raw || typeof raw !== 'object') return null;
  const title = sanitizeOneLine(raw.title, 80);
  if (!title || moderationCategory(title)) return null;
  const merchant = sanitizeOneLine(raw.merchant || resolved.label, 80) || resolved.label;
  if (moderationCategory(merchant)) return null;
  const amountNumber = raw.amount === null || raw.amount === undefined || raw.amount === '' ? NaN : Number(raw.amount);
  const amount = Number.isFinite(amountNumber) && amountNumber >= 0 ? roundMoney(amountNumber) : null;
  const rawCurrency = sanitizeOneLine(raw.currency || 'CNY', 8).toUpperCase();
  const currency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : 'CNY';
  const fulfillment = sanitizeOneLine(raw.fulfillment || '', 120);
  const note = sanitizeOneLine(raw.note || '', 120);
  if (moderationCategory(fulfillment) || moderationCategory(note)) return null;
  return {
    id: newId('cand'),
    providerId: resolved.id,
    title,
    merchant,
    amount,
    currency,
    fulfillment,
    note,
    createdAt: nowIsoOf(nowMs),
  };
}

function normalizedHandoff(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw httpError(409, '第三方入口没有返回可用的跳转信息');
  }
  if (raw.type === 'miniapp') {
    const appId = sanitizeOneLine(raw.appId, 80);
    const path = sanitizeOneLine(raw.path, 240);
    if (!appId || !path) throw httpError(409, '第三方小程序跳转参数不完整');
    const out = { type: 'miniapp', appId, path };
    if (raw.fallbackUrl) out.fallbackUrl = safeHttpsUrl(raw.fallbackUrl);
    return out;
  }
  if (raw.url) return { type: 'url', url: safeHttpsUrl(raw.url) };
  throw httpError(409, '第三方入口没有返回可用的跳转信息');
}

function safeHttpsUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    throw httpError(409, '第三方跳转地址不正确');
  }
  if (url.protocol !== 'https:') throw httpError(409, '第三方跳转地址必须使用 HTTPS');
  return url.toString();
}

/**
 * 理解用户的购物/外卖需求。现在只负责调用已注册平台适配器；未接入时如实说明，不伪造候选。
 */
export async function createOrderIntent(orderEntry, input = {}, { env = {}, nowMs = Date.now(), context = null } = {}) {
  const entry = ensureOrderEntry(orderEntry);
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const text = requireText(body.text, { field: '购物或外卖需求', maxChars: 200, moderation: true });
  const resolved = getOrderProvider(env);
  const provider = publicOrderProviderView(resolved);
  const createdAt = nowIsoOf(nowMs);
  const pushIntent = (status, candidateCount = 0) => {
    entry.intents.push({
      id: newId('oint'),
      text,
      providerId: resolved.id,
      status,
      candidateCount,
      createdAt,
    });
    trimTail(entry.intents, MAX_INTENTS);
    pushEvent(entry, { type: 'intent', status, detail: text.slice(0, 80) }, nowMs);
  };

  if (!resolved.configured) {
    pushIntent('provider_not_configured');
    return {
      configured: false,
      status: 'provider_not_configured',
      provider,
      text,
      candidates: [],
      message: '订单入口已经预留，第三方平台还没有接入；接入后会在这里帮你整理需求、给出候选，并带你去官方小程序下单支付。',
    };
  }
  if (typeof resolved.provider.searchCandidates !== 'function' || !resolved.capabilities.candidates) {
    pushIntent('provider_not_ready');
    return {
      configured: true,
      status: 'provider_not_ready',
      provider,
      text,
      candidates: [],
      message: `${resolved.label} 已经配置，但还没有开放候选查询能力，稍后再试试。`,
    };
  }

  let rawCandidates = [];
  try {
    rawCandidates = await resolved.provider.searchCandidates({ text, context, env, nowMs });
  } catch {
    throw httpError(409, '第三方订单服务暂时没有响应，请稍后再试');
  }
  const fresh = (Array.isArray(rawCandidates) ? rawCandidates : [])
    .slice(0, 6)
    .map((raw) => normalizeCandidate(raw, resolved, nowMs))
    .filter(Boolean)
    .slice(0, 6);
  if (!fresh.length) {
    pushIntent('needs_clarification');
    return {
      configured: true,
      status: 'needs_clarification',
      provider,
      text,
      candidates: [],
      message: '还没有找到合适的候选，可以补充品牌、口味、预算、配送地址或用餐时间，我再帮你找。',
    };
  }
  entry.candidates.push(...fresh);
  trimTail(entry.candidates, MAX_CANDIDATES);
  pushIntent('candidates', fresh.length);
  return {
    configured: true,
    status: 'candidates',
    provider,
    text,
    candidates: fresh.map(publicCandidate),
    message: '先整理了几条候选；选一条并确认金额上限后，才会打开官方小程序。',
  };
}

/**
 * 把选中的候选变成待确认订单，并创建 order.submit 大权限请求。
 * 真正的大权限放行在 app.decideTrust -> approveOrder 中完成，这里不签发跳转令牌。
 */
export function createOrderDraft(orderEntry, trust, input = {}, { env = {}, nowMs = Date.now() } = {}) {
  const entry = ensureOrderEntry(orderEntry);
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const resolved = getOrderProvider(env);
  if (!resolved.configured) throw httpError(409, '第三方订单入口还没有接入，暂时不能提交订单');
  const candidateId = String(body.candidateId || '').trim();
  if (!candidateId) throw httpError(400, '请先选择一个订单候选');
  const candidate = entry.candidates.find((c) => c.id === candidateId && c.providerId === resolved.id);
  if (!candidate) throw httpError(404, '订单候选不存在，请重新选一下');
  const candidateTs = Date.parse(candidate.createdAt || '');
  if (Number.isFinite(candidateTs) && nowMs - candidateTs > CANDIDATE_TTL_MS) {
    throw httpError(404, '订单候选已经过期，请重新说一下需求');
  }

  let amountLimit;
  if (body.amountLimit !== undefined && body.amountLimit !== null && body.amountLimit !== '') {
    amountLimit = Number(body.amountLimit);
  } else {
    amountLimit = candidate.amount === null ? NaN : Number(candidate.amount);
  }
  if (!Number.isFinite(amountLimit) || amountLimit <= 0) throw httpError(400, '请填写有效的金额上限');
  if (amountLimit > MAX_CANDIDATE_PRICE) throw httpError(400, '金额上限太大了，请核对后再填');
  amountLimit = roundMoney(amountLimit);
  const currency = candidate.currency || 'CNY';
  const nowIso = nowIsoOf(nowMs);
  const summary = sanitizeOneLine(body.summary || '', 120) || `在${resolved.label}下单「${candidate.title}」`;
  const order = {
    id: newId('ord'),
    providerId: resolved.id,
    providerLabel: resolved.label,
    candidateId: candidate.id,
    title: candidate.title,
    merchant: candidate.merchant,
    amount: candidate.amount,
    amountLimit,
    currency,
    fulfillment: candidate.fulfillment,
    summary,
    status: 'pending_confirmation',
    handoffType: '',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  entry.orders.push(order);
  trimTail(entry.orders, MAX_ORDERS);
  const trustReq = createTrustRequest(trust, {
    action: 'order.submit',
    summary,
    target: `${candidate.merchant} · 金额上限 ${formatMoney(amountLimit, currency)}`,
    payload: {
      orderId: order.id,
      providerId: resolved.id,
      candidateId: candidate.id,
      amountLimit,
      currency,
    },
    nowMs,
  });
  pushEvent(entry, { type: 'draft_created', status: order.status, orderId: order.id, detail: summary }, nowMs);
  return {
    ok: true,
    order: publicOrderView(order),
    trustRequest: publicTrustRequest(trustReq),
    message: '请确认订单信息与金额上限；确认后才会去官方小程序，账号授权、下单和支付都在官方页面完成。',
  };
}

/** 大权限确认通过后：把订单标记为已确认并签发一次性跳转令牌（10 分钟内有效）。 */
export function approveOrder(orderEntry, orderId, nowMs = Date.now()) {
  const entry = ensureOrderEntry(orderEntry);
  const order = entry.orders.find((o) => o.id === String(orderId || '').trim());
  if (!order) throw httpError(404, '订单不存在');
  if (order.status !== 'pending_confirmation') throw httpError(409, '订单状态已经变化，请重新确认');
  const nowIso = nowIsoOf(nowMs);
  order.status = 'confirmed';
  order.updatedAt = nowIso;
  const token = `${newId('otk')}${newId('otk')}`;
  entry.tokens.push({
    token,
    orderId: order.id,
    createdAt: nowIso,
    expiresAt: nowIsoOf(nowMs + ORDER_HANDOFF_TTL_MS),
    usedAt: '',
  });
  trimTail(entry.tokens, MAX_TOKENS);
  pushEvent(entry, { type: 'order_approved', status: 'confirmed', orderId: order.id, detail: order.title }, nowMs);
  return { order, token };
}

/** 用户取消大权限确认时同步关闭订单草稿。 */
export function denyOrder(orderEntry, orderId, nowMs = Date.now()) {
  const entry = ensureOrderEntry(orderEntry);
  const order = entry.orders.find((o) => o.id === String(orderId || '').trim());
  if (!order) return null;
  if (order.status === 'pending_confirmation') {
    order.status = 'denied';
    order.updatedAt = nowIsoOf(nowMs);
    pushEvent(entry, { type: 'order_denied', status: 'denied', orderId: order.id, detail: order.title }, nowMs);
  }
  return order;
}

/**
 * 校验一次性确认令牌后，调用第三方适配器生成官方小程序/官方页面跳转参数。
 * 令牌只在成功拿到跳转参数后标记已用；失败不消耗，便于稍后重试。
 */
export async function issueOrderHandoff(orderEntry, trust, input = {}, { env = {}, nowMs = Date.now() } = {}) {
  const entry = ensureOrderEntry(orderEntry);
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const orderId = String(body.orderId || '').trim();
  const token = String(body.token || '').trim();
  if (!orderId || !token) throw httpError(403, '确认令牌无效，请重新确认订单');
  const order = entry.orders.find((o) => o.id === orderId);
  if (!order) throw httpError(404, '订单不存在');
  const record = entry.tokens.find((t) => t.orderId === orderId && t.token === token);
  if (!record) throw httpError(403, '确认令牌无效，请重新确认订单');
  if (record.usedAt) throw httpError(409, '这份确认已经用过了，请重新确认订单');
  const expiresAt = Date.parse(record.expiresAt || '');
  if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) throw httpError(409, '确认已经过期，请重新确认订单');
  if (order.status !== 'confirmed') throw httpError(409, '订单还没有确认，请先确认订单');

  const resolved = getOrderProvider(env);
  if (!resolved.configured) throw httpError(409, '第三方订单入口还没有接入，暂时不能跳转');
  if (typeof resolved.provider.buildHandoff !== 'function' || !resolved.capabilities.handoff) {
    throw httpError(409, '这个订单平台还没有准备好跳转');
  }
  let rawHandoff;
  try {
    rawHandoff = await resolved.provider.buildHandoff({
      order: publicOrderView(order),
      env,
      nowMs,
    });
  } catch {
    throw httpError(409, '第三方订单服务暂时没有响应，请稍后再试');
  }
  const handoff = normalizedHandoff(rawHandoff);
  const nowIso = nowIsoOf(nowMs);
  record.usedAt = nowIso;
  order.status = 'handoff_issued';
  order.handoffType = handoff.type;
  order.updatedAt = nowIso;
  pushEvent(entry, { type: 'handoff_issued', status: order.status, orderId: order.id, detail: handoff.type }, nowMs);
  recordAudit(trust, {
    action: 'order.handoff',
    level: 'L2',
    title: '去官方小程序下单',
    summary: `打开${resolved.label}完成「${order.title}」`,
    target: order.merchant,
    status: 'success',
    detail: handoff.type === 'miniapp' ? '小程序跳转参数已生成' : '官方页面链接已生成',
  }, nowMs);
  return {
    ok: true,
    order: publicOrderView(order),
    handoff,
    message: '请到官方小程序里完成账号授权、下单和支付。',
  };
}

/** 快照里的订单入口视图：只暴露公开 provider 信息与脱敏订单摘要，不返回一次性令牌。 */
export function buildOrderEntryView(orderEntry, env = {}, { nowMs = Date.now() } = {}) {
  const entry = ensureOrderEntry(orderEntry);
  const resolved = getOrderProvider(env);
  const provider = publicOrderProviderView(resolved);
  const available = Boolean(resolved.configured && resolved.capabilities.candidates);
  let message;
  if (!resolved.configured) {
    message = '订单入口已经预留，第三方平台还没接入；接入后可以直接说出想买什么或想吃什么，由它整理候选，确认后跳转官方小程序下单支付。';
  } else if (!resolved.capabilities.candidates) {
    message = `${resolved.label} 已经配置，但还没有开放候选能力。`;
  } else {
    message = '说出想买什么或想吃什么，它会先整理候选；你确认金额上限后才会去官方小程序下单支付。';
  }
  return {
    configured: Boolean(resolved.configured),
    available,
    provider,
    capabilities: provider.capabilities,
    message,
    steps: ['说出需求', '它整理候选', '确认金额上限', '去官方小程序下单支付'],
    recentOrders: entry.orders.slice(-6).reverse().map(publicOrderView),
    recentIntents: entry.intents.slice(-5).reverse().map((i) => ({
      id: i.id,
      text: i.text,
      status: i.status,
      candidateCount: i.candidateCount,
      createdAt: i.createdAt,
    })),
    ordersCount: entry.orders.length,
    candidatesCount: entry.candidates.filter((c) => {
      const ts = Date.parse(c.createdAt || '');
      return !Number.isFinite(ts) || nowMs - ts <= CANDIDATE_TTL_MS;
    }).length,
  };
}
