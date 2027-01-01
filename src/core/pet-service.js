import { newId } from './ids.js';
import {
  addPersonalMemory,
  relevantMemories,
  isVisitReminder,
  rememberOwnerFacts,
  collectRecentOwnerChats,
  collectOwnerExcludedChatTexts,
  saveOwnerProfile,
} from './memory.js';
import {
  LIMITS,
  clipChars,
  moderationCategory,
  moderateOutput,
  requireText,
} from './moderation.js';
import {
  FEEDBACK_ALREADY_SAVED_REPLY,
  FEEDBACK_ASK_DETAIL_REPLY,
  FEEDBACK_CONFIRMED_REPLY,
  FEEDBACK_SAVED_RECEIPT,
  contradictsSavedFeedbackReply,
  LEGACY_FEEDBACK_SAVED_TAIL,
} from './feedback.js';
import { normalizeModelActions, normalizeOwnerChatResult } from './chat-actions.js';

function isOwnerProfileQuestion(text) {
  return /(你(?:了解|知道|觉得|认为)我|我是什么(?:样)?的人|我的(?:特点|性格|为人|脾气|优点)|主人(?:的)?(?:特点|性格|为人)|我这个人|关于我|我有哪些特点|你懂我吗|你了解我吗)/.test(String(text || ''));
}

function countOwnerChats(agent) {
  const personal = Array.isArray(agent?.memory?.personal) ? agent.memory.personal : [];
  return personal.filter((m) => m && m.role === 'owner' && (m.kind === 'chat' || !m.kind)).length;
}

/**
 * 主人和 AI 宠物的一对一对话服务。
 * 流程：校验输入（长度+内容审核）→ 记录主人的话 → 看有没有能力缺口（申请技能）→ 已会的技能直接调用 → 否则交给模型生成回复。
 * AI 回复在落库前同样会过内容审核与长度截断。
 */
export class PetService {
  constructor({ agents, journal, provider, skills, chatLog = [] }) {
    this.agents = agents;
    this.journal = journal;
    this.provider = provider;
    this.skills = skills;
    this.chatLog = chatLog;
  }

