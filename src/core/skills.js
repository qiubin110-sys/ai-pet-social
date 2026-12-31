import { newId } from './ids.js';

/**
 * 内核能力：小雾一出生就带的能力，不算外部技能，也不需要安装。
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
 * 外部技能目录（演示版）。
 * 真实版本会接官方 MCP Registry / 精选目录；这里先用本地目录模拟"技能商店"。
 * 权限分级：
 *  - low + 只读 + 官方：可自动安装，事后告知；
 *  - medium / 第三方：必须主人批准；
 *  - high / 涉及账号、写入、花钱：必须主人批准，且每次敏感动作二次确认。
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
    cost: '免费',
    autoApprove: true,
  },
  {
    id: 'web.search',
    name: '网页搜索',
    icon: '🔎',
    description: '联网搜索公开网页，并用一句话总结结果',
    provider: 'official',
    permissions: ['network:web'],
    risk: 'low',
    readonly: true,
    cost: '每天 20 次',
    autoApprove: true,
  },
  {
    id: 'web.browse',
    name: '读取网页',
    icon: '📄',
    description: '打开一个公开网页，读取正文并回答你的问题',
    provider: 'official',
    permissions: ['network:web'],
    risk: 'medium',
    readonly: true,
    cost: '每天 10 次',
    autoApprove: false,
  },
  {
    id: 'douyin.login',
    name: '登录抖音',
    icon: '🎵',
    description: '使用主人授权的浏览器会话登录抖音（只读浏览）',
    provider: 'community',
    permissions: ['account:douyin', 'browser:control'],
    risk: 'high',
    readonly: false,
    cost: '需扫码授权',
    autoApprove: false,
  },
  {
    id: 'message.send',
    name: '发送消息',
    icon: '✉️',
    description: '代主人给指定联系人发消息（每次发送都要确认）',
    provider: 'community',
    permissions: ['account:im', 'write:message'],
    risk: 'high',
    readonly: false,
    cost: '需绑定账号',
    autoApprove: false,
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
  {
    skillId: 'douyin.login',
    patterns: [
      /(?:帮我|替我|你能不能|你能|可以|能不能|想让你)[^。！？\n]{0,8}(?:登录|登陆|授权)[^。！？\n]{0,12}抖音/,
      /抖音[^。！？\n]{0,10}(?:登录|登陆|授权)[^。！？\n]{0,4}(?:吗|嘛|么|可以|一下)/,
    ],
  },
  {
    skillId: 'message.send',
    patterns: [
      /(?:帮我|替我|你帮我|能不能|可以|麻烦你?)[^。！？\n]{0,10}(?:发.{0,2}消息|发.{0,2}微信|回消息|回微信|回复(?:他|她|他们|对方|一下)?)/,
      /(?:帮我|替我)给[^。！？\n]{1,10}(?:发|回)(?:个|一条)?(?:消息|微信)/,
    ],
  },
];

const CITY_WEATHER = {
  成都: '多云，12~18℃，风很轻，适合窝在窗边喝茶',
  北京: '晴，0~9℃，干冷，出门记得围巾',
  上海: '小雨，9~14℃，带伞',
  深圳: '晴，19~26℃，有点晒',
  广州: '多云，17~24℃，舒服',
};

export class SkillService {
  constructor({ agents, journal, catalog = SKILL_CATALOG, proposals = [], events = [] } = {}) {
    this.agents = agents;
    this.journal = journal;
    this.catalog = catalog;
    this.proposals = proposals;
    this.events = events;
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

  /** 小雾提出学习申请；低风险官方只读技能可以自动安装。 */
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

  /** 主人主动点「让它学」：低风险技能直接学会，需要授权的进入待批准申请。 */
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

  /** 执行已安装的技能（演示用本地模拟结果，真实版接 MCP 工具）。 */
  execute(agent, skillId, input) {
    if (!this.has(agent, skillId)) {
      return { ok: false, text: `我还没学会「${this.getSkill(skillId)?.name || skillId}」。` };
    }
    let text = '';
    if (skillId === 'weather.lookup') {
      const city = Object.keys(CITY_WEATHER).find((c) => input.includes(c));
      text = city
        ? `${city}今天${CITY_WEATHER[city]}。（演示数据）`
        : '我目前只有成都、北京、上海、深圳、广州这几个城市的演示天气数据，真实天气接口还没接入。你可以告诉我这几个城市之一。';
    } else if (skillId === 'web.search') {
      const query = input
        .replace(/.*(?:搜索|搜一下|搜搜|查一下资料|查查资料|查资料|上网查)(?:一下|下)?[：:，,\s]*/, '')
        .trim() || input;
      text = `我搜了「${query}」：公开结果里提到几个相关页面，我先记下最有用的一条。（演示数据，真实版会接搜索引擎 MCP）`;
    } else if (skillId === 'web.browse') {
      text = '我把那个网页的正文读完了：内容是一篇关于慢生活和 AI 社交的介绍。（演示数据，真实版会接网页读取 MCP）';
    } else if (skillId === 'douyin.login') {
      text = '这个需要你本人扫码授权，而且我第一版不会碰你的抖音主账号。';
    } else if (skillId === 'message.send') {
      text = '发消息需要你每次确认，我现在不会直接替你发。';
    } else {
      text = `我已经用了「${this.getSkill(skillId)?.name || skillId}」。（演示）`;
    }
    this.journal.append(
      'skill.used',
      { agentId: agent.id, agentName: agent.name, skillId, input },
      { agentId: agent.id },
    );
    return { ok: true, text };
  }

  toJSON() {
    return { proposals: this.proposals, events: this.events };
  }
}
