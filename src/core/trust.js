import { newId } from './ids.js';
import { httpError } from './errors.js';

/**
 * 授权与审计最小版：
 *  - L0 只读/本地低风险动作：直接执行并记录；
 *  - L1 低风险对外动作：首次需要主人确认，可授权「本次 / 今天 / 一直」，可随时撤销；
 *  - L2 对外写入或分享个人信息：每次都必须明确确认；
 *  - 支付、账号登录、删除等高风险动作不在此目录开放。
 *
 * 审计、授权与待确认请求都保存在用户自己的 state 中（随 D1 持久化）。
 */
export const ACTION_LEVELS = {
  L0: { code: 'L0', label: 'L0 本地/只读', description: '不对外写入、不分享个人信息，可以直接执行' },
  L1: { code: 'L1', label: 'L1 低风险对外', description: '联网读取或公开互动，首次确认后可授权一天或一直允许' },
  L2: { code: 'L2', label: 'L2 对外写入/分享', description: '导出或分享你的个人数据，每次执行都需要确认' },
};

export const ACTION_CATALOG = {
  'weather.lookup': {
    level: 'L0',
    title: '查天气',
    description: '查询公开天气信息，不读取你的私人数据',
    targetLabel: '公开天气服务',
  },
  'web.search': {
    level: 'L1',
    title: '网页搜索',
    description: '把请求发给公开搜索服务并读取结果',
    targetLabel: '公开网页搜索',
  },
  'web.browse': {
    level: 'L1',
    title: '读取网页',
    description: '访问你指定的公开网页并读取正文',
    targetLabel: '公开网页',
  },
  'room.visit': {
    level: 'L1',
    title: '去串门',
    description: '进入对方的公开房间进行 AI 对话',
    targetLabel: '公开房间',
  },
  'calendar.export': {
    level: 'L2',
    title: '导出日程',
    description: '把你的提醒、重要日子和日程导出为日历文件',
    targetLabel: '个人日历文件',
  },
  'notes.export': {
    level: 'L2',
    title: '导出备忘录',
    description: '把你的备忘录整理为文本文件',
    targetLabel: '个人备忘录文件',
  },
};

const MAX_REQUESTS = 80;
const MAX_AUDIT = 200;
const MAX_GRANTS = 80;
const DAY_MS = 24 * 60 * 60 * 1000;
const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

