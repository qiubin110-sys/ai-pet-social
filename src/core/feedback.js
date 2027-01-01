import { newId } from './ids.js';
import { APP_VERSION } from './app-version.js';
import { shanghaiDay } from './daily.js';
import { httpError } from './errors.js';
import {
  clipChars,
  countChars,
  moderationCategory,
  normalizeForMatch,
  sanitizeOneLine,
  stripUnsafeChars,
} from './moderation.js';

export const FEEDBACK_MIN_CHARS = 2;
export const FEEDBACK_MAX_CHARS = 500;
export const FEEDBACK_DAILY_LIMIT = 10;
export const FEEDBACK_LIST_LIMIT = 20;
export const FEEDBACK_TYPES = ['bug', 'suggestion', 'other'];
export const FEEDBACK_STATUSES = ['pending', 'processing', 'fixed', 'rejected'];
export const FEEDBACK_RESOLUTION_MAX_CHARS = 300;

const TYPE_ALIASES = {
  bug: 'bug',
  issue: 'bug',
  '问题反馈': 'bug',
  suggestion: 'suggestion',
  feature: 'suggestion',
  '功能建议': 'suggestion',
  other: 'other',
  '其他': 'other',
};

export function normalizeFeedbackType(value) {
  if (value === undefined || value === null || value === '') return 'bug';
  if (typeof value !== 'string') throw httpError(400, '反馈类型不正确');
  const key = value.trim();
  const mapped = TYPE_ALIASES[key] || TYPE_ALIASES[key.toLowerCase()];
  if (!mapped) throw httpError(400, '反馈类型不正确，只能选择问题反馈、功能建议或其他');
  return mapped;
}

/** 反馈内容：2–500 字，保留换行与原始语义，不静默截断，并过内容审核。 */
export function validateFeedbackContent(value) {
  if (typeof value !== 'string') throw httpError(400, '反馈内容格式不正确');
  const clean = stripUnsafeChars(value).replace(/\r\n?/g, '\n').trim();
  const length = countChars(clean);
  if (length === 0) throw httpError(400, '反馈内容不能为空');
  if (length < FEEDBACK_MIN_CHARS) throw httpError(400, `反馈内容至少写 ${FEEDBACK_MIN_CHARS} 个字`);
  if (length > FEEDBACK_MAX_CHARS) throw httpError(400, `反馈内容太长了（最多 ${FEEDBACK_MAX_CHARS} 字）`);
  if (moderationCategory(clean)) {
    throw httpError(400, '反馈内容包含不适合发布的内容，请换一种说法');
  }
  return clean;
}

export function feedbackSummary(text, maxChars = 48) {
  const oneLine = sanitizeOneLine(text, 1000);
  return clipChars(oneLine, maxChars);
}

export function normalizeFeedbackContext(context = {}, fallback = {}) {
  const src = context && typeof context === 'object' && !Array.isArray(context) ? context : {};
  const fb = fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {};
  const read = (value, fallbackValue, maxChars, defaultText) =>
    sanitizeOneLine(value !== undefined && value !== null && value !== '' ? value : (fallbackValue || ''), maxChars) || defaultText;
  const readField = (key, maxChars, pattern) => {
    const raw = src[key] !== undefined ? src[key] : fb[key];
    const text = read(raw, '', maxChars, '');
    if (!text) return '';
    return pattern && !pattern.test(text) ? '' : text;
  };
  return {
    page: read(src.page, fb.page, 40, 'unknown'),
    appVersion: read(src.appVersion, fb.appVersion, 40, APP_VERSION.versionName || 'unknown'),
    platform: read(src.platform, fb.platform, 40, 'unknown'),
    shell: readField('shell', 20, /^(?:android-app|ios-app|pwa|web)$/),
    screen: readField('screen', 24, /^\d{2,5}x\d{2,5}$/),
    language: readField('language', 24, /^[A-Za-z0-9_-]{2,24}$/),
    timezone: readField('timezone', 40, /^[A-Za-z0-9_+\-/]{1,40}$/),
    network: readField('network', 16, /^(?:online|offline)$/),
    networkType: readField('networkType', 24, /^[A-Za-z0-9_.-]{1,24}$/),
    userAgent: readField('userAgent', 200, null),
  };
}

