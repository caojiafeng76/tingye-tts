import { changeBook, newBook, type Batch } from '../lib/novel/core.ts';
import { roleEdit } from '../lib/novel/edits.ts';
import { ALL_VOICES } from '../lib/voices.ts';
import type { Response } from '../lib/novel/rpc.ts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PlayerState, ToBackground, ToOffscreen } from '../lib/messages.ts';
import { DEFAULT_SETTINGS } from '../lib/settings.ts';
import type { SynthesizeOptions } from '../lib/tts/volc.ts';
import { readingMark, type ProgressUpdate } from '../lib/progress.ts';

type Listener = (msg: ToOffscreen, sender: object, reply: () => void) => void;
let receive: Listener;
const analysis = vi.fn<(batch: Batch) => Promise<Response>>();
const states: PlayerState[] = [];
const updates: ProgressUpdate[] = [];
vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      onMessage: {
        addListener(fn: Listener) {
          receive = fn;
        },
      },
      async sendMessage(msg: ToBackground) {
        if (msg.type === 'novel' && msg.req.action === 'analyze') return analysis(msg.req.batch);
        if (msg.type === 'novel' && msg.req.action === 'book') return { book: msg.req.book };
        if (msg.type === 'playerState') states.push(msg.state);
        if (msg.type === 'playerState' && msg.progress) updates.push(msg.progress);
      },
    },
  },
}));

const config = { ...DEFAULT_SETTINGS, apiKey: 'fake', cloudAllowed: true };
const requests: { text: string; opts: SynthesizeOptions; resolve(blob: Blob): void; reject(error: Error): void }[] = [];
vi.mock('../lib/tts/volc.ts', () => ({
  synthesize: (text: string, opts: SynthesizeOptions) =>
    new Promise<Blob>((resolve, reject) => {
      // 故意允许取消后再完成，检查晚到的结果不会写缓存或抢回播放器。
      requests.push({ text, opts, resolve, reject });
    }),
}));