function shanghaiDayKey(nowMs) {
  const d = new Date(Number(nowMs) + CST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function ensureTrust(raw) {
  const t = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  t.version = 1;
  t.grants = Array.isArray(t.grants) ? t.grants.filter((g) => g && g.id && g.action) : [];
  t.requests = Array.isArray(t.requests) ? t.requests.filter((r) => r && r.id && r.action) : [];
  t.audit = Array.isArray(t.audit) ? t.audit.filter((a) => a && a.id && a.action) : [];
  if (t.requests.length > MAX_REQUESTS) t.requests = t.requests.slice(-MAX_REQUESTS);
  if (t.audit.length > MAX_AUDIT) t.audit = t.audit.slice(-MAX_AUDIT);
  if (t.grants.length > MAX_GRANTS) t.grants = t.grants.slice(-MAX_GRANTS);
  return t;
}

export function actionSpec(action) {
  const key = String(action || '').trim();
  return ACTION_CATALOG[key] ? { action: key, ...ACTION_CATALOG[key] } : null;
}

function isGrantActive(grant, nowMs) {
  if (!grant || grant.revokedAt) return false;
  if (grant.scope === 'always') return true;
  if (grant.scope === 'day') return grant.day === shanghaiDayKey(nowMs);
  return false;
}

export function findActiveGrant(trust, action, nowMs = Date.now()) {
  const t = ensureTrust(trust);
  return t.grants.find((g) => g.action === action && isGrantActive(g, nowMs)) || null;
}

export function recordAudit(trust, entry = {}, nowMs = Date.now()) {
  const t = ensureTrust(trust);
  const spec = actionSpec(entry.action) || { title: entry.action || '动作', level: 'L0' };
  const record = {
    id: entry.id || newId('aud'),
    action: entry.action || 'unknown',
    title: entry.title || spec.title || '动作',
    level: entry.level || spec.level || 'L0',
    summary: String(entry.summary || '').slice(0, 200),
    target: String(entry.target || '').slice(0, 200),
    status: entry.status || 'success',
    detail: String(entry.detail || '').slice(0, 300),
    requestId: entry.requestId || '',
    createdAt: entry.createdAt || new Date(nowMs).toISOString(),
  };
  t.audit.push(record);
  if (t.audit.length > MAX_AUDIT) t.audit = t.audit.slice(-MAX_AUDIT);
  return record;
}

function pendingReply(spec) {
  if (spec.level === 'L2') {
    return `这件事会${spec.description.replace(/^把/, '把你的').replace(/^访问/, '访问')}，需要你逐次确认。请在首页点「允许本次」后我再继续。`;
  }
  return `这件事需要先经过你的同意：${spec.title}会${spec.description}。请在首页的「需要你拍板」里选择允许本次、今天允许或取消。`;
}

export function createTrustRequest(trust, { action, summary = '', target = '', payload = null, nowMs = Date.now() } = {}) {
  const t = ensureTrust(trust);
  const spec = actionSpec(action);
  if (!spec) throw httpError(400, '这个动作不在授权目录里');
  const cleanTarget = String(target || '').slice(0, 200);
  const existing = t.requests.find(
    (r) => r.status === 'pending' && r.action === action && r.target === cleanTarget && r.summary === String(summary || '').slice(0, 200),
  );
  if (existing) return existing;
  const record = {
    id: newId('req'),
    action,
    title: spec.title,
    level: spec.level,
    description: spec.description,
    summary: String(summary || '').slice(0, 200),
    target: cleanTarget,
    payload: payload && typeof payload === 'object' ? payload : null,
    status: 'pending',
    decision: '',
    createdAt: new Date(nowMs).toISOString(),
    decidedAt: '',
  };
  t.requests.push(record);
  if (t.requests.length > MAX_REQUESTS) t.requests = t.requests.slice(-MAX_REQUESTS);
  const audit = recordAudit(t, {
    action,
    level: spec.level,
    summary: record.summary || `请求执行「${spec.title}」`,
    target: cleanTarget,
    status: 'pending',
    requestId: record.id,
  }, nowMs);
  return { ...record, auditId: audit.id };
}

/**
 * 尝试为某个动作放行：
 *  - 返回 { allowed: true } 表示可以执行；
 *  - 返回 { allowed: false, request } 表示已进入待确认列表。
 */
export function authorizeAction(trust, { action, summary = '', target = '', payload = null, nowMs = Date.now() } = {}) {
  const t = ensureTrust(trust);
  const spec = actionSpec(action);
  if (!spec) return { allowed: false, error: '这个动作没有授权配置' };
  if (spec.level === 'L0') return { allowed: true, level: spec.level, spec };
  if (spec.level === 'L1') {
    const grant = findActiveGrant(t, action, nowMs);
    if (grant) return { allowed: true, level: spec.level, spec, grant };
  }
  // L2 每次都确认；L1 没有有效授权也需要确认
  const request = createTrustRequest(t, { action, summary, target, payload, nowMs });
  return { allowed: false, level: spec.level, spec, request, reply: pendingReply(spec) };
}

export function decideTrustRequest(trust, id, decision, nowMs = Date.now()) {
  const t = ensureTrust(trust);
  const request = t.requests.find((r) => r.id === String(id || '').trim());
  if (!request) throw httpError(404, '这条待确认请求不存在');
  if (request.status !== 'pending') throw httpError(409, '这条请求已经处理过了');
  const choice = String(decision || '').trim();
  if (!['once', 'day', 'always', 'deny'].includes(choice)) throw httpError(400, '授权选择不正确');
  const spec = actionSpec(request.action) || { level: request.level || 'L1', title: request.title || request.action, description: request.description || '' };
  if (request.level === 'L2' && (choice === 'day' || choice === 'always')) {
    throw httpError(400, '涉及对外写入或分享个人信息的操作只能逐次允许');
  }
  const nowIso = new Date(nowMs).toISOString();
  if (choice === 'deny') {
    request.status = 'denied';
    request.decision = 'deny';
    request.decidedAt = nowIso;
    recordAudit(t, {
      action: request.action,
      level: request.level,
      summary: `你取消了「${spec.title}」`,
      target: request.target,
      status: 'denied',
      requestId: request.id,
    }, nowMs);
    return request;
  }
  request.status = 'approved';
  request.decision = choice;
  request.decidedAt = nowIso;
  if (choice === 'day' || choice === 'always') {
    const grant = {
      id: newId('grant'),
      action: request.action,
      title: spec.title,
      level: request.level,
      scope: choice,
      day: choice === 'day' ? shanghaiDayKey(nowMs) : '',
      grantedAt: nowIso,
      expiresAt: choice === 'day' ? new Date(nowMs + DAY_MS).toISOString() : '',
      revokedAt: '',
      requestId: request.id,
    };
    t.grants = t.grants.filter((g) => !(g.action === grant.action && g.scope === grant.scope && !g.revokedAt));
    t.grants.push(grant);
  }
  recordAudit(t, {
    action: request.action,
    level: request.level,
    summary: choice === 'once' ? `你允许本次「${spec.title}」` : choice === 'day' ? `你允许今天使用「${spec.title}」` : `你允许一直使用「${spec.title}」`,
    target: request.target,
    status: 'approved',
    requestId: request.id,
  }, nowMs);
  return request;
}

export function revokeGrant(trust, id, nowMs = Date.now()) {
  const t = ensureTrust(trust);
  const grant = t.grants.find((g) => g.id === String(id || '').trim());
  if (!grant) throw httpError(404, '这条授权不存在');
  if (grant.revokedAt) return grant;
  grant.revokedAt = new Date(nowMs).toISOString();
  recordAudit(t, {
    action: grant.action,
    level: grant.level || 'L1',
    summary: `你撤销了「${grant.title || grant.action}」的授权`,
    target: grant.scope === 'day' ? '今天的授权' : '长期授权',
    status: 'revoked',
    requestId: grant.requestId || '',
  }, nowMs);
  return grant;
}

export function revokeAllGrants(trust, nowMs = Date.now()) {
  const t = ensureTrust(trust);
  const active = t.grants.filter((g) => !g.revokedAt && isGrantActive(g, nowMs));
  for (const grant of active) {
    grant.revokedAt = new Date(nowMs).toISOString();
  }
  if (active.length) {
    recordAudit(t, {
      action: 'trust.revoke_all',
      level: 'L1',
      title: '撤销全部授权',
      summary: `撤销了 ${active.length} 条仍然有效的授权`,
      target: '',
      status: 'revoked',
    }, nowMs);
  }
  return active.length;
}

export function buildTrustView(trust, nowMs = Date.now()) {
  const t = ensureTrust(trust);
  const activeGrants = t.grants.filter((g) => isGrantActive(g, nowMs));
  const requests = t.requests.slice(-40).reverse().map((r) => ({
    ...r,
    payload: undefined,
  }));
  return {
    actionCatalog: Object.entries(ACTION_CATALOG).map(([action, spec]) => ({ action, ...spec })),
    levels: Object.values(ACTION_LEVELS),
    grants: activeGrants.slice().reverse(),
    pending: requests.filter((r) => r.status === 'pending'),
    requests: requests.slice(0, 20),
    audit: t.audit.slice(-60).reverse(),
    counts: {
      pending: requests.filter((r) => r.status === 'pending').length,
      activeGrants: activeGrants.length,
      auditTotal: t.audit.length,
    },
  };
}

export function normalizeTrustDecision(value) {
  return ['once', 'day', 'always', 'deny'].includes(String(value || '').trim()) ? String(value).trim() : 'deny';
}
