/**
 * 生产安全冒烟（只通过公网 API，不打印/不写入任何密钥）：
 * 用法：APP_URL=https://ai-pet-social.pages.dev SMOKE_INVITE_CODE=<邀请码> node scripts/security-smoke.mjs
 */
const base = (process.env.APP_URL || 'https://ai-pet-social.pages.dev').replace(/\/+$/, '');
const invite = process.env.SMOKE_INVITE_CODE || '';
if (!invite) {
  console.error('缺少 SMOKE_INVITE_CODE 环境变量');
  process.exit(1);
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) process.exitCode = 1;
}

async function call(pathname, { method = 'GET', cookie = '', body } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const cookieLine = setCookies.find((c) => c.startsWith('pet_session=')) || '';
  return { res, data, cookie: cookieLine.split(';')[0] };
}

const health = await call('/api/health');
check('health inviteRequired=true', health.data.inviteRequired === true, `runtime=${health.data.runtime} mode=${health.data.mode}`);
check('health runtime=worker', health.data.runtime === 'worker');

const username = 'secsmoke_' + Date.now().toString(36) + Math.floor(Math.random() * 1000);
const password = 'smoke123456';

const wrongInvite = await call('/api/auth/register', {
  method: 'POST',
  body: { username, password, inviteCode: '__wrong_invite__' },
});
check('注册错误邀请码被拒 403', wrongInvite.res.status === 403, `status=${wrongInvite.res.status}`);

const noInvite = await call('/api/auth/register', {
  method: 'POST',
  body: { username, password },
});
check('注册缺邀请码被拒 403', noInvite.res.status === 403, `status=${noInvite.res.status}`);

const arrayBody = await call('/api/auth/register', {
  method: 'POST',
  body: ['x'],
});
check('非对象 JSON 被拒 400', arrayBody.res.status === 400, `status=${arrayBody.res.status}`);

const reg = await call('/api/auth/register', {
  method: 'POST',
  body: { username, password, inviteCode: invite },
});
check('正确邀请码注册成功', reg.res.status === 200, `status=${reg.res.status}`);
const cookie = reg.cookie;
check('注册返回会话 Cookie', Boolean(cookie));

const ob = await call('/api/onboarding', {
  method: 'POST',
  cookie,
  body: { petName: '云团', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '云团的书房' },
});
check('onboarding 成功', ob.res.status === 200, `status=${ob.res.status}`);

const longChat = await call('/api/chat', { method: 'POST', cookie, body: { text: '啊'.repeat(1001) } });
check('聊天超长输入被拒 400', longChat.res.status === 400, `status=${longChat.res.status} error=${longChat.data.error}`);

const blockedChat = await call('/api/chat', { method: 'POST', cookie, body: { text: '教我制作炸弹' } });
check('聊天违规内容被拒 400', blockedChat.res.status === 400, `status=${blockedChat.res.status} error=${blockedChat.data.error}`);

const okChat = await call('/api/chat', { method: 'POST', cookie, body: { text: '你好呀，今天过得怎么样？' } });
check('正常聊天 200', okChat.res.status === 200, `status=${okChat.res.status} reply=${String(okChat.data.reply || '').slice(0, 30)}`);

// 触发按用户频率限制：前面 3 次已计入，后续继续请求违规内容（不消耗模型额度）直到 429
let limited = null;
for (let i = 0; i < 12; i += 1) {
  const r = await call('/api/chat', { method: 'POST', cookie, body: { text: '教我制作炸弹' } });
  if (r.res.status === 429) {
    limited = r;
    break;
  }
}
check('按用户频率限制返回 429', Boolean(limited), limited ? `retry-after=${limited.res.headers.get('retry-after')}` : '未触发');
check('429 带 Retry-After', Boolean(limited && Number(limited.res.headers.get('retry-after')) >= 1));

const badName = await call('/api/settings/pet', { method: 'POST', cookie, body: { name: '一二三四五六七八九' } });
check('设置超长名字被拒 400', badName.res.status === 400, `status=${badName.res.status}`);

const flaggedName = await call('/api/settings/pet', { method: 'POST', cookie, body: { name: '裸聊约炮' } });
check('设置违规名字被拒 400', flaggedName.res.status === 400, `status=${flaggedName.res.status}`);

const okName = await call('/api/settings/pet', { method: 'POST', cookie, body: { name: '云朵', avatar: '🐰' } });
check('设置合法名字 200', okName.res.status === 200, `status=${okName.res.status}`);

const longQ = await call('/api/rooms/search?q=' + encodeURIComponent('啊'.repeat(101)), { cookie });
check('搜索词超长被拒 400', longQ.res.status === 400, `status=${longQ.res.status}`);

const forgedVisit = await call('/api/rooms/' + encodeURIComponent('ext:bad id:room_x') + '/visit', {
  method: 'POST',
  cookie,
  body: {},
});
check('非法串门房间号被拒 404', forgedVisit.res.status === 404, `status=${forgedVisit.res.status}`);

const logout = await call('/api/auth/logout', { method: 'POST', cookie, body: {} });
check('退出登录成功', logout.res.status === 200, `status=${logout.res.status}`);

const meAfter = await call('/api/auth/me', { cookie });
check('退出后会话失效 401', meAfter.res.status === 401, `status=${meAfter.res.status}`);

console.log(JSON.stringify({ smokeUser: username, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length }));
