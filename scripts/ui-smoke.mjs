/**
 * 浏览器冒烟测试：通过 Chrome DevTools Protocol 打开本地 MVP，
 * 依次验证 首页 → 房间 → 旁观台 → 串门聊天 → 摘要，并保存截图。
 * 用法：node scripts/ui-smoke.mjs [debugPort] [outDir]
 */
import fs from 'node:fs';
import path from 'node:path';

const port = Number(process.argv[2] || 9223);
const outDir = process.argv[3] || path.resolve('data', 'screenshots');
const base = process.env.APP_URL || 'http://127.0.0.1:8787/';
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const page = targets.find((t) => t.type === 'page');
if (!page) throw new Error('没有找到可用的浏览器页面');

const ws = new WebSocket(page.webSocketDebuggerUrl);
const pending = new Map();
const errors = [];
let nextId = 0;

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
    return;
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push('PAGE_EXCEPTION: ' + (msg.params.exceptionDetails?.text || 'unknown'));
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push('CONSOLE_ERROR: ' + msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
  }
});

await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

function send(method, params = {}) {
  const id = ++nextId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error('evaluate 失败: ' + res.exceptionDetails.text);
  return res.result.value;
}

async function shot(name) {
  const res = await send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(outDir, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
  console.log('screenshot:', file);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: 430,
  height: 900,
  deviceScaleFactor: 2,
  mobile: true,
});

await send('Page.navigate', { url: base });
await sleep(1800);

// 未登录先看到登录/注册页
const authVisible = await evaluate(`!document.querySelector('#authScreen').hidden`);
console.log('auth-visible:', authVisible);
if (!authVisible) throw new Error('未登录时没有看到登录页');
await shot('00-auth-login');

// 注册一个新测试账号（每次跑用不同用户名，避免重复注册）
const smokeUser = 'smoke_' + Date.now().toString(36);
const smokePass = 'smoke123456';
const smokeInvite = process.env.SMOKE_INVITE_CODE || '';
await evaluate(`(function(){
  document.querySelector('.auth-tab[data-authmode="register"]').click();
  var u = document.querySelector('#authUsername');
  u.value = ${JSON.stringify(smokeUser)};
  u.dispatchEvent(new Event('input', { bubbles: true }));
  var p = document.querySelector('#authPassword');
  p.value = ${JSON.stringify(smokePass)};
  p.dispatchEvent(new Event('input', { bubbles: true }));
  var inv = document.querySelector('#authInviteCode');
  inv.value = ${JSON.stringify(smokeInvite)};
  inv.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#authForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  return true;
})()`);
await sleep(1600);

// 新用户注册后：必须看到 onboarding，而不是直接进入主界面
const onboardingVisible = await evaluate(`!document.querySelector('#onboarding').hidden`);
console.log('onboarding-visible:', onboardingVisible);
if (!onboardingVisible) {
  const authErr = await evaluate(`document.querySelector('#authError')?.textContent || ''`);
  throw new Error('新用户未看到 onboarding，注册错误：' + authErr);
}
await shot('00-onboarding-step1');

await evaluate(`(function(){
  var input = document.querySelector('#obName');
  input.value = '团子';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('.ob-avatar[data-avatar="🐱"]').click();
  document.querySelector('#obNext1').click();
  return true;
})()`);
await sleep(300);
await evaluate(`(function(){
  document.querySelector('.ob-option[data-personality="curious"]').click();
  document.querySelector('#obNext2').click();
  return true;
})()`);
await sleep(300);
await evaluate(`document.querySelector('.ob-theme[data-theme="study"]').click()`);
await sleep(200);
await shot('00-onboarding-step3');
await evaluate(`document.querySelector('#obFinish').click()`);
await sleep(900);

const home = await evaluate(`({
  title: document.title,
  onboardedHidden: document.querySelector('#onboarding').hidden,
  owner: document.querySelector('#ownerName')?.textContent,
  petEmoji: document.querySelector('#petEmoji')?.textContent,
  avatar: document.querySelector('#obPreviewAvatar')?.textContent,
  conn: document.querySelector('#connText')?.textContent,
  skills: document.querySelectorAll('#skillStrip .skill-pill').length,
  activeView: document.querySelector('.view.active')?.dataset.view,
  roomName: document.querySelector('#roomName')?.textContent
})`);
console.log('home:', JSON.stringify(home));
if (!home.onboardedHidden || home.owner !== '团子') throw new Error('onboarding 完成后首页状态不正确');
await shot('01-home');

await evaluate(`document.querySelector('[data-go="room"]').click()`);
await sleep(500);
const room = await evaluate(`({
  activeView: document.querySelector('.view.active')?.dataset.view,
  roomName: document.querySelector('#roomName')?.textContent,
  members: document.querySelectorAll('#roomMembers .member').length,
  notes: document.querySelector('#roomNotes')?.textContent.slice(0, 40)
})`);
console.log('room:', JSON.stringify(room));
await shot('02-room');

// 让阿茶来串门，自动跳到旁观台
await evaluate(`document.querySelector('#inviteBtn').click()`);
await sleep(1900);
const watching = await evaluate(`({
  activeView: document.querySelector('.view.active')?.dataset.view,
  badge: document.querySelector('#watchLiveBadge')?.textContent,
  msgs: document.querySelectorAll('#watchFeed .wmsg').length,
  hasTyping: !!document.querySelector('#watchTyping')
})`);
console.log('watching:', JSON.stringify(watching));
await shot('03-watch-live');

await sleep(5200);
await evaluate(`var wv = document.querySelector('[data-view="watch"]'); if (wv) wv.scrollTop = wv.scrollHeight; false`);
await sleep(300);
const done = await evaluate(`({
  badge: document.querySelector('#watchLiveBadge')?.textContent,
  bubbles: document.querySelectorAll('#watchFeed .wmsg.msg').length,
  sys: document.querySelectorAll('#watchFeed .wmsg.sys').length,
  summaryHidden: document.querySelector('#watchSummary')?.hidden,
  summaryTitle: document.querySelector('#watchSummary h3')?.textContent,
  summaryText: document.querySelector('#watchSummary')?.textContent.slice(0, 80)
})`);
console.log('after-chat:', JSON.stringify(done));
await shot('04-watch-summary');

// 回首页，测试"问天气" → 学技能 → 再问会使用
await evaluate(`document.querySelector('.tab[data-go="home"]').click()`);
await sleep(300);
await evaluate(`(function(){ var name = document.querySelector('#ownerName').textContent; var i=document.querySelector('#chatInput'); i.value=name+'，今天成都天气怎么样？'; document.querySelector('#chatForm').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true})); return true; })()`);
await sleep(1200);
const afterAsk = await evaluate(`({
  chatCount: document.querySelectorAll('#chatList .msg').length,
  lastBubble: document.querySelector('#chatList .msg:last-child .bubble')?.textContent,
  skillPills: document.querySelectorAll('#skillStrip .skill-pill').length
})`);
console.log('after-ask:', JSON.stringify(afterAsk));
await evaluate(`var c = document.querySelector('#chatList'); if (c) c.scrollTop = c.scrollHeight; var v = document.querySelector('[data-view="home"]'); if (v) v.scrollTop = 420; false`);
await sleep(250);
await shot('05-home-skills');

console.log('errors:', JSON.stringify(errors));
ws.close();
if (errors.length) process.exitCode = 1;
