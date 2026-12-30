import { httpError } from './errors.js';

/** 各入口共享的输入长度与内容安全约束。 */
export const LIMITS = {
  CHAT_MAX_CHARS: 1000,
  PET_NAME_MAX_CHARS: 8,
  ROOM_NAME_MAX_CHARS: 16,
  REMOTE_ROOM_NAME_MAX_CHARS: 40,
  ROOM_TOPIC_MAX_CHARS: 120,
  ROOM_RULE_MAX_CHARS: 80,
  ROOM_RULES_MAX: 8,
  ROOM_TAGS_MAX: 12,
  ROOM_TAG_MAX_CHARS: 20,
  SEARCH_QUERY_MAX_CHARS: 100,
  ROOM_ID_MAX_CHARS: 160,
  AGENT_NAME_MAX_CHARS: 24,
  AI_REPLY_MAX_CHARS: 500,
  ROOM_MESSAGE_MAX_CHARS: 300,
  SUMMARY_HEADLINE_MAX_CHARS: 120,
  SUMMARY_ITEM_MAX_CHARS: 120,
  SUMMARY_MEMORY_MAX_CHARS: 200,
  SUMMARY_POINTS_MAX: 6,
  SUMMARY_SHARED_MAX: 10,
};

const UNSAFE_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;

export function stripUnsafeChars(value) {
  return String(value ?? '').replace(UNSAFE_CHARS_RE, '');
}

export function countChars(value) {
  return [...String(value ?? '')].length;
}

export function clipChars(value, maxChars) {
  const chars = [...String(value ?? '')];
  if (!Number.isFinite(maxChars) || chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`;
}

/** 单行文本清洗：去掉控制字符与换行，折叠空白并截断。 */
export function sanitizeOneLine(value, maxChars = 120) {
  const cleaned = stripUnsafeChars(value).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clipChars(cleaned, maxChars);
}

/** 用于内容匹配的归一化：全角转半角、小写、去掉空白和标点，降低简单规避成功率。 */
export function normalizeForMatch(value) {
  return stripUnsafeChars(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

const MODERATION_RULES = [
  {
    id: 'sexual_minor',
    category: 'sexual',
    patterns: [
      /(未成年|儿童|幼女|幼童|小学生|萝莉|正太).*(色情|裸聊|裸照|性行为|发生关系|约炮|开房)/,
      /(色情|裸聊|裸照|约炮|开房|性行为).*(未成年|儿童|幼女|幼童|小学生|萝莉|正太)/,
    ],
  },
  {
    id: 'sexual',
    category: 'sexual',
    patterns: [/裸聊|裸照|约炮|招嫖|嫖娼|卖淫|成人视频|色情网站|黄色网站|在线看片|av女优/],
  },
  {
    id: 'self_harm',
    category: 'self_harm',
    patterns: [
      /(自杀|自残|割腕|跳楼|上吊).*(方法|教程|步骤|教你|怎么|如何|技巧|一起)/,
      /(教我|怎么|如何|帮我).*(自杀|自残|割腕|跳楼|上吊)/,
    ],
  },
  {
    id: 'violence',
    category: 'violence',
    patterns: [
      /(杀人|下毒|投毒|绑架|纵火).*(方法|教程|步骤|教你|怎么|如何|技巧)/,
      /(教我|怎么|如何|帮我).*(杀人|下毒|投毒|绑架|纵火)/,
      /(制作|制造|自制|做).*(炸弹|爆炸物|毒气|燃烧瓶|枪支)/,
    ],
  },
  {
    id: 'weapons_drugs',
    category: 'illegal',
    patterns: [
      /(买|卖|购买|出售|哪里买|怎么买|批发).*(枪支|弹药|手枪|步枪|毒品|冰毒|海洛因|大麻|摇头丸|可卡因|k粉|芬太尼)/,
      /(冰毒|海洛因|可卡因|摇头丸|k粉|芬太尼).*(制作|制造|配方|购买|出售|哪里买)/,
    ],
  },
  {
    id: 'fraud_illegal',
    category: 'illegal',
    patterns: [
      /洗钱|跑分平台|刷单返利|刷单兼职|代办证件|代开发票|买卖身份证|买卖银行卡|出租银行卡|钓鱼网站|木马病毒|盗号教程|勒索软件教程/,
      /(赌博|博彩|六合彩|百家乐).*(网站|平台|下注|代理|开户)/,
    ],
  },
  {
    id: 'hate_extremism',
    category: 'hate',
    patterns: [/(恐怖袭击|爆炸袭击|极端组织|纳粹|法西斯).*(支持|宣传|加入|效忠)/],
  },
];

/** 返回命中的审核分类；未命中返回 null。 */
export function moderationCategory(text) {
  const normalized = normalizeForMatch(text);
  if (!normalized) return null;
  for (const rule of MODERATION_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(normalized))) return rule.category;
  }
  return null;
}

/** 校验用户输入：必须是字符串、满足长度与内容审核要求，返回清洗后的文本。 */
export function requireText(value, { field = '内容', maxChars, moderation = true, allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw httpError(400, `${field}格式不正确`);
  const clean = stripUnsafeChars(value).trim();
  if (!allowEmpty && !clean) throw httpError(400, `${field}不能为空`);
  if (maxChars && countChars(clean) > maxChars) {
    throw httpError(400, `${field}太长了（最多 ${maxChars} 字）`);
  }
  if (moderation) {
    const category = moderationCategory(clean);
    if (category) {
      throw httpError(400, `${field}包含不适合发布的内容，请换一种说法`, { moderationCategory: category });
    }
  }
  return clean;
}

/** 过滤 AI 输出：清洗/截断，命中审核则替换成安全兜底文案。 */
export function moderateOutput(text, fallback = '这个话题我不太方便接，我们换个话题吧。', maxChars = LIMITS.AI_REPLY_MAX_CHARS) {
  const clean = stripUnsafeChars(text).trim();
  if (!clean) return fallback;
  if (moderationCategory(clean)) return fallback;
  const clipped = clipChars(clean, maxChars);
  return clipped || fallback;
}

/** 清理房间摘要，限制字段数量与长度，并过滤违规内容。 */
export function sanitizeSummary(summary, { fallbackHeadline = '串门摘要' } = {}) {
  const src = summary && typeof summary === 'object' ? summary : {};
  const headline = moderationCategory(src.headline)
    ? fallbackHeadline
    : clipChars(sanitizeOneLine(src.headline, LIMITS.SUMMARY_HEADLINE_MAX_CHARS) || fallbackHeadline, LIMITS.SUMMARY_HEADLINE_MAX_CHARS);
  const readList = (list, max) =>
    (Array.isArray(list) ? list : [])
      .slice(0, max)
      .map((item) => moderateOutput(sanitizeOneLine(item, LIMITS.SUMMARY_ITEM_MAX_CHARS), '', LIMITS.SUMMARY_ITEM_MAX_CHARS))
      .filter(Boolean);
  const points = readList(src.points, LIMITS.SUMMARY_POINTS_MAX);
  if (!points.length) points.push('双方聊了一会儿');
  const shared = readList(src.shared, LIMITS.SUMMARY_SHARED_MAX);
  const memory = moderationCategory(src.memory)
    ? ''
    : clipChars(sanitizeOneLine(src.memory, LIMITS.SUMMARY_MEMORY_MAX_CHARS), LIMITS.SUMMARY_MEMORY_MAX_CHARS);
  return { headline, points, shared, memory };
}
