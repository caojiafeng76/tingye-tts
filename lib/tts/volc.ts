import { TTS2_RESOURCE, retiredResource, retiredVoice } from '../voices.ts';
import { JsonObjectStream } from './json-stream.ts';

/** 火山引擎豆包语音合成 V3 HTTP Chunked 单向流式接口 */
export const VOLC_TTS_URL = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';

export interface VolcAuth {
  apiKey?: string;
  appId?: string;
  accessToken?: string;
}

export interface SynthesizeOptions {
  auth: VolcAuth;
  speaker: string;
  tone?: string;
  resourceId: string;
  signal?: AbortSignal;
  /** 按响应顺序交付 MP3 字节，完整音频仍由返回值提供给缓存。 */
  onAudio?: (bytes: Uint8Array<ArrayBuffer>) => void;
}

export class VolcTtsError extends Error {
  readonly code?: number;
  readonly logId?: string | null;

  constructor(message: string, code?: number, logId?: string | null) {
    super(message);
    this.code = code;
    this.logId = logId;
  }
}

interface Chunk {
  code?: number;
  message?: string;
  data?: string | null;
}

const DONE = 20000000;
const IDLE_TIMEOUT_MS = 30_000;

export async function synthesize(text: string, opts: SynthesizeOptions): Promise<Blob> {
  // 限制连续无响应的时间，长句持续返回数据时不限制总时长。
  const timeout = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout.signal]) : timeout.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function resetTimer() {
    clearTimeout(timer);
    timer = setTimeout(() => timeout.abort(new VolcTtsError('语音合成超时，请检查网络后重试')), IDLE_TIMEOUT_MS);
  }
  resetTimer();
  try {
    return await requestAudio(text, opts, signal, resetTimer);
  } catch (e) {
    signal.throwIfAborted();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function requestAudio(
  text: string,
  opts: SynthesizeOptions,
  signal: AbortSignal,
  resetTimer: () => void,
): Promise<Blob> {
  signal.throwIfAborted();
  if (retiredResource(opts.resourceId) || retiredVoice(opts.speaker))
    throw new VolcTtsError('该音色或资源已移除，请在设置里选择 2.0 音色');
  const request = speechRequest(text, opts);
  const res = await fetch(request.url, {
    method: 'POST',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    credentials: 'omit',
    cache: 'no-store',
    headers: request.headers,
    body: request.body,
    signal,
  });
  signal.throwIfAborted();
  resetTimer();
  const logId = res.headers.get('X-Tt-Logid') ?? res.headers.get('X-Request-Id');

  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => '');
    let code: number | undefined;
    let message = body;
    try {
      const j = JSON.parse(body);
      code = j.code ?? j.header?.code;
      message = j.message ?? j.header?.message ?? body;
    } catch {}
    throw new VolcTtsError(describeError(code, message, res.status), code, logId);
  }

  return readAudio(res.body, opts, signal, resetTimer, logId);
}

function speechRequest(text: string, opts: SynthesizeOptions) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Api-Resource-Id': opts.resourceId,
    'X-Api-Request-Id': crypto.randomUUID(),
  };
  if (opts.auth.apiKey) {
    headers['X-Api-Key'] = opts.auth.apiKey;
  } else {
    headers['X-Api-App-Id'] = opts.auth.appId ?? '';
    headers['X-Api-Access-Key'] = opts.auth.accessToken ?? '';
  }

  const tone = opts.tone;
  const additions = opts.resourceId === TTS2_RESOURCE && !opts.speaker.startsWith('S_') && tone && tone !== '自然'
    ? JSON.stringify({ context_texts: [tone.startsWith('以平稳') ? tone + '。' : '请用' + tone + '的语气朗读。'] })
    : undefined;
  return {
    url: VOLC_TTS_URL,
    headers,
    body: JSON.stringify({
      user: { uid: 'tingye-tts' },
      req_params: {
        text,
        speaker: opts.speaker,
        additions,
        audio_params: { format: 'mp3', sample_rate: 24000 },
      },
    }),
  };
}

async function readAudio(
  body: ReadableStream<Uint8Array>,
  opts: SynthesizeOptions,
  signal: AbortSignal,
  resetTimer: () => void,
  logId: string | null,
) {
  const parser = new JsonObjectStream();
  const decoder = new TextDecoder();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    read: for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (value?.byteLength) resetTimer();
      const data = done ? decoder.decode() : decoder.decode(value, { stream: true });
      let events: unknown[];
      try {
        events = parser.push(data);
      } catch {
        throw new VolcTtsError('语音响应格式异常，请重试', undefined, logId);
      }
      for (const event of events) {
        const chunk = event as Chunk;
        if (chunk.code && chunk.code !== DONE) {
          throw new VolcTtsError(describeError(chunk.code, chunk.message ?? ''), chunk.code, logId);
        }
        if (chunk.data) {
          const bytes = decodeBase64(chunk.data);
          parts.push(bytes);
          opts.onAudio?.(bytes);
          signal.throwIfAborted();
        }
        if (chunk.code === DONE) break read;
      }
      if (done) {
        if (parser.incomplete) throw new VolcTtsError('语音响应不完整，请重试', undefined, logId);
        break;
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!signal.aborted) cancel();
    reader.releaseLock();
  }
  if (parts.length === 0) throw new VolcTtsError('合成结果为空（没有收到音频数据）', undefined, logId);
  return new Blob(parts, { type: 'audio/mpeg' });
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function describeError(code: number | undefined, message: string, httpStatus?: number): string {
  const m = typeof message === 'string' ? message.toLowerCase() : '';
  let hint = '';
  // 角色音色单独不可用时让播放器换用配角声，避免把它误判成整个账号鉴权失败。
  if (/speaker permission|voice_access_denied|voice_not_found|音色未授权/.test(m))
    hint = '音色未授权或音色 ID 错误，请确认已开通该音色';
  else if (m.includes('mismatch')) hint = '资源 ID 与音色不匹配，请检查音色及模型设置';
  else if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    m.includes('unauthorized') ||
    m.includes('invalid auth') ||
    m.includes('access denied')
  )
    hint = '鉴权失败，请检查 API Key / AppID / Access Token';
  else if (code === 45000000) hint = '音色未授权或音色 ID 错误，请确认已开通该音色';
  else if (m.includes('concurrency')) hint = '并发超限，请稍后重试';
  else if (m.includes('quota') || m.includes('balance') || m.includes('insufficient'))
    hint = '额度不足，请到火山引擎控制台检查';
  else if (code === 40402003) hint = '单次文本过长';
  else if (code === 55000000) hint = '火山服务端错误，请稍后重试';
  // 服务端原文可能回显输入或凭证，不将其传到网页。
  const detail = typeof code === 'number' ? String(code) : httpStatus ? `HTTP ${httpStatus}` : '';
  return (hint || '语音合成失败，请检查服务设置') + (detail ? `（${detail}）` : '');
}
