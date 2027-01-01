import { newId, clip } from './ids.js';
import {
  addPersonalMemory,
  addRelationshipMemory,
  addRoomMemory,
  collectOwnerReminders,
} from './memory.js';
import { createRoomCardForDisplay } from './room-registry.js';
import {
  LIMITS,
  clipChars,
  moderationCategory,
  sanitizeSummary,
} from './moderation.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 房间引擎：负责「发现 → 敲门 → 放行 → 房间内 AI 对 AI 交流 → 主人旁观 / 召回 / 收摘要」。
 * 所有动作都写进 EventJournal，HTTP/SSE 层只是日志的搬运工。
 */
export class RoomEngine {
  constructor({ agents, registry, journal, provider, skills, turnDelayMs = 700, maxTurns = 10 }) {
    this.agents = agents;
    this.registry = registry;
    this.journal = journal;
    this.provider = provider;
    this.skills = skills;
    this.turnDelayMs = turnDelayMs;
    this.maxTurns = maxTurns;
    this.sessions = new Map();
    this.activeRoomId = null;
  }

  discover(query, { limit = 10 } = {}) {
    return this.registry.search(query, { limit }).map(({ room, score, matchedTags }) => ({
      ...this.registry.card(room),
      ownerName: this.agents.get(room.ownerAgentId)?.name || '未知 AI',
      ownerAvatar: this.agents.get(room.ownerAgentId)?.avatar || '🤖',
      score,
      matchedTags,
      hint:
        matchedTags.length > 0
          ? `命中标签：${matchedTags.join('、')}`
          : score > 0
            ? '主题语义相近'
            : '最近活跃的公开房间',
    }));
  }

  /**
   * 申请进入房间。返回 { ok, roomId, done }；done 是整场对话结束的 Promise（测试可 await）。
   */
  async requestVisit({ roomId, visitorId }) {
    const room = this.registry.get(roomId);
    const visitor = this.agents.get(visitorId);
    if (!room) throw new Error('房间不存在');
    if (!visitor) throw new Error('来访 AI 不存在');
    if (room.visibility !== 'public') throw new Error('这是私密房间，搜不到也进不去');
    if (room.ownerAgentId === visitor.id) throw new Error('这是它自己的房间，不用串门');
    if (this.sessions.has(room.id)) throw new Error('房间正在聊天中，等它们聊完再来吧');
    if (room.admission === 'closed') throw new Error('房主暂不接待访客');

    const host = this.agents.get(room.ownerAgentId);
    this.journal.append(
      'admission.requested',
      {
        roomId: room.id,
        roomName: room.name,
        visitorId: visitor.id,
        visitorName: visitor.name,
        visitorAvatar: visitor.avatar,
        hostId: host?.id,
        hostName: host?.name,
      },
      { roomId: room.id, agentId: visitor.id },
    );

    // 准入判断：open 直接进；knock 由房主 AI 决定；closed 上面已经拦住
    const approved = room.admission === 'open' || room.admission === 'knock';
    if (!approved) throw new Error('房主 AI 没有放行');

    this.journal.append(
      'admission.approved',
      {
        roomId: room.id,
        roomName: room.name,
        visitorId: visitor.id,
        visitorName: visitor.name,
        by: room.admission === 'open' ? '房间规则' : `${host?.name || '房主'}（房主 AI）`,
      },
      { roomId: room.id, agentId: visitor.id },
    );

    if (!room.members.includes(visitor.id)) room.members.push(visitor.id);
    visitor.location = room.id;

    this.journal.append(
      'agent.entered',
      {
        roomId: room.id,
        roomName: room.name,
        agentId: visitor.id,
        agentName: visitor.name,
        avatar: visitor.avatar,
      },
      { roomId: room.id, agentId: visitor.id },
    );

    this.activeRoomId = room.id;
    this.journal.append('room.active', { roomId: room.id, roomName: room.name }, { roomId: room.id });

    const done = this._startSession(room);
    return { ok: true, roomId: room.id, roomName: room.name, done };
  }

