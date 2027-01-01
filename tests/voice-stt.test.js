import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import {
  VOICE_MAX_AUDIO_BYTES,
  VOICE_STT_MODEL,
  normalizeVoiceAudio,
  normalizeVoiceTranscript,
  transcribeVoiceAudio,
  voiceInputAvailable,
} from '../src/core/voice-stt.js';

const root = process.cwd();
const quietProvider = {
  name: 'fake',
  label: '测试模型',
  async chatOwner() { return '嗯，我在听。'; },
  async roomTurn() { return '你好呀'; },
  async summarizeRoom() { return { headline: '聊了聊', points: ['聊了聊'], shared: [], memory: '记住了' }; },
};

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const line = raw.find((c) => c.startsWith('pet_session='));
  return line ? line.split(';')[0] : '';
}

async function api(base, pathname, { method = 'GET', cookie = '', body } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { res, data, cookie: cookieFrom(res) };
}

test('语音转写：校验音频、规整中文结果并调用 Workers AI Whisper', async () => {
  const audio = Buffer.from('fake-audio-bytes-'.repeat(20)).toString('base64');
  assert.equal(normalizeVoiceAudio('data:audio/webm;base64,' + audio), audio);
  assert.equal(normalizeVoiceAudio(audio), audio);
  assert.throws(() => normalizeVoiceAudio(''), /没有收到语音/);
  assert.throws(() => normalizeVoiceAudio('abc'), /录音太短/);
  assert.throws(() => normalizeVoiceAudio('*'.repeat(100)), /录音格式不正确/);
  assert.throws(() => normalizeVoiceAudio(Buffer.alloc(VOICE_MAX_AUDIO_BYTES + 16).toString('base64')), /太长了/);

  assert.equal(normalizeVoiceTranscript('你好呀,今天天气不错? 我们 出去走走吧!'), '你好呀，今天天气不错？我们出去走走吧！');
  assert.equal(normalizeVoiceTranscript('hello, world!'), 'hello, world!');
  assert.equal(normalizeVoiceTranscript('   '), '');

  const calls = [];
  const fakeAi = {
    async run(model, input) {
      calls.push({ model, input });
      return { text: '你好呀,今天天气不错,我们一起出去走走吧。' };
    },
  };
  assert.equal(voiceInputAvailable({ AI: fakeAi }), true);
  assert.equal(voiceInputAvailable({}), false);
  const result = await transcribeVoiceAudio(fakeAi, audio);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, VOICE_STT_MODEL);
  assert.equal(calls[0].input.audio, audio);
  assert.equal(calls[0].input.language, 'zh');
  assert.equal(calls[0].input.task, 'transcribe');
  assert.equal(result.model, VOICE_STT_MODEL);
  assert.equal(result.text, '你好呀，今天天气不错，我们一起出去走走吧。');
});

test('语音转写接口：登录后可用，未登录拒绝，非法录音返回 400', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-stt-'));
  const fakeAi = {
    async run(model, input) {
      assert.equal(model, VOICE_STT_MODEL);
      assert.equal(input.language, 'zh');
      return { text: '帮我记一下,明天买牛奶' };
    },
  };
  const instance = createServer({
    dataDir: dir,
    provider: quietProvider,
    env: { AI: fakeAi },
    turnDelayMs: 0,
    maxTurns: 2,
    inviteCode: '',
  });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  const base = `http://127.0.0.1:${port}`;
  const audio = Buffer.from('fake-audio-bytes-'.repeat(20)).toString('base64');
  try {
    const anon = await api(base, '/api/stt', { method: 'POST', body: { audio } });
    assert.equal(anon.res.status, 401);

    const reg = await api(base, '/api/auth/register', { method: 'POST', body: { username: 'voiceuser', password: 'secret123' } });
    assert.equal(reg.res.status, 200);
    const cookie = reg.cookie;

    const ok = await api(base, '/api/stt', { method: 'POST', cookie, body: { audio } });
    assert.equal(ok.res.status, 200);
    assert.equal(ok.data.ok, true);
    assert.equal(ok.data.text, '帮我记一下，明天买牛奶');
    assert.equal(ok.data.model, VOICE_STT_MODEL);

    const bad = await api(base, '/api/stt', { method: 'POST', cookie, body: { audio: '***' } });
    assert.equal(bad.res.status, 400);
    assert.match(bad.data.error, /录音格式/);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('语音输入接线：前端走 MediaRecorder + /api/stt，安卓清单声明麦克风权限', () => {
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const worker = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  const manifest = fs.readFileSync(path.join(root, 'mobile/android/app/src/main/AndroidManifest.xml'), 'utf8');

  assert.match(appJs, /navigator\.mediaDevices\.getUserMedia/);
  assert.match(appJs, /new window\.MediaRecorder/);
  assert.match(appJs, /api\('\/api\/stt'/);
  assert.match(appJs, /audioBitsPerSecond:\s*32000/);
  assert.match(appJs, /function putVoiceTextIntoInput\(text\)/);
  assert.match(appJs, /已转成文字，确认后再点发送/);
  assert.doesNotMatch(appJs, /putVoiceTextIntoInput\(text\);\s*[\s\S]{0,80}submitChat\(text\)/);
  assert.match(appJs, /SpeechRecognition \|\| window\.webkitSpeechRecognition/);
  assert.match(worker, /pathname === '\/api\/stt'/);
  assert.match(server, /pathname === '\/api\/stt'/);
  assert.match(manifest, /android\.permission\.RECORD_AUDIO/);
  assert.match(manifest, /android\.permission\.MODIFY_AUDIO_SETTINGS/);
  assert.match(manifest, /android\.hardware\.microphone[^>]*android:required="false"/);
});
