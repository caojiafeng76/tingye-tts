import { browser } from 'wxt/browser';
import { NovelPlayer } from './novel-player.ts';
import { LruCache } from '@/lib/cache.ts';
import type { ControlAction, PlayerState, PlayerStatus, PreviewEnded, Reply, ToBackground, ToOffscreen } from '@/lib/messages.ts';
import { hasCredentials, resolveVoice, type Settings } from '@/lib/settings.ts';
import { synthesize, type SynthesizeOptions, type VolcAuth } from '@/lib/tts/volc.ts';
import { SentenceAudio } from './sentence-audio.ts';
import { readingMark } from '@/lib/progress.ts';

const PREFETCH = 2;

interface Session {
  novel?: NovelPlayer;
  tabId: number;
  texts: string[];
  index: number;
  paused: boolean;
  config: Settings;
  progressKey?: string;
  tracks: Map<number, SentenceAudio>;
  pending?: { index: number; controller: AbortController };
}

let session: Session | null = null;
let previewRequest: { config: Settings; controller: AbortController; id?: string } | undefined;
const previewAudio = new Audio();
let audioCache: { auth: VolcAuth; entries: LruCache<string, Blob> } | undefined;

function credentials(c: Settings): VolcAuth {
  return c.authMode === 'apiKey'
    ? { apiKey: c.apiKey.trim() }
    : { appId: c.appId.trim(), accessToken: c.accessToken.trim() };
}

function sameAuth(a: VolcAuth, b: VolcAuth): boolean {
  return a.apiKey === b.apiKey && a.appId === b.appId && a.accessToken === b.accessToken;
}

function voiceKey(c: Settings): string {
  const v = resolveVoice(c);
  return JSON.stringify([v.resourceId, v.speaker]);
}

function audioKey(c: Settings, text: string, tone?: string): string {
  return `${voiceKey(c)}|${tone ?? ''}|${text}`;
}

// 有些损坏的 MP3 直到浏览器解码时才会报错，正文和试听重试时都不能再次命中。
function forgetAudio(c: Settings, text: string, tone?: string): void {
  if (audioCache && sameAuth(audioCache.auth, credentials(c))) {
    audioCache.entries.delete(audioKey(c, text, tone));
  }
}

// 试听可能早于设置同步。只缓存同一凭证下已完成的音频，不缓存中止或失败的请求。
async function getAudio(
  text: string,
  c: Settings,
  signal: AbortSignal,
  onAudio?: SynthesizeOptions['onAudio'],
  tone?: string,
): Promise<Blob> {
  if (!c.cloudAllowed) throw new Error('请先在设置中允许云端朗读');
  if (!hasCredentials(c)) throw new Error('no-credentials');
  const auth = credentials(c);
  if (!audioCache || !sameAuth(audioCache.auth, auth)) {
    audioCache = { auth, entries: new LruCache(60) };
  }
  const cache = audioCache.entries;
  const key = audioKey(c, text, tone);
  const hit = cache.get(key);
  if (hit) return hit;

  const { speaker, resourceId } = resolveVoice(c);
  const blob = await synthesize(text, { auth, speaker, resourceId, signal, onAudio, tone });
  signal.throwIfAborted();
  cache.set(key, blob);
  return blob;
}

function emit(s: Session, status: PlayerStatus, error?: string): void {
  const state: PlayerState = { status, index: s.index, error };
  if (s.novel) state.novel = s.novel.current();
  const msg: ToBackground = { to: 'bg', type: 'playerState', tabId: s.tabId, state };
  // 只有开始播放才记进度。加载、预取、失败和停止均不推进断点。
  if (s.progressKey && s.config.rememberProgress && (status === 'playing' || status === 'ended')) {
    msg.progress = { key: s.progressKey, mark: status === 'ended' ? null : readingMark(s.texts, s.index) };
  }
  browser.runtime.sendMessage(msg).catch(() => {});
}

function discard(s: Session, index: number): void {
  if (s.pending?.index === index) {
    s.pending.controller.abort();
    s.pending = undefined;
  }
  s.tracks.get(index)?.dispose();
  s.tracks.delete(index);
}

function clearQueue(s: Session, from = 0): void {
  for (const index of s.tracks.keys()) {
    if (index >= from) discard(s, index);
  }
}

