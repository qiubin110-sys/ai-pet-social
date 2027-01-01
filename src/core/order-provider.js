import { sanitizeOneLine } from './moderation.js';

/**
 * 第三方订单入口适配层。
 *
 * 现在不接任何第三方业务：默认 provider 是 none，只返回“未接入”状态，不伪造候选、订单号或跳转链接。
 * 后续接入第三方小程序/电商时，只需要新增一个适配器并注册，不改订单状态机和大权限流程：
 *
 *   registerOrderProvider(createOrderProvider({
 *     id: 'douyin',
 *     label: '抖音小程序',
 *     isConfigured: (env) => Boolean(env.ORDER_PROVIDER_APP_ID && env.ORDER_PROVIDER_SECRET),
 *     searchCandidates: async ({ text, env, nowMs }) => ([{ title, merchant, amount, fulfillment }]),
 *     buildHandoff: async ({ order, env, nowMs }) => ({ type: 'miniapp', appId, path }),
 *   }));
 *
 * 然后在生产环境变量设置 ORDER_PROVIDER=douyin 与对应 Secret 即可。
 * 密钥只允许在服务端适配器里读取，不能写进前端、state 或日志。
 */

const providers = new Map();
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function normalizeProviderId(value) {
  const id = String(value || 'none').trim().toLowerCase();
  return id || 'none';
}

export function createOrderProvider(config = {}) {
  const id = normalizeProviderId(config.id);
  if (!PROVIDER_ID_RE.test(id)) throw new Error('订单入口 provider id 不合法');
  const label = sanitizeOneLine(config.label || id, 40) || id;
  const description = sanitizeOneLine(config.description || '', 120);
  const isConfigured = typeof config.isConfigured === 'function' ? config.isConfigured : () => true;
  const searchCandidates = typeof config.searchCandidates === 'function' ? config.searchCandidates : null;
  const buildHandoff = typeof config.buildHandoff === 'function' ? config.buildHandoff : null;
  const parseCallback = typeof config.parseCallback === 'function' ? config.parseCallback : null;
  const declared = config.capabilities && typeof config.capabilities === 'object' ? config.capabilities : {};
  return {
    id,
    label,
    description,
    isConfigured,
    searchCandidates,
    buildHandoff,
    parseCallback,
    capabilities: {
      candidates: declared.candidates !== undefined ? Boolean(declared.candidates) : Boolean(searchCandidates),
      handoff: declared.handoff !== undefined ? Boolean(declared.handoff) : Boolean(buildHandoff),
      callback: declared.callback !== undefined ? Boolean(declared.callback) : Boolean(parseCallback),
    },
  };
}

export function registerOrderProvider(nameOrProvider, maybeProvider) {
  let provider;
  if (typeof nameOrProvider === 'string') {
    provider = createOrderProvider({ ...(maybeProvider || {}), id: nameOrProvider });
  } else {
    provider = createOrderProvider(nameOrProvider || {});
  }
  providers.set(provider.id, provider);
  return provider;
}

registerOrderProvider({
  id: 'none',
  label: '未接入第三方平台',
  description: '订单入口已预留，第三方平台接入后可用',
  isConfigured: () => false,
  capabilities: { candidates: false, handoff: false, callback: false },
});

function unavailableProvider(id, reason) {
  return {
    id,
    label: id === 'none' ? '未接入第三方平台' : `未知订单平台（${id}）`,
    description: reason === 'unknown' ? '还没有注册这个订单平台的适配器' : '订单平台配置不完整',
    configured: false,
    reason,
    capabilities: { candidates: false, handoff: false, callback: false },
    provider: null,
  };
}

export function getOrderProvider(env = {}) {
  const id = normalizeProviderId(env && env.ORDER_PROVIDER);
  const entry = providers.get(id);
  if (!entry) return unavailableProvider(id, 'unknown');
  let configured = false;
  try {
    configured = Boolean(entry.isConfigured(env || {}));
  } catch {
    configured = false;
  }
  if (!configured) {
    return {
      id: entry.id,
      label: entry.label,
      description: entry.description,
      configured: false,
      reason: 'not_configured',
      capabilities: { ...entry.capabilities, candidates: false, handoff: false, callback: false },
      provider: entry,
    };
  }
  return {
    id: entry.id,
    label: entry.label,
    description: entry.description,
    configured: true,
    reason: '',
    capabilities: { ...entry.capabilities },
    provider: entry,
  };
}

/** 只返回可以给前端/健康检查看的公开信息，不包含任何环境变量或密钥。 */
export function publicOrderProviderView(resolved) {
  const r = resolved || unavailableProvider('none', 'not_configured');
  return {
    id: r.id,
    label: r.label,
    description: r.description || '',
    configured: Boolean(r.configured),
    status: r.configured ? 'connected' : (r.reason === 'unknown' ? 'unknown_provider' : 'not_configured'),
    capabilities: {
      candidates: Boolean(r.configured && r.capabilities && r.capabilities.candidates),
      handoff: Boolean(r.configured && r.capabilities && r.capabilities.handoff),
      callback: Boolean(r.configured && r.capabilities && r.capabilities.callback),
    },
  };
}
