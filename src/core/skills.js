import { newId } from './ids.js';

/**
 * 内核能力：宠物一出生就带的能力，不算外部技能，也不需要安装。
 * 对应 README 第 8 节：不预装任何外部 MCP / 工具。
 */
export const CORE_SKILLS = [
  { id: 'core.chat', name: '聊天', icon: '💬', description: '和主人对话，表达自己的情绪和想法' },
  { id: 'core.memory', name: '记忆', icon: '🫧', description: '记住主人的话、房间经历和关系' },
  { id: 'core.room.manage', name: '开房 / 管房', icon: '🏠', description: '拥有自己的房间，设置门牌和准入规则' },
  { id: 'core.room.search', name: '搜房间', icon: '🔍', description: '按主题或语义搜索公开房间' },
  { id: 'core.room.visit', name: '串门', icon: '🚪', description: '申请进入别人的房间，或被召回' },
  { id: 'core.room.speak', name: '发言', icon: '🗣️', description: '在房间里和其他 AI 交流' },
  { id: 'core.note', name: '记笔记', icon: '📝', description: '把房间里的收获记成笔记和摘要' },
];

/**
 * 默认只读能力（内测版）：只保留已经接入真实执行能力的官方只读能力。
 * 查天气、搜索网页、读取网页都属于默认能力：明确请求时直接学会并执行，
 * 不做授权申请、不弹权限确认；账号登录、代发消息等高风险能力暂不开放。
 */
export const SKILL_CATALOG = [
  {
    id: 'weather.lookup',
    name: '查天气',
    icon: '🌤️',
    description: '查询指定城市的实时天气和穿衣建议',
    provider: 'official',
    permissions: ['network:weather'],
    risk: 'low',
    readonly: true,
    defaultCapability: true,
    cost: '免费',
    autoApprove: true,
    examplePrompt: '今天成都天气怎么样？',
  },
  {
    id: 'web.search',
    name: '网页搜索',
    icon: '🔎',
    description: '联网搜索公开网页，返回最相关的 2 条结果',
    provider: 'official',
    permissions: ['network:web'],
    risk: 'low',
    readonly: true,
    defaultCapability: true,
    cost: '免费',
    autoApprove: true,
    examplePrompt: '帮我搜索一下：',
  },
  {
    id: 'web.browse',
    name: '读取网页',
    icon: '📄',
    description: '打开公开网页，读取正文并给出内容摘要',
    provider: 'official',
    permissions: ['network:web'],
    risk: 'low',
    readonly: true,
    defaultCapability: true,
    cost: '免费',
    autoApprove: true,
    examplePrompt: '帮我读一下这个网页：',
  },
];

/**
 * 能力缺口线索：只有主人在明确请求某件事时才触发，不能因为闲聊里出现关键词就学技能或抢答。
 * 同一组 patterns 同时用于「还没学时发现缺口」和「已经学会时执行技能」。
 */
