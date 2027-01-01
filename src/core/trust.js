import { newId } from './ids.js';
import { httpError } from './errors.js';

/**
 * 授权与审计（大权限模型）：
 *  - 默认能力（查天气、搜索网页、读取公开网页等只读能力）：直接执行并记普通动作记录，不申请授权、不打扰用户；
 *  - 大权限（导出/分享个人数据、对外发送、删除、账号安全等）：执行前必须逐次确认；
 *  - 高风险或未开放动作不进入目录。
 *
 * 审计、待确认请求都保存在用户自己的 state 中（随 D1 持久化）。
 */
export const ACTION_LEVELS = {
  L0: { code: 'L0', label: '默认能力', description: '只读或本地低风险动作，直接调用，不需要授权' },
  L2: { code: 'L2', label: '大权限', description: '对外写入、导出或分享个人数据，执行前必须逐次确认' },
};

/** 只用于动作标题和审计的默认能力，不进入授权目录。 */
export const DEFAULT_ACTION_CATALOG = {
  'weather.lookup': {
    level: 'L0',
    title: '查天气',
    description: '查询公开天气信息，不读取你的私人数据',
    targetLabel: '公开天气服务',
  },
  'web.search': {
    level: 'L0',
    title: '网页搜索',
    description: '搜索公开网页，不读取你的私人数据',
    targetLabel: '公开网页搜索',
  },
  'web.browse': {
    level: 'L0',
    title: '读取网页',
    description: '访问公开网页并读取正文，不读取你的私人数据',
    targetLabel: '公开网页',
  },
  'room.visit': {
    level: 'L0',
    title: '串门',
    description: '去公开房间和其他 AI 交流',
    targetLabel: '公开房间',
    productAction: true,
  },
};

/** 只有大权限才进入授权目录。 */
export const ACTION_CATALOG = {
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
  'order.submit': {
    level: 'L2',
    title: '提交订单',
    description: '按你选定的候选和金额上限生成订单草稿；确认后到第三方官方小程序下单，提交与支付由你本人在官方页面完成',
    targetLabel: '第三方官方小程序',
  },
  'payment.pay': {
    level: 'L2',
    title: '付款与支付',
    description: '涉及付款、退款或售后；支付密码和验证码必须由你在官方页面本人输入',
    targetLabel: '第三方官方收银台',
  },
  'account.authorize': {
    level: 'L2',
    title: '第三方账号授权',
    description: '登录或授权第三方小程序账号；授权由你本人在官方页面完成',
    targetLabel: '第三方账号',
  },
};

/** 大权限分类口径：供设置页说明与后续订单/交易能力接入时复用。 */
export const BIG_PERMISSION_AREAS = [
  { id: 'commerce', label: '下单与付款', examples: '提交订单、付款、退款、免密扣款' },
  { id: 'account', label: '账号授权与安全', examples: '登录或授权第三方小程序、改密码、换绑手机' },
  { id: 'publish', label: '对外发送与发布', examples: '发消息、发帖、分享、发邮件' },
  { id: 'delete', label: '删除与清空', examples: '删除重要内容、清空记忆或数据' },
  { id: 'sensitive', label: '敏感信息', examples: '把住址、行程、联系方式、健康信息交给第三方' },
];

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
  t.version = 2;
  const permissionActions = new Set(Object.keys(ACTION_CATALOG));
  // 旧版曾把网页搜索/读取网页/串门放进授权目录：升级后只保留真正的大权限授权与待确认请求。
  t.grants = Array.isArray(t.grants)
    ? t.grants.filter((g) => g && g.id && g.action && permissionActions.has(g.action))
    : [];
  t.requests = Array.isArray(t.requests)
    ? t.requests.filter((r) => r && r.id && r.action && !(r.status === 'pending' && !permissionActions.has(r.action)))
    : [];
  t.audit = Array.isArray(t.audit) ? t.audit.filter((a) => a && a.id && a.action) : [];
  if (t.requests.length > MAX_REQUESTS) t.requests = t.requests.slice(-MAX_REQUESTS);
  if (t.audit.length > MAX_AUDIT) t.audit = t.audit.slice(-MAX_AUDIT);
  if (t.grants.length > MAX_GRANTS) t.grants = t.grants.slice(-MAX_GRANTS);
  return t;
}

export function actionSpec(action) {
  const key = String(action || '').trim();
  if (ACTION_CATALOG[key]) return { action: key, ...ACTION_CATALOG[key] };
  if (DEFAULT_ACTION_CATALOG[key]) return { action: key, ...DEFAULT_ACTION_CATALOG[key] };
  return null;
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
  return `这件事属于大权限，需要你确认：${spec.title}会${spec.description}。请在首页的「大权限待确认」里选择允许本次或取消。`;
}

export function createTrustRequest(trust, { action, summary = '', target = '', payload = null, nowMs = Date.now() } = {}) {
  const t = ensureTrust(trust);
  const spec = actionSpec(action);
  if (!spec) throw httpError(400, '这个动作不在授权目录里');
  if (spec.level === 'L0') throw httpError(400, '默认能力不需要授权');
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
  // 大权限每次都确认；不接受历史授权直接放行。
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
  const spec = actionSpec(request.action) || { level: request.level || 'L2', title: request.title || request.action, description: request.description || '' };
  if (request.level === 'L2' && (choice === 'day' || choice === 'always')) {
    throw httpError(400, '涉及对外写入或分享个人信息的大权限只能逐次允许或取消');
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
    level: grant.level || 'L2',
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
      level: 'L2',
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
    defaultCapabilities: Object.entries(DEFAULT_ACTION_CATALOG)
      .filter(([, spec]) => !spec.productAction)
      .map(([action, spec]) => ({ action, ...spec })),
    levels: Object.values(ACTION_LEVELS),
    bigPermissionAreas: BIG_PERMISSION_AREAS,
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
