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
  return {
    page: read(src.page, fb.page, 40, 'unknown'),
    appVersion: read(src.appVersion, fb.appVersion, 40, APP_VERSION.versionName || 'unknown'),
    platform: read(src.platform, fb.platform, 40, 'unknown'),
  };
}

export function extractFeedbackContext(body = {}, fallback = {}) {
  const src = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const nested = src.context && typeof src.context === 'object' && !Array.isArray(src.context) ? src.context : {};
  return normalizeFeedbackContext({
    page: src.page !== undefined ? src.page : nested.page,
    appVersion: src.appVersion !== undefined ? src.appVersion : nested.appVersion,
    platform: src.platform !== undefined ? src.platform : nested.platform,
  }, fallback);
}

export function buildFeedbackRecord({ userId, content, type, context, nowMs = Date.now() }) {
  if (typeof userId !== 'string' || !userId.trim()) throw httpError(401, '请先登录');
  const cleanContent = validateFeedbackContent(content);
  const cleanType = normalizeFeedbackType(type);
  const ctx = normalizeFeedbackContext(context);
  const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const iso = new Date(ts).toISOString();
  return {
    id: newId('fb'),
    userId: userId.trim(),
    content: cleanContent,
    type: cleanType,
    status: 'pending',
    page: ctx.page,
    appVersion: ctx.appVersion,
    platform: ctx.platform,
    day: shanghaiDay(ts),
    createdAt: iso,
    updatedAt: iso,
  };
}

export function publicFeedback(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    userId: row.userId || row.user_id || '',
    content: row.content || '',
    type: row.type || 'bug',
    status: row.status || 'pending',
    page: row.page || '',
    appVersion: row.appVersion || row.app_version || '',
    platform: row.platform || '',
    createdAt: row.createdAt || row.created_at || '',
    updatedAt: row.updatedAt || row.updated_at || row.createdAt || row.created_at || '',
  };
}

/* ================= 聊天里的反馈意图识别 ================= */

// 只有当前这句话明确在说 App 本身的问题、建议或吐槽时才触发；普通生活/情绪/房间社交聊天不触发。
const APP_ANCHOR_RE = /(?:app|应用|软件|客户端|网页版?|小程序|安卓|android|ios|苹果版|版本|更新后|新版|旧版|界面|页面|屏幕|弹窗|按钮|开关|入口|输入框|表单|登录|注册|退出登录|保存|加载|刷新|下载|安装|更新|设置页|设置里|首页|房间页|访客簿|朋友页|旁观台|我的房间|宠物资料|意见反馈|聊天框|发送按钮|打开|启动)/;

const LIFE_BLOCK_RE = /(?:工作|学习|作业|题目|面试|项目|方案|计划|人生|感情|恋爱|情绪|心情|生活|游戏|写作|代码|画画|吉他|减肥|睡觉|失眠|吃饭|天气|散步|朋友|房间|宠物|猫|狗)/;

const STRONG_ISSUE_RE = /(?:闪退|崩溃|白屏|黑屏|卡死|死机|一直转圈|转圈圈|转个不停|一直加载|加载不出|加载失败|打不开页面|打不开网页|进不去|登录不上|登录不了|登不上|注册不了|保存不了|保存不上|发不出去|发不出|点不了|点不动|没反应|没有反应|不好用|不好使|用不了|不能用|不生效|没生效|报错|出错|有bug|出bug|bug了|遇到bug|发现bug|一个bug|太卡了|好卡|卡顿|卡住了|卡住|卡死了|卡死|卡了|找不到入口|入口找不到|没有入口|没入口|找不到按钮|按钮没反应)/;

const WEAK_ISSUE_RE = /(?:太慢|好慢|很慢|变慢|难用|太丑|有问题|出问题|故障|不显示|显示不出|加载慢|刷新不了|更新不了|下载不了|装不上|消失了|丢了|被清空|清空了|不见了|空白|闪一下|占位|找不到|无法删除|删除不了|改不了|按钮不行)/;

const UI_OBJECT_RE = /(?:按钮|入口|页面|界面|设置|保存|登录|注册|加载|刷新|聊天框|输入框|发送|开关|首页|房间页|访客簿|朋友页|宠物资料|意见反馈|弹窗|屏幕|列表|列表页|搜索结果)/;

const FEATURE_WORD_RE = /(?:app|应用|软件|页面|界面|设置|功能|按钮|入口|开关|模式|主题|皮肤|字体|字号|通知|提醒|搜索|筛选|排序|导出|备份|历史|记录|表情|语音|夜间|深色|夜晚|布局|动画|图标|颜色|音效|隐私|权限|账号|登录|注册|聊天|消息|收藏|置顶|访客|反馈)/;

const SUGGESTION_PHRASE_RE = /(?:提|给)(?:个|一个|点)?建议|功能建议|建议一下|有个建议/;

const SUGGESTION_CHANGE_RE = /(?:建议|希望|能不能|可不可以|能否|要是能|如果能|如果可以|可以不可以)[^]{0,24}?(?:加|增加|添加|新增|支持|做个|出个|改一下|改个|优化|加上|放个|提供)/;

const ADD_FEATURE_RE = /(?:能不能|可不可以|希望|建议|能否).{0,8}(?:加个|增加个|新增个|加一个|增加一个|添加一个|做个|出个)/;

const FEEDBACK_ASK_RE = /(?:我要反馈|我想反馈|反馈一下|反馈个问题|反馈一个问题|给开发者反馈|意见反馈)/;

const COMPLAINT_RE = /(?:吐槽|太坑|坑人|烦死|气死|受不了)/;

export function looksLikeFeedbackSuggestion(text) {
  const t = normalizeForMatch(text);
  if (!t) return false;
  if (SUGGESTION_PHRASE_RE.test(t)) return true;
  if (SUGGESTION_CHANGE_RE.test(t) && (FEATURE_WORD_RE.test(t) || ADD_FEATURE_RE.test(t))) return true;
  if (APP_ANCHOR_RE.test(t) && COMPLAINT_RE.test(t)) return true;
  return false;
}

export function looksLikeFeedbackIssue(text) {
  const t = normalizeForMatch(text);
  if (!t) return false;
  const anchored = APP_ANCHOR_RE.test(t) || UI_OBJECT_RE.test(t);
  // 明确的生活/情绪/房间社交话题，没有 App 锚点时不要误判成产品故障
  if (!anchored && LIFE_BLOCK_RE.test(t)) return false;
  if (STRONG_ISSUE_RE.test(t)) return true;
  if (WEAK_ISSUE_RE.test(t) && anchored) return true;
  if (APP_ANCHOR_RE.test(t) && /(?:太卡|好卡|卡|慢|不行|不好|没了|不见|清空|丢|错|失败)/.test(t)) return true;
  return false;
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

  let type = null;
  if (looksLikeFeedbackSuggestion(clean)) {
    type = 'suggestion';
  } else if (looksLikeFeedbackIssue(clean)) {
    type = 'bug';
  } else if (FEEDBACK_ASK_RE.test(normalized)) {
    type = 'bug';
  } else if (COMPLAINT_RE.test(normalized) && anchored) {
    type = 'other';
  }
  if (!type) return null;
  return {
    type,
    content: clean,
    summary: feedbackSummary(clean, 48),
  };
}