  async chat(agentId, text, options = {}) {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error(`未知 AI: ${agentId}`);
    const clean = requireText(text, {
      field: '消息',
      maxChars: LIMITS.CHAT_MAX_CHARS,
      moderation: true,
    });

    // 先取「发送前」的历史与相关记忆：当前这句还没入日志，避免同一条消息在模型上下文里出现两次
    const history = this.chatLog.slice(-12);
    const memories = relevantMemories(agent, clean, 3, {
      semanticScores: options.semanticScores || null,
    });
    const recentFeedbackSaved = history
      .slice(-10)
      .some((m) => m && (
        (m.role === 'system' && m.kind === 'feedback_receipt')
        || (m.role === 'pet' && String(m.text || '').includes(LEGACY_FEEDBACK_SAVED_TAIL))
      ));

    // 从主人的自我介绍/日常分享里沉淀「可分享的日常了解」，老账号会一次性从历史聊天补建
    // 先于当前消息入 personal，避免首次补建把本轮新消息也算进历史而拿不到 addedOwnerFacts
    const addedOwnerFacts = rememberOwnerFacts(agent, clean);
    this._push(agent, 'owner', clean);
    this.journal.append('chat.owner', { agentId, text: clean }, { agentId, scope: 'home' });

    // 明确的结构化指令（提醒我… / 建个目标：… / 记录心情：…）由上层统一状态处理，不进入普通聊天或技能
    if (typeof options.handleCompanionCommand === 'function') {
      const handled = await options.handleCompanionCommand(clean);
      if (handled && typeof handled.reply === 'string') {
        return this._reply(agent, handled.reply, handled.extra || {});
      }
    }

    // 主人交代「下次串门帮我问……」属于要带到串门的嘱托，不是查天气/搜索等技能请求：
    // 原话已经写进 personal 记忆（role=owner, kind=chat），这里不拦截，正常交给主人对话模型回应。
    const visitReminder = isVisitReminder(clean);
    const skipSkills = visitReminder;

    // 1. 能力缺口：还不会的事，先向技能商店找办法
    const gap = skipSkills ? null : this.skills.findGap(agent, clean);
    if (gap) {
      const reason = `主人提到「${gap.matchedText || gap.skill.name}」，我还不会。`;
      const proposal = this.skills.requestSkill(agent, gap.skill.id, reason);
      if (proposal && proposal.status === 'approved') {
        // 低风险技能自动学会后直接把这一问答完，不要只回报「学会了」让主人再问一遍
        const result = await this._executeSkill(agent, gap.skill, clean, options);
        if (result && result.pendingApproval) {
          return this._reply(agent, result.text, { learnedSkill: gap.skill, trustRequest: result.trustRequest || null });
        }
        const reply = result.ok === false
          ? `我顺手学会了「${gap.skill.name}」，不过刚才试的时候没成功：${result.text}`
          : `我顺手学会了「${gap.skill.name}」，先帮你用了一下：${result.text}`;
        return this._reply(agent, reply, { learnedSkill: gap.skill, usedSkill: gap.skill, proposal });
      }
      if (proposal) {
        const reply = `我还不会「${gap.skill.name}」。我在技能商店看到了它，需要你同意（权限：${gap.skill.permissions.join('、')}）。要让我学吗？`;
        return this._reply(agent, reply, { proposal });
      }
    }

    // 2. 已经学会的技能：只在主人明确请求时使用，直接回答结果，不反复播报「我学会了」
    const installed = skipSkills ? null : this.skills.matchInstalled(agent, clean);
    if (installed) {
      const result = await this._executeSkill(agent, installed, clean, options);
      if (result && result.pendingApproval) {
        return this._reply(agent, result.text, { trustRequest: result.trustRequest || null });
      }
      return this._reply(agent, result.text, { usedSkill: installed });
    }

    // 3. 普通聊天：交给模型生成回复（云端用真实模型；MockProvider 只用于本地测试）
    // 主人画像印象：自我介绍、问「你了解我什么」或每 4 条主人消息更新一次；失败不影响聊天。
    const ownerChatCount = countOwnerChats(agent);
    const asksAboutOwner = isOwnerProfileQuestion(clean);
    const ownerProfileIsManual = agent?.memory?.ownerProfile?.source === 'user';
    const shouldExtractOwnerProfile = !ownerProfileIsManual && typeof this.provider.extractOwnerProfile === 'function' && (
      asksAboutOwner
      || addedOwnerFacts.length > 0
      || (ownerChatCount >= 4 && ownerChatCount % 4 === 0)
    );
    const profilePromise = shouldExtractOwnerProfile
      ? Promise.resolve()
          .then(() => {
            // 清空过记忆后只从之后的新聊天里重新整理；私密记忆相关的原话不送给画像整理器
            const recentOwnerChats = collectRecentOwnerChats(agent, {
              max: 12,
              since: agent?.memory?.ownerProfileResetAt || '',
              afterChatCount: agent?.memory?.ownerProfileResetChatCount || 0,
              excludeTexts: collectOwnerExcludedChatTexts(agent),
            });
            return this.provider.extractOwnerProfile({ agent, recentOwnerChats });
          })
          .then((profile) => {
            if (profile) saveOwnerProfile(agent, profile);
            return profile;
          })
          .catch((err) => {
            console.warn('owner profile extractor failed:', err && err.message ? err.message : err);
            return null;
          })
      : Promise.resolve(null);
    if (asksAboutOwner && shouldExtractOwnerProfile) {
      // 主人正在问「你了解我什么 / 我是什么样的人」时，先等画像更新完再回复
      await profilePromise;
    }

    // 语义判断统一交给模型层：完整本轮消息、最近对话（含系统回执）、记忆、客户端环境与订单能力一次传入。
    // 模型返回 { reply, actions }；服务端只做动作白名单校验、原文落地、写库/回执与回退，不在模型前拆分语义。
    const chatPromise = Promise.resolve()
      .then(() => this.provider.chatOwner({
        agent,
        text: clean,
        history,
        memories,
        feedbackSaved: recentFeedbackSaved,
        clientContext: options.clientContext || null,
        orderRuntime: options.orderRuntime || null,
      }))
      .then(
        (value) => ({ ok: true, value }),
        (err) => ({ ok: false, err }),
      );
    const [chatOutcome] = await Promise.all([chatPromise, profilePromise]);

    if (chatOutcome.ok) {
      const outcome = normalizeOwnerChatResult(chatOutcome.value);
      const plan = normalizeModelActions(outcome.actions, { text: clean, history });
      let reply = clipChars(outcome.reply || '', 400);
      let feedbackSaved = false;

      if (plan.feedback) {
        feedbackSaved = await this._saveFeedback(plan.feedback, options);
      }
      if (!reply) {
        if (feedbackSaved) reply = FEEDBACK_ALREADY_SAVED_REPLY;
        else if (plan.askDetail) reply = FEEDBACK_ASK_DETAIL_REPLY;
        else reply = '嗯嗯，我在听。';
      }

      let orderOutcome = null;
      if (plan.order && typeof options.onOrderIntent === 'function') {
        try {
          orderOutcome = await options.onOrderIntent(plan.order);
          if (orderOutcome && (orderOutcome.status === 'provider_not_configured' || orderOutcome.status === 'provider_not_ready') && orderOutcome.message) {
            reply = orderOutcome.message;
          }
        } catch (err) {
          console.error('order intent handling failed:', err && err.message ? err.message : err);
          orderOutcome = { status: 'error', configured: false, message: '订单入口暂时有点问题，等会儿再试试。' };
          reply = orderOutcome.message;
        }
      }

      const feedbackAlreadyConfirmed = recentFeedbackSaved || feedbackSaved;
      if (feedbackAlreadyConfirmed && contradictsSavedFeedbackReply(reply)) {
        reply = FEEDBACK_CONFIRMED_REPLY;
      }
      const result = this._reply(agent, reply);
      if (orderOutcome) result.orderIntent = orderOutcome;
      return this._attachFeedbackReceipt(result, feedbackSaved);
    }

    // 上游错误细节只进服务端日志，不返回给客户端
    const err = chatOutcome.err;
    console.error('chatOwner failed:', err && err.message ? err.message : err);
    const reply = '我刚刚有点走神，等会儿再陪你聊好不好？';
    return this._attachFeedbackReceipt(this._reply(agent, reply, { error: true }), false);
  }