export function extractFeedbackContext(body = {}, fallback = {}) {
  const src = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const nested = (src.context && typeof src.context === 'object' && !Array.isArray(src.context) ? src.context : null)
    || (src.environment && typeof src.environment === 'object' && !Array.isArray(src.environment) ? src.environment : {});
  const pick = (key) => (src[key] !== undefined ? src[key] : nested[key]);
  return normalizeFeedbackContext({
    page: pick('page'),
    appVersion: pick('appVersion'),
    platform: pick('platform'),
    shell: pick('shell'),
    screen: pick('screen'),
    language: pick('language'),
    timezone: pick('timezone'),
    network: pick('network'),
    networkType: pick('networkType'),
    userAgent: pick('userAgent'),
  }, fallback);
}

function compactFeedbackEnvironment(context) {
  const src = context && typeof context === 'object' && !Array.isArray(context) ? context : {};
  const out = {};
  for (const [key, value] of Object.entries(src)) {
    if (typeof value === 'string' && value) out[key] = value;
  }
  return out;
}

export function buildFeedbackRecord({ userId, content, type, context, nowMs = Date.now(), id = null, status = 'pending', resolution = '' }) {
  if (typeof userId !== 'string' || !userId.trim()) throw httpError(401, '请先登录');
  const cleanContent = validateFeedbackContent(content);
  const cleanType = normalizeFeedbackType(type);
  const ctx = normalizeFeedbackContext(context);
  const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const iso = new Date(ts).toISOString();
  return {
    id: id || newId('fb'),
    userId: userId.trim(),
    content: cleanContent,
    type: cleanType,
    status: FEEDBACK_STATUSES.includes(status) ? status : 'pending',
    resolution: sanitizeOneLine(resolution || '', 300),
    page: ctx.page,
    appVersion: ctx.appVersion,
    platform: ctx.platform,
    environmentJson: JSON.stringify(compactFeedbackEnvironment(ctx)),
    day: shanghaiDay(ts),
    createdAt: iso,
    updatedAt: iso,
  };
}

export function parseFeedbackEnvironment(row = {}) {
  let parsed = {};
  if (typeof row.environmentJson === 'string' && row.environmentJson.trim()) {
    try {
      const data = JSON.parse(row.environmentJson);
      if (data && typeof data === 'object' && !Array.isArray(data)) parsed = data;
    } catch {
      parsed = {};
    }
  }
  const out = {};
  for (const key of ['page', 'appVersion', 'platform', 'shell', 'screen', 'language', 'timezone', 'network', 'networkType', 'userAgent']) {
    const value = parsed[key];
    if (typeof value === 'string' && value) out[key] = value;
  }
  out.page = out.page || row.page || 'unknown';
  out.appVersion = out.appVersion || row.appVersion || row.app_version || '';
  out.platform = out.platform || row.platform || '';
  for (const key of ['shell', 'screen', 'language', 'timezone', 'network', 'networkType', 'userAgent']) {
    if (out[key] === undefined) out[key] = '';
  }
  return out;
}

export function publicFeedback(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    userId: row.userId || row.user_id || '',
    content: row.content || '',
    type: row.type || 'bug',
    status: row.status || 'pending',
    resolution: row.resolution || '',
    page: row.page || 'unknown',
    appVersion: row.appVersion || row.app_version || '',
    platform: row.platform || '',
    environment: parseFeedbackEnvironment(row),
    createdAt: row.createdAt || row.created_at || '',
    updatedAt: row.updatedAt || row.updated_at || row.createdAt || row.created_at || '',
  };
}

/* ================= 聊天里的反馈意图识别 ================= */

