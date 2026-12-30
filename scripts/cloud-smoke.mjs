/**
 * 云端公网冒烟测试：通过 Chrome DevTools Protocol 验证 Cloudflare Pages 上的真实模型版本。
 * 用法：APP_URL=https://ai-pet-social.pages.dev/ SMOKE_INVITE_CODE=... node scripts/cloud-smoke.mjs [debugPort] [outDir]
 */
import fs from 'node:fs';
import path from 'node:path';

const port = Number(process.argv[2] || 9225);
const outDir = process.argv[3] || path.resolve('data', 'screenshots-cloud');
const base = process.env.APP_URL || 'https://ai-pet-social.pages.dev/';
const invite = process.env.SMOKE_INVITE_CODE || '';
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
async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await evaluate(fn);
    if (ok) return ok;
    await sleep(600);
  }
  throw new Error('等待超时：' + label);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 2, mobile: true });
await send('Page.navigate', { url: base });
await sleep(2500);

const authVisible = await evaluate(`!document.querySelector('#authScreen').hidden`);
console.log('auth-visible:', authVisible);
if (!authVisible) throw new Error('未登录时没有看到登录页');
await shot('00-auth-login');

const smokeUser = 'cloudsmoke_' + Date.now().toString(36);
const smokePass = 'smoke123456';
await evaluate(`(function(){
  document.querySelector('.auth-tab[data-authmode="register"]').click();
  var u = document.querySelector('#authUsername');
  u.value = ${JSON.stringify(smokeUser)};
  u.dispatchEvent(new Event('input', { bubbles: true }));
  var p = document.querySelector('#authPassword');
  p.value = ${JSON.stringify(smokePass)};
  p.dispatchEvent(new Event('input', { bubbles: true }));
  var inv = document.querySelector('#authInviteCode');
  inv.value = ${JSON.stringify(invite)};
  inv.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#authForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  return true;
})()`);
await waitFor(`!document.querySelector('#onboarding').hidden`, 15000, '注册后进入 onboarding');
console.log('onboarding-visible: true');
await shot('00-onboarding-step1');

await evaluate(`(function(){
  var input = document.querySelector('#obName');
  input.value = '云团';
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
await waitFor(`document.querySelector('#onboarding').hidden && document.querySelector('#ownerName')?.textContent === '云团'`, 10000, 'onboarding 完成');
await waitFor(`document.querySelector('#connText')?.textContent === '已连接'`, 10000, '云端轮询连接');
const home = await evaluate(`({ title: document.title, owner: document.querySelector('#ownerName')?.textContent, conn: document.querySelector('#connText')?.textContent, roomName: document.querySelector('#roomName')?.textContent, skills: document.querySelectorAll('#skillStrip .skill-pill').length })`);
console.log('home:', JSON.stringify(home));
await shot('01-home');

await evaluate(`document.querySelector('[data-go="room"]').click()`);
await sleep(500);
const room = await evaluate(`({ activeView: document.querySelector('.view.active')?.dataset.view, roomName: document.querySelector('#roomName')?.textContent })`);
console.log('room:', JSON.stringify(room));
await shot('02-room');

// 让阿茶来串门：云端 /visit 会等整场对话结束后返回，期间通过 /api/events 轮询直播
await evaluate(`document.querySelector('#inviteBtn').click()`);
await sleep(1200);
const watching = await evaluate(`({ activeView: document.querySelector('.view.active')?.dataset.view, badge: document.querySelector('#watchLiveBadge')?.textContent, msgs: document.querySelectorAll('#watchFeed .wmsg').length })`);
console.log('watching-start:', JSON.stringify(watching));
await shot('03-watch-live');

await waitFor(`document.querySelector('#watchSummary') && !document.querySelector('#watchSummary').hidden`, 75000, '串门摘要生成');
await sleep(800);
const done = await evaluate(`({ badge: document.querySelector('#watchLiveBadge')?.textContent, bubbles: document.querySelectorAll('#watchFeed .wmsg.msg').length, sys: document.querySelectorAll('#watchFeed .wmsg.sys').length, summaryTitle: document.querySelector('#watchSummary h3')?.textContent, summaryText: document.querySelector('#watchSummary')?.textContent.slice(0, 120) })`);
console.log('after-chat:', JSON.stringify(done));
await shot('04-watch-summary');

// 回首页问天气：自动学习查天气技能
await evaluate(`document.querySelector('.tab[data-go="home"]').click()`);
await sleep(300);
await evaluate(`(function(){ var name = document.querySelector('#ownerName').textContent; var i=document.querySelector('#chatInput'); i.value=name+'，今天成都天气怎么样？'; document.querySelector('#chatForm').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true})); return true; })()`);
await waitFor(`document.querySelectorAll('#skillStrip .skill-pill').length > ${home.skills}`, 10000, '技能学习');
const afterAsk = await evaluate(`({ chatCount: document.querySelectorAll('#chatList .msg').length, lastBubble: document.querySelector('#chatList .msg:last-child .bubble')?.textContent, skillPills: document.querySelectorAll('#skillStrip .skill-pill').length })`);
console.log('after-ask:', JSON.stringify(afterAsk));
await sleep(400);
await shot('05-home-skills');

console.log('errors:', JSON.stringify(errors));
ws.close();
if (errors.length) process.exitCode = 1;