const players: TestAudio[] = [];
let preview: TestAudio;
class TestAudio extends EventTarget {
  src = '';
  currentTime = 0;
  playbackRate = 1;
  play = vi.fn().mockResolvedValue(undefined);
  pause = vi.fn();
  load = vi.fn();
  removeAttribute() {
    this.src = '';
  }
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
  analysis.mockReset();
  vi.stubGlobal('Audio', TestAudio);
  requests.length = players.length = states.length = updates.length = 0;
  await import('../entrypoints/offscreen/main.ts');
  preview = players[0]!;
  players.length = 0; // 排除单独的试听播放器
});
afterEach(() => {
  control('stop');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function startNovel(texts: string[]) {
  send({
    to: 'offscreen',
    type: 'load',
    tabId: 1,
    config,
    texts,
    index: 0,
    novel: {
      run: 'test',
      book: newBook('小说', [], config.voiceId),
      page: '',
      paragraphs: [],
    },
  });
}
it('切换试听丢弃迟到的合成，旧取消不影响新试听，手动继续从暂停位置接读', async () => {
  const listen = (previewId: string) =>
    send({ to: 'offscreen', type: 'preview', config, text: '晨雾散了，我们出发吧。', previewId });
  load(['正文。']);
  await finish(0);
  const body = players[0]!;
  body.currentTime = 1.3;
  listen('first');
  expect(states.at(-1)?.status).toBe('paused');
  expect(body.pause).toHaveBeenCalled();
  listen('second');
  expect(requests[1]?.opts.signal?.aborted).toBe(true);
  send({ to: 'offscreen', type: 'stopPreview', previewId: 'first' });
  expect(requests[2]?.opts.signal?.aborted).toBe(false);
  await finish(2);
  await finish(1);
  expect(preview.play).toHaveBeenCalledOnce();
  expect(states.at(-1)?.status).toBe('paused');
  control('resume');
  expect(requests[2]?.opts.signal?.aborted).toBe(true);
  expect(body.currentTime).toBe(1.3);
  expect(body.play).toHaveBeenCalledTimes(2);
  expect(requested()).toEqual(['正文。', '晨雾散了，我们出发吧。', '晨雾散了，我们出发吧。']);
});

it('同句中换声只替换后续对白的播放器，原片段不重播，预取的旁白不重建', async () => {
  const original = ALL_VOICES[2]!.id;
  const next = ALL_VOICES[6]!.id;
  const book = newBook('雾港', ['book'], config.voiceId);
  changeBook(book, { type: 'role', name: '林舟', aliases: ['小舟'], voice: original });
  analysis.mockImplementation(async (batch) => ({
    labels: batch.pieces.map(({ id }, i) => ({
      id, name: i === 2 ? '小舟' : '林舟', main: true, kind: i === 1 ? '旁白' : '对白', gender: '男', tone: '自然',
    })),
  }));
  send({
    to: 'offscreen', type: 'load', tabId: 1, config, texts: ['“别出声，”林舟低声说，“门外有人。”'], index: 0,
    novel: { run: 'active', page: 'ch', paragraphs: [0], book },
  });
  await tick();
  for (const i of [0, 1, 2]) await finish(i);
  const first = players[0]!;
  first.currentTime = 1.25;
  const edit = roleEdit(book.roles[3], '', next, ['小舟']);
  send({ to: 'offscreen', type: 'archive', id: 'other', edit });
  expect(requests).toHaveLength(3);
  send({ to: 'offscreen', type: 'archive', id: book.id, edit });
  await finish(3);
  expect(first.currentTime).toBe(1.25);
  expect(first.play).toHaveBeenCalledOnce();
  expect(first.pause).not.toHaveBeenCalled();
  expect(requests.map((r) => r.opts.speaker)).toEqual([original, config.voiceId, original, next]);
  expect(requested()).toEqual(['“别出声，”', '林舟低声说，', '“门外有人。”', '“门外有人。”']);
  first.dispatchEvent(new Event('ended'));
  await tick();
  expect(players[1]!.play).toHaveBeenCalledOnce();
  players[1]!.dispatchEvent(new Event('ended'));
  await tick();
  expect(players[2]!.play).not.toHaveBeenCalled();
  expect(players[3]!.play).toHaveBeenCalledOnce();
  expect(states.at(-1)?.novel?.part).toMatchObject({ role: '林舟', voice: next });
  expect(analysis).toHaveBeenCalledOnce();
});

it('独立男声未授权先试配角男声，二者均失败才转旁白，不把临时声音绑定给人物', async () => {
  analysis.mockResolvedValue({ labels: [{
    id: '0.0', kind: '对白', name: '陆宁', main: true, gender: '男', tone: '自然',
  }] });
  startNovel(['“下一站见。”']);
  await tick();
  requests[0]!.reject(Error('音色未授权'));
  await tick();
  expect(requests[1]!.opts.speaker).toContain('_male_');
  expect(requests[1]!.opts.speaker).not.toBe(requests[0]!.opts.speaker);
  requests[1]!.reject(Error('资源 ID 与音色不匹配'));
  await tick();
  expect(requests[2]!.opts.speaker).toBe(config.voiceId);
  await finish(2);
  expect(states.at(-1)?.novel?.part?.notice).toContain('暂用旁白');
  expect(states.at(-1)?.novel?.roles.find((r) => r.name === '陆宁')?.voice).toBe(requests[0]!.opts.speaker);
});

it('小说中段暂停续播，失败只重试失败片段，原句播放完才前进', async () => {
  analysis.mockImplementation(async (b) => ({
    labels: b.pieces.map(({ id }, i) => ({
      id,
      name: '林雪',
      main: true,
      kind: i === 1 ? '旁白' : '对白',
      gender: '女',
      tone: i === 0 ? '轻声' : '急切',
    })),
  }));
  startNovel(['“快走，”林雪说，“桥断了！”']);
  await tick();
  await finish(0);
  players[0]!.dispatchEvent(new Event('ended'));
  control('pause');
  expect(states.at(-1)?.status).toBe('paused');
  control('resume');
  requests[1]!.reject(Error('中间片段失败'));
  await tick();
  expect(states.at(-1)?.status).toBe('error');
  control('resume');
  await finish(2);
  await finish(3);
  expect(requested()).toEqual(['“快走，”', '林雪说，', '林雪说，', '“桥断了！”']);
  expect(requests[0]?.opts.speaker).toBe(requests[3]?.opts.speaker);
  expect(requests[0]?.opts.tone).not.toBe(requests[3]?.opts.tone);
  players[1]!.dispatchEvent(new Event('ended'));
  await tick();
  expect(states.at(-1)?.index).toBe(0);
  players[2]!.dispatchEvent(new Event('ended'));
  expect(states.at(-1)?.status).toBe('ended');
});
it('跳句与停止后丢弃迟到的分析，不再发起旧合成', async () => {
  let late!: (r: Response) => void;
  analysis
    .mockReturnValueOnce(
      new Promise((resolve) => {
        late = resolve;
      }),
    )
    .mockResolvedValue({ error: '超时' });
  startNovel(['第一句', '第二句', '第三句']);
  send({ to: 'offscreen', type: 'seek', tabId: 1, index: 2 });
  await tick();
  expect(requested()).toEqual(['第三句']);
  expect(analysis.mock.calls[1]?.[0].pieces[0]?.id).toBe('2.0');
  control('stop');
  late({ error: '旧响应' });
  await tick();
  expect(requested()).toEqual(['第三句']);
  expect(states.at(-1)?.status).toBe('stopped');
});
it('只提前分析下一批，语音最多两句，分析失败后自动恢复', async () => {
  analysis.mockResolvedValueOnce({ error: '分析超时' }).mockImplementation(async (b) => ({
    labels: b.pieces.map(({ id }) => ({ id, name: '陈风', main: true, kind: '对白', gender: '男', tone: '急切' })),
  }));
  startNovel(Array.from({ length: 30 }, (_, i) => '正文' + i));
  await tick();
  for (let i = 0; i < 3; i++) await finish(i);
  expect(analysis).toHaveBeenCalledTimes(2);
  expect(requested()).toHaveLength(3);
  for (let i = 0; i < 3; i++) {
    players[i]!.dispatchEvent(new Event('ended'));
    // 超时后的两句小批次需要等待下一批的异步分析完成，才能启动新的预取。
    await tick();
    await finish(i + 3);
  }
  expect(analysis).toHaveBeenCalledTimes(3);
  expect(requests[3]?.opts.speaker).not.toBe(requests[0]?.opts.speaker);
  expect(states.at(-1)?.novel?.part?.role).toBe('陈风');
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
    appendBuffer: vi.fn(() => {
      buffer.updating = true;
    }),
  });
  const source = Object.assign(new EventTarget(), {
    readyState: 'closed',
    addSourceBuffer: vi.fn(() => buffer),
    endOfStream: vi.fn(),
  });
  vi.stubGlobal(
    'MediaSource',
    class {
      static isTypeSupported() {
        return true;
      }
      constructor() {
        return source;
      }
    },
  );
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
  vi.stubGlobal(
    'MediaSource',
    class extends EventTarget {
      static isTypeSupported() {
        return true;
      }
      readyState = 'closed';
    },
  );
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

async function reachGap() {
  let answer!: (result: Response) => void;
  analysis.mockResolvedValueOnce({ labels: [] }).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  startNovel(['一', '二', '“回来！”', '“往左摸。”', '“别开灯。”']);
  await tick();
  for (let i = 0; i < 2; i++) await finish(i);
  players[0]!.dispatchEvent(new Event('ended'));
  vi.useFakeTimers();
  players[1]!.dispatchEvent(new Event('ended'));
  return () =>
    answer({
      labels: analysis.mock.calls[1]![0].pieces.map((p) => ({
        id: p.id,
        kind: '对白',
        name: '林雪',
        tone: '急切',
        main: true,
        gender: '女',
      })),
    });
}
it.each([999, 1000, 1001])('分析在 %i 毫秒到达，锁定当前句，后续恢复角色声', async (ms) => {
  try {
    const reply = await reachGap();
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(ms);
    reply();
    await vi.advanceTimersByTimeAsync(0);
    expect(requested()).toEqual(['一', '二', '“回来！”']);
    const narrator = requests[0]!.opts.speaker;
    expect(requests[2]!.opts.speaker === narrator).toBe(ms >= 1000);
    requests[2]!.resolve(new Blob(['audio']));
    await vi.advanceTimersByTimeAsync(0);
    expect(requests[3]?.opts.speaker).not.toBe(narrator);
    expect(requested().filter((x) => x === '“回来！”')).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});
it('同一批连续短句只等待一次，音频加载不重复合成', async () => {
  try {
    await reachGap();
    await vi.advanceTimersByTimeAsync(3000);
    expect(requests).toHaveLength(3);
    requests[2]!.resolve(new Blob(['audio']));
    await vi.advanceTimersByTimeAsync(0);
    players[2]!.dispatchEvent(new Event('ended'));
    expect(requests[3]?.text).toBe('“往左摸。”');
  } finally {
    vi.useRealTimers();
  }
});
it.each(['pause', 'stop'] as const)('等待中 %s 会取消计时和旧分析', async (action) => {
  try {
    const reply = await reachGap();
    control(action);
    reply();
    await vi.advanceTimersByTimeAsync(2000);
    expect(requests).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
it('重听同样的输入复用标注，服务变化时清除缓存', async () => {
  analysis.mockResolvedValue({
    labels: [{ id: '0.0', kind: '旁白', name: '', tone: '自然', main: false, gender: '未知' }],
  });
  startNovel(['大雨。']);
  await tick();
  const seek = () => send({ to: 'offscreen', type: 'seek', tabId: 1, index: 0 });
  seek();
  await tick();
  expect(analysis).toHaveBeenCalledTimes(1);
  send({ to: 'offscreen', type: 'analysisChanged' });
  seek();
  await tick();
  expect(analysis).toHaveBeenCalledTimes(2);
});

it.each([0, 1])('起读位置 %i 等待不超过一秒，迟到的结果可恢复后文，不抢回当前句', async (index) => {
  vi.useFakeTimers();
  try {
    let reply!: (r: Response) => void;
    analysis.mockImplementation(() => new Promise((resolve) => (reply = resolve)));
    const texts = ['甲', '乙', '丙', '丁'];
    startNovel(texts);
    if (index) send({ to: 'offscreen', type: 'seek', tabId: 1, index });
    await vi.advanceTimersByTimeAsync(999);
    expect(requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(requested()).toEqual([texts[index]]);
    await vi.advanceTimersByTimeAsync(7000);
    const labels = analysis.mock.calls.at(-1)![0].pieces.map(({ id }) => ({
      id,
      kind: '对白' as const,
      name: '小何',
      main: true,
      gender: '男' as const,
      tone: '急切' as const,
    }));
    reply({ labels });
    requests[0]!.resolve(new Blob(['audio']));
    await vi.advanceTimersByTimeAsync(0);
    expect(requested()).toEqual(texts.slice(index, index + 2));
    expect(requests[0]!.opts.speaker).not.toBe(requests[1]!.opts.speaker);
    players[0]!.dispatchEvent(new Event('ended'));
    expect(states.at(-1)?.novel?.diagnostics?.[0]).toEqual({ elapsedMs: 8000, pieces: 2, result: '成功' });
  } finally {
    vi.useRealTimers();
  }
});
it('慢响应缩小预读，超时降至两句，成功后逐步恢复', async () => {
  vi.useFakeTimers();
  try {
    analysis
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve({ labels: [] }), 6000)))
      .mockResolvedValueOnce({ error: '分析超时' })
      .mockResolvedValue({ labels: [] });
    startNovel(Array.from({ length: 25 }, (_, i) => '文字' + i));
    await vi.advanceTimersByTimeAsync(6000);
    const sizes = () => analysis.mock.calls.map(([b]) => b.pieces.length);
    expect(sizes()).toEqual([2, 3]);
    for (let i = 0; i < 5; i++) {
      requests[i]!.resolve(new Blob(['audio']));
      await vi.advanceTimersByTimeAsync(0);
      players[i]!.dispatchEvent(new Event('ended'));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(sizes()).toEqual([2, 3, 2, 3]);
    expect(states.at(-1)?.novel?.diagnostics?.some((d) => d.result === '分析超时')).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('后台超时前已由旁白读过整批时，从下一句继续预读', async () => {
  vi.useFakeTimers();
  try {
    let reply!: (r: Response) => void;
    analysis
      .mockReturnValueOnce(new Promise((resolve) => (reply = resolve)))
      .mockImplementation(async (b) => ({
        labels: b.pieces.map(({ id }) => ({ id, name: '林雪', main: true, kind: '对白', gender: '女', tone: '轻声' })),
      }));
    startNovel(['甲', '乙', '丙', '丁', '戊', '己']);
    await vi.advanceTimersByTimeAsync(1000);
    for (let i = 0; i < 2; i++) {
      requests[i]!.resolve(new Blob(['audio']));
      await vi.advanceTimersByTimeAsync(0);
      players[i]!.dispatchEvent(new Event('ended'));
    }
    expect(requested()).toEqual(['甲', '乙', '丙']);
    await vi.advanceTimersByTimeAsync(29000);
    reply({ error: '分析超时' });
    await vi.advanceTimersByTimeAsync(0);
    expect(analysis.mock.calls[1]![0].pieces.map((p) => p.text)).toEqual(['丁', '戊']);
    requests[2]!.resolve(new Blob(['audio']));
    await vi.advanceTimersByTimeAsync(0);
    expect(requested()).toEqual(['甲', '乙', '丙', '丁']);
    expect(requests[3]!.opts.speaker).not.toBe(requests[2]!.opts.speaker);
  } finally {
    vi.useRealTimers();
  }
});
