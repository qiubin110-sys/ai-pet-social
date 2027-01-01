import { FEEDBACK_MAX_CHARS, normalizeFeedbackType, validateFeedbackContent } from './feedback.js';
import { requireText } from './moderation.js';

/**
 * 模型层只负责语义判断并返回结构化动作；这里做白名单校验和原文落地，
 * 不信任模型生成的内容细节，也不让模型直接写库或执行订单。
 */
export const CHAT_ACTION_TYPES = Object.freeze({
  FEEDBACK_SUBMIT: 'feedback.submit',
  FEEDBACK_ASK_DETAIL: 'feedback.ask_detail',
  ORDER_INTENT: 'order.intent',
});

export function normalizeOwnerChatResult(value) {
  if (typeof value === 'string') {
    const reply = value.trim();
    return { reply, actions: [] };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { reply: '', actions: [] };
  }
  const reply = typeof value.reply === 'string' ? value.reply.trim() : '';
  const actions = Array.isArray(value.actions) ? value.actions.filter((item) => item && typeof item === 'object') : [];
  return { reply, actions };
}

function normalizedForGrounding(text) {
  return String(text || '').replace(/\s+/g, '').toLowerCase();
}

function ownerTextsForGrounding(history, currentText) {
  const list = [];
  if (Array.isArray(history)) {
    for (const entry of history.slice(-20)) {
      if (!entry || typeof entry !== 'object') continue;
      const role = entry.role;
      if (role !== 'owner' && role !== 'user') continue;
      const text = typeof entry.text === 'string' ? entry.text : (typeof entry.content === 'string' ? entry.content : '');
      if (text.trim()) list.push(text);
    }
  }
  if (typeof currentText === 'string' && currentText.trim()) list.push(currentText);
  return list.map(normalizedForGrounding).filter(Boolean);
}

/**
 * 返回可以保存的反馈草稿；content 必须能落到主人原话（当前消息或最近对话），
 * 落不到就回退当前消息原文，避免模型编造反馈细节。
 */
export function normalizeFeedbackAction(action, { text = '', history = [] } = {}) {
  if (!action || typeof action !== 'object' || action.type !== CHAT_ACTION_TYPES.FEEDBACK_SUBMIT) return null;
  let type;
  try {
    type = normalizeFeedbackType(action.kind);
  } catch {
    return null;
  }
  let candidate = '';
  if (typeof action.content === 'string' && action.content.trim()) {
    try {
      candidate = validateFeedbackContent(action.content);
    } catch {
      candidate = '';
    }
  }
  if (candidate) {
    const key = normalizedForGrounding(candidate);
    const grounded = key.length >= 2 && ownerTextsForGrounding(history, text).some((ownerText) => ownerText.includes(key));
    if (grounded) return { kind: 'feedback', type, content: candidate };
  }
  try {
    const fallback = validateFeedbackContent(text);
    if (fallback.length <= FEEDBACK_MAX_CHARS) return { kind: 'feedback', type, content: fallback };
  } catch {
    // 当前消息既不是有效反馈原文，模型内容又没有落地，宁可放弃保存也不写入编造内容。
  }
  return null;
}

export function normalizeOrderIntentAction(action, { text = '' } = {}) {
  if (!action || typeof action !== 'object' || action.type !== CHAT_ACTION_TYPES.ORDER_INTENT) return null;
  const raw = typeof action.query === 'string' && action.query.trim() ? action.query : text;
  try {
    const query = requireText(raw, { field: '购物或外卖需求', maxChars: 200, moderation: true });
    return { kind: 'order', query };
  } catch {
    try {
      const fallback = requireText(text, { field: '购物或外卖需求', maxChars: 200, moderation: true });
      return { kind: 'order', query: fallback };
    } catch {
      return null;
    }
  }
}

export function normalizeModelActions(actions = [], { text = '', history = [] } = {}) {
  const out = { feedback: null, askDetail: false, order: null };
  for (const action of Array.isArray(actions) ? actions : []) {
    if (!action || typeof action !== 'object') continue;
    if (action.type === CHAT_ACTION_TYPES.FEEDBACK_SUBMIT && !out.feedback) {
      const intent = normalizeFeedbackAction(action, { text, history });
      if (intent) out.feedback = intent;
    } else if (action.type === CHAT_ACTION_TYPES.FEEDBACK_ASK_DETAIL) {
      out.askDetail = true;
    } else if (action.type === CHAT_ACTION_TYPES.ORDER_INTENT && !out.order) {
      const intent = normalizeOrderIntentAction(action, { text });
      if (intent) out.order = intent;
    }
  }
  if (out.feedback) out.askDetail = false;
  return out;
}