// 只有当前这句话明确在说 App 本身的问题、建议或吐槽时才触发；普通生活/情绪/房间社交聊天不触发。
const APP_ANCHOR_RE = /(?:app|应用|软件|客户端|网页版?|小程序|安卓|android|ios|苹果版|版本|更新后|新版|旧版|界面|页面|屏幕|弹窗|按钮|开关|入口|输入框|表单|登录|注册|退出登录|保存|加载|刷新|下载|安装|更新|设置|设置页|设置里|功能|首页|房间页|访客簿|朋友页|旁观台|我的房间|宠物资料|意见反馈|聊天框|聊天|消息|发送|列表|搜索|账号|密码|验证码|扫码|二维码|通知|权限|隐私|ai宠物|ai智能体|智能体|技能|本事)/;

// 明确的产品故障词：可以单独触发
const EXPLICIT_FAILURE_RE = /(?:闪退|崩溃|白屏|报错|有bug|出bug|bug了|遇到bug|发现bug|一个bug)/;

// 有歧义的说法：必须同时带有 App/页面/按钮/设置/网页/客户端等产品相关词才判定为 App 问题
const AMBIGUOUS_ISSUE_RE = /(?:卡住|卡了|卡死|卡顿|死机|进不去|点不了|点不动|打不开|转圈圈|转圈|没反应|没有反应|不好用|不好使|用不了|不能用|不生效|没生效|登录不上|登录不了|登不上|注册不了|保存不了|保存不上|发不出去|发不出|按钮.{0,8}(?:不行|坏|没反应)|找不到入口|入口找不到|没入口|没有入口|找不到按钮|太卡|好卡|很卡|太慢|好慢|很慢|难用|有问题|出问题|故障|不显示|显示不出|加载不出|加载失败|加载慢|一直加载|刷新不了|更新不了|下载不了|装不上|消失了|不见了|被清空|清空了|丢了|空白|闪一下|占位|找不到|无法删除|删除不了|改不了|失败|(?:不能|无法|没法|不可以|不支持)[^]{0,6}?(?:取消|学习|学会|使用|打开|关闭|删除|删掉|修改|编辑|保存|发送|登录|注册|退出|生效|工作|显示|加载|刷新|下载|安装|更新|搜索|添加|输入)|(?:取消|学习|学会|关闭|删除|修改|编辑|保存|打开|使用|登录|注册|退出|下载|安装|更新|搜索|添加)[^]{0,6}?(?:不了|不能|不行|没反应|没有反应))/;

const UI_OBJECT_RE = /(?:按钮|入口|页面|界面|设置|保存|登录|注册|加载|刷新|聊天框|输入框|发送|开关|功能|首页|房间页|访客簿|朋友页|宠物资料|意见反馈|弹窗|屏幕|列表|列表页|搜索结果)/;

const FEATURE_WORD_RE = /(?:app|应用|软件|页面|界面|设置|功能|按钮|入口|开关|模式|主题|皮肤|字体|字号|通知|提醒|搜索|筛选|排序|导出|备份|历史|记录|表情|语音|夜间|深色|夜晚|布局|动画|图标|颜色|音效|隐私|权限|账号|登录|注册|聊天|消息|收藏|置顶|访客|反馈)/;

const SUGGESTION_PHRASE_RE = /(?:提|给)(?:个|一个|点)?建议|功能建议|建议一下|有个建议/;

const SUGGESTION_CHANGE_RE = /(?:建议|希望|能不能|可不可以|能否|要是能|如果能|如果可以|可以不可以)[^]{0,24}?(?:加|增加|添加|新增|支持|做个|出个|改一下|改个|优化|加上|放个|提供)/;

// 只表示「想反馈/发现了一个 bug」但还没说出具体问题的整句（必须整句匹配，带具体描述时不命中）
const VAGUE_FEEDBACK_RE = /^(?:那|嗯|呃|哎|好的?|行|然后|所以|对了|那个)*(?:我)?(?:(?:想|要|想要|准备|来)?(?:提交|反馈|报|提|上报|反映|报告)(?:了)?(?:一下|一个|个|条|一条|点)?(?:bug|问题|反馈|建议|意见|故障|错误)?(?:给你|给开发者|给官方)?(?:一下)?(?:呀|啊|吧|哦|了|啦)?|(?:刚刚?|刚才|今天|好像|似乎|不小心)?(?:发现|遇到|碰到|看到)(?:了)?(?:一下|一个|个|条|一条|点)?(?:bug|问题|故障|错误)(?:了|啦|呀|啊|吧|哦)?)$/;