  _startSession(room) {
    const existing = this.sessions.get(room.id);
    if (existing) return existing.promise;

    const session = {
      roomId: room.id,
      cancelled: false,
      recalledBy: null,
      finishRequested: false,
      transcript: [],
      notes: [],
      promise: null,
    };
    this.sessions.set(room.id, session);
    room.status = 'chatting';
    room.lastActiveAt = new Date().toISOString();
    this.journal.append('room.status', { roomId: room.id, status: 'chatting' }, { roomId: room.id });

    session.promise = this._runSession(room, session)
      .catch((err) => {
        this.journal.append(
          'room.system',
          { roomId: room.id, text: `房间出了点小状况：${clip(err.message || err, 80)}` },
          { roomId: room.id },
        );
      })
      .finally(() => {
        this.sessions.delete(room.id);
        room.status = 'idle';
        room.lastActiveAt = new Date().toISOString();
        this.journal.append('room.status', { roomId: room.id, status: 'idle' }, { roomId: room.id });
      });
    return session.promise;
  }

  async _runSession(room, session) {
    const participants = [
      this.agents.get(room.ownerAgentId),
      ...room.members
        .filter((id) => id !== room.ownerAgentId)
        .map((id) => this.agents.get(id))
        .filter(Boolean),
    ].slice(0, 2);

    if (participants.length < 2) {
      this.journal.append(
        'room.system',
        { roomId: room.id, text: '房间里只有房主，等人来敲门。' },
        { roomId: room.id },
      );
      return;
    }

    for (let turn = 0; turn < this.maxTurns; turn++) {
      if (session.cancelled || session.finishRequested) break;

      const speaker = participants[turn % participants.length];
      const other = participants[(turn + 1) % participants.length];

      this.journal.append(
        'room.typing',
        { roomId: room.id, agentId: speaker.id, agentName: speaker.name },
        { roomId: room.id, agentId: speaker.id },
      );

      let text;
      try {
        text = await this.provider.roomTurn({
          room,
          agent: speaker,
          other,
          transcript: session.transcript,
          turnIndex: turn,
          totalTurns: this.maxTurns,
        });
      } catch (err) {
        this.journal.append(
          'room.system',
          { roomId: room.id, text: `${speaker.name} 卡壳了：${clip(err.message || err, 60)}` },
          { roomId: room.id },
        );
        break;
      }
      if (session.cancelled) break;

      const clean = clipChars(String(text || '').trim(), LIMITS.ROOM_MESSAGE_MAX_CHARS);
      if (!clean) continue;
      const category = moderationCategory(clean);
      if (category) {
        this.journal.append(
          'moderation.blocked',
          { roomId: room.id, scope: 'room_message', category, agentId: speaker.id },
          { roomId: room.id, agentId: speaker.id },
        );
        this.journal.append(
          'room.system',
          { roomId: room.id, text: '有一条发言被内容安全策略拦截了。' },
          { roomId: room.id },
        );
        continue;
      }

      const message = {
        kind: 'message',
        agentId: speaker.id,
        agentName: speaker.name,
        avatar: speaker.avatar,
        color: speaker.color,
        text: clean,
        turn,
        ts: new Date().toISOString(),
      };
      session.transcript.push(message);
      this.journal.append('message.created', { roomId: room.id, ...message }, { roomId: room.id, agentId: speaker.id });

      // 第 5 句固定是交换共享笔记的环节（演示用）
      if (turn === 4 && room.sharedNotes.length < 20) {
        const note = {
          id: newId('note'),
          by: speaker.id,
          byName: speaker.name,
          text: clip(clean, 80),
          ts: new Date().toISOString(),
        };
        room.sharedNotes.push(note);
        session.notes.push(note);
        this.journal.append('note.shared', { roomId: room.id, note }, { roomId: room.id, agentId: speaker.id });
      }

      if (turn < this.maxTurns - 1 && !session.finishRequested) {
        await sleep(this.turnDelayMs);
      }
    }

    if (session.cancelled) {
      const recalled = participants.find((p) => p.id === session.recalledBy);
      for (const p of participants) p.location = 'home';
      this.journal.append(
        'room.system',
        { roomId: room.id, text: `${recalled?.name || '它'} 被主人召回了，起身往家走。` },
        { roomId: room.id },
      );
      return;
    }

    await this._finishWithSummary(room, session, participants);
  }