function failed(s: Session, index: number, error: string): void {
  forgetAudio(s.config, s.texts[index]!);
  clearQueue(s, index);
  // 预取失败不打断当前句，轮到它时再正常请求。
  if (index !== s.index) return;
  s.paused = true;
  emit(s, 'error', error);
}

function advance(s: Session): void {
  if (s.index + 1 < s.texts.length) playIndex(s, s.index + 1);
  else {
    clearQueue(s);
    session = null;
    emit(s, 'ended');
  }
}

/** 每个会话只有一个进行中的合成请求，按当前句、下一句、下下句的顺序装载。 */
async function fillQueue(s: Session): Promise<void> {
  while (session === s && !s.paused && !s.pending) {
    let i = s.index;
    while (s.tracks.has(i)) i++;
    if (i >= s.texts.length || i > s.index + PREFETCH) return;

    const track = new SentenceAudio(s.config.rate, {
      playing: () => emit(s, 'playing'),
      ended: () => advance(s),
      error: (message) => failed(s, i, `播放失败：${message}`),
    });
    s.tracks.set(i, track);
    if (i === s.index) track.play();

    const controller = new AbortController();
    s.pending = { index: i, controller };
    try {
      const blob = await getAudio(s.texts[i]!, s.config, controller.signal, (chunk) => track.append(chunk));
      if (controller.signal.aborted) return;
      track.finish(blob);
      s.pending = undefined;
    } catch (e) {
      if (!controller.signal.aborted) failed(s, i, e instanceof Error ? e.message : String(e));
      return;
    }
  }
}

function playIndex(s: Session, index: number): void {
  stopPreview();
  if (s.novel) return s.novel.seek(index);
  // 前进到已装载的句子时直接接管其播放器和未完成的请求，避免重发或重新解码。
  if (index > s.index && s.tracks.has(index)) {
    for (const i of s.tracks.keys()) if (i < index) discard(s, i);
  } else {
    clearQueue(s);
  }
  s.index = index;
  s.paused = false;
  emit(s, 'loading');
  s.tracks.get(index)?.play();
  void fillQueue(s);
}

function stop(s: Session, notify = true): void {
  s.novel?.dispose();
  clearQueue(s);
  session = null;
  if (notify) emit(s, 'stopped');
}

function handleControl(s: Session, action: ControlAction): void {
  if (action === 'stop') return stop(s);
  if (s.novel) {
    if (action === 'resume') {
      stopPreview();
      s.novel.resume();
    } else s.novel.pause();
    return;
  }
  if (action === 'pause') {
    s.paused = true;
    s.tracks.get(s.index)?.pause();
    // 允许当前句合成完以便原位续播，暂停期间不再预取。
    if (s.pending && s.pending.index !== s.index) discard(s, s.pending.index);
    emit(s, 'paused');
    return;
  }
  stopPreview();
  s.paused = false;
  s.tracks.get(s.index)?.play();
  void fillQueue(s);
}

function applyConfig(next: Settings): void {
  if (!next.cloudAllowed) {
    stopPreview();
    if (session) stop(session);
    audioCache = undefined;
    return;
  }
  const auth = credentials(next);
  if (audioCache && !sameAuth(audioCache.auth, auth)) audioCache = undefined;
  const preview = previewRequest?.config;
  if (preview && (!sameAuth(credentials(preview), auth) || voiceKey(preview) !== voiceKey(next))) stopPreview();

  const s = session;
  if (!s) return;
  const prev = s.config;
  s.config = next;
  if (s.novel) {
    if (!sameAuth(credentials(prev), auth)) s.novel.pause(true);
    s.novel.setRate(next.rate);
    return;
  }
  if (!sameAuth(credentials(prev), auth)) {
    // 编辑凭证时中断旧请求，等用户继续后再用新凭证发送正文。
    clearQueue(s);
    handleControl(s, 'pause');
  } else if (voiceKey(prev) !== voiceKey(next)) {
    if (s.paused) clearQueue(s);
    else playIndex(s, s.index);
  } else {
    for (const track of s.tracks.values()) track.setRate(next.rate);
  }
}

function stopPreview(notify = true): void {
  if (!previewRequest) return;
  const id = previewRequest.id;
  previewRequest.controller.abort();
  previewRequest = undefined;
  previewAudio.pause();
  if (previewAudio.src) URL.revokeObjectURL(previewAudio.src);
  if (id && notify)
    void browser.runtime.sendMessage({
      to: 'options', type: 'previewEnded', previewId: id,
    } satisfies PreviewEnded).catch(() => {});
}