const COMPLAINT_RE = /(?:吐槽|太坑|坑人|烦死|气死|受不了)/;

// 旧版会把回执拼在宠物回复末尾；保留字符串用于识别历史消息里是否已记录过反馈。
export const LEGACY_FEEDBACK_SAVED_TAIL = '我记下来了，会反馈给开发者';
export const FEEDBACK_SAVED_RECEIPT = '已提交反馈，可在 设置-意见反馈 中查看';
export const FEEDBACK_ASK_DETAIL_REPLY = '遇到什么问题或想提什么建议？直接告诉我就行，我会记下来反馈给开发者。';
export const FEEDBACK_ALREADY_SAVED_REPLY = '好，刚才那条已经提交反馈了，可在 设置-意见反馈 中查看。';
export const FEEDBACK_DELIVERED_REPLY = '会的，刚才那条已经提交反馈了，可在 设置-意见反馈 中查看。';
export const FEEDBACK_CONFIRMED_REPLY = '刚才那条已经提交反馈了，可在 设置-意见反馈 中查看。';
export const FEEDBACK_NOT_SAVED_REPLY = '刚才那条还没有提交成反馈。你可以直接告诉我想反馈的问题，或到 设置-意见反馈 里手动提交。';

/**
 * 系统已经确认反馈保存成功后，模型仍可能因旧历史或自身设定否认“已提交”。
 * 命中这些否认/改口表述时，上层用确定性的已提交回复覆盖，保证不再改口。
 */
export function contradictsSavedFeedbackReply(text) {
  const t = normalizeForMatch(text);
  if (!t) return false;
  if (/(?:没法|没办法|不能|无法|不可以|不可能|不能真的|没办法真的).{0,10}(?:提交|反馈)/.test(t)) return true;
  if (/(?:已提交|提交反馈|反馈).{0,10}(?:不准确|不太准确|没成功|没有成功|没提交|没有提交|还没提交|未提交|是假的|骗你的)/.test(t)) return true;
  if (/之前说得不够诚实|之前说已提交不准确|其实不能提交|其实没法提交/.test(t)) return true;
  return false;
}

export function looksLikeVagueFeedbackRequest(text) {
  const t = normalizeForMatch(text);
  if (!t) return false;
  return VAGUE_FEEDBACK_RE.test(t) || /^(?:意见反馈|我要反馈|我想反馈|反馈一下)$/.test(t);
}

/** 用户紧接着说「可以了，你提交给开发者吧」这类催促语：不再重复保存，只确认此前已记录的那条。 */
export function isFeedbackSubmitFollowUp(text) {
  const t = normalizeForMatch(text);
  if (!t || t.length > 24) return false;
  return /^(?:可以了|好了|行|嗯|好|现在|那)?(?:你)?(?:帮我|把我|把它|把这条)?(?:提交|反馈|转交|转发|发给|送给|捎给|交给|转给|报给)(?:给|到)?开发者(?:吧|一下|呀|啊|哦|啦)?$/.test(t);
}

/**
 * 用户追问「刚才的反馈真的会交给开发者吗 / 提交了吗」：
 * 这类话不是新的反馈，也不能交给没有上下文的语义分类器；按最近是否真的保存过反馈来回答。
 */
export function isFeedbackDeliveryQuestion(text, { recentFeedbackSaved = false } = {}) {
  const t = normalizeForMatch(text);
  if (!t || t.length > 60) return false;
  const mentionsDelivery = /(?:反馈|提交|转交|转达|告诉|上报|报告)/.test(t);
  const mentionsDeveloper = /(?:开发者|开发团队|官方|后台)/.test(t);
  const asks = /(?:吗|么|嘛|没|没有|呢|会不会|有没有|是不是|是否|真的|到底|能不能|可以吗|会吗)/.test(t);
  if (mentionsDelivery && mentionsDeveloper && asks) return true;
  // 刚保存过反馈后，主人只追问“提交了吗 / 反馈了吗”也知道指的是刚才那条
  if (recentFeedbackSaved && t.length <= 16 && /(?:提交|反馈)/.test(t) && asks) return true;
  return false;
}