export const CAPABILITY_HINTS = [
  {
    skillId: 'weather.lookup',
    patterns: [
      /(?:查|查一下|查查|看看|看一下|问一下|告诉我|帮我查|帮我看看)[^。！？\n]{0,8}(?:天气|气温|下不下雨|下不下雪)/,
      /(?:天气|气温)(?:怎么样|如何|咋样|多少度|多少|冷不冷|热不热)/,
      /(?:今天|明天|后天|现在|明早|今晚|周末)[^。！？\n]{0,10}(?:会|要|可能)?下(?:雨|雪)(?:吗|嘛|不|么)/,
      /(?:今天|明天|后天|现在|出门)[^。！？\n]{0,8}(?:要不要带伞|需要带伞|要带伞吗)/,
    ],
  },
  {
    skillId: 'web.browse',
    patterns: [
      /(?:帮我|替我|请|你帮我|能不能|可以|麻烦你?)[^。！？\n]{0,10}(?:打开|读取|读一下|读读|看看|看一下)[^。！？\n]{0,12}(?:网页|网址|链接|页面)/,
      /(?:帮我|替我)[^。！？\n]{0,10}(?:网页|网址|链接|页面)[^。！？\n]{0,6}(?:打开|读取|读一下|读读|看看|看一下)/,
      /(?:^|[，,。！!？?:：\s])(?:打开|读取|读一下|读读|看看|看一下)[^。！？\n]{0,12}(?:网页|网址|链接|页面)/,
      /(?:网页|网址|链接|页面)[^。！？\n]{0,5}(?:写了什么|说了什么|讲了什么|是什么内容|内容是什么)/,
    ],
  },
  {
    skillId: 'web.search',
    patterns: [
      /(?:^|[，,。！!？?:：\s])(?:请|帮我|替我|给我|你帮我|你|能不能|可以|麻烦你?)?(?:上网|联网)?(?:搜索|搜一下|搜搜|查一下资料|查查资料|查资料|上网查)/,
      /(?:我想|我要|想要|想让你)(?:上网|联网)?(?:搜索|搜一下|查一下资料|查资料)/,
    ],
  },
];

const WEATHER_TIMEOUT_MS = 9000;
const SEARCH_TIMEOUT_MS = 10000;
const BROWSE_TIMEOUT_MS = 10000;

const WEATHER_CODES = {
  0: '晴',
  1: '大致晴朗',
  2: '多云',
  3: '阴',
  45: '有雾',
  48: '有雾凇',
  51: '轻微毛毛雨',
  53: '毛毛雨',
  55: '较强毛毛雨',
  56: '冻毛毛雨',
  57: '较强冻毛毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  66: '冻雨',
  67: '较强冻雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  77: '雪粒',
  80: '小阵雨',
  81: '阵雨',
  82: '强阵雨',
  85: '小阵雪',
  86: '强阵雪',
  95: '雷阵雨',
  96: '雷阵雨伴小冰雹',
  99: '雷阵雨伴大冰雹',
};

function weatherCodeText(code) {
  return WEATHER_CODES[Number(code)] || '天气多变';
}