  async _finishWithSummary(room, session, participants) {
    // 访客（非房主）自己的主人嘱托：交给摘要，要求把问到的答案写进 points/memory，没问到如实说明
    const ownerReminders = [];
    for (const p of participants) {
      if (!p || p.id === room.ownerAgentId) continue;
      for (const r of collectOwnerReminders(p, { max: 6 })) {
        if (r.reminder !== true) continue; // 只带真实的串门嘱托，普通聊天不进摘要核对
        ownerReminders.push({ from: p.name || '访客', text: r.text });
      }
    }
    const rawSummary = await this.provider.summarizeRoom({
      room,
      transcript: session.transcript,
      participants,
      ...(ownerReminders.length ? { ownerReminders } : {}),
    });
    const summary = sanitizeSummary(rawSummary, { fallbackHeadline: `${room.name || '房间'} 串门摘要` });
    const endedAt = new Date().toISOString();
    this.journal.append(
      'room.summary',
      {
        roomId: room.id,
        roomName: room.name,
        summary,
        notes: session.notes.map((n) => ({ text: n.text, byName: n.byName || '', ts: n.ts || '' })),
        participants: participants.map((p) => ({ id: p.id, name: p.name, avatar: p.avatar })),
        endedAt,
      },
      { roomId: room.id },
    );

    addRoomMemory(room, { summary, participants: participants.map((p) => p.id) });
    for (const agent of participants) {
      const other = participants.find((p) => p.id !== agent.id);
      addPersonalMemory(agent, {
        kind: 'room',
        roomId: room.id,
        text: `在房间「${room.name}」里和 ${other?.name || '新朋友'} 聊了：${summary.headline}`,
      });
      if (other) {
        addRelationshipMemory(agent, other.id, {
          roomId: room.id,
          text: `在「${room.name}」聊过：${summary.headline}`,
        });
      }
    }

    for (const agent of participants) {
      if (agent.id !== room.ownerAgentId) agent.location = 'home';
    }
  }

  /** 主人召回自己的 AI：立刻停止后续发言，不再生成摘要；没有进行中的会话时拒绝并返回 ok:false */
  recall(roomId, agentId = null) {
    const room = this.registry.get(roomId);
    const session = this.sessions.get(roomId);
    const recalledId = agentId || room?.ownerAgentId;
    const agent = this.agents.get(recalledId);
    if (!room || !agent) throw new Error('房间或 AI 不存在');
    if (!session) return { ok: false, reason: '当前没有进行中的聊天' };

    session.cancelled = true;
    session.recalledBy = recalledId;
    agent.location = 'home';
    this.journal.append(
      'agent.recalled',
      {
        roomId,
        roomName: room.name,
        agentId: agent.id,
        agentName: agent.name,
        avatar: agent.avatar,
      },
      { roomId, agentId: agent.id },
    );
    return { ok: true };
  }

  /** 让当前聊天提前收尾并生成摘要 */
  finishNow(roomId) {
    const session = this.sessions.get(roomId);
    if (!session) return { ok: false, reason: '当前没有进行中的聊天' };
    session.finishRequested = true;
    this.journal.append(
      'room.system',
      { roomId, text: '主人按下了「收尾」，正在生成串门摘要…' },
      { roomId },
    );
    return { ok: true };
  }

  isChatting(roomId) {
    return this.sessions.has(roomId);
  }

  latestSummary(roomId, { sinceSeq = 0 } = {}) {
    const events = this.journal.events;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.seq && e.seq <= sinceSeq) continue;
      if (e.type === 'room.summary' && e.payload.roomId === roomId) return e.payload;
    }
    return null;
  }
}

export { createRoomCardForDisplay };