/**
 * 把模型分类结果收敛成与 detectFeedbackIntent 相同的结构。
 * 模型只决定 kind/type，保存内容始终是用户当前这句原文，不采用模型生成的任何文本。
 */
export function feedbackIntentFromClassifier(raw, text) {
  const clean = typeof text === 'string' ? stripUnsafeChars(text).trim() : '';
  if (!clean) return null;
  let parsed = raw;
  if (typeof raw === 'string') {
    const match = raw.match(/\{[\s\S]*?\}/);
    if (!match) return null;
    try {
      parsed = JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const kind = String(parsed.kind || parsed.verdict || '').trim().toLowerCase();
  if (kind === 'none' || kind === 'ask_detail' || !kind) return null;
  let type = null;
  if (kind === 'bug') type = 'bug';
  else if (kind === 'suggestion') type = 'suggestion';
  else if (kind === 'other') type = 'other';
  if (!type) return null;
  return { kind: 'feedback', type, content: clean, summary: feedbackSummary(clean, 48) };
}

export function looksLikeFeedbackSuggestion(text) {
  const t = normalizeForMatch(text);
  if (!t) return false;
  if (SUGGESTION_PHRASE_RE.test(t)) return FEATURE_WORD_RE.test(t) || SUGGESTION_CHANGE_RE.test(t);
  // 「能不能加个…」必须落到 App/功能相关名词上，避免「能不能加个微信/好友」这类普通聊天误触发
  if (SUGGESTION_CHANGE_RE.test(t) && FEATURE_WORD_RE.test(t)) return true;
  if (APP_ANCHOR_RE.test(t) && COMPLAINT_RE.test(t)) return true;
  return false;
}

export function looksLikeFeedbackIssue(text) {
  const t = normalizeForMatch(text);
  if (!t) return false;
  // 明确产品故障词可单独触发
  if (EXPLICIT_FAILURE_RE.test(t)) return true;
  // 有歧义的说法必须带产品相关词（App/页面/按钮/设置/网页/客户端等）
  const anchored = APP_ANCHOR_RE.test(t) || UI_OBJECT_RE.test(t);
  if (!anchored) return false;
  return AMBIGUOUS_ISSUE_RE.test(t);
}

/**
 * 识别当前这一句是否明确在说 App 本身的问题/建议/吐槽。
 * 返回 null 表示普通聊天；返回对象时只包含当前这句原文，不携带历史聊天记录。
 */
export function detectFeedbackIntent(text) {
  if (typeof text !== 'string') return null;
  const clean = stripUnsafeChars(text).trim();
  if (!clean) return null;
  const normalized = normalizeForMatch(clean);
  if (!normalized) return null;
  const anchored = APP_ANCHOR_RE.test(normalized) || UI_OBJECT_RE.test(normalized);

  // 「提交一个bug」「我要报一个bug」「我发现一个bug」等整句只表达反馈意愿、没有具体问题描述：
  // 必须先于故障词判定，识别为追问详情，不保存空泛反馈；带具体描述的句子不会整句命中。
  if (looksLikeVagueFeedbackRequest(clean)) {
    return {
      kind: 'ask_detail',
      type: null,
      content: clean,
      summary: feedbackSummary(clean, 48),
    };
  }

  let type = null;
  if (looksLikeFeedbackSuggestion(clean)) {
    type = 'suggestion';
  } else if (looksLikeFeedbackIssue(clean)) {
    type = 'bug';
  } else if (COMPLAINT_RE.test(normalized) && anchored) {
    type = 'other';
  }
  if (type) {
    return {
      kind: 'feedback',
      type,
      content: clean,
      summary: feedbackSummary(clean, 48),
    };
  }
  return null;
}
