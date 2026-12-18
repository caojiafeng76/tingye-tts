import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PlayerState, ToBackground, ToOffscreen } from '../lib/messages.ts';
import { DEFAULT_SETTINGS } from '../lib/settings.ts';
import type { SynthesizeOptions } from '../lib/tts/volc.ts';
import { readingMark, type ProgressUpdate } from '../lib/progress.ts';

type Listener = (msg: ToOffscreen, sender: object, reply: () => void) => void;
let receive: Listener;
const states: PlayerState[] = [];
const updates: ProgressUpdate[] = [];
vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      onMessage: { addListener(fn: Listener) { receive = fn; } },
      async sendMessage(msg: ToBackground) {
        if (msg.type === 'playerState') states.push(msg.state);
        if (msg.type === 'playerState' && msg.progress) updates.push(msg.progress);
      },
    },
  },
}));

const config = { ...DEFAULT_SETTINGS, apiKey: 'fake', cloudAllowed: true };
const requests: { text: string; opts: SynthesizeOptions; resolve(blob: Blob): void; reject(error: Error): void }[] = [];
vi.mock('../lib/tts/volc.ts', () => ({
  synthesize: (text: string, opts: SynthesizeOptions) => new Promise<Blob>((resolve, reject) => {
    // 故意允许取消后再完成，检查晚到的结果不会写缓存或抢回播放器。
    requests.push({ text, opts, resolve, reject });
  }),
}));

const players: TestAudio[] = [];
class TestAudio extends EventTarget {
  src = '';
  currentTime = 0;
  playbackRate = 1;
  play = vi.fn().mockResolvedValue(undefined);
  pause = vi.fn();
  load = vi.fn();
  removeAttribute() { this.src = ''; }
  constructor() {
    super();
    players.push(this);
  }
}

