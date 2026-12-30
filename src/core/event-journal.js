/**
 * 追加式事件日志（append-only journal）。
 * 房间里的每个动作、每条 AI 发言都作为事件写入这里，
 * 旁观台直播、回放、审计、摘要都从这份日志派生。
 */
export class EventJournal {
  constructor({ events = [], seq = 0 } = {}) {
    this.events = [...events];
    this.seq = Number(seq) || 0;
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  append(type, payload = {}, meta = {}) {
    const event = {
      seq: ++this.seq,
      ts: new Date().toISOString(),
      type,
      ...meta,
      payload,
    };
    this.events.push(event);
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // 单个订阅者出错不能影响主流程
      }
    }
    return event;
  }

  since(seq = 0) {
    return this.events.filter((e) => e.seq > Number(seq || 0));
  }

  recent(limit = 200) {
    return this.events.slice(-limit);
  }

  toJSON() {
    return { seq: this.seq, events: this.events };
  }
}