previewAudio.addEventListener('ended', () => {
  if (previewAudio.ended) stopPreview();
});

async function preview(c: Settings, text: string, id?: string): Promise<Reply> {
  const s = session;
  if (s) {
    if (!s.paused) handleControl(s, 'pause');
    if (s.pending) discard(s, s.pending.index);
  }
  stopPreview();
  const controller = new AbortController();
  previewRequest = { config: c, controller, id };
  try {
    const blob = await getAudio(text, c, controller.signal);
    controller.signal.throwIfAborted();
    previewAudio.src = URL.createObjectURL(blob);
    previewAudio.defaultPlaybackRate = previewAudio.playbackRate = c.rate;
    await previewAudio.play();
    controller.signal.throwIfAborted();
    return { ok: true };
  } catch (e) {
    if (controller.signal.aborted) return { ok: false, error: '试听已取消' };
    forgetAudio(c, text);
    stopPreview(false);
    if (e instanceof DOMException && e.name === 'NotSupportedError') {
      return { ok: false, error: '试听音频无法解码，请重试' };
    }
    if(e instanceof Error && 'logId' in e && typeof e.logId==='string' && /^20\d{12}[0-9A-Z]{16,32}$/.test(e.logId)) return {ok:false,error:e.message+' · 日志 ID '+e.logId};
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

browser.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
  const msg = raw as ToOffscreen;
  if (msg?.to !== 'offscreen') return;
  switch (msg.type) {
    case 'analysisChanged':
      session?.novel?.refresh();
      break;
    case 'bookClosed':
      if (session?.novel?.novel.book.id === msg.id) stop(session);
      break;
    case 'archive': {
      const player = session?.novel;
      if (!player?.novel.page || player.novel.book.id !== msg.id) {
        sendResponse({ inactive: true });
        break;
      }
      player.edit(msg.edit, false).then(sendResponse, (e) => sendResponse({ error: e.message }));
      return true;
    }
    case 'edit': {
      const player = session?.novel;
      if (!player || session?.tabId !== msg.tabId || player.novel.run !== msg.run) {
        sendResponse({ error: '请重新打开角色管理' });
        break;
      }
      player.edit(msg.edit, msg.replay).then(sendResponse, (e) => sendResponse({ error: e.message }));
      return true;
    }
    case 'load': {
      if (session) stop(session, session.tabId !== msg.tabId);
      session = {
        tabId: msg.tabId,
        texts: msg.texts,
        index: msg.index,
        paused: false,
        config: msg.config,
        tracks: new Map(),
        progressKey: msg.progressKey,
      };
      const s = session;
      if (msg.novel)
        s.novel = new NovelPlayer(msg.novel, msg.texts, {
          rate: () => s.config.rate,
          load: (p, signal, audio) =>
            getAudio(p.text, { ...s.config, voiceId: p.voice }, signal, (chunk) => audio.append(chunk), p.instruction),
          forget: (p) => forgetAudio({ ...s.config, voiceId: p.voice }, p.text, p.instruction),
          report(index, status, error) {
            if (session !== s) return;
            s.index = index;
            s.paused = status === 'paused' || status === 'error' || status === 'ended';
            emit(s, status, error);
            // 小说结束后保留纠错目标，直到关闭或下一次加载。
          },
        });
      playIndex(session, msg.index);
      break;
    }
    // 回复 ok:false 表示这里没有该 tab 的会话，content 会带着句子列表重新 start。
    case 'control':
    case 'seek': {
      const s = session;
      if (!s || s.tabId !== msg.tabId || (msg.type === 'seek' && (msg.index < 0 || msg.index >= s.texts.length))) {
        sendResponse({ ok: false, error: 'no-session' });
        break;
      }
      if (msg.type === 'control') handleControl(s, msg.action);
      else playIndex(s, msg.index);
      sendResponse({ ok: true });
      break;
    }
    case 'config':
      applyConfig(msg.config);
      break;
    case 'tabGone':
      if (session?.tabId === msg.tabId) stop(session, false);
      break;
    case 'preview':
      preview(msg.config, msg.text, msg.previewId).then(sendResponse);
      return true;
    case 'stopPreview':
      if (msg.previewId === previewRequest?.id) stopPreview();
      sendResponse({ ok: true });
      break;
  }
});