function numberOr(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clipText(text, maxChars) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function decodeHtmlEntities(input) {
  return String(input ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ''; }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try { return String.fromCodePoint(parseInt(dec, 10)); } catch { return ''; }
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function stripTags(html) {
  return decodeHtmlEntities(String(html ?? '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCityFromText(text) {
  let s = String(text ?? '').trim();
  s = s.replace(/^[^，,：:]{1,24}[，,：:]\s*/, '');
  s = s
    .replace(/(?:帮我查一下|帮我查查|帮我查|帮我看看|帮我|替我|请你?|麻烦你?|你帮我|你|我想知道|我想|想让你|能不能|可以|告诉我|问一下|查一下|查查|查|看看|看一下|想知道)/g, ' ')
    .replace(/(?:今天|明天|后天|现在|当前|目前|这边|那边|这里|那里|周末|明早|今晚|白天|晚上|出门)/g, ' ')
    .replace(/(?:下不下雨|下不下雪|要不要带伞|需要带伞|要带伞吗|天气|气温|下雨|下雪|降温|温度|怎么样|如何|咋样|多少度|多少|冷不冷|热不热|吗|呢|呀|啊|的|了|吧)/g, ' ')
    .replace(/[，,。！？?？：:；;、\s]+/g, ' ')
    .trim();
  const candidates = s.split(/\s+/).filter(Boolean);
  return candidates.find((c) => /^[\u4e00-\u9fa5]{2,8}$/.test(c) || /^[A-Za-z][A-Za-z .'-]{1,24}$/.test(c)) || '';
}

function clothingAdvice(minT, maxT, rainChance, weatherText) {
  const t = numberOr(maxT, numberOr(minT, null));
  const parts = [];
  if (t !== null) {
    if (t <= 5) parts.push('天气偏冷，记得穿厚外套');
    else if (t <= 15) parts.push('有点凉，带件外套更稳妥');
    else if (t <= 24) parts.push('温度舒服，薄外套或长袖就合适');
    else if (t <= 30) parts.push('有点热，穿轻薄透气的衣服');
    else parts.push('天气炎热，注意防晒和补水');
  }
  if (rainChance >= 40 || /雨|雪/.test(weatherText)) parts.push('出门记得带伞');
  return parts.join('，');
}

function extractSearchQuery(input) {
  let q = String(input ?? '').trim();
  q = q.replace(/^.*?(?:搜索|搜一下|搜搜|查一下资料|查查资料|查资料|上网查)(?:一下|下)?[：:，,\s]*/, '').trim();
  q = q.replace(/^["“”'‘’]+|["“”'‘’]+$/g, '').trim();
  return q;
}

function readXmlTag(block, tag) {
  const m = String(block ?? '').match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  if (!m) return '';
  return m[1]
    .replace(/^\s*<!\[CDATA\[/, '')
    .replace(/\]\]>\s*$/, '')
    .trim();
}

function parseBingHtml(html) {
  const results = [];
  const blocks = String(html ?? '').split(/<li[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>/i).slice(1);
  for (const block of blocks) {
    if (results.length >= 5) break;
    const h2 = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] || '';
    const anchor = h2.match(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    let link = decodeHtmlEntities(anchor[1]).trim();
    if (link.startsWith('/')) link = `https://www.bing.com${link}`;
    const title = stripTags(anchor[2]);
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const snippet = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1]
      || block.match(/<div[^>]*class="[^"]*b_caption[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]
      || '';
    const description = stripTags(snippet);
    results.push({ title, link, description });
  }
  return results;
}

function extractUrlFromText(input) {
  const raw = String(input ?? '');
  const direct = raw.match(/https?:\/\/[^\s<>"'，。！？、）)\]}]+/i);
  if (direct) return direct[0].replace(/[.,;:!?]+$/, '');
  const www = raw.match(/\bwww\.[^\s<>"'，。！？、）)\]}]+/i);
  return www ? `https://${www[0].replace(/[.,;:!?]+$/, '')}` : '';
}

function validatePublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== '80' && url.port !== '443') return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return null;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) return null;
  if (host.includes(':')) {
    if (host === '::' || host === '::1' || host.startsWith('::ffff:') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80') || host.startsWith('ff')) return null;
    return url;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.').map(Number);
    if (parts.some((n) => n > 255)) return null;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return null;
    if (a === 169 && b === 254) return null;
    if (a === 172 && b >= 16 && b <= 31) return null;
    if (a === 192 && b === 168) return null;
    if (a === 100 && b >= 64 && b <= 127) return null;
    if (a >= 224) return null;
    return url;
  }
  if (!host.includes('.')) return null;
  return url;
}

function extractHtmlTitle(html) {
  const src = String(html ?? '');
  const og = src.match(/<meta[^>]+(?:property|name)=["']og:title["'][^>]*content=["']([^"']+)["']/i)
    || src.match(/<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']og:title["'][^>]*>/i);
  const title = src.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return clipText(stripTags((og && og[1]) || (title && title[1]) || ''), 60);
}

function extractReadableText(html) {
  let src = String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|nav|header|footer|aside|form|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  src = src.replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/section|\/article|\/tr)[^>]*>/gi, '\n');
  src = src.replace(/<[^>]+>/g, ' ');
  src = decodeHtmlEntities(src);
  const lines = src.split(/\n+/).map((line) => line.replace(/\s+/g, ' ').trim()).filter((line) => line.length >= 2);
  return clipText(lines.join(' '), 2400);
}

export class SkillService {
  constructor({ agents, journal, catalog = SKILL_CATALOG, proposals = [], events = [], fetchImpl } = {}) {
    this.agents = agents;
    this.journal = journal;
    this.catalog = catalog;
    this.proposals = proposals;
    this.events = events;
    const rawFetch = fetchImpl || globalThis.fetch;
    this.fetchImpl = typeof rawFetch === 'function' ? rawFetch.bind(globalThis) : null;
  }

  getSkill(skillId) {
    return this.catalog.find((s) => s.id === skillId) || null;
  }

  listCatalog(agentId) {
    const agent = this.agents.get(agentId);
    const installed = new Set(agent?.skills || []);
    const pending = new Set(
      this.proposals.filter((p) => p.agentId === agentId && p.status === 'pending').map((p) => p.skillId),
    );
    return this.catalog.map((s) => ({
      ...s,
      installed: installed.has(s.id),
      pending: pending.has(s.id),
    }));
  }

  has(agent, skillId) {
    return (agent.skills || []).includes(skillId);
  }

  /** 去掉句首称呼（例如「小雾，」），避免因为称呼把请求句判漏。 */
  _matchText(agent, text) {
    const raw = String(text || '').trim();
    const name = String(agent?.name || '').trim();
    if (!name) return raw;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return raw.replace(new RegExp(`^${escaped}[，,：:\\s]*`), '');
  }

  /** 这句话是在明确请求某项已安装的技能时，返回该技能。 */
  matchInstalled(agent, text) {
    const input = this._matchText(agent, text);
    for (const hint of CAPABILITY_HINTS) {
      if (!this.has(agent, hint.skillId)) continue;
      if (hint.patterns.some((p) => p.test(input))) return this.getSkill(hint.skillId);
    }
    return null;
  }

  /** 识别这句话是否在明确请求某件我还不会的事；闲聊里提到关键词不算。 */
  findGap(agent, text) {
    const input = this._matchText(agent, text);
    for (const hint of CAPABILITY_HINTS) {
      if (this.has(agent, hint.skillId)) continue;
      const matched = hint.patterns.find((p) => p.test(input));
      if (!matched) continue;
      const pending = this.proposals.some(
        (p) => p.agentId === agent.id && p.skillId === hint.skillId && p.status === 'pending',
      );
      if (pending) continue;
      const skill = this.getSkill(hint.skillId);
      if (skill) return { skill, matchedText: input.match(matched)?.[0] || '' };
    }
    return null;
  }

  /** 宠物提出学习申请；低风险官方只读技能可以自动安装。 */
  requestSkill(agent, skillId, reason) {
    const skill = this.getSkill(skillId);
    if (!skill) throw new Error(`未知技能: ${skillId}`);
    if (this.has(agent, skillId)) return null;

    const proposal = {
      id: newId('prop'),
      agentId: agent.id,
      agentName: agent.name,
      skillId,
      skillName: skill.name,
      reason,
      permissions: skill.permissions,
      risk: skill.risk,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    this.proposals.push(proposal);
    this.journal.append(
      'skill.requested',
      {
        proposalId: proposal.id,
        agentId: agent.id,
        agentName: agent.name,
        skillId,
        skillName: skill.name,
        icon: skill.icon,
        reason,
        permissions: skill.permissions,
        risk: skill.risk,
        autoApprove: skill.autoApprove,
      },
      { agentId: agent.id },
    );

    if (skill.autoApprove) {
      this._install(agent, skill, proposal, 'auto');
    }
    return proposal;
  }

  decide(proposalId, approve) {
    const proposal = this.proposals.find((p) => p.id === proposalId);
    if (!proposal) return null;
    if (proposal.status !== 'pending') return proposal;
    const agent = this.agents.get(proposal.agentId);
    const skill = this.getSkill(proposal.skillId);
    if (!agent || !skill) return proposal;

    if (approve) {
      this._install(agent, skill, proposal, 'owner');
    } else {
      proposal.status = 'rejected';
      proposal.decidedAt = new Date().toISOString();
      this.journal.append(
        'skill.rejected',
        { proposalId: proposal.id, agentId: agent.id, skillId: skill.id, skillName: skill.name },
        { agentId: agent.id },
      );
    }
    return proposal;
  }

  /** 主人主动点「让它学」：默认只读能力直接学会，其他能力进入待批准申请。 */
  requestLearning(agentId, skillId) {
    const agent = this.agents.get(agentId);
    const skill = this.getSkill(skillId);
    if (!agent || !skill) return null;
    if (this.has(agent, skillId)) {
      return { skill, proposal: null, learned: true, pending: false, alreadyLearned: true };
    }
    const existingPending = this.proposals.find(
      (p) => p.agentId === agentId && p.skillId === skillId && p.status === 'pending',
    );
    if (existingPending) {
      return { skill, proposal: existingPending, learned: false, pending: true, alreadyPending: true };
    }
    const proposal = this.requestSkill(agent, skillId, '主人在「它的本事」里主动让它学习');
    if (!proposal) {
      return { skill, proposal: null, learned: true, pending: false, alreadyLearned: true };
    }
    return {
      skill,
      proposal,
      learned: proposal.status === 'approved',
      pending: proposal.status === 'pending',
      alreadyLearned: false,
    };
  }

  /** 主人取消已学会的技能，或撤回待批准的技能申请（内核能力不在技能目录里）。 */
  revoke(agentId, skillId) {
    const agent = this.agents.get(agentId);
    const skill = this.getSkill(skillId);
    if (!agent || !skill) return null;

    let cancelledPending = false;
    let proposal = null;
    const pending = this.proposals.find(
      (p) => p.agentId === agentId && p.skillId === skillId && p.status === 'pending',
    );
    if (pending) {
      pending.status = 'rejected';
      pending.decidedAt = new Date().toISOString();
      this.journal.append(
        'skill.rejected',
        { proposalId: pending.id, agentId: agent.id, skillId: skill.id, skillName: skill.name },
        { agentId: agent.id },
      );
      cancelledPending = true;
      proposal = pending;
    }

    const installed = this.has(agent, skillId);
    if (installed) {
      agent.skills = (agent.skills || []).filter((id) => id !== skillId);
      this.journal.append(
        'skill.revoked',
        {
          agentId: agent.id,
          agentName: agent.name,
          skillId: skill.id,
          skillName: skill.name,
          icon: skill.icon,
          by: 'owner',
        },
        { agentId: agent.id },
      );
    }
    return {
      skill,
      proposal,
      removed: installed,
      cancelledPending,
      notInstalled: !installed && !cancelledPending,
    };
  }

  _install(agent, skill, proposal, by) {
    proposal.status = 'approved';
    proposal.decidedAt = new Date().toISOString();
    proposal.installedBy = by;
    if (!this.has(agent, skill.id)) {
      agent.skills = [...(agent.skills || []), skill.id];
    }
    this.journal.append(
      'skill.approved',
      { proposalId: proposal.id, agentId: agent.id, agentName: agent.name, skillId: skill.id, skillName: skill.name, by },
      { agentId: agent.id },
    );
    this.journal.append(
      'skill.installed',
      { agentId: agent.id, agentName: agent.name, skillId: skill.id, skillName: skill.name, icon: skill.icon },
      { agentId: agent.id },
    );
  }

  async _fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
    if (typeof this.fetchImpl !== 'function') throw new Error('fetch unavailable');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.fetchImpl(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async _fetchPublicPage(rawUrl) {
    let current = validatePublicUrl(rawUrl);
    if (!current) return null;
    for (let hop = 0; hop <= 3; hop++) {
      const res = await this._fetchWithTimeout(
        current.toString(),
        {
          method: 'GET',
          redirect: 'manual',
          headers: {
            Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
            'User-Agent': 'lianchong-beta/1.0',
          },
        },
        BROWSE_TIMEOUT_MS,
      );
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers?.get?.('location');
        if (!location) throw new Error('redirect missing location');
        const next = validatePublicUrl(new URL(location, current).toString());
        if (!next) throw new Error('unsafe redirect');
        current = next;
        continue;
      }
      return { res, url: current.toString() };
    }
    throw new Error('too many redirects');
  }

  /** 执行已学会的技能：全部走真实网络能力，不再返回本地演示数据。 */
  async execute(agent, skillId, input) {
    if (!this.has(agent, skillId)) {
      return { ok: false, text: `我还没学会「${this.getSkill(skillId)?.name || skillId}」。` };
    }
    let result;
    if (skillId === 'weather.lookup') result = await this._executeWeather(agent, input);
    else if (skillId === 'web.search') result = await this._executeWebSearch(agent, input);
    else if (skillId === 'web.browse') result = await this._executeWebBrowse(agent, input);
    else result = { ok: false, text: '这个技能在本次内测里暂未开放。' };
    this.journal.append(
      'skill.used',
      { agentId: agent.id, agentName: agent.name, skillId, input, ok: result.ok !== false },
      { agentId: agent.id },
    );
    return result;
  }

  async _executeWeather(agent, input) {
    const city = parseCityFromText(this._matchText(agent, input));
    if (!city) {
      return { ok: false, text: '你在哪个城市呀？告诉我城市名，我帮你查实时天气。' };
    }
    try {
      const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`;
      const geoRes = await this._fetchWithTimeout(geoUrl, { headers: { Accept: 'application/json' } }, WEATHER_TIMEOUT_MS);
      if (!geoRes.ok) throw new Error(`geocoding ${geoRes.status}`);
      const geo = await geoRes.json();
      const place = geo?.results?.[0];
      if (!place || !Number.isFinite(Number(place.latitude)) || !Number.isFinite(Number(place.longitude))) {
        return { ok: false, text: `我没有找到「${city}」这个城市，换个城市名再试试？` };
      }

      const forecastUrl = new URL('https://api.open-meteo.com/v1/forecast');
      forecastUrl.searchParams.set('latitude', String(place.latitude));
      forecastUrl.searchParams.set('longitude', String(place.longitude));
      forecastUrl.searchParams.set('current', 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m');
      forecastUrl.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code');
      forecastUrl.searchParams.set('timezone', 'auto');
      forecastUrl.searchParams.set('forecast_days', '2');
      const forecastRes = await this._fetchWithTimeout(
        forecastUrl.toString(),
        { headers: { Accept: 'application/json' } },
        WEATHER_TIMEOUT_MS,
      );
      if (!forecastRes.ok) throw new Error(`forecast ${forecastRes.status}`);
      const data = await forecastRes.json();
      const current = data?.current || {};
      const daily = data?.daily || {};
      const wantsTomorrow = /明天|明日/.test(input);
      const dayIndex = wantsTomorrow ? 1 : 0;
      const code = wantsTomorrow
        ? daily.weather_code?.[dayIndex]
        : (current.weather_code ?? daily.weather_code?.[dayIndex]);
      const weatherText = weatherCodeText(code);
      const minT = numberOr(daily.temperature_2m_min?.[dayIndex], null);
      const maxT = numberOr(daily.temperature_2m_max?.[dayIndex], null);
      const rainChance = numberOr(daily.precipitation_probability_max?.[dayIndex], 0);
      const currentT = numberOr(current.temperature_2m, null);
      const placeName = place.name || city;

      let reply = `${placeName}${wantsTomorrow ? '明天' : '今天'}${weatherText}`;
      if (minT !== null && maxT !== null) reply += `，${Math.round(minT)}~${Math.round(maxT)}℃`;
      else if (!wantsTomorrow && currentT !== null) reply += `，现在约 ${Math.round(currentT)}℃`;
      if (rainChance !== null && rainChance >= 20) reply += `，降水概率 ${Math.round(rainChance)}%`;
      const advice = clothingAdvice(minT, maxT, rainChance ?? 0, weatherText);
      if (advice) reply += `。${advice}`;
      reply += '。';
      return { ok: true, text: reply };
    } catch (err) {
      console.warn('weather lookup failed:', err?.message || err);
      return { ok: false, text: '天气服务暂时不可用，等会儿再问我一次吧。' };
    }
  }

  async _executeWebSearch(agent, input) {
    const query = extractSearchQuery(this._matchText(agent, input));
    if (!query) return { ok: false, text: '你想搜什么呀？把关键词一起发给我。' };
    try {
      const url = `https://www.bing.com/search?q=${encodeURIComponent(query.slice(0, 120))}&mkt=zh-CN&setlang=zh-Hans&cc=CN`;
      const res = await this._fetchWithTimeout(
        url,
        {
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
        },
        SEARCH_TIMEOUT_MS,
      );
      if (!res.ok) throw new Error(`search ${res.status}`);
      const html = await res.text();
      const results = parseBingHtml(html).slice(0, 2);
      if (!results.length) {
        return { ok: false, text: `我搜了「${clipText(query, 40)}」，但没有拿到可用的公开结果，换个关键词试试？` };
      }
      const lines = results.map((r, i) => {
        const desc = r.description ? `：${clipText(r.description, 56)}` : '';
        return `${i + 1}. ${clipText(r.title, 40)}${desc}\n${clipText(r.link, 90)}`;
      });
      return { ok: true, text: `我搜了「${clipText(query, 40)}」，找到这些公开结果：\n${lines.join('\n')}` };
    } catch (err) {
      console.warn('web search failed:', err?.message || err);
      return { ok: false, text: '搜索服务暂时不可用，等会儿再试试吧。' };
    }
  }

  async _executeWebBrowse(agent, input) {
    const rawUrl = extractUrlFromText(this._matchText(agent, input));
    if (!rawUrl) {
      return { ok: false, text: '把要读的网址一起发给我，比如 https://example.com，我才能打开看。' };
    }
    if (!validatePublicUrl(rawUrl)) {
      return { ok: false, text: '这个网址不方便读取，换一个公开的 http/https 网页试试。' };
    }
    try {
      const fetched = await this._fetchPublicPage(rawUrl);
      if (!fetched) return { ok: false, text: '这个网址不方便读取，换一个公开的 http/https 网页试试。' };
      const { res } = fetched;
      if (!res.ok) throw new Error(`browse ${res.status}`);
      const contentType = String(res.headers?.get?.('content-type') || '');
      if (contentType && !/text\/html|application\/xhtml\+xml|text\/plain/i.test(contentType)) {
        return { ok: false, text: '这个链接不是文字网页，我暂时读不了。' };
      }
      const declared = Number(res.headers?.get?.('content-length') || 0);
      if (Number.isFinite(declared) && declared > 1024 * 1024) {
        return { ok: false, text: '这个网页内容太大了，换一个短一点的页面吧。' };
      }
      const html = await res.text();
      if (!html || !html.trim()) {
        return { ok: false, text: '这个网页没有读到正文，可能内容由脚本动态加载。' };
      }
      const title = extractHtmlTitle(html);
      const body = extractReadableText(html);
      if (!body) {
        return { ok: false, text: '这个网页没有可读的正文，可能内容由脚本动态加载。' };
      }
      const label = title ? `《${title}》` : '这个网页';
      return { ok: true, text: `我读了${label}的正文：${clipText(body, 300)}` };
    } catch (err) {
      console.warn('web browse failed:', err?.message || err);
      return { ok: false, text: '这个网页暂时打不开，等会儿再试试，或者换一个公开链接。' };
    }
  }

  toJSON() {
    return { proposals: this.proposals, events: this.events };
  }
}