function send(msg: ToOffscreen) {
  receive(msg, {}, () => {});
}
function load(texts: string[], tabId = 1) {
  send({ to: 'offscreen', type: 'load', tabId, texts, index: 0, config });
}
function control(action: 'stop' | 'pause' | 'resume') {
  send({ to: 'offscreen', type: 'control', action, tabId: 1 });
}
const requested = () => requests.map(({ text }) => text);
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
async function finish(n: number) {
  requests[n]!.resolve(new Blob(['mp3']));
  await tick();
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('Audio', TestAudio);
  requests.length = players.length = states.length = updates.length = 0;
  await import('../entrypoints/offscreen/main.ts');
  players.length = 0; // 排除单独的试听播放器
});
afterEach(() => {
  control('stop');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('只在实际开始播放时保存当前句，预取不推进进度，整篇读完清除断点', async () => {
  const texts = ['正文一', '正文二'];
  send({ to: 'offscreen', type: 'load', tabId: 1, texts, index: 0, config, progressKey: 'article' });
  expect(updates).toEqual([]);
  await finish(0);
  await finish(1);
  expect(updates).toEqual([{ key: 'article', mark: readingMark(texts, 0) }]);
  players[0]!.dispatchEvent(new Event('ended'));
  await tick();
  expect(updates.at(-1)).toEqual({ key: 'article', mark: readingMark(texts, 1) });
  players[1]!.dispatchEvent(new Event('ended'));
  expect(updates.at(-1)).toEqual({ key: 'article', mark: null });
});

it('关闭记忆后，后续语句不再保存进度', async () => {
  send({ to: 'offscreen', type: 'load', tabId: 1, texts: ['正文'], index: 0, config, progressKey: 'article' });
  send({ to: 'offscreen', type: 'config', config: { ...config, rememberProgress: false } });
  await finish(0);
  expect(updates).toEqual([]);
});

it('首块到达就开始播放，按 updateend 顺序追加，末块写完后才结束流', async () => {
  const buffer = Object.assign(new EventTarget(), {
    updating: false,
    appendBuffer: vi.fn(() => { buffer.updating = true; }),
  });
  const source = Object.assign(new EventTarget(), {
    readyState: 'closed',
    addSourceBuffer: vi.fn(() => buffer),
    endOfStream: vi.fn(),
  });
  vi.stubGlobal('MediaSource', class {
    static isTypeSupported() { return true; }
    constructor() { return source; }
  });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stream');
  load(['流式播放']);
  const append = requests[0]!.opts.onAudio!;
  const first = new Uint8Array([1]);
  const second = new Uint8Array([2]);
  append(first);
  source.readyState = 'open';
  source.dispatchEvent(new Event('sourceopen'));
  await tick();
  expect(players[0]!.play).toHaveBeenCalledOnce();
  expect(buffer.appendBuffer.mock.calls).toEqual([[first]]);
  append(second);
  await finish(0);
  expect(buffer.appendBuffer).toHaveBeenCalledOnce();
  buffer.updating = false;
  buffer.dispatchEvent(new Event('updateend'));
  expect(buffer.appendBuffer.mock.calls).toEqual([[first], [second]]);
  expect(source.endOfStream).not.toHaveBeenCalled();
  buffer.updating = false;
  buffer.dispatchEvent(new Event('updateend'));
  expect(source.endOfStream).toHaveBeenCalledOnce();
  expect(players).toHaveLength(1);
});

it('流式播放不可用时使用同一请求的完整音频，停止后不接受迟到的播放事件', async () => {
  vi.stubGlobal('MediaSource', { isTypeSupported: () => false });
  load(['兼容播放']);
  requests[0]!.opts.onAudio!(new Uint8Array([1]));
  expect(players).toHaveLength(0);
  await finish(0);
  expect(players[0]!.play).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(1);
  control('stop');
  players[0]!.dispatchEvent(new Event('ended'));
  players[0]!.dispatchEvent(new Event('error'));
  expect(states.at(-1)?.status).toBe('stopped');
});

it('流式解码中途出错时使用完整音频续播，完整音频也损坏时重试会重新请求', async () => {
  vi.stubGlobal('MediaSource', class extends EventTarget {
    static isTypeSupported() { return true; }
    readyState = 'closed';
  });
  vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:stream').mockReturnValue('blob:full');
  load(['流式回退']);
  requests[0]!.opts.onAudio!(new Uint8Array([1]));
  players[0]!.currentTime = 1.25;
  players[0]!.dispatchEvent(new Event('error'));
  await finish(0);
  expect(requests).toHaveLength(1);
  expect(players[1]!.src).toBe('blob:full');
  expect(players[1]!.currentTime).toBe(1.25);
  expect(players[1]!.play).toHaveBeenCalledOnce();
  players[1]!.dispatchEvent(new Event('error'));
  expect(states.at(-1)?.status).toBe('error');
  control('resume');
  expect(requested()).toEqual(['流式回退', '流式回退']);
});

it('串行预取两句，提前装载但不抢播，下一句沿用已装载的播放器和新语速', async () => {
  load(['一', '二', '三', '四']);
  expect(requested()).toEqual(['一']);
  await finish(0);
  expect(requested()).toEqual(['一', '二']);
  await finish(1);
  await finish(2);
  expect(requested()).toEqual(['一', '二', '三']);
  expect(players.map((p) => p.play.mock.calls.length)).toEqual([1, 0, 0]);
  send({ to: 'offscreen', type: 'config', config: { ...config, rate: 2 } });
  expect(players.map((p) => p.playbackRate)).toEqual([2, 2, 2]);
  players[0]!.dispatchEvent(new Event('ended'));
  expect(players[1]!.play).toHaveBeenCalledOnce();
  expect(players[0]!.src).toBe('');
  expect(requested()).toEqual(['一', '二', '三', '四']);
  await finish(3);
  for (const p of players.slice(1)) {
    p.dispatchEvent(new Event('ended'));
    await tick();
  }
  expect(states.at(-1)).toMatchObject({ status: 'ended', index: 3 });
  expect(players.every((p) => !p.src)).toBe(true);
});

it('跳到正在预取的句子时复用请求，跳出队列时取消请求并忽略迟到的结果', async () => {
  load(['一', '二', '三', '四']);
  await finish(0);
  send({ to: 'offscreen', type: 'seek', tabId: 1, index: 1 });
  expect(requested()).toEqual(['一', '二']);
  expect(requests[1]!.opts.signal!.aborted).toBe(false);
  send({ to: 'offscreen', type: 'seek', tabId: 1, index: 3 });
  expect(requests[1]!.opts.signal!.aborted).toBe(true);
  await finish(1);
  expect(states.at(-1)).toMatchObject({ status: 'loading', index: 3 });
  expect(players).toHaveLength(1);
  await finish(2);
  expect(states.at(-1)).toMatchObject({ status: 'playing', index: 3 });
  send({ to: 'offscreen', type: 'seek', tabId: 1, index: 1 });
  expect(requested()).toEqual(['一', '二', '四', '二']);
});

it('暂停时不抢播，继续时沿用当前句，暂停预取和停止时中止未完成的后续请求', async () => {
  load(['一', '二']);
  control('pause');
  await finish(0);
  expect(requested()).toEqual(['一']);
  expect(players[0]!.play).not.toHaveBeenCalled();
  control('resume');
  await tick();
  expect(states.at(-1)?.status).toBe('playing');
  control('pause');
  expect(requests[1]!.opts.signal!.aborted).toBe(true);
  control('resume');
  expect(requested()).toEqual(['一', '二', '二']);
  control('stop');
  expect(requests[2]!.opts.signal!.aborted).toBe(true);
  expect(players[0]!.src).toBe('');
  await finish(2);
  expect(states.at(-1)?.status).toBe('stopped');
});

it('换音色、切换标签页、关闭标签页时只取消被替换的请求', async () => {
  load(['一']);
  send({ to: 'offscreen', type: 'config', config: { ...config, voiceId: 'custom', customSpeaker: 'other' } });
  expect(requests[0]!.opts.signal!.aborted).toBe(true);
  expect(requests[1]!.opts.speaker).toBe('other');
  load(['新标签页'], 2);
  expect(requests[1]!.opts.signal!.aborted).toBe(true);
  send({ to: 'offscreen', type: 'tabGone', tabId: 1 });
  expect(requests[2]!.opts.signal!.aborted).toBe(false);
  send({ to: 'offscreen', type: 'tabGone', tabId: 2 });
  expect(requests[2]!.opts.signal!.aborted).toBe(true);
  await finish(2);
  expect(players).toHaveLength(0);
});

it('换凭证中止旧请求，继续后才用新凭证合成', async () => {
  load(['正文']);
  send({ to: 'offscreen', type: 'config', config: { ...config, apiKey: 'new' } });
  expect(requests[0]!.opts.signal!.aborted).toBe(true);
  expect(requests).toHaveLength(1);
  expect(states.at(-1)?.status).toBe('paused');
  control('resume');
  expect(requests[1]!.opts.auth).toEqual({ apiKey: 'new' });
});

it('预取失败不影响播放，轮到该句后重试，失败时允许用户继续', async () => {
  load(['一', '二']);
  await finish(0);
  requests[1]!.reject(new Error('预取失败'));
  await tick();
  expect(states.at(-1)?.status).toBe('playing');
  players[0]!.dispatchEvent(new Event('ended'));
  requests[2]!.reject(new Error('网络异常'));
  await tick();
  expect(states.at(-1)).toMatchObject({ status: 'error', index: 1, error: '网络异常' });
  control('resume');
  await finish(3);
  expect(states.at(-1)).toMatchObject({ status: 'playing', index: 1 });
});
