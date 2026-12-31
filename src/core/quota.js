/**
 * 每日额度解析入口。
 * 目前内测阶段保持全局默认额度；邀请关系已经落在 invite_codes / invite_bindings，
 * 后续需要按邀请人、邀请批次或单用户调整额度时，在这里统一叠加规则即可。
 */
export function defaultDailyQuota(env = {}) {
  const chatRaw = Number(env && env.CHAT_DAILY_LIMIT);
  const roomRaw = Number(env && env.ROOM_DAILY_LIMIT);
  const chatCount = Number.isFinite(chatRaw) && chatRaw >= 1 ? Math.floor(chatRaw) : 80;
  const roomTurns = Number.isFinite(roomRaw) && roomRaw >= 1 ? Math.floor(roomRaw) : 12;
  return { chatCount, roomTurns };
}

export function resolveDailyQuota(env = {}, _context = {}) {
  return defaultDailyQuota(env);
}