  async _executeSkill(agent, skill, text, options = {}) {
    if (options && typeof options.executeSkill === 'function') {
      return options.executeSkill({ agent, skill, text });
    }
    return this.skills.execute(agent, skill.id, text);
  }

  async _saveFeedback(intent, options = {}) {
    if (!intent || intent.kind !== 'feedback' || !options || typeof options.onFeedback !== 'function') return false;
    try {
      const outcome = await options.onFeedback({ content: intent.content, type: intent.type });
      return Boolean(outcome && outcome.ok !== false);
    } catch (err) {
      // 反馈写入失败只记日志，不阻断正常聊天，也不在回复里说已反馈
      console.error('feedback auto-save failed:', err && err.message ? err.message : err);
      return false;
    }
  }

  _attachFeedbackReceipt(result, saved) {
    if (!saved) return result;
    const receipt = this._pushSystem(FEEDBACK_SAVED_RECEIPT, { kind: 'feedback_receipt' });
    return { ...result, feedbackSaved: true, feedbackReceipt: receipt };
  }

  _pushSystem(text, extra = {}) {
    const item = {
      id: newId('msg'),
      role: 'system',
      text,
      ts: new Date().toISOString(),
      ...extra,
    };
    this.chatLog.push(item);
    if (this.chatLog.length > 200) this.chatLog.splice(0, this.chatLog.length - 200);
    return item;
  }

  _push(agent, role, text) {
    const item = { id: newId('msg'), role, text, ts: new Date().toISOString() };
    this.chatLog.push(item);
    if (this.chatLog.length > 200) this.chatLog.splice(0, this.chatLog.length - 200);
    addPersonalMemory(agent, { role, kind: 'chat', text });
    return item;
  }

  _reply(agent, text, extra = {}) {
    const raw = String(text ?? '');
    const category = moderationCategory(raw);
    if (category) {
      this.journal.append(
        'moderation.blocked',
        { scope: 'chat_reply', category, agentId: agent.id },
        { agentId: agent.id, scope: 'home' },
      );
    }
    const safeText = moderateOutput(raw, '这个话题我不太方便接，我们换个话题吧。', LIMITS.AI_REPLY_MAX_CHARS);
    const item = this._push(agent, 'pet', safeText);
    this.journal.append('chat.pet', { agentId: agent.id, text: safeText, ...extra }, { agentId: agent.id, scope: 'home' });
    return { reply: safeText, message: item, ...extra };
  }
}
