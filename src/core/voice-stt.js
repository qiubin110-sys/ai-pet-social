import { httpError } from './errors.js';

/** Workers AI 语音转文字模型：复用现有 Cloudflare AI binding，不新增供应商和密钥。 */
export const VOICE_STT_MODEL = '@cf/openai/whisper-large-v3-turbo';
export const VOICE_MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export const VOICE_BODY_LIMIT = 3 * 1024 * 1024;

export function voiceInputAvailable(env) {
  return Boolean(env && env.AI && typeof env.AI.run === 'function');
}

/** 校验并规整前端上传的录音 Base64；只接受纯音频内容，不落盘。 */
export function normalizeVoiceAudio(value) {
  let audio = typeof value === 'string' ? value.trim() : '';
  if (!audio) throw httpError(400, '没有收到语音，请再说一次');
  if (audio.startsWith('data:')) {
    const comma = audio.indexOf(',');
    if (comma < 0) throw httpError(400, '录音格式不正确');
    audio = audio.slice(comma + 1);
  }
  audio = audio.replace(/\s+/g, '');
  if (!audio || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio) || audio.length % 4 === 1) {
    throw httpError(400, '录音格式不正确');
  }
  const padding = audio.endsWith('==') ? 2 : audio.endsWith('=') ? 1 : 0;
  const bytes = Math.floor((audio.length * 3) / 4) - padding;
  if (bytes < 64) throw httpError(400, '录音太短，再说一次吧');
  if (bytes > VOICE_MAX_AUDIO_BYTES) throw httpError(413, '这段话太长了，分两次说吧');
  return audio;
}

/** Whisper 的中文输出偶尔带英文标点和汉字间空格，统一成适合聊天的中文文本。 */
export function normalizeVoiceTranscript(value) {
  let text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (/[\u4e00-\u9fff]/.test(text)) {
    text = text.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1');
    text = text
      .replace(/,/g, '，')
      .replace(/\?/g, '？')
      .replace(/!/g, '！')
      .replace(/:/g, '：')
      .replace(/;/g, '；')
      .replace(/\s*([，。？！：；、])\s*/g, '$1');
  }
  return text.trim();
}

/** 调用 Workers AI Whisper 转写中文语音；失败由调用方决定如何提示。 */
export async function transcribeVoiceAudio(ai, audio) {
  if (!ai || typeof ai.run !== 'function') throw new Error('AI binding unavailable');
  const result = await ai.run(VOICE_STT_MODEL, {
    audio,
    language: 'zh',
    task: 'transcribe',
    vad_filter: true,
    initial_prompt: '以下是普通话日常聊天，请用简体中文转写。',
  });
  const raw = typeof result === 'string' ? result : result && typeof result.text === 'string' ? result.text : '';
  return { text: normalizeVoiceTranscript(raw), model: VOICE_STT_MODEL };
}
